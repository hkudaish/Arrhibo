'use strict';
// HTTP surface of the Invitation Design + Approval module. Thin: identify the actor, call the service, translate errors.
const createService = require('./service');
const { THEMES, clean } = require('./content');

const AR = {
  TRANSITION_NOT_ALLOWED: 'هذا الإجراء غير متاح في الحالة الحالية', FORBIDDEN: 'غير مصرح لك بهذا الإجراء', VERSION_CONFLICT: 'تم تعديل التصميم من جهة أخرى، أعد التحميل ثم حاول مجدداً',
  NOT_EDITABLE: 'هذه النسخة لا يمكن تعديلها، أنشئ نسخة جديدة', NOT_FOUND: 'غير موجود', REASON_REQUIRED: 'اكتب السبب أو الملاحظات', NO_CHANGE: 'تم تنفيذ هذا الإجراء مسبقاً',
  INCOMPLETE: 'أكمل الحقول المطلوبة أولاً', REVISION_OPEN: 'توجد نسخة مفتوحة قيد العمل بالفعل', NOT_FINAL: 'لا يمكن إنشاء نسخة جديدة قبل انتهاء هذه النسخة', BAD_DECISION: 'قرار غير معروف',
  IDEMPOTENCY_CONFLICT: 'تم تنفيذ طلب مختلف بنفس المعرّف',
};
const GUARD = {
  'The design changed after it was shown — review the current version': 'تغيّر التصميم بعد عرضه عليك، راجع النسخة الحالية ثم اعتمدها',
  'Customer sign-in is required': 'يجب تسجيل الدخول لاعتماد التصميم',
};

