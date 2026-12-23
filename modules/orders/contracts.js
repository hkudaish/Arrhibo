'use strict';
// The electronic contract of an order: a frozen record of exactly what was agreed (parties, services, prices, who collects, the cancellation
// policy each service was booked under, the payment schedule) tied to the version of the published terms in force. It carries a digest so any
// later change is detectable. If the order changes (a service is added or cancelled) a NEW version is issued; an accepted version is never
// edited. The customer's confirmation of the order is their acceptance of the version in front of them.
const crypto = require('node:crypto');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sar = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const CLAUSES = [
  'يخضع هذا العقد للشروط والأحكام المنشورة على المنصة بالنسخة المذكورة أعلاه، وتُعد جزءاً لا يتجزأ منه، وتتقدم عليها بنوده الخاصة بهذا الطلب عند التعارض.',
  'تُنفَّذ كل خدمة من الجهة المذكورة أمامها بالسعر والموعد المبيّنين، وتتابع المنصة تنفيذها وتنسقه مع الجهة المنفذة وتستقبل أي شكوى عليها.',
  'تحصّل المنصة قيمة الخدمات افتراضياً، وإن كانت جهة التحصيل للخدمة هي المورد فيُبيَّن ذلك أمامها وتُدفع له مباشرة.',
  'يخضع إلغاء كل خدمة لسياسة الإلغاء المبيّنة أمامها وقت الحجز، وإذا ألغى المورد الخدمة أو لم ينفذها يُرد للعميل ما دفعه كاملاً.',
  'تُرد المبالغ المستحقة بالوسيلة نفسها التي دُفعت بها متى أمكن، ويحق للعميل تقديم شكوى أو نزاع من صفحة طلبه وتُعالج وفق مهل المنصة.',
];
// keys are sorted so the digest survives a round trip through jsonb, which reorders them
const stable = v => Array.isArray(v) ? '[' + v.map(stable).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}' : JSON.stringify(v);
const digestOf = body => crypto.createHash('sha256').update(stable(body)).digest('hex');

