'use strict';
// RSVP Management (Phase 5). The RSVP machine is independent of delivery and attendance: a guest can answer without a confirmed
// delivery (the link may have been shared by hand), and answering never implies attendance.
//   guest (token holder)  answers / changes the answer until the deadline
//   customer              may record an answer on a guest's behalf, with a reason, even after the deadline
//   system                expires unanswered invitations after the deadline (tick hook)
module.exports = function createService({ db, core }) {
  const { engine, events, WorkflowError } = core;
  const agg = id => `gi:${id}`, SYS = { role: 'system' };
  const fail = (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); };
  const TO = { yes: 'ACCEPTED', no: 'DECLINED', maybe: 'TENTATIVE' }, LEGACY = { ACCEPTED: 'yes', DECLINED: 'no' };

  // The guest_invitation a pass token belongs to (the newest one for that guest and event); null for guests never distributed through the new flow.
  const forToken = (h, token) => h.one(`SELECT gi.id, gi.rsvp_status, gi.rsvp_companions, gi.rsvp_wish, gi.opened_at, g.id gid, g.companions maxc, g.event_id, e.user_id tenant, e.rsvp_deadline, e.rsvp_tentative
    FROM guests g JOIN guest_invitations gi ON gi.guest_id=g.id JOIN invitations i ON i.id=gi.invitation_id AND i.event_id=g.event_id JOIN events e ON e.id=g.event_id WHERE g.token=? ORDER BY gi.id DESC LIMIT 1`, token);
  const open = row => !row.rsvp_deadline || new Date(row.rsvp_deadline).getTime() > Date.now();
  const AR = { GUARD_FAILED: 'انتهت مهلة الرد على الدعوة', TRANSITION_NOT_ALLOWED: 'انتهت مهلة الرد على الدعوة' };

  // What the pass page needs, and the "opened" signal (recorded once, only for invitations sent through the new flow).
  async function passInfo(token) {
    const row = await forToken(db, token); if (!row) return null;
    if (!row.opened_at) await db.tx(async h => {
      const r = await h.one('UPDATE guest_invitations SET opened_at=now() WHERE id=? AND opened_at IS NULL RETURNING id', row.id);
      if (r) await events.emit(h, { type: 'InvitationOpened', aggregateType: 'delivery', aggregateId: agg(row.id), tenantId: row.tenant, correlationId: `guest-invitation:${row.id}`, actor: 'guest', payload: { guestInvitationId: row.id } });
    });
    return { status: row.rsvp_status, companions: row.rsvp_companions, maxCompanions: row.maxc, deadline: row.rsvp_deadline, open: open(row), tentative: row.rsvp_tentative };
  }

  // Apply an answer inside a transaction. `by` = { role, id }.
  async function apply(h, row, to, { companions, wish, by, reason, ignoreDeadline = false }) {
    const state = (await engine.currentIn(h, 'rsvp', agg(row.id))).state, isOpen = ignoreDeadline || open(row);
    if (state !== to) {
      try { await engine.transition('rsvp', agg(row.id), to, { actor: by, reason, ctx: { beforeDeadline: isOpen, tentativeEnabled: !!row.rsvp_tentative }, tenantId: row.tenant, correlationId: `guest-invitation:${row.id}` }, h); }
      catch (e) { if (e instanceof WorkflowError && (e.code === 'GUARD_FAILED' || e.code === 'TRANSITION_NOT_ALLOWED')) fail(e.code, /tentative/i.test(e.message) ? 'الرد «ربما» غير مفعّل لهذه المناسبة' : AR[e.code], 409); throw e; }
    } else if (!isOpen) fail('DEADLINE_PASSED', 'انتهت مهلة الرد على الدعوة', 409);
    const c = to === 'DECLINED' ? 0 : Math.min(Math.max(parseInt(companions) || 0, 0), row.maxc), w = wish === undefined ? null : String(wish).slice(0, 300);
    await h.run('UPDATE guest_invitations SET rsvp_status=?, rsvp_companions=?, rsvp_wish=COALESCE(?, rsvp_wish), responded_at=now() WHERE id=?', to, c, w, row.id);
    await h.run('UPDATE guests SET rsvp=?, wish=COALESCE(?, wish) WHERE id=?', LEGACY[to] || 'pending', w, row.gid);   // the legacy dashboard reads these
    return { status: to, companions: c };
  }

  // The guest answers through their own link. null = this guest is not part of the new flow (the caller keeps the legacy behaviour).
  async function respond(token, body) {
    const to = TO[body.rsvp]; if (!to) fail('BAD_RSVP', 'إجابة غير صالحة');
    return db.tx(async h => {
      const row = await forToken(h, token); if (!row) return null;
      return apply(h, row, to, { companions: body.companions, wish: body.wish, by: { role: 'guest', id: row.id } });
    });
  }

  // The event owner records an answer for a guest (a phone call, a message...). Always with a reason; deadline does not apply.
  async function respondFor(actor, giId, body) {
    const reason = String(body.reason || '').trim(); if (!reason) fail('REASON_REQUIRED', 'اكتب سبب التسجيل نيابةً عن الضيف');
    const to = TO[body.rsvp]; if (!to) fail('BAD_RSVP', 'إجابة غير صالحة');
    return db.tx(async h => {
      const row = await h.one(`SELECT gi.id, gi.rsvp_status, g.id gid, g.companions maxc, e.user_id tenant, e.rsvp_deadline, e.rsvp_tentative FROM guest_invitations gi JOIN guests g ON g.id=gi.guest_id JOIN invitations i ON i.id=gi.invitation_id JOIN events e ON e.id=i.event_id WHERE gi.id=? AND e.user_id=?`, giId, actor.id);
      if (!row) fail('NOT_FOUND', 'غير موجود', 404);
      return apply(h, row, to, { companions: body.companions, by: { role: 'customer', id: actor.id }, reason, ignoreDeadline: true });
    });
  }

  // ---------- event rules
  async function getSettings(actor, eventId) {
    const e = await db.one('SELECT rsvp_deadline, rsvp_tentative, attendance_cutoff, checkout_enabled, reentry_allowed, rsvp_reminder_hours FROM events WHERE id=? AND user_id=?', eventId, actor.id); if (!e) fail('NOT_FOUND', 'غير موجود', 404); return e;
  }
  async function saveSettings(actor, eventId, b) {
    await getSettings(actor, eventId);
    const rh = v => { if (v === null || v === '' || v === undefined || Number(v) === 0) return null; const n = parseInt(v); if (!(n >= 1 && n <= 720)) fail('BAD_REMINDER', 'ساعات التذكير بين 1 و720'); return n; };
    const date = v => { if (v === null || v === '' || v === undefined) return null; const d = new Date(v); if (isNaN(d)) fail('BAD_DATE', 'تاريخ غير صالح'); return d.toISOString(); };
    const rhv = rh(b.rsvpReminderHours);
    await db.run('UPDATE events SET rsvp_deadline=?, rsvp_tentative=?, attendance_cutoff=?, checkout_enabled=?, reentry_allowed=?, rsvp_reminder_hours=?, rsvp_auto_reminded_at=CASE WHEN rsvp_deadline IS DISTINCT FROM ?::timestamptz OR rsvp_reminder_hours IS DISTINCT FROM ?::int THEN NULL ELSE rsvp_auto_reminded_at END WHERE id=? AND user_id=?', date(b.rsvpDeadline), !!b.rsvpTentative, date(b.attendanceCutoff), !!b.checkoutEnabled, !!b.reentryAllowed, rhv, date(b.rsvpDeadline), rhv, eventId, actor.id);
    await core.audit(db, { actor: `customer:${actor.id}`, action: 'event.rsvp_settings', entity: 'event', entityId: eventId, detail: b, tenantId: actor.id, correlationId: `event:${eventId}` });
    return getSettings(actor, eventId);
  }

  // ---------- the funnel and the table the customer watches
  async function responses(actor, eventId, { status, limit = 200, offset = 0 } = {}) {
    const ev = await db.one('SELECT id, title, rsvp_deadline FROM events WHERE id=? AND user_id=?', eventId, actor.id); if (!ev) fail('NOT_FOUND', 'غير موجود', 404);
    const base = 'FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id JOIN guests g ON g.id=gi.guest_id WHERE i.event_id=?';
    const f = await db.one(`SELECT count(*) invited, count(*) FILTER (WHERE opened_at IS NOT NULL) opened,
        count(*) FILTER (WHERE rsvp_status='ACCEPTED') accepted, count(*) FILTER (WHERE rsvp_status='DECLINED') declined, count(*) FILTER (WHERE rsvp_status='TENTATIVE') tentative,
        count(*) FILTER (WHERE rsvp_status='PENDING_RESPONSE') pending, count(*) FILTER (WHERE rsvp_status='RSVP_EXPIRED') expired,
        COALESCE(sum(1 + rsvp_companions) FILTER (WHERE rsvp_status='ACCEPTED'), 0) attending_people,
        count(*) FILTER (WHERE attendance_status IN ('CHECKED_IN','CHECKED_OUT')) checked_in, count(*) FILTER (WHERE attendance_status='NO_SHOW') no_show, COALESCE(sum(g.entered), 0) people_entered,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM guest_deliveries d WHERE d.guest_invitation_id=gi.id AND d.delivery_status IN ('SENT','DELIVERED'))) sent,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM guest_deliveries d WHERE d.guest_invitation_id=gi.id AND d.delivery_status='DELIVERED')) delivered ${base}`, eventId);
    const where = status ? ' AND gi.rsvp_status=?' : '', args = status ? [eventId, String(status)] : [eventId];
    const rows = await db.q(`SELECT gi.id, gi.guest_name name, g.companions max_companions, gi.rsvp_status, gi.attendance_status, gi.rsvp_companions, gi.rsvp_wish wish, gi.responded_at, gi.opened_at, g.entered,
        (SELECT string_agg(d.channel || ':' || d.delivery_status, ',' ORDER BY d.id) FROM guest_deliveries d WHERE d.guest_invitation_id=gi.id AND NOT d.held) deliveries ${base}${where} ORDER BY gi.id LIMIT ? OFFSET ?`, ...args, Math.min(Number(limit) || 200, 500), Math.max(Number(offset) || 0, 0));
    return { event: ev, funnel: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, Number(v)])), rows, settings: await getSettings(actor, eventId) };
  }

  // ---------- maintenance: unanswered invitations expire after the deadline
  async function maintain() {
    let expired = 0;
    for (const r of await db.q(`SELECT gi.id, e.user_id tenant FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id JOIN events e ON e.id=i.event_id
        WHERE gi.rsvp_status IN ('PENDING_RESPONSE','TENTATIVE') AND e.rsvp_deadline IS NOT NULL AND e.rsvp_deadline < now() LIMIT 100`)) {
      await db.tx(async h => {
        const st = (await engine.currentIn(h, 'rsvp', agg(r.id))).state; if (st !== 'PENDING_RESPONSE' && st !== 'TENTATIVE') return;
        await engine.transition('rsvp', agg(r.id), 'RSVP_EXPIRED', { actor: SYS, ctx: { beforeDeadline: false }, tenantId: r.tenant, correlationId: `guest-invitation:${r.id}` }, h);
        await h.run("UPDATE guest_invitations SET rsvp_status='RSVP_EXPIRED' WHERE id=?", r.id); expired++;
      });
    }
    return { expired };
  }
  core.onTick(maintain);

  return { passInfo, respond, respondFor, getSettings, saveSettings, responses, maintain };
};
