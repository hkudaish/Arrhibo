-- Order lifecycle (OMS layer). One trackable record ("case") per customer request from the moment it starts - website, WhatsApp,
-- customer portal or admin - long before payment. Orders (invitation plans) and bookings (services) stay as they are and are LINKED.
-- Stage state lives in the shared workflow engine (machines `order` = case:<id>, `order_item` = ci:<id>); the columns below are read models.

CREATE TABLE cases(
  id SERIAL PRIMARY KEY,
  ref TEXT UNIQUE,                                   -- ARB-2026-000123
  kind TEXT NOT NULL,                                -- invitation | service | package | inquiry
  source TEXT NOT NULL DEFAULT 'website',            -- website | whatsapp | portal | admin
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  customer_name TEXT, customer_phone TEXT,
  order_id INTEGER, booking_id INTEGER, event_id INTEGER, cart_token TEXT,
  idem_key TEXT UNIQUE,                              -- one case per business request (no duplicate orders)
  status TEXT NOT NULL DEFAULT 'open',               -- open | completed | cancelled   (completed ONLY at CLOSED)
  stage TEXT NOT NULL DEFAULT 'INITIATED',
  stage_entered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sla_due_at TIMESTAMPTZ,
  owner TEXT,                                        -- admin:3 | team:ops | customer | provider:5
  next_action TEXT, next_action_by TEXT, next_due TIMESTAMPTZ,
  total DOUBLE PRECISION NOT NULL DEFAULT 0,
  required_now DOUBLE PRECISION NOT NULL DEFAULT 0,  -- deposit or full amount needed before the order is confirmed
  paid DOUBLE PRECISION NOT NULL DEFAULT 0, refunded DOUBLE PRECISION NOT NULL DEFAULT 0,
  progress INTEGER NOT NULL DEFAULT 0,
  on_hold BOOLEAN NOT NULL DEFAULT false, hold_reason TEXT,
  escalation_level INTEGER NOT NULL DEFAULT 0, delay_reason TEXT,
  rating INTEGER CHECK (rating BETWEEN 1 AND 5), rating_note TEXT,
  reminders_sent INTEGER NOT NULL DEFAULT 0,
  meta JSONB NOT NULL DEFAULT '{}',
  last_activity TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), closed_at TIMESTAMPTZ
);
CREATE INDEX cases_stage ON cases(status, stage);
CREATE INDEX cases_user ON cases(user_id);
CREATE INDEX cases_phone ON cases(customer_phone);
CREATE INDEX cases_order ON cases(order_id);
CREATE INDEX cases_booking ON cases(booking_id);
CREATE INDEX cases_event ON cases(event_id);
CREATE INDEX cases_sla ON cases(sla_due_at) WHERE status='open';

-- One row per service / deliverable and supplier: each has its own sub-workflow; the parent's stage and progress derive from them.
CREATE TABLE case_items(
  id SERIAL PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'service',              -- service | design | distribution | custom
  title TEXT NOT NULL,
  provider_id INTEGER REFERENCES providers(id) ON DELETE SET NULL, offer_id INTEGER,
  amount DOUBLE PRECISION NOT NULL DEFAULT 0, deposit_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT 'PENDING',
  stage_entered_at TIMESTAMPTZ NOT NULL DEFAULT now(), sla_due_at TIMESTAMPTZ,
  owner TEXT, scheduled_for DATE, rescheduled INTEGER NOT NULL DEFAULT 0,
  delay_reason TEXT, escalation_level INTEGER NOT NULL DEFAULT 0,
  meta JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX case_items_case ON case_items(case_id);
CREATE INDEX case_items_provider ON case_items(provider_id, stage);

CREATE TABLE case_tasks(
  id SERIAL PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE, item_id INTEGER REFERENCES case_items(id) ON DELETE CASCADE,
  title TEXT NOT NULL, owner TEXT NOT NULL DEFAULT 'team:ops',      -- team:ops | admin:3 | provider:5 | customer | system
  stage TEXT,                                                       -- auto tasks are tied to the stage that created them
  depends_on INTEGER REFERENCES case_tasks(id) ON DELETE SET NULL,
  due_at TIMESTAMPTZ, status TEXT NOT NULL DEFAULT 'open',         -- open | done | cancelled
  escalation_level INTEGER NOT NULL DEFAULT 0, escalated_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'system', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), done_at TIMESTAMPTZ, done_by TEXT
);
CREATE INDEX case_tasks_open ON case_tasks(status, due_at);
CREATE INDEX case_tasks_case ON case_tasks(case_id);

-- Immutable timeline: stage moves, notes, WhatsApp messages and attachments, payments, notifications, escalations.
CREATE TABLE case_log(
  id BIGSERIAL PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE, item_id INTEGER,
  actor TEXT NOT NULL, kind TEXT NOT NULL,                          -- stage | item | note | message | attachment | payment | notify | escalate | task | system
  text TEXT NOT NULL, data JSONB NOT NULL DEFAULT '{}',
  public BOOLEAN NOT NULL DEFAULT false,                            -- visible to the customer
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX case_log_case ON case_log(case_id, id);
CREATE TRIGGER case_log_immutable BEFORE UPDATE OR DELETE ON case_log FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE case_payments(
  id SERIAL PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                                               -- deposit | payment | refund
  amount DOUBLE PRECISION NOT NULL CHECK (amount > 0),
  method TEXT, ref TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed',                         -- pending | confirmed | failed
  idem_key TEXT UNIQUE,                                             -- the same payment event can never be counted twice
  actor TEXT NOT NULL DEFAULT 'system', note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX case_payments_case ON case_payments(case_id);

CREATE TABLE case_notifications(
  id SERIAL PRIMARY KEY,
  case_id INTEGER REFERENCES cases(id) ON DELETE CASCADE,
  audience TEXT NOT NULL,                                           -- customer | admin | supplier:<provider id>
  user_id INTEGER, channel TEXT NOT NULL,                           -- inapp | whatsapp | sms | email
  kind TEXT NOT NULL, text TEXT NOT NULL, to_address TEXT,
  status TEXT NOT NULL DEFAULT 'queued',                            -- queued | sent | skipped | failed
  error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ, read_at TIMESTAMPTZ
);
CREATE INDEX case_notifications_q ON case_notifications(status, channel);
CREATE INDEX case_notifications_aud ON case_notifications(audience, id DESC);

-- Inbound WhatsApp messages (deduplicated by the WhatsApp message id) linked to the case they were filed under.
CREATE TABLE wa_inbound(
  wamid TEXT PRIMARY KEY, phone TEXT NOT NULL, case_id INTEGER REFERENCES cases(id) ON DELETE SET NULL,
  type TEXT, body TEXT, media_id TEXT, mime TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Server-side cart: survives devices and sessions, and lets abandoned carts be recovered.
CREATE TABLE carts(
  token TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  customer_name TEXT, customer_phone TEXT, items JSONB NOT NULL DEFAULT '[]', case_id INTEGER REFERENCES cases(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open',                              -- open | ordered
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- brand rename follow-up: the platform's own provider row
UPDATE providers SET name = 'ارحبوا (المنصة)' WHERE kind = 'platform' AND name LIKE 'إنفايتلاين%';
