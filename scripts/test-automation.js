'use strict';
// Phase 6 checks: reminders, notifications, customer/admin dashboards, analytics, monitoring, and a security pass over every
// endpoint added in Phases 3-6. Real app in-process on a throw-away local Postgres.   node scripts/test-automation.js
process.env.ADMIN_PHONES = '0500000061'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1'; process.env.DISPATCH_BACKOFF_SEC = '0'; process.env.WORKER_SECRET = 'test-secret-61';
process.env.REMINDER_MIN_HOURS = '24';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 14).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-auto-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server'), core = app.locals.core, dispatch = app.locals.dispatch, SB = dispatch.providers.byChannel;
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  await db.run("INSERT INTO settings(key,value) VALUES('freeEnabled','1') ON CONFLICT(key) DO UPDATE SET value='1'");   // these scenarios use the free plan (off by default in production)
  const jars = {}; const call = async (who, method, url, body, headers = {}) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; '), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const signIn = async (who, phone, purpose, extra = {}) => { const r = await call(who, 'POST', '/api/otp/request', { phone, purpose }); assert.equal(r.s, 200, JSON.stringify(r.j)); const v = await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.j.devCode, terms: true, ...extra }); assert.equal(v.s, 200, JSON.stringify(v.j)); };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j)); return r.j; };
  const tick = async (n = 8) => { for (let i = 0; i < n; i++) await core.tick({ budgetMs: 3000 }); };

  await signIn('admin', '0500000061', 'admin'); ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000061', name: 'مصمم', role: 'designer' })); await signIn('des', '0522000061', 'admin');
  let nc = 0;
  async function scenario(guests, o = {}) {
    const who = 'c' + (++nc), phone = '05760000' + String(nc).padStart(2, '0'); await signIn(who, phone, 'host', { name: 'عميل ' + nc });
    const ev = ok(await call(who, 'POST', '/api/events', { title: 'مناسبة ' + nc, host_names: 'أحمد', date: '2027-05-01', venue: 'قاعة', map_url: 'https://maps.example/x', message: 'حياكم', plan: 'free', invites: 50, max_companions: 3 })).id;
    const L = `/api/events/${ev}/guest-list`, out = { who, ev, L };
    const tpl = (await call(who, 'GET', '/api/invitation-templates')).j[0].id, inv = ok(await call(who, 'POST', `/api/events/${ev}/invitations`, { templateId: tpl })), v = inv.versionId;
    ok(await call(who, 'POST', `/api/invitation-versions/${v}/submit`)); ok(await call('des', 'POST', `/api/invitation-versions/${v}/review`, { action: 'start' })); ok(await call('des', 'POST', `/api/invitation-versions/${v}/review`, { action: 'send' }));
    out.designHash = (await call(who, 'GET', `/api/invitation-versions/${v}`)).j.version.contentHash; out.versionId = v; ok(await call(who, 'POST', `/api/invitation-versions/${v}/decision`, { decision: 'approve', shownHash: out.designHash }));
    for (const [name, tail] of guests) ok(await call(who, 'POST', `${L}/guests`, { name, phone: `057${nc}0000${tail}`, companions: 1 }));
    out.listHash = ok(await call(who, 'GET', L)).approval.currentHash; ok(await call(who, 'POST', `${L}/approve`, { listHash: out.listHash }));
    if (o.send !== false) { out.auth = ok(await call(who, 'POST', `/api/events/${ev}/distribution/authorize`, { channels: o.channels || ['whatsapp'], mode: 'now', listHash: out.listHash, designHash: out.designHash })); await tick(); }
    out.g = Object.fromEntries((await db.q('SELECT g.id, g.name, g.token, gi.id gi FROM guests g LEFT JOIN guest_invitations gi ON gi.guest_id=g.id WHERE g.event_id=? ORDER BY g.id', ev)).map(r => [r.name, r]));
    return out;
  }
  const pass = (tok, rsvp, extra = {}) => call('x', 'POST', `/api/pass/${tok}/rsvp`, { rsvp, ...extra });
  const remDeliveries = ev => db.q("SELECT d.*, gi.guest_name name FROM guest_deliveries d JOIN guest_invitations gi ON gi.id=d.guest_invitation_id JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id=? AND d.kind='reminder' ORDER BY d.id", ev);

  console.log('reminders');
  await t('a reminder goes only to guests who were reached and have not answered, under the same authorization', async () => {
    const s = await scenario([['ردّ', '01'], ['صامت', '02'], ['معتذر', '03'], ['فاشل', '99']]); await tick();
    ok(await pass(s.g['ردّ'].token, 'yes')); ok(await pass(s.g['معتذر'].token, 'no'));
    const pv = ok(await call(s.who, 'GET', `/api/events/${s.ev}/reminders`)); assert.equal(pv.authorized, true); assert.equal(pv.eligible, 1);   // the failed guest was never reached
    const r = ok(await call(s.who, 'POST', `/api/events/${s.ev}/reminders`)); assert.equal(r.recipients, 1); await tick();
    const rd = await remDeliveries(s.ev); assert.equal(rd.length, 1); assert.equal(rd[0].name, 'صامت'); assert.equal(rd[0].delivery_status, 'SENT'); assert.equal(rd[0].authorization_id, s.auth.authorizationId); assert.equal(rd[0].kind, 'reminder');
    assert.ok(SB.whatsapp.sent.some(m => /تذكير/.test(m.text) && m.link.includes(s.g['صامت'].token)));
    assert.equal((await db.one('SELECT kind FROM distribution_batches WHERE id=?', r.batchId)).kind, 'reminder');
  });
  await t('not twice in a row (minimum interval) and never beyond the maximum; nothing to send is a clear answer', async () => {
    const s = await scenario([['أ', '01']]); ok(await call(s.who, 'POST', `/api/events/${s.ev}/reminders`)); await tick();
    const again = await call(s.who, 'POST', `/api/events/${s.ev}/reminders`); assert.equal(again.s, 422); assert.equal(again.j.code, 'NOTHING_TO_SEND');
    const dbl = await Promise.all([call(s.who, 'POST', `/api/events/${s.ev}/reminders`), call(s.who, 'POST', `/api/events/${s.ev}/reminders`)]); assert.ok(dbl.every(r => r.s === 422));
    for (let i = 0; i < 2; i++) { await db.run("UPDATE guest_deliveries SET created_at=now() - interval '2 days' WHERE kind='reminder' AND guest_invitation_id=?", s.g['أ'].gi); ok(await call(s.who, 'POST', `/api/events/${s.ev}/reminders`)); await tick(); }
    await db.run("UPDATE guest_deliveries SET created_at=now() - interval '2 days' WHERE kind='reminder' AND guest_invitation_id=?", s.g['أ'].gi); assert.equal((await call(s.who, 'POST', `/api/events/${s.ev}/reminders`)).s, 422);   // 3 sent = the maximum
    assert.equal((await remDeliveries(s.ev)).length, 3);
  });
  await t('a reminder is blocked without a valid authorization, after the deadline, and for other customers', async () => {
    const s = await scenario([['أ', '01']]); await signIn('rm-other', '0576000999', 'host', { name: 'غريب' });
    assert.equal((await call('rm-other', 'POST', `/api/events/${s.ev}/reminders`)).s, 404); assert.equal((await call('rm-other', 'GET', `/api/events/${s.ev}/reminders`)).s, 404); assert.equal((await call('x', 'POST', `/api/events/${s.ev}/reminders`)).s, 401);
    await db.run("UPDATE events SET rsvp_deadline=now() - interval '1 hour' WHERE id=?", s.ev); const late = await call(s.who, 'POST', `/api/events/${s.ev}/reminders`); assert.equal(late.s, 409); assert.equal(late.j.code, 'DEADLINE_PASSED');
    await db.run('UPDATE events SET rsvp_deadline=NULL WHERE id=?', s.ev);
    ok(await call(s.who, 'POST', `/api/distribution/${s.auth.authorizationId}/revoke`, { reason: 'اختبار' })); await tick();
    const rv = await call(s.who, 'POST', `/api/events/${s.ev}/reminders`); assert.equal(rv.s, 409); assert.equal(rv.j.code, 'NO_AUTHORIZATION'); assert.equal((await remDeliveries(s.ev)).length, 0);
    const s2 = await scenario([['ب', '01']], { send: false }); assert.equal((await call(s2.who, 'POST', `/api/events/${s2.ev}/reminders`)).j.code, 'NO_AUTHORIZATION');
  });
  await t('blocked while viewing as the customer; manual-channel guests are never reminded', async () => {
    const s = await scenario([['أ', '01']]); await signIn('adm2', '0500000061', 'admin'); const o = (await db.one('SELECT id FROM orders WHERE event_id=?', s.ev)).id; ok(await call('adm2', 'POST', `/api/admin/orders/${o}/login-as`));
    assert.equal((await call('adm2', 'POST', `/api/events/${s.ev}/reminders`)).s, 403);
    const m = await scenario([['يدوي', '01']], { channels: ['manual'] }); assert.equal(ok(await call(m.who, 'GET', `/api/events/${m.ev}/reminders`)).eligible, 0);
  });
  await t('the automatic reminder fires once, N hours before the deadline, and its rules are validated', async () => {
    const s = await scenario([['أ', '01'], ['ب', '02']]); assert.equal((await call(s.who, 'PUT', `/api/events/${s.ev}/rsvp-settings`, { rsvpReminderHours: 9999 })).s, 400);
    const soon = new Date(Date.now() + 5 * 3600e3).toISOString(); const st = ok(await call(s.who, 'PUT', `/api/events/${s.ev}/rsvp-settings`, { rsvpDeadline: soon, rsvpReminderHours: 6 })); assert.equal(st.rsvp_reminder_hours, 6);
    await tick(); await tick(); const rd = await remDeliveries(s.ev); assert.equal(rd.length, 2); assert.ok(rd.every(r => r.delivery_status === 'SENT'));
    await db.run("UPDATE guest_deliveries SET created_at=now() - interval '2 days' WHERE kind='reminder'"); await tick(); assert.equal((await remDeliveries(s.ev)).length, 2);   // fired once only
    assert.equal((await db.q("SELECT 1 FROM domain_events WHERE type='ReminderBatchCreated' AND tenant_id=(SELECT user_id FROM events WHERE id=?)", s.ev)).length, 1);
    assert.ok((await call(s.who, 'GET', '/api/me/notifications')).j.some(n => n.kind === 'reminder_auto'));
    const far = await scenario([['ج', '01']]); ok(await call(far.who, 'PUT', `/api/events/${far.ev}/rsvp-settings`, { rsvpDeadline: new Date(Date.now() + 100 * 3600e3).toISOString(), rsvpReminderHours: 6 })); await tick(); assert.equal((await remDeliveries(far.ev)).length, 0);
  });

  console.log('notifications');
  await t('a delivery that finally fails notifies the owner once per authorization (the count updates, no flood)', async () => {
    const s = await scenario([['سليم', '01'], ['س1', '99'], ['س2', '199']]); await tick(); const n = (await call(s.who, 'GET', '/api/me/notifications')).j.filter(x => x.kind === 'delivery_failed');
    assert.equal(n.length, 1); assert.match(n[0].text, /2/); assert.equal(n[0].read_at, null);
    ok(await call(s.who, 'POST', '/api/me/notifications/read')); assert.equal((await call(s.who, 'GET', '/api/me/notifications')).j.filter(x => x.kind === 'delivery_failed' && !x.read_at).length, 0);
  });

  console.log('dashboards');
  await t('customer dashboard: every event in one call, numbers match the data, attention items are real', async () => {
    const s = await scenario([['أ', '01'], ['ب', '02'], ['ج', '03'], ['د', '99']]); await tick();
    ok(await pass(s.g['أ'].token, 'yes', { companions: 1 })); ok(await pass(s.g['ب'].token, 'no'));
    const d = ok(await call(s.who, 'GET', '/api/me/dashboard')), e = d.events.find(x => x.id === s.ev);
    assert.equal(e.guests, 4); assert.equal(e.invited, 4); assert.equal(e.sent, 3); assert.equal(e.accepted, 1); assert.equal(e.declined, 1); assert.equal(e.noReply, 2); assert.equal(e.peopleConfirmed, 2); assert.equal(e.unreached, 1);
    assert.ok(d.attention.some(a => a.kind === 'unreached' && a.eventId === s.ev)); assert.ok(d.unread >= 1);
    const t2 = await scenario([['x', '01']], { send: false }); await db.run("UPDATE machine_states SET state='AWAITING_CUSTOMER_APPROVAL' WHERE machine='approval' AND aggregate_id=?", String(t2.versionId));
    assert.ok(ok(await call(t2.who, 'GET', '/api/me/dashboard')).attention.some(a => a.kind === 'approval'));
    const other = ok(await call('rm-other', 'GET', '/api/me/dashboard')); assert.ok(!other.events.some(x => x.id === s.ev)); assert.equal((await call('x', 'GET', '/api/me/dashboard')).s, 401);
  });
  await t('event analytics: daily series, channel breakdown, response speed, reminder effect — owner only', async () => {
    const s = await scenario([['أ', '01'], ['ب', '02']]); await tick(); const w = (await db.one('SELECT provider_message_id m FROM guest_deliveries WHERE guest_invitation_id=?', s.g['أ'].gi)).m;
    await dispatch.ingest('sandbox', [{ dedupeKey: 'dd-' + w, messageId: w, status: 'delivered' }]); await tick(); ok(await pass(s.g['أ'].token, 'yes'));
    ok(await call(s.who, 'POST', `/api/events/${s.ev}/reminders`)); await tick(); ok(await pass(s.g['ب'].token, 'no'));
    const a = ok(await call(s.who, 'GET', `/api/events/${s.ev}/analytics`)); const tot = k => a.days.reduce((n, d) => n + d[k], 0);
    assert.equal(tot('sent'), 2); assert.equal(tot('delivered'), 1); assert.equal(tot('responded'), 2); const ch = a.channels.find(c => c.channel === 'whatsapp'); assert.equal(ch.total, 2); assert.equal(ch.delivered, 1); assert.equal(ch.reached, 2);
    assert.equal(a.response.answered, 2); assert.ok(a.response.medianHours >= 0); assert.equal(a.reminders.sent, 1); assert.equal(a.reminders.answered_after, 1);
    assert.equal((await call('rm-other', 'GET', `/api/events/${s.ev}/analytics`)).s, 404);
  });
  await t('admin dashboard: platform numbers, per-channel success, alerts that appear and clear', async () => {
    const d0 = ok(await call('admin', 'GET', '/api/admin/insights')); assert.ok(d0.events.total >= 1); assert.ok(d0.deliveries.SENT >= 1); assert.ok(d0.channels.find(c => c.channel === 'whatsapp').total >= 1); assert.ok(d0.approvals.CUSTOMER_APPROVED >= 1);
    const jid = await db.one("INSERT INTO jobs(queue,type,payload,status,attempts,idempotency_key) VALUES('dispatch','x','{}','dead',5,'dead-test-1') RETURNING id").catch(() => null);
    if (jid) { const d1 = ok(await call('admin', 'GET', '/api/admin/insights')); assert.ok(d1.alerts.some(a => a.code === 'DEAD_JOBS')); await db.run('DELETE FROM jobs WHERE id=?', jid.id); assert.ok(!ok(await call('admin', 'GET', '/api/admin/insights')).alerts.some(a => a.code === 'DEAD_JOBS')); }
    await db.run("UPDATE guest_deliveries SET delivery_status='QUEUED', created_at=now() - interval '1 hour' WHERE id=(SELECT min(id) FROM guest_deliveries)");
    assert.ok(ok(await call('admin', 'GET', '/api/admin/insights')).alerts.some(a => a.code === 'QUEUED_STUCK'));
  });

  console.log('monitoring and security');
  await t('health probe is public and minimal; metrics need the worker secret and carry no personal data', async () => {
    assert.deepEqual(ok(await call('x', 'GET', '/healthz')), { ok: true }); assert.equal((await call('x', 'GET', '/internal/metrics')).s, 401); assert.equal((await call('x', 'GET', '/internal/metrics', undefined, { authorization: 'Bearer wrong' })).s, 401);
    const m = await call('x', 'GET', '/internal/metrics', undefined, { authorization: 'Bearer test-secret-61' }); assert.equal(m.s, 200); assert.match(m.j, /inviteline_outbox_oldest_pending_seconds \d+/); assert.match(m.j, /inviteline_deliveries\{state="/); assert.ok(!/057\d{6}|@/.test(m.j));
  });
  await t('every endpoint added in Phases 3-6 rejects anonymous callers and cross-tenant access', async () => {
    const s = await scenario([['أ', '01']]); await tick(); const del = (await db.one('SELECT id FROM guest_deliveries WHERE authorization_id=? LIMIT 1', s.auth.authorizationId)).id;
    const routes = [['GET', `/api/events/${s.ev}/deliveries`], ['GET', `/api/deliveries/${del}/timeline`], ['GET', `/api/distribution/${s.auth.authorizationId}/manual-links`], ['POST', `/api/deliveries/${del}/shared`],
      ['GET', `/api/events/${s.ev}/responses`], ['GET', `/api/events/${s.ev}/rsvp-settings`], ['PUT', `/api/events/${s.ev}/rsvp-settings`], ['POST', `/api/guest-invitations/${s.g['أ'].gi}/rsvp`], ['POST', `/api/guest-invitations/${s.g['أ'].gi}/admit`],
      ['GET', `/api/events/${s.ev}/reminders`], ['POST', `/api/events/${s.ev}/reminders`], ['GET', `/api/events/${s.ev}/analytics`], ['GET', `/api/events/${s.ev}/distribution`], ['POST', `/api/events/${s.ev}/distribution/authorize`]];
    for (const [m, u] of routes) {
      const a = await call('x', m, u, m === 'GET' ? undefined : {}); assert.ok(a.s === 401 || a.s === 403, `${m} ${u} anonymous -> ${a.s}`);
      const b = await call('rm-other', m, u, m === 'GET' ? undefined : { rsvp: 'yes', reason: 'x', channels: ['whatsapp'] }); assert.ok(b.s === 404 || b.s === 403, `${m} ${u} other tenant -> ${b.s}`);
    }
    for (const u of ['/api/admin/insights', '/api/admin/dispatch/health', '/api/admin/ops/health', '/api/admin/distributions']) { assert.ok([401, 403].includes((await call('x', 'GET', u)).s), u); assert.ok([401, 403].includes((await call('rm-other', 'GET', u)).s), u + ' as customer'); }
  });
  await t('provider webhooks and the worker tick refuse unsigned requests; the guest pass leaks nothing about other guests', async () => {
    for (const p of ['twilio', 'resend']) assert.equal((await call('x', 'POST', `/webhooks/dispatch/${p}`, {})).s, 401);
    assert.equal((await call('x', 'POST', '/internal/worker/tick', {})).s, 401); assert.equal((await call('x', 'POST', '/internal/worker/tick', {}, { authorization: 'Bearer test-secret-61' })).s, 200);
    const s = await scenario([['أ', '01'], ['ب', '02']]); const p = ok(await call('x', 'GET', `/api/pass/${s.g['أ'].token}`)); assert.ok(!JSON.stringify(p).includes(s.g['ب'].token)); assert.equal((await call('x', 'GET', `/api/pass/${s.g['أ'].token}x`)).s, 404);
    assert.ok(s.g['أ'].token.length >= 10);
  });

  console.log('performance');
  await t('a 3000-guest event: dashboard, funnel, analytics and reminder preview answer quickly', async () => {
    const s = await scenario([['أ', '01']]); const inv = (await db.one('SELECT id FROM invitations WHERE event_id=?', s.ev)).id;
    await db.run("INSERT INTO guests(event_id,name,phone,companions,token) SELECT ?, 'ض' || g, '0599' || lpad(g::text, 6, '0'), 1, md5(random()::text || g) FROM generate_series(1,3000) g", s.ev);
    await db.run("INSERT INTO guest_invitations(invitation_id,guest_id,guest_name,rsvp_status) SELECT ?, id, name, (ARRAY['PENDING_RESPONSE','ACCEPTED','DECLINED'])[1 + id % 3] FROM guests WHERE event_id=? AND id NOT IN (SELECT guest_id FROM guest_invitations WHERE guest_id IS NOT NULL)", inv, s.ev);
    for (const u of ['/api/me/dashboard', `/api/events/${s.ev}/responses`, `/api/events/${s.ev}/analytics`, `/api/events/${s.ev}/reminders`]) { const t0 = Date.now(); ok(await call(s.who, 'GET', u)); const ms = Date.now() - t0; assert.ok(ms < 2500, `${u} took ${ms}ms`); }
    const t0 = Date.now(); ok(await call('admin', 'GET', '/api/admin/insights')); assert.ok(Date.now() - t0 < 2500);
  });

  console.log(`\n${passed} checks passed`); srv.close(); await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
