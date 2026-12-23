-- Price governance: every price change is a versioned, reviewable record.
--   * a version is 'approved' (it is, or was, the live price), 'pending' (waiting for the platform's review while the old price stays live) or 'rejected'
--   * the history keeps who did what and when; it can never be edited (rows may only go away with their offer)
--   * customers whose unpaid cart holds a repriced offer are told once per price version

ALTER TABLE offer_pricing_rules ADD COLUMN status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved','pending','rejected'));
ALTER TABLE offer_pricing_rules ADD COLUMN reviewed_by TEXT;
ALTER TABLE offer_pricing_rules ADD COLUMN reviewed_at TIMESTAMPTZ;
ALTER TABLE offer_pricing_rules ADD COLUMN review_note TEXT;
CREATE INDEX offer_pricing_rules_pending ON offer_pricing_rules(status) WHERE status = 'pending';

ALTER TABLE pricing_history ADD COLUMN event TEXT NOT NULL DEFAULT 'applied' CHECK (event IN ('applied','submitted','approved','rejected'));
ALTER TABLE pricing_history ADD COLUMN note TEXT;

CREATE FUNCTION pricing_history_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'سجل تعديلات الأسعار لا يُعدَّل' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER pricing_history_no_update BEFORE UPDATE ON pricing_history FOR EACH ROW EXECUTE FUNCTION pricing_history_guard();

-- one notice per cart, offer and price version
CREATE TABLE cart_price_notices(
  token TEXT NOT NULL, offer_id INTEGER NOT NULL REFERENCES service_offers(id) ON DELETE CASCADE, version INTEGER NOT NULL,
  case_id INTEGER REFERENCES cases(id) ON DELETE SET NULL, old_total NUMERIC, new_total NUMERIC,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (token, offer_id, version)
);