function create({ fail, termsVersion, entity }) {
  async function build(h, c) {
    const items = await h.q(`SELECT i.id, i.title, i.amount, i.stage, to_char(i.scheduled_for,'YYYY-MM-DD') sched, p.name provider, p.kind pkind, COALESCE(f.collector,'platform') collector, pol.tiers
      FROM case_items i LEFT JOIN providers p ON p.id=i.provider_id LEFT JOIN item_fees f ON f.case_item_id=i.id AND f.superseded_at IS NULL LEFT JOIN item_policies pol ON pol.case_item_id=i.id
      WHERE i.case_id=? AND i.stage<>'CANCELLED' ORDER BY i.id`, c.id);
    const e = await entity(h);
    return {
      termsVersion: termsVersion(),
      parties: { platform: { name: e.name || 'المنصة', crNumber: e.crNumber || '', vatNumber: e.vatNumber || '', address: e.address || '' }, customer: { name: c.customer_name || '', phone: c.customer_phone || '' } },
      order: { ref: c.ref, kind: c.kind },
      items: items.map(i => ({ title: i.title, provider: i.provider && i.pkind === 'vendor' ? i.provider : 'المنصة', amount: Number(i.amount), collectedBy: i.collector, serviceDate: i.sched || null, cancellation: (typeof i.tiers === 'string' ? JSON.parse(i.tiers) : i.tiers) || null })),
      total: Number(items.reduce((a, i) => a + Number(i.amount), 0).toFixed(2)),
      payment: { requiredNow: Number(c.required_now), collectedByPlatform: Number(items.filter(i => i.collector !== 'vendor').reduce((a, i) => a + Number(i.amount), 0).toFixed(2)) },
      clauses: CLAUSES,
    };
  }
  const row = async (h, caseId) => h.one('SELECT * FROM order_contracts WHERE case_id=? ORDER BY version DESC LIMIT 1', caseId);
  const view = (r, withBody) => r && ({ id: r.id, caseId: r.case_id, version: r.version, termsVersion: r.terms_version, digest: r.digest, createdAt: r.created_at, acceptedAt: r.accepted_at, acceptedBy: r.accepted_by, acceptedHow: r.accepted_how, ...(withBody ? { body: typeof r.body === 'string' ? JSON.parse(r.body) : r.body } : {}) });

  // the current contract of the order: reused while nothing changed, a new version when the order did
  async function current(h, caseId) {
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', caseId); if (!c) fail('NOT_FOUND', 'الطلب غير موجود', 404);
    const body = await build(h, c); if (!body.items.length) fail('NO_ITEMS', 'لا خدمات في الطلب بعد', 409);
    const d = digestOf(body), last = await row(h, c.id);
    if (last && last.digest === d) return last;
    const id = await h.ins('INSERT INTO order_contracts(case_id,version,terms_version,body,digest) VALUES(?,?,?,?::jsonb,?)', c.id, last ? last.version + 1 : 1, body.termsVersion, JSON.stringify(body), d);
    return h.one('SELECT * FROM order_contracts WHERE id=?', id);
  }
  // acceptance of the current version (`how`: customer_confirmed | staff_recorded)
  async function accept(h, caseId, actor, how) {
    const r = await current(h, caseId); if (r.accepted_at) return view(r);
    await h.run('UPDATE order_contracts SET accepted_at=now(), accepted_by=?, accepted_how=? WHERE id=? AND accepted_at IS NULL', actor, how, r.id);
    return view(await h.one('SELECT * FROM order_contracts WHERE id=?', r.id));
  }
  async function list(h, caseId) { return (await h.q('SELECT * FROM order_contracts WHERE case_id=? ORDER BY version DESC', caseId)).map(r => view(r)); }
  async function get(h, caseId, version) {
    const r = version ? await h.one('SELECT * FROM order_contracts WHERE case_id=? AND version=?', caseId, parseInt(version, 10) || 0) : await row(h, caseId);
    if (!r) fail('NOT_FOUND', 'لا يوجد عقد لهذا الطلب بعد', 404); return r;
  }
  // the stored body still matches its digest (nothing tampered with it)
  const intact = r => digestOf(typeof r.body === 'string' ? JSON.parse(r.body) : r.body) === r.digest;
  function html(r) {
    const b = typeof r.body === 'string' ? JSON.parse(r.body) : r.body, p = b.parties;
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>عقد الطلب ${esc(b.order.ref)}</title><meta name="robots" content="noindex">
<style>body{font-family:Tahoma,Arial,sans-serif;margin:24px;color:#111;line-height:1.7}table{width:100%;border-collapse:collapse;margin:12px 0}td,th{border:1px solid #bbb;padding:6px 8px;text-align:right}th{background:#f3f3f3}small{color:#555}@media print{.np{display:none}}</style></head><body>
<h1>عقد طلب خدمات</h1><p>رقم الطلب: <b>${esc(b.order.ref)}</b> · نسخة العقد: ${r.version} · نسخة الشروط: ${esc(r.terms_version)} · أُنشئ: ${esc(new Date(r.created_at).toLocaleDateString('en-GB'))}</p>
<p><b>الطرف الأول (المنصة):</b> ${esc(p.platform.name)}${p.platform.crNumber ? ` — سجل تجاري ${esc(p.platform.crNumber)}` : ''}${p.platform.address ? ` — ${esc(p.platform.address)}` : ''}<br><b>الطرف الثاني (العميل):</b> ${esc(p.customer.name)} ${esc(p.customer.phone)}</p>
<table><tr><th>الخدمة</th><th>الجهة المنفذة</th><th>الموعد</th><th>السعر (ر.س)</th><th>جهة التحصيل</th><th>سياسة الإلغاء</th></tr>${b.items.map(i => `<tr><td>${esc(i.title)}</td><td>${esc(i.provider)}</td><td>${esc(i.serviceDate || '—')}</td><td>${sar(i.amount)}</td><td>${i.collectedBy === 'vendor' ? 'المورد مباشرة' : 'المنصة'}</td><td>${i.cancellation ? [...i.cancellation].sort((x, y) => y.days - x.days).map(t => `قبل ${t.days} يوم فأكثر: يُرد ${t.pct}٪`).join('<br>') : 'وفق الشروط'}</td></tr>`).join('')}
<tr><td colspan="3"><b>الإجمالي</b></td><td colspan="3"><b>${sar(b.total)}</b></td></tr></table>
<p>الدفعة المطلوبة الآن: ${sar(b.payment.requiredNow)} ر.س.</p><ol>${b.clauses.map(c => `<li>${esc(c)}</li>`).join('')}</ol>
<p>${r.accepted_at ? `<b>تمت الموافقة</b> بتاريخ ${esc(new Date(r.accepted_at).toLocaleString('en-GB'))} ${r.accepted_how === 'customer_confirmed' ? '(بتأكيد العميل للطلب)' : '(سجّلها فريق المنصة)'}.` : '<b>لم تتم الموافقة بعد.</b>'}</p>
<p><small>البصمة الرقمية للعقد: ${esc(r.digest)}</small></p><p class="np"><a href="?print=1">طباعة / حفظ PDF</a></p><script src="/print-doc.js"></script></body></html>`;
  }
  return { current, accept, list, get, view, intact, html, digestOf, CLAUSES };
}
module.exports = create;
