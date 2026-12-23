'use strict';
// End-to-end checks for the customers list, promotional e-mail and unsubscribing. The e-mail provider is faked in-process.
//   node scripts/test-customers.js
process.env.ADMIN_EMAILS = ''; process.env.ADMIN_PHONES = '0500000071'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
process.env.APP_SECRET = 'test-secret'; process.env.GOOGLE_CLIENT_ID = 'client-test'; process.env.GOOGLE_CERTS_URL = 'https://certs.test/keys'; process.env.BASE_URL = 'https://shop.example';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 5).join('\n       ')); process.exitCode = 1; } };

// every call to the e-mail provider is captured here
const sent = []; let failFor = null;
const realFetch = global.fetch;
const rsa = require('node:crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
const googleToken = (email, name) => {
  const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const data = enc({ alg: 'RS256', kid: 'k1' }) + '.' + enc({ aud: 'client-test', iss: 'accounts.google.com', exp: now + 600, iat: now, email, email_verified: true, name });
  return data + '.' + require('node:crypto').sign('RSA-SHA256', Buffer.from(data), rsa.privateKey).toString('base64url');
};
global.fetch = async (url, opts) => {
  if (String(url) === 'https://certs.test/keys') return new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'k1' }] }), { status: 200 });
  if (!String(url).startsWith('https://api.resend.com/')) return realFetch(url, opts);
  const m = JSON.parse(opts.body);
  if (failFor && m.to[0] === failFor) return new Response(JSON.stringify({ message: 'invalid address' }), { status: 422 });
  sent.push(m); return new Response(JSON.stringify({ id: 'msg-' + sent.length }), { status: 200 });
};

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-customers-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  delete process.env.RESEND_API_KEY; delete process.env.EMAIL_FROM;
  const db = require('../db'), app = require('../server');
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  const jars = {};
  const call = async (who, method, url, body) => {
    const r = await realFetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j).slice(0, 300)); return r.j; };
  const signIn = async (who, phone, purpose) => {
    const r = ok(await call(who, 'POST', '/api/otp/request', { phone, purpose }));
    return ok(await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.devCode }));
  };
  const tick = () => app.locals.core.tick({ budgetMs: 8000 });

  await signIn('sys', '0500000071', 'admin');
  await db.run("UPDATE admins SET email='boss@example.com' WHERE phone='966500000071'");
  const add = async (name, phone, email) => db.ins('INSERT INTO users(name,phone,email,ref_code,marketing_opt_in_at) VALUES(?,?,?,?,now())', name, phone, email, 'r' + name);
  const served = await add('سارة', '966511111111', 'served@example.com'), waiting = await add('خالد', null, 'waiting@example.com');
  const none = await add('<b>نورة</b>', null, 'none@example.com'), phoneOnly = await add('فهد', '966522222222', null);
  await db.run("INSERT INTO orders(user_id,plan,invites,amount,status) VALUES(?,'qr_whatsapp',100,180,'paid')", served);
  await db.run("INSERT INTO orders(user_id,plan,invites,amount,status) VALUES(?,'qr_whatsapp',100,180,'pending')", waiting);
  await db.run("INSERT INTO bookings(customer_name,customer_phone,status,total) VALUES('فهد','966522222222','completed',50)").catch(() => db.run("INSERT INTO bookings(customer_name,customer_phone,status) VALUES('فهد','966522222222','completed')"));
  const find = async id => ok(await call('sys', 'GET', '/api/admin/customers')).customers.find(c => c.id === id);
  const msg = { subject: 'عرض لـ {الاسم}', body: 'مرحباً {الاسم}، خصم 10% هذا الأسبوع https://arrhibo.com', audience: 'all' };

  console.log('customers');
  await t('every registered customer is listed, served or not', async () => {
    assert.equal(ok(await call('sys', 'GET', '/api/admin/customers')).customers.length, 4);
    assert.deepEqual([(await find(served)).status, (await find(waiting)).status, (await find(none)).status, (await find(phoneOnly)).status], ['served', 'in_progress', 'none', 'served']);
    assert.equal((await find(served)).spent, 180);
  });
  await t('permissions: a coordinator sees nothing; viewing does not allow sending', async () => {
    ok(await call('sys', 'POST', '/api/admin/admins', { phone: '0522000072', role: 'coordinator', name: 'منسق' }));
    await signIn('coord', '0522000072', 'admin');
    ok(await call('coord', 'GET', '/api/admin/customers'), 403);
    ok(await call('sys', 'POST', '/api/admin/roles', { slug: 'viewer', name: 'مطلع', level: 20, permissions: ['customers.view'] }));
    ok(await call('sys', 'POST', '/api/admin/admins', { phone: '0522000073', role: 'viewer', name: 'مطلع' }));
    await signIn('viewer', '0522000073', 'admin');
    assert.equal(ok(await call('viewer', 'GET', '/api/admin/customers')).canMessage, false);
    ok(await call('viewer', 'GET', '/api/admin/customers/campaigns'), 403);
    ok(await call('viewer', 'POST', '/api/admin/customers/campaigns', msg), 403);
    ok(await call('viewer', 'POST', `/api/admin/customers/${none}/opt-out`, { optOut: true }), 403);
    ok(await call('anon', 'GET', '/api/admin/customers'), 401);
  });
  await t('without an e-mail provider nothing is queued', async () => {
    ok(await call('sys', 'POST', '/api/admin/customers/campaigns', msg), 409);
    assert.equal(ok(await call('sys', 'GET', '/api/admin/customers/campaigns')).emailReady, false);
  });
  process.env.RESEND_API_KEY = 're_test'; process.env.EMAIL_FROM = 'arrhiboo <news@shop.example>';

  console.log('promotional messages');
  await t('a test copy goes to the sender only', async () => {
    ok(await call('sys', 'POST', '/api/admin/customers/campaigns/test', msg));
    assert.deepEqual(sent.map(m => m.to[0]), ['boss@example.com']); sent.length = 0;
  });
  let link;
  await t('sent to every subscribed customer with an e-mail, each with their own unsubscribe link', async () => {
    ok(await call('sys', 'POST', `/api/admin/customers/${waiting}/opt-out`, { optOut: true }));
    assert.equal(ok(await call('sys', 'POST', '/api/admin/customers/campaigns', msg)).recipients, 2);
    ok(await call('sys', 'POST', '/api/admin/customers/campaigns', msg), 409);                    // not twice by mistake
    await tick();
    assert.deepEqual(sent.map(m => m.to[0]).sort(), ['none@example.com', 'served@example.com']);
    const m = sent.find(x => x.to[0] === 'none@example.com');
    assert.equal(m.subject, 'عرض لـ <b>نورة</b>'); assert.ok(m.html.includes('&lt;b&gt;نورة') && !m.html.includes('<b>نورة'));
    assert.match(m.headers['List-Unsubscribe'], /^<https:\/\/shop\.example\/unsubscribe\/\d+\./);
    link = new URL(m.headers['List-Unsubscribe'].slice(1, -1)).pathname;
    assert.notEqual(m.headers['List-Unsubscribe'], sent.find(x => x !== m).headers['List-Unsubscribe']);
    const c = ok(await call('sys', 'GET', '/api/admin/customers/campaigns')).campaigns[0];
    assert.deepEqual([c.total, c.sent, c.queued, c.failed], [2, 2, 0, 0]);
  });
  await t('opening the link only asks; confirming unsubscribes; the team cannot undo it', async () => {
    assert.match(String(ok(await call('anon', 'GET', link))), /تأكيد الإيقاف/);
    assert.equal((await find(none)).optedOut, false);
    ok(await call('anon', 'GET', link.slice(0, -2) + 'zz'), 404);
    ok(await call('anon', 'POST', `/unsubscribe/${served}.forged`), 404);
    ok(await call('anon', 'POST', link));
    const c = await find(none); assert.deepEqual([c.optedOut, c.optedOutBy], [true, 'customer']);
    ok(await call('sys', 'POST', `/api/admin/customers/${none}/opt-out`, { optOut: false }), 409);
    ok(await call('sys', 'POST', `/api/admin/customers/${waiting}/opt-out`, { optOut: false }));   // stopped by the team: may resume
  });
  await t('selected customers; unsubscribing while queued still stops the message; failures are reported', async () => {
    sent.length = 0; failFor = 'waiting@example.com';
    assert.equal(ok(await call('sys', 'POST', '/api/admin/customers/campaigns', { ...msg, subject: 'ثانية', audience: 'selected', ids: [served, waiting, none, phoneOnly] })).recipients, 2);
    await db.run('UPDATE users SET marketing_opt_out_at=now() WHERE id=?', served);
    await tick();
    assert.equal(sent.length, 0);
    const c = ok(await call('sys', 'GET', '/api/admin/customers/campaigns')).campaigns[0];
    assert.deepEqual([c.sent, c.skipped, c.failed], [0, 1, 1]); assert.match(c.error, /invalid address/);
  });
  console.log('consent');
  const register = async (who, phone, extra) => {
    const r = ok(await call(who, 'POST', '/api/otp/request', { phone, purpose: 'host' }));
    ok(await call(who, 'POST', '/api/otp/verify', { phone, purpose: 'host', code: r.devCode, name: who, terms: true, ...extra }));
    return (await db.one('SELECT id FROM users WHERE name=?', who)).id;
  };
  await t('only a ticked box at registration counts as consent', async () => {
    const no = await register('without', '0533000001', {}), text = await register('text', '0533000002', { marketing: 'false' }), yes = await register('with', '0533000003', { marketing: true });
    assert.deepEqual([(await find(no)).consented, (await find(text)).consented, (await find(yes)).consented], [false, false, true]);
    await db.run("UPDATE users SET email=name || '@example.com' WHERE id IN (?,?,?)", no, text, yes);
    sent.length = 0; failFor = null;
    assert.equal(ok(await call('sys', 'POST', '/api/admin/customers/campaigns', { ...msg, subject: 'ثالثة', audience: 'selected', ids: [no, text, yes] })).recipients, 1);
    await tick(); assert.deepEqual(sent.map(m => m.to[0]), ['with@example.com']);
    ok(await call('sys', 'POST', `/api/admin/customers/${no}/opt-out`, { optOut: false }));       // the team cannot grant consent
    assert.equal((await find(no)).consented, false);
  });
  await t('the customer switches it on and off from their account; staff viewing the account cannot', async () => {
    const id = (await db.one("SELECT id FROM users WHERE name='without'")).id;
    assert.equal(ok(await call('without', 'GET', '/api/me/marketing')).subscribed, false);
    assert.equal(ok(await call('without', 'POST', '/api/me/marketing', { subscribed: true })).subscribed, true);
    assert.equal(ok(await call('without', 'POST', '/api/me/marketing', { subscribed: false })).subscribed, false);
    assert.equal((await find(id)).optedOutBy, 'customer');
    ok(await call('anon', 'POST', '/api/me/marketing', { subscribed: true }), 401);
    await db.run('UPDATE sessions SET user_id=?, impersonating=1 WHERE admin_id=(SELECT id FROM admins WHERE phone=?)', id, '966500000071');
    ok(await call('sys', 'POST', '/api/me/marketing', { subscribed: true }), 403);
  });
  console.log('terms');
  await t('no customer and no partner is registered without accepting the terms', async () => {
    const counts = async () => (await db.one('SELECT (SELECT count(*) FROM users)::int AS u, (SELECT count(*) FROM vendors)::int AS v'));
    const before = await counts(), cat = (await db.one('SELECT slug FROM vendor_categories WHERE is_active=1 LIMIT 1')).slug;
    for (const [who, phone, purpose, details] of [['t-host', '0533000011', 'host', { name: 'مضيف' }], ['t-vendor', '0533000012', 'vendor', { vendor: { name: 'مورد', category: cat, city: 'الرياض' } }]]) {
      const r = ok(await call(who, 'POST', '/api/otp/request', { phone, purpose })), body = { phone, purpose, code: r.devCode };
      assert.ok(ok(await call(who, 'POST', '/api/otp/verify', body)).needDetails);
      for (const terms of [undefined, false, 'true', 1]) ok(await call(who, 'POST', '/api/otp/verify', { ...body, ...details, terms }), 400);
      assert.deepEqual(await counts(), before);
    }
    for (const [who, phone, purpose, details, table] of [['t-host2', '0533000013', 'host', { name: 'مضيف' }, 'users'], ['t-vendor2', '0533000014', 'vendor', { vendor: { name: 'مورد', category: cat, city: 'الرياض' } }, 'vendors']]) {
      const code = ok(await call(who, 'POST', '/api/otp/request', { phone, purpose })).devCode;
      ok(await call(who, 'POST', '/api/otp/verify', { phone, purpose, code, ...details, terms: true }));
      const row = await db.one(`SELECT terms_accepted_at, terms_version FROM ${table} WHERE phone=?`, '966' + phone.slice(1));
      const V = require('../legal').VERSION;
      assert.ok(row.terms_accepted_at); assert.equal(row.terms_version, table === 'vendors' ? `${V} vendor-terms:${V}` : V);
    }
  });
  await t('Google sign-in does not create an account before the terms are accepted', async () => {
    const credential = googleToken('new.person@gmail.com', 'اسم من Google'), find_ = () => db.one("SELECT terms_accepted_at FROM users WHERE email='new.person@gmail.com'");
    const r = ok(await call('g', 'POST', '/api/auth/google', { purpose: 'host', credential }));
    assert.deepEqual([r.needDetails, r.suggestedName], [['name'], 'اسم من Google']); assert.ok(!(await find_()));
    ok(await call('g', 'POST', '/api/auth/google', { purpose: 'host', credential, name: 'x' }), 400);
    ok(await call('g', 'POST', '/api/auth/google', { purpose: 'host', credential, name: 'x', terms: true }));
    assert.ok((await find_()).terms_accepted_at);
    ok(await call('g2', 'POST', '/api/auth/google', { purpose: 'host', credential }));        // already registered: signs straight in
  });
  console.log('terms and policies');
  await t('the four pages are public, with the vendor terms marked where undecided', async () => {
    for (const p of ['/terms', '/privacy', '/refund', '/vendor-terms']) assert.match(String(ok(await call('anon', 'GET', p))), /class="sec narrow prose legal"/);
    const v = String(ok(await call('anon', 'GET', '/vendor-terms')));
    assert.ok(v.includes('العمولة والمبالغ المستحقة') && v.includes('يُحدَّد لاحقاً') && !v.includes('مسودة') && !/\[[^\]<>]*\]/.test(v.split('<h1>')[1].split('</section>')[0]));
  });
  await t('only the system administrator edits them; the page, the history and what is recorded follow', async () => {
    const list = ok(await call('sys', 'GET', '/api/admin/legal')).docs, vt = list.find(d => d.slug === 'vendor-terms');
    assert.equal(list.length, 4);
    ok(await call('sys', 'POST', '/api/admin/admins', { phone: '0522000074', role: 'supervisor', name: 'مشرف' })); await signIn('sup', '0522000074', 'admin');
    for (const who of ['sup', 'coord']) { ok(await call(who, 'GET', '/api/admin/legal'), 403); ok(await call(who, 'PUT', '/api/admin/legal/terms', { body: 'x'.repeat(200), rev: 0 }), 403); }
    ok(await call('anon', 'PUT', '/api/admin/legal/terms', { body: 'x'.repeat(200), rev: 0 }), 401);
    ok(await call('sys', 'PUT', '/api/admin/legal/vendor-terms', { body: 'قصير', rev: 0 }), 400);
    ok(await call('sys', 'PUT', '/api/admin/legal/nothing', { body: 'x'.repeat(200), rev: 0 }), 404);
    const body = vt.body + '\n\n## بند جديد\n- <script>alert(1)</script> نقطة أولى\n- نقطة ثانية';
    const saved = ok(await call('sys', 'PUT', '/api/admin/legal/vendor-terms', { body, rev: 0 }));
    assert.equal(saved.edited, true);
    ok(await call('sys', 'PUT', '/api/admin/legal/vendor-terms', { body, rev: 0 }), 409);        // a stale editor does not overwrite
    const html = String(ok(await call('anon', 'GET', '/vendor-terms')));
    assert.ok(html.includes('<h2>بند جديد</h2>') && html.includes('&lt;script&gt;') && !html.includes('<script>alert'));
    const cat = (await db.one('SELECT slug FROM vendor_categories WHERE is_active=1 LIMIT 1')).slug;
    const code = ok(await call('v3', 'POST', '/api/otp/request', { phone: '0533000015', purpose: 'vendor' })).devCode;
    ok(await call('v3', 'POST', '/api/otp/verify', { phone: '0533000015', purpose: 'vendor', code, terms: true, vendor: { name: 'مورد جديد', category: cat, city: 'جدة' } }));
    assert.equal((await db.one("SELECT terms_version FROM vendors WHERE phone='966533000015'")).terms_version, `${require('../legal').VERSION} vendor-terms:r${saved.rev}`);
    const back = ok(await call('sys', 'PUT', '/api/admin/legal/vendor-terms', { body: null, rev: saved.rev }));
    assert.deepEqual([back.edited, back.revisions.length], [false, 2]);
    assert.ok(!String(ok(await call('anon', 'GET', '/vendor-terms'))).includes('بند جديد'));
    assert.ok((await db.one("SELECT count(*) AS n FROM audit_logs WHERE entity='legal'")).n >= 2);
  });
  await t('the send is in the audit log', async () => {
    assert.ok((await db.one("SELECT count(*) AS n FROM audit_logs WHERE action='marketing.send'")).n >= 2);
  });

  console.log(`\n${passed} checks passed${process.exitCode ? ', with failures' : ''}`);
  srv.close(); await db.close(); if (!process.env.TEST_DATABASE_URL) await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
