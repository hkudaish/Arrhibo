'use strict';
// Price governance: every provider prices its services, prices change through a reviewable, logged path, nothing booked is touched,
// and customers with an unpaid cart are told.   Runs the real app in-process on a throw-away local Postgres (PGlite).   node scripts/test-prices.js
process.env.ADMIN_PHONES = '0500000071'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
process.env.OUTBOX_BACKOFF_SEC = '0'; process.env.JOB_BACKOFF_SEC = '0';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-prices-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server');
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  const jars = {}; const call = async (who, method, url, body) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const signIn = async (who, phone, purpose, extra = {}) => { const r = await call(who, 'POST', '/api/otp/request', { phone, purpose }); assert.equal(r.s, 200, JSON.stringify(r.j)); const v = await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.j.devCode, terms: true, ...extra }); assert.equal(v.s, 200, JSON.stringify(v.j)); };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j)); return r.j; };
  const one = (sql, ...a) => db.one(sql, ...a), q = (sql, ...a) => db.q(sql, ...a);
  const adm = (m, u, b) => call('admin', m, u, b);
  const flush = () => new Promise(r => setTimeout(r, 50));

  await signIn('admin', '0500000071', 'admin');
  const svc = await one("SELECT id FROM services WHERE slug='wedding-prep'") || (await adm('GET', '/api/admin/services')).j.find(s => s.slug === 'wedding-prep');
  const SID = svc.id, platform = (await one("SELECT id FROM providers WHERE kind='platform'")).id;
  const mkVendor = async (n, phone) => { const id = ok(await adm('POST', '/api/admin/vendors', { name: 'مورد تسعير ' + n, category: 'wedding-prep', phone, city: 'الرياض', status: 'approved', password: 'secret12' })).id; await signIn('v' + n, phone, 'vendor'); return { id, pid: (await one('SELECT id FROM providers WHERE vendor_id=?', id)).id, who: 'v' + n }; };
  const A = await mkVendor(1, '966577100001'), B = await mkVendor(2, '966577100002');
  const compare = async (guests = 100) => ok(await call('anon', 'POST', '/api/services/wedding-prep/compare', { inputs: { q: { guests } } })).offers;
  const find = async (id, guests) => (await compare(guests)).find(o => o.id === id);
  const policy = async s => ok(await adm('PUT', '/api/admin/settings', s));
  const vOffers = async V => ok(await call(V.who, 'GET', '/api/vendor/offers')).offers;
  const mkOffer = async (V, title, rules, approve = true) => { const id = ok(await call(V.who, 'POST', '/api/vendor/offers', { service_id: SID, title, quality: 'standard', rules })).id; if (approve) ok(await adm('POST', `/api/admin/offers/${id}/status`, { status: 'approved' })); return id; };

  console.log('prices are mandatory before an offer is shown');
  let oA, oB, oPlat;
  await t('the platform cannot publish an offer without prices; with prices it can', async () => {
    const bad = await adm('POST', '/api/admin/offers', { service_id: SID, provider_id: platform, title: 'تجهيز المنصة', status: 'approved', rules: {} }); assert.equal(bad.s, 400); assert.match(bad.j.error, /أسعار/);
    oPlat = ok(await adm('POST', '/api/admin/offers', { service_id: SID, provider_id: platform, title: 'تجهيز المنصة', status: 'approved', rules: { guests: 30 } })).id; assert.ok(await find(oPlat));
  });
  await t('a partner can save an offer without prices, but it cannot be approved nor shown', async () => {
    const id = await mkOffer(A, 'عرض بلا سعر', {}, false); const r = await adm('POST', `/api/admin/offers/${id}/status`, { status: 'approved' }); assert.equal(r.s, 409); assert.match(r.j.error, /أسعار/);
    const row = (await vOffers(A)).find(o => o.id === id); assert.equal(row.priced, false);
    await q("UPDATE service_offers SET status='approved' WHERE id=?", id);   // even if it were approved by some other path, it stays hidden
    assert.equal(await find(id), undefined); assert.equal((await call('anon', 'POST', `/api/offers/${id}/quote`, { inputs: {} })).s, 404);
    const cnt = Number((await call('anon', 'GET', '/api/services')).j.find(s => s.id === SID).offers); assert.equal(cnt, 1, 'only the platform offer is counted');
    assert.equal((await call(A.who, 'POST', `/api/vendor/offers/${id}/toggle`)).s, 200);   // switch off then on: on is refused while unpriced
    const on = await call(A.who, 'POST', `/api/vendor/offers/${id}/toggle`); if (on.s === 409) assert.match(on.j.error, /أسعار/);
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${id}`, { title: 'عرض بلا سعر', quality: 'standard', rules: { guests: 22 } }));
    assert.equal((await call(A.who, 'POST', `/api/vendor/offers/${id}/toggle`)).s, 200); assert.ok(await find(id), 'visible as soon as it carries prices and is switched on');
  });
  await t('an approved offer cannot be emptied of its prices', async () => {
    oA = await mkOffer(A, 'عرض المورد أ', { guests: 20, 'level.classic': 5 }); const r = await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: {} }); assert.equal(r.s, 400); assert.match(r.j.error, /بلا أسعار/);
    assert.equal((await find(oA)).quote.total, 2005);
  });
  await t('each provider prices independently of the others in the same service', async () => {
    oB = await mkOffer(B, 'عرض المورد ب', { guests: 28, 'level.classic': 9 }); const [a, b, p] = [await find(oA), await find(oB), await find(oPlat)]; assert.deepEqual([a.quote.total, b.quote.total, p.quote.total], [2005, 2809, 3000]);
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 21, 'level.classic': 5 } })); assert.equal((await find(oB)).quote.total, 2809, 'B is untouched by A'); assert.equal((await find(oPlat)).quote.total, 3000);
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 20, 'level.classic': 5 } }));
  });

  console.log('changes take effect at once, and are logged');
  await t('a change updates the directory, the offer quote and the booking summary immediately, and is logged with who and when', async () => {
    const r = ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 25, 'level.classic': 5 } })); assert.equal(r.pricing_changed, true); assert.equal(r.pricing_pending, false);
    assert.equal((await find(oA)).quote.total, 2505); assert.equal(ok(await call('anon', 'POST', `/api/offers/${oA}/quote`, { inputs: { q: { guests: 100 } } })).total, 2505);
    const h = ok(await call(A.who, 'GET', `/api/vendor/offers/${oA}/price-history`)); assert.equal(h[0].event, 'applied'); assert.equal(h[0].actor, 'أنت'); assert.equal(h[0].old.rules.guests, 20); assert.equal(h[0].new.rules.guests, 25); assert.ok(h[0].at);
    const log = ok(await adm('GET', `/api/admin/price-log?offer=${oA}`)); assert.match(log[0].actor, /^vendor:/); assert.equal(log[0].shift, 25);
    assert.equal((await call(B.who, 'GET', `/api/vendor/offers/${oA}/price-history`)).s, 404, 'a partner cannot read another partner\'s history');
  });
  await t('the platform\'s own price edit applies at once and is logged under the admin who made it', async () => {
    ok(await adm('PUT', `/api/admin/offers/${oPlat}`, { title: 'تجهيز المنصة', quality: 'standard', rules: { guests: 31 }, change_note: 'تحديث موسمي' })); assert.equal((await find(oPlat)).quote.total, 3100);
    const log = ok(await adm('GET', `/api/admin/price-log?offer=${oPlat}`)); assert.match(log[0].actor, /^admin:/); assert.equal(log[0].note, 'تحديث موسمي'); assert.equal(log[0].event, 'applied'); assert.equal(log[0].providerKind, 'platform');
    const e = await adm('PUT', `/api/admin/offers/${oPlat}`, { title: 'تجهيز المنصة', quality: 'standard', rules: {} }); assert.equal(e.s, 400);
  });
  await t('the price history cannot be edited', async () => {
    await assert.rejects(db.run("UPDATE pricing_history SET actor='x' WHERE offer_id=?", oA), /لا يُعدَّل/);
  });

  console.log('bookings and carts');
  let bookingTotal, cust;
  await t('a confirmed booking keeps the price it was made at', async () => {
    await signIn('cust', '966577100050', 'host', { name: 'عميل الأسعار' }); cust = true;
    const before = (await find(oB)).quote.total; assert.equal(before, 2809);
    const b = ok(await call('cust', 'POST', '/api/bookings', { customer: { name: 'عميل الأسعار', phone: '966577100050' }, acceptTerms: true, items: [{ offerId: oB, inputs: { q: { guests: 100 } }, expected: before }] })); bookingTotal = b.total; assert.equal(bookingTotal, 2809);
    ok(await call(B.who, 'PUT', `/api/vendor/offers/${oB}`, { title: 'عرض المورد ب', quality: 'standard', rules: { guests: 40, 'level.classic': 9 } })); assert.equal((await find(oB)).quote.total, 4009);
    assert.equal(Number((await one('SELECT amount FROM booking_items WHERE booking_id=?', b.id)).amount), 2809); assert.equal(Number((await one('SELECT total FROM bookings WHERE id=?', b.id)).total), 2809);
    assert.equal(Number((await one('SELECT i.amount FROM case_items i JOIN cases c ON c.id=i.case_id WHERE c.booking_id=? LIMIT 1', b.id)).amount), 2809, 'the order line is frozen too');
    const snap = JSON.parse((await one('SELECT snapshot FROM booking_items WHERE booking_id=?', b.id)).snapshot); assert.equal(snap.total, 2809);
    const stale = await call('cust', 'POST', '/api/bookings', { customer: { name: 'عميل', phone: '966577100050' }, acceptTerms: true, items: [{ offerId: oB, inputs: { q: { guests: 100 } }, expected: 2809 }] }); assert.equal(stale.s, 409, 'a new booking at the old price is refused: the customer must see the new one'); assert.equal(stale.j.changes[0].now, 4009);
    ok(await call(B.who, 'PUT', `/api/vendor/offers/${oB}`, { title: 'عرض المورد ب', quality: 'standard', rules: { guests: 28, 'level.classic': 9 } }));
  });
  await t('customers with an unpaid cart holding a repriced offer are notified once per price version', async () => {
    const token = 'cart-prices-test-0001', cartOf = items => call('cust', 'PUT', '/api/cart-sync', { token, items });
    ok(await cartOf([{ offerId: oA, title: 'عرض المورد أ', provider: 'مورد', inputs: { q: { guests: 100 } }, total: (await find(oA)).quote.total }]));
    const c = await one('SELECT case_id FROM carts WHERE token=?', token); assert.ok(c.case_id, 'the cart is tied to a customer');
    const notes = () => q("SELECT audience,channel,text FROM case_notifications WHERE case_id=? AND kind='price_changed'", c.case_id);
    assert.equal((await notes()).length, 0);
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 30, 'level.classic': 5 } })); await flush();
    const n1 = await notes(); assert.ok(n1.length >= 2 && n1.every(x => x.audience === 'customer') && n1.some(x => x.channel === 'inapp'), JSON.stringify(n1)); assert.match(n1[0].text, /3005/); assert.match(n1[0].text, /2505/);
    assert.equal(Number((await one("SELECT count(*) n FROM cart_price_notices WHERE token=?", token)).n), 1);
    // an unrelated change to another offer says nothing; an unchanged price says nothing
    ok(await call(B.who, 'PUT', `/api/vendor/offers/${oB}`, { title: 'عرض المورد ب', quality: 'standard', rules: { guests: 29, 'level.classic': 9 } })); await flush(); assert.equal((await notes()).length, n1.length);
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 30, 'level.classic': 5 } })); await flush(); assert.equal((await notes()).length, n1.length, 'same price again: nothing new');
    ok(await call(B.who, 'PUT', `/api/vendor/offers/${oB}`, { title: 'عرض المورد ب', quality: 'standard', rules: { guests: 28, 'level.classic': 9 } }));
    // a cart that became an order is not nagged
    await q("UPDATE carts SET status='ordered' WHERE token=?", token);
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 33, 'level.classic': 5 } })); await flush(); assert.equal((await notes()).length, n1.length);
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 25, 'level.classic': 5 } }));
  });
  await t('the cart re-pricing step reports the changed price before payment', async () => {
    const v = ok(await call('anon', 'POST', '/api/cart/validate', { items: [{ offerId: oA, inputs: { q: { guests: 100 } }, total: 2000 }] })); assert.equal(v.changed, true); assert.equal(v.items[0].total, 2505);
  });

  console.log('platform review');
  await t('with review on, the old price stays live until the platform approves; then it applies everywhere and the cart owners are told', async () => {
    await policy({ vendorPriceReview: true });
    const token = 'cart-prices-test-0002'; ok(await call('cust', 'PUT', '/api/cart-sync', { token, items: [{ offerId: oA, title: 'عرض المورد أ', provider: 'مورد', inputs: { q: { guests: 100 } }, total: 2505 }] }));
    const cid = (await one('SELECT case_id FROM carts WHERE token=?', token)).case_id;
    const r = ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 35, 'level.classic': 5 }, change_note: 'ارتفاع التكلفة' }));
    assert.equal(r.pricing_pending, true); assert.equal(r.pricing_changed, false); assert.equal((await find(oA)).quote.total, 2505, 'customers still see the approved price');
    const mineRow = (await vOffers(A)).find(o => o.id === oA); assert.equal(mineRow.pending_price.rules.guests, 35); assert.equal(mineRow.status, 'approved', 'the offer itself stays on sale');
    const queue = ok(await adm('GET', '/api/admin/price-changes')); const p = queue.pending.find(x => x.offerId === oA); assert.ok(p); assert.equal(p.requested.rules.guests, 35); assert.equal(p.current.rules.guests, 25); assert.equal(p.shift, 40);
    assert.equal((await q("SELECT 1 FROM case_notifications WHERE case_id=? AND kind='price_changed'", cid)).length, 0, 'nobody is told about a price that is not live');
    assert.equal((await adm('POST', `/api/admin/price-changes/${oA}/${p.version}/approve`, {})).s, 200); await flush();
    assert.equal((await find(oA)).quote.total, 3505); assert.equal((await q("SELECT 1 FROM case_notifications WHERE case_id=? AND kind='price_changed'", cid)).length > 0, true);
    assert.deepEqual(ok(await adm('GET', '/api/admin/price-changes')).pending.filter(x => x.offerId === oA), []);
    const ev = ok(await adm('GET', `/api/admin/price-log?offer=${oA}`)).slice(0, 2).map(x => x.event); assert.deepEqual(ev, ['approved', 'submitted']);
    assert.equal((await adm('POST', `/api/admin/price-changes/${oA}/${p.version}/approve`, {})).s, 404, 'an approved request cannot be approved twice');
  });
  await t('a rejected request keeps the old price, needs a reason, and the partner sees it', async () => {
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 90, 'level.classic': 5 } }));
    const p = ok(await adm('GET', '/api/admin/price-changes')).pending.find(x => x.offerId === oA);
    assert.equal((await adm('POST', `/api/admin/price-changes/${oA}/${p.version}/reject`, {})).s, 400);
    ok(await adm('POST', `/api/admin/price-changes/${oA}/${p.version}/reject`, { note: 'السعر مبالغ فيه' })); assert.equal((await find(oA)).quote.total, 3505);
    const row = (await vOffers(A)).find(o => o.id === oA); assert.equal(row.pending_price, null); assert.equal(row.rejected_price.note, 'السعر مبالغ فيه');
    assert.equal(ok(await call(A.who, 'GET', `/api/vendor/offers/${oA}/price-history`))[0].event, 'rejected');
  });
  await t('a newer request replaces the open one; going back to the live price cancels it', async () => {
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 36, 'level.classic': 5 } }));
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 37, 'level.classic': 5 } }));
    let pend = ok(await adm('GET', '/api/admin/price-changes')).pending.filter(x => x.offerId === oA); assert.equal(pend.length, 1); assert.equal(pend[0].requested.rules.guests, 37);
    ok(await call(A.who, 'PUT', `/api/vendor/offers/${oA}`, { title: 'عرض المورد أ', quality: 'standard', rules: { guests: 35, 'level.classic': 5 } }));
    pend = ok(await adm('GET', '/api/admin/price-changes')).pending.filter(x => x.offerId === oA); assert.equal(pend.length, 0); assert.equal((await find(oA)).quote.total, 3505);
  });
  await t('the partner\'s profile page follows the same review path and keeps showing the approved prices', async () => {
    const me = ok(await call(A.who, 'GET', '/api/vendor/me')).vendor, prim = (await vOffers(A)).find(o => o.is_primary);
    ok(await call(A.who, 'PUT', '/api/vendor/offers/' + prim.id, { title: prim.title, quality: 'standard', rules: { guests: 10 } }));   // first prices of the primary offer: not yet live-priced, applies
    const live = ok(await call(A.who, 'GET', '/api/vendor/me')).vendor.calc; assert.equal(live.guests, 10);
    const r = ok(await call(A.who, 'PUT', '/api/vendor/me', { name: me.name, category: me.category, city: me.city, calc: { guests: 14 } })); assert.equal(r.pricePending, true);
    assert.equal(ok(await call(A.who, 'GET', '/api/vendor/me')).vendor.calc.guests, 10, 'the page keeps the approved price');
    const p = ok(await adm('GET', '/api/admin/price-changes')).pending.find(x => x.offerId === prim.id); assert.ok(p); ok(await adm('POST', `/api/admin/price-changes/${prim.id}/${p.version}/approve`, {}));
    assert.equal(ok(await call(A.who, 'GET', '/api/vendor/me')).vendor.calc.guests, 14); await call(A.who, 'GET', '/api/vendor/offers');   // a later sync must not undo it
    assert.equal(ok(await call(A.who, 'GET', '/api/vendor/me')).vendor.calc.guests, 14);
    const e = await call(A.who, 'PUT', '/api/vendor/me', { name: me.name, category: me.category, city: me.city, calc: {} }); assert.equal(e.s, 400);
  });
  await t('the platform\'s own offers are never held for review, and anonymous callers see nothing of the queue', async () => {
    ok(await adm('PUT', `/api/admin/offers/${oPlat}`, { title: 'تجهيز المنصة', quality: 'standard', rules: { guests: 32 } })); assert.equal((await find(oPlat)).quote.total, 3200);
    for (const u of ['/api/admin/price-changes', '/api/admin/price-log']) assert.equal((await call('anon', 'GET', u)).s, 401);
    assert.equal((await call(A.who, 'GET', '/api/admin/price-changes')).s, 401, 'a partner session is not an admin session');
    assert.equal((await call(A.who, 'POST', `/api/admin/price-changes/${oA}/1/approve`, {})).s, 401);
  });
  await t('review by threshold: small moves apply, big moves wait', async () => {
    await policy({ vendorPriceReview: false, priceReviewPct: 10 });
    const small = ok(await call(B.who, 'PUT', `/api/vendor/offers/${oB}`, { title: 'عرض المورد ب', quality: 'standard', rules: { guests: 29, 'level.classic': 9 } })); assert.equal(small.pricing_changed, true);   // 28 -> 29 = 3.6%
    const big = ok(await call(B.who, 'PUT', `/api/vendor/offers/${oB}`, { title: 'عرض المورد ب', quality: 'standard', rules: { guests: 40, 'level.classic': 9 } })); assert.equal(big.pricing_pending, true);   // 29 -> 40 = 38%
    assert.equal((await find(oB)).quote.total, 2909); await policy({ priceReviewPct: 0 });
    const p = ok(await adm('GET', '/api/admin/price-changes')).pending.find(x => x.offerId === oB); ok(await adm('POST', `/api/admin/price-changes/${oB}/${p.version}/reject`, { note: 'تجربة' }));
  });
  await t('review off: the partner\'s change applies at once', async () => {
    await policy({ vendorPriceReview: false, priceReviewPct: 0 });
    assert.equal(ok(await call(B.who, 'PUT', `/api/vendor/offers/${oB}`, { title: 'عرض المورد ب', quality: 'standard', rules: { guests: 50, 'level.classic': 9 } })).pricing_changed, true); assert.equal((await find(oB)).quote.total, 5009);
  });
  await t('the log lists every kind of event, newest first, for the platform', async () => {
    const log = ok(await adm('GET', '/api/admin/price-log?limit=500')); const kinds = new Set(log.map(x => x.event)); for (const k of ['applied', 'submitted', 'approved', 'rejected']) assert.ok(kinds.has(k), k);
    assert.ok(log.every((x, i) => i === 0 || x.id < log[i - 1].id)); assert.ok(log.every(x => x.actor && x.at && x.old && x.new && x.provider));
    assert.equal(ok(await adm('GET', '/api/admin/price-log?event=rejected')).every(x => x.event === 'rejected'), true);
  });

  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
  srv.close(); await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
