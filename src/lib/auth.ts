// Session and OAuth-state helpers for the legacy Next.js API layer.
// Issues verified HS256 JWT session cookies, resolves the current user from Prisma,
// manages short-lived CSRF state cookies, and provides a local-only demo user fallback.

import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { randomBytes } from "crypto";
import { prisma } from "./prisma";

// Cookie names and the shared signing secret loaded once from the environment.
const COOKIE_NAME = "shiftlog_session";
const OAUTH_STATE_COOKIE_NAME = "shiftlog_oauth_state";
const SESSION_SECRET = process.env.SESSION_SECRET;

// Validates that SESSION_SECRET exists and is long enough for HS256 signing.
function getSessionSecret(): string {
  if (!SESSION_SECRET) {
    throw new Error("SESSION_SECRET must be configured.");
  }
  if (SESSION_SECRET.length < 32) {
    throw new Error("SESSION_SECRET must be at least 32 characters.");
  }
  return SESSION_SECRET;
}

// Encoded key reused for signing and verifying every session JWT.
const SECRET_KEY = new TextEncoder().encode(getSessionSecret());

// Public user fields returned by getSession to API route handlers.
export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  googleId: string | null;
}

// Signs a 30-day JWT for the user and stores it in an httpOnly session cookie.
// Input: userId to embed as the JWT subject. Returns the signed token.
export async function createSession(userId: string): Promise<string> {
  const token = await new SignJWT({ sub: userId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(SECRET_KEY);

  const cookieStore = await cookies();
  // Mark the cookie secure only in production so local HTTP development still works.
  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 30 * 24 * 60 * 60, // 30 days
  });

  return token;
}

// Reads the session cookie, verifies its signature, and loads the user record.
// Returns { user } when authenticated or null for missing/invalid tokens or errors.
export async function getSession(): Promise<{ user: SessionUser } | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(COOKIE_NAME)?.value;
    if (!token) return null;

    const { payload } = await jwtVerify(token, SECRET_KEY);
    const userId = payload.sub as string;
    if (!userId) return null;

    // Load only the public fields so password/token data never reaches callers.
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        image: true,
        googleId: true,
      },
    });

    if (!user) return null;

    return { user };
  } catch {
    // Verification failures, expired tokens, and database errors all treat the caller as logged out.
    return null;
  }
}

// Removes the session cookie from the browser to log the user out.
export async function clearSession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_NAME);
}

// Generates a random OAuth state value and stores it in a 10-minute httpOnly cookie.
// Returns the state string that the caller must include in the Google authorization URL.
export async function createOAuthState(): Promise<string> {
  const state = randomBytes(32).toString("base64url");
  const cookieStore = await cookies();
  cookieStore.set(OAUTH_STATE_COOKIE_NAME, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 10 * 60,
  });
  return state;
}

// Validates the OAuth callback state against the stored cookie and deletes it after one use.
// Returns true only when both values exist and match.
export async function consumeOAuthState(state: string | null): Promise<boolean> {
  const cookieStore = await cookies();
  const expectedState = cookieStore.get(OAUTH_STATE_COOKIE_NAME)?.value;
  // Always clear the state cookie so it cannot be replayed.
  cookieStore.delete(OAUTH_STATE_COOKIE_NAME);
  return Boolean(state && expectedState && state === expectedState);
}

/**
 * Creates or gets a demo/test supervisor account for local testing when
 * Google OAuth credentials are not yet configured.
 */
// Refuses to run in production or unless demo mode is explicitly enabled, then finds or
// creates a user plus default integration record. Returns the Prisma user.
export async function getOrCreateDemoUser(email = "supervisor@factory.local", name = "Alex Vance (Supervisor)") {
  if (process.env.NODE_ENV === "production" || process.env.ENABLE_DEMO_MODE !== "true") {
    throw new Error("Demo mode is disabled.");
  }
  let user = await prisma.user.findUnique({
    where: { email },
  });

  if (!user) {
    // New demo accounts get a placeholder avatar, random Google-style id, and default integration row.
    user = await prisma.user.create({
      data: {
        email,
        name,
        image: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&auto=format&fit=crop&q=80",
        googleId: "demo_google_id_" + Math.random().toString(36).substring(7),
        integration: {
          create: {
            spreadsheetName: "ShiftLog Records",
            sheetTabName: "Records",
            syncStatus: "idle",
          },
        },
      },
    });
  }

  return user;
}
