// Health check endpoint that verifies the API can reach its Prisma database.
// Returns 200 when a trivial query succeeds and 503 when the database is unavailable.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

// Opt out of static caching so every probe actually touches the database.
export const dynamic = "force-dynamic";

// Runs a lightweight SELECT 1 query and reports { status: "ok" } or { status: "unavailable" }.
export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json({ status: "ok" });
  } catch {
    return NextResponse.json({ status: "unavailable" }, { status: 503 });
  }
}
