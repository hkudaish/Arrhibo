'use strict';
// Media asset management: images, video and audio for partner pages, offers, card models and platform services.
// A partner manages only the media of their own things; the platform manages and moderates all of it.
// Files are optimised and thumbnailed in the browser; the server checks type, size and count against the editable limits.
const crypto = require('node:crypto');
const storage = require('./storage');

const KINDS = ['image', 'video', 'audio'];
const ENTITIES = ['vendor', 'offer', 'card_model', 'service'];
const STATUSES = ['pending', 'approved', 'hidden', 'rejected'];
// formats the server can recognise from the file's own bytes
const FORMATS = { image: ['image/jpeg', 'image/png', 'image/webp'], video: ['video/mp4', 'video/webm'], audio: ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/webm', 'audio/wav'] };
const DEFAULTS = {
  image: { max: 6, mb: 2, formats: FORMATS.image },
  video: { max: 6, mb: 5, formats: FORMATS.video, seconds: 60 },
  audio: { max: 6, mb: 5, formats: FORMATS.audio, seconds: 300 },
  review: true,                                  // partner uploads wait for the platform's approval
};
const THUMB_BYTES = 200 * 1024, KEY = 'media_limits';
const MAX_MB = 25;                               // ceiling for the editable size limit (the web server in front accepts 25 MB)
const NOUN = { image: 'صور', video: 'مقاطع فيديو', audio: 'مقاطع صوتية' };

const txt = (v, n) => String(v ?? '').trim().slice(0, n);
const int = v => parseInt(v, 10) || 0;
const between = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v != null ? Math.min(hi, Math.max(lo, n)) : d; };

function sniff(kind, b) {
  if (!Buffer.isBuffer(b) || b.length < 16) return null;
  const s = (a, z) => b.toString('latin1', a, z);
  const ebml = b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3, ftyp = s(4, 8) === 'ftyp' && s(8, 12) !== 'qt  ', riff = s(0, 4) === 'RIFF';
  if (kind === 'image') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : b[0] === 0x89 && s(1, 4) === 'PNG' ? 'image/png' : riff && s(8, 12) === 'WEBP' ? 'image/webp' : null;
  if (kind === 'video') return ebml ? 'video/webm' : ftyp ? 'video/mp4' : null;
  if (kind === 'audio') return ebml ? 'audio/webm' : ftyp ? 'audio/mp4' : s(0, 4) === 'OggS' ? 'audio/ogg' : riff && s(8, 12) === 'WAVE' ? 'audio/wav' : s(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && b[1] !== 0xff) ? 'audio/mpeg' : null;
  return null;
}

function cleanLimits(v) {
  v = v || {};
  const out = { review: v.review === undefined ? DEFAULTS.review : !!v.review };
  for (const k of KINDS) {
    const d = DEFAULTS[k], x = v[k] || {}, formats = Array.isArray(x.formats) ? FORMATS[k].filter(f => x.formats.includes(f)) : d.formats;
    out[k] = { max: Math.round(between(x.max, 0, 30, d.max)), mb: between(x.mb, 0.1, MAX_MB, d.mb), formats: formats.length ? formats : d.formats };
    if (d.seconds) out[k].seconds = Math.round(between(x.seconds, 5, 3600, d.seconds));
  }
  return out;
}

const COLS = 'm.id,m.entity,m.entity_id,m.vendor_id,m.kind,m.mime,m.size,m.title,m.sort_order,m.is_primary,m.status,m.review_note,m.storage,(m.thumb IS NOT NULL) AS has_thumb,EXTRACT(EPOCH FROM m.updated_at)::bigint AS v';
const ORDER = 'ORDER BY m.is_primary DESC, m.sort_order, m.id';
// what a page needs to show one file
const pub = m => ({ id: m.id, kind: m.kind, mime: m.mime, title: m.title || '', primary: m.is_primary,
  url: `/media/${m.id}?v=${m.v}`, thumb: m.has_thumb ? `/media/${m.id}/thumb?v=${m.v}` : m.kind === 'image' ? `/media/${m.id}?v=${m.v}` : null });
