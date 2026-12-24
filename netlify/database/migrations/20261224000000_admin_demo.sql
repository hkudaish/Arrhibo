-- Only a mode pointer is stored in the real DB; no demo business records go here.
CREATE TABLE demo_sessions (
  token TEXT PRIMARY KEY REFERENCES sessions(token) ON DELETE CASCADE,
  admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('customer','vendor','admin')),
  bypass BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
