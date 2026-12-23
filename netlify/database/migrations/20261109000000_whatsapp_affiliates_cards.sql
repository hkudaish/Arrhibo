-- WhatsApp delivery tracking per guest
ALTER TABLE guests ADD COLUMN wa_status TEXT;      -- NULL | sent | delivered | read | failed
ALTER TABLE guests ADD COLUMN wa_msg_id TEXT;
ALTER TABLE guests ADD COLUMN wa_error TEXT;
ALTER TABLE guests ADD COLUMN wa_at TIMESTAMPTZ;
CREATE INDEX guests_wa_msg ON guests(wa_msg_id);

-- Per-marketer terms (NULL = use the global setting)
ALTER TABLE users ADD COLUMN affiliate_commission DOUBLE PRECISION;
ALTER TABLE users ADD COLUMN affiliate_discount DOUBLE PRECISION;
ALTER TABLE users ADD COLUMN affiliate_active INTEGER DEFAULT 1;

-- Invitation card design per event (image stored in the database, max ~3 MB)
CREATE TABLE event_cards(
  event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BYTEA NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now()
);
