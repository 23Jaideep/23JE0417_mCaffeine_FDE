# Complete updated file contents
All paths below are relative to the repository root. Each section contains the complete file, not a diff.
## `supabase/schema.sql`

```sql
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_creator BOOLEAN NOT NULL DEFAULT FALSE,
  is_approver BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id BIGSERIAL PRIMARY KEY,
  po_number TEXT NOT NULL UNIQUE,
  po_date DATE NOT NULL,
  vendor_name TEXT NOT NULL,
  total_paise BIGINT NOT NULL CHECK (total_paise > 0),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED')),
  creator_id INTEGER NOT NULL REFERENCES users(id),
  pdf_path TEXT,
  extraction_method TEXT CHECK (extraction_method IN ('text_layer','manual')),
  reject_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS po_line_items (
  id BIGSERIAL PRIMARY KEY,
  po_id BIGINT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  sku TEXT,
  description TEXT NOT NULL,
  qty NUMERIC NOT NULL CHECK (qty > 0),
  unit_price_paise BIGINT NOT NULL CHECK (unit_price_paise > 0),
  line_total_paise BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS po_actions (
  id BIGSERIAL PRIMARY KEY,
  po_id BIGINT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  actor_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK (action IN ('SUBMIT','APPROVE','REJECT','RESUBMIT')),
  remark TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_creator_id ON purchase_orders(creator_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON purchase_orders(status);
CREATE INDEX IF NOT EXISTS idx_po_actions_actor_id ON po_actions(actor_id);
CREATE INDEX IF NOT EXISTS idx_po_actions_po_id ON po_actions(po_id);
CREATE OR REPLACE FUNCTION prevent_po_action_mutation() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'po_actions is append-only'; END; $$;
DROP TRIGGER IF EXISTS po_actions_append_only ON po_actions;
CREATE TRIGGER po_actions_append_only BEFORE UPDATE OR DELETE ON po_actions FOR EACH ROW EXECUTE FUNCTION prevent_po_action_mutation();

```

## `src/lib/access.ts`

```typescript
import { db } from "@/lib/db";
import type { User } from "@/lib/auth";

// Permission rule: creators can read only their own POs; approvers can read SUBMITTED POs and POs on which they have an action-history row.
export async function canAccessPO(poId: string | number, user: User) {
  const result = await db.query(
    `SELECT p.id FROM purchase_orders p
     WHERE p.id = $1 AND (
       p.creator_id = $2 OR
       ($3 = TRUE AND (p.status = 'SUBMITTED' OR EXISTS (
         SELECT 1 FROM po_actions a WHERE a.po_id = p.id AND a.actor_id = $2
       )))
     )`, [poId, user.id, user.is_approver]
  );
  return (result.rowCount ?? 0) > 0;
}

```

## `src/lib/auth.ts`

```typescript

import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { NextResponse } from "next/server";

export type User = {
  id: number;
  username: string;
  is_creator: boolean;
  is_approver: boolean;
};

function getSecret() {
  const value = process.env.JWT_SECRET;

  if (!value || value.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters");
  }

  return new TextEncoder().encode(value);
}

// Creates a signed JWT and stores it in an HTTP-only cookie.
export async function createSession(user: User) {
  const token = await new SignJWT({
    id: user.id,
    username: user.username,
    is_creator: user.is_creator,
    is_approver: user.is_approver,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("8h")
    .sign(getSecret());

  const cookieStore = await cookies();

  cookieStore.set("session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 8 * 60 * 60,
  });
}

// Reads and verifies the current login session.
export async function getCurrentUser(): Promise<User | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get("session")?.value;

  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, getSecret());

    return {
      id: Number(payload.id),
      username: String(payload.username),
      is_creator: Boolean(payload.is_creator),
      is_approver: Boolean(payload.is_approver),
    };
  } catch {
    return null;
  }
}

// Central authentication check for protected API routes.
export async function requireUser() {
  const user = await getCurrentUser();

  if (!user) {
    return {
      user: null,
      response: NextResponse.json(
        { error: "Authentication required" },
        { status: 401 }
      ),
    };
  }

  return { user, response: null };
}

// Central role checks.
export function requireCreator(user: User) {
  return user.is_creator;
}

export function requireApprover(user: User) {
  return user.is_approver;
}

```

## `src/lib/db.ts`

```typescript

import { Pool } from "pg";

// Reuse one connection pool instead of creating
// a new database connection for every request.
const globalForPg = globalThis as typeof globalThis & {
  pgPool?: Pool;
};

export const db =
  globalForPg.pgPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 2,
  });

if (process.env.NODE_ENV !== "production") {
  globalForPg.pgPool = db;
}

```

## `src/lib/logger.ts`

```typescript
import type { NextRequest } from "next/server";
import type { User } from "@/lib/auth";
export function logError(message: string, error: unknown, request?: NextRequest, user?: User | null) {
  const entry = { timestamp: new Date().toISOString(), level: "error", message, path: request?.nextUrl.pathname ?? "unknown", user_id: user?.id ?? null, error: error instanceof Error ? error.message : String(error) };
  console.error(JSON.stringify(entry));
}
export function logInfo(message: string, request?: NextRequest, user?: User | null) {
  console.info(JSON.stringify({ timestamp: new Date().toISOString(), level: "info", message, path: request?.nextUrl.pathname ?? "unknown", user_id: user?.id ?? null }));
}

```

## `src/lib/pdf-extract.ts`

```typescript
import pdf from "pdf-parse";
import { parseDate, parseMoney, validatePO } from "@/lib/po-validation";
import { isReadablePDFText, unreadablePDFMessage } from "@/lib/pdf-readability";

export type ExtractedItem = { sku: string; description: string; qty: number; unit_price_paise: number; line_total_paise: number };

export async function extractPOFromPDF(buffer: Buffer) {
  const parsed = await pdf(buffer);
  const text = String(parsed.text ?? "").replace(/\r\n?/g, "\n");
  if (!isReadablePDFText(text)) {
    return { readable: false as const, message: unreadablePDFMessage, extraction_method: "manual" as const };
  }
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const header = text.match(/(?:PO\s*Number|P\.?O\.?\s*#|Order\s*No\.?|Purchase\s*Order\s*No\.?|Purchase\s*Order\s*Number)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/-]*\d[A-Z0-9/-]*)/i);
  const poNumber = header?.[1] ?? "";
  const dateLabel = text.match(/(?:PO\s*Date|Order\s*Date)\s*[:#-]?\s*([^\n]+)/i);
  const dateFallback = text.match(/\b(\d{1,2}[-/. ]\d{1,2}[-/. ]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})\b/);
  const dateSource = (dateLabel?.[1] ?? dateFallback?.[1] ?? "").trim();
  const dateToken = dateSource.match(/\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[-/. ]\d{1,2}[-/. ]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}/)?.[0] ?? dateSource.split(/[|]/)[0];
  const poDate = parseDate(dateToken) ?? "";
  const vendorIndex = lines.findIndex((line) => /^Vendor\s*:/i.test(line));
  let vendorName = "";
  if (vendorIndex >= 0) vendorName = lines[vendorIndex].replace(/^Vendor\s*:\s*/i, "").split(/\b(?:Delivery|Payment)\b/i)[0].trim();
  const totalMatches = [...text.matchAll(/\b(?:PO\s*TOTAL|Grand\s*Total|Total)\b\s*[:\-]?\s*(?:₹|INR\s*|Rs\.?\s*)?([\d,]+(?:\.\d{1,2})?)/gi)];
  const totalPaise = totalMatches.length ? parseMoney(totalMatches[totalMatches.length - 1][1]) : null;

  const items: ExtractedItem[] = [];
  const row = /^([A-Z]{2}-\d+)\s+(.+?)\s+(\d+(?:\.\d+)?)\s+(?:₹|INR\s*|Rs\.?\s*)?([\d,]+(?:\.\d{1,2})?)\s+(?:₹|INR\s*|Rs\.?\s*)?([\d,]+(?:\.\d{1,2})?)$/i;
  for (const line of lines) {
    const match = line.match(row);
    if (match) {
      const unit = parseMoney(match[4]); const amount = parseMoney(match[5]);
      if (unit !== null && amount !== null) items.push({ sku: match[1], description: match[2].trim(), qty: Number(match[3]), unit_price_paise: unit, line_total_paise: amount });
      continue;
    }
    if (items.length && !/^(?:SKU|Item|Description|Qty|Quantity|Unit|Price|Amount|Subtotal|Tax|PO\s*TOTAL|Grand\s*Total|Total|Vendor|Delivery|Payment|PO\s*Date|Order\s*Date)\b/i.test(line) && !/^\d/.test(line) && !/^[A-Z]{2}-\d+/.test(line)) {
      items[items.length - 1].description += ` ${line}`;
    }
  }
  const fields = { po_number: poNumber, po_date: poDate, vendor_name: vendorName, total_paise: totalPaise ?? 0 };
  const checks = validatePO({ ...fields, items });
  return { readable: true as const, extraction_method: "text_layer" as const, fields, items, checks, text_preview: text.slice(0, 4000) };
}

```

## `src/lib/pdf-readability.ts`

```typescript
export const unreadablePDFMessage="This PDF can't be read automatically (scanned or garbled). Please enter details manually.";
export function isReadablePDFText(text:string){const count=text.trim().length;const ratio=(text.match(/[A-Za-z0-9 .,:₹/-]/g)||[]).length/Math.max(text.length,1);return count>=40&&ratio>=0.85&&/(purchase\s*order|\btotal\b|\bqty\b|\bpo\b)/i.test(text);}

```

## `src/lib/po-validation.ts`

