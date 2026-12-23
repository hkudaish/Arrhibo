'use strict';
// Quality checklists and the vendor scorecard.
//  * A checklist is a fixed list of points (some critical) for a vendor category (or any). It is never edited: a new one replaces it.
//  * A check records, for one delivered item, which points passed. Score = share of points passed; it PASSES when no critical point failed
//    and the score is at least 80%. A failed check opens a task for the team. Re-checking adds a new record; the latest one counts.
//  * The scorecard rates a vendor over a period from four things, each 0-1, combined with weights (components without data are left out and the
//    rest re-weighted):  quality of checks 30% · customer rating 25% · few disputes 20% · reliability (vendor cancellations + SLA breaches) 25%.
//    These weights and the 80% pass mark are the platform's initial choices, visible to vendors, and meant to be reviewed.
const PASS_PCT = 80;
const WEIGHTS = { quality: 0.30, rating: 0.25, disputes: 0.20, reliability: 0.25 };
const GRADE = s => s >= 85 ? 'ممتاز' : s >= 70 ? 'جيد' : s >= 50 ? 'يحتاج متابعة' : 'ضعيف';
const day = v => v && /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : null;
const CHECKABLE = ['IN_REVIEW', 'PARTIALLY_DELIVERED', 'DELIVERED', 'QA_PASSED', 'ACCEPTED'];

