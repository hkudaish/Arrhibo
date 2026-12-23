-- Admin-managed social proof for the public site: customer reviews and client/partner logos.
CREATE TABLE site_items(
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('review','client')),
  title TEXT NOT NULL,            -- reviewer name / client name
  body TEXT NOT NULL DEFAULT '',  -- review text
  image TEXT NOT NULL DEFAULT '', -- client logo URL (https)
  rating INTEGER NOT NULL DEFAULT 5 CHECK (rating BETWEEN 1 AND 5),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX site_items_kind ON site_items(kind, is_active, sort_order, id);