```typescript
export type POError = { field: string; message: string };
export type LineItemInput = {
  sku?: string | null;
  description?: string;
  qty: number | string;
  unit_price_paise: number | string;
  line_total_paise?: number | string | null;
};
export type POInput = {
  po_number?: string;
  po_date?: string;
  vendor_name?: string;
  total_paise?: number | string;
  items?: LineItemInput[];
};

export function parseMoney(value: string | number | null | undefined): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (value == null) return null;
  let s = String(value).trim().replace(/^(?:₹|INR\s*|Rs\.?\s*)/i, "").replace(/\s/g, "");
  if (!s || !/^[\d,]+(?:\.\d{1,2})?$/.test(s)) return null;
  const [whole, fraction = ""] = s.split(".");
  const digits = whole.replace(/,/g, "");
  if (!/^\d+$/.test(digits)) return null;
  // Accept standard grouping and Indian 3,2,2 grouping, but reject malformed commas.
  if (whole.includes(",") && !/^(?:\d{1,3}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+)$/.test(whole)) return null;
  const rupees = Number(digits);
  const paise = Number((fraction + "00").slice(0, 2));
  const result = rupees * 100 + paise;
  return Number.isSafeInteger(result) ? result : null;
}

export function parseDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const s = value.trim();
  let y: number, m: number, d: number;
  let match = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) { y = +match[1]; m = +match[2]; d = +match[3]; }
  else {
    match = s.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})$/);
    if (match) { d = +match[1]; m = +match[2]; y = +match[3]; }
    else {
      match = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/);
      if (!match) return null;
      d = +match[1]; y = +match[3];
      const month = match[2].toLowerCase();
      const months = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
      m = months.findIndex((v) => month.startsWith(v)) + 1;
      if (!m) return null;
    }
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y.toString().padStart(4,"0")}-${String(m).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
}

export function validatePO(input: POInput) {
  const errors: POError[] = [];
  const warnings: string[] = [];
  const add = (field: string, message: string) => errors.push({ field, message });
  if (!input.po_number?.trim()) add("po_number", "PO number is required");
  const parsedDate = parseDate(input.po_date);
  if (!parsedDate || parsedDate !== input.po_date) add("po_date", "Enter a valid date in YYYY-MM-DD format");
  if (!input.vendor_name?.trim()) add("vendor_name", "Vendor name is required");
  const total = typeof input.total_paise === "number" ? input.total_paise : Number(input.total_paise);
  if (!Number.isSafeInteger(total) || total <= 0) add("total_paise", "Total must be a positive integer amount in paise");

  const items = Array.isArray(input.items) ? input.items : [];
  let calculated = 0;
  if (!items.length) warnings.push("Line items not checked");
  items.forEach((item, index) => {
    const prefix = `items.${index}`;
    const qty = Number(item.qty);
    const unit = Number(item.unit_price_paise);
    if (!Number.isFinite(qty) || qty <= 0) add(`${prefix}.qty`, "Quantity must be greater than zero");
    if (!Number.isSafeInteger(unit) || unit <= 0) add(`${prefix}.unit_price_paise`, "Unit price must be a positive integer amount in paise");
    if (!item.description?.trim()) add(`${prefix}.description`, "Description is required");
    if (Number.isFinite(qty) && qty > 0 && Number.isSafeInteger(unit) && unit > 0) {
      const expected = Math.round(qty * unit);
      if (!Number.isSafeInteger(expected) || expected <= 0) add(`${prefix}.line_total_paise`, "Calculated line total is invalid");
      else {
        calculated += expected;
        if (item.line_total_paise !== undefined && item.line_total_paise !== null && item.line_total_paise !== "") {
          const supplied = Number(item.line_total_paise);
          if (!Number.isSafeInteger(supplied) || Math.abs(supplied - expected) > 100) add(`${prefix}.line_total_paise`, "Line total does not match quantity × unit price (₹1 tolerance)");
        }
      }
    }
  });
  const totalsMatch = items.length > 0 && Number.isSafeInteger(total) && Math.abs(calculated - total) <= 100;
  if (items.length && Number.isSafeInteger(total) && !totalsMatch) add("total_paise", "PO total does not match the sum of line items (₹1 tolerance)");
  return { errors, warnings, calculated_total_paise: calculated, totals_match: totalsMatch };
}

// Structural draft checks permit arithmetic mismatches to be saved and corrected before submission.
export function validateDraftShape(input: POInput): POError[] {
  const errors: POError[] = [];
  if (!input.po_number?.trim()) errors.push({ field: "po_number", message: "PO number is required" });
  if (!input.po_date || parseDate(input.po_date) !== input.po_date) errors.push({ field: "po_date", message: "Enter a valid ISO date (YYYY-MM-DD)" });
  if (!input.vendor_name?.trim()) errors.push({ field: "vendor_name", message: "Vendor name is required" });
  const total = Number(input.total_paise);
  if (!Number.isSafeInteger(total) || total <= 0) errors.push({ field: "total_paise", message: "Total must be a positive integer amount in paise" });
  (input.items ?? []).forEach((item, index) => {
    if (!item.description?.trim()) errors.push({ field: `items.${index}.description`, message: "Description is required" });
    if (!Number.isFinite(Number(item.qty)) || Number(item.qty) <= 0) errors.push({ field: `items.${index}.qty`, message: "Quantity must be greater than zero" });
    if (!Number.isSafeInteger(Number(item.unit_price_paise)) || Number(item.unit_price_paise) <= 0) errors.push({ field: `items.${index}.unit_price_paise`, message: "Unit price must be a positive integer amount in paise" });
    if (item.line_total_paise !== undefined && item.line_total_paise !== null && item.line_total_paise !== "" && !Number.isSafeInteger(Number(item.line_total_paise))) errors.push({ field: `items.${index}.line_total_paise`, message: "Line total must be an integer amount in paise" });
  });
  return errors;
}

```

## `src/lib/storage.ts`

```typescript
function getConfig(){
 const raw=process.env.SUPABASE_URL;const key=process.env.SUPABASE_SERVICE_ROLE_KEY;const bucket=process.env.SUPABASE_STORAGE_BUCKET||"po-pdfs";
 if(!raw||!key)throw new Error("Supabase storage is not configured");
 const base=raw.replace(/\/rest\/v1\/?$/i,"").replace(/\/$/,"");
 return {base,key,bucket};
}
function headers(key:string,extra:Record<string,string>={}){return {apikey:key,Authorization:`Bearer ${key}`,...extra};}
export async function uploadPDF(path:string,file:Buffer){const {base,key,bucket}=getConfig();const r=await fetch(`${base}/storage/v1/object/${bucket}/${path}`,{method:"POST",headers:headers(key,{"Content-Type":"application/pdf","x-upsert":"false"}),body:new Uint8Array(file)});if(!r.ok)throw new Error(`Storage upload failed (${r.status})`);}
export async function createSignedPDFUrl(path:string){const {base,key,bucket}=getConfig();const r=await fetch(`${base}/storage/v1/object/sign/${bucket}/${path}`,{method:"POST",headers:headers(key,{"Content-Type":"application/json"}),body:JSON.stringify({expiresIn:300})});if(!r.ok)throw new Error(`Signed URL request failed (${r.status})`);const data=await r.json();return `${base}/storage/v1${data.signedURL}`;}
export async function downloadPDF(path:string){const {base,key,bucket}=getConfig();const r=await fetch(`${base}/storage/v1/object/${bucket}/${path}`,{headers:headers(key)});if(!r.ok)throw new Error(`PDF download failed (${r.status})`);return Buffer.from(await r.arrayBuffer());}

```

## `src/app/api/health/route.ts`

```typescript
import { NextRequest,NextResponse } from "next/server";
import { db } from "@/lib/db";
import { logError } from "@/lib/logger";
export async function GET(req:NextRequest){
 try{
  await db.query("SELECT 1");let storage="not_configured";
  if(process.env.SUPABASE_URL&&process.env.SUPABASE_SERVICE_ROLE_KEY&&process.env.SUPABASE_STORAGE_BUCKET){try{const base=process.env.SUPABASE_URL.replace(/\/rest\/v1\/?$/i,"").replace(/\/$/,"");const r=await fetch(`${base}/storage/v1/bucket/${process.env.SUPABASE_STORAGE_BUCKET}`,{headers:{apikey:process.env.SUPABASE_SERVICE_ROLE_KEY,Authorization:`Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`},signal:AbortSignal.timeout(3000)});storage=r.ok?"connected":"unavailable";}catch{storage="unavailable";}}
  return NextResponse.json({status:"ok",database:"connected",storage});
 }catch(error){logError("Health check failed",error,req);return NextResponse.json({status:"error",database:"unavailable"},{status:503});}
}

```

## `src/app/api/pos/route.ts`

