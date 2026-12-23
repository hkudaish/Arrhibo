'use strict';
// Dispatch (Phase 4): turns QUEUED deliveries into provider calls, and provider callbacks into delivery-machine transitions.
//   DeliveryQueued (outbox) -> consumer enqueues `dispatch.send` -> job claims the delivery (SENDING) in one transaction, calls the
//   provider OUTSIDE any transaction, then records SENT or FAILED (retry with backoff / UNDELIVERABLE) in a second one.
//   Provider webhooks are verified, deduplicated, stored, then applied; evidence (DELIVERED) comes only from the provider.
// Guarantees: a delivery is claimed by exactly one worker (machine row lock + state check); a crash between claim and result is an
// UNKNOWN outcome that is never resent automatically; a revoked authorization stops everything not yet claimed.
module.exports = function createService({ db, core, providers, distribution, baseUrl, now = () => Date.now() }) {
  const { engine, events, jobs, WorkflowError } = core;
  const num = (v, d) => (v === undefined || v === '' || isNaN(Number(v))) ? d : Number(v);
  const MAX_ATTEMPTS = num(process.env.DISPATCH_MAX_ATTEMPTS, 3), STALE_SENDING_SEC = num(process.env.DISPATCH_STALE_SEC, 600);
  const BACKOFF_SEC = num(process.env.DISPATCH_BACKOFF_SEC, 30), PENDING_EVENT_DAYS = 1;
  const SYS = { role: 'system' };
  const agg = id => `gd:${id}`, idOf = a => Number(String(a).replace(/^gd:/, ''));
  const fail = (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const opts = (a, extra = {}) => ({ actor: SYS, tenantId: a.tenant_id, correlationId: `authorization:${a.id}`, ...extra });
  const mirror = (h, id, status, set = '', ...args) => h.run(`UPDATE guest_deliveries SET delivery_status=?${set} WHERE id=?`, status, ...args, id);

  jobs.defineQueue('dispatch', { concurrency: 8, ratePerMinute: Number(process.env.DISPATCH_RATE_PER_MIN) || 0 });

  // ---------- QUEUED -> a send job (manual shares are never sent by us)
  events.subscribe('dispatch:queued', ['DeliveryQueued'], async (ev, h) => {
    const id = idOf(ev.aggregate_id), d = await h.one('SELECT channel, authorization_id FROM guest_deliveries WHERE id=?', id);
    if (!d || d.channel === 'manual') return;
    await jobs.enqueue(h, { queue: 'dispatch', type: 'dispatch.send', payload: { deliveryId: id }, idempotencyKey: `send:${id}:v${ev.aggregate_version}`, tenantId: ev.tenant_id, correlationId: ev.correlation_id });
  });

  // ---------- content for each channel
  async function compose(d, g, e) {
    const link = `${baseUrl()}/g/${g.token}`, name = g.name || d.guest_name || '', date = e.date || '';
    const rem = d.kind === 'reminder';
    const text = rem ? `${name}، تذكير بدعوتك إلى ${e.title}${date ? ' بتاريخ ' + date : ''}. نأمل تأكيد حضورك: ${link}` : `${name}، تمت دعوتك إلى ${e.title}${date ? ' بتاريخ ' + date : ''}. تفاصيل الدعوة: ${link}`;
    const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:16px;line-height:1.8"><p>${esc(name)}،</p><p>${rem ? 'تذكير بدعوتك إلى' : 'تمت دعوتك إلى'} <b>${esc(e.title)}</b>${date ? ' بتاريخ ' + esc(date) : ''}.</p><p><a href="${esc(link)}">${rem ? 'تأكيد الحضور' : 'عرض الدعوة والرد عليها'}</a></p></div>`;
    return { to: d.address, guestName: name, eventTitle: e.title, eventDate: date, token: g.token, link, text, html, subject: `${rem ? 'تذكير' : 'دعوة'}: ${e.title}`, ref: d.id };
  }

  // ---------- fallback: the held delivery of the next channel is released only when the one before it has really failed
  async function releaseFallback(h, d, a) {
    if (!a.fallback || d.channel !== 'whatsapp') return false;
    const held = await h.one("SELECT id FROM guest_deliveries WHERE authorization_id=? AND guest_invitation_id=? AND held AND delivery_status='READY' ORDER BY id LIMIT 1 FOR UPDATE", a.id, d.guest_invitation_id);
    if (!held || !(await distribution.isValidIn(h, a.id, { share: true }))) return false;
    await engine.transition('delivery', agg(held.id), 'QUEUED', opts(a, { ctx: { authorizationValid: true, eventPayload: { fallbackFor: d.id } } }), h);
    await h.run("UPDATE guest_deliveries SET delivery_status='QUEUED', held=false WHERE id=?", held.id);
    await events.emit(h, { type: 'DeliveryFallbackTriggered', aggregateType: 'delivery', aggregateId: agg(held.id), tenantId: a.tenant_id, correlationId: `authorization:${a.id}`, actor: 'system', payload: { failedDeliveryId: d.id, channel: 'sms' } });
    return true;
  }
  // the first channel got through: the held fallback is no longer needed
  async function dropFallback(h, d, a) {
    for (const x of await h.q("SELECT id FROM guest_deliveries WHERE authorization_id=? AND guest_invitation_id=? AND held AND delivery_status='READY' FOR UPDATE", a.id, d.guest_invitation_id)) {
      await engine.transition('delivery', agg(x.id), 'CANCELLED', opts(a, { reason: 'fallback not needed: delivered' }), h);
      await h.run("UPDATE guest_deliveries SET delivery_status='CANCELLED', held=false WHERE id=?", x.id);
    }
  }
  const authOf = (h, id) => h.one('SELECT * FROM distribution_authorizations WHERE id=?', id);

  // ---------- the send job
  jobs.handle('dispatch.send', async job => {
    const id = job.payload.deliveryId, d0 = await db.one('SELECT * FROM guest_deliveries WHERE id=?', id); if (!d0) return { skipped: 'gone' };
    const provider = providers.get(d0.channel);
    // no provider configured: keep the delivery QUEUED and let the job retry/dead-letter (visible in operations) instead of burning it
    if (!provider) { const err = new Error(`No provider for channel ${d0.channel}`); err.permanent = true; throw err; }
    if (!(await provider.configured())) throw new Error(`Provider for ${d0.channel} is not configured`);

    // 1) claim: QUEUED|RETRYING -> SENDING under a shared lock on the authorization (a concurrent revoke waits for us)
    const claim = await db.tx(async h => {
      const a = await authOf(h, d0.authorization_id), valid = await distribution.isValidIn(h, a.id, { share: true });
      const d = await h.one('SELECT * FROM guest_deliveries WHERE id=?', id), cur = (await engine.currentIn(h, 'delivery', agg(id))).state;
      if (cur !== 'QUEUED' && cur !== 'RETRYING') return { skipped: cur };
      if (!valid) { await engine.transition('delivery', agg(id), 'CANCELLED', opts(a, { reason: 'authorization no longer valid' }), h); await mirror(h, id, 'CANCELLED'); return { skipped: 'revoked' }; }
      await engine.transition('delivery', agg(id), 'SENDING', opts(a, { ctx: { authorizationValid: true, eventPayload: { channel: d.channel, attempt: d.attempts + 1 } } }), h);
      const n = d.attempts + 1;
      await mirror(h, id, 'SENDING', ',attempts=?,provider=?', n, provider.name);
      await h.run('INSERT INTO delivery_attempts(delivery_id,attempt_no,provider) VALUES(?,?,?)', id, n, provider.name);
      const g = d.guest_invitation_id && await h.one('SELECT g.token,g.name,gi.guest_name FROM guest_invitations gi LEFT JOIN guests g ON g.id=gi.guest_id WHERE gi.id=?', d.guest_invitation_id);
      const e = await h.one('SELECT title,date FROM events WHERE id=?', a.event_id);
      return { a, d: { ...d, attempts: n }, g, e };
    });
    if (claim.skipped) return { skipped: claim.skipped };
    const { a, d, g, e } = claim;
    if (!g || !g.token) return settleFailure(a, d, { message: 'The guest no longer exists', code: 'GUEST_GONE', transient: false });

    // 2) the provider call, outside any transaction
    let res;
    try { res = await provider.send(await compose(d, { ...g, name: g.name || g.guest_name }, e), { baseUrl: baseUrl() }); }
    catch (err) { return settleFailure(a, d, err); }
    return settleSuccess(a, d, provider, g, res.messageId);
  });

  async function settleSuccess(a, d, provider, g, messageId) {
    await db.tx(async h => {
      await engine.transition('delivery', agg(d.id), 'SENT', opts(a, { ctx: { providerMessageId: messageId, eventPayload: { provider: provider.name, messageId } } }), h);
      await mirror(h, d.id, 'SENT', ',provider=?,provider_message_id=?,sent_at=now(),last_error=NULL', provider.name, messageId);
      await h.run("UPDATE delivery_attempts SET status='accepted', provider_message_id=?, finished_at=now() WHERE delivery_id=? AND attempt_no=?", messageId, d.id, d.attempts);
      // the legacy dashboard reads these columns
      await h.run("UPDATE guests SET sent=1" + (d.channel === 'whatsapp' ? ", wa_status='sent', wa_msg_id=?, wa_error=NULL, wa_at=now()" : '') + ' WHERE id=(SELECT guest_id FROM guest_invitations WHERE id=?)', ...(d.channel === 'whatsapp' ? [messageId] : []), d.guest_invitation_id);
      await applyPending(h, d.id);
    });
    return { sent: true };
  }

  async function settleFailure(a, d, err) {
    const unknown = !!err.unknown, transient = !!err.transient, code = err.code || (unknown ? 'UNKNOWN_OUTCOME' : null), msg = String(err.message || err).slice(0, 300);
    let next = null;
    await db.tx(async h => {
      const valid = await distribution.isValidIn(h, a.id, { share: true });
      await engine.transition('delivery', agg(d.id), 'FAILED', opts(a, { reason: msg, ctx: { error: msg, code, eventPayload: { channel: d.channel, attempt: d.attempts, transient, unknown } } }), h);
      await h.run("UPDATE delivery_attempts SET status='failed', error_code=?, error_message=?, transient=?, finished_at=now() WHERE delivery_id=? AND attempt_no=?", code, msg, transient, d.id, d.attempts);
      await h.run('UPDATE guest_deliveries SET last_error=? WHERE id=?', msg, d.id);
      if (unknown) { await mirror(h, d.id, 'FAILED'); return; }                                          // outcome unknown: stop, never resend by itself
      if (transient && d.attempts < MAX_ATTEMPTS && valid) {
        const r = await engine.transition('delivery', agg(d.id), 'RETRYING', opts(a, { ctx: { authorizationValid: true, eventPayload: { attempt: d.attempts + 1 } } }), h);
        await mirror(h, d.id, 'RETRYING');
        const wait = Math.round(BACKOFF_SEC * 2 ** (d.attempts - 1) * (0.8 + Math.random() * 0.4));
        next = (await jobs.enqueue(h, { queue: 'dispatch', type: 'dispatch.send', payload: { deliveryId: d.id }, idempotencyKey: `send:${d.id}:v${r.version}`, runAt: new Date(now() + wait * 1000), tenantId: a.tenant_id, correlationId: `authorization:${a.id}` })).id;
        return;
      }
      await engine.transition('delivery', agg(d.id), 'UNDELIVERABLE', opts(a, { reason: transient ? 'retries exhausted' : msg }), h);
      await mirror(h, d.id, 'UNDELIVERABLE');
      await releaseFallback(h, d, a);
    });
    return { failed: true, code, retry: next };
  }

  // ---------- provider callbacks
  // Verified, deduplicated by the provider's own event key, stored as evidence, then applied to the machine.
  async function ingest(provider, evs) {
    let stored = 0, duplicates = 0;
    for (const x of evs) {
      const row = await db.one('INSERT INTO provider_events(provider,dedupe_key,message_id,status,error,occurred_at) VALUES(?,?,?,?,?,?) ON CONFLICT(provider, dedupe_key) DO NOTHING RETURNING id', provider, String(x.dedupeKey), x.messageId, x.status, x.error || null, x.occurredAt || null);
      if (!row) { duplicates++; continue; }
      stored++; await settleEvent(row.id);
    }
    return { stored, duplicates };
  }
  // Apply one stored event. Returns true when it is finished (applied, ignored or expired), false when it must wait.
  const settleEvent = eventId => db.tx(h => settleOn(h, eventId));
  async function settleOn(h, eventId) {
    const ev = await h.one('SELECT * FROM provider_events WHERE id=? AND processed_at IS NULL FOR UPDATE', eventId); if (!ev) return true;
    const d = ev.message_id && await h.one('SELECT * FROM guest_deliveries WHERE provider=? AND provider_message_id=?', ev.provider, ev.message_id);
    if (!d) return false;                                                                                // the send is not recorded yet: wait
    const a = await authOf(h, d.authorization_id), state = (await engine.currentIn(h, 'delivery', agg(d.id))).state, A = { role: 'provider', id: ev.provider };
    const o = (extra = {}) => opts(a, { actor: A, ...extra }), done = outcome => h.run('UPDATE provider_events SET processed_at=now(), outcome=? WHERE id=?', outcome, ev.id).then(() => true);
    if (ev.status === 'sent') return done('noop');
    if (state === 'SENDING') return false;                                                               // callback outran our own commit: wait
    if (ev.status === 'delivered' || ev.status === 'read') {
      if (state === 'SENT') {
        await engine.transition('delivery', agg(d.id), 'DELIVERED', o({ ctx: { providerEvidenceId: `${ev.provider}:${ev.dedupe_key}`, eventPayload: { provider: ev.provider, messageId: ev.message_id, status: ev.status } } }), h);
        await mirror(h, d.id, 'DELIVERED', ',delivered_at=now()' + (ev.status === 'read' ? ',read_at=now()' : ''));
        await h.run("UPDATE guests SET wa_status=?, wa_at=now() WHERE wa_msg_id=? AND COALESCE(wa_status,'') <> 'failed'", ev.status, ev.message_id);
        await dropFallback(h, d, a); return done('applied');
      }
      if (state === 'DELIVERED') { if (ev.status === 'read') await h.run('UPDATE guest_deliveries SET read_at=COALESCE(read_at, now()) WHERE id=?', d.id); return done(ev.status === 'read' ? 'applied' : 'noop'); }
      return done('ignored_late');                                                                       // delivered after we gave up: kept as evidence, state unchanged
    }
    if (ev.status === 'failed') {
      if (state === 'SENT') {
        await engine.transition('delivery', agg(d.id), 'FAILED', o({ reason: ev.error || 'provider reported failure', ctx: { error: ev.error, eventPayload: { provider: ev.provider, source: 'webhook' } } }), h);
        await engine.transition('delivery', agg(d.id), 'UNDELIVERABLE', o({ reason: ev.error || 'provider reported failure' }), h);
        await mirror(h, d.id, 'UNDELIVERABLE', ',last_error=?', String(ev.error || 'failed').slice(0, 300));
        await h.run("UPDATE guests SET wa_status='failed', wa_error=?, wa_at=now() WHERE wa_msg_id=? AND COALESCE(wa_status,'') NOT IN ('delivered','read')", ev.error, ev.message_id);
        await releaseFallback(h, d, a); return done('applied');
      }
      return done(state === 'DELIVERED' ? 'ignored_late' : 'noop');                                      // statuses only move forward
    }
    return done('noop');
  }
  // right after a send is committed: apply callbacks that arrived first (delivered/read before failed, in provider order)
  const applyPending = async (h, deliveryId) => {
    const d = await h.one('SELECT provider, provider_message_id FROM guest_deliveries WHERE id=?', deliveryId); if (!d || !d.provider_message_id) return;
    for (const p of await h.q("SELECT id FROM provider_events WHERE provider=? AND message_id=? AND processed_at IS NULL ORDER BY (status='failed'), id", d.provider, d.provider_message_id)) await settleOn(h, p.id);
  };

  // ---------- manual sharing: the customer copies the link themselves; we can only record that they say they did (never "delivered")
  async function manualLinks(actor, authorizationId) {
    const a = await db.one('SELECT * FROM distribution_authorizations WHERE id=? AND tenant_id=?', authorizationId, actor.id); if (!a) fail('NOT_FOUND', 'Not found', 404);
    if (!(await distribution.isValid(a.id))) fail('AUTHORIZATION_INVALID', 'تفويض الإرسال لم يعد ساريًا', 409);
    const rows = await db.q("SELECT d.id, d.delivery_status status, gi.guest_name name, g.token FROM guest_deliveries d JOIN guest_invitations gi ON gi.id=d.guest_invitation_id LEFT JOIN guests g ON g.id=gi.guest_id WHERE d.authorization_id=? AND d.channel='manual' AND d.delivery_status IN ('QUEUED','SENT') ORDER BY d.id", a.id);
    return rows.map(r => ({ deliveryId: r.id, name: r.name, status: r.status, link: r.token ? `${baseUrl()}/g/${r.token}` : null }));
  }
  async function markShared(actor, deliveryId) {
    return db.tx(async h => {
      const d = await h.one("SELECT d.*, a.tenant_id FROM guest_deliveries d JOIN distribution_authorizations a ON a.id=d.authorization_id WHERE d.id=? AND d.channel='manual'", deliveryId);
      if (!d || d.tenant_id !== actor.id) fail('NOT_FOUND', 'Not found', 404);
      const a = await authOf(h, d.authorization_id);
      if (!(await distribution.isValidIn(h, a.id, { share: true }))) fail('AUTHORIZATION_INVALID', 'تفويض الإرسال لم يعد ساريًا', 409);
      const cur = (await engine.currentIn(h, 'delivery', agg(d.id))).state; if (cur === 'SENT') return { already: true };
      if (cur !== 'QUEUED') fail('NOT_SHAREABLE', 'هذه الدعوة ليست جاهزة للمشاركة', 409);
      const A = { role: 'system' };
      await engine.transition('delivery', agg(d.id), 'SENDING', { ...opts(a), actor: A, ctx: { authorizationValid: true } }, h);
      await engine.transition('delivery', agg(d.id), 'SENT', { ...opts(a), actor: A, reason: `manually shared by customer:${actor.id}`, ctx: { manual: true, eventPayload: { manual: true } } }, h);
      await mirror(h, d.id, 'SENT', ',provider=?,sent_at=now()', 'manual');
      await h.run('UPDATE guests SET sent=1 WHERE id=(SELECT guest_id FROM guest_invitations WHERE id=?)', d.guest_invitation_id);
      await core.audit(h, { actor: `customer:${actor.id}`, action: 'delivery.manual_shared', entity: 'delivery', entityId: d.id, tenantId: actor.id, correlationId: `authorization:${a.id}` });
      return { ok: true };
    });
  }

  // ---------- views
  const LABEL_ERR = s => String(s || '').slice(0, 160);
  async function deliveries(actor, eventId, { status, channel, limit = 100, offset = 0 } = {}) {
    if (!(await db.one('SELECT 1 x FROM events WHERE id=? AND user_id=?', eventId, actor.id))) fail('NOT_FOUND', 'Not found', 404);
    const where = ['a.event_id=?', 'a.tenant_id=?'], args = [eventId, actor.id];
    if (status) { where.push('d.delivery_status=?'); args.push(String(status)); } if (channel) { where.push('d.channel=?'); args.push(String(channel)); }
    const rows = await db.q(`SELECT d.id, d.channel, d.delivery_status status, d.attempts, d.held, d.provider, d.last_error, d.sent_at, d.delivered_at, d.read_at, d.authorization_id, gi.guest_name name
      FROM guest_deliveries d JOIN distribution_authorizations a ON a.id=d.authorization_id JOIN guest_invitations gi ON gi.id=d.guest_invitation_id WHERE ${where.join(' AND ')} ORDER BY d.id DESC LIMIT ? OFFSET ?`, ...args, Math.min(Number(limit) || 100, 500), Math.max(Number(offset) || 0, 0));
    const sum = await db.q('SELECT d.channel, d.delivery_status status, count(*) c FROM guest_deliveries d JOIN distribution_authorizations a ON a.id=d.authorization_id WHERE a.event_id=? AND a.tenant_id=? GROUP BY 1,2', eventId, actor.id);
    return { rows: rows.map(r => ({ ...r, last_error: LABEL_ERR(r.last_error) })), summary: sum };
  }
  async function timeline(actor, deliveryId) {
    const d = await db.one('SELECT d.*, a.tenant_id FROM guest_deliveries d JOIN distribution_authorizations a ON a.id=d.authorization_id WHERE d.id=?', deliveryId); if (!d || d.tenant_id !== actor.id) fail('NOT_FOUND', 'Not found', 404);
    return { delivery: { id: d.id, channel: d.channel, status: d.delivery_status, attempts: d.attempts }, history: await engine.history('delivery', agg(d.id)),
      attempts: await db.q('SELECT attempt_no,provider,status,error_code,error_message,started_at,finished_at FROM delivery_attempts WHERE delivery_id=? ORDER BY attempt_no', d.id) };
  }

  // ---------- maintenance (runs on every worker tick)
  async function maintain() {
    const out = { stale: 0, events: 0, expired: 0 };
    // a SENDING delivery whose worker died: the provider may or may not have it -> FAILED with an explicit unknown outcome (never auto-resent)
    for (const r of await db.q(`SELECT d.id FROM guest_deliveries d JOIN delivery_attempts t ON t.delivery_id=d.id AND t.attempt_no=d.attempts
        WHERE d.delivery_status='SENDING' AND t.status='sending' AND t.started_at < now() - interval '${STALE_SENDING_SEC} seconds' LIMIT 50`)) {
      await db.tx(async h => {
        const d = await h.one('SELECT * FROM guest_deliveries WHERE id=?', r.id), cur = (await engine.currentIn(h, 'delivery', agg(r.id))).state; if (cur !== 'SENDING') return;
        const a = await authOf(h, d.authorization_id), msg = 'The worker stopped before the provider answered; the message may or may not have been sent';
        await engine.transition('delivery', agg(r.id), 'FAILED', opts(a, { reason: msg, ctx: { error: msg, code: 'UNKNOWN_OUTCOME' } }), h);
        await mirror(h, r.id, 'FAILED', ',last_error=?', msg);
        await h.run("UPDATE delivery_attempts SET status='failed', error_code='UNKNOWN_OUTCOME', error_message=?, transient=false, finished_at=now() WHERE delivery_id=? AND attempt_no=? AND status='sending'", msg, r.id, d.attempts);
        out.stale++;
      });
    }
    // callbacks that waited for the send to be recorded
    for (const p of await db.q("SELECT id, received_at < now() - interval '" + PENDING_EVENT_DAYS + " day' AS old FROM provider_events WHERE processed_at IS NULL ORDER BY id LIMIT 200")) {
      if (await settleEvent(p.id)) out.events++;
      else if (p.old) { await db.run("UPDATE provider_events SET processed_at=now(), outcome='unmatched_expired' WHERE id=? AND processed_at IS NULL", p.id); out.expired++; }
    }
    return out;
  }
  core.onTick(maintain);

  // ---------- operator view
  async function health() {
    const prov = {};
    for (const [ch, p] of Object.entries(providers.byChannel)) prov[ch] = { provider: p.name, configured: await p.configured().catch(() => false), sandbox: !!p.sandbox };
    return { providers: prov, byStatus: await db.q('SELECT channel, delivery_status status, count(*) c FROM guest_deliveries GROUP BY 1,2 ORDER BY 1,2'),
      pendingEvents: (await db.one('SELECT count(*) n FROM provider_events WHERE processed_at IS NULL')).n,
      recentFailures: await db.q("SELECT d.id, d.channel, d.delivery_status status, d.attempts, d.last_error, d.authorization_id FROM guest_deliveries d WHERE d.delivery_status IN ('FAILED','UNDELIVERABLE') ORDER BY d.id DESC LIMIT 20") };
  }

  return { ingest, settleEvent, maintain, manualLinks, markShared, deliveries, timeline, health, providers, MAX_ATTEMPTS };
};
