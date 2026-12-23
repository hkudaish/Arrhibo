-- Dual login: every role can sign in with a verified phone OR a verified e-mail (always stored lower-case).
-- otp_codes.phone now holds whichever identifier the code was sent to (digits for a phone, address for an e-mail).
ALTER TABLE users   ADD COLUMN email TEXT UNIQUE;
ALTER TABLE vendors ADD COLUMN email TEXT UNIQUE;
ALTER TABLE admins  ADD COLUMN email TEXT UNIQUE;
ALTER TABLE admins  ALTER COLUMN phone DROP NOT NULL;      -- an admin may have an e-mail only
ALTER TABLE admins  ADD CONSTRAINT admins_contact CHECK (phone IS NOT NULL OR email IS NOT NULL);