```typescript
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { logError } from "@/lib/logger";
import { validateDraftShape } from "@/lib/po-validation";
export async function GET(req: NextRequest) {
  const { user, response } = await requireUser(); if (response || !user) return response!;
  try {
    const result = await db.query(`SELECT p.*,u.username AS creator_name FROM purchase_orders p JOIN users u ON u.id=p.creator_id WHERE p.creator_id=$1 OR ($2=TRUE AND (p.status='SUBMITTED' OR EXISTS(SELECT 1 FROM po_actions a WHERE a.po_id=p.id AND a.actor_id=$1))) ORDER BY p.created_at DESC`, [user.id,user.is_approver]);
    return NextResponse.json({ pos: result.rows });
  } catch(error) { logError("List POs failed",error,req,user); return NextResponse.json({ error: "Unable to load purchase orders" }, { status: 500 }); }
}
export async function POST(req: NextRequest) {
  const { user, response } = await requireUser(); if (response || !user) return response!;
  if (!user.is_creator) return NextResponse.json({ error: "Creator access required" }, { status: 403 });
  let client;
  try {
    const body = await req.json();
    if (!Array.isArray(body.items)) body.items = [];
    const shapeErrors = validateDraftShape(body);
    if (shapeErrors.length) return NextResponse.json({ error: "Please correct the required fields", errors: shapeErrors }, { status: 400 });
    client = await db.connect(); await client.query("BEGIN");
    const result = await client.query(`INSERT INTO purchase_orders(po_number,po_date,vendor_name,total_paise,creator_id,extraction_method) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [body.po_number.trim(),body.po_date,body.vendor_name.trim(),body.total_paise,user.id,body.extraction_method === "text_layer" ? "text_layer" : "manual"]);
    const po = result.rows[0];
    for (const item of body.items ?? []) await client.query(`INSERT INTO po_line_items(po_id,sku,description,qty,unit_price_paise,line_total_paise) VALUES($1,$2,$3,$4,$5,$6)`, [po.id,item.sku || null,item.description.trim(),item.qty,item.unit_price_paise,(item.line_total_paise === undefined || item.line_total_paise === null || item.line_total_paise === "" ? Math.round(Number(item.qty)*Number(item.unit_price_paise)) : Number(item.line_total_paise))]);
    await client.query("COMMIT"); return NextResponse.json({ po }, { status: 201 });
  } catch(error: any) {
    if (client) await client.query("ROLLBACK");
    if (error?.code === "23505") return NextResponse.json({ error: "This PO number already exists" }, { status: 409 });
    logError("Create PO failed",error,req,user); return NextResponse.json({ error: "Unable to create purchase order" }, { status: 500 });
  } finally { client?.release(); }
}

// Permission map: GET visibility filter is line 8; POST creator-role guard is line 14.

```

## `src/app/api/pos/extract-upload/route.ts`

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { extractPOFromPDF } from "@/lib/pdf-extract";
import { logError } from "@/lib/logger";
import { db } from "@/lib/db";
export const runtime = "nodejs";
export async function POST(req: NextRequest) {
  const { user, response } = await requireUser(); if (response || !user) return response!;
  if (!user.is_creator) return NextResponse.json({ error: "Creator access required" }, { status: 403 });
  try {
    const form = await req.formData(); const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "PDF file is required" }, { status: 400 });
    if (file.size < 1 || file.size > 5 * 1024 * 1024) return NextResponse.json({ error: "PDF must be between 1 byte and 5 MB" }, { status: 400 });
    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.subarray(0, 5).toString() !== "%PDF-") return NextResponse.json({ error: "Invalid PDF file" }, { status: 400 });
    const extracted = await extractPOFromPDF(buffer);
    if (extracted.readable && extracted.fields.po_number) {
      const duplicate = await db.query("SELECT 1 FROM purchase_orders WHERE po_number=$1", [extracted.fields.po_number]);
      if (duplicate.rowCount) {
        extracted.checks.errors.push({ field: "po_number", message: "This PO number already exists" });
        return NextResponse.json({ ...extracted, duplicate: true, duplicate_message: "This PO number already exists" });
      }
    }
    return NextResponse.json(extracted);
  } catch (error) { logError("PDF upload extraction failed", error, req, user); return NextResponse.json({ error: "Unable to read this PDF. Enter the details manually." }, { status: 500 }); }
}

// Permission map: one-off extraction creator-role guard is line 9; no PO is stored by this endpoint.

```

## `src/app/api/pos/[id]/route.ts`

```typescript
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { validateDraftShape } from "@/lib/po-validation";
import { canAccessPO } from "@/lib/access";
import { logError } from "@/lib/logger";
type Context = { params: Promise<{ id: string }> };
export async function GET(req: NextRequest, context: Context) {
  const { user, response } = await requireUser(); if (response || !user) return response!;
  const { id } = await context.params;
  try {
    // Permission check: creator-owned, or approver with a submitted PO / prior decision action (src/lib/access.ts).
    if (!(await canAccessPO(id,user))) return NextResponse.json({ error: "PO not found" }, { status: 404 });
    const result = await db.query("SELECT p.*,u.username AS creator_name FROM purchase_orders p JOIN users u ON u.id=p.creator_id WHERE p.id=$1",[id]);
    if (!result.rowCount) return NextResponse.json({ error: "PO not found" }, { status: 404 });
    const [items,actions] = await Promise.all([db.query("SELECT * FROM po_line_items WHERE po_id=$1 ORDER BY id",[id]),db.query("SELECT a.*,u.username AS actor_name FROM po_actions a JOIN users u ON u.id=a.actor_id WHERE a.po_id=$1 ORDER BY a.created_at",[id])]);
    return NextResponse.json({ po: result.rows[0],items: items.rows,actions: actions.rows });
  } catch(error) { logError("Get PO failed",error,req,user); return NextResponse.json({ error: "Unable to load purchase order" }, { status: 500 }); }
}
export async function PATCH(req: NextRequest, context: Context) {
  const { user,response } = await requireUser(); if(response || !user) return response!;
  if(!user.is_creator) return NextResponse.json({error:"Creator access required"},{status:403});
  const {id}=await context.params; let client;
  try {
    const body=await req.json();
    if(!Array.isArray(body.items)) return NextResponse.json({error:"Line items must be an array"},{status:400});
    const shapeErrors=validateDraftShape(body);
    if(shapeErrors.length) return NextResponse.json({error:"Please correct the required fields",errors:shapeErrors},{status:400});
    client=await db.connect(); await client.query("BEGIN");
    const current=await client.query("SELECT * FROM purchase_orders WHERE id=$1 AND creator_id=$2 FOR UPDATE",[id,user.id]);
    if(!current.rowCount){await client.query("ROLLBACK");return NextResponse.json({error:"PO not found"},{status:404});}
    if(!["DRAFT","REJECTED"].includes(current.rows[0].status)){await client.query("ROLLBACK");return NextResponse.json({error:"Only draft or rejected POs can be edited"},{status:409});}
    await client.query("UPDATE purchase_orders SET po_number=$1,po_date=$2,vendor_name=$3,total_paise=$4,extraction_method=$5,updated_at=NOW() WHERE id=$6",[body.po_number.trim(),body.po_date,body.vendor_name.trim(),body.total_paise,body.extraction_method === "text_layer" ? "text_layer" : "manual",id]);
    await client.query("DELETE FROM po_line_items WHERE po_id=$1",[id]);
    for(const item of body.items??[]) await client.query("INSERT INTO po_line_items(po_id,sku,description,qty,unit_price_paise,line_total_paise) VALUES($1,$2,$3,$4,$5,$6)",[id,item.sku||null,item.description.trim(),item.qty,item.unit_price_paise,(item.line_total_paise === undefined || item.line_total_paise === null || item.line_total_paise === "" ? Math.round(Number(item.qty)*Number(item.unit_price_paise)) : Number(item.line_total_paise))]);
    await client.query("COMMIT"); return NextResponse.json({success:true});
  } catch(error:any){if(client)await client.query("ROLLBACK");if(error?.code==="23505")return NextResponse.json({error:"This PO number already exists"},{status:409});logError("Edit PO failed",error,req,user);return NextResponse.json({error:"Unable to update purchase order"},{status:500});}
  finally{client?.release();}
}

// Permission map: GET shared-access check is line 13 (policy in src/lib/access.ts:4-15); PATCH creator-role guard is line 22 and ownership lock is line 28.

```

## `src/app/api/pos/[id]/submit/route.ts`

```typescript
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { validatePO } from "@/lib/po-validation";
import { logError } from "@/lib/logger";
type Context = { params: Promise<{ id: string }> };
export async function POST(req: NextRequest, context: Context) {
  const { user, response } = await requireUser(); if (response || !user) return response!;
  if (!user.is_creator) return NextResponse.json({ error: "Creator access required" }, { status: 403 });
  const { id } = await context.params; let client;
  try {
    client = await db.connect();
    await client.query("BEGIN");
    const found = await client.query("SELECT * FROM purchase_orders WHERE id=$1 AND creator_id=$2 FOR UPDATE", [id,user.id]);
    if (!found.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "PO not found" }, { status: 404 }); }
    const po = found.rows[0];
    if (!["DRAFT","REJECTED"].includes(po.status)) { await client.query("ROLLBACK"); return NextResponse.json({ error: "PO cannot be submitted in its current status" }, { status: 409 }); }
    const rows = await client.query("SELECT sku,description,qty,unit_price_paise,line_total_paise FROM po_line_items WHERE po_id=$1 ORDER BY id", [id]);
    const validation = validatePO({ po_number: po.po_number, po_date: String(po.po_date).slice(0,10), vendor_name: po.vendor_name, total_paise: Number(po.total_paise), items: rows.rows });
    if (!po.pdf_path) validation.errors.push({ field: "pdf_path", message: "A PDF must be uploaded before submission" });
    if (validation.errors.length) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Please fix the validation errors before submitting", errors: validation.errors, warnings: validation.warnings, checks: validation }, { status: 400 }); }
    const action = po.status === "REJECTED" ? "RESUBMIT" : "SUBMIT";
    await client.query("UPDATE purchase_orders SET status='SUBMITTED',reject_reason=NULL,updated_at=NOW() WHERE id=$1", [id]);
    await client.query("INSERT INTO po_actions(po_id,actor_id,action,remark) VALUES($1,$2,$3,$4)", [id,user.id,action,action === "RESUBMIT" ? "Resubmitted after changes" : "Submitted for approval"]);
    await client.query("COMMIT"); return NextResponse.json({ success: true, status: "SUBMITTED", warnings: validation.warnings });
  } catch (error) { if(client) await client.query("ROLLBACK"); logError("Submit PO failed",error,req,user); return NextResponse.json({ error: "Unable to submit PO" }, { status: 500 }); }
  finally { client?.release(); }
}

// Permission map: creator-role guard is line 9; ownership is enforced by the locked SELECT on line 14.

```

## `src/app/api/pos/[id]/decision/route.ts`

