-- Commission and payment-collection engine.
--  * fee_rules: who collects the customer's money and what commission the platform earns, by scope. Rules are never edited or deleted:
--    a change is a new rule, an end is a revocation, so the history is complete.
--  * item_fees: the frozen result for every order item (rate, commission, vendor net, collector and where the rule came from).
--    It is written when the item is created, never changed afterwards (only the completion dates are filled in), so a later change of
--    rules cannot touch an existing order. Money is whole halalas; rates are basis points (2000 = 20%). No floating point.

CREATE TABLE fee_rules(
  id SERIAL PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('platform','category','service','vendor','offer')),
  ref TEXT,                                          -- category slug | service id | provider id | offer id (NULL for the platform default)
  rate_bp INTEGER CHECK (rate_bp BETWEEN 0 AND 10000),
  collector TEXT CHECK (collector IN ('platform','vendor')),
  starts_on DATE, ends_on DATE,
  note TEXT,
  created_by TEXT NOT NULL DEFAULT 'system', created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ, revoked_by TEXT,
  CHECK ((scope='platform' AND ref IS NULL) OR (scope<>'platform' AND ref IS NOT NULL)),
  CHECK (rate_bp IS NOT NULL OR collector IS NOT NULL),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX fee_rules_scope ON fee_rules(scope, ref) WHERE revoked_at IS NULL;

CREATE FUNCTION fee_rules_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'fee rules are never deleted; revoke them'; END IF;
  IF (NEW.id, NEW.scope, NEW.ref, NEW.rate_bp, NEW.collector, NEW.starts_on, NEW.ends_on, NEW.note, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.scope, OLD.ref, OLD.rate_bp, OLD.collector, OLD.starts_on, OLD.ends_on, OLD.note, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'fee rules cannot be edited; add a new rule';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER fee_rules_immutable BEFORE UPDATE OR DELETE ON fee_rules FOR EACH ROW EXECUTE FUNCTION fee_rules_guard();

-- the platform default: 20% of the net service value, collected by the platform
INSERT INTO fee_rules(scope, ref, rate_bp, collector, note, created_by) VALUES ('platform', NULL, 2000, 'platform', 'الإعداد الافتراضي للمنصة', 'system');

CREATE TABLE item_fees(
  id SERIAL PRIMARY KEY,
  case_item_id INTEGER NOT NULL REFERENCES case_items(id) ON DELETE CASCADE,
  provider_id INTEGER,
  base_halalas BIGINT NOT NULL CHECK (base_halalas >= 0),            -- net service value before VAT
  rate_bp INTEGER NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  commission_halalas BIGINT NOT NULL CHECK (commission_halalas >= 0),
  vendor_net_halalas BIGINT NOT NULL,                                  -- base - commission
  collector TEXT NOT NULL CHECK (collector IN ('platform','vendor')),
  source TEXT NOT NULL,                                                -- where the RATE came from: exclusive | offer | vendor | service | category | platform | legacy | reassigned
  collector_source TEXT NOT NULL,
  rule_id INTEGER, collector_rule_id INTEGER,
  completed_at TIMESTAMPTZ,                                            -- the item was accepted: execution complete
  due_at TIMESTAMPTZ,                                                  -- platform collects: vendor payout due | vendor collects: commission due to the platform
  superseded_at TIMESTAMPTZ,                                           -- replaced by a newer row (the supplier of the item changed)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (commission_halalas <= base_halalas)
);
CREATE UNIQUE INDEX item_fees_current ON item_fees(case_item_id) WHERE superseded_at IS NULL;
CREATE INDEX item_fees_due ON item_fees(due_at) WHERE completed_at IS NOT NULL AND superseded_at IS NULL;

CREATE FUNCTION item_fees_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF (NEW.id, NEW.case_item_id, NEW.provider_id, NEW.base_halalas, NEW.rate_bp, NEW.commission_halalas, NEW.vendor_net_halalas, NEW.collector, NEW.source, NEW.collector_source, NEW.rule_id, NEW.collector_rule_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.case_item_id, OLD.provider_id, OLD.base_halalas, OLD.rate_bp, OLD.commission_halalas, OLD.vendor_net_halalas, OLD.collector, OLD.source, OLD.collector_source, OLD.rule_id, OLD.collector_rule_id, OLD.created_at) THEN
    RAISE EXCEPTION 'the fee snapshot of an item is frozen';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER item_fees_frozen BEFORE UPDATE OR DELETE ON item_fees FOR EACH ROW EXECUTE FUNCTION item_fees_guard();

-- orders that already exist keep today's behaviour: the platform collects and no commission is applied retroactively
INSERT INTO item_fees(case_item_id, provider_id, base_halalas, rate_bp, commission_halalas, vendor_net_halalas, collector, source, collector_source)
  SELECT id, provider_id, round(amount * 100)::bigint, 0, 0, round(amount * 100)::bigint, 'platform', 'legacy', 'legacy' FROM case_items;
