'use strict';
// Changes to an order AFTER it was confirmed. Nothing is edited silently: a change is a request that the platform reviews (and prices when it
// adds a service), the customer accepts or declines, and only then is it applied through the normal order machinery.
//   reschedule     : move the service date of one item
//   modify         : change the scope or details of one item (becomes a task for whoever carries it out)
//   add_service    : a new service on the same order, priced by the platform when it replies
//   remove_service : cancel one item (a refund calculation is opened for the platform to approve)
// Prices of existing items never change here (their fees are frozen); extras are separate items. A change that alters the order produces a
// new version of the order's contract, which the customer's acceptance of the change also accepts.
const OPEN_STAGES = ['ORDER_CONFIRMED', 'IN_FULFILMENT'];
const KIND = { reschedule: 'تغيير الموعد', modify: 'تعديل الخدمة', add_service: 'إضافة خدمة', remove_service: 'إلغاء خدمة' };
const STATUS = { requested: 'بانتظار مراجعة المنصة', quoted: 'بانتظار موافقة العميل', applied: 'نُفِّذ', declined: 'رفضه العميل', rejected: 'رفضته المنصة', withdrawn: 'سحبه العميل' };
const LIVE = "('requested','quoted')";

function create({ fail, log, addItem, moveItem, reschedule, task, refresh, onApplied, refunds, SYS }) {
  const view = r => ({ id: r.id, caseId: r.case_id, ref: r.ref, itemId: r.item_id, itemTitle: r.item_title, kind: r.kind, kindLabel: KIND[r.kind], description: r.description, params: typeof r.params === 'string' ? JSON.parse(r.params) : r.params,
    requestedBy: r.requested_by, side: r.requested_side, status: r.status, statusLabel: STATUS[r.status], amount: r.quoted_amount_halalas == null ? null : Number(r.quoted_amount_halalas) / 100, quoteNote: r.quote_note, quotedAt: r.quoted_at,
    decidedBy: r.decided_by, decidedAt: r.decided_at, decisionNote: r.decision_note, appliedItemId: r.applied_item_id, appliedAt: r.applied_at, createdAt: r.created_at, live: ['requested', 'quoted'].includes(r.status) });
  const SEL = 'SELECT r.*, c.ref, i.title item_title FROM change_requests r JOIN cases c ON c.id=r.case_id LEFT JOIN case_items i ON i.id=r.item_id';
  const lock = async (h, id) => { const r = await h.one('SELECT * FROM change_requests WHERE id=? FOR UPDATE', id); if (!r) fail('NOT_FOUND', 'الطلب غير موجود', 404); return r; };
  const live = r => { if (!['requested', 'quoted'].includes(r.status)) fail('CLOSED', 'الطلب مغلق', 409); };

  async function open(h, b, actor, side) {
    b = b || {}; const kind = String(b.kind || ''); if (!KIND[kind]) fail('BAD_KIND', 'اختر نوع التغيير');
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', parseInt(b.caseId, 10) || 0); if (!c) fail('NOT_FOUND', 'الطلب غير موجود', 404);
    if (c.status !== 'open' || !OPEN_STAGES.includes(c.stage)) fail('NOT_CHANGEABLE', 'يمكن طلب التغيير بعد تأكيد الطلب وقبل اكتمال تنفيذه', 409);
    const description = String(b.description || '').trim().slice(0, 1000), params = {};
    let item = null;
    if (kind !== 'add_service') {
      item = await h.one('SELECT * FROM case_items WHERE id=? AND case_id=?', parseInt(b.itemId, 10) || 0, c.id); if (!item) fail('ITEM_REQUIRED', 'اختر الخدمة المعنية');
      if (['CANCELLED', 'ACCEPTED'].includes(item.stage)) fail('ITEM_CLOSED', 'لا يمكن تغيير خدمة ملغاة أو مقبولة', 409);
    }
    if (kind === 'reschedule') {
      const d = String(b.date || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(new Date(d)) || new Date(d + 'T23:59:59') < new Date()) fail('BAD_DATE', 'اختر تاريخاً صحيحاً في المستقبل'); params.date = d;
    }
    if (kind === 'modify' && !description) fail('DESCRIPTION_REQUIRED', 'اشرح التعديل المطلوب');
    if (kind === 'add_service') {
      const title = String(b.title || '').trim().slice(0, 160); if (!title) fail('TITLE_REQUIRED', 'اكتب اسم الخدمة المطلوبة'); params.title = title;
      if (b.providerId) { if (!(await h.one('SELECT 1 x FROM providers WHERE id=?', parseInt(b.providerId, 10) || 0))) fail('BAD_PROVIDER', 'الجهة غير موجودة'); params.providerId = parseInt(b.providerId, 10); }
      if (b.date) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date))) fail('BAD_DATE', 'تاريخ غير صحيح'); params.date = String(b.date); }
    }
    if (await h.one(`SELECT 1 x FROM change_requests WHERE case_id=? AND COALESCE(item_id,0)=? AND kind=? AND status IN ${LIVE}`, c.id, item ? item.id : 0, kind)) fail('DUPLICATE', 'يوجد طلب مماثل قيد المعالجة', 409);
    const id = await h.ins('INSERT INTO change_requests(case_id,item_id,kind,description,params,requested_by,requested_side) VALUES(?,?,?,?,?::jsonb,?,?)', c.id, item ? item.id : null, kind, description || KIND[kind], JSON.stringify(params), actor, side);
    await log(h, c.id, actor, 'change', `طلب تغيير: ${KIND[kind]}${item ? ' — ' + item.title : ''}`, { changeRequestId: id }, { itemId: item ? item.id : null, pub: true });
    return { id };
  }
  // the platform's reply: whether it can be done, and the price of an added service
  async function quote(h, id, { amount, note }, actor) {
    const r = await lock(h, id); if (r.status !== 'requested') fail('BAD_STATE', 'تُسعَّر الطلبات الجديدة فقط', 409);
    const text = String(note || '').trim().slice(0, 500); if (!text) fail('NOTE_REQUIRED', 'اكتب رد المنصة (التوفر والتفاصيل)');
    let halalas = null;
    if (r.kind === 'add_service') { const sar = Number(amount), v = Math.round(sar * 100); if (!isFinite(sar) || v < 0 || Math.abs(sar * 100 - v) > 1e-6 || amount === '' || amount == null) fail('BAD_AMOUNT', 'اكتب سعر الخدمة بالريال'); halalas = v; }
    else if (amount != null && amount !== '' && Number(amount) !== 0) fail('PRICE_NOT_ALLOWED', 'لا يُعدَّل سعر خدمة قائمة؛ أضف خدمة جديدة بدلاً من ذلك');
    await h.run("UPDATE change_requests SET status='quoted', quoted_amount_halalas=?, quote_note=?, quoted_by=?, quoted_at=now() WHERE id=?", halalas, text, actor, id);
    await log(h, r.case_id, actor, 'change', `ردّت المنصة على طلب التغيير: ${KIND[r.kind]}${halalas != null ? ' — السعر ' + halalas / 100 + ' ر.س' : ''}`, { changeRequestId: id }, { itemId: r.item_id, pub: true });
    return { ok: true };
  }
  // the customer's answer (or staff recording it for them)
  async function decide(h, id, { accept, note }, actor, side) {
    const r = await lock(h, id); if (r.status !== 'quoted') fail('BAD_STATE', 'لا ردّ مطلوب على هذا الطلب الآن', 409);
    const why = String(note || '').trim().slice(0, 300);
    if (side === 'staff' && !why) fail('NOTE_REQUIRED', 'اكتب كيف وافق العميل (اتصال، رسالة…)');
    if (!accept) { await h.run("UPDATE change_requests SET status='declined', decided_by=?, decided_at=now(), decision_note=? WHERE id=?", actor, why || null, id); await log(h, r.case_id, actor, 'change', `رفض العميل طلب التغيير: ${KIND[r.kind]}`, { changeRequestId: id }, { pub: true }); return { ok: true, applied: false }; }
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', r.case_id);
    if (c.status !== 'open' || !OPEN_STAGES.includes(c.stage)) fail('NOT_CHANGEABLE', 'تغيّرت حالة الطلب ولم يعد التغيير ممكناً', 409);
    const params = typeof r.params === 'string' ? JSON.parse(r.params) : r.params; let appliedItem = null;
    if (r.kind === 'reschedule') await reschedule(h, r.item_id, params.date, `طلب تغيير #${id}: ${r.description}`.slice(0, 300), SYS);
    else if (r.kind === 'modify') { const it = await h.one('SELECT * FROM case_items WHERE id=?', r.item_id); await task(h, c, { itemId: it.id, title: `تعديل مطلوب (طلب تغيير #${id}): ${r.description}`.slice(0, 200), owner: it.owner || 'team:ops', due: new Date(Date.now() + 24 * 3600e3), by: 'system' }); }
    else if (r.kind === 'add_service') {
      appliedItem = await addItem(h, c.id, { kind: 'service', title: params.title, amount: Number(r.quoted_amount_halalas) / 100, deposit_pct: 100, provider_id: params.providerId || null, scheduled_for: params.date || null });
      await moveItem(h, appliedItem, 'ASSIGNED', SYS, { note: `إضافة خدمة بطلب تغيير #${id}` });
    } else if (r.kind === 'remove_service') {
      await moveItem(h, r.item_id, 'CANCELLED', SYS, { reason: `طلب تغيير #${id}: ${r.description}`.slice(0, 300) });
      try { await refunds.open(h, { itemId: r.item_id, kind: 'customer_cancel', reason: `إلغاء خدمة بطلب تغيير #${id}` }, 'system:change-request'); } catch (e) { if (!e || !e.code) throw e; }   // no payment to refund, or already calculated: the team handles it
    }
    await h.run("UPDATE change_requests SET status='applied', decided_by=?, decided_at=now(), decision_note=?, applied_item_id=?, applied_at=now() WHERE id=?", actor, why || null, appliedItem, id);
    await log(h, r.case_id, actor, 'change', `نُفِّذ طلب التغيير: ${KIND[r.kind]}`, { changeRequestId: id }, { itemId: r.item_id || appliedItem, pub: true });
    await refresh(h, r.case_id);
    await onApplied(h, r.case_id, actor, side === 'customer' ? 'customer_confirmed' : 'staff_recorded');
    return { ok: true, applied: true, itemId: appliedItem };
  }
  async function reject(h, id, { reason }, actor) {
    const r = await lock(h, id); live(r); const why = String(reason || '').trim().slice(0, 300); if (!why) fail('REASON_REQUIRED', 'اكتب سبب الرفض');
    await h.run("UPDATE change_requests SET status='rejected', decided_by=?, decided_at=now(), decision_note=? WHERE id=?", actor, why, id);
    await log(h, r.case_id, actor, 'change', `رُفض طلب التغيير: ${KIND[r.kind]} — ${why}`, { changeRequestId: id }, { pub: true }); return { ok: true };
  }
  async function withdraw(h, id, actor, userId) {
    const r = await lock(h, id); live(r);
    const c = await h.one('SELECT user_id FROM cases WHERE id=?', r.case_id); if (!c || c.user_id !== userId) fail('NOT_FOUND', 'الطلب غير موجود', 404);
    await h.run("UPDATE change_requests SET status='withdrawn', decided_by=?, decided_at=now() WHERE id=?", actor, id); return { ok: true };
  }
  async function list(h, { caseId, status, userId } = {}) {
    const w = [], a = [];
    if (caseId) { w.push('r.case_id=?'); a.push(caseId); } if (userId) { w.push('c.user_id=?'); a.push(userId); }
    if (status === 'open') w.push(`r.status IN ${LIVE}`); else if (status && STATUS[status]) { w.push('r.status=?'); a.push(status); }
    return (await h.q(`${SEL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY (r.status IN ${LIVE}) DESC, r.id DESC LIMIT 300`, ...a)).map(view);
  }
  return { open, quote, decide, reject, withdraw, list, KIND, STATUS, OPEN_STAGES };
}
module.exports = create;
