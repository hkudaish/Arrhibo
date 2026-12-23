'use strict';
// Complaints and disputes centre. A dispute belongs to an order (and usually one item and its vendor) and has deadlines:
//   first response from the platform : 1 hour from opening
//   the vendor's reply when asked    : 24 hours from the request
//   resolution                       : 48 hours from opening
// Every message, piece of evidence, status change and decision is an immutable event that records who said it and who may see it
// (the customer, the vendor, or staff only). The outcome is recorded once; a refund outcome opens a refund request that still needs a
// second person's approval. Opening a dispute on an order in fulfilment moves the order to DISPUTED (which holds the vendor's payout);
// resolving the last open dispute returns it.
const CATEGORY = { quality: 'جودة الخدمة', delay: 'تأخر', no_show: 'عدم حضور أو عدم تنفيذ', price: 'السعر أو الفاتورة', cancellation: 'الإلغاء', other: 'أخرى' };
const STATUS_LABEL = { open: 'جديد', awaiting_vendor: 'بانتظار رد المورد', under_review: 'قيد المراجعة', resolved: 'محلول', rejected: 'مرفوض' };
const OUTCOME = { refund: 'استرجاع', redo: 'إعادة تنفيذ الخدمة', compensation: 'تعويض', reject: 'رفض الشكوى', other: 'إجراء آخر' };
const HOURS = { first: 1, vendor: 24, resolve: 48 };
const OPEN = "('open','awaiting_vendor','under_review')";

// evidence links: plain https or a path on this site; never javascript:, data: and the like
const safeUrl = u => { u = String(u || '').trim(); if (!u) return null; return /^https:\/\/[^\s<>"']{3,500}$/i.test(u) || /^\/[^\s<>"'/][^\s<>"']{0,400}$/.test(u) ? u : false; };

