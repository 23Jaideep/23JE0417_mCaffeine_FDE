export type POError = { field: string; message: string };
export type LineItemInput = {
  sku?: string | null;
  description?: string;
  qty: number | string;
  unit_price_paise: number | string;
  line_total_paise?: number | string | null;
};
export type POInput = {
  po_number?: string;
  po_date?: string;
  vendor_name?: string;
  total_paise?: number | string;
  items?: LineItemInput[];
};

export function parseMoney(value: string | number | null | undefined): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (value == null) return null;
  let s = String(value).trim().replace(/^(?:₹|INR\s*|Rs\.?\s*)/i, "").replace(/\s/g, "");
  if (!s || !/^[\d,]+(?:\.\d{1,2})?$/.test(s)) return null;
  const [whole, fraction = ""] = s.split(".");
  const digits = whole.replace(/,/g, "");
  if (!/^\d+$/.test(digits)) return null;
  // Accept standard grouping and Indian 3,2,2 grouping, but reject malformed commas.
  if (whole.includes(",") && !/^(?:\d{1,3}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+)$/.test(whole)) return null;
  const rupees = Number(digits);
  const paise = Number((fraction + "00").slice(0, 2));
  const result = rupees * 100 + paise;
  return Number.isSafeInteger(result) ? result : null;
}

export function parseDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const s = value.trim();
  let y: number, m: number, d: number;
  let match = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) { y = +match[1]; m = +match[2]; d = +match[3]; }
  else {
    match = s.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})$/);
    if (match) { d = +match[1]; m = +match[2]; y = +match[3]; }
    else {
      match = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/);
      if (!match) return null;
      d = +match[1]; y = +match[3];
      const month = match[2].toLowerCase();
      const months = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
      m = months.findIndex((v) => month.startsWith(v)) + 1;
      if (!m) return null;
    }
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y.toString().padStart(4,"0")}-${String(m).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
}

export function validatePO(input: POInput) {
  const errors: POError[] = [];
  const warnings: string[] = [];
  const add = (field: string, message: string) => errors.push({ field, message });
  if (!input.po_number?.trim()) add("po_number", "PO number is required");
  const parsedDate = parseDate(input.po_date);
  if (!parsedDate || parsedDate !== input.po_date) add("po_date", "Enter a valid date in YYYY-MM-DD format");
  if (!input.vendor_name?.trim()) add("vendor_name", "Vendor name is required");
  const total = typeof input.total_paise === "number" ? input.total_paise : Number(input.total_paise);
  if (!Number.isSafeInteger(total) || total <= 0) add("total_paise", "Total must be a positive integer amount in paise");

  const items = Array.isArray(input.items) ? input.items : [];
  let calculated = 0;
  if (!items.length) warnings.push("Line items not checked");
  items.forEach((item, index) => {
    const prefix = `items.${index}`;
    const qty = Number(item.qty);
    const unit = Number(item.unit_price_paise);
    if (!Number.isFinite(qty) || qty <= 0) add(`${prefix}.qty`, "Quantity must be greater than zero");
    if (!Number.isSafeInteger(unit) || unit <= 0) add(`${prefix}.unit_price_paise`, "Unit price must be a positive integer amount in paise");
    if (!item.description?.trim()) add(`${prefix}.description`, "Description is required");
    if (Number.isFinite(qty) && qty > 0 && Number.isSafeInteger(unit) && unit > 0) {
      const expected = Math.round(qty * unit);
      if (!Number.isSafeInteger(expected) || expected <= 0) add(`${prefix}.line_total_paise`, "Calculated line total is invalid");
      else {
        calculated += expected;
        if (item.line_total_paise !== undefined && item.line_total_paise !== null && item.line_total_paise !== "") {
          const supplied = Number(item.line_total_paise);
          if (!Number.isSafeInteger(supplied) || Math.abs(supplied - expected) > 100) add(`${prefix}.line_total_paise`, "Line total does not match quantity × unit price (₹1 tolerance)");
        }
      }
    }
  });
  const totalsMatch = items.length > 0 && Number.isSafeInteger(total) && Math.abs(calculated - total) <= 100;
  if (items.length && Number.isSafeInteger(total) && !totalsMatch) add("total_paise", "PO total does not match the sum of line items (₹1 tolerance)");
  return { errors, warnings, calculated_total_paise: calculated, totals_match: totalsMatch };
}

// Structural draft checks permit arithmetic mismatches to be saved and corrected before submission.
export function validateDraftShape(input: POInput): POError[] {
  const errors: POError[] = [];
  if (!input.po_number?.trim()) errors.push({ field: "po_number", message: "PO number is required" });
  if (!input.po_date || parseDate(input.po_date) !== input.po_date) errors.push({ field: "po_date", message: "Enter a valid ISO date (YYYY-MM-DD)" });
  if (!input.vendor_name?.trim()) errors.push({ field: "vendor_name", message: "Vendor name is required" });
  const total = Number(input.total_paise);
  if (!Number.isSafeInteger(total) || total <= 0) errors.push({ field: "total_paise", message: "Total must be a positive integer amount in paise" });
  (input.items ?? []).forEach((item, index) => {
    if (!item.description?.trim()) errors.push({ field: `items.${index}.description`, message: "Description is required" });
    if (!Number.isFinite(Number(item.qty)) || Number(item.qty) <= 0) errors.push({ field: `items.${index}.qty`, message: "Quantity must be greater than zero" });
    if (!Number.isSafeInteger(Number(item.unit_price_paise)) || Number(item.unit_price_paise) <= 0) errors.push({ field: `items.${index}.unit_price_paise`, message: "Unit price must be a positive integer amount in paise" });
    if (item.line_total_paise !== undefined && item.line_total_paise !== null && item.line_total_paise !== "" && !Number.isSafeInteger(Number(item.line_total_paise))) errors.push({ field: `items.${index}.line_total_paise`, message: "Line total must be an integer amount in paise" });
  });
  return errors;
}
