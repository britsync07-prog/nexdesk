// Shared Prisma client for server-side database access.
// Caches the client on globalThis outside production so development hot reloads reuse one connection pool.

import { PrismaClient } from "@prisma/client";

// Store the singleton on globalThis so module reloads in development do not create extra clients.
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

// Reuses the cached client when available; otherwise creates one with environment-appropriate logging.
export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

// Only cache outside production to avoid holding stale connections across deploys.
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
