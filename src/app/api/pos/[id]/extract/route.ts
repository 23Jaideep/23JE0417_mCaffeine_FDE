
import { NextRequest, NextResponse } from "next/server";
import pdf from "pdf-parse";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { downloadPDF } from "@/lib/storage";

type Context = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, context: Context) {
  const { user, response } = await requireUser();
  if (response || !user) return response!;

  const { id } = await context.params;

  try {
    const result = await db.query(
      `SELECT * FROM purchase_orders
       WHERE id = $1
       AND (
         creator_id = $2
         OR ($3 = TRUE AND status = 'SUBMITTED')
       )`,
      [id, user.id, user.is_approver]
    );

    if (!result.rowCount || !result.rows[0].pdf_path) {
      return NextResponse.json({ error: "PDF not found" }, { status: 404 });
    }

    const buffer = await downloadPDF(result.rows[0].pdf_path);
    const parsed = await pdf(buffer);
    const text = parsed.text.replace(/\s+/g, " ").trim();

    if (text.length < 20) {
      return NextResponse.json({
        readable: false,
        message: "No readable text found. This may be a scanned PDF. Enter the details manually.",
        suggestions: {},
      });
    }

    const poNumber =
      text.match(/\b(?:PO|P\.O\.|Purchase Order)\s*(?:No\.?|Number|#)?\s*[:\-]?\s*([A-Z0-9/-]+)/i)?.[1];

    const date =
      text.match(/\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/)?.[1];

    const totalMatch =
      text.match(/\b(?:Grand Total|Total Amount|Total)\s*[:\-]?\s*(?:INR|Rs\.?|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i);

    return NextResponse.json({
      readable: true,
      text_preview: text.slice(0, 3000),
      suggestions: {
        po_number: poNumber || "",
        date: date || "",
        total: totalMatch?.[1] || "",
      },
      message: "Review all suggested fields before saving. Extraction may be incomplete.",
    });
  } catch (error) {
    console.error("PDF extraction error:", error);
    return NextResponse.json({ error: "Unable to extract PDF text" }, { status: 500 });
  }
}