```typescript
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { logError } from "@/lib/logger";
type Context = { params: Promise<{ id: string }> };
export async function POST(req: NextRequest, context: Context) {
  const { user, response } = await requireUser(); if (response || !user) return response!;
  if (!user.is_approver) return NextResponse.json({ error: "Approver access required" }, { status: 403 });
  const { id } = await context.params; let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const decision = body.decision; const reason = String(body.reason ?? "").trim();
  if (!["APPROVE","REJECT"].includes(decision)) return NextResponse.json({ error: "Invalid decision" }, { status: 400 });
  if (decision === "REJECT" && !reason) return NextResponse.json({ error: "A rejection reason is required" }, { status: 400 });
  let client;
  try {
    client = await db.connect();
    await client.query("BEGIN"); const result = await client.query("SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE", [id]);
    if (!result.rowCount) { await client.query("ROLLBACK"); return NextResponse.json({ error: "PO not found" }, { status: 404 }); }
    const po = result.rows[0];
    if (Number(po.creator_id) === user.id) { await client.query("ROLLBACK"); return NextResponse.json({ error: "You cannot approve or reject your own PO" }, { status: 403 }); }
    if (po.status !== "SUBMITTED") { await client.query("ROLLBACK"); return NextResponse.json({ error: "Only submitted POs can be decided" }, { status: 409 }); }
    const status = decision === "APPROVE" ? "APPROVED" : "REJECTED";
    await client.query("UPDATE purchase_orders SET status=$1,reject_reason=$2,updated_at=NOW() WHERE id=$3", [status,decision === "REJECT" ? reason : null,id]);
    await client.query("INSERT INTO po_actions(po_id,actor_id,action,remark) VALUES($1,$2,$3,$4)", [id,user.id,decision,decision === "REJECT" ? reason : "Approved"]);
    await client.query("COMMIT"); return NextResponse.json({ success: true,status });
  } catch(error) { if(client) await client.query("ROLLBACK"); logError("PO decision failed",error,req,user); return NextResponse.json({ error: "Unable to process decision" }, { status: 500 }); }
  finally { client?.release(); }
}

// Permission map: approver-role guard is line 8; self-approval prohibition is line 20.

```

## `src/app/api/pos/[id]/extract/route.ts`

```typescript
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { canAccessPO } from "@/lib/access";
import { downloadPDF } from "@/lib/storage";
import { extractPOFromPDF } from "@/lib/pdf-extract";
import { logError } from "@/lib/logger";
type Context={params:Promise<{id:string}>};
export const runtime="nodejs";
export async function POST(req:NextRequest,context:Context){
 const {user,response}=await requireUser();if(response||!user)return response!;const {id}=await context.params;
 try{
  // Permission check: creator-owned, or approver with a submitted PO / prior decision action (src/lib/access.ts).
  if(!(await canAccessPO(id,user)))return NextResponse.json({error:"PO not found"},{status:404});
  const result=await db.query("SELECT pdf_path FROM purchase_orders WHERE id=$1",[id]);if(!result.rowCount||!result.rows[0].pdf_path)return NextResponse.json({error:"PDF not found"},{status:404});
  const buffer=await downloadPDF(result.rows[0].pdf_path);return NextResponse.json(await extractPOFromPDF(buffer));
 }catch(error){logError("Stored PDF extraction failed",error,req,user);return NextResponse.json({error:"Unable to extract PDF text"},{status:500});}
}

// Permission map: extraction shared-access check is line 14 (policy in src/lib/access.ts:4-15).

```

## `src/app/api/pos/[id]/pdf/route.ts`

```typescript
import { NextRequest,NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { canAccessPO } from "@/lib/access";
import { uploadPDF,createSignedPDFUrl } from "@/lib/storage";
import { logError } from "@/lib/logger";
type Context={params:Promise<{id:string}>};
export async function POST(req:NextRequest,context:Context){
 const {user,response}=await requireUser();if(response||!user)return response!;if(!user.is_creator)return NextResponse.json({error:"Creator access required"},{status:403});const {id}=await context.params;
 try{
  const po=await db.query("SELECT * FROM purchase_orders WHERE id=$1 AND creator_id=$2",[id,user.id]);if(!po.rowCount)return NextResponse.json({error:"PO not found"},{status:404});
  if(!["DRAFT","REJECTED"].includes(po.rows[0].status))return NextResponse.json({error:"PDF can only be changed for draft or rejected POs"},{status:409});
  const form=await req.formData();const file=form.get("file");if(!(file instanceof File))return NextResponse.json({error:"PDF file is required"},{status:400});if(file.size<1||file.size>5*1024*1024)return NextResponse.json({error:"PDF must be between 1 byte and 5 MB"},{status:400});
  const buffer=Buffer.from(await file.arrayBuffer());if(buffer.subarray(0,5).toString()!=="%PDF-")return NextResponse.json({error:"Invalid PDF file"},{status:400});
  const path=`${id}/${randomUUID()}.pdf`;await uploadPDF(path,buffer);await db.query("UPDATE purchase_orders SET pdf_path=$1,updated_at=NOW() WHERE id=$2",[path,id]);return NextResponse.json({success:true,pdf_path:path});
 }catch(error){logError("PDF upload failed",error,req,user);return NextResponse.json({error:"Unable to upload PDF"},{status:500});}
}
export async function GET(req:NextRequest,context:Context){
 const {user,response}=await requireUser();if(response||!user)return response!;const {id}=await context.params;
 try{
  // Permission check: creator-owned, or approver with a submitted PO / prior decision action (src/lib/access.ts).
  if(!(await canAccessPO(id,user)))return NextResponse.json({error:"PDF not found"},{status:404});
  const result=await db.query("SELECT pdf_path FROM purchase_orders WHERE id=$1",[id]);if(!result.rowCount||!result.rows[0].pdf_path)return NextResponse.json({error:"PDF not found"},{status:404});
  const url=await createSignedPDFUrl(result.rows[0].pdf_path);return NextResponse.json({url,expires_in_seconds:300});
 }catch(error){logError("Signed PDF URL failed",error,req,user);return NextResponse.json({error:"Unable to access PDF"},{status:500});}
}

// Permission map: upload creator-role guard is line 10 and owner filter is line 12; download shared-access check is line 23 (policy in src/lib/access.ts:4-15).

```

## `src/app/api/auth/login/route.ts`

```typescript

import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { createSession } from "@/lib/auth";
import { logError } from "@/lib/logger";

export async function POST(req: NextRequest) {
  try {
    const { username, password } = await req.json();

    if (!username || !password) {
      return NextResponse.json(
        { error: "Username and password are required" },
        { status: 400 }
      );
    }

    // Find the user using a parameterized SQL query.
    const result = await db.query(
      `SELECT id, username, password_hash,
              is_creator, is_approver
       FROM users
       WHERE username = $1`,
      [username]
    );

    const user = result.rows[0];

    // Compare the submitted password with the stored hash.
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return NextResponse.json(
        { error: "Invalid username or password" },
        { status: 401 }
      );
    }

    await createSession(user);

    return NextResponse.json({
      message: "Login successful",
      user: {
        id: user.id,
        username: user.username,
        is_creator: user.is_creator,
        is_approver: user.is_approver,
      },
    });
  } catch (error) {
    logError("Login failed", error, req);

    return NextResponse.json(
      { error: "Unable to log in" },
      { status: 500 }
    );
  }
}

```

## `src/app/globals.css`

```css
:root {
  --background: #ffffff;
  --foreground: #171717;
}

@media (prefers-color-scheme: dark) {
  :root {
    --background: #0a0a0a;
    --foreground: #ededed;
  }
}

html {
  height: 100%;
}

html,
body {
  max-width: 100vw;
  overflow-x: hidden;
}

body {
  min-height: 100%;
  display: flex;
  flex-direction: column;
  color: var(--foreground);
  background: var(--background);
  font-family: Arial, Helvetica, sans-serif;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

* {
  box-sizing: border-box;
  padding: 0;
  margin: 0;
}

a {
  color: inherit;
  text-decoration: none;
}

@media (prefers-color-scheme: dark) {
  html {
    color-scheme: dark;
  }
}
input.invalid, textarea.invalid { border: 1px solid #c62828 !important; background: #fff5f5; }
input, textarea, button { font: inherit; }
label { display: flex; flex-direction: column; gap: 6px; margin: 8px 0; }
button { margin: 6px; padding: 8px 12px; cursor: pointer; }
button:disabled { opacity: .5; cursor: not-allowed; }
table th, table td { border-bottom: 1px solid #ddd; padding: 8px; text-align: left; }

```

## `src/types/pdf-parse.d.ts`

```typescript

declare module "pdf-parse" {
  function pdf(
    data: Buffer
  ): Promise<{
    text: string;
    numpages: number;
  }>;

  export default pdf;
}

```

## `src/app/page.tsx`

