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
