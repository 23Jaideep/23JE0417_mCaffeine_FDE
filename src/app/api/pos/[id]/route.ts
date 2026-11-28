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
