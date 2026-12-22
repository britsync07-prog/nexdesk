// Session endpoint used by client pages to check auth and, in development, create demo sessions.
// GET returns the signed-in user or null; POST creates a demo account when explicitly enabled.

import { NextRequest, NextResponse } from "next/server";
import { getSession, createSession, getOrCreateDemoUser } from "@/lib/auth";

// Reads the signed session cookie and returns { user } with the authenticated profile, or null.
export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ user: null });
  }
  return NextResponse.json({ user: session.user });
}

// Development-only demo sign-in. Accepts optional JSON { email, name } and returns the session user.
// Rejects requests with 403 in production or whenever ENABLE_DEMO_MODE is not "true".
export async function POST(req: NextRequest) {
  // Demo accounts bypass Google OAuth, so this route must never work in production.
  if (process.env.NODE_ENV === "production" || process.env.ENABLE_DEMO_MODE !== "true") {
    return NextResponse.json({ error: "Demo mode is disabled." }, { status: 403 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const email = body.email || "supervisor@factory.local";
    const name = body.name || "Alex Vance (Supervisor)";

    const user = await getOrCreateDemoUser(email, name);
    await createSession(user.id);

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        image: user.image,
      },
    });
  } catch (error: unknown) {
    const errorMsg = error instanceof Error ? error.message : "Failed to create session";
    return NextResponse.json({ error: errorMsg }, { status: 500 });
  }
}
