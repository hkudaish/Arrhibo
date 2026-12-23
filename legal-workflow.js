'use strict';
// The life of a legal document: draft -> in review -> approved (with an effective date) -> published. Used by legal.js.
//   - the author writes a draft against the revision in force; the reviewer is a DIFFERENT person (permission legal.review) who approves it
//     with a date it takes effect, or rejects it with a reason;
//   - on that date the draft becomes the text in force (a new row in legal_revisions, exactly as a direct edit would), by the worker or by hand;
//   - a draft written against a revision that has since changed is stale and cannot be published: it is rebased by writing a new one;
//   - text still carrying «(يُحدَّد لاحقاً)» placeholders can be submitted only with an explicit acknowledgement.
// Direct editing (PUT /api/admin/legal/:slug) stays available until the administrator switches the workflow to compulsory.
const OPEN = ['draft', 'in_review', 'approved'];
const STATUS_LABEL = { draft: 'مسودة', in_review: 'قيد المراجعة', approved: 'معتمدة بانتظار النفاذ', rejected: 'مرفوضة', published: 'نافذة', withdrawn: 'مسحوبة' };
const PLACEHOLDER = /\(يُحدَّد لاحقاً\)/g;
const RIYADH_TODAY = "(now() AT TIME ZONE 'Asia/Riyadh')::date";
const MIN = 100, MAX = 60000;

