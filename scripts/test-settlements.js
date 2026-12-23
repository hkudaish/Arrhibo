'use strict';
// Vendor settlements (modules/orders/settlements.js): what falls due, maker-checker, double-settlement protection, cancellation.
// Runs the real app in-process on a throw-away local Postgres (PGlite).   node scripts/test-settlements.js
process.env.ADMIN_PHONES = '0500000051'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
process.env.OUTBOX_BACKOFF_SEC = '0'; process.env.JOB_BACKOFF_SEC = '0';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-settle-test-')), ndb = new NetlifyDB({ directory: dir });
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

  await signIn('admin', '0500000051', 'admin');
  ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000051', name: 'مشرفة', role: 'supervisor' })); await signIn('sup', '0522000051', 'admin');

  const mkVendor = async (name, phone) => { const v = await db.ins("INSERT INTO vendors(name,category,category_label,phone,city) VALUES(?,?,?,?,?)", name, 'flowers', 'x', phone, 'الرياض'); return db.ins("INSERT INTO providers(kind,vendor_id,name,phone) VALUES('vendor',?,?,?)", v, name, phone); };
  const platform = (await one("SELECT id FROM providers WHERE kind='platform'")).id, pA = await mkVendor('مورد أ', '966500411111'), pB = await mkVendor('مورد ب', '966500422222');
  const svcId = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('st-flowers','flowers','ورد')"), svc2 = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('st-other','wedding-prep','تجهيز')");
  const offer = (service, provider, title) => db.ins('INSERT INTO service_offers(service_id,provider_id,title,status) VALUES(?,?,?,?)', service, provider, title, 'approved');
  const oA = await offer(svcId, pA, 'عرض أ'), oB = await offer(svcId, pB, 'عرض ب'), oC = await offer(svc2, pB, 'عرض ج'), oP = await offer(svcId, platform, 'عرض المنصة');
  let n = 0; const mkCase = async (items, kind = 'service') => tx(async h => { const r = await svc.open(h, { kind, source: 'admin', name: 'عميل', phone: '96655051' + String(++n).padStart(4, '0'), idemKey: 'settle:' + n, items }); return r.id; });
  const ST = require('../modules/orders/settlements')({ fail: (c, m, s) => { const e = new Error(m); e.code = c; e.status = s; throw e; } });
  const rule = b => call('admin', 'POST', '/api/admin/fees/rules', b);
  const mk = async (provider, offerId, amount, { accepted = true, daysAgo = 1 } = {}) => {
    const c = await mkCase([{ title: 'خدمة', provider_id: provider, offer_id: offerId, amount, deposit_pct: 100 }]); const i = (await one('SELECT id FROM case_items WHERE case_id=?', c)).id;
    if (accepted) { await q("UPDATE case_items SET stage='ACCEPTED' WHERE id=?", i); await tx(h => svc.fees.complete(h, i)); if ((await one('SELECT due_at FROM item_fees WHERE case_item_id=?', i)).due_at) await q("UPDATE item_fees SET due_at=now() - make_interval(days => ?::int) WHERE case_item_id=?", daysAgo, i); }
    return { c, i };
  };
  const dueOf = async () => (ok(await call('admin', 'GET', '/api/admin/settlements'))).due;

  console.log('what falls due');
  const a1 = await mk(pA, oA, 200), a2 = await mk(pA, oA, 100);                         // platform collects, 20%: vendor net 160 + 80
  await mk(pA, oA, 500, { accepted: false });                                         // not accepted yet
  await mk(pA, oA, 700, { daysAgo: -5 });                                             // due in the future
  await mk(platform, oP, 900);                                                        // exclusive platform service: never settled
  ok(await rule({ scope: 'vendor', ref: pB, collector: 'vendor', note: 'يحصّل بنفسه' })); const b1 = await mk(pB, oB, 300);          // vendor collects: owes 60 commission
  ok(await rule({ scope: 'offer', ref: oC, ratePct: 0, note: 'بلا عمولة' })); const b0 = await mk(pB, oC, 400);                        // vendor collects, 0%: nothing to settle
  await t('only accepted, due, non-exclusive items with an amount appear, grouped by vendor and direction', async () => {
    const d = await dueOf(), A = d.find(x => x.providerId === pA), B = d.find(x => x.providerId === pB);
    assert.equal(d.length, 2); assert.deepEqual([A.direction, A.items, A.total], ['payout', 2, 240]); assert.deepEqual([B.direction, B.items, B.total], ['collect', 1, 60]);
  });
  await t('a vendor on 0% still gets its full net when the platform collects', async () => {
    ok(await rule({ scope: 'vendor', ref: pA, ratePct: 0, note: 'اتفاق خاص' })); const z = await mk(pA, oA, 50);
    assert.equal(Number((await one('SELECT vendor_net_halalas v FROM item_fees WHERE case_item_id=?', z.i)).v), 5000); assert.ok((await one('SELECT due_at FROM item_fees WHERE case_item_id=?', z.i)).due_at);
    assert.equal((await dueOf()).find(x => x.providerId === pA).total, 290);
    await q('UPDATE case_items SET stage=? WHERE id=?', 'CANCELLED', z.i); assert.equal((await dueOf()).find(x => x.providerId === pA).total, 240, 'a cancelled item leaves the list');
  });

  console.log('flow');
  let sid;
  await t('creating a settlement takes every due item once, and the same items cannot be settled twice', async () => {
    const r = ok(await call('admin', 'POST', '/api/admin/settlements', { providerId: pA, direction: 'payout' })); sid = r.id; assert.deepEqual([r.total, r.items], [240, 2]);
    const again = await call('admin', 'POST', '/api/admin/settlements', { providerId: pA, direction: 'payout' }); assert.equal(again.s, 409); assert.equal(again.j.code, 'NOTHING_DUE');
    assert.equal((await dueOf()).find(x => x.providerId === pA), undefined);
    assert.equal((await call('admin', 'POST', '/api/admin/settlements', { providerId: pA, direction: 'sideways' })).s, 400);
    assert.equal((await call('admin', 'POST', '/api/admin/settlements', { providerId: platform, direction: 'payout' })).s, 404, 'only vendors');
    await assert.rejects(q('INSERT INTO settlement_lines(settlement_id,item_fee_id,amount_halalas) SELECT ?, id, 1 FROM item_fees WHERE case_item_id=?', sid, a1.i), 'one live line per item');
  });
  await t('the creator cannot approve; another person can; paying needs a bank reference', async () => {
    const self = await call('admin', 'POST', `/api/admin/settlements/${sid}/approve`, {}); assert.equal(self.s, 403); assert.equal(self.j.code, 'SAME_PERSON');
    assert.equal((await call('admin', 'POST', `/api/admin/settlements/${sid}/pay`, { bankRef: 'X' })).s, 409, 'not approved yet');
    ok(await call('sup', 'POST', `/api/admin/settlements/${sid}/approve`, {}));
    assert.equal((await call('sup', 'POST', `/api/admin/settlements/${sid}/pay`, {})).s, 400);
    ok(await call('sup', 'POST', `/api/admin/settlements/${sid}/pay`, { bankRef: 'SA-123' }));
    const d = ok(await call('admin', 'GET', `/api/admin/settlements/${sid}`)); assert.deepEqual([d.status, d.bankRef, d.lines.length, d.total], ['paid', 'SA-123', 2, 240]);
    assert.equal((await call('admin', 'POST', `/api/admin/settlements/${sid}/cancel`, { reason: 'x' })).s, 409, 'a paid settlement is final');
  });
  await t('the database itself refuses to change amounts, delete, or reopen a settlement', async () => {
    await assert.rejects(q('UPDATE settlements SET total_halalas=1 WHERE id=?', sid)); await assert.rejects(q('DELETE FROM settlements WHERE id=?', sid));
    await assert.rejects(q("UPDATE settlements SET status='draft' WHERE id=?", sid)); await assert.rejects(q('UPDATE settlement_lines SET amount_halalas=1 WHERE settlement_id=?', sid)); await assert.rejects(q('DELETE FROM settlement_lines WHERE settlement_id=?', sid));
  });
  await t('cancelling releases the items so they can be settled again; a reason is required', async () => {
    const r = ok(await call('admin', 'POST', '/api/admin/settlements', { providerId: pB, direction: 'collect' })); assert.equal(r.total, 60);
    assert.equal((await call('admin', 'POST', `/api/admin/settlements/${r.id}/cancel`, {})).s, 400);
    ok(await call('sup', 'POST', `/api/admin/settlements/${r.id}/cancel`, { reason: 'خطأ في المبلغ' })); assert.equal((await dueOf()).find(x => x.providerId === pB).total, 60);
    const r2 = ok(await call('admin', 'POST', '/api/admin/settlements', { providerId: pB, direction: 'collect' })); assert.ok(r2.id !== r.id);
    await q("UPDATE cases SET stage='DISPUTED' WHERE id=?", b1.c);
    const ap = await call('sup', 'POST', `/api/admin/settlements/${r2.id}/approve`, {}); assert.equal(ap.s, 409); assert.equal(ap.j.code, 'ITEM_BLOCKED', 'an order disputed after the settlement was drafted blocks it');
  });
  await t('the vendor sees only its own settled amounts and what is coming', async () => {
    const s = await ST.statement(db, pA); assert.equal(s.settlements.length, 1); assert.equal(s.settlements[0].total, 240); assert.equal(s.upcoming.length, 1); assert.equal(s.upcoming[0].amount, 560);
    assert.equal((await ST.statement(db, pB)).settlements.length, 0, 'drafts and cancelled settlements are not shown to the vendor');
    await rejects(ST.detail(db, sid, pB), 'NOT_FOUND');
  });
  await t('settlement permissions exist, are assignable to roles, and the API refuses anonymous callers', async () => {
    const P = require('../modules/access/permissions'); assert.ok(P.KEYS.includes('settlements.manage') && P.KEYS.includes('settlements.approve')); assert.ok(!P.SYSTEM_ONLY.includes('settlements.approve'));
    const anon = await call('nobody', 'GET', '/api/admin/settlements'); assert.ok([401, 403].includes(anon.s));
  });

  console.log(`\n${passed} checks passed`); srv.close(); await ndb.stop(); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
