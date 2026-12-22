// Google OAuth and Google Sheets synchronization helpers for the legacy API.
// Builds OAuth URLs, refreshes encrypted tokens, creates and finds spreadsheets,
// pushes individual shift records, and imports sheet rows back into Prisma.

import { google } from "googleapis";
import { prisma } from "./prisma";
import { decryptSecret, encryptSecret } from "./secrets";
import { isValidDateString } from "./record-validation";

// OAuth client credentials and callback URL shared by all Google API calls.
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const GOOGLE_REDIRECT_URI =
  process.env.GOOGLE_REDIRECT_URI || "http://localhost:3000/api/auth/google/callback";

// Least-privilege scopes needed for identity, Drive file access, and Sheets editing.
export const REQUIRED_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/spreadsheets",
];

// Canonical spreadsheet column headers expected in every synced sheet.
export const STANDARD_HEADERS = [
  "Record ID",
  "Date",
  "Factory Name",
  "Supplier",
  "Location",
  "Persons",
  "Person Names",
  "Remarks",
];

// Creates a fresh OAuth2 client configured with the app credentials and callback.
export function getOAuth2Client() {
  return new google.auth.OAuth2(
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI
  );
}

// Builds the Google consent URL requesting offline access so a refresh token is issued.
// Input: optional OAuth state value. Returns the authorization URL string.
export function getAuthUrl(state?: string): string {
  const oauth2Client = getOAuth2Client();
  return oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: REQUIRED_SCOPES,
    state: state || "default_auth",
  });
}

// Loads the user's stored integration, decrypts its tokens, and returns an OAuth client.
// Input: userId. Returns { oauth2Client, integration }; throws when not connected.
export async function getAuthenticatedClient(userId: string) {
  const integration = await prisma.googleIntegration.findUnique({
    where: { userId },
  });

  // A refresh token is mandatory because access tokens expire quickly.
  if (!integration || !integration.refreshToken) {
    throw new Error("Google integration not connected or refresh token missing.");
  }

  const oauth2Client = getOAuth2Client();
  // Seed the client with decrypted credentials; encrypted fields in the DB are never exposed.
  oauth2Client.setCredentials({
    access_token: decryptSecret(integration.accessToken) || undefined,
    refresh_token: decryptSecret(integration.refreshToken),
    expiry_date: integration.tokenExpiry ? integration.tokenExpiry.getTime() : undefined,
  });

  // Handle token refreshing
  // Persist rotated tokens back to the database whenever the client refreshes them.
  oauth2Client.on("tokens", async (tokens) => {
    await prisma.googleIntegration.update({
      where: { userId },
      data: {
        accessToken: tokens.access_token ? encryptSecret(tokens.access_token) : integration.accessToken,
        refreshToken: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : integration.refreshToken,
        tokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : undefined,
      },
    });
  });

  return { oauth2Client, integration };
}

/**
 * Searches user's Google Drive for existing spreadsheets matching the title.
 */