```tsx
"use client";
import { useEffect,useMemo,useState } from "react";
type User={id:number;username:string;is_creator:boolean;is_approver:boolean};
type Item={sku:string;description:string;qty:string;unit_price:string;line_total:string};
type PO={id:number;po_number:string;po_date:string;vendor_name:string;total_paise:number;status:string;pdf_path:string|null;reject_reason:string|null;creator_id:number;creator_name?:string;extraction_method?:string};
const blank:Item={sku:"",description:"",qty:"1",unit_price:"",line_total:""};
const money=(paise:number)=>new Intl.NumberFormat("en-IN",{style:"currency",currency:"INR"}).format(paise/100);
const displayDate=(date:string)=>{const d=new Date(`${String(date).slice(0,10)}T00:00:00`);return Number.isNaN(d.getTime())?date:d.toLocaleDateString("en-GB");};
export default function Home(){
 const [user,setUser]=useState<User|null>(null),[username,setUsername]=useState("creator1"),[password,setPassword]=useState("Creator@123"),[pos,setPos]=useState<PO[]>([]),[selected,setSelected]=useState<any>(null),[message,setMessage]=useState(""),[loading,setLoading]=useState(false);
 const [poNumber,setPoNumber]=useState(""),[poDate,setPoDate]=useState(new Date().toISOString().slice(0,10)),[vendor,setVendor]=useState(""),[total,setTotal]=useState(""),[items,setItems]=useState<Item[]>([{...blank}]),[editingId,setEditingId]=useState<number|null>(null),[extractionMethod,setExtractionMethod]=useState<"manual"|"text_layer">("manual"),[warnings,setWarnings]=useState<string[]>([]),[fieldErrors,setFieldErrors]=useState<Record<string,string>>({}),[rejectOpen,setRejectOpen]=useState(false),[rejectReason,setRejectReason]=useState("");
 async function loadPOs(){const r=await fetch("/api/pos");if(r.ok)setPos((await r.json()).pos||[]);}
 async function check(){const r=await fetch("/api/auth/me");if(r.ok){const d=await r.json();setUser(d.user);await loadPOs();}}
 useEffect(()=>{check();},[]);
 const computed=useMemo(()=>items.reduce((sum,x)=>sum+Math.round(Number(x.qty||0)*Number(x.unit_price||0)*100),0),[items]);
 const selectedHasErrors=!!selected&&(!selected.po.po_number?.trim()||!selected.po.vendor_name?.trim()||!selected.po.pdf_path||!Number.isSafeInteger(Number(selected.po.total_paise))||Number(selected.po.total_paise)<=0||selected.items.some((x:any)=>Number(x.qty)<=0||!Number.isSafeInteger(Number(x.unit_price_paise))||Number(x.unit_price_paise)<=0||!x.description?.trim()||Math.abs(Number(x.line_total_paise)-Math.round(Number(x.qty)*Number(x.unit_price_paise)) )>100)||(selected.items.length>0&&Math.abs(selected.items.reduce((a:number,x:any)=>a+Math.round(Number(x.qty)*Number(x.unit_price_paise)),0)-Number(selected.po.total_paise))>100));
 function reset(){setPoNumber("");setPoDate(new Date().toISOString().slice(0,10));setVendor("");setTotal("");setItems([{...blank}]);setEditingId(null);setExtractionMethod("manual");setWarnings([]);setFieldErrors({});}
 function setItem(i:number,k:keyof Item,v:string){setItems(old=>old.map((x,n)=>n===i?{...x,[k]:v}:x));}
 async function login(e:React.FormEvent){e.preventDefault();setLoading(true);try{const r=await fetch("/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password})});const d=await r.json();if(!r.ok)throw Error(d.error);setUser(d.user);await loadPOs();setMessage("Signed in");}catch(e:any){setMessage(e.message);}finally{setLoading(false);}}
 async function logout(){await fetch("/api/auth/logout",{method:"POST"});setUser(null);setPos([]);setSelected(null);}
 async function extract(file:File){const f=new FormData();f.append("file",file);const r=await fetch("/api/pos/extract-upload",{method:"POST",body:f});const d=await r.json();if(!r.ok)throw Error(d.error);if(!d.readable){setWarnings([d.message]);setExtractionMethod("manual");setMessage(d.message);return;}setPoNumber(d.fields.po_number||"");setPoDate(d.fields.po_date||new Date().toISOString().slice(0,10));setVendor(d.fields.vendor_name||"");setTotal(String((d.fields.total_paise||0)/100));setItems((d.items||[]).map((x:any)=>({sku:x.sku||"",description:x.description,qty:String(x.qty),unit_price:(x.unit_price_paise/100).toFixed(2),line_total:(x.line_total_paise/100).toFixed(2)})).concat([]));if(!d.items?.length)setItems([{...blank}]);setExtractionMethod("text_layer");setWarnings(d.checks?.warnings||[]);setFieldErrors(Object.fromEntries((d.checks?.errors||[]).map((x:any)=>[x.field,x.message])));setMessage(d.duplicate?"This PO number already exists":"Text extracted. Review and correct every field before saving.");}
 async function save(e:React.FormEvent){e.preventDefault();setMessage("");setFieldErrors({});const body={po_number:poNumber,po_date:poDate,vendor_name:vendor,total_paise:Math.round(Number(total)*100),extraction_method:extractionMethod,items:items.filter(x=>x.description.trim()).map(x=>({sku:x.sku,description:x.description,qty:Number(x.qty),unit_price_paise:Math.round(Number(x.unit_price)*100),line_total_paise:x.line_total?Math.round(Number(x.line_total)*100):Math.round(Number(x.qty)*Number(x.unit_price)*100)}))};try{const r=await fetch(editingId?`/api/pos/${editingId}`:"/api/pos",{method:editingId?"PATCH":"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const d=await r.json();if(!r.ok){setFieldErrors(Object.fromEntries((d.errors||[]).map((x:any)=>[x.field,x.message])));throw Error(d.error||"Unable to save draft");}const id=editingId||d.po.id;if(!editingId)setEditingId(Number(id));const fileInput=document.getElementById("pdf-file") as HTMLInputElement;const file=fileInput?.files?.[0];if(file){const f=new FormData();f.append("file",file);const up=await fetch(`/api/pos/${id}/pdf`,{method:"POST",body:f});const ud=await up.json();if(!up.ok)throw Error(ud.error);fileInput.value="";}setMessage("Draft saved");reset();await loadPOs();await openPO(id);}catch(e:any){setMessage(e.message);}}
 async function openPO(id:number){const r=await fetch(`/api/pos/${id}`);const d=await r.json();if(!r.ok){setMessage(d.error);return;}setSelected(d);}
 function edit(){const p=selected.po;setPoNumber(p.po_number);setPoDate(String(p.po_date).slice(0,10));setVendor(p.vendor_name);setTotal((Number(p.total_paise)/100).toFixed(2));setExtractionMethod(p.extraction_method||"manual");setItems(selected.items.map((x:any)=>({sku:x.sku||"",description:x.description,qty:String(x.qty),unit_price:(Number(x.unit_price_paise)/100).toFixed(2),line_total:(Number(x.line_total_paise)/100).toFixed(2)})));setEditingId(Number(p.id));window.scrollTo({top:0,behavior:"smooth"});}
 async function submit(id:number){const r=await fetch(`/api/pos/${id}/submit`,{method:"POST"});const d=await r.json();if(!r.ok){setFieldErrors(Object.fromEntries((d.errors||[]).map((x:any)=>[x.field,x.message])));setMessage(d.error||"Submit failed");return;}setMessage("Submitted for approval");await loadPOs();await openPO(id);}
 async function decide(decision:"APPROVE"|"REJECT"){if(!selected)return;if(decision==="REJECT"){setRejectOpen(true);return;}await sendDecision("APPROVE","");}
 async function sendDecision(decision:"APPROVE"|"REJECT",reason:string){const id=Number(selected.po.id);const r=await fetch(`/api/pos/${id}/decision`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({decision,reason})});const d=await r.json();if(!r.ok){setMessage(d.error);return;}setRejectOpen(false);setRejectReason("");setMessage(`PO ${d.status.toLowerCase()}`);await loadPOs();await openPO(id);}
 async function openPDF(id:number){const r=await fetch(`/api/pos/${id}/pdf`);const d=await r.json();if(!r.ok){setMessage(d.error);return;}window.open(d.url,"_blank","noopener,noreferrer");}
 if(!user)return <main style={s.page}><section style={s.card}><h1>PEP Brands · PO Approval</h1><form onSubmit={login}><label>Username<input value={username} onChange={e=>setUsername(e.target.value)}/></label><label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)}/></label><button disabled={loading}>{loading?"Signing in…":"Login"}</button></form><p>{message}</p><small>Demo accounts: creator1, creator2, approver1, lead1</small></section></main>;
 return <main style={s.page}><header style={s.header}><div><h1>PEP Brands</h1><p>Purchase Order Approval</p></div><div>{user.username} · {user.is_creator?"Creator":""} {user.is_approver?"Approver":""} <button onClick={logout}>Logout</button></div></header>{message&&<p style={s.notice}>{message}</p>}
 {user.is_creator&&<section style={s.card}><h2>{editingId?"Edit PO":"Create purchase order draft"}</h2><form onSubmit={save}><div style={s.grid}><label>PO number<input className={fieldErrors.po_number?"invalid":""} value={poNumber} onChange={e=>setPoNumber(e.target.value)} required/><small>{fieldErrors.po_number}</small></label><label>PO date<input className={fieldErrors.po_date?"invalid":""} type="date" value={poDate} onChange={e=>setPoDate(e.target.value)} required/><small>{fieldErrors.po_date}</small></label><label>Vendor<input className={fieldErrors.vendor_name?"invalid":""} value={vendor} onChange={e=>setVendor(e.target.value)} required/><small>{fieldErrors.vendor_name}</small></label><label>PO total (₹)<input className={fieldErrors.total_paise?"invalid":""} value={total} onChange={e=>setTotal(e.target.value)} required/><small>{fieldErrors.total_paise}</small></label></div><label>Upload PDF (max 5 MB)<input id="pdf-file" type="file" accept="application/pdf,.pdf" onChange={async e=>{const f=e.target.files?.[0];if(f)try{await extract(f);}catch(err:any){setMessage(err.message);}}}/></label><label>Extraction method <span style={{display:"inline-block",padding:"3px 9px",borderRadius:20,background:"#edf2f7"}}>{extractionMethod}</span><select value={extractionMethod} onChange={e=>setExtractionMethod(e.target.value as "manual"|"text_layer")}><option value="text_layer">Text layer (reviewed extracted data)</option><option value="manual">Manual entry</option></select></label>{warnings.map(w=><p key={w} style={s.warning}>{w}</p>)}{items.every(x=>!x.description.trim())&&<p style={s.warning}>Line items not checked</p>}<h3>Line items</h3>{items.map((x,i)=><div style={s.item} key={i}><input placeholder="SKU" value={x.sku} onChange={e=>setItem(i,"sku",e.target.value)}/><input placeholder="Description" value={x.description} onChange={e=>setItem(i,"description",e.target.value)}/><input className={fieldErrors[`items.${i}.qty`]?"invalid":""} placeholder="Qty" type="number" step="0.001" value={x.qty} onChange={e=>setItem(i,"qty",e.target.value)}/><input className={fieldErrors[`items.${i}.unit_price_paise`]?"invalid":""} placeholder="Unit price ₹" value={x.unit_price} onChange={e=>setItem(i,"unit_price",e.target.value)}/><input className={fieldErrors[`items.${i}.line_total_paise`]?"invalid":""} placeholder="Line total ₹" value={x.line_total||((Number(x.qty)*Number(x.unit_price)).toFixed(2))} onChange={e=>setItem(i,"line_total",e.target.value)}/><button type="button" onClick={()=>setItems(old=>old.filter((_,n)=>n!==i))}>Remove</button>{["qty","unit_price_paise","line_total_paise","description"].map(k=>fieldErrors[`items.${i}.${k}`]&&<small key={k} style={s.error}>{fieldErrors[`items.${i}.${k}`]}</small>)}</div>)}<button type="button" onClick={()=>setItems(old=>[...old,{...blank}])}>Add line</button><p>Calculated lines total: <b>{money(computed)}</b></p><button type="submit">{editingId?"Save changes":"Save draft"}</button>{editingId&&<button type="button" onClick={reset}>Cancel</button>}</form></section>}
 <section style={s.card}><h2>{user.is_approver?"Approver queue / accessible POs":"Your purchase orders"}</h2><button onClick={loadPOs}>Refresh</button>{pos.map(p=><div style={s.row} key={p.id}><div><b>{p.po_number}</b><p>{p.vendor_name} · {money(Number(p.total_paise))}</p><small>{p.status} · {p.creator_name} · {displayDate(p.po_date)}</small></div><button onClick={()=>openPO(p.id)}>Open</button></div>)}</section>
 {selected&&<section style={s.card}><h2>{selected.po.po_number}</h2><p>{selected.po.vendor_name} · {displayDate(selected.po.po_date)} · {selected.po.status}</p><p>Total: {money(Number(selected.po.total_paise))} · Extraction: {selected.po.extraction_method||"manual"}</p>{selected.po.reject_reason&&<p style={s.warning}>Rejected: {selected.po.reject_reason}</p>}{selected.items.length===0&&<p style={s.warning}>Line items not checked</p>}<table style={s.table}><thead><tr><th>SKU</th><th>Description</th><th>Qty</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>{selected.items.map((it:any)=><tr key={it.id}><td>{it.sku}</td><td>{it.description}</td><td>{it.qty}</td><td>{money(Number(it.unit_price_paise))}</td><td>{money(Number(it.line_total_paise))}</td></tr>)}</tbody></table>{selected.po.pdf_path&&<button onClick={()=>openPDF(Number(selected.po.id))}>Open PDF</button>}{user.is_creator&&Number(selected.po.creator_id)===user.id&&["DRAFT","REJECTED"].includes(selected.po.status)&&<><button onClick={edit}>Edit</button><button disabled={selectedHasErrors||Object.keys(fieldErrors).length>0} onClick={()=>submit(Number(selected.po.id))}>{selected.po.status==="REJECTED"?"Resubmit":"Submit for approval"}</button></>}{user.is_approver&&Number(selected.po.creator_id)!==user.id&&selected.po.status==="SUBMITTED"&&<><button onClick={()=>decide("APPROVE")}>Approve</button><button onClick={()=>decide("REJECT")}>Reject</button></>}<h3>Action history</h3>{selected.actions.map((a:any)=><p key={a.id}>{a.action} · {a.actor_name} · {new Date(a.created_at).toLocaleString("en-IN")} · {a.remark}</p>)}<button onClick={()=>setSelected(null)}>Close</button></section>}
 {rejectOpen&&<div style={s.modal}><div style={s.modalBody}><h2>Reject purchase order</h2><label>Reason<textarea value={rejectReason} onChange={e=>setRejectReason(e.target.value)} rows={4}/></label><button onClick={()=>sendDecision("REJECT",rejectReason)} disabled={!rejectReason.trim()}>Confirm rejection</button><button onClick={()=>setRejectOpen(false)}>Cancel</button></div></div>}
 </main>;
}
const s:Record<string,React.CSSProperties>={page:{maxWidth:1100,margin:"auto",padding:24,fontFamily:"Arial,sans-serif",color:"#182230"},card:{border:"1px solid #ddd",borderRadius:12,padding:20,marginBottom:20},header:{display:"flex",justifyContent:"space-between",alignItems:"center",borderBottom:"1px solid #ddd",paddingBottom:16,marginBottom:20},grid:{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:12},item:{display:"grid",gridTemplateColumns:".8fr 2fr .7fr 1fr 1fr auto",gap:8,marginBottom:10},row:{display:"flex",justifyContent:"space-between",alignItems:"center",borderBottom:"1px solid #eee",padding:12},notice:{background:"#eef3f8",padding:12},warning:{background:"#fff0f0",color:"#9d1717",padding:10},error:{color:"#b00020"},table:{width:"100%",borderCollapse:"collapse",margin:"16px 0"},modal:{position:"fixed",inset:0,background:"#0008",display:"grid",placeItems:"center",zIndex:5},modalBody:{background:"white",padding:24,borderRadius:12,width:"min(500px,90vw)"}};

```

