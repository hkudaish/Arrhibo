-- Phase 2: invitation design + approval. Additive. Approval STATE lives in the approval machine (core/); the
-- `approval_status` column here is a read-model the module updates in the same transaction as each transition.

-- designers sign in like admins (phone code) but only reach the design queue
ALTER TABLE admins ADD COLUMN role TEXT NOT NULL DEFAULT 'admin';   -- admin | designer

CREATE TABLE invitation_templates(
  id SERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',       -- wedding | graduation | newborn | national | general
  theme TEXT NOT NULL DEFAULT 'classic',          -- visual style key understood by the renderer
  defaults JSONB NOT NULL DEFAULT '{}',           -- starting content (palette, wording)
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE invitations(
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  tenant_id INTEGER NOT NULL REFERENCES users(id),     -- the customer who owns the event
  template_id INTEGER REFERENCES invitation_templates(id),
  approved_version_id INTEGER,                         -- the one version guests may be sent (set on customer approval)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX invitations_event ON invitations(event_id);
CREATE INDEX invitations_tenant ON invitations(tenant_id);

CREATE TABLE invitation_versions(
  id SERIAL PRIMARY KEY,
  invitation_id INTEGER NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  parent_version_id INTEGER REFERENCES invitation_versions(id),
  content JSONB NOT NULL,
  content_hash TEXT,                                   -- SHA-256 of the canonical content, set when sent to the customer
  approval_status TEXT NOT NULL DEFAULT 'DRAFT',       -- mirror of the approval machine
  designer_id INTEGER REFERENCES admins(id),
  change_note TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at TIMESTAMPTZ,                               -- once set, content can never change again
  UNIQUE(invitation_id, version_no)
);
CREATE INDEX invitation_versions_status ON invitation_versions(approval_status);

-- A version shown to the customer is frozen: its content and hash cannot change and it cannot be deleted.
CREATE FUNCTION freeze_locked_version() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.locked_at IS NOT NULL THEN RAISE EXCEPTION 'invitation version % is locked', OLD.id; END IF;
    RETURN OLD;
  END IF;
  IF OLD.locked_at IS NOT NULL AND (NEW.content IS DISTINCT FROM OLD.content OR NEW.content_hash IS DISTINCT FROM OLD.content_hash
      OR NEW.invitation_id <> OLD.invitation_id OR NEW.version_no <> OLD.version_no OR NEW.locked_at IS DISTINCT FROM OLD.locked_at) THEN
    RAISE EXCEPTION 'invitation version % is locked', OLD.id;
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER invitation_versions_freeze BEFORE UPDATE OR DELETE ON invitation_versions FOR EACH ROW EXECUTE FUNCTION freeze_locked_version();

CREATE TABLE approval_requests(
  id SERIAL PRIMARY KEY,
  version_id INTEGER NOT NULL REFERENCES invitation_versions(id),
  customer_id INTEGER NOT NULL REFERENCES users(id),
  shown_hash TEXT NOT NULL,                            -- exactly what the customer was asked to review
  requested_by TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(version_id)
);

-- Comments and routing around the workflow (the state changes themselves are in workflow_transitions).
CREATE TABLE approval_actions(
  id SERIAL PRIMARY KEY,
  version_id INTEGER NOT NULL REFERENCES invitation_versions(id),
  action TEXT NOT NULL,                                -- submit | review_start | internal_changes | sent_to_customer | approve | changes | reject | revoke | assign | revision
  actor TEXT NOT NULL,
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX approval_actions_version ON approval_actions(version_id, id);

-- Immutable approval evidence: who approved which exact content, when, and how.
CREATE TABLE approval_snapshots(
  id SERIAL PRIMARY KEY,
  version_id INTEGER NOT NULL UNIQUE REFERENCES invitation_versions(id),
  invitation_id INTEGER NOT NULL REFERENCES invitations(id),
  customer_id INTEGER NOT NULL REFERENCES users(id),
  content JSONB NOT NULL,
  content_hash TEXT NOT NULL,
  method TEXT NOT NULL,                                -- authenticated_session
  approved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip TEXT,
  user_agent TEXT,
  session_ref TEXT                                     -- first 12 chars of the session token hash (links to the sign-in, not the secret)
);
CREATE TRIGGER approval_snapshots_immutable BEFORE UPDATE OR DELETE ON approval_snapshots FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE notifications(
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT,
  text TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user ON notifications(user_id, id DESC);

-- optimistic-lock counter for concurrent editors of a draft
ALTER TABLE invitation_versions ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;

INSERT INTO invitation_templates(slug,name,category,theme,defaults,sort_order) VALUES
 ('wedding-classic','زفاف كلاسيكي','wedding','classic','{"palette":"gold","intro":"يتشرف أهل العروسين بدعوتكم لحضور حفل زفاف","footer":"بحضوركم تكتمل فرحتنا","show_bism":true}',1),
 ('wedding-modern','زفاف عصري','wedding','modern','{"palette":"navy","intro":"يسعدنا دعوتكم لمشاركتنا فرحة","footer":"نتشرف بحضوركم","show_bism":true}',2),
 ('graduation','حفل تخرج','graduation','festive','{"palette":"emerald","intro":"يسرنا دعوتكم لحضور حفل تخرج","footer":"فرحتنا لا تكتمل إلا بكم","show_bism":false}',3),
 ('newborn','استقبال مولود','newborn','floral','{"palette":"rose","intro":"بكل الحب نشارككم فرحة قدوم","footer":"بحضوركم ودعواتكم","show_bism":true}',4),
 ('national-day','اليوم الوطني','national','festive','{"palette":"emerald","intro":"بمناسبة اليوم الوطني ندعوكم لحضور","footer":"عزنا بوطننا","show_bism":false}',5),
 ('general','مناسبة عامة','general','modern','{"palette":"plum","intro":"يسعدنا دعوتكم لحضور","footer":"نتشرف بحضوركم","show_bism":false}',6);