const full = m => ({ ...pub(m), size: m.size, status: m.status, note: m.review_note || '', entity: m.entity, entityId: m.entity_id });

// Is the thing a file describes visible to customers?  (m = media_assets row alias)
const LIVE = `(m.status='approved'
  AND (m.vendor_id IS NULL OR EXISTS (SELECT 1 FROM vendors v WHERE v.id=m.vendor_id AND COALESCE(v.is_active,1)=1 AND COALESCE(v.status,'approved')='approved'))
  AND CASE m.entity
    WHEN 'vendor' THEN true
    WHEN 'service' THEN EXISTS (SELECT 1 FROM services s WHERE s.id=m.entity_id AND COALESCE(s.is_active,1)=1)
    WHEN 'offer' THEN EXISTS (SELECT 1 FROM service_offers o JOIN providers p ON p.id=o.provider_id WHERE o.id=m.entity_id AND o.status='approved' AND COALESCE(o.is_active,1)=1 AND p.status='approved')
    ELSE EXISTS (SELECT 1 FROM card_models c JOIN providers p ON p.id=c.provider_id WHERE c.id=m.entity_id AND c.status='approved' AND c.is_active=1 AND p.status='approved')
  END)`;

module.exports = function mount(app, { db, express, needAdmin, notify, audit, env = process.env }) {
  const { q, one, run, tx, upsert } = db;
  const store = storage(env);
  // one upload at a time per thing in this process; the advisory lock below does the same across processes
  const queues = new Map();
  const inTurn = (key, fn) => {
    const next = (queues.get(key) || Promise.resolve()).then(fn);
    const tail = next.catch(() => {}).then(() => { if (queues.get(key) === tail) queues.delete(key); });
    queues.set(key, tail);
    return next;
  };

  const limits = async () => { const r = await one('SELECT value FROM settings WHERE key=?', KEY); let v = {}; try { v = JSON.parse(r.value); } catch { /* defaults */ } return cleanLimits(v); };

  // the thing the media belongs to: { vendorId (null = platform), name, hasImage }
  async function owner(entity, id) {
    if (!ENTITIES.includes(entity) || !id) return null;
    const sql = {
      vendor: 'SELECT id AS vendor_id, name FROM vendors WHERE id=?',
      service: 'SELECT NULL::int AS vendor_id, name_ar AS name FROM services WHERE id=?',
      offer: 'SELECT p.vendor_id, o.title AS name FROM service_offers o JOIN providers p ON p.id=o.provider_id WHERE o.id=?',
      card_model: 'SELECT p.vendor_id, c.title AS name, (c.image IS NOT NULL) AS has_image FROM card_models c JOIN providers p ON p.id=c.provider_id WHERE c.id=?',
    }[entity];
    const r = await one(sql, id);
    return r ? { entity, id, vendorId: r.vendor_id, name: r.name, hasImage: !!r.has_image } : null;
  }
  // a card model's own picture counts as one of its images
  const maxFor = (L, o, kind) => Math.max(0, L[kind].max - (kind === 'image' && o.hasImage ? 1 : 0));

  async function drainTrash() {
    if (!store.on) return;
    for (const r of await q('SELECT id,storage_key FROM media_trash ORDER BY id LIMIT 20')) {
      try { await store.del(r.storage_key); await run('DELETE FROM media_trash WHERE id=?', r.id); } catch (e) { console.error('[media] trash', e.message); }
    }
  }
  // put the bytes in their place; returns the three columns describing it
  async function save(buf, mime) {
    if (!store.on) return { storage: 'db', key: null, data: buf };
    const key = `media/${crypto.randomUUID()}.${mime.split('/')[1]}`;
    await store.put(key, buf, mime);
    return { storage: 's3', key, data: null };
  }

  // ---------- reading lists
  // approved media of several things at once, for pages that already know the things are visible: Map "entity:id" -> items
  async function approved(pairs) {
    const out = new Map();
    for (const entity of ENTITIES) {
      const ids = [...new Set(pairs.filter(p => p[0] === entity && p[1]).map(p => p[1]))];
      if (!ids.length) continue;
      for (const m of await q(`SELECT ${COLS} FROM media_assets m WHERE m.entity=? AND m.entity_id = ANY(?::int[]) AND m.status='approved' ${ORDER}`, entity, ids)) {
        const k = entity + ':' + m.entity_id; (out.get(k) || out.set(k, []).get(k)).push(pub(m));
      }
    }
    return out;
  }
  const mayPreview = (req, vendorId) => req.can('media.view') || req.can('vendors.view') || (!!req.vendorId && req.vendorId === vendorId);

  // public galleries (a partner page, or the platform services of a category page); owners and staff also preview unpublished files
  app.get('/api/media/service', async (req, res) => {
    const slugs = String(req.query.slugs || '').split(',').map(s => txt(s, 60)).filter(Boolean).slice(0, 10);
    const rows = slugs.length ? await q(`SELECT ${COLS} FROM media_assets m JOIN services s ON s.id=m.entity_id WHERE m.entity='service' AND s.slug = ANY(?) AND ${LIVE} ${ORDER}`, slugs) : [];
    res.json(rows.map(pub));
  });
  app.get('/api/media/:entity/:eid', async (req, res) => {
    const o = await owner(req.params.entity, int(req.params.eid)); if (!o) return res.sendStatus(404);
    const seeAll = mayPreview(req, o.vendorId);
    res.json((await q(`SELECT ${COLS} FROM media_assets m WHERE m.entity=? AND m.entity_id=? ${seeAll ? "AND m.status<>'rejected'" : 'AND ' + LIVE} ${ORDER}`, o.entity, o.id)).map(pub));
  });

  // ---------- files
  async function file(req, res, wantThumb) {
    const id = int(req.params.id);
    const m = id && await one(`SELECT ${COLS}, m.storage_key, m.thumb_mime, ${LIVE} AS live FROM media_assets m WHERE m.id=?`, id);
    if (!m || (!m.live && !mayPreview(req, m.vendor_id))) return res.sendStatus(404);
    const thumb = wantThumb && m.has_thumb;
    if (wantThumb && !thumb && m.kind !== 'image') return res.sendStatus(404);
    const etag = `"m${m.id}-${m.v}-${m.size}${thumb ? 't' : ''}"`;
    res.set({ 'Cache-Control': m.live ? 'public, max-age=3600' : 'private, no-store', ETag: etag, 'Accept-Ranges': thumb ? 'none' : 'bytes', 'Content-Type': thumb ? m.thumb_mime : m.mime, 'X-Content-Type-Options': 'nosniff' });
    if (req.get('if-none-match') === etag) return res.sendStatus(304);
    if (thumb) return res.send((await one('SELECT thumb FROM media_assets WHERE id=?', id)).thumb);
    const bytes = async (from, to) => m.storage === 's3' ? store.get(m.storage_key, from, to)
      : (await one(from == null ? 'SELECT data AS d FROM media_assets WHERE id=?' : 'SELECT substring(data FROM ?::int FOR ?::int) AS d FROM media_assets WHERE id=?', ...(from == null ? [id] : [from + 1, to - from + 1, id]))).d;
    const size = m.size, rg = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || '');
    if (!rg || (!rg[1] && !rg[2])) return res.send(await bytes());
    let from = rg[1] ? +rg[1] : Math.max(0, size - +rg[2]), to = rg[1] && rg[2] ? +rg[2] : size - 1;
    if (from >= size || to < from) return res.status(416).set('Content-Range', `bytes */${size}`).end();
    to = Math.min(to, size - 1, from + 1024 * 1024 - 1);          // chunked: keeps each response small
    const part = await bytes(from, to);
    res.status(206).set({ 'Content-Range': `bytes ${from}-${to}/${size}`, 'Content-Length': part.length }).end(part);
  }
  app.get(['/media/:id', '/vmedia/:id'], (req, res) => file(req, res, false));        // /vmedia: addresses used before the library
  app.get('/media/:id/thumb', (req, res) => file(req, res, true));

  // ---------- platform: moderation and limits  (declared before the management routes)
  app.get('/api/admin/media/limits', needAdmin, async (req, res) => res.json({ limits: await limits(), available: FORMATS, storage: store.on ? 's3' : 'db' }));
  app.put('/api/admin/media/limits', needAdmin, async (req, res) => {
    const before = await limits(), next = cleanLimits(req.body);
    await upsert('settings', KEY, JSON.stringify(next));
    if (audit) await audit.record(req, 'media.limits', 'media', null, { before, after: next });
    res.json({ limits: next });
  });
  app.get('/api/admin/media', needAdmin, async (req, res) => {
    const w = ['true'], a = [];
    if (STATUSES.includes(req.query.status)) { w.push('m.status=?'); a.push(req.query.status); }
    if (ENTITIES.includes(req.query.entity)) { w.push('m.entity=?'); a.push(req.query.entity); }
    if (KINDS.includes(req.query.kind)) { w.push('m.kind=?'); a.push(req.query.kind); }
    const rows = await q(`SELECT ${COLS}, COALESCE(vn.name,'المنصة') AS provider,
        CASE m.entity WHEN 'offer' THEN (SELECT title FROM service_offers WHERE id=m.entity_id) WHEN 'card_model' THEN (SELECT title FROM card_models WHERE id=m.entity_id)
          WHEN 'service' THEN (SELECT name_ar FROM services WHERE id=m.entity_id) ELSE vn.name END AS subject
      FROM media_assets m LEFT JOIN vendors vn ON vn.id=m.vendor_id WHERE ${w.join(' AND ')} ORDER BY (m.status='pending') DESC, m.updated_at DESC, m.id DESC LIMIT 200`, ...a);
    const pending = (await one("SELECT count(*) AS n FROM media_assets WHERE status='pending'")).n;
    res.json({ pending, items: rows.map(m => ({ ...full(m), provider: m.provider, subject: m.subject })) });
  });
  app.post('/api/admin/media/:aid/status', needAdmin, async (req, res) => {
    const status = String((req.body || {}).status || ''), note = txt((req.body || {}).note, 300);
    if (!['approved', 'hidden', 'rejected'].includes(status)) return res.status(400).json({ error: 'حالة غير صحيحة' });
    const m = await one('SELECT id,vendor_id,kind,status FROM media_assets WHERE id=?', int(req.params.aid)); if (!m) return res.sendStatus(404);
    if (status === 'rejected' && !note) return res.status(400).json({ error: 'اكتب سبب الرفض، سيصل إلى المورد' });
    await run('UPDATE media_assets SET status=?, review_note=?, updated_at=now() WHERE id=?', status, note || null, m.id);
    if (audit) await audit.record(req, 'media.status', 'media', m.id, { from: m.status, to: status, note: note || undefined });
    if (notify && m.vendor_id && status !== 'approved' && m.status !== status) await notify.vendor(m.vendor_id, 'media.' + status, `${status === 'hidden' ? 'أخفت الإدارة' : 'رفضت الإدارة'} أحد ملفات الوسائط لديك${note ? ': ' + note : ''}`, '/vendor');
    res.json({ ok: true, status });
  });

  // ---------- management: the same routes for the platform (anything) and a partner (their own things only)
  const needPartner = (req, res, next) => req.vendorId ? next() : res.status(401).json({ error: 'سجّل دخول الشريك' });
  for (const role of ['admin', 'vendor']) {
    const admin = role === 'admin', guard = admin ? needAdmin : needPartner, base = `/api/${role}/media/:entity/:eid`;
    // loads req.owner (and req.asset) or answers 404: someone else's things look the same as missing ones
    const load = async (req, res, next) => {
      const o = await owner(req.params.entity, int(req.params.eid));
      if (!o || (!admin && o.vendorId !== req.vendorId)) return res.status(404).json({ error: 'غير موجود' });
      req.owner = o;
      if (req.params.aid !== undefined) {
        req.asset = await one(`SELECT ${COLS}, m.storage_key FROM media_assets m WHERE m.id=? AND m.entity=? AND m.entity_id=?`, int(req.params.aid), o.entity, o.id);
        if (!req.asset) return res.status(404).json({ error: 'غير موجود' });
      }
      next();
    };
    // the status of something a partner has just changed
    const after = (L, current) => admin ? current || 'approved' : L.review || ['hidden', 'rejected'].includes(current) ? 'pending' : 'approved';
    const tellStaff = async (req, L) => {
      if (admin || !L.review || !notify) return;
      if ((await one("SELECT count(*) AS n FROM media_assets WHERE vendor_id=? AND status='pending'", req.vendorId)).n === 1)   // once per batch, not per file
        await notify.staff('media.manage', 'media.pending', `وسائط جديدة بانتظار المراجعة من: ${req.owner.name}`, '/admin#media');
    };
    // read the file into memory, no larger than the limit for its kind
    const raw = async (req, res, next) => {
      req.limits = await limits();
      const kind = req.asset ? req.asset.kind : String(req.query.kind || '');
      if (!KINDS.includes(kind)) return res.status(400).json({ error: 'نوع غير معروف' });
      req.kind = kind;
      const max = Math.floor(req.limits[kind].mb * 1048576), tooBig = () => res.status(413).json({ error: `الحجم الأقصى للملف الواحد ${req.limits[kind].mb} ميجابايت` });
      express.raw({ type: () => true, limit: max })(req, res, e => e ? tooBig() : next());
    };
    const checked = (req, res) => {
      const mime = sniff(req.kind, req.body);
      if (!mime || !req.limits[req.kind].formats.includes(mime)) { res.status(415).json({ error: 'صيغة الملف غير مسموحة. المسموح: ' + req.limits[req.kind].formats.map(f => f.split('/')[1].toUpperCase()).join('، ') }); return null; }
      return mime;
    };

    app.get(base, guard, load, async (req, res) => {
      const L = await limits(), o = req.owner;
      const rows = await q(`SELECT ${COLS} FROM media_assets m WHERE m.entity=? AND m.entity_id=? ORDER BY m.sort_order, m.id`, o.entity, o.id);
      res.json({ name: o.name, review: !admin && L.review, items: rows.map(full), limits: Object.fromEntries(KINDS.map(k => [k, { ...L[k], max: maxFor(L, o, k) }])) });
    });

    app.put(base, guard, load, raw, async (req, res) => {
      const mime = checked(req, res); if (!mime) return;
      const o = req.owner, kind = req.kind, max = maxFor(req.limits, o, kind), status = after(req.limits);
      const noRoom = () => res.status(409).json({ error: `الحد الأقصى ${max} ${NOUN[kind]}` });
      const count = async h => (await h.one('SELECT count(*) AS n FROM media_assets WHERE entity=? AND entity_id=? AND kind=?', o.entity, o.id, kind)).n;
      if (await count(db) >= max) return noRoom();
      const f = await save(req.body, mime);
      const key = `media:${o.entity}:${o.id}`;                                     // two uploads cannot both take the last place
      const row = await inTurn(key, () => tx(async h => {
        await h.q('SELECT pg_advisory_xact_lock(hashtext(?))', key);
        if (await count(h) >= max) return null;
        return h.one(`INSERT INTO media_assets(entity,entity_id,vendor_id,kind,mime,size,data,storage,storage_key,title,status,sort_order)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(max(sort_order),0)+1 FROM media_assets WHERE entity=? AND entity_id=?)) RETURNING id`,
          o.entity, o.id, o.vendorId, kind, mime, req.body.length, f.data, f.storage, f.key, txt(req.query.title, 120) || null, status, o.entity, o.id);
      }));
      if (!row) { if (f.key) await store.del(f.key).catch(() => {}); return noRoom(); }
      await tellStaff(req, req.limits);
      await drainTrash();
      res.json({ id: row.id, kind, mime, size: req.body.length, status });
    });

    app.put(base + '/order', guard, load, async (req, res) => {
      const ids = (Array.isArray((req.body || {}).ids) ? req.body.ids : []).map(int).filter(Boolean).slice(0, 200);
      for (const [i, id] of ids.entries()) await run('UPDATE media_assets SET sort_order=? WHERE id=? AND entity=? AND entity_id=?', i + 1, id, req.owner.entity, req.owner.id);
      res.json({ ok: true });
    });

    // replace the file, keeping its place, title and "main image" flag
    app.put(base + '/:aid/file', guard, load, raw, async (req, res) => {
      const mime = checked(req, res); if (!mime) return;
      const m = req.asset, status = after(req.limits, m.status), f = await save(req.body, mime);
      await run('UPDATE media_assets SET mime=?, size=?, data=?, storage=?, storage_key=?, thumb=NULL, thumb_mime=NULL, status=?, review_note=NULL, updated_at=now() WHERE id=?', mime, req.body.length, f.data, f.storage, f.key, status, m.id);
      if (m.storage === 's3' && m.storage_key) await run('INSERT INTO media_trash(storage_key) VALUES(?)', m.storage_key);
      await tellStaff(req, req.limits);
      await drainTrash();
      res.json({ id: m.id, mime, size: req.body.length, status });
    });

    const small = (req, res, next) => express.raw({ type: () => true, limit: THUMB_BYTES })(req, res, e => e ? res.status(413).json({ error: 'المصغّر كبير' }) : next());
    app.put(base + '/:aid/thumb', guard, load, small, async (req, res) => {
      const mime = sniff('image', req.body); if (!mime) return res.status(415).json({ error: 'المصغّر يجب أن يكون صورة' });
      const m = req.asset, L = await limits();
      // a thumbnail is visible content too: a partner's new one goes through the same review (hidden files stay hidden)
      const status = !admin && L.review && m.status === 'approved' ? 'pending' : m.status;
      await run('UPDATE media_assets SET thumb=?, thumb_mime=?, status=?, updated_at=now() WHERE id=?', req.body, mime, status, m.id);
      res.json({ ok: true, status });
    });

    app.put(base + '/:aid', guard, load, async (req, res) => {
      const m = req.asset, title = txt((req.body || {}).title, 120);
      if (title === (m.title || '')) return res.json({ ok: true, status: m.status });
      const status = after(await limits(), m.status);
      await run('UPDATE media_assets SET title=?, status=?, updated_at=now() WHERE id=?', title || null, status, m.id);
      res.json({ ok: true, status });
    });

    app.post(base + '/:aid/primary', guard, load, async (req, res) => {
      const m = req.asset; if (m.kind !== 'image') return res.status(400).json({ error: 'الرئيسية تكون صورة' });
      await tx(async h => {
        await h.run('UPDATE media_assets SET is_primary=false WHERE entity=? AND entity_id=? AND is_primary', m.entity, m.entity_id);
        await h.run('UPDATE media_assets SET is_primary=true WHERE id=?', m.id);
      });
      res.json({ ok: true });
    });

    app.delete(base + '/:aid', guard, load, async (req, res) => {
      await run('DELETE FROM media_assets WHERE id=?', req.asset.id);
      await drainTrash();
      res.json({ ok: true });
    });
  }

  return { approved, limits };
};
module.exports.sniff = sniff;
module.exports.cleanLimits = cleanLimits;
module.exports.DEFAULTS = DEFAULTS;
