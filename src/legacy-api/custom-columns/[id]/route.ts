// API routes for updating or soft-deleting one custom column by id.
// Both handlers require a session and verify the column belongs to the signed-in user.

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// Dynamic route parameters containing the custom column id.
interface RouteParams {
  params: Promise<{ id: string }>;
}

// Updates selected fields of an owned custom column.
// Accepts an optional partial body { name, type, options, required, order }; returns the updated column.
export async function PUT(req: NextRequest, { params }: RouteParams) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  // Look up the column with a user filter to prevent cross-tenant edits.
  const existing = await prisma.customColumn.findFirst({
    where: { id, userId: session.user.id },
  });

  if (!existing) {
    return NextResponse.json({ error: "Column not found" }, { status: 404 });
  }

  try {
    const body = await req.json();
    const { name, type, options, required, order } = body;
    // Validate every provided field while allowing omitted fields to keep their stored values.
    const validTypes = ["TEXT", "NUMBER", "DATE", "SELECT"];
    if (name !== undefined && (typeof name !== "string" || !name.trim() || name.trim().length > 80)) {
      return NextResponse.json({ error: "Column display name is invalid." }, { status: 400 });
    }
    if (type !== undefined && (typeof type !== "string" || !validTypes.includes(type.toUpperCase()))) {
      return NextResponse.json({ error: "Column type is invalid." }, { status: 400 });
    }
    if (order !== undefined && (!Number.isInteger(Number(order)) || Number(order) < 0 || Number(order) > 1000)) {
      return NextResponse.json({ error: "Column order is invalid." }, { status: 400 });
    }

    // Only parse/replace options when provided; otherwise keep the existing serialized value.
    let optionsStr = existing.options;
    if (options !== undefined) {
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
    }

    // Update by the verified id and fall back to existing values for omitted fields.
    const updated = await prisma.customColumn.update({
      where: { id },
      data: {
        name: name !== undefined ? name.trim() : existing.name,
        type: type !== undefined ? type.toUpperCase() : existing.type,
        options: optionsStr,
        required: required !== undefined ? Boolean(required) : existing.required,
        order: order !== undefined ? Number(order) : existing.order,
      },
    });

    return NextResponse.json({ success: true, column: updated });
  } catch (err: unknown) {
    // Hide internal database errors in production.
    const errorMsg = err instanceof Error ? err.message : "Failed to update column";
    return NextResponse.json({ error: process.env.NODE_ENV === "production" ? "Failed to update custom column." : errorMsg }, { status: 500 });
  }
}

// Soft-deletes an owned custom column by setting isDeleted so historical values remain intact.
// Requires authentication and column ownership; returns { success: true }.
export async function DELETE(req: NextRequest, { params }: RouteParams) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  // Verify ownership before mutating.
  const existing = await prisma.customColumn.findFirst({
    where: { id, userId: session.user.id },
  });

  if (!existing) {
    return NextResponse.json({ error: "Column not found" }, { status: 404 });
  }

  // Safe soft delete to retain historical record values
  await prisma.customColumn.update({
    where: { id },
    data: { isDeleted: true },
  });

  return NextResponse.json({ success: true });
}
