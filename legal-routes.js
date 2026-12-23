'use strict';
// HTTP surface for legal-document drafts (see legal-workflow.js) and for the vendor's agreement document.
const crypto = require('node:crypto');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

module.exports = (app, { db, needAdmin, needVendor, audit, workflow, current, parse, initialText, brand = 'المنصة' }) => {
  const wrap = fn => async (req, res, next) => { try { res.json(await fn(req)); } catch (e) { if (e && e.code && e.status) return res.status(e.status).json({ error: e.error, code: e.code }); next(e); } };
  const tag = req => `admin:${req.admin.id}`;
  const names = async rows => {
    const ids = [...new Set(rows.flatMap(r => [r.createdBy, r.submittedBy, r.reviewedBy]).filter(x => /^admin:\d+$/.test(x || '')).map(x => parseInt(x.slice(6), 10)))];
    if (!ids.length) return rows; const m = Object.fromEntries((await db.q(`SELECT id, COALESCE(name, email, phone) n FROM admins WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)).map(a => [`admin:${a.id}`, a.n]));
    return rows.map(r => ({ ...r, createdBy: m[r.createdBy] || r.createdBy, submittedBy: m[r.submittedBy] || r.submittedBy, reviewedBy: m[r.reviewedBy] || r.reviewedBy }));
  };
  const rec = (req, action, id, detail) => audit && audit.record(req, action, 'legal', id, detail);

  app.get('/api/admin/legal-drafts/config', needAdmin, wrap(() => workflow.config()));
  app.put('/api/admin/legal-drafts/config', needAdmin, wrap(async req => { const c = await workflow.setConfig(req.body); await rec(req, 'legal.workflow_config', null, c); return c; }));
  app.get('/api/admin/legal-drafts', needAdmin, wrap(async req => ({ drafts: await names(await workflow.list(req.query.slug)), config: await workflow.config(), statuses: workflow.STATUS_LABEL })));
  app.get('/api/admin/legal-drafts/:did', needAdmin, wrap(async req => (await names([await workflow.detail(parseInt(req.params.did, 10) || 0)]))[0]));
  app.post('/api/admin/legal-drafts', needAdmin, wrap(async req => { const r = await workflow.create(req.body, tag(req)); await rec(req, 'legal.draft_create', r.id, { slug: (req.body || {}).slug }); return r; }));
  app.put('/api/admin/legal-drafts/:did', needAdmin, wrap(async req => workflow.edit(parseInt(req.params.did, 10) || 0, req.body, tag(req))));
  app.post('/api/admin/legal-drafts/:did/submit', needAdmin, wrap(async req => { const id = parseInt(req.params.did, 10) || 0, r = await workflow.submit(id, req.body, tag(req)); await rec(req, 'legal.draft_submit', id, {}); return r; }));
  app.post('/api/admin/legal-drafts/:did/review', needAdmin, wrap(async req => { const id = parseInt(req.params.did, 10) || 0, r = await workflow.review(id, req.body || {}, tag(req)); await rec(req, 'legal.draft_review', id, { decision: (req.body || {}).decision, effectiveOn: (req.body || {}).effectiveOn }); return r; }));
  app.post('/api/admin/legal-drafts/:did/publish', needAdmin, wrap(async req => { const id = parseInt(req.params.did, 10) || 0, r = await workflow.publish(id, tag(req)); await rec(req, 'legal.draft_publish', id, { rev: r.rev }); return r; }));
  app.post('/api/admin/legal-drafts/:did/withdraw', needAdmin, wrap(async req => { const id = parseInt(req.params.did, 10) || 0, r = await workflow.withdraw(id); await rec(req, 'legal.draft_withdraw', id, {}); return r; }));

  // ---- the vendor's agreement: who accepted which version and when, with the text in force and its digest
  async function agreement(vendorId) {
    const v = await db.one('SELECT id, name, phone, email, city, category_label, terms_version, terms_accepted_at FROM vendors WHERE id=?', vendorId); if (!v) return null;
    const live = await current(db, 'vendor-terms'), text = live.body || initialText('vendor-terms'), doc = parse(text), digest = crypto.createHash('sha256').update(text).digest('hex');
    const block = p => Array.isArray(p) ? `<ul>${p.slice(1).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : `<p>${esc(p.replace('{B}', brand))}</p>`;
    const when = v.terms_accepted_at ? new Date(v.terms_accepted_at).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh' }) : null;
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>اتفاقية الشراكة — ${esc(v.name)}</title><meta name="robots" content="noindex"><style>body{font-family:Tahoma,Arial,sans-serif;margin:24px;color:#111;line-height:1.8}h1,h2{margin:12px 0 4px}small{color:#555}@media print{.np{display:none}}</style></head><body>
<h1>اتفاقية الشراكة</h1><p><b>المورد:</b> ${esc(v.name)} ${v.category_label ? '— ' + esc(v.category_label) : ''} ${v.city ? '— ' + esc(v.city) : ''}<br>${v.phone ? 'الجوال: ' + esc(v.phone) + '<br>' : ''}${v.email ? 'البريد: ' + esc(v.email) + '<br>' : ''}
${when ? `<b>وافق على الشروط بتاريخ:</b> ${esc(when)} — نسخة الشروط وقتها: ${esc(v.terms_version || '')}` : '<b>لم تُسجَّل موافقة بعد.</b>'}</p>
<p><small>النص أدناه هو النص النافذ الآن (${live.id ? 'تعديل رقم ' + live.id : 'النص الأصلي'}). إن اختلف عن النسخة التي وافق عليها المورد وقت التسجيل فالمرجع سجل الإصدارات في الإعدادات.</small></p>
${doc.intro.map(block).join('')}${doc.sections.map(([h, parts]) => `<h2>${esc(h)}</h2>${parts.map(block).join('')}`).join('')}
<p><small>البصمة الرقمية للنص: ${esc(digest)}</small></p><p class="np"><a href="?print=1">طباعة / حفظ PDF</a></p><script src="/print-doc.js"></script></body></html>`;
  }
  const send = (res, body) => body ? res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }).send(body) : res.sendStatus(404);
  app.get('/api/admin/vendors/:vid/agreement/print', needAdmin, async (req, res, next) => { try { send(res, await agreement(parseInt(req.params.vid, 10) || 0)); } catch (e) { next(e); } });
  if (needVendor) app.get('/api/vendor/agreement/print', needVendor, async (req, res, next) => { try { send(res, await agreement(req.vendorId)); } catch (e) { next(e); } });
};
