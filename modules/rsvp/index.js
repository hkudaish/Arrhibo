'use strict';
// HTTP surface of RSVP. The guest-facing routes (/api/pass/:token...) stay in server.js and call passInfo / respond.
const createService = require('./service');

module.exports = function mount(app, { db, core, auth }) {
  const svc = createService({ db, core }), { WorkflowError } = core;
  const customer = req => ({ role: 'customer', id: req.user.id });
  const h = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { if (!(e instanceof WorkflowError)) throw e; res.status(e.status).json({ error: /[؀-ۿ]/.test(e.message) ? e.message : e.message, code: e.code }); }
  };
  const id = req => parseInt(req.params.id, 10) || 0;
  const noImpersonation = req => { if (req.authSession && req.authSession.impersonating) throw new WorkflowError('FORBIDDEN', 'غير مسموح أثناء العرض كعميل', 403); };

  app.get('/api/events/:id/responses', auth.needUser, h(req => svc.responses(customer(req), id(req), req.query)));
  app.get('/api/events/:id/rsvp-settings', auth.needUser, h(req => svc.getSettings(customer(req), id(req))));
  app.put('/api/events/:id/rsvp-settings', auth.needUser, h(req => svc.saveSettings(customer(req), id(req), req.body || {})));
  app.post('/api/guest-invitations/:id/rsvp', auth.needUser, h(req => { noImpersonation(req); return svc.respondFor(customer(req), id(req), req.body || {}); }));
  return svc;
};
