// API routes for listing and saving user-defined custom columns.
// All operations require a valid session and scope data to the authenticated user.

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// Returns the signed-in user's active (non-deleted) custom columns ordered by display order.
export async function GET() {
  const session = await getSession();
  // Reject unauthenticated requests before touching the database.
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const columns = await prisma.customColumn.findMany({
    where: { userId: session.user.id, isDeleted: false },
    orderBy: { order: "asc" },
  });

  return NextResponse.json({ columns });
}

// Creates a custom column or updates an existing one with the same sanitized key.
// Accepts JSON { name, type, options, required } and returns 201 with the saved column.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { name, type, options, required } = body;

    // Display names are required and limited to 80 characters.
    if (typeof name !== "string" || !name.trim() || name.trim().length > 80) {
      return NextResponse.json({ error: "Column display name is required." }, { status: 400 });
    }

    // Normalize the column type; CONFIG is reserved for managed settings columns.
    const validTypes = ["TEXT", "NUMBER", "DATE", "SELECT", "CONFIG"];
    const colType = typeof type === "string" ? type.toUpperCase() : "TEXT";
    if (!validTypes.includes(colType)) {
      return NextResponse.json({ error: "Invalid column type." }, { status: 400 });
    }

    // Generate safe key/slug from name
    const sanitizedKey = name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32);

    // Count all existing columns (including soft-deleted ones) to pick an order and fallback key.
    const existingCount = await prisma.customColumn.count({
      where: { userId: session.user.id },
    });

    const key = sanitizedKey || `custom_${existingCount + 1}`;

    // Options array check for select
    // SELECT options accept either a string array or a comma-separated string, capped at 50 items.
    let optionsStr: string | null = null;
    if (colType === "SELECT") {
      if (Array.isArray(options)) {
        if (options.length > 50 || options.some((option) => typeof option !== "string" || option.trim().length > 80)) {
          return NextResponse.json({ error: "Select options are invalid." }, { status: 400 });
        }
        optionsStr = JSON.stringify(options.map((option) => option.trim()).filter(Boolean));
      } else if (typeof options === "string") {
        const parsedOptions = options.split(",").map((option) => option.trim()).filter(Boolean);
        if (parsedOptions.length > 50 || parsedOptions.some((option) => option.length > 80)) {
          return NextResponse.json({ error: "Select options are invalid." }, { status: 400 });
        }
        optionsStr = JSON.stringify(parsedOptions);
      }
    } else if (colType === "CONFIG") {
      // Configuration columns store a small JSON object describing managed list or palette data.
      if (!options || typeof options !== "object" || Array.isArray(options)) {
        return NextResponse.json({ error: "Configuration options are invalid." }, { status: 400 });
      }
      optionsStr = JSON.stringify(options);
    }

    // Upsert by the unique user/key pair so saving a reserved config column updates it in place.
    const column = await prisma.customColumn.upsert({
      where: {
        userId_key: {
          userId: session.user.id,
          key,
        },
      },
      create: {
        userId: session.user.id,
        key,
        name: name.trim(),
        type: colType,
        options: optionsStr,
        required: Boolean(required),
        order: existingCount,
        isDeleted: false,
      },
      update: {
        name: name.trim(),
        type: colType,
        options: optionsStr,
        required: Boolean(required),
        isDeleted: false,
      },
    });

    return NextResponse.json({ success: true, column }, { status: 201 });
  } catch (err: unknown) {
    // Expose detailed validation/database errors only outside production.
    const errorMsg = err instanceof Error ? err.message : "Failed to create custom column";
    return NextResponse.json({ error: process.env.NODE_ENV === "production" ? "Failed to create custom column." : errorMsg }, { status: 500 });
  }
}
