-- Vendor settlements. A settlement gathers the order items that have fallen due for ONE vendor in ONE direction:
--   payout  : the platform collected the customer's money, so it owes the vendor the vendor net of each item
--   collect : the vendor collected the customer's money, so it owes the platform the commission of each item
-- Flow: draft -> approved -> paid (or cancelled before payment). The person who approves is never the person who created it
-- (maker-checker, enforced in the service). A line is bound to ONE item fee at a time, so an item can never be settled twice.
-- Money is whole halalas. Settlements and their lines are never deleted; the amounts never change after creation.

CREATE TABLE settlements(
  id SERIAL PRIMARY KEY,
  provider_id INTEGER NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('payout','collect')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','paid','cancelled')),
  total_halalas BIGINT NOT NULL CHECK (total_halalas > 0),
  items INTEGER NOT NULL CHECK (items > 0),
  created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by TEXT, approved_at TIMESTAMPTZ,
  paid_by TEXT, paid_at TIMESTAMPTZ, bank_ref TEXT,
  cancelled_by TEXT, cancelled_at TIMESTAMPTZ, cancel_reason TEXT,
  note TEXT
);
CREATE INDEX settlements_provider ON settlements(provider_id, id DESC);
CREATE INDEX settlements_status ON settlements(status);

CREATE TABLE settlement_lines(
  id SERIAL PRIMARY KEY,
  settlement_id INTEGER NOT NULL REFERENCES settlements(id),
  item_fee_id INTEGER NOT NULL REFERENCES item_fees(id),
  amount_halalas BIGINT NOT NULL CHECK (amount_halalas > 0),
  released_at TIMESTAMPTZ                                   -- set when the settlement is cancelled: the item becomes available again
);
CREATE UNIQUE INDEX settlement_lines_active ON settlement_lines(item_fee_id) WHERE released_at IS NULL;
CREATE INDEX settlement_lines_settlement ON settlement_lines(settlement_id);

CREATE FUNCTION settlements_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'settlements are never deleted; cancel them'; END IF;
  IF (NEW.id, NEW.provider_id, NEW.direction, NEW.total_halalas, NEW.items, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.provider_id, OLD.direction, OLD.total_halalas, OLD.items, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'the amounts of a settlement cannot change';
  END IF;
  IF OLD.status IN ('paid','cancelled') THEN RAISE EXCEPTION 'a % settlement is final', OLD.status; END IF;
  IF NOT ((OLD.status = 'draft' AND NEW.status IN ('draft','approved','cancelled')) OR (OLD.status = 'approved' AND NEW.status IN ('approved','paid','cancelled'))) THEN
    RAISE EXCEPTION 'invalid settlement transition % -> %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER settlements_frozen BEFORE UPDATE OR DELETE ON settlements FOR EACH ROW EXECUTE FUNCTION settlements_guard();

CREATE FUNCTION settlement_lines_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'settlement lines are never deleted'; END IF;
  IF (NEW.id, NEW.settlement_id, NEW.item_fee_id, NEW.amount_halalas) IS DISTINCT FROM (OLD.id, OLD.settlement_id, OLD.item_fee_id, OLD.amount_halalas) THEN
    RAISE EXCEPTION 'a settlement line cannot change';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER settlement_lines_frozen BEFORE UPDATE OR DELETE ON settlement_lines FOR EACH ROW EXECUTE FUNCTION settlement_lines_guard();
