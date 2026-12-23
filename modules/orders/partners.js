'use strict';
// HTTP surface for the partner layer: customer-vendor messaging with off-platform detection and vendor violations, alternate vendors and
// contingency plans, and the e-invoicing queue. Mounted from modules/orders/index.js, which supplies its helpers.
const createMessaging = require('./messaging');
const createAlternates = require('./alternates');
const createEinvoice = require('./einvoice');

module.exports = function mount(app, { db, WorkflowError, A, h, T, id, me, auth, svc, provOf, cust, gov, secretbox, signer = null }) {
  const fail = (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); };
  const messaging = createMessaging({ fail, log: svc.log });
  const alternates = createAlternates({ fail, log: svc.log, reassign: svc.reassign, task: svc.task, scoreOf: (hh, providerId) => gov.quality.scorecard(hh, { providerId }), db });
  const einvoice = createEinvoice({ fail, secretbox, signer });
  const noImp = req => { if (req.authSession && req.authSession.impersonating) fail('FORBIDDEN', 'غير مسموح أثناء العرض كعميل', 403); };

  // ---------- messages
  app.get('/api/my/items/:iid/messages', auth.needUser, h(req => messaging.thread(db, id(req, 'iid'), 'customer', { userId: req.user.id })));
  app.post('/api/my/items/:iid/messages', auth.needUser, h(req => { noImp(req); return T(tx => messaging.post(tx, { itemId: id(req, 'iid'), side: 'customer', sender: svc.tg(cust(req)), body: (req.body || {}).body }, { userId: req.user.id })); }));
  app.get('/api/vendor/case-items/:iid/messages', auth.needVendor, h(async req => messaging.thread(db, id(req, 'iid'), 'vendor', { providerId: (await provOf(req)).id })));
  app.post('/api/vendor/case-items/:iid/messages', auth.needVendor, h(req => T(async tx => messaging.post(tx, { itemId: id(req, 'iid'), side: 'vendor', sender: 'vendor:' + req.vendorId, body: (req.body || {}).body }, { providerId: (await provOf(req)).id }))));
  app.get('/api/admin/messages', A, h(async req => ({ messages: await messaging.flagged(db, { reviewed: req.query.reviewed === '0' ? false : undefined }) })));
  app.get('/api/admin/messages/item/:iid', A, h(req => messaging.thread(db, id(req, 'iid'), 'staff')));
  app.post('/api/admin/messages/item/:iid', A, h(req => T(tx => messaging.post(tx, { itemId: id(req, 'iid'), side: 'staff', sender: me(req), body: (req.body || {}).body }))));
  app.post('/api/admin/messages/:mid/review', A, h(req => T(tx => messaging.review(tx, id(req, 'mid'), me(req)))));

  // ---------- violations
  app.get('/api/admin/violations', A, h(async req => ({ violations: await messaging.violations(db, { status: req.query.status, providerId: parseInt(req.query.providerId, 10) || null }), standing: await messaging.standing(db) })));
  app.post('/api/admin/violations/:vid/decide', A, h(req => T(tx => messaging.decide(tx, id(req, 'vid'), req.body || {}, me(req)))));
  app.get('/api/vendor/violations', auth.needVendor, h(async req => messaging.violations(db, { providerId: (await provOf(req)).id })));
  app.post('/api/vendor/violations/:vid/object', auth.needVendor, h(req => T(async tx => messaging.object(tx, id(req, 'vid'), (req.body || {}).text, (await provOf(req)).id))));

  // ---------- alternates
  app.get('/api/admin/alternates/suggest', A, h(async req => ({ suggestions: await alternates.suggest(db, req.query.itemId) })));
  app.post('/api/admin/alternates/assign', A, h(req => T(tx => alternates.assign(tx, req.body || {}, me(req), svc.adminActor ? svc.adminActor(req) : { role: 'admin', id: req.admin.id }))));
  app.get('/api/admin/alternates/plans', A, h(async () => ({ plans: await alternates.plans(db) })));
  app.post('/api/admin/alternates/plans', A, h(req => T(tx => alternates.addPlan(tx, req.body, me(req)))));
  app.post('/api/admin/alternates/plans/:pid/stop', A, h(req => T(tx => alternates.stopPlan(tx, id(req, 'pid')))));

  // ---------- e-invoicing
  app.get('/api/admin/einvoice/status', A, h(async () => ({ ...(await einvoice.status(db)), submissions: await einvoice.submissions(db) })));
  app.put('/api/admin/einvoice/config', A, h(req => T(tx => einvoice.setConfig(tx, req.body))));
  app.post('/api/admin/einvoice/run', A, h(async () => { const prepared = await T(tx => einvoice.prepare(tx)), r = await T(tx => einvoice.process(tx)); return { prepared, ...r }; }));
  app.get('/api/admin/einvoice/:iid/xml', A, async (req, res, next) => {
    try { const d = await einvoice.documentOf(db, id(req, 'iid')); if (!d) return res.sendStatus(404); res.set({ 'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': `attachment; filename="invoice-${d.icv}.xml"`, 'Cache-Control': 'no-store' }).send(d.xml); } catch (e) { next(e); }
  });
  return { messaging, alternates, einvoice, tick: async () => ({ einvoicePrepared: await T(tx => einvoice.prepare(tx)), ...(await T(tx => einvoice.process(tx))), alternates: await alternates.chase() }) };
};
