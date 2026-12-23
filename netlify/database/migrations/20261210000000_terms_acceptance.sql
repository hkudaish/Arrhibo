-- A new customer or partner registers only after accepting the terms; kept as proof of what was accepted and when.
ALTER TABLE users ADD COLUMN terms_accepted_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN terms_version TEXT;
ALTER TABLE vendors ADD COLUMN terms_accepted_at TIMESTAMPTZ;
ALTER TABLE vendors ADD COLUMN terms_version TEXT;
