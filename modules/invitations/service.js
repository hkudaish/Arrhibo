'use strict';
// Invitation Design + Approval Management (Phase 2). Business rules for versions, internal review, customer approval,
// revisions and immutable approval snapshots. All state changes go through core's approval machine; this module only
// adds the data around them (content, comments, snapshots, notifications) in the SAME transaction.
const content = require('./content');
const { render } = require('./render');

module.exports = function createService({ db, core, settings }) {
  const { engine, events } = core, { WorkflowError } = core;
  const M = 'approval';
  const FINAL = ['CUSTOMER_APPROVED', 'CUSTOMER_CHANGES_REQUESTED', 'CUSTOMER_REJECTED', 'APPROVAL_REVOKED'];
  const OPEN = ['DRAFT', 'SUBMITTED_FOR_REVIEW', 'INTERNAL_REVIEW', 'INTERNAL_CHANGES_REQUESTED', 'AWAITING_CUSTOMER_APPROVAL'];
  const fail = (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); };

  // actors: { role:'customer', id:userId } | { role:'designer'|'admin', id:adminId } | { role:'system' }
  const tag = a => a.id != null ? `${a.role}:${a.id}` : a.role;
  const isStaff = a => a.role === 'admin' || a.role === 'designer';

  // The version joined with its invitation, row-locked so two people can't act on it at once.
  async function load(h, vid, { lock = false } = {}) {
    const v = await h.one(`SELECT v.*, i.tenant_id, i.event_id, i.template_id, i.approved_version_id FROM invitation_versions v JOIN invitations i ON i.id=v.invitation_id WHERE v.id=? ${lock ? 'FOR UPDATE OF v' : ''}`, vid);
    if (!v) fail('NOT_FOUND', 'Design not found', 404);
    return v;
  }
  // Tenant isolation: a customer only ever reaches their own designs; staff reach all.
  function authorize(v, actor) { if (isStaff(actor) || actor.role === 'system') return; if (actor.role === 'customer' && actor.id === v.tenant_id) return; fail('NOT_FOUND', 'Design not found', 404); }
  const stateOf = async (h, vid) => (await engine.currentIn(h, M, vid)).state;

  async function move(h, v, to, actor, o = {}) {
    const r = await engine.transition(M, v.id, to, { actor, ctx: o.ctx, reason: o.reason, tenantId: v.tenant_id, correlationId: `invitation:${v.invitation_id}`, idempotencyKey: o.idem }, h);
    if (!r.replayed) await h.run('UPDATE invitation_versions SET approval_status=?, updated_at=now() WHERE id=?', to, v.id);
    return r;
  }
  const note = (h, vid, action, actor, comment) => h.run('INSERT INTO approval_actions(version_id,action,actor,comment) VALUES(?,?,?,?)', vid, action, tag(actor), comment || null);
  const notify = (h, userId, kind, ref, text) => h.run('INSERT INTO notifications(user_id,kind,ref,text) VALUES(?,?,?,?)', userId, kind, String(ref), text);
  const evt = (h, type, v, actor, payload) => events.emit(h, { type, aggregateType: type.startsWith('Invitation') && type !== 'InvitationVersionCreated' ? 'invitation' : 'invitation_version', aggregateId: type === 'InvitationCreated' ? v.invitation_id : v.id, tenantId: v.tenant_id, correlationId: `invitation:${v.invitation_id}`, actor: tag(actor), payload });

  // ---------- templates
  const SAMPLE = { title: 'اسم المناسبة', host_names: 'أسماء أصحاب الدعوة', date_text: 'الخميس ١٢ رجب', time_text: '٨:٠٠ مساءً', venue: 'قاعة الاحتفالات', message: 'يسعدنا حضوركم ومشاركتنا الفرحة' };
  const SAMPLE_EV = { title: 'اسم الفعالية', organizer: 'الجهة المنظمة', subtitle: 'شعار الفعالية أو محورها', speakers: 'المتحدثون والضيوف الرئيسيون', agenda: 'التسجيل والاستقبال؛ الجلسة الافتتاحية؛ الجلسات الحوارية', date_text: 'الأحد ١٥ رجب', time_text: '٩:٠٠ ص – ٤:٠٠ م', venue: 'مركز المؤتمرات', entry_note: 'الدخول بالباركود الشخصي' };
  const templates = async (all, occasion) => (await db.q(`SELECT id,slug,public_code,name,category,theme,occasion,defaults,is_active,sort_order FROM invitation_templates WHERE ${all ? 'TRUE' : 'is_active=1'} ${occasion ? 'AND occasion=?' : ''} ORDER BY sort_order,id`, ...(occasion ? [occasion] : [])))
    .map(t => ({ ...t, previewHtml: render(content.clean({ ...t.defaults, ...(t.occasion === 'event' ? SAMPLE_EV : SAMPLE), occasion: t.occasion }), t.theme) }));
  // 2026-12-12 -> «الجمعة ١٢ ديسمبر ٢٠٢٦»; anything that is not an ISO date is kept as the customer typed it
  const dateText = d => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || '')); if (!m) return d || ''; try { return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)).toLocaleDateString('ar-SA-u-ca-gregory', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); } catch { return d; } };

  // ---------- create
  async function createInvitation(actor, eventId, templateId) {
    if (actor.role !== 'customer') fail('FORBIDDEN', 'Only the event owner creates an invitation', 403);
    const ev = await db.one('SELECT * FROM events WHERE id=? AND user_id=?', eventId, actor.id); if (!ev) fail('NOT_FOUND', 'Event not found', 404);
    const tpl = await db.one('SELECT * FROM invitation_templates WHERE id=? AND is_active=1', templateId); if (!tpl) fail('NOT_FOUND', 'Template not found', 404);
    if ((tpl.occasion || 'private') !== (ev.kind || 'private')) fail('TEMPLATE_MISMATCH', 'هذا القالب لا يناسب نوع مناسبتك، اختر من قوالب نوعها', 400);
    const d = ev.details || {};
    const start = content.clean({ ...tpl.defaults, occasion: ev.kind || 'private', title: ev.title, host_names: ev.kind === 'event' ? '' : ev.host_names, organizer: d.organizer || (ev.kind === 'event' ? ev.host_names : ''),
      subtitle: d.subtitle, speakers: d.speakers, agenda: d.agenda, entry_note: d.entry_note, contact: d.contact, time_text: d.time, dress_code: d.dress_code,
      date_text: dateText(ev.date), venue: ev.venue, map_url: ev.map_url, message: ev.message });
    return db.tx(async h => {
      const iid = await h.ins('INSERT INTO invitations(event_id,tenant_id,template_id) VALUES(?,?,?)', ev.id, actor.id, tpl.id);
      const vid = await h.ins('INSERT INTO invitation_versions(invitation_id,version_no,content,created_by) VALUES(?,?,?::jsonb,?)', iid, 1, JSON.stringify(start), tag(actor));
      const v = await load(h, vid);
      await evt(h, 'InvitationCreated', v, actor, { eventId: ev.id, templateId: tpl.id });
      await evt(h, 'InvitationVersionCreated', v, actor, { versionNo: 1 });
      return { invitationId: iid, versionId: vid };
    });
  }

  // ---------- edit a draft (customer or staff); optimistic lock on `rev`
  async function updateDraft(actor, vid, raw, rev) {
    return db.tx(async h => {
      const v = await load(h, vid, { lock: true }); authorize(v, actor);
      let state = await stateOf(h, vid);
      if (state === 'INTERNAL_CHANGES_REQUESTED' && isStaff(actor)) { await move(h, v, 'DRAFT', actor); state = 'DRAFT'; } // the designer picks the work back up
      if (state !== 'DRAFT' || v.locked_at) fail('NOT_EDITABLE', 'This version can no longer be edited — create a new revision', 409);
      if (rev != null && Number(rev) !== v.rev) fail('VERSION_CONFLICT', 'Someone else changed this draft — reload to continue', 409);
      const next = content.clean(raw, v.content);
      await h.run('UPDATE invitation_versions SET content=?::jsonb, rev=rev+1, updated_at=now() WHERE id=?', JSON.stringify(next), vid);
      return { rev: v.rev + 1, checks: content.checks(next) };
    });
  }

  // ---------- submit -> (internal review) -> customer
  async function submit(actor, vid) {
    return db.tx(async h => {
      const v = await load(h, vid, { lock: true }); authorize(v, actor);
      const errs = content.checks(v.content).filter(c => c.level === 'error'); if (errs.length) throw new WorkflowError('INCOMPLETE', errs.map(e => e.msg).join('، '), 422, errs);
      const cur = await engine.currentIn(h, M, vid); // the key changes every round-trip, so only a true double-click replays
      await move(h, v, 'SUBMITTED_FOR_REVIEW', actor, { idem: `submit:${vid}:v${cur.version}` });
      await note(h, vid, 'submit', actor);
      // Configurable rule: with automatic review a design that passes every blocking check goes straight to the customer.
      if ((await settings()).designReview === 'auto') {
        const sys = { role: 'system' };
        await move(h, v, 'INTERNAL_REVIEW', sys); await note(h, vid, 'review_start', sys, 'automatic review');
        await sendToCustomerIn(h, v, sys);
      }
      return { state: await stateOf(h, vid) };
    });
  }
  async function reviewStart(actor, vid) {
    return db.tx(async h => {
      const v = await load(h, vid, { lock: true }); if (!isStaff(actor)) fail('FORBIDDEN', 'Staff only', 403);
      await move(h, v, 'INTERNAL_REVIEW', actor); await note(h, vid, 'review_start', actor);
      if (actor.role === 'designer' && !v.designer_id) await h.run('UPDATE invitation_versions SET designer_id=? WHERE id=?', actor.id, vid);
      return { state: 'INTERNAL_REVIEW' };
    });
  }
  async function reviewChanges(actor, vid, comment) {
    return db.tx(async h => {
      const v = await load(h, vid, { lock: true }); if (!isStaff(actor)) fail('FORBIDDEN', 'Staff only', 403);
      await move(h, v, 'INTERNAL_CHANGES_REQUESTED', actor, { reason: comment }); await note(h, vid, 'internal_changes', actor, comment);
      return { state: 'INTERNAL_CHANGES_REQUESTED' };
    });
  }
  // Freeze exactly what the customer will see (hash + lock), open the approval request, tell the customer.
  async function sendToCustomerIn(h, v, actor) {
    const fresh = await load(h, v.id, { lock: true });
    const errs = content.checks(fresh.content).filter(c => c.level === 'error'); if (errs.length) throw new WorkflowError('INCOMPLETE', errs.map(e => e.msg).join('، '), 422, errs);
    const hash = content.hash(fresh.content);
    await h.run('UPDATE invitation_versions SET content_hash=?, locked_at=now() WHERE id=?', hash, v.id);
    await h.run('INSERT INTO approval_requests(version_id,customer_id,shown_hash,requested_by) VALUES(?,?,?,?)', v.id, v.tenant_id, hash, tag(actor));
    await move(h, v, 'AWAITING_CUSTOMER_APPROVAL', actor, { ctx: { eventPayload: { contentHash: hash } } });
    await note(h, v.id, 'sent_to_customer', actor);
    const ev = await h.one('SELECT title FROM events WHERE id=?', v.event_id);
    await notify(h, v.tenant_id, 'approval_requested', v.id, `تصميم دعوة «${ev.title}» (النسخة ${v.version_no}) بانتظار اعتمادك`);
  }
  async function sendToCustomer(actor, vid) {
    return db.tx(async h => { const v = await load(h, vid, { lock: true }); if (!isStaff(actor)) fail('FORBIDDEN', 'Staff only', 403); await sendToCustomerIn(h, v, actor); return { state: 'AWAITING_CUSTOMER_APPROVAL' }; });
  }

  // ---------- customer decision
  async function decide(actor, vid, { decision, comment, shownHash }, meta = {}) {
    const to = { approve: 'CUSTOMER_APPROVED', changes: 'CUSTOMER_CHANGES_REQUESTED', reject: 'CUSTOMER_REJECTED' }[decision];
    if (!to) fail('BAD_DECISION', 'Unknown decision');
    if (actor.role !== 'customer') fail('FORBIDDEN', 'Only the customer decides', 403);
    return db.tx(async h => {
      const v = await load(h, vid, { lock: true }); authorize(v, actor);
      if ((decision === 'changes' || decision === 'reject') && !String(comment || '').trim()) fail('REASON_REQUIRED', 'Please tell us what to change');
      // A repeated click replays only while the version is still in the state that click produced; later (e.g. after a revoke) it is refused.
      if ((await stateOf(h, vid)) === to && await h.one("SELECT 1 x FROM workflow_transitions WHERE machine=? AND aggregate_id=? AND to_state=? AND actor=?", M, String(vid), to, tag(actor))) return { state: to, replayed: true };
      await move(h, v, to, actor, { reason: comment, ctx: { authenticated: true, versionHash: v.content_hash, shownHash: String(shownHash || '') } });
      await note(h, vid, decision, actor, comment);
      if (decision === 'approve') {
        await h.run('INSERT INTO approval_snapshots(version_id,invitation_id,customer_id,content,content_hash,method,ip,user_agent,session_ref) VALUES(?,?,?,?::jsonb,?,?,?,?,?)',
          vid, v.invitation_id, actor.id, JSON.stringify(v.content), v.content_hash, 'authenticated_session', meta.ip || null, String(meta.ua || '').slice(0, 200) || null, meta.sessionRef || null);
        await h.run('UPDATE invitations SET approved_version_id=? WHERE id=?', vid, v.invitation_id);
        return { state: to };
      }
      if (decision === 'changes') { const nv = await reviseIn(h, v, actor, comment); return { state: to, newVersionId: nv }; }
      return { state: to };
    });
  }

  // ---------- revisions: any change after the customer saw a version is a NEW version that needs approval again
  async function reviseIn(h, v, actor, why) {
    await h.run('SELECT 1 FROM invitations WHERE id=? FOR UPDATE', v.invitation_id);                 // serialises version numbering
    const open = await h.one(`SELECT id FROM invitation_versions WHERE invitation_id=? AND approval_status = ANY(?::text[]) LIMIT 1`, v.invitation_id, OPEN);
    if (open) fail('REVISION_OPEN', 'There is already an open revision', 409);
    const no = (await h.one('SELECT max(version_no) n FROM invitation_versions WHERE invitation_id=?', v.invitation_id)).n + 1;
    const nid = await h.ins('INSERT INTO invitation_versions(invitation_id,version_no,parent_version_id,content,designer_id,change_note,created_by) VALUES(?,?,?,?::jsonb,?,?,?)', v.invitation_id, no, v.id, JSON.stringify(v.content), v.designer_id, why || null, tag(actor));
    const nv = await load(h, nid);
    await note(h, v.id, 'revision', actor, why); await evt(h, 'InvitationVersionCreated', nv, actor, { versionNo: no, parent: v.id });
    return nid;
  }
  async function createRevision(actor, vid, why) {
    return db.tx(async h => {
      const v = await load(h, vid, { lock: true }); authorize(v, actor);
      const s = await stateOf(h, vid); if (!FINAL.includes(s)) fail('NOT_FINAL', 'Only a finished version can be revised', 409);
      return { versionId: await reviseIn(h, v, actor, why) };
    });
  }

  async function revoke(actor, vid, reason) {
    if (actor.role !== 'customer' && actor.role !== 'admin') fail('FORBIDDEN', 'Only the customer or an admin can revoke an approval', 403);
    return db.tx(async h => {
      const v = await load(h, vid, { lock: true }); authorize(v, actor);
      await move(h, v, 'APPROVAL_REVOKED', actor, { reason, idem: `revoke:${vid}` }); await note(h, vid, 'revoke', actor, reason);
      await h.run('UPDATE invitations SET approved_version_id=NULL WHERE id=? AND approved_version_id=?', v.invitation_id, vid);
      if (actor.role === 'admin') await notify(h, v.tenant_id, 'approval_revoked', vid, `أُلغي اعتماد النسخة ${v.version_no}: ${reason}`);
      return { state: 'APPROVAL_REVOKED' };
    });
  }

  async function assign(actor, vid, designerId) {
    if (actor.role !== 'admin') fail('FORBIDDEN', 'Admins assign designers', 403);
    return db.tx(async h => {
      const v = await load(h, vid, { lock: true }); const d = await h.one('SELECT id FROM admins WHERE id=? AND is_active=1', designerId); if (!d) fail('NOT_FOUND', 'Designer not found', 404);
      await h.run('UPDATE invitation_versions SET designer_id=? WHERE id=?', d.id, vid); await note(h, vid, 'assign', actor, `designer ${d.id}`); return { designerId: d.id };
    });
  }

  // ---------- reads
  const statusSql = "COALESCE(ms.state,'DRAFT')";
  const listVersions = invitationId => db.q(`SELECT v.id,v.version_no,v.parent_version_id,${statusSql} AS status,v.content_hash,(v.locked_at IS NOT NULL) AS locked,v.designer_id,v.change_note,v.created_by,v.created_at,v.rev
    FROM invitation_versions v LEFT JOIN machine_states ms ON ms.machine='approval' AND ms.aggregate_id=v.id::text WHERE v.invitation_id=? ORDER BY v.version_no`, invitationId);

  async function forEvent(actor, eventId) {
    const ev = isStaff(actor) ? await db.one('SELECT id,title,user_id,kind,template_id,template_code,template_name FROM events WHERE id=?', eventId) : await db.one('SELECT id,title,user_id,kind,template_id,template_code,template_name FROM events WHERE id=? AND user_id=?', eventId, actor.id);
    if (!ev) fail('NOT_FOUND', 'Event not found', 404);
    const invs = await db.q('SELECT i.id,i.template_id,i.approved_version_id,t.name AS template_name FROM invitations i LEFT JOIN invitation_templates t ON t.id=i.template_id WHERE i.event_id=? ORDER BY i.id', eventId);
    for (const i of invs) i.versions = await listVersions(i.id);
    return { event: ev, invitations: invs };
  }

  // Everything the screen needs for one version, with the actions THIS actor may take now (from the machine, not guessed by the UI).
  async function detail(actor, vid) {
    const v = await load(db, vid); authorize(v, actor);
    const state = await stateOf(db, vid), tpl = await db.one('SELECT slug,name,theme FROM invitation_templates WHERE id=?', v.template_id);
    const role = isStaff(actor) ? actor.role : 'customer';
    const history = await db.q(`SELECT 'transition' AS kind, version AS n, to_state AS what, actor, reason AS comment, created_at FROM workflow_transitions WHERE machine='approval' AND aggregate_id=?
      UNION ALL SELECT 'note', id, action, actor, comment, created_at FROM approval_actions WHERE version_id=? ORDER BY created_at, kind DESC`, String(vid), vid);
    const snap = await db.one('SELECT approved_at,content_hash,method,session_ref FROM approval_snapshots WHERE version_id=?', vid);
    return {
      invitation: { id: v.invitation_id, eventId: v.event_id, approvedVersionId: v.approved_version_id }, template: tpl,
      version: { id: v.id, versionNo: v.version_no, status: state, locked: !!v.locked_at, contentHash: v.content_hash, rev: v.rev, designerId: v.designer_id, parent: v.parent_version_id, content: v.content, changeNote: v.change_note },
      checks: content.checks(v.content), previewHtml: render(v.content, tpl && tpl.theme), allowed: engine.allowedFrom(M, state, role), editable: state === 'DRAFT' || (state === 'INTERNAL_CHANGES_REQUESTED' && isStaff(actor)),
      history, snapshot: snap || null, isCurrentApproved: v.approved_version_id === v.id,
    };
  }

  // Staff review queue: open versions with who they wait for.
  const queue = () => db.q(`SELECT v.id,v.version_no,v.designer_id,v.created_at,v.updated_at,${statusSql} AS status,e.title,u.name AS customer,u.phone,v.invitation_id
    FROM invitation_versions v JOIN invitations i ON i.id=v.invitation_id JOIN events e ON e.id=i.event_id JOIN users u ON u.id=i.tenant_id LEFT JOIN machine_states ms ON ms.machine='approval' AND ms.aggregate_id=v.id::text
    WHERE ${statusSql} = ANY(?::text[]) ORDER BY v.updated_at DESC LIMIT 200`, OPEN);

  // The design guests are allowed to see: only the customer-approved snapshot of the invitation, never a draft.
  async function approvedFor(eventId) {
    const s = await db.one(`SELECT s.content, t.theme FROM invitations i JOIN approval_snapshots s ON s.version_id=i.approved_version_id LEFT JOIN invitation_templates t ON t.id=i.template_id WHERE i.event_id=? ORDER BY i.id DESC LIMIT 1`, eventId);
    return s ? render(s.content, s.theme) : null;
  }

  // Contract used by Distribution: the customer-approved design for an event, and whether its approval still stands.
  async function approvedDesign(eventId) {
    const r = await db.one(`SELECT i.id AS invitation_id, i.approved_version_id AS version_id, s.id AS snapshot_id, s.content, s.content_hash, s.approved_at, v.version_no, t.theme
      FROM invitations i JOIN approval_snapshots s ON s.version_id=i.approved_version_id JOIN invitation_versions v ON v.id=i.approved_version_id LEFT JOIN invitation_templates t ON t.id=i.template_id WHERE i.event_id=? ORDER BY i.id DESC LIMIT 1`, eventId);
    return r && { invitationId: r.invitation_id, versionId: r.version_id, snapshotId: r.snapshot_id, versionNo: r.version_no, contentHash: r.content_hash, approvedAt: r.approved_at, html: render(r.content, r.theme), valid: (await stateOf(db, r.version_id)) === 'CUSTOMER_APPROVED' };
  }

  const notifications = (userId) => db.q('SELECT id,kind,ref,text,read_at,created_at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 30', userId);
  const readNotifications = userId => db.run('UPDATE notifications SET read_at=now() WHERE user_id=? AND read_at IS NULL', userId);

  return { approvedDesign, templates, createInvitation, updateDraft, submit, reviewStart, reviewChanges, sendToCustomer, decide, createRevision, revoke, assign, forEvent, detail, queue, approvedFor, notifications, readNotifications, stateOf: vid => stateOf(db, vid), FINAL, OPEN };
};