## `scripts/seed.ts`

```typescript
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { uploadPDF } from "../src/lib/storage";
const placeholderPDF=Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");
async function seed(){const {db}=await import("../src/lib/db");try{
 const users=[{username:"creator1",password:"Creator@123",is_creator:true,is_approver:false},{username:"creator2",password:"Creator@123",is_creator:true,is_approver:false},{username:"approver1",password:"Approver@123",is_creator:false,is_approver:true},{username:"lead1",password:"Lead@123",is_creator:true,is_approver:true}];
 for(const u of users){const hash=await bcrypt.hash(u.password,12);await db.query(`INSERT INTO users(username,password_hash,is_creator,is_approver) VALUES($1,$2,$3,$4) ON CONFLICT(username) DO UPDATE SET password_hash=EXCLUDED.password_hash,is_creator=EXCLUDED.is_creator,is_approver=EXCLUDED.is_approver`,[u.username,hash,u.is_creator,u.is_approver]);}
 const ids=await db.query("SELECT id,username FROM users WHERE username=ANY($1)",[users.map(x=>x.username)]);const byName=Object.fromEntries(ids.rows.map((x:any)=>[x.username,Number(x.id)]));
 const samples=[
  {no:"SEED-PO-001",date:"2026-11-15",vendor:"ABC Stationery Pvt Ltd",total:25420000,creator:"creator1",status:"APPROVED",items:[["ST-001","A4 copier paper cartons",10,1250000],["ST-002","Blue ballpoint pens",20,125000],["ST-003","Office files",50,60000],["ST-004","Printer toner cartridges",4,1200000],["ST-005","Binding supplies",10,262000]]},
  {no:"SEED-PO-002",date:"2026-11-18",vendor:"Northstar Components",total:14250000,creator:"creator2",status:"SUBMITTED",items:[["EL-001","Industrial relays",15,500000],["EL-002","Copper wire rolls",10,675000]]},
  {no:"SEED-PO-003",date:"2026-11-20",vendor:"XYZ Cosmetics LLP",total:9500000,creator:"creator1",status:"REJECTED",items:[["CS-001","Glass jars",100,45000],["CS-002","Printed labels",500,10000]]},
  {no:"SEED-PO-004",date:"2026-11-21",vendor:"Metro Packaging",total:7800000,creator:"creator2",status:"DRAFT",items:[["PK-001","Corrugated boxes",200,25000],["PK-002","Bubble wrap rolls",20,140000]]},
  {no:"SEED-PO-005",date:"2026-11-22",vendor:"Delta Safety Supplies",total:3200000,creator:"creator1",status:"APPROVED",items:[["SF-001","Safety helmets",40,80000]]},
  {no:"SEED-PO-006",date:"2026-11-23",vendor:"Orchid IT Services",total:16500000,creator:"creator2",status:"DRAFT",items:[["IT-001","Wireless keyboards",30,250000],["IT-002","USB-C docks",15,600000]]}
 ];
 for(const x of samples){const exists=await db.query("SELECT id FROM purchase_orders WHERE po_number=$1",[x.no]);if(exists.rowCount)continue;const inserted=await db.query(`INSERT INTO purchase_orders(po_number,po_date,vendor_name,total_paise,creator_id,status,extraction_method) VALUES($1,$2,$3,$4,$5,$6,'manual') RETURNING id`,[x.no,x.date,x.vendor,x.total,byName[x.creator],x.status]);const id=inserted.rows[0].id;for(const it of x.items)await db.query("INSERT INTO po_line_items(po_id,sku,description,qty,unit_price_paise,line_total_paise) VALUES($1,$2,$3,$4,$5,$6)",[id,it[0],it[1],it[2],it[3],Number(it[2])*Number(it[3])]);
  if(process.env.SUPABASE_URL&&process.env.SUPABASE_SERVICE_ROLE_KEY){const path=`${id}/${randomUUID()}.pdf`;try{await uploadPDF(path,placeholderPDF);await db.query("UPDATE purchase_orders SET pdf_path=$1 WHERE id=$2",[path,id]);}catch(e){console.warn("Skipping sample PDF upload:",e instanceof Error?e.message:"storage unavailable");}}
  if(x.status==="SUBMITTED")await db.query("INSERT INTO po_actions(po_id,actor_id,action,remark) VALUES($1,$2,'SUBMIT','Seeded submission')",[id,byName[x.creator]]);
  if(x.status==="REJECTED"){await db.query("UPDATE purchase_orders SET reject_reason='Please correct the line totals' WHERE id=$1",[id]);await db.query("INSERT INTO po_actions(po_id,actor_id,action,remark) VALUES($1,$2,'SUBMIT','Seeded submission'),($1,$3,'REJECT','Please correct the line totals')",[id,byName[x.creator],byName.approver1]);}
  if(x.status==="APPROVED"){await db.query("INSERT INTO po_actions(po_id,actor_id,action,remark) VALUES($1,$2,'SUBMIT','Seeded submission'),($1,$3,'APPROVE','Approved')",[id,byName[x.creator],byName.approver1]);}
 }
 console.log("Seeded users and sample POs");
 }finally{await db.end();}}
seed().catch(e=>{console.error("Seed failed:",e instanceof Error?e.message:"unknown error");process.exitCode=1;});

```

