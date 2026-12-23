'use strict';
// HTTP surface of the governance layer: change requests after confirmation, quality checklists and the vendor scorecard, and the compliance
// registers. Mounted from modules/orders/index.js, which supplies its helpers.
const createChanges = require('./changes');
const createQuality = require('./quality');
const createCompliance = require('./compliance');
const { toCsv } = require('./reports');

module.exports = function mount(app, { db, WorkflowError, A, h, T, id, me, auth, svc, mine, provOf, cust, rf, fin }) {
  const fail = (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); };
  const changes = createChanges({
    fail, log: svc.log, addItem: svc.addItem, moveItem: svc.moveItem, reschedule: svc.reschedule, task: svc.task, refresh: svc.refresh, refunds: rf, SYS: svc.SYS,
    // the customer's acceptance of the change is also their acceptance of the order's new contract version
    onApplied: async (tx, caseId, actor, how) => { try { await fin.contracts.accept(tx, caseId, actor, how); } catch (e) { if (!(e instanceof WorkflowError)) throw e; } },
  });
  const quality = createQuality({ fail, log: svc.log, task: svc.task }), compliance = createCompliance({ fail });

  // ---------- change requests
  app.get('/api/admin/change-requests', A, h(async req => ({ requests: await changes.list(db, { status: req.query.status || 'open', caseId: parseInt(req.query.caseId, 10) || null }), kinds: changes.KIND })));
  app.post('/api/admin/change-requests', A, h(req => T(tx => changes.open(tx, req.body, me(req), 'staff'))));
  app.post('/api/admin/change-requests/:cid/quote', A, h(req => T(tx => changes.quote(tx, id(req, 'cid'), req.body || {}, me(req)))));
  app.post('/api/admin/change-requests/:cid/reject', A, h(req => T(tx => changes.reject(tx, id(req, 'cid'), req.body || {}, me(req)))));
  app.post('/api/admin/change-requests/:cid/decide', A, h(req => T(tx => changes.decide(tx, id(req, 'cid'), req.body || {}, me(req), 'staff'))));
  const owns = async (tx, cid, req) => { const r = await tx.one('SELECT c.user_id FROM change_requests r JOIN cases c ON c.id=r.case_id WHERE r.id=?', cid); if (!r || r.user_id !== req.user.id) fail('NOT_FOUND', 'الطلب غير موجود', 404); };
  app.get('/api/my/cases/:id/changes', auth.needUser, h(async req => { await mine(req); return { requests: await changes.list(db, { caseId: id(req), userId: req.user.id }), kinds: changes.KIND }; }));
  app.post('/api/my/cases/:id/changes', auth.needUser, h(async req => { await mine(req); if (req.authSession && req.authSession.impersonating) fail('FORBIDDEN', 'غير مسموح أثناء العرض كعميل', 403); return T(tx => changes.open(tx, { ...(req.body || {}), caseId: id(req) }, svc.tg(cust(req)), 'customer')); }));
  app.post('/api/my/changes/:cid/decide', auth.needUser, h(req => { if (req.authSession && req.authSession.impersonating) fail('FORBIDDEN', 'غير مسموح أثناء العرض كعميل', 403); return T(async tx => { await owns(tx, id(req, 'cid'), req); return changes.decide(tx, id(req, 'cid'), { accept: !!(req.body || {}).accept }, svc.tg(cust(req)), 'customer'); }); }));
  app.post('/api/my/changes/:cid/withdraw', auth.needUser, h(req => T(tx => changes.withdraw(tx, id(req, 'cid'), svc.tg(cust(req)), req.user.id))));

  // ---------- quality
  const range = req => ({ from: req.query.from, to: req.query.to });
  app.get('/api/admin/quality/templates', A, h(async () => ({ templates: await quality.templates(db), categories: await db.q('SELECT slug, label FROM vendor_categories ORDER BY label') })));
  app.post('/api/admin/quality/templates', A, h(req => T(tx => quality.addTemplate(tx, req.body, me(req)))));
  app.post('/api/admin/quality/templates/:tid/active', A, h(req => T(tx => quality.setActive(tx, id(req, 'tid'), !!(req.body || {}).active))));
  app.get('/api/admin/quality/items/:iid', A, h(async req => ({ template: await quality.templateFor(db, id(req, 'iid')), checks: await quality.history(db, id(req, 'iid')), passMark: quality.PASS_PCT })));
  app.post('/api/admin/quality/checks', A, h(req => T(tx => quality.record(tx, req.body || {}, me(req)))));
  app.get('/api/admin/quality/scorecard', A, h(async req => ({ vendors: await quality.scorecard(db, range(req)), weights: quality.WEIGHTS, passMark: quality.PASS_PCT })));
  app.get('/api/vendor/scorecard', auth.needVendor, h(async req => { const p = await provOf(req), [card] = await quality.scorecard(db, { ...range(req), providerId: p.id }); return { scorecard: card, failures: await quality.failures(db, p.id), weights: quality.WEIGHTS, passMark: quality.PASS_PCT }; }));

  // ---------- compliance
  app.get('/api/admin/compliance', A, h(async req => ({ summary: await compliance.summary(db), items: await compliance.list(db, { status: req.query.status, area: req.query.area }), processing: await compliance.processing(db), statuses: compliance.STATUS })));
  app.post('/api/admin/compliance/items', A, h(req => T(tx => compliance.addItem(tx, req.body, me(req)))));
  app.post('/api/admin/compliance/items/:cid/review', A, h(req => T(tx => compliance.review(tx, id(req, 'cid'), req.body, me(req)))));
  app.get('/api/admin/compliance/items/:cid/history', A, h(async req => ({ history: await compliance.history(db, id(req, 'cid')) })));
  app.post('/api/admin/compliance/processing', A, h(req => T(tx => compliance.saveProcessing(tx, req.body, me(req)))));
  app.get('/api/admin/compliance/export.csv', A, async (req, res, next) => {
    try {
      const items = await compliance.list(db), body = toCsv([['code', 'الرمز'], ['area', 'المجال'], ['title', 'المتطلب'], ['statusLabel', 'الحالة'], ['owner', 'المسؤول'], ['evidence', 'الدليل'], ['lastReviewedAt', 'آخر مراجعة'], ['nextReviewOn', 'المراجعة القادمة']], items);
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="compliance-register.csv"', 'Cache-Control': 'no-store' }).send(body);
    } catch (e) { next(e); }
  });
  return { changes, quality, compliance };
};
