
import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { uploadPDF, createSignedPDFUrl } from "@/lib/storage";

type Context = { params: Promise<{ id: string }> };

async function getAllowedPO(id: string, user: {
  id: number;
  is_approver: boolean;
}) {
  return db.query(
    `SELECT * FROM purchase_orders
     WHERE id = $1
       AND (
         creator_id = $2
         OR ($3 = TRUE AND status = 'SUBMITTED')
       )`,
    [id, user.id, user.is_approver]
  );
}

export async function POST(req: NextRequest, context: Context) {
  const { user, response } = await requireUser();
  if (response || !user) return response!;

  if (!user.is_creator) {
    return NextResponse.json({ error: "Creator access required" }, { status: 403 });
  }

  const { id } = await context.params;

  try {
    const poResult = await db.query(
      `SELECT * FROM purchase_orders
       WHERE id = $1 AND creator_id = $2`,
      [id, user.id]
    );

    if (!poResult.rowCount) {
      return NextResponse.json({ error: "PO not found" }, { status: 404 });
    }

    if (!["DRAFT", "REJECTED"].includes(poResult.rows[0].status)) {
      return NextResponse.json(
        { error: "PDF can only be changed for draft or rejected POs" },
        { status: 409 }
      );
    }

    const form = await req.formData();
    const file = form.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "PDF file is required" }, { status: 400 });
    }

    if (file.size === 0 || file.size > 5 * 1024 * 1024) {
      return NextResponse.json(
        { error: "PDF must be between 1 byte and 5 MB" },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());

    if (buffer.subarray(0, 5).toString() !== "%PDF-") {
      return NextResponse.json({ error: "Invalid PDF file" }, { status: 400 });
    }

    const path = `${id}/${randomUUID()}.pdf`;
    await uploadPDF(path, buffer);

    await db.query(
      `UPDATE purchase_orders
       SET pdf_path = $1, extraction_method = 'manual', updated_at = NOW()
       WHERE id = $2`,
      [path, id]
    );

    return NextResponse.json({ success: true, pdf_path: path });
  } catch (error) {
    console.error("PDF upload error:", error);
    return NextResponse.json({ error: "Unable to upload PDF" }, { status: 500 });
  }
}

export async function GET(_req: NextRequest, context: Context) {
  const { user, response } = await requireUser();
  if (response || !user) return response!;

  const { id } = await context.params;

  try {
    const result = await getAllowedPO(id, user);

    if (!result.rowCount || !result.rows[0].pdf_path) {
      return NextResponse.json({ error: "PDF not found" }, { status: 404 });
    }

    const url = await createSignedPDFUrl(result.rows[0].pdf_path);
    return NextResponse.json({ url, expires_in_seconds: 300 });
  } catch (error) {
    console.error("PDF URL error:", error);
    return NextResponse.json({ error: "Unable to access PDF" }, { status: 500 });
  }
}
