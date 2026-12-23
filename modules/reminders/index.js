'use strict';
// HTTP surface of reminders: preview (who would be reminded) and send now. The automatic one is an event rule (rsvp-settings).
const createService = require('./service');

module.exports = function mount(app, { db, core, auth, distribution }) {
  const svc = createService({ db, core, distribution }), { WorkflowError } = core;
  const h = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { if (!(e instanceof WorkflowError)) throw e; res.status(e.status).json({ error: e.message, code: e.code }); }
  };
  const id = req => parseInt(req.params.id, 10) || 0, me = req => ({ role: 'customer', id: req.user.id });
  app.get('/api/events/:id/reminders', auth.needUser, h(req => svc.preview(me(req), id(req))));
  app.post('/api/events/:id/reminders', auth.needUser, h(req => {
    if (req.authSession && req.authSession.impersonating) throw new WorkflowError('FORBIDDEN', 'غير مسموح أثناء العرض كعميل', 403);
    return svc.send(me(req), id(req));
  }));
  return svc;
};
