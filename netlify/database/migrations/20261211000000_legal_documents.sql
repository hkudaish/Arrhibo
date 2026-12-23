-- Terms and policies edited by the system administrator. Every save is a new row, so what someone accepted can always be shown.
-- body NULL = back to the wording shipped with the application.
CREATE TABLE legal_revisions(
  id SERIAL PRIMARY KEY,
  slug TEXT NOT NULL,
  body TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX legal_revisions_slug ON legal_revisions(slug, id DESC);
