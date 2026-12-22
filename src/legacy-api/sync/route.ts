// API routes for Google Sheets integration status and sync actions.
// GET summarizes connection state, pending/failed counts, and recent audit logs.
// POST dispatches discover, connect, create, import, and bulk-sync actions for the signed-in user.

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  searchSpreadsheets,
  createDesignatedSpreadsheet,
  syncRecordToSheet,
  importFromSheet,
} from "@/lib/google";

// Returns the user's integration status, last sync info, pending/failed record counts,
// and the ten most recent sync audit log entries.
export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Read the user's Google integration configuration, if it exists.
  const integration = await prisma.googleIntegration.findUnique({
    where: { userId: session.user.id },
  });

  // Audit log entries are ordered newest-first and capped at 10.
  const auditLogs = await prisma.syncAuditLog.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    take: 10,
  });

  // Count records awaiting sync and records whose last sync attempt failed.
  const pendingRecordsCount = await prisma.shiftRecord.count({
    where: { userId: session.user.id, syncStatus: "pending" },
  });

  const failedRecordsCount = await prisma.shiftRecord.count({
    where: { userId: session.user.id, syncStatus: "failed" },
  });

  return NextResponse.json({
    // A connection is considered active only when a refresh token is stored.
    connected: !!(integration && integration.refreshToken),
    spreadsheetId: integration?.spreadsheetId || null,
    spreadsheetName: integration?.spreadsheetName || "ShiftLog Records",
    sheetTabName: integration?.sheetTabName || "Records",
    syncStatus: integration?.syncStatus || "idle",
    lastSyncAt: integration?.lastSyncAt || null,
    lastError: integration?.lastError || null,
    pendingRecordsCount,
    failedRecordsCount,
    auditLogs,
  });
}

// Handles sync operations selected by body.action.
// Returns action-specific JSON on success, 400 for invalid/missing input, or 500 on failure.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const action = body.action;

    // discover: search the user's Drive for candidate spreadsheets with an optional title.
    if (action === "discover") {
      const title = body.title || "ShiftLog Records";
      const files = await searchSpreadsheets(session.user.id, title);
      return NextResponse.json({ files });
    }

    // connect_existing: attach a chosen spreadsheet id to the user's integration record.
    if (action === "connect_existing") {
      const { spreadsheetId, name } = body;
      if (!spreadsheetId) {
        return NextResponse.json({ error: "Spreadsheet ID is required" }, { status: 400 });
      }

      await prisma.googleIntegration.update({
        where: { userId: session.user.id },
        data: {
          spreadsheetId,
          spreadsheetName: name || "Connected Spreadsheet",
          syncStatus: "idle",
        },
      });

      return NextResponse.json({ success: true });
    }

    // create_sheet: create a new designated spreadsheet in the user's Google Drive.
    if (action === "create_sheet") {
      const title = body.title || "ShiftLog Records";
      const result = await createDesignatedSpreadsheet(session.user.id, title);
      return NextResponse.json({ success: true, ...result });
    }

    // import_sheet: pull existing rows from the connected Google Sheet into the database.
    if (action === "import_sheet") {
      const result = await importFromSheet(session.user.id);
      return NextResponse.json({ success: true, ...result });
    }

    // sync_all: retry up to 50 pending/failed records sequentially and report per-run counts.
    if (action === "sync_all") {
      const recordsToSync = await prisma.shiftRecord.findMany({
        where: {
          userId: session.user.id,
          syncStatus: { in: ["pending", "failed"] },
        },
        select: { id: true },
        take: 50,
      });

      let syncedCount = 0;
      let failedCount = 0;

      // Continue syncing remaining records even if an individual record fails.
      for (const rec of recordsToSync) {
        try {
          await syncRecordToSheet(session.user.id, rec.id);
          syncedCount++;
        } catch {
          failedCount++;
        }
      }

      return NextResponse.json({
        success: true,
        totalAttempted: recordsToSync.length,
        syncedCount,
        failedCount,
      });
    }

    // Any action outside the known set is rejected as a bad request.
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: unknown) {
    // Hide internal error details in production responses.
    const errorMsg = err instanceof Error ? err.message : "Sync action failed";
    return NextResponse.json({ error: process.env.NODE_ENV === "production" ? "Sync action failed." : errorMsg }, { status: 500 });
  }
}
