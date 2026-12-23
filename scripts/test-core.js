'use strict';
// Automated checks for the workflow infrastructure (state machines, outbox, jobs). Self-contained: starts its own
// throw-away local Postgres (PGlite in a temp folder, removed afterwards), applies the migrations and runs in-process.
//   node scripts/test-core.js
// Set TEST_DATABASE_URL to run against a real, EMPTY, disposable Postgres instead (this also exercises true row-lock concurrency).
// PGlite serves every connection from one session, so its concurrency results are weaker evidence than a real server's.
process.env.OUTBOX_MAX_ATTEMPTS = '3'; process.env.OUTBOX_BACKOFF_SEC = '0'; process.env.JOB_BACKOFF_SEC = '0';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const os = require('node:os');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 3).join('\n       ')); process.exitCode = 1; } };
const rejects = async (p, code) => { try { await p; } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; } assert.fail(`expected ${code}, but it succeeded`); };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-core-test-'));
  const ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'); const core = require('../core')(db); const { engine, events, jobs } = core;
  const cust = { role: 'customer', id: 1 }, admin = { role: 'admin', id: 1 }, designer = { role: 'designer', id: 2 }, sys = { role: 'system' }, prov = { role: 'provider', id: 'whatsapp' }, guest = { role: 'guest', id: 'g1' }, staff = { role: 'staff', id: 9 };
  const uid = (p => () => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)('t');
  // Truly parallel only against a real Postgres; PGlite multiplexes all connections onto one session, so there the calls run back-to-back.
  const par = async fns => process.env.TEST_DATABASE_URL ? Promise.allSettled(fns.map(f => f())) : (async () => { const o = []; for (const f of fns) o.push(await f().then(value => ({ status: 'fulfilled', value }), reason => ({ status: 'rejected', reason }))); return o; })();
  const evs = id => db.q('SELECT type,aggregate_version FROM domain_events WHERE aggregate_id=? ORDER BY occurred_at, aggregate_version', String(id));

  console.log('definitions');
  await t('the four machines use exactly the specified status codes', () => {
    const spec = { approval: 'DRAFT SUBMITTED_FOR_REVIEW INTERNAL_REVIEW INTERNAL_CHANGES_REQUESTED AWAITING_CUSTOMER_APPROVAL CUSTOMER_CHANGES_REQUESTED CUSTOMER_REJECTED CUSTOMER_APPROVED APPROVAL_REVOKED',
      delivery: 'NOT_PREPARED READY SCHEDULED QUEUED SENDING SENT DELIVERED FAILED RETRYING UNDELIVERABLE CANCELLED EXPIRED', rsvp: 'PENDING_RESPONSE ACCEPTED DECLINED TENTATIVE RSVP_EXPIRED', attendance: 'NOT_CHECKED_IN CHECKED_IN CHECKED_OUT NO_SHOW' };
    for (const [n, s] of Object.entries(spec)) assert.deepEqual([...engine.get(n).states].sort(), s.split(' ').sort(), n);
    assert.deepEqual(engine.names().sort(), ['approval', 'attendance', 'delivery', 'order', 'order_item', 'rsvp']);
  });
  await t('OPENED is an engagement event, not a delivery status', () => { assert.ok(!engine.get('delivery').states.includes('OPENED')); assert.ok(core.catalog.InvitationOpened); });
  await t('every event a machine can emit is in the catalog; unknown events are refused', async () => {
    for (const n of engine.names()) for (const [from, tos] of Object.entries(engine.get(n).transitions)) for (const [to, r] of Object.entries(tos)) for (const e of (typeof r.emits === 'function' ? [r.emits('PENDING_RESPONSE'), r.emits('ACCEPTED')].flat() : r.emits || [])) assert.ok(core.catalog[e], `${n} ${from}->${to} emits unknown ${e}`);
    await rejects(db.tx(h => events.emit(h, { type: 'Nope', aggregateType: 'x', aggregateId: 1 })), 'UNKNOWN_EVENT');
  });
  await t('core/ depends on nothing outside itself except node built-ins and the db handle it is given', () => {
    for (const f of fs.readdirSync(path.join(root, 'core'))) for (const m of fs.readFileSync(path.join(root, 'core', f), 'utf8').matchAll(/require\('([^']+)'\)/g)) assert.ok(m[1].startsWith('./') || m[1].startsWith('node:'), `${f} requires ${m[1]}`);
  });

  await t('modules/ depend only on their own files and node built-ins (the core and db are injected, never reached into)', () => {
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    for (const f of walk(path.join(root, 'modules')).filter(f => f.endsWith('.js'))) for (const m of fs.readFileSync(f, 'utf8').matchAll(/require\('([^']+)'\)/g)) assert.ok(m[1].startsWith('./') || m[1].startsWith('node:'), `${path.relative(root, f)} requires ${m[1]}`);
  });

  console.log('approval machine');
  const v = uid('ver');
  await t('draft -> internal review -> awaiting customer, with events', async () => {
    await engine.transition('approval', v, 'SUBMITTED_FOR_REVIEW', { actor: designer, tenantId: 7 });
    await engine.transition('approval', v, 'INTERNAL_REVIEW', { actor: designer });
    const r = await engine.transition('approval', v, 'AWAITING_CUSTOMER_APPROVAL', { actor: admin, correlationId: 'c1' });
    assert.equal(r.version, 3); assert.deepEqual((await evs(v)).map(e => e.type), ['DesignSubmittedForReview', 'InternalReviewCompleted', 'CustomerApprovalRequested']);
  });
  await t('an admin can never approve on the customer\'s behalf', async () => {
    await rejects(engine.transition('approval', v, 'CUSTOMER_APPROVED', { actor: admin, ctx: { authenticated: true, versionHash: 'h', shownHash: 'h' } }), 'FORBIDDEN');
    await rejects(engine.transition('approval', v, 'CUSTOMER_APPROVED', { actor: designer, ctx: { authenticated: true, versionHash: 'h', shownHash: 'h' } }), 'FORBIDDEN');
  });
  await t('customer approval needs sign-in and the exact version they were shown', async () => {
    await rejects(engine.transition('approval', v, 'CUSTOMER_APPROVED', { actor: cust, ctx: { authenticated: false, versionHash: 'h', shownHash: 'h' } }), 'GUARD_FAILED');
    await rejects(engine.transition('approval', v, 'CUSTOMER_APPROVED', { actor: cust, ctx: { authenticated: true, versionHash: 'new', shownHash: 'old' } }), 'GUARD_FAILED');
    await rejects(engine.transition('approval', v, 'CUSTOMER_CHANGES_REQUESTED', { actor: cust, ctx: { authenticated: true } }), 'REASON_REQUIRED');
    assert.equal((await engine.current('approval', v)).state, 'AWAITING_CUSTOMER_APPROVAL');
  });
  await t('approved: recorded with actor, version; cannot be skipped to; revoke needs a reason', async () => {
    await rejects(engine.transition('approval', uid('v'), 'CUSTOMER_APPROVED', { actor: cust, ctx: { authenticated: true, versionHash: 'h', shownHash: 'h' } }), 'TRANSITION_NOT_ALLOWED');
    const r = await engine.transition('approval', v, 'CUSTOMER_APPROVED', { actor: cust, ctx: { authenticated: true, versionHash: 'h', shownHash: 'h' } });
    assert.equal(r.to, 'CUSTOMER_APPROVED'); const h = await engine.history('approval', v); assert.equal(h.at(-1).actor, 'customer:1'); assert.equal(h.at(-1).version, 4);
    await rejects(engine.transition('approval', v, 'APPROVAL_REVOKED', { actor: admin }), 'REASON_REQUIRED');
    assert.equal((await engine.transition('approval', v, 'APPROVAL_REVOKED', { actor: admin, reason: 'wrong venue' })).to, 'APPROVAL_REVOKED');
    assert.ok((await evs(v)).some(e => e.type === 'CustomerApprovalRevoked'));
  });
  await t('every transition is audited', async () => { assert.ok((await db.one("SELECT count(*) n FROM audit_logs WHERE entity_ref=? AND action LIKE 'approval.%'", v)).n >= 5); });

  console.log('concurrency and idempotency');
  await t('stale expectedVersion is refused', async () => { const a = uid('a'); await engine.transition('approval', a, 'SUBMITTED_FOR_REVIEW', { actor: designer }); await rejects(engine.transition('approval', a, 'INTERNAL_REVIEW', { actor: designer, expectedVersion: 0 }), 'VERSION_CONFLICT'); assert.equal((await engine.transition('approval', a, 'INTERNAL_REVIEW', { actor: designer, expectedVersion: 1 })).version, 2); });
  await t('two admins racing: exactly one wins, history stays linear', async () => {
    const a = uid('race'); await engine.transition('approval', a, 'SUBMITTED_FOR_REVIEW', { actor: designer }); await engine.transition('approval', a, 'INTERNAL_REVIEW', { actor: designer });
    const rs = await par([() => engine.transition('approval', a, 'INTERNAL_CHANGES_REQUESTED', { actor: admin, reason: 'x' }), () => engine.transition('approval', a, 'AWAITING_CUSTOMER_APPROVAL', { actor: designer })]);
    assert.equal(rs.filter(r => r.status === 'fulfilled').length, 1); assert.deepEqual((await engine.history('approval', a)).map(h => h.version), [1, 2, 3]);
  });
  await t('the same click twice (same idempotency key) acts once and replays the result', async () => {
    const a = uid('idem'); const k = { actor: designer, idempotencyKey: 'click-1' };
    const rs = (await par([() => engine.transition('approval', a, 'SUBMITTED_FOR_REVIEW', k), () => engine.transition('approval', a, 'SUBMITTED_FOR_REVIEW', k)])).map(r => { assert.equal(r.status, 'fulfilled'); return r.value; });
    assert.equal(rs.filter(r => r.replayed).length, 1); assert.equal((await engine.history('approval', a)).length, 1); assert.equal((await evs(a)).length, 1);
    await rejects(engine.transition('approval', a, 'INTERNAL_REVIEW', k), 'IDEMPOTENCY_CONFLICT');
  });
  await t('transition records are append-only (cannot be edited or deleted)', async () => {
    await assert.rejects(db.run("UPDATE workflow_transitions SET actor='x' WHERE machine='approval'"), /append-only/); await assert.rejects(db.run('DELETE FROM domain_events'), /append-only/);
  });

  console.log('delivery machine');
  const d = uid('inv') + ':whatsapp';
  await t('nothing is queued or sent without a valid authorization', async () => {
    await engine.transition('delivery', d, 'READY', { actor: sys });
    await rejects(engine.transition('delivery', d, 'QUEUED', { actor: sys, ctx: { authorizationValid: false } }), 'GUARD_FAILED');
    await rejects(engine.transition('delivery', d, 'QUEUED', { actor: sys }), 'GUARD_FAILED');
    await rejects(engine.transition('delivery', d, 'QUEUED', { actor: cust, ctx: { authorizationValid: true } }), 'FORBIDDEN');
    await engine.transition('delivery', d, 'QUEUED', { actor: sys, ctx: { authorizationValid: true } });
    await rejects(engine.transition('delivery', d, 'SENDING', { actor: sys, ctx: { authorizationValid: false } }), 'GUARD_FAILED'); // revoked meanwhile
    await engine.transition('delivery', d, 'SENDING', { actor: sys, ctx: { authorizationValid: true } });
  });
  await t('sent needs the provider message id; delivered needs provider evidence, never manual', async () => {
    await rejects(engine.transition('delivery', d, 'SENT', { actor: prov }), 'GUARD_FAILED');
    await engine.transition('delivery', d, 'SENT', { actor: prov, ctx: { providerMessageId: 'wamid.1' } });
    await rejects(engine.transition('delivery', d, 'DELIVERED', { actor: prov }), 'GUARD_FAILED');
    await rejects(engine.transition('delivery', d, 'DELIVERED', { actor: prov, ctx: { manual: true, providerEvidenceId: 'x' } }), 'GUARD_FAILED');
    await rejects(engine.transition('delivery', d, 'DELIVERED', { actor: cust, ctx: { providerEvidenceId: 'x' } }), 'FORBIDDEN');
    assert.equal((await engine.transition('delivery', d, 'DELIVERED', { actor: prov, ctx: { providerEvidenceId: 'status-1' } })).to, 'DELIVERED');
  });
  await t('late/out-of-order callbacks cannot move delivery backwards', async () => {
    for (const to of ['SENT', 'SENDING', 'FAILED', 'QUEUED']) await rejects(engine.transition('delivery', d, to, { actor: prov, ctx: { providerMessageId: 'm', authorizationValid: true } }), 'TRANSITION_NOT_ALLOWED');
  });
  await t('failed -> retrying -> sending is allowed; undeliverable and cancelled are final', async () => {
    const f = uid('f') + ':sms'; const ok = { authorizationValid: true };
    for (const [to, ctx, a] of [['READY', {}, sys], ['QUEUED', ok, sys], ['SENDING', ok, sys], ['FAILED', {}, prov], ['RETRYING', ok, sys], ['SENDING', ok, sys], ['FAILED', {}, prov], ['UNDELIVERABLE', {}, prov]]) await engine.transition('delivery', f, to, { actor: a, ctx });
    await rejects(engine.transition('delivery', f, 'RETRYING', { actor: sys, ctx: ok }), 'TRANSITION_NOT_ALLOWED');
    const c = uid('c') + ':sms'; await engine.transition('delivery', c, 'CANCELLED', { actor: cust }); await rejects(engine.transition('delivery', c, 'READY', { actor: sys }), 'TRANSITION_NOT_ALLOWED');
  });
  await t('a manual share can be recorded as sent but is never claimed delivered', async () => {
    const m = uid('m') + ':manual'; const ok = { authorizationValid: true };
    for (const [to, ctx] of [['READY', {}], ['QUEUED', ok], ['SENDING', ok], ['SENT', { manual: true }]]) await engine.transition('delivery', m, to, { actor: to === 'SENT' ? prov : sys, ctx });
    await rejects(engine.transition('delivery', m, 'DELIVERED', { actor: prov, ctx: { manual: true, providerEvidenceId: 'x' } }), 'GUARD_FAILED');
  });

  console.log('rsvp and attendance machines');
  const g = uid('guest');
  await t('rsvp: first answer is "submitted", later ones are "changed"; history is kept', async () => {
    const o = { actor: guest, ctx: { beforeDeadline: true } };
    await engine.transition('rsvp', g, 'ACCEPTED', o); await engine.transition('rsvp', g, 'DECLINED', o); await engine.transition('rsvp', g, 'ACCEPTED', o);
    assert.deepEqual((await evs(g)).map(e => e.type), ['GuestRSVPSubmitted', 'GuestRSVPChanged', 'GuestRSVPChanged']); assert.equal((await engine.history('rsvp', g)).length, 3);
  });
  await t('rsvp: blocked after the deadline; tentative only when enabled; expiry only after the deadline', async () => {
    await rejects(engine.transition('rsvp', g, 'DECLINED', { actor: guest, ctx: { beforeDeadline: false } }), 'GUARD_FAILED');
    const x = uid('g'); await rejects(engine.transition('rsvp', x, 'TENTATIVE', { actor: guest, ctx: { beforeDeadline: true, tentativeEnabled: false } }), 'GUARD_FAILED');
    await rejects(engine.transition('rsvp', x, 'RSVP_EXPIRED', { actor: sys, ctx: { beforeDeadline: true } }), 'GUARD_FAILED');
    assert.equal((await engine.transition('rsvp', x, 'RSVP_EXPIRED', { actor: sys, ctx: { beforeDeadline: false } })).to, 'RSVP_EXPIRED');
  });
  await t('machines are independent: an RSVP/attendance change never touches delivery', async () => {
    const both = uid('ind'); await engine.transition('delivery', both + ':whatsapp', 'READY', { actor: sys }); await engine.transition('rsvp', both, 'ACCEPTED', { actor: guest, ctx: { beforeDeadline: true } });
    assert.equal((await engine.current('delivery', both + ':whatsapp')).state, 'READY'); assert.equal((await engine.current('attendance', both)).state, 'NOT_CHECKED_IN');
  });
  await t('attendance: valid token required; duplicates blocked; manual admission needs a reason', async () => {
    const a = uid('att');
    await rejects(engine.transition('attendance', a, 'CHECKED_IN', { actor: staff, ctx: { tokenValid: false } }), 'GUARD_FAILED');
    await rejects(engine.transition('attendance', a, 'CHECKED_IN', { actor: admin }), 'GUARD_FAILED');
    await engine.transition('attendance', a, 'CHECKED_IN', { actor: staff, ctx: { tokenValid: true } });
    await rejects(engine.transition('attendance', a, 'CHECKED_IN', { actor: staff, ctx: { tokenValid: true } }), 'NO_CHANGE');
    const m = uid('man'); assert.equal((await engine.transition('attendance', m, 'CHECKED_IN', { actor: admin, ctx: { manualReason: 'VIP, card lost' } })).to, 'CHECKED_IN');
  });
  await t('attendance: no-show only after cutoff, by the system; checkout only when enabled', async () => {
    const a = uid('ns'); await rejects(engine.transition('attendance', a, 'NO_SHOW', { actor: sys, ctx: { cutoffPassed: false } }), 'GUARD_FAILED'); await rejects(engine.transition('attendance', a, 'NO_SHOW', { actor: staff, ctx: { cutoffPassed: true } }), 'FORBIDDEN');
    assert.equal((await engine.transition('attendance', a, 'NO_SHOW', { actor: sys, ctx: { cutoffPassed: true } })).to, 'NO_SHOW');
    await rejects(engine.transition('attendance', a, 'CHECKED_IN', { actor: staff, ctx: { tokenValid: true } }), 'REASON_REQUIRED');
    await engine.transition('attendance', a, 'CHECKED_IN', { actor: staff, reason: 'arrived late', ctx: { tokenValid: true } });
    await rejects(engine.transition('attendance', a, 'CHECKED_OUT', { actor: staff, ctx: { checkoutEnabled: false } }), 'GUARD_FAILED');
    assert.equal((await engine.transition('attendance', a, 'CHECKED_OUT', { actor: staff, ctx: { checkoutEnabled: true } })).to, 'CHECKED_OUT');
  });

  console.log('transactional outbox + event relay');
  await t('a rolled-back transaction leaves no state, transition, event or outbox row', async () => {
    const r = uid('rb'); await assert.rejects(db.tx(async h => { await engine.transition('approval', r, 'SUBMITTED_FOR_REVIEW', { actor: designer }, h); throw new Error('boom'); }), /boom/);
    assert.equal((await db.one('SELECT count(*) n FROM domain_events WHERE aggregate_id=?', r)).n, 0); assert.equal((await db.one('SELECT count(*) n FROM machine_states WHERE aggregate_id=?', r)).n, 0);
  });
  await t('a committed change always has its event in the outbox', async () => { const r = uid('ok'); await engine.transition('approval', r, 'SUBMITTED_FOR_REVIEW', { actor: designer }); assert.equal((await db.one("SELECT count(*) n FROM outbox o JOIN domain_events e ON e.id=o.event_id WHERE e.aggregate_id=? AND o.status='pending'", r)).n, 1); });
  await db.run("UPDATE outbox SET status='done' WHERE status<>'done'");
  const seen = [];
  events.subscribe('probe', ['CustomerApproved'], async (ev) => { seen.push(ev.aggregate_id); });
  events.subscribe('writer', ['GuestRSVPSubmitted'], async (ev, h) => { await h.run('INSERT INTO audit_logs(actor,action,entity,entity_ref) VALUES(?,?,?,?)', 'consumer', 'rsvp.seen', 'guest', ev.aggregate_id); });
  await t('consumers get matching events once; a redelivery does not repeat the effect', async () => {
    const a = uid('c'), r = uid('r');
    await engine.transition('approval', a, 'SUBMITTED_FOR_REVIEW', { actor: designer }); await engine.transition('approval', a, 'INTERNAL_REVIEW', { actor: designer }); await engine.transition('approval', a, 'AWAITING_CUSTOMER_APPROVAL', { actor: designer });
    await engine.transition('approval', a, 'CUSTOMER_APPROVED', { actor: cust, ctx: { authenticated: true, versionHash: 'h', shownHash: 'h' } }); await engine.transition('rsvp', r, 'ACCEPTED', { actor: guest, ctx: { beforeDeadline: true } });
    const out = await events.drain(); assert.ok(out.claimed >= 5 && out.dead === 0); assert.deepEqual(seen.filter(x => x === a), [a]);
    await db.run("UPDATE outbox SET status='pending', attempts=0 WHERE status='done'"); await events.drain(); // simulate a crash after the effects but before 'done'
    assert.deepEqual(seen.filter(x => x === a), [a]); assert.equal((await db.one("SELECT count(*) n FROM audit_logs WHERE action='rsvp.seen' AND entity_ref=?", r)).n, 1);
  });
  await t('a failing consumer is retried with backoff, then dead-lettered and observable; retry revives it', async () => {
    let calls = 0, fixed = false; events.subscribe('flaky', ['GuestCheckedOut'], async () => { calls++; if (!fixed) throw new Error('provider down'); });
    const a = uid('co'); await engine.transition('attendance', a, 'CHECKED_IN', { actor: staff, ctx: { tokenValid: true } }); await engine.transition('attendance', a, 'CHECKED_OUT', { actor: staff, ctx: { checkoutEnabled: true } });
    for (let i = 0; i < 4; i++) await events.drain(); assert.equal(calls, 3);
    const dead = await db.one("SELECT o.id,o.last_error FROM outbox o JOIN domain_events e ON e.id=o.event_id WHERE e.aggregate_id=? AND o.status='dead'", a); assert.match(dead.last_error, /provider down/); assert.ok((await events.stats()).byStatus.dead >= 1);
    fixed = true; await events.retryDead(dead.id); await events.drain(); assert.equal(calls, 4); assert.equal((await db.one('SELECT status FROM outbox WHERE id=?', dead.id)).status, 'done');
  });

  console.log('durable jobs');
  const ran = []; jobs.handle('t.ok', async j => { ran.push(j.payload.n); return { n: j.payload.n }; });
  let flakyLeft = 2; jobs.handle('t.flaky', async () => { if (flakyLeft-- > 0) throw new Error('timeout'); });
  jobs.handle('t.perm', async () => { throw Object.assign(new Error('invalid number'), { permanent: true }); });
  jobs.handle('t.always', async () => { throw new Error('nope'); });
  await t('idempotency key: the same business effect is queued and run once', async () => {
    const a = await jobs.enqueue(db, { queue: 'q1', type: 't.ok', payload: { n: 1 }, idempotencyKey: 'send:guest-1' }), b = await jobs.enqueue(db, { queue: 'q1', type: 't.ok', payload: { n: 1 }, idempotencyKey: 'send:guest-1' });
    assert.equal(a.id, b.id); assert.equal(b.created, false); await jobs.runDue(); await jobs.runDue(); assert.deepEqual(ran, [1]); assert.equal((await db.one('SELECT status FROM jobs WHERE id=?', a.id)).status, 'done');
  });
  await t('enqueue joins the caller\'s transaction: rolled back with the business change', async () => {
    await assert.rejects(db.tx(async h => { await jobs.enqueue(h, { queue: 'q1', type: 't.ok', payload: { n: 9 }, idempotencyKey: 'tx:1' }); throw new Error('x'); }), /x/);
    assert.equal((await db.one("SELECT count(*) n FROM jobs WHERE idempotency_key='tx:1'")).n, 0);
  });
  await t('transient failures retry with backoff and then succeed', async () => {
    const j = await jobs.enqueue(db, { queue: 'q1', type: 't.flaky', idempotencyKey: 'flaky:1', maxAttempts: 5 }); for (let i = 0; i < 4; i++) await jobs.runDue();
    const r = await db.one('SELECT status,attempts FROM jobs WHERE id=?', j.id); assert.equal(r.status, 'done'); assert.equal(r.attempts, 3);
  });
  await t('permanent errors and exhausted retries go to the dead-letter set; dead jobs can be retried', async () => {
    const p = await jobs.enqueue(db, { queue: 'q1', type: 't.perm', idempotencyKey: 'perm:1' }), a = await jobs.enqueue(db, { queue: 'q1', type: 't.always', idempotencyKey: 'always:1', maxAttempts: 2 }); for (let i = 0; i < 4; i++) await jobs.runDue();
    assert.equal((await db.one('SELECT status,attempts FROM jobs WHERE id=?', p.id)).attempts, 1); for (const id of [p.id, a.id]) assert.equal((await db.one('SELECT status FROM jobs WHERE id=?', id)).status, 'dead');
    assert.equal((await db.one('SELECT attempts FROM jobs WHERE id=?', a.id)).attempts, 2); assert.ok((await jobs.stats()).dead >= 2);
    await jobs.retryDead(a.id); assert.equal((await db.one('SELECT status FROM jobs WHERE id=?', a.id)).status, 'queued'); await jobs.cancelById(a.id);
  });
  await t('cancellation stops queued jobs (by id or key prefix) but never touches finished ones', async () => {
    const a = await jobs.enqueue(db, { queue: 'q1', type: 't.ok', payload: { n: 50 }, idempotencyKey: 'batch:7:g1', runAt: Date.now() + 3600e3 }); await jobs.enqueue(db, { queue: 'q1', type: 't.ok', payload: { n: 51 }, idempotencyKey: 'batch:7:g2', runAt: Date.now() + 3600e3 });
    assert.equal(await jobs.cancelByKeyPrefix('batch:7:'), 2); await jobs.runDue(); assert.ok(!ran.includes(50) && !ran.includes(51)); assert.equal(await jobs.cancelById(a.id), 0);
  });
  await t('a job scheduled for later does not run early', async () => { await jobs.enqueue(db, { queue: 'q1', type: 't.ok', payload: { n: 60 }, idempotencyKey: 'later:1', runAt: Date.now() + 3600e3 }); await jobs.runDue(); assert.ok(!ran.includes(60)); await jobs.cancelByKeyPrefix('later:'); });
  await t('recovery: a job whose worker died is reclaimed after the lease; exhausted ones are dead-lettered', async () => {
    const a = await jobs.enqueue(db, { queue: 'q1', type: 't.ok', payload: { n: 70 }, idempotencyKey: 'crash:1' });
    await db.run("UPDATE jobs SET status='running', attempts=1, started_at=now(), locked_until=now() - interval '1 second' WHERE id=?", a.id); await jobs.runDue(); assert.ok(ran.includes(70)); assert.equal((await db.one('SELECT status FROM jobs WHERE id=?', a.id)).status, 'done');
    const b = await jobs.enqueue(db, { queue: 'q1', type: 't.ok', payload: { n: 71 }, idempotencyKey: 'crash:2', maxAttempts: 2 });
    await db.run("UPDATE jobs SET status='running', attempts=2, locked_until=now() - interval '1 second' WHERE id=?", b.id); await jobs.runDue(); assert.ok(!ran.includes(71)); assert.equal((await db.one('SELECT status FROM jobs WHERE id=?', b.id)).status, 'dead');
  });
  await t('per-queue rate limit and concurrency are respected', async () => {
    jobs.defineQueue('slow', { concurrency: 1, ratePerMinute: 2 });
    for (let i = 0; i < 5; i++) await jobs.enqueue(db, { queue: 'slow', type: 't.ok', payload: { n: 100 + i }, idempotencyKey: 'rate:' + i });
    assert.equal((await jobs.claim({ limit: 10 })).filter(j => j.queue === 'slow').length, 1, 'concurrency 1'); // first job now running, lease valid
    await db.run("UPDATE jobs SET status='done' WHERE queue='slow' AND status='running'");
    jobs.defineQueue('slow', { concurrency: 10, ratePerMinute: 2 }); assert.equal((await jobs.claim({ limit: 10 })).filter(j => j.queue === 'slow').length, 1, 'rate: 2 per minute, 1 already started'); await db.run("UPDATE jobs SET status='cancelled' WHERE queue='slow'");
  });
  await t('the worker tick relays events and runs jobs in one pass', async () => {
    const a = uid('tick'); await engine.transition('rsvp', a, 'DECLINED', { actor: guest, ctx: { beforeDeadline: true } }); await jobs.enqueue(db, { queue: 'q1', type: 't.ok', payload: { n: 200 }, idempotencyKey: 'tick:1' });
    const out = await core.tick({ budgetMs: 3000 }); assert.ok(out.events.claimed >= 1 && out.jobs.done >= 1); assert.ok(ran.includes(200));
  });

  console.log(`\n${passed} checks passed`);
  await db.close(); await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error(e); process.exit(1); });
