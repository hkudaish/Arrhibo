-- Refunds, cancellation compensation and the disputes centre.
--  * item_policies: the cancellation policy that applied when an item was booked (frozen copy; later policy changes never touch it).
--  * refund_requests: a refund is a path, not a payment: requested -> approved (by another person) -> executed (the refund payment is recorded).
--    It carries the calculation, who is responsible, and what the platform keeps. Nothing about the calculation changes after creation.
--  * vendor_adjustments: money that moves between the platform and a vendor because of a refund (a share of a retained cancellation fee owed
--    to the vendor, or a penalty / clawback owed by the vendor). They are picked up by the vendor settlements.
--  * disputes + dispute_events: complaints with deadlines, evidence from every side, and a recorded decision. Events are append-only.
-- Money is whole halalas.

CREATE TABLE item_policies(
  case_item_id INTEGER PRIMARY KEY REFERENCES case_items(id) ON DELETE CASCADE,
  tiers JSONB NOT NULL,                                   -- [{days, pct}] customer refund % by whole days left before the service date
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE refund_requests(
  id SERIAL PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id),
  item_id INTEGER REFERENCES case_items(id),
  kind TEXT NOT NULL CHECK (kind IN ('customer_cancel','vendor_cancel','force_majeure','goodwill','dispute')),
  responsibility TEXT NOT NULL CHECK (responsibility IN ('customer','vendor','platform','force_majeure')),
  reason TEXT NOT NULL,
  refund_halalas BIGINT NOT NULL CHECK (refund_halalas >= 0),       -- what the platform pays back to the customer
  retained_halalas BIGINT NOT NULL DEFAULT 0 CHECK (retained_halalas >= 0),
  effective_delta_halalas BIGINT NOT NULL DEFAULT 0,                -- how the order's earned value changes (+ retained fee, - goodwill refund)
  calc JSONB NOT NULL DEFAULT '{}'::jsonb,                          -- the full calculation: base, policy, days, percentages, rate, shares
  dispute_id INTEGER,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected','executed','cancelled')),
  created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by TEXT, decided_at TIMESTAMPTZ, decision_note TEXT,
  executed_by TEXT, executed_at TIMESTAMPTZ, payment_id INTEGER, bank_ref TEXT
);
CREATE INDEX refund_requests_case ON refund_requests(case_id);
CREATE INDEX refund_requests_status ON refund_requests(status);
-- one live cancellation calculation per item
CREATE UNIQUE INDEX refund_requests_cancel_once ON refund_requests(item_id) WHERE kind IN ('customer_cancel','vendor_cancel','force_majeure') AND status IN ('requested','approved','executed');

CREATE FUNCTION refund_requests_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'refund requests are never deleted'; END IF;
  IF (NEW.id, NEW.case_id, NEW.item_id, NEW.kind, NEW.responsibility, NEW.reason, NEW.refund_halalas, NEW.retained_halalas, NEW.effective_delta_halalas, NEW.calc, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.case_id, OLD.item_id, OLD.kind, OLD.responsibility, OLD.reason, OLD.refund_halalas, OLD.retained_halalas, OLD.effective_delta_halalas, OLD.calc, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'the calculation of a refund request cannot change';
  END IF;
  IF OLD.status IN ('rejected','executed','cancelled') THEN RAISE EXCEPTION 'a % refund request is final', OLD.status; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER refund_requests_frozen BEFORE UPDATE OR DELETE ON refund_requests FOR EACH ROW EXECUTE FUNCTION refund_requests_guard();

CREATE TABLE vendor_adjustments(
  id SERIAL PRIMARY KEY,
  provider_id INTEGER NOT NULL,
  case_item_id INTEGER,
  refund_request_id INTEGER NOT NULL REFERENCES refund_requests(id),
  kind TEXT NOT NULL CHECK (kind IN ('cancel_share','penalty','clawback','commission_on_retained')),
  amount_halalas BIGINT NOT NULL CHECK (amount_halalas <> 0),        -- + the platform owes the vendor, - the vendor owes the platform
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX vendor_adjustments_provider ON vendor_adjustments(provider_id);
CREATE TRIGGER vendor_adjustments_immutable BEFORE UPDATE OR DELETE ON vendor_adjustments FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- a settlement line is now either an item fee or an adjustment
ALTER TABLE settlement_lines ALTER COLUMN item_fee_id DROP NOT NULL;
ALTER TABLE settlement_lines ADD COLUMN adjustment_id INTEGER REFERENCES vendor_adjustments(id);
ALTER TABLE settlement_lines ADD CONSTRAINT settlement_lines_one_source CHECK ((item_fee_id IS NULL) <> (adjustment_id IS NULL));
CREATE UNIQUE INDEX settlement_lines_adjustment_active ON settlement_lines(adjustment_id) WHERE released_at IS NULL AND adjustment_id IS NOT NULL;
CREATE OR REPLACE FUNCTION settlement_lines_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'settlement lines are never deleted'; END IF;
  IF (NEW.id, NEW.settlement_id, NEW.item_fee_id, NEW.adjustment_id, NEW.amount_halalas) IS DISTINCT FROM (OLD.id, OLD.settlement_id, OLD.item_fee_id, OLD.adjustment_id, OLD.amount_halalas) THEN
    RAISE EXCEPTION 'a settlement line cannot change';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TABLE disputes(
  id SERIAL PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id),
  item_id INTEGER REFERENCES case_items(id),
  provider_id INTEGER,
  opened_by TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('quality','delay','no_show','price','cancellation','other')),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','awaiting_vendor','under_review','resolved','rejected')),
  first_response_due_at TIMESTAMPTZ NOT NULL, first_response_at TIMESTAMPTZ,
  vendor_due_at TIMESTAMPTZ, vendor_responded_at TIMESTAMPTZ,
  resolve_due_at TIMESTAMPTZ NOT NULL,
  outcome TEXT CHECK (outcome IN ('refund','redo','compensation','reject','other')),
  outcome_note TEXT, refund_request_id INTEGER,
  resolved_by TEXT, resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX disputes_case ON disputes(case_id);
CREATE INDEX disputes_open ON disputes(status) WHERE status NOT IN ('resolved','rejected');
CREATE INDEX disputes_provider ON disputes(provider_id);

CREATE TABLE dispute_events(
  id SERIAL PRIMARY KEY,
  dispute_id INTEGER NOT NULL REFERENCES disputes(id),
  actor TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('customer','vendor','staff','system')),
  kind TEXT NOT NULL CHECK (kind IN ('open','message','evidence','status','decision')),
  text TEXT, url TEXT,
  visible_customer BOOLEAN NOT NULL DEFAULT true, visible_vendor BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX dispute_events_dispute ON dispute_events(dispute_id, id);
CREATE TRIGGER dispute_events_immutable BEFORE UPDATE OR DELETE ON dispute_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
