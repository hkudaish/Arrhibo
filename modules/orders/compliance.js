'use strict';
// Compliance register (what the platform must satisfy, who owns it, and the evidence) and the data-processing register (what personal data is
// processed, why, on what basis, for how long, and who receives it).
// Every review of a requirement is kept (never edited). A requirement may be marked «compliant» only with evidence, and falls due for review
// again after its review period. The starting content is a self-assessment, not a legal opinion; the person responsible confirms or corrects it.
const STATUS = { compliant: 'ملتزم', partial: 'التزام جزئي', gap: 'فجوة', na: 'لا ينطبق' };
const RIYADH_TODAY = "(now() AT TIME ZONE 'Asia/Riyadh')::date";

function create({ fail }) {
  const view = r => ({ id: r.id, code: r.code, area: r.area, title: r.title, requirement: r.requirement, owner: r.owner, status: r.status, statusLabel: STATUS[r.status], evidence: r.evidence, reviewEveryDays: r.review_every_days,
    lastReviewedAt: r.last_reviewed_at, lastReviewedBy: r.last_reviewed_by, nextReviewOn: r.next_review_on, overdue: !!r.overdue, neverReviewed: !r.last_reviewed_at });
  async function list(h, { status, area } = {}) {
    const w = [], a = []; if (status && STATUS[status]) { w.push('status=?'); a.push(status); } if (area) { w.push('area=?'); a.push(String(area)); }
    const rows = await h.q(`SELECT c.*, to_char(c.next_review_on,'YYYY-MM-DD') next_review_on, (c.status<>'na' AND (c.next_review_on IS NULL OR c.next_review_on < ${RIYADH_TODAY})) overdue FROM compliance_items c ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY c.area, c.code`, ...a);
    return rows.map(view);
  }
  async function summary(h) {
    const r = await h.one(`SELECT count(*)::int total, count(*) FILTER (WHERE status='compliant')::int compliant, count(*) FILTER (WHERE status='partial')::int partial, count(*) FILTER (WHERE status='gap')::int gap, count(*) FILTER (WHERE status='na')::int na,
      count(*) FILTER (WHERE status<>'na' AND (next_review_on IS NULL OR next_review_on < ${RIYADH_TODAY}))::int overdue FROM compliance_items`);
    return { total: r.total, compliant: r.compliant, partial: r.partial, gap: r.gap, na: r.na, reviewOverdue: r.overdue };
  }
  async function addItem(h, b, actor) {
    b = b || {}; const code = String(b.code || '').trim().toUpperCase().slice(0, 20), title = String(b.title || '').trim().slice(0, 160), requirement = String(b.requirement || '').trim().slice(0, 500), area = String(b.area || '').trim().slice(0, 60);
    if (!/^[A-Z0-9-]{2,20}$/.test(code)) fail('BAD_CODE', 'الرمز حروف لاتينية وأرقام وشرطة'); if (!title || !requirement || !area) fail('INCOMPLETE', 'اكتب المجال والعنوان والمتطلب');
    if (await h.one('SELECT 1 x FROM compliance_items WHERE code=?', code)) fail('DUPLICATE', 'الرمز مستخدم', 409);
    const days = b.reviewEveryDays == null || b.reviewEveryDays === '' ? 180 : parseInt(b.reviewEveryDays, 10); if (!(days >= 7 && days <= 730)) fail('BAD_PERIOD', 'مدة المراجعة من 7 إلى 730 يوماً');
    const id = await h.ins('INSERT INTO compliance_items(code,area,title,requirement,owner,review_every_days) VALUES(?,?,?,?,?,?)', code, area, title, requirement, String(b.owner || '').trim().slice(0, 80) || null, days); return { id };
  }
  async function review(h, id, b, actor) {
    b = b || {}; const it = await h.one('SELECT * FROM compliance_items WHERE id=? FOR UPDATE', id); if (!it) fail('NOT_FOUND', 'المتطلب غير موجود', 404);
    const status = String(b.status || ''); if (!STATUS[status]) fail('BAD_STATUS', 'اختر الحالة');
    const evidence = String(b.evidence || '').trim().slice(0, 500), note = String(b.note || '').trim().slice(0, 500);
    if (status === 'compliant' && !evidence) fail('EVIDENCE_REQUIRED', 'لا يُسجَّل الالتزام دون دليل (وثيقة أو إعداد أو رابط)');
    if (!note) fail('NOTE_REQUIRED', 'اكتب ملاحظة المراجعة');
    await h.run('INSERT INTO compliance_reviews(item_id,status,evidence,note,reviewed_by) VALUES(?,?,?,?,?)', id, status, evidence || null, note, actor);
    const owner = b.owner === undefined ? it.owner : (String(b.owner || '').trim().slice(0, 80) || null);
    await h.run(`UPDATE compliance_items SET status=?, evidence=?, owner=?, last_reviewed_at=now(), last_reviewed_by=?, next_review_on=${RIYADH_TODAY} + review_every_days WHERE id=?`, status, evidence || it.evidence, owner, actor, id);
    return { ok: true };
  }
  const history = async (h, id) => (await h.q('SELECT * FROM compliance_reviews WHERE item_id=? ORDER BY id DESC', id)).map(r => ({ id: r.id, status: r.status, statusLabel: STATUS[r.status], evidence: r.evidence, note: r.note, by: r.reviewed_by, at: r.reviewed_at }));

  // ---- data-processing register
  const dview = r => ({ id: r.id, code: r.code, activity: r.activity, dataCategories: r.data_categories, purpose: r.purpose, legalBasis: r.legal_basis, retention: r.retention, recipients: r.recipients, safeguards: r.safeguards, active: r.active, updatedBy: r.updated_by, updatedAt: r.updated_at, retentionOpen: /تُحدَّد/.test(r.retention) });
  const processing = async h => (await h.q('SELECT * FROM data_processing ORDER BY active DESC, code')).map(dview);
  async function saveProcessing(h, b, actor) {
    b = b || {}; const f = k => String(b[k] ?? '').trim().slice(0, 500);
    const code = f('code').toUpperCase().slice(0, 20); if (!/^[A-Z0-9-]{2,20}$/.test(code)) fail('BAD_CODE', 'الرمز حروف لاتينية وأرقام وشرطة');
    for (const [k, l] of [['activity', 'النشاط'], ['dataCategories', 'فئات البيانات'], ['purpose', 'الغرض'], ['legalBasis', 'الأساس النظامي'], ['retention', 'مدة الاحتفاظ']]) if (!f(k)) fail('INCOMPLETE', `اكتب ${l}`);
    const cur = await h.one('SELECT id FROM data_processing WHERE code=?', code), active = b.active === undefined ? true : !!b.active;
    if (cur) await h.run('UPDATE data_processing SET activity=?, data_categories=?, purpose=?, legal_basis=?, retention=?, recipients=?, safeguards=?, active=?, updated_by=?, updated_at=now() WHERE id=?', f('activity'), f('dataCategories'), f('purpose'), f('legalBasis'), f('retention'), f('recipients') || null, f('safeguards') || null, active, actor, cur.id);
    else await h.run('INSERT INTO data_processing(code,activity,data_categories,purpose,legal_basis,retention,recipients,safeguards,active,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?)', code, f('activity'), f('dataCategories'), f('purpose'), f('legalBasis'), f('retention'), f('recipients') || null, f('safeguards') || null, active, actor);
    return { ok: true, created: !cur };
  }
  return { list, summary, addItem, review, history, processing, saveProcessing, STATUS };
}
module.exports = create;
