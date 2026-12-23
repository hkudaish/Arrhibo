'use strict';
// Security regression checks (attack attempts against a throw-away database; no outside service is contacted).
//   node scripts/test-security.js
process.env.ADMIN_EMAILS = ''; process.env.ADMIN_PHONES = '0500000091'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '30'; process.env.DISPATCH_SANDBOX = '1';
process.env.APP_SECRET = 'test-secret'; process.env.BASE_URL = 'https://shop.example'; process.env.RATE_LIMIT = '1';
delete process.env.TURNSTILE_SITE_KEY; delete process.env.TURNSTILE_SECRET_KEY;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const root = path.join(__dirname, '..');
let passed = 0, failed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { failed++; process.exitCode = 1; console.error('  FAIL', name, '\n      ', String(e.message).split('\n')[0].slice(0, 200)); } };

const realFetch = global.fetch, mails = [];
global.fetch = async (url, opts) => {
  const u = String(url);
  if (u.startsWith('https://api.resend.com/')) { mails.push(JSON.parse(opts.body)); return new Response('{"id":"x"}', { status: 200 }); }
  if (u.startsWith('https://challenges.cloudflare.com/')) return new Response(JSON.stringify({ success: new URLSearchParams(opts.body).get('response') === 'human' }), { status: 200 });
  return realFetch(url, opts);
};

