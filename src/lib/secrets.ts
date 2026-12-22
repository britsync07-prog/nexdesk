// AES-256-GCM encryption helpers for Google OAuth tokens stored in the database.
// Values are prefixed with a version marker so legacy plaintext tokens can be detected on read.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

// Version prefix for encrypted payloads; unprefixed values are treated as legacy plaintext.
const PREFIX = "v1:";

// Derives a 32-byte AES key from TOKEN_ENCRYPTION_KEY or SESSION_SECRET.
// Throws when the configured secret is missing or shorter than 32 characters.
function encryptionKey(): Buffer {
  const secret = process.env.TOKEN_ENCRYPTION_KEY || process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY or SESSION_SECRET must be at least 32 characters.");
  }
  return createHash("sha256").update(secret).digest();
}

// Encrypts a plaintext token with a random IV and returns "v1:<iv>:<tag>:<ciphertext>" in base64url.
export function encryptSecret(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `${PREFIX}${iv.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${ciphertext.toString("base64url")}`;
}

// Decrypts a stored token; returns null for empty values and passes legacy unprefixed tokens through unchanged.
// Throws when the payload is malformed or its authentication tag does not match.
export function decryptSecret(value: string | null): string | null {
  if (!value) return null;
  if (!value.startsWith(PREFIX)) return value; // Legacy token; it is re-encrypted on the next refresh.

  const [, ivValue, tagValue, ciphertextValue] = value.split(":");
  if (!ivValue || !tagValue || !ciphertextValue) throw new Error("Stored token is malformed.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivValue, "base64url"));
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertextValue, "base64url")), decipher.final()]).toString("utf8");
}
