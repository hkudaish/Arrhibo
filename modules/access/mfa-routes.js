'use strict';
// HTTP surface of the staff second factor. Self-service routes (status, enrol, confirm, verify, disable) are open to any signed-in staff member;
// the switch that makes the factor compulsory, and resetting someone else's, belong to the system administrator (permission mfa.manage).
module.exports = (app, { auth, audit, db }) => {
  const { mfa, needAdmin, needStaffAny } = auth;
  const wrap = fn => async (req, res, next) => {
    try { res.json(await fn(req)); }
    catch (e) { if (e && e.code && e.status) return res.status(e.status).json({ error: e.error, code: e.code }); next(e); }
  };
  const rec = (req, action, detail) => audit.record(req, action, 'admin', req.admin.id, detail);
  const label = req => req.admin.email || req.admin.phone || req.admin.name || 'admin';
  const tok = req => req.authSession && req.authSession.token;

  app.get('/api/admin/mfa/status', needStaffAny, wrap(req => mfa.status(req.admin.id, req.authSession)));
  app.post('/api/admin/mfa/enroll', needStaffAny, wrap(async req => { const r = await mfa.enroll(req.admin.id, label(req)); await rec(req, 'mfa.enroll_started', {}); return r; }));
  app.post('/api/admin/mfa/confirm', needStaffAny, wrap(async req => { const r = await mfa.confirm(req.admin.id, (req.body || {}).code, tok(req)); await rec(req, 'mfa.enabled', {}); return r; }));
  app.post('/api/admin/mfa/verify', needStaffAny, wrap(async req => { const r = await mfa.verify(req.admin.id, req.body || {}, tok(req)); await rec(req, (req.body || {}).recovery ? 'mfa.recovery_used' : 'mfa.verified', {}); return r; }));
  app.post('/api/admin/mfa/disable', needStaffAny, wrap(async req => { const r = await mfa.disable(req.admin.id, req.authSession); await rec(req, 'mfa.disabled', {}); return r; }));

  app.get('/api/admin/mfa/users', needAdmin, wrap(async () => ({ users: await mfa.users(), config: await mfa.config() })));
  app.put('/api/admin/mfa/config', needAdmin, wrap(async req => { const r = await mfa.setEnforce(req.admin, req.authSession, !!(req.body || {}).enforce); await rec(req, 'mfa.enforce', { enforce: r.enforce }); return r; }));
  app.post('/api/admin/mfa/reset/:aid', needAdmin, wrap(async req => {
    const id = parseInt(req.params.aid, 10) || 0; if (!(await db.one('SELECT 1 x FROM admins WHERE id=?', id))) return { ok: false };
    const r = await mfa.reset(id); await audit.record(req, 'mfa.reset', 'admin', id, {}); return r;
  }));
};
