'use strict';
// HTTP surface of the staged vendor approval. Each stage has its own permission (documents, legal, technical); the switch that makes the
// stages compulsory belongs to whoever may manage vendors.
const createReview = require('./vendor-review');

module.exports = (app, { auth, audit, db }) => {
  const { needAdmin } = auth, review = createReview({ db });
  const wrap = fn => async (req, res, next) => {
    try { res.json(await fn(req)); } catch (e) { if (e && e.code && e.status) return res.status(e.status).json({ error: e.error, code: e.code }); next(e); }
  };
  const me = req => req.admin.name || req.admin.email || req.admin.phone || 'admin:' + req.admin.id;
  app.get('/api/admin/vendor-reviews/config', needAdmin, wrap(() => review.config()));
  app.put('/api/admin/vendor-reviews/config', needAdmin, wrap(async req => { const c = await review.setConfig(req.body); await audit.record(req, 'vendor.review_config', 'vendor', null, c); return c; }));
  app.get('/api/admin/vendor-reviews', needAdmin, wrap(async () => ({ vendors: await review.list(), config: await review.config(), labels: review.LABEL })));
  for (const stage of review.STAGES) app.post(`/api/admin/vendor-reviews/:vid/${stage}`, needAdmin, wrap(async req => {
    const vid = parseInt(req.params.vid, 10) || 0, r = await review.review(vid, stage, req.body || {}, `admin:${req.admin.id}:${me(req)}`.slice(0, 120));
    await audit.record(req, 'vendor.review_' + stage, 'vendor', vid, { decision: (req.body || {}).decision }); return r;
  }));
};
