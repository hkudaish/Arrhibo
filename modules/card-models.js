'use strict';
// Card sample models (printed or electronic). The platform admin manages any provider's models; a partner manages their own.
// Partner additions (and new images) wait for admin approval. Prices are per unit by quantity and computed on the server.

const SERVICES = ['wedding-cards', 'e-invitations'];          // services (slug or category) that take card models
const ELIGIBLE = `(s.slug IN ('${SERVICES.join("','")}') OR s.category IN ('${SERVICES.join("','")}'))`;
const LIVE = "m.status='approved' AND m.is_active=1 AND m.image IS NOT NULL AND p.status='approved' AND COALESCE(s.is_active,1)=1";
const MAX_BYTES = 3 * 1048576, MAX_PER_PROVIDER = 100;
const PLACEHOLDER = 0.01;                               // imported samples: a model cannot be approved until a real price is set
const txt = (v, n) => String(v ?? '').trim().slice(0, n);
const r2 = n => Math.round(n * 100) / 100;

const cleanTiers = v => {
  const seen = new Map();
  for (const t of (Array.isArray(v) ? v : []).slice(0, 8)) {
    const from = Math.round(Number(t && t.from)), price = Number(t && t.price);
    if (from >= 1 && from <= 100000 && price > 0 && price <= 100000) seen.set(from, r2(price));
  }
  return [...seen].sort((a, b) => a[0] - b[0]).map(([from, price]) => ({ from, price }));
};
const parse = s => { try { return cleanTiers(JSON.parse(s)); } catch { return []; } };

// Same shape as pricing.js quotes, so the cart and booking treat a model like an offer.
function quote(m, qty, vatPct) {
  const tiers = parse(m.tiers), min = tiers.length ? tiers[0].from : 0, n = Math.round(Number(qty));
  const no = reason => ({ available: false, reason, lines: [], subtotal: 0, discount: 0, vat: 0, total: 0, inputs: { q: { qty: n || 0 } } });
  if (!tiers.length) return no('لم يحدد مقدم الخدمة أسعاره بعد');
  if (!(n >= min)) return no(`الحد الأدنى ${min} بطاقة`);
  if (n > 100000) return no('الحد الأقصى 100000 بطاقة');
  const unit = tiers.filter(t => t.from <= n).pop().price, subtotal = r2(n * unit), vat = r2(subtotal * (Number(vatPct) || 0) / 100);
  const lines = [{ k: 'cards', label: `${m.title} (${n} بطاقة × ${unit} ر.س)`, kind: 'qty', amount: subtotal }];
  return { available: true, lines, subtotal, discount: 0, vatPct: Number(vatPct) || 0, vat, total: r2(subtotal + vat), unit, inputs: { q: { qty: n } } };
}

const sniff = b => !Buffer.isBuffer(b) || b.length < 12 ? null
  : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg'
  : b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
  : b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null;

