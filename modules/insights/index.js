'use strict';
// HTTP surface of Insights: customer dashboard + analytics, admin dashboard, readiness probe and metrics.
const crypto = require('node:crypto');
const createService = require('./service');

module.exports = function mount(app, { db, core, auth }) {
  const svc = createService({ db, core }), { WorkflowError } = core;
  const h = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { if (!(e instanceof WorkflowError)) throw e; res.status(e.status).json({ error: e.message, code: e.code }); }
  };
  const id = req => parseInt(req.params.id, 10) || 0;
  app.get('/api/me/dashboard', auth.needUser, h(req => svc.customerDashboard(req.user.id)));
  app.get('/api/events/:id/analytics', auth.needUser, h(req => svc.eventAnalytics({ role: 'customer', id: req.user.id }, id(req))));
  app.get('/api/admin/insights', auth.needAdmin, h(() => svc.adminDashboard()));

  // Readiness: public, reveals nothing but up/down.
  app.get('/healthz', async (req, res) => { try { await db.one('SELECT 1 x'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); } });
  // Metrics for a scraper: same shared secret as the worker tick.
  app.get('/internal/metrics', async (req, res) => {
    const want = process.env.WORKER_SECRET, got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const a = Buffer.from(got), b = Buffer.from(want || '');
    if (!want || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.sendStatus(401);
    res.type('text/plain').send(await svc.metrics());
  });
  return svc;
};
