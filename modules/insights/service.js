'use strict';
// Insights (Phase 6): customer dashboard, per-event analytics, admin dashboard with alerts, notifications from domain events,
// and Prometheus-style metrics. Everything here is a READ MODEL over data other modules own; nothing is written except notifications.
module.exports = function createService({ db, core }) {
  const { events, jobs, WorkflowError } = core;
  const n = v => Number(v) || 0, num = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, n(v)]));
  const TZ = 'Asia/Riyadh';

  // ---------- notifications fed by domain events (idempotent: one consumer run per event, coalesced per authorization)
  events.subscribe('insights:undeliverable', ['DeliveryUndeliverable'], async (ev, h) => {
    const m = /^authorization:(\d+)$/.exec(ev.correlation_id || ''); if (!m || !ev.tenant_id) return;
    const ref = `auth:${m[1]}`;
    const c = (await h.one("SELECT count(DISTINCT d.guest_invitation_id) c FROM guest_deliveries d WHERE d.authorization_id=? AND d.delivery_status='UNDELIVERABLE'", Number(m[1]))).c;
    const text = `تعذّر إيصال الدعوة إلى ${c} من المدعوين — راجع حالة التسليم وأعد الإرسال بوسيلة أخرى`;
    const upd = await h.run("UPDATE notifications SET text=?, created_at=now() WHERE user_id=? AND kind='delivery_failed' AND ref=? AND read_at IS NULL", text, ev.tenant_id, ref);
    if (!upd.rowCount) await h.run("INSERT INTO notifications(user_id,kind,ref,text) VALUES(?,?,?,?)", ev.tenant_id, 'delivery_failed', ref, text);
  });
  events.subscribe('insights:reminders', ['ReminderBatchCreated'], async (ev, h) => {
    if (!ev.tenant_id || !ev.payload.auto) return;     // a manual reminder is the user's own action; only the automatic one is news
    await h.run("INSERT INTO notifications(user_id,kind,ref,text) VALUES(?,?,?,?)", ev.tenant_id, 'reminder_auto', `batch:${ev.payload.batchId}`, `أُرسل تذكير تلقائي إلى ${ev.payload.recipients} من المدعوين الذين لم يردّوا`);
  });

  // ---------- customer dashboard: all of the owner's events in a handful of queries (no per-event loop)
  async function customerDashboard(userId) {
    const evs = await db.q('SELECT id,title,date,paid,rsvp_deadline FROM events WHERE user_id=? ORDER BY id DESC', userId);
    if (!evs.length) return { events: [], attention: [], unread: 0 };
    const ids = evs.map(e => e.id);
    const agg = await db.q(`SELECT i.event_id, count(*) invited, count(*) FILTER (WHERE gi.opened_at IS NOT NULL) opened,
        count(*) FILTER (WHERE gi.rsvp_status='ACCEPTED') accepted, count(*) FILTER (WHERE gi.rsvp_status='DECLINED') declined, count(*) FILTER (WHERE gi.rsvp_status='TENTATIVE') tentative,
        count(*) FILTER (WHERE gi.rsvp_status='PENDING_RESPONSE') pending, count(*) FILTER (WHERE gi.rsvp_status='RSVP_EXPIRED') expired,
        COALESCE(sum(1 + gi.rsvp_companions) FILTER (WHERE gi.rsvp_status='ACCEPTED'), 0) people_confirmed,
        count(*) FILTER (WHERE gi.attendance_status IN ('CHECKED_IN','CHECKED_OUT')) attended, count(*) FILTER (WHERE gi.attendance_status='NO_SHOW') no_show,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM guest_deliveries d WHERE d.guest_invitation_id=gi.id AND d.kind='invitation' AND d.delivery_status IN ('SENT','DELIVERED'))) sent,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM guest_deliveries d WHERE d.guest_invitation_id=gi.id AND d.kind='invitation' AND d.delivery_status='DELIVERED')) delivered,
        count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM guest_deliveries d WHERE d.guest_invitation_id=gi.id AND d.delivery_status IN ('SENT','DELIVERED','QUEUED','SENDING','RETRYING','SCHEDULED','READY','NOT_PREPARED'))
                           AND EXISTS (SELECT 1 FROM guest_deliveries d WHERE d.guest_invitation_id=gi.id AND d.delivery_status IN ('UNDELIVERABLE','FAILED'))) unreached
      FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id = ANY(?::int[]) GROUP BY i.event_id`, ids);
    const by = Object.fromEntries(agg.map(r => [r.event_id, num(r)]));
    const gcount = Object.fromEntries((await db.q('SELECT event_id, count(*) c, COALESCE(sum(1+companions),0) people FROM guests WHERE event_id = ANY(?::int[]) GROUP BY event_id', ids)).map(r => [r.event_id, num(r)]));
    const waiting = await db.q(`SELECT DISTINCT i.event_id FROM machine_states ms JOIN invitation_versions v ON v.id::text=ms.aggregate_id JOIN invitations i ON i.id=v.invitation_id
      WHERE ms.machine='approval' AND ms.state='AWAITING_CUSTOMER_APPROVAL' AND i.event_id = ANY(?::int[])`, ids);
    const waitSet = new Set(waiting.map(r => r.event_id)), attention = [];
    const out = evs.map(e => {
      const m = by[e.id] || {}, g = gcount[e.id] || { c: 0, people: 0 };
      const row = { id: e.id, title: e.title, date: e.date, paid: e.paid, deadline: e.rsvp_deadline, guests: g.c, people: g.people, invited: m.invited || 0, sent: m.sent || 0, delivered: m.delivered || 0, opened: m.opened || 0,
        accepted: m.accepted || 0, declined: m.declined || 0, tentative: m.tentative || 0, noReply: (m.pending || 0) + (m.expired || 0), pending: m.pending || 0, peopleConfirmed: m.people_confirmed || 0, attended: m.attended || 0, noShow: m.no_show || 0, unreached: m.unreached || 0, awaitingApproval: waitSet.has(e.id) };
      if (row.awaitingApproval) attention.push({ kind: 'approval', eventId: e.id, text: `تصميم دعوة «${e.title}» ينتظر اعتمادك` });
      if (row.unreached) attention.push({ kind: 'unreached', eventId: e.id, text: `${row.unreached} مدعو لم تصلهم الدعوة في «${e.title}»` });
      if (row.invited && row.pending && e.rsvp_deadline && new Date(e.rsvp_deadline).getTime() > Date.now() && new Date(e.rsvp_deadline).getTime() - Date.now() < 3 * 864e5) attention.push({ kind: 'deadline', eventId: e.id, text: `ينتهي الرد على «${e.title}» قريباً وما زال ${row.pending} بلا رد` });
      return row;
    });
    return { events: out, attention, unread: n((await db.one('SELECT count(*) c FROM notifications WHERE user_id=? AND read_at IS NULL', userId)).c) };
  }

  // ---------- per-event analytics (owner only): daily series, channels, response speed
  async function eventAnalytics(actor, eventId) {
    const ev = await db.one('SELECT id,title FROM events WHERE id=? AND user_id=?', eventId, actor.id); if (!ev) throw new WorkflowError('NOT_FOUND', 'غير موجود', 404);
    const base = 'FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id=?';
    const day = col => `to_char((${col}) AT TIME ZONE '${TZ}', 'YYYY-MM-DD')`;
    const series = {};
    const add = (k, rows) => rows.forEach(r => { (series[r.d] = series[r.d] || { date: r.d, sent: 0, delivered: 0, opened: 0, responded: 0, checkedIn: 0 })[k] = n(r.c); });
    add('sent', await db.q(`SELECT ${day('d.sent_at')} d, count(*) c FROM guest_deliveries d JOIN guest_invitations gi ON gi.id=d.guest_invitation_id JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id=? AND d.sent_at IS NOT NULL AND d.kind='invitation' GROUP BY 1`, eventId));
    add('delivered', await db.q(`SELECT ${day('d.delivered_at')} d, count(*) c FROM guest_deliveries d JOIN guest_invitations gi ON gi.id=d.guest_invitation_id JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id=? AND d.delivered_at IS NOT NULL AND d.kind='invitation' GROUP BY 1`, eventId));
    add('opened', await db.q(`SELECT ${day('gi.opened_at')} d, count(*) c ${base} AND gi.opened_at IS NOT NULL GROUP BY 1`, eventId));
    add('responded', await db.q(`SELECT ${day('gi.responded_at')} d, count(*) c ${base} AND gi.responded_at IS NOT NULL GROUP BY 1`, eventId));
    add('checkedIn', await db.q(`SELECT ${day('gi.checked_in_at')} d, count(*) c ${base} AND gi.checked_in_at IS NOT NULL GROUP BY 1`, eventId));
    const chRows = await db.q(`SELECT d.channel, count(*) total, count(*) FILTER (WHERE d.delivery_status IN ('SENT','DELIVERED')) reached, count(*) FILTER (WHERE d.delivery_status='DELIVERED') delivered,
        count(*) FILTER (WHERE d.delivery_status IN ('UNDELIVERABLE','FAILED')) failed, count(*) FILTER (WHERE d.read_at IS NOT NULL) read
      FROM guest_deliveries d JOIN guest_invitations gi ON gi.id=d.guest_invitation_id JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id=? AND d.kind='invitation' AND NOT d.held GROUP BY d.channel ORDER BY d.channel`, eventId);
    const speed = await db.one(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM gi.responded_at - s.sent_at)/3600) median_hours, count(*) n
      FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id JOIN LATERAL (SELECT min(d.sent_at) sent_at FROM guest_deliveries d WHERE d.guest_invitation_id=gi.id AND d.kind='invitation') s ON s.sent_at IS NOT NULL
      WHERE i.event_id=? AND gi.responded_at IS NOT NULL AND gi.responded_at >= s.sent_at`, eventId);
    const rem = await db.one(`SELECT count(*) sent, count(DISTINCT d.guest_invitation_id) guests, count(DISTINCT d.guest_invitation_id) FILTER (WHERE gi.rsvp_status IN ('ACCEPTED','DECLINED','TENTATIVE') AND gi.responded_at > d.created_at) answered_after
      FROM guest_deliveries d JOIN guest_invitations gi ON gi.id=d.guest_invitation_id JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id=? AND d.kind='reminder' AND d.delivery_status IN ('SENT','DELIVERED')`, eventId);
    return { event: ev, days: Object.values(series).sort((a, b) => a.date < b.date ? -1 : 1), channels: chRows.map(r => ({ ...num(r), channel: r.channel })), response: { medianHours: speed.median_hours == null ? null : Math.round(speed.median_hours * 10) / 10, answered: n(speed.n) }, reminders: num(rem) };
  }

  // ---------- admin dashboard + alerts
  async function adminDashboard() {
    const [ev, inv, auth, del, deliv7, fails, rsvp, att, outbox, jb, oldestQ, notif] = await Promise.all([
      db.one('SELECT count(*) total, count(*) FILTER (WHERE paid>0) paid FROM events'),
      db.q("SELECT state, count(*) c FROM machine_states WHERE machine='approval' GROUP BY state"),
      db.one("SELECT count(*) FILTER (WHERE status='active') active, count(*) FILTER (WHERE status='revoked') revoked FROM distribution_authorizations"),
      db.q("SELECT delivery_status s, count(*) c FROM guest_deliveries GROUP BY delivery_status"),
      db.q("SELECT channel, count(*) total, count(*) FILTER (WHERE delivery_status IN ('SENT','DELIVERED')) reached, count(*) FILTER (WHERE delivery_status='DELIVERED') delivered, count(*) FILTER (WHERE delivery_status IN ('UNDELIVERABLE','FAILED')) failed FROM guest_deliveries WHERE created_at > now() - interval '7 days' AND NOT held AND delivery_status NOT IN ('CANCELLED','READY','NOT_PREPARED') GROUP BY channel ORDER BY channel"),
      db.q("SELECT left(last_error, 80) error, count(*) c FROM guest_deliveries WHERE last_error IS NOT NULL AND created_at > now() - interval '7 days' GROUP BY 1 ORDER BY c DESC LIMIT 5"),
      db.q("SELECT rsvp_status s, count(*) c FROM guest_invitations GROUP BY rsvp_status"),
      db.q("SELECT attendance_status s, count(*) c FROM guest_invitations GROUP BY attendance_status"),
      core.events.stats(), jobs.stats(),
      db.one("SELECT EXTRACT(EPOCH FROM now()-min(created_at))::int s FROM guest_deliveries WHERE delivery_status='QUEUED'"),
      db.one("SELECT count(*) c FROM notifications WHERE read_at IS NULL")]);
    const map = rows => Object.fromEntries(rows.map(r => [r.state || r.s, n(r.c)]));
    const channels = deliv7.map(r => ({ ...num(r), channel: r.channel, successRate: n(r.total) ? Math.round(n(r.reached) / n(r.total) * 1000) / 10 : null }));
    const totalReached = channels.reduce((a, c) => a + c.reached, 0), totalAll = channels.reduce((a, c) => a + c.total, 0), totalFailed = channels.reduce((a, c) => a + c.failed, 0);
    const alerts = [], lag = n(oldestQ.s);
    if (n(jb.dead)) alerts.push({ level: 'error', code: 'DEAD_JOBS', text: `${jb.dead} مهمة فشلت نهائياً وتحتاج مراجعة` });
    if (n(outbox.byStatus.dead)) alerts.push({ level: 'error', code: 'DEAD_EVENTS', text: `${outbox.byStatus.dead} حدث لم يُعالج` });
    if (n(outbox.oldestPendingSec) > 120) alerts.push({ level: 'warn', code: 'OUTBOX_LAG', text: `تأخر معالجة الأحداث ${outbox.oldestPendingSec} ثانية — تأكد من عمل المجدول` });
    if (n(jb.oldestDueSec) > 300) alerts.push({ level: 'warn', code: 'JOB_LAG', text: `مهام مستحقة منذ ${jb.oldestDueSec} ثانية` });
    if (lag > 900) alerts.push({ level: 'warn', code: 'QUEUED_STUCK', text: `رسائل في الانتظار منذ ${Math.round(lag / 60)} دقيقة — تحقق من إعداد المزوّد` });
    if (totalAll >= 20 && totalFailed / totalAll > 0.2) alerts.push({ level: 'warn', code: 'HIGH_FAILURE', text: `نسبة الإخفاق خلال 7 أيام ${Math.round(totalFailed / totalAll * 100)}%` });
    return { events: num(ev), approvals: map(inv), authorizations: num(auth), deliveries: map(del), channels, deliverySuccessRate7d: totalAll ? Math.round(totalReached / totalAll * 1000) / 10 : null, topErrors: fails.map(r => ({ error: r.error, count: n(r.c) })),
      rsvp: map(rsvp), attendance: map(att), outbox, jobs: jb, queuedOldestSec: lag, unreadNotifications: n(notif.c), alerts };
  }

  // ---------- Prometheus text exposition (for an uptime/metrics scraper); numbers only, no personal data
  async function metrics() {
    const d = await adminDashboard(), L = [];
    const g = (name, help, val, labels = '') => { L.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, `${name}${labels} ${val}`); };
    g('inviteline_outbox_oldest_pending_seconds', 'Age of the oldest unprocessed domain event', n(d.outbox.oldestPendingSec));
    g('inviteline_jobs_dead', 'Jobs that failed permanently', n(d.jobs.dead));
    g('inviteline_jobs_oldest_due_seconds', 'Age of the oldest due job', n(d.jobs.oldestDueSec));
    g('inviteline_deliveries_queued_oldest_seconds', 'Age of the oldest queued delivery', n(d.queuedOldestSec));
    L.push('# HELP inviteline_deliveries Deliveries by state', '# TYPE inviteline_deliveries gauge');
    for (const [s, c] of Object.entries(d.deliveries)) L.push(`inviteline_deliveries{state="${s}"} ${c}`);
    L.push('# HELP inviteline_alerts Active alerts', '# TYPE inviteline_alerts gauge', `inviteline_alerts ${d.alerts.length}`);
    return L.join('\n') + '\n';
  }

  return { customerDashboard, eventAnalytics, adminDashboard, metrics };
};
