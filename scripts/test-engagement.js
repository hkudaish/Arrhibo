'use strict';
// End-to-end checks for Phase 5 (RSVP + attendance): the real app in-process on a throw-away local Postgres, driven over HTTP.
//   node scripts/test-engagement.js
process.env.ADMIN_PHONES = '0500000051'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 14).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-engage-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server'), core = app.locals.core;
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  await db.run("INSERT INTO settings(key,value) VALUES('freeEnabled','1') ON CONFLICT(key) DO UPDATE SET value='1'");   // these scenarios use the free plan (off by default in production)
  const jars = {}; const call = async (who, method, url, body) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const signIn = async (who, phone, purpose, extra = {}) => { const r = await call(who, 'POST', '/api/otp/request', { phone, purpose }); assert.equal(r.s, 200, JSON.stringify(r.j)); const v = await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.j.devCode, terms: true, ...extra }); assert.equal(v.s, 200, JSON.stringify(v.j)); };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j)); return r.j; };
  const tick = async (n = 6) => { for (let i = 0; i < n; i++) await core.tick({ budgetMs: 3000 }); };

  await signIn('admin', '0500000051', 'admin'); ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000051', name: 'مصمم', role: 'designer' })); await signIn('des', '0522000051', 'admin');
  let nc = 0;
  // a customer whose design and list are approved and whose guests were distributed (manual channel: creates the guest invitations without any provider)
  async function scenario(guests, { distribute = true } = {}) {
    const who = 'c' + (++nc), phone = '05750000' + String(nc).padStart(2, '0'); await signIn(who, phone, 'host', { name: 'عميل ' + nc });
    const ev = ok(await call(who, 'POST', '/api/events', { title: 'مناسبة ' + nc, host_names: 'أحمد', date: '2027-05-01', venue: 'قاعة', map_url: 'https://maps.example/x', message: 'حياكم', plan: 'free', invites: 50, max_companions: 3 })).id;
    const L = `/api/events/${ev}/guest-list`, out = { who, ev, L };
    const tpl = (await call(who, 'GET', '/api/invitation-templates')).j[0].id, inv = ok(await call(who, 'POST', `/api/events/${ev}/invitations`, { templateId: tpl })), v = inv.versionId;
    ok(await call(who, 'POST', `/api/invitation-versions/${v}/submit`)); ok(await call('des', 'POST', `/api/invitation-versions/${v}/review`, { action: 'start' })); ok(await call('des', 'POST', `/api/invitation-versions/${v}/review`, { action: 'send' }));
    const designHash = (await call(who, 'GET', `/api/invitation-versions/${v}`)).j.version.contentHash; ok(await call(who, 'POST', `/api/invitation-versions/${v}/decision`, { decision: 'approve', shownHash: designHash }));
    for (const [name, tail, comp] of guests) ok(await call(who, 'POST', `${L}/guests`, { name, phone: `057${nc}0000${tail}`, companions: comp ?? 2 }));
    const listHash = ok(await call(who, 'GET', L)).approval.currentHash; ok(await call(who, 'POST', `${L}/approve`, { listHash }));
    if (distribute) { ok(await call(who, 'POST', `/api/events/${ev}/distribution/authorize`, { channels: ['manual'], mode: 'now', listHash, designHash })); await tick(); }
    const rows = await db.q('SELECT g.id, g.name, g.token, gi.id gi FROM guests g LEFT JOIN guest_invitations gi ON gi.guest_id=g.id WHERE g.event_id=? ORDER BY g.id', ev);
    out.g = Object.fromEntries(rows.map(r => [r.name, r])); out.gate = (await db.one('SELECT gate_token FROM events WHERE id=?', ev)).gate_token; return out;
  };
  const pass = (tok, rsvp, extra = {}) => call('x', 'POST', `/api/pass/${tok}/rsvp`, { rsvp, ...extra });
  const gi = id => db.one('SELECT * FROM guest_invitations WHERE id=?', id);
  const state = (m, id) => core.engine.current(m, `gi:${id}`).then(x => x.state);
  const scan = (s, name, body = {}) => call('x', 'POST', `/api/gate/${s.gate}/scan`, { code: `${BASE}/g/${s.g[name].token}`, ...body });
  const setEv = (s, sql, ...a) => db.run(`UPDATE events SET ${sql} WHERE id=?`, ...a, s.ev);

  console.log('RSVP');
  await t('guest answers through their own link; companions are clamped; answers can change; history is kept', async () => {
    const s = await scenario([['علي', '01']]), g = s.g['علي'];
    const r = ok(await pass(g.token, 'yes', { companions: 9, wish: 'مبارك' })); assert.equal(r.status, 'ACCEPTED'); assert.equal(r.companions, 2);
    assert.equal((await gi(g.gi)).rsvp_status, 'ACCEPTED'); assert.equal((await db.one('SELECT rsvp,wish FROM guests WHERE id=?', g.id)).rsvp, 'yes');
    ok(await pass(g.token, 'no')); const x = await gi(g.gi); assert.equal(x.rsvp_status, 'DECLINED'); assert.equal(x.rsvp_companions, 0); assert.equal(x.rsvp_wish, 'مبارك');
    ok(await pass(g.token, 'no', { wish: 'آسف' })); assert.equal((await gi(g.gi)).rsvp_wish, 'آسف');                      // same answer, new wish: no transition, no error
    assert.deepEqual((await core.engine.history('rsvp', `gi:${g.gi}`)).map(h => h.to_state), ['ACCEPTED', 'DECLINED']);
    const ev = await db.q("SELECT type FROM domain_events WHERE aggregate_type='guest_invitation' AND type LIKE 'GuestRSVP%' AND aggregate_id=? ORDER BY aggregate_version", `gi:${g.gi}`); assert.deepEqual(ev.map(e => e.type), ['GuestRSVPSubmitted', 'GuestRSVPChanged']);
    assert.equal((await pass(g.token, 'bogus')).s, 400); assert.equal((await pass('nope-token', 'yes')).s, 404);
  });
  await t('"maybe" only when the event enables it', async () => {
    const s = await scenario([['علي', '01']]), g = s.g['علي'];
    const r = await pass(g.token, 'maybe'); assert.equal(r.s, 409); assert.match(r.j.error, /ربما/); assert.equal((await gi(g.gi)).rsvp_status, 'PENDING_RESPONSE');
    ok(await call(s.who, 'PUT', `/api/events/${s.ev}/rsvp-settings`, { rsvpTentative: true })); assert.equal(ok(await pass(g.token, 'maybe', { companions: 1 })).status, 'TENTATIVE');
    assert.equal((await db.one('SELECT rsvp FROM guests WHERE id=?', g.id)).rsvp, 'pending');
  });
  await t('after the deadline guests cannot answer or change their wish; the tick expires only unanswered ones', async () => {
    const s = await scenario([['مؤكد', '01'], ['صامت', '02'], ['متردد', '03']]);
    ok(await pass(s.g['مؤكد'].token, 'yes')); ok(await call(s.who, 'PUT', `/api/events/${s.ev}/rsvp-settings`, { rsvpTentative: true })); ok(await pass(s.g['متردد'].token, 'maybe'));
    await setEv(s, "rsvp_deadline=now() - interval '1 hour'"); const late = await pass(s.g['مؤكد'].token, 'no'); assert.equal(late.s, 409); assert.match(late.j.error, /مهلة/);
    assert.equal((await pass(s.g['مؤكد'].token, 'yes', { wish: 'x' })).s, 409);
    await tick(2);
    assert.equal(await state('rsvp', s.g['صامت'].gi), 'RSVP_EXPIRED'); assert.equal(await state('rsvp', s.g['متردد'].gi), 'RSVP_EXPIRED'); assert.equal(await state('rsvp', s.g['مؤكد'].gi), 'ACCEPTED');
    assert.equal((await pass(s.g['صامت'].token, 'yes')).s, 409); assert.equal((await gi(s.g['صامت'].gi)).rsvp_status, 'RSVP_EXPIRED');
  });
  await t('the event owner can record an answer for a guest — with a reason, not on someone else\'s event, not while viewing as the customer', async () => {
    const s = await scenario([['علي', '01']]), g = s.g['علي'];
    assert.equal((await call(s.who, 'POST', `/api/guest-invitations/${g.gi}/rsvp`, { rsvp: 'yes' })).s, 400);
    await setEv(s, "rsvp_deadline=now() - interval '1 hour'");
    const r = ok(await call(s.who, 'POST', `/api/guest-invitations/${g.gi}/rsvp`, { rsvp: 'yes', companions: 1, reason: 'اتصل بي هاتفياً' })); assert.equal(r.status, 'ACCEPTED');
    const h = (await core.engine.history('rsvp', `gi:${g.gi}`))[0]; assert.equal(h.actor_role, 'customer'); assert.match(h.reason, /هاتفياً/);
    await signIn('other', '0575000999', 'host', { name: 'غريب' }); assert.equal((await call('other', 'POST', `/api/guest-invitations/${g.gi}/rsvp`, { rsvp: 'no', reason: 'x' })).s, 404);
    await signIn('adm', '0500000051', 'admin'); const o = (await db.one('SELECT id FROM orders WHERE event_id=?', s.ev)).id; ok(await call('adm', 'POST', `/api/admin/orders/${o}/login-as`));
    assert.equal((await call('adm', 'POST', `/api/guest-invitations/${g.gi}/rsvp`, { rsvp: 'no', reason: 'x' })).s, 403); assert.equal((await gi(g.gi)).rsvp_status, 'ACCEPTED');
  });
  await t('guests outside the new flow keep the original behaviour', async () => {
    const s = await scenario([['قديم', '01']], { distribute: false }), g = s.g['قديم']; assert.equal(g.gi, null);
    assert.equal(ok(await pass(g.token, 'yes')).ok, true); assert.equal((await db.one('SELECT rsvp FROM guests WHERE id=?', g.id)).rsvp, 'yes');
    assert.equal(ok(await call('x', 'GET', `/api/pass/${g.token}`)).rsvp, null);
  });
  await t('opening the invitation is recorded once (state and event)', async () => {
    const s = await scenario([['علي', '01']]), g = s.g['علي'];
    const a = ok(await call('x', 'GET', `/api/pass/${g.token}`)); assert.equal(a.rsvp.status, 'PENDING_RESPONSE'); assert.equal(a.rsvp.open, true); await call('x', 'GET', `/api/pass/${g.token}`); await tick(2);
    assert.ok((await gi(g.gi)).opened_at); assert.equal((await db.one("SELECT count(*) n FROM domain_events WHERE type='InvitationOpened' AND aggregate_id=?", `gi:${g.gi}`)).n, 1);
  });

  console.log('attendance');
  await t('QR scan checks the guest in; companions can arrive separately; a full card is refused', async () => {
    const s = await scenario([['علي', '01', 2]]), g = s.g['علي'];
    let r = ok(await scan(s, 'علي', { count: 1 })); assert.equal(r.status, 'ok'); assert.equal(r.remaining, 2); assert.equal(await state('attendance', g.gi), 'CHECKED_IN');
    r = ok(await scan(s, 'علي', { count: 1 })); assert.equal(r.status, 'ok'); assert.equal(r.remaining, 1);
    r = ok(await scan(s, 'علي')); assert.equal(r.status, 'ok'); assert.equal(r.remaining, 0); assert.equal((await db.one('SELECT entered FROM guests WHERE id=?', g.id)).entered, 3);
    assert.equal(ok(await scan(s, 'علي')).status, 'duplicate');
    assert.deepEqual((await core.engine.history('attendance', `gi:${g.gi}`)).map(h => h.to_state), ['CHECKED_IN']);
    assert.equal(ok(await call('x', 'POST', `/api/gate/${s.gate}/scan`, { code: 'zzz' })).status, 'invalid'); assert.equal((await call('x', 'POST', '/api/gate/bad-gate/scan', { code: 'x' })).s, 404);
  });
  await t('two scanners on a one-person card: exactly one is admitted', async () => {
    const s = await scenario([['علي', '01', 0]]); const rs = await Promise.all([scan(s, 'علي'), scan(s, 'علي')]);
    assert.deepEqual(rs.map(r => r.j.status).sort(), ['duplicate', 'ok']); assert.equal((await db.one('SELECT entered FROM guests WHERE event_id=?', s.ev)).entered, 1);
  });
  await t('attendance is independent of RSVP: a guest who declined can still be admitted at the gate', async () => {
    const s = await scenario([['علي', '01', 0]]); ok(await pass(s.g['علي'].token, 'no')); assert.equal(ok(await scan(s, 'علي')).status, 'ok');
    assert.equal(await state('attendance', s.g['علي'].gi), 'CHECKED_IN'); assert.equal(await state('rsvp', s.g['علي'].gi), 'DECLINED');
  });
  await t('after the cutoff absent guests become NO_SHOW (not those who declined); a late arrival is admitted with a recorded reason', async () => {
    const s = await scenario([['غائب', '01', 0], ['معتذر', '02', 0], ['حاضر', '03', 0]]); ok(await pass(s.g['معتذر'].token, 'no')); ok(await scan(s, 'حاضر'));
    await setEv(s, "attendance_cutoff=now() - interval '1 hour'"); await tick(2);
    assert.equal(await state('attendance', s.g['غائب'].gi), 'NO_SHOW'); assert.equal(await state('attendance', s.g['معتذر'].gi), 'NOT_CHECKED_IN'); assert.equal(await state('attendance', s.g['حاضر'].gi), 'CHECKED_IN');
    assert.equal(ok(await scan(s, 'غائب')).status, 'ok'); assert.equal(await state('attendance', s.g['غائب'].gi), 'CHECKED_IN');
    const h = (await core.engine.history('attendance', `gi:${s.g['غائب'].gi}`)); assert.deepEqual(h.map(x => x.to_state), ['NO_SHOW', 'CHECKED_IN']); assert.match(h[1].reason, /متأخر/);
  });
  await t('check-out and re-entry follow the event rules', async () => {
    const s = await scenario([['علي', '01', 0]]), co = () => call('x', 'POST', `/api/gate/${s.gate}/checkout`, { code: s.g['علي'].token });
    assert.equal(ok(await co()).status, 'disabled'); await setEv(s, 'checkout_enabled=true');
    assert.equal(ok(await co()).status, 'invalid');                                         // never entered
    ok(await scan(s, 'علي')); assert.equal(ok(await co()).status, 'ok'); assert.equal(await state('attendance', s.g['علي'].gi), 'CHECKED_OUT'); assert.equal(ok(await co()).status, 'duplicate');
    assert.equal(ok(await scan(s, 'علي')).status, 'left');                                  // re-entry not allowed
    await setEv(s, 'reentry_allowed=true'); const r = ok(await scan(s, 'علي')); assert.equal(r.status, 'ok'); assert.equal(r.reentry, true); assert.equal(await state('attendance', s.g['علي'].gi), 'CHECKED_IN');
    assert.equal((await db.one('SELECT entered FROM guests WHERE event_id=?', s.ev)).entered, 1, 'head count is not inflated by leaving and re-entering');
  });
  await t('manual admission needs a reason, is logged, and is limited to the owner and to normal states', async () => {
    const s = await scenario([['علي', '01', 1], ['متأخر', '02', 0]]), g = s.g['علي'];
    assert.equal((await call(s.who, 'POST', `/api/guest-invitations/${g.gi}/admit`, {})).s, 400);
    const r = ok(await call(s.who, 'POST', `/api/guest-invitations/${g.gi}/admit`, { reason: 'فقد هاتفه', count: 1 })); assert.equal(r.status, 'ok'); assert.equal(await state('attendance', g.gi), 'CHECKED_IN');
    assert.match((await db.one("SELECT note FROM scan_log WHERE guest_id=? ORDER BY id DESC", g.id)).note, /manual: فقد هاتفه/);
    const h = (await core.engine.history('attendance', `gi:${g.gi}`))[0]; assert.equal(h.actor_role, 'customer'); assert.match(h.reason, /فقد/);
    await signIn('other2', '0575000998', 'host', { name: 'غريب' }); assert.equal((await call('other2', 'POST', `/api/guest-invitations/${g.gi}/admit`, { reason: 'x' })).s, 404);
    await setEv(s, "attendance_cutoff=now() - interval '1 hour'"); await tick(2); assert.equal((await call(s.who, 'POST', `/api/guest-invitations/${s.g['متأخر'].gi}/admit`, { reason: 'x' })).s, 409);   // NO_SHOW needs the gate or an admin
  });
  await t('guests outside the new flow are still scanned exactly as before', async () => {
    const s = await scenario([['قديم', '01', 1]], { distribute: false }); assert.equal(ok(await scan(s, 'قديم', { count: 1 })).remaining, 1); assert.equal(ok(await scan(s, 'قديم')).remaining, 0); assert.equal(ok(await scan(s, 'قديم')).status, 'duplicate');
  });

  console.log('funnel');
  await t('the owner sees the funnel and rows; other customers and anonymous users do not', async () => {
    const s = await scenario([['أ', '01', 1], ['ب', '02', 0], ['ج', '03', 0], ['د', '04', 0]]);
    ok(await pass(s.g['أ'].token, 'yes', { companions: 1 })); ok(await pass(s.g['ب'].token, 'no')); await call('x', 'GET', `/api/pass/${s.g['ج'].token}`); ok(await scan(s, 'أ', { count: 2 }));
    const r = ok(await call(s.who, 'GET', `/api/events/${s.ev}/responses`)), f = r.funnel;
    assert.equal(f.invited, 4); assert.equal(f.accepted, 1); assert.equal(f.declined, 1); assert.equal(f.pending, 2); assert.equal(f.opened >= 1, true); assert.equal(f.attending_people, 2); assert.equal(f.checked_in, 1); assert.equal(f.people_entered, 2);
    assert.equal(r.rows.length, 4); assert.match(r.rows[0].deliveries, /manual:QUEUED|manual:SENT/); assert.equal(ok(await call(s.who, 'GET', `/api/events/${s.ev}/responses?status=DECLINED`)).rows.length, 1);
    await signIn('other3', '0575000997', 'host', { name: 'غريب' }); assert.equal((await call('other3', 'GET', `/api/events/${s.ev}/responses`)).s, 404); assert.equal((await call('x', 'GET', `/api/events/${s.ev}/responses`)).s, 401);
    assert.equal((await call(s.who, 'PUT', `/api/events/${s.ev}/rsvp-settings`, { rsvpDeadline: 'not a date' })).s, 400);
    const st = ok(await call(s.who, 'PUT', `/api/events/${s.ev}/rsvp-settings`, { rsvpDeadline: '2027-04-20T10:00:00Z', checkoutEnabled: true })); assert.equal(st.checkout_enabled, true); assert.equal(new Date(st.rsvp_deadline).toISOString(), '2027-04-20T10:00:00.000Z');
  });

  console.log(`\n${passed} checks passed`); srv.close(); await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
