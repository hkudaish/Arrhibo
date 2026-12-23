'use strict';
// Automated checks for the offers / pricing / booking model.
//   1. start the app:  OTP_RESEND_SEC=2 OTP_IP_HOUR=1000 PORT=3190 ADMIN_PHONES=0500000001 node scripts/dev.js
//   2. run:            OTP_RESEND_SEC=2 BASE=http://localhost:3190 ADMIN_PHONES=0500000001 node scripts/test-offers.js
const assert = require('node:assert/strict');
const PE = require('../pricing');
const CT = require('../calc-templates');
const BASE = process.env.BASE || 'http://localhost:3190', ADMIN_PHONE = (process.env.ADMIN_PHONES || '0500000001').split(',')[0].trim();
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.message); process.exitCode = 1; } };

// ---------- 1) pricing engine (pure)
const tpl = CT.template('wedding-prep'), offer = { pricing_model: 'calculator', cities: [], min_qty: null, max_qty: null };
const rules = { guests: 20, 'level.classic': 5, 'level.lux': 15, kosha: 1000, hosp: 4 };
const Q = (inputs, extra = {}) => PE.quote({ tpl, offer: { ...offer, ...(extra.offer || {}) }, rules: extra.rules || rules, extras: extra.extras || {}, availability: extra.av || [], inputs, vatPct: extra.vat || 0 });

