'use strict';
// HTTP surface of Distribution Management. Authorizing is the signed-in customer's own act; nobody else can do it for them.
const createService = require('./service');

const AR = { NOT_FOUND: 'غير موجود', FORBIDDEN: 'غير مصرح لك بهذا الإجراء', REASON_REQUIRED: 'اكتب السبب', NOT_PAID: 'أكمل الدفع لتفعيل المناسبة', NOTHING_TO_SEND: 'لا يوجد مستلمون مؤهلون للإرسال' };

module.exports = function mount(app, { db, core, auth, settings, guests, invitations }) {
  const svc = createService({ db, core, settings, guests, invitations }), { WorkflowError } = core;
  const customer = req => ({ role: 'customer', id: req.user.id });
  const noImpersonation = req => { if (req.authSession && req.authSession.impersonating) throw new WorkflowError('FORBIDDEN', 'Authorization cannot be given while viewing as the customer', 403); };
  const h = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { if (!(e instanceof WorkflowError)) throw e; res.status(e.status).json({ error: /[؀-ۿ]/.test(e.message) ? e.message : (AR[e.code] || e.message), code: e.code, detail: e.detail }); }
  };
  const id = req => parseInt(req.params.id, 10) || 0;
  const meta = req => ({ ip: String(req.ip || '').slice(0, 64), ua: req.headers['user-agent'], sessionRef: req.authSession ? req.authSession.token.slice(0, 12) : null });

  app.get('/api/events/:id/distribution', auth.needUser, h(req => svc.review(customer(req), id(req))));
  app.post('/api/events/:id/distribution/authorize', auth.needUser, h(req => { noImpersonation(req); return svc.authorize(customer(req), id(req), req.body || {}, meta(req)); }));
  app.post('/api/events/:id/distribution/return', auth.needUser, h(req => svc.returnForChanges(customer(req), id(req), (req.body || {}).comment)));
  // the customer stops their own authorization; an admin (also while viewing as the customer) does it as an admin, with a reason
  app.post('/api/distribution/:id/revoke', (req, res, next) => (req.user || req.can('distribution.manage')) ? next() : res.status(req.isStaff ? 403 : 401).json({ error: req.isStaff ? 'غير مصرح' : 'سجّل الدخول أولاً' }),
    h(req => { const a = (!req.user || (req.authSession && req.authSession.impersonating)) ? (req.can('distribution.manage') ? { role: 'admin', id: req.admin.id } : null) : customer(req); if (!a) throw new WorkflowError('FORBIDDEN', 'Forbidden', 403); return svc.revoke(a, id(req), (req.body || {}).reason); }));
  app.get('/api/admin/distributions', auth.needAdmin, h(() => svc.adminList()));
  return svc;
};
