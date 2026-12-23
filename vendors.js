'use strict';
// Partner (vendor) directory: categories, vendor accounts and service details. Their media is in modules/media.
const express = require('express');
const CT = require('./calc-templates');

// Columns that are safe to expose publicly (never `pass`).
const PUB = 'v.id,v.name,v.category,v.category_label,v.phone,v.city,v.discount_text,v.sort_order,v.about,v.price_from,v.price_to,v.price_unit,v.price_note,v.lead_days,v.deposit_pct,v.service_area,v.instagram,v.terms,v.packages,v.calc';

const txt = (v, n) => String(v ?? '').trim().slice(0, n);
const num = (v, lo, hi) => { if (v === '' || v == null) return null; const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const handle = v => { const m = String(v || '').trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/^@/, '').split(/[/?#]/)[0]; return /^[A-Za-z0-9._]{1,30}$/.test(m) ? m : ''; };
const pkgs = v => { let a = v; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = []; } } return (Array.isArray(a) ? a : []).slice(0, 6).map(p => ({ name: txt(p && p.name, 60), price: num(p && p.price, 0, 10000000), desc: txt(p && p.desc, 200) })).filter(p => p.name); };

module.exports = function mount(app, { db, needAdmin, settings, hash, verify, normPhone, rnd, login: _l, baseUrl, vendorFlow, notify, audit }) {
  const { q, one, run, ins } = db;
  const A = fn => [needAdmin, fn];
  const enabled = async (req, res, next) => (await settings()).vendorsEnabled ? next() : res.status(404).json({ error: 'غير متاح' });
  const needVendor = async (req, res, next) => { if (!req.vendorId) return res.status(401).json({ error: 'سجّل دخول الشريك' }); req.vendor = await one('SELECT * FROM vendors WHERE id=?', req.vendorId); req.vendor ? next() : res.status(401).json({ error: 'سجّل دخول الشريك' }); };

  const sync = () => app.locals.offers && app.locals.offers.syncAll(true); // keep providers/offers in step with vendor accounts
  const categories = (all) => q(`SELECT * FROM vendor_categories ${all ? '' : 'WHERE is_active=1'} ORDER BY sort_order,id`);
  const publicVendors = async (cat, limit) => (await q(`SELECT ${PUB}, c.label AS cat_label, c.icon AS cat_icon,
      (SELECT m.id FROM media_assets m WHERE m.entity='vendor' AND m.entity_id=v.id AND m.kind='image' AND m.status='approved' ORDER BY m.is_primary DESC, m.sort_order, m.id LIMIT 1) AS cover
    FROM vendors v LEFT JOIN vendor_categories c ON c.slug=v.category
    WHERE COALESCE(v.is_active,1)=1 AND COALESCE(v.status,'approved')='approved' ${cat ? 'AND v.category=?' : ''}
    ORDER BY v.sort_order, v.id ${limit ? 'LIMIT ' + (limit | 0) : ''}`, ...(cat ? [cat] : []))).map(v => (v.calc = CT.clean(v.category, v.calc), v));
  const fix = v => { if (v) { v.packages = pkgs(v.packages); v.calc = CT.clean(v.category, v.calc); } return v; };
  app.locals.vendorsData = { categories, publicVendors };

  // ---------- fields a vendor may edit about itself
  const profile = b => ({
    name: txt(b.name, 80), city: txt(b.city, 60), about: txt(b.about, 2000), price_from: num(b.price_from, 0, 10000000), price_to: num(b.price_to, 0, 10000000),
    price_unit: txt(b.price_unit, 40), price_note: txt(b.price_note, 300), lead_days: num(b.lead_days, 0, 730), deposit_pct: num(b.deposit_pct, 0, 100),
    service_area: txt(b.service_area, 200), instagram: handle(b.instagram), terms: txt(b.terms, 1000), packages: JSON.stringify(pkgs(b.packages)),
  });
  const PCOLS = ['name', 'city', 'about', 'price_from', 'price_to', 'price_unit', 'price_note', 'lead_days', 'deposit_pct', 'service_area', 'instagram', 'terms', 'packages'];

  // ---------- vendor accounts: sign-in lives in auth.js (phone code)
  app.get('/api/vendor/categories', enabled, async (req, res) => res.json(await categories()));

  app.get('/api/vendor/me', needVendor, async (req, res) => {
    const { pass, reviewed_by, ...raw } = req.vendor, v = vendorFlow.present(raw); fix(v); const cats = await categories();
    res.json({ vendor: v, categories: cats,
      calcTemplates: Object.fromEntries([...cats.map(c => c.slug), v.category].map(s => [s, CT.template(s)])) });
  });
  app.put('/api/vendor/me', needVendor, async (req, res) => {
    const p = profile(req.body); if (!p.name) return res.status(400).json({ error: 'اسم النشاط مطلوب' });
    const cat = await one('SELECT slug,label FROM vendor_categories WHERE slug=?', String(req.body.category || req.vendor.category));
    if (!cat) return res.status(400).json({ error: 'تصنيف غير صحيح' });
    let phone = req.vendor.phone; if (req.body.phone) { phone = normPhone(req.body.phone); if (phone.length < 11) return res.status(400).json({ error: 'رقم الجوال غير صحيح' }); if (phone !== req.vendor.phone && await one('SELECT 1 x FROM vendors WHERE phone=? AND id<>?', phone, req.vendor.id)) return res.status(409).json({ error: 'الجوال مستخدم لحساب آخر' }); }
    let calc = JSON.stringify(CT.clean(cat.slug, req.body.calc !== undefined ? req.body.calc : req.vendor.calc)), pricePending = false;
    if (req.body.calc !== undefined && cat.slug === req.vendor.category && app.locals.offers) {   // a price edit on the profile follows the same review path as one made in «عروضي»
      const r = await app.locals.offers.profilePrice(req.vendor.id, JSON.parse(calc));
      if (r === 'empty') return res.status(400).json({ error: 'لا تترك خدمتك المعتمدة بلا أسعار — حدد أسعارك أو أوقف العرض' });
      if (r === 'pending') { pricePending = true; calc = JSON.stringify(CT.clean(cat.slug, req.vendor.calc)); }   // the page keeps showing the approved prices
    }
    await run(`UPDATE vendors SET ${PCOLS.map(c => c + '=?').join(',')},category=?,category_label=?,phone=?,calc=? WHERE id=?`, ...PCOLS.map(c => p[c]), cat.slug, cat.label, phone, calc, req.vendor.id);
    await sync(); res.json({ ok: true, pricePending });
  });

  // ---------- admin: categories
  app.get('/api/admin/vendor-categories', ...A(async (req, res) => res.json(await q('SELECT c.*, (SELECT count(*) FROM vendors v WHERE v.category=c.slug) AS vendors FROM vendor_categories c ORDER BY sort_order,id'))));
  const catBody = b => [txt(b.label, 80), txt(b.icon, 60) || 'fa-solid fa-store', parseInt(b.sort_order, 10) || 0, b.is_active === false || b.is_active === 0 ? 0 : 1];
  app.post('/api/admin/vendor-categories', ...A(async (req, res) => {
    const [label, icon, so, act] = catBody(req.body); if (!label) return res.status(400).json({ error: 'اسم التصنيف مطلوب' });
    let slug = txt(req.body.slug, 40).toLowerCase(); if (!/^[a-z0-9-]+$/.test(slug)) slug = 'cat-' + rnd(4);
    try { res.json({ id: await ins('INSERT INTO vendor_categories(slug,label,icon,sort_order,is_active) VALUES(?,?,?,?,?)', slug, label, icon, so, act) }); } catch { res.status(409).json({ error: 'المعرّف مستخدم مسبقاً' }); }
  }));
  app.put('/api/admin/vendor-categories/:id', ...A(async (req, res) => {
    const [label, icon, so, act] = catBody(req.body); if (!label) return res.status(400).json({ error: 'اسم التصنيف مطلوب' });
    const c = await one('SELECT slug FROM vendor_categories WHERE id=?', req.params.id); if (!c) return res.sendStatus(404);
    await run('UPDATE vendor_categories SET label=?,icon=?,sort_order=?,is_active=? WHERE id=?', label, icon, so, act, req.params.id);
    await run('UPDATE vendors SET category_label=? WHERE category=?', label, c.slug); res.json({ ok: true });
  }));
  app.delete('/api/admin/vendor-categories/:id', ...A(async (req, res) => {
    const c = await one('SELECT slug FROM vendor_categories WHERE id=?', req.params.id); if (!c) return res.sendStatus(404);
    if (await one('SELECT 1 x FROM vendors WHERE category=?', c.slug)) return res.status(409).json({ error: 'يوجد شركاء في هذا التصنيف — أوقفه بدل الحذف' });
    await run('DELETE FROM vendor_categories WHERE id=?', req.params.id); res.json({ ok: true });
  }));

  // ---------- admin: vendors
  app.get('/api/admin/vendors', ...A(async (req, res) => res.json((await q(`SELECT ${PUB}, v.email, v.is_active, v.status, v.status_note, v.requested_services, v.allowed_services, v.perms, v.submitted_at, v.commission_rate, (v.pass IS NOT NULL) AS has_login, v.created_at,
      (SELECT count(*) FROM media_assets m WHERE m.vendor_id=v.id) AS media, (SELECT count(*) FROM vendor_documents d WHERE d.vendor_id=v.id) AS documents FROM vendors v
      ORDER BY (v.status IN ('pending_review','pending_approval')) DESC, v.sort_order, v.id`)).map(v => ({ ...vendorFlow.present(v), statusLabel: vendorFlow.STATUSES[v.status || 'approved'], moves: vendorFlow.MOVES[v.status || 'approved'] || [] })))));
  // Admins manage identity, services, scope of work, permissions, visibility and commercial terms; service details (prices, media) belong to the vendor (media is moderated in modules/media).
  const ACOLS = ['name', 'phone', 'city', 'discount_text', 'commission_rate', 'sort_order'];
  const adminBody = b => ({ name: txt(b.name, 80), phone: normPhone(b.phone) || null, city: txt(b.city, 60), discount_text: txt(b.discount_text, 120), commission_rate: txt(b.commission_rate, 20), sort_order: parseInt(b.sort_order, 10) || 0 });
  const adminCat = async b => one('SELECT slug,label FROM vendor_categories WHERE slug=?', String(b.category || ''));
  const badPass = b => b.password && String(b.password).length < 6;
  // optional fields are written only when sent, so an older form never wipes them
  async function extras(b) {
    const cols = [], vals = [], add = (c, v) => { cols.push(c); vals.push(v); };
    if (b.email !== undefined) { const e = txt(b.email, 120).toLowerCase(); if (e && !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(e)) return { error: 'البريد الإلكتروني غير صحيح' }; add('email', e || null); }
    if (b.service_area !== undefined) add('service_area', txt(b.service_area, 200));
    if (b.services !== undefined) { const ids = await vendorFlow.serviceIds(b.services); add('requested_services', JSON.stringify(ids)); add('allowed_services', ids.length ? JSON.stringify(ids) : null); }
    if (b.perms !== undefined) add('perms', vendorFlow.cleanPerms(b.perms));
    return { cols, vals };
  }
  const dup = e => e.code === '23505';
  app.post('/api/admin/vendors', ...A(async (req, res) => {
    const b = adminBody(req.body), cat = await adminCat(req.body); if (!b.name || !cat) return res.status(400).json({ error: 'الاسم والتصنيف مطلوبان' });
    if (badPass(req.body)) return res.status(400).json({ error: 'كلمة مرور الشريك 6 أحرف على الأقل' });
    const x = await extras(req.body); if (x.error) return res.status(400).json({ error: x.error });
    const approve = req.can('vendors.approve') && !['pending', 'pending_approval', 'pending_review', 'draft'].includes(req.body.status);
    const cols = [...ACOLS, 'category', 'category_label', 'pass', 'status', ...x.cols];
    const vals = [...ACOLS.map(c => b[c]), cat.slug, cat.label, req.body.password ? hash(String(req.body.password)) : null, approve ? 'approved' : 'pending_approval', ...x.vals];
    let id; try { id = await ins(`INSERT INTO vendors(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...vals); }
    catch (e) { if (dup(e)) return res.status(409).json({ error: 'البريد مستخدم لحساب مورد آخر' }); throw e; }
    await sync();
    await audit.record(req, 'vendor.create', 'vendor', id, { name: b.name, status: approve ? 'approved' : 'pending_approval' });
    if (approve) await notify.vendor(id, 'vendor.approved', `أُضيف نشاطك «${b.name}» إلى منصة arrhiboo. ادخل من صفحة /vendor بجوالك أو بريدك المسجّل.`, '/vendor');
    else await notify.staff('vendors.approve', 'vendor.submitted', `مورد مضاف يدوياً بانتظار الاعتماد: ${b.name}`, '/admin#vendors');
    res.json({ id });
  }));
  app.put('/api/admin/vendors/:id', ...A(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0, b = adminBody(req.body), cat = await adminCat(req.body); if (!b.name || !cat) return res.status(400).json({ error: 'الاسم والتصنيف مطلوبان' });
    if (badPass(req.body)) return res.status(400).json({ error: 'كلمة مرور الشريك 6 أحرف على الأقل' });
    const cur = await one('SELECT status FROM vendors WHERE id=?', id); if (!cur) return res.sendStatus(404);
    const x = await extras(req.body); if (x.error) return res.status(400).json({ error: x.error });
    // older forms send status 'approved' | 'pending'; 'pending' on a vendor who is not approved leaves them where they are
    let to = req.body.status; if (to === 'pending') to = cur.status === 'approved' ? 'inactive' : cur.status;
    const change = to && to !== cur.status && vendorFlow.STATUSES[to];
    if (change && !req.can('vendors.approve')) return res.status(403).json({ error: 'تغيير حالة المورد يتطلب صلاحية الاعتماد' });
    if (change && to === 'approved') { const b = await vendorFlow.review.blockers(id); if (b) return res.status(409).json({ error: b, code: 'REVIEW_INCOMPLETE' }); }
    try { await run(`UPDATE vendors SET ${[...ACOLS, 'category', 'category_label', ...(req.body.password ? ['pass'] : []), ...x.cols].map(c => c + '=?').join(',')} WHERE id=?`, ...ACOLS.map(c => b[c]), cat.slug, cat.label, ...(req.body.password ? [hash(String(req.body.password))] : []), ...x.vals, id); }
    catch (e) { if (dup(e)) return res.status(409).json({ error: 'البريد مستخدم لحساب مورد آخر' }); throw e; }
    if (change) await vendorFlow.setStatus(req, id, to, txt(req.body.status_note, 500)); else await sync();
    res.json({ ok: true });
  }));
  app.post('/api/admin/vendors/:id/approve', ...A(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0, v = await one('SELECT status FROM vendors WHERE id=?', id); if (!v) return res.sendStatus(404);
    if (v.status !== 'approved') { const b = await vendorFlow.review.blockers(id); if (b) return res.status(409).json({ error: b, code: 'REVIEW_INCOMPLETE' }); await vendorFlow.setStatus(req, id, 'approved', ''); }
    res.json({ ok: true });
  }));
  // pause / resume an approved vendor (review states are decided with /status)
  app.post('/api/admin/vendors/:id/toggle', ...A(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0, v = await one('SELECT status FROM vendors WHERE id=?', id); if (!v) return res.sendStatus(404);
    const to = v.status === 'approved' ? 'suspended' : ['suspended', 'inactive'].includes(v.status) ? 'approved' : null;
    if (!to) return res.status(409).json({ error: 'المورد لم يُعتمد بعد' });
    await vendorFlow.setStatus(req, id, to, ''); res.json({ ok: true });
  }));
  app.delete('/api/admin/vendors/:id', ...A(async (req, res) => {
    if (await one('SELECT 1 x FROM booking_items i JOIN providers p ON p.id=i.provider_id WHERE p.vendor_id=?', req.params.id)) return res.status(409).json({ error: 'للشريك حجوزات سابقة — أوقفه بدل الحذف' });
    if (await one('SELECT 1 x FROM package_items k JOIN service_offers o ON o.id=k.offer_id JOIN providers p ON p.id=o.provider_id WHERE p.vendor_id=?', req.params.id)) return res.status(409).json({ error: 'عروض الشريك ضمن باقات — أزلها من الباقات أولاً' });
    await run('DELETE FROM sessions WHERE vendor_id=?', req.params.id); await run('DELETE FROM vendors WHERE id=?', req.params.id); res.json({ ok: true }); }));

  // ---------- public data for pages
  return {
    categories, publicVendors, template: CT.template,
    async detail(id, req) {
      const v = fix(await one(`SELECT ${PUB}, v.is_active, v.status, c.label AS cat_label, c.icon AS cat_icon FROM vendors v LEFT JOIN vendor_categories c ON c.slug=v.category WHERE v.id=?`, id));
      if (!v) return null;
      const live = v.is_active !== 0 && (v.status || 'approved') === 'approved';
      if (!live && !req.can('vendors.view') && req.vendorId !== v.id) return null;
      v.live = live; v.calcTpl = CT.template(v.category); return v;
    },
  };
};
