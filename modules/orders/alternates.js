'use strict';
// Alternate vendors and contingency plans.
//  * A plan names backup vendors for a vendor (optionally for one service), in order. They are suggested first.
//  * Beyond the plan, other vendors offering the same service are suggested when they are approved and active, not blocked on the service date,
//    ranked by their scorecard and how close their price is to the item's.
//  * When a vendor is unavailable, or cancels an order it had confirmed, the platform opens ONE task for the team with the best suggestions
//    (once per item). Assigning an alternate goes through the normal reassignment, which recomputes the commission for the new vendor;
//    the customer's price does not change here (a different price is a change request).
const OPEN_ITEM = ['SUPPLIER_UNAVAILABLE'];

function create({ fail, log, reassign, task, scoreOf, db }) {
  const eligible = `v.status='approved' AND v.is_active=1`;
  async function context(h, itemId) {
    const it = await h.one(`SELECT i.*, to_char(i.scheduled_for,'YYYY-MM-DD') sched, o.service_id, c.stage case_stage, c.status case_status, c.ref FROM case_items i LEFT JOIN service_offers o ON o.id=i.offer_id JOIN cases c ON c.id=i.case_id WHERE i.id=?`, parseInt(itemId, 10) || 0);
    if (!it) fail('NOT_FOUND', 'البند غير موجود', 404); return it;
  }
  const candidateOffers = async (h, it, providerIds) => h.q(`SELECT o.id offer_id, o.title, o.price_from, o.provider_id, p.name provider FROM service_offers o JOIN providers p ON p.id=o.provider_id JOIN vendors v ON v.id=p.vendor_id
    WHERE o.status='approved' AND p.kind='vendor' AND ${eligible} AND o.provider_id IN (${providerIds.map(() => '?').join(',') || 'NULL'}) AND (o.service_id=? OR ?::int IS NULL)
      AND NOT EXISTS (SELECT 1 FROM offer_availability a WHERE a.offer_id=o.id AND a.kind='blocked' AND ?::date IS NOT NULL AND ?::date BETWEEN a.date_from AND a.date_to)`, ...providerIds, it.service_id || null, it.service_id || null, it.sched, it.sched);

  async function suggest(h, itemId, { limit = 6 } = {}) {
    const it = await context(h, itemId), amount = Number(it.amount), out = [];
    const plans = await h.q(`SELECT backup_provider_id, rank, note FROM contingency_plans WHERE active AND provider_id=? AND (service_id IS NULL OR service_id=?) ORDER BY rank, id`, it.provider_id || 0, it.service_id || 0);
    const taken = new Set([it.provider_id]);
    const best = (offers, pid) => offers.filter(o => o.provider_id === pid).sort((a, b) => Math.abs((a.price_from ?? amount) - amount) - Math.abs((b.price_from ?? amount) - amount))[0];
    const planned = plans.map(p => p.backup_provider_id).filter(id => !taken.has(id)), po = planned.length ? await candidateOffers(h, it, planned) : [];
    for (const p of plans) { const o = best(po, p.backup_provider_id); if (o && !taken.has(o.provider_id)) { taken.add(o.provider_id); out.push({ planned: true, rank: p.rank, note: p.note, ...o }); } }
    // others offering the same service, closest in price first
    const auto = await h.q(`SELECT o.id offer_id, o.title, o.price_from, o.provider_id, p.name provider FROM service_offers o JOIN providers p ON p.id=o.provider_id JOIN vendors v ON v.id=p.vendor_id
      WHERE o.status='approved' AND p.kind='vendor' AND ${eligible} AND o.service_id=? AND o.provider_id <> ?
        AND NOT EXISTS (SELECT 1 FROM offer_availability a WHERE a.offer_id=o.id AND a.kind='blocked' AND ?::date IS NOT NULL AND ?::date BETWEEN a.date_from AND a.date_to)
      ORDER BY abs(COALESCE(o.price_from, ?) - ?) LIMIT 30`, it.service_id || 0, it.provider_id || 0, it.sched, it.sched, amount, amount);
    const seen = new Set(), rest = []; for (const o of auto) if (!taken.has(o.provider_id) && !seen.has(o.provider_id)) { seen.add(o.provider_id); rest.push(o); }
    const cards = {}; for (const o of rest.slice(0, 8)) { const [c] = await scoreOf(h, o.provider_id); cards[o.provider_id] = c; }
    const scored = rest.slice(0, 8).map(o => ({ planned: false, rank: null, note: null, ...o, card: cards[o.provider_id] })).sort((a, b) => ((b.card && b.card.score) ?? -1) - ((a.card && a.card.score) ?? -1));
    for (const p of out) { const [c] = await scoreOf(h, p.provider_id); p.card = c; }
    return [...out, ...scored].slice(0, limit).map(o => ({ providerId: o.provider_id, provider: o.provider, offerId: o.offer_id, offerTitle: o.title, price: o.price_from == null ? null : Number(o.price_from), priceDiff: o.price_from == null ? null : Number((Number(o.price_from) - amount).toFixed(2)),
      planned: o.planned, rank: o.rank, note: o.note, score: o.card ? o.card.score : null, grade: o.card ? o.card.grade : null }));
  }
  async function assign(h, { itemId, providerId, offerId, note }, actor, actorObj) {
    const it = await context(h, itemId); if (it.case_status !== 'open') fail('CLOSED', 'الطلب مغلق', 409);
    if (['ACCEPTED', 'CANCELLED'].includes(it.stage)) fail('ITEM_CLOSED', 'لا يُسند بند مقبول أو ملغى', 409);
    providerId = parseInt(providerId, 10) || 0; const p = await h.one(`SELECT p.id, p.name, p.kind FROM providers p LEFT JOIN vendors v ON v.id=p.vendor_id WHERE p.id=? AND (p.kind='platform' OR (${eligible}))`, providerId); if (!p) fail('BAD_PROVIDER', 'الجهة غير معتمدة أو غير نشطة', 404);
    if (providerId === it.provider_id) fail('SAME_PROVIDER', 'البند مسند لهذه الجهة بالفعل', 409);
    if (offerId) { if (!(await h.one("SELECT 1 x FROM service_offers WHERE id=? AND provider_id=? AND status='approved'", parseInt(offerId, 10) || 0, providerId))) fail('BAD_OFFER', 'العرض لا يخص هذه الجهة أو غير معتمد'); await h.run('UPDATE case_items SET offer_id=? WHERE id=?', parseInt(offerId, 10), it.id); }
    await reassign(h, it.id, providerId, actorObj);
    await h.run("UPDATE case_items SET meta = meta || jsonb_build_object('altTask', true) WHERE id=?", it.id);
    await log(h, it.case_id, actor, 'alternate', `أُسند «${it.title}» إلى بديل: ${p.name}${note ? ' — ' + String(note).slice(0, 200) : ''}`, { providerId, from: it.provider_id }, { itemId: it.id });
    return { ok: true };
  }

  // ---- plans
  const pview = r => ({ id: r.id, providerId: r.provider_id, provider: r.provider, backupProviderId: r.backup_provider_id, backup: r.backup, serviceId: r.service_id, service: r.service, rank: r.rank, note: r.note, active: r.active, createdBy: r.created_by, createdAt: r.created_at });
  const plans = async h => (await h.q(`SELECT c.*, p.name provider, b.name backup, s.name_ar service FROM contingency_plans c JOIN providers p ON p.id=c.provider_id JOIN providers b ON b.id=c.backup_provider_id LEFT JOIN services s ON s.id=c.service_id ORDER BY c.active DESC, p.name, c.rank`)).map(pview);
  async function addPlan(h, b, actor) {
    b = b || {}; const pid = parseInt(b.providerId, 10) || 0, bid = parseInt(b.backupProviderId, 10) || 0, sid = parseInt(b.serviceId, 10) || null, rank = b.rank == null || b.rank === '' ? 1 : parseInt(b.rank, 10);
    if (pid === bid) fail('SAME_PROVIDER', 'لا يكون المورد بديلاً لنفسه'); if (!(rank >= 1 && rank <= 9)) fail('BAD_RANK', 'الترتيب من 1 إلى 9');
    for (const id of [pid, bid]) if (!(await h.one("SELECT 1 x FROM providers WHERE id=? AND kind='vendor'", id))) fail('BAD_PROVIDER', 'المورد غير موجود', 404);
    if (sid && !(await h.one('SELECT 1 x FROM services WHERE id=?', sid))) fail('BAD_SERVICE', 'الخدمة غير موجودة', 404);
    if (await h.one('SELECT 1 x FROM contingency_plans WHERE active AND provider_id=? AND backup_provider_id=? AND COALESCE(service_id,0)=?', pid, bid, sid || 0)) fail('DUPLICATE', 'الخطة موجودة', 409);
    const id = await h.ins('INSERT INTO contingency_plans(provider_id,backup_provider_id,service_id,rank,note,created_by) VALUES(?,?,?,?,?,?)', pid, bid, sid, rank, String(b.note || '').trim().slice(0, 300) || null, actor); return { id };
  }
  async function stopPlan(h, id) { if (!(await h.one('SELECT 1 x FROM contingency_plans WHERE id=?', id))) fail('NOT_FOUND', 'الخطة غير موجودة', 404); await h.run('UPDATE contingency_plans SET active=false WHERE id=?', id); return { ok: true }; }

  // ---- the one task per item when its vendor cannot do it
  async function chase() {
    let n = 0;
    const rows = await db.q(`SELECT i.id FROM case_items i JOIN cases c ON c.id=i.case_id WHERE c.status='open' AND COALESCE(i.meta->>'altTask','')='' AND (
        i.stage = ANY(?::text[]) OR EXISTS (SELECT 1 FROM refund_requests r WHERE r.item_id=i.id AND r.kind='vendor_cancel' AND r.status IN ('approved','executed'))) LIMIT 50`, OPEN_ITEM);
    for (const r of rows) {
      try {
        await db.tx(async h => {
          const it = await context(h, r.id), sug = await suggest(h, r.id, { limit: 3 }), c = await h.one('SELECT * FROM cases WHERE id=?', it.case_id);
          await task(h, c, { itemId: it.id, title: `إيجاد مورد بديل لـ«${it.title}»${sug.length ? ': ' + sug.map(s => s.provider).join('، ') : ' (لا مرشحين، ابحث يدوياً)'}`.slice(0, 200), owner: 'team:ops', due: new Date(Date.now() + 12 * 3600e3), by: 'system' });
          await h.run("UPDATE case_items SET meta = meta || jsonb_build_object('altTask', true) WHERE id=?", it.id); n++;
        });
      } catch (e) { if (!e || !e.code) console.error('[alternates]', e.message); }
    }
    return { tasks: n };
  }
  return { suggest, assign, plans, addPlan, stopPlan, chase };
}
module.exports = create;
