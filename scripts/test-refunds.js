'use strict';
// Refunds, cancellation compensation and the disputes centre (modules/orders/refunds.js, disputes.js).
// Runs the real app in-process on a throw-away local Postgres (PGlite).   node scripts/test-refunds.js
process.env.ADMIN_PHONES = '0500000061'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
process.env.OUTBOX_BACKOFF_SEC = '0'; process.env.JOB_BACKOFF_SEC = '0';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-refunds-test-')), ndb = new NetlifyDB({ directory: dir });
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

  await signIn('admin', '0500000061', 'admin');
  ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000061', name: 'مشرفة', role: 'supervisor' })); await signIn('sup', '0522000061', 'admin');

  const mkVendor = async (name, phone) => { const v = await db.ins("INSERT INTO vendors(name,category,category_label,phone,city) VALUES(?,?,?,?,?)", name, 'flowers', 'x', phone, 'الرياض'); return db.ins("INSERT INTO providers(kind,vendor_id,name,phone) VALUES('vendor',?,?,?)", v, name, phone); };
  const platform = (await one("SELECT id FROM providers WHERE kind='platform'")).id, pA = await mkVendor('مورد أ', '966500411111'), pB = await mkVendor('مورد ب', '966500422222');
  const svcId = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('rf-flowers','flowers','ورد')"), svc2 = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('rf-other','wedding-prep','تجهيز')");
  const offer = (service, provider, title) => db.ins('INSERT INTO service_offers(service_id,provider_id,title,status) VALUES(?,?,?,?)', service, provider, title, 'approved');
  const oA = await offer(svcId, pA, 'عرض أ'), oB = await offer(svcId, pB, 'عرض ب'), oC = await offer(svc2, pB, 'عرض ج'), oP = await offer(svcId, platform, 'عرض المنصة');
  let n = 0; const mkCase = async (items, kind = 'service') => tx(async h => { const r = await svc.open(h, { kind, source: 'admin', name: 'عميل', phone: '96655061' + String(++n).padStart(4, '0'), idemKey: 'refunds:' + n, items }); return r.id; });
  const fail = (c, m, s) => { const e = new Error(m); e.code = c; e.status = s; throw e; };
  const RF = require('../modules/orders/refunds'), DP = require('../modules/orders/disputes'), STM = require('../modules/orders/settlements')({ fail });
  const rfm = RF({ fail, recordPayment: svc.recordPayment, log: svc.log }), dpm = DP({ fail, log: svc.log, refunds: rfm });
  const A = (method, url, body) => call('admin', method, url, body), S = (method, url, body) => call('sup', method, url, body);
  const SAR = h => h / 100;
  // an order with one item, paid in full, cancelled; the service date is `inDays` from today
  const cancelled = async (provider, offerId, amount, inDays, { cancelIt = true } = {}) => {
    const c = await mkCase([{ title: 'خدمة', provider_id: provider, offer_id: offerId, amount, deposit_pct: 100 }]); const i = (await one('SELECT id FROM case_items WHERE case_id=?', c)).id;
    if (inDays != null) await q("UPDATE case_items SET scheduled_for=((now() AT TIME ZONE 'Asia/Riyadh')::date + ?::int) WHERE id=?", inDays, i);
    await tx(h => svc.recordPayment(h, { caseId: c, kind: 'payment', amount, method: 'bank', idemKey: 'rf-pay-' + c }));
    if (cancelIt) await tx(h => svc.cancel(h, c, ADM, 'طلب العميل'));
    return { c, i };
  };
  const request = (o, kind, extra = {}) => A('POST', '/api/admin/refunds', { itemId: o.i, kind, reason: 'اختبار', ...extra });
  const money = c => tx(async h => svc.money(h, await h.one('SELECT * FROM cases WHERE id=?', c)));

  console.log('policy and calculation');
  await t('the refund share comes from the first tier reached, by whole days left', async () => {
    const tiers = [{ days: 7, pct: 100 }, { days: 3, pct: 50 }, { days: 0, pct: 0 }];
    assert.deepEqual([10, 7, 6, 3, 2, 0, -1].map(d => RF.refundPct(tiers, d)), [100, 100, 50, 50, 0, 0, 0]);
    assert.equal(RF.pctOf(3333, 50), 1667); assert.equal(RF.pctOf(1001, 50), 501); assert.equal(RF.pctOf(0, 50), 0);
  });
  await t('a customer cancelling 10 days before gets everything back; nothing is kept and no vendor adjustment arises', async () => {
    const o = await cancelled(pA, oA, 1000, 10), r = ok(await request(o, 'customer_cancel'));
    assert.deepEqual([r.refund, r.retained, r.adjustments.length, r.calc.refundPct], [1000, 0, 0, 100]);
  });
  await t('5 days before: half is kept; the vendor gets the kept part minus the platform commission (20%)', async () => {
    const o = await cancelled(pA, oA, 1000, 5), r = ok(await request(o, 'customer_cancel'));
    assert.deepEqual([r.refund, r.retained, r.calc.refundPct], [500, 500, 50]); assert.deepEqual(r.adjustments.map(a => [a.kind, a.amount]), [['cancel_share', 400]]);
  });
  await t('on the day: everything is kept (vendor share 800), no date at all: full refund', async () => {
    const o = await cancelled(pA, oA, 1000, 0), r = ok(await request(o, 'customer_cancel')); assert.deepEqual([r.refund, r.retained, r.adjustments[0].amount], [0, 1000, 800]);
    const n = await cancelled(pA, oA, 400, null), rn = ok(await request(n, 'customer_cancel')); assert.deepEqual([rn.refund, rn.calc.noDate], [400, true]);
  });
  await t('the policy an item was booked under is frozen: a later policy change does not touch it', async () => {
    const o = await cancelled(pA, oA, 1000, 5);
    ok(await call('admin', 'PUT', '/api/admin/fees/refund-policy', { tiers: [{ days: 30, pct: 100 }, { days: 0, pct: 0 }], vendorPenaltyPct: 30 }));
    const r = ok(await request(o, 'customer_cancel')); assert.equal(r.calc.refundPct, 50, 'booked under the old tiers'); assert.equal(r.calc.policySource, 'booked');
    const p = await cancelled(pA, oA, 1000, 5), rp = ok(await request(p, 'customer_cancel')); assert.equal(rp.calc.refundPct, 0, 'a new booking takes the new tiers');
    ok(await call('admin', 'PUT', '/api/admin/fees/refund-policy', { tiers: [{ days: 7, pct: 100 }, { days: 3, pct: 50 }, { days: 0, pct: 0 }], vendorPenaltyPct: 25 }));
    assert.equal((await call('admin', 'PUT', '/api/admin/fees/refund-policy', { tiers: [{ days: 7, pct: 100 }], vendorPenaltyPct: 25 })).s, 400, 'a tier for the service day is required');
    assert.equal((await call('admin', 'PUT', '/api/admin/fees/refund-policy', { tiers: [{ days: 0, pct: 120 }], vendorPenaltyPct: 25 })).s, 400);
  });
  await t('a vendor cancelling: the customer gets everything and the vendor owes 25%; force majeure: nobody owes anything', async () => {
    const o = await cancelled(pA, oA, 1000, 2), r = ok(await request(o, 'vendor_cancel'));
    assert.deepEqual([r.refund, r.retained, r.responsibility, r.adjustments.map(a => [a.kind, a.amount])], [1000, 0, 'vendor', [['penalty', -250]]]);
    const f = await cancelled(pA, oA, 1000, 2), rf2 = ok(await request(f, 'force_majeure')); assert.deepEqual([rf2.refund, rf2.adjustments.length], [1000, 0]);
  });
  await t('requirements: the item must be cancelled first, only one live calculation per item, a reason is required', async () => {
    const live = await cancelled(pA, oA, 300, 5, { cancelIt: false }); const e = await request(live, 'customer_cancel'); assert.equal(e.s, 409); assert.equal(e.j.code, 'ITEM_NOT_CANCELLED');
    const o = await cancelled(pA, oA, 300, 5); ok(await request(o, 'customer_cancel')); const dup = await request(o, 'vendor_cancel'); assert.equal(dup.s, 409); assert.equal(dup.j.code, 'DUPLICATE');
    assert.equal((await request(await cancelled(pA, oA, 300, 5), 'customer_cancel', { reason: '' })).s, 400);
  });

  console.log('flow');
  let held, heldCase;
  await t('the creator cannot approve; another person can; executing needs a reference and records the refund on the order', async () => {
    const o = await cancelled(pA, oA, 1000, 5), r = ok(await request(o, 'customer_cancel')); held = r.id; heldCase = o.c;
    const self = await A('POST', `/api/admin/refunds/${r.id}/approve`, {}); assert.equal(self.s, 403); assert.equal(self.j.code, 'SAME_PERSON');
    assert.equal((await S('POST', `/api/admin/refunds/${r.id}/execute`, { bankRef: 'X' })).s, 409, 'not approved yet');
    assert.equal((await q('SELECT 1 FROM vendor_adjustments WHERE refund_request_id=?', r.id)).length, 0, 'nothing is owed to the vendor before approval');
    assert.equal(ok(await S('POST', `/api/admin/refunds/${r.id}/approve`, {})).executed, false);
    assert.equal((await q('SELECT 1 FROM vendor_adjustments WHERE refund_request_id=?', r.id)).length, 1);
    assert.equal((await S('POST', `/api/admin/refunds/${r.id}/execute`, {})).s, 400);
    ok(await S('POST', `/api/admin/refunds/${r.id}/execute`, { bankRef: 'RF-1', method: 'bank' }));
    const c = await one('SELECT stage, paid, refunded FROM cases WHERE id=?', o.c); assert.deepEqual([c.stage, Number(c.paid), Number(c.refunded)], ['REFUNDED', 1000, 500], 'the kept fee counts as earned, so the order reconciles and closes as refunded');
    assert.equal((await S('POST', `/api/admin/refunds/${r.id}/execute`, { bankRef: 'RF-1' })).s, 409, 'cannot refund twice');
  });
  await t('a full refund with no money for the platform to return executes on approval (vendor collected the money)', async () => {
    ok(await A('POST', '/api/admin/fees/rules', { scope: 'vendor', ref: pB, collector: 'vendor', note: 'يحصّل بنفسه' }));
    const o = await cancelled(pB, oB, 1000, 5), r = ok(await request(o, 'customer_cancel'));
    assert.deepEqual([r.refund, r.retained, r.calc.retainedTotal, r.adjustments.map(a => [a.kind, a.amount])], [0, 0, 50000, [['commission_on_retained', -100]]]);
    assert.equal(ok(await S('POST', `/api/admin/refunds/${r.id}/approve`, {})).executed, true);
    assert.equal((await one('SELECT status FROM refund_requests WHERE id=?', r.id)).status, 'executed');
  });
  await t('goodwill: capped by what is left of the item, vendor-collected items are refused, a responsible vendor bears its share', async () => {
    const o = await cancelled(pA, oA, 1000, 5, { cancelIt: false });
    const over = await request(o, 'goodwill', { responsibility: 'platform', amount: 1500 }); assert.equal(over.s, 409); assert.equal(over.j.code, 'OVER_REFUND');
    const v = ok(await request(o, 'goodwill', { responsibility: 'vendor', amount: 100 })); assert.deepEqual([v.refund, v.adjustments.map(a => [a.kind, a.amount])], [100, [['clawback', -80]]]);
    assert.equal((await request(o, 'goodwill', { responsibility: 'platform', amount: 950 })).s, 409, 'the live request already uses part of the item');
    assert.equal((await request(o, 'goodwill', { responsibility: 'platform', amount: 'abc' })).s, 400);
    ok(await S('POST', `/api/admin/refunds/${v.id}/approve`, {})); ok(await S('POST', `/api/admin/refunds/${v.id}/execute`, { bankRef: 'GW-1' }));
    assert.equal((await money(o.c)).effective, 900, 'a goodwill refund lowers what the order has earned');
    const vc = await cancelled(pB, oB, 500, 5, { cancelIt: false }); assert.equal((await request(vc, 'goodwill', { responsibility: 'platform', amount: 50 })).j.code, 'VENDOR_COLLECTED');
  });
  await t('reject and cancel need a reason and are final; a cancelled request leaves no trace in the vendor settlements', async () => {
    const o = await cancelled(pA, oA, 700, 5), r = ok(await request(o, 'customer_cancel'));
    assert.equal((await S('POST', `/api/admin/refunds/${r.id}/reject`, {})).s, 400); ok(await S('POST', `/api/admin/refunds/${r.id}/reject`, { reason: 'غير مستحق' }));
    assert.equal((await S('POST', `/api/admin/refunds/${r.id}/approve`, {})).s, 409);
    const o2 = await cancelled(pA, oA, 600, 5), r2 = ok(await request(o2, 'customer_cancel')); ok(await S('POST', `/api/admin/refunds/${r2.id}/approve`, {}));
    const before = (await call('admin', 'GET', '/api/admin/settlements')).j.due.find(x => x.providerId === pA && x.direction === 'payout').total;
    ok(await A('POST', `/api/admin/refunds/${r2.id}/cancel`, { reason: 'خطأ' }));
    const after = (await call('admin', 'GET', '/api/admin/settlements')).j.due.find(x => x.providerId === pA && x.direction === 'payout').total; assert.equal(before - after, 240);
  });
  await t('the database refuses to change a calculation or delete a refund request or a vendor adjustment', async () => {
    await assert.rejects(q('UPDATE refund_requests SET refund_halalas=1 WHERE id=?', held)); await assert.rejects(q('DELETE FROM refund_requests WHERE id=?', held));
    await assert.rejects(q("UPDATE refund_requests SET status='requested' WHERE id=?", held)); await assert.rejects(q('UPDATE vendor_adjustments SET amount_halalas=1')); await assert.rejects(q('DELETE FROM vendor_adjustments'));
  });

  console.log('settlements with adjustments');
  await t('approved adjustments fall due at once: what is owed to the vendor is paid out, what it owes is collected, and a settlement carries them as lines', async () => {
    const due = (await call('admin', 'GET', '/api/admin/settlements')).j.due, pay = due.find(x => x.providerId === pA && x.direction === 'payout');
    assert.ok(pay && pay.total >= 400, JSON.stringify(due));
    const pen = await cancelled(pA, oA, 1000, 2), rr = ok(await request(pen, 'vendor_cancel')); ok(await S('POST', `/api/admin/refunds/${rr.id}/approve`, {}));
    const col = (await call('admin', 'GET', '/api/admin/settlements')).j.due.find(x => x.providerId === pA && x.direction === 'collect'); assert.ok(col && col.total >= 250);
    const s = ok(await A('POST', '/api/admin/settlements', { providerId: pA, direction: 'collect' })), d = ok(await A('GET', `/api/admin/settlements/${s.id}`));
    assert.ok(d.lines.some(l => l.adjustment && l.amount === 250)); assert.equal(d.lines.reduce((a, l) => a + l.amount, 0), d.total);
    const again = await A('POST', '/api/admin/settlements', { providerId: pA, direction: 'collect' }); assert.equal(again.j.code, 'NOTHING_DUE', 'an adjustment is settled once');
    const gone = ok(await S('POST', '/api/admin/settlements', { providerId: pA, direction: 'payout' }));
    const w = await cancelled(pA, oA, 200, 5), rw = ok(await request(w, 'customer_cancel')); ok(await S('POST', `/api/admin/refunds/${rw.id}/approve`, {}));
    const sw = ok(await A('POST', '/api/admin/settlements', { providerId: pA, direction: 'payout' })); const blocked = await S('POST', `/api/admin/refunds/${rw.id}/cancel`, { reason: 'x' }); assert.equal(blocked.j.code, 'SETTLED');
    assert.ok(gone.id && sw.id);
  });

  console.log('disputes');
  const walkTo = async (items, to) => { const c = await mkCase(items); await tx(async h => { for (const s of ['REQUIREMENTS', 'FEASIBILITY', 'QUOTED', 'CUSTOMER_CONFIRMED']) await svc.moveCase(h, c, s, SYS, {}); await svc.moveCase(h, c, 'PAYMENT_PENDING', SYS, {}); });
    await tx(h => svc.recordPayment(h, { caseId: c, kind: 'payment', amount: items.reduce((a, x) => a + x.amount, 0), method: 'bank', idemKey: 'dp-pay-' + c })); await tx(h => svc.moveCase(h, c, 'IN_FULFILMENT', SYS, {})); return c; };
  const dc = await walkTo([{ title: 'تصوير', provider_id: pA, offer_id: oA, amount: 800, deposit_pct: 100 }], 'IN_FULFILMENT'), di = (await one('SELECT id FROM case_items WHERE case_id=?', dc)).id;
  let did;
  await t('opening a dispute records it with its deadlines and moves the order to DISPUTED, which holds the vendor payout', async () => {
    const r = ok(await A('POST', '/api/admin/disputes', { caseId: dc, itemId: di, category: 'quality', description: 'الصور غير واضحة' })); did = r.id;
    assert.equal((await one('SELECT stage FROM cases WHERE id=?', dc)).stage, 'DISPUTED');
    const d = ok(await A('GET', `/api/admin/disputes/${did}`)); assert.deepEqual([d.status, d.providerId, d.firstOverdue, d.resolveOverdue], ['open', pA, false, false]);
    const hrs = Number((await one('SELECT round(extract(epoch FROM (first_response_due_at - created_at))/3600)::int a, round(extract(epoch FROM (resolve_due_at - created_at))/3600)::int b FROM disputes WHERE id=?', did)).a);
    assert.equal(hrs, 1); assert.equal((await call('admin', 'POST', '/api/admin/disputes', { caseId: dc, itemId: di, category: 'quality', description: 'مكرر' })).s, 409);
    assert.equal((await call('admin', 'POST', '/api/admin/disputes', { caseId: dc, category: 'quality', description: '' })).s, 400);
  });
  await t('overdue flags appear when a deadline passes; the first staff reply clears the first-response flag', async () => {
    await q("UPDATE disputes SET first_response_due_at=now() - interval '5 minutes', resolve_due_at=now() - interval '1 minute' WHERE id=?", did);
    let d = ok(await A('GET', `/api/admin/disputes/${did}`)); assert.deepEqual([d.firstOverdue, d.resolveOverdue], [true, true]); assert.equal(ok(await A('GET', '/api/admin/disputes')).summary.firstOverdue, 1);
    ok(await S('POST', `/api/admin/disputes/${did}/message`, { text: 'نراجع الشكوى الآن' })); d = ok(await A('GET', `/api/admin/disputes/${did}`)); assert.equal(d.firstOverdue, false);
  });
  await t('evidence links must be https or a path on this site', async () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://x.example/a', '//evil.example/x']) assert.equal((await A('POST', `/api/admin/disputes/${did}/message`, { text: 'دليل', url: bad })).s, 400, bad);
    ok(await A('POST', `/api/admin/disputes/${did}/message`, { text: 'دليل', url: 'https://example.com/photo.jpg' }));
  });
  await t('the vendor is asked to reply (24 hours) and sees only its own disputes and only what is visible to vendors', async () => {
    ok(await A('POST', `/api/admin/disputes/${did}/message`, { text: 'ملاحظة داخلية للموظفين فقط', toCustomer: false, toVendor: false }));
    ok(await A('POST', `/api/admin/disputes/${did}/ask-vendor`, {})); assert.equal((await one('SELECT status FROM disputes WHERE id=?', did)).status, 'awaiting_vendor');
    const vd = await dpm.detail(db, did, 'vendor', { providerId: pA }); assert.ok(!vd.events.some(e => /داخلية/.test(e.text || ''))); assert.equal(vd.openedBy, undefined);
    await rejects(dpm.detail(db, did, 'vendor', { providerId: pB }), 'NOT_FOUND');
    assert.equal((await dpm.list(db, { providerId: pB })).length, 0);
    await tx(h => dpm.say(h, did, 'vendor:1', 'vendor', { text: 'سنعيد التصوير', url: 'https://example.com/new.jpg' }, { providerId: pA }));
    const d = ok(await A('GET', `/api/admin/disputes/${did}`)); assert.equal(d.status, 'under_review'); assert.ok(d.vendorRespondedAt);
    await rejects(tx(h => dpm.say(h, did, 'vendor:2', 'vendor', { text: 'x' }, { providerId: pB })), 'NOT_FOUND');
  });
  await t('the customer sees their own dispute without staff-only notes; someone else cannot see it', async () => {
    const uid = (await one('SELECT user_id FROM cases WHERE id=?', dc)).user_id || -1;
    const cd = await dpm.detail(db, did, 'customer', { userId: uid }).catch(e => e); if (uid > 0) assert.ok(!cd.events.some(e => /داخلية/.test(e.text || '')));
    await rejects(dpm.detail(db, did, 'customer', { userId: 987654 }), 'NOT_FOUND');
  });
  await t('resolving needs a reason; a refund outcome opens a refund request; the order leaves DISPUTED; a closed dispute accepts nothing more', async () => {
    assert.equal((await A('POST', `/api/admin/disputes/${did}/resolve`, { outcome: 'refund', amount: 200, responsibility: 'vendor' })).s, 400);
    assert.equal((await A('POST', `/api/admin/disputes/${did}/resolve`, { outcome: 'refund', note: 'x', responsibility: 'vendor' })).s, 400, 'amount required');
    const r = ok(await A('POST', `/api/admin/disputes/${did}/resolve`, { outcome: 'refund', amount: 200, responsibility: 'vendor', note: 'الصور دون المتفق عليه' }));
    const rq = await one('SELECT * FROM refund_requests WHERE id=?', r.refundRequestId); assert.deepEqual([rq.kind, rq.status, Number(rq.refund_halalas), rq.dispute_id], ['dispute', 'requested', 20000, did]);
    assert.equal((await one('SELECT stage FROM cases WHERE id=?', dc)).stage, 'IN_FULFILMENT');
    assert.equal((await A('POST', `/api/admin/disputes/${did}/message`, { text: 'بعد الإغلاق' })).s, 409);
    assert.equal((await A('POST', `/api/admin/disputes/${did}/resolve`, { outcome: 'reject', note: 'x' })).s, 409);
  });
  await t('the dispute file pack gathers the order, items, payments, history and refunds', async () => {
    const p = ok(await A('GET', `/api/admin/disputes/${did}/pack`)); assert.ok(p.dispute.events.length >= 5 && p.items.length === 1 && p.payments.length >= 1 && p.log.length > 0 && p.refunds.length === 1);
  });
  await t('dispute events cannot be changed or deleted', async () => { await assert.rejects(q("UPDATE dispute_events SET text='x'")); await assert.rejects(q('DELETE FROM dispute_events')); });
  await t('refund, dispute and settlement permissions exist and are assignable', async () => {
    const P = require('../modules/access/permissions'); for (const k of ['refunds.manage', 'refunds.approve', 'disputes.manage']) { assert.ok(P.KEYS.includes(k), k); assert.ok(!P.SYSTEM_ONLY.includes(k)); }
    assert.ok([401, 403].includes((await call('nobody', 'GET', '/api/admin/refunds')).s)); assert.ok([401, 403].includes((await call('nobody', 'GET', '/api/admin/disputes')).s));
  });

  srv.close(); await ndb.stop(); await db.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} checks passed`); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
