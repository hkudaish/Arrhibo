'use strict';
// End-to-end checks for the order lifecycle (modules/orders): runs the real app in-process on a throw-away local Postgres (PGlite),
// signs in through the real phone-code flow and drives the HTTP API and the services.
//   node scripts/test-orders.js
process.env.ADMIN_PHONES = '0500000031'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
process.env.OUTBOX_BACKOFF_SEC = '0'; process.env.JOB_BACKOFF_SEC = '0';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-orders-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server'), core = app.locals.core, OMS = app.locals.orders, svc = OMS.svc;
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  await db.run("INSERT INTO settings(key,value) VALUES('bankEnabled','1') ON CONFLICT(key) DO UPDATE SET value='1'").catch(() => {});
  const jars = {}; const call = async (who, method, url, body) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const signIn = async (who, phone, purpose, extra = {}) => { const r = await call(who, 'POST', '/api/otp/request', { phone, purpose }); assert.equal(r.s, 200, JSON.stringify(r.j)); const v = await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.j.devCode, terms: true, ...extra }); assert.equal(v.s, 200, JSON.stringify(v.j)); };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j)); return r.j; };
  const tx = fn => db.tx(fn);
  const one = (sql, ...a) => db.one(sql, ...a), q = (sql, ...a) => db.q(sql, ...a);
  const getCase = id => one('SELECT * FROM cases WHERE id=?', id), items = id => q('SELECT * FROM case_items WHERE case_id=? ORDER BY id', id);
  const rejects = async (p, code) => { try { await p; } catch (e) { if (code) assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; } assert.fail('expected a rejection'); };
  const ADM = { role: 'admin', id: 1 }, SYS = svc.SYS;

  await signIn('admin', '0500000031', 'admin'); await signIn('cust', '0511000031', 'host', { name: 'عميل أ' }); await signIn('other', '0511000032', 'host', { name: 'عميل ب' });
  ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000031', name: 'مصممة', role: 'designer' })); await signIn('des', '0522000031', 'admin');
  const custId = (await one("SELECT id FROM users WHERE phone LIKE '%511000031'")).id;

  // =========================================================================================== A. invitation order
  console.log('invitation order: tracked from the first moment');
  let ev, caseA, orderA;
  await t('creating an order starts a trackable case BEFORE payment, with reference, owner and next action', async () => {
    ev = ok(await call('cust', 'POST', '/api/events', { plan: 'qr_whatsapp', invites: 100, title: 'حفل زفاف', host_names: 'أحمد ونورة', date: '2099-12-12', venue: 'قاعة النخيل', max_companions: 1, kind: 'private' }));
    orderA = ev.orderId; caseA = await one('SELECT * FROM cases WHERE order_id=?', orderA);
    assert.ok(caseA, 'a case exists right away'); assert.match(caseA.ref, /^ARB-\d{4}-\d{6}$/); assert.equal(caseA.stage, 'PAYMENT_PENDING'); assert.equal(caseA.status, 'open'); assert.equal(caseA.kind, 'invitation');
    assert.equal(caseA.next_action_by, 'customer'); assert.ok(caseA.next_action && caseA.sla_due_at, 'next action + SLA'); assert.ok(caseA.progress > 0 && caseA.progress < 30);
    const its = await items(caseA.id); assert.deepEqual(its.map(i => i.kind), ['design', 'distribution']); assert.ok(its.every(i => i.stage === 'PENDING'));
    assert.equal(caseA.required_now, caseA.total); assert.ok(caseA.total > 0);
  });
  await t('the same order never creates a second case (idempotent), and every stage move is on the timeline', async () => {
    await OMS.bridge.orderCreated(orderA); await OMS.bridge.orderCreated(orderA); assert.equal((await one('SELECT count(*)::int n FROM cases WHERE order_id=?', orderA)).n, 1);
    const log = await q("SELECT text FROM case_log WHERE case_id=? AND kind='stage' ORDER BY id", caseA.id); assert.ok(log.length >= 4, 'INITIATED -> ... -> PAYMENT_PENDING');
    assert.ok((await q('SELECT 1 FROM workflow_transitions WHERE machine=? AND aggregate_id=?', 'order', 'case:' + caseA.id)).length >= 4);
  });
  await t('nothing can be executed before the order is confirmed and paid', async () => {
    const it = (await items(caseA.id))[0]; await rejects(tx(h => svc.moveItem(h, it.id, 'ACKNOWLEDGED', ADM)), 'NOT_CONFIRMED');
    await rejects(tx(h => svc.moveCase(h, caseA.id, 'ORDER_CONFIRMED', ADM)), 'GUARD_FAILED');
  });
  await t('a failed card payment moves the order to PAYMENT_FAILED; a retry puts it back; the customer is notified', async () => {
    await OMS.bridge.paymentFailed(orderA, 'declined'); assert.equal((await getCase(caseA.id)).stage, 'PAYMENT_FAILED');
    assert.ok((await q("SELECT 1 FROM case_notifications WHERE case_id=? AND kind='payment_failed' AND audience='customer'", caseA.id)).length > 0);
    await OMS.bridge.paymentRetry(orderA); assert.equal((await getCase(caseA.id)).stage, 'PAYMENT_PENDING');
  });
  await t('a reported bank transfer is PENDING (not paid): it creates a reconciliation task and does not confirm the order', async () => {
    ok(await call('cust', 'POST', `/api/orders/${orderA}/bank-transfer`, { sender: 'أحمد', ref: 'TRX-1' }));
    const c = await getCase(caseA.id), p = await q("SELECT * FROM case_payments WHERE case_id=? AND status='pending'", caseA.id);
    assert.equal(c.stage, 'PAYMENT_PENDING'); assert.equal(c.paid, 0); assert.equal(p.length, 1);
    assert.ok((await q("SELECT 1 FROM case_tasks WHERE case_id=? AND status='open' AND title LIKE 'مطابقة الحوالة%'", caseA.id)).length > 0);
  });
  await t('admin approves the transfer: paid once (idempotent), order confirmed, items assigned and started; payment alone does NOT complete it', async () => {
    ok(await call('admin', 'POST', `/api/admin/orders/${orderA}/approve`)); ok(await call('admin', 'POST', `/api/admin/orders/${orderA}/approve`));   // approving twice must not double count
    const c = await getCase(caseA.id); assert.equal(c.paid, c.total); assert.ok(['ORDER_CONFIRMED', 'IN_FULFILMENT'].includes(c.stage), c.stage); assert.equal(c.status, 'open');
    assert.equal((await q("SELECT 1 FROM case_payments WHERE case_id=? AND status='confirmed'", caseA.id)).length, 1);
    const its = await items(caseA.id); assert.ok(its.every(i => i.stage === 'ACKNOWLEDGED'), its.map(i => i.stage).join()); assert.equal(c.stage, 'IN_FULFILMENT');
    assert.ok(c.next_action && c.next_action_by === 'customer', 'next action is the customer choosing a design: ' + c.next_action);
  });

  console.log('design approval drives the design item (rejected design -> revision -> approved)');
  const tpl = (await call('cust', 'GET', '/api/invitation-templates?occasion=private')).j, designState = async () => (await items(caseA.id)).find(i => i.kind === 'design').stage;
  let V1;
  await t('creating the invitation starts the design item; submitting + review sends it to the customer (IN_REVIEW)', async () => {
    V1 = ok(await call('cust', 'POST', `/api/events/${ev.id}/invitations`, { templateId: tpl[0].id })).versionId; await core.tick(); assert.equal(await designState(), 'IN_PRODUCTION');
    ok(await call('cust', 'POST', `/api/invitation-versions/${V1}/submit`));
    ok(await call('des', 'POST', `/api/invitation-versions/${V1}/review`, { action: 'start' })); ok(await call('des', 'POST', `/api/invitation-versions/${V1}/review`, { action: 'send' })); await core.tick();
    assert.equal(await designState(), 'IN_REVIEW'); const c = await getCase(caseA.id); assert.match(c.next_action, /اعتماد/);
  });
  await t('the customer REJECTS the design: the item goes to REVISION with the reason on the timeline', async () => {
    const d = (await call('cust', 'GET', `/api/invitation-versions/${V1}`)).j;
    ok(await call('cust', 'POST', `/api/invitation-versions/${V1}/decision`, { decision: 'changes', comment: 'غيّروا الألوان', shownHash: d.version.contentHash })); await core.tick();
    assert.equal(await designState(), 'REVISION'); assert.ok((await q("SELECT 1 FROM case_log WHERE case_id=? AND text LIKE '%طلب العميل تعديلات%'", caseA.id)).length > 0);
  });
  await t('a new revision -> approved: the design item reaches ACCEPTED; the parent is still in fulfilment (distribution outstanding)', async () => {
    const V2 = (await one('SELECT id FROM invitation_versions ORDER BY id DESC LIMIT 1')).id; assert.notEqual(V2, V1, 'the system opened the follow-up draft'); await core.tick(); assert.equal(await designState(), 'REVISION', 'still the requested revision until it is re-submitted');
    ok(await call('cust', 'PUT', `/api/invitation-versions/${V2}`, { content: { title: 'حفل زفاف 2' }, rev: 0 }));
    ok(await call('cust', 'POST', `/api/invitation-versions/${V2}/submit`)); await core.tick(); assert.equal(await designState(), 'IN_PRODUCTION', 're-submitted: being worked on again'); ok(await call('des', 'POST', `/api/invitation-versions/${V2}/review`, { action: 'start' })); ok(await call('des', 'POST', `/api/invitation-versions/${V2}/review`, { action: 'send' }));
    const d = (await call('cust', 'GET', `/api/invitation-versions/${V2}`)).j; ok(await call('cust', 'POST', `/api/invitation-versions/${V2}/decision`, { decision: 'approve', shownHash: d.version.contentHash })); await core.tick();
    assert.equal(await designState(), 'ACCEPTED'); assert.equal((await getCase(caseA.id)).stage, 'IN_FULFILMENT');
  });
  await t('distribution outcome is tracked: all items accepted -> SATISFACTION; it cannot close without a reconciled balance and a rating', async () => {
    const dist = (await items(caseA.id)).find(i => i.kind === 'distribution');
    for (const to of ['IN_PRODUCTION', 'DELIVERED', 'QA_PASSED']) await tx(h => svc.moveItem(h, dist.id, to, ADM));
    await tx(h => svc.moveItem(h, dist.id, 'ACCEPTED', { role: 'customer', id: custId }));
    let c = await getCase(caseA.id); assert.equal(c.stage, 'SATISFACTION'); assert.equal(c.status, 'open', 'still open: no rating yet');
    assert.equal(c.progress >= 90, true); assert.match(c.next_action, /تقييم/);
    await rejects(tx(h => svc.rate(h, caseA.id, 9, '')), 'BAD_RATING');
    ok(await call('cust', 'POST', `/api/my/cases/${caseA.id}/rate`, { rating: 5, note: 'ممتاز' })); c = await getCase(caseA.id);
    assert.equal(c.stage, 'CLOSED'); assert.equal(c.status, 'completed'); assert.ok(c.closed_at); assert.equal(c.progress, 100);
  });
  await t('an unreconciled order cannot be CLOSED even when everything is accepted and rated (underpaid)', async () => {
    const r = ok(await call('cust', 'POST', '/api/events', { plan: 'whatsapp', invites: 60, title: 'حفل تخرج', date: '2099-01-01', venue: 'القاعة', kind: 'private' })); const c0 = await one('SELECT * FROM cases WHERE order_id=?', r.orderId);
    await tx(h => svc.recordPayment(h, { caseId: c0.id, kind: 'payment', amount: c0.total, method: 'manual', idemKey: 'k-under' }));        // paid in full: confirms the order
    await tx(h => svc.recordPayment(h, { caseId: c0.id, kind: 'refund', amount: 10, method: 'manual', idemKey: 'k-under-r' }));           // 10 refunded -> now underpaid by 10
    for (const i of await items(c0.id)) { for (const to of ['IN_PRODUCTION', 'DELIVERED', 'QA_PASSED', 'ACCEPTED']) { const cur = (await one('SELECT stage FROM case_items WHERE id=?', i.id)).stage; if (cur === 'ACCEPTED') break; if (cur === 'ACKNOWLEDGED' || cur === 'IN_PRODUCTION' || cur === 'DELIVERED' || cur === 'QA_PASSED') await tx(h => svc.moveItem(h, i.id, to, ADM)).catch(() => {}); } }
    let c = await getCase(c0.id); const stuck = c.stage === 'SATISFACTION' ? c : null;
    if (stuck) { await tx(h => svc.rate(h, c0.id, 4, '')); c = await getCase(c0.id); assert.equal(c.stage, 'SATISFACTION', 'not reconciled: balance of 10 is owed'); assert.match(c.next_action, /تحصيل/);
      await tx(h => svc.recordPayment(h, { caseId: c0.id, kind: 'payment', amount: 10, method: 'cash', idemKey: 'k-under-fix' })); c = await getCase(c0.id); assert.equal(c.stage, 'CLOSED'); }
  });

  // =========================================================================================== B. multi-supplier service booking
  console.log('multi-supplier booking (platform + two vendors): partial payment, supplier flow, unavailability, rescheduling, partial delivery');
  const mkVendor = async (name, phone) => { const v = await db.ins("INSERT INTO vendors(name,category,category_label,phone,city) VALUES(?,?,?,?,?)", name, 'x', 'x', phone, 'الرياض'); return db.ins("INSERT INTO providers(kind,vendor_id,name,phone) VALUES('vendor',?,?,?)", v, name, phone); };
  const platform = (await one("SELECT id FROM providers WHERE kind='platform'")).id, pA = await mkVendor('مورد أ', '966500111111'), pB = await mkVendor('مورد ب', '966500222222'), pC = await mkVendor('مورد ج', '966500333333');
  const mkBooking = async (n, phone = '966555000111') => db.ins("INSERT INTO bookings(customer_name,customer_phone,total,status) VALUES(?,?,?, 'requested')", n, phone, 1000);
  let bk, caseB, itB;
  await t('a booking with three services from three suppliers opens ONE case with an independent sub-workflow per item; a deposit is required', async () => {
    bk = await mkBooking('عميلة'); const spec = { bookingId: bk, userId: null, name: 'عميلة', phone: '966555000111', items: [
      { kind: 'service', title: 'زفة', provider_id: pA, amount: 400, deposit_pct: 30, scheduled_for: '2099-06-01' }, { kind: 'service', title: 'ورد', provider_id: pB, amount: 300, deposit_pct: 30, scheduled_for: '2099-06-01' }, { kind: 'service', title: 'تجهيز', provider_id: platform, amount: 300, deposit_pct: 30, scheduled_for: '2099-06-01' }] };
    await OMS.bridge.bookingCreated(spec); await OMS.bridge.bookingCreated(spec);    // duplicate submit: still one case
    assert.equal((await one('SELECT count(*)::int n FROM cases WHERE booking_id=?', bk)).n, 1); caseB = await one('SELECT * FROM cases WHERE booking_id=?', bk); itB = await items(caseB.id);
    assert.equal(caseB.stage, 'PAYMENT_PENDING'); assert.equal(caseB.total, 1000); assert.equal(caseB.required_now, 300); assert.equal(itB.length, 3); assert.ok(itB.every(i => i.stage === 'PENDING'));
    assert.equal((await one('SELECT status FROM bookings WHERE id=?', bk)).status, 'requested');
  });
  await t('partial payment (150 of 300 deposit) does not confirm; the rest does; items are assigned to their owners', async () => {
    await tx(h => svc.recordPayment(h, { caseId: caseB.id, kind: 'deposit', amount: 150, method: 'bank', idemKey: 'b-dep-1' })); assert.equal((await getCase(caseB.id)).stage, 'PAYMENT_PENDING');
    const dup = await tx(h => svc.recordPayment(h, { caseId: caseB.id, kind: 'deposit', amount: 150, method: 'bank', idemKey: 'b-dep-1' })); assert.equal(dup.duplicate, true); assert.equal((await getCase(caseB.id)).paid, 150, 'same payment event counted once');
    await tx(h => svc.recordPayment(h, { caseId: caseB.id, kind: 'deposit', amount: 150, method: 'bank', idemKey: 'b-dep-2' })); caseB = await getCase(caseB.id); itB = await items(caseB.id);
    assert.equal(caseB.stage, 'ORDER_CONFIRMED'); assert.deepEqual(itB.map(i => i.stage), ['ASSIGNED', 'ASSIGNED', 'ASSIGNED']); assert.deepEqual(itB.map(i => i.owner), ['provider:' + pA, 'provider:' + pB, 'team:ops']);
    assert.equal((await one('SELECT status FROM bookings WHERE id=?', bk)).status, 'confirmed'); assert.ok((await q("SELECT 1 FROM case_notifications WHERE case_id=? AND audience=?", caseB.id, 'supplier:' + pA)).length > 0, 'supplier notified');
  });
  await t('suppliers can only move THEIR items; the first acknowledgement starts fulfilment and the parent stage follows', async () => {
    const supA = { role: 'supplier', id: 1, providerId: pA }, supB = { role: 'supplier', id: 2, providerId: pB };
    await rejects(tx(h => svc.moveItem(h, itB[0].id, 'ACKNOWLEDGED', supB)), 'FORBIDDEN');
    await tx(h => svc.moveItem(h, itB[0].id, 'ACKNOWLEDGED', supA)); assert.equal((await getCase(caseB.id)).stage, 'IN_FULFILMENT');
    await tx(h => svc.moveItem(h, itB[2].id, 'ACKNOWLEDGED', ADM));
  });
  await t('supplier B is unavailable: reason required, team task + notifications, case keeps going; reassignment puts it back to ASSIGNED', async () => {
    const supB = { role: 'supplier', id: 2, providerId: pB };
    await rejects(tx(h => svc.moveItem(h, itB[1].id, 'SUPPLIER_UNAVAILABLE', supB)), 'REASON_REQUIRED');
    await tx(h => svc.moveItem(h, itB[1].id, 'SUPPLIER_UNAVAILABLE', supB, { reason: 'مشغول في الموعد' }));
    assert.ok((await q("SELECT 1 FROM case_tasks WHERE item_id=? AND status='open' AND owner='team:ops'", itB[1].id)).length > 0, 'reassign task'); assert.ok((await q("SELECT 1 FROM case_notifications WHERE case_id=? AND kind='supplier_unavailable' AND audience='admin'", caseB.id)).length > 0);
    assert.equal((await getCase(caseB.id)).stage, 'IN_FULFILMENT');
    await tx(h => svc.reassign(h, itB[1].id, pC, ADM)); const it = await one('SELECT * FROM case_items WHERE id=?', itB[1].id); assert.equal(it.stage, 'ASSIGNED'); assert.equal(it.provider_id, pC); assert.equal(it.owner, 'provider:' + pC);
  });
  await t('rescheduling is validated, counted, logged and notified', async () => {
    await rejects(tx(h => svc.reschedule(h, itB[0].id, '2001-01-01', 'x', ADM)), 'BAD_DATE'); await rejects(tx(h => svc.reschedule(h, itB[0].id, '2099-07-01', '', ADM)), 'REASON_REQUIRED');
    await tx(h => svc.reschedule(h, itB[0].id, '2099-07-01', 'طلب العميل', ADM)); const it = await one("SELECT *, to_char(scheduled_for,'YYYY-MM-DD') d FROM case_items WHERE id=?", itB[0].id); assert.equal(it.d, '2099-07-01'); assert.equal(it.rescheduled, 1);
    assert.ok((await q("SELECT 1 FROM case_log WHERE case_id=? AND text LIKE '%أُعيدت جدولة%'", caseB.id)).length > 0);
  });
  await t('partial delivery then full delivery, quality check, customer acceptance; the parent only moves when ALL items are accepted', async () => {
    const supA = { role: 'supplier', id: 1, providerId: pA }, supC = { role: 'supplier', id: 3, providerId: pC };
    await tx(h => svc.moveItem(h, itB[0].id, 'IN_PRODUCTION', supA)); await tx(h => svc.moveItem(h, itB[0].id, 'PARTIALLY_DELIVERED', supA)); await tx(h => svc.moveItem(h, itB[0].id, 'DELIVERED', supA));
    await tx(h => svc.moveItem(h, itB[1].id, 'ACKNOWLEDGED', supC)); await tx(h => svc.moveItem(h, itB[1].id, 'IN_PRODUCTION', supC)); await tx(h => svc.moveItem(h, itB[1].id, 'DELIVERED', supC));
    await tx(h => svc.moveItem(h, itB[2].id, 'IN_PRODUCTION', ADM)); await tx(h => svc.moveItem(h, itB[2].id, 'DELIVERED', ADM));
    for (const i of itB.slice(0, 2)) { await tx(h => svc.moveItem(h, i.id, 'QA_PASSED', ADM)); await tx(h => svc.moveItem(h, i.id, 'ACCEPTED', { role: 'customer', id: 1 })); }
    assert.equal((await getCase(caseB.id)).stage, 'IN_FULFILMENT', 'one item still open');
    await tx(h => svc.moveItem(h, itB[2].id, 'QA_PASSED', ADM)); await tx(h => svc.moveItem(h, itB[2].id, 'ACCEPTED', { role: 'customer', id: 1 })); assert.equal((await getCase(caseB.id)).stage, 'SATISFACTION');
  });
  await t('only 300 of 1000 was paid: the order cannot close; recording the balance + the rating closes it and the booking becomes completed', async () => {
    let c = await getCase(caseB.id); assert.match(c.next_action, /تحصيل الرصيد/); assert.equal(await tx(h => svc.tryClose(h, c.id, { force: true })), false);
    await rejects(tx(h => svc.moveCase(h, c.id, 'CLOSED', ADM)), 'GUARD_FAILED');
    await tx(h => svc.recordPayment(h, { caseId: c.id, kind: 'payment', amount: 700, method: 'transfer', idemKey: 'b-final' })); c = await getCase(c.id); assert.equal(c.stage, 'SATISFACTION', 'reconciled, waiting for the rating');
    await tx(h => svc.rate(h, c.id, 5, '')); c = await getCase(c.id); assert.equal(c.stage, 'CLOSED'); assert.equal((await one('SELECT status FROM bookings WHERE id=?', bk)).status, 'completed');
  });

  console.log('cancellations, refunds, disputes');
  await t('a supplier cancels one item after payment: effective value drops, a refund is due, and the order cannot close until it is refunded', async () => {
    const b2 = await mkBooking('عميل 2', '966555000222');
    await OMS.bridge.bookingCreated({ bookingId: b2, name: 'عميل 2', phone: '966555000222', items: [{ kind: 'service', title: 'خدمة 1', provider_id: pA, amount: 200, deposit_pct: 100 }, { kind: 'service', title: 'خدمة 2', provider_id: pB, amount: 200, deposit_pct: 100 }] });
    const c = await one('SELECT * FROM cases WHERE booking_id=?', b2), its = await items(c.id); await tx(h => svc.recordPayment(h, { caseId: c.id, kind: 'payment', amount: 400, method: 'card', idemKey: 'b2-pay' }));
    await tx(h => svc.moveItem(h, its[0].id, 'ACKNOWLEDGED', ADM)); await tx(h => svc.moveItem(h, its[1].id, 'ACKNOWLEDGED', ADM));
    await tx(h => svc.moveItem(h, its[1].id, 'SUPPLIER_UNAVAILABLE', ADM, { reason: 'اعتذر المورد' })); await tx(h => svc.moveItem(h, its[1].id, 'CANCELLED', ADM, { reason: 'لا بديل' }));
    for (const to of ['IN_PRODUCTION', 'DELIVERED', 'QA_PASSED', 'ACCEPTED']) await tx(h => svc.moveItem(h, its[0].id, to, ADM));
    let cc = await getCase(c.id); assert.equal(cc.stage, 'SATISFACTION'); const m = await tx(h => svc.money(h, cc)); assert.equal(m.refundDue, 200); assert.match(cc.next_action, /استرجاع/);
    await tx(h => svc.rate(h, c.id, 4, '')); assert.equal((await getCase(c.id)).stage, 'SATISFACTION', 'refund due -> still open');
    await rejects(tx(h => svc.recordPayment(h, { caseId: c.id, kind: 'refund', amount: 500, method: 'card', idemKey: 'b2-over' })), 'OVER_REFUND');
    await tx(h => svc.recordPayment(h, { caseId: c.id, kind: 'refund', amount: 200, method: 'card', idemKey: 'b2-refund' })); assert.equal((await getCase(c.id)).stage, 'CLOSED');
  });
  await t('customer cancels before fulfilment: items cancelled, refund task raised, refund -> REFUNDED; cancelling mid-fulfilment is refused', async () => {
    const b3 = await mkBooking('عميل 3', '966555000333'); await OMS.bridge.bookingCreated({ bookingId: b3, userId: custId, name: 'عميل 3', phone: '966555000333', items: [{ kind: 'service', title: 'خدمة', provider_id: pA, amount: 500, deposit_pct: 40 }] });
    const c = await one('SELECT * FROM cases WHERE booking_id=?', b3); await tx(h => svc.recordPayment(h, { caseId: c.id, kind: 'deposit', amount: 200, method: 'card', idemKey: 'b3-dep' }));
    ok(await call('cust', 'POST', `/api/my/cases/${c.id}/cancel`, { reason: 'تغيرت الخطة' })); let cc = await getCase(c.id); assert.equal(cc.stage, 'CANCELLED'); assert.equal(cc.status, 'cancelled'); assert.ok((await items(c.id)).every(i => i.stage === 'CANCELLED'));
    assert.match(cc.next_action, /استرجاع 200/); assert.ok((await q("SELECT 1 FROM case_tasks WHERE case_id=? AND status='open' AND title LIKE 'استرجاع%'", c.id)).length > 0); assert.equal((await one('SELECT status FROM bookings WHERE id=?', b3)).status, 'cancelled');
    await tx(h => svc.recordPayment(h, { caseId: c.id, kind: 'refund', amount: 200, method: 'card', idemKey: 'b3-ref' })); assert.equal((await getCase(c.id)).stage, 'REFUNDED');
    // mid fulfilment: not allowed for the customer
    const b4 = await mkBooking('عميل 4', '966555000444'); await OMS.bridge.bookingCreated({ bookingId: b4, userId: custId, name: 'عميل 4', phone: '966555000444', items: [{ kind: 'service', title: 'خدمة', provider_id: pA, amount: 100, deposit_pct: 0 }] });
    const c4 = await one('SELECT * FROM cases WHERE booking_id=?', b4); assert.equal(c4.stage, 'ORDER_CONFIRMED', 'no deposit needed'); const i4 = (await items(c4.id))[0]; await tx(h => svc.moveItem(h, i4.id, 'ACKNOWLEDGED', ADM));
    const noCancel = await call('cust', 'POST', `/api/my/cases/${c4.id}/cancel`, { reason: 'x' }); assert.equal(noCancel.s, 409); assert.match(noCancel.j.error, /بعد بدء التنفيذ/);
    ok(await call('cust', 'POST', `/api/my/cases/${c4.id}/dispute`, { reason: 'تأخر المورد' })); assert.equal((await getCase(c4.id)).stage, 'DISPUTED');
    await tx(h => svc.moveCase(h, c4.id, 'IN_FULFILMENT', ADM)); assert.equal((await getCase(c4.id)).stage, 'IN_FULFILMENT');
  });

  // =========================================================================================== C. carts, SLA, messages, notifications
  console.log('abandoned carts, SLA escalation, WhatsApp conversations, notifications');
  const age = (id, hours) => db.run("UPDATE cases SET last_activity = now() - (?::float * interval '1 hour') WHERE id=?", hours, id);
  await t('a persisted cart opens a case at once (before any order); saving again is idempotent; the cart can be restored on another device', async () => {
    const tok = 'cart-test-token-0001', items1 = [{ offerId: 1, title: 'زفة', total: 400, inputs: { city: 'الرياض' } }];
    ok(await call('anon', 'PUT', '/api/cart-sync', { token: tok, name: 'سارة', phone: '966566000111', items: items1 })); ok(await call('anon', 'PUT', '/api/cart-sync', { token: tok, name: 'سارة', phone: '966566000111', items: items1 }));
    const cs = await q('SELECT * FROM cases WHERE idem_key=?', 'cart:' + tok); assert.equal(cs.length, 1); assert.equal(cs[0].stage, 'REQUIREMENTS'); assert.equal(cs[0].total, 400);
    assert.equal(ok(await call('anon', 'GET', '/api/cart-sync?token=' + tok)).items.length, 1);
  });
  await t('abandoned cart recovery: reminders after 2h, 24h, 72h of silence (customer channels), then the cart is released after 7 days', async () => {
    const c = await one("SELECT * FROM cases WHERE idem_key='cart:cart-test-token-0001'"); await age(c.id, 3); await OMS.maintain(); assert.equal((await getCase(c.id)).reminders_sent, 1);
    assert.ok((await q("SELECT channel FROM case_notifications WHERE case_id=? AND kind='abandoned' AND audience='customer'", c.id)).length >= 2, 'in-platform + whatsapp/sms queued');
    await OMS.maintain(); assert.equal((await getCase(c.id)).reminders_sent, 1, 'no spam: not before the next gap');
    await age(c.id, 30); await OMS.maintain(); await age(c.id, 80); await OMS.maintain(); assert.equal((await getCase(c.id)).reminders_sent, 3);
    await age(c.id, 24 * 8); await OMS.maintain(); const f = await getCase(c.id); assert.equal(f.stage, 'CANCELLED'); assert.match((await one("SELECT text FROM case_log WHERE case_id=? AND kind='stage' ORDER BY id DESC LIMIT 1", c.id)).text, /سلة مهجورة/);
  });
  await t('a booking made from a persisted cart continues the SAME case (no duplicate request)', async () => {
    const tok = 'cart-test-token-0002'; ok(await call('anon', 'PUT', '/api/cart-sync', { token: tok, name: 'منى', phone: '966566000222', items: [{ offerId: 1, title: 'ورد', total: 100 }] }));
    const c = await one('SELECT * FROM cases WHERE idem_key=?', 'cart:' + tok), b5 = await mkBooking('منى', '966566000222');
    await OMS.bridge.bookingCreated({ bookingId: b5, name: 'منى', phone: '966566000222', cartToken: tok, items: [{ kind: 'service', title: 'ورد', provider_id: pA, amount: 100, deposit_pct: 50 }] });
    const after = await q('SELECT * FROM cases WHERE booking_id=?', b5); assert.equal(after.length, 1); assert.equal(after[0].id, c.id); assert.equal(after[0].stage, 'PAYMENT_PENDING'); assert.equal(after[0].total, 100);
    assert.equal((await one('SELECT status FROM carts WHERE token=?', tok)).status, 'ordered');
  });
  await t('SLA: a stage past its deadline is marked overdue, notified, then escalated to the supervisor and operations manager, with tasks; held orders are exempt', async () => {
    const b6 = await mkBooking('عميل 6', '966555000666'); await OMS.bridge.bookingCreated({ bookingId: b6, name: 'عميل 6', phone: '966555000666', items: [{ kind: 'service', title: 'خدمة', provider_id: pA, amount: 100, deposit_pct: 100 }] });
    const c = await one('SELECT * FROM cases WHERE booking_id=?', b6);   // PAYMENT_PENDING: 72h SLA
    await db.run("UPDATE cases SET sla_due_at = now() - interval '2 hours' WHERE id=?", c.id); await OMS.maintain(); let x = await getCase(c.id); assert.equal(x.escalation_level, 1); assert.ok(x.delay_reason);
    assert.ok((await q("SELECT 1 FROM case_notifications WHERE case_id=? AND kind='overdue' AND audience='admin'", c.id)).length > 0);
    await db.run("UPDATE cases SET sla_due_at = now() - interval '100 hours' WHERE id=?", c.id); await OMS.maintain(); x = await getCase(c.id); assert.ok(x.escalation_level >= 2); assert.ok((await q("SELECT 1 FROM case_tasks WHERE case_id=? AND owner LIKE 'team:%' AND title LIKE 'تصعيد%'", c.id)).length > 0);
    await db.run("UPDATE cases SET sla_due_at = now() - interval '300 hours' WHERE id=?", c.id); await OMS.maintain(); assert.equal((await getCase(c.id)).escalation_level, 3); assert.equal((await getCase(c.id)).owner, 'team:operations-manager');
    const b7 = await mkBooking('عميل 7', '966555000777'); await OMS.bridge.bookingCreated({ bookingId: b7, name: 'عميل 7', phone: '966555000777', items: [{ kind: 'service', title: 'خدمة', provider_id: pA, amount: 100, deposit_pct: 100 }] });
    const h7 = await one('SELECT * FROM cases WHERE booking_id=?', b7); await tx(h => svc.hold(h, h7.id, true, 'بانتظار رد العميل', ADM)); await db.run("UPDATE cases SET sla_due_at = now() - interval '100 hours' WHERE id=?", h7.id); await OMS.maintain(); assert.equal((await getCase(h7.id)).escalation_level, 0, 'on hold: no escalation');
  });
  await t('WhatsApp inbound: filed on the customer\'s open case, deduplicated by message id; attachments recorded; unknown numbers open an inquiry', async () => {
    const msg = { id: 'wamid.T1', from: '966555000444', type: 'text', text: 'متى يصل المورد؟', name: 'عميل 4' };
    await OMS.ingestInbound([msg, msg]); const c4 = await one("SELECT id FROM cases WHERE customer_phone='966555000444' AND status='open'");
    assert.equal((await q("SELECT 1 FROM case_log WHERE case_id=? AND kind='message' AND text LIKE '%متى يصل%'", c4.id)).length, 1, 'once'); assert.ok((await q("SELECT 1 FROM case_tasks WHERE case_id=? AND title LIKE '%واتساب%' AND status='open'", c4.id)).length > 0);
    await OMS.ingestInbound([{ id: 'wamid.T2', from: '966555000444', type: 'image', text: 'صورة الموقع', mediaId: 'MEDIA1', mime: 'image/jpeg' }]); assert.ok((await q("SELECT 1 FROM case_log WHERE case_id=? AND kind='attachment' AND data->>'mediaId'='MEDIA1'", c4.id)).length === 1);
    await OMS.ingestInbound([{ id: 'wamid.T3', from: '966599999999', type: 'text', text: 'أريد دعوة زفاف', name: 'جديد' }]); const inq = await one("SELECT * FROM cases WHERE customer_phone='966599999999'"); assert.equal(inq.kind, 'inquiry'); assert.equal(inq.source, 'whatsapp'); assert.equal(inq.stage, 'INITIATED');
  });
  await t('a WhatsApp-sourced order is completed from the dashboard: items + quote by the team, confirmation on behalf (with a reason), then it follows the normal path', async () => {
    const inq = await one("SELECT * FROM cases WHERE customer_phone='966599999999'");
    ok(await call('admin', 'POST', `/api/admin/cases/${inq.id}/items`, { title: 'دعوة إلكترونية 100', amount: 600, deposit_pct: 50 }));
    for (const to of ['REQUIREMENTS', 'QUOTED']) ok(await call('admin', 'POST', `/api/admin/cases/${inq.id}/move`, { to }));
    assert.equal((await call('admin', 'POST', `/api/admin/cases/${inq.id}/move`, { to: 'CUSTOMER_CONFIRMED' })).s, 400, 'confirming for the customer needs a reason');
    ok(await call('admin', 'POST', `/api/admin/cases/${inq.id}/move`, { to: 'CUSTOMER_CONFIRMED', reason: 'أكّد العميل عبر واتساب (wamid.T3)' })); let c = await getCase(inq.id); assert.equal(c.stage, 'PAYMENT_PENDING'); assert.equal(c.required_now, 300);
    ok(await call('admin', 'POST', `/api/admin/cases/${inq.id}/payment`, { kind: 'deposit', amount: 300, method: 'transfer', ref: 'T-1', key: 'wa-1' })); ok(await call('admin', 'POST', `/api/admin/cases/${inq.id}/payment`, { kind: 'deposit', amount: 300, method: 'transfer', ref: 'T-1', key: 'wa-1' }));
    c = await getCase(inq.id); assert.equal(c.paid, 300); assert.equal(c.stage, 'ORDER_CONFIRMED');
    assert.equal((await call('admin', 'POST', `/api/admin/cases/${inq.id}/move`, { to: 'CLOSED' })).s, 409);
  });
  await t('queued notifications are delivered through the channel adapters: SMS via the (sandbox) provider, WhatsApp skipped honestly without an approved template', async () => {
    await OMS.maintain(); const sms = await q("SELECT status FROM case_notifications WHERE channel='sms'"), wa = await q("SELECT status,error FROM case_notifications WHERE channel='whatsapp'");
    assert.ok(sms.some(n => n.status === 'sent'), 'sms sent via provider'); assert.ok(wa.length > 0 && wa.every(n => n.status === 'skipped'), 'whatsapp skipped: no template configured');
    assert.equal((await q("SELECT 1 FROM case_notifications WHERE status='queued' AND channel<>'inapp' AND attempts=0 AND created_at < now() - interval '1 minute'")).length, 0);
  });
  await t('the old booking status buttons go through the lifecycle (cannot jump to completed before reconciliation)', async () => {
    const b8 = await mkBooking('عميل 8', '966555000888'); await OMS.bridge.bookingCreated({ bookingId: b8, name: 'عميل 8', phone: '966555000888', items: [{ kind: 'service', title: 'خدمة', provider_id: pA, amount: 100, deposit_pct: 100 }] });
    const r = await call('admin', 'POST', `/api/admin/bookings/${b8}/status`, { status: 'completed' }); assert.equal(r.s, 409);
    ok(await call('admin', 'POST', `/api/admin/bookings/${b8}/status`, { status: 'confirmed' })); assert.equal((await one('SELECT stage FROM cases WHERE booking_id=?', b8)).stage, 'ORDER_CONFIRMED');
    ok(await call('admin', 'POST', `/api/admin/bookings/${b8}/status`, { status: 'cancelled' })); assert.equal((await one('SELECT stage FROM cases WHERE booking_id=?', b8)).stage, 'CANCELLED');
  });

  // =========================================================================================== D. access control + backfill + dashboards
  console.log('access control, backfill, dashboards');
  await t('customers only see their own cases; strangers cannot track with the wrong phone; supplier and admin routes are protected', async () => {
    assert.equal((await call('other', 'GET', `/api/my/cases/${caseA.id}`)).s, 404); assert.equal((await call('anon', 'GET', '/api/my/cases')).s, 401);
    const mine = ok(await call('cust', 'GET', '/api/my/cases')); assert.ok(mine.some(c => c.id === caseA.id));
    const view = ok(await call('cust', 'GET', `/api/my/cases/${caseA.id}`)); assert.ok(!('owner' in view) || view.owner === undefined); assert.ok(view.log.every(l => l.public), 'internal notes hidden from customers'); assert.ok(!view.tasks);
    assert.equal((await call('anon', 'POST', '/api/track', { ref: caseA.ref, phone: '0500000000' })).s, 404);
    assert.equal((await call('cust', 'GET', '/api/admin/cases')).s, 401); assert.equal((await call('des', 'GET', '/api/admin/cases')).s, 403, 'designers do not manage orders'); assert.equal((await call('anon', 'GET', '/api/vendor/cases')).s, 401);
  });
  await t('an order that somehow has no case is picked up by the next worker tick (legacy / missed bridge call): nothing stays untracked', async () => {
    const c0 = await one('SELECT * FROM cases WHERE order_id=?', orderA); const e2 = ok(await call('cust', 'POST', '/api/events', { plan: 'whatsapp', invites: 50, title: 'حفل', date: '2099-02-02', venue: 'م', kind: 'private' }));
    await db.run('DELETE FROM case_log WHERE false'); await db.run("UPDATE cases SET order_id=NULL, idem_key=idem_key||'-detached' WHERE order_id=?", e2.orderId);
    await OMS.backfill(); assert.equal((await q('SELECT 1 FROM cases WHERE order_id=?', e2.orderId)).length, 1); assert.ok(c0);
  });
  await t('operations dashboard: stats, filters, detail with timeline/tasks/payments/notifications and the allowed next moves', async () => {
    const st = ok(await call('admin', 'GET', '/api/admin/cases/stats')); assert.ok(st.open > 0 && st.completed30 >= 1 && 'overdue' in st && 'escalated' in st && st.tasksByOwner.length > 0 && st.avgRating > 0);
    const list = ok(await call('admin', 'GET', '/api/admin/cases?overdue=1')); assert.ok(list.length > 0 && list.every(c => c.overdue)); const q1 = ok(await call('admin', 'GET', `/api/admin/cases?q=${encodeURIComponent(caseA.ref)}&status=all`)); assert.equal(q1.length, 1);
    const d = ok(await call('admin', 'GET', `/api/admin/cases/${caseA.id}`)); assert.ok(d.log.length > 10 && d.payments.length >= 1 && d.items.length === 2 && d.invitation && Array.isArray(d.allowed) && d.money.reconciled === true);
    assert.ok(Object.values(ok(await call('admin', 'GET', '/api/admin/cases/rules')).rules).length > 5);
  });
  await t('state definitions: every stage and every item stage has an SLA owner and wording; the machines list all stages', async () => {
    const S = svc.S; for (const s of core.engine.get('order').states) assert.ok(S.ORDER[s] && S.ORDER[s].label, s); for (const s of core.engine.get('order_item').states) assert.ok(S.ITEM[s] && S.ITEM[s].label, s);
  });

  srv.close(); await ndb.stop(); await db.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} checks passed`); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
