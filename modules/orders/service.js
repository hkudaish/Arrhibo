'use strict';
// Order lifecycle (OMS layer). One case per customer request, started the moment the request exists - before payment - whether it comes
// from the website, WhatsApp, the customer portal or the admin. Stage state is owned by the shared workflow engine (machines `order` and
// `order_item`); this module adds what a workflow engine does not know about: SLAs, owners and next actions, tasks, money
// reconciliation, notifications and escalation, and the synchronisation with the invitation workflows (approval, distribution).
//
// Rules this file enforces:
//  * Every case and every item always has a stage, an owner (or the customer / system) and a next action; overdue stages escalate.
//  * The parent stage is derived from its items (ORDER_CONFIRMED -> IN_FULFILMENT -> SATISFACTION); nobody sets it by hand.
//  * Payment never completes an order. CLOSED needs every item accepted and paid - refunded == value of what was not cancelled.
//  * The same business request (order, booking, cart, payment) can never create a second case or be counted twice (idempotency keys).
const S = require('./stages');
const createFees = require('./fees');

module.exports = function createService({ db, core, wa, baseUrl }) {
  const { engine, events, WorkflowError } = core;
  const SYS = { role: 'system' };
  const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
  const tg = a => typeof a === 'string' ? a : (a && a.id != null ? `${a.role}:${a.id}` : (a && a.role) || 'system');
  const fail = (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); };
  const fill = (t, v) => String(t).replace(/\{(\w+)\}/g, (_, k) => v[k] == null ? '' : v[k]);
  const hoursFromNow = h => h ? new Date(Date.now() + h * 3600e3) : null;
  const OPEN_FULFIL = ['ORDER_CONFIRMED', 'IN_FULFILMENT', 'DISPUTED', 'SATISFACTION'];
  const num = (v, d) => v === undefined || v === '' || isNaN(Number(v)) ? d : Number(v);
  const fees = createFees({ fail });
  const PAY_TIMEOUT_DAYS = num(process.env.ORDER_PAY_TIMEOUT_DAYS, 7), SATISFACTION_AUTOCLOSE_DAYS = num(process.env.SATISFACTION_AUTOCLOSE_DAYS, 3), AUTO_ACCEPT_HOURS = num(process.env.INVITATION_AUTO_ACCEPT_HOURS, 24);

  // ======================================================================== timeline + notifications
  async function log(h, caseId, actor, kind, text, data = {}, { itemId = null, pub = false } = {}) {
    await h.run('INSERT INTO case_log(case_id,item_id,actor,kind,text,data,public) VALUES(?,?,?,?,?,?::jsonb,?)', caseId, itemId, tg(actor), kind, text, JSON.stringify(data), pub);
    await h.run('UPDATE cases SET last_activity=now() WHERE id=?', caseId);
  }
  async function rulesIn(h) {
    try { const r = await h.one("SELECT value FROM gateway_config WHERE key='orders.rules'"); return { ...S.RULES, ...(r ? JSON.parse(r.value) : {}) }; } catch { return S.RULES; }
  }
  // kind -> audiences -> channels, from the rules table. In-platform rows are delivered at once; the others wait for the tick.
  async function notify(h, c, kind, vars = {}, { text, only } = {}) {
    const R = (await rulesIn(h))[kind]; if (!R) return 0;
    const msg = text || fill(S.TEXT[kind] || kind, { ref: c.ref, ...vars });
    let n = 0;
    for (const [aud, chans] of Object.entries(R)) {
      if (only && !only.includes(aud)) continue;
      let audience = aud;
      if (aud === 'supplier') { if (!vars.providerId) continue; audience = 'supplier:' + vars.providerId; }
      if (aud === 'customer' && !c.customer_phone && !c.user_id) continue;
      for (const ch of chans) {
        await h.run("INSERT INTO case_notifications(case_id,audience,user_id,channel,kind,text,status,sent_at) VALUES(?,?,?,?,?,?,?,CASE WHEN ?='inapp' THEN now() END)",
          c.id, audience, aud === 'customer' ? c.user_id : null, ch, kind, msg, ch === 'inapp' ? 'sent' : 'queued', ch); n++;
      }
      if (aud === 'customer' && c.user_id && chans.includes('inapp')) await h.run('INSERT INTO notifications(user_id,kind,ref,text) VALUES(?,?,?,?)', c.user_id, 'order', c.ref, msg);
    }
    if (n) await log(h, c.id, SYS, 'notify', msg, { kind }, {});
    return n;
  }

  // ======================================================================== money
  async function money(h, c, items) {
    items = items || await h.q("SELECT i.amount, i.stage, COALESCE(f.collector,'platform') collector FROM case_items i LEFT JOIN item_fees f ON f.case_item_id=i.id AND f.superseded_at IS NULL WHERE i.case_id=?", c.id);
    const dead = ['CANCELLED', 'REFUNDED'].includes(c.stage);
    // what the platform itself collects: items the vendor collects directly from the customer never enter the platform's books
    // refunds in progress change what the order has earned: a kept cancellation fee adds to it, a goodwill refund takes from it
    const delta = Number((await h.one("SELECT COALESCE(SUM(effective_delta_halalas),0) d FROM refund_requests WHERE case_id=? AND status IN ('approved','executed')", c.id)).d) / 100;
    const effective = Math.max(0, r2((dead ? 0 : items.filter(i => i.stage !== 'CANCELLED' && i.collector !== 'vendor').reduce((a, i) => a + i.amount, 0)) + delta));
    const net = r2(c.paid - c.refunded), refundDue = Math.max(0, r2(net - effective)), balanceDue = Math.max(0, r2(effective - net));
    return { effective, net, refundDue, balanceDue, reconciled: refundDue < 0.01 && balanceDue < 0.01 };
  }
  async function resum(h, caseId) {
    const r = await h.one(`SELECT COALESCE(SUM(amount) FILTER (WHERE status='confirmed' AND kind IN ('deposit','payment')),0) paid, COALESCE(SUM(amount) FILTER (WHERE status='confirmed' AND kind='refund'),0) refunded FROM case_payments WHERE case_id=?`, caseId);
    await h.run('UPDATE cases SET paid=?, refunded=? WHERE id=?', r2(r.paid), r2(r.refunded), caseId);
  }
  async function ctxFor(h, c) {
    const items = await h.q("SELECT i.amount, i.stage, COALESCE(f.collector,'platform') collector FROM case_items i LEFT JOIN item_fees f ON f.case_item_id=i.id AND f.superseded_at IS NULL WHERE i.case_id=?", c.id), m = await money(h, c, items), active = items.filter(i => i.stage !== 'CANCELLED');
    return { required: c.required_now, paid: c.paid, refunded: c.refunded, itemsDone: active.length > 0 && active.every(i => i.stage === 'ACCEPTED'), reconciled: m.reconciled, refundDue: m.refundDue };
  }

  // ======================================================================== stages
  const ownerOf = (kind, c) => kind === 'team' ? 'team:ops' : kind === 'customer' ? 'customer' : kind === 'system' ? 'system' : null;
  async function task(h, c, { itemId = null, title, owner, due, stage = null, by = 'system', dependsOn = null }) {
    if (!title) return null;
    const dup = await h.one("SELECT id FROM case_tasks WHERE case_id=? AND COALESCE(item_id,0)=COALESCE(?,0) AND stage IS NOT DISTINCT FROM ? AND title=? AND status='open'", c.id, itemId, stage, title);
    if (dup) return dup.id;
    const id = await h.ins('INSERT INTO case_tasks(case_id,item_id,title,owner,stage,due_at,created_by,depends_on) VALUES(?,?,?,?,?,?,?,?)', c.id, itemId, title, owner || 'team:ops', stage, due, by, dependsOn);
    return id;
  }
  const closeStageTasks = (h, caseId, itemId, keepStage) => h.run("UPDATE case_tasks SET status='done', done_at=now(), done_by='system' WHERE case_id=? AND COALESCE(item_id,0)=COALESCE(?,0) AND status='open' AND created_by='system' AND stage IS NOT NULL AND stage<>?", caseId, itemId, keepStage);

  async function enterStage(h, c, to, actor, reason) {
    const d = S.ORDER[to] || {}, due = hoursFromNow(d.sla), status = to === 'CLOSED' ? 'completed' : (to === 'CANCELLED' || to === 'REFUNDED') ? 'cancelled' : 'open';
    await h.run(`UPDATE cases SET stage=?, status=?, stage_entered_at=now(), sla_due_at=?, next_action=?, next_action_by=?, next_due=?, owner=COALESCE(?,owner), escalation_level=0, delay_reason=NULL, on_hold=false, hold_reason=NULL,
      reminders_sent=0, closed_at=CASE WHEN ? THEN now() ELSE closed_at END WHERE id=?`, to, status, due, d.next || null, d.owner || null, due, ownerOf(d.owner, c), status !== 'open', c.id);
    await closeStageTasks(h, c.id, null, to);
    const fresh = await h.one('SELECT * FROM cases WHERE id=?', c.id);
    if (d.next && d.owner && d.owner !== 'none' && d.sla) await task(h, fresh, { title: d.next, owner: ownerOf(d.owner, fresh) || 'team:ops', due, stage: to });
    await log(h, c.id, actor, 'stage', `${S.ORDER[c.stage] ? S.ORDER[c.stage].label : c.stage} ← ${d.label || to}${reason ? ' — ' + reason : ''}`, { from: c.stage, to, reason: reason || null }, { pub: true });
    if (S.ON_STAGE[to]) await notify(h, fresh, S.ON_STAGE[to]);
    if (fresh.booking_id) await h.run('UPDATE bookings SET status=? WHERE id=?', ['ORDER_CONFIRMED', 'IN_FULFILMENT', 'SATISFACTION', 'DISPUTED'].includes(to) ? 'confirmed' : (to === 'CANCELLED' || to === 'REFUNDED') ? 'cancelled' : to === 'CLOSED' ? 'completed' : 'requested', fresh.booking_id);
    if (to === 'CANCELLED' && fresh.order_id) await h.run("UPDATE orders SET status='cancelled' WHERE id=? AND status IN ('pending')", fresh.order_id);
    if (to === 'ORDER_CONFIRMED') await assignItems(h, fresh);
    await refresh(h, c.id);
  }

  async function moveCase(h, caseId, to, actor, { reason, override = false } = {}) {
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', caseId); if (!c) fail('NOT_FOUND', 'الطلب غير موجود', 404);
    if (c.on_hold && actor.role !== 'admin') fail('ON_HOLD', 'الطلب موقوف مؤقتاً', 409);
    const ctx = { ...(await ctxFor(h, c)), override: override === true && actor.role === 'admin' };
    const res = await engine.transition('order', 'case:' + caseId, to, { actor, reason, ctx, tenantId: c.user_id, correlationId: 'case:' + caseId }, h);
    if (res.replayed) return res;
    await enterStage(h, c, to, actor, reason);
    return res;
  }
  async function walk(h, caseId, path, actor, reason) { for (const to of path) await moveCase(h, caseId, to, actor, { reason }); }

  // progress, and (for a case in fulfilment) the next action of the most urgent item
  async function refresh(h, caseId) {
    const c = await h.one('SELECT * FROM cases WHERE id=?', caseId), items = await h.q('SELECT * FROM case_items WHERE case_id=?', caseId), active = items.filter(i => i.stage !== 'CANCELLED');
    let progress = (S.ORDER[c.stage] || {}).w || 0, nextAction = c.next_action, nextBy = c.next_action_by, nextDue = c.next_due;
    if (['IN_FULFILMENT', 'DISPUTED'].includes(c.stage) && active.length) {
      const avg = active.reduce((a, i) => a + ((S.ITEM[i.stage] || {}).w || 0), 0) / active.length;
      progress = Math.round(30 + 0.62 * avg);
      let openItems = active.filter(i => i.stage !== 'ACCEPTED');
      const dsg = openItems.find(i => i.kind === 'design'); if (dsg && c.kind === 'invitation') openItems = [dsg];   // distribution waits for the approved design
      const open = openItems.sort((a, b) => (a.sla_due_at ? +new Date(a.sla_due_at) : 9e15) - (b.sla_due_at ? +new Date(b.sla_due_at) : 9e15))[0];
      if (open && c.stage === 'IN_FULFILMENT') { const n = itemNext(open); nextAction = `${open.title}: ${n.text}`; nextBy = n.by; nextDue = open.sla_due_at; }
    }
    if (c.stage === 'SATISFACTION') {
      const m = await money(h, c, items);
      if (!m.reconciled) { nextAction = m.balanceDue > 0 ? `تحصيل الرصيد المتبقي (${m.balanceDue} ر.س)` : `استرجاع المبلغ المستحق للعميل (${m.refundDue} ر.س)`; nextBy = 'team'; }
    }
    if (c.stage === 'CANCELLED') {
      const m = await money(h, c, items); if (m.refundDue > 0.009) { nextAction = `استرجاع ${m.refundDue} ر.س للعميل`; nextBy = 'team'; await task(h, c, { title: `استرجاع ${m.refundDue} ر.س للعميل`, owner: 'team:ops', due: hoursFromNow(48), stage: 'CANCELLED' }); } else { nextAction = null; nextBy = null; }
    }
    await h.run('UPDATE cases SET progress=?, next_action=?, next_action_by=?, next_due=? WHERE id=?', Math.min(progress, 100), nextAction, nextBy, nextDue, caseId);
  }
  function itemNext(it) {
    const d = S.ITEM[it.stage] || {}, k = (S.ITEM_NEXT[it.kind] || {})[it.stage];
    return k ? { by: k[0], text: k[1] } : { by: d.owner, text: d.next };
  }

  // ======================================================================== items (sub-workflows)
  async function cancelTiers(h) { try { const r = await h.one("SELECT value FROM gateway_config WHERE key='refunds.config'"); const t = r && JSON.parse(r.value).tiers; if (Array.isArray(t) && t.length) return t; } catch { /* default */ } return [{ days: 7, pct: 100 }, { days: 3, pct: 50 }, { days: 0, pct: 0 }]; }
  async function addItem(h, caseId, spec) {
    const c = await h.one('SELECT * FROM cases WHERE id=?', caseId), amount = r2(spec.amount), dep = Math.min(100, Math.max(0, num(spec.deposit_pct, 0)));
    const id = await h.ins('INSERT INTO case_items(case_id,kind,title,provider_id,offer_id,amount,deposit_pct,scheduled_for,meta) VALUES(?,?,?,?,?,?,?,?,?::jsonb)', caseId, spec.kind || 'service', String(spec.title || '').slice(0, 160), spec.provider_id || null, spec.offer_id || null, amount, dep, spec.scheduled_for || null, JSON.stringify(spec.meta || {}));
    await h.run('INSERT INTO item_policies(case_item_id,tiers) SELECT ?, ?::jsonb ON CONFLICT(case_item_id) DO NOTHING', id, JSON.stringify(await cancelTiers(h)));   // the cancellation policy it was booked under
    const collector = await fees.snapshot(h, { id, provider_id: spec.provider_id || null, offer_id: spec.offer_id || null, amount });   // frozen: who collects, and the commission
    const pre = !OPEN_FULFIL.includes(c.stage) && !['CLOSED', 'CANCELLED', 'REFUNDED'].includes(c.stage) && collector !== 'vendor';
    await h.run('UPDATE cases SET total=total+?, required_now=required_now+? WHERE id=?', amount, pre ? (c.kind === 'invitation' ? amount : r2(amount * dep / 100)) : 0, caseId);
    return id;
  }
  async function ownerForItem(h, it) {
    if (!it.provider_id) return 'team:ops';
    const p = await h.one('SELECT kind FROM providers WHERE id=?', it.provider_id);
    return p && p.kind === 'platform' ? 'team:ops' : 'provider:' + it.provider_id;
  }
  async function assignItems(h, c) {
    for (const it of await h.q("SELECT * FROM case_items WHERE case_id=? AND stage='PENDING' ORDER BY id", c.id)) await moveItem(h, it.id, 'ASSIGNED', SYS, { note: 'إسناد تلقائي بعد تأكيد الطلب' });
    if (c.kind === 'invitation' && c.event_id) await syncInvitation(h, c.event_id);
  }

  async function moveItem(h, itemId, to, actor, { reason, note, schedule } = {}) {
    const head = await h.one('SELECT case_id FROM case_items WHERE id=?', itemId); if (!head) fail('NOT_FOUND', 'البند غير موجود', 404);
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', head.case_id), it = await h.one('SELECT * FROM case_items WHERE id=? FOR UPDATE', itemId);
    if (to !== 'CANCELLED' && !OPEN_FULFIL.includes(c.stage)) fail('NOT_CONFIRMED', 'لا يمكن تنفيذ البند قبل تأكيد الطلب واستلام الدفعة المطلوبة', 409);
    if (c.status !== 'open' && to !== 'CANCELLED') fail('CLOSED', 'الطلب مغلق', 409);
    if (actor.role === 'supplier') { const own = await ownerForItem(h, it); if (own !== tg({ role: 'provider', id: actor.providerId })) fail('FORBIDDEN', 'هذا البند غير مسند إليك', 403); }
    const res = await engine.transition('order_item', 'ci:' + itemId, to, { actor, reason, tenantId: c.user_id, correlationId: 'case:' + c.id }, h);
    if (res.replayed) return res;
    const d = S.ITEM[to] || {}, due = hoursFromNow(d.sla), k = (S.ITEM_NEXT[it.kind] || {})[to], by = k ? k[0] : d.owner, nextTxt = k ? k[1] : d.next;
    const owner = by === 'customer' ? 'customer' : by === 'team' || by === 'system' ? 'team:ops' : by === 'supplier' ? await ownerForItem(h, it) : it.owner;
    await h.run('UPDATE case_items SET stage=?, stage_entered_at=now(), sla_due_at=?, owner=?, delay_reason=NULL, escalation_level=0, scheduled_for=COALESCE(?::date, scheduled_for) WHERE id=?', to, due, owner, schedule || null, itemId);
    await closeStageTasks(h, c.id, itemId, to);
    if (nextTxt && due) await task(h, c, { itemId, title: `${it.title}: ${nextTxt}`, owner: owner || 'team:ops', due, stage: to });
    await log(h, c.id, actor, 'item', `«${it.title}»: ${(S.ITEM[it.stage] || {}).label || it.stage} ← ${d.label || to}${reason ? ' — ' + reason : ''}${note ? ' — ' + note : ''}`, { from: it.stage, to, reason: reason || null }, { itemId, pub: true });
    const vars = { item: it.title, providerId: it.provider_id };
    if (to === 'ASSIGNED') await notify(h, c, 'supplier_assigned', vars);
    if (to === 'SUPPLIER_UNAVAILABLE') await notify(h, c, 'supplier_unavailable', vars);
    if (to === 'DELIVERED') await notify(h, c, 'delivered', vars);
    if (to === 'IN_REVIEW' && it.kind !== 'design') await notify(h, c, 'approval_pending', vars);
    if (to === 'ACCEPTED') await fees.complete(h, itemId);
    await afterItem(h, c.id, actor);
    return res;
  }
  async function afterItem(h, caseId, actor) {
    let c = await h.one('SELECT * FROM cases WHERE id=?', caseId), items = await h.q('SELECT * FROM case_items WHERE case_id=?', caseId), active = items.filter(i => i.stage !== 'CANCELLED');
    if (c.stage === 'ORDER_CONFIRMED' && active.some(i => !['PENDING', 'ASSIGNED'].includes(i.stage))) { await moveCase(h, caseId, 'IN_FULFILMENT', SYS, { reason: 'بدأ تنفيذ أول بند' }); c = await h.one('SELECT * FROM cases WHERE id=?', caseId); }
    if (c.stage === 'IN_FULFILMENT') {
      if (!active.length) await moveCase(h, caseId, 'CANCELLED', SYS, { reason: 'أُلغيت جميع البنود' });
      else if (active.every(i => i.stage === 'ACCEPTED')) await moveCase(h, caseId, 'SATISFACTION', SYS, { reason: 'اكتملت جميع البنود وقُبلت' });
    }
    if (c.stage === 'SATISFACTION') await tryClose(h, caseId);
    await refresh(h, caseId);
  }
  // SATISFACTION -> CLOSED only when the books reconcile; the customer's rating (or the auto-close timeout) lets it close
  async function tryClose(h, caseId, { force = false } = {}) {
    const c = await h.one('SELECT * FROM cases WHERE id=?', caseId); if (c.stage !== 'SATISFACTION') return false;
    const m = await money(h, c); if (!m.reconciled) return false;
    const timedOut = new Date(c.stage_entered_at).getTime() < Date.now() - SATISFACTION_AUTOCLOSE_DAYS * 864e5;
    if (c.rating == null && !timedOut && !force) return false;
    await moveCase(h, caseId, 'CLOSED', SYS, { reason: c.rating != null ? 'تم التقييم واكتملت التسوية المالية' : 'اكتملت التسوية المالية' });
    return true;
  }

  // ---- generic path walker: bring an item to `target` through the shortest chain of transitions the system actor may take
  function pathTo(from, to) {
    if (from === to) return [];
    const m = engine.get('order_item').transitions, prev = { [from]: null }, q = [from];
    while (q.length) {
      const s = q.shift();
      for (const [n, rule] of Object.entries(m[s] || {})) {
        if (n in prev || !rule.roles.includes('system') || n === 'CANCELLED' || n === 'SUPPLIER_UNAVAILABLE') continue;
        prev[n] = s; if (n === to) { const out = []; for (let x = to; x !== from; x = prev[x]) out.unshift(x); return out; } q.push(n);
      }
    }
    return null;
  }
  async function driveItem(h, it, target, why) {
    const steps = pathTo(it.stage, target); if (!steps || !steps.length) return false;
    for (const s of steps) await moveItem(h, it.id, s, SYS, { reason: ['REVISION'].includes(s) ? why : undefined, note: why });
    return true;
  }

  // ======================================================================== invitation orders <-> design approval + distribution
  async function eventIdOf(h, ev) {
    const t = ev.aggregate_type, id = String(ev.aggregate_id);
    if (t === 'invitation') return ((await h.one('SELECT event_id FROM invitations WHERE id=?', Number(id))) || {}).event_id;
    if (t === 'invitation_version') return ((await h.one('SELECT i.event_id FROM invitation_versions v JOIN invitations i ON i.id=v.invitation_id WHERE v.id=?', Number(id))) || {}).event_id;
    if (t === 'distribution') return ((await h.one('SELECT event_id FROM distribution_authorizations WHERE id=?', Number(id))) || {}).event_id;
    return null;
  }
  async function deliveryStats(h, eventId) {
    return h.one(`SELECT count(*)::int total, count(*) FILTER (WHERE d.delivery_status IN ('SENT','DELIVERED'))::int ok,
      count(*) FILTER (WHERE d.delivery_status IN ('UNDELIVERABLE','EXPIRED'))::int bad,
      count(*) FILTER (WHERE d.delivery_status IN ('NOT_PREPARED','READY','SCHEDULED','QUEUED','SENDING','RETRYING','FAILED'))::int pending
      FROM guest_deliveries d JOIN distribution_authorizations a ON a.id=d.authorization_id WHERE a.event_id=? AND a.status='active' AND d.kind='invitation'`, eventId);
  }
  async function syncInvitation(h, eventId) {
    const c = await h.one("SELECT * FROM cases WHERE event_id=? AND kind='invitation' AND status='open' ORDER BY id DESC LIMIT 1", eventId);
    if (!c || !['ORDER_CONFIRMED', 'IN_FULFILMENT'].includes(c.stage)) return;
    const items = await h.q('SELECT * FROM case_items WHERE case_id=? ORDER BY id', c.id), design = items.find(i => i.kind === 'design'), dist = items.find(i => i.kind === 'distribution');
    if (design && design.stage !== 'CANCELLED') {
      let target = 'ACKNOWLEDGED', why = 'مزامنة مع مسار التصميم';
      const inv = await h.one('SELECT id, approved_version_id FROM invitations WHERE event_id=? ORDER BY id DESC LIMIT 1', eventId);
      if (inv) {
        if (inv.approved_version_id) { target = 'ACCEPTED'; why = 'اعتمد العميل التصميم'; }
        else {
          const v = await h.one('SELECT id, parent_version_id FROM invitation_versions WHERE invitation_id=? ORDER BY version_no DESC LIMIT 1', inv.id);
          let st = v ? (await engine.currentIn(h, 'approval', v.id)).state : 'DRAFT';
          if (st === 'DRAFT' && v && v.parent_version_id) { const ps = (await engine.currentIn(h, 'approval', v.parent_version_id)).state; if (['CUSTOMER_CHANGES_REQUESTED', 'CUSTOMER_REJECTED', 'APPROVAL_REVOKED'].includes(ps)) st = ps; }   // the follow-up draft is still the customer's requested revision
          target = { AWAITING_CUSTOMER_APPROVAL: 'IN_REVIEW', CUSTOMER_CHANGES_REQUESTED: 'REVISION', CUSTOMER_REJECTED: 'REVISION', APPROVAL_REVOKED: 'REVISION', CUSTOMER_APPROVED: 'ACCEPTED' }[st] || 'IN_PRODUCTION';
          if (target === 'REVISION') why = st === 'CUSTOMER_REJECTED' ? 'رفض العميل التصميم' : st === 'APPROVAL_REVOKED' ? 'أُلغي اعتماد التصميم' : 'طلب العميل تعديلات على التصميم';
        }
      }
      await driveItem(h, design, target, why);
    }
    if (dist && dist.stage !== 'CANCELLED') {
      const auth = await h.one("SELECT id FROM distribution_authorizations WHERE event_id=? AND status='active' ORDER BY id DESC LIMIT 1", eventId);
      let target = 'ACKNOWLEDGED';
      if (auth) { const st = await deliveryStats(h, eventId); target = st.pending > 0 || st.total === 0 ? 'IN_PRODUCTION' : st.ok === 0 ? 'DELIVERED' : (st.bad / st.total <= 0.2 ? 'QA_PASSED' : 'DELIVERED'); }
      const cur = (await h.one('SELECT * FROM case_items WHERE id=?', dist.id));
      if (cur.stage !== 'ACCEPTED') await driveItem(h, cur, target, 'مزامنة مع حالة الإرسال');
      // acceptance: the event day has passed (the customer can also accept earlier)
      const ev = await h.one('SELECT date FROM events WHERE id=?', eventId), after = ev && /^\d{4}-\d{2}-\d{2}$/.test(ev.date || '') && Date.now() > new Date(ev.date + 'T23:59:59').getTime() + AUTO_ACCEPT_HOURS * 3600e3;
      const now = await h.one('SELECT * FROM case_items WHERE id=?', dist.id);
      if (after && ['DELIVERED', 'QA_PASSED'].includes(now.stage)) await driveItem(h, now, 'ACCEPTED', 'مرّ موعد المناسبة بلا اعتراض');
    }
    await refresh(h, c.id);
  }
  async function invitationSummary(h, eventId) {
    return h.one(`SELECT (SELECT count(*) FROM guests WHERE event_id=?)::int guests,
      (SELECT count(*) FROM guest_deliveries d JOIN distribution_authorizations a ON a.id=d.authorization_id WHERE a.event_id=? AND a.status='active' AND d.kind='invitation' AND d.delivery_status IN ('SENT','DELIVERED'))::int delivered,
      (SELECT count(*) FROM guest_deliveries d JOIN distribution_authorizations a ON a.id=d.authorization_id WHERE a.event_id=? AND a.status='active' AND d.kind='invitation' AND d.delivery_status IN ('UNDELIVERABLE','EXPIRED'))::int failed,
      (SELECT count(*) FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id=? AND gi.rsvp_status='ACCEPTED')::int accepted,
      (SELECT count(*) FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id=? AND gi.rsvp_status='DECLINED')::int declined,
      (SELECT count(*) FROM guest_invitations gi JOIN invitations i ON i.id=gi.invitation_id WHERE i.event_id=? AND gi.attendance_status IN ('CHECKED_IN','CHECKED_OUT'))::int attended`, eventId, eventId, eventId, eventId, eventId, eventId);
  }

  // ======================================================================== opening cases
  const yearRef = id => `${process.env.ARRHIBO_DEMO_INSTANCE === '1' ? 'DEMO-' : ''}ARB-${new Date().getFullYear()}-${String(id).padStart(6, '0')}`;
  async function open(h, s) {
    if (s.idemKey) { const ex = await h.one('SELECT id,ref FROM cases WHERE idem_key=?', s.idemKey); if (ex) return { ...ex, created: false }; }
    const row = await h.one(`INSERT INTO cases(kind,source,user_id,customer_name,customer_phone,order_id,booking_id,event_id,cart_token,idem_key,total,required_now,meta)
      VALUES(?,?,?,?,?,?,?,?,?,?,0,0,?::jsonb) ON CONFLICT(idem_key) DO NOTHING RETURNING id`, s.kind, s.source || 'website', s.userId || null, s.name || null, s.phone || null, s.orderId || null, s.bookingId || null, s.eventId || null, s.cartToken || null, s.idemKey || null, JSON.stringify(s.meta || {}));
    if (!row) { const ex = await h.one('SELECT id,ref FROM cases WHERE idem_key=?', s.idemKey); return { ...ex, created: false }; }
    const ref = yearRef(row.id); await h.run('UPDATE cases SET ref=? WHERE id=?', ref, row.id);
    for (const it of s.items || []) await addItem(h, row.id, it);
    const c = await h.one('SELECT * FROM cases WHERE id=?', row.id);
    const d = S.ORDER.INITIATED; await h.run('UPDATE cases SET sla_due_at=?, next_action=?, next_action_by=?, next_due=?, owner=?, progress=? WHERE id=?', hoursFromNow(d.sla), d.next, d.owner, hoursFromNow(d.sla), 'team:ops', d.w, c.id);
    await log(h, c.id, s.actor || SYS, 'system', `بدأ الطلب (${({ website: 'الموقع', whatsapp: 'واتساب', portal: 'بوابة العميل', admin: 'لوحة الإدارة' })[c.source] || c.source})`, { kind: c.kind }, { pub: true });
    await task(h, c, { title: d.next, owner: 'team:ops', due: hoursFromNow(d.sla), stage: 'INITIATED' });
    await notify(h, await h.one('SELECT * FROM cases WHERE id=?', c.id), 'created');
    return { id: c.id, ref, created: true };
  }

  // an invitation plan ordered from the website form: requirements, quote and confirmation are all in the form, so the case lands at PAYMENT_PENDING
  async function openInvitation(h, { orderId, eventId, userId, name, phone, plan, invites, total, title }) {
    const r = await open(h, { kind: 'invitation', source: 'website', userId, name, phone, orderId, eventId, idemKey: 'order:' + orderId, meta: { plan, invites, title },
      items: [{ kind: 'design', title: `تصميم دعوة «${title}»`, amount: 0 }, { kind: 'distribution', title: `إرسال ${invites} دعوة`, amount: total }] });
    if (!r.created) return r;
    await h.run('UPDATE cases SET required_now=? WHERE id=?', r2(total), r.id);
    await walk(h, r.id, ['REQUIREMENTS', 'QUOTED', 'CUSTOMER_CONFIRMED'], SYS, 'بيانات الطلب والسعر مؤكدة من نموذج الطلب');
    await moveCase(h, r.id, total > 0 ? 'PAYMENT_PENDING' : 'ORDER_CONFIRMED', SYS, {});
    return r;
  }
  // a service booking / package: availability and price were validated and accepted at booking time
  async function openBooking(h, { bookingId, userId, name, phone, cartToken, items, packageTitle }) {
    let ex = cartToken ? await h.one('SELECT * FROM cases WHERE idem_key=?', 'cart:' + cartToken) : null;
    if (ex && ex.booking_id) ex = null;
    let id, ref;
    if (ex) {                               // the persisted cart already has a case: it continues from there
      id = ex.id; ref = ex.ref;
      await h.run('UPDATE cases SET kind=?, booking_id=?, user_id=COALESCE(?,user_id), customer_name=?, customer_phone=? WHERE id=?', packageTitle ? 'package' : 'service', bookingId, userId || null, name, phone, id);
      await h.run('UPDATE cases SET total=0, required_now=0 WHERE id=?', id);   // the cart's provisional total is replaced by the booked items
      for (const it of items) await addItem(h, id, it);
    } else {
      const r = await open(h, { kind: packageTitle ? 'package' : 'service', source: 'website', userId, name, phone, bookingId, cartToken, idemKey: 'booking:' + bookingId, meta: { package: packageTitle || null }, items });
      id = r.id; ref = r.ref; if (!r.created) return r;
    }
    const c = await h.one('SELECT * FROM cases WHERE id=?', id);
    const path = { INITIATED: ['REQUIREMENTS', 'FEASIBILITY', 'QUOTED', 'CUSTOMER_CONFIRMED'], REQUIREMENTS: ['FEASIBILITY', 'QUOTED', 'CUSTOMER_CONFIRMED'] }[c.stage] || [];
    await walk(h, id, path, SYS, 'تحقق النظام من التوفر والسعر وأكّد العميل الحجز');
    const fresh = await h.one('SELECT * FROM cases WHERE id=?', id);
    if (fresh.stage === 'CUSTOMER_CONFIRMED') await moveCase(h, id, fresh.required_now > 0.009 ? 'PAYMENT_PENDING' : 'ORDER_CONFIRMED', SYS, {});
    if (cartToken) await h.run("UPDATE carts SET status='ordered', case_id=?, updated_at=now() WHERE token=?", id, cartToken);
    return { id, ref, created: true };
  }

  // ======================================================================== payments
  async function recordPayment(h, { caseId, kind = 'payment', amount, method, ref, status = 'confirmed', idemKey, actor = SYS, note }) {
    amount = r2(amount); if (!(amount > 0)) fail('BAD_AMOUNT', 'المبلغ غير صحيح');
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', caseId); if (!c) fail('NOT_FOUND', 'الطلب غير موجود', 404);
    if (kind === 'refund' && status === 'confirmed' && amount > r2(c.paid - c.refunded) + 0.009) fail('OVER_REFUND', 'المبلغ أكبر من المتاح للاسترجاع', 409);
    const row = await h.one('INSERT INTO case_payments(case_id,kind,amount,method,ref,status,idem_key,actor,note) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(idem_key) DO NOTHING RETURNING id', caseId, kind, amount, method || null, ref || null, status, idemKey || null, tg(actor), note || null);
    if (!row) return { duplicate: true };
    await settlePayment(h, c, row.id, kind, amount, status, actor);
    return { id: row.id, duplicate: false };
  }
  async function settlePayment(h, c, payId, kind, amount, status, actor) {
    await resum(h, c.id);
    const label = { deposit: 'دفعة مقدّمة', payment: 'دفعة', refund: 'استرجاع' }[kind];
    await log(h, c.id, actor, 'payment', `${label} ${amount} ر.س — ${status === 'confirmed' ? 'مؤكدة' : status === 'pending' ? 'بانتظار المطابقة' : 'فاشلة'}`, { payId, kind, amount, status }, { pub: true });
    if (status === 'pending') await task(h, c, { title: `مطابقة الحوالة (${amount} ر.س) واعتمادها`, owner: 'team:ops', due: hoursFromNow(12), stage: null, by: 'system' });
    if (status === 'failed' && c.stage === 'PAYMENT_PENDING') { await moveCase(h, c.id, 'PAYMENT_FAILED', SYS, { reason: 'فشلت عملية الدفع' }); return; }
    if (status !== 'confirmed') return;
    if (kind !== 'refund') await notify(h, await h.one('SELECT * FROM cases WHERE id=?', c.id), 'payment_received');
    await afterMoney(h, c.id);
  }
  async function afterMoney(h, caseId) {
    let c = await h.one('SELECT * FROM cases WHERE id=?', caseId);
    if (c.stage === 'PAYMENT_FAILED' && c.paid + 0.009 >= c.required_now) { await moveCase(h, caseId, 'PAYMENT_PENDING', SYS, { reason: 'وصلت دفعة جديدة' }); c = await h.one('SELECT * FROM cases WHERE id=?', caseId); }
    if (c.stage === 'PAYMENT_PENDING' && c.paid + 0.009 >= c.required_now) await moveCase(h, caseId, 'ORDER_CONFIRMED', SYS, { reason: 'اكتملت الدفعة المطلوبة' });
    else if (c.stage === 'CANCELLED') { const m = await money(h, c); if (c.refunded > 0 && m.refundDue <= 0.009) await moveCase(h, caseId, 'REFUNDED', SYS, { reason: 'تم استرجاع المبلغ المستحق' }); else await refresh(h, caseId); }
    else if (c.stage === 'SATISFACTION') await tryClose(h, caseId);
    else await refresh(h, caseId);
  }
  // pending (bank transfer) -> confirmed / failed, after the team matched it with the bank statement
  async function resolvePayment(h, payId, ok, actor) {
    const p = await h.one('SELECT * FROM case_payments WHERE id=? FOR UPDATE', payId); if (!p || p.status !== 'pending') fail('NOT_PENDING', 'الدفعة ليست بانتظار المطابقة', 409);
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', p.case_id);
    await h.run('UPDATE case_payments SET status=? WHERE id=?', ok ? 'confirmed' : 'failed', payId);
    await h.run("UPDATE case_tasks SET status='done', done_at=now(), done_by=? WHERE case_id=? AND status='open' AND title LIKE 'مطابقة الحوالة%'", tg(actor), c.id);
    await settlePayment(h, c, payId, p.kind, p.amount, ok ? 'confirmed' : 'failed', actor);
  }

  // ======================================================================== customer / admin actions
  async function cancel(h, caseId, actor, reason) {
    if (!String(reason || '').trim()) fail('REASON_REQUIRED', 'اكتب سبب الإلغاء');
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', caseId); if (!c) fail('NOT_FOUND', 'الطلب غير موجود', 404);
    if (actor.role === 'customer' && !engine.allowedFrom('order', c.stage, 'customer').includes('CANCELLED')) fail('NOT_ALLOWED', 'لا يمكن إلغاء الطلب بعد بدء التنفيذ. افتح نزاعاً أو تواصل مع فريق الدعم.', 409);
    for (const it of await h.q("SELECT id FROM case_items WHERE case_id=? AND stage NOT IN ('CANCELLED','ACCEPTED')", caseId)) {
      try { await engine.transition('order_item', 'ci:' + it.id, 'CANCELLED', { actor: actor.role === 'customer' ? actor : SYS, reason, tenantId: c.user_id, correlationId: 'case:' + caseId }, h); await h.run("UPDATE case_items SET stage='CANCELLED', sla_due_at=NULL, stage_entered_at=now() WHERE id=?", it.id); }
      catch (e) { if (!(e instanceof WorkflowError)) throw e; }
    }
    await h.run("UPDATE case_tasks SET status='cancelled' WHERE case_id=? AND status='open'", caseId);
    await moveCase(h, caseId, 'CANCELLED', actor, { reason });
  }
  async function rate(h, caseId, rating, note) {
    rating = Math.round(Number(rating)); if (!(rating >= 1 && rating <= 5)) fail('BAD_RATING', 'التقييم من 1 إلى 5');
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', caseId);
    if (!['SATISFACTION', 'CLOSED'].includes(c.stage)) fail('NOT_YET', 'يمكن التقييم بعد اكتمال تنفيذ الطلب', 409);
    await h.run('UPDATE cases SET rating=?, rating_note=? WHERE id=?', rating, String(note || '').slice(0, 500) || null, caseId);
    await log(h, caseId, { role: 'customer', id: c.user_id }, 'system', `قيّم العميل الخدمة ${rating}/5${note ? ' — ' + String(note).slice(0, 200) : ''}`, { rating }, { pub: true });
    if (rating <= 2) await task(h, c, { title: `متابعة تقييم منخفض (${rating}/5) مع العميل`, owner: 'team:ops', due: hoursFromNow(24), stage: null });
    await tryClose(h, caseId);
  }
  async function hold(h, caseId, on, reason, actor) {
    if (on && !String(reason || '').trim()) fail('REASON_REQUIRED', 'اكتب سبب الإيقاف المؤقت');
    await h.run('UPDATE cases SET on_hold=?, hold_reason=?, delay_reason=CASE WHEN ? THEN ? ELSE delay_reason END WHERE id=?', !!on, on ? reason : null, !!on, reason || null, caseId);
    await log(h, caseId, actor, 'system', on ? `أُوقف الطلب مؤقتاً — ${reason}` : 'استُؤنف الطلب', {}, {});
  }
  async function reschedule(h, itemId, date, reason, actor) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || new Date(date + 'T23:59:59') < new Date()) fail('BAD_DATE', 'اختر تاريخاً صحيحاً في المستقبل');
    if (!String(reason || '').trim()) fail('REASON_REQUIRED', 'اكتب سبب إعادة الجدولة');
    const head = await h.one('SELECT case_id FROM case_items WHERE id=?', itemId); if (!head) fail('NOT_FOUND', 'البند غير موجود', 404);
    const c = await h.one('SELECT * FROM cases WHERE id=? FOR UPDATE', head.case_id), it = await h.one('SELECT * FROM case_items WHERE id=? FOR UPDATE', itemId);
    if (['ACCEPTED', 'CANCELLED'].includes(it.stage)) fail('CLOSED', 'لا يمكن إعادة جدولة بند منتهٍ', 409);
    await h.run('UPDATE case_items SET scheduled_for=?::date, rescheduled=rescheduled+1 WHERE id=?', date, itemId);
    await log(h, c.id, actor, 'item', `أُعيدت جدولة «${it.title}» إلى ${date} — ${reason}`, { from: it.scheduled_for, to: date }, { itemId, pub: true });
    await notify(h, c, 'rescheduled', { item: it.title, date, providerId: it.provider_id }, { text: `تمت إعادة جدولة «${it.title}» ضمن الطلب ${c.ref} إلى ${date}.` });
  }
  async function reassign(h, itemId, providerId, actor) {
    const p = await h.one('SELECT id FROM providers WHERE id=?', providerId); if (!p) fail('NOT_FOUND', 'المورّد غير موجود', 404);
    const head = await h.one('SELECT case_id FROM case_items WHERE id=?', itemId); if (!head) fail('NOT_FOUND', 'البند غير موجود', 404);
    await h.one('SELECT id FROM cases WHERE id=? FOR UPDATE', head.case_id);
    const it = await h.one('SELECT * FROM case_items WHERE id=? FOR UPDATE', itemId);
    await h.run('UPDATE case_items SET provider_id=? WHERE id=?', providerId, itemId);
    await fees.reassign(h, it, providerId);
    if (it.stage === 'SUPPLIER_UNAVAILABLE') await moveItem(h, itemId, 'ASSIGNED', actor, { note: 'أُعيد الإسناد لمورّد جديد' });
    else await log(h, head.case_id, actor, 'item', `أُسند «${it.title}» إلى مورّد آخر`, { providerId }, { itemId });
  }
  async function note(h, caseId, text, actor, { pub = false, kind = 'note' } = {}) {
    text = String(text || '').trim().slice(0, 2000); if (!text) fail('EMPTY', 'اكتب النص');
    await log(h, caseId, actor, kind, text, {}, { pub });
  }

  // ======================================================================== WhatsApp inbound: conversations land on the case of that customer
  async function ingestInbound(msgs) {
    let n = 0;
    for (const m of msgs) await db.tx(async h => {
      if (await h.one('SELECT 1 x FROM wa_inbound WHERE wamid=?', m.id)) return;
      const phone = String(m.from || '').replace(/\D/g, '');
      let c = await h.one("SELECT * FROM cases WHERE status='open' AND regexp_replace(COALESCE(customer_phone,''),'\\D','','g')=? ORDER BY last_activity DESC LIMIT 1", phone);
      if (!c) {
        const u = await h.one("SELECT id,name FROM users WHERE regexp_replace(COALESCE(phone,''),'\\D','','g')=? LIMIT 1", phone);
        const r = await open(h, { kind: 'inquiry', source: 'whatsapp', userId: u && u.id, name: (u && u.name) || m.name || null, phone, idemKey: 'wa:' + m.id, meta: { firstMessage: String(m.text || '').slice(0, 200) } });
        c = await h.one('SELECT * FROM cases WHERE id=?', r.id);
      }
      await h.run('INSERT INTO wa_inbound(wamid,phone,case_id,type,body,media_id,mime) VALUES(?,?,?,?,?,?,?)', m.id, phone, c.id, m.type, m.text || null, m.mediaId || null, m.mime || null);
      const isMedia = !!m.mediaId;
      await log(h, c.id, { role: 'customer' }, isMedia ? 'attachment' : 'message', isMedia ? `مرفق واتساب (${m.type}${m.text ? ': ' + m.text : ''})` : m.text || `(${m.type})`, { wamid: m.id, mediaId: m.mediaId || null, mime: m.mime || null, direction: 'in' }, { pub: true });
      await task(h, c, { title: 'الرد على رسالة العميل في واتساب', owner: c.owner && c.owner.startsWith('admin:') ? c.owner : 'team:ops', due: hoursFromNow(1), stage: null, by: 'system' });
      await notify(h, c, 'message_in');
      n++;
    });
    return n;
  }

  // ======================================================================== persistent cart (+ abandoned-cart recovery)
  async function saveCart({ token, user, name, phone, items }) {
    token = String(token || '').replace(/[^\w-]/g, '').slice(0, 64); if (token.length < 12) fail('BAD_TOKEN', 'رمز السلة غير صالح');
    items = (Array.isArray(items) ? items : []).slice(0, 20).map(i => ({ offerId: parseInt(i.offerId, 10) || 0, ...(parseInt(i.modelId, 10) ? { modelId: parseInt(i.modelId, 10) } : {}), title: String(i.title || '').slice(0, 120), inputs: i.inputs && typeof i.inputs === 'object' ? i.inputs : {}, total: r2(i.total), provider: String(i.provider || '').slice(0, 80) })).filter(i => i.offerId || i.modelId);
    const nm = String(name || (user && user.name) || '').slice(0, 80), ph = String(phone || (user && user.phone) || '').replace(/\D/g, '').slice(0, 15);
    return db.tx(async h => {
      const cur = await h.one('SELECT * FROM carts WHERE token=? FOR UPDATE', token);
      if (cur && cur.status === 'ordered') return { ordered: true, items: [] };
      await h.run('INSERT INTO carts(token,user_id,customer_name,customer_phone,items) VALUES(?,?,?,?,?::jsonb) ON CONFLICT(token) DO UPDATE SET items=EXCLUDED.items, user_id=COALESCE(EXCLUDED.user_id,carts.user_id), customer_name=COALESCE(NULLIF(EXCLUDED.customer_name,\'\'),carts.customer_name), customer_phone=COALESCE(NULLIF(EXCLUDED.customer_phone,\'\'),carts.customer_phone), updated_at=now()', token, user ? user.id : null, nm, ph, JSON.stringify(items));
      let c = await h.one('SELECT * FROM cases WHERE idem_key=?', 'cart:' + token);
      if (items.length && (ph.length >= 11 || user)) {
        if (!c) { const r = await open(h, { kind: 'service', source: 'website', userId: user && user.id, name: nm, phone: ph, cartToken: token, idemKey: 'cart:' + token, meta: { cart: items.length } }); c = await h.one('SELECT * FROM cases WHERE id=?', r.id); }
        if (c.stage === 'INITIATED') { await moveCase(h, c.id, 'REQUIREMENTS', SYS, { reason: 'أضاف العميل خدمات إلى السلة' }); }
        await h.run("UPDATE cases SET last_activity=now(), reminders_sent=0, total=?, meta=meta || ?::jsonb WHERE id=? AND stage IN ('INITIATED','REQUIREMENTS')", r2(items.reduce((a, i) => a + i.total, 0)), JSON.stringify({ cart: items.length }), c.id);
        await h.run('UPDATE carts SET case_id=? WHERE token=?', c.id, token);
      }
      return { items, caseRef: c ? c.ref : null };
    });
  }
  async function loadCart(token, user) {
    token = String(token || '').replace(/[^\w-]/g, ''); let r = token && await db.one("SELECT items,status FROM carts WHERE token=?", token);
    if ((!r || r.status !== 'open' || !r.items.length) && user) r = await db.one("SELECT items,status FROM carts WHERE user_id=? AND status='open' AND jsonb_array_length(items)>0 ORDER BY updated_at DESC LIMIT 1", user.id);   // the signed-in customer's cart follows them to another device
    return r && r.status === 'open' ? { items: r.items } : { items: [] };
  }

  return { SYS, S, fees, log, notify, open, openInvitation, openBooking, moveCase, moveItem, walk, addItem, recordPayment, resolvePayment, afterMoney, cancel, rate, hold, reschedule, reassign, note, task, tryClose, refresh,
    syncInvitation, eventIdOf, invitationSummary, ingestInbound, saveCart, loadCart, money, ctxFor, rulesIn, pathTo, driveItem, deliveryStats,
    cfg: { PAY_TIMEOUT_DAYS, SATISFACTION_AUTOCLOSE_DAYS, AUTO_ACCEPT_HOURS }, hoursFromNow, r2, tg, fail };
};
