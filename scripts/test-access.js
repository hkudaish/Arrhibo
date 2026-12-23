'use strict';
// End-to-end checks for users / roles / permissions, event coordinators, the vendor approval lifecycle, notifications and the audit log.
// Runs the real app in-process on a throw-away local Postgres and signs in through the real code flow.
//   node scripts/test-access.js
process.env.ADMIN_PHONES = '0500000051'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 5).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-access-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server');
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  const jars = {};
  const call = async (who, method, url, body, type) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': type || 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body === undefined ? undefined : type ? body : JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j).slice(0, 300)); return r.j; };
  const signIn = async (who, phone, purpose, extra = {}) => {
    const r = ok(await call(who, 'POST', '/api/otp/request', { phone, purpose }));
    return ok(await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.devCode, terms: true, ...extra }));
  };
  const me = async who => ok(await call(who, 'GET', '/api/auth/me'));
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');

  await signIn('sys', '0500000051', 'admin');
  const sysId = (await me('sys')).admin.id;
  const add = async (who, phone, role, extra = {}) => call(who, 'POST', '/api/admin/admins', { phone, role, name: role + ' ' + phone.slice(-2), ...extra });
  const supId = ok(await add('sys', '0522000052', 'supervisor')).id, sup2Id = ok(await add('sys', '0522000053', 'supervisor')).id;
  await signIn('sup', '0522000052', 'admin');
  let coordId, coord2Id, desId;

  console.log('users and roles');
  await t('system admin has every permission; the supervisor the same except WhatsApp settings', async () => {
    const a = (await me('sys')).admin, b = (await me('sup')).admin;
    assert.equal(a.role, 'admin'); assert.equal(b.level, 80); assert.ok(a.permissions.includes('settings.manage'));
    assert.deepEqual(a.permissions.filter(p => !b.permissions.includes(p)), ['whatsapp.manage', 'legal.manage', 'mfa.manage', 'commissions.manage']);
  });
  await t('WhatsApp settings stay with system administrators, also against grants and new roles', async () => {
    ok(await call('sys', 'GET', '/api/admin/whatsapp'));
    ok(await call('sup', 'GET', '/api/admin/whatsapp'), 403);
    ok(await call('sup', 'PUT', '/api/admin/whatsapp', { enabled: false, fields: {} }), 403);
    ok(await call('sup', 'POST', '/api/admin/whatsapp/test', { phone: '0500000000' }), 403);
    ok(await call('sup', 'PUT', '/api/admin/settings', { waInviteTemplate: 'x' }), 403);
    ok(await call('sup', 'PUT', '/api/admin/settings', { vatPercent: 0 }));
    // a system administrator may grant them explicitly (to a person or a role); nobody else can, and a wildcard never carries them
    const r1 = ok(await add('sys', '0522000058', 'coordinator', { grants: ['whatsapp.manage'] })); const u = r1.admins.find(x => x.phone === '966522000058' || x.phone === '0522000058' || (x.permissions || []).includes('whatsapp.manage') && x.role === 'coordinator'); assert.ok(u && u.permissions.includes('whatsapp.manage'));
    ok(await call('sup', 'PUT', '/api/admin/admins/' + u.id, { grants: ['whatsapp.manage', 'mfa.manage'] }), 403);
    const nr = ok(await call('sys', 'POST', '/api/admin/roles', { name: 'دور واتساب', level: 20, permissions: ['whatsapp.manage'] })); assert.ok(nr.roles.find(r => r.slug === nr.slug).permissions.includes('whatsapp.manage'));
    ok(await call('sup', 'PUT', '/api/admin/roles/' + nr.slug, { permissions: ['whatsapp.manage', 'legal.manage'] }), 403);
    assert.ok(!ok(await call('sys', 'GET', '/api/admin/admins')).roles.find(r => r.slug === 'supervisor').permissions.includes('whatsapp.manage'));
  });
  await t('only the system administrator changes what supervisors can do', async () => {
    const role = async () => ok(await call('sys', 'GET', '/api/admin/admins')).roles.find(r => r.slug === 'supervisor');
    const before = await role(); assert.equal(before.editable, true);
    ok(await call('sys', 'PUT', '/api/admin/roles/supervisor', { name: 'x', level: 99, permissions: before.permissions.filter(p => p !== 'payments.manage') }));
    const after = await role(); assert.equal(after.level, 80); assert.equal(after.name, before.name);
    ok(await call('sup', 'GET', '/api/admin/gateway'), 403);
    ok(await call('sys', 'PUT', '/api/admin/roles/supervisor', { permissions: before.permissions }));
    ok(await call('sup', 'GET', '/api/admin/gateway'));
    assert.deepEqual((await db.one("SELECT permissions FROM roles WHERE slug='supervisor'")).permissions, ['*']);
    ok(await call('sys', 'PUT', '/api/admin/roles/admin', { permissions: [] }), 403);
  });
  await t('supervisor adds lower accounts (coordinator, designer)', async () => {
    coordId = ok(await add('sup', '0522000054', 'coordinator')).id; coord2Id = ok(await add('sup', '0522000055', 'coordinator')).id; desId = ok(await add('sup', '0522000056', 'designer')).id;
  });
  await t('supervisor cannot create, change, disable or delete system admins or supervisors', async () => {
    ok(await add('sup', '0522000057', 'admin'), 403); ok(await add('sup', '0522000057', 'supervisor'), 403);
    for (const id of [sysId, sup2Id, supId]) {
      ok(await call('sup', 'PUT', '/api/admin/admins/' + id, { name: 'x' }), 403);
      ok(await call('sup', 'PUT', '/api/admin/admins/' + id, { is_active: 0 }), 403);
      assert.ok([400, 403].includes((await call('sup', 'DELETE', '/api/admin/admins/' + id)).s));
    }
    ok(await add('sup', '0500000051', 'designer'), 403);                                  // re-adding an existing higher account by phone
    ok(await call('sup', 'PUT', '/api/admin/admins/' + coordId, { role: 'supervisor' }), 403);   // promoting up to own level
    const view = ok(await call('sup', 'GET', '/api/admin/admins'));
    assert.equal(view.admins.find(a => a.id === sysId).manageable, false); assert.equal(view.admins.find(a => a.id === coordId).manageable, true);
    assert.equal(view.roles.find(r => r.slug === 'admin').assignable, false); assert.equal(view.roles.find(r => r.slug === 'supervisor').assignable, false);
  });
  await t('the last system administrator cannot be removed, disabled or demoted', async () => {
    ok(await call('sys', 'DELETE', '/api/admin/admins/' + sysId), 400);
    ok(await call('sys', 'PUT', '/api/admin/admins/' + sysId, { role: 'supervisor' }), 400);
    ok(await call('sys', 'PUT', '/api/admin/admins/' + sysId, { is_active: 0 }), 400);
  });
  await t('custom roles are data: create one, assign it, and the server enforces exactly its permissions', async () => {
    const role = ok(await call('sys', 'POST', '/api/admin/roles', { name: 'محاسب', slug: 'accountant', level: 30, permissions: ['orders.view', 'overview.view'] }));
    assert.equal(role.slug, 'accountant');
    ok(await add('sys', '0522000058', 'accountant')); await signIn('acc', '0522000058', 'admin');
    ok(await call('acc', 'GET', '/api/admin/orders')); ok(await call('acc', 'GET', '/api/admin/overview'));
    for (const [m, u] of [['GET', '/api/admin/settings'], ['PUT', '/api/admin/settings'], ['GET', '/api/admin/gateway'], ['GET', '/api/admin/admins'], ['POST', '/api/admin/admins'], ['GET', '/api/admin/vendors'], ['GET', '/api/admin/cases'], ['PUT', '/api/admin/orders/1'], ['POST', '/api/admin/orders/1/login-as'], ['GET', '/api/admin/audit?q=user'], ['GET', '/api/staff/design-queue'], ['POST', '/api/admin/demo'], ['GET', '/api/admin/contact'], ['GET', '/API/ADMIN/Settings'], ['GET', '/api/admin/some-new-route']]) {
      const r = await call('acc', m, u, m === 'GET' ? undefined : {});
      if (u.startsWith('/api/admin/audit')) assert.ok(r.s === 403 || (r.s === 200 && !r.j.some(x => x.entity === 'user')), `${m} ${u} leaked ${r.s}`);
      else assert.ok(r.s === 403 || r.s === 404, `${m} ${u} -> ${r.s}`);
    }
  });
  await t('nobody can grant a permission or level above their own', async () => {
    ok(await call('sys', 'POST', '/api/admin/roles', { name: 'مشرف فريق', slug: 'lead', level: 50, permissions: ['users.view', 'users.manage', 'roles.manage', 'cases.view'] }));
    ok(await add('sys', '0522000059', 'lead')); await signIn('lead', '0522000059', 'admin');
    ok(await call('lead', 'POST', '/api/admin/roles', { name: 'زيادة', level: 20, permissions: ['settings.manage'] }), 403);
    ok(await call('lead', 'POST', '/api/admin/roles', { name: 'أعلى', level: 60, permissions: ['cases.view'] }), 400);
    ok(await add('lead', '0522000060', 'accountant'), 403);                                       // role carries orders.view which lead lacks
    ok(await add('lead', '0522000060', 'coordinator'), 403);                                      // cases.update is not held by lead
    ok(await call('lead', 'POST', '/api/admin/roles', { name: 'قارئ', slug: 'reader', level: 10, permissions: ['cases.view'] }));
    ok(await add('lead', '0522000060', 'reader', { grants: ['payments.manage'] }), 403);
    ok(await add('lead', '0522000060', 'reader'));
    ok(await call('lead', 'PUT', '/api/admin/roles/coordinator', { permissions: ['cases.view', 'cases.view_all'] }), 403);
    ok(await call('lead', 'PUT', '/api/admin/roles/lead', { permissions: ['settings.manage'] }), 403);
    ok(await call('lead', 'PUT', '/api/admin/admins/' + coordId, { phone: '0522000061' }), 403);    // would take over an account holding more than lead
    ok(await call('sup', 'PUT', '/api/admin/roles/admin', { permissions: [] }), 403);
    ok(await call('sup', 'PUT', '/api/admin/roles/supervisor', { permissions: [] }), 403);
  });
  await t('personal grants and denies apply on the next request', async () => {
    ok(await call('sys', 'PUT', '/api/admin/admins/' + coordId, { grants: ['cases.finance'] })); await signIn('c1', '0522000054', 'admin');
    assert.ok((await me('c1')).admin.permissions.includes('cases.finance'));
    ok(await call('sys', 'PUT', '/api/admin/admins/' + coordId, { grants: [], denies: ['cases.update'] }));
    const p = (await me('c1')).admin.permissions; assert.ok(!p.includes('cases.finance') && !p.includes('cases.update') && p.includes('cases.view'));
    ok(await call('sys', 'PUT', '/api/admin/admins/' + coordId, { denies: [] }));
  });
  await t('a disabled account loses access at once', async () => {
    await signIn('d', '0522000056', 'admin'); ok(await call('d', 'GET', '/api/staff/design-queue'));
    ok(await call('sup', 'PUT', '/api/admin/admins/' + desId, { is_active: 0 })); ok(await call('d', 'GET', '/api/staff/design-queue'), 401);
  });

  console.log('event coordinators');
  const mkCase = async n => ok(await call('sys', 'POST', '/api/admin/cases', { name: 'عميل ' + n, phone: '05110000' + (60 + n), kind: 'service' })).id;
  const c1 = await mkCase(1), c2 = await mkCase(2), c3 = await mkCase(3);
  await signIn('c2', '0522000055', 'admin');
  await t('a coordinator with nothing assigned sees nothing', async () => {
    assert.deepEqual(ok(await call('c1', 'GET', '/api/admin/cases?status=all')), []); ok(await call('c1', 'GET', '/api/admin/cases/' + c1), 404);
    assert.equal(ok(await call('c1', 'GET', '/api/admin/cases/stats')).open, 0);
  });
  await t('supervisor assigns one or many events; the coordinator is notified', async () => {
    ok(await call('c1', 'POST', `/api/admin/coordinators/${coordId}/cases`, { caseIds: [c1] }), 403);
    ok(await call('sup', 'POST', `/api/admin/coordinators/${supId}/cases`, { caseIds: [c1] }), 400);      // not a coordinator
    assert.equal(ok(await call('sup', 'POST', `/api/admin/coordinators/${coordId}/cases`, { caseIds: [c1, c2] })).changed, 2);
    ok(await call('sup', 'POST', `/api/admin/cases/${c3}/coordinator`, { coordinatorId: coord2Id }));
    assert.ok(ok(await call('c1', 'GET', '/api/staff/notifications')).some(n => n.type === 'case.assigned'));
  });
  await t('coordinator sees and follows only their own events', async () => {
    assert.deepEqual(ok(await call('c1', 'GET', '/api/admin/cases?status=all')).map(c => c.id).sort((a, b) => a - b), [c1, c2]);
    assert.equal(ok(await call('c1', 'GET', '/api/admin/cases/stats')).open, 2);
    const d = ok(await call('c1', 'GET', '/api/admin/cases/' + c1)); assert.deepEqual(d.payments, []); assert.ok(d.allowed.every(a => a.to !== 'CANCELLED'));
    ok(await call('c1', 'POST', `/api/admin/cases/${c1}/note`, { text: 'متابعة مع العميل' }));
    ok(await call('c1', 'POST', '/api/admin/case-tasks', { caseId: c1, title: 'تأكيد الموعد', owner: `admin:${coordId}` }));
    for (const [m, u, b] of [['GET', `/api/admin/cases/${c3}`], ['POST', `/api/admin/cases/${c3}/note`, { text: 'x' }], ['POST', `/api/admin/cases/${c3}/hold`, { on: true, reason: 'x' }], ['POST', '/api/admin/case-tasks', { caseId: c3, title: 'x' }]]) ok(await call('c1', m, u, b), 404);
    const t3 = ok(await call('sys', 'POST', '/api/admin/case-tasks', { caseId: c3, title: 'مهمة أخرى' })).id; ok(await call('c1', 'POST', `/api/admin/case-tasks/${t3}/done`, {}), 404);
  });
  await t('coordinator cannot cancel, record money, reassign, create orders or open other areas', async () => {
    for (const [u, b] of [[`/api/admin/cases/${c1}/cancel`, { reason: 'x' }], [`/api/admin/cases/${c1}/payment`, { kind: 'payment', amount: 5 }], [`/api/admin/cases/${c1}/items`, { title: 'x', amount: 1 }], [`/api/admin/cases/${c1}/assign`, { owner: `admin:${coord2Id}` }], [`/api/admin/cases/${c1}/move`, { to: 'CANCELLED', reason: 'x' }], [`/api/admin/cases/${c1}/move`, { to: 'REQUIREMENTS', override: true, reason: 'x' }], ['/api/admin/cases', { name: 'x', phone: '0511000099' }], ['/api/admin/case-tasks', { caseId: c1, title: 'x', owner: `admin:${coord2Id}` }], [`/api/admin/cases/${c1}/coordinator`, { coordinatorId: coord2Id }]]) ok(await call('c1', 'POST', u, b), 403);
    for (const u of ['/api/admin/overview', '/api/admin/orders', '/api/admin/vendors', '/api/admin/settings', '/api/admin/admins', '/api/admin/audit?q=user', '/api/admin/cases/rules']) { const r = await call('c1', 'GET', u); assert.ok(r.s === 403 || (u.includes('audit') && r.s === 200 && !r.j.some(x => x.entity === 'user')), u + ' ' + r.s); }
    ok(await call('c1', 'GET', '/api/staff/design-queue'), 403);
  });
  await t('a task handed to a coordinator opens that one event to them and notifies them', async () => {
    ok(await call('sup', 'POST', '/api/admin/case-tasks', { caseId: c3, title: 'زيارة القاعة', owner: `admin:${coordId}` }));
    ok(await call('c1', 'GET', '/api/admin/cases/' + c3));
    assert.ok(ok(await call('c1', 'GET', '/api/staff/notifications')).some(n => n.type === 'task.assigned'));
  });
  await t('reassigning moves the access', async () => {
    ok(await call('sup', 'POST', `/api/admin/cases/${c2}/coordinator`, { coordinatorId: coord2Id }));
    ok(await call('c1', 'GET', '/api/admin/cases/' + c2), 404); ok(await call('c2', 'GET', '/api/admin/cases/' + c2));
    assert.ok(ok(await call('c1', 'GET', '/api/staff/notifications')).some(n => n.type === 'case.unassigned'));
  });

  console.log('vendor registration and approval');
  await signIn('v', '0533000051', 'vendor', { vendor: { name: 'ورود الاختبار', category: 'flowers', city: 'الرياض' } });
  const vendor = async () => ok(await call('v', 'GET', '/api/vendor/account'));
  const vid = (await db.one("SELECT id FROM vendors WHERE name='ورود الاختبار'")).id;
  const listed = async () => ok(await call('sup', 'GET', '/api/admin/vendors')).find(v => v.id === vid);
  const move = (who, status, note) => call(who, 'POST', `/api/admin/vendors/${vid}/status`, { status, note });
  const flowers = (await db.one("SELECT id FROM services WHERE slug='flowers'")).id, zaffat = (await db.one("SELECT id FROM services WHERE slug='zaffat'")).id;
  const offer = (service_id, title) => call('v', 'POST', '/api/vendor/offers', { service_id, title, rules: {} });
  await t('self-registration starts as draft and cannot do any commercial activity', async () => {
    const a = await vendor(); assert.equal(a.status, 'draft'); assert.deepEqual(a.requested_services, [flowers]); assert.equal(a.canSubmit, true);
    ok(await offer(flowers, 'عرض'), 403); ok(await call('v', 'GET', '/api/vendor/cases'), 403); ok(await call('v', 'POST', '/api/vendor/card-models', {}), 403);
  });
  await t('submission needs a document, then goes to review and notifies reviewers', async () => {
    assert.match(ok(await call('v', 'POST', '/api/vendor/submit', {}), 400).error, /مستند/);
    ok(await call('v', 'PUT', '/api/vendor/documents?name=x.exe', Buffer.from('MZ 0000000000000000'), 'image/png'), 400);
    const doc = ok(await call('v', 'PUT', '/api/vendor/documents?name=cr.pdf', PDF, 'application/pdf')).id;
    ok(await call('anon', 'GET', '/vdoc/' + doc), 404); ok(await call('c1', 'GET', '/vdoc/' + doc), 404); ok(await call('sup', 'GET', '/vdoc/' + doc)); ok(await call('v', 'GET', '/vdoc/' + doc));
    ok(await call('v', 'POST', '/api/vendor/submit', {})); assert.equal((await vendor()).status, 'pending_review');
    assert.ok(ok(await call('sup', 'GET', '/api/staff/notifications')).some(n => n.type === 'vendor.submitted'));
    ok(await call('v', 'DELETE', '/api/vendor/documents/' + doc), 409);
  });
  await t('only reviewers decide; each decision is validated and reaches the vendor', async () => {
    ok(await move('c1', 'approved'), 403); ok(await move('v', 'approved'), 401);
    ok(await move('sup', 'needs_info'), 400); ok(await move('sup', 'needs_info', 'أرفق السجل التجاري'));
    const a = await vendor(); assert.equal(a.status, 'needs_info'); assert.equal(a.status_note, 'أرفق السجل التجاري'); assert.equal(a.canSubmit, true);
    ok(await call('v', 'POST', '/api/vendor/submit', {})); ok(await move('sup', 'pending_approval')); ok(await offer(flowers, 'مبكر'), 403);
    ok(await move('sup', 'suspended', 'x'), 409);
    ok(await move('sup', 'approved')); assert.equal((await vendor()).status, 'approved');
    const kinds = ok(await call('v', 'GET', '/api/vendor/notifications')).map(n => n.type);
    for (const k of ['vendor.pending_review', 'vendor.needs_info', 'vendor.pending_approval', 'vendor.approved']) assert.ok(kinds.includes(k), k);
  });
  await t('an approved vendor works only inside the approved services and capabilities', async () => {
    ok(await offer(flowers, 'باقة ورد')); ok(await offer(zaffat, 'زفة'), 403);
    ok(await call('sup', 'PUT', '/api/admin/vendors/' + vid, { name: 'ورود الاختبار', category: 'flowers', phone: '0533000051', city: 'الرياض', perms: ['profile', 'orders'] }));
    ok(await offer(flowers, 'باقة أخرى'), 403); ok(await call('v', 'GET', '/api/vendor/cases'));
    assert.equal((await listed()).status, 'approved', 'editing details leaves the status alone');
    ok(await call('sup', 'PUT', '/api/admin/vendors/' + vid, { name: 'ورود الاختبار', category: 'flowers', phone: '0533000051', city: 'الرياض', perms: ['profile', 'offers', 'card_models', 'orders'] }));
  });
  await t('suspended and inactive vendors disappear from the site and stop trading; reactivation restores them', async () => {
    const visible = async () => (await call('anon', 'GET', '/vendors/' + vid)).s === 200;
    assert.ok(await visible());
    ok(await move('sup', 'suspended', 'شكوى')); assert.ok(!(await visible())); ok(await offer(flowers, 'أثناء الإيقاف'), 403);
    ok(await move('sup', 'inactive')); ok(await call('v', 'PUT', '/api/vendor/me', { name: 'x' }), 403);
    ok(await move('sup', 'approved')); assert.ok(await visible());
    ok(await call('sup', 'POST', `/api/admin/vendors/${vid}/toggle`, {})); assert.equal((await listed()).status, 'suspended');
    ok(await call('sup', 'POST', `/api/admin/vendors/${vid}/toggle`, {})); assert.equal((await listed()).status, 'approved');
  });
  await t('manual addition by staff, with services, scope and permissions', async () => {
    const id = ok(await call('sup', 'POST', '/api/admin/vendors', { name: 'مورد يدوي', category: 'zaffat', email: 'manual@example.com', city: 'جدة', services: [zaffat], service_area: 'جدة ومكة', perms: ['offers'], status: 'approved' })).id;
    const v = ok(await call('sup', 'GET', '/api/admin/vendors')).find(x => x.id === id);
    assert.equal(v.status, 'approved'); assert.deepEqual(v.allowed_services, [zaffat]); assert.deepEqual(v.perms, ['offers']); assert.equal(v.service_area, 'جدة ومكة');
    ok(await call('sup', 'POST', '/api/admin/vendors', { name: 'مكرر', category: 'zaffat', email: 'manual@example.com' }), 409);
    // staff who may manage but not approve cannot activate a vendor
    ok(await call('sys', 'POST', '/api/admin/roles', { name: 'مدخل موردين', slug: 'vendor-entry', level: 20, permissions: ['vendors.view', 'vendors.manage'] }));
    ok(await add('sys', '0522000062', 'vendor-entry')); await signIn('ve', '0522000062', 'admin');
    const id2 = ok(await call('ve', 'POST', '/api/admin/vendors', { name: 'بانتظار', category: 'zaffat', status: 'approved' })).id;
    assert.equal((await db.one('SELECT status FROM vendors WHERE id=?', id2)).status, 'pending_approval');
    ok(await call('ve', 'POST', `/api/admin/vendors/${id2}/approve`, {}), 403);
    ok(await call('ve', 'PUT', `/api/admin/vendors/${id2}`, { name: 'بانتظار', category: 'zaffat', status: 'approved' }), 403);
  });

  console.log('audit log');
  await t('changes, decisions and refusals are recorded with who and when, without secrets, and cannot be altered', async () => {
    await new Promise(r => setTimeout(r, 300));
    const log = ok(await call('sys', 'GET', '/api/admin/audit'));
    const all = await db.q('SELECT action,actor,actor_name,detail FROM audit_logs ORDER BY id');
    for (const a of ['user.create', 'user.update', 'role.create', 'case.coordinator', 'vendor.status', 'vendor.submit', 'vendor.create']) assert.ok(all.some(x => x.action === a), a);
    assert.ok(all.some(x => x.action.startsWith('denied ') && x.actor === 'admin:' + coordId), 'refused attempt');
    assert.ok(all.some(x => x.action === 'user.create' && x.actor === 'admin:' + supId && x.actor_name));
    assert.ok(log[0].created_at && 'actor_name' in log[0]);
    ok(await call('sys', 'POST', '/api/admin/vendors', { name: 'سر', category: 'zaffat', password: 'TopSecret99' })); await new Promise(r => setTimeout(r, 300));
    assert.ok(!JSON.stringify(await db.q('SELECT detail FROM audit_logs')).includes('TopSecret99'));
    await assert.rejects(db.run('DELETE FROM audit_logs'), /append-only/); await assert.rejects(db.run("UPDATE audit_logs SET action='x'"), /append-only/);
  });

  console.log(`${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`);
  srv.close(); await db.close(); if (!process.env.TEST_DATABASE_URL) await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
