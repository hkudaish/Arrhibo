'use strict';
// E-invoicing readiness, customer-vendor messaging with off-platform detection and violations, alternates, staged vendor approval and the legal workflow.
// Runs the real app in-process on a throw-away local Postgres (PGlite).   node scripts/test-partners.js
process.env.APP_SECRET = process.env.APP_SECRET || "partners-test-secret"; process.env.ADMIN_PHONES = '0500000091'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
process.env.OUTBOX_BACKOFF_SEC = '0'; process.env.JOB_BACKOFF_SEC = '0';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-partners-test-')), ndb = new NetlifyDB({ directory: dir });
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

  await signIn('admin', '0500000091', 'admin');
  ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000091', name: 'مشرفة', role: 'supervisor' })); await signIn('sup', '0522000091', 'admin');

  const mkVendor = async (name, phone) => { const v = await db.ins("INSERT INTO vendors(name,category,category_label,phone,city) VALUES(?,?,?,?,?)", name, 'flowers', 'x', phone, 'الرياض'); return db.ins("INSERT INTO providers(kind,vendor_id,name,phone) VALUES('vendor',?,?,?)", v, name, phone); };
  const platform = (await one("SELECT id FROM providers WHERE kind='platform'")).id, pA = await mkVendor('مورد أ', '966500411111'), pB = await mkVendor('مورد ب', '966500422222');
  const svcId = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('par-flowers','flowers','ورد')"), svc2 = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('par-other','wedding-prep','تجهيز')");
  const offer = (service, provider, title) => db.ins('INSERT INTO service_offers(service_id,provider_id,title,status) VALUES(?,?,?,?)', service, provider, title, 'approved');
  const oA = await offer(svcId, pA, 'عرض أ'), oB = await offer(svcId, pB, 'عرض ب'), oC = await offer(svc2, pB, 'عرض ج'), oP = await offer(svcId, platform, 'عرض المنصة');
  let n = 0; const mkCase = async (items, kind = 'service') => tx(async h => { const r = await svc.open(h, { kind, source: 'admin', name: 'عميل', phone: '96655091' + String(++n).padStart(4, '0'), idemKey: 'partners:' + n, items }); return r.id; });
  const fail = (c, m, s) => { const e = new Error(m); e.code = c; e.status = s; throw e; };
  const MSG = require('../modules/orders/messaging'), MSGm = MSG({ fail, log: svc.log }), ALT = require('../modules/orders/alternates'), QLm = require('../modules/orders/quality')({ fail, log: svc.log, task: svc.task });
  const EIN = require('../modules/orders/einvoice'), INVm = require('../modules/orders/invoices')({ fail }), secretbox = require('../secretbox'), http = require('node:http');
  const A = (method, url, body) => call('admin', method, url, body), S = (method, url, body) => call('sup', method, url, body), C3 = (method, url, body) => call('sup3', method, url, body);
  const walkTo = async items => { const c = await mkCase(items); await tx(async h => { for (const s of ['REQUIREMENTS', 'FEASIBILITY', 'QUOTED', 'CUSTOMER_CONFIRMED']) await svc.moveCase(h, c, s, SYS, {}); await svc.moveCase(h, c, 'PAYMENT_PENDING', SYS, {}); });
    await tx(h => svc.recordPayment(h, { caseId: c, kind: 'payment', amount: items.reduce((a, x) => a + x.amount, 0), method: 'bank', idemKey: 'par-pay-' + c })); await tx(h => svc.moveCase(h, c, 'IN_FULFILMENT', SYS, {})); return c; };
  const flagsOf = t => MSG.detect(t).flags.map(f => f.type).sort();

  console.log('detection');
  await t('phone numbers are caught however they are written, and masked in place', async () => {
    for (const s of ['0551234567', '+966 55 123 4567', '٠٥٥١٢٣٤٥٦٧', '055-123-4567', '0 5 5 1 2 3 4 5 6 7', '966551234567', '00966 55.123.4567', 'كلمني ٠٥٥ ١٢٣ ٤٥٦٧ الآن']) { const d = MSG.detect('اتصل بي على ' + s + ' شكراً'); assert.ok(d.flags.some(f => f.type === 'phone'), s); assert.ok(!/\d{4}\s?\d{3}/.test(d.masked.replace(/[٠-٩]/g, '0')) && d.masked.includes(MSG.MASK), s + ' -> ' + d.masked); }
    assert.equal(MSG.detect('اتصل بي على 0551234567 شكراً').masked, 'اتصل بي على ' + MSG.MASK + ' شكراً');
  });
  await t('ordinary figures are left alone: prices, dates, quantities', async () => {
    for (const s of ['السعر 1500 ريال والعربون 500', 'الموعد 2026-12-25 الساعة 8 مساءً', 'نحتاج 200 كرسي و 30 طاولة', 'المجموع ١٢٠٠٠ ر.س', 'رقم الطلب ARB-2026-000123']) { const d = MSG.detect(s); assert.deepEqual(d.flags, [], s); assert.equal(d.masked, s); }
  });
  await t('e-mail, links, handles, bank accounts, number words and payment-redirect phrases', async () => {
    assert.deepEqual(flagsOf('راسلني ahmed@example.com'), ['email']); assert.deepEqual(flagsOf('تفضل https://insta.example.com/ahmed'), ['link']); assert.ok(flagsOf('www.photo-studio.sa/offer').includes('link'));
    assert.ok(flagsOf('wa.me/966551234567').includes('link')); assert.deepEqual(flagsOf('حسابي @ahmed_photo'), ['handle']);
    assert.deepEqual(flagsOf('حوّل على SA03 8000 0000 6080 1016 7519'), ['iban', 'payment_redirect']); assert.deepEqual(flagsOf('الحساب SA03 8000 0000 6080 1016 7519'), ['iban']); assert.ok(flagsOf('ادفع عبر https://paypal.me/ahmed').includes('payment_link'));
    assert.ok(flagsOf('صفر خمسة خمسة واحد اثنين ثلاثة اربعة خمسة ستة سبعة').includes('phone_words')); assert.deepEqual(flagsOf('نتفق خارج المنصة بدون عمولة'), ['payment_redirect']);
    const app = MSG.detect('كلمني واتساب'); assert.deepEqual(app.flags, [{ type: 'app_mention', severity: 'info' }]); assert.equal(app.masked, 'كلمني واتساب', 'mentioning an app alone is noted, not masked');
    assert.equal(MSG.detect('خدمة ممتازة وبالتوفيق').severity, null);
  });
  await t('working days run Sunday to Thursday', async () => {
    assert.equal(MSG.workingDaysBetween('2026-12-03T10:00:00+03:00', '2026-12-06T10:00:00+03:00'), 1, 'Thu -> Sun: Friday and Saturday do not count'); assert.equal(MSG.workingDaysBetween('2026-12-06T10:00:00+03:00', '2026-12-10T10:00:00+03:00'), 4); assert.equal(MSG.workingDaysBetween('2026-12-06T08:00:00+03:00', '2026-12-06T20:00:00+03:00'), 0);
  });

  console.log('messages and violations');
  const uid = await db.ins("INSERT INTO users(name,phone,ref_code) VALUES('عميل رسائل','966555090001','REFPAR1')"), uid2 = await db.ins("INSERT INTO users(name,phone,ref_code) VALUES('عميل آخر','966555090002','REFPAR2')");
  const mc = await walkTo([{ title: 'تصوير', provider_id: pA, offer_id: oA, amount: 800, deposit_pct: 100 }, { title: 'من المنصة', provider_id: platform, offer_id: oP, amount: 100, deposit_pct: 100 }]);
  await q('UPDATE cases SET user_id=? WHERE id=?', uid, mc); const [mi, plat] = (await q('SELECT id FROM case_items WHERE case_id=? ORDER BY id', mc)).map(r => r.id);
  const send = (side, body, scope = {}) => tx(h => MSGm.post(h, { itemId: mi, side, sender: side + ':t', body }, scope));
  await t('a vendor handing out a phone number: the customer sees it masked, staff see it all, and a violation opens', async () => {
    const r = await send('vendor', 'تواصل معي مباشرة على 0551234567 أرتب لك السعر', { providerId: pA }); assert.deepEqual([r.masked, r.flagged], [true, true]);
    const cust = await tx(h => MSGm.thread(h, mi, 'customer', { userId: uid })), staff = await tx(h => MSGm.thread(h, mi, 'staff'));
    assert.ok(!cust.messages[0].body.includes('0551234567') && cust.messages[0].body.includes(MSG.MASK) && cust.messages[0].original === undefined && cust.messages[0].flags === undefined);
    assert.equal(staff.messages[0].original, 'تواصل معي مباشرة على 0551234567 أرتب لك السعر'); assert.equal(staff.messages[0].flags[0].type, 'phone');
    const v = await one('SELECT * FROM vendor_violations WHERE message_id=?', r.id); assert.deepEqual([v.provider_id, v.kind, v.severity, v.status], [pA, 'off_platform_contact', 'warning', 'open']);
    assert.ok(Number((await one("SELECT count(*) n FROM case_log WHERE case_id=? AND kind='message_flag'", mc)).n) >= 1);
  });
  await t('asking to be paid elsewhere is a major violation; the customer is masked and flagged but never penalised', async () => {
    const r = await send('vendor', 'حوّل لي على SA03 8000 0000 6080 1016 7519 بدون عمولة', { providerId: pA }); const v = await one('SELECT kind, severity FROM vendor_violations WHERE message_id=?', r.id); assert.deepEqual([v.kind, v.severity], ['payment_redirect', 'major']);
    const before = Number((await one('SELECT count(*) n FROM vendor_violations')).n); const c = await send('customer', 'رقمي 0559998888 اتصل بي', { userId: uid }); assert.equal(c.flagged, true); assert.equal(Number((await one('SELECT count(*) n FROM vendor_violations')).n), before, 'no violation for a customer');
    await send('vendor', 'تمام، سأصلكم الأربعاء', { providerId: pA }); assert.equal(Number((await one('SELECT count(*) n FROM vendor_violations')).n), before, 'a clean message opens nothing');
  });
  await t('threads are private: another vendor, another customer, or a platform-run item are refused', async () => {
    await rejects(tx(h => MSGm.thread(h, mi, 'vendor', { providerId: pB })), 'NOT_FOUND'); await rejects(tx(h => MSGm.thread(h, mi, 'customer', { userId: uid2 })), 'NOT_FOUND');
    await rejects(tx(h => MSGm.post(h, { itemId: mi, side: 'vendor', sender: 'v', body: 'x' }, { providerId: pB })), 'NOT_FOUND'); await rejects(tx(h => MSGm.post(h, { itemId: mi, side: 'customer', sender: 'c', body: 'x' }, { userId: uid2 })), 'NOT_FOUND');
    await rejects(tx(h => MSGm.post(h, { itemId: plat, side: 'customer', sender: 'c', body: 'x' }, { userId: uid })), 'NO_VENDOR'); await rejects(send('customer', '   ', { userId: uid }), 'EMPTY');
    await q("UPDATE case_items SET stage='CANCELLED' WHERE id=?", plat); const pen = await mkCase([{ title: 'ب', provider_id: pA, offer_id: oA, amount: 10, deposit_pct: 100 }]); const pi = (await one('SELECT id FROM case_items WHERE case_id=?', pen)).id; await q('UPDATE cases SET user_id=? WHERE id=?', uid, pen);
    await rejects(tx(h => MSGm.post(h, { itemId: pi, side: 'customer', sender: 'c', body: 'x' }, { userId: uid })), 'NOT_OPEN');
  });
  await t('messages cannot be edited or deleted; flagged ones list for review and can be marked reviewed; staff can join', async () => {
    await assert.rejects(q("UPDATE case_messages SET body='x'")); await assert.rejects(q('DELETE FROM case_messages'));
    const l = ok(await A('GET', '/api/admin/messages?reviewed=0')).messages; assert.ok(l.length >= 3 && l.every(m => m.flags.length)); ok(await A('POST', `/api/admin/messages/${l[0].id}/review`, {})); assert.equal(ok(await A('GET', '/api/admin/messages?reviewed=0')).messages.length, l.length - 1);
    ok(await A('POST', `/api/admin/messages/item/${mi}`, { body: 'نتابع الموضوع معكما' })); assert.equal((await tx(h => MSGm.thread(h, mi, 'customer', { userId: uid }))).messages.at(-1).body, 'نتابع الموضوع معكما');
  });
  await t('more than 30 messages an hour from one side are slowed down', async () => {
    const b = await walkTo([{ title: 'ضغط', provider_id: pA, offer_id: oA, amount: 20, deposit_pct: 100 }]); const bi = (await one('SELECT id FROM case_items WHERE case_id=?', b)).id; await q('UPDATE cases SET user_id=? WHERE id=?', uid, b);
    for (let i = 0; i < 30; i++) await tx(h => MSGm.post(h, { itemId: bi, side: 'customer', sender: 'c', body: 'رسالة ' + i }, { userId: uid })); await rejects(tx(h => MSGm.post(h, { itemId: bi, side: 'customer', sender: 'c', body: 'زائدة' }, { userId: uid })), 'SLOW_DOWN');
  });
  let vid;
  await t('a violation needs a reasoned decision; upholding needs an action; a decision is made once; repeat offences show', async () => {
    const list = ok(await A('GET', '/api/admin/violations')); vid = list.violations.find(v => v.kind === 'off_platform_contact').id;
    assert.equal((await A('POST', `/api/admin/violations/${vid}/decide`, { outcome: 'upheld', action: 'warning' })).j.code, 'NOTE_REQUIRED'); assert.equal((await A('POST', `/api/admin/violations/${vid}/decide`, { outcome: 'upheld', note: 'ثابتة' })).j.code, 'ACTION_REQUIRED'); assert.equal((await A('POST', `/api/admin/violations/${vid}/decide`, { outcome: 'maybe', note: 'x' })).j.code, 'BAD_OUTCOME');
    ok(await A('POST', `/api/admin/violations/${vid}/decide`, { outcome: 'upheld', action: 'warning', note: 'شاركت رقمك' })); assert.equal((await A('POST', `/api/admin/violations/${vid}/decide`, { outcome: 'dismissed', note: 'x' })).j.code, 'BAD_STATE');
    const redirect = list.violations.find(v => v.kind === 'payment_redirect').id; ok(await A('POST', `/api/admin/violations/${redirect}/decide`, { outcome: 'upheld', action: 'suspension_recommended', note: 'طلب دفعاً خارجياً' }));
    for (let i = 0; i < 2; i++) { const m = await send('vendor', `انظر @handle_${i}_x`, { providerId: pA }); const v = await one('SELECT id FROM vendor_violations WHERE message_id=?', m.id); ok(await A('POST', `/api/admin/violations/${v.id}/decide`, { outcome: 'upheld', action: 'warning', note: 'تكرار' })); }
    const st = ok(await A('GET', '/api/admin/violations')).standing.find(s => s.providerId === pA); assert.deepEqual([st.upheld12m >= 3, st.escalate], [true, true]);
  });
  await t('the vendor may object within 3 working days of the decision, only to its own violations, once', async () => {
    const bad = await send('vendor', 'تعال على @another_one', { providerId: pA }); const v2 = (await one('SELECT id FROM vendor_violations WHERE message_id=?', bad.id)).id; ok(await A('POST', `/api/admin/violations/${v2}/decide`, { outcome: 'upheld', action: 'warning', note: 'ثابتة' }));
    await rejects(tx(h => MSGm.object(h, v2, 'ظلم', pB)), 'NOT_FOUND'); await rejects(tx(h => MSGm.object(h, v2, '', pA)), 'EMPTY');
    await tx(h => MSGm.object(h, v2, 'الرقم كان للمنصة', pA)); assert.equal((await one('SELECT status FROM vendor_violations WHERE id=?', v2)).status, 'objected'); await rejects(tx(h => MSGm.object(h, v2, 'مرة أخرى', pA)), 'BAD_STATE');
    ok(await A('POST', `/api/admin/violations/${v2}/decide`, { outcome: 'dismissed', note: 'قُبل الاعتراض' })); assert.equal((await one('SELECT status, action FROM vendor_violations WHERE id=?', v2)).action, 'none');
    await q("UPDATE vendor_violations SET decided_at = now() - interval '10 days' WHERE id=?", vid); await rejects(tx(h => MSGm.object(h, vid, 'متأخر', pA)), 'TOO_LATE');
  });

  console.log('alternates and contingency plans');
  const pC = await mkVendor('مورد ج', '966500433333'), pD = await mkVendor('مورد د', '966500444444'), pE = await mkVendor('مورد هـ', '966500455555');
  const oCc = await offer(svcId, pC, 'عرض ج'), oD = await offer(svcId, pD, 'عرض د'), oE = await offer(svcId, pE, 'عرض هـ'); for (const [o, p] of [[oA, 800], [oB, 790], [oCc, 810], [oD, 1200], [oE, 805]]) await q('UPDATE service_offers SET price_from=? WHERE id=?', p, o);
  const day = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
  const ac = await walkTo([{ title: 'تصوير الحفل', provider_id: pA, offer_id: oA, amount: 800, deposit_pct: 100 }]), ai = (await one('SELECT id FROM case_items WHERE case_id=?', ac)).id; await q('UPDATE case_items SET scheduled_for=? WHERE id=?', day, ai);
  const alt = ALT({ fail, log: svc.log, reassign: svc.reassign, task: svc.task, scoreOf: (h, p) => QLm.scorecard(h, { providerId: p }), db });
  await t('plans are validated; planned backups come first, then others closest in price; blocked dates and suspended vendors are left out', async () => {
    assert.equal((await A('POST', '/api/admin/alternates/plans', { providerId: pA, backupProviderId: pA })).j.code, 'SAME_PROVIDER'); assert.equal((await A('POST', '/api/admin/alternates/plans', { providerId: pA, backupProviderId: pD, rank: 12 })).j.code, 'BAD_RANK'); assert.equal((await A('POST', '/api/admin/alternates/plans', { providerId: platform, backupProviderId: pD })).j.code, 'BAD_PROVIDER');
    const plan = ok(await A('POST', '/api/admin/alternates/plans', { providerId: pA, backupProviderId: pD, rank: 1, note: 'بديل أول' })); assert.equal((await A('POST', '/api/admin/alternates/plans', { providerId: pA, backupProviderId: pD })).s, 409);
    await q("INSERT INTO offer_availability(offer_id,kind,date_from,date_to) VALUES(?, 'blocked', ?::date, ?::date)", oCc, day, day); await q("UPDATE vendors SET status='suspended', is_active=0 WHERE id=(SELECT vendor_id FROM providers WHERE id=?)", pE);
    const s = ok(await A('GET', `/api/admin/alternates/suggest?itemId=${ai}`)).suggestions; assert.equal(s[0].providerId, pD); assert.deepEqual([s[0].planned, s[0].rank, s[0].priceDiff], [true, 1, 400]);
    assert.ok(s.some(x => x.providerId === pB) && !s.some(x => x.providerId === pC) && !s.some(x => x.providerId === pE) && !s.some(x => x.providerId === pA), JSON.stringify(s.map(x => x.provider)));
    ok(await A('POST', `/api/admin/alternates/plans/${plan.id}/stop`, {})); assert.equal(ok(await A('GET', `/api/admin/alternates/suggest?itemId=${ai}`)).suggestions[0].planned, false);
  });
  await t('assigning an alternate reassigns through the normal path: the commission is recomputed for the new vendor and the old snapshot is kept', async () => {
    assert.equal((await A('POST', '/api/admin/alternates/assign', { itemId: ai, providerId: pA })).j.code, 'SAME_PROVIDER'); assert.equal((await A('POST', '/api/admin/alternates/assign', { itemId: ai, providerId: pE })).j.code, 'BAD_PROVIDER');
    ok(await A('POST', '/api/admin/fees/rules', { scope: 'vendor', ref: pB, ratePct: 10, note: 'اتفاق خاص' }));
    ok(await A('POST', '/api/admin/alternates/assign', { itemId: ai, providerId: pB, offerId: oB, note: 'اعتذر المورد' }));
    const it = await one('SELECT provider_id, offer_id, meta FROM case_items WHERE id=?', ai); assert.deepEqual([it.provider_id, it.offer_id], [pB, oB]);
    const fees = await q('SELECT provider_id, rate_bp, superseded_at FROM item_fees WHERE case_item_id=? ORDER BY id', ai); assert.equal(fees.length, 2); assert.deepEqual([fees[0].provider_id, fees[0].superseded_at !== null, fees[1].provider_id, fees[1].rate_bp], [pA, true, pB, 1000]);
    assert.ok(Number((await one("SELECT count(*) n FROM case_log WHERE case_id=? AND kind='alternate'", ac)).n) >= 1);
    assert.equal((await A('POST', '/api/admin/alternates/assign', { itemId: ai, providerId: pC, offerId: oB })).j.code, 'BAD_OFFER', 'the offer must belong to the chosen vendor');
    await q("UPDATE case_items SET stage='ACCEPTED' WHERE id=?", ai); assert.equal((await A('POST', '/api/admin/alternates/assign', { itemId: ai, providerId: pD })).j.code, 'ITEM_CLOSED');
  });
  await t('when a vendor is unavailable or cancels, ONE task with the best suggestions is opened per item', async () => {
    const uc = await walkTo([{ title: 'ورد الحفل', provider_id: pA, offer_id: oA, amount: 500, deposit_pct: 100 }]), ui = (await one('SELECT id FROM case_items WHERE case_id=?', uc)).id; await q("UPDATE case_items SET stage='SUPPLIER_UNAVAILABLE' WHERE id=?", ui);
    assert.equal((await alt.chase()).tasks >= 1, true); const tasks = async () => Number((await one("SELECT count(*) n FROM case_tasks WHERE case_id=? AND title LIKE 'إيجاد مورد بديل%'", uc)).n); assert.equal(await tasks(), 1);
    const title = (await one("SELECT title FROM case_tasks WHERE case_id=? AND title LIKE 'إيجاد مورد بديل%'", uc)).title; assert.ok(/مورد/.test(title)); assert.equal((await alt.chase()).tasks, 0); assert.equal(await tasks(), 1, 'not repeated after the team closes it');
    await q("UPDATE case_tasks SET status='done' WHERE case_id=?", uc); await alt.chase(); assert.equal(await tasks(), 1, 'closed tasks are not recreated');
  });

  console.log('staged vendor approval');
  const sup3Phone = '0533000081'; ok(await A('POST', '/api/admin/admins', { phone: sup3Phone, name: 'مراجع ثالث', role: 'supervisor' })); await signIn('sup3', sup3Phone, 'admin');
  const nv = await db.ins("INSERT INTO vendors(name,category,category_label,phone,city,status,is_active) VALUES('مورد جديد','flowers','ورد','966500466666','جدة','pending_review',0)");
  await t('while enforcement is off the single-step approval still works', async () => {
    const free = await db.ins("INSERT INTO vendors(name,category,category_label,phone,city,status,is_active) VALUES('مورد حر','flowers','ورد','966500477777','جدة','pending_review',0)");
    ok(await A('POST', `/api/admin/vendors/${free}/status`, { status: 'approved' })); assert.equal((await one('SELECT status FROM vendors WHERE id=?', free)).status, 'approved');
  });
  await t('once on, approval waits for documents, then legal, then technical, each by a different person', async () => {
    ok(await A('PUT', '/api/admin/vendor-reviews/config', { enforce: true }));
    const blocked = await A('POST', `/api/admin/vendors/${nv}/status`, { status: 'approved' }); assert.equal(blocked.s, 409); assert.equal(blocked.j.code, 'REVIEW_INCOMPLETE'); assert.equal((await A('POST', `/api/admin/vendors/${nv}/approve`, {})).s, 409);
    assert.equal((await A('POST', `/api/admin/vendor-reviews/${nv}/legal`, { decision: 'approved', note: 'x' })).j.code, 'PREVIOUS_STAGE');
    assert.equal((await A('POST', `/api/admin/vendor-reviews/${nv}/documents`, { decision: 'approved' })).j.code, 'NOTE_REQUIRED'); assert.equal((await A('POST', `/api/admin/vendor-reviews/${nv}/documents`, { decision: 'maybe', note: 'x' })).j.code, 'BAD_DECISION');
    ok(await A('POST', `/api/admin/vendor-reviews/${nv}/documents`, { decision: 'changes', note: 'السجل التجاري غير واضح' })); assert.equal((await A('POST', `/api/admin/vendor-reviews/${nv}/legal`, { decision: 'approved', note: 'x' })).j.code, 'PREVIOUS_STAGE', 'a stage needing changes does not unlock the next');
    ok(await A('POST', `/api/admin/vendor-reviews/${nv}/documents`, { decision: 'approved', note: 'الوثائق سليمة' }));
    assert.equal((await A('POST', `/api/admin/vendor-reviews/${nv}/legal`, { decision: 'approved', note: 'x' })).j.code, 'SAME_PERSON');
    ok(await S('POST', `/api/admin/vendor-reviews/${nv}/legal`, { decision: 'approved', note: 'السجل والعقد سليمان' })); assert.equal((await S('POST', `/api/admin/vendor-reviews/${nv}/technical`, { decision: 'approved', note: 'x' })).j.code, 'SAME_PERSON');
    assert.equal((await A('POST', `/api/admin/vendors/${nv}/status`, { status: 'approved' })).j.code, 'REVIEW_INCOMPLETE', 'technical is still missing');
    const done = ok(await C3('POST', `/api/admin/vendor-reviews/${nv}/technical`, { decision: 'approved', note: 'العروض مطابقة' })); assert.deepEqual(done.stages.map(s => s.decision), ['approved', 'approved', 'approved']);
    ok(await A('POST', `/api/admin/vendors/${nv}/status`, { status: 'approved' })); assert.equal((await one('SELECT status FROM vendors WHERE id=?', nv)).status, 'approved');
  });
  await t('every decision is kept; resuming an already-approved vendor needs no review; the list shows progress', async () => {
    await assert.rejects(q("UPDATE vendor_reviews SET note='x'")); await assert.rejects(q('DELETE FROM vendor_reviews')); assert.equal(Number((await one('SELECT count(*) n FROM vendor_reviews WHERE vendor_id=?', nv)).n), 4);
    ok(await A('POST', `/api/admin/vendors/${nv}/status`, { status: 'suspended', note: 'مراجعة' })); ok(await A('POST', `/api/admin/vendors/${nv}/status`, { status: 'approved' }));
    const w = await db.ins("INSERT INTO vendors(name,category,category_label,phone,city,status,is_active) VALUES('قيد المراجعة','flowers','ورد','966500488888','جدة','pending_review',0)"); const l = ok(await A('GET', '/api/admin/vendor-reviews')); assert.ok(l.vendors.find(v => v.id === w).stages.every(s => s.decision === null)); assert.equal(l.config.enforce, true);
    ok(await A('PUT', '/api/admin/vendor-reviews/config', { enforce: false }));
  });

  console.log('legal workflow');
  const LG = require('../legal'); const live = async slug => (await LG.current(db, slug));
  const liveText = async slug => { const v = ok(await A('GET', '/api/admin/legal')).docs.find(d => d.slug === slug); return v; };
  await t('a draft is written against the text in force; it needs a change note, a real change, and one open draft per document', async () => {
    const doc = await liveText('refund'), body = doc.body + '\n- بند جديد للاختبار';
    const d = ok(await A('POST', '/api/admin/legal-drafts', { slug: 'refund', body, note: '' })).id; assert.equal((await A('POST', `/api/admin/legal-drafts/${d}/submit`, {})).j.code, 'NOTE_REQUIRED');
    assert.equal((await A('POST', '/api/admin/legal-drafts', { slug: 'refund', body })).j.code, 'OPEN_DRAFT'); const det = ok(await A('GET', `/api/admin/legal-drafts/${d}`)); assert.deepEqual([det.status, det.stale, det.added.length, det.removed.length], ['draft', false, 1, 0]);
    ok(await A('PUT', `/api/admin/legal-drafts/${d}`, { note: 'إضافة بند اختباري' })); ok(await A('POST', `/api/admin/legal-drafts/${d}/withdraw`, {}));
    const same = ok(await A('POST', '/api/admin/legal-drafts', { slug: 'refund', note: 'لا تغيير' })).id; assert.equal((await A('POST', `/api/admin/legal-drafts/${same}/submit`, {})).j.code, 'NO_CHANGE'); ok(await A('POST', `/api/admin/legal-drafts/${same}/withdraw`, {}));
    assert.equal((await A('POST', '/api/admin/legal-drafts', { slug: 'nothing', body })).j.code, 'BAD_SLUG');
  });
  let did;
  await t('placeholders need an explicit acknowledgement before review', async () => {
    const vt = await liveText('vendor-terms'); assert.ok((vt.body.match(/\(يُحدَّد لاحقاً\)/g) || []).length > 0, 'the vendor terms still carry placeholders');
    const d = ok(await A('POST', '/api/admin/legal-drafts', { slug: 'vendor-terms', body: vt.body + '\n- سطر اختبار', note: 'اختبار' })).id; const r = await A('POST', `/api/admin/legal-drafts/${d}/submit`, {}); assert.equal(r.j.code, 'PLACEHOLDERS');
    ok(await A('POST', `/api/admin/legal-drafts/${d}/submit`, { acknowledge: true })); ok(await S('POST', `/api/admin/legal-drafts/${d}/review`, { decision: 'reject', note: 'تُستكمل الفراغات أولاً' })); assert.equal((await one('SELECT status FROM legal_drafts WHERE id=?', d)).status, 'rejected');
    ok(await A('PUT', `/api/admin/legal-drafts/${d}`, { body: vt.body + '\n- سطر اختبار مصحّح' })); const back = await one('SELECT status, submitted_by FROM legal_drafts WHERE id=?', d); assert.deepEqual([back.status, back.submitted_by], ['draft', null]); ok(await A('POST', `/api/admin/legal-drafts/${d}/withdraw`, {}));
  });
  await t('the reviewer is someone else; approval needs a date that is not in the past; publishing waits for it', async () => {
    const doc = await liveText('privacy'), body = doc.body + '\n- بند خصوصية للاختبار'; did = ok(await A('POST', '/api/admin/legal-drafts', { slug: 'privacy', body, note: 'بند اختباري' })).id; ok(await A('POST', `/api/admin/legal-drafts/${did}/submit`, {}));
    const self = await A('POST', `/api/admin/legal-drafts/${did}/review`, { decision: 'approve', effectiveOn: '2099-01-01' }); assert.equal(self.s, 403); assert.equal(self.j.code, 'SAME_PERSON');
    assert.equal((await S('POST', `/api/admin/legal-drafts/${did}/review`, { decision: 'approve', effectiveOn: '2020-01-01' })).j.code, 'BAD_DATE'); assert.equal((await S('POST', `/api/admin/legal-drafts/${did}/review`, { decision: 'approve' })).j.code, 'BAD_DATE');
    ok(await S('POST', `/api/admin/legal-drafts/${did}/review`, { decision: 'approve', note: 'موافق', effectiveOn: '2099-01-01' })); assert.equal((await A('POST', `/api/admin/legal-drafts/${did}/publish`, {})).j.code, 'NOT_YET');
    assert.equal(Number((await one("SELECT count(*) n FROM legal_revisions WHERE slug='privacy'")).n), 0, 'nothing is live until the day');
  });
  await t('on its day the draft becomes the text in force, exactly like a direct edit; the worker does it by itself', async () => {
    const before = await LG.version(db, 'privacy'); await q("UPDATE legal_drafts SET effective_on = (now() AT TIME ZONE 'Asia/Riyadh')::date WHERE id=?", did);
    const n = await LG.publishDue(); assert.equal(n, 1); const d = await one('SELECT status, published_rev FROM legal_drafts WHERE id=?', did); assert.equal(d.status, 'published'); const cur = await LG.current(db, 'privacy'); assert.equal(cur.id, d.published_rev); assert.ok(cur.body.includes('بند خصوصية للاختبار'));
    assert.notEqual(await LG.version(db, 'privacy'), before, 'the version customers accept changes'); assert.equal(await LG.publishDue(), 0, 'once');
    const later = ok(await A('POST', '/api/admin/legal-drafts', { slug: 'terms', body: (await liveText('terms')).body + '\n- لاحقاً', note: 'لاحق' })).id; ok(await A('POST', `/api/admin/legal-drafts/${later}/submit`, {})); ok(await S('POST', `/api/admin/legal-drafts/${later}/review`, { decision: 'approve', effectiveOn: '2099-06-01' })); assert.equal(await LG.publishDue(), 0, 'a future date stays put'); ok(await A('POST', `/api/admin/legal-drafts/${later}/withdraw`, {}));
  });
  await t('a draft written against text that has since changed is stale and cannot be published', async () => {
    const t0 = await liveText('refund'), d = ok(await A('POST', '/api/admin/legal-drafts', { slug: 'refund', body: t0.body + '\n- سطر أ', note: 'أ' })).id; ok(await A('POST', `/api/admin/legal-drafts/${d}/submit`, {})); ok(await S('POST', `/api/admin/legal-drafts/${d}/review`, { decision: 'approve', effectiveOn: '2099-01-01' }));
    ok(await A('PUT', '/api/admin/legal/refund', { rev: t0.rev, body: t0.body + '\n- تعديل مباشر في الأثناء' })); await q("UPDATE legal_drafts SET effective_on=(now() AT TIME ZONE 'Asia/Riyadh')::date WHERE id=?", d);
    assert.equal((await A('POST', `/api/admin/legal-drafts/${d}/publish`, {})).j.code, 'STALE'); assert.equal(ok(await A('GET', `/api/admin/legal-drafts/${d}`)).stale, true); assert.equal(await LG.publishDue(), 0); ok(await A('POST', `/api/admin/legal-drafts/${d}/withdraw`, {}));
  });
  await t('once compulsory, direct editing is refused; reviewers need their own permission; the agreement document shows who accepted what', async () => {
    ok(await A('PUT', '/api/admin/legal-drafts/config', { enforce: true })); const t1 = await liveText('terms'); const r = await A('PUT', '/api/admin/legal/terms', { rev: t1.rev, body: t1.body + '\n- مباشر' }); assert.equal(r.s, 409); assert.equal(r.j.code, 'WORKFLOW_REQUIRED'); ok(await A('PUT', '/api/admin/legal-drafts/config', { enforce: false }));
    const P = require('../modules/access/permissions'); for (const k of ['legal.review', 'vendors.review_documents', 'vendors.review_legal', 'vendors.review_technical', 'violations.manage', 'einvoice.manage', 'alternates.manage']) { assert.ok(P.KEYS.includes(k), k); assert.ok(!P.SYSTEM_ONLY.includes(k), k); }
    assert.ok(require('../modules/access/mfa').SENSITIVE.includes('legal.review') && require('../modules/access/mfa').SENSITIVE.includes('einvoice.manage'));
    await q("UPDATE vendors SET terms_accepted_at=now(), terms_version='2026-12-02' WHERE id=?", nv); const page = await fetch(BASE + `/api/admin/vendors/${nv}/agreement/print`, { headers: { cookie: Object.entries(jars.admin).map(([a, b]) => `${a}=${b}`).join('; ') } }); const html = await page.text();
    assert.equal(page.status, 200); assert.ok(html.includes('مورد جديد') && html.includes('2026-12-02') && html.includes('البصمة الرقمية')); assert.equal((await fetch(BASE + '/api/admin/vendors/99999/agreement/print', { headers: { cookie: Object.entries(jars.admin).map(([a, b]) => `${a}=${b}`).join('; ') } })).status, 404);
  });

  console.log('e-invoicing readiness');
  await t('configuration is validated; the secret is stored encrypted and never returned', async () => {
    assert.equal((await A('PUT', '/api/admin/einvoice/config', { enabled: true, mode: 'moon' })).j.code, 'BAD_MODE'); assert.equal((await A('PUT', '/api/admin/einvoice/config', { enabled: true, mode: 'sandbox' })).j.code, 'INCOMPLETE');
    assert.equal((await A('PUT', '/api/admin/einvoice/config', { enabled: true, mode: 'sandbox', baseUrl: 'http://zatca.example.com', csid: 'a', secret: 'b' })).j.code, 'BAD_URL');
    const st = ok(await A('GET', '/api/admin/einvoice/status')); assert.equal(st.config.enabled, false); assert.equal(st.readyToSend, false); assert.ok(st.reasons.length >= 2);
  });
  ok(await A('PUT', '/api/admin/fees/entity', { name: 'مؤسسة اختبار & شركاه', crNumber: '1010000000', vatNumber: '300000000000003', vatRatePct: 15, city: 'الرياض', address: 'شارع <العليا>' }));
  const accepted = async (provider, offerId, amount) => { const c = await mkCase([{ title: 'خدمة "خاصة" & <م>', provider_id: provider, offer_id: offerId, amount, deposit_pct: 100 }]); const i = (await one('SELECT id FROM case_items WHERE case_id=?', c)).id; await tx(h => svc.recordPayment(h, { caseId: c, kind: 'payment', amount, method: 'bank', idemKey: 'ein-' + c })); await q("UPDATE case_items SET stage='ACCEPTED' WHERE id=?", i); await tx(h => svc.fees.complete(h, i)); return c; };
  const c0 = await accepted(pA, oA, 100), before = ok(await A('POST', '/api/admin/invoices/customer', { caseId: c0 }));
  ok(await A('PUT', '/api/admin/einvoice/config', { enabled: true, mode: 'simulation' }));
  const c1 = await accepted(pA, oA, 1000), c2 = await accepted(pC, oCc, 400);
  const inv1 = ok(await A('POST', '/api/admin/invoices/customer', { caseId: c1 })), invC = ok(await A('POST', '/api/admin/invoices/commission', { providerId: pC })), cn = ok(await A('POST', `/api/admin/invoices/${inv1.id}/credit-note`, { amount: 230, reason: 'خصم' }));
  await t('every invoice issued after switch-on gets a gapless counter, the previous hash, UBL XML and a basic QR; earlier ones are left alone', async () => {
    const r = ok(await A('POST', '/api/admin/einvoice/run', {})); assert.equal(r.prepared, 3); const docs = await q('SELECT d.*, i.number, i.kind FROM einvoice_documents d JOIN invoices i ON i.id=d.invoice_id ORDER BY d.icv');
    assert.deepEqual(docs.map(d => d.icv), [1, 2, 3]); assert.equal(docs[0].previous_hash, EIN.INITIAL_PIH); assert.equal(docs[1].previous_hash, docs[0].invoice_hash); assert.equal(docs[2].previous_hash, docs[1].invoice_hash);
    for (const d of docs) assert.equal(d.invoice_hash, EIN.sha256b64(d.xml), 'the hash is of the XML as stored'); assert.ok(!docs.some(d => d.invoice_id === before.id));
    assert.equal(await tx(h => EIN({ fail, secretbox }).prepare(h)), 0, 'prepared once'); assert.deepEqual(docs.map(d => d.kind), ['customer', 'commission', 'credit_note']);
  });
  await t('the XML is well formed, escaped, typed (simplified / standard / credit note) and carries the counter and the chain', async () => {
    const docs = await q('SELECT d.xml, d.uuid, d.icv, d.previous_hash FROM einvoice_documents d ORDER BY d.icv'); const [cust, comm, credit] = docs.map(d => d.xml);
    for (const x of [cust, comm, credit]) { const open = (x.match(/<([A-Za-z:]+)[ >]/g) || []).filter(s => !s.startsWith('<?')).length, close = (x.match(/<\/[A-Za-z:]+>/g) || []).length, selfc = (x.match(/\/>/g) || []).length; assert.equal(open, close + selfc, 'balanced'); assert.ok(x.startsWith('<?xml version="1.0" encoding="UTF-8"?>') && x.endsWith('</Invoice>')); assert.ok(!/<script|[^&]&[^a-z#]/.test(x.replace(/&amp;|&lt;|&gt;|&quot;|&apos;/g, ''))); }
    assert.ok(cust.includes('name="0200000">388') && comm.includes('name="0100000">388') && credit.includes('name="0200000">381') && credit.includes(`<cbc:ID>${inv1.number}</cbc:ID></cac:InvoiceDocumentReference>`));
    assert.ok(cust.includes('مؤسسة اختبار &amp; شركاه') && cust.includes('خدمة &quot;خاصة&quot; &amp; &lt;م&gt;') && cust.includes('<cbc:TaxAmount currencyID="SAR">150.00</cbc:TaxAmount>') && cust.includes('<cbc:PayableAmount currencyID="SAR">1150.00</cbc:PayableAmount>'));
    assert.ok(cust.includes('<cbc:UUID>1</cbc:UUID>') && cust.includes(docs[0].previous_hash) && comm.includes('<cbc:UUID>2</cbc:UUID>') && cust.includes(`<cbc:UUID>${docs[0].uuid}</cbc:UUID>`));
  });
  await t('the basic QR payload decodes to seller, tax number, time, total and VAT', async () => {
    const d = await one('SELECT qr FROM einvoice_documents WHERE icv=1'), f = EIN.untlv(d.qr); assert.deepEqual([f[1], f[2], f[4], f[5]], ['مؤسسة اختبار & شركاه', '300000000000003', '1150.00', '150.00']); assert.match(f[3], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.deepEqual(EIN.untlv(EIN.tlv([[1, 'أ'], [2, '123']])), { 1: 'أ', 2: '123' }); assert.throws(() => EIN.tlv([[1, 'x'.repeat(300)]]));
    const html = await tx(h => INVm.html(h, inv1.id)); assert.ok(html.includes('رمز الاستجابة السريعة') && html.includes(d.qr)); await assert.rejects(q("UPDATE einvoice_documents SET xml='x'")); await assert.rejects(q('DELETE FROM einvoice_documents'));
    const x = await fetch(BASE + `/api/admin/einvoice/${inv1.id}/xml`, { headers: { cookie: Object.entries(jars.admin).map(([a, b]) => `${a}=${b}`).join('; ') } }); assert.match(x.headers.get('content-type'), /xml/); assert.equal((await fetch(BASE + `/api/admin/einvoice/${before.id}/xml`, { headers: { cookie: Object.entries(jars.admin).map(([a, b]) => `${a}=${b}`).join('; ') } })).status, 404);
  });
  await t('nothing is sent in simulation, nor without a signer: submissions are blocked and say why', async () => {
    const st = ok(await A('GET', '/api/admin/einvoice/status')); assert.equal(st.counts.blocked, 3); assert.ok(st.submissions.every(s => s.status === 'blocked' && /المحاكاة|التوقيع/.test(s.error))); assert.equal(st.readyToSend, false);
  });
  await t('with a signer and credentials the queue reports and clears; rejections are final; server errors and outages retry later', async () => {
    const seen = []; let mode = 'ok'; const srv2 = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { seen.push({ url: req.url, auth: req.headers.authorization, ver: req.headers['accept-version'], body: JSON.parse(b || '{}') }); const code = mode === 'ok' ? 202 : mode === 'bad' ? 400 : 503; res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ status: code === 202 ? 'REPORTED' : 'ERR' })); }); });
    await new Promise(r => srv2.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv2.address().port}`;
    const signer = async ({ xml }) => ({ xml: xml.replace('</Invoice>', '<!--signed--></Invoice>') }), e2 = EIN({ fail, secretbox, signer });
    ok(await A('PUT', '/api/admin/einvoice/config', { enabled: true, mode: 'sandbox', baseUrl: base, csid: 'CSID-123', secret: 'topsecret' }));
    assert.ok(String((await one("SELECT value FROM gateway_config WHERE key='einvoice.config'")).value).includes('enc:') && !String((await one("SELECT value FROM gateway_config WHERE key='einvoice.config'")).value).includes('topsecret'), 'the secret is encrypted at rest'); assert.equal(ok(await A('GET', '/api/admin/einvoice/status')).config.secret, undefined);
    assert.equal(Number((await one("SELECT count(*) n FROM einvoice_submissions WHERE status='pending'")).n), 3, 'a changed setup gives blocked submissions another go');
    const r = await tx(h => e2.process(h)); assert.equal(r.sent, 3); const subs = await q('SELECT s.status, s.mode, d.icv FROM einvoice_submissions s JOIN einvoice_documents d ON d.invoice_id=s.invoice_id ORDER BY d.icv'); assert.deepEqual(subs.map(s => [s.mode, s.status]), [['reporting', 'reported'], ['clearance', 'cleared'], ['reporting', 'reported']]);
    const first = seen[0]; assert.equal(first.url, '/invoices/reporting/single'); assert.equal(seen[1].url, '/invoices/clearance/single'); assert.equal(first.auth, 'Basic ' + Buffer.from('CSID-123:topsecret').toString('base64')); assert.equal(first.ver, 'V2');
    const doc1 = await one('SELECT uuid, invoice_hash FROM einvoice_documents WHERE icv=1'); assert.deepEqual([first.body.uuid, first.body.invoiceHash], [doc1.uuid, doc1.invoice_hash]); assert.ok(Buffer.from(first.body.invoice, 'base64').toString().endsWith('<!--signed--></Invoice>'));
    // new invoices: one rejected for good, one hits a server error, then recovers
    const c3 = await accepted(pA, oA, 300), i3 = ok(await A('POST', '/api/admin/invoices/customer', { caseId: c3 })); await tx(h => e2.prepare(h)); mode = 'bad'; await tx(h => e2.process(h));
    const rej = await one('SELECT status, attempts, last_error FROM einvoice_submissions WHERE invoice_id=?', i3.id); assert.deepEqual([rej.status, rej.attempts], ['rejected', 1]); const n0 = seen.length; await tx(h => e2.process(h)); assert.equal(seen.length, n0, 'a rejection is not resent');
    const c4 = await accepted(pA, oA, 310), i4 = ok(await A('POST', '/api/admin/invoices/customer', { caseId: c4 })); await tx(h => e2.prepare(h)); mode = 'down'; await tx(h => e2.process(h)); const f = await one('SELECT status, attempts, next_attempt_at > now() later FROM einvoice_submissions WHERE invoice_id=?', i4.id); assert.deepEqual([f.status, f.attempts, f.later], ['failed', 1, true]);
    const n1 = seen.length; await tx(h => e2.process(h)); assert.equal(seen.length, n1, 'not retried before its time'); await q('UPDATE einvoice_submissions SET next_attempt_at=now() - interval \'1 minute\' WHERE invoice_id=?', i4.id); mode = 'ok'; await tx(h => e2.process(h)); assert.equal((await one('SELECT status FROM einvoice_submissions WHERE invoice_id=?', i4.id)).status, 'reported');
    const c5 = await accepted(pA, oA, 320), i5 = ok(await A('POST', '/api/admin/invoices/customer', { caseId: c5 })); await tx(h => e2.prepare(h)); await new Promise(r => srv2.close(r)); await tx(h => e2.process(h)); const out = await one('SELECT status, last_error FROM einvoice_submissions WHERE invoice_id=?', i5.id); assert.equal(out.status, 'failed'); assert.match(out.last_error, /تعذر الاتصال/);
    const st = ok(await A('GET', '/api/admin/einvoice/status')); assert.equal(st.readyToSend, false, 'the running server has no signer configured, so it reports it is not ready'); assert.ok(st.reasons.some(x => /التوقيع/.test(x)));
  });

  srv.close(); await ndb.stop(); await db.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} checks passed`); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
