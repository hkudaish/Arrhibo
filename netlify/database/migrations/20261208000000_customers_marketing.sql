-- Customers list and promotional messages. A customer who opts out is never sent another promotional message.
ALTER TABLE users ADD COLUMN marketing_opt_out_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN marketing_opt_out_by TEXT;          -- 'customer' (their own link) | 'admin' (they asked the team)

CREATE TABLE marketing_campaigns(
  id SERIAL PRIMARY KEY,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  audience TEXT NOT NULL,                      -- all | served | in_progress | none | selected
  base_url TEXT NOT NULL,
  created_by INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE marketing_recipients(
  id SERIAL PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES marketing_campaigns(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','skipped')),
  error TEXT,
  sent_at TIMESTAMPTZ
);
CREATE INDEX marketing_recipients_campaign ON marketing_recipients(campaign_id, status);
