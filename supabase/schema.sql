CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_creator BOOLEAN NOT NULL DEFAULT FALSE,
  is_approver BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id BIGSERIAL PRIMARY KEY,
  po_number TEXT NOT NULL UNIQUE,
  po_date DATE NOT NULL,
  vendor_name TEXT NOT NULL,
  total_paise BIGINT NOT NULL CHECK (total_paise > 0),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED')),
  creator_id INTEGER NOT NULL REFERENCES users(id),
  pdf_path TEXT,
  extraction_method TEXT CHECK (extraction_method IN ('text_layer','manual')),
  reject_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS po_line_items (
  id BIGSERIAL PRIMARY KEY,
  po_id BIGINT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  sku TEXT,
  description TEXT NOT NULL,
  qty NUMERIC NOT NULL CHECK (qty > 0),
  unit_price_paise BIGINT NOT NULL CHECK (unit_price_paise > 0),
  line_total_paise BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS po_actions (
  id BIGSERIAL PRIMARY KEY,
  po_id BIGINT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  actor_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK (action IN ('SUBMIT','APPROVE','REJECT','RESUBMIT')),
  remark TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_creator_id ON purchase_orders(creator_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON purchase_orders(status);
CREATE INDEX IF NOT EXISTS idx_po_actions_actor_id ON po_actions(actor_id);
CREATE INDEX IF NOT EXISTS idx_po_actions_po_id ON po_actions(po_id);
CREATE OR REPLACE FUNCTION prevent_po_action_mutation() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'po_actions is append-only'; END; $$;
DROP TRIGGER IF EXISTS po_actions_append_only ON po_actions;
CREATE TRIGGER po_actions_append_only BEFORE UPDATE OR DELETE ON po_actions FOR EACH ROW EXECUTE FUNCTION prevent_po_action_mutation();
