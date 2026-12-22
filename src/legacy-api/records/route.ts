// API routes for querying and creating shift records.
// GET supports date/text/person filters with pagination; POST validates input, stores
// the record and its worker rows, and attempts a non-blocking Google Sheets sync.

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { syncRecordToSheet } from "@/lib/google";
import { Prisma } from "@prisma/client";
import { parseRecordInput } from "@/lib/record-validation";

// Lists the signed-in user's shift records filtered by query parameters.
// Inputs: date, startDate, endDate, factoryName, supplier, location, personName, limit, offset.
// Returns { total, records, limit, offset }; records include persons ordered by slot.
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Read filter and pagination parameters, clamping limit to 1..500 and offset to >= 0.
  const { searchParams } = new URL(req.url);
  const date = searchParams.get("date");
  const startDate = searchParams.get("startDate");
  const endDate = searchParams.get("endDate");
  const factoryName = searchParams.get("factoryName");
  const supplier = searchParams.get("supplier");
  const location = searchParams.get("location");
  const personName = searchParams.get("personName");
  const requestedLimit = Number.parseInt(searchParams.get("limit") || "100", 10);
  const requestedOffset = Number.parseInt(searchParams.get("offset") || "0", 10);
  const limit = Number.isInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 500) : 100;
  const offset = Number.isInteger(requestedOffset) ? Math.max(requestedOffset, 0) : 0;

  // Always scope the query to the authenticated user for tenant isolation.
  const where: Prisma.ShiftRecordWhereInput = {
    userId: session.user.id,
  };

  // Exact date or date range
  // A single date takes precedence over start/end range bounds.
  if (date) {
    where.dateStr = date;
  } else if (startDate || endDate) {
    where.dateStr = {};
    if (startDate) where.dateStr.gte = startDate;
    if (endDate) where.dateStr.lte = endDate;
  }

  // Text filters (case-insensitive substring)
  if (factoryName) {
    where.factoryName = { contains: factoryName };
  }
  if (supplier) {
    where.supplier = { contains: supplier };
  }
  if (location) {
    where.location = { contains: location };
  }

  // Person name match across associated personnel
  if (personName && personName.trim()) {
    where.persons = {
      some: {
        name: { contains: personName.trim() },
      },
    };
  }

  // Run the count and page query together so pagination metadata matches the same filter.
  const [total, records] = await Promise.all([
    prisma.shiftRecord.count({ where }),
    prisma.shiftRecord.findMany({
      where,
      include: {
        persons: {
          orderBy: { personIndex: "asc" },
        },
      },
      orderBy: [{ dateStr: "desc" }, { createdAt: "desc" }],
      take: limit,
      skip: offset,
    }),
  ]);

  return NextResponse.json({
    total,
    records,
    limit,
    offset,
  });
}

// Validates and creates a shift record for the signed-in user.
// Body: record fields accepted by parseRecordInput. Returns 201 with the record and sync status.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    // Reject malformed dates, headcounts, names, and custom values before writing.
    const input = parseRecordInput(await req.json());
    const validDate = new Date(`${input.dateStr}T00:00:00.000Z`);

    // Save record + personnel in transaction
    // Prisma creates the nested person rows atomically with the parent record.
    const record = await prisma.shiftRecord.create({
      data: {
        userId: session.user.id,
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

    // Attempt Google Sheets synchronization if connected
    // Only sync when an OAuth integration has both a spreadsheet and refresh token.
    let syncErrorMsg: string | null = null;
    try {
      const integration = await prisma.googleIntegration.findUnique({
        where: { userId: session.user.id },
      });
      if (integration?.spreadsheetId && integration.refreshToken) {
        await syncRecordToSheet(session.user.id, record.id);
      }
    } catch (syncErr: unknown) {
      // Record creation succeeded; surface the sync failure in the response instead of failing the request.
      syncErrorMsg = syncErr instanceof Error ? syncErr.message : "Sync deferred";
    }

    return NextResponse.json(
      {
        success: true,
        record,
        syncDeferred: !!syncErrorMsg,
        syncError: syncErrorMsg,
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    // Treat validation-style messages as 400 responses and everything else as a generic 500.
    const errorMsg = err instanceof Error ? err.message : "Failed to create record";
    const status = errorMsg.includes("must") || errorMsg.includes("required") || errorMsg.includes("invalid") || errorMsg.includes("between") || errorMsg.includes("too ") ? 400 : 500;
    return NextResponse.json({ error: status === 400 ? errorMsg : "Failed to create record" }, { status });
  }
}
