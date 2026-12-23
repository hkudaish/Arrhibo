'use strict';
// Refunds and cancellation compensation. A refund is a path with a recorded calculation, not a loose payment:
//   requested -> approved (by a DIFFERENT person) -> executed (the refund payment is recorded on the order, with the bank reference)
//
// Kinds and how they are calculated (money in whole halalas, half-up, before VAT):
//   customer_cancel : the customer gets back a share of the item chosen by the cancellation policy that applied when it was booked
//                     (by whole days left before the service date). What the platform keeps is split: the vendor gets it minus the platform's
//                     commission rate (an adjustment owed TO the vendor); if the vendor collected the money, the vendor owes the commission
//                     on the kept part instead.
//   vendor_cancel   : the customer gets everything back; the vendor owes an agreed compensation (default 25% of the item value).
//   force_majeure   : the customer gets everything back; nobody owes anything.
//   goodwill/dispute: a manual amount (never above what is left of the item). If the vendor is responsible it bears its share of it
//                     (the amount minus the commission the platform returns); if the platform is responsible the platform bears it.
// Items the vendor collected directly never pass through the platform's books, so no refund payment is made for them here.
// Adjustments against vendors are written when the request is approved and are paid out / collected through the vendor settlements.
const KINDS = { customer_cancel: 'إلغاء من العميل', vendor_cancel: 'إلغاء من المورد', force_majeure: 'قوة قاهرة', goodwill: 'تعويض أو استرضاء', dispute: 'نتيجة نزاع' };
const RESPONSIBILITY = { customer: 'العميل', vendor: 'المورد', platform: 'المنصة', force_majeure: 'قوة قاهرة' };
const STATUS_LABEL = { requested: 'بانتظار الاعتماد', approved: 'معتمد بانتظار التنفيذ', rejected: 'مرفوض', executed: 'نُفّذ', cancelled: 'ملغى' };
const CANCEL_KINDS = ['customer_cancel', 'vendor_cancel', 'force_majeure'];
// Initial values - to be confirmed by the business and its lawyer. Edited from the admin screen; booked items keep the policy they were booked under.
const DEFAULTS = { tiers: [{ days: 7, pct: 100 }, { days: 3, pct: 50 }, { days: 0, pct: 0 }], vendorPenaltyPct: 25 };

const half = (num, den) => Math.floor((num * 2 + den) / (den * 2));              // round half up, integers only
const pctOf = (base, pct) => half(base * pct, 100);
const commissionOf = (base, rateBp) => Math.floor((base * rateBp + 5000) / 10000);

function tiersValid(tiers) {
  return Array.isArray(tiers) && tiers.length >= 1 && tiers.length <= 8 && tiers.every(t => Number.isInteger(t.days) && t.days >= 0 && t.days <= 365 && Number.isInteger(t.pct) && t.pct >= 0 && t.pct <= 100);
}
// the refund % for a number of days before the service: the first tier (largest days first) whose days is reached
function refundPct(tiers, daysLeft) {
  const sorted = [...tiers].sort((a, b) => b.days - a.days);
  const hit = sorted.find(t => daysLeft >= t.days);
  return hit ? hit.pct : 0;                                                       // the service date has already passed
}

