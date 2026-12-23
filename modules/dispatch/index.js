'use strict';
// HTTP surface of Dispatch: delivery status for the customer, manual link sharing, provider webhooks, operator health.
const createProviders = require('./providers');
const createService = require('./service');

const AR = { NOT_FOUND: 'غير موجود', AUTHORIZATION_INVALID: 'تفويض الإرسال لم يعد ساريًا', NOT_SHAREABLE: 'هذه الدعوة ليست جاهزة للمشاركة' };

module.exports = function mount(app, { db, core, auth, wa, distribution, baseUrl, express }) {
  const providers = createProviders({ wa }), svc = createService({ db, core, providers, distribution, baseUrl }), { WorkflowError } = core;
  const customer = req => ({ role: 'customer', id: req.user.id });
  const h = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { if (!(e instanceof WorkflowError)) throw e; res.status(e.status).json({ error: /[؀-ۿ]/.test(e.message) ? e.message : (AR[e.code] || e.message), code: e.code }); }
  };
  const id = req => parseInt(req.params.id, 10) || 0;
  const noImpersonation = req => { if (req.authSession && req.authSession.impersonating) throw new WorkflowError('FORBIDDEN', 'غير مسموح أثناء العرض كعميل', 403); };

  app.get('/api/events/:id/deliveries', auth.needUser, h(req => svc.deliveries(customer(req), id(req), req.query)));
  app.get('/api/deliveries/:id/timeline', auth.needUser, h(req => svc.timeline(customer(req), id(req))));
  app.get('/api/distribution/:id/manual-links', auth.needUser, h(req => svc.manualLinks(customer(req), id(req))));
  app.post('/api/deliveries/:id/shared', auth.needUser, h(req => { noImpersonation(req); return svc.markShared(customer(req), id(req)); }));
  app.get('/api/admin/dispatch/health', auth.needAdmin, h(() => svc.health()));

  // Provider callbacks. Each provider verifies its own signature; nothing is applied from an unverified request.
  const urlOf = req => `${baseUrl(req)}${req.originalUrl.split('?')[0]}`;
  app.post('/webhooks/dispatch/:provider', express.urlencoded({ extended: false, limit: '100kb' }), async (req, res) => {
    const p = providers.webhooks[req.params.provider]; if (!p) return res.sendStatus(404);
    try {
      if (!p.webhook.verify(req, { url: urlOf(req) })) return res.sendStatus(401);
      await svc.ingest(p.name, p.webhook.parse(req)); res.sendStatus(200);
    } catch (e) { console.error('dispatch webhook:', e.message); res.sendStatus(500); }                // 5xx makes the provider retry
  });
  return svc;
};
