
export type LineItemInput = {
  sku?: string;
  description: string;
  qty: number;
  unit_price_paise: number;
};

export function validatePO(input: {
  po_number: string;
  po_date: string;
  vendor_name: string;
  total_paise: number;
  items: LineItemInput[];
}) {
  if (!input.po_number?.trim()) {
    return "PO number is required";
  }

  if (!input.vendor_name?.trim()) {
    return "Vendor name is required";
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.po_date)) {
    return "Date must use YYYY-MM-DD format";
  }

  if (!Number.isSafeInteger(input.total_paise) || input.total_paise <= 0) {
    return "Total must be a positive amount";
  }

  if (!Array.isArray(input.items) || input.items.length === 0) {
    return "At least one line item is required";
  }

  let calculatedTotal = 0;

  for (const item of input.items) {
    if (!item.description?.trim()) {
      return "Every line item needs a description";
    }

    if (!Number.isFinite(item.qty) || item.qty <= 0) {
      return "Quantity must be greater than zero";
    }

    if (
      !Number.isSafeInteger(item.unit_price_paise) ||
      item.unit_price_paise <= 0
    ) {
      return "Unit price must be a positive amount in paise";
    }

    const lineTotal = Math.round(item.qty * item.unit_price_paise);

    if (!Number.isSafeInteger(lineTotal) || lineTotal <= 0) {
      return "Invalid line item total";
    }

    calculatedTotal += lineTotal;
  }

  // Allow a maximum difference of ₹1 for rounding.
  if (Math.abs(calculatedTotal - input.total_paise) > 100) {
    return "PO total does not match the sum of line items";
  }

  return null;
}
