-- Double-entry ledger, invoices and credit notes, the per-order contract, and dispute escalation.
-- Money is whole halalas. Everything here is append-only: a mistake is corrected by a new entry (reversal), a credit note or a new
-- contract version, never by editing.

-- ============================================================ ledger
CREATE TABLE ledger_accounts(
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset','liability','revenue','expense')),
  normal TEXT NOT NULL CHECK (normal IN ('debit','credit'))
);
INSERT INTO ledger_accounts(code,name,type,normal) VALUES
  ('1100','البنك والنقد (المنصة)','asset','debit'),
  ('1200','مستحقات على الموردين','asset','debit'),
  ('2100','أموال العملاء المحتجزة (دفعات لم تُستحق بعد)','liability','credit'),
  ('2200','مستحقات الموردين','liability','credit'),
  ('4100','إيراد العمولات','revenue','credit'),
  ('4200','إيراد خدمات المنصة الحصرية','revenue','credit'),
  ('4300','تعويضات ومخالفات الموردين','revenue','credit'),
  ('5100','تعويضات واسترجاعات تتحملها المنصة','expense','debit');

CREATE TABLE ledger_entries(
  id SERIAL PRIMARY KEY,
  source_key TEXT NOT NULL UNIQUE,                       -- one entry per business event, so a re-run never posts twice
  source TEXT NOT NULL,                                   -- payment | refund_payment | acceptance | refund | refund_reversal | settlement
  memo TEXT NOT NULL,
  case_id INTEGER, provider_id INTEGER,
  entry_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entries_at ON ledger_entries(entry_at);
CREATE TABLE ledger_lines(
  id SERIAL PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES ledger_entries(id),
  account TEXT NOT NULL REFERENCES ledger_accounts(code),
  debit_halalas BIGINT NOT NULL DEFAULT 0 CHECK (debit_halalas >= 0),
  credit_halalas BIGINT NOT NULL DEFAULT 0 CHECK (credit_halalas >= 0),
  case_id INTEGER, provider_id INTEGER, item_id INTEGER,
  CHECK ((debit_halalas > 0) <> (credit_halalas > 0))      -- a line is one side only
);
CREATE INDEX ledger_lines_entry ON ledger_lines(entry_id);
CREATE INDEX ledger_lines_account ON ledger_lines(account, provider_id);
CREATE TRIGGER ledger_entries_immutable BEFORE UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ledger_lines_immutable BEFORE UPDATE OR DELETE ON ledger_lines FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- an entry must balance when the transaction commits
CREATE FUNCTION ledger_balanced() RETURNS trigger AS $$
DECLARE d BIGINT; c BIGINT;
BEGIN
  SELECT COALESCE(SUM(debit_halalas),0), COALESCE(SUM(credit_halalas),0) INTO d, c FROM ledger_lines WHERE entry_id = NEW.entry_id;
  IF d <> c THEN RAISE EXCEPTION 'ledger entry % does not balance (debit %, credit %)', NEW.entry_id, d, c; END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER ledger_lines_balanced AFTER INSERT ON ledger_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_balanced();

-- ============================================================ invoices and credit notes
CREATE TABLE invoice_counters(kind TEXT NOT NULL, yr INTEGER NOT NULL, last INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kind, yr));
CREATE TABLE invoices(
  id SERIAL PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,                            -- INV-2026-000001 / CN-2026-000001 / CINV-... (gapless per kind and year)
  kind TEXT NOT NULL CHECK (kind IN ('customer','commission','credit_note')),
  case_id INTEGER, provider_id INTEGER,
  credit_for INTEGER REFERENCES invoices(id),             -- a credit note points at the invoice it reduces
  reason TEXT,
  seller JSONB NOT NULL, buyer JSONB NOT NULL, lines JSONB NOT NULL,
  subtotal_halalas BIGINT NOT NULL CHECK (subtotal_halalas > 0),
  vat_rate_bp INTEGER NOT NULL DEFAULT 0 CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  vat_halalas BIGINT NOT NULL DEFAULT 0 CHECK (vat_halalas >= 0),
  total_halalas BIGINT NOT NULL CHECK (total_halalas > 0),
  issued_by TEXT NOT NULL, issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (total_halalas = subtotal_halalas + vat_halalas),
  CHECK ((kind = 'credit_note') = (credit_for IS NOT NULL))
);
CREATE INDEX invoices_case ON invoices(case_id);
CREATE INDEX invoices_provider ON invoices(provider_id);
CREATE TRIGGER invoices_immutable BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
-- a commission is invoiced once
CREATE TABLE invoiced_fees(item_fee_id INTEGER PRIMARY KEY REFERENCES item_fees(id), invoice_id INTEGER NOT NULL REFERENCES invoices(id));

-- ============================================================ contract per order
CREATE TABLE order_contracts(
  id SERIAL PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id),
  version INTEGER NOT NULL,
  terms_version TEXT NOT NULL,                            -- the version of the published terms in force
  body JSONB NOT NULL,                                    -- parties, services, prices, collector, cancellation policy, schedule: exactly what was agreed
  digest TEXT NOT NULL,                                   -- sha-256 of the body, so any later change is detectable
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at TIMESTAMPTZ, accepted_by TEXT, accepted_how TEXT,
  UNIQUE (case_id, version)
);
CREATE FUNCTION order_contracts_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'contracts are never deleted'; END IF;
  IF (NEW.id, NEW.case_id, NEW.version, NEW.terms_version, NEW.body, NEW.digest, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.case_id, OLD.version, OLD.terms_version, OLD.body, OLD.digest, OLD.created_at) THEN
    RAISE EXCEPTION 'a contract cannot be edited; a new version is issued';
  END IF;
  IF OLD.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'the acceptance of a contract is final'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER order_contracts_frozen BEFORE UPDATE OR DELETE ON order_contracts FOR EACH ROW EXECUTE FUNCTION order_contracts_guard();

-- ============================================================ dispute escalation
ALTER TABLE disputes ADD COLUMN escalation_level INTEGER NOT NULL DEFAULT 0;
ALTER TABLE disputes ADD COLUMN vendor_escalated BOOLEAN NOT NULL DEFAULT false;
