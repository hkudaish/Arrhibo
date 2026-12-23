-- One-time passcodes for phone login (hosts and partners). Only a salted hash of the code is stored.
CREATE TABLE otp_codes(
  id SERIAL PRIMARY KEY,
  phone TEXT NOT NULL,
  purpose TEXT NOT NULL,                 -- host | vendor
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  ip TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX otp_phone ON otp_codes(phone, id DESC);
CREATE INDEX otp_ip ON otp_codes(ip, created_at);