// Inputs: userId and optional spreadsheet title. Returns matching Drive file metadata array.
export async function searchSpreadsheets(userId: string, title = "ShiftLog Records") {
  const { oauth2Client } = await getAuthenticatedClient(userId);
  const drive = google.drive({ version: "v3", auth: oauth2Client });

  // Escaping single quotes in title for Drive query
  const safeTitle = title.replace(/'/g, "\\'");
  const response = await drive.files.list({
    q: `name = '${safeTitle}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`,
    fields: "files(id, name, webViewLink, createdTime, modifiedTime)",
    spaces: "drive",
  });

  return response.data.files || [];
}

/**
 * Creates a brand new Google Spreadsheet with canonical "Records" sheet and headers.
 */
// Inputs: userId and optional spreadsheet title. Persists integration metadata and an audit log;
// returns { spreadsheetId, name, webViewLink }.
export async function createDesignatedSpreadsheet(userId: string, title = "ShiftLog Records") {
  const { oauth2Client } = await getAuthenticatedClient(userId);
  const sheets = google.sheets({ version: "v4", auth: oauth2Client });

  // Retrieve any custom columns for this user to append to the canonical headers
  // CONFIG columns hold app settings rather than sheet data, so they are excluded.
  const customColumns = await prisma.customColumn.findMany({
    where: { userId, isDeleted: false, type: { not: "CONFIG" } },
    orderBy: { order: "asc" },
  });

  const allHeaders = [...STANDARD_HEADERS, ...customColumns.map((c) => c.name)];

  const resource = {
    properties: { title },
    sheets: [
      {
        properties: {
          title: "Records",
          gridProperties: { rowCount: 1000, columnCount: Math.max(allHeaders.length + 5, 20) },
        },
      },
    ],
  };

  const createRes = await sheets.spreadsheets.create({
    requestBody: resource,
  });

  const spreadsheetId = createRes.data.spreadsheetId;
  if (!spreadsheetId) {
    throw new Error("Failed to retrieve spreadsheet ID from Google response.");
  }

  // Insert Header Row with styling
  // Write headers to row 1; USER_ENTERED lets Sheets interpret values like a pasted row.
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: "Records!A1",
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [allHeaders],
    },
  });

  // Update integration in database
  // Record the new spreadsheet id and reset sync error state after successful creation.
  await prisma.googleIntegration.update({
    where: { userId },
    data: {
      spreadsheetId,
      spreadsheetName: title,
      sheetTabName: "Records",
      syncStatus: "synced",
      lastSyncAt: new Date(),
      lastError: null,
    },
  });

  await prisma.syncAuditLog.create({
    data: {
      userId,
      operation: "CREATE_SHEET",
      status: "SUCCESS",
      details: `Created designated spreadsheet: "${title}" (${spreadsheetId})`,
    },
  });

  return { spreadsheetId, name: title, webViewLink: createRes.data.spreadsheetUrl };
}

/**
 * Synchronize a single ShiftRecord to the connected Google Spreadsheet.
 */
