// Google OAuth callback that completes sign-in and links the user's Google account.
// Validates state, exchanges the code, upserts the user and encrypted tokens, starts a session, then redirects.

import { NextRequest, NextResponse } from "next/server";
import { getOAuth2Client } from "@/lib/google";
import { google } from "googleapis";
import { prisma } from "@/lib/prisma";
import { consumeOAuthState, createSession } from "@/lib/auth";
import { encryptSecret } from "@/lib/secrets";

// Handles Google's redirect with ?code or ?error and ?state.
// Returns a redirect to /dashboard on success or back to /login with an encoded error message.
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const error = searchParams.get("error");
  const state = searchParams.get("state");
  const appBaseUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  // Production redirects need an explicit HTTPS base URL so users are never sent to localhost or plain HTTP.
  if (process.env.NODE_ENV === "production" && (!process.env.NEXT_PUBLIC_APP_URL || !appBaseUrl.startsWith("https://"))) {
    return NextResponse.json({ error: "NEXT_PUBLIC_APP_URL must be an HTTPS production URL." }, { status: 500 });
  }

  if (error || !code) {
    // Surface user cancellation or a missing authorization code on the login page.
    return NextResponse.redirect(
      `${appBaseUrl}/login?error=${encodeURIComponent(error || "Authorization declined")}`
    );
  }

  // Compare the callback state with the one-time cookie to prevent OAuth CSRF.
  if (!(await consumeOAuthState(state))) {
    return NextResponse.redirect(
      `${appBaseUrl}/login?error=${encodeURIComponent("Invalid OAuth state. Start sign-in again.")}`
    );
  }

  try {
    const oauth2Client = getOAuth2Client();
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);

    // Fetch user profile from Google
    const oauth2 = google.oauth2({ version: "v2", auth: oauth2Client });
    const { data: profile } = await oauth2.userinfo.get();

    if (!profile.email) {
      return NextResponse.redirect(`${appBaseUrl}/login?error=Google account has no email`);
    }

    // Find or create user in database
    let user = await prisma.user.findUnique({
      where: { email: profile.email },
    });

    if (!user) {
      user = await prisma.user.create({
        data: {
          email: profile.email,
          name: profile.name || null,
          image: profile.picture || null,
          googleId: profile.id || null,
        },
      });
    } else {
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          name: profile.name || user.name,
          image: profile.picture || user.image,
          googleId: profile.id || user.googleId,
        },
      });
    }

    // Store or update Google Integration tokens
    // Tokens are encrypted at rest; Google only returns a refresh token on first consent, so preserve existing values otherwise.
    await prisma.googleIntegration.upsert({
      where: { userId: user.id },
      create: {
        userId: user.id,
        accessToken: tokens.access_token ? encryptSecret(tokens.access_token) : null,
        refreshToken: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
        tokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
        scopes: tokens.scope || null,
        syncStatus: "idle",
      },
      update: {
        accessToken: tokens.access_token ? encryptSecret(tokens.access_token) : undefined,
        refreshToken: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : undefined,
        tokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : undefined,
        scopes: tokens.scope || undefined,
      },
    });

    // Establish secure session
    await createSession(user.id);

    return NextResponse.redirect(`${appBaseUrl}/dashboard?google_connected=true`);
  } catch (err: unknown) {
    // Hide provider and database details in production while still guiding the user back to login.
    const errorMsg = err instanceof Error ? err.message : "OAuth callback error";
    const message = process.env.NODE_ENV === "production" ? "Google sign-in failed. Try again." : errorMsg;
    return NextResponse.redirect(`${appBaseUrl}/login?error=${encodeURIComponent(message)}`);
  }
}
