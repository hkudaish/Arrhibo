'use strict';
// Periodic work for the order lifecycle, run from the shared worker tick (idempotent: every sweep re-reads the database):
//   SLA sweeps (deadline warnings, overdue, escalation levels) for cases, items and manual tasks, customer reminders and abandoned-cart
//   recovery, invitation synchronisation (delivery results, auto-acceptance after the event), satisfaction auto-close,
//   and delivery of queued SMS / WhatsApp / email notifications through the provider adapters.
const S = require('./stages');

module.exports = function createMaintain({ db, svc, core, providers, wa, baseUrl }) {
  const { WorkflowError } = core, SYS = svc.SYS;
  const guard = async (label, fn) => { try { return await fn(); } catch (e) { if (!(e instanceof WorkflowError)) console.error(`[orders:${label}]`, e.message); return null; } };

  // ---------------------------------------------------------------- SLA: warn, mark overdue, escalate up the chain
  const LEVELS = ['', 'تنبيه تأخر', 'تصعيد للمشرف', 'تصعيد لمدير العمليات'];
  async function escalateCase(h, c, level) {
    const d = S.ORDER[c.stage] || {}, reason = 'تجاوز مهلة المرحلة (SLA)';
    await h.run('UPDATE cases SET escalation_level=?, delay_reason=COALESCE(delay_reason,?), owner=CASE WHEN ?>=3 THEN ? WHEN ?>=2 THEN ? ELSE owner END WHERE id=?', level, reason, level, 'team:operations-manager', level, 'team:supervisor', c.id);
    await svc.log(h, c.id, SYS, 'escalate', `${LEVELS[level]}: «${d.label || c.stage}» تجاوزت مهلتها${c.next_action ? ' — الإجراء المطلوب: ' + c.next_action : ''}`, { level, stage: c.stage });
    await svc.notify(h, c, level === 1 ? 'overdue' : 'escalated', { stage: d.label || c.stage });
    if (level >= 2) await svc.task(h, c, { title: `${LEVELS[level]}: ${c.ref} متأخر في «${d.label || c.stage}»`, owner: level >= 3 ? 'team:operations-manager' : 'team:supervisor', due: svc.hoursFromNow(8), stage: null, by: 'system' });
  }
  async function escalateItem(h, it, level) {
    const c = await h.one('SELECT * FROM cases WHERE id=?', it.case_id), d = S.ITEM[it.stage] || {};
    await h.run('UPDATE case_items SET escalation_level=?, delay_reason=COALESCE(delay_reason,?) WHERE id=?', level, 'تجاوز مهلة المرحلة (SLA)', it.id);
    await h.run('UPDATE cases SET escalation_level=GREATEST(escalation_level,?) WHERE id=?', level, c.id);
    await svc.log(h, c.id, SYS, 'escalate', `${LEVELS[level]}: «${it.title}» — «${d.label || it.stage}» تجاوزت مهلتها`, { level, itemId: it.id }, { itemId: it.id });
    await svc.notify(h, c, level === 1 ? 'overdue' : 'escalated', { stage: `${it.title} — ${d.label || it.stage}`, providerId: it.provider_id });
    if (level >= 2) await svc.task(h, c, { itemId: it.id, title: `${LEVELS[level]}: «${it.title}» متأخر`, owner: level >= 3 ? 'team:operations-manager' : 'team:supervisor', due: svc.hoursFromNow(8), stage: null, by: 'system' });
  }
  const levelFor = (dueAt, slaHours) => { const over = (Date.now() - new Date(dueAt).getTime()) / 3600e3, sla = Math.max(slaHours || 24, 4); return over >= 3 * sla ? 3 : over >= sla ? 2 : 1; };

  async function sla() {
    let warned = 0, over = 0;
    // deadline approaching (within 2h), once per stage entry
    for (const c of await db.q("SELECT * FROM cases WHERE status='open' AND on_hold=false AND sla_due_at BETWEEN now() AND now() + interval '2 hours' AND COALESCE(meta->>'dl','') <> stage_entered_at::text LIMIT 100"))
      await guard('deadline', () => db.tx(async h => { await h.run("UPDATE cases SET meta=meta || jsonb_build_object('dl', stage_entered_at::text) WHERE id=?", c.id); await svc.notify(h, c, 'deadline', { stage: (S.ORDER[c.stage] || {}).label || c.stage }); warned++; }));
    for (const c of await db.q("SELECT * FROM cases WHERE status='open' AND on_hold=false AND sla_due_at < now() AND escalation_level < 3 ORDER BY sla_due_at LIMIT 100")) {
      const lv = levelFor(c.sla_due_at, (S.ORDER[c.stage] || {}).sla); if (lv > c.escalation_level) await guard('escalate', () => db.tx(h => escalateCase(h, c, lv))), over++;
    }
    for (const it of await db.q(`SELECT i.* FROM case_items i JOIN cases c ON c.id=i.case_id WHERE c.status='open' AND c.on_hold=false AND i.sla_due_at < now() AND i.escalation_level < 3 AND i.stage NOT IN ('ACCEPTED','CANCELLED') ORDER BY i.sla_due_at LIMIT 100`)) {
      const lv = levelFor(it.sla_due_at, (S.ITEM[it.stage] || {}).sla); if (lv > it.escalation_level) await guard('escalate-item', () => db.tx(h => escalateItem(h, it, lv))), over++;
    }
    // manual tasks (stage tasks follow their stage's SLA, so they are not escalated twice)
    for (const t of await db.q("SELECT t.* FROM case_tasks t JOIN cases c ON c.id=t.case_id WHERE t.status='open' AND t.created_by<>'system' AND t.due_at < now() AND t.escalation_level < 2 AND c.on_hold=false LIMIT 100"))
      await guard('task', () => db.tx(async h => {
        const c = await h.one('SELECT * FROM cases WHERE id=?', t.case_id);
        await h.run('UPDATE case_tasks SET escalation_level=escalation_level+1, escalated_at=now() WHERE id=?', t.id);
        await svc.log(h, c.id, SYS, 'escalate', `مهمة متأخرة: ${t.title}`, { taskId: t.id });
        await svc.notify(h, c, t.escalation_level ? 'escalated' : 'overdue', { stage: t.title }); over++;
      }));
    return { warned, over };
  }

  // ---------------------------------------------------------------- reminders for the customer + abandoned carts
  const CADENCE = {   // hours of silence before the next reminder (gap since the previous activity or reminder)
    INITIATED: { gaps: S.ABANDON_AT, kind: 'abandoned', cart: true }, REQUIREMENTS: { gaps: S.ABANDON_AT, kind: 'abandoned', cart: true },
    QUOTED: { gaps: [48, 72], kind: 'quote_ready' }, PAYMENT_PENDING: { gaps: [24, 48], kind: 'payment_pending' }, PAYMENT_FAILED: { gaps: [12, 36], kind: 'payment_failed' }, SATISFACTION: { gaps: [48], kind: 'satisfaction' },
  };
  async function reminders() {
    let sent = 0, cancelled = 0;
    const rows = await db.q(`SELECT * FROM cases WHERE status='open' AND on_hold=false AND stage = ANY(?) AND (customer_phone IS NOT NULL OR user_id IS NOT NULL) ORDER BY last_activity LIMIT 200`, Object.keys(CADENCE));
    for (const c of rows) {
      const cfg = CADENCE[c.stage], isCart = !!c.cart_token && !c.booking_id;
      if (cfg.cart && !isCart) continue;
      if (c.reminders_sent < cfg.gaps.length && new Date(c.last_activity).getTime() < Date.now() - cfg.gaps[c.reminders_sent] * 3600e3)
        await guard('remind', () => db.tx(async h => { await h.run('UPDATE cases SET reminders_sent=reminders_sent+1 WHERE id=?', c.id); await svc.notify(h, c, cfg.kind, {}, { only: ['customer'] }); sent++; }));
      else if (c.reminders_sent >= cfg.gaps.length) {
        const idleH = (Date.now() - new Date(c.last_activity).getTime()) / 3600e3;
        if (cfg.cart && idleH > S.ABANDON_CANCEL_HOURS) await guard('abandon', () => db.tx(h => svc.cancel(h, c.id, SYS, 'سلة مهجورة لم تكتمل بعد التذكيرات')).then(() => cancelled++));
        // an unpaid service booking is released after the timeout; an invitation order keeps waiting (the customer owns the event data)
        if (c.stage === 'PAYMENT_PENDING' && c.kind !== 'invitation' && c.paid === 0 && idleH > svc.cfg.PAY_TIMEOUT_DAYS * 24) await guard('paytimeout', () => db.tx(h => svc.cancel(h, c.id, SYS, 'انتهت مهلة الدفع')).then(() => cancelled++));
      }
    }
    return { sent, cancelled };
  }

  // ---------------------------------------------------------------- invitation synchronisation + satisfaction auto-close
  async function invitations() {
    let n = 0;
    for (const c of await db.q("SELECT id,event_id FROM cases WHERE kind='invitation' AND status='open' AND stage IN ('ORDER_CONFIRMED','IN_FULFILMENT') AND event_id IS NOT NULL ORDER BY last_activity LIMIT 60"))
      await guard('sync', () => db.tx(h => svc.syncInvitation(h, c.event_id))), n++;
    for (const c of await db.q("SELECT id FROM cases WHERE status='open' AND stage='SATISFACTION' LIMIT 60")) await guard('close', () => db.tx(h => svc.tryClose(h, c.id)));
    return { synced: n };
  }

  // ---------------------------------------------------------------- queued notifications -> provider adapters
  const intl = p => { p = String(p || '').replace(/\D/g, ''); return p.startsWith('00') ? p.slice(2) : p.startsWith('0') ? '966' + p.slice(1) : p; };
  async function addresses(n) {
    if (n.audience === 'customer') { const c = await db.one('SELECT customer_phone FROM cases WHERE id=?', n.case_id); return c && c.customer_phone ? [intl(c.customer_phone)] : []; }
    if (n.audience === 'admin') return (await db.q("SELECT phone FROM admins WHERE is_active=1 AND COALESCE(role,'admin')='admin' LIMIT 5")).map(a => intl(a.phone));
    if (n.audience.startsWith('supplier:')) { const p = await db.one('SELECT phone FROM providers WHERE id=?', Number(n.audience.slice(9))); return p && p.phone ? [intl(p.phone)] : []; }
    return [];
  }
  async function deliver() {
    let sent = 0, skipped = 0, failed = 0;
    const rows = await db.q("SELECT * FROM case_notifications WHERE status='queued' AND channel<>'inapp' ORDER BY id LIMIT 40");
    for (const n of rows) {
      const done = (status, error) => db.run("UPDATE case_notifications SET status=?, error=?, attempts=attempts+1, sent_at=CASE WHEN ?='sent' THEN now() END WHERE id=?", status, error || null, status, n.id);
      try {
        const to = await addresses(n);
        if (!to.length) { await done('skipped', 'لا يوجد رقم للمستلم'); skipped++; continue; }
        if (n.channel === 'sms') {
          const p = providers.byChannel.sms;
          if (!(await p.configured())) { await done('skipped', 'قناة الرسائل النصية غير مفعّلة'); skipped++; continue; }
          for (const a of to) await p.send({ to: a, text: n.text, ref: 'cn' + n.id }, { baseUrl: baseUrl() });
        } else if (n.channel === 'whatsapp') {
          await wa.load();
          if (!wa.caseReady()) { await done('skipped', 'قالب واتساب لتحديثات الطلبات غير مضبوط'); skipped++; continue; }
          for (const a of to) await wa.sendCase(a, n.text);
        } else { await done('skipped', 'لا يوجد عنوان بريد للمستلم'); skipped++; continue; }
        await done('sent'); sent++;
      } catch (e) {
        const msg = String((e && e.message) || e).slice(0, 300);
        if (n.attempts + 1 >= 3) { await done('failed', msg); failed++; } else await db.run("UPDATE case_notifications SET attempts=attempts+1, error=? WHERE id=?", msg, n.id);
      }
    }
    return { sent, skipped, failed };
  }

  // ---------------------------------------------------------------- disputes: a missed deadline becomes a task for the right person, once
  async function disputes() {
    let esc = 0;
    const OPEN = "d.status IN ('open','awaiting_vendor','under_review')";
    const raise = async (d, level, title, owner, extra = {}) => db.tx(async h => {
      const c = await h.one('SELECT * FROM cases WHERE id=?', d.case_id);
      await svc.task(h, c, { title, owner, due: new Date(Date.now() + 2 * 3600e3), by: 'system' });
      await h.run('INSERT INTO dispute_events(dispute_id,actor,side,kind,text,visible_customer,visible_vendor) VALUES(?,?,?,?,?,false,false)', d.id, 'system', 'system', 'status', title);
      await svc.log(h, d.case_id, SYS, 'escalate', title, { disputeId: d.id });
      if (extra.vendor) await h.run('UPDATE disputes SET vendor_escalated=true WHERE id=?', d.id); else await h.run('UPDATE disputes SET escalation_level=? WHERE id=?', level, d.id);
      esc++;
    });
    for (const d of await db.q(`SELECT d.* FROM disputes d WHERE ${OPEN} AND d.first_response_at IS NULL AND now() > d.first_response_due_at AND d.escalation_level < 1 LIMIT 100`)) await guard('dispute-first', () => raise(d, 1, `النزاع #${d.id}: تجاوز مهلة الرد الأول`, 'team:supervisor'));
    for (const d of await db.q(`SELECT d.* FROM disputes d WHERE ${OPEN} AND now() > d.resolve_due_at AND d.escalation_level < 2 LIMIT 100`)) await guard('dispute-resolve', () => raise(d, 2, `النزاع #${d.id}: تجاوز مهلة الحل`, 'team:operations-manager'));
    for (const d of await db.q(`SELECT d.* FROM disputes d WHERE ${OPEN} AND d.status='awaiting_vendor' AND d.vendor_responded_at IS NULL AND now() > d.vendor_due_at AND NOT d.vendor_escalated LIMIT 100`)) await guard('dispute-vendor', () => raise(d, 0, `النزاع #${d.id}: لم يرد المورد خلال المهلة`, 'team:ops', { vendor: true }));
    return { escalated: esc };
  }
  async function maintain() {
    const out = {};
    for (const [k, fn] of [['sla', sla], ['reminders', reminders], ['invitations', invitations], ['notifications', deliver], ['disputes', disputes]]) out[k] = await guard(k, fn);
    return { orders: out };
  }
  return { maintain, sla, reminders, invitations, deliver, disputes };
};