// Inputs: userId and recordId. Upserts the row, updates sync status/audit fields, and returns
// { success: true }; on failure marks the record and integration as errored before rethrowing.
export async function syncRecordToSheet(userId: string, recordId: string) {
  try {
    const { oauth2Client, integration } = await getAuthenticatedClient(userId);
    if (!integration.spreadsheetId) {
      throw new Error("No spreadsheet connected for this user.");
    }

    // Scope the record lookup to the owning user and load worker rows in slot order.
    const record = await prisma.shiftRecord.findFirst({
      where: { id: recordId, userId },
      include: { persons: { orderBy: { personIndex: "asc" } } },
    });

    if (!record) throw new Error("Record not found.");

    // Load user custom columns in display order so headers stay aligned with data.
    const customColumns = await prisma.customColumn.findMany({
      where: { userId, isDeleted: false, type: { not: "CONFIG" } },
      orderBy: { order: "asc" },
    });

    const sheets = google.sheets({ version: "v4", auth: oauth2Client });
    const spreadsheetId = integration.spreadsheetId;
    const sheetTabName = integration.sheetTabName || "Records";
    // Quote the tab name and escape embedded single quotes for A1 notation.
    const sheetRange = `'${sheetTabName.replace(/'/g, "''")}'`;

    // Read current headers to map columns accurately
    const headerRes = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${sheetRange}!1:1`,
    });

    // Treat a missing header row as an empty sheet and initialize the full header set.
    let currentHeaders: string[] = headerRes.data.values?.[0] || [];
    if (currentHeaders.length === 0) {
      // Re-initialize headers if empty
      currentHeaders = [...STANDARD_HEADERS, ...customColumns.map((c) => c.name)];
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${sheetRange}!A1`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [currentHeaders] },
      });
    } else {
      // Append any newly added required headers to the end of row 1 before writing data.
      const requiredHeaders = [...STANDARD_HEADERS, ...customColumns.map((column) => column.name)];
      const missingHeaders = requiredHeaders.filter((header) => !currentHeaders.includes(header));
      if (missingHeaders.length > 0) {
        currentHeaders = [...currentHeaders, ...missingHeaders];
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${sheetRange}!A1`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [currentHeaders] },
        });
      }
    }

    // Build row values
    // Join available worker names and parse stored custom field JSON safely.
    const personNamesStr = record.persons.map((p) => p.name).filter(Boolean).join(", ");
    let customMap: Record<string, string> = {};
    if (record.customValues) {
      try {
        customMap = JSON.parse(record.customValues);
      } catch {
        // ignore
        // Malformed JSON is treated as no custom values so the sync can continue.
      }
    }

    // Map canonical field names to values before aligning them to actual sheet headers.
    const rowData: Record<string, string | number> = {
      "Record ID": record.id,
      "Date": record.dateStr,
      "Factory Name": record.factoryName,
      "Supplier": record.supplier || "",
      "Location": record.location,
      "Persons": record.personsCount,
      "Person Names": personNamesStr,
      Remarks: record.remarks || "",
    };

    // Add custom fields
    for (const col of customColumns) {
      rowData[col.name] = customMap[col.key] || "";
    }

    // Map row according to actual sheet headers
    const rowValues = currentHeaders.map((header) => String(rowData[header] ?? ""));

    // Check if record already exists in sheet by looking at Record ID column (Column A)
    const idColumnRes = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${sheetRange}!A:A`,
    });

    // Scan column A for the record id; index 0 is the header row, values are 1-based.
    const idRows = idColumnRes.data.values || [];
    let existingRowIndex = -1;
    for (let i = 1; i < idRows.length; i++) {
      if (idRows[i][0] === record.id) {
        existingRowIndex = i + 1; // 1-based index
        break;
      }
    }

    if (existingRowIndex > 0) {
      // Update existing row
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${sheetRange}!A${existingRowIndex}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [rowValues] },
      });
    } else {
      // Append new row
      await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: `${sheetRange}!A1`,
        valueInputOption: "USER_ENTERED",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: [rowValues] },
      });
    }

    // Mark as synchronized in database
    // Clear any previous sync error after both the sheet write and status update succeed.
    await prisma.shiftRecord.update({
      where: { id: record.id },
      data: {
        syncStatus: "synced",
        lastSyncedAt: new Date(),
        syncError: null,
      },
    });

    await prisma.googleIntegration.update({
      where: { userId },
      data: {
        syncStatus: "synced",
        lastSyncAt: new Date(),
        lastError: null,
      },
    });

    return { success: true };
  } catch (error: unknown) {
    // Capture the error message, persist failure state for the record and integration, then rethrow.
    const errorMsg = error instanceof Error ? error.message : "Sync failed";
    await prisma.shiftRecord.update({
      where: { id: recordId },
      data: {
        syncStatus: "failed",
        syncError: errorMsg,
      },
    });

    await prisma.googleIntegration.update({
      where: { userId },
      data: {
        syncStatus: "error",
        lastError: errorMsg,
      },
    });

    throw error;
  }
}

/**
 * Reads existing spreadsheet rows and imports missing records into the database.
 */
