
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { validatePO } from "@/lib/po-validation";

type Context = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, context: Context) {
  const { user, response } = await requireUser();
  if (response || !user) return response!;

  const { id } = await context.params;

  try {
    const result = await db.query(
      `SELECT p.*, u.username AS creator_name
       FROM purchase_orders p
       JOIN users u ON u.id = p.creator_id
       WHERE p.id = $1
       AND (
         p.creator_id = $2
         OR ($3 = TRUE AND p.status = 'SUBMITTED')
       )`,
      [id, user.id, user.is_approver]
    );

    if (!result.rowCount) {
      return NextResponse.json({ error: "PO not found" }, { status: 404 });
    }

    const items = await db.query(
      "SELECT * FROM po_line_items WHERE po_id = $1 ORDER BY id",
      [id]
    );

    const actions = await db.query(
      `SELECT a.*, u.username AS actor_name
       FROM po_actions a
       JOIN users u ON u.id = a.actor_id
       WHERE a.po_id = $1
       ORDER BY a.created_at`,
      [id]
    );

    return NextResponse.json({
      po: result.rows[0],
      items: items.rows,
      actions: actions.rows,
    });
  } catch (error) {
    console.error("Get PO error:", error);
    return NextResponse.json({ error: "Unable to load PO" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, context: Context) {
  const { user, response } = await requireUser();
  if (response || !user) return response!;

  if (!user.is_creator) {
    return NextResponse.json({ error: "Creator access required" }, { status: 403 });
  }

  const { id } = await context.params;
  let client;

  try {
    const body = await req.json();
    const error = validatePO(body);

    if (error) {
      return NextResponse.json({ error }, { status: 400 });
    }

    client = await db.connect();
    await client.query("BEGIN");

    const current = await client.query(
      `SELECT * FROM purchase_orders
       WHERE id = $1 AND creator_id = $2
       FOR UPDATE`,
      [id, user.id]
    );

    if (!current.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "PO not found" }, { status: 404 });
    }

    if (!["DRAFT", "REJECTED"].includes(current.rows[0].status)) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Only draft or rejected POs can be edited" },
        { status: 409 }
      );
    }

    await client.query(
      `UPDATE purchase_orders
       SET po_number = $1, po_date = $2, vendor_name = $3,
           total_paise = $4, updated_at = NOW()
       WHERE id = $5`,
      [
        body.po_number.trim(),
        body.po_date,
        body.vendor_name.trim(),
        body.total_paise,
        id,
      ]
    );

    await client.query("DELETE FROM po_line_items WHERE po_id = $1", [id]);

    for (const item of body.items) {
      await client.query(
        `INSERT INTO po_line_items
         (po_id, sku, description, qty, unit_price_paise, line_total_paise)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          id,
          item.sku || null,
          item.description.trim(),
          item.qty,
          item.unit_price_paise,
          Math.round(item.qty * item.unit_price_paise),
        ]
      );
    }

    await client.query("COMMIT");
    return NextResponse.json({ success: true });
  } catch (error: any) {
    if (client) await client.query("ROLLBACK");

    if (error.code === "23505") {
      return NextResponse.json(
        { error: "This PO number already exists" },
        { status: 409 }
      );
    }

    console.error("Edit PO error:", error);
    return NextResponse.json({ error: "Unable to update PO" }, { status: 500 });
  } finally {
    client?.release();
  }
}