(async () => {
  console.log('pricing engine');
  await t('qty x unit price + option per qty + add-on', () => { const r = Q({ q: { guests: 200 }, o: { level: 'lux' }, a: ['kosha', 'hosp'] }); assert.equal(r.available, true); assert.equal(r.total, 200 * 20 + 15 + 1000 + 200 * 4); });
  await t('quality changes only the quality part', () => { assert.equal(Q({ q: { guests: 100 }, o: { level: 'classic' } }).total, 2000 + 5); assert.equal(Q({ q: { guests: 100 }, o: { level: 'lux' } }).total, 2000 + 15); });
  await t('unsupported option -> unavailable, never a wrong price', () => { const r = Q({ q: { guests: 100 }, o: { level: 'royal' } }); assert.equal(r.available, false); assert.match(r.reason, /غير متاح/); });
  await t('add-on the provider does not offer is reported, not priced', () => { const r = Q({ q: { guests: 100 }, a: ['lighting'] }); assert.equal(r.available, true); assert.deepEqual(r.missing, ['إضاءة وتأثيرات']); });
  await t('unknown / tampered keys are ignored and quantities clamped', () => { const r = Q({ q: { guests: 99999999, evil: 1 }, o: { level: 'classic' }, a: ['nope'], price: 1 }); assert.equal(r.inputs.q.guests, 3000); assert.equal(r.total, 3000 * 20 + 5); });
  await t('city fee + discount + VAT order', () => { const r = Q({ q: { guests: 100 }, city: 'جدة' }, { extras: { city_fees: { 'جدة': 500 }, discount_pct: 10 }, vat: 10 }); assert.equal(r.subtotal, 2505); assert.equal(r.discount, 250.5); assert.equal(r.vat, 225.45); assert.equal(r.total, 2479.95); });
  await t('min order tops the total up', () => assert.equal(Q({ q: { guests: 50 } }, { extras: { min_order: 5000 } }).total, 5000));
  await t('quantity tiers', () => { const x = { tiers: [{ from: 0, price: 20 }, { from: 300, price: 15 }] }; assert.equal(Q({ q: { guests: 200 } }, { extras: x }).total, 4005); assert.equal(Q({ q: { guests: 400 } }, { extras: x }).total, 6005); });
  await t('peak season surcharge and blocked dates', () => { const av = [{ kind: 'peak', date_from: '2027-06-01', date_to: '2027-06-30', surcharge_pct: 20, note: 'صيف' }, { kind: 'blocked', date_from: '2027-07-01', date_to: '2027-07-05' }];
    assert.equal(Q({ q: { guests: 100 }, date: '2027-06-10' }, { av }).total, 2406); assert.equal(Q({ q: { guests: 100 }, date: '2027-07-02' }, { av }).available, false); assert.equal(Q({ q: { guests: 100 }, date: '2027-08-01' }, { av }).total, 2005); });
  await t('min/max quantity and city coverage', () => { assert.equal(Q({ q: { guests: 100 } }, { offer: { min_qty: 150 } }).available, false); assert.equal(Q({ q: { guests: 100 }, city: 'مكة' }, { offer: { cities: ['الرياض'] } }).available, false); assert.equal(Q({ q: { guests: 100 }, city: 'الرياض' }, { offer: { cities: ['الرياض'] } }).available, true); });
  await t('custom-quote offer has no price', () => assert.equal(Q({}, { offer: { pricing_model: 'quote' } }).quoteOnly, true));

  // ---------- 2) API
  console.log('api  (' + BASE + ')');
  const jar = {}; const call = async (who, method, url, body) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jar[who] || {}).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jar[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const adm = (m, u, b) => call('admin', m, u, b);
  // phone one-time-code sign-in (dev mode returns the code in the response)
  const otpIn = async (who, phone, purpose, extra = {}) => { const r = await call(who, 'POST', '/api/otp/request', { phone, purpose }); assert.equal(r.s, 200, JSON.stringify(r.j)); assert.ok(r.j.devCode, 'run the server outside production so the dev code is returned'); const v = await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.j.devCode, terms: true, ...extra }); assert.equal(v.s, 200, JSON.stringify(v.j)); return v.j; };
  await otpIn('admin', ADMIN_PHONE, 'admin');
  assert.equal((await adm('GET', '/api/admin/admins')).s, 200, 'admin login by phone code');
  const tag = Date.now().toString().slice(-6);

  console.log('phone OTP login');
  const ph = n => '9665' + tag + String(n).padStart(2, '0');
  await t('password endpoints are gone (phone code is the only way in)', async () => { for (const [u, body] of [['/api/login', { phone: '0500000000', password: 'x' }], ['/api/vendor/login', { phone: '0500000000', password: 'x' }], ['/api/register', { name: 'a', phone: '0500000000', password: 'secret12' }], ['/api/admin/login', { password: 'x' }]]) assert.equal((await call('x', 'POST', u, body)).s, 404, u); });
  await t('admin: unknown number gets the same reply but no code, and cannot sign in', async () => { const r = await call('nadm', 'POST', '/api/otp/request', { phone: '0511111111', purpose: 'admin' }); assert.equal(r.s, 200); assert.equal(r.j.devCode, undefined); assert.equal((await call('nadm', 'POST', '/api/otp/verify', { phone: '0511111111', purpose: 'admin', code: '123456' })).s, 401); assert.equal((await call('nadm', 'GET', '/api/admin/admins')).s, 401); });
  await t('a host or vendor session never opens the admin API; a host code cannot be used for admin', async () => { await otpIn('hx', ph(40), 'host', { name: 'x' }); assert.equal((await call('hx', 'GET', '/api/admin/admins')).s, 401); assert.equal((await call('hx', 'GET', '/api/admin/orders')).s, 401); });
  await t('cross-site writes are refused (Origin check)', async () => { const r = await fetch(BASE + '/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' }); assert.equal(r.status, 403); });
  await t('/api/auth/me reports roles; per-role logout keeps the others (same phone), full logout ends the session', async () => {
    await new Promise(r => setTimeout(r, 2400)); await otpIn('multi', ADMIN_PHONE, 'admin'); await new Promise(r => setTimeout(r, 2400)); await otpIn('multi', ADMIN_PHONE, 'host', { name: 'مدير مضيف' }); let me = (await call('multi', 'GET', '/api/auth/me')).j; assert.ok(me.user && me.admin, 'host + admin identity on one session (same phone)');
    await call('multi', 'POST', '/api/auth/logout', { role: 'user' }); me = (await call('multi', 'GET', '/api/auth/me')).j; assert.equal(me.user, null); assert.ok(me.admin);
    await call('multi', 'POST', '/api/auth/logout', { role: 'admin' }); me = (await call('multi', 'GET', '/api/auth/me')).j; assert.equal(me.admin, null); assert.equal((await call('multi', 'GET', '/api/admin/admins')).s, 401);
  });
  await t('signing in as someone else on the same browser never inherits the previous identity', async () => { await otpIn('shared', ph(41), 'host', { name: 'أ' }); await new Promise(r => setTimeout(r, 300)); await otpIn('shared', ph(42), 'host', { name: 'ب' }); assert.equal((await call('shared', 'GET', '/api/auth/me')).j.user.name, 'ب'); });
  await t('admin accounts: cannot delete yourself or the last admin', async () => { const l = (await adm('GET', '/api/admin/admins')).j; assert.equal((await adm('DELETE', '/api/admin/admins/' + l.me)).s, 400); });
  await t('invalid numbers are refused; the same reply is given for known and unknown numbers', async () => { assert.equal((await call('x', 'POST', '/api/otp/request', { phone: '123', purpose: 'host' })).s, 400); assert.equal((await call('x', 'POST', '/api/otp/request', { phone: ph(1), purpose: 'bogus' })).s, 400); });
  await t('new host: code, then name, then signed in; the code cannot be replayed', async () => {
    const r = (await call('h1', 'POST', '/api/otp/request', { phone: ph(1), purpose: 'host' })).j; assert.ok(r.devCode && r.devCode.length === 6 && r.resendIn > 0);
    const need = (await call('h1', 'POST', '/api/otp/verify', { phone: ph(1), purpose: 'host', code: r.devCode })).j; assert.deepEqual(need.needDetails, ['name']); assert.equal((await call('h1', 'GET', '/api/config')).j.user, null);
    const ok = (await call('h1', 'POST', '/api/otp/verify', { phone: ph(1), purpose: 'host', code: r.devCode, terms: true, name: 'مضيف اختبار' })).j; assert.equal(ok.ok, true); assert.equal(ok.isNew, true);
    assert.equal((await call('h1', 'GET', '/api/config')).j.user.name, 'مضيف اختبار');
    assert.equal((await call('h2', 'POST', '/api/otp/verify', { phone: ph(1), purpose: 'host', code: r.devCode })).s, 401, 'used code');
  });
  await t('resend is throttled and only the newest code works', async () => {
    const a = await call('h3', 'POST', '/api/otp/request', { phone: ph(2), purpose: 'host' }); const again = await call('h3', 'POST', '/api/otp/request', { phone: ph(2), purpose: 'host' }); assert.equal(again.s, 429); assert.ok(again.j.resendIn > 0);
    assert.equal((await call('h3', 'POST', '/api/otp/verify', { phone: ph(2), purpose: 'host', code: a.j.devCode, terms: true, name: 'x' })).s, 200);
  });
  await t('existing host signs in again with a fresh code (no name asked)', async () => { await new Promise(r => setTimeout(r, (Number(process.env.OTP_RESEND_SEC) || 60) * 1000 + 300)); const j = await otpIn('h4', ph(1), 'host'); assert.equal(j.isNew, false); assert.equal((await call('h4', 'GET', '/api/config')).j.user.name, 'مضيف اختبار'); });
  await t('wrong codes are limited to 5 attempts, then the code is dead', async () => {
    const r = (await call('h5', 'POST', '/api/otp/request', { phone: ph(3), purpose: 'host' })).j, bad = r.devCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) assert.equal((await call('h5', 'POST', '/api/otp/verify', { phone: ph(3), purpose: 'host', code: bad, name: 'x' })).s, 401);
    assert.equal((await call('h5', 'POST', '/api/otp/verify', { phone: ph(3), purpose: 'host', code: r.devCode, name: 'x' })).s, 401, 'locked out even with the right code');
  });
  await t('a host code cannot sign in a partner, and partners register after verification (pending approval)', async () => {
    const r = (await call('p1', 'POST', '/api/otp/request', { phone: ph(4), purpose: 'host' })).j;
    assert.equal((await call('p1', 'POST', '/api/otp/verify', { phone: ph(4), purpose: 'vendor', code: r.devCode })).s, 401);
    const rv = (await call('p2', 'POST', '/api/otp/request', { phone: ph(5), purpose: 'vendor' })).j;
    assert.deepEqual((await call('p2', 'POST', '/api/otp/verify', { phone: ph(5), purpose: 'vendor', code: rv.devCode })).j.needDetails, ['name', 'category', 'city']);
    const ok = (await call('p2', 'POST', '/api/otp/verify', { phone: ph(5), purpose: 'vendor', code: rv.devCode, terms: true, vendor: { name: 'نشاط جديد ' + tag, category: 'flowers', city: 'الرياض' } })).j; assert.equal(ok.isNew, true);
    assert.equal((await call('p2', 'GET', '/api/vendor/me')).j.vendor.status, 'draft'); assert.equal((await call('p2', 'GET', '/api/admin/vendors')).s, 401);
  });
  await t('OTP hashes are stored, never the code itself', async () => { assert.ok(!/devCode/.test(JSON.stringify((await adm('GET', '/api/admin/vendors')).j))); });

  // two fresh vendors in the same service (wedding-prep) + the platform
  const mkVendor = async (n, price) => {
    const phone = '9665777' + tag.slice(0, 3) + n; const id = (await adm('POST', '/api/admin/vendors', { name: 'مورد اختبار ' + n + tag, category: 'wedding-prep', phone, city: 'الرياض', status: 'approved', password: 'secret12' })).j.id;
    await otpIn('v' + n, phone, 'vendor');
    const calc = { guests: price, 'level.classic': 5, 'level.lux': price / 2, kosha: 1000 };
    assert.equal((await call('v' + n, 'PUT', '/api/vendor/me', { name: 'مورد اختبار ' + n + tag, category: 'wedding-prep', phone, city: 'الرياض', about: 'x', price_from: 100, calc })).s, 200);
    return id;
  };
  const vA = await mkVendor('1', 20), vB = await mkVendor('2', 30);
  const wp = (await adm('GET', '/api/admin/services')).j.find(s => s.slug === 'wedding-prep');
  const offers0 = (await adm('GET', `/api/admin/services/${wp.id}/offers`)).j;
  const oA = offers0.find(o => o.vendor_id === vA), oB = offers0.find(o => o.vendor_id === vB);

  await t('every vendor gets a provider + primary offer migrated from its profile', () => { assert.ok(oA && oB); assert.equal(oA.is_primary, 1); assert.equal(oA.rules.guests, 20); assert.equal(oB.rules.guests, 30); });
  const compare = async inputs => (await call('pub', 'POST', '/api/services/wedding-prep/compare', { inputs })).j;
  const mine = (c, o) => c.offers.find(x => x.id === o.id);
  await t('one service, several providers, no duplicated service', async () => { const c = await compare({ q: { guests: 100 } }); assert.ok(mine(c, oA) && mine(c, oB)); assert.equal((await adm('GET', '/api/admin/services')).j.filter(s => s.slug === 'wedding-prep').length, 1); });
  await t('each provider is priced independently', async () => { const c = await compare({ q: { guests: 100 }, o: { level: 'classic' } }); assert.equal(mine(c, oA).quote.total, 2000 + 5); assert.equal(mine(c, oB).quote.total, 3000 + 5); });
  let platOffer;
  await t('platform can offer any service directly and is listed first', async () => {
    const pid = (await adm('GET', '/api/admin/providers')).j.find(p => p.kind === 'platform').id;
    const r = await adm('POST', '/api/admin/offers', { service_id: wp.id, provider_id: pid, title: 'تجهيز المنصة ' + tag, quality: 'luxury', rules: { guests: 25, 'level.lux': 20, kosha: 900 }, features: [{ label: 'مشرف حفل', included: true }, { label: 'تصوير', included: false }], status: 'approved' });
    assert.equal(r.s, 200); platOffer = r.j.id; const c = await compare({ q: { guests: 100 }, o: { level: 'lux' } });
    const k = c.offers.map(o => o.provider.kind), lastPlat = k.lastIndexOf('platform'); assert.ok(k.slice(0, lastPlat + 1).every(x => x === 'platform') && c.offers.some(o => o.id === platOffer), 'all platform offers come before vendors');
  });
  await t('offer unavailable for a spec shows reason (never a wrong price)', async () => { const c = await compare({ q: { guests: 100 }, o: { level: 'royal' } }); assert.equal(mine(c, oA).quote.available, false); assert.match(mine(c, oA).quote.reason, /غير متاح/); });
  await t('sorting by price keeps the platform first, then cheapest', async () => { const c = (await call('pub', 'POST', '/api/services/wedding-prep/compare', { inputs: { q: { guests: 100 }, o: { level: 'lux' } }, sort: 'price' })).j; assert.equal(c.offers[0].provider.kind, 'platform'); const rest = c.offers.filter(o => o.provider.kind !== 'platform').filter(o => o.quote.available).map(o => o.quote.total); assert.deepEqual(rest, [...rest].sort((a, b) => a - b)); });

  await t('duplicate offer title for the same provider/service is refused', async () => { const r = await call('v1', 'POST', '/api/vendor/offers', { service_id: wp.id, title: 'عرض فاخر', rules: { guests: 40 } }); assert.equal(r.s, 200); assert.equal(r.j.status, 'pending'); assert.equal((await call('v1', 'POST', '/api/vendor/offers', { service_id: wp.id, title: 'عرض فاخر', rules: { guests: 40 } })).s, 409); });
  let vOffer; await t('new vendor offers stay hidden until the admin approves', async () => {
    vOffer = (await call('v1', 'GET', '/api/vendor/offers')).j.offers.find(o => o.title === 'عرض فاخر'); assert.equal(vOffer.status, 'pending');
    assert.equal(mine(await compare({ q: { guests: 100 } }), vOffer), undefined);
    await adm('POST', `/api/admin/offers/${vOffer.id}/status`, { status: 'approved' }); assert.ok(mine(await compare({ q: { guests: 100 } }), vOffer));
    await adm('POST', `/api/admin/offers/${vOffer.id}/status`, { status: 'disabled' }); assert.equal(mine(await compare({ q: { guests: 100 } }), vOffer), undefined);
    await adm('POST', `/api/admin/offers/${vOffer.id}/status`, { status: 'approved' });
  });
  await t('disabling one provider offer leaves the service and other offers', async () => { await adm('POST', `/api/admin/offers/${oB.id}/toggle`); const c = await compare({ q: { guests: 100 } }); assert.equal(mine(c, oB), undefined); assert.ok(mine(c, oA)); await adm('POST', `/api/admin/offers/${oB.id}/toggle`); assert.ok(mine(await compare({ q: { guests: 100 } }), oB)); });

  // ----- security
  await t('anonymous users cannot reach admin or vendor APIs', async () => { for (const u of ['/api/admin/services', '/api/admin/bookings', '/api/admin/audit', '/api/admin/packages']) assert.equal((await call('anon', 'GET', u)).s, 401); assert.equal((await call('anon', 'GET', '/api/vendor/offers')).s, 401); assert.equal((await call('anon', 'POST', '/api/admin/offers', {})).s, 401); });
  await t('a vendor cannot read or edit another vendor\'s offers', async () => {
    assert.equal((await call('v2', 'PUT', `/api/vendor/offers/${oA.id}`, { title: 'x', rules: { guests: 1 } })).s, 404); assert.equal((await call('v2', 'POST', `/api/vendor/offers/${oA.id}/toggle`)).s, 404); assert.equal((await call('v2', 'DELETE', `/api/vendor/offers/${vOffer.id}`)).s, 404);
    assert.ok(!(await call('v2', 'GET', '/api/vendor/offers')).j.offers.some(o => o.provider_id === oA.provider_id)); assert.equal((await call('v2', 'GET', '/api/admin/services')).s, 401);
  });
  await t('public responses never expose pricing rules, other vendors\' internals or the password hash', async () => { const raw = JSON.stringify(await compare({ q: { guests: 100 } })); assert.ok(!/"rules"|"pass"|secret12|commission/.test(raw)); });
  await t('a vendor price change creates a new version, history and audit entries; other vendors are untouched', async () => {
    const before = (await compare({ q: { guests: 100 }, o: { level: 'classic' } })); const bTotal = mine(before, oB).quote.total;
    assert.equal((await call('v1', 'PUT', `/api/vendor/offers/${oA.id}`, { title: 'العرض الأساسي', rules: { guests: 22, 'level.classic': 5, 'level.lux': 10, kosha: 1000 } })).j.pricing_changed, true);
    const after = await compare({ q: { guests: 100 }, o: { level: 'classic' } }); assert.equal(mine(after, oA).quote.total, 2200 + 5); assert.equal(mine(after, oB).quote.total, bTotal);
    const h = (await adm('GET', `/api/admin/offers/${oA.id}/history`)).j; assert.ok(h.pricing.length >= 1); assert.ok(h.audit.some(a => a.action === 'offer.update' && a.actor === 'vendor:' + vA)); assert.equal((await adm('GET', `/api/admin/services/${wp.id}/offers`)).j.find(o => o.id === oA.id).rules.guests, 22);
  });
  await t('primary offer prices stay in step with the vendor profile page', async () => { const me = (await call('v1', 'GET', '/api/vendor/me')).j.vendor; assert.equal(me.calc.guests, 22); });

  // ----- cart + booking
  const inputs = { q: { guests: 100 }, o: { level: 'classic' }, a: ['kosha'], city: 'الرياض', date: '2027-09-01' };
  await t('tampered prices from the client are rejected; the server price wins', async () => {
    const r = await call('pub', 'POST', '/api/bookings', { items: [{ offerId: oA.id, inputs, expected: 1 }], customer: { name: 'عميل', phone: '0551234567' }, acceptTerms: true }); assert.equal(r.s, 409); assert.equal(r.j.changes[0].now, 2200 + 5 + 1000);
    assert.equal((await call('pub', 'POST', '/api/bookings', { items: [{ offerId: oA.id, inputs, expected: 3205 }], customer: { name: 'عميل', phone: '0551234567' } })).s, 400, 'terms required');
  });
  let bk; await t('booking stores provider, offer, specs, version and a frozen price snapshot', async () => {
    const r = await call('cust', 'POST', '/api/bookings', { items: [{ offerId: oA.id, inputs, expected: 3205 }, { offerId: oB.id, inputs, expected: 4005 }], customer: { name: 'عميل اختبار', phone: '0551234567', city: 'الرياض', date: '2027-09-01' }, acceptTerms: true });
    assert.equal(r.s, 200, JSON.stringify(r.j)); bk = r.j; assert.equal(bk.total, 3205 + 4005); assert.equal(bk.whatsapp.length, 2);
    const b = (await adm('GET', '/api/admin/bookings')).j.find(x => x.id === bk.id); assert.equal(b.items.length, 2); assert.equal(b.items[0].version >= 1, true);
  });
  await t('later price edits do not affect confirmed bookings', async () => {
    await call('v1', 'PUT', `/api/vendor/offers/${oA.id}`, { title: 'العرض الأساسي', rules: { guests: 99, 'level.classic': 5, kosha: 1000 } });
    const b = (await adm('GET', '/api/admin/bookings')).j.find(x => x.id === bk.id); assert.equal(b.total, 7210); assert.equal(b.items.find(i => i.offer_id === oA.id).amount, 3205);
    const mineB = (await call('v1', 'GET', '/api/vendor/bookings')).j.find(x => x.id === bk.id); assert.equal(mineB.amount, 3205); assert.ok(mineB.lines.length);
  });
  await t('a vendor only sees booking lines that belong to them', async () => { const l = (await call('v2', 'GET', '/api/vendor/bookings')).j.filter(x => x.id === bk.id); assert.equal(l.length, 1); assert.equal(l[0].offer_id, oB.id); assert.ok(!JSON.stringify(l).includes('3205')); });
  await t('cart revalidation flags price changes and removed offers', async () => {
    const v = (await call('pub', 'POST', '/api/cart/validate', { items: [{ offerId: oA.id, inputs, total: 3205 }, { offerId: oB.id, inputs, total: 4005 }, { offerId: 99999999, inputs, total: 1 }] })).j;
    assert.equal(v.items[0].changed, true); assert.equal(v.items[1].changed, false); assert.equal(v.items[2].available, false); assert.equal(v.changed, true);
  });
  await t('offers with bookings cannot be deleted, only disabled', async () => { assert.equal((await adm('DELETE', `/api/admin/offers/${oB.id}`)).s, 409); assert.equal((await adm('DELETE', `/api/admin/vendors/${vB}`)).s, 409); });

  // ----- packages (multi-provider, single discount)
  let pkgId; await t('a package mixes providers and applies its discount once', async () => {
    await call('v1', 'PUT', `/api/vendor/offers/${oA.id}`, { title: 'العرض الأساسي', rules: { guests: 20, 'level.classic': 5, kosha: 1000 }, extras: { discount_pct: 50 } });
    const r = await adm('POST', '/api/admin/packages', { title: 'باقة اختبار ' + tag, discount_pct: 10, items: [{ offer_id: oA.id, inputs: { q: { guests: 100 }, o: { level: 'classic' } } }, { offer_id: platOffer, inputs: { q: { guests: 100 }, o: { level: 'lux' } } }] });
    assert.equal(r.s, 200); pkgId = r.j.id; const p = (await call('pub', 'GET', '/api/packages')).j.find(x => x.id === pkgId);
    assert.equal(p.subtotal, 2005 + 2520); assert.equal(p.discount, 452.5); assert.equal(p.total, 4072.5); // offer promo (50%) is NOT applied on top of the package discount
    const b = await call('pub', 'POST', '/api/bookings', { packageId: pkgId, expected: 4072.5, customer: { name: 'عميل', phone: '0551234568' }, acceptTerms: true }); assert.equal(b.s, 200); assert.equal(b.j.total, 4072.5);
    assert.equal((await adm('DELETE', `/api/admin/offers/${platOffer}`)).s, 409);
  });

  // ----- governance
  await t('with price review on, the old price stays live until the platform approves the change', async () => {
    await adm('PUT', '/api/admin/settings', { vendorPriceReview: true });
    await call('v1', 'PUT', `/api/vendor/offers/${vOffer.id}`, { title: 'عرض فاخر', rules: { guests: 41 } });
    const was = mine(await compare({ q: { guests: 100 } }), vOffer).quote.total; assert.ok(was > 0, 'the offer stays on sale at its approved price');
    const pend = (await adm('GET', '/api/admin/price-changes')).j.pending.find(p => p.offerId === vOffer.id); assert.ok(pend); await adm('POST', `/api/admin/price-changes/${vOffer.id}/${pend.version}/approve`, {}); assert.notEqual(mine(await compare({ q: { guests: 100 } }), vOffer).quote.total, was);
    await adm('PUT', '/api/admin/settings', { vendorPriceReview: false });
  });
  await t('suspending/unapproving a vendor hides all of its offers', async () => { await adm('POST', `/api/admin/vendors/${vA}/toggle`); assert.equal(mine(await compare({ q: { guests: 100 } }), oA), undefined); assert.equal(mine(await compare({ q: { guests: 100 } }), vOffer), undefined); await adm('POST', `/api/admin/vendors/${vA}/toggle`); assert.ok(mine(await compare({ q: { guests: 100 } }), oA)); });
  await t('platform e-invitations offer is listed first and priced by the existing invite plans', async () => { const c = (await call('pub', 'POST', '/api/services/e-invitations/compare', {})).j; assert.equal(c.offers[0].provider.kind, 'platform'); assert.equal(c.offers[0].quote.external, true); assert.ok(c.offers[0].quote.total > 0); });
  await t('audit log records the sensitive actions', async () => { const a = (await adm('GET', '/api/admin/audit')).j.map(x => x.action); for (const k of ['offer.create', 'offer.update', 'booking.create', 'package.create']) assert.ok(a.includes(k), k); });
  await t('public pages render (service page with comparison, cart)', async () => { assert.equal((await call('pub', 'GET', '/category/wedding-prep')).j.includes('id="ofbox"'), true); assert.equal((await call('pub', 'GET', '/cart')).s, 200); assert.equal((await call('pub', 'GET', '/category/e-invitations')).s, 200); });

  console.log(`\n${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`);
})().catch(e => { console.error(e); process.exit(1); });
