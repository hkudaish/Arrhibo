-- E-invoicing readiness, internal messaging with off-platform detection and vendor violations, contingency plans, staged vendor approval,
-- and the legal-document workflow (draft -> review -> approved -> effective).

-- ============================================================ e-invoicing readiness (the invoices table itself is immutable, so this sits beside it)
CREATE TABLE einvoice_chain(id INTEGER PRIMARY KEY CHECK (id = 1), last_icv INTEGER NOT NULL DEFAULT 0, last_hash TEXT);
INSERT INTO einvoice_chain(id, last_icv) VALUES (1, 0);
CREATE TABLE einvoice_documents(
  invoice_id INTEGER PRIMARY KEY REFERENCES invoices(id),
  uuid TEXT NOT NULL UNIQUE,
  icv INTEGER NOT NULL UNIQUE,                                   -- invoice counter value: gapless, in issue order
  previous_hash TEXT NOT NULL,                                   -- the hash of the invoice before it: a chain
  invoice_hash TEXT NOT NULL,
  xml TEXT NOT NULL,                                             -- UBL 2.1 as generated (unsigned)
  qr TEXT,                                                       -- basic QR payload (TLV, base64) when the seller has a tax number
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER einvoice_documents_immutable BEFORE UPDATE OR DELETE ON einvoice_documents FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TABLE einvoice_submissions(
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL UNIQUE REFERENCES invoices(id),
  mode TEXT NOT NULL CHECK (mode IN ('reporting','clearance')),  -- simplified (to consumers) are reported, standard (to businesses) are cleared
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','blocked','reported','cleared','rejected','failed')),
  attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, response JSONB,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX einvoice_submissions_due ON einvoice_submissions(next_attempt_at) WHERE status IN ('pending','failed');

-- ============================================================ messaging between the customer and the vendor of an item, through the platform
CREATE TABLE case_messages(
  id SERIAL PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id),
  item_id INTEGER NOT NULL REFERENCES case_items(id),
  provider_id INTEGER,                                           -- the vendor of the thread
  side TEXT NOT NULL CHECK (side IN ('customer','vendor','staff')),
  sender TEXT NOT NULL,
  body TEXT NOT NULL,                                            -- what the other side sees (contact details masked)
  original TEXT NOT NULL,                                        -- what was typed: staff only
  flags JSONB NOT NULL DEFAULT '[]'::jsonb,                      -- [{type, severity}]
  masked BOOLEAN NOT NULL DEFAULT false,
  reviewed_by TEXT, reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX case_messages_item ON case_messages(item_id, id);
CREATE INDEX case_messages_flagged ON case_messages(id) WHERE flags <> '[]'::jsonb;
CREATE FUNCTION case_messages_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'messages are never deleted'; END IF;
  IF (NEW.id, NEW.case_id, NEW.item_id, NEW.side, NEW.sender, NEW.body, NEW.original, NEW.flags, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.case_id, OLD.item_id, OLD.side, OLD.sender, OLD.body, OLD.original, OLD.flags, OLD.created_at) THEN
    RAISE EXCEPTION 'a message cannot be edited';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER case_messages_frozen BEFORE UPDATE OR DELETE ON case_messages FOR EACH ROW EXECUTE FUNCTION case_messages_guard();

CREATE TABLE vendor_violations(
  id SERIAL PRIMARY KEY,
  provider_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('off_platform_contact','payment_redirect','other')),
  severity TEXT NOT NULL CHECK (severity IN ('warning','major')),
  message_id INTEGER, case_id INTEGER,
  detail TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','upheld','dismissed','objected')),
  action TEXT CHECK (action IN ('none','warning','suspension_recommended')),
  decision_note TEXT, decided_by TEXT, decided_at TIMESTAMPTZ,
  objection TEXT, objected_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'system', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX vendor_violations_provider ON vendor_violations(provider_id, id DESC);
CREATE UNIQUE INDEX vendor_violations_message ON vendor_violations(message_id) WHERE message_id IS NOT NULL;
CREATE TRIGGER vendor_violations_nodelete BEFORE DELETE ON vendor_violations FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ============================================================ contingency plans (backup vendors) and the one-time reassignment task per item
CREATE TABLE contingency_plans(
  id SERIAL PRIMARY KEY,
  provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,        -- the vendor being backed up
  backup_provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  service_id INTEGER REFERENCES services(id) ON DELETE CASCADE,                   -- NULL = any service
  rank INTEGER NOT NULL DEFAULT 1 CHECK (rank BETWEEN 1 AND 9),
  note TEXT, active BOOLEAN NOT NULL DEFAULT true,
  created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (provider_id <> backup_provider_id)
);
CREATE UNIQUE INDEX contingency_plans_once ON contingency_plans(provider_id, backup_provider_id, COALESCE(service_id, 0)) WHERE active;

-- ============================================================ staged vendor approval
CREATE TABLE vendor_reviews(
  id SERIAL PRIMARY KEY,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('documents','legal','technical')),
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected','changes')),
  note TEXT NOT NULL, reviewed_by TEXT NOT NULL, reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX vendor_reviews_vendor ON vendor_reviews(vendor_id, stage, id DESC);
CREATE TRIGGER vendor_reviews_immutable BEFORE UPDATE OR DELETE ON vendor_reviews FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ============================================================ legal documents: draft -> review -> approved -> effective
CREATE TABLE legal_drafts(
  id SERIAL PRIMARY KEY,
  slug TEXT NOT NULL,
  body TEXT NOT NULL,
  base_rev INTEGER NOT NULL DEFAULT 0,                           -- the live revision this draft was written against
  change_note TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_review','approved','rejected','published','withdrawn')),
  created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_by TEXT, submitted_at TIMESTAMPTZ,
  reviewed_by TEXT, reviewed_at TIMESTAMPTZ, review_note TEXT,
  effective_on DATE,
  published_at TIMESTAMPTZ, published_rev INTEGER
);
CREATE INDEX legal_drafts_slug ON legal_drafts(slug, id DESC);
