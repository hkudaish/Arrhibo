'use strict';
// Guest Management (Phase 3): guest records, groups, import with validation and duplicate detection, bulk edits, and the
// versioned, immutable guest-list snapshot the customer approves. Owns `guests`, `guest_groups`, `guest_list_snapshots`.
const rules = require('./rules');
const parse = require('./parse');

module.exports = function createService({ db, core, normPhone, rnd }) {
  const { events, WorkflowError } = core;
  const fail = (code, msg, status = 400, detail) => { throw new WorkflowError(code, msg, status, detail); };
  // statuses in which a guest still has a delivery that has not finished or been cancelled
  const LIVE = ['NOT_PREPARED', 'READY', 'SCHEDULED', 'QUEUED', 'SENDING', 'RETRYING'];

  async function ownEvent(h, actor, eventId, { lock = false } = {}) {
    if (!actor || actor.role !== 'customer') fail('FORBIDDEN', 'Only the event owner manages guests', 403);
    const e = await h.one(`SELECT * FROM events WHERE id=? AND user_id=? ${lock ? 'FOR UPDATE' : ''}`, eventId, actor.id);
    if (!e) fail('NOT_FOUND', 'Event not found', 404);
    return e;
  }
  const writable = e => { if (!e.paid) fail('NOT_PAID', 'أكمل الدفع لتفعيل المناسبة', 402); };
  const opts = e => ({ normPhone, maxCompanions: e.max_companions ?? 10 });
  const groupId = async (h, eventId, name) => {
    if (!name) return null;
    return (await h.one('SELECT id FROM guest_groups WHERE event_id=? AND name=?', eventId, name))?.id
      ?? await h.ins('INSERT INTO guest_groups(event_id,name) VALUES(?,?) ON CONFLICT(event_id,name) DO UPDATE SET name=EXCLUDED.name', eventId, name);
  };
  const guestsOf = (h, eventId) => h.q('SELECT g.id,g.name,g.phone,g.email,g.companions,g.group_id,gr.name AS "group",g.token FROM guests g LEFT JOIN guest_groups gr ON gr.id=g.group_id WHERE g.event_id=? ORDER BY g.id', eventId);

  // ---------- the list as the customer sees it
  async function view(actor, eventId, { q = '', group = '' } = {}) {
    const e = await ownEvent(db, actor, eventId);
    const all = await guestsOf(db, eventId), groups = await db.q('SELECT id,name FROM guest_groups WHERE event_id=? ORDER BY name', eventId);
    const keyCount = new Map(); all.forEach(g => rules.keysOf(g).forEach(k => keyCount.set(k, (keyCount.get(k) || 0) + 1)));
    const decorated = all.map(g => { const c = rules.clean(g, opts(e)); return { ...g, issues: c.issues.filter(i => i.level === 'error'), duplicate: rules.keysOf(g).some(k => keyCount.get(k) > 1) }; });
    const needle = String(q).trim().toLowerCase();
    const shown = decorated.filter(g => (!group || String(g.group_id) === String(group) || (group === 'none' && !g.group_id)) && (!needle || [g.name, g.phone, g.email].join(' ').toLowerCase().includes(needle)));
    const content = rules.listContent(all), hash = rules.listHash(content), snap = await latestMeta(db, eventId);
    return {
      event: { id: e.id, title: e.title, quota: e.quota, maxCompanions: e.max_companions, paid: !!e.paid }, guests: shown, groups,
      summary: { total: all.length, people: all.reduce((n, g) => n + 1 + g.companions, 0), invalid: decorated.filter(g => g.issues.length).length, duplicates: decorated.filter(g => g.duplicate).length, quotaLeft: Math.max(e.quota - all.length, 0) },
      approval: { currentHash: hash, latest: snap, state: !snap ? 'none' : snap.contentHash === hash ? 'approved' : 'changed' },
    };
  }
  const latestMeta = async (h, eventId) => { const s = await h.one('SELECT id,version_no,content_hash,guest_count,people_count,approved_at FROM guest_list_snapshots WHERE event_id=? ORDER BY version_no DESC LIMIT 1', eventId); return s && { id: s.id, versionNo: s.version_no, contentHash: s.content_hash, guestCount: s.guest_count, peopleCount: s.people_count, approvedAt: s.approved_at }; };

  // ---------- single guest
  async function addGuest(actor, eventId, body) {
    return db.tx(async h => {
      const e = await ownEvent(h, actor, eventId, { lock: true }); writable(e);
      if ((await h.one('SELECT count(*) c FROM guests WHERE event_id=?', eventId)).c >= e.quota) fail('QUOTA', `بلغت الحد الأقصى للضيوف (${e.quota})`, 402);
      const c = rules.clean(body, opts(e)), errs = c.issues.filter(i => i.level === 'error'); if (errs.length) fail('INVALID', errs.map(x => x.msg).join('، '), 422, errs);
      const dup = rules.duplicates([c], await guestsOf(h, eventId))[0]; if (dup && !body.allowDuplicate) fail('DUPLICATE', `هذا الجوال/البريد مسجّل مسبقاً للضيف «${dup.name}»`, 409, dup);
      const id = await h.ins('INSERT INTO guests(event_id,name,phone,email,companions,group_id,token) VALUES(?,?,?,?,?,?,?)', eventId, c.name, c.phone, c.email || null, c.companions, await groupId(h, eventId, c.group), rnd(9));
      return { id };
    });
  }
  async function updateGuest(actor, gid, body) {
    return db.tx(async h => {
      const g = await h.one('SELECT * FROM guests WHERE id=?', gid); if (!g) fail('NOT_FOUND', 'Guest not found', 404);
      const e = await ownEvent(h, actor, g.event_id); writable(e);
      const c = rules.clean({ ...g, ...body, group: body.group !== undefined ? body.group : undefined }, opts(e)); const errs = c.issues.filter(i => i.level === 'error'); if (errs.length) fail('INVALID', errs.map(x => x.msg).join('، '), 422, errs);
      const gidNew = body.group !== undefined ? await groupId(h, g.event_id, c.group) : g.group_id;
      await h.run('UPDATE guests SET name=?,phone=?,email=?,companions=?,group_id=? WHERE id=?', c.name, c.phone, c.email || null, c.companions, gidNew, gid);
      return { ok: true };
    });
  }
  // A guest with a delivery still in progress must not vanish: the customer revokes the distribution first.
  const inFlight = (h, ids) => h.one('SELECT 1 x FROM guest_deliveries d JOIN guest_invitations gi ON gi.id=d.guest_invitation_id WHERE gi.guest_id = ANY(?::int[]) AND d.delivery_status = ANY(?::text[]) LIMIT 1', ids, LIVE);
  async function bulk(actor, eventId, { ids, action, value }) {
    ids = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger))].slice(0, 2000); if (!ids.length) fail('NO_SELECTION', 'اختر ضيفاً واحداً على الأقل');
    return db.tx(async h => {
      const e = await ownEvent(h, actor, eventId, { lock: true }); writable(e);
      const mine = (await h.q('SELECT id FROM guests WHERE event_id=? AND id = ANY(?::int[])', eventId, ids)).map(r => r.id); // ids from other events are ignored
      if (action === 'set_group') { const gid = await groupId(h, eventId, rules.text(value, 40)); await h.run('UPDATE guests SET group_id=? WHERE id = ANY(?::int[])', gid, mine); }
      else if (action === 'set_companions') { const n = Math.min(Math.max(parseInt(value, 10) || 0, 0), e.max_companions ?? 10); await h.run('UPDATE guests SET companions=? WHERE id = ANY(?::int[])', n, mine); }
      else if (action === 'delete') { if (await inFlight(h, mine)) fail('IN_FLIGHT', 'لبعض الضيوف دعوات قيد الإرسال — ألغِ التفويض أولاً', 409); await h.run('DELETE FROM guests WHERE id = ANY(?::int[])', mine); }
      else fail('BAD_ACTION', 'إجراء غير معروف');
      return { affected: mine.length };
    });
  }
  const canDelete = async guestId => !(await inFlight(db, [guestId]));

  // ---------- groups
  async function groupOp(actor, eventId, op, { id, name } = {}) {
    return db.tx(async h => {
      const e = await ownEvent(h, actor, eventId); const nm = rules.text(name, 40);
      if (op === 'create') { if (!nm) fail('INVALID', 'اسم المجموعة مطلوب'); return { id: await groupId(h, e.id, nm) }; }
      const g = await h.one('SELECT id FROM guest_groups WHERE id=? AND event_id=?', id, e.id); if (!g) fail('NOT_FOUND', 'Group not found', 404);
      if (op === 'rename') { if (!nm) fail('INVALID', 'اسم المجموعة مطلوب'); try { await h.run('UPDATE guest_groups SET name=? WHERE id=?', nm, g.id); } catch (x) { if (x.code === '23505') fail('DUPLICATE', 'يوجد مجموعة بنفس الاسم', 409); throw x; } return { ok: true }; }
      await h.run('DELETE FROM guest_groups WHERE id=?', g.id); return { ok: true };       // guests keep existing, just ungrouped
    });
  }

  // ---------- import: preview never writes; commit re-validates everything it is given
  function readFile(body) {
    try {
      if (typeof body.csv === 'string') return parse.toRows(parse.parseCsv(body.csv));
      if (typeof body.data === 'string') {
        const buf = Buffer.from(body.data, 'base64'); if (!buf.length || buf.length > 900 * 1024) fail('FILE', 'الملف فارغ أو كبير جداً (الحد 900 كيلوبايت)');
        const isZip = buf[0] === 0x50 && buf[1] === 0x4b; return parse.toRows(isZip ? parse.parseXlsx(buf) : parse.parseCsv(buf.toString('utf8')));
      }
    } catch (x) { if (x instanceof parse.ParseError) fail('FILE', x.message, 422); throw x; }
    fail('FILE', 'لم يصل ملف');
  }
  function classify(rows, e, existing) {
    const cleaned = rows.map(r => ({ r, c: rules.clean(r, opts(e)) })), dups = rules.duplicates(cleaned.map(x => x.c), existing);
    return cleaned.map(({ r, c }, i) => ({ line: r.line ?? i + 1, name: c.name, phone: c.phone || String(r.phone || ''), email: c.email || String(r.email || ''), companions: c.companions, group: c.group,
      status: c.issues.some(x => x.level === 'error') ? 'invalid' : dups[i] ? 'duplicate' : 'ok', issues: c.issues, duplicateOf: dups[i] && dups[i].name }));
  }
  async function importPreview(actor, eventId, body) {
    const e = await ownEvent(db, actor, eventId), rows = readFile(body);
    if (!rows.length) fail('FILE', 'لا توجد صفوف في الملف', 422); if (rows.length > parse.MAX_ROWS) fail('FILE', `الحد الأقصى ${parse.MAX_ROWS} صف`, 422);
    const out = classify(rows, e, await guestsOf(db, eventId)), count = s => out.filter(x => x.status === s).length;
    const have = (await db.one('SELECT count(*) c FROM guests WHERE event_id=?', eventId)).c;
    return { rows: out, summary: { total: out.length, ok: count('ok'), invalid: count('invalid'), duplicate: count('duplicate'), quotaLeft: Math.max(e.quota - have, 0) } };
  }
  async function importCommit(actor, eventId, { rows, includeDuplicates }) {
    if (!Array.isArray(rows) || !rows.length || rows.length > parse.MAX_ROWS) fail('FILE', 'لا توجد صفوف للاستيراد');
    return db.tx(async h => {
      const e = await ownEvent(h, actor, eventId, { lock: true }); writable(e);
      const existing = await guestsOf(h, eventId), res = { added: 0, invalid: 0, duplicates: 0, overQuota: 0 };
      let have = existing.length;
      for (const row of classify(rows.map(r => ({ line: r.line, name: r.name, phone: r.phone, email: r.email, companions: r.companions, group: r.group })), e, existing)) {
        if (row.status === 'invalid') { res.invalid++; continue; }
        if (row.status === 'duplicate' && !includeDuplicates) { res.duplicates++; continue; }
        if (have >= e.quota) { res.overQuota++; continue; }
        await h.run('INSERT INTO guests(event_id,name,phone,email,companions,group_id,token) VALUES(?,?,?,?,?,?,?)', eventId, row.name, row.phone, row.email || null, row.companions, await groupId(h, eventId, row.group), rnd(9));
        have++; res.added++;
      }
      return res;
    });
  }

  // ---------- approval: freeze the exact list the customer reviewed
  async function approve(actor, eventId, listHash, meta = {}) {
    return db.tx(async h => {
      const e = await ownEvent(h, actor, eventId, { lock: true }); writable(e);
      const guests = await guestsOf(h, eventId); if (!guests.length) fail('EMPTY', 'أضف ضيوفاً قبل اعتماد القائمة', 422);
      const problems = guests.map(g => ({ id: g.id, name: g.name, msgs: rules.clean(g, opts(e)).issues.filter(i => i.level === 'error').map(i => i.msg) })).filter(p => p.msgs.length);
      if (problems.length) fail('LIST_INVALID', `${problems.length} ضيف ببيانات غير صالحة — صحّحها أو احذفها أولاً`, 422, problems);
      const content = rules.listContent(guests), hash = rules.listHash(content);
      if (String(listHash || '') !== hash) fail('LIST_CHANGED', 'تغيّرت القائمة بعد أن راجعتها — أعد المراجعة ثم اعتمدها', 409);
      const last = await h.one('SELECT id,version_no,content_hash FROM guest_list_snapshots WHERE event_id=? ORDER BY version_no DESC LIMIT 1', eventId);
      if (last && last.content_hash === hash) return { snapshotId: last.id, versionNo: last.version_no, replayed: true };     // same list approved twice = same snapshot
      const no = (last ? last.version_no : 0) + 1, people = guests.reduce((n, g) => n + 1 + g.companions, 0);
      const id = await h.ins('INSERT INTO guest_list_snapshots(event_id,version_no,content,content_hash,guest_count,people_count,customer_id,method,ip,user_agent,session_ref) VALUES(?,?,?::jsonb,?,?,?,?,?,?,?,?)',
        eventId, no, JSON.stringify(content), hash, guests.length, people, actor.id, 'authenticated_session', meta.ip || null, String(meta.ua || '').slice(0, 200) || null, meta.sessionRef || null);
      const ev = { aggregateType: 'guest_list', aggregateId: id, aggregateVersion: no, tenantId: actor.id, correlationId: `event:${eventId}`, actor: `customer:${actor.id}`, payload: { eventId, versionNo: no, guestCount: guests.length, contentHash: hash } };
      await events.emit(h, { type: 'GuestListValidated', ...ev }); await events.emit(h, { type: 'GuestListApproved', ...ev });
      await core.audit(h, { actor: `customer:${actor.id}`, action: 'guest_list.approved', entity: 'guest_list', entityId: id, detail: { eventId, versionNo: no, guestCount: guests.length }, tenantId: actor.id, correlationId: `event:${eventId}` });
      return { snapshotId: id, versionNo: no, replayed: false };
    });
  }
  async function snapshots(actor, eventId) { await ownEvent(db, actor, eventId); return db.q('SELECT id,version_no,content_hash,guest_count,people_count,approved_at FROM guest_list_snapshots WHERE event_id=? ORDER BY version_no DESC', eventId); }

  // contract used by Distribution (read-only)
  const snapshotById = id => db.one('SELECT * FROM guest_list_snapshots WHERE id=?', id);
  const currentHash = async eventId => rules.listHash(rules.listContent(await guestsOf(db, eventId)));

  return { view, addGuest, updateGuest, bulk, canDelete, groupOp, importPreview, importCommit, approve, snapshots, snapshotById, currentHash, latestSnapshot: eventId => db.one('SELECT * FROM guest_list_snapshots WHERE event_id=? ORDER BY version_no DESC LIMIT 1', eventId) };
};
