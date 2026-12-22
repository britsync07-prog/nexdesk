// Sign-out endpoint that removes the session cookie for the current browser.
// Takes no input and returns { success: true }.

import { NextResponse } from "next/server";
import { clearSession } from "@/lib/auth";

// Clears the session cookie through Next's cookie store; safe to call even without an active session.
export async function POST() {
  await clearSession();
  return NextResponse.json({ success: true });
}
