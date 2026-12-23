-- "Contact us": inquiries and suggestions sent from the public form, handled in the admin panel.
CREATE TABLE contact_messages(
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'inquiry',      -- inquiry | suggestion
  name TEXT NOT NULL,
  contact TEXT NOT NULL,                     -- phone or e-mail, as the sender typed it
  message TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'ar',
  status TEXT NOT NULL DEFAULT 'new',        -- new | done
  user_id INTEGER,
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX contact_messages_new ON contact_messages(status, id DESC);