module.exports = function mount(app, { db, core, auth, settings }) {
  const svc = createService({ db, core, settings });
  const { WorkflowError } = core;

  const customer = req => req.user ? { role: 'customer', id: req.user.id } : null;
  // staff act on designs only with a design permission ('admin' = may assign designers and revoke approvals)
  const staff = req => req.can('design.manage') ? { role: 'admin', id: req.admin.id } : req.can('design.queue') ? { role: 'designer', id: req.admin.id } : null;
  const actorOf = req => customer(req) || staff(req);
  // An admin viewing a customer's account ("login as") must never decide for them.
  const noImpersonation = req => { if (req.authSession && req.authSession.impersonating) throw new WorkflowError('FORBIDDEN', 'Approval cannot be given while viewing as the customer', 403); };
  const needActor = (req, res, next) => actorOf(req) ? next() : res.status(401).json({ error: 'سجّل الدخول أولاً' });

  const h = fn => async (req, res) => {
    try { res.json(await fn(req, res)); }
    catch (e) {
      if (!(e instanceof WorkflowError)) throw e;
      const msg = e.code === 'GUARD_FAILED' ? (GUARD[e.message] || e.message) : (AR[e.code] || e.message);
      res.status(e.status).json({ error: e.code === 'INCOMPLETE' ? `${msg}: ${e.message}` : msg, code: e.code, detail: e.detail });
    }
  };
  const vid = req => parseInt(req.params.vid, 10) || 0;
  const meta = req => ({ ip: String(req.ip || '').slice(0, 64), ua: req.headers['user-agent'], sessionRef: req.authSession ? req.authSession.token.slice(0, 12) : null });

  // ----- customer (and staff) -----
  app.get('/api/invitation-templates', h(req => svc.templates(false, ['private', 'event'].includes(req.query.occasion) ? req.query.occasion : '')));
  app.get('/api/events/:id/invitations', needActor, h(req => svc.forEvent(actorOf(req), parseInt(req.params.id, 10) || 0)));
  app.post('/api/events/:id/invitations', auth.needUser, h(req => svc.createInvitation(customer(req), parseInt(req.params.id, 10) || 0, parseInt(req.body.templateId, 10) || 0)));
  app.get('/api/invitation-versions/:vid', needActor, h(req => svc.detail(actorOf(req), vid(req))));
  app.put('/api/invitation-versions/:vid', needActor, h(req => svc.updateDraft(actorOf(req), vid(req), req.body.content, req.body.rev)));
  app.post('/api/invitation-versions/:vid/submit', needActor, h(req => svc.submit(actorOf(req), vid(req))));
  app.post('/api/invitation-versions/:vid/decision', auth.needUser, h(req => { noImpersonation(req); return svc.decide(customer(req), vid(req), req.body || {}, meta(req)); }));
  app.post('/api/invitation-versions/:vid/revision', needActor, h(req => svc.createRevision(actorOf(req), vid(req), String(req.body.note || '').slice(0, 500))));
  app.post('/api/invitation-versions/:vid/revoke', needActor, h(req => {
    // an admin (also while viewing as the customer) revokes as an admin, traceably; a customer revokes as themselves
    const a = !req.user || (req.authSession && req.authSession.impersonating) ? staff(req) : customer(req);
    return svc.revoke(a, vid(req), String(req.body.reason || '').slice(0, 500));
  }));
  app.get('/api/me/notifications', auth.needUser, h(req => svc.notifications(req.user.id)));
  app.post('/api/me/notifications/read', auth.needUser, h(async req => { await svc.readNotifications(req.user.id); return { ok: true }; }));

  // ----- staff: design queue and internal review -----
  app.get('/api/staff/design-queue', auth.needStaff, h(() => svc.queue()));
  app.get('/api/staff/designers', auth.needStaff, h(async () => (await db.q('SELECT a.id,COALESCE(a.name,a.phone,a.email) AS name,a.role,a.grants,a.denies,r.permissions FROM admins a JOIN roles r ON r.slug=a.role WHERE a.is_active=1 ORDER BY a.role DESC,a.id'))
    .filter(a => { const p = auth.permsOf(a); return p.has('design.queue') || p.has('design.manage'); }).map(a => ({ id: a.id, name: a.name, role: a.role }))));
  app.post('/api/invitation-versions/:vid/review', auth.needStaff, h(req => {
    const a = staff(req), c = String((req.body || {}).comment || '').slice(0, 1000), act = (req.body || {}).action;
    if (act === 'start') return svc.reviewStart(a, vid(req));
    if (act === 'changes') return svc.reviewChanges(a, vid(req), c);
    if (act === 'send') return svc.sendToCustomer(a, vid(req));
    throw new WorkflowError('BAD_ACTION', 'Unknown review action', 400);
  }));
  app.post('/api/invitation-versions/:vid/assign', auth.needStaff, h(req => svc.assign(staff(req), vid(req), parseInt(req.body.designerId, 10) || 0)));

  // ----- admin: templates -----
  const tplBody = b => ({ slug: String(b.slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40), name: String(b.name || '').trim().slice(0, 60), category: String(b.category || 'general').slice(0, 20), occasion: b.occasion === 'event' ? 'event' : 'private',
    theme: THEMES.includes(b.theme) ? b.theme : 'classic', defaults: JSON.stringify(clean(b.defaults || {})), is_active: b.is_active === false || b.is_active === 0 ? 0 : 1, sort_order: parseInt(b.sort_order, 10) || 0 });
  app.get('/api/admin/invitation-templates', auth.needAdmin, h(() => svc.templates(true)));
  app.post('/api/admin/invitation-templates', auth.needAdmin, h(async req => { const t = tplBody(req.body || {}); if (!t.slug || !t.name) throw new WorkflowError('BAD_TEMPLATE', 'الاسم والرمز مطلوبان', 400);
    try { return { id: await db.ins('INSERT INTO invitation_templates(slug,name,category,theme,occasion,defaults,is_active,sort_order) VALUES(?,?,?,?,?,?::jsonb,?,?)', t.slug, t.name, t.category, t.theme, t.occasion, t.defaults, t.is_active, t.sort_order) }; }
    catch (e) { if (e.code === '23505') throw new WorkflowError('DUPLICATE', 'الرمز مستخدم مسبقاً', 409); throw e; } }));
  app.put('/api/admin/invitation-templates/:id', auth.needAdmin, h(async req => { const t = tplBody(req.body || {});
    await db.run('UPDATE invitation_templates SET name=?,category=?,theme=?,occasion=?,defaults=?::jsonb,is_active=?,sort_order=? WHERE id=?', t.name, t.category, t.theme, t.occasion, t.defaults, t.is_active, t.sort_order, parseInt(req.params.id, 10) || 0); return { ok: true }; }));

  return svc;
};