function create({ fail, recordPayment, log }) {
  async function config(h) {
    try { const r = await h.one("SELECT value FROM gateway_config WHERE key='refunds.config'"); const c = r ? JSON.parse(r.value) : {}; return { ...DEFAULTS, ...c }; } catch { return { ...DEFAULTS }; }
  }
  async function setConfig(h, b) {
    b = b || {};
    const tiers = (Array.isArray(b.tiers) ? b.tiers : []).map(t => ({ days: Number(t.days), pct: Number(t.pct) }));
    if (!tiersValid(tiers)) fail('BAD_POLICY', 'كل شريحة: أيام من 0 إلى 365 ونسبة استرجاع من 0 إلى 100 (أعداد صحيحة)، بحد أقصى 8 شرائح');
    if (new Set(tiers.map(t => t.days)).size !== tiers.length) fail('BAD_POLICY', 'لا تكرر عدد الأيام في شريحتين');
    if (!tiers.some(t => t.days === 0)) fail('BAD_POLICY', 'أضف شريحة ليوم الخدمة نفسه (0 أيام)');
    const pen = Number(b.vendorPenaltyPct); if (!(Number.isInteger(pen) && pen >= 0 && pen <= 100)) fail('BAD_POLICY', 'نسبة تعويض إلغاء المورد من 0 إلى 100');
    const cfg = { tiers: tiers.sort((a, c) => c.days - a.days), vendorPenaltyPct: pen };
    await h.run('INSERT INTO gateway_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', 'refunds.config', JSON.stringify(cfg)); return cfg;
  }

  // ---- the calculation (pure data out; nothing is written)
  async function quote(h, { itemId, caseId, kind, responsibility, amount }) {
    if (!KINDS[kind]) fail('BAD_KIND', 'نوع الاسترجاع غير صحيح');
    const cfg = await config(h);
    let it = null, fee = null;
    if (itemId) {
      it = await h.one(`SELECT i.*, (i.stage_entered_at AT TIME ZONE 'Asia/Riyadh')::date::text cancelled_on, to_char(i.scheduled_for,'YYYY-MM-DD') sched,
          CASE WHEN i.scheduled_for IS NULL THEN NULL ELSE (i.scheduled_for::date - (CASE WHEN i.stage='CANCELLED' THEN (i.stage_entered_at AT TIME ZONE 'Asia/Riyadh')::date ELSE (now() AT TIME ZONE 'Asia/Riyadh')::date END))::int END days_left
        FROM case_items i WHERE i.id=?`, itemId);
      if (!it) fail('NOT_FOUND', 'البند غير موجود', 404);
      if (caseId && it.case_id !== caseId) fail('BAD_ITEM', 'البند ليس من هذا الطلب');
      fee = await h.one('SELECT * FROM item_fees WHERE case_item_id=? AND superseded_at IS NULL', itemId);
    }
    caseId = it ? it.case_id : caseId; if (!caseId) fail('BAD_CASE', 'حدّد الطلب أو البند');
    const c = await h.one('SELECT * FROM cases WHERE id=?', caseId); if (!c) fail('NOT_FOUND', 'الطلب غير موجود', 404);
    const base = fee ? Number(fee.base_halalas) : 0, rateBp = fee ? fee.rate_bp : 0, platformHeld = !fee || fee.collector === 'platform';
    const vendorSide = !!(fee && fee.provider_id && fee.source !== 'exclusive');       // exclusive platform services have no vendor to settle with
    const calc = { kind, base, rateBp, collector: fee ? fee.collector : 'platform', itemTitle: it ? it.title : null, adjustments: [] };
    let refund = 0, retained = 0, delta = 0, resp = responsibility;

    if (CANCEL_KINDS.includes(kind)) {
      if (!it) fail('ITEM_REQUIRED', 'اختر البند الملغى');
      if (it.stage !== 'CANCELLED') fail('ITEM_NOT_CANCELLED', 'ألغِ البند أو الطلب أولاً ثم احسب الاسترجاع', 409);
      if (kind === 'customer_cancel') {
        resp = 'customer';
        const row = await h.one('SELECT tiers FROM item_policies WHERE case_item_id=?', itemId);
        const tiers = row ? (typeof row.tiers === 'string' ? JSON.parse(row.tiers) : row.tiers) : cfg.tiers;
        const pct = it.days_left == null ? 100 : refundPct(tiers, it.days_left);
        const keep = base - pctOf(base, pct);
        Object.assign(calc, { policy: tiers, policySource: row ? 'booked' : 'current', daysLeft: it.days_left, serviceDate: it.sched, refundPct: pct, noDate: it.days_left == null });
        if (platformHeld) { refund = base - keep; retained = keep; delta = keep; }
        calc.retainedTotal = keep;
        if (vendorSide && keep > 0) {
          const com = commissionOf(keep, rateBp);
          if (platformHeld) { if (keep - com > 0) calc.adjustments.push({ kind: 'cancel_share', amount: keep - com, note: 'حصة المورد من رسم الإلغاء المحتجز بعد خصم العمولة' }); }
          else if (com > 0) calc.adjustments.push({ kind: 'commission_on_retained', amount: -com, note: 'عمولة المنصة على الجزء المحتجز من قيمة الخدمة' });
        }
      } else {
        resp = kind === 'vendor_cancel' ? 'vendor' : 'force_majeure';
        if (platformHeld) refund = base;
        if (kind === 'vendor_cancel' && vendorSide) {
          const pen = pctOf(base, cfg.vendorPenaltyPct); calc.penaltyPct = cfg.vendorPenaltyPct;
          if (pen > 0) calc.adjustments.push({ kind: 'penalty', amount: -pen, note: `تعويض اتفاقي ${cfg.vendorPenaltyPct}٪ عن إلغاء المورد` });
        }
      }
    } else {
      if (!['platform', 'vendor'].includes(resp)) fail('BAD_RESPONSIBILITY', 'حدّد الجهة المتحمّلة: المنصة أو المورد');
      if (resp === 'vendor' && !vendorSide) fail('BAD_RESPONSIBILITY', 'لا مورد على هذا البند ليتحمل المبلغ');
      const sar = Number(amount); const amt = Math.round(sar * 100);
      if (!isFinite(sar) || amt <= 0 || Math.abs(sar * 100 - amt) > 1e-6) fail('BAD_AMOUNT', 'اكتب مبلغاً صحيحاً بالريال (حتى منزلتين)');
      if (it && !platformHeld) fail('VENDOR_COLLECTED', 'حصّل المورد قيمة هذا البند مباشرة، فيتولى المورد الاسترجاع للعميل', 409);
      const used = it ? Number((await h.one("SELECT COALESCE(SUM(refund_halalas),0) s FROM refund_requests WHERE item_id=? AND status IN ('requested','approved','executed')", itemId)).s) : 0;
      if (it && amt > base - used) fail('OVER_REFUND', 'المبلغ أكبر مما تبقى من قيمة البند', 409);
      refund = amt; delta = -amt; calc.manual = true;
      if (resp === 'vendor') { const share = amt - commissionOf(amt, rateBp); if (share > 0) calc.adjustments.push({ kind: 'clawback', amount: -share, note: 'حصة المورد من المبلغ المسترد (بعد ما تردّه المنصة من عمولتها)' }); }
    }
    if (refund > Number(c.paid) * 100 - Number(c.refunded) * 100 + 0.5) fail('OVER_REFUND', 'المبلغ أكبر من المتاح للاسترجاع في هذا الطلب', 409);
    return { caseId, itemId: itemId || null, kind, responsibility: resp, refund, retained, delta, calc };
  }
  const view = r => ({ id: r.id, caseId: r.case_id, ref: r.ref, itemId: r.item_id, itemTitle: r.item_title, kind: r.kind, kindLabel: KINDS[r.kind], responsibility: r.responsibility, responsibilityLabel: RESPONSIBILITY[r.responsibility],
    reason: r.reason, refund: Number(r.refund_halalas) / 100, retained: Number(r.retained_halalas) / 100, status: r.status, statusLabel: STATUS_LABEL[r.status], disputeId: r.dispute_id,
    createdBy: r.created_by, createdAt: r.created_at, decidedBy: r.decided_by, decidedAt: r.decided_at, decisionNote: r.decision_note, executedBy: r.executed_by, executedAt: r.executed_at, bankRef: r.bank_ref,
    calc: typeof r.calc === 'string' ? JSON.parse(r.calc) : r.calc });
  const quoteView = q => ({ kind: q.kind, kindLabel: KINDS[q.kind], responsibility: q.responsibility, responsibilityLabel: RESPONSIBILITY[q.responsibility], refund: q.refund / 100, retained: q.retained / 100,
    adjustments: q.calc.adjustments.map(a => ({ kind: a.kind, amount: a.amount / 100, note: a.note })), calc: { ...q.calc, adjustments: undefined, base: q.calc.base / 100 } });

  async function open(h, b, actor) {
    b = b || {};
    const reason = String(b.reason || '').trim().slice(0, 500); if (!reason) fail('REASON_REQUIRED', 'اكتب سبب الاسترجاع');
    const q = await quote(h, { itemId: parseInt(b.itemId, 10) || null, caseId: parseInt(b.caseId, 10) || null, kind: b.kind, responsibility: b.responsibility, amount: b.amount });
    await h.one('SELECT id FROM cases WHERE id=? FOR UPDATE', q.caseId);
    const dup = q.itemId && CANCEL_KINDS.includes(q.kind) && await h.one("SELECT id FROM refund_requests WHERE item_id=? AND kind IN ('customer_cancel','vendor_cancel','force_majeure') AND status IN ('requested','approved','executed')", q.itemId);
    if (dup) fail('DUPLICATE', 'يوجد احتساب استرجاع قائم لهذا البند', 409);
    const calc = { ...q.calc };
    const id = await h.ins(`INSERT INTO refund_requests(case_id,item_id,kind,responsibility,reason,refund_halalas,retained_halalas,effective_delta_halalas,calc,dispute_id,created_by) VALUES(?,?,?,?,?,?,?,?,?::jsonb,?,?)`,
      q.caseId, q.itemId, q.kind, q.responsibility, reason, q.refund, q.retained, q.delta, JSON.stringify(calc), parseInt(b.disputeId, 10) || null, actor);
    await log(h, q.caseId, actor, 'refund', `طُلب احتساب استرجاع (${KINDS[q.kind]}): ${q.refund / 100} ر.س للعميل`, { refundRequestId: id }, { itemId: q.itemId });
    return { id, ...quoteView(q) };
  }
  const lock = async (h, id) => { const r = await h.one('SELECT * FROM refund_requests WHERE id=? FOR UPDATE', id); if (!r) fail('NOT_FOUND', 'الطلب غير موجود', 404); return r; };

  async function approve(h, id, actor) {
    const r = await lock(h, id); if (r.status !== 'requested') fail('BAD_STATE', 'يُعتمد الطلب بانتظار الاعتماد فقط', 409);
    if (r.created_by === actor) fail('SAME_PERSON', 'لا يعتمد الاسترجاع من أنشأه؛ يلزم موظف آخر', 403);
    const calc = typeof r.calc === 'string' ? JSON.parse(r.calc) : r.calc;
    if (CANCEL_KINDS.includes(r.kind)) { const it = await h.one('SELECT stage FROM case_items WHERE id=?', r.item_id); if (!it || it.stage !== 'CANCELLED') fail('ITEM_NOT_CANCELLED', 'البند لم يعد ملغى', 409); }
    const fee = r.item_id ? await h.one('SELECT provider_id FROM item_fees WHERE case_item_id=? AND superseded_at IS NULL', r.item_id) : null;
    for (const a of calc.adjustments || []) if (fee && fee.provider_id) await h.run('INSERT INTO vendor_adjustments(provider_id,case_item_id,refund_request_id,kind,amount_halalas,note) VALUES(?,?,?,?,?,?)', fee.provider_id, r.item_id, r.id, a.kind, a.amount, a.note);
    const direct = Number(r.refund_halalas) === 0;
    await h.run('UPDATE refund_requests SET status=?, decided_by=?, decided_at=now(), executed_by=?, executed_at=? WHERE id=?', direct ? 'executed' : 'approved', actor, direct ? actor : null, direct ? new Date() : null, id);
    await log(h, r.case_id, actor, 'refund', direct ? 'اعتُمد احتساب الإلغاء (لا مبلغ يُرد من المنصة)' : `اعتُمد استرجاع ${Number(r.refund_halalas) / 100} ر.س للعميل وبانتظار التنفيذ`, { refundRequestId: id }, { itemId: r.item_id, pub: true });
    return { ok: true, executed: direct };
  }
  async function execute(h, id, { method, bankRef }, actor) {
    const r = await lock(h, id); if (r.status !== 'approved') fail('BAD_STATE', 'تُنفَّذ الطلبات المعتمدة فقط', 409);
    const ref = String(bankRef || '').trim().slice(0, 80); if (!ref) fail('REF_REQUIRED', 'اكتب مرجع التحويل أو الإيصال');
    const out = await recordPayment(h, { caseId: r.case_id, kind: 'refund', amount: Number(r.refund_halalas) / 100, method: String(method || 'bank').slice(0, 30), ref, idemKey: 'refund-request:' + id, actor, note: `طلب استرجاع #${id}` });
    const pay = out.duplicate ? await h.one('SELECT id FROM case_payments WHERE idem_key=?', 'refund-request:' + id) : out;
    await h.run("UPDATE refund_requests SET status='executed', executed_by=?, executed_at=now(), payment_id=?, bank_ref=? WHERE id=?", actor, pay ? pay.id : null, ref, id);
    return { ok: true };
  }
  async function reject(h, id, { reason }, actor) {
    const r = await lock(h, id); if (r.status !== 'requested') fail('BAD_STATE', 'يُرفض الطلب بانتظار الاعتماد فقط', 409);
    const why = String(reason || '').trim().slice(0, 300); if (!why) fail('REASON_REQUIRED', 'اكتب سبب الرفض');
    await h.run("UPDATE refund_requests SET status='rejected', decided_by=?, decided_at=now(), decision_note=? WHERE id=?", actor, why, id); return { ok: true };
  }
  // withdrawn before payment; the adjustments of a cancelled request drop out of the vendor settlements by themselves
  async function cancel(h, id, { reason }, actor) {
    const r = await lock(h, id); if (!['requested', 'approved'].includes(r.status)) fail('BAD_STATE', 'لا يُلغى طلب منفّذ أو مغلق', 409);
    const why = String(reason || '').trim().slice(0, 300); if (!why) fail('REASON_REQUIRED', 'اكتب سبب الإلغاء');
    if (await h.one("SELECT 1 x FROM settlement_lines l JOIN vendor_adjustments a ON a.id=l.adjustment_id WHERE a.refund_request_id=? AND l.released_at IS NULL", id)) fail('SETTLED', 'تسوية المورد تضم تعديلات هذا الطلب؛ ألغِ التسوية أولاً', 409);
    await h.run("UPDATE refund_requests SET status='cancelled', decided_by=COALESCE(decided_by,?), decision_note=? WHERE id=?", actor, why, id); return { ok: true };
  }
  async function list(h, { status, caseId } = {}) {
    const w = [], a = [];
    if (status && STATUS_LABEL[status]) { w.push('r.status=?'); a.push(status); }
    if (caseId) { w.push('r.case_id=?'); a.push(caseId); }
    return (await h.q(`SELECT r.*, c.ref, i.title item_title FROM refund_requests r JOIN cases c ON c.id=r.case_id LEFT JOIN case_items i ON i.id=r.item_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY r.id DESC LIMIT 300`, ...a)).map(view);
  }
  return { config, setConfig, quote, quoteView, open, approve, execute, reject, cancel, list, view, KINDS, RESPONSIBILITY, STATUS_LABEL };
}
module.exports = create;
module.exports.refundPct = refundPct;
module.exports.pctOf = pctOf;
module.exports.DEFAULTS = DEFAULTS;
