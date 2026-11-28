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
