'use strict';
// Attendance Management (Phase 5): the gate. The Attendance machine is separate from RSVP — a guest who declined can still be
// admitted (with the gate's normal checks), and one who accepted can be a no-show.
// `guests.entered` stays the head count (companions arrive at different times); the machine records the guest's state.
// Guests that were never distributed through the new flow (no guest_invitation) keep the original gate behaviour unchanged.
module.exports = function createService({ db, core }) {
  const { engine, WorkflowError } = core;
  const agg = id => `gi:${id}`;
  const fail = (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); };
  const BENIGN = new Set(['NO_CHANGE', 'TRANSITION_NOT_ALLOWED']);       // a concurrent scan already made the move

  const giOf = (h, g) => h.one('SELECT gi.id, gi.attendance_status FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id AND i.event_id=? WHERE gi.guest_id=? ORDER BY gi.id DESC LIMIT 1', g.event_id, g.id);
  const log = (e, result, guest, n, note, ip) => db.run('INSERT INTO scan_log(event_id,guest_id,guest_name,result,count,ip,note) VALUES(?,?,?,?,?,?,?)', e.id, guest ? guest.id : null, guest ? guest.name : null, result, n || 0, ip || null, note || null);
  async function move(h, e, gi, to, opts) {
    try { await engine.transition('attendance', agg(gi.id), to, { tenantId: e.user_id, correlationId: `guest-invitation:${gi.id}`, ...opts }, h); }
    catch (x) { if (x instanceof WorkflowError && BENIGN.has(x.code)) return false; throw x; }
    await h.run(`UPDATE guest_invitations SET attendance_status=?${to === 'CHECKED_IN' ? ', checked_in_at=COALESCE(checked_in_at, now())' : ''} WHERE id=?`, to, gi.id); return true;
  }

  // Admit up to `count` people. `by` = { role, id }; `manualReason` marks an admission without the QR code.
  async function admit(e, g, count, { by, manualReason, ip }) {
    const gi = await giOf(db, g), cap = 1 + g.companions;
    const out = await db.tx(async h => {
      let state = gi && (await engine.currentIn(h, 'attendance', agg(gi.id))).state;
      if (gi && state === 'CHECKED_OUT') {                              // coming back in
        if (!e.reentry_allowed) return { status: 'left', message: 'غادر الضيف ولا يُسمح بإعادة الدخول' };
        await move(h, e, gi, 'CHECKED_IN', { actor: by, reason: manualReason || 'إعادة دخول', ctx: { reentryAllowed: true, tokenValid: true, manualReason } });
        return { status: 'ok', message: 'تمت إعادة الدخول', name: g.name, entered: 0, remaining: cap - g.entered, reentry: true };
      }
      const want = Math.min(Math.max(parseInt(count) || cap - g.entered, 1), cap);
      if (g.entered >= cap) return { status: 'duplicate', message: 'تم استخدام البطاقة مسبقاً', name: g.name, at: g.entered_at };
      const take = Math.min(want, cap - g.entered);
      // atomic: two scanners hitting the same card at once can't both exceed the capacity
      const r = await h.run('UPDATE guests SET entered=entered+?, entered_at=now() WHERE id=? AND entered+?<=?', take, g.id, take, cap);
      if (!r.rowCount) return { status: 'duplicate', message: 'تم استخدام البطاقة مسبقاً', name: g.name, race: true };
      if (gi && state !== 'CHECKED_IN') await move(h, e, gi, 'CHECKED_IN', { actor: by, reason: state === 'NO_SHOW' ? (manualReason || 'وصول متأخر بعد انتهاء المهلة') : manualReason, ctx: { tokenValid: true, manualReason } });
      return { status: 'ok', message: 'تم الدخول', name: g.name, entered: take, remaining: cap - g.entered - take };
    });
    await log(e, out.status === 'ok' ? 'ok' : out.status === 'left' ? 'duplicate' : 'duplicate', g, out.entered, manualReason ? `manual: ${manualReason}`.slice(0, 200) : out.race ? 'race' : out.status === 'left' ? 'left' : null, ip);
    return out;
  }

  // QR scan at the gate (the gate token already proved the supervisor).
  async function scan(e, rawCode, count, ip) {
    const t = String(rawCode || '').split('/').pop().trim();
    const g = await db.one('SELECT * FROM guests WHERE token=? AND event_id=?', t, e.id);
    if (!g) { await log(e, 'invalid', null, 0, t.slice(0, 40), ip); return { status: 'invalid', message: 'بطاقة غير صالحة لهذه المناسبة' }; }
    return admit(e, g, count, { by: { role: 'staff', id: `gate:${e.id}` }, ip });
  }

  // Leaving (only when the event enables it).
  async function checkout(e, rawCode, ip) {
    const t = String(rawCode || '').split('/').pop().trim();
    const g = await db.one('SELECT * FROM guests WHERE token=? AND event_id=?', t, e.id);
    if (!g) return { status: 'invalid', message: 'بطاقة غير صالحة لهذه المناسبة' };
    if (!e.checkout_enabled) return { status: 'disabled', message: 'تسجيل الخروج غير مفعّل لهذه المناسبة' };
    const gi = await giOf(db, g); if (!gi) return { status: 'disabled', message: 'تسجيل الخروج متاح للدعوات المرسلة عبر المنصة فقط' };
    const out = await db.tx(async h => {
      const st = (await engine.currentIn(h, 'attendance', agg(gi.id))).state;
      if (st === 'CHECKED_OUT') return { status: 'duplicate', message: 'سُجّل خروجه مسبقاً', name: g.name };
      if (st !== 'CHECKED_IN') return { status: 'invalid', message: 'الضيف لم يدخل بعد', name: g.name };
      await move(h, e, gi, 'CHECKED_OUT', { actor: { role: 'staff', id: `gate:${e.id}` }, ctx: { checkoutEnabled: true } });
      return { status: 'ok', message: 'تم تسجيل الخروج', name: g.name };
    });
    await log(e, out.status === 'ok' ? 'out' : 'duplicate', g, 0, 'checkout', ip); return out;
  }

  // The event owner admits a guest without the QR code (lost phone...). Always with a reason, always in the log.
  async function manualAdmit(actor, giId, { reason, count }, ip) {
    reason = String(reason || '').trim(); if (!reason) fail('REASON_REQUIRED', 'اكتب سبب الإدخال اليدوي');
    const row = await db.one('SELECT g.*, gi.id gi_id FROM guest_invitations gi JOIN guests g ON g.id=gi.guest_id JOIN invitations i ON i.id=gi.invitation_id JOIN events ev ON ev.id=i.event_id WHERE gi.id=? AND ev.user_id=?', giId, actor.id);
    if (!row) fail('NOT_FOUND', 'غير موجود', 404);
    const e = await db.one('SELECT * FROM events WHERE id=?', row.event_id);
    const st = (await engine.currentIn(db, 'attendance', agg(giId))).state;
    if (st === 'NO_SHOW' || st === 'CHECKED_OUT') fail('NOT_ALLOWED', 'هذه الحالة تحتاج إلى مشرف البوابة أو الإدارة', 409);
    return admit(e, row, count, { by: { role: 'customer', id: actor.id }, manualReason: reason, ip });
  }

  // After the cutoff, guests who never arrived (and did not decline) become no-shows.
  async function maintain() {
    let marked = 0;
    for (const r of await db.q(`SELECT gi.id, e.user_id tenant FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id JOIN events e ON e.id=i.event_id
        WHERE gi.attendance_status='NOT_CHECKED_IN' AND gi.rsvp_status<>'DECLINED' AND e.attendance_cutoff IS NOT NULL AND e.attendance_cutoff < now() LIMIT 100`)) {
      await db.tx(async h => {
        const st = (await engine.currentIn(h, 'attendance', agg(r.id))).state; if (st !== 'NOT_CHECKED_IN') return;
        if (await move(h, { user_id: r.tenant }, { id: r.id }, 'NO_SHOW', { actor: { role: 'system' }, ctx: { cutoffPassed: true } })) marked++;
      });
    }
    return { marked };
  }
  core.onTick(maintain);

  return { scan, checkout, manualAdmit, admit, maintain };
};
