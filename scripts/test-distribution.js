'use strict';
// End-to-end checks for Phase 3 (guest management + distribution authorization): the real app in-process on a throw-away
// local Postgres, real phone-code sign-in, driven through the HTTP API.   node scripts/test-distribution.js
process.env.ADMIN_PHONES = '0500000021'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 14).join('\n       ')); process.exitCode = 1; } };

// a tiny zip writer, only to build a hostile "xlsx" for the zip-bomb check
function zip(name, data) {
  const crc = (b => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let r = 0xffffffff; for (const x of b) r = t[(r ^ x) & 0xff] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; })(data);
  const comp = zlib.deflateRawSync(data), nm = Buffer.from(name), lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(nm.length, 28); cd.writeUInt32LE(0, 42);
  const local = Buffer.concat([lh, nm, comp]), eo = Buffer.alloc(22); eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(1, 8); eo.writeUInt16LE(1, 10); eo.writeUInt32LE(46 + nm.length, 12); eo.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, cd, nm, eo]);
}

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-dist-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server'), core = app.locals.core;
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  await db.run("INSERT INTO settings(key,value) VALUES('freeEnabled','1') ON CONFLICT(key) DO UPDATE SET value='1'");   // these scenarios use the free plan (off by default in production)
  const jars = {}; const call = async (who, method, url, body) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const signIn = async (who, phone, purpose, extra = {}) => { const r = await call(who, 'POST', '/api/otp/request', { phone, purpose }); assert.equal(r.s, 200, JSON.stringify(r.j)); const v = await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.j.devCode, terms: true, ...extra }); assert.equal(v.s, 200, JSON.stringify(v.j)); };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j)); return r.j; };
  const tick = async (n = 6) => { for (let i = 0; i < n; i++) await core.tick({ budgetMs: 3000 }); };

  await signIn('admin', '0500000021', 'admin'); ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000021', name: 'مصمم', role: 'designer' })); await signIn('des', '0522000021', 'admin');
  let nc = 0;
  // a customer with a paid (free-plan) event whose design is approved and whose guest list is approved
  async function scenario({ approveDesign = true, approveList = true } = {}) {
    const who = 'c' + (++nc), phone = '05710000' + String(nc).padStart(2, '0'); await signIn(who, phone, 'host', { name: 'عميل ' + nc });
    const ev = ok(await call(who, 'POST', '/api/events', { title: 'مناسبة ' + nc, host_names: 'أحمد', date: '2027-05-01', venue: 'قاعة', map_url: 'https://maps.example/x', message: 'حياكم', plan: 'free', invites: 50, max_companions: 3 })).id;
    const L = `/api/events/${ev}/guest-list`, out = { who, ev, L, phone };
    const tpl = (await call(who, 'GET', '/api/invitation-templates')).j[0].id; const inv = ok(await call(who, 'POST', `/api/events/${ev}/invitations`, { templateId: tpl })); out.versionId = inv.versionId;
    if (approveDesign) { const v = inv.versionId; ok(await call(who, 'POST', `/api/invitation-versions/${v}/submit`)); ok(await call('des', 'POST', `/api/invitation-versions/${v}/review`, { action: 'start' })); ok(await call('des', 'POST', `/api/invitation-versions/${v}/review`, { action: 'send' }));
      out.designHash = (await call(who, 'GET', `/api/invitation-versions/${v}`)).j.version.contentHash; ok(await call(who, 'POST', `/api/invitation-versions/${v}/decision`, { decision: 'approve', shownHash: out.designHash })); }
    const gl = [['أحمد', `056${nc}000001`, 1], ['بدر', `056${nc}000002`, 0], ['سارة', `056${nc}000003`, 2]];
    for (const [name, ph, companions] of gl) ok(await call(who, 'POST', `${L}/guests`, { name, phone: ph, companions }));
    ok(await call(who, 'POST', `${L}/guests`, { name: 'ريم بريد', email: `reem${nc}@example.com` }));
    if (approveList) { const v = ok(await call(who, 'GET', L)); out.listHash = v.approval.currentHash; ok(await call(who, 'POST', `${L}/approve`, { listHash: out.listHash })); }
    return out;
  };
  const authBody = (s, o = {}) => ({ channels: ['whatsapp', 'sms'], mode: 'now', listHash: s.listHash, designHash: s.designHash, ...o });
  const csvOf = rows => 'الاسم,الجوال,المرافقون,المجموعة,البريد\n' + rows.map(r => r.join(',')).join('\n');

  console.log('import, validation and duplicates');
  const imp = await scenario({ approveDesign: false, approveList: false });
  await db.run('DELETE FROM guests WHERE event_id=?', imp.ev); // start this customer's list empty
  await t('CSV preview: header detection, invalid contact, duplicate in file, companions clamped; nothing is written', async () => {
    const csv = csvOf([['أحمد', '0561000001', 1, 'العائلة', ''], ['بدر', '0561000002', 0, '', ''], ['خطأ', '12', 0, '', ''], ['مكرر', '0561000001', 0, '', ''], ['مرافقون', '0561000003', 50, '', '']]);
    const p = ok(await call(imp.who, 'POST', `${imp.L}/import/preview`, { csv })); assert.deepEqual(p.rows.map(r => r.status), ['ok', 'ok', 'invalid', 'duplicate', 'ok']); assert.equal(p.rows[4].companions, 3); assert.equal(p.rows[3].duplicateOf, 'أحمد'); assert.equal(p.summary.quotaLeft, 50);
    assert.equal((await db.one('SELECT count(*) n FROM guests WHERE event_id=?', imp.ev)).n, 0);
    imp.preview = p;
  });
  await t('commit re-validates and adds only valid rows; a second commit finds them as duplicates', async () => {
    const r = ok(await call(imp.who, 'POST', `${imp.L}/import/commit`, { rows: imp.preview.rows })); assert.deepEqual([r.added, r.invalid, r.duplicates], [3, 1, 1]);
    const r2 = ok(await call(imp.who, 'POST', `${imp.L}/import/commit`, { rows: imp.preview.rows })); assert.equal(r2.added, 0); assert.equal(r2.duplicates, 4);
    const tamper = ok(await call(imp.who, 'POST', `${imp.L}/import/commit`, { rows: [{ name: '<b>x</b>', phone: 'abc', status: 'ok' }] })); assert.equal(tamper.added, 0, 'a client-claimed status is ignored');
    const r3 = ok(await call(imp.who, 'POST', `${imp.L}/import/commit`, { rows: imp.preview.rows, includeDuplicates: true })); assert.ok(r3.added >= 1);
    await db.run('DELETE FROM guests WHERE event_id=?', imp.ev);
  });
  await t('Excel (.xlsx): Arabic headers, numeric phones lose their leading zero and are repaired, e-mail-only guests are valid', async () => {
    const data = fs.readFileSync(path.join(__dirname, 'fixtures', 'guests.xlsx')).toString('base64'); const p = ok(await call(imp.who, 'POST', `${imp.L}/import/preview`, { filename: 'g.xlsx', data }));
    assert.deepEqual(p.rows.map(r => r.status), ['ok', 'ok', 'invalid', 'ok', 'duplicate', 'ok']); assert.equal(p.rows[1].phone, '966551000002'); assert.equal(p.rows[3].email, 'reem@example.com'); assert.equal(p.rows[0].group, 'العائلة'); assert.equal(p.rows[5].companions, 3);
    const c = ok(await call(imp.who, 'POST', `${imp.L}/import/commit`, { rows: p.rows })); assert.equal(c.added, 4); const v = ok(await call(imp.who, 'GET', imp.L)); assert.equal(v.groups.length, 2); assert.equal(v.summary.total, 4);
  });
  await t('hostile files are refused cleanly: not a zip, a zip bomb, garbage, empty', async () => {
    const bomb = zip('xl/worksheets/sheet1.xml', Buffer.alloc(30 * 1024 * 1024, 0x20)).toString('base64'); assert.ok(bomb.length < 900 * 1024 * 1.4);
    assert.equal((await call(imp.who, 'POST', `${imp.L}/import/preview`, { data: bomb })).s, 422);
    assert.equal((await call(imp.who, 'POST', `${imp.L}/import/preview`, { data: Buffer.from('PK\u0003\u0004 garbage garbage garbage garbage').toString('base64') })).s, 422);
    assert.equal((await call(imp.who, 'POST', `${imp.L}/import/preview`, { data: '' })).s, 400); assert.equal((await call(imp.who, 'POST', `${imp.L}/import/preview`, {})).s, 400);
    assert.equal((await call(imp.who, 'POST', `${imp.L}/import/preview`, { csv: 'الاسم,الجوال' })).s, 422, 'a header with no rows');
  });
  await t('quota and per-event limits are enforced on import and on single adds', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => ['ضيف' + i, '0562' + String(100000 + i), 0, '', '']); const p = ok(await call(imp.who, 'POST', `${imp.L}/import/preview`, { csv: csvOf(rows) })); assert.equal(p.summary.ok, 60);
    const c = ok(await call(imp.who, 'POST', `${imp.L}/import/commit`, { rows: p.rows })); assert.equal(c.added, 46); assert.equal(c.overQuota, 14); assert.equal((await call(imp.who, 'POST', `${imp.L}/guests`, { name: 'زائد', phone: '0563000000' })).s, 402);
    await db.run("DELETE FROM guests WHERE event_id=? AND name LIKE 'ضيف%'", imp.ev);
  });

  console.log('guest list: groups, bulk edits, tenant isolation');
  const gl = await scenario({ approveDesign: false, approveList: false });
  await t('another customer (or anonymous) cannot read or change the list; staff are not customers', async () => {
    for (const who of ['other', 'anon', 'des', 'admin']) { const r = await call(who, 'GET', gl.L); assert.ok([401, 404].includes(r.s), who + ' ' + r.s); }
    await signIn('other', '0572000099', 'host', { name: 'غريب' }); assert.equal((await call('other', 'GET', gl.L)).s, 404); assert.equal((await call('other', 'POST', `${gl.L}/guests`, { name: 'x', phone: '0561111111' })).s, 404); assert.equal((await call('other', 'POST', `${gl.L}/import/preview`, { csv: csvOf([['a', '0561111111', 0, '', '']]) })).s, 404);
    const gid = (await call(gl.who, 'GET', gl.L)).j.guests[0].id; assert.equal((await call('other', 'PUT', `/api/guest-list/guests/${gid}`, { name: 'اختراق' })).s, 404);
    assert.equal((await call('other', 'POST', `${gl.L}/bulk`, { ids: [gid], action: 'delete' })).s, 404);
  });
  await t('single guests: duplicates need confirmation; invalid contacts are refused; edits are validated', async () => {
    const ph = `056${nc}000001`; const d = await call(gl.who, 'POST', `${gl.L}/guests`, { name: 'مكرر', phone: ph }); assert.equal(d.s, 409); ok(await call(gl.who, 'POST', `${gl.L}/guests`, { name: 'مكرر', phone: ph, allowDuplicate: true }));
    assert.equal((await call(gl.who, 'POST', `${gl.L}/guests`, { name: 'سيء', phone: '123' })).s, 422); assert.equal((await call(gl.who, 'POST', `${gl.L}/guests`, { name: '', phone: '0561234567' })).s, 422); assert.equal((await call(gl.who, 'POST', `${gl.L}/guests`, { name: 'بلا تواصل' })).s, 422);
    const v = ok(await call(gl.who, 'GET', gl.L)); assert.equal(v.summary.duplicates, 2); const dup = v.guests.find(g => g.name === 'مكرر'); assert.equal((await call(gl.who, 'PUT', `/api/guest-list/guests/${dup.id}`, { phone: 'xx' })).s, 422); ok(await call(gl.who, 'PUT', `/api/guest-list/guests/${dup.id}`, { phone: '0569999999' }));
  });
  await t('groups and bulk actions: set group, clamp companions, ids from other events are ignored', async () => {
    const g = ok(await call(gl.who, 'GET', gl.L)), ids = g.guests.slice(0, 2).map(x => x.id); ok(await call(gl.who, 'POST', `${gl.L}/bulk`, { ids, action: 'set_group', value: 'العائلة' })); ok(await call(gl.who, 'POST', `${gl.L}/bulk`, { ids, action: 'set_companions', value: 99 }));
    const v = ok(await call(gl.who, 'GET', gl.L + '?group=none')); assert.equal(v.guests.length, g.guests.length - 2); const fam = ok(await call(gl.who, 'GET', gl.L)).groups[0]; assert.equal(ok(await call(gl.who, 'GET', `${gl.L}?group=${fam.id}`)).guests.every(x => x.companions === 3), true);
    const foreign = (await db.one('SELECT id FROM guests WHERE event_id=?', imp.ev)); const r = foreign ? ok(await call(gl.who, 'POST', `${gl.L}/bulk`, { ids: [foreign.id], action: 'delete' })) : { affected: 0 }; assert.equal(r.affected, 0);
    assert.equal(ok(await call(gl.who, 'GET', `${gl.L}?q=${encodeURIComponent('مكرر')}`)).guests.length, 1); ok(await call(gl.who, 'PUT', `${gl.L}/groups/${fam.id}`, { name: 'الأهل' })); ok(await call(gl.who, 'DELETE', `${gl.L}/groups/${fam.id}`)); assert.equal(ok(await call(gl.who, 'GET', gl.L)).guests.some(x => x.group), false, 'guests survive group deletion');
    assert.equal((await call(gl.who, 'POST', `${gl.L}/bulk`, { ids: [], action: 'delete' })).s, 400);
  });

  console.log('guest-list approval (immutable, versioned)');
  const ap = await scenario({ approveDesign: false, approveList: false });
  await t('approval is refused for an empty list, invalid contacts and a list that changed after review', async () => {
    await db.run('DELETE FROM guests WHERE event_id=?', ap.ev); assert.equal((await call(ap.who, 'POST', `${ap.L}/approve`, { listHash: 'x' })).s, 422);
    await db.run("INSERT INTO guests(event_id,name,phone,token) VALUES(?,?,?,?)", ap.ev, 'بلا تواصل', '', 'tok-bad-' + nc); const r = await call(ap.who, 'POST', `${ap.L}/approve`, { listHash: (await call(ap.who, 'GET', ap.L)).j.approval.currentHash }); assert.equal(r.s, 422); assert.equal(r.j.code, 'LIST_INVALID'); assert.equal(r.j.detail[0].name, 'بلا تواصل');
    await db.run("DELETE FROM guests WHERE token='tok-bad-" + nc + "'"); ok(await call(ap.who, 'POST', `${ap.L}/guests`, { name: 'أول', phone: '0564000001' }));
    assert.equal((await call(ap.who, 'POST', `${ap.L}/approve`, { listHash: 'f'.repeat(64) })).s, 409);
  });
  await t('approving creates version 1; approving the same list again is the same snapshot; changes make the approval stale', async () => {
    const h1 = (await call(ap.who, 'GET', ap.L)).j.approval.currentHash; const a = ok(await call(ap.who, 'POST', `${ap.L}/approve`, { listHash: h1 })); assert.equal(a.versionNo, 1); assert.equal(a.replayed, false);
    const b = ok(await call(ap.who, 'POST', `${ap.L}/approve`, { listHash: h1 })); assert.equal(b.replayed, true); assert.equal(b.snapshotId, a.snapshotId); assert.equal((await call(ap.who, 'GET', ap.L)).j.approval.state, 'approved');
    ok(await call(ap.who, 'POST', `${ap.L}/guests`, { name: 'ثاني', phone: '0564000002' })); const v = (await call(ap.who, 'GET', ap.L)).j; assert.equal(v.approval.state, 'changed'); const c = ok(await call(ap.who, 'POST', `${ap.L}/approve`, { listHash: v.approval.currentHash })); assert.equal(c.versionNo, 2);
    assert.equal((await call(ap.who, 'GET', `${ap.L}/snapshots`)).j.length, 2); const e = (await db.q("SELECT type FROM domain_events WHERE aggregate_type='guest_list' ORDER BY occurred_at")).map(x => x.type); assert.ok(e.includes('GuestListValidated') && e.includes('GuestListApproved'));
  });
  await t('snapshots are immutable and record who approved what', async () => {
    const s = await db.one('SELECT * FROM guest_list_snapshots WHERE event_id=? ORDER BY version_no', ap.ev); assert.equal(s.content.length, 1); assert.equal(s.method, 'authenticated_session'); assert.ok(s.session_ref);
    await assert.rejects(db.run("UPDATE guest_list_snapshots SET content='[]'::jsonb WHERE id=?", s.id), /append-only/); await assert.rejects(db.run('DELETE FROM guest_list_snapshots WHERE id=?', s.id), /append-only/);
  });
  await t('an admin viewing as the customer cannot approve the list for them', async () => {
    const o = (await db.one('SELECT id FROM orders WHERE event_id=?', ap.ev)).id; ok(await call('admin', 'POST', `/api/admin/orders/${o}/login-as`)); const h = (await call(ap.who, 'GET', ap.L)).j.approval.currentHash;
    assert.equal((await call('admin', 'POST', `${ap.L}/approve`, { listHash: h })).s, 403); await call('admin', 'POST', '/api/auth/logout', { role: 'user' });
  });

  console.log('distribution authorization');
  await t('review explains what is missing; authorizing without an approved design or list is refused', async () => {
    const s = await scenario({ approveDesign: false, approveList: false }); let r = ok(await call(s.who, 'GET', `/api/events/${s.ev}/distribution`)); assert.equal(r.ready, false); assert.equal(r.blockers.length, 2);
    assert.equal((await call(s.who, 'POST', `/api/events/${s.ev}/distribution/authorize`, authBody(s))).j.code, 'DESIGN_NOT_APPROVED');
    const d = await scenario({ approveList: false }); r = ok(await call(d.who, 'GET', `/api/events/${d.ev}/distribution`)); assert.deepEqual(r.blockers, ['اعتمد قائمة المدعوين أولاً']); assert.equal((await call(d.who, 'POST', `/api/events/${d.ev}/distribution/authorize`, authBody(d, { listHash: 'x' }))).j.code, 'LIST_NOT_APPROVED');
    assert.equal((await db.one('SELECT count(*) n FROM distribution_authorizations WHERE event_id IN (?,?)', s.ev, d.ev)).n, 0);
  });
  const A1 = await scenario(); let auth1;
  await t('only the signed-in customer authorizes; stale hashes, bad channels and bad schedules are refused', async () => {
    const U = `/api/events/${A1.ev}/distribution/authorize`;
    for (const who of ['anon', 'admin', 'des']) assert.equal((await call(who, 'POST', U, authBody(A1))).s, 401, who); assert.equal((await call('other', 'POST', U, authBody(A1))).s, 404);
    assert.equal((await call(A1.who, 'POST', U, authBody(A1, { listHash: 'e'.repeat(64) }))).j.code, 'LIST_CHANGED'); assert.equal((await call(A1.who, 'POST', U, authBody(A1, { designHash: 'e'.repeat(64) }))).j.code, 'DESIGN_CHANGED');
    assert.equal((await call(A1.who, 'POST', U, authBody(A1, { channels: [] }))).s, 400); assert.equal((await call(A1.who, 'POST', U, authBody(A1, { channels: ['telegram'] }))).s, 400);
    assert.equal((await call(A1.who, 'POST', U, authBody(A1, { mode: 'scheduled', scheduledAt: new Date(Date.now() - 1000).toISOString() }))).j.code, 'BAD_SCHEDULE'); assert.equal((await call(A1.who, 'POST', U, authBody(A1, { mode: 'scheduled' }))).j.code, 'BAD_SCHEDULE');
    const o = (await db.one('SELECT id FROM orders WHERE event_id=?', A1.ev)).id; ok(await call('admin', 'POST', `/api/admin/orders/${o}/login-as`)); assert.equal((await call('admin', 'POST', U, authBody(A1))).s, 403, 'viewing as the customer'); await call('admin', 'POST', '/api/auth/logout', { role: 'user' });
    assert.equal((await db.one('SELECT count(*) n FROM distribution_authorizations WHERE event_id=?', A1.ev)).n, 0);
  });
  await t('a changed guest list blocks authorization until it is approved again', async () => {
    ok(await call(A1.who, 'POST', `${A1.L}/guests`, { name: 'جديد', phone: '0565000009' })); assert.equal((await call(A1.who, 'POST', `/api/events/${A1.ev}/distribution/authorize`, authBody(A1))).j.code, 'LIST_CHANGED');
    const r = ok(await call(A1.who, 'GET', `/api/events/${A1.ev}/distribution`)); assert.equal(r.ready, false); const h = (await call(A1.who, 'GET', A1.L)).j.approval.currentHash; ok(await call(A1.who, 'POST', `${A1.L}/approve`, { listHash: h })); A1.listHash = h;
    assert.equal(ok(await call(A1.who, 'GET', `/api/events/${A1.ev}/distribution`)).ready, true);
  });
  await t('estimate: counts per channel (no contact / eligible) and the price comes from the admin-set unit prices', async () => {
    ok(await call('admin', 'PUT', '/api/admin/settings', { channelPriceSms: 0.25 })); const r = ok(await call(A1.who, 'GET', `/api/events/${A1.ev}/distribution`));
    assert.equal(r.counts.whatsapp.eligible, 4); assert.equal(r.counts.whatsapp.noContact, 1); assert.equal(r.counts.email.eligible, 1); assert.equal(r.unitPrices.sms, 0.25); assert.equal(r.design.versionNo, 1);
  });
  await t('authorize & send now: binds both snapshots, one batch, one delivery per guest and channel; a double click is one authorization', async () => {
    const U = `/api/events/${A1.ev}/distribution/authorize`; const r = ok(await call(A1.who, 'POST', U, authBody(A1))); auth1 = r; assert.equal(r.recipients, 8); assert.equal(r.replayed, false);
    const again = ok(await call(A1.who, 'POST', U, authBody(A1))); assert.equal(again.replayed, true); assert.equal(again.authorizationId, r.authorizationId);
    const a = await db.one('SELECT * FROM distribution_authorizations WHERE id=?', r.authorizationId); assert.equal(a.cost_estimate.total, 1); assert.equal(a.recipients.whatsapp.eligible, 4); assert.equal(a.authorized_by, 'customer:' + (await db.one('SELECT user_id u FROM events WHERE id=?', A1.ev)).u);
    assert.equal((await db.one('SELECT design_snapshot_id d, list_snapshot_id l FROM distribution_authorizations WHERE id=?', r.authorizationId)).l, (await db.one('SELECT id FROM guest_list_snapshots WHERE event_id=? ORDER BY version_no DESC LIMIT 1', A1.ev)).id);
    assert.equal((await db.one('SELECT count(*) n FROM guest_deliveries WHERE batch_id=?', r.batchId)).n, 8); assert.equal((await db.one('SELECT count(*) n FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id=?', A1.ev)).n, 4);
    assert.equal((await db.one("SELECT count(*) n FROM guest_deliveries WHERE batch_id=? AND delivery_status='NOT_PREPARED'", r.batchId)).n, 8, 'preparing happens in a background job');
  });
  await t('the background job walks every delivery through the delivery machine to QUEUED, with events and a clean audit', async () => {
    await tick(); const rows = await db.q('SELECT id,delivery_status FROM guest_deliveries WHERE authorization_id=?', auth1.authorizationId); assert.ok(rows.every(r => r.delivery_status === 'QUEUED'), JSON.stringify(rows));
    assert.equal((await db.one('SELECT status FROM distribution_batches WHERE id=?', auth1.batchId)).status, 'queued');
    for (const d of rows) { const h = await core.engine.history('delivery', 'gd:' + d.id); assert.deepEqual(h.map(x => x.to_state), ['READY', 'QUEUED']); assert.ok(h.every(x => x.actor === 'system')); assert.equal((await core.engine.current('delivery', 'gd:' + d.id)).state, d.delivery_status); }
    const ev = (await db.q("SELECT type, count(*) n FROM domain_events WHERE correlation_id=? GROUP BY type", `authorization:${auth1.authorizationId}`)).reduce((o, r) => ({ ...o, [r.type]: r.n }), {}); assert.equal(ev.DistributionAuthorized, 1); assert.equal(ev.DeliveryQueued, 8);
    assert.equal((await core.events.stats()).byStatus.dead || 0, 0); assert.equal((await db.one("SELECT count(*) n FROM jobs WHERE status='dead'")).n, 0);
    assert.equal((await db.one("SELECT count(*) n FROM guest_deliveries WHERE delivery_status IN ('SENDING','SENT','DELIVERED')")).n, 0, 'nothing is sent in this phase');
  });
  await t('the authorization is evidence: terms cannot be edited or deleted, and an admin cannot reactivate a revoked one', async () => {
    await assert.rejects(db.run("UPDATE distribution_authorizations SET channels='[\"email\"]'::jsonb WHERE id=?", auth1.authorizationId), /cannot change/); await assert.rejects(db.run('DELETE FROM distribution_authorizations WHERE id=?', auth1.authorizationId), /append-only/);
    await assert.rejects(db.run("UPDATE distribution_authorizations SET list_snapshot_id=1 WHERE id=?", auth1.authorizationId), /cannot change/);
  });
  await t('the same guest and channel is never queued twice for the same design; other channels still work', async () => {
    const r = await call(A1.who, 'POST', `/api/events/${A1.ev}/distribution/authorize`, authBody(A1, { channels: ['whatsapp'] })); assert.equal(r.s, 422); assert.equal(r.j.code, 'NOTHING_TO_SEND');
    const rv = ok(await call(A1.who, 'GET', `/api/events/${A1.ev}/distribution`)); assert.equal(rv.counts.whatsapp.alreadyQueued, 4);
  });
  let sched;
  await t('authorize & schedule: deliveries wait as SCHEDULED, a release job runs at the chosen time, then they are QUEUED', async () => {
    const at = new Date(Date.now() + 3600e3).toISOString(); sched = ok(await call(A1.who, 'POST', `/api/events/${A1.ev}/distribution/authorize`, authBody(A1, { channels: ['email'], mode: 'scheduled', scheduledAt: at }))); assert.equal(sched.recipients, 1);
    await tick(); assert.equal((await db.one('SELECT delivery_status s FROM guest_deliveries WHERE batch_id=?', sched.batchId)).s, 'SCHEDULED'); assert.equal((await db.one('SELECT status FROM distribution_batches WHERE id=?', sched.batchId)).status, 'scheduled');
    const job = await db.one("SELECT run_at, status FROM jobs WHERE idempotency_key=?", `rel:${sched.batchId}`); assert.equal(job.status, 'queued'); assert.ok(new Date(job.run_at) - Date.now() > 3000e3, 'not before the scheduled time');
    await tick(); assert.equal((await db.one('SELECT delivery_status s FROM guest_deliveries WHERE batch_id=?', sched.batchId)).s, 'SCHEDULED', 'still waiting');
    await db.run("UPDATE jobs SET run_at=now() WHERE idempotency_key=?", `rel:${sched.batchId}`); await tick(); assert.equal((await db.one('SELECT delivery_status s FROM guest_deliveries WHERE batch_id=?', sched.batchId)).s, 'QUEUED'); assert.equal((await db.one('SELECT status FROM distribution_batches WHERE id=?', sched.batchId)).status, 'queued');
  });
  await t('guests with a delivery in progress cannot be deleted (bulk or legacy endpoint) until the authorization is revoked', async () => {
    const g = (await call(A1.who, 'GET', A1.L)).j.guests[0]; assert.equal((await call(A1.who, 'POST', `${A1.L}/bulk`, { ids: [g.id], action: 'delete' })).s, 409); assert.equal((await call(A1.who, 'DELETE', `/api/guests/${g.id}`)).s, 409);
  });

  console.log('revocation');
  await t('revoking needs a reason; only the owner or an admin can; the second revoke is a no-op', async () => {
    const R = `/api/distribution/${auth1.authorizationId}/revoke`; assert.equal((await call(A1.who, 'POST', R, {})).s, 400); assert.equal((await call('other', 'POST', R, { reason: 'x' })).s, 404); assert.equal((await call('anon', 'POST', R, { reason: 'x' })).s, 401); assert.equal((await call('des', 'POST', R, { reason: 'x' })).s, 403);
    ok(await call(A1.who, 'POST', R, { reason: 'تغيّرت خطتنا' })); assert.equal((await db.one('SELECT status, revoke_reason r FROM distribution_authorizations WHERE id=?', auth1.authorizationId)).r, 'تغيّرت خطتنا'); assert.equal(ok(await call(A1.who, 'POST', R, { reason: 'مرة ثانية' })).already, true);
  });
  await t('revocation cancels every unsent delivery, keeps the history, and leaves other authorizations alone', async () => {
    await tick(); const st = await db.q('SELECT delivery_status s, count(*) n FROM guest_deliveries WHERE authorization_id=? GROUP BY 1', auth1.authorizationId); assert.deepEqual(st, [{ s: 'CANCELLED', n: 8 }]);
    assert.equal((await db.one('SELECT status FROM distribution_batches WHERE id=?', auth1.batchId)).status, 'cancelled'); const d = await db.one("SELECT id FROM guest_deliveries WHERE authorization_id=? LIMIT 1", auth1.authorizationId); assert.deepEqual((await core.engine.history('delivery', 'gd:' + d.id)).map(x => x.to_state), ['READY', 'QUEUED', 'CANCELLED']);
    assert.equal((await db.one('SELECT delivery_status s FROM guest_deliveries WHERE batch_id=?', sched.batchId)).s, 'QUEUED', 'the email authorization is untouched');
    assert.ok((await db.one("SELECT count(*) n FROM domain_events WHERE type='DistributionAuthorizationRevoked' AND aggregate_id=?", String(auth1.authorizationId))).n === 1);
  });
  await t('after revoking, the same request can be authorized again (cancelled deliveries are sendable)', async () => { const r = ok(await call(A1.who, 'POST', `/api/events/${A1.ev}/distribution/authorize`, authBody(A1))); assert.equal(r.replayed, false); assert.equal(r.recipients, 8); await tick(); });
  await t('revoking the DESIGN approval stops every authorization built on it (event-driven) and tells the customer', async () => {
    ok(await call(A1.who, 'POST', `/api/invitation-versions/${A1.versionId}/revoke`, { reason: 'خطأ في الموعد' })); await tick();
    const act = await db.one("SELECT count(*) n FROM distribution_authorizations WHERE event_id=? AND status='active'", A1.ev); assert.equal(act.n, 0);
    const bySys = await db.one("SELECT count(*) n FROM distribution_authorizations WHERE event_id=? AND revoked_by='system'", A1.ev); assert.equal(bySys.n, 2);
    assert.equal((await db.one("SELECT count(*) n FROM guest_deliveries d JOIN distribution_authorizations a ON a.id=d.authorization_id WHERE a.event_id=? AND d.delivery_status NOT IN ('CANCELLED')", A1.ev)).n, 0);
    assert.ok((await call(A1.who, 'GET', '/api/me/notifications')).j.some(n => n.kind === 'distribution_revoked')); const rv = ok(await call(A1.who, 'GET', `/api/events/${A1.ev}/distribution`)); assert.equal(rv.ready, false); assert.ok(rv.blockers.some(b => /تصميم/.test(b)));
    assert.equal((await call(A1.who, 'POST', `/api/events/${A1.ev}/distribution/authorize`, authBody(A1))).j.code, 'DESIGN_NOT_APPROVED');
  });
  await t('race: revoking before the background job runs means nothing is ever queued', async () => {
    const s = await scenario(); const r = ok(await call(s.who, 'POST', `/api/events/${s.ev}/distribution/authorize`, authBody(s))); ok(await call(s.who, 'POST', `/api/distribution/${r.authorizationId}/revoke`, { reason: 'تراجعت' })); await tick();
    const st = await db.q('SELECT delivery_status s, count(*) n FROM guest_deliveries WHERE authorization_id=? GROUP BY 1', r.authorizationId); assert.deepEqual(st, [{ s: 'CANCELLED', n: 6 }]);
    assert.equal((await db.one("SELECT count(*) n FROM domain_events WHERE type='DeliveryQueued' AND correlation_id=?", `authorization:${r.authorizationId}`)).n, 0, 'never queued');
    const g = (await call(s.who, 'GET', s.L)).j.guests[0]; ok(await call(s.who, 'POST', `${s.L}/bulk`, { ids: [g.id], action: 'delete' })); // history is final, so deleting is allowed again
  });
  await t('the delivery machine itself refuses to queue without a valid authorization (defence in depth)', async () => {
    const s = await scenario(); const r = ok(await call(s.who, 'POST', `/api/events/${s.ev}/distribution/authorize`, authBody(s, { mode: 'scheduled', scheduledAt: new Date(Date.now() + 7200e3).toISOString() }))); await tick();
    const d = await db.one('SELECT id FROM guest_deliveries WHERE authorization_id=? LIMIT 1', r.authorizationId); await assert.rejects(core.engine.transition('delivery', 'gd:' + d.id, 'QUEUED', { actor: { role: 'system' }, ctx: { authorizationValid: false } }), e => e.code === 'GUARD_FAILED');
    await assert.rejects(core.engine.transition('delivery', 'gd:' + d.id, 'QUEUED', { actor: { role: 'customer', id: 1 }, ctx: { authorizationValid: true } }), e => e.code === 'FORBIDDEN');
    ok(await call('admin', 'POST', `/api/distribution/${r.authorizationId}/revoke`, { reason: 'إجراء إداري' })); assert.equal((await call('admin', 'POST', `/api/distribution/${r.authorizationId}/revoke`, { reason: '' })).s, 200, 'already revoked');
    await tick(); assert.equal((await db.one("SELECT count(*) n FROM guest_deliveries WHERE authorization_id=? AND delivery_status='CANCELLED'", r.authorizationId)).n, 6); assert.ok((await call(s.who, 'GET', '/api/me/notifications')).j.some(n => n.kind === 'distribution_revoked' && /إجراء إداري/.test(n.text)));
    const adminRows = ok(await call('admin', 'GET', '/api/admin/distributions')); assert.ok(adminRows.some(x => x.id === r.authorizationId && x.status === 'revoked')); assert.equal((await call('des', 'GET', '/api/admin/distributions')).s, 403);
  });
  await t('admin revoke needs a reason when the authorization is still active', async () => {
    const s = await scenario(); const r = ok(await call(s.who, 'POST', `/api/events/${s.ev}/distribution/authorize`, authBody(s))); assert.equal((await call('admin', 'POST', `/api/distribution/${r.authorizationId}/revoke`, {})).s, 400); ok(await call('admin', 'POST', `/api/distribution/${r.authorizationId}/revoke`, { reason: 'سبب' }));
  });
  await t('"return for changes" is recorded and creates nothing', async () => {
    const s = await scenario(); assert.equal((await call(s.who, 'POST', `/api/events/${s.ev}/distribution/return`, {})).s, 400); ok(await call(s.who, 'POST', `/api/events/${s.ev}/distribution/return`, { comment: 'أضيفوا الوقت' }));
    assert.equal((await db.one("SELECT count(*) n FROM audit_logs WHERE action='distribution.returned' AND entity_ref=?", String(s.ev))).n, 1); assert.equal((await db.one('SELECT count(*) n FROM distribution_authorizations WHERE event_id=?', s.ev)).n, 0);
  });

  console.log('integrity');
  await t('an event with approvals or authorizations cannot be erased by an admin delete', async () => {
    const o = (await db.one('SELECT id FROM orders WHERE event_id=?', A1.ev)).id; const r = await call('admin', 'DELETE', `/api/admin/orders/${o}`); assert.equal(r.s, 409); assert.ok(await db.one('SELECT 1 x FROM events WHERE id=?', A1.ev));
  });
  await t('delivery read-model always equals the machine; no dead jobs or events anywhere', async () => {
    const bad = await db.q("SELECT d.id FROM guest_deliveries d LEFT JOIN machine_states m ON m.machine='delivery' AND m.aggregate_id='gd:'||d.id WHERE d.delivery_status <> COALESCE(m.state,'NOT_PREPARED')"); assert.deepEqual(bad, []);
    // this suite runs with no sending provider on purpose; on a slow machine the retries have time to run out, which is correct. Any other dead job is a fault.
    const dead = await db.q("SELECT type, last_error FROM jobs WHERE status='dead' AND COALESCE(last_error,'') NOT LIKE 'Provider for % is not configured' LIMIT 6");
    assert.deepEqual(dead, []); assert.equal((await core.events.stats()).byStatus.dead || 0, 0);
  });
  await t('page routes: the send page needs sign-in', async () => {
    assert.equal((await call('anon', 'GET', `/distribute/${A1.ev}`)).s, 302); const p = await call(A1.who, 'GET', `/distribute/${A1.ev}`); assert.equal(p.s, 200); assert.match(p.j, /distribute\.js/);
  });

  console.log(`\n${passed} checks passed`);
  srv.close(); await db.close(); await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
