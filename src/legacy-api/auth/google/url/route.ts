// Endpoint that prepares Google OAuth sign-in for the login page.
// Creates a signed state cookie and returns the authorization URL, or a configured:false payload when credentials are missing.

import { NextResponse } from "next/server";
import { getAuthUrl } from "@/lib/google";
import { createOAuthState } from "@/lib/auth";

// Builds the Google consent URL and sets a short-lived OAuth state cookie.
// Returns { configured, url, demoEnabled }; never fails when credentials are absent so the UI can guide setup.
export async function GET() {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    // Report OAuth as unconfigured instead of throwing; demo mode is available only outside production.
    return NextResponse.json(
      {
        configured: false,
        message: "Google OAuth credentials not configured in environment.",
        url: null,
        demoEnabled: process.env.NODE_ENV !== "production" && process.env.ENABLE_DEMO_MODE === "true",
      },
      { status: 200 }
    );
  }

  const state = await createOAuthState();
  const url = getAuthUrl(state);
  return NextResponse.json({ configured: true, url, demoEnabled: process.env.NODE_ENV !== "production" && process.env.ENABLE_DEMO_MODE === "true" });
}
