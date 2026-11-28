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
