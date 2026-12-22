// API route returning tenant-scoped historical autocomplete suggestions.
// Requires authentication and validates the requested field before querying prior records.

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getHistoricalSuggestions, SuggestionField } from "@/lib/suggestions";

// Returns up to 10 ranked suggestions for a field and optional query string.
// Query params: field (required), query (or q) for the filter text. Returns { suggestions: string[] }.
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Extract the target field and search text from query parameters.
  const { searchParams } = new URL(req.url);
  const field = searchParams.get("field") as SuggestionField;
  const query = searchParams.get("query") || searchParams.get("q") || "";

  // Reject missing or unsupported field names before running the database query.
  if (!field || !["factoryName", "supplier", "location", "personName"].includes(field)) {
    return NextResponse.json(
      { error: "Invalid field. Must be factoryName, supplier, location, or personName" },
      { status: 400 }
    );
  }

  // Query only records owned by the authenticated user and cap results at 10 suggestions.
  const suggestions = await getHistoricalSuggestions(
    session.user.id,
    field,
    query,
    10
  );

  return NextResponse.json({ suggestions });
}
