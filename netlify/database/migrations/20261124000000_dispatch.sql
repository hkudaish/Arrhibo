-- Phase 4: dispatch (provider sending), delivery attempts, provider webhooks, SMS fallback.

-- Fallback is a TERM of the authorization (the customer agreed that SMS is sent only if WhatsApp fails), so it is frozen like the others.
ALTER TABLE distribution_authorizations ADD COLUMN fallback BOOLEAN NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION guard_authorization() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'distribution authorizations are append-only'; END IF;
  IF NEW.id <> OLD.id OR NEW.event_id <> OLD.event_id OR NEW.tenant_id <> OLD.tenant_id OR NEW.invitation_id <> OLD.invitation_id OR NEW.version_id <> OLD.version_id
     OR NEW.design_snapshot_id <> OLD.design_snapshot_id OR NEW.list_snapshot_id <> OLD.list_snapshot_id OR NEW.channels IS DISTINCT FROM OLD.channels OR NEW.mode <> OLD.mode
     OR NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at OR NEW.recipients IS DISTINCT FROM OLD.recipients OR NEW.cost_estimate IS DISTINCT FROM OLD.cost_estimate
     OR NEW.fallback <> OLD.fallback
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.authorized_by <> OLD.authorized_by OR NEW.authorized_at <> OLD.authorized_at THEN
    RAISE EXCEPTION 'distribution authorization terms cannot change; revoke it and authorize again';
  END IF;
  IF OLD.status = 'revoked' AND NEW.status <> 'revoked' THEN RAISE EXCEPTION 'a revoked authorization cannot be reactivated'; END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

-- `held` = a fallback delivery waiting (READY) until the channel before it fails. The delivery machine stays the source of truth;
-- these columns are a read model plus the provider reference used to match webhooks.
ALTER TABLE guest_deliveries
  ADD COLUMN held BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN provider TEXT,
  ADD COLUMN provider_message_id TEXT,
  ADD COLUMN last_error TEXT,
  ADD COLUMN sent_at TIMESTAMPTZ,
  ADD COLUMN delivered_at TIMESTAMPTZ,
  ADD COLUMN read_at TIMESTAMPTZ;
CREATE INDEX guest_deliveries_provider_msg ON guest_deliveries(provider, provider_message_id) WHERE provider_message_id IS NOT NULL;

-- One row per call to a provider. `sending` with no outcome after a crash means the result is UNKNOWN (never silently resent).
CREATE TABLE delivery_attempts(
  id SERIAL PRIMARY KEY,
  delivery_id INTEGER NOT NULL REFERENCES guest_deliveries(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL,
  provider TEXT,
  status TEXT NOT NULL DEFAULT 'sending',     -- sending | accepted | failed
  provider_message_id TEXT,
  error_code TEXT,
  error_message TEXT,
  transient BOOLEAN,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  UNIQUE(delivery_id, attempt_no)
);

-- Every provider callback, verified, deduplicated by the provider's own event key and kept as evidence.
-- An event that arrives before we have recorded the send is kept unprocessed and applied later.
CREATE TABLE provider_events(
  id SERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  message_id TEXT,
  status TEXT NOT NULL,                       -- normalized: sent | delivered | read | failed
  error TEXT,
  occurred_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  outcome TEXT,                               -- applied | noop | ignored_late | unmatched_expired
  UNIQUE(provider, dedupe_key)
);
CREATE INDEX provider_events_pending ON provider_events(provider, message_id) WHERE processed_at IS NULL;
