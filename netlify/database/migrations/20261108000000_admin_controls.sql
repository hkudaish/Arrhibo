ALTER TABLE orders ADD COLUMN payment_method TEXT;
ALTER TABLE orders ADD COLUMN bank_sender TEXT;
ALTER TABLE orders ADD COLUMN bank_ref TEXT;
ALTER TABLE orders ADD COLUMN admin_note TEXT;
ALTER TABLE vendors ADD COLUMN sort_order INTEGER DEFAULT 0;

CREATE TABLE scan_log(
  id SERIAL PRIMARY KEY,
  event_id INTEGER,
  guest_id INTEGER,
  guest_name TEXT,
  result TEXT,          -- ok | duplicate | invalid
  count INTEGER DEFAULT 0,
  ip TEXT,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX scan_log_created ON scan_log(created_at DESC);
CREATE INDEX orders_status ON orders(status);
