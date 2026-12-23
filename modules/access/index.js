'use strict';
// Users, roles and permissions API, event-coordinator assignment, notifications and the audit log viewer.
// Rules enforced here (the route policy in permissions.js only says who may reach a route at all):
//   - an account or role at or above your level can only be touched by a system administrator;
//   - nobody gives (by role or by personal grant) a permission they do not hold themselves.
const { CATALOG, KEYS, SYSTEM_ADMIN, SYSTEM_ONLY, effective } = require('./permissions');

const txt = (v, n) => String(v ?? '').trim().slice(0, n);
const int = v => parseInt(v, 10) || 0;
const list = v => [...new Set((Array.isArray(v) ? v : []).map(String).filter(p => KEYS.includes(p)))];

module.exports = (app, { db, auth, audit, notify }) => {
  const { q, one, run, ins, tx } = db, { needAdmin, needStaff, needStaffAny } = auth;
  const deny = (res, error, code = 403) => res.status(code).json({ error });

  const USER_SQL = `SELECT a.id,a.name,a.phone,a.email,a.role,a.is_active,a.last_login_at,a.created_at,a.grants,a.denies,r.name AS role_name,r.level,r.permissions,
      (SELECT count(*) FROM cases c WHERE c.coordinator_id=a.id AND c.status='open')::int AS open_cases FROM admins a JOIN roles r ON r.slug=a.role`;
  const permsOf = u => effective(u.role, u.permissions, u.grants, u.denies);
  const within = (actor, set) => [...set].every(p => actor.perms.has(p));
  const isSys = actor => actor.role === SYSTEM_ADMIN;
  // may `actor` change the account `u` (a row of USER_SQL)?
  const manageable = (actor, u) => isSys(actor) || (u.id !== actor.id && u.level < actor.level && within(actor, permsOf(u)));
  // may `actor` hand out role `r` (a row of roles)?
  const assignable = (actor, r) => isSys(actor) || (r.level < actor.level && within(actor, effective(r.slug, r.permissions)));

  async function usersView(actor) {
    const users = (await q(`${USER_SQL} ORDER BY r.level DESC, a.id`)).map(u => ({ id: u.id, name: u.name, phone: u.phone, email: u.email, role: u.role, role_name: u.role_name, level: u.level, is_active: u.is_active,
      grants: u.grants, denies: u.denies, permissions: [...permsOf(u)], open_cases: u.open_cases, last_login_at: u.last_login_at, created_at: u.created_at, manageable: manageable(actor, u) }));
    const roles = (await q('SELECT r.*, (SELECT count(*) FROM admins a WHERE a.role=r.slug)::int AS users FROM roles r ORDER BY r.level DESC, r.slug'))
      .map(r => ({ slug: r.slug, name: r.name, description: r.description, level: r.level, permissions: [...effective(r.slug, r.permissions)], is_system: r.is_system, users: r.users,
        assignable: assignable(actor, r), editable: editableRole(actor, r) }));
    return { me: actor.id, isSystem: isSys(actor), myPermissions: [...actor.perms], myLevel: actor.level, admins: users, roles, catalog: CATALOG.map(([key, group, label]) => ({ key, group, label, systemOnly: SYSTEM_ONLY.includes(key) })) };
  }
  // the system administrator role is fixed (it holds everything); the supervisor role is changed by system administrators only;
  // the rest may be changed by someone above them
  const editableRole = (actor, r) => r.slug !== SYSTEM_ADMIN && (r.slug !== 'supervisor' || isSys(actor)) && r.slug !== actor.role && r.level < actor.level && within(actor, effective(r.slug, r.permissions));

  app.get('/api/admin/admins', needAdmin, async (req, res) => res.json(await usersView(req.admin)));

  // ---------- create / update a user (POST with the phone or e-mail of an existing account updates it, as before)
  const contact = (b, res) => {
    const phone = b.phone ? auth.ident(b.phone) : null, email = b.email ? auth.ident(b.email) : null;
    if ((b.phone && (!phone || phone.type !== 'phone')) || (b.email && (!email || email.type !== 'email'))) { deny(res, 'اكتب رقم جوال صحيحاً أو بريداً إلكترونياً صحيحاً', 400); return null; }
    return { phone: phone && phone.id, email: email && email.id };
  };

  async function saveUser(req, res, id) {
    const b = req.body || {}, actor = req.admin, c = contact(b, res); if (!c) return;
    let target = id ? await one(`${USER_SQL} WHERE a.id=?`, id) : null;
    if (id && !target) return deny(res, 'المستخدم غير موجود', 404);
    if (!id) {
      if (!c.phone && !c.email) return deny(res, 'اكتب رقم جوال صحيحاً أو بريداً إلكترونياً صحيحاً', 400);
      const ex = await q('SELECT id FROM admins WHERE (phone IS NOT NULL AND phone=?) OR (email IS NOT NULL AND email=?)', c.phone, c.email);
      if (ex.length > 1) return deny(res, 'الجوال والبريد يخصّان مستخدمَين مختلفين', 409);
      if (ex[0]) target = await one(`${USER_SQL} WHERE a.id=?`, ex[0].id);
    }
    const self = target && target.id === actor.id;
    if (target && !manageable(actor, target)) return deny(res, 'لا يمكنك تعديل هذا الحساب: مستواه مساوٍ لمستواك أو أعلى');

    const slug = b.role !== undefined && b.role !== '' ? String(b.role) : target ? target.role : SYSTEM_ADMIN;
    const role = await one('SELECT * FROM roles WHERE slug=?', slug); if (!role) return deny(res, 'دور غير معروف', 400);
    const grants = b.grants !== undefined ? list(b.grants) : target ? target.grants : [];
    const denies = b.denies !== undefined ? list(b.denies) : target ? target.denies : [];
    const active = b.is_active === undefined ? 1 : (b.is_active && b.is_active !== '0' ? 1 : 0);
    const changesAccess = !target || slug !== target.role || b.grants !== undefined || b.denies !== undefined;
    if (self && (slug !== target.role || !active || (b.denies !== undefined && denies.length))) return deny(res, 'لا يمكنك تغيير دور حسابك الحالي أو تعطيله', 400);
    if (changesAccess && !assignable(actor, role)) return deny(res, 'لا يمكنك منح دور بمستوى مساوٍ لمستواك أو أعلى منه');
    if (!isSys(actor) && grants.some(p => SYSTEM_ONLY.includes(p) && !(target && target.grants.includes(p)))) return deny(res, 'هذه الصلاحية لمدير النظام فقط');
    if (!within(actor, grants.filter(p => !(target && target.grants.includes(p)))) || !within(actor, effective(slug, role.permissions, grants, denies))) return deny(res, 'لا يمكنك منح صلاحيات لا تملكها');
    if (target && target.role === SYSTEM_ADMIN && (slug !== SYSTEM_ADMIN || !active) && !(await one('SELECT 1 x FROM admins WHERE is_active=1 AND role=? AND id<>?', SYSTEM_ADMIN, target.id))) return deny(res, 'يجب أن يبقى مدير نظام واحد على الأقل', 400);

    const name = b.name !== undefined ? txt(b.name, 80) : null;
    let userId;
    try {
      if (target) {
        userId = target.id;
        // on an edit form an emptied field removes that sign-in method; on a re-add it keeps what was there
        const phone = id && b.phone === '' ? null : c.phone || target.phone, email = id && b.email === '' ? null : c.email || target.email;
        if (!phone && !email) return deny(res, 'يجب أن يبقى جوال أو بريد للدخول', 400);
        await run('UPDATE admins SET name=COALESCE(NULLIF(?,\'\'),name), phone=?, email=?, role=?, grants=?, denies=?, is_active=? WHERE id=?', name || '', phone, email, slug, grants, denies, active, userId);
        // a changed sign-in address or a disabled account ends that person's admin sessions at once
        if (!active || phone !== target.phone || email !== target.email) await run('UPDATE sessions SET admin_id=NULL WHERE admin_id=? AND token<>?', userId, self ? req.authSession.token : '');
      } else {
        userId = await ins('INSERT INTO admins(phone,email,name,role,grants,denies,is_active,created_by) VALUES(?,?,?,?,?,?,?,?)', c.phone, c.email, name, slug, grants, denies, active, actor.id);
      }
    } catch (e) { if (e.code === '23505') return deny(res, 'الجوال أو البريد مستخدم لحساب آخر', 409); throw e; }

    const after = await one(`${USER_SQL} WHERE a.id=?`, userId);
    const snap = u => u && { name: u.name, phone: u.phone, email: u.email, role: u.role, grants: u.grants, denies: u.denies, active: u.is_active };
    await audit.record(req, target ? 'user.update' : 'user.create', 'user', userId, { before: snap(target), after: snap(after) });
    if (!target) await notify.admin(userId, 'account.created', `أُنشئ لك حساب في لوحة إدارة arrhiboo بدور «${role.name}». ادخل من صفحة /admin بجوالك أو بريدك المسجّل.`, '/admin');
    else if (target.role !== slug || String(target.grants) !== String(grants) || String(target.denies) !== String(denies) || target.is_active !== active)
      await notify.admin(userId, 'account.changed', active ? `تغيّرت صلاحيات حسابك. دورك الآن «${role.name}».` : 'عُطّل حسابك في لوحة الإدارة.', '/admin');
    res.json({ id: userId, ...(await usersView(req.admin)) });
  }
  app.post('/api/admin/admins', needAdmin, (req, res) => saveUser(req, res, 0));
  app.put('/api/admin/admins/:id', needAdmin, (req, res) => int(req.params.id) ? saveUser(req, res, int(req.params.id)) : deny(res, 'غير موجود', 404));

  app.delete('/api/admin/admins/:id', needAdmin, async (req, res) => {
    const u = await one(`${USER_SQL} WHERE a.id=?`, int(req.params.id));
    if (!u) return deny(res, 'المستخدم غير موجود', 404);
    if (u.id === req.admin.id) return deny(res, 'لا يمكنك حذف حسابك الحالي', 400);
    if (!manageable(req.admin, u)) return deny(res, 'لا يمكنك حذف هذا الحساب: مستواه مساوٍ لمستواك أو أعلى');
    if (u.role === SYSTEM_ADMIN && !(await one('SELECT 1 x FROM admins WHERE is_active=1 AND role=? AND id<>?', SYSTEM_ADMIN, u.id))) return deny(res, 'يجب أن يبقى مدير نظام واحد على الأقل', 400);
    await run('DELETE FROM admins WHERE id=?', u.id);        // sessions go with it, coordinator assignments become empty
    await audit.record(req, 'user.delete', 'user', u.id, { before: { name: u.name, phone: u.phone, email: u.email, role: u.role } });
    res.json(await usersView(req.admin));
  });

  // ---------- roles
  async function saveRole(req, res, existing) {
    const b = req.body || {}, actor = req.admin;
    const name = txt(b.name, 60) || (existing && existing.name), level = existing && existing.is_system ? existing.level : b.level !== undefined ? int(b.level) : existing ? existing.level : 20;
    let perms = b.permissions !== undefined ? list(b.permissions) : existing ? existing.permissions : [];
    if (!name) return deny(res, 'اكتب اسم الدور', 400);
    if (!(existing && existing.is_system) && (level < 1 || level >= Math.min(actor.level, 80))) return deny(res, `مستوى الدور يجب أن يكون بين 1 و${Math.min(actor.level, 80) - 1}`, 400);
    if (!isSys(actor) && perms.some(p => SYSTEM_ONLY.includes(p) && !(existing && existing.permissions.includes(p)))) return deny(res, 'هذه الصلاحية لمدير النظام فقط');
    if (!within(actor, perms)) return deny(res, 'لا يمكنك منح صلاحيات لا تملكها');
    // a supervisor role with every ordinary box ticked keeps '*', so permissions added later reach it too (sensitive ones stay explicit)
    if (existing && existing.slug === 'supervisor' && KEYS.every(k => SYSTEM_ONLY.includes(k) || perms.includes(k))) perms = ['*', ...perms.filter(p => SYSTEM_ONLY.includes(p))];
    let slug = existing ? existing.slug : txt(b.slug, 40).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!slug) slug = 'role-' + require('node:crypto').randomBytes(4).toString('hex');
    if (!existing && await one('SELECT 1 x FROM roles WHERE slug=?', slug)) return deny(res, 'المعرّف مستخدم مسبقاً', 409);
    if (existing) await run('UPDATE roles SET name=?,description=?,level=?,permissions=? WHERE slug=?', existing.is_system ? existing.name : name, b.description !== undefined ? txt(b.description, 200) : existing.description, existing.is_system ? existing.level : level, perms, slug);
    else await run('INSERT INTO roles(slug,name,description,level,permissions) VALUES(?,?,?,?,?)', slug, name, txt(b.description, 200), level, perms);
    await audit.record(req, existing ? 'role.update' : 'role.create', 'role', null, { slug, before: existing && { name: existing.name, level: existing.level, permissions: existing.permissions }, after: { name, level, permissions: perms } });
    res.json({ slug, ...(await usersView(actor)) });
  }
  app.post('/api/admin/roles', needAdmin, (req, res) => saveRole(req, res, null));
  app.put('/api/admin/roles/:slug', needAdmin, async (req, res) => {
    const r = await one('SELECT * FROM roles WHERE slug=?', String(req.params.slug)); if (!r) return deny(res, 'الدور غير موجود', 404);
    if (!editableRole(req.admin, r)) return deny(res, 'لا يمكنك تعديل هذا الدور');
    return saveRole(req, res, r);
  });
  app.delete('/api/admin/roles/:slug', needAdmin, async (req, res) => {
    const r = await one('SELECT * FROM roles WHERE slug=?', String(req.params.slug)); if (!r) return deny(res, 'الدور غير موجود', 404);
    if (r.is_system || !editableRole(req.admin, r)) return deny(res, 'لا يمكن حذف هذا الدور');
    if (await one('SELECT 1 x FROM admins WHERE role=?', r.slug)) return deny(res, 'يوجد مستخدمون بهذا الدور، غيّر أدوارهم أولاً', 409);
    await run('DELETE FROM roles WHERE slug=?', r.slug);
    await audit.record(req, 'role.delete', 'role', null, { slug: r.slug, name: r.name });
    res.json(await usersView(req.admin));
  });

  // ---------- event coordinators: assign one or many events (orders) to one coordinator, or clear the assignment
  const coordinators = async () => (await q(`${USER_SQL} WHERE a.is_active=1 ORDER BY a.name, a.id`)).filter(u => { const p = permsOf(u); return p.has('cases.view') && !p.has('cases.view_all'); })
    .map(u => ({ id: u.id, name: u.name || u.email || u.phone, role_name: u.role_name, open_cases: u.open_cases }));
  app.get('/api/admin/coordinators', needAdmin, async (req, res) => res.json(await coordinators()));

  async function assign(req, res, caseIds, coordinatorId) {
    const ids = [...new Set(caseIds.map(int).filter(Boolean))].slice(0, 100);
    if (!ids.length) return deny(res, 'اختر مناسبة واحدة على الأقل', 400);
    const who = coordinatorId ? (await coordinators()).find(c => c.id === coordinatorId) : null;
    if (coordinatorId && !who) return deny(res, 'المستخدم المختار ليس منسق مناسبات نشطاً', 400);
    const changed = await tx(async h => {
      const rows = await h.q('SELECT id,ref,coordinator_id FROM cases WHERE id = ANY(?::int[]) FOR UPDATE', ids);
      const out = rows.filter(c => (c.coordinator_id || 0) !== (coordinatorId || 0));
      for (const c of out) {
        await h.run('UPDATE cases SET coordinator_id=?, last_activity=now() WHERE id=?', coordinatorId || null, c.id);
        await h.run('INSERT INTO case_log(case_id,actor,kind,text,data,public) VALUES(?,?,?,?,?,false)', c.id, `admin:${req.admin.id}`, 'system', who ? `أُسندت المناسبة إلى المنسق ${who.name}` : 'أُلغي إسناد المنسق', JSON.stringify({ coordinatorId: coordinatorId || null }));
      }
      return out;
    });
    for (const c of changed) {
      await audit.record(req, 'case.coordinator', 'case', c.id, { ref: c.ref, from: c.coordinator_id, to: coordinatorId || null });
      if (c.coordinator_id && c.coordinator_id !== coordinatorId) await notify.admin(c.coordinator_id, 'case.unassigned', `لم تعد منسقاً للمناسبة ${c.ref}.`, '/admin#ops');
    }
    if (who && changed.length) await notify.admin(who.id, 'case.assigned', changed.length === 1 ? `أُسندت إليك المناسبة ${changed[0].ref}.` : `أُسندت إليك ${changed.length} مناسبات: ${changed.map(c => c.ref).join('، ')}`, '/admin#ops');
    res.json({ ok: true, changed: changed.length });
  }
  app.post('/api/admin/cases/:id/coordinator', needAdmin, (req, res) => assign(req, res, [req.params.id], int((req.body || {}).coordinatorId)));
  app.post('/api/admin/coordinators/:aid/cases', needAdmin, (req, res) => assign(req, res, Array.isArray((req.body || {}).caseIds) ? req.body.caseIds : [], int(req.params.aid)));

  // ---------- my notifications
  app.get('/api/staff/notifications', needStaffAny, async (req, res) => res.json(await notify.list('admin', req.admin.id)));
  app.post('/api/staff/notifications/read', needStaffAny, async (req, res) => { await notify.read('admin', req.admin.id); res.json({ ok: true }); });
  app.get('/api/vendor/notifications', auth.needVendor, async (req, res) => res.json(await notify.list('vendor', req.vendorId)));
  app.post('/api/vendor/notifications/read', auth.needVendor, async (req, res) => { await notify.read('vendor', req.vendorId); res.json({ ok: true }); });

  // ---------- audit log (staff without audit.view still see the catalogue history the offers screen shows)
  app.get('/api/admin/audit', needAdmin, async (req, res) => {
    const all = req.admin.perms.has('audit.view'), w = [], a = [];
    if (!all) w.push("entity IN ('offer','service','package','booking')");
    const s = txt(req.query.q, 60);
    if (s) { w.push('(action ILIKE ? OR actor_name ILIKE ? OR actor ILIKE ? OR entity ILIKE ? OR detail ILIKE ?)'); const l = `%${s.replace(/[%_\\]/g, '\\$&')}%`; a.push(l, l, l, l, l); }
    const before = int(req.query.before); if (before) { w.push('l.id<?'); a.push(before); }
    res.json(await q(`SELECT l.id,l.actor,COALESCE(l.actor_name, ad.name, ad.email, ad.phone, v.name) AS actor_name,l.action,l.entity,l.entity_id,l.entity_ref,l.detail,l.ip,l.created_at FROM audit_logs l
      LEFT JOIN admins ad ON l.actor = 'admin:' || ad.id LEFT JOIN vendors v ON l.actor = 'vendor:' || v.id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY l.id DESC LIMIT 200`, ...a));
  });
  require('./mfa-routes')(app, { auth, audit, db });   // the staff second factor
  require('./vendor-review-routes')(app, { auth, audit, db });   // staged vendor approval
};
