-- Product decision: no free plan, calculator starts at 50 invitations.
INSERT INTO settings(key, value) VALUES ('freeEnabled', '0'), ('minInvites', '50')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
