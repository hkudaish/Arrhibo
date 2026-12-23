-- Users, roles and permissions (RBAC), event coordinators, vendor account lifecycle, staff/vendor notifications, tamper-proof audit.
-- Additive: existing admins keep their role ('admin' = system administrator, 'designer'), existing vendors and orders keep working.

-- ---------- roles. level orders them: nobody manages an account or role at or above their own level (system administrators excepted).
CREATE TABLE roles(
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  level INTEGER NOT NULL CHECK (level BETWEEN 1 AND 100),
  permissions TEXT[] NOT NULL DEFAULT '{}',       -- '*' = every permission
  is_system BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO roles(slug,name,description,level,permissions,is_system) VALUES
  ('admin','مدير النظام','جميع الصلاحيات الإدارية والتشغيلية والتقنية',100,'{*}',true),
  ('supervisor','مشرف النظام','جميع الصلاحيات عدا إدارة حسابات مديري النظام ومشرفي النظام',80,'{*}',true),
  ('coordinator','منسق المناسبات','متابعة المناسبات والمهام المسندة إليه فقط',40,'{cases.view,cases.update}',true),
  ('designer','مصمم','طابور التصاميم فقط',30,'{design.queue}',true);

ALTER TABLE admins ADD COLUMN grants TEXT[] NOT NULL DEFAULT '{}';     -- extra permissions for this person
ALTER TABLE admins ADD COLUMN denies TEXT[] NOT NULL DEFAULT '{}';     -- permissions withheld from this person
ALTER TABLE admins ADD COLUMN created_by INTEGER;
UPDATE admins SET role='admin' WHERE role NOT IN (SELECT slug FROM roles);
ALTER TABLE admins ADD CONSTRAINT admins_role_fk FOREIGN KEY (role) REFERENCES roles(slug);

-- ---------- event coordinator of an order / event (kept apart from cases.owner, which changes with every stage)
ALTER TABLE cases ADD COLUMN coordinator_id INTEGER REFERENCES admins(id) ON DELETE SET NULL;
CREATE INDEX cases_coordinator ON cases(coordinator_id);

-- ---------- vendor account lifecycle
-- draft | pending_review | needs_info | pending_approval | approved | rejected | suspended | inactive
ALTER TABLE vendors ADD COLUMN status_note TEXT;
ALTER TABLE vendors ADD COLUMN requested_services TEXT;      -- JSON array of service ids the vendor asked to offer
ALTER TABLE vendors ADD COLUMN allowed_services TEXT;        -- JSON array of service ids; NULL = not restricted (existing vendors)
ALTER TABLE vendors ADD COLUMN perms TEXT;                   -- JSON array of capabilities; NULL = all
ALTER TABLE vendors ADD COLUMN submitted_at TIMESTAMPTZ;
ALTER TABLE vendors ADD COLUMN reviewed_at TIMESTAMPTZ;
ALTER TABLE vendors ADD COLUMN reviewed_by INTEGER;
UPDATE vendors SET status='approved' WHERE status IS NULL;
UPDATE vendors SET status='pending_review' WHERE status='pending';
UPDATE vendors SET status='suspended' WHERE status='approved' AND is_active=0;

CREATE TABLE vendor_documents(
  id SERIAL PRIMARY KEY,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX vendor_documents_vendor ON vendor_documents(vendor_id, id);

-- ---------- in-app notifications for staff and vendors (customers already have `notifications`)
CREATE TABLE account_notifications(
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('admin','vendor')),
  account_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  text TEXT NOT NULL,
  link TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX account_notifications_to ON account_notifications(kind, account_id, id DESC);

-- ---------- audit log: who (name and address too), and it can only be appended to
ALTER TABLE audit_logs ADD COLUMN actor_name TEXT;
ALTER TABLE audit_logs ADD COLUMN ip TEXT;
CREATE TRIGGER audit_logs_immutable BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