module.exports = (app, { db, needAdmin, settings, express, media }) => {
  const { q, one, run, ins } = db;
  const COLS = `m.id,m.service_id,m.provider_id,m.title,m.description,m.format,m.tiers,m.status,m.is_active,(m.image IS NOT NULL) AS has_image,
    EXTRACT(EPOCH FROM m.image_at)::bigint AS v, s.slug AS service_slug, s.name_ar AS service_name, p.name AS provider_name, p.kind AS provider_kind, p.phone AS provider_phone, p.vendor_id`;
  const FROM = 'FROM card_models m JOIN services s ON s.id=m.service_id JOIN providers p ON p.id=m.provider_id';
  const shape = m => ({ id: m.id, serviceId: m.service_id, service: m.service_name, providerId: m.provider_id, provider: m.provider_name, providerKind: m.provider_kind, vendorId: m.vendor_id,
    title: m.title, description: m.description, format: m.format, tiers: parse(m.tiers), status: m.status, active: !!m.is_active, image: m.has_image ? `/card-model-img/${m.id}?v=${m.v}` : null });

  // used by the cart and booking (offers.js)
  const visible = id => one(`SELECT ${COLS} ${FROM} WHERE m.id=? AND ${LIVE}`, parseInt(id, 10) || 0);

  // ---------- public
  app.get('/api/card-models', async (req, res) => {
    const w = [LIVE], a = [];
    const slugs = String(req.query.services || '').split(',').map(x => txt(x, 60)).filter(Boolean).slice(0, 10);
    if (slugs.length) { w.push('s.slug = ANY(?)'); a.push(slugs); }
    if (req.query.vendor) { w.push('p.vendor_id=?'); a.push(parseInt(req.query.vendor, 10) || 0); }
    const rows = await q(`SELECT ${COLS} ${FROM} WHERE ${w.join(' AND ')} ORDER BY (p.kind='platform') DESC, p.sort_order, m.id DESC LIMIT 200`, ...a);
    // extra photos, video and audio of each model (its own picture stays the first)
    const extra = await media.approved(rows.map(m => ['card_model', m.id]));
    res.json({ vatPct: (await settings()).vatPercent || 0, models: rows.map(m => ({ ...shape(m), media: extra.get('card_model:' + m.id) || [] })) });
  });

  app.get('/card-model-img/:id', async (req, res) => {
    const m = await one(`SELECT m.mime, p.vendor_id, (${LIVE}) AS live ${FROM} WHERE m.id=? AND m.image IS NOT NULL`, parseInt(req.params.id, 10) || 0);
    if (!m || (!m.live && !req.can('catalog.view') && !(req.vendorId && req.vendorId === m.vendor_id))) return res.sendStatus(404);
    const d = await one('SELECT image FROM card_models WHERE id=?', parseInt(req.params.id, 10));
    res.set({ 'Content-Type': m.mime, 'Cache-Control': m.live ? 'public, max-age=86400' : 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(d.image);
  });

  // ---------- management: the same routes for the admin (any provider) and a partner (own only)
  const needVendor = async (req, res, next) => {
    req.provider = req.vendorId ? await one('SELECT p.*, v.category FROM providers p JOIN vendors v ON v.id=p.vendor_id WHERE p.vendor_id=?', req.vendorId) : null;
    req.provider ? next() : res.status(401).json({ error: 'سجّل دخول الشريك' });
  };
  const RAW = (req, res, next) => express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: MAX_BYTES })(req, res, e => e ? res.status(413).json({ error: 'حجم الصورة يجب ألا يتجاوز 3 ميجابايت' }) : next());

  for (const role of ['admin', 'vendor']) {
    const admin = role === 'admin', guard = admin ? needAdmin : needVendor, base = `/api/${role}/card-models`;
    const own = async req => {                                    // the model, if this caller may manage it
      const m = await one('SELECT * FROM card_models WHERE id=?', parseInt(req.params.id, 10) || 0);
      return m && (admin || m.provider_id === req.provider.id) ? m : null;
    };
    // services a model can be added to: for a partner, only the ones they work in
    const services = req => admin ? q(`SELECT s.id,s.slug,s.name_ar AS name FROM services s WHERE ${ELIGIBLE} AND COALESCE(s.is_active,1)=1 ORDER BY s.sort_order,s.id`)
      : q(`SELECT s.id,s.slug,s.name_ar AS name FROM services s WHERE ${ELIGIBLE} AND COALESCE(s.is_active,1)=1 AND (s.slug=? OR EXISTS (SELECT 1 FROM service_offers o WHERE o.service_id=s.id AND o.provider_id=?)) ORDER BY s.sort_order,s.id`, req.provider.category, req.provider.id);
    const fields = b => ({ title: require('./card-model-names').normalize(b.title), description: txt(b.description, 1000), format: b.format === 'digital' ? 'digital' : 'printed', tiers: cleanTiers(b.tiers) });
    const duplicate = (sid, pid, f, exclude = 0) => one('SELECT id FROM card_models WHERE service_id=? AND provider_id=? AND format=? AND lower(title)=lower(?) AND is_active=1 AND id<>?', sid, pid, f.format, f.title, exclude);
    const duplicateReply = res => res.status(409).json({ error: 'يوجد نموذج نشط بالاسم نفسه لدى مقدم الخدمة؛ استخدم اسماً مميزاً' });
    const invalid = f => !f.title ? 'اكتب اسم النموذج' : !f.tiers.length ? 'أضف سعراً واحداً على الأقل (الكمية وسعر البطاقة)' : '';

    app.get(base, guard, async (req, res) => {
      const w = [], a = [];
      if (!admin) { w.push('m.provider_id=?'); a.push(req.provider.id); }
      if (req.query.service) { w.push('m.service_id=?'); a.push(parseInt(req.query.service, 10) || 0); }
      const rows = await q(`SELECT ${COLS} ${FROM} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY (m.status='pending') DESC, m.id DESC LIMIT 500`, ...a);
      res.json({ models: rows.map(shape), services: await services(req), providers: admin ? await q("SELECT id,name,kind FROM providers WHERE status<>'suspended' ORDER BY (kind='platform') DESC, name") : [] });
    });

    app.post(base, guard, async (req, res) => {
      const b = req.body || {}, f = fields(b), bad = invalid(f); if (bad) return res.status(400).json({ error: bad });
      const sid = parseInt(b.service_id, 10) || 0, s = (await services(req)).find(x => x.id === sid); if (!s) return res.status(400).json({ error: 'اختر الخدمة' });
      const provider = admin ? await one('SELECT id FROM providers WHERE id=?', parseInt(b.provider_id, 10) || 0) : req.provider; if (!provider) return res.status(400).json({ error: 'اختر مقدّم الخدمة' });
      if ((await one('SELECT count(*) c FROM card_models WHERE provider_id=?', provider.id)).c >= MAX_PER_PROVIDER) return res.status(409).json({ error: `الحد الأقصى ${MAX_PER_PROVIDER} نموذج لكل مقدّم` });
      if (await duplicate(sid, provider.id, f)) return duplicateReply(res);
      let id; try { id = await ins('INSERT INTO card_models(service_id,provider_id,title,description,format,tiers,status) VALUES(?,?,?,?,?,?,?)', sid, provider.id, f.title, f.description, f.format, JSON.stringify(f.tiers), admin ? 'approved' : 'pending'); } catch (e) { if (e.code === '23505') return duplicateReply(res); throw e; }
      res.json({ id });
    });

    app.put(base + '/:id', guard, async (req, res) => {
      const m = await own(req); if (!m) return res.sendStatus(404);
      const f = fields(req.body || {}), bad = invalid(f); if (bad) return res.status(400).json({ error: bad });
      if (m.is_active && await duplicate(m.service_id, m.provider_id, f, m.id)) return duplicateReply(res);
      const priceChanged = JSON.stringify(f.tiers) !== m.tiers;
      // a partner's rejected model, or a changed price while price review is on, goes back to the admin
      const status = !admin && (m.status === 'rejected' || (priceChanged && (await settings()).vendorPriceReview)) ? 'pending' : m.status;
      try { await run('UPDATE card_models SET title=?,description=?,format=?,tiers=?,status=?,updated_at=now() WHERE id=?', f.title, f.description, f.format, JSON.stringify(f.tiers), status, m.id); } catch (e) { if (e.code === '23505') return duplicateReply(res); throw e; }
      res.json({ ok: true, status });
    });

    app.put(base + '/:id/image', guard, RAW, async (req, res) => {
      const m = await own(req); if (!m) return res.sendStatus(404);
      const mime = sniff(req.body); if (!mime) return res.status(400).json({ error: 'ارفع صورة PNG أو JPG أو WEBP' });
      await run(`UPDATE card_models SET image=?, mime=?, image_at=now(), updated_at=now()${admin ? '' : ", status='pending'"} WHERE id=?`, req.body, mime, m.id);
      res.json({ ok: true });
    });

    app.post(base + '/:id/toggle', guard, async (req, res) => { const m = await own(req); if (!m) return res.sendStatus(404); try { await run('UPDATE card_models SET is_active=1-is_active, updated_at=now() WHERE id=?', m.id); } catch (e) { if (e.code === '23505') return duplicateReply(res); throw e; } res.json({ ok: true }); });

    app.delete(base + '/:id', guard, async (req, res) => {
      const m = await own(req); if (!m) return res.sendStatus(404);
      if (await one('SELECT 1 x FROM booking_items WHERE model_id=?', m.id)) return res.status(409).json({ error: 'للنموذج حجوزات سابقة — أوقفه بدل الحذف' });
      await run('DELETE FROM card_models WHERE id=?', m.id); res.json({ ok: true });
    });
  }

  app.post('/api/admin/card-models/:id/status', needAdmin, async (req, res) => {
    const status = req.body.status === 'rejected' ? 'rejected' : 'approved';
    const m = await one('SELECT id,tiers FROM card_models WHERE id=?', parseInt(req.params.id, 10) || 0); if (!m) return res.sendStatus(404);
    if (status === 'approved' && parse(m.tiers).some(t => t.price <= PLACEHOLDER)) return res.status(409).json({ error: 'أدخل سعر البطاقة أولاً (زر «تعديل») ثم اعتمد النموذج' });
    await run('UPDATE card_models SET status=?, updated_at=now() WHERE id=?', status, m.id); res.json({ ok: true });
  });

  return { visible, quote };
};
module.exports.quote = quote;
module.exports.PLACEHOLDER = PLACEHOLDER;
module.exports.cleanTiers = cleanTiers;