## `tests/po-validation.test.ts`

```typescript
import { describe,it,expect } from "vitest";
import { parseMoney,parseDate,validatePO } from "../src/lib/po-validation";
import { isReadablePDFText } from "../src/lib/pdf-readability";
describe("parseMoney",()=>{it.each([["₹1,24,500.00",12450000],["Rs. 124500",12450000],["INR 1,24,500",12450000],["124,500",12450000]])("parses %s",(v,n)=>expect(parseMoney(v)).toBe(n));});
describe("parseDate",()=>{it.each([["15-11-2026","2026-11-15"],["15/11/2026","2026-11-15"],["15.11.2026","2026-11-15"],["15 Nov 2026","2026-11-15"]])("parses %s",(v,n)=>expect(parseDate(v)).toBe(n));});
describe("validatePO",()=>{const base={po_number:"PO-1",po_date:"2026-11-15",vendor_name:"Vendor",total_paise:10000,items:[{description:"Item",qty:1,unit_price_paise:10000,line_total_paise:10100}]};it("allows exactly ₹1 line and PO tolerance",()=>expect(validatePO(base).errors).toHaveLength(0));it("flags more than ₹1 mismatch",()=>expect(validatePO({...base,total_paise:10101}).errors.length).toBeGreaterThan(0));it("warns when there are no lines",()=>expect(validatePO({...base,items:[]}).warnings).toContain("Line items not checked"));});
describe("PDF readability",()=>{it("rejects garbled sample text",()=>expect(isReadablePDFText("@@@###\\\\\\\\\\\\\\\\\\\\")).toBe(false));it("accepts readable PO text",()=>expect(isReadablePDFText("PURCHASE ORDER PO Number: PO-2026-001\nPO Date: 15 Nov 2026\nTotal: 100")).toBe(true));});

```

## `scripts/verify-rules.sh`

```bash
#!/usr/bin/env bash
set -euo pipefail
: "${BASE_URL:?Set BASE_URL, e.g. https://your-app.vercel.app}"
JAR1=$(mktemp); JAR2=$(mktemp); JARA=$(mktemp); JARL=$(mktemp); PDF=$(mktemp --suffix=.pdf)
trap 'rm -f "$JAR1" "$JAR2" "$JARA" "$JARL" "$PDF" /tmp/po-rule-body' EXIT
request(){ local expected="$1"; shift; local code; code=$(curl -sS -o /tmp/po-rule-body -w '%{http_code}' "$@"); if [[ "$code" != "$expected" ]]; then echo "FAIL expected $expected, got $code: $(cat /tmp/po-rule-body)"; exit 1; fi; echo "PASS HTTP $expected"; }
login(){ curl -fsS -c "$2" -H 'Content-Type: application/json' -d "{\"username\":\"$1\",\"password\":\"$3\"}" "$BASE_URL/api/auth/login" >/dev/null; }
request 401 "$BASE_URL/api/pos"
login creator1 "$JAR1" 'Creator@123'; login creator2 "$JAR2" 'Creator@123'; login approver1 "$JARA" 'Approver@123'; login lead1 "$JARL" 'Lead@123'
STAMP=$(date +%s)
create_po(){ local jar="$1"; local no="$2"; curl -fsS -b "$jar" -H 'Content-Type: application/json' -d "{\"po_number\":\"VERIFY-$no-$STAMP\",\"po_date\":\"2026-11-28\",\"vendor_name\":\"Verify Vendor\",\"total_paise\":10000,\"items\":[{\"description\":\"Test item\",\"qty\":1,\"unit_price_paise\":10000,\"line_total_paise\":10000}]}" "$BASE_URL/api/pos"; }
CREATED=$(create_po "$JAR1" creator1); ID=$(node -e 'let x="";process.stdin.on("data",d=>x+=d).on("end",()=>console.log(JSON.parse(x).po.id))' <<<"$CREATED")
request 403 -b "$JAR1" -H 'Content-Type: application/json' -d '{"decision":"APPROVE"}' "$BASE_URL/api/pos/$ID/decision"
request 404 -b "$JAR2" "$BASE_URL/api/pos/$ID"
request 400 -b "$JARA" -H 'Content-Type: application/json' -d '{"decision":"REJECT","reason":" "}' "$BASE_URL/api/pos/$ID/decision"
LEAD_CREATED=$(create_po "$JARL" lead1); LEAD_ID=$(node -e 'let x="";process.stdin.on("data",d=>x+=d).on("end",()=>console.log(JSON.parse(x).po.id))' <<<"$LEAD_CREATED")
request 403 -b "$JARL" -H 'Content-Type: application/json' -d '{"decision":"APPROVE"}' "$BASE_URL/api/pos/$LEAD_ID/decision"
# Minimal PDF accepted by the route's signature gate; the workflow does not parse it at submit time.
printf '%%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%%%EOF\n' > "$PDF"
curl -fsS -b "$JAR1" -F "file=@$PDF;type=application/pdf" "$BASE_URL/api/pos/$ID/pdf" >/dev/null
request 200 -b "$JAR1" -X POST "$BASE_URL/api/pos/$ID/submit"
request 409 -b "$JAR1" -X PATCH -H 'Content-Type: application/json' -d '{"po_number":"VERIFY-EDIT","po_date":"2026-11-28","vendor_name":"Verify Vendor","total_paise":10000,"items":[{"description":"Test item","qty":1,"unit_price_paise":10000}]}' "$BASE_URL/api/pos/$ID"
request 200 -b "$JARA" -H 'Content-Type: application/json' -d '{"decision":"APPROVE"}' "$BASE_URL/api/pos/$ID/decision"
request 409 -b "$JARA" -H 'Content-Type: application/json' -d '{"decision":"APPROVE"}' "$BASE_URL/api/pos/$ID/decision"
echo "All automated permission/workflow rules passed."

```

## `vitest.config.ts`

```typescript
import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";
export default defineConfig({ plugins:[tsconfigPaths()],test:{environment:"node",include:["tests/**/*.test.ts"]} });

```

## `package.json`

```json
{
  "name": "pep-po-approval",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "next dev",
    "build": "next build",
    "start": "next start",
    "lint": "eslint",
    "test": "vitest run",
    "seed": "tsx scripts/seed.ts"
  },
  "dependencies": {
    "@next/env": "^16.4.6",
    "bcryptjs": "^3.0.3",
    "jose": "^6.2.18",
    "next": "16.4.6",
    "pdf-parse": "^1.1.1",
    "pg": "^8.23.1",
    "react": "19.3.0",
    "react-dom": "19.3.0"
  },
  "devDependencies": {
    "@types/node": "^20",
    "@types/pg": "^8.23.1",
    "@types/react": "^19",
    "@types/react-dom": "^19",
    "eslint": "^9",
    "eslint-config-next": "16.4.6",
    "tsx": "^4.23.15",
    "typescript": "^5",
    "vitest": "^3.2.4",
    "vite-tsconfig-paths": "^5.1.4"
  }
}

```

## `next.config.ts`

```typescript
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  serverExternalPackages: ["pdf-parse"],
};

export default nextConfig;

```

## `tsconfig.json`

```json
{
  "compilerOptions": {
    "target": "ES2017",
    "lib": [
      "dom",
      "dom.iterable",
      "esnext"
    ],
    "allowJs": true,
    "skipLibCheck": true,
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "react-jsx",
    "incremental": true,
    "plugins": [
      {
        "name": "next"
      }
    ],
    "paths": {
      "@/*": [
        "./src/*"
      ]
    }
  },
  "include": [
    "next-env.d.ts",
    "**/*.ts",
    "**/*.tsx",
    ".next/types/**/*.ts",
    ".next/dev/types/**/*.ts",
    "**/*.mts"
  ],
  "exclude": [
    "node_modules",
    "tests",
    "vitest.config.ts"
  ]
}

```

## `.gitignore`

```text
/node_modules
/.pnp
.pnp.*
.yarn/*
!.yarn/patches
!.yarn/plugins
!.yarn/releases
!.yarn/versions
/coverage
/.next/
/out/
/build
.DS_Store
*.pem
npm-debug.log*
yarn-debug.log*
yarn-error.log*
.pnpm-debug.log*
.env*
!.env.example
cookies.txt
.vercel
*.tsbuildinfo
next-env.d.ts

```

## `.env.example`

```dotenv
DATABASE_URL=
JWT_SECRET=
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=
SUPABASE_STORAGE_BUCKET=

```

## `README.md`

