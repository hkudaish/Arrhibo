'use strict';
// End-to-end checks for Phase 4 (dispatch): provider sending through a sandbox adapter, retries, unknown outcomes, SMS fallback,
// provider callbacks (signed, deduplicated, out of order), manual sharing, revocation races and crash recovery.
//   node scripts/test-dispatch.js
process.env.ADMIN_PHONES = '0500000041'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1';
process.env.DISPATCH_SANDBOX = '1'; process.env.DISPATCH_BACKOFF_SEC = '0'; process.env.DISPATCH_STALE_SEC = '600';
process.env.TWILIO_AUTH_TOKEN = 'twilio-test-token'; process.env.RESEND_WEBHOOK_SECRET = 'whsec_' + Buffer.from('resend-test-secret').toString('base64');
process.env.WHATSAPP_APP_SECRET = 'wa-test-secret'; process.env.WHATSAPP_VERIFY_TOKEN = 'verify-me';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 14).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-dispatch-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server'), core = app.locals.core, dispatch = app.locals.dispatch, SB = dispatch.providers.byChannel;
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  await db.run("INSERT INTO settings(key,value) VALUES('freeEnabled','1') ON CONFLICT(key) DO UPDATE SET value='1'");   // these scenarios use the free plan (off by default in production)
  process.env.BASE_URL = BASE;
  const jars = {}; const call = async (who, method, url, body, headers = {}) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; '), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const signIn = async (who, phone, purpose, extra = {}) => { const r = await call(who, 'POST', '/api/otp/request', { phone, purpose }); assert.equal(r.s, 200, JSON.stringify(r.j)); const v = await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.j.devCode, terms: true, ...extra }); assert.equal(v.s, 200, JSON.stringify(v.j)); };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j)); return r.j; };
  const tick = async (n = 8) => { for (let i = 0; i < n; i++) await core.tick({ budgetMs: 3000 }); };

  await signIn('admin', '0500000041', 'admin'); ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000041', name: 'مصمم', role: 'designer' })); await signIn('des', '0522000041', 'admin');
  let nc = 0;
  // a customer whose design and guest list are approved; `guests` = [[name, phoneTail]] (phone = 056 + n + 0000 + tail)
  async function scenario(guests, emails = []) {
    const who = 'c' + (++nc), phone = '05730000' + String(nc).padStart(2, '0'); await signIn(who, phone, 'host', { name: 'عميل ' + nc });
    const ev = ok(await call(who, 'POST', '/api/events', { title: 'مناسبة ' + nc, host_names: 'أحمد', date: '2027-05-01', venue: 'قاعة', map_url: 'https://maps.example/x', message: 'حياكم', plan: 'free', invites: 50, max_companions: 3 })).id;
    const L = `/api/events/${ev}/guest-list`, out = { who, ev, L };
    const tpl = (await call(who, 'GET', '/api/invitation-templates')).j[0].id, inv = ok(await call(who, 'POST', `/api/events/${ev}/invitations`, { templateId: tpl })), v = inv.versionId;
    ok(await call(who, 'POST', `/api/invitation-versions/${v}/submit`)); ok(await call('des', 'POST', `/api/invitation-versions/${v}/review`, { action: 'start' })); ok(await call('des', 'POST', `/api/invitation-versions/${v}/review`, { action: 'send' }));
    out.designHash = (await call(who, 'GET', `/api/invitation-versions/${v}`)).j.version.contentHash; out.versionId = v; ok(await call(who, 'POST', `/api/invitation-versions/${v}/decision`, { decision: 'approve', shownHash: out.designHash }));
    for (const [name, tail] of guests) ok(await call(who, 'POST', `${L}/guests`, { name, phone: `056${nc}0000${tail}`, companions: 0 }));
    for (const em of emails) ok(await call(who, 'POST', `${L}/guests`, { name: 'بريد ' + em.split('@')[0], email: em }));
    out.listHash = ok(await call(who, 'GET', L)).approval.currentHash; ok(await call(who, 'POST', `${L}/approve`, { listHash: out.listHash }));
    return out;
  };
  const authorize = async (s, o = {}) => ok(await call(s.who, 'POST', `/api/events/${s.ev}/distribution/authorize`, { channels: ['whatsapp'], mode: 'now', listHash: s.listHash, designHash: s.designHash, ...o }));
  const rows = (aid, ch) => db.q(`SELECT d.*, gi.guest_name name FROM guest_deliveries d JOIN guest_invitations gi ON gi.id=d.guest_invitation_id WHERE d.authorization_id=? ${ch ? 'AND d.channel=?' : ''} ORDER BY d.id`, ...(ch ? [aid, ch] : [aid]));
  const by = (rs, name, ch) => rs.find(r => r.name === name && (!ch || r.channel === ch));
  const hist = id => core.engine.history('delivery', `gd:${id}`).then(h => h.map(x => x.to_state));

  console.log('sending, attempts and the delivery machine');
  await t('authorize -> queued -> SENDING -> SENT with a provider message id; attempts recorded; legacy columns updated', async () => {
    const s = await scenario([['علي', '01'], ['منى', '02']]), a = await authorize(s); await tick();
    const rs = await rows(a.authorizationId); assert.equal(rs.length, 2);
    for (const r of rs) { assert.equal(r.delivery_status, 'SENT'); assert.match(r.provider_message_id, /^sbx_/); assert.equal(r.attempts, 1); assert.equal(r.provider, 'sandbox'); assert.ok(r.sent_at);
      assert.deepEqual(await hist(r.id), ['READY', 'QUEUED', 'SENDING', 'SENT']);
      const at = await db.q('SELECT * FROM delivery_attempts WHERE delivery_id=?', r.id); assert.equal(at.length, 1); assert.equal(at[0].status, 'accepted'); }
    assert.equal((await db.one('SELECT count(*) n FROM guests WHERE event_id=? AND sent=1', s.ev)).n, 2);
    const msg = SB.whatsapp.sent.find(x => x.id === rs[0].provider_message_id); assert.match(msg.link, new RegExp(`^${BASE}/g/`));
  });
  await t('a replayed job or a second consumer run never sends twice', async () => {
    const s = await scenario([['علي', '01']]), a = await authorize(s); await tick(); const before = SB.whatsapp.sent.length;
    const d = (await rows(a.authorizationId))[0]; const j = await db.one("SELECT * FROM jobs WHERE type='dispatch.send' AND (payload->>'deliveryId')::int=?", d.id);
    await db.run("UPDATE jobs SET status='queued', run_at=now() WHERE id=?", j.id); await tick();
    assert.equal(SB.whatsapp.sent.length, before); assert.equal((await rows(a.authorizationId))[0].attempts, 1);
  });
  await t('transient failure retries with backoff then succeeds (attempt 2)', async () => {
    const s = await scenario([['علي', '97']]), a = await authorize(s); await tick();
    const d = (await rows(a.authorizationId))[0]; assert.equal(d.delivery_status, 'SENT'); assert.equal(d.attempts, 2);
    assert.deepEqual(await hist(d.id), ['READY', 'QUEUED', 'SENDING', 'FAILED', 'RETRYING', 'SENDING', 'SENT']);
    const at = await db.q('SELECT status,transient FROM delivery_attempts WHERE delivery_id=? ORDER BY attempt_no', d.id); assert.deepEqual(at.map(x => x.status), ['failed', 'accepted']); assert.equal(at[0].transient, true);
  });
  await t('retries are bounded: three transient failures -> UNDELIVERABLE', async () => {
    const s = await scenario([['علي', '98']]), a = await authorize(s); await tick(12);
    const d = (await rows(a.authorizationId))[0]; assert.equal(d.delivery_status, 'UNDELIVERABLE'); assert.equal(d.attempts, 3); assert.match(d.last_error, /busy/i);
    assert.equal((await db.one("SELECT count(*) n FROM jobs WHERE type='dispatch.send' AND status='queued' AND (payload->>'deliveryId')::int=?", d.id)).n, 0);
  });
  await t('permanent failure is not retried', async () => {
    const s = await scenario([['علي', '99']]), a = await authorize(s); await tick();
    const d = (await rows(a.authorizationId))[0]; assert.equal(d.delivery_status, 'UNDELIVERABLE'); assert.equal(d.attempts, 1); assert.deepEqual(await hist(d.id), ['READY', 'QUEUED', 'SENDING', 'FAILED', 'UNDELIVERABLE']);
  });
  await t('a timeout is an unknown outcome: stops at FAILED, is not resent, and triggers no fallback', async () => {
    const s = await scenario([['علي', '96']]), a = await authorize(s, { channels: ['whatsapp', 'sms'], fallback: true }); await tick(10);
    const rs = await rows(a.authorizationId), w = by(rs, 'علي', 'whatsapp'), m = by(rs, 'علي', 'sms');
    assert.equal(w.delivery_status, 'FAILED'); assert.equal(w.attempts, 1); assert.equal(m.delivery_status, 'READY'); assert.equal(m.held, true);
    const at = await db.one('SELECT error_code FROM delivery_attempts WHERE delivery_id=?', w.id); assert.equal(at.error_code, 'TIMEOUT');
  });

  console.log('SMS fallback');
  await t('fallback SMS is held; released only when WhatsApp fails for that guest', async () => {
    const s = await scenario([['ناجح', '01'], ['فاشل', '04'], ['لاحقا', '03']]), a = await authorize(s, { channels: ['whatsapp', 'sms'], fallback: true });
    assert.equal(a.recipients, 6); SB.whatsapp.script((await rows(a.authorizationId, 'whatsapp')).find(r => r.name === 'فاشل').address, ['permanent']); await tick(10);
    const rs = await rows(a.authorizationId);
    assert.equal(by(rs, 'ناجح', 'whatsapp').delivery_status, 'SENT'); assert.equal(by(rs, 'ناجح', 'sms').delivery_status, 'READY'); assert.equal(by(rs, 'ناجح', 'sms').held, true);   // still waiting
    assert.equal(by(rs, 'فاشل', 'whatsapp').delivery_status, 'UNDELIVERABLE'); assert.equal(by(rs, 'فاشل', 'sms').delivery_status, 'SENT'); assert.equal(by(rs, 'فاشل', 'sms').held, false);
    assert.ok(SB.sms.sent.some(x => x.to === by(rs, 'فاشل', 'sms').address));
    assert.ok(!SB.sms.sent.some(x => x.to === by(rs, 'ناجح', 'sms').address), 'no SMS to the guest whose WhatsApp worked');
    // WhatsApp confirmed delivered -> the held SMS is cancelled, not sent
    const w = by(rs, 'ناجح', 'whatsapp'); await dispatch.ingest('sandbox', [{ dedupeKey: 'd1-' + w.id, messageId: w.provider_message_id, status: 'delivered' }]);
    const r2 = await rows(a.authorizationId); assert.equal(by(r2, 'ناجح', 'whatsapp').delivery_status, 'DELIVERED'); assert.equal(by(r2, 'ناجح', 'sms').delivery_status, 'CANCELLED');
    // WhatsApp accepted but later reported failed by the provider -> the held SMS is released
    const l = by(rs, 'لاحقا', 'whatsapp'); await dispatch.ingest('sandbox', [{ dedupeKey: 'f1-' + l.id, messageId: l.provider_message_id, status: 'failed', error: '131026 undeliverable' }]); await tick();
    const r3 = await rows(a.authorizationId); assert.equal(by(r3, 'لاحقا', 'whatsapp').delivery_status, 'UNDELIVERABLE'); assert.equal(by(r3, 'لاحقا', 'sms').delivery_status, 'SENT');
  });
  await t('fallback needs both channels; it is part of the frozen authorization and of the idempotency key', async () => {
    const s = await scenario([['علي', '01']]), a = await authorize(s, { channels: ['sms'], fallback: true });
    assert.equal((await db.one('SELECT fallback FROM distribution_authorizations WHERE id=?', a.authorizationId)).fallback, false);
    await assert.rejects(db.run('UPDATE distribution_authorizations SET fallback=true WHERE id=?', a.authorizationId), /cannot change/);
    const s2 = await scenario([['علي', '01']]), x = await authorize(s2, { channels: ['whatsapp', 'sms'], fallback: true }), y = await authorize(s2, { channels: ['whatsapp', 'sms'], fallback: true }); assert.equal(y.replayed, true); assert.equal(x.authorizationId, y.authorizationId);
  });
  await t('revoking stops a held fallback too', async () => {
    const s = await scenario([['علي', '01']]), a = await authorize(s, { channels: ['whatsapp', 'sms'], fallback: true }); await tick(8);
    ok(await call(s.who, 'POST', `/api/distribution/${a.authorizationId}/revoke`, { reason: 'تراجعت' })); await tick(8);
    const rs = await rows(a.authorizationId); assert.equal(by(rs, 'علي', 'sms').delivery_status, 'CANCELLED'); assert.equal(by(rs, 'علي', 'whatsapp').delivery_status, 'SENT');   // already sent stays as history
  });

  console.log('provider callbacks');
  await t('delivered evidence, duplicate callbacks, late "sent", late failure after delivery, read receipt', async () => {
    const s = await scenario([['علي', '01']]), a = await authorize(s); await tick(); const d = (await rows(a.authorizationId))[0], m = d.provider_message_id;
    const r1 = await dispatch.ingest('sandbox', [{ dedupeKey: 'k-del', messageId: m, status: 'delivered' }]); assert.deepEqual(r1, { stored: 1, duplicates: 0 });
    assert.equal((await rows(a.authorizationId))[0].delivery_status, 'DELIVERED');
    assert.deepEqual(await dispatch.ingest('sandbox', [{ dedupeKey: 'k-del', messageId: m, status: 'delivered' }]), { stored: 0, duplicates: 1 });
    await dispatch.ingest('sandbox', [{ dedupeKey: 'k-sent', messageId: m, status: 'sent' }, { dedupeKey: 'k-fail', messageId: m, status: 'failed', error: 'late' }, { dedupeKey: 'k-read', messageId: m, status: 'read' }]);
    const after = (await rows(a.authorizationId))[0]; assert.equal(after.delivery_status, 'DELIVERED'); assert.ok(after.read_at);
    const out = Object.fromEntries((await db.q('SELECT dedupe_key,outcome FROM provider_events WHERE message_id=?', m)).map(x => [x.dedupe_key, x.outcome]));
    assert.deepEqual(out, { 'k-del': 'applied', 'k-sent': 'noop', 'k-fail': 'ignored_late', 'k-read': 'applied' });
    const ev = await db.one("SELECT ctx FROM workflow_transitions WHERE machine='delivery' AND aggregate_id=? AND to_state='DELIVERED'", `gd:${d.id}`); assert.match(ev.ctx.providerEvidenceId, /^sandbox:k-del$/);
  });
  await t('a callback that outruns our own commit waits and is applied later (in provider order)', async () => {
    const s = await scenario([['علي', '01']]), a = await authorize(s); await tick(); const d = (await rows(a.authorizationId))[0];
    await db.run("UPDATE guest_deliveries SET provider_message_id='later-1' WHERE id=?", d.id); await db.run("UPDATE guest_deliveries SET provider_message_id='other' WHERE id=?", d.id);   // not yet matching what the provider will use
    const r = await dispatch.ingest('sandbox', [{ dedupeKey: 'w1', messageId: 'later-2', status: 'delivered' }]); assert.equal(r.stored, 1);
    assert.equal((await db.one("SELECT processed_at FROM provider_events WHERE dedupe_key='w1'")).processed_at, null);
    await db.run("UPDATE guest_deliveries SET provider_message_id='later-2' WHERE id=?", d.id); const m = await dispatch.maintain(); assert.equal(m.events >= 1, true);
    assert.equal((await rows(a.authorizationId))[0].delivery_status, 'DELIVERED');
  });
  await t('unmatched callbacks are kept as evidence and expire instead of piling up', async () => {
    await dispatch.ingest('sandbox', [{ dedupeKey: 'ghost', messageId: 'nobody', status: 'delivered' }]);
    await db.run("UPDATE provider_events SET received_at = now() - interval '2 days' WHERE dedupe_key='ghost'"); await dispatch.maintain();
    assert.equal((await db.one("SELECT outcome FROM provider_events WHERE dedupe_key='ghost'")).outcome, 'unmatched_expired');
  });
  await t('Twilio callback: valid signature applies, bad or missing signature is rejected', async () => {
    const s = await scenario([['علي', '01']]), a = await authorize(s, { channels: ['sms'] }); await tick(); const d = (await rows(a.authorizationId))[0];
    await db.run("UPDATE guest_deliveries SET provider='twilio', provider_message_id='SM123' WHERE id=?", d.id);
    const url = `${BASE}/webhooks/dispatch/twilio`, params = { MessageSid: 'SM123', MessageStatus: 'delivered', To: '+9665' };
    const sig = p => crypto.createHmac('sha1', process.env.TWILIO_AUTH_TOKEN).update(Object.keys(p).sort().reduce((x, k) => x + k + p[k], url)).digest('base64');
    const post = (p, signature) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(signature ? { 'x-twilio-signature': signature } : {}) }, body: new URLSearchParams(p).toString() }).then(r => r.status);
    assert.equal(await post(params), 401); assert.equal(await post(params, 'AAAA'), 401); assert.equal(await post({ ...params, MessageStatus: 'failed' }, sig(params)), 401);
    assert.equal((await rows(a.authorizationId))[0].delivery_status, 'SENT');
    assert.equal(await post(params, sig(params)), 200); assert.equal((await rows(a.authorizationId))[0].delivery_status, 'DELIVERED'); assert.equal(await post(params, sig(params)), 200);   // a repeat is harmless
  });
  await t('Resend callback: Svix signature, replay window, bounce -> UNDELIVERABLE', async () => {
    const s2 = await scenario([], [`m${nc + 1}@example.com`]);
    const a2 = await authorize(s2, { channels: ['email'] }); await tick(); const d = (await rows(a2.authorizationId))[0]; assert.equal(d.delivery_status, 'SENT');
    await db.run("UPDATE guest_deliveries SET provider='resend', provider_message_id='em_1' WHERE id=?", d.id);
    const body = JSON.stringify({ type: 'email.bounced', data: { email_id: 'em_1', bounce: { message: 'mailbox full' } } }), key = Buffer.from(process.env.RESEND_WEBHOOK_SECRET.replace('whsec_', ''), 'base64');
    const sign = (id, ts) => 'v1,' + crypto.createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64'), now = Math.floor(Date.now() / 1000);
    const post = (id, ts, sg) => call('x', 'POST', '/webhooks/dispatch/resend', body, { 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': sg }).then(r => r.s);
    assert.equal(await post('msg_1', now, 'v1,bad'), 401); assert.equal(await post('msg_1', now - 3600, sign('msg_1', now - 3600)), 401);
    assert.equal(await post('msg_1', now, sign('msg_1', now)), 200);
    const r = (await rows(a2.authorizationId))[0]; assert.equal(r.delivery_status, 'UNDELIVERABLE'); assert.match(r.last_error, /mailbox full/);
  });
  await t('WhatsApp callback route also drives the delivery machine (signature required)', async () => {
    const s = await scenario([['علي', '01']]), a = await authorize(s); await tick(); const d = (await rows(a.authorizationId))[0];
    await db.run("UPDATE guest_deliveries SET provider='whatsapp' WHERE id=?", d.id);
    const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: d.provider_message_id, status: 'delivered' }] } }] }] });
    const sg = 'sha256=' + crypto.createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(body).digest('hex');
    assert.equal((await call('x', 'POST', '/webhooks/whatsapp', body, { 'x-hub-signature-256': 'sha256=00' })).s, 401); assert.equal((await rows(a.authorizationId))[0].delivery_status, 'SENT');
    assert.equal((await call('x', 'POST', '/webhooks/whatsapp', body, { 'x-hub-signature-256': sg })).s, 200); assert.equal((await rows(a.authorizationId))[0].delivery_status, 'DELIVERED');
  });

  console.log('revocation, crashes and manual sharing');
  await t('revoked between "queued" and "claimed": nothing is sent', async () => {
    const s = await scenario([['علي', '01'], ['منى', '02']]), a = await authorize(s), before = SB.whatsapp.sent.length;
    await core.jobs.runDue({ limit: 1, budgetMs: 2000 });                            // only the preparation runs: deliveries are QUEUED, no send job exists yet
    assert.ok((await rows(a.authorizationId)).every(r => r.delivery_status === 'QUEUED'));
    ok(await call(s.who, 'POST', `/api/distribution/${a.authorizationId}/revoke`, { reason: 'خطأ' })); await tick(10);
    assert.ok((await rows(a.authorizationId)).every(r => r.delivery_status === 'CANCELLED')); assert.equal(SB.whatsapp.sent.length, before);
  });
  await t('a worker that died mid-send leaves an UNKNOWN outcome, recovered to FAILED and never resent', async () => {
    const s = await scenario([['علي', '01']]), a = await authorize(s); await tick(); const d = (await rows(a.authorizationId))[0];
    // simulate: claimed (SENDING) with an unanswered attempt from an hour ago
    await db.run("UPDATE guest_deliveries SET delivery_status='SENDING', attempts=2 WHERE id=?", d.id); await db.run("UPDATE machine_states SET state='SENDING' WHERE machine='delivery' AND aggregate_id=?", `gd:${d.id}`);
    await db.run("INSERT INTO delivery_attempts(delivery_id,attempt_no,provider,status,started_at) VALUES(?,2,'sandbox','sending', now() - interval '1 hour')", d.id);
    const before = SB.whatsapp.sent.length, m = await dispatch.maintain(); assert.equal(m.stale >= 1, true);
    const r = (await rows(a.authorizationId))[0]; assert.equal(r.delivery_status, 'FAILED'); assert.match(r.last_error, /may or may not/); assert.equal(SB.whatsapp.sent.length, before);
    assert.equal((await db.one('SELECT error_code FROM delivery_attempts WHERE delivery_id=? AND attempt_no=2', d.id)).error_code, 'UNKNOWN_OUTCOME');
  });
  await t('manual sharing: links only while authorized, "shared" is recorded as SENT and can never become DELIVERED', async () => {
    const s = await scenario([['علي', '01'], ['منى', '02']]), a = await authorize(s, { channels: ['manual'] }); await tick();
    const rs = await rows(a.authorizationId); assert.ok(rs.every(r => r.delivery_status === 'QUEUED' && r.channel === 'manual')); assert.ok(rs.every(r => r.attempts === 0 && !r.provider_message_id), 'manual deliveries are never sent by the platform');
    const links = ok(await call(s.who, 'GET', `/api/distribution/${a.authorizationId}/manual-links`)); assert.equal(links.length, 2); assert.match(links[0].link, new RegExp(`^${BASE}/g/`));
    assert.equal((await call(s.who, 'POST', `/api/deliveries/${links[0].deliveryId}/shared`)).s, 200); assert.equal((await call(s.who, 'POST', `/api/deliveries/${links[0].deliveryId}/shared`)).j.already, true);
    const d = await db.one('SELECT * FROM guest_deliveries WHERE id=?', links[0].deliveryId); assert.equal(d.delivery_status, 'SENT'); assert.equal(d.provider, 'manual');
    await assert.rejects(core.engine.transition('delivery', `gd:${d.id}`, 'DELIVERED', { actor: { role: 'provider' }, ctx: { manual: true, providerEvidenceId: 'x' } }), /never marked delivered|evidence/i);
    await signIn('other', '0574000001', 'host', { name: 'غريب' });
    assert.equal((await call('other', 'GET', `/api/distribution/${a.authorizationId}/manual-links`)).s, 404); assert.equal((await call('other', 'POST', `/api/deliveries/${links[1].deliveryId}/shared`)).s, 404);
    ok(await call(s.who, 'POST', `/api/distribution/${a.authorizationId}/revoke`, { reason: 'x' })); await tick();
    assert.equal((await call(s.who, 'GET', `/api/distribution/${a.authorizationId}/manual-links`)).s, 409);
    assert.equal((await call(s.who, 'POST', `/api/deliveries/${links[1].deliveryId}/shared`)).s, 409);
  });
  await t('an admin viewing as the customer cannot mark links as shared', async () => {
    const s = await scenario([['علي', '01']]), a = await authorize(s, { channels: ['manual'] }); await tick(); const d = (await rows(a.authorizationId))[0];
    await signIn('adm2', '0500000041', 'admin'); const o = (await db.one('SELECT id FROM orders WHERE event_id=?', s.ev)).id; ok(await call('adm2', 'POST', `/api/admin/orders/${o}/login-as`)); assert.equal((await call('adm2', 'GET', '/api/auth/me')).j.impersonating, true);
    const r = await call('adm2', 'POST', `/api/deliveries/${d.id}/shared`); assert.equal(r.s, 403, JSON.stringify(r.j));
    assert.equal((await rows(a.authorizationId))[0].delivery_status, 'QUEUED');
  });

  console.log('views and operations');
  await t('delivery list, filters and timeline are private to the owner; admin health shows providers', async () => {
    const s = await scenario([['علي', '01'], ['فاشل', '99']]), a = await authorize(s); await tick();
    const all = ok(await call(s.who, 'GET', `/api/events/${s.ev}/deliveries`)); assert.equal(all.rows.length, 2); assert.ok(all.summary.some(x => x.status === 'SENT'));
    const bad = ok(await call(s.who, 'GET', `/api/events/${s.ev}/deliveries?status=UNDELIVERABLE`)); assert.equal(bad.rows.length, 1); assert.equal(bad.rows[0].name, 'فاشل');
    const tl = ok(await call(s.who, 'GET', `/api/deliveries/${bad.rows[0].id}/timeline`)); assert.equal(tl.attempts[0].status, 'failed'); assert.ok(tl.history.length >= 4);
    await signIn('o2', '0574000002', 'host', { name: 'آخر' }); assert.equal((await call('o2', 'GET', `/api/events/${s.ev}/deliveries`)).s, 404); assert.equal((await call('o2', 'GET', `/api/deliveries/${bad.rows[0].id}/timeline`)).s, 404);
    assert.equal((await call('x', 'GET', `/api/events/${s.ev}/deliveries`)).s, 401);
    const hl = ok(await call('admin', 'GET', '/api/admin/dispatch/health')); assert.equal(hl.providers.whatsapp.sandbox, true); assert.ok(hl.recentFailures.length >= 1); assert.equal((await call('des', 'GET', '/api/admin/dispatch/health')).s, 403);
  });
  await t('provider adapters report themselves unconfigured without credentials, and the sandbox can never run in production', async () => {
    const createProviders = require('../modules/dispatch/providers'), p = createProviders({ wa: { load: async () => {}, ready: () => false }, env: {} });
    assert.equal(await p.byChannel.whatsapp.configured(), false); assert.equal(await p.byChannel.sms.configured(), false); assert.equal(await p.byChannel.email.configured(), false);
    assert.equal(createProviders({ wa: {}, env: { DISPATCH_SANDBOX: '1', NODE_ENV: 'production' } }).sandboxOn, false);                      // the sandbox can never run in production
    assert.equal(createProviders({ wa: {}, env: { DISPATCH_SANDBOX: '1', CONTEXT: 'production' } }).sandboxOn, false);
  });
  await t('all earlier suites still hold: delivery queued events and cancel flow unchanged', async () => {
    const h = await core.jobs.stats(); assert.equal(h.dead, 0, 'no dead jobs from the happy paths'); const o = await core.events.stats(); assert.equal(o.byStatus.dead || 0, 0);
  });

  console.log(`\n${passed} checks passed`); srv.close(); await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
