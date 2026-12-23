-- Core platform infrastructure (Phase 1): state machines, domain events + transactional outbox, durable jobs, audit.
-- Additive only: no existing table is changed except two new nullable columns on audit_logs.

-- ---------- state machines (Approval, Delivery, RSVP, Attendance share the engine, never a status column)
CREATE TABLE machine_states(
  machine TEXT NOT NULL,                 -- approval | delivery | rsvp | attendance
  aggregate_id TEXT NOT NULL,            -- e.g. invitation_version id, guest_invitation id (+ ':channel' for delivery)
  state TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,    -- optimistic lock; +1 per transition
  tenant_id INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(machine, aggregate_id)
);
CREATE INDEX machine_states_state ON machine_states(machine, state);
CREATE INDEX machine_states_tenant ON machine_states(tenant_id, machine);

CREATE TABLE workflow_transitions(
  id BIGSERIAL PRIMARY KEY,
  machine TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  version INTEGER NOT NULL,              -- the version this transition produced
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  actor TEXT NOT NULL,                   -- 'customer:12', 'admin:3', 'system', 'provider:whatsapp'
  actor_role TEXT NOT NULL,
  reason TEXT,
  ctx JSONB,
  correlation_id TEXT,
  idempotency_key TEXT,
  tenant_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(machine, aggregate_id, version)  -- two concurrent writers can never both produce the same version
);
CREATE UNIQUE INDEX workflow_transitions_idem ON workflow_transitions(machine, aggregate_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX workflow_transitions_agg ON workflow_transitions(machine, aggregate_id, id);

-- ---------- domain events (immutable) + transactional outbox
CREATE TABLE domain_events(
  id UUID PRIMARY KEY,
  type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER,
  tenant_id INTEGER,
  correlation_id TEXT,
  causation_id TEXT,
  actor TEXT,
  payload JSONB NOT NULL DEFAULT '{}',
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX domain_events_agg ON domain_events(aggregate_type, aggregate_id, occurred_at);
CREATE INDEX domain_events_type ON domain_events(type, occurred_at);
CREATE INDEX domain_events_corr ON domain_events(correlation_id);

CREATE TABLE outbox(
  id BIGSERIAL PRIMARY KEY,
  event_id UUID NOT NULL UNIQUE REFERENCES domain_events(id),
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | processing | done | dead
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);
CREATE INDEX outbox_due ON outbox(status, next_attempt_at, id);

-- Consumers record here inside the same transaction as their effects, so a retried event never repeats an effect.
CREATE TABLE event_consumptions(
  event_id UUID NOT NULL REFERENCES domain_events(id),
  consumer TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(event_id, consumer)
);

-- Events and transitions are evidence: they can be added, never changed or removed.
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER domain_events_immutable BEFORE UPDATE OR DELETE ON domain_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER workflow_transitions_immutable BEFORE UPDATE OR DELETE ON workflow_transitions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------- durable background jobs
CREATE TABLE jobs(
  id BIGSERIAL PRIMARY KEY,
  queue TEXT NOT NULL,
  type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}',
  idempotency_key TEXT UNIQUE,              -- the same business effect is enqueued once
  status TEXT NOT NULL DEFAULT 'queued',    -- queued | running | done | cancelled | dead
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ,                 -- lease: a crashed worker's job is reclaimed after this
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  last_error TEXT,
  result JSONB,
  tenant_id INTEGER,
  correlation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX jobs_due ON jobs(queue, status, run_at, id);
CREATE INDEX jobs_status ON jobs(status, queue);
CREATE INDEX jobs_started ON jobs(queue, started_at);

-- ---------- audit: tie existing audit_logs to tenant and request
ALTER TABLE audit_logs ADD COLUMN tenant_id INTEGER;
ALTER TABLE audit_logs ADD COLUMN correlation_id TEXT;
ALTER TABLE audit_logs ADD COLUMN entity_ref TEXT;      -- non-numeric aggregate ids (entity_id stays for the numeric ones)
