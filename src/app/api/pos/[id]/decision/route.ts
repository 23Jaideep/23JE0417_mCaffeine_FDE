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
