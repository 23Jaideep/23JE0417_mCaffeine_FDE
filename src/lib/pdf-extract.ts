import pdf from "pdf-parse";
import { parseDate, parseMoney, validatePO } from "@/lib/po-validation";
import { isReadablePDFText, unreadablePDFMessage } from "@/lib/pdf-readability";

export type ExtractedItem = { sku: string; description: string; qty: number; unit_price_paise: number; line_total_paise: number };

export async function extractPOFromPDF(buffer: Buffer) {
  const parsed = await pdf(buffer);
  const text = String(parsed.text ?? "").replace(/\r\n?/g, "\n");
  if (!isReadablePDFText(text)) {
    return { readable: false as const, message: unreadablePDFMessage, extraction_method: "manual" as const };
  }
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const header = text.match(/(?:PO\s*Number|P\.?O\.?\s*#|Order\s*No\.?|Purchase\s*Order\s*No\.?|Purchase\s*Order\s*Number)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/-]*\d[A-Z0-9/-]*)/i);
  const poNumber = header?.[1] ?? "";
  const dateLabel = text.match(/(?:PO\s*Date|Order\s*Date)\s*[:#-]?\s*([^\n]+)/i);
  const dateFallback = text.match(/\b(\d{1,2}[-/. ]\d{1,2}[-/. ]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})\b/);
  const dateSource = (dateLabel?.[1] ?? dateFallback?.[1] ?? "").trim();
  const dateToken = dateSource.match(/\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[-/. ]\d{1,2}[-/. ]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}/)?.[0] ?? dateSource.split(/[|]/)[0];
  const poDate = parseDate(dateToken) ?? "";
  const vendorIndex = lines.findIndex((line) => /^Vendor\s*:/i.test(line));
  let vendorName = "";
  if (vendorIndex >= 0) vendorName = lines[vendorIndex].replace(/^Vendor\s*:\s*/i, "").split(/\b(?:Delivery|Payment)\b/i)[0].trim();
  const totalMatches = [...text.matchAll(/\b(?:PO\s*TOTAL|Grand\s*Total|Total)\b\s*[:\-]?\s*(?:₹|INR\s*|Rs\.?\s*)?([\d,]+(?:\.\d{1,2})?)/gi)];
  const totalPaise = totalMatches.length ? parseMoney(totalMatches[totalMatches.length - 1][1]) : null;

  const items: ExtractedItem[] = [];
  const row = /^([A-Z]{2}-\d+)\s+(.+?)\s+(\d+(?:\.\d+)?)\s+(?:₹|INR\s*|Rs\.?\s*)?([\d,]+(?:\.\d{1,2})?)\s+(?:₹|INR\s*|Rs\.?\s*)?([\d,]+(?:\.\d{1,2})?)$/i;
  for (const line of lines) {
    const match = line.match(row);
    if (match) {
      const unit = parseMoney(match[4]); const amount = parseMoney(match[5]);
      if (unit !== null && amount !== null) items.push({ sku: match[1], description: match[2].trim(), qty: Number(match[3]), unit_price_paise: unit, line_total_paise: amount });
      continue;
    }
    if (items.length && !/^(?:SKU|Item|Description|Qty|Quantity|Unit|Price|Amount|Subtotal|Tax|PO\s*TOTAL|Grand\s*Total|Total|Vendor|Delivery|Payment|PO\s*Date|Order\s*Date)\b/i.test(line) && !/^\d/.test(line) && !/^[A-Z]{2}-\d+/.test(line)) {
      items[items.length - 1].description += ` ${line}`;
    }
  }
  const fields = { po_number: poNumber, po_date: poDate, vendor_name: vendorName, total_paise: totalPaise ?? 0 };
  const checks = validatePO({ ...fields, items });
  return { readable: true as const, extraction_method: "text_layer" as const, fields, items, checks, text_preview: text.slice(0, 4000) };
}
