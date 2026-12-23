-- Phase 3: guest management (groups, validation, list snapshots) and distribution authorization (separate from design approval).
-- Additive. Evidence rows (list snapshots, authorizations) are protected by triggers; the only mutable authorization fields are its status.

CREATE TABLE guest_groups(
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(event_id, name)
);
ALTER TABLE guests ADD COLUMN group_id INTEGER REFERENCES guest_groups(id) ON DELETE SET NULL;
ALTER TABLE guests ADD COLUMN email TEXT;
CREATE INDEX guests_event_phone ON guests(event_id, phone);

-- Immutable recipient list the customer reviewed and approved (versioned per event).
CREATE TABLE guest_list_snapshots(
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id),
  version_no INTEGER NOT NULL,
  content JSONB NOT NULL,                  -- [{id,name,phone,email,companions,group}] in id order
  content_hash TEXT NOT NULL,
  guest_count INTEGER NOT NULL,
  people_count INTEGER NOT NULL,           -- guests + their accompanying allowance
  customer_id INTEGER NOT NULL REFERENCES users(id),
  method TEXT NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip TEXT, user_agent TEXT, session_ref TEXT,
  UNIQUE(event_id, version_no)
);
CREATE TRIGGER guest_list_snapshots_immutable BEFORE UPDATE OR DELETE ON guest_list_snapshots FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- The customer's explicit permission to send: binds one approved design snapshot, one approved list snapshot, channels and timing.
CREATE TABLE distribution_authorizations(
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id),
  tenant_id INTEGER NOT NULL REFERENCES users(id),
  invitation_id INTEGER NOT NULL REFERENCES invitations(id),
  version_id INTEGER NOT NULL REFERENCES invitation_versions(id),
  design_snapshot_id INTEGER NOT NULL REFERENCES approval_snapshots(id),
  list_snapshot_id INTEGER NOT NULL REFERENCES guest_list_snapshots(id),
  channels JSONB NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('now','scheduled')),
  scheduled_at TIMESTAMPTZ,
  recipients JSONB NOT NULL,               -- eligible/skipped counts per channel at authorization time
  cost_estimate JSONB NOT NULL,
  idempotency_key TEXT NOT NULL,           -- the same request twice is one (active) authorization
  status TEXT NOT NULL DEFAULT 'active',   -- active | revoked
  authorized_by TEXT NOT NULL,
  authorized_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip TEXT, user_agent TEXT, session_ref TEXT,
  revoked_at TIMESTAMPTZ, revoked_by TEXT, revoke_reason TEXT
);
CREATE UNIQUE INDEX distribution_auth_idem ON distribution_authorizations(idempotency_key) WHERE status='active';
CREATE INDEX distribution_auth_event ON distribution_authorizations(event_id, id DESC);
CREATE INDEX distribution_auth_version ON distribution_authorizations(version_id, status);

CREATE FUNCTION guard_authorization() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'distribution authorizations are append-only'; END IF;
  IF NEW.id <> OLD.id OR NEW.event_id <> OLD.event_id OR NEW.tenant_id <> OLD.tenant_id OR NEW.invitation_id <> OLD.invitation_id OR NEW.version_id <> OLD.version_id
     OR NEW.design_snapshot_id <> OLD.design_snapshot_id OR NEW.list_snapshot_id <> OLD.list_snapshot_id OR NEW.channels IS DISTINCT FROM OLD.channels OR NEW.mode <> OLD.mode
     OR NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at OR NEW.recipients IS DISTINCT FROM OLD.recipients OR NEW.cost_estimate IS DISTINCT FROM OLD.cost_estimate
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.authorized_by <> OLD.authorized_by OR NEW.authorized_at <> OLD.authorized_at THEN
    RAISE EXCEPTION 'distribution authorization terms cannot change; revoke it and authorize again';
  END IF;
  IF OLD.status = 'revoked' AND NEW.status <> 'revoked' THEN RAISE EXCEPTION 'a revoked authorization cannot be reactivated'; END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER distribution_authorizations_guard BEFORE UPDATE OR DELETE ON distribution_authorizations FOR EACH ROW EXECUTE FUNCTION guard_authorization();

CREATE TABLE distribution_batches(
  id SERIAL PRIMARY KEY,
  authorization_id INTEGER NOT NULL REFERENCES distribution_authorizations(id),
  event_id INTEGER NOT NULL REFERENCES events(id),
  status TEXT NOT NULL DEFAULT 'preparing',   -- preparing | scheduled | queued | cancelled
  scheduled_at TIMESTAMPTZ,
  recipient_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX distribution_batches_auth ON distribution_batches(authorization_id);

-- One row per guest per invitation: the aggregate the RSVP and attendance machines (Phase 5) will use.
CREATE TABLE guest_invitations(
  id SERIAL PRIMARY KEY,
  invitation_id INTEGER NOT NULL REFERENCES invitations(id),
  guest_id INTEGER REFERENCES guests(id) ON DELETE SET NULL,
  guest_name TEXT NOT NULL,                  -- as approved, survives the guest row being deleted
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(invitation_id, guest_id)
);

-- One row per guest and channel in a batch; the delivery machine aggregate is 'gd:<id>'. `delivery_status` mirrors the machine.
CREATE TABLE guest_deliveries(
  id SERIAL PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES distribution_batches(id),
  authorization_id INTEGER NOT NULL REFERENCES distribution_authorizations(id),
  guest_invitation_id INTEGER NOT NULL REFERENCES guest_invitations(id),
  channel TEXT NOT NULL,                     -- whatsapp | sms | email
  address TEXT NOT NULL,                     -- phone or email as approved (not re-read from the live guest row)
  delivery_status TEXT NOT NULL DEFAULT 'NOT_PREPARED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(batch_id, guest_invitation_id, channel)
);
CREATE INDEX guest_deliveries_batch ON guest_deliveries(batch_id, delivery_status);
CREATE INDEX guest_deliveries_auth ON guest_deliveries(authorization_id, delivery_status);
CREATE INDEX guest_deliveries_gi ON guest_deliveries(guest_invitation_id);
