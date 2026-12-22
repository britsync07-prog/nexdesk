// Validation and normalization helpers for shift record inputs.
// Shared by API routes and tests to reject malformed dates, headcounts, and custom values before storage.

// Normalized payload produced by parseRecordInput and consumed by record write routes.
export type ValidRecordInput = {
  dateStr: string;
  factoryName: string;
  supplier: string | null;
  location: string;
  personsCount: number;
  personNames: string[];
  remarks: string | null;
  otherWorkerIndexes: number[];
  customValues: Record<string, string | number | boolean | null> | null;
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Returns true only for a real calendar date in YYYY-MM-DD format, rejecting values like 2026-02-31.
export function isValidDateString(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// Validates and trims an unknown text field.
// Inputs: raw value, field label, required flag, max length. Returns the trimmed text, null when optional and empty, or throws.
function text(value: unknown, field: string, required = true, maxLength = 200): string | null {
  if (typeof value !== "string") {
    if (!required && (value === undefined || value === null)) return null;
    throw new Error(`${field} must be text.`);
  }
  const result = value.trim();
  if (required && !result) throw new Error(`${field} is required.`);
  if (result.length > maxLength) throw new Error(`${field} must be ${maxLength} characters or fewer.`);
  return result || null;
}

// Validates and normalizes an untrusted record request body.
// Inputs: unknown JSON value. Returns ValidRecordInput or throws an Error with a user-readable message.
export function parseRecordInput(value: unknown): ValidRecordInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Request body must be an object.");
  const body = value as Record<string, unknown>;
  const dateStr = text(body.dateStr, "Date");
  if (!dateStr || !isValidDateString(dateStr)) {
    throw new Error("Date must use YYYY-MM-DD format.");
  }

  // Headcount is part of the product contract: 1 to 20 workers per record.
  const count = Number(body.personsCount);
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error("The number of workers must be between 1 and 20.");
  if (!Array.isArray(body.personNames) && body.personNames !== undefined) throw new Error("Person names must be an array.");

  // Keep only names within the declared headcount so hidden slots never reach the database.
  const personNames = (body.personNames || []).slice(0, count).map((name, index) => text(name, `Person ${index + 1}`, false, 120) || "");
  // Retain only zero-based indexes inside the current headcount.
  const otherWorkerIndexes = Array.isArray(body.otherWorkerIndexes) ? body.otherWorkerIndexes.filter((index): index is number => Number.isInteger(index) && index >= 0 && index < count) : [];
  const location = text(body.location, "Location", false) || "";
  const customValues = body.customValues;
  if (customValues !== undefined && (customValues === null || typeof customValues !== "object" || Array.isArray(customValues))) {
    throw new Error("Custom values must be an object.");
  }
  // Custom keys must be URL-safe slugs; values are limited in length and serialized size to bound payloads.
  const normalizedCustomValues = customValues ? Object.fromEntries(Object.entries(customValues as Record<string, unknown>).map(([key, item]) => {
    if (!/^[a-z0-9_]{1,32}$/.test(key) || !["string", "number", "boolean"].includes(typeof item) && item !== null) {
      throw new Error("Custom values contain an invalid entry.");
    }
    if (typeof item === "string" && item.length > 500) throw new Error("Custom values are too long.");
    return [key, item as string | number | boolean | null];
  })) : null;
  if (normalizedCustomValues && JSON.stringify(normalizedCustomValues).length > 10_000) throw new Error("Custom values are too large.");

  return {
    dateStr,
    factoryName: text(body.factoryName, "Factory")!,
    supplier: text(body.supplier, "Supplier", false),
    location,
    personsCount: count,
    personNames,
    remarks: text(body.remarks, "Remarks", false, 1000),
    otherWorkerIndexes,
    customValues: normalizedCustomValues,
  };
}