function create({ fail, log, task }) {
  const parse = v => typeof v === 'string' ? JSON.parse(v) : v;
  const tview = t => ({ id: t.id, name: t.name, category: t.category, categoryLabel: t.category_label || null, items: parse(t.items), active: t.active, createdBy: t.created_by, createdAt: t.created_at });
  async function templates(h) { return (await h.q('SELECT t.*, v.label category_label FROM quality_templates t LEFT JOIN vendor_categories v ON v.slug=t.category ORDER BY t.active DESC, t.id DESC')).map(tview); }
  async function addTemplate(h, b, actor) {
    b = b || {}; const name = String(b.name || '').trim().slice(0, 120); if (!name) fail('NAME_REQUIRED', 'اكتب اسم القائمة');
    const raw = Array.isArray(b.items) ? b.items : []; if (raw.length < 1 || raw.length > 30) fail('BAD_ITEMS', 'القائمة من نقطة إلى 30 نقطة');
    const items = raw.map((x, i) => ({ key: 'q' + (i + 1), label: String(x.label || '').trim().slice(0, 160), critical: !!x.critical })); if (items.some(x => !x.label)) fail('BAD_ITEMS', 'لكل نقطة وصف');
    const category = b.category ? String(b.category) : null;
    if (category && !(await h.one('SELECT 1 x FROM vendor_categories WHERE slug=?', category))) fail('BAD_CATEGORY', 'التصنيف غير موجود');
    const id = await h.ins('INSERT INTO quality_templates(name,category,items,created_by) VALUES(?,?,?::jsonb,?)', name, category, JSON.stringify(items), actor); return { id };
  }
  async function setActive(h, id, active) {
    if (!(await h.one('SELECT 1 x FROM quality_templates WHERE id=?', id))) fail('NOT_FOUND', 'القائمة غير موجودة', 404);
    await h.run('UPDATE quality_templates SET active=? WHERE id=?', !!active, id); return { ok: true };
  }
  // the checklist that applies to an item: its category's, else a general one
  async function templateFor(h, itemId) {
    const it = await h.one(`SELECT s.category FROM case_items i LEFT JOIN service_offers o ON o.id=i.offer_id LEFT JOIN services s ON s.id=o.service_id WHERE i.id=?`, itemId);
    const t = await h.one('SELECT * FROM quality_templates WHERE active AND (category=? OR category IS NULL) ORDER BY (category IS NOT NULL) DESC, id DESC LIMIT 1', it ? it.category : null);
    return t ? tview(t) : null;
  }
  const cview = c => ({ id: c.id, itemId: c.case_item_id, template: c.template_name, results: parse(c.results), score: c.score_pct, passed: c.passed, notes: c.notes, checkedBy: c.checked_by, checkedAt: c.checked_at });
  async function record(h, { itemId, templateId, results, notes }, actor) {
    const it = await h.one('SELECT i.*, c.ref FROM case_items i JOIN cases c ON c.id=i.case_id WHERE i.id=?', parseInt(itemId, 10) || 0); if (!it) fail('NOT_FOUND', 'البند غير موجود', 404);
    if (!CHECKABLE.includes(it.stage)) fail('NOT_READY', 'يُسجَّل الفحص بعد تسليم الخدمة أو إرسالها للمراجعة', 409);
    const tpl = templateId ? await h.one('SELECT * FROM quality_templates WHERE id=? AND active', parseInt(templateId, 10) || 0) : await templateFor(h, it.id).then(t => t && { ...t, items: t.items });
    if (!tpl) fail('NO_TEMPLATE', 'لا توجد قائمة جودة مناسبة؛ أضف قائمة أولاً', 409);
    const items = parse(tpl.items), given = Object.fromEntries((Array.isArray(results) ? results : []).map(r => [String(r.key), r]));
    const out = items.map(p => { const r = given[p.key]; if (!r || typeof r.ok !== 'boolean') fail('INCOMPLETE', `أجب عن كل النقاط (نقص: ${p.label})`); return { key: p.key, label: p.label, critical: !!p.critical, ok: r.ok, note: String(r.note || '').trim().slice(0, 300) }; });
    const score = Math.round(100 * out.filter(r => r.ok).length / out.length), passed = !out.some(r => r.critical && !r.ok) && score >= PASS_PCT;
    const id = await h.ins('INSERT INTO item_quality_checks(case_item_id,template_id,template_name,results,score_pct,passed,notes,checked_by) VALUES(?,?,?,?::jsonb,?,?,?,?)', it.id, tpl.id, tpl.name, JSON.stringify(out), score, passed, String(notes || '').trim().slice(0, 500) || null, actor);
    const c = await h.one('SELECT * FROM cases WHERE id=?', it.case_id);
    await log(h, it.case_id, actor, 'quality', `فحص جودة «${it.title}»: ${score}٪ — ${passed ? 'اجتاز' : 'لم يجتز'}`, { checkId: id }, { itemId: it.id });
    if (!passed) await task(h, c, { itemId: it.id, title: `فحص الجودة لم يُجتَز: ${it.title} (${out.filter(r => !r.ok).map(r => r.label).join('، ')})`.slice(0, 200), owner: 'team:ops', due: new Date(Date.now() + 24 * 3600e3), by: 'system' });
    return { id, score, passed };
  }
  async function history(h, itemId) { return (await h.q('SELECT * FROM item_quality_checks WHERE case_item_id=? ORDER BY id DESC', itemId)).map(cview); }
  async function failures(h, providerId) {
    return (await h.q(`SELECT c.*, i.title FROM item_quality_checks c JOIN case_items i ON i.id=c.case_item_id WHERE i.provider_id=? AND NOT c.passed AND c.id = (SELECT max(x.id) FROM item_quality_checks x WHERE x.case_item_id=c.case_item_id) ORDER BY c.id DESC LIMIT 10`, providerId))
      .map(c => ({ ...cview(c), item: c.title, failed: parse(c.results).filter(r => !r.ok).map(r => r.label) }));
  }

  // ---- scorecard
  const win = (col, from, to, a) => { const w = []; if (from) { w.push(`${col} >= ?::date`); a.push(from); } if (to) { w.push(`${col} < (?::date + 1)`); a.push(to); } return w.length ? ' AND ' + w.join(' AND ') : ''; };
  async function scorecard(h, { from, to, providerId } = {}) {
    from = day(from); to = day(to);
    const vendors = await h.q(`SELECT p.id, p.name FROM providers p WHERE p.kind='vendor' ${providerId ? 'AND p.id=' + (parseInt(providerId, 10) || 0) : ''} ORDER BY p.name`), out = [];
    for (const p of vendors) {
      const a1 = [p.id], assigned = Number((await h.one(`SELECT count(*) n FROM case_items i WHERE i.provider_id=?${win('i.created_at', from, to, a1)}`, ...a1)).n);
      const a2 = [p.id], accepted = Number((await h.one(`SELECT count(*) n FROM item_fees f WHERE f.provider_id=? AND f.superseded_at IS NULL AND f.completed_at IS NOT NULL${win('f.completed_at', from, to, a2)}`, ...a2)).n);
      const a3 = [p.id], qc = await h.one(`SELECT count(*)::int n, avg(score_pct)::float avg, count(*) FILTER (WHERE passed)::int ok FROM (SELECT DISTINCT ON (c.case_item_id) c.* FROM item_quality_checks c JOIN case_items i ON i.id=c.case_item_id WHERE i.provider_id=?${win('c.checked_at', from, to, a3)} ORDER BY c.case_item_id, c.id DESC) x`, ...a3);
      const a4 = [p.id], rt = await h.one(`SELECT count(*)::int n, avg(cs.rating)::float avg FROM cases cs WHERE cs.rating IS NOT NULL AND EXISTS (SELECT 1 FROM case_items i WHERE i.case_id=cs.id AND i.provider_id=?)${win('cs.created_at', from, to, a4)}`, ...a4);
      const a5 = [p.id], dsp = Number((await h.one(`SELECT count(*) n FROM disputes d WHERE d.provider_id=?${win('d.created_at', from, to, a5)}`, ...a5)).n);
      const a6 = [p.id], cancels = Number((await h.one(`SELECT count(*) n FROM refund_requests r JOIN item_fees f ON f.case_item_id=r.item_id AND f.superseded_at IS NULL WHERE f.provider_id=? AND r.kind='vendor_cancel' AND r.status IN ('approved','executed')${win('r.created_at', from, to, a6)}`, ...a6)).n);
      const a7 = [p.id], breaches = Number((await h.one(`SELECT count(*) n FROM case_items i WHERE i.provider_id=? AND i.escalation_level>0${win('i.created_at', from, to, a7)}`, ...a7)).n);
      const comp = { quality: qc.n ? qc.avg / 100 : null, rating: rt.n ? rt.avg / 5 : null, disputes: assigned ? Math.max(0, 1 - dsp / assigned) : null, reliability: assigned ? Math.max(0, 1 - (cancels + breaches) / assigned) : null };
      const used = Object.entries(comp).filter(([, v]) => v != null), wsum = used.reduce((s, [k]) => s + WEIGHTS[k], 0);
      const score = used.length ? Math.round(100 * used.reduce((s, [k, v]) => s + WEIGHTS[k] * v, 0) / wsum) : null;
      out.push({ providerId: p.id, provider: p.name, assigned, accepted, score, grade: score == null ? 'لا بيانات كافية' : GRADE(score),
        components: { quality: comp.quality == null ? null : Math.round(comp.quality * 100), rating: comp.rating == null ? null : Math.round(comp.rating * 100), disputes: comp.disputes == null ? null : Math.round(comp.disputes * 100), reliability: comp.reliability == null ? null : Math.round(comp.reliability * 100) },
        facts: { checks: qc.n, checksPassed: qc.ok, avgCheckScore: qc.n ? Math.round(qc.avg) : null, ratings: rt.n, avgRating: rt.n ? Number(rt.avg.toFixed(2)) : null, disputes: dsp, vendorCancellations: cancels, slaBreaches: breaches } });
    }
    return out;
  }
  return { templates, addTemplate, setActive, templateFor, record, history, failures, scorecard, PASS_PCT, WEIGHTS, GRADE };
}
module.exports = create;
module.exports.WEIGHTS = WEIGHTS;
module.exports.PASS_PCT = PASS_PCT;
