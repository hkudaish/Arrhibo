'use strict';
// Staged vendor approval: documents -> legal -> technical. Each stage is decided by someone holding that stage's permission, in order, with
// a note, and every decision is kept. When the administrator turns enforcement on, a vendor cannot be set to «approved» until the latest
// decision of every stage is «approved»; and (by default) nobody approves two stages of the same vendor, so no single person passes a vendor alone.
// Enforcement is off until switched on, so the existing single-step approval keeps working meanwhile.
const STAGES = ['documents', 'legal', 'technical'];
const LABEL = { documents: 'مراجعة الوثائق', legal: 'المراجعة القانونية', technical: 'المراجعة الفنية' };
const DECISION = { approved: 'معتمد', rejected: 'مرفوض', changes: 'يحتاج تعديلاً' };
const REVIEWABLE = ['draft', 'pending_review', 'pending_approval', 'needs_info'];

function create({ db }) {
  const { q, one, run } = db;
  async function config() { let c = { enforce: false, distinctReviewers: true }; try { const r = await one("SELECT value FROM gateway_config WHERE key='vendor.review.config'"); if (r) c = { ...c, ...JSON.parse(r.value) }; } catch { /* default */ } return c; }
  async function setConfig(b) {
    const c = { enforce: !!(b || {}).enforce, distinctReviewers: (b || {}).distinctReviewers !== false };
    await run('INSERT INTO gateway_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', 'vendor.review.config', JSON.stringify(c)); return c;
  }
  const err = (status, code, error) => Object.assign(new Error(error), { status, code, error });
  async function latest(vendorId) {
    const rows = await q('SELECT DISTINCT ON (stage) * FROM vendor_reviews WHERE vendor_id=? ORDER BY stage, id DESC', vendorId); return Object.fromEntries(rows.map(r => [r.stage, r]));
  }
  const stageView = (st, r) => ({ stage: st, label: LABEL[st], decision: r ? r.decision : null, decisionLabel: r ? DECISION[r.decision] : 'لم تُراجع', note: r ? r.note : null, by: r ? r.reviewed_by : null, at: r ? r.reviewed_at : null });
  async function state(vendorId) { const l = await latest(vendorId); return STAGES.map(s => stageView(s, l[s])); }
  async function list() {
    const vendors = await q(`SELECT id, name, phone, city, category_label, status FROM vendors WHERE status = ANY(?::text[]) ORDER BY id DESC LIMIT 200`, REVIEWABLE);
    const out = []; for (const v of vendors) out.push({ id: v.id, name: v.name, phone: v.phone, city: v.city, category: v.category_label, status: v.status, stages: await state(v.id) }); return out;
  }
  async function review(vendorId, stage, { decision, note }, actor) {
    if (!STAGES.includes(stage)) throw err(400, 'BAD_STAGE', 'مرحلة غير معروفة');
    if (!DECISION[decision]) throw err(400, 'BAD_DECISION', 'اختر القرار: اعتماد أو رفض أو طلب تعديل');
    const text = String(note || '').trim().slice(0, 1000); if (!text) throw err(400, 'NOTE_REQUIRED', 'اكتب ملاحظة المراجعة');
    const v = await one('SELECT id, status FROM vendors WHERE id=?', vendorId); if (!v) throw err(404, 'NOT_FOUND', 'المورد غير موجود');
    if (!REVIEWABLE.includes(v.status || 'approved')) throw err(409, 'NOT_REVIEWABLE', 'المراجعة تكون للطلبات قيد الاعتماد فقط');
    const l = await latest(vendorId), prev = STAGES[STAGES.indexOf(stage) - 1];
    if (decision === 'approved') {
      if (prev && !(l[prev] && l[prev].decision === 'approved')) throw err(409, 'PREVIOUS_STAGE', `يُعتمد بعد ${LABEL[prev]}`);
      if ((await config()).distinctReviewers && STAGES.some(s => s !== stage && l[s] && l[s].decision === 'approved' && l[s].reviewed_by === actor)) throw err(403, 'SAME_PERSON', 'لا يعتمد الشخص نفسه مرحلتين لمورد واحد؛ يلزم مراجع آخر');
    }
    await run('INSERT INTO vendor_reviews(vendor_id,stage,decision,note,reviewed_by) VALUES(?,?,?,?,?)', vendorId, stage, decision, text, actor);
    return { ok: true, stages: await state(vendorId) };
  }
  // why this vendor cannot be set to «approved» yet, or null
  async function blockers(vendorId) {
    if (!(await config()).enforce) return null;
    const v = await one('SELECT status FROM vendors WHERE id=?', vendorId); if (!v || !REVIEWABLE.includes(v.status || 'approved')) return null;      // resuming a vendor that was already approved needs no review
    const l = await latest(vendorId), missing = STAGES.filter(s => !(l[s] && l[s].decision === 'approved'));
    return missing.length ? `لا يُعتمد المورد قبل اكتمال مراحل المراجعة: ${missing.map(s => LABEL[s]).join('، ')}` : null;
  }
  return { config, setConfig, state, list, review, blockers, STAGES, LABEL };
}
module.exports = create;
module.exports.STAGES = STAGES;
