-- Promotional messages go only to customers who agreed to them. Accounts that existed before this have not agreed yet.
ALTER TABLE users ADD COLUMN marketing_opt_in_at TIMESTAMPTZ;
