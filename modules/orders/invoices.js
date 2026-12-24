'use strict';
// Invoices and credit notes. Numbered without gaps per kind and year, immutable once issued (a correction is a credit note), with the
// seller's details frozen on the document. Three kinds:
//   customer     : the platform-collected services of an order, to the customer
//   commission   : the platform's commission on accepted items, to a vendor (each item is invoiced once)
//   credit_note  : reduces an invoice, never beyond its total
// The seller's details and the VAT rate are set by the administrator (entity config); until a rate is set no VAT is added and the
// document says so. These are internal tax-style documents: connecting them to the national e-invoicing system is a separate step.
const KIND_LABEL = { customer: 'فاتورة', commission: 'فاتورة عمولة', credit_note: 'إشعار دائن' };
const PREFIX = { customer: 'INV', commission: 'CINV', credit_note: 'CN' };
const ENTITY_FIELDS = ['name', 'crNumber', 'vatNumber', 'address', 'city', 'email', 'phone', 'iban'];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sar = h => (Number(h) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const vatOf = (subtotal, bp) => Math.floor((subtotal * bp + 5000) / 10000);

function create({ fail }) {
  async function entity(h) {
    try { const r = await h.one("SELECT value FROM gateway_config WHERE key='entity.config'"); const c = r ? JSON.parse(r.value) : {}; return { ...Object.fromEntries(ENTITY_FIELDS.map(k => [k, ''])), vatRatePct: 0, ...c }; }
    catch { return { ...Object.fromEntries(ENTITY_FIELDS.map(k => [k, ''])), vatRatePct: 0 }; }
  }
  async function setEntity(h, b) {
    b = b || {}; const cfg = {};
    for (const k of ENTITY_FIELDS) cfg[k] = String(b[k] ?? '').trim().slice(0, k === 'address' ? 300 : 120);
    if (!cfg.name) fail('NAME_REQUIRED', 'اكتب الاسم النظامي للمنشأة');
    if (cfg.vatNumber && !/^\d{15}$/.test(cfg.vatNumber)) fail('BAD_VAT_NUMBER', 'الرقم الضريبي 15 رقماً');
    if (cfg.crNumber && !/^\d{10}$/.test(cfg.crNumber)) fail('BAD_CR', 'رقم السجل التجاري 10 أرقام');
    const pct = Number(b.vatRatePct ?? 0); if (!isFinite(pct) || pct < 0 || pct > 100 || Math.abs(pct * 100 - Math.round(pct * 100)) > 1e-9) fail('BAD_VAT', 'نسبة الضريبة من 0 إلى 100 بحد أقصى منزلتين');
    if (pct > 0 && !cfg.vatNumber) fail('VAT_NUMBER_REQUIRED', 'اكتب الرقم الضريبي قبل تفعيل ضريبة القيمة المضافة');
    cfg.vatRatePct = pct;
    await h.run('INSERT INTO gateway_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', 'entity.config', JSON.stringify(cfg)); return cfg;
  }
  async function nextNumber(h, kind) {
    const yr = new Date().getUTCFullYear();
    const r = await h.one('INSERT INTO invoice_counters(kind,yr,last) VALUES(?,?,1) ON CONFLICT(kind,yr) DO UPDATE SET last=invoice_counters.last+1 RETURNING last', kind, yr);
    return `${process.env.ARRHIBO_DEMO_INSTANCE === '1' ? 'DEMO-' : ''}${PREFIX[kind]}-${yr}-${String(r.last).padStart(6, '0')}`;
  }
  async function sellerOf(h) {
    const e = await entity(h); if (!e.name) fail('ENTITY_REQUIRED', 'سجّل بيانات المنشأة (الاسم النظامي على الأقل) قبل إصدار الفواتير', 409);
    return { name: e.name, crNumber: e.crNumber, vatNumber: e.vatNumber, address: e.address, city: e.city, email: e.email, phone: e.phone, vatRatePct: e.vatRatePct };
  }
  async function insert(h, { kind, caseId = null, providerId = null, creditFor = null, reason = null, seller, buyer, lines, subtotal, vatBp, vat, actor }) {
    const number = await nextNumber(h, kind);
    const id = await h.ins(`INSERT INTO invoices(number,kind,case_id,provider_id,credit_for,reason,seller,buyer,lines,subtotal_halalas,vat_rate_bp,vat_halalas,total_halalas,issued_by) VALUES(?,?,?,?,?,?,?::jsonb,?::jsonb,?::jsonb,?,?,?,?,?)`,
      number, kind, caseId, providerId, creditFor, reason, JSON.stringify(seller), JSON.stringify(buyer), JSON.stringify(lines), subtotal, vatBp, vat, subtotal + vat, actor);
    return { id, number, total: (subtotal + vat) / 100 };
  }
  const bp = seller => Math.round(Number(seller.vatRatePct || 0) * 100);
  const issued = async (h, id) => { const i = await h.one('SELECT * FROM invoices WHERE id=?', id); if (!i) fail('NOT_FOUND', 'الفاتورة غير موجودة', 404); return i; };
  const credited = async (h, id) => Number((await h.one("SELECT COALESCE(SUM(total_halalas),0) s FROM invoices WHERE credit_for=?", id)).s);

  // the platform-collected, non-cancelled services of an order
  async function issueCustomer(h, caseId, actor) {
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', parseInt(caseId, 10) || 0); if (!c) fail('NOT_FOUND', 'الطلب غير موجود', 404);
    const open = await h.q("SELECT id, total_halalas FROM invoices WHERE case_id=? AND kind='customer'", c.id);
    for (const i of open) if (Number(i.total_halalas) - await credited(h, i.id) > 0) fail('ALREADY_INVOICED', 'للطلب فاتورة قائمة؛ أصدر إشعاراً دائناً لتعديلها', 409);
    const items = await h.q(`SELECT i.id, i.title, f.base_halalas FROM case_items i JOIN item_fees f ON f.case_item_id=i.id AND f.superseded_at IS NULL WHERE i.case_id=? AND i.stage<>'CANCELLED' AND f.collector='platform' ORDER BY i.id`, c.id);
    if (!items.length) fail('NOTHING_TO_INVOICE', 'لا خدمات تحصّلها المنصة في هذا الطلب', 409);
    const seller = await sellerOf(h), subtotal = items.reduce((a, i) => a + Number(i.base_halalas), 0), vatBp = bp(seller);
    const r = await insert(h, { kind: 'customer', caseId: c.id, seller, buyer: { name: c.customer_name, phone: c.customer_phone, ref: c.ref }, lines: items.map(i => ({ title: i.title, amount: Number(i.base_halalas) })), subtotal, vatBp, vat: vatOf(subtotal, vatBp), actor });
    return r;
  }
  // commission on accepted items not yet invoiced (optionally up to a date)
  async function issueCommission(h, { providerId, to }, actor) {
    providerId = parseInt(providerId, 10) || 0;
    const p = await h.one("SELECT p.id, p.name, v.phone, v.city FROM providers p LEFT JOIN vendors v ON v.id=p.vendor_id WHERE p.id=? AND p.kind='vendor' FOR UPDATE OF p", providerId); if (!p) fail('NOT_FOUND', 'المورد غير موجود', 404);
    const a = [providerId], rows = await h.q(`SELECT f.id fee_id, f.rate_bp, f.base_halalas, f.commission_halalas, i.title, c.ref FROM item_fees f JOIN case_items i ON i.id=f.case_item_id JOIN cases c ON c.id=i.case_id
      WHERE f.provider_id=? AND f.superseded_at IS NULL AND f.completed_at IS NOT NULL AND f.commission_halalas > 0 AND f.source<>'exclusive' ${to ? "AND f.completed_at < (?::date + 1)" : ''}
        AND NOT EXISTS (SELECT 1 FROM invoiced_fees x WHERE x.item_fee_id=f.id) ORDER BY f.id`, ...(to ? [providerId, to] : a));
    if (!rows.length) fail('NOTHING_TO_INVOICE', 'لا عمولات غير مفوترة لهذا المورد', 409);
    const seller = await sellerOf(h), subtotal = rows.reduce((s, r) => s + Number(r.commission_halalas), 0), vatBp = bp(seller);
    const r = await insert(h, { kind: 'commission', providerId, seller, buyer: { name: p.name, phone: p.phone, city: p.city }, lines: rows.map(x => ({ title: `${x.ref} — ${x.title}`, base: Number(x.base_halalas), ratePct: x.rate_bp / 100, amount: Number(x.commission_halalas) })), subtotal, vatBp, vat: vatOf(subtotal, vatBp), actor });
    for (const x of rows) await h.run('INSERT INTO invoiced_fees(item_fee_id,invoice_id) VALUES(?,?)', x.fee_id, r.id);
    return { ...r, items: rows.length };
  }
  // amount: SAR including VAT; at most what is left of the invoice
  async function creditNote(h, invoiceId, { amount, reason }, actor) {
    const inv = await issued(h, invoiceId); if (inv.kind === 'credit_note') fail('BAD_INVOICE', 'لا يُصدر إشعار دائن على إشعار دائن', 409);
    await h.one('SELECT id FROM invoices WHERE id=? FOR UPDATE', inv.id);
    const total = Math.round(Number(amount) * 100); if (!(total > 0) || Math.abs(Number(amount) * 100 - total) > 1e-6) fail('BAD_AMOUNT', 'اكتب مبلغاً صحيحاً بالريال (حتى منزلتين)');
    const why = String(reason || '').trim().slice(0, 300); if (!why) fail('REASON_REQUIRED', 'اكتب سبب الإشعار الدائن');
    const left = Number(inv.total_halalas) - await credited(h, inv.id); if (total > left) fail('OVER_CREDIT', `المتبقي من الفاتورة ${sar(left)} ر.س فقط`, 409);
    const rate = inv.vat_rate_bp, vat = rate ? Math.floor((total * rate) / (10000 + rate) + 0.5) : 0, subtotal = total - vat;
    const seller = typeof inv.seller === 'string' ? JSON.parse(inv.seller) : inv.seller, buyer = typeof inv.buyer === 'string' ? JSON.parse(inv.buyer) : inv.buyer;
    const r = await insert(h, { kind: 'credit_note', caseId: inv.case_id, providerId: inv.provider_id, creditFor: inv.id, reason: why, seller, buyer, lines: [{ title: `إشعار دائن على ${inv.number}: ${why}`, amount: subtotal }], subtotal, vatBp: rate, vat, actor });
    if (inv.kind === 'commission' && total === left) await h.run('DELETE FROM invoiced_fees WHERE invoice_id=?', inv.id);     // fully credited: its commissions can be invoiced again
    return r;
  }
  const view = i => ({ id: i.id, number: i.number, kind: i.kind, kindLabel: KIND_LABEL[i.kind], caseId: i.case_id, ref: i.ref, providerId: i.provider_id, provider: i.provider, creditFor: i.credit_for, reason: i.reason,
    subtotal: Number(i.subtotal_halalas) / 100, vatRatePct: i.vat_rate_bp / 100, vat: Number(i.vat_halalas) / 100, total: Number(i.total_halalas) / 100, issuedBy: i.issued_by, issuedAt: i.issued_at, credited: i.credited == null ? undefined : Number(i.credited) / 100 });
  async function list(h, { kind, caseId, providerId, userId } = {}) {
    const w = [], a = [];
    if (kind && KIND_LABEL[kind]) { w.push('i.kind=?'); a.push(kind); } if (caseId) { w.push('i.case_id=?'); a.push(caseId); } if (providerId) { w.push('i.provider_id=?'); a.push(providerId); }
    if (userId) { w.push("c.user_id=? AND i.kind IN ('customer','credit_note')"); a.push(userId); }
    return (await h.q(`SELECT i.*, c.ref, p.name provider, (SELECT COALESCE(SUM(x.total_halalas),0) FROM invoices x WHERE x.credit_for=i.id) credited FROM invoices i LEFT JOIN cases c ON c.id=i.case_id LEFT JOIN providers p ON p.id=i.provider_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY i.id DESC LIMIT 300`, ...a)).map(view);
  }
  async function pending(h) {
    const rows = await h.q(`SELECT f.provider_id, p.name, count(*)::int items, sum(f.commission_halalas)::bigint total FROM item_fees f JOIN providers p ON p.id=f.provider_id
      WHERE f.superseded_at IS NULL AND f.completed_at IS NOT NULL AND f.commission_halalas > 0 AND f.source<>'exclusive' AND p.kind='vendor' AND NOT EXISTS (SELECT 1 FROM invoiced_fees x WHERE x.item_fee_id=f.id) GROUP BY f.provider_id, p.name ORDER BY p.name`);
    return rows.map(r => ({ providerId: r.provider_id, provider: r.name, items: r.items, total: Number(r.total) / 100 }));
  }

  // printable document (RTL). `scope` limits who may read it: the customer only their own, the vendor only theirs
  async function html(h, id, scope = {}) {
    const i = await h.one('SELECT i.*, c.user_id FROM invoices i LEFT JOIN cases c ON c.id=i.case_id WHERE i.id=?', id);
    if (!i || (scope.userId != null && (i.user_id !== scope.userId || i.kind === 'commission')) || (scope.providerId != null && (i.provider_id !== scope.providerId || i.kind === 'customer'))) fail('NOT_FOUND', 'الفاتورة غير موجودة', 404);
    const s = typeof i.seller === 'string' ? JSON.parse(i.seller) : i.seller, b = typeof i.buyer === 'string' ? JSON.parse(i.buyer) : i.buyer, lines = typeof i.lines === 'string' ? JSON.parse(i.lines) : i.lines;
    const orig = i.credit_for ? await h.one('SELECT number FROM invoices WHERE id=?', i.credit_for) : null;
    const ed = await h.one('SELECT qr, icv FROM einvoice_documents WHERE invoice_id=?', i.id);
    const title = i.kind === 'credit_note' ? 'إشعار دائن' : i.vat_halalas > 0 ? 'فاتورة ضريبية' : KIND_LABEL[i.kind];
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(title)} ${esc(i.number)}</title><meta name="robots" content="noindex">
<style>body{font-family:Tahoma,Arial,sans-serif;margin:24px;color:#111}h1{margin:0 0 4px}table{width:100%;border-collapse:collapse;margin:12px 0}td,th{border:1px solid #bbb;padding:6px 8px;text-align:right}th{background:#f3f3f3}.two{display:flex;gap:24px}.two>div{flex:1}.tot td{font-weight:bold}small{color:#555}@media print{.np{display:none}}</style></head><body>
<h1>${esc(title)}</h1><p>الرقم: <b>${esc(i.number)}</b> · التاريخ: ${esc(new Date(i.issued_at).toLocaleDateString('en-GB'))}${orig ? ` · على الفاتورة: ${esc(orig.number)}` : ''}${i.reason ? `<br>السبب: ${esc(i.reason)}` : ''}</p>
<div class="two"><div><b>البائع</b><br>${esc(s.name)}${s.crNumber ? `<br>السجل التجاري: ${esc(s.crNumber)}` : ''}${s.vatNumber ? `<br>الرقم الضريبي: ${esc(s.vatNumber)}` : ''}${s.address ? `<br>${esc(s.address)}` : ''}${s.city ? ` ${esc(s.city)}` : ''}</div>
<div><b>المشتري</b><br>${esc(b.name || '')}${b.ref ? `<br>الطلب: ${esc(b.ref)}` : ''}${b.phone ? `<br>${esc(b.phone)}` : ''}${b.city ? `<br>${esc(b.city)}` : ''}</div></div>
<table><tr><th>البيان</th><th>المبلغ (ر.س)</th></tr>${lines.map(l => `<tr><td>${esc(l.title)}${l.ratePct != null ? `<br><small>قيمة الخدمة ${sar(l.base)} × ${l.ratePct}٪</small>` : ''}</td><td>${sar(l.amount)}</td></tr>`).join('')}
<tr><td>المجموع قبل الضريبة</td><td>${sar(i.subtotal_halalas)}</td></tr><tr><td>ضريبة القيمة المضافة ${i.vat_rate_bp ? `(${i.vat_rate_bp / 100}٪)` : '(غير مطبقة)'}</td><td>${sar(i.vat_halalas)}</td></tr><tr class="tot"><td>الإجمالي</td><td>${sar(i.total_halalas)}</td></tr></table>
${ed ? `<p><small>الرقم التسلسلي للفاتورة الإلكترونية: ${ed.icv}${ed.qr ? `<br>بيانات رمز الاستجابة السريعة (TLV، Base64):<br><span dir="ltr" style="word-break:break-all">${esc(ed.qr)}</span>` : ''}</small></p>` : ''}
<p class="np"><a href="?print=1">طباعة / حفظ PDF</a></p><script src="/print-doc.js"></script></body></html>`;
  }
  return { entity, setEntity, issueCustomer, issueCommission, creditNote, list, pending, html, view, KIND_LABEL };
}
module.exports = create;
module.exports.vatOf = vatOf;