function create({ fail, log, refunds }) {
  const visible = side => side === 'staff' ? '' : side === 'vendor' ? 'AND e.visible_vendor' : 'AND e.visible_customer';
  const view = (d, now = Date.now()) => {
    const open = ['open', 'awaiting_vendor', 'under_review'].includes(d.status), t = x => x ? new Date(x).getTime() : null;
    return { id: d.id, caseId: d.case_id, ref: d.ref, itemId: d.item_id, itemTitle: d.item_title, providerId: d.provider_id, provider: d.provider, customer: d.customer_name, openedBy: d.opened_by, category: d.category, categoryLabel: CATEGORY[d.category],
      description: d.description, status: d.status, statusLabel: STATUS_LABEL[d.status], createdAt: d.created_at,
      firstResponseDueAt: d.first_response_due_at, firstResponseAt: d.first_response_at, vendorDueAt: d.vendor_due_at, vendorRespondedAt: d.vendor_responded_at, resolveDueAt: d.resolve_due_at,
      firstOverdue: open && !d.first_response_at && now > t(d.first_response_due_at), vendorOverdue: open && !!d.vendor_due_at && !d.vendor_responded_at && now > t(d.vendor_due_at), resolveOverdue: open && now > t(d.resolve_due_at),
      outcome: d.outcome, outcomeLabel: OUTCOME[d.outcome], outcomeNote: d.outcome_note, refundRequestId: d.refund_request_id, resolvedBy: d.resolved_by, resolvedAt: d.resolved_at };
  };
  const SEL = `SELECT d.*, c.ref, c.customer_name, i.title item_title, p.name provider FROM disputes d JOIN cases c ON c.id=d.case_id LEFT JOIN case_items i ON i.id=d.item_id LEFT JOIN providers p ON p.id=d.provider_id`;

  async function event(h, id, actor, side, { kind = 'message', text, url, customer = true, vendor = true }) {
    text = String(text || '').trim().slice(0, 2000); const link = safeUrl(url);
    if (link === false) fail('BAD_URL', 'الرابط غير صالح؛ يقبل https فقط');
    if (!text && !link) fail('EMPTY', 'اكتب نصاً أو أرفق رابطاً');
    await h.run('INSERT INTO dispute_events(dispute_id,actor,side,kind,text,url,visible_customer,visible_vendor) VALUES(?,?,?,?,?,?,?,?)', id, actor, side, kind, text || null, link, !!customer, !!vendor);
  }
  const lock = async (h, id) => { const d = await h.one('SELECT * FROM disputes WHERE id=? FOR UPDATE', id); if (!d) fail('NOT_FOUND', 'النزاع غير موجود', 404); return d; };
  const openState = d => { if (!['open', 'awaiting_vendor', 'under_review'].includes(d.status)) fail('CLOSED', 'النزاع مغلق', 409); };

  // opened by the customer, or by staff on the customer's behalf
  async function open(h, { caseId, itemId, category, description, url }, actor, side = 'customer', onOpen) {
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', parseInt(caseId, 10) || 0); if (!c) fail('NOT_FOUND', 'الطلب غير موجود', 404);
    const cat = CATEGORY[category] ? category : 'other', text = String(description || '').trim().slice(0, 2000); if (!text) fail('REASON_REQUIRED', 'اشرح المشكلة');
    let it = null; if (itemId) { it = await h.one('SELECT * FROM case_items WHERE id=? AND case_id=?', parseInt(itemId, 10) || 0, c.id); if (!it) fail('BAD_ITEM', 'البند ليس من هذا الطلب'); }
    if (await h.one(`SELECT 1 x FROM disputes WHERE case_id=? AND COALESCE(item_id,0)=? AND category=? AND status IN ${OPEN}`, c.id, it ? it.id : 0, cat)) fail('DUPLICATE', 'يوجد نزاع مفتوح بالموضوع نفسه', 409);
    const id = await h.ins(`INSERT INTO disputes(case_id,item_id,provider_id,opened_by,category,description,first_response_due_at,resolve_due_at)
      VALUES(?,?,?,?,?,?, now() + make_interval(hours => ?::int), now() + make_interval(hours => ?::int))`, c.id, it ? it.id : null, it ? it.provider_id : null, actor, cat, text, HOURS.first, HOURS.resolve);
    await event(h, id, actor, side, { kind: 'open', text, url });
    await log(h, c.id, actor, 'dispute', `فُتح نزاع: ${CATEGORY[cat]}`, { disputeId: id }, { itemId: it ? it.id : null, pub: true });
    if (onOpen) await onOpen(c, text);
    return { id };
  }
  // anyone taking part adds a message or evidence; replying as staff or vendor counts as a response
  async function say(h, id, actor, side, b, scope = {}) {
    const d = await lock(h, id); openState(d);
    if (side === 'vendor' && (!scope.providerId || d.provider_id !== scope.providerId)) fail('NOT_FOUND', 'النزاع غير موجود', 404);
    if (side === 'customer' && scope.caseOk === false) fail('NOT_FOUND', 'النزاع غير موجود', 404);
    const staff = side === 'staff';
    await event(h, id, actor, side, { kind: b.url && !b.text ? 'evidence' : 'message', text: b.text, url: b.url, customer: staff ? b.toCustomer !== false : true, vendor: staff ? b.toVendor !== false : side !== 'customer' || b.toVendor !== false });
    if (staff && !d.first_response_at) await h.run('UPDATE disputes SET first_response_at=now() WHERE id=?', id);
    if (side === 'vendor') await h.run("UPDATE disputes SET vendor_responded_at=COALESCE(vendor_responded_at, now()), status=CASE WHEN status='awaiting_vendor' THEN 'under_review' ELSE status END WHERE id=?", id);
    return { ok: true };
  }
  async function askVendor(h, id, { note }, actor) {
    const d = await lock(h, id); openState(d); if (!d.provider_id) fail('NO_VENDOR', 'لا مورد على هذا النزاع', 409);
    await h.run(`UPDATE disputes SET status='awaiting_vendor', vendor_due_at=now() + make_interval(hours => ?::int), vendor_responded_at=NULL, first_response_at=COALESCE(first_response_at, now()) WHERE id=?`, HOURS.vendor, id);
    await event(h, id, actor, 'staff', { kind: 'status', text: String(note || '').trim() || `طُلب رد المورد خلال ${HOURS.vendor} ساعة`, customer: false, vendor: true });
    return { ok: true };
  }
  async function review(h, id, actor) {
    const d = await lock(h, id); openState(d);
    await h.run("UPDATE disputes SET status='under_review', first_response_at=COALESCE(first_response_at, now()) WHERE id=?", id);
    await event(h, id, actor, 'staff', { kind: 'status', text: 'قيد المراجعة لدى فريق المنصة', customer: true, vendor: true }); return { ok: true };
  }
  // the decision. A refund outcome creates the refund request (approved later by someone else); the order leaves DISPUTED when none is left open.
  async function resolve(h, id, b, actor, onLeave) {
    const d = await lock(h, id); openState(d); b = b || {};
    const outcome = String(b.outcome || ''); if (!OUTCOME[outcome]) fail('BAD_OUTCOME', 'اختر نتيجة النزاع');
    const note = String(b.note || '').trim().slice(0, 1000); if (!note) fail('NOTE_REQUIRED', 'اكتب أساس القرار');
    let refundId = null;
    if (outcome === 'refund') {
      if (!b.amount) fail('BAD_AMOUNT', 'اكتب مبلغ الاسترجاع');
      const r = await refunds.open(h, { caseId: d.case_id, itemId: d.item_id, kind: 'dispute', responsibility: b.responsibility, amount: b.amount, reason: `نزاع #${id}: ${note}`.slice(0, 500), disputeId: id }, actor); refundId = r.id;
    }
    const status = outcome === 'reject' ? 'rejected' : 'resolved';
    await h.run('UPDATE disputes SET status=?, outcome=?, outcome_note=?, refund_request_id=?, resolved_by=?, resolved_at=now(), first_response_at=COALESCE(first_response_at, now()) WHERE id=?', status, outcome, note, refundId, actor, id);
    await event(h, id, actor, 'staff', { kind: 'decision', text: `${OUTCOME[outcome]}: ${note}`, customer: true, vendor: true });
    await log(h, d.case_id, actor, 'dispute', `أُغلق النزاع #${id}: ${OUTCOME[outcome]}`, { disputeId: id, outcome }, { itemId: d.item_id, pub: true });
    if (!(await h.one(`SELECT 1 x FROM disputes WHERE case_id=? AND status IN ${OPEN}`, d.case_id))) { if (onLeave) await onLeave(d.case_id); }
    return { ok: true, refundRequestId: refundId };
  }

  async function list(h, { status, providerId, caseId, userId } = {}) {
    const w = [], a = [];
    if (status === 'open') w.push(`d.status IN ${OPEN}`); else if (status && STATUS_LABEL[status]) { w.push('d.status=?'); a.push(status); }
    if (providerId) { w.push('d.provider_id=?'); a.push(providerId); }
    if (caseId) { w.push('d.case_id=?'); a.push(caseId); }
    if (userId) { w.push('c.user_id=?'); a.push(userId); }
    const now = Date.now();
    return (await h.q(`${SEL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY (d.status IN ${OPEN}) DESC, d.resolve_due_at LIMIT 300`, ...a)).map(d => view(d, now));
  }
  async function detail(h, id, side = 'staff', scope = {}) {
    const d = await h.one(`${SEL} WHERE d.id=?`, id);
    if (!d) fail('NOT_FOUND', 'النزاع غير موجود', 404);
    if (side === 'vendor' && d.provider_id !== scope.providerId) fail('NOT_FOUND', 'النزاع غير موجود', 404);
    if (side === 'customer') { const c = await h.one('SELECT user_id FROM cases WHERE id=?', d.case_id); if (!c || c.user_id !== scope.userId) fail('NOT_FOUND', 'النزاع غير موجود', 404); }
    const events = await h.q(`SELECT e.id, e.actor, e.side, e.kind, e.text, e.url, e.visible_customer, e.visible_vendor, e.created_at FROM dispute_events e WHERE e.dispute_id=? ${visible(side)} ORDER BY e.id`, id);
    const v = view(d);
    if (side !== 'staff') { delete v.openedBy; }
    return { ...v, events: events.map(e => ({ id: e.id, side: e.side, kind: e.kind, text: e.text, url: e.url, at: e.created_at, ...(side === 'staff' ? { actor: e.actor, toCustomer: e.visible_customer, toVendor: e.visible_vendor } : {}) })) };
  }
  // everything on file about a dispute, in one document (for review, an escalation or a legal request)
  async function pack(h, id) {
    const d = await detail(h, id, 'staff'), c = await h.one('SELECT * FROM cases WHERE id=?', d.caseId);
    const [items, payments, caseLog, refundList] = await Promise.all([
      h.q('SELECT i.id,i.title,i.stage,i.amount,i.provider_id, f.rate_bp, f.commission_halalas, f.vendor_net_halalas, f.collector FROM case_items i LEFT JOIN item_fees f ON f.case_item_id=i.id AND f.superseded_at IS NULL WHERE i.case_id=? ORDER BY i.id', c.id),
      h.q('SELECT kind,amount,method,ref,status,created_at FROM case_payments WHERE case_id=? ORDER BY id', c.id),
      h.q('SELECT actor,kind,text,created_at FROM case_log WHERE case_id=? ORDER BY id', c.id),
      refunds.list(h, { caseId: c.id })]);
    return { generatedAt: new Date().toISOString(), dispute: d, order: { ref: c.ref, stage: c.stage, customer: c.customer_name, total: c.total, paid: c.paid, refunded: c.refunded }, items, payments, log: caseLog, refunds: refundList };
  }
  async function summary(h) {
    const r = await h.one(`SELECT count(*) FILTER (WHERE status IN ${OPEN})::int open, count(*) FILTER (WHERE status IN ${OPEN} AND first_response_at IS NULL AND now() > first_response_due_at)::int first_overdue,
      count(*) FILTER (WHERE status IN ${OPEN} AND now() > resolve_due_at)::int resolve_overdue FROM disputes`);
    return { open: r.open, firstOverdue: r.first_overdue, resolveOverdue: r.resolve_overdue };
  }
  return { open, say, askVendor, review, resolve, list, detail, pack, summary, CATEGORY, STATUS_LABEL, OUTCOME, HOURS, safeUrl };
}
module.exports = create;
module.exports.safeUrl = safeUrl;
module.exports.HOURS = HOURS;
