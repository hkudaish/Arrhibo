-- Unified auth: one session table for all three roles (host/customer, vendor, admin); admins are phone numbers in the DB.
CREATE TABLE admins(
  id SERIAL PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,
  name TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Session tokens are now stored as SHA-256 hashes, so every old session is void: everyone signs in again once.
DELETE FROM sessions;
ALTER TABLE sessions DROP COLUMN is_admin;
ALTER TABLE sessions ADD COLUMN admin_id INTEGER REFERENCES admins(id) ON DELETE CASCADE;
ALTER TABLE sessions ADD COLUMN impersonating INTEGER NOT NULL DEFAULT 0;   -- admin is viewing a customer's account
ALTER TABLE sessions ADD COLUMN expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '30 days';
ALTER TABLE sessions ADD COLUMN last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE sessions ADD COLUMN ip TEXT;
ALTER TABLE sessions ADD COLUMN ua TEXT;
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_vendor ON sessions(vendor_id);
CREATE INDEX sessions_expires ON sessions(expires_at);