```markdown
# PEP Brands — Purchase Order Approval

**Admission Number: 23JE0417 / Name: Jaideep Kaur**

**Live URL:** `<LIVE_VERCEL_URL>` (replace after deployment)

A Next.js 16 App Router + TypeScript purchase-order workflow using PostgreSQL on Supabase, private Supabase Storage, cookie sessions, PDF text extraction, server-side validation, and role-based approval.

## Demo logins

| Username | Password | Role |
|---|---|---|
| creator1 | Creator@123 | Creator |
| creator2 | Creator@123 | Creator |
| approver1 | Approver@123 | Approver |
| lead1 | Lead@123 | Creator + approver (cannot approve own PO) |

Change demo passwords before any public deployment.

## Part 1 — implementation levels

- **L1: Done** — authenticated PO creation/editing, creator ownership, submission, row-locked approve/reject, append-only action history, signed private PDF URLs, and role-aware access.
- **L2: Done** — PDF text-layer extraction, editable prefill, readability gate, header/line-item parsing, and arithmetic checks before submission.
- **OCR: Not attempted** — scanned PDFs are sent to manual entry; no OCR result is fabricated.

## Local setup

1. Install Node.js 20+ and PostgreSQL/Supabase credentials.
2. Copy `.env.example` to `.env.local` and fill the five values locally.
3. Run `npm install`.
4. Execute `supabase/schema.sql` in the Supabase SQL editor.
5. Create a **private** Storage bucket named `po-pdfs`.
6. Run `npm run seed`.
7. Run `npm run dev`, then open `http://localhost:3000`.

```bash
npm run seed
npm run test
npm run build
```

`DATABASE_URL` should be a Supabase PostgreSQL pooler connection string with SSL enabled. Never commit `.env.local`, service-role keys, JWT secrets, or cookie jars.

## Architecture

```mermaid
flowchart TD
  B[Browser / Next.js page] --> R[App Router API route]
  R --> A[jose cookie authentication + role check]
  A --> S[Supabase Storage REST: private PDF]
  A --> D[(Supabase PostgreSQL via pg Pool)]
  D --> R
  S --> R
  R --> B
```

### Request journey

1. Browser sends a same-origin request with the HTTP-only `session` cookie.
2. Route calls `requireUser()` and checks creator/approver role.
3. For PDF reads, shared access policy in `src/lib/access.ts` verifies creator ownership or approver visibility; the route creates a short-lived signed URL.
4. PO mutations run parameterized SQL. Submission and decisions use a transaction and `SELECT ... FOR UPDATE` to serialize competing requests.
5. Route returns JSON with a friendly error and status; detailed errors are logged server-side with ISO timestamp, level, path, and user ID.

## PDF extraction and validation

`POST /api/pos/extract-upload` accepts a creator-uploaded file for extraction only; it stores nothing. It enforces 5 MB and `%PDF-` checks, then `pdf-parse` extracts text while retaining line breaks.

A PDF is considered unreadable when extracted text is under 40 characters, fewer than 85% of characters belong to `[A-Za-z0-9 .,:₹/-]`, or none of `purchase order`, `total`, `qty`, or `po` appears. The API then returns `readable: false`, the manual-entry message, and `extraction_method: manual`; it does not prefill garbage. A readable document returns editable header and line-item suggestions, `text_layer`, validation checks, and a text preview. The form uploads the PDF against the saved draft using `/api/pos/:id/pdf`.

Money is represented as integer paise. `parseMoney` accepts Indian grouping and common currency prefixes. `parseDate` accepts day-month-year forms and emits ISO dates. Quantity × unit price is compared with the supplied line total, and the sum of line totals is compared with the PO total; both comparisons allow at most ₹1 difference. No line items creates the visible warning `Line items not checked`, not a silent pass. Submission reloads all stored fields inside its transaction and re-runs validation on the server. Drafts can be saved with arithmetic errors so the creator can correct them; invalid drafts cannot be submitted.

### OCR extension (future)

For scanned PDFs, render each page to an image, run Tesseract, and feed the recognized text into the same parser and validation functions. OCR commonly confuses `0/O` and `1/l`; quantity × unit price and PO-total arithmetic checks help surface those errors for human correction. OCR is not currently enabled.

### PDF fixture acceptance expectations

The supplied task specification defines these regression expectations; the ZIP uploaded for this implementation did not contain the four sample PDFs, so these outcomes still need to be run against the original fixtures:

| Fixture | Expected result |
|---|---|
| `sample_1` | `PO-2026-001`, `2026-11-15`, `ABC Industries`, five line items, total ₹2,54,200; arithmetic passes |
| `sample_2` | `PO-2026-003`, `2026-11-20`, `XYZ Cosmetics LLP`; line sum ₹1,24,500 vs PO total ₹1,42,500 is flagged but remains loadable; submit is blocked |
| `sample_3` | Same PO number as sample 1; duplicate message `This PO number already exists` when sample 1 is already saved |
| `sample_4` | Readability gate returns manual-entry message; no extracted garbage is prefixed |

## HTTP status and permission choices

- **401** — no valid session. Protected APIs require a verified signed cookie (`src/lib/auth.ts`).
- **403** — authenticated user lacks the required role, or an approver attempts to decide their own PO (`src/app/api/pos/[id]/decision/route.ts`).
- **404** — PO/PDF is missing or the caller is not allowed to see it. This intentionally avoids disclosing another creator's PO existence (`src/lib/access.ts`, detail/PDF/extract routes).
- **409** — duplicate PO number, repeat decision, or edit/submit in an invalid workflow state. Database unique violation `23505` maps to a generic duplicate message.
- **400** — malformed input, missing rejection reason, invalid PDF, or failed submit validation with field-level errors.

## Key decisions

- Next.js App Router and TypeScript keep UI and API routes in one deployable app.
- `pg` provides explicit SQL transactions, row locks, and parameterized queries.
- `jose` signs/verifies the HTTP-only JWT cookie; `bcryptjs` verifies password hashes.
- Supabase Storage is accessed through its REST API with a service-role key kept server-side; the bucket remains private.
- `pdf-parse` is used for text-layer extraction. OCR is deliberately out of scope for this level.
- No UI/component framework or external template was added beyond the create-next-app baseline; the interface uses simple React and CSS.

## Known limitations / next steps

- OCR and multi-page scanned-document handling are not implemented.
- Extraction uses heuristics and needs regression fixtures for each vendor's PDF layout.
- The demo seed PDF is a minimal placeholder, not a real purchase order.
- Add rate limiting, password reset, production password policy, audit-log retention, malware scanning, and stricter file lifecycle cleanup before real business use.
- Run the permission script with a live submitted-PDF fixture for concurrency checks.

## Monday Approve failing — debug runbook

1. Open `/api/health`. Database failure must return **503**; storage status is reported separately when configured.
2. Inspect Vercel → Project → Logs for the request path, timestamp, and user ID. The app does not return stack traces to users.
3. Verify all five environment variables are present in the correct Vercel environment; redeploy after changes.
4. Check Supabase database connectivity, pooler URL/SSL, schema, and private bucket access.
5. Interpret the status: **409** usually means the PO is no longer `SUBMITTED` or the request is a duplicate; **5xx** means infrastructure or unexpected server failure. Check server logs before retrying a decision.

## Vercel deployment checklist

- Add `DATABASE_URL`, `JWT_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_STORAGE_BUCKET` in Vercel.
- Run `supabase/schema.sql` in Supabase SQL editor.
- Create the private `po-pdfs` bucket.
- Run the seed script against the intended database from a trusted local environment.
- Confirm `pdf-parse` works in Vercel's Node.js serverless runtime. If bundling fails, import `pdf-parse/lib/pdf-parse.js` and add `serverExternalPackages: ["pdf-parse"]` in `next.config.ts`.
- Use the Supabase pooler connection string with SSL; do not expose the service-role key to browser code.
- Set `BASE_URL` and run `scripts/verify-rules.sh` against the live URL. The script creates a draft, uploads a minimal PDF, submits it, tests edit-after-submit, approves it, and verifies a repeated approval returns 409.

## Exporting the AI session

Use the ChatGPT conversation menu to export/share the conversation or copy the relevant code blocks into the project handover. Before sharing, remove credentials, `.env.local`, cookie files, private URLs, and any personal or customer data. Do not include the original credential-bearing archive in a public repository.

## AI usage note

AI assistance was used to review the existing code, identify implementation gaps, and help draft/refine validation, extraction, permission, testing, and documentation changes. The developer remains responsible for reviewing generated code, running tests, verifying PDF fixtures, and securing production credentials.

## Suggested commit order

```bash
git add supabase/schema.sql src/lib/po-validation.ts src/lib/pdf-readability.ts src/lib/pdf-extract.ts
git commit -m "feat: add PO schema and server-side validation"

git add src/lib/access.ts src/lib/logger.ts src/app/api/auth src/app/api/health
git commit -m "feat: centralize access policy and structured logging"

git add src/app/api/pos/route.ts 'src/app/api/pos/[id]/route.ts' 'src/app/api/pos/[id]/submit/route.ts' 'src/app/api/pos/[id]/decision/route.ts'
git commit -m "fix: secure PO workflow transactions and validation"

git add src/app/api/pos/extract-upload 'src/app/api/pos/[id]/extract/route.ts' 'src/app/api/pos/[id]/pdf/route.ts' src/lib/storage.ts
git commit -m "feat: extract PDF text and manage private PO files"

git add src/app/page.tsx src/app/globals.css
git commit -m "feat: improve PO form, extraction review, and approvals"

git add scripts/seed.ts tests scripts/verify-rules.sh vitest.config.ts package.json
git commit -m "test: seed demo workflow and add validation and permission checks"

git add .gitignore .env.example next.config.ts README.md
git commit -m "docs: add deployment guide and repository hygiene"
```

If `cookies.txt` was previously tracked, remove it from the index (the local file is retained):

```bash
git rm --cached cookies.txt
```

```

