// Cloudflare Worker API for NexDesk, backed by D1 (the edge replacement for the legacy API).
// Handles Google OAuth and signed session cookies, custom columns, shift records, autocomplete,
// and Google Sheets sync with HMAC signatures and AES-GCM token encryption.

// Runtime bindings and secrets supplied by the Worker environment.
export interface Env {
  DB: D1Database;
  SESSION_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  APP_ORIGIN: string;
}

// Public user shape returned to clients and used for ownership checks.
type User = {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  googleId: string | null;
};
// Generic database row type for loosely typed D1 results.
type Row = Record<string, unknown>;
const encoder = new TextEncoder();
// Canonical spreadsheet columns always written to synced sheets.
const headers = [
  "Record ID",
  "Date",
  "Factory Name",
  "Supplier",
  "Location",
  "Persons",
  "Person Names",
  "Remarks",
];
// Builds a JSON Response with the given status and optional extra headers.
const json = (value: unknown, status = 200, extra: HeadersInit = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...extra },
  });
// Generates a compact 32-char id with hyphens removed for database primary keys.
const id = () => crypto.randomUUID().replaceAll("-", "");
// URL-safe base64 encoder/decoder used for JWT-like payloads and encrypted blobs.
const b64 = (bytes: Uint8Array | string) =>
  btoa(typeof bytes === "string" ? bytes : String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const bytes = (value: string) =>
  Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
// Serializes a hardened session/state cookie (HttpOnly, Secure, SameSite=Lax).
const cookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}; Expires=${new Date(Date.now() + seconds * 1000).toUTCString()}`;

// Computes an HMAC-SHA256 signature for a string using Web Crypto.
async function hmac(value: string, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(value)),
  );
}
// Appends a base64url HMAC signature to a value for tamper detection.
async function signed(value: string, secret: string) {
  return `${value}.${b64(await hmac(value, secret))}`;
}
// Verifies a signed string and returns the original payload, or null when invalid.
async function verify(value: string, secret: string) {
  const [data, sig] = value.split(".");
  return !!data && !!sig && b64(await hmac(data, secret)) === sig ? data : null;
}
// Reads one named cookie value from the request's Cookie header.
function readCookie(request: Request, name: string) {
  return (
    request.headers
      .get("cookie")
      ?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1] || null
  );
}
// Encrypts (default) or decrypts a string with AES-GCM; the key is derived from the secret via SHA-256.
// Ciphertext format: 12-byte IV followed by ciphertext/tag, base64url encoded.
async function crypt(value: string, secret: string, decrypt = false) {
  const material = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(secret),
  );
  const key = await crypto.subtle.importKey("raw", material, "AES-GCM", false, [
    decrypt ? "decrypt" : "encrypt",
  ]);
  if (decrypt) {
    // Split the 12-byte IV prefix from the encrypted payload before decrypting.
    const raw = bytes(value);
    return new TextDecoder().decode(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: raw.slice(0, 12) },
        key,
        raw.slice(12),
      ),
    );
  }
  // Fresh random IV per encryption; prefix it to the ciphertext for decryption.
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      encoder.encode(value),
    ),
  );
  return b64(new Uint8Array([...iv, ...body]));
}
// Resolves the signed-in user from the signed session cookie and D1; returns null if invalid.
async function currentUser(request: Request, env: Env): Promise<User | null> {
  const raw = readCookie(request, "nexdesk_session");
  if (!raw) return null;
  const payload = await verify(raw, env.SESSION_SECRET);
  if (!payload) return null;
  try {
    // Payload holds { sub: userId, exp: expiry timestamp }; reject expired sessions.
    const session = JSON.parse(new TextDecoder().decode(bytes(payload))) as {
      sub: string;
      exp: number;
    };
    if (session.exp < Date.now()) return null;
    return await env.DB.prepare(
      "SELECT id,email,name,image,googleId FROM User WHERE id=?",
    )
      .bind(session.sub)
      .first<User>();
  } catch {
    // Malformed payload or database errors are treated as unauthenticated.
    return null;
  }
}
// Issues a 90-day signed session cookie for the user id.
async function sessionCookie(userId: string, env: Env) {
  return cookie(
    "nexdesk_session",
    await signed(
      b64(JSON.stringify({ sub: userId, exp: Date.now() + 7776000000 })),
      env.SESSION_SECRET,
    ),
    7776000,
  );
}
// Validates a YYYY-MM-DD calendar date string.
const validDate = (value: unknown) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
// Returns the configured frontend origin without a trailing slash.
const origin = (env: Env) => env.APP_ORIGIN.replace(/\/$/, "");
// OAuth scopes requested for profile info, Drive file access, and Sheets editing.
const googleScopes = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/spreadsheets",
].join(" ");

// Builds the Google authorization URL plus a signed state cookie.
// Returns { configured: false } when OAuth credentials are absent.
async function oauthStart(env: Env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET)
    return json({ configured: false, url: null, demoEnabled: false });
  const state = b64(crypto.getRandomValues(new Uint8Array(24)));
  const callback = `${origin(env)}/api/auth/google/callback`;
  // Query params request offline access and consent so a refresh token is returned.
  const query = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: callback,
    response_type: "code",
    scope: googleScopes,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return json(
    {
      configured: true,
      url: `https://accounts.google.com/o/oauth2/v2/auth?${query}`,
      demoEnabled: false,
    },
    200,
    {
      // Store the signed state in a 10-minute cookie for callback validation.
      "set-cookie": cookie(
        "nexdesk_oauth",
        await signed(state, env.SESSION_SECRET),
        600,
      ),
    },
  );
}
// Completes the Google OAuth code exchange, upserts the user and integration tokens,
// and redirects back to the dashboard with a new session cookie.
async function oauthCallback(request: Request, env: Env) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const saved = readCookie(request, "nexdesk_oauth");
  // Helper redirects to the login page with a URL-encoded error message.
  const fail = (message: string) =>
    Response.redirect(
      `${origin(env)}/login?error=${encodeURIComponent(message)}`,
      302,
    );
  // Require a code and a state that matches the signed OAuth cookie.
  if (
    !code ||
    !state ||
    !saved ||
    (await verify(saved, env.SESSION_SECRET)) !== state
  )
    return fail("Invalid OAuth state. Start sign-in again.");
  const token = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${origin(env)}/api/auth/google/callback`,
      grant_type: "authorization_code",
    }),
  });
  if (!token.ok) return fail("Google sign-in failed. Try again.");
  const tokens = (await token.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!tokens.access_token)
    return fail("Google did not return an access token.");
  // Fetch the Google profile to get a stable email and display metadata.
  const profileResponse = await fetch(
    "https://www.googleapis.com/oauth2/v2/userinfo",
    { headers: { authorization: `Bearer ${tokens.access_token}` } },
  );
  if (!profileResponse.ok) return fail("Unable to read your Google profile.");
  const profile = (await profileResponse.json()) as {
    id?: string;
    email?: string;
    name?: string;
    picture?: string;
  };
  if (!profile.email) return fail("Google account has no email.");
  // Find the user by email; create a new row on first sign-in or refresh profile fields.
  let user = await env.DB.prepare(
    "SELECT id,email,name,image,googleId FROM User WHERE email=?",
  )
    .bind(profile.email)
    .first<User>();
  if (!user) {
    user = {
      id: id(),
      email: profile.email,
      name: profile.name || null,
      image: profile.picture || null,
      googleId: profile.id || null,
    };
    await env.DB.prepare(
      "INSERT INTO User (id,email,name,image,googleId,updatedAt) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)",
    )
      .bind(user.id, user.email, user.name, user.image, user.googleId)
      .run();
  } else {
    await env.DB.prepare(
      "UPDATE User SET name=?,image=?,googleId=?,updatedAt=CURRENT_TIMESTAMP WHERE id=?",
    )
      .bind(
        profile.name || user.name,
        profile.picture || user.image,
        profile.id || user.googleId,
        user.id,
      )
      .run();
  }
  // Encrypt sensitive tokens before storing them and keep the previous refresh token
  // when Google omits a new one on re-consent.
  const access = await crypt(tokens.access_token, env.TOKEN_ENCRYPTION_KEY);
  const refresh = tokens.refresh_token
    ? await crypt(tokens.refresh_token, env.TOKEN_ENCRYPTION_KEY)
    : null;
  const expiry = tokens.expires_in
    ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
    : null;
  // Upsert the single integration row per user, preserving the old refresh token if absent.
  const existing = await env.DB.prepare(
    "SELECT id,refreshToken FROM GoogleIntegration WHERE userId=?",
  )
    .bind(user.id)
    .first<{ id: string; refreshToken: string | null }>();
  if (existing)
    await env.DB.prepare(
      "UPDATE GoogleIntegration SET accessToken=?,refreshToken=?,tokenExpiry=?,scopes=?,syncStatus='idle',updatedAt=CURRENT_TIMESTAMP WHERE id=?",
    )
      .bind(
        access,
        refresh || existing.refreshToken,
        expiry,
        tokens.scope || null,
        existing.id,
      )
      .run();
  else
    await env.DB.prepare(
      "INSERT INTO GoogleIntegration (id,userId,accessToken,refreshToken,tokenExpiry,scopes,updatedAt) VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP)",
    )
      .bind(id(), user.id, access, refresh, expiry, tokens.scope || null)
      .run();
  // Redirect to the dashboard and attach the freshly signed session cookie.
  return new Response(null, {
    status: 302,
    headers: {
      location: `${origin(env)}/dashboard?google_connected=true`,
      "set-cookie": await sessionCookie(user.id, env),
    },
  });
}

// Handles CRUD for the signed-in user's custom columns.
// columnId engages single-column DELETE or PUT; otherwise GET lists and POST upserts by key.
async function columns(
  request: Request,
  env: Env,
  user: User,
  columnId?: string,
) {
  // List active columns ordered by their configured display order.
  if (request.method === "GET")
    return json({
      columns: (
        await env.DB.prepare(
          'SELECT * FROM CustomColumn WHERE userId=? AND isDeleted=0 ORDER BY "order" ASC',
        )
          .bind(user.id)
          .all()
      ).results,
    });
  // Soft-delete when the column belongs to the user; report 404 when no row changed.
  if (columnId && request.method === "DELETE") {
    const changed = await env.DB.prepare(
      "UPDATE CustomColumn SET isDeleted=1,updatedAt=CURRENT_TIMESTAMP WHERE id=? AND userId=?",
    )
      .bind(columnId, user.id)
      .run();
    return changed.meta.changes
      ? json({ success: true })
      : json({ error: "Column not found" }, 404);
  }
  // Validate shared fields for both create and update payloads.
  const body = await request.json<Row>();
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const type = typeof body.type === "string" ? body.type.toUpperCase() : "TEXT";
  if (
    !name ||
    name.length > 80 ||
    !["TEXT", "NUMBER", "DATE", "SELECT", "CONFIG"].includes(type)
  )
    return json({ error: "Invalid column." }, 400);
  // Normalize options per type: SELECT stores a JSON string array, CONFIG stores a JSON object.
  let options: string | null = null;
  if (type === "SELECT") {
    const list = Array.isArray(body.options)
      ? body.options.map(String)
      : typeof body.options === "string"
        ? body.options.split(",")
        : [];
    const clean = list.map((x) => x.trim()).filter(Boolean);
    if (clean.length > 50 || clean.some((x) => x.length > 80))
      return json({ error: "Select options are invalid." }, 400);
    options = JSON.stringify(clean);
  } else if (type === "CONFIG") {
    if (!body.options || typeof body.options !== "object" || Array.isArray(body.options))
      return json({ error: "Configuration options are invalid." }, 400);
    const serialized = JSON.stringify(body.options);
    if (serialized.length > 2000) return json({ error: "Configuration options are too large." }, 400);
    options = serialized;
  }
  // Update an existing owned column when a columnId is supplied.
  if (columnId && request.method === "PUT") {
    const changed = await env.DB.prepare(
      'UPDATE CustomColumn SET name=?,type=?,options=?,required=?,"order"=COALESCE(?,"order"),updatedAt=CURRENT_TIMESTAMP WHERE id=? AND userId=?',
    )
      .bind(
        name,
        type,
        options,
        body.required ? 1 : 0,
        Number.isInteger(body.order) ? body.order : null,
        columnId,
        user.id,
      )
      .run();
    return changed.meta.changes
      ? json({ success: true })
      : json({ error: "Column not found" }, 404);
  }
  // Derive a stable snake_case key from the display name; fallback to a timestamped key.
  const key =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32) || `custom_${Date.now()}`;
  // Count existing columns (including soft-deleted) for order and upsert by user+key.
  const count = await env.DB.prepare(
    "SELECT COUNT(*) count FROM CustomColumn WHERE userId=?",
  )
    .bind(user.id)
    .first<{ count: number }>();
  const existing = await env.DB.prepare(
    "SELECT id FROM CustomColumn WHERE userId=? AND key=?",
  )
    .bind(user.id, key)
    .first<{ id: string }>();
  const column = {
    id: existing?.id || id(),
    userId: user.id,
    key,
    name,
    type,
    options,
    required: body.required ? 1 : 0,
    order: count?.count || 0,
  };
  // Reactivate/update the existing key or insert a new column row.
  if (existing)
    await env.DB.prepare(
      "UPDATE CustomColumn SET name=?,type=?,options=?,required=?,isDeleted=0,updatedAt=CURRENT_TIMESTAMP WHERE id=?",
    )
      .bind(name, type, options, column.required, existing.id)
      .run();
  else
    await env.DB.prepare(
      'INSERT INTO CustomColumn (id,userId,key,name,type,options,required,"order",updatedAt) VALUES (?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
    )
      .bind(
        column.id,
        column.userId,
        column.key,
        column.name,
        column.type,
        column.options,
        column.required,
        column.order,
      )
      .run();
  return json({ success: true, column }, 201);
}
// Lists the signed-in user's shift records with filters, pagination, duty-day totals,
// and personnel rows attached to each returned record.
async function listRecords(request: Request, env: Env, user: User) {
  const url = new URL(request.url);
  const params: unknown[] = [user.id];
  let where = " WHERE userId=?";
  // Equality filter for date; LIKE filter for the other text fields; skip "all".
  for (const [column, query] of [
    ["dateStr", "date"],
    ["factoryName", "factoryName"],
    ["supplier", "supplier"],
    ["location", "location"],
  ] as const) {
    const value = url.searchParams.get(query);
    if (!value || value === "all") continue;
    where += ` AND ${column} ${column === "dateStr" ? "=" : "LIKE"} ?`;
    params.push(
      column === "dateStr" ? value : `%${value}%`,
    );
  }
  // Optional inclusive date range bounds on dateStr.
  if (url.searchParams.get("startDate")) {
    where += " AND dateStr>=?";
    params.push(url.searchParams.get("startDate"));
  }
  if (url.searchParams.get("endDate")) {
    where += " AND dateStr<=?";
    params.push(url.searchParams.get("endDate"));
  }
  // Person-name filter uses a subquery against RecordPerson.
  if (url.searchParams.get("personName")) {
    where += " AND id IN (SELECT recordId FROM RecordPerson WHERE name LIKE ?)";
    params.push(`%${url.searchParams.get("personName")}%`);
  }
  // Clamp limit to 1..200 (default 200) and offset to 0..100000.
  const requestedLimit = Number.parseInt(
    url.searchParams.get("limit") || "200",
    10,
  );
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), 200)
    : 200;
  const requestedOffset = Number.parseInt(url.searchParams.get("offset") || "0", 10);
  const offset = Number.isFinite(requestedOffset)
    ? Math.min(Math.max(requestedOffset, 0), 100000)
    : 0;
  // Fetch summary totals and the requested page in one D1 batch.
  const [summaryResult, recordResult] = await env.DB.batch([
    env.DB.prepare(
      `SELECT COUNT(*) total, COALESCE(SUM(personsCount),0) personnel FROM ShiftRecord${where}`,
    ).bind(...params),
    env.DB.prepare(
      `SELECT * FROM ShiftRecord${where} ORDER BY dateStr DESC,createdAt DESC LIMIT ? OFFSET ?`,
    ).bind(...params, limit, offset),
  ]);
  // Rewrite the filter clauses for joined table aliases to compute duty days per worker.
  const dutyWhere = where
    .replace(" WHERE userId=?", " WHERE sr.userId=?")
    .replace(" AND id IN (", " AND sr.id IN (");
  const dutyDays = await env.DB.prepare(
    `SELECT rp.name, COUNT(DISTINCT sr.dateStr) dutyDays FROM RecordPerson rp INNER JOIN ShiftRecord sr ON sr.id=rp.recordId${dutyWhere} GROUP BY rp.name ORDER BY dutyDays DESC,rp.name ASC`,
  )
    .bind(...params)
    .all<{ name: string; dutyDays: number }>();
  const records = recordResult.results as Row[];
  const recordIds = records.map((record) => String(record.id));
  // Fetch all person rows for the page in one query, then group by recordId.
  const people = recordIds.length
    ? await env.DB.prepare(
        `SELECT recordId,personIndex,name FROM RecordPerson WHERE recordId IN (${recordIds.map(() => "?").join(",")}) ORDER BY personIndex`,
      )
        .bind(...recordIds)
        .all<Row>()
    : { results: [] as Row[] };
  const byRecord = new Map<string, Row[]>();
  for (const person of people.results) {
    const peopleForRecord = byRecord.get(String(person.recordId)) || [];
    peopleForRecord.push(person);
    byRecord.set(String(person.recordId), peopleForRecord);
  }
  const summary = (summaryResult.results[0] as Row | undefined) || {};
  // Return pagination metadata, aggregate personnel count, duty days, and enriched records.
  return json({
    total: Number(summary.total || 0),
    offset,
    limit,
    summary: {
      personnel: Number(summary.personnel || 0),
    },
    dutyDays: dutyDays.results.map((entry) => ({
      name: entry.name,
      dutyDays: Number(entry.dutyDays),
    })),
    records: records.map((record) => ({
      ...record,
      persons: byRecord.get(String(record.id)) || [],
    })),
  });
}
// Handles single-record GET/DELETE and record create/update (POST/PUT) with ownership checks,
// worker-duplicate validation, D1 writes, and background Sheets sync via ctx.waitUntil.
async function records(
  request: Request,
  env: Env,
  user: User,
  recordId?: string,
  ctx?: ExecutionContext,
) {
  // GET /api/records/:id returns one owned record plus its ordered worker rows.
  if (request.method === "GET") {
    if (recordId) {
      const record = await env.DB.prepare(
        "SELECT * FROM ShiftRecord WHERE id=? AND userId=?",
      )
        .bind(recordId, user.id)
        .first<Row>();
      if (!record) return json({ error: "Record not found" }, 404);
      const persons = await env.DB.prepare(
        "SELECT personIndex,name FROM RecordPerson WHERE recordId=? ORDER BY personIndex",
      )
        .bind(recordId)
        .all();
      return json({ record: { ...record, persons: persons.results } });
    }
    // GET /api/records lists up to 200 filtered records with their persons attached.
    const u = new URL(request.url);
    const params: unknown[] = [user.id];
    let sql = "SELECT * FROM ShiftRecord WHERE userId=?";
    for (const [c, q] of [
      ["dateStr", "date"],
      ["factoryName", "factoryName"],
      ["supplier", "supplier"],
      ["location", "location"],
    ] as const) {
      const v = u.searchParams.get(q);
      if (v && v !== "all") {
        sql += ` AND ${c} ${c === "dateStr" ? "=" : "LIKE"} ?`;
        params.push(c === "dateStr" ? v : `%${v}%`);
      }
    }
    // Apply optional date-range bounds and person-name subquery filter.
    if (u.searchParams.get("startDate")) {
      sql += " AND dateStr>=?";
      params.push(u.searchParams.get("startDate"));
    }
    if (u.searchParams.get("endDate")) {
      sql += " AND dateStr<=?";
      params.push(u.searchParams.get("endDate"));
    }
    if (u.searchParams.get("personName")) {
      sql += " AND id IN (SELECT recordId FROM RecordPerson WHERE name LIKE ?)";
      params.push(`%${u.searchParams.get("personName")}%`);
    }
    sql += " ORDER BY dateStr DESC,createdAt DESC LIMIT 200";
    const result = await env.DB.prepare(sql)
      .bind(...params)
      .all<Row>();
    // Resolve each record's worker rows individually for the returned page.
    const items = await Promise.all(
      result.results.map(async (r) => ({
        ...r,
        persons: (
          await env.DB.prepare(
            "SELECT personIndex,name FROM RecordPerson WHERE recordId=? ORDER BY personIndex",
          )
            .bind(r.id)
            .all()
        ).results,
      })),
    );
    return json({ total: items.length, records: items });
  }
  // DELETE /api/records/:id removes the record only when owned by the caller.
  if (request.method === "DELETE" && recordId) {
    await env.DB.prepare("DELETE FROM ShiftRecord WHERE id=? AND userId=?")
      .bind(recordId, user.id)
      .run();
    return json({ success: true });
  }
  // Updates require an existing record owned by the caller; enforce tenant isolation.
  if (recordId) {
    const ownedRecord = await env.DB.prepare(
      "SELECT id FROM ShiftRecord WHERE id=? AND userId=?",
    )
      .bind(recordId, user.id)
      .first();
    if (!ownedRecord) return json({ error: "Record not found" }, 404);
  }
  // Validate dates, factory, headcount bounds, and text field limits.
  const body = await request.json<Row>();
  if (
    !validDate(body.dateStr) ||
    !(typeof body.factoryName === "string" && body.factoryName.trim())
  )
    return json({ error: "Invalid record fields" }, 400);
  const count = Number(body.personsCount);
  if (!Number.isInteger(count) || count < 1 || count > 20)
    return json(
      { error: "The number of workers must be between 1 and 20." },
      400,
    );
  if (body.remarks !== undefined && body.remarks !== null && typeof body.remarks !== "string") return json({ error: "Remarks must be text." }, 400);
  if (body.supplier !== undefined && body.supplier !== null && typeof body.supplier !== "string") return json({ error: "Supplier must be text." }, 400);
  const remarks = String(body.remarks || "").trim();
  if (remarks.length > 1000) return json({ error: "Remarks must be 1000 characters or fewer." }, 400);
  const supplier = String(body.supplier || "").trim();
  if (supplier.length > 200) return json({ error: "Supplier must be 200 characters or fewer." }, 400);
  // Normalize worker names: trim, drop blanks, require exactly count unique entries.
  const record = recordId || id();
  const names = Array.isArray(body.personNames)
    ? body.personNames
        .slice(0, count)
        .map(String)
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
  if (names.length !== count || new Set(names).size !== names.length)
    return json({ error: "Select each worker once." }, 400);
  // Reject workers already assigned to another record on the same date for this user.
  const assigned = await env.DB.batch(
    names.map((name) =>
      env.DB.prepare(
        "SELECT rp.name FROM RecordPerson rp INNER JOIN ShiftRecord sr ON sr.id=rp.recordId WHERE sr.userId=? AND sr.dateStr=? AND rp.name=? AND sr.id<>? LIMIT 1",
      ).bind(user.id, String(body.dateStr), name, recordId || ""),
    ),
  );
  if (assigned.some((result) => result.results.length))
    return json({ error: "A selected worker is already assigned on this date." }, 409);
  // Column order matches the ShiftRecord insert/update parameter lists.
  const values = [
    String(body.dateStr),
    `${body.dateStr}T00:00:00.000Z`,
    String(body.factoryName).trim(),
    supplier || null,
    typeof body.location === "string" ? body.location.trim() : "",
    count,
    remarks || null,
    body.customValues ? JSON.stringify(body.customValues) : null,
  ];
  // Update replaces existing worker rows and resets sync status to pending.
  if (recordId) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM RecordPerson WHERE recordId=?").bind(record),
      env.DB.prepare(
        "UPDATE ShiftRecord SET dateStr=?,date=?,factoryName=?,supplier=?,location=?,personsCount=?,remarks=?,customValues=?,syncStatus='pending',updatedAt=CURRENT_TIMESTAMP WHERE id=? AND userId=?",
      ).bind(...values, record, user.id),
    ]);
  } else
    await env.DB.prepare(
      "INSERT INTO ShiftRecord (id,userId,dateStr,date,factoryName,supplier,location,personsCount,remarks,customValues,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)",
    )
      .bind(record, user.id, ...values)
      .run();
  // Insert new worker rows in one batch, assigning 1-based person indexes from the array order.
  if (names.length)
    await env.DB.batch(
      names.map((name, index) =>
        env.DB.prepare(
          "INSERT INTO RecordPerson (id,recordId,personIndex,name) VALUES (?,?,?,?)",
        ).bind(id(), record, index + 1, name),
      ),
    );
  // Trigger Google Sheets sync after responding without blocking the request.
  ctx?.waitUntil(syncAfterMutation(env, user, record));
  return json({ success: true, record: { id: record } }, recordId ? 200 : 201);
}
// Returns up to 10 distinct historical suggestions for one validated field from the user's data.
async function suggestions(request: Request, env: Env, user: User) {
  const url = new URL(request.url);
  const field = url.searchParams.get("field");
  const query = (
    url.searchParams.get("query") ||
    url.searchParams.get("q") ||
    ""
  ).trim();
  if (
    !field ||
    !["factoryName", "supplier", "location", "personName"].includes(field)
  )
    return json({ error: "Invalid field" }, 400);
  // Use a safe column whitelist above; personName needs a join through RecordPerson.
  const result =
    field === "personName"
      ? await env.DB.prepare(
          "SELECT DISTINCT rp.name value FROM RecordPerson rp INNER JOIN ShiftRecord sr ON sr.id=rp.recordId WHERE sr.userId=? AND rp.name LIKE ? ORDER BY rp.name LIMIT 10",
        )
          .bind(user.id, `%${query}%`)
          .all<{ value: string }>()
      : await env.DB.prepare(
          `SELECT DISTINCT ${field} value FROM ShiftRecord WHERE userId=? AND ${field} LIKE ? ORDER BY ${field} LIMIT 10`,
        )
          .bind(user.id, `%${query}%`)
          .all<{ value: string }>();
  return json({ suggestions: result.results.map((entry) => entry.value) });
}
// Aggregates the user's Google integration status, pending/failed counts, and recent audit logs.
async function syncInfo(env: Env, user: User) {
  // Fetch integration, pending/failed counts, and newest 10 audit entries in one batch.
  const integration = await env.DB.prepare(
    "SELECT * FROM GoogleIntegration WHERE userId=?",
  )
    .bind(user.id)
    .first<Row>();
  const [pending, failed, logs] = await env.DB.batch([
    env.DB.prepare(
      "SELECT COUNT(*) count FROM ShiftRecord WHERE userId=? AND syncStatus='pending'",
    ).bind(user.id),
    env.DB.prepare(
      "SELECT COUNT(*) count FROM ShiftRecord WHERE userId=? AND syncStatus='failed'",
    ).bind(user.id),
    env.DB.prepare(
      "SELECT * FROM SyncAuditLog WHERE userId=? ORDER BY createdAt DESC LIMIT 10",
    ).bind(user.id),
  ]);
  return json({
    connected: !!integration?.refreshToken,
    spreadsheetId: integration?.spreadsheetId || null,
    spreadsheetName: integration?.spreadsheetName || "ShiftLog Records",
    sheetTabName: integration?.sheetTabName || "Records",
    syncStatus: integration?.syncStatus || "idle",
    lastSyncAt: integration?.lastSyncAt || null,
    lastError: integration?.lastError || null,
    pendingRecordsCount: (pending.results[0] as Row)?.count || 0,
    failedRecordsCount: (failed.results[0] as Row)?.count || 0,
    auditLogs: logs.results,
  });
}
// Returns a valid Google access token for the user, decrypting the stored access token
// and refreshing it through the refresh token when missing or within 60 seconds of expiry.
async function googleToken(env: Env, user: User) {
  const integration = await env.DB.prepare(
    "SELECT * FROM GoogleIntegration WHERE userId=?",
  )
    .bind(user.id)
    .first<{
      id: string;
      accessToken: string | null;
      refreshToken: string | null;
      tokenExpiry: string | null;
    }>();
  if (!integration?.refreshToken)
    throw new Error("Google integration not connected.");
  let access = integration.accessToken
    ? await crypt(integration.accessToken, env.TOKEN_ENCRYPTION_KEY, true)
    : "";
  // Only use the cached access token when it is decrypted successfully and not near expiry.
  if (
    !access ||
    !integration.tokenExpiry ||
    Date.parse(integration.tokenExpiry) < Date.now() + 60000
  ) {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        refresh_token: await crypt(
          integration.refreshToken,
          env.TOKEN_ENCRYPTION_KEY,
          true,
        ),
        grant_type: "refresh_token",
      }),
    });
    if (!r.ok) throw new Error("Google token refresh failed.");
    const t = (await r.json()) as { access_token: string; expires_in: number };
    access = t.access_token;
    // Encrypt the refreshed access token before persisting it with the new expiry.
    await env.DB.prepare(
      "UPDATE GoogleIntegration SET accessToken=?,tokenExpiry=?,updatedAt=CURRENT_TIMESTAMP WHERE id=?",
    )
      .bind(
        await crypt(access, env.TOKEN_ENCRYPTION_KEY),
        new Date(Date.now() + t.expires_in * 1000).toISOString(),
        integration.id,
      )
      .run();
  }
  return access;
}
// Appends a SyncAuditLog entry, truncating details to 1000 characters.
async function audit(
  env: Env,
  userId: string,
  operation: string,
  status: string,
  details: string,
) {
  await env.DB.prepare(
    "INSERT INTO SyncAuditLog (id,userId,operation,status,details) VALUES (?,?,?,?,?)",
  )
    .bind(id(), userId, operation, status, details.slice(0, 1000))
    .run();
}
// Resolves or creates the user's connected spreadsheet id.
// Reuses an existing integration id, adopts a unique Drive match, or creates a new sheet.
async function ensureSpreadsheet(env: Env, user: User) {
  const integration = await env.DB.prepare(
    "SELECT spreadsheetId FROM GoogleIntegration WHERE userId=?",
  )
    .bind(user.id)
    .first<{ spreadsheetId: string | null }>();
  if (integration?.spreadsheetId) return integration.spreadsheetId;
  const token = await googleToken(env, user),
    title = "ShiftLog Records";
  // Search Drive for an existing spreadsheet with the designated title.
  const found = await fetch(
    `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({ q: `name = '${title}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`, fields: "files(id,name)" })}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  if (!found.ok)
    throw new Error(
      "Unable to search Google Drive for the designated spreadsheet.",
    );
  const files =
    ((await found.json()) as { files?: { id: string; name: string }[] })
      .files || [];
  // Ambiguous matches require manual selection; a unique match is adopted and stored.
  if (files.length > 1)
    throw new Error(
      "Multiple ShiftLog Records spreadsheets found. Choose one in Settings.",
    );
  if (files.length === 1) {
    await env.DB.prepare(
      "UPDATE GoogleIntegration SET spreadsheetId=?,spreadsheetName=?,sheetTabName='Records',syncStatus='idle',updatedAt=CURRENT_TIMESTAMP WHERE userId=?",
    )
      .bind(files[0].id, files[0].name, user.id)
      .run();
    return files[0].id;
  }
  // No match: create a new spreadsheet and initialize its header row with custom column names.
  const columns = await env.DB.prepare(
    'SELECT name FROM CustomColumn WHERE userId=? AND isDeleted=0 AND type<>\'CONFIG\' ORDER BY "order"',
  )
    .bind(user.id)
    .all<{ name: string }>();
  const created = await fetch("https://sheets.googleapis.com/v4/spreadsheets", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      properties: { title },
      sheets: [{ properties: { title: "Records" } }],
    }),
  });
  if (!created.ok) throw new Error("Google Sheets creation failed.");
  const sheet = (await created.json()) as { spreadsheetId: string };
  const headerWrite = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${sheet.spreadsheetId}/values/Records!A1?valueInputOption=USER_ENTERED`,
    {
      method: "PUT",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        values: [[...headers, ...columns.results.map((column) => column.name)]],
      }),
    },
  );
  if (!headerWrite.ok) throw new Error("Unable to initialize the Records tab.");
  // Store the new spreadsheet id and clear stale error state.
  await env.DB.prepare(
    "UPDATE GoogleIntegration SET spreadsheetId=?,spreadsheetName=?,sheetTabName='Records',syncStatus='idle',lastError=NULL,updatedAt=CURRENT_TIMESTAMP WHERE userId=?",
  )
    .bind(sheet.spreadsheetId, title, user.id)
    .run();
  return sheet.spreadsheetId;
}
// Best-effort sync executed after a record mutation; failures are persisted on the record and integration.
async function syncAfterMutation(env: Env, user: User, recordId: string) {
  try {
    await syncRecord(env, user, recordId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Sync failed";
    // Mark both the record and the user's integration as failed with the error message.
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE ShiftRecord SET syncStatus='failed',syncError=?,updatedAt=CURRENT_TIMESTAMP WHERE id=?",
      ).bind(message, recordId),
      env.DB.prepare(
        "UPDATE GoogleIntegration SET syncStatus='error',lastError=?,updatedAt=CURRENT_TIMESTAMP WHERE userId=?",
      ).bind(message, user.id),
    ]);
  }
}
// Synchronizes one owned record to the user's Google Sheet.
// Ensures headers exist, aligns values to the sheet's current header order, updates or
// appends the row by Record ID, and marks the record/integration synced on success.
async function syncRecord(env: Env, user: User, recordId: string) {
  await ensureSpreadsheet(env, user);
  const integration = await env.DB.prepare(
    "SELECT spreadsheetId,sheetTabName FROM GoogleIntegration WHERE userId=?",
  )
    .bind(user.id)
    .first<{ spreadsheetId: string | null; sheetTabName: string | null }>();
  if (!integration?.spreadsheetId) throw new Error("No spreadsheet connected.");
  // Build encoded A1 range prefix and shared JSON auth headers for Sheets calls.
  const token = await googleToken(env, user),
    tab = integration.sheetTabName || "Records",
    range = encodeURIComponent(`${tab}!`),
    auth = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };
  // Load the owned record and its worker/custom-column definitions.
  const record = await env.DB.prepare(
    "SELECT * FROM ShiftRecord WHERE id=? AND userId=?",
  )
    .bind(recordId, user.id)
    .first<Row>();
  if (!record) throw new Error("Record not found.");
  const [people, columns] = await env.DB.batch([
    env.DB.prepare(
      "SELECT name FROM RecordPerson WHERE recordId=? ORDER BY personIndex",
    ).bind(recordId),
    env.DB.prepare(
      'SELECT key,name FROM CustomColumn WHERE userId=? AND isDeleted=0 AND type<>\'CONFIG\' ORDER BY "order"',
    ).bind(user.id),
  ]);
  const wanted = [
    ...headers,
    ...columns.results.map((c: Row) => String(c.name)),
  ];
  // Read existing headers; if empty or missing required ones, append missing headers to row 1.
  const headerResult = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${integration.spreadsheetId}/values/${range}1:1`,
    { headers: auth },
  );
  const body = (await headerResult.json()) as { values?: string[][] };
  let current = body.values?.[0] || [];
  if (!current.length || wanted.some((h) => !current.includes(h))) {
    current = [...new Set([...current, ...wanted])];
    const put = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${integration.spreadsheetId}/values/${range}A1?valueInputOption=USER_ENTERED`,
      {
        method: "PUT",
        headers: auth,
        body: JSON.stringify({ values: [current] }),
      },
    );
    if (!put.ok) throw new Error("Unable to write sheet headers.");
  }
  // Parse stored custom values JSON leniently; malformed historic data becomes an empty map.
  let custom: Record<string, string> = {};
  try {
    custom = record.customValues ? JSON.parse(String(record.customValues)) : {};
  } catch {
    /* malformed historic data remains empty */
  }
  // Map canonical values and custom column values, then project them in current header order.
  const values: Record<string, string> = {
    "Record ID": String(record.id),
    Date: String(record.dateStr),
    "Factory Name": String(record.factoryName),
    Supplier: String(record.supplier || ""),
    Location: String(record.location),
    Persons: String(record.personsCount),
    "Person Names": people.results.map((p: Row) => String(p.name)).join(", "),
    Remarks: String(record.remarks || ""),
  };
  for (const col of columns.results as Row[])
    values[String(col.name)] = custom[String(col.key)] || "";
  const row = current.map((h) => values[h] || "");
  // Look up the record id in column A (skipping the header) to decide update vs append.
  const idResult = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${integration.spreadsheetId}/values/${range}A:A`,
    { headers: auth },
  );
  const ids = ((await idResult.json()) as { values?: string[][] }).values || [];
  const index = ids.findIndex((r, i) => i > 0 && r[0] === record.id);
  // PUT the existing row when found, otherwise POST an append at the end of the table.
  const write =
    index > 0
      ? await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${integration.spreadsheetId}/values/${range}A${index + 1}?valueInputOption=USER_ENTERED`,
          {
            method: "PUT",
            headers: auth,
            body: JSON.stringify({ values: [row] }),
          },
        )
      : await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${integration.spreadsheetId}/values/${range}A1:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
          {
            method: "POST",
            headers: auth,
            body: JSON.stringify({ values: [row] }),
          },
        );
  if (!write.ok) throw new Error("Unable to write record to Google Sheets.");
  // Clear sync errors and stamp lastSync/lastSynced timestamps for record and integration.
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE ShiftRecord SET syncStatus='synced',lastSyncedAt=CURRENT_TIMESTAMP,syncError=NULL,updatedAt=CURRENT_TIMESTAMP WHERE id=?",
    ).bind(recordId),
    env.DB.prepare(
      "UPDATE GoogleIntegration SET syncStatus='synced',lastSyncAt=CURRENT_TIMESTAMP,lastError=NULL,updatedAt=CURRENT_TIMESTAMP WHERE userId=?",
    ).bind(user.id),
  ]);
}
// Attempts to sync up to 50 pending/failed records for the user, continuing past individual
// failures, writes one audit entry, and returns attempted/synced/failed counts.
async function syncAll(env: Env, user: User) {
  const rows = await env.DB.prepare(
    "SELECT id FROM ShiftRecord WHERE userId=? AND syncStatus IN ('pending','failed') ORDER BY dateStr LIMIT 50",
  )
    .bind(user.id)
    .all<{ id: string }>();
  let synced = 0,
    failed = 0;
  for (const r of rows.results)
    try {
      await syncRecord(env, user, r.id);
      synced++;
    } catch (error) {
      failed++;
      // Record the failure message on the record and integration before moving on.
      const message = error instanceof Error ? error.message : "Sync failed";
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE ShiftRecord SET syncStatus='failed',syncError=?,updatedAt=CURRENT_TIMESTAMP WHERE id=?",
        ).bind(message, r.id),
        env.DB.prepare(
          "UPDATE GoogleIntegration SET syncStatus='error',lastError=?,updatedAt=CURRENT_TIMESTAMP WHERE userId=?",
        ).bind(message, user.id),
      ]);
    }
  await audit(
    env,
    user.id,
    "SYNC_RECORD",
    failed ? "WARNING" : "SUCCESS",
    `Synced ${synced}; failed ${failed}`,
  );
  return {
    totalAttempted: rows.results.length,
    syncedCount: synced,
    failedCount: failed,
  };
}
// Imports rows from the connected Google Sheet that are valid and not already present.
// Returns { importedCount }; writes an IMPORT audit log entry afterwards.
async function importSheet(env: Env, user: User) {
  const integration = await env.DB.prepare(
    "SELECT spreadsheetId,sheetTabName FROM GoogleIntegration WHERE userId=?",
  )
    .bind(user.id)
    .first<{ spreadsheetId: string | null; sheetTabName: string | null }>();
  if (!integration?.spreadsheetId) throw new Error("No spreadsheet connected.");
  const token = await googleToken(env, user),
    range = encodeURIComponent(`${integration.sheetTabName || "Records"}!A:ZZ`),
    reply = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${integration.spreadsheetId}/values/${range}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
  if (!reply.ok) throw new Error("Unable to read Google Sheet.");
  const rows = ((await reply.json()) as { values?: string[][] }).values || [];
  if (rows.length < 2) return { importedCount: 0 };
  // Map lowercase header names to column indexes so column order can vary.
  const index = Object.fromEntries(
    rows[0].map((h, i) => [h.trim().toLowerCase(), i]),
  );
  let imported = 0;
  for (const row of rows.slice(1)) {
    // Read standard fields; skip rows whose date is missing or malformed.
    const get = (name: string) => String(row[index[name]] || "").trim(),
      date = get("date"),
      factory = get("factory name") || "Factory";
    if (!validDate(date)) continue;
    // Deduplicate by either the sheet's Record ID or the date+factory+location tuple.
    const existing = await env.DB.prepare(
      "SELECT id FROM ShiftRecord WHERE userId=? AND ((id=? AND ?<>'') OR (dateStr=? AND factoryName=? AND location=?)) LIMIT 1",
    )
      .bind(
        user.id,
        get("record id"),
        get("record id"),
        date,
        factory,
        get("location") || "Location",
      )
      .first();
    if (existing) continue;
    // Derive worker list and clamp headcount to 1..20.
    const recordId = get("record id") || id(),
      names = get("person names")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
      count = Math.min(
        20,
        Math.max(1, Number.parseInt(get("persons"), 10) || names.length || 1),
      );
    // Insert the imported record as already synced.
    await env.DB.prepare(
      "INSERT INTO ShiftRecord (id,userId,dateStr,date,factoryName,supplier,location,personsCount,remarks,syncStatus,lastSyncedAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,'synced',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
    )
      .bind(
        recordId,
        user.id,
        date,
        `${date}T00:00:00.000Z`,
        factory,
        get("supplier") || null,
        get("location") || "Location",
        count,
        get("remarks") || null,
      )
      .run();
    // Insert up to 20 worker rows in a single batch, indexed from 1.
    if (names.length)
      await env.DB.batch(
        names
          .slice(0, 20)
          .map((name, i) =>
            env.DB.prepare(
              "INSERT INTO RecordPerson (id,recordId,personIndex,name) VALUES (?,?,?,?)",
            ).bind(id(), recordId, i + 1, name),
          ),
      );
    imported++;
  }
  await audit(
    env,
    user.id,
    "IMPORT",
    "SUCCESS",
    `Imported ${imported} records from Google Sheets`,
  );
  return { importedCount: imported };
}
// Dispatches Google Sheets integration actions: GET status or POST create_sheet, discover,
// connect_existing, sync_all, and import_sheet; unknown actions return 400.
async function sync(request: Request, env: Env, user: User) {
  if (request.method === "GET") return syncInfo(env, user);
  const body = await request.json<Row>();
  const action = body.action;
  // create_sheet ensures a designated spreadsheet exists (creating one if needed).
  if (action === "create_sheet") {
    const spreadsheetId = await ensureSpreadsheet(env, user);
    return json({ success: true, spreadsheetId, name: "ShiftLog Records", webViewLink: `https://docs.google.com/spreadsheets/d/${spreadsheetId}` });
  }
  // discover searches Drive for spreadsheets matching the escaped title.
  if (action === "discover") {
    const token = await googleToken(env, user);
    const title = String(body.title || "ShiftLog Records").replaceAll(
      "'",
      "\\'",
    );
    const r = await fetch(
      `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({ q: `name = '${title}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`, fields: "files(id,name,webViewLink,createdTime,modifiedTime)" })}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    return json({
      files: ((await r.json()) as { files?: unknown[] }).files || [],
    });
  }
  // connect_existing attaches an already-known spreadsheet id to the user's integration.
  if (action === "connect_existing") {
    if (!body.spreadsheetId)
      return json({ error: "Spreadsheet ID is required" }, 400);
    await env.DB.prepare(
      "UPDATE GoogleIntegration SET spreadsheetId=?,spreadsheetName=?,syncStatus='idle',updatedAt=CURRENT_TIMESTAMP WHERE userId=?",
    )
      .bind(
        String(body.spreadsheetId),
        String(body.name || "Connected Spreadsheet"),
        user.id,
      )
      .run();
    return json({ success: true });
  }
  // sync_all retries pending/failed records; import_sheet pulls new rows from the sheet.
  if (action === "sync_all")
    return json({ success: true, ...(await syncAll(env, user)) });
  if (action === "import_sheet")
    return json({ success: true, ...(await importSheet(env, user)) });
  return json({ error: "Unknown action" }, 400);
}

