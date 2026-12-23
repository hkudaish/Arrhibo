'use strict';
// HTTP surface of Attendance. The QR scan route itself stays in server.js (it shares the gate-token lookup) and delegates to scan().
const createService = require('./service');

module.exports = function mount(app, { db, core, auth }) {
  const svc = createService({ db, core }), { WorkflowError } = core;
  const h = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { if (!(e instanceof WorkflowError)) throw e; res.status(e.status).json({ error: e.message, code: e.code }); }
  };
  const ip = req => String(req.ip || '').slice(0, 64);
  const gate = async (req, res) => { const e = await db.one('SELECT * FROM events WHERE gate_token=? AND paid=1', req.params.gate); if (!e) { res.sendStatus(404); return null; } return e; };

  app.post('/api/gate/:gate/checkout', async (req, res) => { const e = await gate(req, res); if (e) res.json(await svc.checkout(e, req.body.code, ip(req))); });
  app.post('/api/guest-invitations/:id/admit', auth.needUser, h(req => {
    if (req.authSession && req.authSession.impersonating) throw new WorkflowError('FORBIDDEN', 'غير مسموح أثناء العرض كعميل', 403);
    return svc.manualAdmit({ role: 'customer', id: req.user.id }, parseInt(req.params.id, 10) || 0, req.body || {}, ip(req));
  }));
  return svc;
};
