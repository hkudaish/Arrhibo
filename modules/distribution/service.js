'use strict';
// Distribution Management (Phase 3): the customer's explicit permission to send, kept separate from design approval.
// An authorization binds ONE approved design snapshot + ONE approved guest-list snapshot + channels + timing. From it the
// module creates a batch with one delivery per guest and channel and walks each delivery through the Delivery machine
// (READY -> SCHEDULED/QUEUED) in small background jobs. Actual provider dispatch belongs to Phase 4: a delivery stops at
// QUEUED, and every transition re-checks that the authorization is still valid.
const crypto = require('node:crypto');

module.exports = function createService({ db, core, settings, guests, invitations }) {
  const { engine, events, jobs, WorkflowError } = core;
  const CHANNELS = ['whatsapp', 'sms', 'email', 'manual'], CHUNK = 50;   // manual = the customer shares each guest's link themselves
  const SENDABLE_DONE = ['CANCELLED', 'EXPIRED', 'UNDELIVERABLE', 'FAILED'];       // earlier deliveries in these states may be sent again
  const UNSENT = ['NOT_PREPARED', 'READY', 'SCHEDULED', 'QUEUED', 'RETRYING'];     // revocation cancels these; SENDING/SENT stay as history
  const SYS = { role: 'system' };
  const fail = (code, msg, status = 400, detail) => { throw new WorkflowError(code, msg, status, detail); };
  const aggregate = id => `gd:${id}`;

  const ownEvent = async (h, actor, eventId, lock) => {
    if (!actor || actor.role !== 'customer') fail('FORBIDDEN', 'Only the event owner authorizes distribution', 403);
    const e = await h.one(`SELECT * FROM events WHERE id=? AND user_id=? ${lock ? 'FOR UPDATE' : ''}`, eventId, actor.id); if (!e) fail('NOT_FOUND', 'Event not found', 404); return e;
  };

  // ---------- who would receive what
  async function plan(h, snapshot, versionId, channels, fallback = false) {
    const done = await h.q('SELECT gi.guest_id, d.channel FROM guest_deliveries d JOIN guest_invitations gi ON gi.id=d.guest_invitation_id JOIN distribution_authorizations a ON a.id=d.authorization_id WHERE a.version_id=? AND d.delivery_status <> ALL(?::text[])', versionId, SENDABLE_DONE);
    const taken = new Set(done.map(r => `${r.guest_id}:${r.channel}`)), per = {}, items = [];
    for (const ch of channels) {
      const s = { eligible: 0, noContact: 0, alreadyQueued: 0 };
      for (const g of snapshot.content) {
        const addr = ch === 'email' ? g.email : ch === 'manual' ? 'link' : g.phone;
        if (!addr) { s.noContact++; continue; }
        if (taken.has(`${g.id}:${ch}`)) { s.alreadyQueued++; continue; }
        // fallback: the SMS of a guest who also gets a WhatsApp message is held until that WhatsApp message has failed
        const held = !!(fallback && ch === 'sms' && channels.includes('whatsapp') && g.phone && !taken.has(`${g.id}:whatsapp`));
        s.eligible++; if (held) s.held = (s.held || 0) + 1; items.push({ guest_id: g.id, name: g.name, channel: ch, address: addr, held });
      }
      per[ch] = s;
    }
    return { per, items, guests: new Set(items.map(i => i.guest_id)).size };
  }
  async function estimate(per) {
    const S = await settings(), unit = { whatsapp: S.channelPriceWhatsapp, sms: S.channelPriceSms, email: S.channelPriceEmail };
    const lines = Object.entries(per).map(([channel, s]) => ({ channel, count: s.eligible, unit: unit[channel] || 0, subtotal: Math.round(s.eligible * (unit[channel] || 0) * 100) / 100 }));
    return { currency: 'SAR', lines, total: Math.round(lines.reduce((n, l) => n + l.subtotal, 0) * 100) / 100, note: per.sms && per.sms.held ? 'تقديري — رسائل SMS الاحتياطية تُرسل فقط لمن تفشل رسالة واتساب له، فالتكلفة الفعلية قد تكون أقل' : 'تقديري — يُحسب على الرسائل المؤهلة للإرسال' };
  }

  // The authorization is valid only while it is active AND the design approval it rests on still stands.
  async function isValidIn(h, authId, { share = false } = {}) {
    const a = await h.one(`SELECT status, version_id FROM distribution_authorizations WHERE id=? ${share ? 'FOR SHARE' : ''}`, authId);
    return !!a && a.status === 'active' && (await engine.currentIn(h, 'approval', a.version_id)).state === 'CUSTOMER_APPROVED';
  }

  const isValid = (h, id, o) => isValidIn(h, id, o);
  // ---------- the review screen
  async function review(actor, eventId) {
    const e = await ownEvent(db, actor, eventId), design = await invitations.approvedDesign(eventId), snap = await guests.latestSnapshot(eventId), currentHash = await guests.currentHash(eventId);
    const listState = !snap ? 'none' : snap.content_hash === currentHash ? 'approved' : 'changed';
    const blockers = []; if (!e.paid) blockers.push('أكمل الدفع لتفعيل المناسبة'); if (!design || !design.valid) blockers.push('اعتمد تصميم الدعوة أولاً'); if (listState === 'none') blockers.push('اعتمد قائمة المدعوين أولاً'); if (listState === 'changed') blockers.push('تغيّرت القائمة بعد اعتمادها — اعتمدها من جديد');
    let counts = null, price = null;
    if (design && snap) { const p = await plan(db, snap, design.versionId, CHANNELS); counts = p.per; price = await estimate(p.per); }
    return { event: { id: e.id, title: e.title }, design, list: snap && { id: snap.id, versionNo: snap.version_no, contentHash: snap.content_hash, guestCount: snap.guest_count, peopleCount: snap.people_count, approvedAt: snap.approved_at, state: listState },
      channels: CHANNELS, counts, unitPrices: price && Object.fromEntries(price.lines.map(l => [l.channel, l.unit])), blockers, ready: !blockers.length, authorizations: await list(actor, eventId) };
  }
  async function list(actor, eventId) {
    await ownEvent(db, actor, eventId);
    const auths = await db.q(`SELECT a.id,a.status,a.mode,a.scheduled_at,a.channels,a.recipients,a.cost_estimate,a.fallback,a.authorized_at,a.revoked_at,a.revoke_reason,v.version_no AS design_version,s.version_no AS list_version
      FROM distribution_authorizations a JOIN invitation_versions v ON v.id=a.version_id JOIN guest_list_snapshots s ON s.id=a.list_snapshot_id WHERE a.event_id=? ORDER BY a.id DESC`, eventId);
    for (const a of auths) {
      a.batches = await db.q('SELECT id,status,scheduled_at,recipient_count FROM distribution_batches WHERE authorization_id=? ORDER BY id', a.id);
      a.progress = Object.fromEntries((await db.q('SELECT delivery_status s, count(*) c FROM guest_deliveries WHERE authorization_id=? GROUP BY delivery_status', a.id)).map(r => [r.s, r.c]));
    }
    return auths;
  }

  // ---------- authorize
  async function authorize(actor, eventId, body, meta = {}) {
    const channels = [...new Set(Array.isArray(body.channels) ? body.channels : [])].sort();
    if (!channels.length || channels.some(c => !CHANNELS.includes(c))) fail('BAD_CHANNELS', 'اختر قناة إرسال واحدة على الأقل');
    const fallback = !!body.fallback && channels.includes('whatsapp') && channels.includes('sms');    // SMS only if WhatsApp fails
    const mode = body.mode === 'scheduled' ? 'scheduled' : 'now'; let at = null;
    if (mode === 'scheduled') { at = new Date(body.scheduledAt); if (isNaN(at) || at.getTime() < Date.now() + 60e3 || at.getTime() > Date.now() + 400 * 864e5) fail('BAD_SCHEDULE', 'اختر موعداً صالحاً في المستقبل'); }
    return db.tx(async h => {
      const e = await ownEvent(h, actor, eventId, true); if (!e.paid) fail('NOT_PAID', 'أكمل الدفع لتفعيل المناسبة', 402);
      const design = await invitations.approvedDesign(eventId); if (!design || !design.valid) fail('DESIGN_NOT_APPROVED', 'لا يوجد تصميم معتمد ساري', 409);
      if (String(body.designHash || '') !== design.contentHash) fail('DESIGN_CHANGED', 'تغيّر التصميم المعتمد بعد مراجعتك — أعد المراجعة', 409);
      const snap = await guests.latestSnapshot(eventId); if (!snap) fail('LIST_NOT_APPROVED', 'اعتمد قائمة المدعوين أولاً', 409);
      if (snap.content_hash !== await guests.currentHash(eventId) || String(body.listHash || '') !== snap.content_hash) fail('LIST_CHANGED', 'تغيّرت قائمة المدعوين بعد اعتمادها — اعتمدها من جديد', 409);
      const key = crypto.createHash('sha256').update(JSON.stringify([eventId, design.snapshotId, snap.id, channels, mode, at && at.toISOString(), fallback])).digest('hex');
      const dup = await h.one("SELECT id FROM distribution_authorizations WHERE idempotency_key=? AND status='active'", key);
      if (dup) return { authorizationId: dup.id, batchId: (await h.one('SELECT id FROM distribution_batches WHERE authorization_id=? ORDER BY id LIMIT 1', dup.id)).id, replayed: true };
      const p = await plan(h, snap, design.versionId, channels, fallback); if (!p.items.length) fail('NOTHING_TO_SEND', 'لا يوجد مستلمون مؤهلون للإرسال (قد تكون الدعوات أُرسلت مسبقاً أو تنقص وسائل التواصل)', 422, p.per);
      const cost = await estimate(p.per);
      const aid = await h.ins(`INSERT INTO distribution_authorizations(event_id,tenant_id,invitation_id,version_id,design_snapshot_id,list_snapshot_id,channels,mode,scheduled_at,recipients,cost_estimate,idempotency_key,authorized_by,ip,user_agent,session_ref,fallback)
        VALUES(?,?,?,?,?,?,?::jsonb,?,?,?::jsonb,?::jsonb,?,?,?,?,?,?)`, eventId, actor.id, design.invitationId, design.versionId, design.snapshotId, snap.id, JSON.stringify(channels), mode, at && at.toISOString(), JSON.stringify(p.per), JSON.stringify(cost), key,
        `customer:${actor.id}`, meta.ip || null, String(meta.ua || '').slice(0, 200) || null, meta.sessionRef || null, fallback);
      const bid = await h.ins('INSERT INTO distribution_batches(authorization_id,event_id,status,scheduled_at,recipient_count) VALUES(?,?,?,?,?)', aid, eventId, 'preparing', at && at.toISOString(), p.items.length);
      // set-based inserts: hundreds of guests must not mean thousands of round-trips
      const gl = [...new Map(p.items.map(i => [i.guest_id, { id: i.guest_id, name: i.name }])).values()];
      await h.run('INSERT INTO guest_invitations(invitation_id,guest_id,guest_name) SELECT ?, x.id, x.name FROM jsonb_to_recordset(?::jsonb) AS x(id int, name text) ON CONFLICT(invitation_id, guest_id) DO NOTHING', design.invitationId, JSON.stringify(gl));
      await h.run('INSERT INTO guest_deliveries(batch_id,authorization_id,guest_invitation_id,channel,address,held) SELECT ?, ?, gi.id, x.channel, x.address, x.held FROM jsonb_to_recordset(?::jsonb) AS x(guest_id int, channel text, address text, held boolean) JOIN guest_invitations gi ON gi.invitation_id=? AND gi.guest_id=x.guest_id', bid, aid, JSON.stringify(p.items), design.invitationId);
      await jobs.enqueue(h, { queue: 'distribution', type: 'distribution.prepare', payload: { batchId: bid }, idempotencyKey: `prep:${bid}:0`, tenantId: actor.id, correlationId: `authorization:${aid}` });
      await events.emit(h, { type: 'DistributionAuthorized', aggregateType: 'distribution', aggregateId: aid, tenantId: actor.id, correlationId: `authorization:${aid}`, actor: `customer:${actor.id}`,
        payload: { eventId, mode, scheduledAt: at, channels, fallback, recipients: p.items.length, designSnapshotId: design.snapshotId, listSnapshotId: snap.id, batchId: bid } });
      await core.audit(h, { actor: `customer:${actor.id}`, action: 'distribution.authorized', entity: 'distribution', entityId: aid, detail: { eventId, mode, channels, fallback, recipients: p.items.length }, tenantId: actor.id, correlationId: `authorization:${aid}` });
      return { authorizationId: aid, batchId: bid, recipients: p.items.length, replayed: false };
    });
  }

  // "Return for changes": the customer declines to send; recorded, nothing is created.
  async function returnForChanges(actor, eventId, comment) {
    await ownEvent(db, actor, eventId); const c = String(comment || '').trim().slice(0, 1000); if (!c) fail('REASON_REQUIRED', 'اكتب ما يجب تعديله');
    await core.audit(db, { actor: `customer:${actor.id}`, action: 'distribution.returned', entity: 'event', entityId: eventId, detail: { comment: c }, tenantId: actor.id, correlationId: `event:${eventId}` });
    return { ok: true };
  }

  // ---------- revoke / cancel
  async function revokeIn(h, actor, aid, reason) {
    const a = await h.one('SELECT * FROM distribution_authorizations WHERE id=? FOR UPDATE', aid); if (!a) fail('NOT_FOUND', 'Authorization not found', 404);
    if (actor.role === 'customer' && actor.id !== a.tenant_id) fail('NOT_FOUND', 'Authorization not found', 404);
    if (a.status === 'revoked') return { already: true };
    if (actor.role !== 'system' && !String(reason || '').trim()) fail('REASON_REQUIRED', 'اكتب سبب الإلغاء');
    const tag = actor.id != null ? `${actor.role}:${actor.id}` : actor.role;
    await h.run("UPDATE distribution_authorizations SET status='revoked', revoked_at=now(), revoked_by=?, revoke_reason=? WHERE id=?", tag, String(reason || '').slice(0, 500), aid);
    const batches = await h.q("UPDATE distribution_batches SET status='cancelled' WHERE authorization_id=? AND status<>'cancelled' RETURNING id", aid);
    for (const b of batches) { await jobs.cancelByKeyPrefix(`prep:${b.id}:`, h); await jobs.cancelByKeyPrefix(`rel:${b.id}`, h); }
    await jobs.enqueue(h, { queue: 'distribution', type: 'distribution.cancel', payload: { authorizationId: aid }, idempotencyKey: `cancel:${aid}:0`, tenantId: a.tenant_id, correlationId: `authorization:${aid}` });
    await events.emit(h, { type: 'DistributionAuthorizationRevoked', aggregateType: 'distribution', aggregateId: aid, tenantId: a.tenant_id, correlationId: `authorization:${aid}`, actor: tag, payload: { reason: reason || null, eventId: a.event_id } });
    await core.audit(h, { actor: tag, action: 'distribution.revoked', entity: 'distribution', entityId: aid, detail: { reason }, tenantId: a.tenant_id, correlationId: `authorization:${aid}` });
    if (actor.role !== 'customer') await h.run('INSERT INTO notifications(user_id,kind,ref,text) VALUES(?,?,?,?)', a.tenant_id, 'distribution_revoked', String(aid), `أُوقف تفويض الإرسال: ${reason || 'تم إلغاء اعتماد التصميم'}`);
    return { revoked: true };
  }
  const revoke = (actor, aid, reason) => db.tx(h => revokeIn(h, actor, aid, reason));

  // Another module's fact, handled here: when a design approval is revoked, every authorization built on it stops.
  events.subscribe('distribution:design-approval-revoked', ['CustomerApprovalRevoked'], async (ev, h) => {
    for (const a of await h.q("SELECT id FROM distribution_authorizations WHERE version_id=? AND status='active'", Number(ev.aggregate_id))) await revokeIn(h, SYS, a.id, 'تم إلغاء اعتماد التصميم');
  });

  // ---------- background jobs (chunked so a large batch never needs one long request)
  // Move one delivery forward under a shared lock on its authorization: a concurrent revoke waits for us, and we never advance a revoked one.
  async function advance(d, a, target) {
    return db.tx(async h => {
      if (!(await isValid(h, a.id, { share: true }))) return 'invalid';
      const agg = aggregate(d.id), opts = ctx => ({ actor: SYS, ctx, tenantId: a.tenant_id, correlationId: `authorization:${a.id}` });
      let cur = (await engine.currentIn(h, 'delivery', agg)).state;
      if (cur === 'NOT_PREPARED') { await engine.transition('delivery', agg, 'READY', opts({}), h); cur = 'READY'; }
      if (cur === 'READY' && target !== 'READY') { await engine.transition('delivery', agg, target, opts({ authorizationValid: true }), h); cur = target; }
      else if (cur === 'SCHEDULED' && target === 'QUEUED') { await engine.transition('delivery', agg, 'QUEUED', opts({ authorizationValid: true }), h); cur = 'QUEUED'; }
      await h.run('UPDATE guest_deliveries SET delivery_status=? WHERE id=?', cur, d.id);
      return cur;
    });
  }
  const batchAuth = async batchId => { const b = await db.one('SELECT * FROM distribution_batches WHERE id=?', batchId); return b && { b, a: await db.one('SELECT * FROM distribution_authorizations WHERE id=?', b.authorization_id) }; };
  const chain = (job, batchId, type, prefix, extra = {}) => jobs.enqueue(db, { queue: 'distribution', type, payload: { batchId, ...extra }, idempotencyKey: `${prefix}:${batchId}:${job.id}`, tenantId: job.tenant_id, correlationId: job.correlation_id });

  jobs.defineQueue('distribution', { concurrency: 4 });
  jobs.handle('distribution.prepare', async job => {
    const x = await batchAuth(job.payload.batchId); if (!x || x.b.status === 'cancelled' || x.a.status !== 'active') return { skipped: true };
    const immediate = x.a.mode === 'now' || x.b.kind === 'reminder', target = immediate ? 'QUEUED' : 'SCHEDULED';   // a reminder always goes out now, under the same authorization
    for (const d of await db.q("SELECT id, held FROM guest_deliveries WHERE batch_id=? AND (delivery_status='NOT_PREPARED' OR (delivery_status='READY' AND NOT held)) ORDER BY id LIMIT ?", x.b.id, CHUNK)) if (await advance(d, x.a, d.held ? 'READY' : target) === 'invalid') return { stopped: 'authorization no longer valid' };
    const left = (await db.one("SELECT count(*) n FROM guest_deliveries WHERE batch_id=? AND (delivery_status='NOT_PREPARED' OR (delivery_status='READY' AND NOT held))", x.b.id)).n;
    if (left) { await chain(job, x.b.id, 'distribution.prepare', 'prep'); return { more: left }; }
    await db.run("UPDATE distribution_batches SET status=? WHERE id=? AND status='preparing'", immediate ? 'queued' : 'scheduled', x.b.id);
    if (!immediate) await jobs.enqueue(db, { queue: 'distribution', type: 'distribution.release', payload: { batchId: x.b.id }, idempotencyKey: `rel:${x.b.id}`, runAt: x.a.scheduled_at, tenantId: x.a.tenant_id, correlationId: `authorization:${x.a.id}` });
    return { prepared: true };
  });
  jobs.handle('distribution.release', async job => {
    const x = await batchAuth(job.payload.batchId); if (!x || x.b.status === 'cancelled' || x.a.status !== 'active') return { skipped: true };
    for (const d of await db.q("SELECT id FROM guest_deliveries WHERE batch_id=? AND delivery_status='SCHEDULED' ORDER BY id LIMIT ?", x.b.id, CHUNK)) if (await advance(d, x.a, 'QUEUED') === 'invalid') return { stopped: 'authorization no longer valid' };
    const left = (await db.one("SELECT count(*) n FROM guest_deliveries WHERE batch_id=? AND delivery_status='SCHEDULED'", x.b.id)).n;
    if (left) { await chain(job, x.b.id, 'distribution.release', 'rel'); return { more: left }; }
    await db.run("UPDATE distribution_batches SET status='queued' WHERE id=? AND status='scheduled'", x.b.id); return { released: true };
  });
  jobs.handle('distribution.cancel', async job => {
    const aid = job.payload.authorizationId, a = await db.one('SELECT * FROM distribution_authorizations WHERE id=?', aid); if (!a) return { skipped: true };
    for (const d of await db.q('SELECT id FROM guest_deliveries WHERE authorization_id=? AND delivery_status = ANY(?::text[]) ORDER BY id LIMIT ?', aid, UNSENT, CHUNK)) {
      await db.tx(async h => {
        const cur = (await engine.currentIn(h, 'delivery', aggregate(d.id))).state;
        if (UNSENT.includes(cur)) await engine.transition('delivery', aggregate(d.id), 'CANCELLED', { actor: SYS, reason: 'authorization revoked', tenantId: a.tenant_id, correlationId: `authorization:${aid}` }, h);
        await h.run("UPDATE guest_deliveries SET delivery_status='CANCELLED' WHERE id=? AND delivery_status = ANY(?::text[])", d.id, UNSENT);
      });
    }
    const left = (await db.one('SELECT count(*) n FROM guest_deliveries WHERE authorization_id=? AND delivery_status = ANY(?::text[])', aid, UNSENT)).n;
    if (left) { await jobs.enqueue(db, { queue: 'distribution', type: 'distribution.cancel', payload: { authorizationId: aid }, idempotencyKey: `cancel:${aid}:${job.id}`, tenantId: a.tenant_id }); return { more: left }; }
    return { cancelled: true };
  });

  // ---------- admin
  const adminList = () => db.q(`SELECT a.id,a.status,a.mode,a.scheduled_at,a.channels,a.authorized_at,a.revoke_reason,e.title,u.name AS customer,u.phone,
      (SELECT count(*) FROM guest_deliveries d WHERE d.authorization_id=a.id) AS deliveries, (SELECT count(*) FROM guest_deliveries d WHERE d.authorization_id=a.id AND d.delivery_status='QUEUED') AS queued,
      (SELECT count(*) FROM guest_deliveries d WHERE d.authorization_id=a.id AND d.delivery_status='CANCELLED') AS cancelled
    FROM distribution_authorizations a JOIN events e ON e.id=a.event_id JOIN users u ON u.id=a.tenant_id ORDER BY a.id DESC LIMIT 100`);

  return { review, list, authorize, returnForChanges, revoke, isValid: (id) => isValid(db, id), isValidIn, adminList, estimate, plan };
};
