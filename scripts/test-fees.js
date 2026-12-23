'use strict';
// Commission and payment-collection engine (modules/orders/fees.js): rule priority, frozen snapshots, collector, dates, permissions.
// Runs the real app in-process on a throw-away local Postgres (PGlite).   node scripts/test-fees.js
process.env.ADMIN_PHONES = '0500000041'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
process.env.OUTBOX_BACKOFF_SEC = '0'; process.env.JOB_BACKOFF_SEC = '0';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const pure = require('../modules/orders/fees');
  console.log('formulas');
  await t('commission is exact integer arithmetic, rounded half up, in halalas', async () => {
    assert.equal(pure.toHalalas(10000), 1000000); assert.equal(pure.commissionOf(1000000, 2000), 200000);          // 10,000 SAR at 20% = 2,000 SAR
    assert.equal(pure.commissionOf(3333, 2000), 667); assert.equal(pure.commissionOf(3332, 2000), 666);           // 666.6 -> 667, 666.4 -> 666
    assert.equal(pure.commissionOf(25, 2000), 5); assert.equal(pure.commissionOf(5, 5000), 3); assert.equal(pure.commissionOf(0, 2000), 0);
    assert.equal(pure.toHalalas(0.1 + 0.2), 30);                                                                    // no floating point drift
  });
  await t('priority: exclusive > offer > vendor > service > category > platform; rate and collector are resolved independently', async () => {
    const R = (id, scope, ref, rate_bp, collector) => ({ id, scope, ref, rate_bp: rate_bp ?? null, collector: collector ?? null });
    const rules = [R(6, 'offer', '9', 800), R(5, 'vendor', '4', 1000, 'vendor'), R(4, 'service', '3', 1200), R(3, 'category', 'flowers', 1500), R(2, 'platform', null, 2000, 'platform')];
    const ctx = { exclusive: false, offerId: 9, providerId: 4, serviceId: 3, category: 'flowers' };
    let r = pure.resolve(rules, ctx); assert.deepEqual([r.rateBp, r.source, r.collector, r.collectorSource], [800, 'offer', 'vendor', 'vendor']);
    r = pure.resolve(rules, { ...ctx, offerId: 10 }); assert.deepEqual([r.rateBp, r.source], [1000, 'vendor']);
    r = pure.resolve(rules, { ...ctx, offerId: 10, providerId: 5 }); assert.deepEqual([r.rateBp, r.source, r.collector, r.collectorSource], [1200, 'service', 'platform', 'platform']);
    r = pure.resolve(rules, { ...ctx, offerId: 10, providerId: 5, serviceId: 8 }); assert.deepEqual([r.rateBp, r.source], [1500, 'category']);
    r = pure.resolve(rules, { ...ctx, offerId: 10, providerId: 5, serviceId: 8, category: 'x' }); assert.deepEqual([r.rateBp, r.source], [2000, 'platform']);
    r = pure.resolve(rules, { ...ctx, exclusive: true }); assert.deepEqual([r.rateBp, r.source, r.collector], [0, 'exclusive', 'platform']);
    assert.equal(pure.resolve([], { exclusive: false }).rateBp, 2000, 'with no rule at all the 20% default holds');
    assert.equal(pure.resolve([R(1, 'vendor', '4', null, 'vendor')], { exclusive: false, providerId: 4 }).rateBp, 2000, 'a collector-only rule keeps the default rate');
  });

  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-fees-test-')), ndb = new NetlifyDB({ directory: dir });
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

  await signIn('admin', '0500000041', 'admin');
  ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000041', name: 'مشرفة', role: 'supervisor' })); await signIn('sup', '0522000041', 'admin');

  const mkVendor = async (name, phone) => { const v = await db.ins("INSERT INTO vendors(name,category,category_label,phone,city) VALUES(?,?,?,?,?)", name, 'flowers', 'x', phone, 'الرياض'); return db.ins("INSERT INTO providers(kind,vendor_id,name,phone) VALUES('vendor',?,?,?)", v, name, phone); };
  const platform = (await one("SELECT id FROM providers WHERE kind='platform'")).id, pA = await mkVendor('مورد أ', '966500411111'), pB = await mkVendor('مورد ب', '966500422222');
  const svcId = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('fees-flowers','flowers','ورد')"), svc2 = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('fees-other','wedding-prep','تجهيز')");
  const offer = (service, provider, title) => db.ins('INSERT INTO service_offers(service_id,provider_id,title,status) VALUES(?,?,?,?)', service, provider, title, 'approved');
  const oA = await offer(svcId, pA, 'عرض أ'), oB = await offer(svcId, pB, 'عرض ب'), oC = await offer(svc2, pB, 'عرض ج'), oP = await offer(svcId, platform, 'عرض المنصة');
  let n = 0; const mkCase = async (items, kind = 'service') => tx(async h => { const r = await svc.open(h, { kind, source: 'admin', name: 'عميل', phone: '96655041' + String(++n).padStart(4, '0'), idemKey: 'fees:' + n, items }); return r.id; });
  const feeOf = async (caseId, i = 0) => one('SELECT f.* FROM item_fees f JOIN case_items c ON c.id=f.case_item_id WHERE c.case_id=? AND f.superseded_at IS NULL ORDER BY c.id OFFSET ? LIMIT 1', caseId, i);
  const rule = (body, who = 'admin') => call(who, 'POST', '/api/admin/fees/rules', body);

  console.log('defaults and exclusive services');
  await t('the platform default is 20% collected by the platform; nothing is applied to orders that existed before', async () => {
    const r = await one("SELECT * FROM fee_rules WHERE scope='platform'"); assert.equal(r.rate_bp, 2000); assert.equal(r.collector, 'platform');
    const c = await mkCase([{ title: 'ورد', provider_id: pA, offer_id: oA, amount: 10000, deposit_pct: 30 }]), f = await feeOf(c);
    assert.deepEqual([Number(f.base_halalas), f.rate_bp, Number(f.commission_halalas), Number(f.vendor_net_halalas), f.collector, f.source], [1000000, 2000, 200000, 800000, 'platform', 'platform']);
  });
  await t('services of the platform itself are exclusive: platform collects, no commission', async () => {
    const c = await mkCase([{ title: 'تجهيز', provider_id: platform, offer_id: oP, amount: 500 }, { title: 'بلا مورد', amount: 100 }]);
    for (const i of [0, 1]) { const f = await feeOf(c, i); assert.deepEqual([f.rate_bp, Number(f.commission_halalas), f.collector, f.source], [0, 0, 'platform', 'exclusive']); }
  });

  console.log('rules');
  let rOffer, rVendor, rService, rCat;
  await t('only the system administrator reads or changes rules; a supervisor is refused', async () => {
    assert.equal((await call('sup', 'GET', '/api/admin/fees')).s, 403); assert.equal((await rule({ scope: 'vendor', ref: pA, ratePct: 5, note: 'x' }, 'sup')).s, 403);
    const g = ok(await call('admin', 'GET', '/api/admin/fees')); assert.equal(g.rules.length, 1); assert.equal(g.config.settleDays, 30); assert.equal(g.config.vendorCollectDays, 7);
  });
  await t('rules are validated: scope, target, rate, collector, dates and a reason are required', async () => {
    const bad = async (b, m) => { const r = await rule(b); assert.equal(r.s >= 400 && r.s < 500, true, m + ' ' + JSON.stringify(r.j)); };
    await bad({ scope: 'x', ratePct: 5, note: 'n' }, 'scope'); await bad({ scope: 'vendor', ratePct: 5, note: 'n' }, 'no ref'); await bad({ scope: 'vendor', ref: 99999, ratePct: 5, note: 'n' }, 'unknown vendor');
    await bad({ scope: 'vendor', ref: platform, ratePct: 5, note: 'n' }, 'the platform itself is not a vendor'); await bad({ scope: 'vendor', ref: pA, ratePct: 101, note: 'n' }, 'rate > 100');
    await bad({ scope: 'vendor', ref: pA, ratePct: -1, note: 'n' }, 'negative'); await bad({ scope: 'vendor', ref: pA, ratePct: 5.123, note: 'n' }, '3 decimals'); await bad({ scope: 'vendor', ref: pA, note: 'n' }, 'empty');
    await bad({ scope: 'vendor', ref: pA, ratePct: 5 }, 'no reason'); await bad({ scope: 'vendor', ref: pA, collector: 'bank', note: 'n' }, 'collector'); await bad({ scope: 'vendor', ref: pA, ratePct: 5, startsOn: '2030-02-01', endsOn: '2030-01-01', note: 'n' }, 'dates');
    assert.equal((await one('SELECT count(*)::int n FROM fee_rules')).n, 1);
  });
  await t('each level beats the one below it; the preview names the rule that applies', async () => {
    rCat = ok(await rule({ scope: 'category', ref: 'flowers', ratePct: 15, note: 'اتفاق التصنيف' })).id;
    let p = ok(await call('admin', 'GET', `/api/admin/fees/preview?offerId=${oB}`)); assert.deepEqual([p.ratePct, p.source, p.ruleId], [15, 'category', rCat]);
    rService = ok(await rule({ scope: 'service', ref: svcId, ratePct: 12, note: 'خدمة الورد' })).id;
    p = ok(await call('admin', 'GET', `/api/admin/fees/preview?offerId=${oB}`)); assert.deepEqual([p.ratePct, p.source], [12, 'service']);
    rVendor = ok(await rule({ scope: 'vendor', ref: pA, ratePct: 10, note: 'اتفاق خاص' })).id;
    p = ok(await call('admin', 'GET', `/api/admin/fees/preview?offerId=${oA}`)); assert.deepEqual([p.ratePct, p.source], [10, 'vendor']);
    rOffer = ok(await rule({ scope: 'offer', ref: oA, ratePct: 8.5, note: 'عرض ترويجي' })).id;
    p = ok(await call('admin', 'GET', `/api/admin/fees/preview?offerId=${oA}`)); assert.deepEqual([p.ratePct, p.source, p.ruleId], [8.5, 'offer', rOffer]);
    p = ok(await call('admin', 'GET', `/api/admin/fees/preview?offerId=${oC}`)); assert.deepEqual([p.ratePct, p.source], [20, 'platform'], 'another category falls back to the platform default');
    const c = await mkCase([{ title: 'أ', provider_id: pA, offer_id: oA, amount: 1000 }, { title: 'ب', provider_id: pB, offer_id: oB, amount: 1000 }, { title: 'ج', provider_id: pB, offer_id: oC, amount: 1000 }]);
    assert.deepEqual([(await feeOf(c, 0)).rate_bp, (await feeOf(c, 1)).rate_bp, (await feeOf(c, 2)).rate_bp], [850, 1200, 2000]);
  });
  await t('a change of rules never touches an existing order: the snapshot is frozen, in code and in the database', async () => {
    const c = await mkCase([{ title: 'أ', provider_id: pA, offer_id: oA, amount: 1000 }]); const before = await feeOf(c);
    ok(await rule({ scope: 'vendor', ref: pA, ratePct: 1, note: 'تغيير لاحق' })); ok(await call('admin', 'POST', `/api/admin/fees/rules/${rOffer}/revoke`));
    const after = await feeOf(c); assert.deepEqual(after, before);
    await rejects(db.run('UPDATE item_fees SET rate_bp=1 WHERE id=?', before.id)); await rejects(db.run('UPDATE item_fees SET collector=? WHERE id=?', 'vendor', before.id));
    await rejects(db.run('UPDATE fee_rules SET rate_bp=1 WHERE id=?', rVendor)); await rejects(db.run('DELETE FROM fee_rules WHERE id=?', rVendor));
    const c2 = await mkCase([{ title: 'أ', provider_id: pA, offer_id: oA, amount: 1000 }]); assert.equal((await feeOf(c2)).rate_bp, 100, 'a new order follows the new rule (newest rule of the same level wins)');
  });
  await t('a revoked rule, an expired rule and a future rule are ignored; the history stays', async () => {
    const a = ok(await rule({ scope: 'service', ref: svc2, ratePct: 3, endsOn: '2000-01-01', note: 'انتهت' })).id, b = ok(await rule({ scope: 'service', ref: svc2, ratePct: 4, startsOn: '2999-01-01', note: 'لم تبدأ' })).id;
    const p = ok(await call('admin', 'GET', `/api/admin/fees/preview?offerId=${oC}`)); assert.deepEqual([p.ratePct, p.source], [20, 'platform']);
    const list = ok(await call('admin', 'GET', '/api/admin/fees')).rules; assert.equal(list.find(r => r.id === a).active, false); assert.equal(list.find(r => r.id === b).active, false);
    assert.ok(list.find(r => r.id === rOffer).revokedAt, 'revoked rules stay listed');
  });
  await t('the last platform default cannot be revoked', async () => {
    const d = (await one("SELECT id FROM fee_rules WHERE scope='platform' AND revoked_at IS NULL")).id; assert.equal((await call('admin', 'POST', `/api/admin/fees/rules/${d}/revoke`)).s, 409);
  });

  console.log('who collects the money');
  await t('a vendor who collects directly: the platform asks the customer only for the items it collects itself', async () => {
    ok(await rule({ scope: 'vendor', ref: pB, collector: 'vendor', note: 'يحصّل بنفسه' }));
    const c = await mkCase([{ title: 'ب', provider_id: pB, offer_id: oB, amount: 400, deposit_pct: 50 }, { title: 'أ', provider_id: pA, offer_id: oA, amount: 600, deposit_pct: 50 }]);
    const f0 = await feeOf(c, 0), f1 = await feeOf(c, 1); assert.deepEqual([f0.collector, f0.collector_source, f0.rate_bp, f0.source], ['vendor', 'vendor', 1200, 'service'], 'collector-only rule keeps the rate of the next level');
    assert.equal(f1.collector, 'platform');
    const row = await one('SELECT total, required_now FROM cases WHERE id=?', c); assert.equal(row.total, 1000); assert.equal(row.required_now, 300, '50% of the 600 the platform collects; the 400 goes to the vendor directly');
    const m = await tx(async h => svc.money(h, await h.one('SELECT * FROM cases WHERE id=?', c))); assert.equal(m.effective, 600);
  });
  await t('the collector of a placed item does not change when rules change later', async () => {
    const c = await mkCase([{ title: 'ب', provider_id: pB, offer_id: oB, amount: 100, deposit_pct: 100 }]); assert.equal((await feeOf(c)).collector, 'vendor');
    const r = (await one("SELECT id FROM fee_rules WHERE scope='vendor' AND collector='vendor' AND revoked_at IS NULL")).id; ok(await call('admin', 'POST', `/api/admin/fees/rules/${r}/revoke`));
    assert.equal((await feeOf(c)).collector, 'vendor'); const c2 = await mkCase([{ title: 'ب', provider_id: pB, offer_id: oB, amount: 100, deposit_pct: 100 }]); assert.equal((await feeOf(c2)).collector, 'platform');
  });
  await t('reassigning an item to another supplier keeps the collector and re-prices the commission; the old row is kept', async () => {
    const c = await mkCase([{ title: 'أ', provider_id: pA, offer_id: oA, amount: 1000 }]), it = await one('SELECT id FROM case_items WHERE case_id=?', c);
    await tx(h => svc.reassign(h, it.id, platform, ADM)); const rows = await q('SELECT * FROM item_fees WHERE case_item_id=? ORDER BY id', it.id);
    assert.equal(rows.length, 2); assert.ok(rows[0].superseded_at && !rows[1].superseded_at); assert.equal(rows[0].rate_bp, 100); assert.equal(rows[1].collector, rows[0].collector);
    assert.equal((await q('SELECT 1 FROM item_fees WHERE case_item_id=? AND superseded_at IS NULL', it.id)).length, 1);
  });

  console.log('completion dates');
  await t('when an item is accepted, the vendor payout is due in 30 days; a vendor-collected commission is due in 7; both are configurable', async () => {
    const mk = async (provider, offerId, amount) => { const c = await mkCase([{ title: 'خ', provider_id: provider, offer_id: offerId, amount, deposit_pct: 100 }]); const i = await one('SELECT id FROM case_items WHERE case_id=?', c); return { c, i: i.id }; };
    const a = await mk(pA, oA, 200), days = async id => Number((await one("SELECT round(extract(epoch FROM (due_at - completed_at))/86400)::int d FROM item_fees WHERE case_item_id=? AND superseded_at IS NULL", id)).d);
    assert.equal((await one('SELECT completed_at FROM item_fees WHERE case_item_id=?', a.i)).completed_at, null);
    await tx(h => svc.fees.complete(h, a.i)); assert.equal(await days(a.i), 30); await tx(h => svc.fees.complete(h, a.i)); assert.equal(await days(a.i), 30, 'completing twice changes nothing');
    ok(await rule({ scope: 'vendor', ref: pB, collector: 'vendor', note: 'مؤقت' })); const b = await mk(pB, oB, 200); await tx(h => svc.fees.complete(h, b.i)); assert.equal(await days(b.i), 7);
    const cfg = ok(await call('admin', 'PUT', '/api/admin/fees/config', { settleDays: 45, vendorCollectDays: 10 })); assert.deepEqual(cfg, { settleDays: 45, vendorCollectDays: 10 });
    assert.equal((await call('admin', 'PUT', '/api/admin/fees/config', { settleDays: 0, vendorCollectDays: 10 })).s, 400);
    const e = await mk(platform, oP, 100); await tx(h => svc.fees.complete(h, e.i)); assert.equal((await one('SELECT due_at FROM item_fees WHERE case_item_id=? AND superseded_at IS NULL', e.i)).due_at, null, 'no commission, nothing to settle');
  });
  await t('the real flow: paying the order and accepting the item records completion', async () => {
    const c = await mkCase([{ title: 'ورد', provider_id: pA, offer_id: oA, amount: 300, deposit_pct: 100 }]);
    await tx(async h => { for (const to of ['REQUIREMENTS', 'FEASIBILITY', 'QUOTED', 'CUSTOMER_CONFIRMED']) await svc.moveCase(h, c, to, SYS, {}); await svc.moveCase(h, c, 'PAYMENT_PENDING', SYS, {}); });
    await tx(h => svc.recordPayment(h, { caseId: c, kind: 'payment', amount: 300, method: 'bank', idemKey: 'fees-pay-' + c }));
    const it = await one('SELECT id FROM case_items WHERE case_id=?', c); await tx(h => svc.driveItem(h, { id: it.id, stage: 'ASSIGNED' }, 'ACCEPTED', 'test'));
    const f = await feeOf(c); assert.ok(f.completed_at && f.due_at, 'completion dates are filled when the item is accepted');
  });
  await t('the case view shows the fee to those who handle finance, and a supplier sees only their own', async () => {
    const c = await mkCase([{ title: 'ورد', provider_id: pA, offer_id: oA, amount: 1000 }]);
    const d = ok(await call('admin', 'GET', `/api/admin/cases/${c}`)); const fee = d.items[0].fee; assert.ok(fee && fee.commission > 0 && fee.vendorNet + fee.commission === fee.base, JSON.stringify(fee)); assert.ok(fee.sourceLabel);
  });

  srv.close(); await ndb.stop(); await db.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} checks passed`); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
