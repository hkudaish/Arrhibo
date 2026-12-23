'use strict';
// HTTP surface of Guest Management. Customer-only (the event owner); tenant isolation is enforced in the service.
const createService = require('./service');

const AR = { NOT_FOUND: 'غير موجود', FORBIDDEN: 'غير مصرح لك بهذا الإجراء', NOT_PAID: 'أكمل الدفع لتفعيل المناسبة', QUOTA: 'بلغت الحد الأقصى للضيوف', INVALID: 'بيانات غير صالحة', DUPLICATE: 'مكرر',
  IN_FLIGHT: 'لبعض الضيوف دعوات قيد الإرسال', LIST_CHANGED: 'تغيّرت القائمة بعد مراجعتها', EMPTY: 'أضف ضيوفاً أولاً', FILE: 'ملف غير صالح' };

module.exports = function mount(app, { db, core, auth, normPhone, rnd }) {
  const svc = createService({ db, core, normPhone, rnd }), { WorkflowError } = core;
  const me = req => ({ role: 'customer', id: req.user.id });
  // An admin viewing as the customer may look, but never approves the customer's list for them.
  const noImpersonation = req => { if (req.authSession && req.authSession.impersonating) throw new WorkflowError('FORBIDDEN', 'Approval cannot be given while viewing as the customer', 403); };
  const h = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { if (!(e instanceof WorkflowError)) throw e; res.status(e.status).json({ error: e.message && /[؀-ۿ]/.test(e.message) ? e.message : (AR[e.code] || e.message), code: e.code, detail: e.detail }); }
  };
  const eid = req => parseInt(req.params.id, 10) || 0;
  const meta = req => ({ ip: String(req.ip || '').slice(0, 64), ua: req.headers['user-agent'], sessionRef: req.authSession ? req.authSession.token.slice(0, 12) : null });
  const L = '/api/events/:id/guest-list';

  app.get(L, auth.needUser, h(req => svc.view(me(req), eid(req), { q: req.query.q, group: req.query.group })));
  app.post(`${L}/guests`, auth.needUser, h(req => svc.addGuest(me(req), eid(req), req.body || {})));
  app.put('/api/guest-list/guests/:gid', auth.needUser, h(req => svc.updateGuest(me(req), parseInt(req.params.gid, 10) || 0, req.body || {})));
  app.post(`${L}/bulk`, auth.needUser, h(req => svc.bulk(me(req), eid(req), req.body || {})));
  app.post(`${L}/groups`, auth.needUser, h(req => svc.groupOp(me(req), eid(req), 'create', req.body || {})));
  app.put(`${L}/groups/:gid`, auth.needUser, h(req => svc.groupOp(me(req), eid(req), 'rename', { id: parseInt(req.params.gid, 10) || 0, name: (req.body || {}).name })));
  app.delete(`${L}/groups/:gid`, auth.needUser, h(req => svc.groupOp(me(req), eid(req), 'delete', { id: parseInt(req.params.gid, 10) || 0 })));
  app.post(`${L}/import/preview`, auth.needUser, h(req => svc.importPreview(me(req), eid(req), req.body || {})));
  app.post(`${L}/import/commit`, auth.needUser, h(req => svc.importCommit(me(req), eid(req), req.body || {})));
  app.post(`${L}/approve`, auth.needUser, h(req => { noImpersonation(req); return svc.approve(me(req), eid(req), (req.body || {}).listHash, meta(req)); }));
  app.get(`${L}/snapshots`, auth.needUser, h(req => svc.snapshots(me(req), eid(req))));
  return svc;
};