// Worker fetch entry point: handles CORS preflight, health, OAuth/session routes,
// then requires authentication before routing records, columns, suggestions, and sync.
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Answer CORS preflight reflectively for the calling origin without credentials wildcard.
    if (request.method === "OPTIONS")
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": request.headers.get("origin") || "",
          "Access-Control-Allow-Credentials": "true",
          "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
          "Access-Control-Allow-Headers": "content-type",
        },
      });
    // Public routes that do not require an authenticated user.
    if (url.pathname === "/api/health") return json({ status: "ok" });
    if (url.pathname === "/api/auth/google/url") return oauthStart(env);
    if (url.pathname === "/api/auth/google/callback")
      return oauthCallback(request, env);
    const user = await currentUser(request, env);
    if (url.pathname === "/api/auth/session") return json({ user });
    // Logout clears the session cookie via Max-Age=0 and empty value.
    if (url.pathname === "/api/auth/logout" && request.method === "POST")
      return json({ success: true }, 200, {
        "set-cookie": cookie("nexdesk_session", "", 0),
      });
    // All remaining endpoints require a valid session.
    if (!user) return json({ error: "Unauthorized" }, 401);
    // Match optional id segments for records and custom-columns resources.
    const record = url.pathname.match(/^\/api\/records(?:\/([^/]+))?$/);
    const column = url.pathname.match(/^\/api\/custom-columns(?:\/([^/]+))?$/);
    // Collection GET uses the richer listRecords handler; item/all other methods use records().
    if (record && !record[1] && request.method === "GET")
      return listRecords(request, env, user);
    if (record) return records(request, env, user, record[1], ctx);
    if (column) return columns(request, env, user, column[1]);
    if (url.pathname === "/api/suggestions")
      return suggestions(request, env, user);
    if (url.pathname === "/api/sync") return sync(request, env, user);
    return json({ error: "Not found" }, 404);
  },
} satisfies ExportedHandler<Env>;