// a minimal stored (uncompressed) zip, enough to be read as .xlsx
function zip(files) {
  const parts = [], central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(text), crc = zlib.crc32 ? zlib.crc32(d) : 0;
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt32LE(crc, 14); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(d.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(crc, 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    parts.push(l, n, d); central.push(c, n); off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-security-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  delete process.env.RESEND_API_KEY; delete process.env.EMAIL_FROM;
  const db = require('../db'), app = require('../server');
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  const jars = {};
  const call = async (who, method, url, body, headers = {}) => {
    const r = await realFetch(BASE + url, { method, redirect: 'manual', headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; '), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j, h: r.headers };
  };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j).slice(0, 200)); return r.j; };
  let ipN = 0; const ip = () => ({ 'x-forwarded-for': `10.1.${Math.floor(++ipN / 250)}.${ipN % 250}` });   // what the reverse proxy would send
  const signIn = async (who, phone, purpose, extra = {}) => {
    const from = ip(), r = ok(await call(who, 'POST', '/api/otp/request', { phone, purpose }, from));
    return ok(await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.devCode, terms: true, ...extra }, from));
  };

  console.log('sign-in codes');
  await t('parallel guesses cannot exceed the allowed number of tries', async () => {
    const from = ip(), code = ok(await call('g', 'POST', '/api/otp/request', { phone: '0500000091', purpose: 'admin' }, from)).devCode;
    const wrong = n => String((Number(code) + n) % 1000000).padStart(6, '0');
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => call('g', 'POST', '/api/otp/verify', { phone: '0500000091', purpose: 'admin', code: wrong(i + 1) }, from)));
    const compared = rs.filter(r => r.s === 401 && /متبقي|تجاوزت/.test(r.j.error)).length;
    assert.ok(compared <= 5, `${compared} wrong codes were compared`);
    ok(await call('g', 'POST', '/api/otp/verify', { phone: '0500000091', purpose: 'admin', code }, from), 401);
    await db.run('DELETE FROM otp_codes');
  });
  await t('parallel requests send one code, not many', async () => {
    const rs = await Promise.all(Array.from({ length: 8 }, () => call('p', 'POST', '/api/otp/request', { phone: '0533000001', purpose: 'host' }, ip())));
    assert.equal(rs.filter(r => r.s === 200).length, 1);
  });

  await db.run('DELETE FROM otp_codes');
  await signIn('sys', '0500000091', 'admin');
  await signIn('host', '0533000002', 'host', { name: 'مضيف' });
  const ev = ok(await call('host', 'POST', '/api/events', { title: 'حفل', date: '2027-01-01', plan: 'qr_whatsapp', invites: 50, map_url: 'javascript:alert(1)' }));

  console.log('injection');
  await t('a script address is never stored or served as a map link', async () => {
    ok(await call('host', 'PUT', `/api/events/${ev.id}`, { map_url: ' JavaScript:alert(2)' }));
    assert.equal((await db.one('SELECT map_url FROM events WHERE id=?', ev.id)).map_url, '');
    await db.run("UPDATE events SET map_url='javascript:alert(3)' WHERE id=?", ev.id);          // a row written before the fix
    await db.run("INSERT INTO guests(event_id,name,token) VALUES(?,'ضيف','sectoken1')", ev.id);
    assert.equal(ok(await call('anon', 'GET', '/api/pass/sectoken1')).event.map_url, '');
    ok(await call('host', 'PUT', `/api/events/${ev.id}`, { map_url: 'https://maps.example/x' }));
    assert.equal((await db.one('SELECT map_url FROM events WHERE id=?', ev.id)).map_url, 'https://maps.example/x');
  });
  await t('article button links cannot run script', async () => {
    const id = ok(await call('sys', 'POST', '/api/admin/articles', { title: 'x', slug: 'sec-x', cta_url: 'javascript:alert(1)' })).id;
    assert.equal((await db.one('SELECT cta_url FROM articles WHERE id=?', id)).cta_url, '/checkout');
  });
  await t('exported orders carry no spreadsheet formulas', async () => {
    await db.run("UPDATE events SET title='=HYPERLINK(1)' WHERE id=?", ev.id);
    assert.match(String(ok(await call('sys', 'GET', '/api/admin/orders.csv'))), /"'=HYPERLINK\(1\)"/);
  });
  await t('a hostile guest spreadsheet cannot exhaust memory', async () => {
    const { parseXlsx } = require('../modules/guests/parse');
    const rows = parseXlsx(zip({ 'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="ZZZZZ1" t="inlineStr"><is><t>x</t></is></c><c r="A1" t="inlineStr"><is><t>a</t></is></c></row></sheetData></worksheet>' }));
    assert.ok(rows.every(r => r.length <= 100), 'row width ' + Math.max(...rows.map(r => r.length)));
  });

  console.log('access control');
  await t('while viewing as a customer, staff cannot attach their own sign-in address', async () => {
    const o = await db.one('SELECT id FROM orders WHERE event_id=?', ev.id);
    ok(await call('sys', 'POST', `/api/admin/orders/${o.id}/login-as`, {}));
    ok(await call('sys', 'POST', '/api/auth/link/request', { role: 'host', identifier: 'attacker@example.com' }, ip()), 403);
    ok(await call('sys', 'POST', '/api/auth/link/verify', { role: 'host', identifier: 'attacker@example.com', code: '000000' }, ip()), 403);
  });
  await t('a partner cannot take another partner\'s phone number', async () => {
    const cat = await db.one('SELECT slug FROM vendor_categories WHERE is_active=1 LIMIT 1');
    await db.run("INSERT INTO vendors(name,category,phone,status) VALUES('الأصلي',?,'966544000001','approved')", cat.slug);
    await signIn('v', '0544000002', 'vendor', { vendor: { name: 'آخر', category: cat.slug } });
    ok(await call('v', 'PUT', '/api/vendor/me', { name: 'آخر', category: cat.slug, phone: '0544000001' }), 409);
  });
  await t('admin routes are closed to visitors and customers', async () => {
    for (const u of ['/api/admin/orders', '/api/admin/admins', '/api/admin/customers', '/api/admin/settings', '/api/admin/gateway', '/api/Admin/Orders', '/api/admin/%6Frders']) { assert.ok([401, 404].includes((await call('anon', 'GET', u)).s), u); assert.ok([401, 404].includes((await call('host', 'GET', u)).s), u); }
  });
  await t('another customer cannot read or change this event', async () => {
    await signIn('other', '0533000003', 'host', { name: 'آخر' });
    for (const [m, u] of [['GET', 'guests'], ['PUT', ''], ['GET', 'card'], ['GET', 'guest-list'], ['GET', 'distribution'], ['GET', 'deliveries']]) assert.equal((await call('other', m, `/api/events/${ev.id}${u ? '/' + u : ''}`, m === 'GET' ? undefined : { title: 'x' })).s, 404, u);
  });
  await t('writes from another site are refused', async () => {
    ok(await call('host', 'POST', '/api/events', { title: 'x', date: '2027-01-01' }, { origin: 'https://evil.example' }), 403);
  });

  console.log('abuse limits');
  await t('order tracking cannot be guessed at speed, even with a forged address header', async () => {
    let blocked = 0;
    for (let i = 0; i < 40; i++) if ((await call('anon', 'POST', '/api/track', { ref: 'ARB-2026-000001', phone: '0500000000' }, { 'x-forwarded-for': `1.2.3.${i}, 203.0.113.7` })).s === 429) blocked++;
    assert.ok(blocked > 0, 'never limited');
  });
  await t('a request without a body is not a server error', async () => {
    for (const u of ['/api/otp/request', '/api/track', '/api/contact', '/api/cart/validate']) assert.ok((await call('anon', 'POST', u, undefined, ip())).s < 500, u);
    assert.equal((await call('anon', 'POST', '/api/contact', '{bad', ip())).s, 400);
  });

  console.log('browser protections');
  await t('pages carry the security headers', async () => {
    const h = (await call('anon', 'GET', '/')).h, csp = h.get('content-security-policy') || '';
    assert.match(csp, /default-src 'self'/); assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /object-src 'none'/); assert.match(csp, /script-src-attr 'none'/);
    assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp), 'inline scripts allowed');
    assert.equal(h.get('x-content-type-options'), 'nosniff'); assert.match(h.get('strict-transport-security') || '', /max-age=\d{7,}/);
    assert.ok(h.get('referrer-policy')); assert.equal(h.get('x-powered-by'), null);
    assert.equal((await call('host', 'GET', '/api/auth/me')).h.get('cache-control'), 'no-store');
  });
  await t('every inline script of a page is allowed by its hash', async () => {
    const r = await call('anon', 'GET', '/'), csp = r.h.get('content-security-policy');
    const inline = [...String(r.j).matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]); assert.ok(inline.length >= 2);
    for (const s of inline) assert.ok(csp.includes(`'sha256-${require('node:crypto').createHash('sha256').update(s).digest('base64')}'`), s.slice(0, 40));
    assert.ok(!/<[^>]+\son[a-z]+=/i.test(String(r.j).replace(/<script[\s\S]*?<\/script>/g, '')));
  });

  console.log('human check (Cloudflare Turnstile)');
  await t('off until both keys are set; then public forms need it', async () => {
    process.env.TURNSTILE_SITE_KEY = 'site'; process.env.TURNSTILE_SECRET_KEY = 'secret';
    const r = await call('anon', 'POST', '/api/otp/request', { phone: '0533000009', purpose: 'host' }, ip());
    assert.equal(r.s, 428); assert.equal(r.j.captcha, 'site');
    ok(await call('anon', 'POST', '/api/otp/request', { phone: '0533000009', purpose: 'host' }, { ...ip(), 'x-turnstile-token': 'robot' }), 428);
    ok(await call('anon', 'POST', '/api/otp/request', { phone: '0533000009', purpose: 'host' }, { ...ip(), 'x-turnstile-token': 'human' }));
    ok(await call('anon', 'POST', '/api/contact', { name: 'زائر', contact: 'a@example.com', message: 'رسالة طويلة' }, ip()), 428);
    delete process.env.TURNSTILE_SITE_KEY; delete process.env.TURNSTILE_SECRET_KEY;
  });

  console.log('monitoring');
  await t('attacks are recorded and system administrators are alerted once', async () => {
    process.env.RESEND_API_KEY = 're_test'; process.env.EMAIL_FROM = 'arrhiboo <a@shop.example>';
    await db.run("UPDATE admins SET email='boss@example.com' WHERE phone='966500000091'"); await db.run('DELETE FROM otp_codes'); mails.length = 0;
    for (let n = 0; n < 2; n++) {
      const from = ip(), code = ok(await call('x', 'POST', '/api/otp/request', { phone: '0500000091', purpose: 'admin' }, from)).devCode || '000000';
      for (let i = 1; i <= 5; i++) await call('x', 'POST', '/api/otp/verify', { phone: '0500000091', purpose: 'admin', code: String((Number(code) + i) % 1000000).padStart(6, '0') }, from);
      await db.run('DELETE FROM otp_codes');
    }
    await new Promise(r => setTimeout(r, 500));
    assert.ok((await db.one("SELECT count(*) AS n FROM audit_logs WHERE action='security.otp_locked'")).n >= 2);
    // the first lock-out of the run (parallel guesses, above) raised the alert; later ones within the hour stay quiet
    assert.equal((await db.one("SELECT count(*) AS n FROM account_notifications WHERE type='security.otp_locked'")).n, 1);
    assert.ok(mails.filter(m => /تنبيه أمني/.test(m.subject)).length <= 1);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  srv.close(); await db.close(); if (!process.env.TEST_DATABASE_URL) await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
