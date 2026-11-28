
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { validatePO } from "@/lib/po-validation";

export async function GET() {
  const { user, response } = await requireUser();
  if (response || !user) return response!;

  try {
    const result = await db.query(
      `SELECT p.*, u.username AS creator_name
       FROM purchase_orders p
       JOIN users u ON u.id = p.creator_id
       WHERE p.creator_id = $1
          OR ($2 = TRUE AND p.status = 'SUBMITTED')
       ORDER BY p.created_at DESC`,
      [user.id, user.is_approver]
    );

    return NextResponse.json({ pos: result.rows });
  } catch (error) {
    console.error("List POs error:", error);
    return NextResponse.json({ error: "Unable to load POs" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { user, response } = await requireUser();
  if (response || !user) return response!;

  if (!user.is_creator) {
    return NextResponse.json({ error: "Creator access required" }, { status: 403 });
  }

  let client;

  try {
    const body = await req.json();

    const error = validatePO(body);
    if (error) {
      return NextResponse.json({ error }, { status: 400 });
    }

    client = await db.connect();
    await client.query("BEGIN");

    const result = await client.query(
      `INSERT INTO purchase_orders
       (po_number, po_date, vendor_name, total_paise, creator_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [
        body.po_number.trim(),
        body.po_date,
        body.vendor_name.trim(),
        body.total_paise,
        user.id,
      ]
    );

    const po = result.rows[0];

    for (const item of body.items) {
      await client.query(
        `INSERT INTO po_line_items
         (po_id, sku, description, qty, unit_price_paise, line_total_paise)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          po.id,
          item.sku || null,
          item.description.trim(),
          item.qty,
          item.unit_price_paise,
          Math.round(item.qty * item.unit_price_paise),
        ]
      );
    }

    await client.query("COMMIT");
    return NextResponse.json({ po }, { status: 201 });
  } catch (error: any) {
    if (client) await client.query("ROLLBACK");

    if (error.code === "23505") {
      return NextResponse.json(
        { error: "This PO number already exists" },
        { status: 409 }
      );
    }

    console.error("Create PO error:", error);
    return NextResponse.json({ error: "Unable to create PO" }, { status: 500 });
  } finally {
    client?.release();
  }
}
