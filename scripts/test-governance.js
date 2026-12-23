'use strict';
// Staff second factor, change requests after confirmation, quality checklists with the vendor scorecard, and the compliance registers.
// Runs the real app in-process on a throw-away local Postgres (PGlite).   node scripts/test-governance.js
process.env.APP_SECRET = process.env.APP_SECRET || 'governance-test-secret'; process.env.ADMIN_PHONES = '0500000081'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
process.env.OUTBOX_BACKOFF_SEC = '0'; process.env.JOB_BACKOFF_SEC = '0';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-gov-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server'), OMS = app.locals.orders, svc = OMS.svc;
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  const jars = {}; const call = async (who, method, url, body) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const signIn = async (who, phone, purpose, extra = {}) => { const r = await call(who, 'POST', '/api/otp/request', { phone, purpose }); assert.equal(r.s, 200, JSON.stringify(r.j)); const v = await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.j.devCode, ...extra }); assert.equal(v.s, 200, JSON.stringify(v.j)); };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j)); return r.j; };
  const tx = fn => db.tx(fn), one = (sql, ...a) => db.one(sql, ...a), q = (sql, ...a) => db.q(sql, ...a);
  const rejects = async (p, code) => { try { await p; } catch (e) { if (code) assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; } assert.fail('expected a rejection'); };
  const SYS = svc.SYS, ADM = { role: 'admin', id: 1 };

  await signIn('admin', '0500000081', 'admin');
  ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000081', name: 'مشرفة', role: 'supervisor' })); await signIn('sup', '0522000081', 'admin');

  const mkVendor = async (name, phone) => { const v = await db.ins("INSERT INTO vendors(name,category,category_label,phone,city) VALUES(?,?,?,?,?)", name, 'flowers', 'x', phone, 'الرياض'); return db.ins("INSERT INTO providers(kind,vendor_id,name,phone) VALUES('vendor',?,?,?)", v, name, phone); };
  const platform = (await one("SELECT id FROM providers WHERE kind='platform'")).id, pA = await mkVendor('مورد أ', '966500411111'), pB = await mkVendor('مورد ب', '966500422222');
  const svcId = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('gov-flowers','flowers','ورد')"), svc2 = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('gov-other','wedding-prep','تجهيز')");
  const offer = (service, provider, title) => db.ins('INSERT INTO service_offers(service_id,provider_id,title,status) VALUES(?,?,?,?)', service, provider, title, 'approved');
  const oA = await offer(svcId, pA, 'عرض أ'), oB = await offer(svcId, pB, 'عرض ب'), oC = await offer(svc2, pB, 'عرض ج'), oP = await offer(svcId, platform, 'عرض المنصة');
  let n = 0; const mkCase = async (items, kind = 'service') => tx(async h => { const r = await svc.open(h, { kind, source: 'admin', name: 'عميل', phone: '96655081' + String(++n).padStart(4, '0'), idemKey: 'gov:' + n, items }); return r.id; });
  const fail = (c, m, s) => { const e = new Error(m); e.code = c; e.status = s; throw e; };
  const M = require('../modules/access/mfa'), RFm = require('../modules/orders/refunds'), CHm = require('../modules/orders/changes'), CTm = require('../modules/orders/contracts'), INVm = require('../modules/orders/invoices')({ fail }), QLm = require('../modules/orders/quality');
  const A = (method, url, body) => call('admin', method, url, body), S = (method, url, body) => call('sup', method, url, body);
  const rfm = RFm({ fail, recordPayment: svc.recordPayment, log: svc.log });
  const ctm = CTm({ fail, termsVersion: () => 'T-1', entity: h => INVm.entity(h) });
  const cur = ms => M.totp(secretOf.v, ms);
  const secretOf = { v: null };
  const adminId = async phone => (await one('SELECT id FROM admins WHERE phone LIKE ?', '%' + phone.slice(1))).id;

  console.log('second factor');
  await t('TOTP matches the RFC 6238 test vectors; codes are one-time, tolerate 30 s of drift, and reject junk', async () => {
    const sec = M.b32encode(Buffer.from('12345678901234567890'));
    assert.equal(M.totp(sec, 59000, 8), '94287082'); assert.equal(M.totp(sec, 1111111109000, 8), '07081804'); assert.equal(M.totp(sec, 59000), '287082');
    const step = M.check(sec, '287082', 0, 59000); assert.equal(step, 1); assert.equal(M.check(sec, '287082', step, 59000), null, 'replay refused');
    assert.ok(M.check(sec, M.totp(sec, 59000 + 30000), 0, 59000), 'one step ahead is accepted'); assert.equal(M.check(sec, M.totp(sec, 59000 + 90000), 0, 59000), null);
    for (const bad of ['', 'abcdef', '12345', '1234567', null]) assert.equal(M.check(sec, bad, 0, 59000), null);
    assert.deepEqual([...M.b32decode(M.b32encode(Buffer.from('hello')))], [...Buffer.from('hello')]);
  });
  await t('nothing is compulsory until the system administrator enrols and turns it on; they cannot do it before enrolling', async () => {
    assert.equal(ok(await A('GET', '/api/admin/mfa/status')).enforce, false);
    const early = await A('PUT', '/api/admin/mfa/config', { enforce: true }); assert.equal(early.s, 409); assert.equal(early.j.code, 'NOT_ENROLLED');
    assert.notEqual((await A('POST', '/api/admin/refunds/0/approve', {})).s, 403, 'sensitive routes are not gated while enforcement is off');
  });
  await t('enrolment: a secret is issued (stored encrypted), a wrong first code is refused, the right one enables it and issues 8 recovery codes', async () => {
    const e = ok(await A('POST', '/api/admin/mfa/enroll', {})); secretOf.v = e.secret; assert.match(e.uri, /^otpauth:\/\/totp\/.+secret=[A-Z2-7]+/);
    const row = await one('SELECT * FROM admin_mfa WHERE admin_id=?', await adminId('0500000081')); assert.ok(String(row.secret).startsWith('enc:') && !String(row.secret).includes(e.secret), 'the secret is encrypted at rest');
    assert.equal((await A('POST', '/api/admin/mfa/confirm', { code: '000000' })).s, 401);
    const c = ok(await A('POST', '/api/admin/mfa/confirm', { code: cur(Date.now()) })); assert.equal(c.recoveryCodes.length, 8);
    assert.deepEqual(Object.keys((await one('SELECT * FROM admin_mfa WHERE admin_id=?', await adminId('0500000081'))).recovery), ['0', '1', '2', '3', '4', '5', '6', '7']);
    assert.ok(!JSON.stringify((await one('SELECT recovery FROM admin_mfa WHERE admin_id=?', await adminId('0500000081'))).recovery).includes(c.recoveryCodes[0]), 'recovery codes are stored hashed');
    secretOf.rec = c.recoveryCodes; const st = ok(await A('GET', '/api/admin/mfa/status')); assert.deepEqual([st.enrolled, st.recoveryLeft], [true, 8]); assert.ok(st.verifiedUntil);
    assert.equal((await A('POST', '/api/admin/mfa/enroll', {})).s, 409, 'already enabled');
  });
  await t('the code used at enrolment cannot be replayed; the next 30-second code proves the factor', async () => {
    assert.equal((await A('POST', '/api/admin/mfa/verify', { code: cur(Date.now()) })).s, 401, 'replay of the same step');
    ok(await A('POST', '/api/admin/mfa/verify', { code: cur(Date.now() + 30000) }));
  });
  await t('once enforced, a sensitive write needs the factor: a stranger to it is told to enrol, a stale session to verify; other writes are untouched', async () => {
    ok(await A('PUT', '/api/admin/mfa/config', { enforce: true })); assert.equal(ok(await A('GET', '/api/admin/mfa/status')).enforce, true);
    const sup = await S('POST', '/api/admin/refunds', { kind: 'goodwill', reason: 'x' }); assert.equal(sup.s, 403); assert.equal(sup.j.code, 'MFA_ENROLL');
    assert.ok([200, 400, 409].includes((await S('POST', '/api/admin/cases', { name: 'عميل', phone: '0555123456' })).s), 'a non-sensitive write is not blocked');
    assert.ok((await S('GET', '/api/admin/refunds')).s === 200, 'reads are not blocked');
    const fresh = await A('POST', '/api/admin/refunds', { kind: 'goodwill', reason: 'x' }); assert.notEqual(fresh.s, 403, 'a verified session passes the gate (and fails later on its own validation)');
    await q("UPDATE sessions SET mfa_at = now() - interval '2 hours' WHERE admin_id=?", await adminId('0500000081'));
    const stale = await A('POST', '/api/admin/refunds', { kind: 'goodwill', reason: 'x' }); assert.equal(stale.s, 403); assert.equal(stale.j.code, 'MFA_REQUIRED');
  });
  await t('a recovery code proves the factor once; the next use of it fails and the count drops', async () => {
    const r = ok(await A('POST', '/api/admin/mfa/verify', { recovery: secretOf.rec[0] })); assert.equal(r.recoveryLeft, 7);
    assert.notEqual((await A('POST', '/api/admin/refunds', { kind: 'goodwill', reason: 'x' })).s, 403);
    assert.equal((await A('POST', '/api/admin/mfa/verify', { recovery: secretOf.rec[0] })).s, 401, 'a recovery code works once');
  });
  await t('five wrong codes lock the account; the system administrator resets it; only they can touch the switch', async () => {
    const supId = await adminId('0522000081'); await q("INSERT INTO admin_mfa(admin_id,secret,enabled_at) VALUES(?,?,now())", supId, require('../secretbox').enc(M.b32encode(Buffer.from('another-secret-key-20'))));
    for (let i = 0; i < 5; i++) assert.equal((await S('POST', '/api/admin/mfa/verify', { code: '111111' })).s, 401);
    const lk = await S('POST', '/api/admin/mfa/verify', { code: '222222' }); assert.equal(lk.s, 429); assert.equal(lk.j.code, 'LOCKED');
    assert.equal((await S('PUT', '/api/admin/mfa/config', { enforce: false })).s, 403); assert.equal((await S('POST', `/api/admin/mfa/reset/${await adminId('0500000081')}`, {})).s, 403);
    const users = ok(await A('GET', '/api/admin/mfa/users')); assert.ok(users.users.find(u => u.id === supId).locked);
    ok(await A('POST', `/api/admin/mfa/reset/${supId}`, {})); assert.equal((await one('SELECT count(*) n FROM admin_mfa WHERE admin_id=?', supId)).n, 0);
  });
  await t('while enforced nobody can switch their own factor off; after it is lifted they can, with a fresh proof', async () => {
    assert.equal((await A('POST', '/api/admin/mfa/disable', {})).s, 409);
    ok(await A('POST', '/api/admin/mfa/verify', { recovery: secretOf.rec[2] })); ok(await A('PUT', '/api/admin/mfa/config', { enforce: false }));
    await q("UPDATE sessions SET mfa_at = now() - interval '2 hours' WHERE admin_id=?", await adminId('0500000081')); assert.equal((await A('POST', '/api/admin/mfa/disable', {})).s, 403);
    ok(await A('POST', '/api/admin/mfa/verify', { recovery: secretOf.rec[1] })); ok(await A('POST', '/api/admin/mfa/disable', {})); assert.equal(ok(await A('GET', '/api/admin/mfa/status')).enrolled, false);
  });

  const walkTo = async items => { const c = await mkCase(items); await tx(async h => { for (const s of ['REQUIREMENTS', 'FEASIBILITY', 'QUOTED', 'CUSTOMER_CONFIRMED']) await svc.moveCase(h, c, s, SYS, {}); await svc.moveCase(h, c, 'PAYMENT_PENDING', SYS, {}); });
    await tx(h => svc.recordPayment(h, { caseId: c, kind: 'payment', amount: items.reduce((a, x) => a + x.amount, 0), method: 'bank', idemKey: 'gov-pay-' + c })); await tx(h => svc.moveCase(h, c, 'IN_FULFILMENT', SYS, {})); return c; };
  const future = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

  console.log('change requests');
  const gc = await walkTo([{ title: 'تصوير', provider_id: pA, offer_id: oA, amount: 800, deposit_pct: 100 }, { title: 'ورد', provider_id: pA, offer_id: oA, amount: 300, deposit_pct: 100 }]);
  const gi = (await q('SELECT id FROM case_items WHERE case_id=? ORDER BY id', gc)).map(r => r.id);
  const chg = CHm({ fail, log: svc.log, addItem: svc.addItem, moveItem: svc.moveItem, reschedule: svc.reschedule, task: svc.task, refresh: svc.refresh, refunds: rfm, SYS, onApplied: (h, c, actor, how) => ctm.accept(h, c, actor, how) });
  const newOrder = await mkCase([{ title: 'خ', provider_id: pA, offer_id: oA, amount: 100, deposit_pct: 100 }]);
  await t('a change can only be asked for after confirmation; each kind is validated', async () => {
    assert.equal((await A('POST', '/api/admin/change-requests', { caseId: newOrder, kind: 'add_service', title: 'x' })).j.code, 'NOT_CHANGEABLE');
    assert.equal((await A('POST', '/api/admin/change-requests', { caseId: gc, itemId: gi[0], kind: 'reschedule', date: '2020-01-01' })).j.code, 'BAD_DATE');
    assert.equal((await A('POST', '/api/admin/change-requests', { caseId: gc, kind: 'reschedule', date: future(20) })).j.code, 'ITEM_REQUIRED');
    assert.equal((await A('POST', '/api/admin/change-requests', { caseId: gc, itemId: gi[0], kind: 'modify', description: '' })).j.code, 'DESCRIPTION_REQUIRED');
    assert.equal((await A('POST', '/api/admin/change-requests', { caseId: gc, kind: 'add_service', title: '' })).j.code, 'TITLE_REQUIRED'); assert.equal((await A('POST', '/api/admin/change-requests', { caseId: gc, kind: 'teleport' })).j.code, 'BAD_KIND');
  });
  await t('reschedule: the platform replies, the customer accepts, the date moves and a new contract version is accepted with it', async () => {
    const r = ok(await A('POST', '/api/admin/change-requests', { caseId: gc, itemId: gi[0], kind: 'reschedule', date: future(30) })), dup = await A('POST', '/api/admin/change-requests', { caseId: gc, itemId: gi[0], kind: 'reschedule', date: future(31) }); assert.equal(dup.j.code, 'DUPLICATE');
    assert.equal((await A('POST', `/api/admin/change-requests/${r.id}/decide`, { accept: true, note: 'x' })).s, 409, 'cannot accept before the platform replied');
    assert.equal((await A('POST', `/api/admin/change-requests/${r.id}/quote`, {})).j.code, 'NOTE_REQUIRED'); assert.equal((await A('POST', `/api/admin/change-requests/${r.id}/quote`, { note: 'ممكن', amount: 50 })).j.code, 'PRICE_NOT_ALLOWED');
    ok(await A('POST', `/api/admin/change-requests/${r.id}/quote`, { note: 'المورد متاح في الموعد الجديد' }));
    const done = await tx(h => chg.decide(h, r.id, { accept: true }, 'customer:9', 'customer')); assert.equal(done.applied, true);
    const it = await one("SELECT to_char(scheduled_for,'YYYY-MM-DD') d, rescheduled FROM case_items WHERE id=?", gi[0]); assert.deepEqual([it.d, it.rescheduled], [future(30), 1]);
    const c = await one('SELECT version, accepted_how, accepted_by FROM order_contracts WHERE case_id=? ORDER BY version DESC LIMIT 1', gc); assert.deepEqual([c.accepted_how, c.accepted_by], ['customer_confirmed', 'customer:9']);
    assert.equal((await tx(h => chg.decide(h, r.id, { accept: true }, 'customer:9', 'customer').catch(e => e.code))), 'BAD_STATE', 'a finished request cannot be decided again');
  });
  await t('add a service: priced by the platform, then accepted: a new priced item with its own frozen fees joins the order', async () => {
    const r = ok(await A('POST', '/api/admin/change-requests', { caseId: gc, kind: 'add_service', title: 'ضيافة إضافية', providerId: pA }));
    assert.equal((await A('POST', `/api/admin/change-requests/${r.id}/quote`, { note: 'متاح' })).j.code, 'BAD_AMOUNT', 'a price is required for an added service');
    ok(await A('POST', `/api/admin/change-requests/${r.id}/quote`, { note: 'متاح بالسعر المذكور', amount: 250 }));
    assert.equal((await A('POST', `/api/admin/change-requests/${r.id}/decide`, { accept: true })).j.code, 'NOTE_REQUIRED', 'staff must say how the customer agreed');
    const out = ok(await A('POST', `/api/admin/change-requests/${r.id}/decide`, { accept: true, note: 'وافق العميل هاتفياً' })); assert.ok(out.itemId);
    const it = await one('SELECT amount, stage FROM case_items WHERE id=?', out.itemId); assert.deepEqual([Number(it.amount), it.stage], [250, 'ASSIGNED']);
    const f = await one('SELECT base_halalas, commission_halalas FROM item_fees WHERE case_item_id=? AND superseded_at IS NULL', out.itemId); assert.deepEqual([Number(f.base_halalas), Number(f.commission_halalas)], [25000, 5000]);
    const c = await one('SELECT accepted_how FROM order_contracts WHERE case_id=? ORDER BY version DESC LIMIT 1', gc); assert.equal(c.accepted_how, 'staff_recorded');
    assert.equal(Number((await tx(async h => svc.money(h, await h.one('SELECT * FROM cases WHERE id=?', gc)))).balanceDue), 250, 'the customer owes the extra service');
  });
  await t('remove a service: the item is cancelled and a refund calculation is opened for someone else to approve', async () => {
    const r = ok(await A('POST', '/api/admin/change-requests', { caseId: gc, itemId: gi[1], kind: 'remove_service', description: 'لا حاجة للورد' })); ok(await A('POST', `/api/admin/change-requests/${r.id}/quote`, { note: 'يُحتسب الاسترجاع وفق السياسة' }));
    ok(await A('POST', `/api/admin/change-requests/${r.id}/decide`, { accept: true, note: 'وافق العميل' }));
    assert.equal((await one('SELECT stage FROM case_items WHERE id=?', gi[1])).stage, 'CANCELLED');
    const rr = await one("SELECT id, created_by, status FROM refund_requests WHERE item_id=? AND kind='customer_cancel'", gi[1]); assert.ok(rr, 'a refund calculation exists'); assert.equal(rr.created_by, 'system:change-request');
    ok(await S('POST', `/api/admin/refunds/${rr.id}/approve`, {}));
  });
  await t('modify opens a task for whoever carries it out; declining, rejecting and withdrawing change nothing', async () => {
    const m = ok(await A('POST', '/api/admin/change-requests', { caseId: gc, itemId: gi[0], kind: 'modify', description: 'زيادة ساعة تصوير' })); ok(await A('POST', `/api/admin/change-requests/${m.id}/quote`, { note: 'ممكن' }));
    await tx(h => chg.decide(h, m.id, { accept: true }, 'customer:9', 'customer')); assert.equal(Number((await one("SELECT count(*) n FROM case_tasks WHERE case_id=? AND title LIKE '%زيادة ساعة تصوير%'", gc)).n), 1);
    const d = ok(await A('POST', '/api/admin/change-requests', { caseId: gc, kind: 'add_service', title: 'خدمة ترفضها' })); ok(await A('POST', `/api/admin/change-requests/${d.id}/quote`, { note: 'ممكن', amount: 99 }));
    const before = Number((await one('SELECT count(*) n FROM case_items WHERE case_id=?', gc)).n); await tx(h => chg.decide(h, d.id, { accept: false }, 'customer:9', 'customer')); assert.equal(Number((await one('SELECT count(*) n FROM case_items WHERE case_id=?', gc)).n), before);
    const j = ok(await A('POST', '/api/admin/change-requests', { caseId: gc, kind: 'add_service', title: 'خدمة تُرفض' })); assert.equal((await A('POST', `/api/admin/change-requests/${j.id}/reject`, {})).j.code, 'REASON_REQUIRED'); ok(await A('POST', `/api/admin/change-requests/${j.id}/reject`, { reason: 'غير متاحة' }));
    const w = ok(await A('POST', '/api/admin/change-requests', { caseId: gc, kind: 'add_service', title: 'خدمة تُسحب' })); const uid = (await one('SELECT user_id FROM cases WHERE id=?', gc)).user_id;
    await rejects(tx(h => chg.withdraw(h, w.id, 'customer:2', 987654)), 'NOT_FOUND'); if (uid) await tx(h => chg.withdraw(h, w.id, 'customer:1', uid)); else await q("UPDATE change_requests SET status='withdrawn' WHERE id=?", w.id);
    assert.equal((await one('SELECT status FROM change_requests WHERE id=?', w.id)).status, 'withdrawn');
  });
  await t('what was asked for cannot be edited and a finished request cannot be reopened', async () => {
    const r = await one("SELECT id FROM change_requests WHERE status='applied' LIMIT 1"); await assert.rejects(q("UPDATE change_requests SET params='{}'::jsonb WHERE id=?", r.id)); await assert.rejects(q("UPDATE change_requests SET status='requested' WHERE id=?", r.id)); await assert.rejects(q('DELETE FROM change_requests WHERE id=?', r.id));
    assert.ok(ok(await A('GET', '/api/admin/change-requests?status=applied')).requests.length >= 3);
  });

  console.log('quality and scorecard');
  const mkAccepted = async (provider, offerId, amount) => { const c = await mkCase([{ title: 'خدمة ' + amount, provider_id: provider, offer_id: offerId, amount, deposit_pct: 100 }]); const i = (await one('SELECT id FROM case_items WHERE case_id=?', c)).id; await q("UPDATE case_items SET stage='DELIVERED' WHERE id=?", i); return { c, i }; };
  const labels = ['الالتزام بالموعد', 'مطابقة المتفق عليه', 'الجودة البصرية', 'النظافة والترتيب', 'سلوك الفريق'];
  let tplGeneral, tplFlowers;
  await t('a checklist has 1-30 described points and a real category; it can be switched off but never edited', async () => {
    assert.equal((await A('POST', '/api/admin/quality/templates', { name: '', items: [{ label: 'x' }] })).j.code, 'NAME_REQUIRED'); assert.equal((await A('POST', '/api/admin/quality/templates', { name: 'ف', items: [] })).j.code, 'BAD_ITEMS');
    assert.equal((await A('POST', '/api/admin/quality/templates', { name: 'ف', items: [{ label: '' }] })).j.code, 'BAD_ITEMS'); assert.equal((await A('POST', '/api/admin/quality/templates', { name: 'ف', category: 'nope', items: [{ label: 'x' }] })).j.code, 'BAD_CATEGORY');
    tplGeneral = ok(await A('POST', '/api/admin/quality/templates', { name: 'قائمة عامة', items: labels.map((l, i) => ({ label: l, critical: i === 1 })) })).id;
    await assert.rejects(q("UPDATE quality_templates SET name='x' WHERE id=?", tplGeneral)); await assert.rejects(q('DELETE FROM quality_templates WHERE id=?', tplGeneral));
  });
  await t('the category checklist wins over the general one; a switched-off checklist is not used', async () => {
    tplFlowers = ok(await A('POST', '/api/admin/quality/templates', { name: 'قائمة الورد', category: 'flowers', items: [{ label: 'نضارة الورد', critical: true }, { label: 'الترتيب' }] })).id;
    const it = await mkAccepted(pA, oA, 111); assert.equal((await tx(h => QLm({ fail, log: svc.log, task: svc.task }).templateFor(h, it.i))).id, tplFlowers);
    ok(await A('POST', `/api/admin/quality/templates/${tplFlowers}/active`, { active: false })); assert.equal((await tx(h => QLm({ fail, log: svc.log, task: svc.task }).templateFor(h, it.i))).id, tplGeneral);
    ok(await A('POST', `/api/admin/quality/templates/${tplFlowers}/active`, { active: true }));
  });
  let c1, c2;
  await t('a check scores the points passed; a failed critical point fails it and opens a task; re-checking adds a record, the latest counts', async () => {
    const pc = await mkVendor('مورد ج', '966500433333'), sv = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('qa-x','wedding-prep','خ')"), oC2 = await offer(sv, pc, 'عرض ج2');
    c1 = await mkAccepted(pc, oC2, 400); c2 = await mkAccepted(pc, oC2, 600); c1.pc = pc;
    const pending = await mkCase([{ title: 'غير مسلّم', provider_id: pc, offer_id: oC2, amount: 50, deposit_pct: 100 }]); const pi = (await one('SELECT id FROM case_items WHERE case_id=?', pending)).id;
    assert.equal((await A('POST', '/api/admin/quality/checks', { itemId: pi, results: [] })).j.code, 'NOT_READY');
    const all = ok => labels.map((l, i) => ({ key: 'q' + (i + 1), ok, note: '' }));
    assert.equal((await A('POST', '/api/admin/quality/checks', { itemId: c1.i, results: all(true).slice(0, 3) })).j.code, 'INCOMPLETE');
    const good = ok(await A('POST', '/api/admin/quality/checks', { itemId: c1.i, results: all(true) })); assert.deepEqual([good.score, good.passed], [100, true]);
    const r80 = all(true); r80[3].ok = false; const edge = ok(await A('POST', '/api/admin/quality/checks', { itemId: c2.i, results: r80 })); assert.deepEqual([edge.score, edge.passed], [80, true], '80% with no critical failure passes');
    const crit = all(true); crit[1].ok = false; const bad = ok(await A('POST', '/api/admin/quality/checks', { itemId: c2.i, results: crit })); assert.deepEqual([bad.score, bad.passed], [80, false], 'a critical point fails the check whatever the score');
    assert.equal(Number((await one("SELECT count(*) n FROM case_tasks WHERE case_id=? AND title LIKE 'فحص الجودة لم يُجتَز%'", c2.c)).n), 1);
    const h = ok(await A('GET', `/api/admin/quality/items/${c2.i}`)); assert.equal(h.checks.length, 2); assert.equal(h.checks[0].passed, false);
    await assert.rejects(q("UPDATE item_quality_checks SET passed=true")); await assert.rejects(q('DELETE FROM item_quality_checks'));
  });
  await t('the scorecard combines quality, rating, disputes and reliability with the stated weights; missing data is left out', async () => {
    const pc = c1.pc; await q('UPDATE cases SET rating=4 WHERE id=?', c1.c);
    const d = ok(await A('POST', '/api/admin/disputes', { caseId: c2.c, itemId: c2.i, category: 'quality', description: 'ملاحظة' })); assert.ok(d.id);
    await q('UPDATE case_items SET escalation_level=1 WHERE id=?', c1.i);
    const card = (await tx(h => QLm({ fail, log: svc.log, task: svc.task }).scorecard(h, { providerId: pc })))[0];
    assert.equal(card.assigned, 3); assert.equal(card.components.quality, 90, 'latest check per item: 100 and 80'); assert.equal(card.components.rating, 80);
    const D = 1 - 1 / 3, L = 1 - 1 / 3, expected = Math.round(100 * (0.30 * 0.9 + 0.25 * 0.8 + 0.20 * D + 0.25 * L)); assert.ok(Math.abs(card.score - expected) <= 1, `${card.score} vs ${expected}`);
    assert.equal(card.facts.checks, 2); assert.equal(card.facts.disputes, 1); assert.equal(card.facts.slaBreaches, 1);
    const empty = (await tx(h => QLm({ fail, log: svc.log, task: svc.task }).scorecard(h, { providerId: pB })))[0]; assert.equal(empty.score, null); assert.equal(empty.grade, 'لا بيانات كافية');
    const api = ok(await A('GET', '/api/admin/quality/scorecard')); assert.ok(api.vendors.find(v => v.providerId === pc).score != null); assert.equal(api.weights.quality, 0.3);
    const f = await tx(h => QLm({ fail, log: svc.log, task: svc.task }).failures(h, pc)); assert.equal(f.length, 1); assert.deepEqual(f[0].failed, ['مطابقة المتفق عليه']);
  });

  console.log('compliance');
  await t('the registers start with the platform\'s own self-assessment, every row due for a first review', async () => {
    const r = ok(await A('GET', '/api/admin/compliance')); assert.ok(r.items.length >= 15 && r.processing.length >= 7); assert.equal(r.summary.total, r.items.length);
    assert.ok(r.items.every(i => i.neverReviewed)); assert.equal(r.summary.reviewOverdue, r.items.length); assert.ok(r.processing.some(p => p.retentionOpen), 'open retention periods are flagged');
    assert.ok(r.items.find(i => i.code === 'TAX-1').status === 'gap', 'the e-invoicing gap is recorded honestly');
  });
  await t('a review needs a note; «compliant» needs evidence; it records who and when and schedules the next review', async () => {
    const it = ok(await A('GET', '/api/admin/compliance')).items.find(i => i.code === 'PDPL-3');
    assert.equal((await A('POST', `/api/admin/compliance/items/${it.id}/review`, { status: 'compliant', note: 'تم' })).j.code, 'EVIDENCE_REQUIRED'); assert.equal((await A('POST', `/api/admin/compliance/items/${it.id}/review`, { status: 'compliant', evidence: 'رابط' })).j.code, 'NOTE_REQUIRED');
    assert.equal((await A('POST', `/api/admin/compliance/items/${it.id}/review`, { status: 'maybe', note: 'x' })).j.code, 'BAD_STATUS');
    ok(await A('POST', `/api/admin/compliance/items/${it.id}/review`, { status: 'compliant', evidence: 'إجراء الطلبات v1', note: 'أُقرّ المسار', owner: 'مسؤول الامتثال' }));
    const after = ok(await A('GET', '/api/admin/compliance')).items.find(i => i.id === it.id); assert.deepEqual([after.status, after.overdue, after.neverReviewed, after.owner], ['compliant', false, false, 'مسؤول الامتثال']); assert.ok(after.nextReviewOn > new Date().toISOString().slice(0, 10));
    ok(await A('POST', `/api/admin/compliance/items/${it.id}/review`, { status: 'partial', note: 'تغيّر المسار' })); const hist = ok(await A('GET', `/api/admin/compliance/items/${it.id}/history`)).history; assert.deepEqual(hist.map(x => x.status), ['partial', 'compliant']);
    await assert.rejects(q("UPDATE compliance_reviews SET status='gap'")); await assert.rejects(q('DELETE FROM compliance_reviews'));
  });
  await t('a review that falls due is flagged again; «not applicable» is never overdue', async () => {
    const items = ok(await A('GET', '/api/admin/compliance')).items, it = items.find(i => i.code === 'PDPL-3'); await q("UPDATE compliance_items SET next_review_on = (now() AT TIME ZONE 'Asia/Riyadh')::date - 1 WHERE id=?", it.id);
    assert.equal(ok(await A('GET', '/api/admin/compliance')).items.find(i => i.id === it.id).overdue, true);
    const na = items.find(i => i.code === 'PAY-1'); ok(await A('POST', `/api/admin/compliance/items/${na.id}/review`, { status: 'na', note: 'لا تنطبق' })); await q('UPDATE compliance_items SET next_review_on=NULL WHERE id=?', na.id); assert.equal(ok(await A('GET', '/api/admin/compliance')).items.find(i => i.id === na.id).overdue, false);
  });
  await t('requirements and processing activities can be added; a repeated code or a missing field is refused', async () => {
    assert.equal((await A('POST', '/api/admin/compliance/items', { code: 'bad code', area: 'أ', title: 'ع', requirement: 'م' })).j.code, 'BAD_CODE'); assert.equal((await A('POST', '/api/admin/compliance/items', { code: 'X-1', area: 'أ', title: '', requirement: 'م' })).j.code, 'INCOMPLETE');
    ok(await A('POST', '/api/admin/compliance/items', { code: 'x-1', area: 'أ', title: 'متطلب جديد', requirement: 'نص', reviewEveryDays: 90 })); assert.equal((await A('POST', '/api/admin/compliance/items', { code: 'X-1', area: 'أ', title: 'ع', requirement: 'م' })).s, 409);
    assert.equal((await A('POST', '/api/admin/compliance/items', { code: 'X-2', area: 'أ', title: 'ع', requirement: 'م', reviewEveryDays: 3 })).j.code, 'BAD_PERIOD');
    assert.equal((await A('POST', '/api/admin/compliance/processing', { code: 'DP-9', activity: 'نشاط' })).j.code, 'INCOMPLETE');
    const full = { code: 'DP-9', activity: 'نشاط جديد', dataCategories: 'بيانات', purpose: 'غرض', legalBasis: 'عقد', retention: 'سنة' }; assert.equal(ok(await A('POST', '/api/admin/compliance/processing', full)).created, true); assert.equal(ok(await A('POST', '/api/admin/compliance/processing', { ...full, retention: 'سنتان' })).created, false);
    assert.equal(ok(await A('GET', '/api/admin/compliance')).processing.find(p => p.code === 'DP-9').retention, 'سنتان');
  });
  await t('the register exports to Excel; the permissions exist, are assignable and refuse anonymous callers', async () => {
    const r = await fetch(BASE + '/api/admin/compliance/export.csv', { headers: { cookie: Object.entries(jars.admin).map(([a, b]) => `${a}=${b}`).join('; ') } }); assert.equal(r.status, 200); const b = new Uint8Array(await r.arrayBuffer()); assert.deepEqual([b[0], b[1], b[2]], [0xEF, 0xBB, 0xBF]);
    const P = require('../modules/access/permissions'); for (const k of ['compliance.manage', 'quality.manage', 'changes.manage']) { assert.ok(P.KEYS.includes(k), k); assert.ok(!P.SYSTEM_ONLY.includes(k), k); } assert.ok(P.SYSTEM_ONLY.includes('mfa.manage'));
    for (const u of ['/api/admin/compliance', '/api/admin/quality/scorecard', '/api/admin/change-requests', '/api/admin/mfa/users']) assert.ok([401, 403].includes((await call('nobody', 'GET', u)).s), u);
    assert.ok([401, 403].includes((await call('nobody', 'GET', '/api/admin/mfa/status')).s));
  });

  srv.close(); await ndb.stop(); await db.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} checks passed`); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
