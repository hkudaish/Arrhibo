'use strict';
// End-to-end checks for Phase 2 (invitation design + approval): runs the real app in-process on a throw-away local
// Postgres (PGlite in a temp folder), signs in through the real phone-code flow, and drives the HTTP API.
//   node scripts/test-invitations.js
process.env.ADMIN_PHONES = '0500000011'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 3).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-inv-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server'), core = app.locals.core;
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  await db.run("INSERT INTO settings(key,value) VALUES('freeEnabled','1') ON CONFLICT(key) DO UPDATE SET value='1'");   // these scenarios use the free plan (off by default in production)

  const jars = {}; const call = async (who, method, url, body) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const signIn = async (who, phone, purpose, extra = {}) => { const r = await call(who, 'POST', '/api/otp/request', { phone, purpose }); assert.equal(r.s, 200, JSON.stringify(r.j)); const v = await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.j.devCode, terms: true, ...extra }); assert.equal(v.s, 200, JSON.stringify(v.j)); };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j)); return r.j; };

  await signIn('admin', '0500000011', 'admin'); await signIn('cust', '0511000001', 'host', { name: 'عميل أ' }); await signIn('other', '0511000002', 'host', { name: 'عميل ب' });
  ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000001', name: 'مصممة', role: 'designer' })); await signIn('des', '0522000001', 'admin');
  // the free plan allows one event per account, so extra events come from extra customers
  let nc = 0; const newEvent = async (who, title) => { if (who === 'fresh') { who = 'c' + (++nc); await signIn(who, '05110001' + String(nc).padStart(2, '0'), 'host', { name: 'عميل ' + nc }); } const r = ok(await call(who, 'POST', '/api/events', { title, host_names: 'أحمد وسارة', date: '2027-03-04', venue: 'قاعة النخيل', map_url: 'https://maps.example/x', message: 'حياكم الله', plan: 'free', invites: 50 })); return r.id || r.event_id || (await call(who, 'GET', '/api/events')).j[0].id; };
  const evA = await newEvent('cust', 'حفل زفاف'), tpl = (await call('cust', 'GET', '/api/invitation-templates')).j;
  const start = async (who, ev, tplId = tpl[0].id) => ok(await call(who, 'POST', `/api/events/${ev}/invitations`, { templateId: tplId }));
  const detail = async (who, vid) => (await call(who, 'GET', `/api/invitation-versions/${vid}`)).j;
  const staffFlow = async (vid) => { ok(await call('des', 'POST', `/api/invitation-versions/${vid}/review`, { action: 'start' })); ok(await call('des', 'POST', `/api/invitation-versions/${vid}/review`, { action: 'send' })); };
  const approve = async (who, vid, hash) => call(who, 'POST', `/api/invitation-versions/${vid}/decision`, { decision: 'approve', shownHash: hash });

  console.log('templates and drafts');
  let inv, V1;
  await t('templates are public, active only, with a server-rendered preview', () => { assert.ok(tpl.length >= 6); assert.ok(tpl.every(x => x.is_active === 1 && /class="inv /.test(x.previewHtml))); });
  await t('a customer creates an invitation from their event; it starts as a prefilled draft', async () => {
    inv = await start('cust', evA); V1 = inv.versionId; const d = await detail('cust', V1);
    assert.equal(d.version.status, 'DRAFT'); assert.equal(d.version.content.title, 'حفل زفاف'); assert.equal(d.version.content.venue, 'قاعة النخيل'); assert.equal(d.version.locked, false); assert.ok(d.allowed.includes('SUBMITTED_FOR_REVIEW'));
  });
  await t('tenant isolation: another customer cannot see, edit or create on someone else\'s event/design', async () => {
    assert.equal((await call('other', 'GET', `/api/invitation-versions/${V1}`)).s, 404); assert.equal((await call('other', 'PUT', `/api/invitation-versions/${V1}`, { content: { title: 'x' } })).s, 404);
    assert.equal((await call('other', 'GET', `/api/events/${evA}/invitations`)).s, 404); assert.equal((await call('other', 'POST', `/api/events/${evA}/invitations`, { templateId: tpl[0].id })).s, 404);
    assert.equal((await call('other', 'POST', `/api/invitation-versions/${V1}/submit`)).s, 404); assert.equal((await call('anon', 'GET', `/api/invitation-versions/${V1}`)).s, 401);
    assert.equal((await call('des', 'GET', `/api/invitation-versions/${V1}`)).s, 200, 'staff can');
  });
  await t('edits are sanitised: markup is escaped in the preview, unsafe links are dropped, unknown fields ignored', async () => {
    const r = ok(await call('cust', 'PUT', `/api/invitation-versions/${V1}`, { content: { title: '<script>alert(1)</script>حفل', map_url: 'javascript:alert(1)', evil: 'x', palette: 'nope' }, rev: 0 }));
    const d = await detail('cust', V1); assert.equal(d.version.content.map_url, ''); assert.ok(!('evil' in d.version.content)); assert.equal(d.version.content.palette, 'gold'); assert.ok(!d.previewHtml.includes('<script>') && d.previewHtml.includes('&lt;script&gt;')); assert.equal(r.rev, 1);
  });
  await t('concurrent editors: a stale revision is refused', async () => { assert.equal((await call('cust', 'PUT', `/api/invitation-versions/${V1}`, { content: { title: 'حفل زفاف' }, rev: 0 })).s, 409); ok(await call('cust', 'PUT', `/api/invitation-versions/${V1}`, { content: { title: 'حفل زفاف', map_url: 'https://maps.example/x' }, rev: 1 })); });
  await t('submitting an incomplete design is refused with the missing fields', async () => {
    ok(await call('cust', 'PUT', `/api/invitation-versions/${V1}`, { content: { venue: '' }, rev: 2 })); const r = await call('cust', 'POST', `/api/invitation-versions/${V1}/submit`); assert.equal(r.s, 422); assert.match(r.j.error, /المكان/);
    ok(await call('cust', 'PUT', `/api/invitation-versions/${V1}`, { content: { venue: 'قاعة النخيل' }, rev: 3 }));
  });

  console.log('internal review and customer approval');
  await t('submit -> internal review; the customer cannot skip review or approve yet', async () => {
    ok(await call('cust', 'POST', `/api/invitation-versions/${V1}/submit`)); assert.equal((await detail('cust', V1)).version.status, 'SUBMITTED_FOR_REVIEW');
    assert.equal((await approve('cust', V1, 'x')).s, 409); assert.equal((await call('cust', 'POST', `/api/invitation-versions/${V1}/review`, { action: 'send' })).s, 401, 'customers are not staff');
    assert.equal((await call('cust', 'PUT', `/api/invitation-versions/${V1}`, { content: { title: 'تغيير' }, rev: 4 })).s, 409, 'no edits while in review');
  });
  await t('internal changes requested: designer reopens and edits, then resubmits; a reason is required', async () => {
    ok(await call('des', 'POST', `/api/invitation-versions/${V1}/review`, { action: 'start' }));
    assert.equal((await call('des', 'POST', `/api/invitation-versions/${V1}/review`, { action: 'changes' })).s, 400);
    ok(await call('des', 'POST', `/api/invitation-versions/${V1}/review`, { action: 'changes', comment: 'صحّحوا اسم القاعة' })); let d = await detail('des', V1); assert.equal(d.version.status, 'INTERNAL_CHANGES_REQUESTED'); assert.equal(d.editable, true);
    ok(await call('des', 'PUT', `/api/invitation-versions/${V1}`, { content: { venue: 'قاعة النخيل الكبرى' }, rev: d.version.rev })); d = await detail('des', V1); assert.equal(d.version.status, 'DRAFT');
    ok(await call('des', 'POST', `/api/invitation-versions/${V1}/submit`)); ok(await call('des', 'POST', `/api/invitation-versions/${V1}/review`, { action: 'start' }));
  });
  let hash1;
  await t('sending to the customer freezes the exact content (hash + lock) and notifies them', async () => {
    ok(await call('des', 'POST', `/api/invitation-versions/${V1}/review`, { action: 'send' })); const d = await detail('cust', V1); hash1 = d.version.contentHash;
    assert.equal(d.version.status, 'AWAITING_CUSTOMER_APPROVAL'); assert.match(hash1, /^[0-9a-f]{64}$/); assert.equal(d.version.locked, true);
    assert.ok((await call('cust', 'GET', '/api/me/notifications')).j.some(n => n.kind === 'approval_requested'));
    assert.equal((await call('cust', 'PUT', `/api/invitation-versions/${V1}`, { content: { title: 'x' }, rev: d.version.rev })).s, 409);
  });
  await t('the database itself refuses to change or delete a frozen version', async () => {
    await assert.rejects(db.run("UPDATE invitation_versions SET content='{}'::jsonb WHERE id=?", V1), /locked/); await assert.rejects(db.run('DELETE FROM invitation_versions WHERE id=?', V1), /locked/);
    await assert.rejects(db.run("UPDATE invitation_versions SET content_hash='x' WHERE id=?", V1), /locked/);
  });
  await t('nothing but the signed-in customer can approve: admin, designer, anonymous and other customers are refused', async () => {
    for (const who of ['admin', 'des', 'anon', 'other']) assert.ok([401, 404].includes((await approve(who, V1, hash1)).s), who);
    assert.equal((await db.one('SELECT count(*) n FROM approval_snapshots WHERE version_id=?', V1)).n, 0);
  });
  await t('approval is bound to the content that was shown: a wrong hash is refused', async () => { const r = await approve('cust', V1, 'f'.repeat(64)); assert.equal(r.s, 409); assert.match(r.j.error, /تغيّر التصميم|راجع/); assert.equal((await detail('cust', V1)).version.status, 'AWAITING_CUSTOMER_APPROVAL'); });
  await t('changes need a comment; requesting them creates revision 2 automatically and ends version 1', async () => {
    assert.equal((await call('cust', 'POST', `/api/invitation-versions/${V1}/decision`, { decision: 'changes', shownHash: hash1 })).s, 400);
    const r = ok(await call('cust', 'POST', `/api/invitation-versions/${V1}/decision`, { decision: 'changes', comment: 'غيّروا اللون إلى زمردي', shownHash: hash1 })); assert.ok(r.newVersionId);
    const d1 = await detail('cust', V1), d2 = await detail('cust', r.newVersionId); assert.equal(d1.version.status, 'CUSTOMER_CHANGES_REQUESTED'); assert.equal(d2.version.status, 'DRAFT'); assert.equal(d2.version.parent, V1); assert.equal(d2.version.versionNo, 2); assert.equal(d2.version.locked, false);
    assert.ok(d1.history.some(h => h.comment === 'غيّروا اللون إلى زمردي')); assert.equal((await call('cust', 'POST', `/api/invitation-versions/${V1}/revision`, {})).s, 409, 'only one open revision');
    inv.v2 = r.newVersionId;
  });
  let hash2;
  await t('revision 2 goes through review again and the customer approves it: snapshot, evidence and pointer', async () => {
    const V2 = inv.v2; ok(await call('cust', 'PUT', `/api/invitation-versions/${V2}`, { content: { palette: 'emerald' }, rev: 0 })); ok(await call('cust', 'POST', `/api/invitation-versions/${V2}/submit`)); await staffFlow(V2);
    hash2 = (await detail('cust', V2)).version.contentHash; assert.notEqual(hash2, hash1);
    const r = ok(await approve('cust', V2, hash2)); assert.equal(r.state, 'CUSTOMER_APPROVED');
    const s = await db.one('SELECT * FROM approval_snapshots WHERE version_id=?', V2); assert.equal(s.content_hash, hash2); assert.equal(s.content.palette, 'emerald'); assert.equal(s.method, 'authenticated_session'); assert.ok(s.session_ref && s.approved_at && s.customer_id);
    assert.equal((await db.one('SELECT approved_version_id a FROM invitations WHERE id=?', inv.invitationId)).a, V2); assert.equal((await detail('cust', V2)).isCurrentApproved, true);
    await assert.rejects(db.run("UPDATE approval_snapshots SET content_hash='x' WHERE version_id=?", V2), /append-only/); await assert.rejects(db.run('DELETE FROM approval_snapshots WHERE version_id=?', V2), /append-only/);
  });
  await t('a double click on Approve acts once (idempotent) and the evidence is not duplicated', async () => { const r = ok(await approve('cust', inv.v2, hash2)); assert.equal(r.replayed, true); assert.equal((await db.one('SELECT count(*) n FROM approval_snapshots WHERE version_id=?', inv.v2)).n, 1); });
  await t('the approval and every step are in the audit trail, the transition log and the event stream', async () => {
    const tr = (await db.q("SELECT to_state,actor FROM workflow_transitions WHERE machine='approval' AND aggregate_id=? ORDER BY version", String(inv.v2))).map(x => x.to_state);
    assert.deepEqual(tr, ['SUBMITTED_FOR_REVIEW', 'INTERNAL_REVIEW', 'AWAITING_CUSTOMER_APPROVAL', 'CUSTOMER_APPROVED']);
    const types = (await db.q('SELECT type FROM domain_events WHERE aggregate_id=?', String(inv.v2))).map(x => x.type); for (const e of ['DesignSubmittedForReview', 'InternalReviewCompleted', 'CustomerApprovalRequested', 'CustomerApproved', 'InvitationVersionCreated']) assert.ok(types.includes(e), e);
    assert.ok((await db.one("SELECT count(*) n FROM audit_logs WHERE entity_ref=? AND action='approval.AWAITING_CUSTOMER_APPROVAL->CUSTOMER_APPROVED'", String(inv.v2))).n === 1);
    const out = await core.tick({ budgetMs: 3000 }); assert.equal(out.events.dead, 0);
  });
  await t('guests only ever see the customer-approved design', async () => {
    const e2 = await newEvent('fresh', 'حفل بلا تصميم'); const w2 = 'c' + nc; await call(w2, 'POST', `/api/events/${e2}/guests`, { guests: [{ name: 'ضيف', phone: '0533000001', companions: 0 }] });
    const g2 = (await call(w2, 'GET', `/api/events/${e2}/guests`)).j.guests[0], gA = (await (async () => { await call('cust', 'POST', `/api/events/${evA}/guests`, { guests: [{ name: 'ضيف أ', phone: '0533000002', companions: 1 }] }); return (await call('cust', 'GET', `/api/events/${evA}/guests`)).j.guests[0]; })());
    assert.equal((await call('anon', 'GET', `/api/pass/${g2.token}`)).j.design, null); const d = (await call('anon', 'GET', `/api/pass/${gA.token}`)).j.design; assert.match(d, /inv-/); assert.match(d, /pal-emerald/);
    await start(w2, e2); // a draft for that event still never reaches guests
    assert.equal((await call('anon', 'GET', `/api/pass/${g2.token}`)).j.design, null);
  });

  console.log('revision after approval, revocation, impersonation, review modes');
  let V3;
  await t('changing an approved design means a NEW version that needs approval again; the old approval stays valid until then', async () => {
    V3 = ok(await call('cust', 'POST', `/api/invitation-versions/${inv.v2}/revision`, { note: 'تغيير الوقت' })).versionId; assert.equal((await db.one('SELECT approved_version_id a FROM invitations WHERE id=?', inv.invitationId)).a, inv.v2);
    assert.equal((await call('cust', 'PUT', `/api/invitation-versions/${inv.v2}`, { content: { title: 'x' }, rev: 1 })).s, 409, 'approved version stays frozen');
    ok(await call('cust', 'PUT', `/api/invitation-versions/${V3}`, { content: { time_text: '9:00 مساءً' }, rev: 0 })); ok(await call('cust', 'POST', `/api/invitation-versions/${V3}/submit`)); await staffFlow(V3);
  });
  await t('an admin "viewing as the customer" can never approve for them', async () => {
    const o = (await db.one('SELECT id FROM orders WHERE event_id=?', evA)).id; ok(await call('admin', 'POST', `/api/admin/orders/${o}/login-as`)); assert.equal((await call('admin', 'GET', '/api/auth/me')).j.impersonating, true);
    const h3 = (await detail('admin', V3)).version.contentHash; assert.equal((await approve('admin', V3, h3)).s, 403); assert.equal((await detail('cust', V3)).version.status, 'AWAITING_CUSTOMER_APPROVAL');
    await call('admin', 'POST', '/api/auth/logout', { role: 'user' });
  });
  await t('revoking: approval pointer cleared, guests stop seeing the design, evidence remains, a reason is required', async () => {
    const h3 = (await detail('cust', V3)).version.contentHash; ok(await approve('cust', V3, h3)); assert.equal((await db.one('SELECT approved_version_id a FROM invitations WHERE id=?', inv.invitationId)).a, V3);
    assert.equal((await call('cust', 'POST', `/api/invitation-versions/${V3}/revoke`, {})).s, 400); assert.equal((await call('des', 'POST', `/api/invitation-versions/${V3}/revoke`, { reason: 'x' })).s, 403, 'designers cannot revoke');
    ok(await call('cust', 'POST', `/api/invitation-versions/${V3}/revoke`, { reason: 'تغيّر الموعد' })); assert.equal((await db.one('SELECT approved_version_id a FROM invitations WHERE id=?', inv.invitationId)).a, null);
    assert.equal((await db.one('SELECT count(*) n FROM approval_snapshots WHERE version_id=?', V3)).n, 1); assert.equal((await approve('cust', V3, h3)).s, 409);
  });
  await t('automatic review mode: a complete design reaches the customer without staff; an incomplete one is blocked', async () => {
    ok(await call('admin', 'PUT', '/api/admin/settings', { designReview: 'auto' })); const e3 = await newEvent('fresh', 'مناسبة آلية'), w3 = 'c' + nc; const r = await start(w3, e3);
    ok(await call(w3, 'POST', `/api/invitation-versions/${r.versionId}/submit`)); const d = await detail(w3, r.versionId); assert.equal(d.version.status, 'AWAITING_CUSTOMER_APPROVAL'); assert.ok(d.history.some(h => h.actor === 'system'));
    const e4 = await newEvent('fresh', 'ناقصة'), w4 = 'c' + nc, r4 = await start(w4, e4); ok(await call(w4, 'PUT', `/api/invitation-versions/${r4.versionId}`, { content: { venue: '' }, rev: 0 })); assert.equal((await call(w4, 'POST', `/api/invitation-versions/${r4.versionId}/submit`)).s, 422);
    ok(await call('admin', 'PUT', '/api/admin/settings', { designReview: 'manual' }));
  });
  await t('roles: designers use the queue but not admin APIs; customers use neither; only admins assign designers and manage templates', async () => {
    assert.equal((await call('des', 'GET', '/api/staff/design-queue')).s, 200); assert.equal((await call('des', 'GET', '/api/admin/admins')).s, 403); assert.equal((await call('des', 'GET', '/api/admin/orders')).s, 403);
    assert.equal((await call('cust', 'GET', '/api/staff/design-queue')).s, 401); assert.equal((await call('des', 'POST', `/api/invitation-versions/${V3}/assign`, { designerId: 1 })).s, 403);
    const des = (await call('des', 'GET', '/api/staff/designers')).j.find(x => x.role === 'designer'); ok(await call('admin', 'POST', `/api/invitation-versions/${V3}/assign`, { designerId: des.id }));
    assert.equal((await call('des', 'POST', '/api/admin/invitation-templates', { slug: 'x', name: 'x' })).s, 403); const c = ok(await call('admin', 'POST', '/api/admin/invitation-templates', { slug: 'test-tpl', name: 'قالب تجريبي', theme: 'floral' })); ok(await call('admin', 'PUT', `/api/admin/invitation-templates/${c.id}`, { name: 'قالب', theme: 'floral', is_active: false }));
    assert.ok(!(await call('anon', 'GET', '/api/invitation-templates')).j.some(x => x.slug === 'test-tpl'), 'inactive templates are hidden');
    const q = (await call('des', 'GET', '/api/staff/design-queue')).j; assert.ok(Array.isArray(q));
  });
  await t('the read-model column always equals the authoritative machine state', async () => { const bad = await db.q("SELECT v.id FROM invitation_versions v LEFT JOIN machine_states m ON m.machine='approval' AND m.aggregate_id=v.id::text WHERE v.approval_status <> COALESCE(m.state,'DRAFT')"); assert.deepEqual(bad, []); });
  await t('the designer role is limited: it cannot be set for yourself, and the last admin cannot be removed', async () => {
    const me = (await call('admin', 'GET', '/api/admin/admins')).j; assert.equal((await call('admin', 'POST', '/api/admin/admins', { phone: '0500000011', role: 'designer' })).s, 400); assert.equal((await call('admin', 'DELETE', `/api/admin/admins/${me.me}`)).s, 400);
  });
  await t('page routes: design page needs sign-in; admin page opens for designers', async () => {
    const a = await fetch(BASE + `/design/${evA}`, { redirect: 'manual' }); assert.equal(a.status, 302); const b = await call('cust', 'GET', `/design/${evA}`); assert.equal(b.s, 200); assert.match(b.j, /design\.js/);
    const c = await call('des', 'GET', '/admin'); assert.equal(c.s, 200); assert.match(c.j, /admin\.js/); assert.doesNotMatch(c.j, /adminlogin\.js/);
  });

  console.log(`\n${passed} checks passed`);
  srv.close(); await db.close(); await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
