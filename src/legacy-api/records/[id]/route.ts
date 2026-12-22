// API routes for reading, updating, and deleting one shift record by id.
// Every handler requires a session and verifies ownership before returning or mutating data.

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { syncRecordToSheet } from "@/lib/google";
import { parseRecordInput } from "@/lib/record-validation";

// Dynamic route parameters containing the shift record id.
interface RouteParams {
  params: Promise<{ id: string }>;
}

// Returns one owned shift record with its persons ordered by personIndex.
// Requires authentication; responds 404 when the record does not exist for this user.
export async function GET(req: NextRequest, { params }: RouteParams) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const record = await prisma.shiftRecord.findFirst({
    where: { id, userId: session.user.id },
    include: {
      persons: { orderBy: { personIndex: "asc" } },
    },
  });

  if (!record) {
    return NextResponse.json({ error: "Record not found" }, { status: 404 });
  }

  return NextResponse.json({ record });
}

// Validates and replaces the mutable fields of an owned record, resetting it to pending sync.
// Body: record fields accepted by parseRecordInput. Returns { success: true, record }.
export async function PUT(req: NextRequest, { params }: RouteParams) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  // Verify ownership
  // Only records belonging to the signed-in user can be updated.
  const existing = await prisma.shiftRecord.findFirst({
    where: { id, userId: session.user.id },
  });

  if (!existing) {
    return NextResponse.json({ error: "Record not found" }, { status: 404 });
  }

  try {
    // Validate the replacement payload before opening the transaction.
    const input = parseRecordInput(await req.json());
    const validDate = new Date(`${input.dateStr}T00:00:00.000Z`);

    // Use transaction: delete old persons, recreate new persons, update record
    // The transaction keeps the parent record and its replaced worker rows consistent.
    const updatedRecord = await prisma.$transaction(async (tx) => {
      await tx.recordPerson.deleteMany({
        where: { recordId: id },
      });

      return tx.shiftRecord.update({
        where: { id },
        data: {
          dateStr: input.dateStr,
          date: validDate,
          factoryName: input.factoryName,
          supplier: input.supplier,
          location: input.location,
          personsCount: input.personsCount,
          remarks: input.remarks,
          customValues: input.customValues ? JSON.stringify(input.customValues) : null,
          syncStatus: "pending",
          persons: {
            create: Array.from({ length: input.personsCount }, (_, i) => ({
              personIndex: i + 1,
              name: input.personNames[i],
            })),
          },
        },
        include: {
          persons: { orderBy: { personIndex: "asc" } },
        },
      });
    });

    // Re-sync with Google Sheet if connected
    // Best-effort sync after the transaction commits; failures are reflected by syncStatus.
    try {
      const integration = await prisma.googleIntegration.findUnique({
        where: { userId: session.user.id },
      });
      if (integration?.spreadsheetId && integration.refreshToken) {
        await syncRecordToSheet(session.user.id, updatedRecord.id);
      }
    } catch {
      // Sync failure tracked via syncStatus on record
    }

    return NextResponse.json({ success: true, record: updatedRecord });
  } catch (err: unknown) {
    // Map validation-style errors to 400 and return a generic message for server errors.
    const errorMsg = err instanceof Error ? err.message : "Failed to update record";
    const status = errorMsg.includes("must") || errorMsg.includes("required") || errorMsg.includes("invalid") || errorMsg.includes("between") || errorMsg.includes("too ") ? 400 : 500;
    return NextResponse.json({ error: status === 400 ? errorMsg : "Failed to update record" }, { status });
  }
}

// Permanently deletes an owned shift record (its person rows cascade from the relation).
// Requires authentication and ownership; returns { success: true }.
export async function DELETE(req: NextRequest, { params }: RouteParams) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  // Confirm the record exists for this user before deleting.
  const existing = await prisma.shiftRecord.findFirst({
    where: { id, userId: session.user.id },
  });

  if (!existing) {
    return NextResponse.json({ error: "Record not found" }, { status: 404 });
  }

  await prisma.shiftRecord.delete({
    where: { id },
  });

  return NextResponse.json({ success: true });
}
