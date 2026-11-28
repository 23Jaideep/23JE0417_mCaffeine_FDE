
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";

type Context = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, context: Context) {
  const { user, response } = await requireUser();
  if (response || !user) return response!;

  if (!user.is_creator) {
    return NextResponse.json({ error: "Creator access required" }, { status: 403 });
  }

  const { id } = await context.params;
  const client = await db.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT * FROM purchase_orders
       WHERE id = $1 AND creator_id = $2
       FOR UPDATE`,
      [id, user.id]
    );

    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "PO not found" }, { status: 404 });
    }

    const po = result.rows[0];

    if (!["DRAFT", "REJECTED"].includes(po.status)) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "PO cannot be submitted in its current status" },
        { status: 409 }
      );
    }

    const items = await client.query(
      "SELECT * FROM po_line_items WHERE po_id = $1",
      [id]
    );

    if (!items.rowCount || !po.pdf_path) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "A PDF and at least one line item are required before submission" },
        { status: 400 }
      );
    }

    const action = po.status === "REJECTED" ? "RESUBMIT" : "SUBMIT";

    await client.query(
      `UPDATE purchase_orders
       SET status = 'SUBMITTED', reject_reason = NULL, updated_at = NOW()
       WHERE id = $1`,
      [id]
    );

    await client.query(
      `INSERT INTO po_actions (po_id, actor_id, action, remark)
       VALUES ($1, $2, $3, $4)`,
      [id, user.id, action, action === "RESUBMIT" ? "Resubmitted after changes" : "Submitted for approval"]
    );

    await client.query("COMMIT");
    return NextResponse.json({ success: true, status: "SUBMITTED" });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Submit PO error:", error);
    return NextResponse.json({ error: "Unable to submit PO" }, { status: 500 });
  } finally {
    client.release();
  }
}