module.exports = function create({ db, current, slugs, initialText }) {
  const err = (status, code, error) => Object.assign(new Error(error), { status, code, error });
  const { one, q, run, ins } = db;
  async function config() { let c = { enforce: false }; try { const r = await one("SELECT value FROM gateway_config WHERE key='legal.workflow'"); if (r) c = { ...c, ...JSON.parse(r.value) }; } catch { /* default */ } return c; }
  async function setConfig(b) { const c = { enforce: !!(b || {}).enforce }; await run('INSERT INTO gateway_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', 'legal.workflow', JSON.stringify(c)); return c; }
  const lines = s => String(s || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  async function view(d, withBody) {
    const live = await current(db, d.slug), liveText = live.body || initialText(d.slug), L = new Set(lines(liveText)), D = new Set(lines(d.body));
    return { id: d.id, slug: d.slug, status: d.status, statusLabel: STATUS_LABEL[d.status], changeNote: d.change_note, createdBy: d.created_by, createdAt: d.created_at, submittedBy: d.submitted_by, submittedAt: d.submitted_at,
      reviewedBy: d.reviewed_by, reviewedAt: d.reviewed_at, reviewNote: d.review_note, effectiveOn: d.effective_on, publishedAt: d.published_at, publishedRev: d.published_rev, baseRev: d.base_rev,
      stale: OPEN.includes(d.status) && d.base_rev !== live.id, placeholders: (d.body.match(PLACEHOLDER) || []).length,
      added: [...D].filter(x => !L.has(x)), removed: [...L].filter(x => !D.has(x)), ...(withBody ? { body: d.body } : {}) };
  }
  async function list(slug) {
    const rows = await q(`SELECT *, to_char(effective_on,'YYYY-MM-DD') effective_on FROM legal_drafts ${slug ? 'WHERE slug=?' : ''} ORDER BY id DESC LIMIT 100`, ...(slug ? [slug] : []));
    const out = []; for (const d of rows) out.push(await view(d, false)); return out;
  }
  const get = async id => { const d = await one("SELECT *, to_char(effective_on,'YYYY-MM-DD') effective_on FROM legal_drafts WHERE id=?", id); if (!d) throw err(404, 'NOT_FOUND', 'المسودة غير موجودة'); return d; };
  const detail = async id => view(await get(id), true);
  async function create_(b, actor) {
    const slug = String((b || {}).slug || ''); if (!slugs.includes(slug)) throw err(400, 'BAD_SLUG', 'وثيقة غير معروفة');
    if (await one("SELECT 1 x FROM legal_drafts WHERE slug=? AND status = ANY(?::text[])", slug, OPEN)) throw err(409, 'OPEN_DRAFT', 'توجد مسودة مفتوحة لهذه الوثيقة؛ أكملها أو اسحبها أولاً');
    const live = await current(db, slug), body = b.body == null ? (live.body || initialText(slug)) : String(b.body).replace(/\r\n/g, '\n').trim();
    if (body.length < MIN || body.length > MAX) throw err(400, 'BAD_LENGTH', 'النص قصير جداً أو طويل جداً');
    return { id: await ins('INSERT INTO legal_drafts(slug,body,base_rev,change_note,created_by) VALUES(?,?,?,?,?)', slug, body, live.id, String(b.note || '').trim().slice(0, 500) || null, actor) };
  }
  async function edit(id, b, actor) {
    const d = await get(id); if (!['draft', 'rejected'].includes(d.status)) throw err(409, 'BAD_STATE', 'تُعدَّل المسودات المفتوحة والمرفوضة فقط');
    const body = String((b || {}).body ?? d.body).replace(/\r\n/g, '\n').trim(); if (body.length < MIN || body.length > MAX) throw err(400, 'BAD_LENGTH', 'النص قصير جداً أو طويل جداً');
    const live = await current(db, d.slug);
    await run("UPDATE legal_drafts SET body=?, change_note=COALESCE(?, change_note), status='draft', base_rev=?, submitted_by=NULL, submitted_at=NULL, reviewed_by=NULL, reviewed_at=NULL, review_note=NULL WHERE id=?", body, (b || {}).note ? String(b.note).trim().slice(0, 500) : null, live.id, id); return { ok: true };
  }
  async function submit(id, b, actor) {
    const d = await get(id); if (d.status !== 'draft') throw err(409, 'BAD_STATE', 'تُرسل المسودات للمراجعة فقط');
    if (!String(d.change_note || '').trim()) throw err(400, 'NOTE_REQUIRED', 'اكتب ملخص التغيير قبل الإرسال للمراجعة');
    const ph = (d.body.match(PLACEHOLDER) || []).length; if (ph && !(b || {}).acknowledge) throw err(409, 'PLACEHOLDERS', `في النص ${ph} موضع «(يُحدَّد لاحقاً)». أكّد أنك تريد إرساله كما هو`);
    const v = await view(d); if (!v.added.length && !v.removed.length) throw err(409, 'NO_CHANGE', 'لا فرق بين المسودة والنص النافذ');
    await run("UPDATE legal_drafts SET status='in_review', submitted_by=?, submitted_at=now() WHERE id=?", actor, id); return { ok: true };
  }
  async function reviewIt(id, { decision, note, effectiveOn }, actor) {
    const d = await get(id); if (d.status !== 'in_review') throw err(409, 'BAD_STATE', 'تُراجع المسودات المرسلة فقط');
    if (actor === d.created_by || actor === d.submitted_by) throw err(403, 'SAME_PERSON', 'لا يراجع المسودة من كتبها أو أرسلها؛ يلزم مراجع آخر');
    const why = String(note || '').trim().slice(0, 500);
    if (decision === 'reject') { if (!why) throw err(400, 'NOTE_REQUIRED', 'اكتب سبب الرفض'); await run("UPDATE legal_drafts SET status='rejected', reviewed_by=?, reviewed_at=now(), review_note=? WHERE id=?", actor, why, id); return { ok: true }; }
    if (decision !== 'approve') throw err(400, 'BAD_DECISION', 'اختر الاعتماد أو الرفض');
    const eff = String(effectiveOn || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(eff) || isNaN(new Date(eff))) throw err(400, 'BAD_DATE', 'حدّد تاريخ النفاذ');
    if (eff < (await one(`SELECT ${RIYADH_TODAY}::text d`)).d) throw err(400, 'BAD_DATE', 'تاريخ النفاذ لا يكون في الماضي');
    await run("UPDATE legal_drafts SET status='approved', reviewed_by=?, reviewed_at=now(), review_note=?, effective_on=?::date WHERE id=?", actor, why || null, eff, id); return { ok: true };
  }
  async function withdraw(id) { const d = await get(id); if (!OPEN.includes(d.status)) throw err(409, 'BAD_STATE', 'لا تُسحب مسودة منتهية'); await run("UPDATE legal_drafts SET status='withdrawn' WHERE id=?", id); return { ok: true }; }
  // make an approved draft the text in force
  async function publish(id, actor, { auto = false } = {}) {
    return db.tx(async h => {
      const d = await h.one("SELECT *, to_char(effective_on,'YYYY-MM-DD') effective_on FROM legal_drafts WHERE id=? FOR UPDATE", id); if (!d) throw err(404, 'NOT_FOUND', 'المسودة غير موجودة');
      if (d.status !== 'approved') throw err(409, 'BAD_STATE', 'تُنشر المسودات المعتمدة فقط');
      if (d.effective_on > (await h.one(`SELECT ${RIYADH_TODAY}::text d`)).d) throw err(409, 'NOT_YET', `يبدأ النفاذ في ${d.effective_on}`);
      const live = await h.one('SELECT id FROM legal_revisions WHERE slug=? ORDER BY id DESC LIMIT 1', d.slug);
      if ((live ? live.id : 0) !== d.base_rev) throw err(409, 'STALE', 'تغيّر النص النافذ بعد كتابة هذه المسودة؛ اسحبها وأنشئ مسودة جديدة');
      const rev = await h.ins('INSERT INTO legal_revisions(slug,body,created_by) VALUES(?,?,?)', d.slug, d.body, `${auto ? 'نفاذ آلي' : actor} — مسودة #${d.id}`);
      await h.run("UPDATE legal_drafts SET status='published', published_at=now(), published_rev=? WHERE id=?", rev, d.id); return { ok: true, rev };
    });
  }
  // the worker: every approved draft whose day has come
  async function publishDue() {
    let n = 0;
    for (const d of await q(`SELECT id FROM legal_drafts WHERE status='approved' AND effective_on <= ${RIYADH_TODAY} ORDER BY id`)) { try { await publish(d.id, 'system', { auto: true }); n++; } catch (e) { if (!e.code) console.error('[legal]', e.message); } }
    return n;
  }
  return { config, setConfig, list, detail, create: create_, edit, submit, review: reviewIt, withdraw, publish, publishDue, STATUS_LABEL };
};
