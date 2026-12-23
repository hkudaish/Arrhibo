'use strict';
// Vendor settlements: what the platform owes a vendor (payout) or the vendor owes the platform (collect), built from the frozen item fees.
//
// An item is settleable when it was accepted, its due date (set by the fee engine) has come, it is not already in a live settlement,
// it is not an exclusive platform service, and its order is not cancelled, refunded or in dispute.
//   platform collected the money -> payout  = vendor net of the item
//   vendor collected the money   -> collect = commission of the item (only when above zero)
// Flow: draft -> approved -> paid, or cancelled before payment. The approver is never the creator (maker-checker).
const STATUS_LABEL = { draft: 'مسودة', approved: 'معتمدة', paid: 'مدفوعة', cancelled: 'ملغاة' };
const DIRECTION_LABEL = { payout: 'مستحق للمورد', collect: 'عمولة مستحقة على المورد' };
const BLOCKED = "('CANCELLED','REFUNDED','DISPUTED')";

function create({ fail }) {
  // the settleable rows: item fees that fell due, and the adjustments of approved refunds (a share owed to the vendor, a penalty it owes). Amounts in halalas.
  const FEES = `SELECT f.id fee_id, NULL::int adj_id, f.provider_id, f.collector, f.due_at, i.id item_id, i.title, c.id case_id, c.ref,
      CASE WHEN f.collector='platform' THEN 'payout' ELSE 'collect' END direction,
      CASE WHEN f.collector='platform' THEN f.vendor_net_halalas ELSE f.commission_halalas END amount
    FROM item_fees f JOIN case_items i ON i.id=f.case_item_id JOIN cases c ON c.id=i.case_id JOIN providers p ON p.id=f.provider_id
    WHERE f.superseded_at IS NULL AND f.completed_at IS NOT NULL AND f.due_at IS NOT NULL AND f.due_at <= now() AND f.source <> 'exclusive' AND p.kind='vendor'
      AND i.stage='ACCEPTED' AND c.stage NOT IN ${BLOCKED}
      AND (CASE WHEN f.collector='platform' THEN f.vendor_net_halalas ELSE f.commission_halalas END) > 0
      AND NOT EXISTS (SELECT 1 FROM settlement_lines l WHERE l.item_fee_id=f.id AND l.released_at IS NULL)`;
  const ADJ = `SELECT NULL::int fee_id, a.id adj_id, a.provider_id, NULL::text collector, a.created_at due_at, a.case_item_id item_id, COALESCE(a.note, a.kind) title, c.id case_id, c.ref,
      CASE WHEN a.amount_halalas > 0 THEN 'payout' ELSE 'collect' END direction, abs(a.amount_halalas) amount
    FROM vendor_adjustments a JOIN refund_requests r ON r.id=a.refund_request_id AND r.status IN ('approved','executed') JOIN cases c ON c.id=r.case_id JOIN providers p ON p.id=a.provider_id
    WHERE p.kind='vendor' AND NOT EXISTS (SELECT 1 FROM settlement_lines l WHERE l.adjustment_id=a.id AND l.released_at IS NULL)`;
  const SELECT = `SELECT * FROM (${FEES} UNION ALL ${ADJ}) u WHERE true`;

  // due and not yet settled, grouped by vendor and direction
  async function due(h) {
    const rows = await h.q(`SELECT x.provider_id, p.name provider, x.direction, count(*)::int items, sum(x.amount)::bigint total, min(x.due_at) oldest
      FROM (${SELECT}) x JOIN providers p ON p.id=x.provider_id GROUP BY x.provider_id, p.name, x.direction ORDER BY min(x.due_at)`);
    return rows.map(r => ({ providerId: r.provider_id, provider: r.provider, direction: r.direction, directionLabel: DIRECTION_LABEL[r.direction], items: r.items, total: Number(r.total) / 100, oldest: r.oldest }));
  }
  // items that will fall due later (so the vendor and the finance team can see what is coming)
  async function upcoming(h, providerId) {
    const rows = await h.q(`SELECT f.provider_id, f.collector, f.due_at, i.title, c.ref, f.vendor_net_halalas, f.commission_halalas FROM item_fees f JOIN case_items i ON i.id=f.case_item_id JOIN cases c ON c.id=i.case_id
      WHERE f.superseded_at IS NULL AND f.completed_at IS NOT NULL AND f.due_at > now() AND f.source <> 'exclusive' AND f.provider_id=? AND c.stage NOT IN ${BLOCKED}
        AND NOT EXISTS (SELECT 1 FROM settlement_lines l WHERE l.item_fee_id=f.id AND l.released_at IS NULL) ORDER BY f.due_at LIMIT 200`, providerId);
    return rows.map(r => ({ ref: r.ref, title: r.title, dueAt: r.due_at, direction: r.collector === 'platform' ? 'payout' : 'collect', amount: Number(r.collector === 'platform' ? r.vendor_net_halalas : r.commission_halalas) / 100 }));
  }

  async function open(h, { providerId, direction, note }, actor) {
    providerId = parseInt(providerId, 10) || 0;
    if (!['payout', 'collect'].includes(direction)) fail('BAD_DIRECTION', 'حدّد نوع التسوية');
    if (!(await h.one("SELECT 1 x FROM providers WHERE id=? AND kind='vendor'", providerId))) fail('NOT_FOUND', 'المورد غير موجود', 404);
    await h.one('SELECT id FROM providers WHERE id=? FOR UPDATE', providerId);             // one settlement is built per vendor at a time
    const rows = await h.q(`${SELECT} AND provider_id=? AND direction=? ORDER BY due_at`, providerId, direction);
    if (!rows.length) fail('NOTHING_DUE', 'لا توجد بنود مستحقة لهذا المورد الآن', 409);
    const total = rows.reduce((s, r) => s + Number(r.amount), 0);
    const sid = await h.ins('INSERT INTO settlements(provider_id,direction,total_halalas,items,created_by,note) VALUES(?,?,?,?,?,?)', providerId, direction, total, rows.length, actor, String(note || '').trim().slice(0, 300) || null);
    for (const r of rows) await h.run('INSERT INTO settlement_lines(settlement_id,item_fee_id,adjustment_id,amount_halalas) VALUES(?,?,?,?)', sid, r.fee_id, r.adj_id, Number(r.amount));
    return { id: sid, total: total / 100, items: rows.length };
  }

  const view = s => ({ id: s.id, providerId: s.provider_id, provider: s.provider, direction: s.direction, directionLabel: DIRECTION_LABEL[s.direction], status: s.status, statusLabel: STATUS_LABEL[s.status],
    total: Number(s.total_halalas) / 100, items: s.items, createdBy: s.created_by, createdAt: s.created_at, approvedBy: s.approved_by, approvedAt: s.approved_at, paidBy: s.paid_by, paidAt: s.paid_at,
    bankRef: s.bank_ref, cancelledBy: s.cancelled_by, cancelledAt: s.cancelled_at, cancelReason: s.cancel_reason, note: s.note });

  async function list(h, { status, providerId } = {}) {
    const w = [], a = [];
    if (status && STATUS_LABEL[status]) { w.push('s.status=?'); a.push(status); }
    if (providerId) { w.push('s.provider_id=?'); a.push(providerId); }
    return (await h.q(`SELECT s.*, p.name provider FROM settlements s JOIN providers p ON p.id=s.provider_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY s.id DESC LIMIT 300`, ...a)).map(view);
  }
  async function detail(h, id, providerId) {
    const s = await h.one('SELECT s.*, p.name provider FROM settlements s JOIN providers p ON p.id=s.provider_id WHERE s.id=?', id);
    if (!s || (providerId && s.provider_id !== providerId)) fail('NOT_FOUND', 'التسوية غير موجودة', 404);
    const lines = await h.q(`SELECT l.amount_halalas, l.adjustment_id, COALESCE(i.title, a.note) title, c.ref, f.base_halalas, f.rate_bp, f.commission_halalas, f.vendor_net_halalas
      FROM settlement_lines l LEFT JOIN item_fees f ON f.id=l.item_fee_id LEFT JOIN vendor_adjustments a ON a.id=l.adjustment_id JOIN case_items i ON i.id=COALESCE(f.case_item_id, a.case_item_id) JOIN cases c ON c.id=i.case_id WHERE l.settlement_id=? ORDER BY l.id`, id);
    return { ...view(s), lines: lines.map(l => ({ ref: l.ref, title: l.title, adjustment: !!l.adjustment_id, base: l.base_halalas == null ? null : Number(l.base_halalas) / 100, ratePct: l.rate_bp == null ? null : l.rate_bp / 100, commission: l.commission_halalas == null ? null : Number(l.commission_halalas) / 100, vendorNet: l.vendor_net_halalas == null ? null : Number(l.vendor_net_halalas) / 100, amount: Number(l.amount_halalas) / 100 })) };
  }

  // the order of a settled item may have been cancelled, refunded or disputed since: such a settlement must be cancelled and rebuilt
  async function assertClean(h, id) {
    const bad = await h.one(`SELECT c.ref FROM settlement_lines l JOIN item_fees f ON f.id=l.item_fee_id JOIN case_items i ON i.id=f.case_item_id JOIN cases c ON c.id=i.case_id
      WHERE l.settlement_id=? AND l.released_at IS NULL AND (c.stage IN ${BLOCKED} OR f.superseded_at IS NOT NULL) LIMIT 1`, id);
    if (bad) fail('ITEM_BLOCKED', `الطلب ${bad.ref} تغيّرت حالته بعد إنشاء التسوية. ألغِ التسوية وأنشئها من جديد`, 409);
    const gone = await h.one("SELECT 1 x FROM settlement_lines l JOIN vendor_adjustments a ON a.id=l.adjustment_id JOIN refund_requests r ON r.id=a.refund_request_id WHERE l.settlement_id=? AND l.released_at IS NULL AND r.status NOT IN ('approved','executed')", id);
    if (gone) fail('ADJUSTMENT_WITHDRAWN', 'أُلغي أحد طلبات الاسترجاع المرتبطة بالتسوية. ألغِ التسوية وأنشئها من جديد', 409);
  }
  const lock = async (h, id) => { const s = await h.one('SELECT * FROM settlements WHERE id=? FOR UPDATE', id); if (!s) fail('NOT_FOUND', 'التسوية غير موجودة', 404); return s; };

  async function approve(h, id, actor) {
    const s = await lock(h, id); if (s.status !== 'draft') fail('BAD_STATE', 'تُعتمد المسودات فقط', 409);
    if (s.created_by === actor) fail('SAME_PERSON', 'لا يعتمد التسوية من أنشأها؛ يلزم موظف آخر', 403);
    await assertClean(h, id);
    await h.run("UPDATE settlements SET status='approved', approved_by=?, approved_at=now() WHERE id=?", actor, id); return { ok: true };
  }
  async function pay(h, id, { bankRef }, actor) {
    const s = await lock(h, id); if (s.status !== 'approved') fail('BAD_STATE', 'تُسجَّل الدفعة للتسويات المعتمدة فقط', 409);
    const ref = String(bankRef || '').trim().slice(0, 80); if (!ref) fail('REF_REQUIRED', 'اكتب مرجع التحويل البنكي أو الإيصال');
    await assertClean(h, id);
    await h.run("UPDATE settlements SET status='paid', paid_by=?, paid_at=now(), bank_ref=? WHERE id=?", actor, ref, id); return { ok: true };
  }
  async function cancel(h, id, { reason }, actor) {
    const s = await lock(h, id); if (!['draft', 'approved'].includes(s.status)) fail('BAD_STATE', 'لا تُلغى تسوية مدفوعة أو ملغاة', 409);
    const why = String(reason || '').trim().slice(0, 300); if (!why) fail('REASON_REQUIRED', 'اكتب سبب الإلغاء');
    await h.run('UPDATE settlement_lines SET released_at=now() WHERE settlement_id=? AND released_at IS NULL', id);
    await h.run("UPDATE settlements SET status='cancelled', cancelled_by=?, cancelled_at=now(), cancel_reason=? WHERE id=?", actor, why, id); return { ok: true };
  }
  // the vendor's own view: settled and coming
  async function statement(h, providerId) {
    const [settled, coming] = await Promise.all([list(h, { providerId }), upcoming(h, providerId)]);
    return { settlements: settled.filter(s => s.status !== 'draft' && s.status !== 'cancelled'), upcoming: coming };
  }
  return { due, upcoming, open, list, detail, approve, pay, cancel, statement, STATUS_LABEL, DIRECTION_LABEL };
}
module.exports = create;