// Input: userId. Reads the connected sheet, imports rows whose date is valid and don't already
// exist for the user, logs an IMPORT audit entry, and returns { importedCount } (or a message).
export async function importFromSheet(userId: string) {
  const { oauth2Client, integration } = await getAuthenticatedClient(userId);
  if (!integration.spreadsheetId) {
    throw new Error("No spreadsheet connected.");
  }

  const sheets = google.sheets({ version: "v4", auth: oauth2Client });
  const spreadsheetId = integration.spreadsheetId;
  const sheetTabName = integration.sheetTabName || "Records";
  // Quote the tab name and escape embedded single quotes for A1 notation.
  const sheetRange = `'${sheetTabName.replace(/'/g, "''")}'`;

  // Read columns A-Z from the data tab; row 0 is assumed to contain headers.
  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${sheetRange}!A:Z`,
  });

  const rows = response.data.values || [];
  if (rows.length < 2) {
    return { importedCount: 0, message: "No data rows found in sheet." };
  }

  // Build a lowercase header-name to column-index map so column order can vary.
  const headers = rows[0].map((h: string) => h.trim());
  const headerMap: Record<string, number> = {};
  headers.forEach((h: string, idx: number) => {
    headerMap[h.toLowerCase()] = idx;
  });

  // Resolve standard column indexes; undefined means the header is absent in the sheet.
  const idCol = headerMap["record id"];
  const dateCol = headerMap["date"];
  const factoryCol = headerMap["factory name"];
  const supplierCol = headerMap["supplier"];
  const locCol = headerMap["location"];
  const personsCol = headerMap["persons"];
  const namesCol = headerMap["person names"];
  const remarksCol = headerMap["remarks"];
  const customColumns = await prisma.customColumn.findMany({
    where: { userId, isDeleted: false, type: { not: "CONFIG" } },
    select: { key: true, name: true },
  });

  let importedCount = 0;

  // Process each data row, skipping blank rows, invalid dates, and existing records.
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.length === 0) continue;

    // Extract trimmed cell values with defaults for missing optional columns.
    const rowRecordId = idCol !== undefined ? String(row[idCol] || "").trim() : "";
    const rowDateStr = dateCol !== undefined ? String(row[dateCol] || "").trim() : "";
    const rowFactory = factoryCol !== undefined ? String(row[factoryCol] || "").trim() : "Factory 1";
    const rowSupplier = supplierCol !== undefined ? String(row[supplierCol] || "").trim() : "";
    const rowLocation = locCol !== undefined ? String(row[locCol] || "").trim() : "Floor";
    const rowPersonsCount = personsCol !== undefined ? parseInt(String(row[personsCol]), 10) || 1 : 1;
    const rowNamesStr = namesCol !== undefined ? String(row[namesCol] || "").trim() : "";
    const rowRemarks = remarksCol !== undefined ? String(row[remarksCol] || "").trim() : null;
    const customValues = Object.fromEntries(
      customColumns.flatMap((column) => {
        const columnIndex = headerMap[column.name.toLowerCase()];
        const value = columnIndex === undefined ? "" : String(row[columnIndex] || "").trim();
        return value ? [[column.key, value]] : [];
      })
    );

    // Skip rows without a valid YYYY-MM-DD date.
    if (!isValidDateString(rowDateStr)) continue;

    // Check if record already exists in database
    // Prefer the sheet's Record ID; fall back to matching user + date + factory.
    let existing = null;
    if (rowRecordId) {
      existing = await prisma.shiftRecord.findFirst({
        where: { id: rowRecordId, userId },
      });
    }

    if (!existing) {
      existing = await prisma.shiftRecord.findFirst({
        where: {
          userId,
          dateStr: rowDateStr,
          factoryName: rowFactory,
        },
      });
    }

    if (existing) {
      // Record already exists; avoid duplicate
      continue;
    }

    // Split person names
    // Comma-separated names become numbered person rows; clamp the headcount to 1..20.
    const names = rowNamesStr
      ? rowNamesStr.split(",").map((n) => n.trim()).filter(Boolean)
      : [];

    // Normalize to UTC midnight to match records created through the API.
    const validDate = new Date(`${rowDateStr}T00:00:00.000Z`);

    await prisma.shiftRecord.create({
      data: {
        userId,
        dateStr: rowDateStr,
        date: validDate,
        factoryName: rowFactory,
        supplier: rowSupplier || null,
        location: rowLocation,
        personsCount: Math.min(Math.max(rowPersonsCount, 1), 20),
        remarks: rowRemarks || null,
        customValues: Object.keys(customValues).length > 0 ? JSON.stringify(customValues) : null,
        syncStatus: "synced",
        lastSyncedAt: new Date(),
        persons: {
          create: names.map((name, i) => ({
            personIndex: i + 1,
            name,
          })),
        },
      },
    });

    importedCount++;
  }

  // Record the import run in the audit log and return the number of created records.
  await prisma.syncAuditLog.create({
    data: {
      userId,
      operation: "IMPORT",
      status: "SUCCESS",
      details: `Imported ${importedCount} records from Google Sheets`,
    },
  });

  return { importedCount };
}
