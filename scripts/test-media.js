'use strict';
// End-to-end checks for the media library: ownership, limits, review, ordering, serving, cleanup and object storage.
// Runs the real app in-process on a throw-away local Postgres and signs in through the real code flow.
//   node scripts/test-media.js
process.env.ADMIN_PHONES = '0500000061'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
for (const k of Object.keys(process.env)) if (k.startsWith('MEDIA_S3_')) delete process.env[k];
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 5).join('\n       ')); process.exitCode = 1; } };

const pad = (head, n) => Buffer.concat([Buffer.from(head), Buffer.alloc(Math.max(0, n - head.length), 7)]);
const JPG = (n = 200) => pad([0xff, 0xd8, 0xff, 0xe0], n);
const WEBP = (n = 200) => pad([...Buffer.from('RIFF0000WEBPVP8 ')], n);
const MP4 = (n = 4000) => pad([0, 0, 0, 24, ...Buffer.from('ftypisom0000')], n);
const MP3 = (n = 500) => pad([...Buffer.from('ID3')], n);

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-media-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server');
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  const jars = {};
  const call = async (who, method, url, body, type, headers = {}) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': type || 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; '), ...headers }, body: body === undefined ? undefined : type ? body : JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const buf = Buffer.from(await r.arrayBuffer()); let j; try { j = JSON.parse(buf.toString()); } catch { j = buf; } return { s: r.status, j, h: r.headers, buf };
  };
  const ok = (r, s = 200) => { assert.equal(r.s, s, String(r.buf).slice(0, 300)); return r.j; };
  const get = (who, url, headers) => call(who, 'GET', url, undefined, undefined, headers);
  const signIn = async (who, phone, purpose, extra = {}) => {
    const r = ok(await call(who, 'POST', '/api/otp/request', { phone, purpose }));
    return ok(await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.devCode, terms: true, ...extra }));
  };
  const upload = (who, entity, id, kind, buf, mime, title = '') => call(who, 'PUT', `/api/${who.startsWith('v') ? 'vendor' : 'admin'}/media/${entity}/${id}?kind=${kind}&title=${encodeURIComponent(title)}`, buf, mime);

  await signIn('sys', '0500000061', 'admin');
  ok(await call('sys', 'POST', '/api/admin/admins', { phone: '0522000064', role: 'coordinator', name: 'منسق' }));
  await signIn('coord', '0522000064', 'admin');
  await signIn('v1', '0566000061', 'vendor', { vendor: { name: 'مورد أول', category: 'flowers', city: 'الرياض' } });
  await signIn('v2', '0566000062', 'vendor', { vendor: { name: 'مورد ثان', category: 'flowers', city: 'جدة' } });
  const vid = ok(await get('v1', '/api/vendor/me')).vendor.id, vid2 = ok(await get('v2', '/api/vendor/me')).vendor.id;
  let img, img2, vidm, aud, offerId, serviceId, modelId;

  console.log('upload, limits and ownership');
  await t('a new partner uploads to their own page; the files wait for review', async () => {
    img = ok(await upload('v1', 'vendor', vid, 'image', JPG(), 'image/jpeg', 'واجهة')).id;
    img2 = ok(await upload('v1', 'vendor', vid, 'image', WEBP(), 'image/webp')).id;
    vidm = ok(await upload('v1', 'vendor', vid, 'video', MP4(3 * 1048576), 'video/mp4')).id;
    aud = ok(await upload('v1', 'vendor', vid, 'audio', MP3(), 'audio/mpeg')).id;
    const m = ok(await get('v1', `/api/vendor/media/vendor/${vid}`));
    assert.equal(m.items.length, 4); assert.ok(m.items.every(x => x.status === 'pending')); assert.equal(m.review, true);
    assert.deepEqual([m.limits.image.max, m.limits.image.mb, m.limits.video.max, m.limits.video.mb, m.limits.audio.max, m.limits.audio.mb], [6, 2, 6, 5, 6, 5]);
  });
  await t('type, size and count are checked on the server', async () => {
    ok(await upload('v1', 'vendor', vid, 'image', MP3(), 'image/jpeg'), 415);                 // the bytes decide, not the header
    ok(await upload('v1', 'vendor', vid, 'image', JPG(2 * 1048576 + 10), 'image/jpeg'), 413);
    ok(await upload('v1', 'vendor', vid, 'video', MP4(5 * 1048576 + 10), 'video/mp4'), 413);
    ok(await upload('v1', 'vendor', vid, 'document', JPG(), 'image/jpeg'), 400);
    const extra = await Promise.all([1, 2, 3, 4, 5, 6].map(() => upload('v1', 'vendor', vid, 'image', JPG(), 'image/jpeg')));   // 2 exist: 4 fit
    assert.deepEqual(extra.map(r => r.s).sort(), [200, 200, 200, 200, 409, 409]);
    for (const r of extra) if (r.s === 200) ok(await call('v1', 'DELETE', `/api/vendor/media/vendor/${vid}/${r.j.id}`));
  });
  await t('a partner manages only their own media', async () => {
    ok(await get('v2', `/api/vendor/media/vendor/${vid}`), 404);
    ok(await upload('v2', 'vendor', vid, 'image', JPG(), 'image/jpeg'), 404);
    ok(await call('v2', 'DELETE', `/api/vendor/media/vendor/${vid}/${img}`), 404);
    ok(await call('v2', 'DELETE', `/api/vendor/media/vendor/${vid2}/${img}`), 404);            // someone else's file under my own page
    ok(await call('v2', 'PUT', `/api/vendor/media/vendor/${vid2}/${img}`, { title: 'x' }), 404);
    ok(await get('anon', `/api/vendor/media/vendor/${vid}`), 401);
    ok(await get('coord', `/api/admin/media`), 403);
    ok(await call('coord', 'POST', `/api/admin/media/${img}/status`, { status: 'approved' }), 403);
  });
  await t('unpublished files are visible to their owner and staff only', async () => {
    ok(await get('anon', `/media/${img}`), 404); ok(await get('v2', `/media/${img}`), 404);
    const own = await get('v1', `/media/${img}`); ok(own); assert.equal(own.h.get('cache-control'), 'private, no-store');
    ok(await get('sys', `/media/${img}`));
    assert.deepEqual(ok(await get('anon', `/api/media/vendor/${vid}`)), []);
  });

  console.log('review, order, replace');
  await t('approval publishes (once the partner is approved); ranges work', async () => {
    for (const id of [img, img2, vidm, aud]) ok(await call('sys', 'POST', `/api/admin/media/${id}/status`, { status: 'approved' }));
    ok(await get('anon', `/media/${img}`), 404);                                              // partner not approved yet
    ok(await call('sys', 'POST', `/api/admin/vendors/${vid}/status`, { status: 'approved' }));
    ok(await get('anon', `/media/${img}`)); ok(await get('anon', `/vmedia/${img}`));           // old address still works
    assert.equal(ok(await get('anon', `/api/media/vendor/${vid}`)).length, 4);
    const r = await get('anon', `/media/${vidm}`, { range: 'bytes=10-19' });
    assert.equal(r.s, 206); assert.equal(r.buf.length, 10); assert.equal(r.h.get('content-range'), `bytes 10-19/${3 * 1048576}`);
    assert.ok(r.buf.equals(MP4(3 * 1048576).subarray(10, 20)));
    const big = await get('anon', `/media/${vidm}`, { range: 'bytes=0-' }); assert.equal(big.buf.length, 1048576);
  });
  await t('main image and order', async () => {
    ok(await call('v1', 'POST', `/api/vendor/media/vendor/${vid}/${img2}/primary`));
    ok(await call('v1', 'POST', `/api/vendor/media/vendor/${vid}/${vidm}/primary`), 400);
    ok(await call('v1', 'PUT', `/api/vendor/media/vendor/${vid}/order`, { ids: [aud, vidm, img, img2] }));
    assert.deepEqual(ok(await get('anon', `/api/media/vendor/${vid}`)).map(x => x.id), [img2, aud, vidm, img]);
    ok(await call('v1', 'POST', `/api/vendor/media/vendor/${vid}/${img}/primary`));
    assert.equal((await db.one('SELECT count(*) AS n FROM media_assets WHERE is_primary')).n, 1);
  });
  await t('thumbnails; a partner changing one, a title or a file goes back to review', async () => {
    ok(await get('anon', `/media/${vidm}/thumb`), 404);
    assert.ok((await get('anon', `/media/${img}/thumb`)).buf.equals(JPG()));                    // falls back to the image itself
    assert.equal(ok(await call('v1', 'PUT', `/api/vendor/media/vendor/${vid}/${vidm}/thumb`, WEBP(300), 'image/webp')).status, 'pending');
    ok(await get('anon', `/media/${vidm}/thumb`), 404);
    ok(await call('sys', 'POST', `/api/admin/media/${vidm}/status`, { status: 'approved' }));
    assert.ok((await get('anon', `/media/${vidm}/thumb`)).buf.equals(WEBP(300)));
    ok(await call('v1', 'PUT', `/api/vendor/media/vendor/${vid}/${vidm}/thumb`, Buffer.alloc(300 * 1024), 'image/webp'), 413);
    assert.equal(ok(await call('v1', 'PUT', `/api/vendor/media/vendor/${vid}/${aud}`, { title: 'زفة' })).status, 'pending');
    assert.equal(ok(await call('v1', 'PUT', `/api/vendor/media/vendor/${vid}/${img}/file`, WEBP(999), 'image/webp')).status, 'pending');
    const m = ok(await get('v1', `/api/vendor/media/vendor/${vid}`)).items.find(x => x.id === img);
    assert.deepEqual([m.mime, m.size, m.primary, m.title], ['image/webp', 999, true, 'واجهة']);
    ok(await call('v1', 'PUT', `/api/vendor/media/vendor/${vid}/${img}/file`, MP4(), 'video/mp4'), 415);
  });
  await t('hide and reject: rejection needs a reason, the partner is told, and cannot undo it', async () => {
    ok(await call('sys', 'POST', `/api/admin/media/${img}/status`, { status: 'rejected' }), 400);
    ok(await call('sys', 'POST', `/api/admin/media/${img}/status`, { status: 'hidden', note: 'صورة غير واضحة' }));
    ok(await get('anon', `/media/${img}`), 404);
    assert.ok(ok(await get('v1', '/api/vendor/notifications')).some(n => n.text.includes('صورة غير واضحة')));
    assert.equal(ok(await call('v1', 'PUT', `/api/vendor/media/vendor/${vid}/${img}/thumb`, WEBP(), 'image/webp')).status, 'hidden');
    const q = ok(await get('sys', '/api/admin/media?status=hidden')); assert.deepEqual(q.items.map(x => x.id), [img]); assert.equal(q.items[0].provider, 'مورد أول');
  });

  console.log('limits');
  await t('limits and review are edited from the panel, not in code', async () => {
    ok(await call('coord', 'PUT', '/api/admin/media/limits', {}), 403);
    const d = ok(await get('sys', '/api/admin/media/limits')); assert.equal(d.storage, 'db');
    const next = { ...d.limits, review: false, image: { max: 3, mb: 0.1, formats: ['image/webp'] }, video: { max: 999, mb: 999, formats: ['x/y'], seconds: 1 } };
    const saved = ok(await call('sys', 'PUT', '/api/admin/media/limits', next)).limits;
    assert.deepEqual([saved.image.max, saved.image.formats, saved.video.max, saved.video.mb, saved.video.seconds, saved.video.formats.length], [3, ['image/webp'], 30, 25, 5, 2]);
    ok(await upload('v1', 'vendor', vid, 'image', JPG(), 'image/jpeg'), 415);
    ok(await upload('v1', 'vendor', vid, 'image', WEBP(200 * 1024), 'image/webp'), 413);
    assert.equal(ok(await upload('v1', 'vendor', vid, 'image', WEBP(), 'image/webp')).status, 'approved');
    ok(await upload('v1', 'vendor', vid, 'image', WEBP(), 'image/webp'), 409);
    ok(await call('sys', 'PUT', '/api/admin/media/limits', { review: true }));
  });

  console.log('offers, card models and platform services');
  await t('offer media: partner only for own offers, shown with the offer once approved', async () => {
    const s = await db.one("SELECT id,slug FROM services WHERE slug='flowers'"); serviceId = s.id;
    await get('anon', '/api/services');
    offerId = (await db.one('SELECT o.id FROM service_offers o JOIN providers p ON p.id=o.provider_id WHERE p.vendor_id=? ORDER BY o.id LIMIT 1', vid)).id;
    ok(await upload('v2', 'offer', offerId, 'image', JPG(), 'image/jpeg'), 403);              // not approved: no offers yet
    ok(await call('sys', 'POST', `/api/admin/vendors/${vid2}/status`, { status: 'approved' }));
    ok(await upload('v2', 'offer', offerId, 'image', JPG(), 'image/jpeg'), 404);              // approved, but someone else's offer
    const mine = async () => ok(await call('anon', 'POST', '/api/services/flowers/compare', {})).offers.find(o => o.id === offerId);
    assert.equal(await mine(), undefined, 'unpriced offers remain unpublished');
    const profile = ok(await get('v1', '/api/vendor/me')).vendor;
    ok(await call('v1', 'PUT', '/api/vendor/me', { ...profile, calc: { tables: 100 } }));
    assert.deepEqual((await mine()).media.map(m => m.id), ok(await get('anon', `/api/media/vendor/${vid}`)).map(m => m.id));   // primary offer shows the page media
    const own = ok(await upload('v1', 'offer', offerId, 'image', JPG(), 'image/jpeg')).id;
    ok(await get('anon', `/media/${own}`), 404);
    ok(await call('sys', 'POST', `/api/admin/media/${own}/status`, { status: 'approved' }));
    const o = await mine(); assert.deepEqual(o.media.map(m => m.id), [own]); assert.equal(o.provider.cover, own);
  });
  await t('platform services: managed by the platform only', async () => {
    ok(await upload('v1', 'service', serviceId, 'image', JPG(), 'image/jpeg'), 404);
    const id = ok(await upload('sys', 'service', serviceId, 'image', JPG(), 'image/jpeg')).id;
    assert.deepEqual(ok(await get('anon', '/api/media/service?slugs=flowers')).map(m => m.id), [id]);
    const page = String((await get('anon', '/category/flowers')).buf); assert.match(page, /data-media-from="\/api\/media\/service\?slugs=flowers/);
  });
  await t('card models carry extra media; its own picture counts toward the image limit; cleanup on delete', async () => {
    const s = await db.one("SELECT id FROM services WHERE slug='wedding-cards'"), p = await db.one("SELECT id FROM providers WHERE kind='platform'");
    modelId = ok(await call('sys', 'POST', '/api/admin/card-models', { service_id: s.id, provider_id: p.id, title: 'نموذج', tiers: [{ from: 50, price: 3 }] })).id;
    ok(await call('sys', 'PUT', `/api/admin/card-models/${modelId}/image`, JPG(), 'image/jpeg'));
    assert.equal(ok(await get('sys', `/api/admin/media/card_model/${modelId}`)).limits.image.max, 5);      // 6, minus the model picture
    const m = ok(await upload('sys', 'card_model', modelId, 'video', MP4(), 'video/mp4')).id;
    const model = ok(await get('anon', '/api/card-models?services=wedding-cards')).models.find(x => x.id === modelId);
    assert.deepEqual(model.media.map(x => x.id), [m]);
    ok(await call('sys', 'DELETE', `/api/admin/card-models/${modelId}`));
    assert.equal((await db.one('SELECT count(*) AS n FROM media_assets WHERE id=?', m)).n, 0);
  });
  await t('uploads are in the audit log without the file itself', async () => {
    const rows = await db.q("SELECT detail FROM audit_logs WHERE action LIKE 'PUT /vendor/media/%'");
    assert.ok(rows.length > 0); assert.ok(rows.every(r => String(r.detail || '').length < 400));
  });

  console.log('object storage');
  const storage = require('../modules/media/storage');
  await t('request signing matches the AWS Signature V4 example', async () => {
    const h = storage.sign({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' }, accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', now: new Date('2013-05-24T00:00:00Z') });
    assert.match(h.authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  });
  await t('with MEDIA_S3_* set, files go to object storage and are removed with their record', async () => {
    const objects = new Map();
    const s3 = http.createServer((req, res) => {
      const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
        if (!/^AWS4-HMAC-SHA256 /.test(req.headers.authorization || '')) return res.writeHead(403).end();
        if (req.method === 'PUT') { objects.set(req.url, Buffer.concat(chunks)); return res.end(); }
        if (req.method === 'DELETE') { objects.delete(req.url); return res.writeHead(204).end(); }
        const d = objects.get(req.url); if (!d) return res.writeHead(404).end();
        const r = /bytes=(\d+)-(\d+)/.exec(req.headers.range || ''); res.writeHead(r ? 206 : 200).end(r ? d.subarray(+r[1], +r[2] + 1) : d);
      });
    });
    await new Promise(r => s3.listen(0, '127.0.0.1', r));
    const express = require('express'), side = express();
    side.use(express.json()); side.use((req, res, next) => { req.can = () => true; req.vendorId = null; next(); });
    require('../modules/media')(side, { db, express, needAdmin: (req, res, next) => next(), env: { MEDIA_S3_ENDPOINT: `http://127.0.0.1:${s3.address().port}`, MEDIA_S3_BUCKET: 'b', MEDIA_S3_ACCESS_KEY: 'k', MEDIA_S3_SECRET_KEY: 's' } });
    const ss = await new Promise(r => { const s = side.listen(0, '127.0.0.1', () => r(s)); }), U = `http://127.0.0.1:${ss.address().port}`;
    const data = MP3(5000);
    const up = await (await fetch(`${U}/api/admin/media/vendor/${vid2}?kind=audio`, { method: 'PUT', headers: { 'Content-Type': 'audio/mpeg' }, body: data })).json();
    const row = await db.one('SELECT storage,storage_key,data FROM media_assets WHERE id=?', up.id);
    assert.equal(row.storage, 's3'); assert.equal(row.data, null); assert.equal(objects.size, 1);
    assert.ok(Buffer.from(await (await fetch(`${U}/media/${up.id}`)).arrayBuffer()).equals(data));
    const part = await fetch(`${U}/media/${up.id}`, { headers: { range: 'bytes=100-199' } });
    assert.equal(part.status, 206); assert.ok(Buffer.from(await part.arrayBuffer()).equals(data.subarray(100, 200)));
    await db.run('DELETE FROM vendors WHERE id=?', vid2);                                   // a cascade also queues the object
    assert.equal((await db.one('SELECT count(*) AS n FROM media_trash')).n, 1);
    const other = ok(await upload('sys', 'vendor', vid, 'audio', MP3(), 'audio/mpeg')).id;      // db-only app leaves the queue alone
    const up2 = await (await fetch(`${U}/api/admin/media/vendor/${vid}?kind=audio`, { method: 'PUT', headers: { 'Content-Type': 'audio/mpeg' }, body: data })).json();
    assert.ok(other && up2.id); assert.equal((await db.one('SELECT count(*) AS n FROM media_trash')).n, 0); assert.equal(objects.size, 1);
    await fetch(`${U}/api/admin/media/vendor/${vid}/${up2.id}`, { method: 'DELETE' }); assert.equal(objects.size, 0);
    ss.close(); s3.close();
  });

  console.log(`\n${passed} checks passed${process.exitCode ? ', with failures' : ''}`);
  srv.close(); await db.close(); if (!process.env.TEST_DATABASE_URL) await ndb.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
