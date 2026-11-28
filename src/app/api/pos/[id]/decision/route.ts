
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";

type Context = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, context: Context) {
  const { user, response } = await requireUser();
  if (response || !user) return response!;

  if (!user.is_approver) {
    return NextResponse.json({ error: "Approver access required" }, { status: 403 });
  }

  const { id } = await context.params;
  let body;

  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const decision = body.decision;
  const reason = String(body.reason || "").trim();

  if (!["APPROVE", "REJECT"].includes(decision)) {
    return NextResponse.json({ error: "Invalid decision" }, { status: 400 });
  }

  if (decision === "REJECT" && !reason) {
    return NextResponse.json(
      { error: "A rejection reason is required" },
      { status: 400 }
    );
  }

  const client = await db.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      "SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE",
      [id]
    );

    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "PO not found" }, { status: 404 });
    }

    const po = result.rows[0];

    if (Number(po.creator_id) === user.id) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "You cannot approve or reject your own PO" },
        { status: 403 }
      );
    }

    if (po.status !== "SUBMITTED") {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Only submitted POs can be decided" },
        { status: 409 }
      );
    }

    const newStatus = decision === "APPROVE" ? "APPROVED" : "REJECTED";
    const action = decision;

    await client.query(
      `UPDATE purchase_orders
       SET status = $1, reject_reason = $2, updated_at = NOW()
       WHERE id = $3`,
      [newStatus, decision === "REJECT" ? reason : null, id]
    );

    await client.query(
      `INSERT INTO po_actions (po_id, actor_id, action, remark)
       VALUES ($1, $2, $3, $4)`,
      [id, user.id, action, decision === "REJECT" ? reason : "Approved"]
    );

    await client.query("COMMIT");
    return NextResponse.json({ success: true, status: newStatus });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Decision error:", error);
    return NextResponse.json({ error: "Unable to process decision" }, { status: 500 });
  } finally {
    client.release();
  }
}
