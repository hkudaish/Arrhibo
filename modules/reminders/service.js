'use strict';
// Reminders (Phase 6 automation). A reminder is NOT a new permission to send: it is a delivery under the SAME active, still-valid
// distribution authorization (same approved design and list snapshots), in its own batch, so revoking the authorization stops it too.
// Only guests who were actually reached (SENT/DELIVERED, never "manual") and have not answered receive one; frequency is capped.
module.exports = function createService({ db, core, distribution }) {
  const { events, jobs, WorkflowError } = core;
  const MAX = Number(process.env.REMINDER_MAX || 3), MIN_HOURS = Number(process.env.REMINDER_MIN_HOURS === undefined ? 24 : process.env.REMINDER_MIN_HOURS);
  const fail = (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); };

  // the newest authorization of the event that is active AND whose design approval still stands
  async function liveAuthorization(h, eventId) {
    for (const a of await h.q("SELECT * FROM distribution_authorizations WHERE event_id=? AND status='active' ORDER BY id DESC", eventId)) if (await distribution.isValidIn(h, a.id, { share: true })) return a;
    return null;
  }
  // one row per guest: the channel that really reached them (delivered beats sent), minus anyone reminded too recently or too often
  const eligible = (h, a) => h.q(`SELECT DISTINCT ON (gi.id) gi.id guest_invitation_id, d.channel, d.address
      FROM guest_invitations gi JOIN guest_deliveries d ON d.guest_invitation_id=gi.id AND d.authorization_id=? AND d.kind='invitation' AND d.delivery_status IN ('SENT','DELIVERED') AND d.channel<>'manual' AND NOT d.held
      WHERE gi.invitation_id=? AND gi.rsvp_status='PENDING_RESPONSE' AND gi.attendance_status='NOT_CHECKED_IN' AND gi.guest_id IS NOT NULL
        AND (SELECT count(*) FROM guest_deliveries r WHERE r.guest_invitation_id=gi.id AND r.kind='reminder' AND r.delivery_status<>'CANCELLED') < ?
        AND NOT EXISTS (SELECT 1 FROM guest_deliveries r WHERE r.guest_invitation_id=gi.id AND r.kind='reminder' AND r.delivery_status<>'CANCELLED' AND r.created_at > now() - make_interval(hours => ?))
      ORDER BY gi.id, (d.delivery_status='DELIVERED') DESC, d.id`, a.id, a.invitation_id, MAX, MIN_HOURS);

  const own = async (h, actor, eventId, lock) => {
    const e = await h.one(`SELECT * FROM events WHERE id=? AND user_id=? ${lock ? 'FOR UPDATE' : ''}`, eventId, actor.id); if (!e) fail('NOT_FOUND', 'غير موجود', 404); return e;
  };
  const closed = e => e.rsvp_deadline && new Date(e.rsvp_deadline).getTime() <= Date.now();

  async function preview(actor, eventId) {
    const e = await own(db, actor, eventId), a = await liveAuthorization(db, eventId);
    const rows = a && !closed(e) ? await eligible(db, a) : [];
    const sent = await db.q(`SELECT b.id, b.created_at, b.recipient_count FROM distribution_batches b WHERE b.event_id=? AND b.kind='reminder' ORDER BY b.id DESC LIMIT 10`, eventId);
    return { authorized: !!a, deadlinePassed: !!closed(e), eligible: rows.length, byChannel: rows.reduce((m, r) => (m[r.channel] = (m[r.channel] || 0) + 1, m), {}), history: sent, rules: { max: MAX, minHours: MIN_HOURS, autoHours: e.rsvp_reminder_hours, autoSentAt: e.rsvp_auto_reminded_at } };
  }

  // actor: { role:'customer', id } or { role:'system' } (the automatic reminder; tenant taken from the event)
  async function send(actor, eventId, { auto = false } = {}) {
    return db.tx(async h => {
      const e = actor.role === 'system' ? await h.one('SELECT * FROM events WHERE id=? FOR UPDATE', eventId) : await own(h, actor, eventId, true); if (!e) fail('NOT_FOUND', 'غير موجود', 404);
      if (closed(e)) fail('DEADLINE_PASSED', 'انتهت مهلة الرد — لا فائدة من التذكير', 409);
      const a = await liveAuthorization(h, eventId); if (!a) fail('NO_AUTHORIZATION', 'لا يوجد تفويض إرسال ساري — التذكير يتطلب تفويضاً قائماً', 409);
      const rows = await eligible(h, a); if (!rows.length) fail('NOTHING_TO_SEND', 'لا يوجد مدعوون يحتاجون تذكيراً الآن', 422);
      const bid = (await h.one("INSERT INTO distribution_batches(authorization_id,event_id,status,recipient_count,kind) VALUES(?,?,'preparing',?,'reminder') RETURNING id", a.id, eventId, rows.length)).id;
      await h.run("INSERT INTO guest_deliveries(batch_id,authorization_id,guest_invitation_id,channel,address,kind) SELECT ?, ?, x.gi, x.channel, x.address, 'reminder' FROM jsonb_to_recordset(?::jsonb) AS x(gi int, channel text, address text)", bid, a.id, JSON.stringify(rows.map(r => ({ gi: r.guest_invitation_id, channel: r.channel, address: r.address }))));
      await jobs.enqueue(h, { queue: 'distribution', type: 'distribution.prepare', payload: { batchId: bid }, idempotencyKey: `prep:${bid}:0`, tenantId: a.tenant_id, correlationId: `authorization:${a.id}` });
      const tag = actor.role === 'system' ? 'system' : `customer:${actor.id}`;
      await events.emit(h, { type: 'ReminderBatchCreated', aggregateType: 'distribution', aggregateId: a.id, tenantId: a.tenant_id, correlationId: `authorization:${a.id}`, actor: tag, payload: { eventId, batchId: bid, recipients: rows.length, auto } });
      await core.audit(h, { actor: tag, action: auto ? 'reminder.auto' : 'reminder.sent', entity: 'distribution', entityId: a.id, detail: { eventId, batchId: bid, recipients: rows.length }, tenantId: a.tenant_id, correlationId: `authorization:${a.id}` });
      if (auto) await h.run('UPDATE events SET rsvp_auto_reminded_at=now() WHERE id=?', eventId);
      return { batchId: bid, recipients: rows.length };
    });
  }

  // tick hook: the one automatic reminder, N hours before the RSVP deadline
  async function maintain() {
    const due = await db.q("SELECT id FROM events WHERE rsvp_reminder_hours IS NOT NULL AND rsvp_auto_reminded_at IS NULL AND rsvp_deadline > now() AND rsvp_deadline <= now() + make_interval(hours => rsvp_reminder_hours) LIMIT 20");
    let sent = 0, skipped = 0;
    for (const e of due) {
      try { await send({ role: 'system' }, e.id, { auto: true }); sent++; }
      catch (x) {
        if (x instanceof WorkflowError && x.code === 'NOTHING_TO_SEND') { await db.run('UPDATE events SET rsvp_auto_reminded_at=now() WHERE id=?', e.id); skipped++; }   // nobody to remind: do not retry every tick
        else if (!(x instanceof WorkflowError)) console.error('[reminder]', x.message);                                                                                   // no live authorization yet: try again next tick
      }
    }
    return { reminders: sent, skipped };
  }
  core.onTick(maintain);
  return { preview, send, maintain, eligible, liveAuthorization };
};
