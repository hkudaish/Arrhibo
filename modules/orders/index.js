'use strict';
// Order lifecycle: HTTP surface for admins (operations), customers (tracking + decisions), suppliers (their items) and the cart, plus the
// bridge the existing order / booking / payment code calls, the event consumers and the worker hook.
const createService = require('./service');
const createMaintain = require('./maintain');
const createSettlements = require('./settlements');
const createRefunds = require('./refunds');
const createDisputes = require('./disputes');
const mountFinance = require('./finance');
const mountGovernance = require('./governance');
const mountPartners = require('./partners');

module.exports = function mount(app, { db, core, auth, wa, notify, normPhone, baseUrl, createProviders, termsVersion = () => '', secretbox, einvoiceSigner = null }) {
  const { WorkflowError, engine } = core, svc = createService({ db, core, wa, baseUrl }), S = svc.S, SYS = svc.SYS;
  const providers = createProviders({ wa });
  const mt = createMaintain({ db, svc, core, providers, wa, baseUrl });
  const AR = { TRANSITION_NOT_ALLOWED: 'هذا الانتقال غير مسموح من الحالة الحالية', FORBIDDEN: 'غير مسموح لك بهذا الإجراء', VERSION_CONFLICT: 'تغيّر الطلب للتو، أعد المحاولة', NO_CHANGE: 'الحالة كما هي', REASON_REQUIRED: 'اكتب السبب' };
  const h = fn => async (req, res) => {
    try { res.json(await fn(req, res)); }
    catch (e) { if (!(e instanceof WorkflowError)) throw e; res.status(e.status).json({ error: e.code === 'GUARD_FAILED' ? e.message : (AR[e.code] || e.message), code: e.code }); }
  };
  const id = (req, k = 'id') => parseInt(req.params[k], 10) || 0;
  const admin = req => ({ role: 'admin', id: req.admin.id }), cust = req => ({ role: 'customer', id: req.user.id });
  const noImp = req => { if (req.authSession && req.authSession.impersonating) throw new WorkflowError('FORBIDDEN', 'غير مسموح أثناء العرض كعميل', 403); };
  const T = fn => db.tx(fn);
  const lab = k => (S.ORDER[k] || {}).label || k, ilab = k => (S.ITEM[k] || {}).label || k;

  // ---------- data access scope: without 'cases.view_all' a staff account sees only the events and tasks assigned to it
  const mineSql = (a, me) => { const n = parseInt(me, 10) || 0; return `(${a}.coordinator_id=${n} OR ${a}.owner='admin:${n}' OR EXISTS (SELECT 1 FROM case_tasks st WHERE st.case_id=${a}.id AND st.status='open' AND st.owner='admin:${n}'))`; };
  const inScope = pick => async (req, res, next) => {
    if (req.can('cases.view_all')) return next();
    const caseId = await pick(req);
    if (caseId && await db.one(`SELECT 1 x FROM cases c WHERE c.id=? AND ${mineSql('c', req.admin.id)}`, caseId)) return next();
    res.status(404).json({ error: 'الطلب غير موجود' });
  };
  const byCase = inScope(req => id(req));
  const via = (table, key) => inScope(async req => ((await db.one(`SELECT case_id FROM ${table} WHERE id=?`, id(req, key))) || {}).case_id);
  const byItem = via('case_items', 'iid'), byTask = via('case_tasks', 'tid'), byPayment = via('case_payments', 'pid');
  const byBody = inScope(req => parseInt((req.body || {}).caseId, 10) || 0);
  const may = (req, perm) => { if (!req.can(perm)) throw new WorkflowError('FORBIDDEN', 'ليست لديك صلاحية هذا الإجراء', 403); };
  // tell whoever a task or an order is handed to ('admin:3' | 'provider:5')
  async function tellOwner(owner, type, text) {
    const [kind, n] = String(owner || '').split(':'), key = parseInt(n, 10);
    if (!notify || !key) return;
    if (kind === 'admin') await notify.admin(key, type, text, '/admin#ops');
    else if (kind === 'provider') { const p = await db.one('SELECT vendor_id FROM providers WHERE id=?', key); if (p && p.vendor_id) await notify.vendor(p.vendor_id, type, text, '/vendor'); }
  }

  // ---------- projections
  const brief = c => ({ id: c.id, ref: c.ref, kind: c.kind, source: c.source, stage: c.stage, stageLabel: lab(c.stage), status: c.status, progress: c.progress, nextAction: c.next_action, nextBy: c.next_action_by, nextDue: c.next_due,
    slaDue: c.sla_due_at, overdue: !!(c.status === 'open' && !c.on_hold && c.sla_due_at && new Date(c.sla_due_at) < new Date()), escalation: c.escalation_level, owner: c.owner, onHold: c.on_hold, holdReason: c.hold_reason, delayReason: c.delay_reason,
    coordinatorId: c.coordinator_id, coordinator: c.coordinator_name,
    total: c.total, requiredNow: c.required_now, paid: c.paid, refunded: c.refunded, customer: c.customer_name, phone: c.customer_phone, rating: c.rating, createdAt: c.created_at, lastActivity: c.last_activity, orderId: c.order_id, bookingId: c.booking_id, eventId: c.event_id,
    items: c.items, openTasks: c.open_tasks });
  const itemView = i => ({ id: i.id, kind: i.kind, title: i.title, stage: i.stage, stageLabel: ilab(i.stage), amount: i.amount, provider: i.provider_name || null, providerId: i.provider_id, owner: i.owner, scheduledFor: i.sched || null, rescheduled: i.rescheduled, slaDue: i.sla_due_at,
    overdue: !!(i.sla_due_at && new Date(i.sla_due_at) < new Date() && !['ACCEPTED', 'CANCELLED'].includes(i.stage)), escalation: i.escalation_level, delayReason: i.delay_reason, allowed: engine.allowedFrom('order_item', i.stage) });
  const itemsOf = (caseId) => db.q("SELECT i.*, to_char(i.scheduled_for,'YYYY-MM-DD') sched, p.name provider_name FROM case_items i LEFT JOIN providers p ON p.id=i.provider_id WHERE i.case_id=? ORDER BY i.id", caseId);

  async function caseDetail(c, { staff = false, finance = true } = {}) {
    const items = await itemsOf(c.id), m = await svc.money(db, c, items), fm = await svc.fees.forItems(db, items.map(i => i.id));
    const out = { ...brief(c), items: items.map((i, n) => ({ ...itemView(i), collectedBy: (fm[items[n].id] || {}).collector || 'platform' })), money: { ...m, paid: c.paid, refunded: c.refunded, total: c.total },
      payments: await db.q(`SELECT id,kind,amount,method,${staff ? 'ref,actor,note,' : ''}status,created_at FROM case_payments WHERE case_id=? ORDER BY id`, c.id),
      log: await db.q(`SELECT id,item_id,actor,kind,text,data,public,created_at FROM case_log WHERE case_id=? ${staff ? '' : 'AND public'} ORDER BY id DESC LIMIT 300`, c.id) };
    if (staff) {
      if (finance) out.items.forEach((i, n) => { i.fee = svc.fees.view(fm[items[n].id]); });
      if (!finance) out.payments = [];
      out.coordinator = c.coordinator_id ? ((await db.one('SELECT COALESCE(name,email,phone) n FROM admins WHERE id=?', c.coordinator_id)) || {}).n : null;
      out.tasks = await db.q("SELECT * FROM case_tasks WHERE case_id=? ORDER BY (status='open') DESC, due_at NULLS LAST, id DESC LIMIT 100", c.id);
      out.notifications = await db.q('SELECT id,audience,channel,kind,text,status,error,created_at FROM case_notifications WHERE case_id=? ORDER BY id DESC LIMIT 60', c.id);
      out.allowed = engine.allowedFrom('order', c.stage, 'admin').map(to => ({ to, label: lab(to) }));
      out.customerProfile = c.user_id ? await db.one('SELECT id,name,phone FROM users WHERE id=?', c.user_id) : null;
    }
    if (c.kind === 'invitation' && c.event_id) out.invitation = await svc.invitationSummary(db, c.event_id);
    return out;
  }

  // ======================================================================== admin / operations
  const A = auth.needAdmin;
  app.get('/api/admin/cases/stats', A, h(async req => {
    // every figure below counts only what this account may see
    const mine = req.can('cases.view_all') ? null : `SELECT sc.id FROM cases sc WHERE ${mineSql('sc', req.admin.id)}`;
    const scope = sql => mine ? sql.replace(/FROM (cases|case_payments|case_tasks) WHERE /g, (m, t) => `FROM ${t} WHERE ${t === 'cases' ? 'id' : 'case_id'} IN (${mine}) AND `) : sql;
    const byStage = await db.q(scope("SELECT stage, count(*)::int n FROM cases WHERE status='open' GROUP BY stage"));
    const one = async sql => (await db.one(scope(sql))).n;
    return { byStage: Object.fromEntries(byStage.map(r => [r.stage, r.n])), labels: Object.fromEntries(Object.entries(S.ORDER).map(([k, v]) => [k, v.label])),
      open: await one("SELECT count(*)::int n FROM cases WHERE status='open'"), overdue: await one("SELECT count(*)::int n FROM cases WHERE status='open' AND on_hold=false AND sla_due_at < now()"),
      escalated: await one("SELECT count(*)::int n FROM cases WHERE status='open' AND escalation_level>=2"), onHold: await one("SELECT count(*)::int n FROM cases WHERE status='open' AND on_hold"),
      awaitingPayment: await one("SELECT count(*)::int n FROM cases WHERE status='open' AND stage IN ('PAYMENT_PENDING','PAYMENT_FAILED')"),
      pendingTransfers: await one("SELECT count(*)::int n FROM case_payments WHERE status='pending'"),
      refundsDue: await one("SELECT count(*)::int n FROM cases WHERE stage='CANCELLED' AND paid-refunded>0.009"),
      unassigned: await one("SELECT count(*)::int n FROM cases WHERE status='open' AND (owner IS NULL OR owner='team:ops') AND stage IN ('INITIATED','REQUIREMENTS','FEASIBILITY','ORDER_CONFIRMED')"),
      openTasks: await one("SELECT count(*)::int n FROM case_tasks WHERE status='open'"), overdueTasks: await one("SELECT count(*)::int n FROM case_tasks WHERE status='open' AND due_at < now()"),
      completed30: await one("SELECT count(*)::int n FROM cases WHERE status='completed' AND closed_at > now() - interval '30 days'"),
      avgCycleHours: Math.round(await one("SELECT COALESCE(AVG(EXTRACT(EPOCH FROM (closed_at-created_at))/3600),0) n FROM cases WHERE status='completed' AND closed_at > now() - interval '90 days'")),
      avgRating: Math.round((await one('SELECT COALESCE(AVG(rating),0) n FROM cases WHERE rating IS NOT NULL')) * 10) / 10,
      tasksByOwner: await db.q(scope("SELECT owner, count(*)::int n, count(*) FILTER (WHERE due_at < now())::int late FROM case_tasks WHERE status='open' GROUP BY owner ORDER BY n DESC LIMIT 10")),
      can: { create: req.can('cases.create'), assign: req.can('cases.assign'), configure: req.can('cases.configure'), all: req.can('cases.view_all') } };
  }));
  app.get('/api/admin/cases', A, h(async req => {
    const q = req.query, w = [], a = [];
    const st = q.status === 'all' ? null : (q.status || 'open'); if (st) { w.push('c.status=?'); a.push(st); }
    for (const k of ['stage', 'kind', 'source']) if (q[k]) { w.push(`c.${k}=?`); a.push(String(q[k])); }
    if (q.owner) { w.push('c.owner=?'); a.push(String(q.owner)); }
    if (q.overdue === '1') w.push("c.status='open' AND c.on_hold=false AND c.sla_due_at < now()");
    if (q.escalated === '1') w.push('c.escalation_level>=2');
    if (!req.can('cases.view_all')) w.push(mineSql('c', req.admin.id));
    if (q.coordinator === 'none') w.push('c.coordinator_id IS NULL'); else if (parseInt(q.coordinator, 10)) { w.push('c.coordinator_id=?'); a.push(parseInt(q.coordinator, 10)); }
    if (q.q) { const l = `%${String(q.q).slice(0, 60)}%`; w.push('(c.ref ILIKE ? OR c.customer_name ILIKE ? OR c.customer_phone LIKE ? OR CAST(c.id AS TEXT)=?)'); a.push(l, l, l, String(q.q)); }
    const rows = await db.q(`SELECT c.*, (SELECT count(*) FROM case_items i WHERE i.case_id=c.id)::int items, (SELECT count(*) FROM case_tasks t WHERE t.case_id=c.id AND t.status='open')::int open_tasks, (SELECT COALESCE(name,email,phone) FROM admins WHERE id=c.coordinator_id) coordinator_name FROM cases c ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
      ORDER BY (c.status='open' AND c.on_hold=false AND c.sla_due_at < now()) DESC, c.escalation_level DESC, c.last_activity DESC LIMIT 200`, ...a);
    return rows.map(brief);
  }));
  app.get('/api/admin/cases/rules', A, h(async () => ({ rules: await svc.rulesIn(db), defaults: S.RULES, texts: S.TEXT })));
  app.put('/api/admin/cases/rules', A, h(async req => {
    const r = req.body && req.body.rules; if (!r || typeof r !== 'object') throw new WorkflowError('BAD_RULES', 'قواعد غير صالحة', 400);
    const clean = {}; for (const [k, v] of Object.entries(r)) { if (!S.RULES[k]) continue; clean[k] = {}; for (const [aud, ch] of Object.entries(v || {})) if (['customer', 'admin', 'supplier'].includes(aud)) clean[k][aud] = (Array.isArray(ch) ? ch : []).filter(x => ['inapp', 'whatsapp', 'sms', 'email'].includes(x)); }
    await db.upsert('gateway_config', 'orders.rules', JSON.stringify(clean)); return { ok: true };
  }));
  // ---------- commissions and who collects the customer's money (system administrator). Rules are never edited, only added or revoked.
  const fx = svc.fees;
  app.get('/api/admin/fees', A, h(async () => ({ config: await fx.config(db), rules: await fx.rules(db), labels: fx.SOURCE_LABEL })));
  app.get('/api/admin/fees/preview', A, h(req => fx.preview(db, req.query)));
  app.post('/api/admin/fees/rules', A, h(req => T(tx => fx.addRule(tx, req.body, svc.tg(admin(req))))));
  app.post('/api/admin/fees/rules/:rid/revoke', A, h(req => T(tx => fx.revoke(tx, id(req, 'rid'), svc.tg(admin(req))))));
  app.put('/api/admin/fees/config', A, h(req => T(tx => fx.setConfig(tx, req.body || {}))));
  // ---------- vendor settlements: created by one person, approved and paid by another
  const rf = createRefunds({ fail: (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); }, recordPayment: svc.recordPayment, log: svc.log });
  const dp = createDisputes({ fail: (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); }, log: svc.log, refunds: rf });
  // opening a dispute on an order in fulfilment moves it to DISPUTED (the vendor's payout waits); a customer's dispute must be allowed at this stage
  const enterDisputed = async (tx, c, actor, text, strict) => {
    if (c.stage === 'DISPUTED') return;
    if (engine.allowedFrom('order', c.stage, actor.role).includes('DISPUTED')) await svc.moveCase(tx, c.id, 'DISPUTED', actor, { reason: text });
    else if (strict) throw new WorkflowError('TRANSITION_NOT_ALLOWED', 'لا يمكن فتح نزاع في هذه المرحلة. تواصل مع فريق الدعم.', 409);
  };
  // the last open dispute is closed: back to fulfilment, or to satisfaction when every item is done (a guard that refuses leaves it to the team)
  const leaveDisputed = async (tx, caseId, actor) => {
    const c = await tx.one('SELECT stage FROM cases WHERE id=?', caseId); if (!c || c.stage !== 'DISPUTED') return;
    for (const to of ['SATISFACTION', 'IN_FULFILMENT']) { try { await svc.moveCase(tx, caseId, to, actor, { reason: 'انتهى النزاع' }); return; } catch (e) { if (!(e instanceof WorkflowError)) throw e; } }
  };
  const st = createSettlements({ fail: (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); } }), me = req => svc.tg(admin(req));
  app.get('/api/admin/settlements', A, h(async req => ({ due: await st.due(db), settlements: await st.list(db, { status: req.query.status }) })));
  app.get('/api/admin/settlements/:sid', A, h(req => st.detail(db, id(req, 'sid'))));
  app.post('/api/admin/settlements', A, h(req => T(tx => st.open(tx, req.body || {}, me(req)))));
  app.post('/api/admin/settlements/:sid/approve', A, h(req => T(tx => st.approve(tx, id(req, 'sid'), me(req)))));
  app.post('/api/admin/settlements/:sid/pay', A, h(req => T(tx => st.pay(tx, id(req, 'sid'), req.body || {}, me(req)))));
  app.post('/api/admin/settlements/:sid/cancel', A, h(req => T(tx => st.cancel(tx, id(req, 'sid'), req.body || {}, me(req)))));
  // ---------- refunds (a path: requested -> approved by another person -> executed) and the policy behind it
  app.get('/api/admin/fees/refund-policy', A, h(() => rf.config(db)));
  app.put('/api/admin/fees/refund-policy', A, h(req => T(tx => rf.setConfig(tx, req.body))));
  app.get('/api/admin/refunds', A, h(async req => ({ refunds: await rf.list(db, { status: req.query.status }), policy: await rf.config(db), kinds: rf.KINDS, responsibilities: rf.RESPONSIBILITY })));
  app.get('/api/admin/refunds/quote', A, h(async req => rf.quoteView(await rf.quote(db, { itemId: parseInt(req.query.itemId, 10) || null, caseId: parseInt(req.query.caseId, 10) || null, kind: req.query.kind, responsibility: req.query.responsibility, amount: req.query.amount }))));
  app.post('/api/admin/refunds', A, h(req => T(tx => rf.open(tx, req.body, me(req)))));
  app.post('/api/admin/refunds/:rid/approve', A, h(req => T(tx => rf.approve(tx, id(req, 'rid'), me(req)))));
  app.post('/api/admin/refunds/:rid/execute', A, h(req => T(tx => rf.execute(tx, id(req, 'rid'), req.body || {}, me(req)))));
  app.post('/api/admin/refunds/:rid/reject', A, h(req => T(tx => rf.reject(tx, id(req, 'rid'), req.body || {}, me(req)))));
  app.post('/api/admin/refunds/:rid/cancel', A, h(req => T(tx => rf.cancel(tx, id(req, 'rid'), req.body || {}, me(req)))));
  // ---------- disputes centre
  app.get('/api/admin/disputes', A, h(async req => ({ disputes: await dp.list(db, { status: req.query.status }), summary: await dp.summary(db), categories: dp.CATEGORY, outcomes: dp.OUTCOME, hours: dp.HOURS })));
  app.get('/api/admin/disputes/:did', A, h(req => dp.detail(db, id(req, 'did'), 'staff')));
  app.get('/api/admin/disputes/:did/pack', A, h(req => dp.pack(db, id(req, 'did'))));
  app.post('/api/admin/disputes', A, h(req => T(tx => { const b = req.body || {}; return dp.open(tx, b, me(req), 'staff', (c, text) => enterDisputed(tx, c, admin(req), text, false)); })));
  app.post('/api/admin/disputes/:did/message', A, h(req => T(tx => dp.say(tx, id(req, 'did'), me(req), 'staff', req.body || {}))));
  app.post('/api/admin/disputes/:did/ask-vendor', A, h(req => T(tx => dp.askVendor(tx, id(req, 'did'), req.body || {}, me(req)))));
  app.post('/api/admin/disputes/:did/review', A, h(req => T(tx => dp.review(tx, id(req, 'did'), me(req)))));
  app.post('/api/admin/disputes/:did/resolve', A, h(req => T(tx => dp.resolve(tx, id(req, 'did'), req.body || {}, me(req), caseId => leaveDisputed(tx, caseId, admin(req))))));
  app.get('/api/admin/cases/:id', A, byCase, h(async req => { const c = await db.one('SELECT * FROM cases WHERE id=?', id(req)); if (!c) throw new WorkflowError('NOT_FOUND', 'الطلب غير موجود', 404);
    const d = await caseDetail(c, { staff: true, finance: req.can('cases.finance') }), can = { update: req.can('cases.update'), cancel: req.can('cases.cancel'), finance: req.can('cases.finance'), assign: req.can('cases.assign') };
    d.can = can; d.allowed = can.update ? d.allowed.filter(a => (a.to !== 'CANCELLED' || can.cancel) && (a.to !== 'REFUNDED' || can.finance)) : []; return d; }));
  app.post('/api/admin/cases', A, h(async req => {
    const b = req.body || {}, phone = normPhone(b.phone || ''), name = String(b.name || '').trim().slice(0, 80);
    if (!name || phone.length < 11) throw new WorkflowError('BAD_CUSTOMER', 'اكتب اسم العميل ورقم جوال صحيح', 400);
    const u = await db.one('SELECT id FROM users WHERE phone=?', phone), idem = String(req.get('idempotency-key') || b.key || '').slice(0, 80);
    return T(async tx => {
      const r = await svc.open(tx, { kind: ['invitation', 'service', 'package', 'inquiry'].includes(b.kind) ? b.kind : 'inquiry', source: ['whatsapp', 'portal', 'admin'].includes(b.source) ? b.source : 'admin', userId: u && u.id, name, phone, idemKey: idem ? 'adm:' + idem : null, actor: admin(req), meta: { note: String(b.note || '').slice(0, 300) } });
      if (b.note) await svc.note(tx, r.id, b.note, admin(req));
      return r;
    });
  }));
  app.post('/api/admin/cases/:id/move', A, byCase, h(async req => {
    const b = req.body || {}, to = String(b.to || ''), override = b.override === true;
    if (override || to === 'REFUNDED') may(req, 'cases.finance'); if (to === 'CANCELLED') may(req, 'cases.cancel');
    if ((override || to === 'CUSTOMER_CONFIRMED') && !String(b.reason || '').trim()) throw new WorkflowError('REASON_REQUIRED', 'اكتب سبب هذا الإجراء (مثل: أكّد العميل عبر واتساب)', 400);
    return T(async tx => {
      const r = await svc.moveCase(tx, id(req), to, admin(req), { reason: b.reason, override });
      if (to === 'CUSTOMER_CONFIRMED') { const c = await tx.one('SELECT required_now FROM cases WHERE id=?', id(req)); await svc.moveCase(tx, id(req), c.required_now > 0.009 ? 'PAYMENT_PENDING' : 'ORDER_CONFIRMED', SYS, {}); }
      return r;
    });
  }));
  app.post('/api/admin/cases/:id/cancel', A, byCase, h(req => T(tx => svc.cancel(tx, id(req), admin(req), (req.body || {}).reason))));
  app.post('/api/admin/cases/:id/hold', A, byCase, h(req => T(tx => svc.hold(tx, id(req), !!(req.body || {}).on, (req.body || {}).reason, admin(req)))));
  app.post('/api/admin/cases/:id/assign', A, byCase, h(async req => {
    const o = String((req.body || {}).owner || '').slice(0, 40); if (o && !/^(team:[\w-]+|admin:\d+|provider:\d+)$/.test(o)) throw new WorkflowError('BAD_OWNER', 'مسؤول غير صالح', 400);
    const ref = await T(async tx => { await tx.run('UPDATE cases SET owner=? WHERE id=?', o || null, id(req)); await svc.log(tx, id(req), admin(req), 'system', `أُسند الطلب إلى ${o || 'لا أحد'}`, { owner: o }); return ((await tx.one('SELECT ref FROM cases WHERE id=?', id(req))) || {}).ref; });
    await tellOwner(o, 'case.owner', `أُسند إليك الطلب ${ref}.`); return { ok: true };
  }));
  app.post('/api/admin/cases/:id/note', A, byCase, h(req => T(tx => svc.note(tx, id(req), (req.body || {}).text, admin(req), { pub: !!(req.body || {}).public, kind: (req.body || {}).kind === 'message' ? 'message' : 'note' }))));
  app.post('/api/admin/cases/:id/items', A, byCase, h(req => T(async tx => {
    const b = req.body || {}, c = await tx.one('SELECT * FROM cases WHERE id=? FOR UPDATE', id(req));
    if (!c || ['CLOSED', 'CANCELLED', 'REFUNDED'].includes(c.stage)) throw new WorkflowError('CLOSED', 'لا يمكن إضافة بنود لطلب مغلق', 409);
    if (!String(b.title || '').trim() || !(Number(b.amount) >= 0)) throw new WorkflowError('BAD_ITEM', 'اكتب وصف البند وسعره', 400);
    const itemId = await svc.addItem(tx, c.id, { kind: 'service', title: b.title, amount: b.amount, deposit_pct: b.deposit_pct, provider_id: parseInt(b.provider_id, 10) || null, scheduled_for: /^\d{4}-\d{2}-\d{2}$/.test(b.scheduled_for || '') ? b.scheduled_for : null });
    await svc.log(tx, c.id, admin(req), 'item', `أُضيف بند: ${b.title} (${b.amount} ر.س)`, {}, { itemId, pub: true });
    if (OPEN_FUL.includes(c.stage)) await svc.moveItem(tx, itemId, 'ASSIGNED', SYS, { note: 'إضافة بند بعد تأكيد الطلب' });
    await svc.refresh(tx, c.id); return { itemId };
  })));
  const OPEN_FUL = ['ORDER_CONFIRMED', 'IN_FULFILMENT'];
  app.post('/api/admin/cases/:id/payment', A, byCase, h(req => T(async tx => {
    const b = req.body || {}, kind = ['deposit', 'payment', 'refund'].includes(b.kind) ? b.kind : 'payment', status = ['confirmed', 'pending', 'failed'].includes(b.status) ? b.status : 'confirmed';
    const idem = String(req.get('idempotency-key') || b.key || '').slice(0, 80);
    return svc.recordPayment(tx, { caseId: id(req), kind, amount: b.amount, method: String(b.method || 'manual').slice(0, 20), ref: String(b.ref || '').slice(0, 80), status, idemKey: idem ? `adm:${id(req)}:${idem}` : null, actor: admin(req), note: String(b.note || '').slice(0, 200) });
  })));
  app.post('/api/admin/case-payments/:pid/resolve', A, byPayment, h(req => T(tx => svc.resolvePayment(tx, id(req, 'pid'), !!(req.body || {}).ok, admin(req)))));
  app.post('/api/admin/case-items/:iid/move', A, byItem, h(req => (String((req.body || {}).to || '') === 'CANCELLED' && may(req, 'cases.cancel'), T)(tx => svc.moveItem(tx, id(req, 'iid'), String((req.body || {}).to || ''), admin(req), { reason: (req.body || {}).reason, note: (req.body || {}).note, schedule: (req.body || {}).schedule }))));
  app.post('/api/admin/case-items/:iid/reschedule', A, byItem, h(req => T(tx => svc.reschedule(tx, id(req, 'iid'), (req.body || {}).date, (req.body || {}).reason, admin(req)))));
  app.post('/api/admin/case-items/:iid/reassign', A, byItem, h(req => T(tx => svc.reassign(tx, id(req, 'iid'), parseInt((req.body || {}).providerId, 10) || 0, admin(req)))));
  app.post('/api/admin/case-tasks/:tid/done', A, byTask, h(req => T(async tx => {
    const t = await tx.one('SELECT * FROM case_tasks WHERE id=?', id(req, 'tid')); if (!t) throw new WorkflowError('NOT_FOUND', 'المهمة غير موجودة', 404);
    await tx.run("UPDATE case_tasks SET status='done', done_at=now(), done_by=? WHERE id=?", svc.tg(admin(req)), t.id); await svc.log(tx, t.case_id, admin(req), 'task', `أُنجزت المهمة: ${t.title}`, {}); return { ok: true };
  })));
  app.post('/api/admin/case-tasks', A, byBody, h(async req => {
    const b = req.body || {}, owner = /^(team:[\w-]+|admin:\d+|provider:\d+|customer)$/.test(b.owner || '') ? b.owner : 'team:ops';
    // handing a task to another person widens what they can see, so it needs the assign permission
    if (/^(admin|provider):/.test(owner) && owner !== `admin:${req.admin.id}`) may(req, 'cases.assign');
    const r = await T(async tx => {
      const c = await tx.one('SELECT * FROM cases WHERE id=?', parseInt(b.caseId, 10) || 0); if (!c) throw new WorkflowError('NOT_FOUND', 'الطلب غير موجود', 404);
      const hrs = Number(b.dueHours); const t = await svc.task(tx, c, { title: String(b.title || '').trim().slice(0, 160), owner, due: hrs > 0 ? svc.hoursFromNow(hrs) : null, by: svc.tg(admin(req)) });
      if (!t) throw new WorkflowError('BAD_TASK', 'اكتب عنوان المهمة', 400); await svc.log(tx, c.id, admin(req), 'task', `مهمة جديدة: ${b.title}`, {}); return { id: t, ref: c.ref };
    });
    if (owner !== `admin:${req.admin.id}`) await tellOwner(owner, 'task.assigned', `مهمة جديدة مسندة إليك في الطلب ${r.ref}: ${String(b.title).trim().slice(0, 160)}`);
    return { id: r.id };
  }));

  // ======================================================================== customer
  const mine = async req => { const c = await db.one('SELECT * FROM cases WHERE id=?', id(req)); if (!c || c.user_id !== req.user.id) throw new WorkflowError('NOT_FOUND', 'الطلب غير موجود', 404); return c; };
  const custView = async c => { const d = await caseDetail(c), m = d.money; d.changes = c.user_id ? (await gov.changes.list(db, { caseId: c.id, userId: c.user_id })).map(x => ({ id: x.id, kind: x.kindLabel, description: x.description, status: x.status, statusLabel: x.statusLabel, amount: x.amount, quoteNote: x.quoteNote, live: x.live })) : []; d.canChange = c.status === 'open' && ['ORDER_CONFIRMED', 'IN_FULFILMENT'].includes(c.stage); d.invoices = c.user_id ? (await fin.invoices.list(db, { caseId: c.id, userId: c.user_id })).map(x => ({ id: x.id, number: x.number, kind: x.kindLabel, total: x.total })) : []; d.disputes = (await dp.list(db, { caseId: c.id })).map(x => ({ id: x.id, category: x.categoryLabel, status: x.statusLabel, open: !['resolved', 'rejected'].includes(x.status), outcome: x.outcomeLabel, outcomeNote: x.outcomeNote, createdAt: x.createdAt }));
    return { ...d, owner: undefined, coordinatorId: undefined, coordinator: undefined, openTasks: undefined, escalation: undefined, delayReason: undefined, money: { total: m.effective, paid: c.paid, refunded: c.refunded, balanceDue: m.balanceDue, refundDue: m.refundDue },
      can: { confirm: c.stage === 'QUOTED', cancel: ['INITIATED', 'REQUIREMENTS', 'FEASIBILITY', 'QUOTED', 'CUSTOMER_CONFIRMED', 'PAYMENT_PENDING', 'PAYMENT_FAILED', 'ORDER_CONFIRMED'].includes(c.stage), rate: c.stage === 'SATISFACTION' && c.rating == null, dispute: ['IN_FULFILMENT', 'SATISFACTION'].includes(c.stage), pay: ['PAYMENT_PENDING', 'PAYMENT_FAILED'].includes(c.stage) && !!c.order_id } }; };
  app.get('/api/my/cases', auth.needUser, h(async req => (await db.q(`SELECT c.*, (SELECT count(*) FROM case_items i WHERE i.case_id=c.id)::int items FROM cases c WHERE c.user_id=? AND NOT (c.kind='inquiry' AND c.stage='INITIATED') ORDER BY c.id DESC LIMIT 100`, req.user.id)).map(c => { const b = brief(c); return { id: b.id, ref: b.ref, kind: b.kind, stage: b.stage, stageLabel: b.stageLabel, status: b.status, progress: b.progress, nextAction: b.nextBy === 'customer' ? b.nextAction : null, waiting: b.nextBy === 'customer', total: b.total, paid: b.paid, createdAt: b.createdAt, items: b.items }; })));
  app.get('/api/my/cases/:id', auth.needUser, h(async req => custView(await mine(req))));
  app.post('/api/my/cases/:id/confirm', auth.needUser, h(req => { noImp(req); return T(async tx => { await mine(req); await svc.moveCase(tx, id(req), 'CUSTOMER_CONFIRMED', cust(req), {}); await fin.acceptOnConfirm(tx, id(req), svc.tg(cust(req))); const c = await tx.one('SELECT required_now FROM cases WHERE id=?', id(req)); await svc.moveCase(tx, id(req), c.required_now > 0.009 ? 'PAYMENT_PENDING' : 'ORDER_CONFIRMED', SYS, {}); return { ok: true }; }); }));
  app.post('/api/my/cases/:id/cancel', auth.needUser, h(req => { noImp(req); return T(async tx => { await mine(req); await svc.cancel(tx, id(req), cust(req), (req.body || {}).reason); return { ok: true }; }); }));
  app.post('/api/my/cases/:id/rate', auth.needUser, h(req => { noImp(req); return T(async tx => { await mine(req); await svc.rate(tx, id(req), (req.body || {}).rating, (req.body || {}).note); return { ok: true }; }); }));
  app.post('/api/my/cases/:id/dispute', auth.needUser, h(req => { noImp(req); return T(async tx => { await mine(req); const b = req.body || {};
    return dp.open(tx, { caseId: id(req), itemId: b.itemId, category: b.category, description: b.description || b.reason, url: b.url }, svc.tg(cust(req)), 'customer', (c, text) => enterDisputed(tx, c, cust(req), text, true)); }); }));
  app.get('/api/my/disputes', auth.needUser, h(req => dp.list(db, { userId: req.user.id })));
  app.get('/api/my/disputes/:did', auth.needUser, h(req => dp.detail(db, id(req, 'did'), 'customer', { userId: req.user.id })));
  app.post('/api/my/disputes/:did/message', auth.needUser, h(req => { noImp(req); return T(async tx => { const d = await tx.one('SELECT c.user_id FROM disputes d JOIN cases c ON c.id=d.case_id WHERE d.id=?', id(req, 'did'));
    return dp.say(tx, id(req, 'did'), svc.tg(cust(req)), 'customer', req.body || {}, { caseOk: !!d && d.user_id === req.user.id }); }); }));
  app.post('/api/my/cases/:id/items/:iid/accept', auth.needUser, h(req => { noImp(req); return T(async tx => {
    await mine(req); const it = await tx.one('SELECT * FROM case_items WHERE id=? AND case_id=?', id(req, 'iid'), id(req)); if (!it) throw new WorkflowError('NOT_FOUND', 'البند غير موجود', 404);
    if (!['DELIVERED', 'QA_PASSED'].includes(it.stage)) throw new WorkflowError('NOT_YET', 'لم يُسلَّم هذا البند بعد', 409);
    if (it.stage === 'DELIVERED') await svc.moveItem(tx, it.id, 'QA_PASSED', SYS, { note: 'اجتاز فحص الجودة عند قبول العميل' });
    await svc.moveItem(tx, it.id, 'ACCEPTED', cust(req), { note: 'قبِل العميل الخدمة' }); return { ok: true };
  }); }));
  app.post('/api/my/cases/:id/items/:iid/revision', auth.needUser, h(req => { noImp(req); return T(async tx => { await mine(req); await svc.moveItem(tx, id(req, 'iid'), 'REVISION', cust(req), { reason: (req.body || {}).reason }); return { ok: true }; }); }));
  app.post('/api/my/cases/:id/message', auth.needUser, h(async req => { noImp(req); const c = await T(async tx => { await mine(req); await svc.note(tx, id(req), (req.body || {}).text, cust(req), { pub: true, kind: 'message' }); const row = await tx.one('SELECT * FROM cases WHERE id=?', id(req)); await svc.notify(tx, row, 'message_in'); return row; });
    if (c.coordinator_id) await tellOwner(`admin:${c.coordinator_id}`, 'case.message', `رسالة جديدة من العميل في المناسبة ${c.ref}.`); return { ok: true }; }));
  // tracking without an account (a service booked by name + phone): reference number + the phone it was booked with
  app.post('/api/track', h(async req => {
    const ref = String((req.body || {}).ref || '').trim().toUpperCase().slice(0, 30), phone = normPhone((req.body || {}).phone || '');
    const c = ref && phone.length >= 11 ? await db.one('SELECT * FROM cases WHERE ref=?', ref) : null;
    if (!c || String(c.customer_phone || '').replace(/\D/g, '') !== phone.replace(/\D/g, '')) throw new WorkflowError('NOT_FOUND', 'لا يوجد طلب بهذه البيانات', 404);
    const d = await custView(c); return { ...d, can: undefined, payments: undefined };
  }));

  // ======================================================================== suppliers
  const provOf = async req => { const p = await db.one('SELECT id,name FROM providers WHERE vendor_id=?', req.vendorId); if (!p) throw new WorkflowError('NO_PROVIDER', 'لا يوجد نشاط مرتبط بحسابك', 403); return p; };
  app.get('/api/vendor/settlements', auth.needVendor, h(async req => st.statement(db, (await provOf(req)).id)));
  app.get('/api/vendor/settlements/:sid', auth.needVendor, h(async req => st.detail(db, id(req, 'sid'), (await provOf(req)).id)));
  app.get('/api/vendor/disputes', auth.needVendor, h(async req => dp.list(db, { providerId: (await provOf(req)).id, status: req.query.status })));
  app.get('/api/vendor/disputes/:did', auth.needVendor, h(async req => dp.detail(db, id(req, 'did'), 'vendor', { providerId: (await provOf(req)).id })));
  app.post('/api/vendor/disputes/:did/respond', auth.needVendor, h(req => T(async tx => dp.say(tx, id(req, 'did'), 'vendor:' + req.vendorId, 'vendor', req.body || {}, { providerId: (await provOf(req)).id }))));
  app.get('/api/vendor/cases', auth.needVendor, h(async req => {
    const p = await provOf(req);
    const rows = await db.q(`SELECT i.*, to_char(i.scheduled_for,'YYYY-MM-DD') sched, c.ref, c.stage case_stage, c.customer_name, c.customer_phone, c.status case_status FROM case_items i JOIN cases c ON c.id=i.case_id WHERE i.provider_id=? AND c.status='open' AND c.stage IN ('ORDER_CONFIRMED','IN_FULFILMENT','DISPUTED','SATISFACTION') ORDER BY (i.sla_due_at < now()) DESC, i.sla_due_at NULLS LAST, i.id DESC LIMIT 200`, p.id);
    const fm = await svc.fees.forItems(db, rows.map(i => i.id));
    return rows.map(i => ({ ...itemView(i), fee: svc.fees.view(fm[i.id]), ref: i.ref, customer: i.customer_name, phone: i.customer_phone, allowed: engine.allowedFrom('order_item', i.stage, 'supplier'), nextAction: (S.ITEM[i.stage] || {}).next }));
  }));
  app.post('/api/vendor/case-items/:iid/move', auth.needVendor, h(async req => { const p = await provOf(req), b = req.body || {};
    if (!['ACKNOWLEDGED', 'IN_PRODUCTION', 'IN_REVIEW', 'DELIVERED', 'PARTIALLY_DELIVERED', 'SUPPLIER_UNAVAILABLE'].includes(b.to)) throw new WorkflowError('BAD_STAGE', 'حالة غير مسموحة للمورّد', 400);
    return T(tx => svc.moveItem(tx, id(req, 'iid'), b.to, { role: 'supplier', id: req.vendorId, providerId: p.id }, { reason: b.reason, note: b.note, schedule: /^\d{4}-\d{2}-\d{2}$/.test(b.schedule || '') ? b.schedule : undefined })); }));

  // ======================================================================== cart
  app.put('/api/cart-sync', h(async req => svc.saveCart({ ...(req.body || {}), user: req.user })));
  app.get('/api/cart-sync', h(async req => svc.loadCart(req.query.token, req.user)));

  // ======================================================================== bridge: existing order / booking / payment code -> lifecycle (never breaks the caller)
  const safe = label => async fn => { try { return await fn(); } catch (e) { console.error(`[orders:${label}]`, e.message); return null; } };
  async function orderRow(h2, orderId) { return h2.one('SELECT o.*, e.title, u.name uname, u.phone uphone FROM orders o JOIN events e ON e.id=o.event_id JOIN users u ON u.id=o.user_id WHERE o.id=?', orderId); }
  async function ensureOrderCase(h2, orderId) {
    const o = await orderRow(h2, orderId); if (!o) return null;
    await svc.openInvitation(h2, { orderId: o.id, eventId: o.event_id, userId: o.user_id, name: o.uname, phone: o.uphone, plan: o.plan, invites: o.invites, total: o.amount, title: o.title });
    return { o, c: await h2.one('SELECT * FROM cases WHERE order_id=? ORDER BY id LIMIT 1', orderId) };
  }
  const bridge = {
    orderCreated: orderId => safe('orderCreated')(() => T(tx => ensureOrderCase(tx, orderId))),
    orderPaid: orderId => safe('orderPaid')(() => T(async tx => {
      const r = await ensureOrderCase(tx, orderId); if (!r || !r.c) return;
      const pend = await tx.one("SELECT id FROM case_payments WHERE case_id=? AND status='pending' AND kind IN ('payment','deposit') ORDER BY id LIMIT 1", r.c.id);
      if (pend) await svc.resolvePayment(tx, pend.id, true, SYS);
      else if (r.o.amount > 0) await svc.recordPayment(tx, { caseId: r.c.id, kind: 'payment', amount: r.o.amount, method: r.o.payment_method || 'card', ref: 'order-' + orderId, idemKey: `order:${orderId}:paid` });
      else await svc.afterMoney(tx, r.c.id);
    })),
    bankReported: (orderId, sender, ref) => safe('bank')(() => T(async tx => {
      const r = await ensureOrderCase(tx, orderId); if (!r || !r.c) return;
      await svc.recordPayment(tx, { caseId: r.c.id, kind: 'payment', amount: r.o.amount, method: 'bank', ref: `${sender} / ${ref}`, status: 'pending', idemKey: `order:${orderId}:bank:${ref}` });
    })),
    paymentFailed: (orderId, why) => safe('payFailed')(() => T(async tx => {
      const r = await ensureOrderCase(tx, orderId); if (!r || !r.c || r.o.amount <= 0) return;
      await svc.recordPayment(tx, { caseId: r.c.id, kind: 'payment', amount: r.o.amount, method: r.o.payment_method || 'card', ref: why || 'failed', status: 'failed', idemKey: `order:${orderId}:fail:${Math.floor(Date.now() / 60000)}` });
    })),
    paymentRetry: orderId => safe('payRetry')(() => T(async tx => { const c = await tx.one('SELECT * FROM cases WHERE order_id=?', orderId); if (c && c.stage === 'PAYMENT_FAILED') await svc.moveCase(tx, c.id, 'PAYMENT_PENDING', SYS, { reason: 'أعاد العميل محاولة الدفع' }); })),
    orderCancelled: (orderId, why) => safe('orderCancel')(() => T(async tx => { const c = await tx.one('SELECT * FROM cases WHERE order_id=? AND status=?', orderId, 'open'); if (c) await svc.cancel(tx, c.id, SYS, why || 'أُلغي الطلب من الإدارة'); })),
    bookingCreated: spec => safe('booking')(() => T(tx => svc.openBooking(tx, spec))),
    // admin edits a booking's status on the old screen: route it through the lifecycle so the two never disagree
    bookingStatus: async (bookingId, status, actor) => {
      const c = await db.one('SELECT * FROM cases WHERE booking_id=?', bookingId); if (!c) return { handled: false };
      await T(async tx => {
        if (status === 'confirmed') { if (['CUSTOMER_CONFIRMED', 'PAYMENT_PENDING', 'PAYMENT_FAILED'].includes(c.stage)) await svc.moveCase(tx, c.id, 'ORDER_CONFIRMED', actor, { reason: 'اعتماد من الإدارة', override: true }); }
        else if (status === 'cancelled') await svc.cancel(tx, c.id, actor, 'إلغاء من الإدارة');
        else if (status === 'completed') { await svc.tryClose(tx, c.id, { force: true }); const f = await tx.one('SELECT stage FROM cases WHERE id=?', c.id); if (f.stage !== 'CLOSED') throw new WorkflowError('NOT_READY', 'لا يمكن إغلاق الحجز قبل قبول جميع البنود واكتمال التسوية المالية', 409); }
      });
      return { handled: true };
    },
  };

  // ---------- event consumers: design approval + distribution move the invitation items (idempotent: they re-read the truth)
  core.events.subscribe('orders:invitation', ['InvitationCreated', 'DesignSubmittedForReview', 'InternalReviewCompleted', 'CustomerApprovalRequested', 'CustomerApproved', 'CustomerChangesRequested', 'CustomerRejected', 'CustomerApprovalRevoked', 'DistributionAuthorized', 'DistributionAuthorizationRevoked'],
    async (ev, h2) => { const eid = await svc.eventIdOf(h2, ev); if (eid) await svc.syncInvitation(h2, eid); });

  // ---------- backfill: any order or booking without a case gets one (covers legacy rows and any failed bridge call: nothing is left untracked)
  async function backfill() {
    let n = 0;
    for (const o of await db.q("SELECT o.id, o.status FROM orders o LEFT JOIN cases c ON c.order_id=o.id WHERE c.id IS NULL ORDER BY o.id LIMIT 30")) {
      await safe('backfill-order')(() => T(async tx => { const r = await ensureOrderCase(tx, o.id); if (!r) return; if (['paid'].includes(o.status) && r.o.amount > 0) await svc.recordPayment(tx, { caseId: r.c.id, kind: 'payment', amount: r.o.amount, method: r.o.payment_method || 'card', ref: 'order-' + o.id, idemKey: `order:${o.id}:paid` }); n++; }));
    }
    for (const b of await db.q("SELECT b.* FROM bookings b LEFT JOIN cases c ON c.booking_id=b.id WHERE c.id IS NULL AND b.status IN ('requested','confirmed') ORDER BY b.id LIMIT 30")) {
      await safe('backfill-booking')(() => T(async tx => {
        const its = await tx.q('SELECT bi.*, s.name_ar sname FROM booking_items bi JOIN services s ON s.id=bi.service_id WHERE bi.booking_id=? ORDER BY bi.id', b.id), items = its.map(i => { let sn = {}; try { sn = JSON.parse(i.snapshot); } catch {} return { kind: 'service', title: `${i.sname} — ${(sn.offer && sn.offer.title) || ''}`.trim(), provider_id: i.provider_id, offer_id: i.offer_id, amount: i.amount, deposit_pct: sn.deposit_pct || 0, scheduled_for: b.event_date }; });
        const r = await svc.openBooking(tx, { bookingId: b.id, userId: b.user_id, name: b.customer_name, phone: b.customer_phone, items, packageTitle: b.package_id ? 'باقة' : null });
        if (b.status === 'confirmed') { const c = await tx.one('SELECT * FROM cases WHERE id=?', r.id); if (['PAYMENT_PENDING', 'CUSTOMER_CONFIRMED'].includes(c.stage)) await svc.moveCase(tx, r.id, 'ORDER_CONFIRMED', SYS, { reason: 'حجز مؤكد سابقاً من الإدارة', override: true }); }
        n++;
      }));
    }
    return { cases: n };
  }
  const fin = mountFinance(app, { db, WorkflowError, A, h, T, id, me, auth, mine, provOf, termsVersion });
  const gov = mountGovernance(app, { db, WorkflowError, A, h, T, id, me, auth, svc, mine, provOf, cust, rf, fin });
  const partners = mountPartners(app, { db, WorkflowError, A, h, T, id, me, auth, svc, provOf, cust, gov, secretbox, signer: einvoiceSigner });
  core.onTick(async () => ({ ...(await backfill()), ...(await mt.maintain()), ledgerPosted: await fin.sync(), ...(await partners.tick()) }));

  return { svc, bridge, backfill, maintain: mt.maintain, ingestInbound: svc.ingestInbound, providers };
};
