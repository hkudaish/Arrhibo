'use strict';
// Service -> Offer -> Package -> Booking.
// A service is defined once; every provider (the platform or a vendor) holds its own independent offer with its own
// versioned pricing rules. Prices are always computed on the server by pricing.js (the single pricing engine).
const CT = require('./calc-templates');
const PE = require('./pricing');

const txt = (v, n) => String(v ?? '').trim().slice(0, n);
const num = (v, lo, hi) => { if (v === '' || v == null) return null; const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const QUALITY = ['economy', 'standard', 'premium', 'luxury'];
const STATUSES = ['draft', 'pending', 'approved', 'rejected', 'disabled'];
const QRANK = { economy: 0, standard: 1, premium: 2, luxury: 3 };
// canonical JSON so equal price sets compare equal regardless of key order
const canon = o => JSON.stringify(o, (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(x => [x, v[x]])) : v);

// Offer visible to customers: approved offer, active offer + service, approved provider.
// Priced before it is shown: a calculator offer needs at least one price, a quote offer an indicative "from" price; the platform's invitation plans are priced by the plan table.
const PRICED = "(o.pricing_model='invite_plan' OR (o.pricing_model='quote' AND o.price_from>0) OR (o.pricing_model='calculator' AND EXISTS (SELECT 1 FROM offer_pricing_rules pr WHERE pr.offer_id=o.id AND pr.version=o.pricing_version AND pr.rules ~ ':[0-9.]*[1-9]')))";
const VIS = `o.status='approved' AND COALESCE(o.is_active,1)=1 AND COALESCE(s.is_active,1)=1 AND p.status='approved' AND ${PRICED}`;
const OFFER_SQL = `SELECT o.*, r.rules, r.extras, s.slug AS service_slug, s.name_ar AS service_name, s.category AS service_category, s.calc_template, s.is_active AS service_active,
  p.kind AS provider_kind, p.name AS provider_name, p.phone AS provider_phone, p.status AS provider_status, p.vendor_id,
  (SELECT m.id FROM media_assets m WHERE m.status='approved' AND m.kind='image' AND ((m.entity='offer' AND m.entity_id=o.id) OR (m.entity='vendor' AND m.entity_id=p.vendor_id))
    ORDER BY (m.entity='offer') DESC, m.is_primary DESC, m.sort_order, m.id LIMIT 1) AS cover
  FROM service_offers o JOIN services s ON s.id=o.service_id JOIN providers p ON p.id=o.provider_id
  LEFT JOIN offer_pricing_rules r ON r.offer_id=o.id AND r.version=o.pricing_version`;

module.exports = function mount(app, { db, needAdmin, settings, price, normPhone }) {
  const { q, one, run, ins } = db;
  const A = fn => [needAdmin, fn];
  const asyncH = fn => (req, res, next) => fn(req, res, next).catch(next); // express 5 already forwards rejections; kept explicit for clarity
  const needVendor = async (req, res, next) => {
    if (!req.vendorId) return res.status(401).json({ error: 'سجّل دخول الشريك' });
    req.provider = await one("SELECT * FROM providers WHERE vendor_id=?", req.vendorId);
    req.provider ? next() : res.status(401).json({ error: 'سجّل دخول الشريك' });
  };
  const audit = (actor, action, entity, id, detail) => run('INSERT INTO audit_logs(actor,action,entity,entity_id,detail) VALUES(?,?,?,?,?)', actor, action, entity, id ?? null, detail == null ? null : JSON.stringify(detail).slice(0, 4000));
  const tplKey = o => o.calc_template || o.service_category || o.service_slug;

  // ---------- keep services / providers / primary offers in step with categories + vendor accounts
  let syncing = null, lastSync = 0;
  async function syncAll(force) {
    if (!force && Date.now() - lastSync < 3000) return;
    if (syncing) return syncing;
    return syncing = (async () => {
      await run(`INSERT INTO services(slug,category,name_ar,sort_order,is_active) SELECT c.slug,c.slug,c.label,c.sort_order,c.is_active FROM vendor_categories c WHERE NOT EXISTS (SELECT 1 FROM services s WHERE s.slug=c.slug)`);
      await run(`UPDATE services s SET name_ar=c.label, is_active=c.is_active, sort_order=c.sort_order FROM vendor_categories c WHERE c.slug=s.slug AND s.category=c.slug AND (s.name_ar<>c.label OR s.is_active IS DISTINCT FROM c.is_active OR s.sort_order IS DISTINCT FROM c.sort_order)`);
      await run(`INSERT INTO providers(kind,vendor_id,name,phone,status,sort_order) SELECT 'vendor',v.id,v.name,v.phone,'approved',COALESCE(v.sort_order,0) FROM vendors v WHERE NOT EXISTS (SELECT 1 FROM providers p WHERE p.vendor_id=v.id)`);
      await run(`UPDATE providers p SET name=v.name, phone=v.phone, sort_order=COALESCE(v.sort_order,0),
        status=CASE WHEN v.status IN ('suspended','inactive') THEN 'suspended' WHEN COALESCE(v.status,'approved')<>'approved' THEN 'pending' WHEN COALESCE(v.is_active,1)=0 THEN 'suspended' ELSE 'approved' END
        FROM vendors v WHERE v.id=p.vendor_id`);
      await run(`INSERT INTO service_offers(service_id,provider_id,title,quality,status,is_primary,is_active)
        SELECT s.id,p.id,'العرض الأساسي','standard','approved',1,1 FROM vendors v JOIN providers p ON p.vendor_id=v.id JOIN services s ON s.slug=v.category
        WHERE NOT EXISTS (SELECT 1 FROM service_offers o WHERE o.provider_id=p.id AND o.is_primary=1)`);
      // the primary offer mirrors the vendor's profile page (price range, lead time, terms). Visibility follows the provider status.
      await run(`UPDATE service_offers o SET service_id=s.id, description=v.about, price_from=v.price_from, price_to=v.price_to, price_unit=v.price_unit, price_note=v.price_note,
        lead_days=v.lead_days, deposit_pct=v.deposit_pct, terms=v.terms, updated_at=now()
        FROM providers p JOIN vendors v ON v.id=p.vendor_id JOIN services s ON s.slug=v.category WHERE o.provider_id=p.id AND o.is_primary=1
        AND (o.service_id<>s.id OR o.description IS DISTINCT FROM v.about OR o.price_from IS DISTINCT FROM v.price_from OR o.price_to IS DISTINCT FROM v.price_to OR o.price_unit IS DISTINCT FROM v.price_unit
          OR o.price_note IS DISTINCT FROM v.price_note OR o.lead_days IS DISTINCT FROM v.lead_days OR o.deposit_pct IS DISTINCT FROM v.deposit_pct OR o.terms IS DISTINCT FROM v.terms)`);
      // prices: new pricing version whenever the vendor's own calculator prices changed
      const rows = await q(`SELECT o.id, o.pricing_version, r.rules, v.calc, v.category FROM service_offers o JOIN providers p ON p.id=o.provider_id JOIN vendors v ON v.id=p.vendor_id
        LEFT JOIN offer_pricing_rules r ON r.offer_id=o.id AND r.version=o.pricing_version WHERE o.is_primary=1`);
      for (const r of rows) {
        const now = CT.clean(r.category, r.calc), cur = PE.json(r.rules, null);
        if (cur === null) { await run('INSERT INTO offer_pricing_rules(offer_id,version,rules,extras,created_by) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING', r.id, r.pricing_version, canon(now), '{}', 'sync'); continue; }
        if (canon(now) !== canon(cur)) await newVersion(r.id, now, null, 'vendor-profile', cur);
      }
      // the platform's own e-invitations offer (priced by the existing invite plans)
      const ei = await one("SELECT id FROM services WHERE slug='e-invitations'"), pl = await one("SELECT id FROM providers WHERE kind='platform'");
      if (ei && pl && !(await one("SELECT 1 x FROM service_offers WHERE provider_id=? AND pricing_model='invite_plan'", pl.id))) {
        const id = await ins(`INSERT INTO service_offers(service_id,provider_id,title,description,quality,pricing_model,status,price_unit,priority,lead_days) VALUES(?,?,?,?,?,?,?,?,?,?)`,
          ei.id, pl.id, 'باقات ارحبوا للدعوات', 'إرسال واتساب بالاسم، تأكيد حضور، باركود ذكي وماسح بوابة — بتسعيرة المنصة المعلنة.', 'premium', 'invite_plan', 'approved', 'للدعوة', -10, 0);
        await run("INSERT INTO offer_pricing_rules(offer_id,version,rules,extras,created_by) VALUES(?,1,'{}','{}','system')", id);
        for (const [i, f] of ['إرسال الدعوات عبر واتساب باسم كل مدعو', 'تأكيد الحضور (سأحضر / أعتذر)', 'باركود فريد مانع للتكرار وماسح بوابة'].entries()) await run('INSERT INTO offer_features(offer_id,label,included,sort_order) VALUES(?,?,1,?)', id, f, i);
      }
      lastSync = Date.now();
    })().finally(() => { syncing = null; });
  }

  // ---------- price governance
  // A change either goes live at once (true) or waits for the platform's review while the old price stays live ('pending'); false = nothing changed.
  // Versions only ever grow; the live one is service_offers.pricing_version. Nothing already booked is touched: bookings keep their own snapshot.
  const flat = (v, path = '', out = {}) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) flat(x, path + '/' + k, out); else if (Number.isFinite(Number(v))) out[path] = Number(v); return out; };
  // the largest relative move of any price (a price that appears or disappears counts as 100%)
  const priceShift = (a, b) => { const x = flat(a), y = flat(b); let m = 0; for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { const p = x[k] || 0, n = y[k] || 0; if (p !== n) m = Math.max(m, p ? Math.abs(n - p) / p * 100 : 100); } return Math.round(m * 10) / 10; };
  const pricedRules = r => Object.values(PE.json(r, {})).some(v => Number(v) > 0);
  const isPriced = o => o.pricing_model === 'invite_plan' || (o.pricing_model === 'quote' ? Number(o.price_from) > 0 : pricedRules(o.rules));
  // review applies to a partner's change to a price that customers already see; the platform's own prices and first-time pricing go straight through
  const needsReview = (S, o, newRules, newExtras) => {
    if (o.status !== 'approved' || o.provider_kind !== 'vendor' || !isPriced(o)) return false;
    if (S.vendorPriceReview) return true;
    const pct = Number(S.priceReviewPct) || 0;
    return pct > 0 && priceShift({ r: o.rules, e: o.extras }, { r: newRules ?? o.rules, e: newExtras ?? o.extras }) >= pct;
  };

  async function newVersion(offerId, rules, extras, actor, oldRules, opt = {}) {
    const o = await one('SELECT pricing_version v, (SELECT max(version) FROM offer_pricing_rules WHERE offer_id=service_offers.id) mx FROM service_offers WHERE id=?', offerId);
    const cur = await one('SELECT rules,extras FROM offer_pricing_rules WHERE offer_id=? AND version=?', offerId, o.v);
    const nr = canon(rules ?? PE.json(cur && cur.rules, {})), ne = canon(extras ?? PE.json(cur && cur.extras, {}));
    const same = r => r && canon(PE.json(r.rules, {})) === nr && canon(PE.json(r.extras, {})) === ne;
    const pend = await one("SELECT version,rules,extras FROM offer_pricing_rules WHERE offer_id=? AND status='pending'", offerId);
    if (same(cur)) { if (pend) await settle(offerId, pend.version, 'rejected', 'system', 'أُلغي بإعادة السعر المعتمد'); return false; }   // back to the live price: nothing to review
    if (opt.pending && same(pend)) return 'pending';           // the same request again
    const v = (o.mx || o.v) + 1, old = canon({ rules: oldRules ?? PE.json(cur && cur.rules, {}), extras: PE.json(cur && cur.extras, {}) }), neu = canon({ rules: PE.json(nr, {}), extras: PE.json(ne, {}) });
    await run('INSERT INTO offer_pricing_rules(offer_id,version,rules,extras,created_by,status) VALUES(?,?,?,?,?,?)', offerId, v, nr, ne, actor, opt.pending ? 'pending' : 'approved');
    if (pend) await settle(offerId, pend.version, 'rejected', 'system', 'استُبدل بطلب أحدث');   // only the latest request is open
    if (opt.pending) { await run('INSERT INTO pricing_history(offer_id,version,actor,old_rules,new_rules,event,note) VALUES(?,?,?,?,?,?,?)', offerId, v, actor, old, neu, 'submitted', opt.note || null); return 'pending'; }
    await run('UPDATE service_offers SET pricing_version=?, updated_at=now() WHERE id=?', v, offerId);
    await run('INSERT INTO pricing_history(offer_id,version,actor,old_rules,new_rules,event,note) VALUES(?,?,?,?,?,?,?)', offerId, v, actor, old, neu, 'applied', opt.note || null);
    await priceWentLive(offerId, v);
    return true;
  }
  // close an open request (rejected / superseded); approval is in approvePrice because it moves the live pointer
  async function settle(offerId, version, status, by, note) {
    await run("UPDATE offer_pricing_rules SET status=?, reviewed_by=?, reviewed_at=now(), review_note=? WHERE offer_id=? AND version=? AND status='pending'", status, by, note || null, offerId, version);
    const r = await one('SELECT rules,extras,created_by FROM offer_pricing_rules WHERE offer_id=? AND version=?', offerId, version), live = await one('SELECT r.rules,r.extras FROM service_offers o JOIN offer_pricing_rules r ON r.offer_id=o.id AND r.version=o.pricing_version WHERE o.id=?', offerId);
    if (by !== 'system') await run('INSERT INTO pricing_history(offer_id,version,actor,old_rules,new_rules,event,note) VALUES(?,?,?,?,?,?,?)', offerId, version, by, canon({ rules: PE.json(live && live.rules, {}), extras: PE.json(live && live.extras, {}) }), canon({ rules: PE.json(r.rules, {}), extras: PE.json(r.extras, {}) }), 'rejected', note || null);
  }
  async function approvePrice(offerId, version, by, note) {
    const r = await one("SELECT * FROM offer_pricing_rules WHERE offer_id=? AND version=? AND status='pending'", offerId, version); if (!r) return false;
    const o = await getOffer(offerId), old = canon({ rules: o.rules, extras: o.extras });
    await run("UPDATE offer_pricing_rules SET status='approved', reviewed_by=?, reviewed_at=now(), review_note=? WHERE offer_id=? AND version=?", by, note || null, offerId, version);
    await run('UPDATE service_offers SET pricing_version=?, updated_at=now() WHERE id=?', version, offerId);
    await run('INSERT INTO pricing_history(offer_id,version,actor,old_rules,new_rules,event,note) VALUES(?,?,?,?,?,?,?)', offerId, version, by, old, canon({ rules: PE.json(r.rules, {}), extras: PE.json(r.extras, {}) }), 'approved', note || null);
    if (o.is_primary && o.vendor_id) await run('UPDATE vendors SET calc=? WHERE id=?', canon(PE.json(r.rules, {})), o.vendor_id);   // the partner's own page follows the approved price
    await priceWentLive(offerId, version);
    return true;
  }
  // customers holding this offer in an open, unpaid cart are told once per price version (carts that were never tied to a customer see the change when the cart is re-priced)
  async function priceWentLive(offerId, version) {
    try {
      const OMS = app.locals.orders, o = await visibleOffer(offerId); if (!OMS || !o) return 0;
      const S = await settings(); let n = 0;
      for (const c of await q("SELECT token,case_id,items FROM carts WHERE status='open' AND case_id IS NOT NULL AND items @> ?::jsonb", JSON.stringify([{ offerId }]))) {
        const it = (c.items || []).find(i => Number(i.offerId) === offerId), qt = it && await priceOffer(o, it.inputs, S.vatPercent, S), was = Number(it && it.total);
        if (!qt || !qt.available || qt.quoteOnly || !Number.isFinite(was) || Math.abs(was - qt.total) < 0.01) continue;
        const ins1 = await run('INSERT INTO cart_price_notices(token,offer_id,version,case_id,old_total,new_total) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING', c.token, offerId, version, c.case_id, was, qt.total);
        if (!ins1.rowCount) continue;
        await db.tx(async h => { const cs = await h.one('SELECT * FROM cases WHERE id=?', c.case_id); if (cs && cs.status === 'open' && ['INITIATED', 'REQUIREMENTS'].includes(cs.stage)) n += await OMS.svc.notify(h, cs, 'price_changed', { title: o.title, was: PE.r2(was), now: qt.total }, { only: ['customer'] }); });
      }
      return n;
    } catch (e) { console.error('[price-notice]', e.message); return 0; }   // a notice failing never blocks a price
  }

  // ---------- input cleaning
  const cleanExtras = b => {
    b = PE.json(b, {}); const e = {};
    const cf = {}; for (const [c, v] of Object.entries(PE.json(b.city_fees, {})).slice(0, 60)) { const n = num(v, 0, 1e6); if (n != null && n > 0 && txt(c, 60)) cf[txt(c, 60)] = n; } if (Object.keys(cf).length) e.city_fees = cf;
    const d = num(b.discount_pct, 0, 90); if (d) e.discount_pct = d;
    const m = num(b.min_order, 0, 1e7); if (m) e.min_order = m;
    const t = (Array.isArray(b.tiers) ? b.tiers : []).slice(0, 8).map(x => ({ from: num(x && x.from, 0, 1e6), price: num(x && x.price, 0, 1e6) })).filter(x => x.from != null && x.price != null);
    if (t.length) e.tiers = t.sort((a, b) => a.from - b.from);
    return e;
  };
  const cleanCities = v => { let a = PE.json(v, []); if (!Array.isArray(a)) a = []; return [...new Set(a.map(c => txt(c, 60)).filter(Boolean))].slice(0, 60); };
  const FIELDS = b => ({
    title: txt(b.title, 120), description: txt(b.description, 2000), quality: QUALITY.includes(b.quality) ? b.quality : 'standard',
    price_from: num(b.price_from, 0, 1e7), price_to: num(b.price_to, 0, 1e7), price_unit: txt(b.price_unit, 40), price_note: txt(b.price_note, 300),
    min_qty: num(b.min_qty, 0, 1e6), max_qty: num(b.max_qty, 0, 1e6), lead_days: num(b.lead_days, 0, 730), deposit_pct: num(b.deposit_pct, 0, 100),
    terms: txt(b.terms, 1000), cancellation: txt(b.cancellation, 1000), cities: JSON.stringify(cleanCities(b.cities)),
  });
  const FCOLS = ['title', 'description', 'quality', 'price_from', 'price_to', 'price_unit', 'price_note', 'min_qty', 'max_qty', 'lead_days', 'deposit_pct', 'terms', 'cancellation', 'cities'];
  const cleanFeatures = v => (Array.isArray(v) ? v : []).slice(0, 25).map(f => ({ label: txt(f && f.label, 100), included: f && (f.included === false || f.included === 0) ? 0 : 1 })).filter(f => f.label);
  const cleanAvail = v => (Array.isArray(v) ? v : []).slice(0, 40).map(a => ({ kind: a && a.kind === 'peak' ? 'peak' : 'blocked', date_from: txt(a && a.date_from, 10), date_to: txt(a && a.date_to, 10), surcharge_pct: num(a && a.surcharge_pct, 0, 300) || 0, note: txt(a && a.note, 80) }))
    .filter(a => ISO.test(a.date_from) && ISO.test(a.date_to) && a.date_to >= a.date_from);
  async function saveChildren(offerId, b) {
    if (b.features !== undefined) { await run('DELETE FROM offer_features WHERE offer_id=?', offerId); let n = 0; for (const f of cleanFeatures(b.features)) await run('INSERT INTO offer_features(offer_id,label,included,sort_order) VALUES(?,?,?,?)', offerId, f.label, f.included, n++); }
    if (b.availability !== undefined) { await run('DELETE FROM offer_availability WHERE offer_id=?', offerId); for (const a of cleanAvail(b.availability)) await run('INSERT INTO offer_availability(offer_id,kind,date_from,date_to,surcharge_pct,note) VALUES(?,?,?,?,?,?)', offerId, a.kind, a.date_from, a.date_to, a.surcharge_pct, a.note); }
  }

  // ---------- loading offers with everything the engine needs
  const withChildren = async offers => {
    if (!offers.length) return offers;
    const ids = offers.map(o => o.id);
    const [feats, av, areas, reqs] = await Promise.all([
      q('SELECT offer_id,label,included FROM offer_features WHERE offer_id = ANY(?) ORDER BY sort_order,id', ids),
      q("SELECT offer_id,kind,to_char(date_from,'YYYY-MM-DD') AS date_from,to_char(date_to,'YYYY-MM-DD') AS date_to,surcharge_pct,note FROM offer_availability WHERE offer_id = ANY(?) ORDER BY date_from", ids),
      q('SELECT provider_id,city FROM provider_service_areas WHERE provider_id = ANY(?)', [...new Set(offers.map(o => o.provider_id))]),
      q("SELECT offer_id,version,status,rules,extras,created_by,created_at,reviewed_by,reviewed_at,review_note FROM offer_pricing_rules WHERE offer_id = ANY(?) AND status IN ('pending','rejected') ORDER BY version DESC", ids),
    ]);
    for (const o of offers) {
      o.rules = PE.json(o.rules, {}); o.extras = PE.json(o.extras, {});
      o.features = feats.filter(f => f.offer_id === o.id).map(f => ({ label: f.label, included: !!f.included }));
      o.availability = av.filter(a => a.offer_id === o.id);
      const own = cleanCities(o.cities); o.cities = own.length ? own : areas.filter(a => a.provider_id === o.provider_id).map(a => a.city);
      o.tpl = CT.template(tplKey(o));
      const mine = reqs.filter(r => r.offer_id === o.id && r.version > o.pricing_version), shape = r => r && ({ version: r.version, rules: PE.json(r.rules, {}), extras: PE.json(r.extras, {}), by: r.created_by, at: r.created_at, note: r.review_note, reviewedBy: r.reviewed_by });
      o.pending_price = shape(mine.find(r => r.status === 'pending')); o.rejected_price = o.pending_price ? null : shape(mine.find(r => r.status === 'rejected' && r.reviewed_by !== 'system'));
    }
    return offers;
  };
  const getOffer = async id => (await withChildren(await q(OFFER_SQL + ' WHERE o.id=?', id)))[0];
  const visibleOffer = async id => (await withChildren(await q(`${OFFER_SQL} WHERE o.id=? AND ${VIS}`, id)))[0];
  const vat = async () => (await settings()).vatPercent || 0;

  // price one offer (invite-plan offers are priced by the platform's existing plan pricing)
  async function priceOffer(o, inputs, vatPct, S, noOfferDiscount) {
    if (o.pricing_model === 'invite_plan') {
      const p = price('qr_whatsapp', 0, S);
      return { available: true, external: true, lines: [], subtotal: p.total, discount: 0, vat: 0, total: p.total, note: `ابتداءً من ${p.invites} دعوة`, link: '/category/e-invitations#calculator', missing: [] };
    }
    const extras = noOfferDiscount ? { ...o.extras, discount_pct: 0 } : o.extras;
    return PE.quote({ tpl: o.tpl, offer: o, rules: o.rules, extras, availability: o.availability, inputs, vatPct });
  }
  const publicShape = (o, qt, from) => ({
    id: o.id, title: o.title, description: o.description, quality: o.quality, pricing_model: o.pricing_model, version: o.pricing_version,
    provider: { id: o.provider_id, kind: o.provider_kind, name: o.provider_name, vendorId: o.vendor_id, cover: o.cover },
    features: o.features, media: o.media || [], from, quote: qt, terms: o.terms, cancellation: o.cancellation, lead_days: o.lead_days, deposit_pct: o.deposit_pct,
    cities: o.cities, price_unit: o.price_unit, price_note: o.price_note, min_qty: o.min_qty, max_qty: o.max_qty,
  });

  // ================= public =================
  app.get('/api/services', asyncH(async (req, res) => {
    await syncAll();
    res.json(await q(`SELECT s.id,s.slug,s.name_ar,s.name_en,s.description,(SELECT count(*) FROM service_offers o JOIN providers p ON p.id=o.provider_id WHERE o.service_id=s.id AND ${VIS}) AS offers
      FROM services s WHERE COALESCE(s.is_active,1)=1 ORDER BY s.sort_order,s.id`));
  }));

  // Fair comparison: every eligible offer priced from the same specification.
  async function compare(slug, body) {
    await syncAll();
    const s = await one('SELECT * FROM services WHERE slug=? AND COALESCE(is_active,1)=1', slug); if (!s) return null;
    const S = await settings(), V = S.vatPercent || 0;
    const offers = await withChildren(await q(`${OFFER_SQL} WHERE s.id=? AND ${VIS} ORDER BY (p.kind='platform') DESC, o.priority, p.sort_order, o.id`, s.id));
    const tpl = CT.template(s.calc_template || s.category || s.slug);
    const want = QUALITY.includes(body.quality) ? body.quality : '';
    // an offer shows its own media; the primary offer (the partner's profile) falls back to the partner page's media
    const gallery = await app.locals.media.approved(offers.flatMap(o => [['offer', o.id], ...(o.is_primary && o.vendor_id ? [['vendor', o.vendor_id]] : [])]));
    for (const o of offers) o.media = gallery.get('offer:' + o.id) || (o.is_primary ? gallery.get('vendor:' + o.vendor_id) : null) || [];
    let out = [];
    for (const o of offers) {
      if (want && o.quality !== want) continue;
      const qt = await priceOffer(o, body.inputs, V, S);
      out.push(publicShape(o, qt, PE.startingPrice(o.tpl, o, o.rules, o.extras)));
    }
    const plat = out.filter(x => x.provider.kind === 'platform'), rest = out.filter(x => x.provider.kind !== 'platform');
    const by = body.sort === 'price' ? (a, b) => (b.quote.available - a.quote.available) || ((a.quote.total ?? 9e12) - (b.quote.total ?? 9e12))
      : body.sort === 'quality' ? (a, b) => QRANK[b.quality] - QRANK[a.quality] : null;
    if (by) rest.sort(by);
    const cities = new Set(PE.json(s.cities, [])); if (!cities.size) { for (const o of offers) o.cities.forEach(c => cities.add(c)); (await q("SELECT DISTINCT v.city FROM vendors v JOIN providers p ON p.vendor_id=v.id JOIN service_offers o ON o.provider_id=p.id WHERE o.service_id=? AND v.city<>''", s.id)).forEach(r => cities.add(r.city)); }
    return { service: { id: s.id, slug: s.slug, name: s.name_ar }, template: tpl, cities: [...cities].sort(), vatPct: V, offers: [...plat, ...rest] };
  }
  app.post('/api/services/:slug/compare', asyncH(async (req, res) => { const r = await compare(req.params.slug, req.body || {}); r ? res.json(r) : res.status(404).json({ error: 'الخدمة غير موجودة' }); }));

  app.post('/api/offers/:id/quote', asyncH(async (req, res) => {
    await syncAll(); const o = await visibleOffer(parseInt(req.params.id, 10) || 0); if (!o) return res.status(404).json({ error: 'العرض غير متاح' });
    res.json({ offerId: o.id, version: o.pricing_version, ...(await priceOffer(o, (req.body || {}).inputs, await vat(), await settings())) });
  }));

  // The cart lives in the browser; before payment/booking it is re-priced here and any change is reported.
  app.post('/api/cart/validate', asyncH(async (req, res) => {
    await syncAll(); const S = await settings(), items = (Array.isArray(req.body.items) ? req.body.items : []).slice(0, 20), out = [];
    for (const it of items) {
      if (it.modelId) { out.push(await modelLine(req, it, S)); continue; }
      const o = await visibleOffer(parseInt(it.offerId, 10) || 0);
      if (!o) { out.push({ offerId: it.offerId, available: false, reason: 'لم يعد العرض متاحاً', changed: true }); continue; }
      const qt = await priceOffer(o, it.inputs, S.vatPercent, S), was = Number(it.total);
      out.push({ offerId: o.id, title: o.title, provider: o.provider_name, service: o.service_name, version: o.pricing_version, quote: qt, available: qt.available, reason: qt.reason, total: qt.total, changed: !Number.isFinite(was) || Math.abs(was - qt.total) > 0.009 || !qt.available });
    }
    res.json({ items: out, changed: out.some(x => x.changed) });
  }));

  // ---------- card models (modules/card-models.js): priced by quantity, booked like an offer line
  const modelQty = it => it && it.inputs && it.inputs.q && it.inputs.q.qty;
  async function modelLine(req, it, S) {
    const CM = req.app.locals.cardModels, m = await CM.visible(it.modelId);
    if (!m) return { modelId: it.modelId, available: false, reason: 'لم يعد النموذج متاحاً', changed: true };
    const qt = CM.quote(m, modelQty(it), S.vatPercent), was = Number(it.total);
    return { modelId: m.id, title: m.title, provider: m.provider_name, service: m.service_name, quote: qt, available: qt.available, reason: qt.reason, total: qt.total, changed: !Number.isFinite(was) || Math.abs(was - qt.total) > 0.009 || !qt.available };
  }

  // ---------- packages (may mix offers from several providers; the discount belongs to the package only)
  async function pkgQuote(pkg, S) {
    const items = await q('SELECT * FROM package_items WHERE package_id=? ORDER BY sort_order,id', pkg.id), lines = []; let sub = 0, ok = items.length > 0;
    for (const it of items) {
      const o = await visibleOffer(it.offer_id);
      if (!o || o.pricing_model !== 'calculator') { ok = false; lines.push({ offerId: it.offer_id, available: false, reason: 'العرض غير متاح' }); continue; }
      const qt = await priceOffer(o, it.inputs, 0, S, true); // offer promo stripped: no double discount
      if (!qt.available || qt.quoteOnly) ok = false; else sub = PE.r2(sub + qt.subtotal);
      lines.push({ offerId: o.id, title: o.title, service: o.service_name, serviceSlug: o.service_slug, provider: o.provider_name, providerKind: o.provider_kind, available: qt.available, reason: qt.reason, amount: qt.subtotal, inputs: qt.inputs, version: o.pricing_version, quote: qt });
    }
    const d = Math.min(100, Math.max(0, Number(pkg.discount_pct) || 0)), discount = PE.r2(sub * d / 100), vatAmt = PE.r2((sub - discount) * (S.vatPercent || 0) / 100);
    return { id: pkg.id, title: pkg.title, description: pkg.description, available: ok, items: lines, subtotal: sub, discountPct: d, discount, vat: vatAmt, total: PE.r2(sub - discount + vatAmt) };
  }
  app.get('/api/packages', asyncH(async (req, res) => {
    await syncAll(); const S = await settings(), out = [];
    for (const p of await q('SELECT * FROM packages WHERE COALESCE(is_active,1)=1 ORDER BY sort_order,id')) { const x = await pkgQuote(p, S); if (x.available) out.push(x); }
    res.json(out);
  }));

  // ---------- bookings: re-price, confirm changes, freeze a snapshot
  const waLink = (phone, text) => phone ? `https://wa.me/${encodeURIComponent(phone)}?text=${encodeURIComponent(text)}` : '';
  app.post('/api/bookings', asyncH(async (req, res) => {
    await syncAll(); const b = req.body || {}, c = b.customer || {}, S = await settings();
    const name = txt(c.name, 80), phone = normPhone(c.phone), city = txt(c.city, 60), date = ISO.test(c.date || '') ? c.date : null;
    if (!name || phone.length < 11) return res.status(400).json({ error: 'اكتب الاسم ورقم جوال صحيح' });
    if (!b.acceptTerms) return res.status(400).json({ error: 'يجب الموافقة على شروط الحجز' });
    let work = [], pkg = null, pq = null;
    if (b.packageId) {
      pkg = await one('SELECT * FROM packages WHERE id=? AND COALESCE(is_active,1)=1', parseInt(b.packageId, 10) || 0); if (!pkg) return res.status(404).json({ error: 'الباقة غير متاحة' });
      pq = await pkgQuote(pkg, S); if (!pq.available) return res.status(409).json({ error: 'الباقة غير متاحة حالياً', changed: true });
      if (b.expected != null && Math.abs(Number(b.expected) - pq.total) > 0.009) return res.status(409).json({ error: 'تغيّر سعر الباقة، راجع السعر الجديد ووافق عليه', changes: [{ packageId: pkg.id, was: Number(b.expected), now: pq.total }], changed: true });
      for (const it of pq.items) work.push({ o: await visibleOffer(it.offerId), qt: it.quote, amount: it.amount, inputs: it.inputs });
    } else {
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 20); if (!items.length) return res.status(400).json({ error: 'السلة فارغة' });
      const changes = [];
      for (const it of items) {
        if (it.modelId) {
          const CM = req.app.locals.cardModels, m = await CM.visible(it.modelId);
          if (!m) return res.status(409).json({ error: 'أحد النماذج لم يعد متاحاً', changed: true, changes: [{ modelId: it.modelId, now: null }] });
          const qt = CM.quote(m, modelQty(it), S.vatPercent);
          if (!qt.available) return res.status(409).json({ error: `«${m.title}»: ${qt.reason}`, changed: true });
          if (it.expected == null || Math.abs(Number(it.expected) - qt.total) > 0.009) changes.push({ modelId: m.id, title: m.title, was: it.expected == null ? null : Number(it.expected), now: qt.total });
          // same shape as an offer, so the snapshot, tracking and supplier messages below need no special case
          work.push({ modelId: m.id, qt, amount: qt.total, inputs: qt.inputs, o: { id: null, service_id: m.service_id, service_name: m.service_name, title: m.title, quality: null, provider_id: m.provider_id, provider_name: m.provider_name, provider_kind: m.provider_kind, provider_phone: m.provider_phone, pricing_version: 0, terms: null, cancellation: null, lead_days: null, deposit_pct: null, features: [] } });
          continue;
        }
        const o = await visibleOffer(parseInt(it.offerId, 10) || 0); if (!o) return res.status(409).json({ error: 'أحد العروض لم يعد متاحاً', changed: true, changes: [{ offerId: it.offerId, now: null }] });
        if (o.pricing_model !== 'calculator') return res.status(400).json({ error: `«${o.title}» لا يُحجز من هنا` });
        const qt = await priceOffer(o, { ...it.inputs, city: (it.inputs && it.inputs.city) || city, date: (it.inputs && it.inputs.date) || date || '' }, S.vatPercent, S);
        if (!qt.available || qt.quoteOnly) return res.status(409).json({ error: `«${o.title}»: ${qt.reason || 'غير متاح بهذه المواصفات'}`, changed: true });
        if (it.expected == null || Math.abs(Number(it.expected) - qt.total) > 0.009) changes.push({ offerId: o.id, title: o.title, was: it.expected == null ? null : Number(it.expected), now: qt.total });
        work.push({ o, qt, amount: qt.total, inputs: qt.inputs });
      }
      if (changes.length) return res.status(409).json({ error: 'تغيّرت الأسعار، راجع المبالغ الجديدة ووافق عليها قبل التأكيد', changes, changed: true });
    }
    const total = pq ? pq.total : PE.r2(work.reduce((a, w) => a + w.amount, 0));
    const bid = await ins('INSERT INTO bookings(user_id,customer_name,customer_phone,city,event_date,notes,package_id,package_discount_pct,total) VALUES(?,?,?,?,?,?,?,?,?)',
      req.user ? req.user.id : null, name, phone, city, date, txt(c.notes, 500), pkg ? pkg.id : null, pq ? pq.discountPct : 0, total);
    const targets = new Map();
    for (const w of work) {
      const o = w.o, snap = { at: new Date().toISOString(), service: { id: o.service_id, name: o.service_name }, offer: { id: o.id, title: o.title, quality: o.quality }, provider: { id: o.provider_id, name: o.provider_name, kind: o.provider_kind },
        pricing_version: o.pricing_version, inputs: w.inputs, lines: w.qt.lines, subtotal: w.qt.subtotal, discount: w.qt.discount || 0, vat: w.qt.vat || 0, total: w.qt.total, package: pq ? { id: pkg.id, title: pkg.title, discountPct: pq.discountPct } : null,
        terms: o.terms, cancellation: o.cancellation, lead_days: o.lead_days, deposit_pct: o.deposit_pct, features: o.features, model: w.modelId ? { id: w.modelId, title: o.title, quantity: w.inputs.q.qty, unit: w.qt.unit } : null };
      await run('INSERT INTO booking_items(booking_id,service_id,offer_id,provider_id,rules_version,inputs,amount,snapshot,model_id) VALUES(?,?,?,?,?,?,?,?,?)', bid, o.service_id, o.id, o.provider_id, o.pricing_version, JSON.stringify(w.inputs), w.amount, JSON.stringify(snap), w.modelId || null);
      const t = targets.get(o.provider_id) || { name: o.provider_name, phone: o.provider_kind === 'platform' ? normPhone(S.platformPhone) : o.provider_phone, lines: [] };
      t.lines.push(`• ${o.service_name} — ${o.title}: ${w.qt.lines.map(l => l.label).join('، ')} — ${PE.r2(w.amount)} ر.س`); targets.set(o.provider_id, t);
    }
    await audit(req.user ? 'user:' + req.user.id : 'customer', 'booking.create', 'booking', bid, { total, items: work.length, package: pkg && pkg.id });
    const OMS = req.app.locals.orders;   // lifecycle: one case per booking, one sub-workflow per service and supplier
    const caseInfo = OMS && await OMS.bridge.bookingCreated({ bookingId: bid, userId: req.user ? req.user.id : null, name, phone, cartToken: String(b.cartToken || '').replace(/[^\w-]/g, '').slice(0, 64) || null, packageTitle: pkg ? pkg.title : null,
      items: work.map(w => ({ kind: 'service', title: `${w.o.service_name} — ${w.o.title}`, provider_id: w.o.provider_id, offer_id: w.o.id, amount: w.amount, deposit_pct: w.o.deposit_pct || 0, scheduled_for: (w.inputs && ISO.test(w.inputs.date || '') ? w.inputs.date : date) || null })) });
    if (req.demo?.bypass && caseInfo && total > 0) await db.tx(tx => OMS.svc.recordPayment(tx, { caseId: caseInfo.id, amount: total, method: 'demo', ref: 'DEMO-BYPASS', idemKey: 'demo-booking:' + bid, actor: { role: 'system' }, note: 'محاكاة فقط — لا تحصيل مالي فعلي' }));
    res.json({ id: bid, ref: caseInfo ? caseInfo.ref : null, total, whatsapp: [...targets.values()].map(t => ({ provider: t.name, url: waLink(t.phone, `السلام عليكم، حجز رقم ${bid} عبر ارحبوا باسم ${name} (${phone}):\n${t.lines.join('\n')}${date ? '\nتاريخ المناسبة: ' + date : ''}${city ? '\nالمدينة: ' + city : ''}`) })) });
  }));

  // ================= admin =================
  const offerRow = o => ({ id: o.id, service_id: o.service_id, service_name: o.service_name, provider_id: o.provider_id, provider_name: o.provider_name, provider_kind: o.provider_kind, vendor_id: o.vendor_id, title: o.title, description: o.description, quality: o.quality,
    pricing_model: o.pricing_model, status: o.status, review_note: o.review_note, is_primary: o.is_primary, is_active: o.is_active, priority: o.priority, price_from: o.price_from, price_to: o.price_to, price_unit: o.price_unit, price_note: o.price_note, min_qty: o.min_qty, max_qty: o.max_qty,
    lead_days: o.lead_days, deposit_pct: o.deposit_pct, terms: o.terms, cancellation: o.cancellation, cities: o.cities, rules: o.rules, extras: o.extras, features: o.features, availability: o.availability, version: o.pricing_version, template: o.tpl, template_key: tplKey(o), priced: isPriced(o), pending_price: o.pending_price || null, rejected_price: o.rejected_price || null });

  app.get('/api/admin/services', ...A(async (req, res) => { await syncAll(true);
    res.json((await q(`SELECT s.*, (SELECT count(*) FROM service_offers o WHERE o.service_id=s.id) AS offers, (SELECT count(*) FROM service_offers o WHERE o.service_id=s.id AND o.status='pending') AS pending FROM services s ORDER BY s.sort_order,s.id`)).map(s => ({ ...s, template: CT.template(s.calc_template || s.category || s.slug) }))); }));
  const svcBody = b => ({ name_ar: txt(b.name_ar, 100), name_en: txt(b.name_en, 100), description: txt(b.description, 2000), calc_template: txt(b.calc_template, 40), cities: JSON.stringify(cleanCities(b.cities)), sort_order: parseInt(b.sort_order, 10) || 0, is_active: b.is_active === false || b.is_active === 0 ? 0 : 1 });
  app.post('/api/admin/services', ...A(async (req, res) => {
    const b = svcBody(req.body); if (!b.name_ar) return res.status(400).json({ error: 'اسم الخدمة مطلوب' });
    let slug = txt(req.body.slug, 40).toLowerCase(); if (!/^[a-z0-9-]+$/.test(slug)) return res.status(400).json({ error: 'المعرّف بالإنجليزية (حروف صغيرة وأرقام وشرطة)' });
    const cat = txt(req.body.category, 40) || null; if (cat && !(await one('SELECT 1 x FROM vendor_categories WHERE slug=?', cat))) return res.status(400).json({ error: 'التصنيف غير موجود' });
    try { const id = await ins('INSERT INTO services(slug,category,name_ar,name_en,description,calc_template,cities,sort_order,is_active) VALUES(?,?,?,?,?,?,?,?,?)', slug, cat, b.name_ar, b.name_en, b.description, b.calc_template || null, b.cities, b.sort_order, b.is_active);
      await audit('admin', 'service.create', 'service', id, { slug }); res.json({ id }); } catch { res.status(409).json({ error: 'المعرّف مستخدم مسبقاً' }); }
  }));
  app.put('/api/admin/services/:id', ...A(async (req, res) => {
    const b = svcBody(req.body); if (!b.name_ar) return res.status(400).json({ error: 'اسم الخدمة مطلوب' });
    const r = await run('UPDATE services SET name_ar=?,name_en=?,description=?,calc_template=?,cities=?,sort_order=?,is_active=? WHERE id=?', b.name_ar, b.name_en, b.description, b.calc_template || null, b.cities, b.sort_order, b.is_active, req.params.id);
    if (!r.rowCount) return res.sendStatus(404); await audit('admin', 'service.update', 'service', +req.params.id, b); res.json({ ok: true });
  }));
  app.delete('/api/admin/services/:id', ...A(async (req, res) => {
    if (await one('SELECT 1 x FROM service_offers WHERE service_id=?', req.params.id)) return res.status(409).json({ error: 'للخدمة عروض — أرشفها (إيقاف) بدل الحذف' });
    await run('DELETE FROM services WHERE id=?', req.params.id); await audit('admin', 'service.delete', 'service', +req.params.id); res.json({ ok: true });
  }));

  app.get('/api/admin/services/:id/offers', ...A(async (req, res) => { await syncAll(true);
    const offers = await withChildren(await q(`${OFFER_SQL} WHERE o.service_id=? ORDER BY (p.kind='platform') DESC, o.priority, o.id`, req.params.id));
    res.json(offers.map(offerRow)); }));
  app.get('/api/admin/providers', ...A(async (req, res) => { await syncAll(true);
    res.json(await q(`SELECT p.*, (SELECT count(*) FROM service_offers o WHERE o.provider_id=p.id) AS offers, (SELECT string_agg(city,'،') FROM provider_service_areas a WHERE a.provider_id=p.id) AS areas FROM providers p ORDER BY (p.kind='platform') DESC, p.sort_order, p.id`)); }));
  app.put('/api/admin/providers/:id/areas', ...A(async (req, res) => {
    const id = parseInt(req.params.id, 10); if (!(await one('SELECT 1 x FROM providers WHERE id=?', id))) return res.sendStatus(404);
    await run('DELETE FROM provider_service_areas WHERE provider_id=?', id); for (const c of cleanCities(req.body.cities)) await run('INSERT INTO provider_service_areas(provider_id,city) VALUES(?,?)', id, c);
    await audit('admin', 'provider.areas', 'provider', id, req.body.cities); res.json({ ok: true });
  }));

  // create an offer for any provider (the platform or a vendor) on any service; no new service is ever duplicated
  app.post('/api/admin/offers', ...A(async (req, res) => {
    const b = req.body, f = FIELDS(b);
    const s = await one('SELECT id,slug,category,calc_template FROM services WHERE id=?', parseInt(b.service_id, 10) || 0), p = await one('SELECT id FROM providers WHERE id=?', parseInt(b.provider_id, 10) || 0);
    if (!s || !p || !f.title) return res.status(400).json({ error: 'الخدمة والمقدّم والعنوان مطلوبة' });
    const status = STATUSES.includes(b.status) ? b.status : 'approved', model = ['calculator', 'quote'].includes(b.pricing_model) ? b.pricing_model : 'calculator';
    if (status === 'approved' && !isPriced({ pricing_model: model, price_from: f.price_from, rules: CT.clean(s.calc_template || s.category || s.slug, b.rules) })) return res.status(400).json({ error: model === 'quote' ? 'اكتب سعراً استرشادياً (من) للعرض قبل اعتماده' : 'حدد أسعار العرض قبل إتاحته للعملاء' });
    let id; try { id = await ins(`INSERT INTO service_offers(service_id,provider_id,${FCOLS.join(',')},pricing_model,status,priority) VALUES(?,?,${FCOLS.map(() => '?').join(',')},?,?,?)`, s.id, p.id, ...FCOLS.map(c => f[c]), model, status, parseInt(b.priority, 10) || 0); }
    catch { return res.status(409).json({ error: 'للمقدّم عرض بالعنوان نفسه في هذه الخدمة' }); }
    await run('INSERT INTO offer_pricing_rules(offer_id,version,rules,extras,created_by) VALUES(?,1,?,?,?)', id, canon(CT.clean(s.calc_template || s.category || s.slug, b.rules)), canon(cleanExtras(b.extras)), 'admin');
    await saveChildren(id, b); await audit('admin', 'offer.create', 'offer', id, { service: s.id, provider: p.id }); res.json({ id });
  }));
  app.put('/api/admin/offers/:id', ...A(async (req, res) => {
    const o = await getOffer(parseInt(req.params.id, 10) || 0); if (!o) return res.sendStatus(404); const b = req.body, f = FIELDS(b); if (!f.title) return res.status(400).json({ error: 'العنوان مطلوب' });
    const model = o.pricing_model === 'invite_plan' ? 'invite_plan' : ['calculator', 'quote'].includes(b.pricing_model) ? b.pricing_model : o.pricing_model;
    try { await run(`UPDATE service_offers SET ${FCOLS.map(c => c + '=?').join(',')},pricing_model=?,priority=?,updated_at=now() WHERE id=?`, ...FCOLS.map(c => f[c]), model, parseInt(b.priority, 10) || 0, o.id); }
    catch { return res.status(409).json({ error: 'للمقدّم عرض بالعنوان نفسه في هذه الخدمة' }); }
    let changed = false;
    if (o.status === 'approved' && o.pricing_model === 'calculator' && b.rules !== undefined && !pricedRules(CT.clean(tplKey(o), b.rules))) return res.status(400).json({ error: 'لا يُترك عرض معتمد بلا أسعار — أوقف العرض بدلاً من ذلك' });
    if (b.rules !== undefined || b.extras !== undefined) changed = await newVersion(o.id, b.rules !== undefined ? CT.clean(tplKey(o), b.rules) : null, b.extras !== undefined ? cleanExtras(b.extras) : null, 'admin:' + (req.admin && req.admin.id || ''), null, { note: txt(b.change_note, 300) });
    if (changed === true && o.is_primary && o.vendor_id && b.rules !== undefined) await run('UPDATE vendors SET calc=? WHERE id=?', canon(CT.clean(tplKey(o), b.rules)), o.vendor_id); // primary prices stay in step with the vendor's own page
    await saveChildren(o.id, b); await audit('admin', 'offer.update', 'offer', o.id, { pricing_changed: changed }); res.json({ ok: true, pricing_changed: changed });
  }));
  app.post('/api/admin/offers/:id/status', ...A(async (req, res) => {
    const st = req.body.status; if (!STATUSES.includes(st)) return res.status(400).json({ error: 'حالة غير صحيحة' });
    if (st === 'approved') { const o = await getOffer(parseInt(req.params.id, 10) || 0); if (!o) return res.sendStatus(404); if (!isPriced(o)) return res.status(409).json({ error: 'لا يُعتمد عرض بلا أسعار — حدد أسعار العرض أولاً' }); }
    const r = await run('UPDATE service_offers SET status=?,review_note=?,updated_at=now() WHERE id=?', st, txt(req.body.note, 300) || null, req.params.id); if (!r.rowCount) return res.sendStatus(404);
    await audit('admin', 'offer.' + st, 'offer', +req.params.id, { note: req.body.note }); res.json({ ok: true });
  }));
  app.post('/api/admin/offers/:id/toggle', ...A(async (req, res) => { await run('UPDATE service_offers SET is_active=1-COALESCE(is_active,1),updated_at=now() WHERE id=?', req.params.id); await audit('admin', 'offer.toggle', 'offer', +req.params.id); res.json({ ok: true }); }));
  app.delete('/api/admin/offers/:id', ...A(async (req, res) => {
    const o = await one('SELECT is_primary,pricing_model FROM service_offers WHERE id=?', req.params.id); if (!o) return res.sendStatus(404);
    if (o.is_primary || o.pricing_model === 'invite_plan') return res.status(409).json({ error: 'عرض أساسي يتبع صفحة المورد — أوقفه بدل الحذف' });
    if (await one('SELECT 1 x FROM booking_items WHERE offer_id=?', req.params.id)) return res.status(409).json({ error: 'للعرض حجوزات سابقة — أوقفه بدل الحذف' });
    if (await one('SELECT 1 x FROM package_items WHERE offer_id=?', req.params.id)) return res.status(409).json({ error: 'العرض ضمن باقة — أزله من الباقة أولاً' });
    await run('DELETE FROM service_offers WHERE id=?', req.params.id); await audit('admin', 'offer.delete', 'offer', +req.params.id); res.json({ ok: true });
  }));
  app.get('/api/admin/offers/:id/history', ...A(async (req, res) => res.json({
    pricing: await q('SELECT version,actor,old_rules,new_rules,created_at FROM pricing_history WHERE offer_id=? ORDER BY id DESC LIMIT 50', req.params.id),
    audit: await q("SELECT actor,action,detail,created_at FROM audit_logs WHERE entity='offer' AND entity_id=? ORDER BY id DESC LIMIT 50", req.params.id),
    bookings: (await one('SELECT count(*) c FROM booking_items WHERE offer_id=?', req.params.id)).c })));

  app.get('/api/admin/bookings', ...A(async (req, res) => {
    const rows = await q("SELECT b.id,b.customer_name,b.customer_phone,b.city,to_char(b.event_date,'YYYY-MM-DD') AS event_date,b.status,b.total,b.package_id,b.created_at FROM bookings b ORDER BY b.id DESC LIMIT 200");
    const items = rows.length ? await q('SELECT booking_id,offer_id,provider_id,rules_version,amount,snapshot FROM booking_items WHERE booking_id = ANY(?) ORDER BY id', rows.map(r => r.id)) : [];
    res.json(rows.map(r => ({ ...r, items: items.filter(i => i.booking_id === r.id).map(i => { const s = PE.json(i.snapshot, {}); return { offer_id: i.offer_id, version: i.rules_version, amount: i.amount, service: s.service && s.service.name, offer: s.offer && s.offer.title, provider: s.provider && s.provider.name }; }) })));
  }));
  app.post('/api/admin/bookings/:id/status', ...A(async (req, res) => {
    if (!['requested', 'confirmed', 'cancelled', 'completed'].includes(req.body.status)) return res.status(400).json({ error: 'حالة غير صحيحة' });
    const via = req.app.locals.orders && await req.app.locals.orders.bridge.bookingStatus(+req.params.id, req.body.status, { role: 'admin', id: req.admin && req.admin.id }).catch(e => ({ error: e }));
    if (via && via.error) return res.status(via.error.status || 409).json({ error: via.error.message });
    if (!via || !via.handled) await run('UPDATE bookings SET status=? WHERE id=?', req.body.status, req.params.id);   // legacy booking without a case
    await audit('admin', 'booking.' + req.body.status, 'booking', +req.params.id); res.json({ ok: true });
  }));

  // packages
  const pkgBody = async b => {
    const items = [];
    for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, 20)) { const o = await one('SELECT id FROM service_offers WHERE id=?', parseInt(it && it.offer_id, 10) || 0); if (o) items.push({ offer_id: o.id, inputs: JSON.stringify(PE.json(it.inputs, {})) }); }
    return { title: txt(b.title, 120), description: txt(b.description, 500), discount_pct: num(b.discount_pct, 0, 90) || 0, is_active: b.is_active === false || b.is_active === 0 ? 0 : 1, sort_order: parseInt(b.sort_order, 10) || 0, items };
  };
  const savePkgItems = async (id, items) => { await run('DELETE FROM package_items WHERE package_id=?', id); let n = 0; for (const it of items) await run('INSERT INTO package_items(package_id,offer_id,inputs,sort_order) VALUES(?,?,?,?)', id, it.offer_id, it.inputs, n++); };
  app.get('/api/admin/packages', ...A(async (req, res) => { const S = await settings(), out = [];
    for (const p of await q('SELECT * FROM packages ORDER BY sort_order,id')) out.push({ ...p, items: await q('SELECT offer_id,inputs FROM package_items WHERE package_id=? ORDER BY sort_order,id', p.id), quote: await pkgQuote(p, S) });
    res.json(out); }));
  app.post('/api/admin/packages', ...A(async (req, res) => {
    const b = await pkgBody(req.body); if (!b.title || !b.items.length) return res.status(400).json({ error: 'اسم الباقة وعرض واحد على الأقل' });
    const id = await ins('INSERT INTO packages(title,description,discount_pct,is_active,sort_order) VALUES(?,?,?,?,?)', b.title, b.description, b.discount_pct, b.is_active, b.sort_order); await savePkgItems(id, b.items);
    await audit('admin', 'package.create', 'package', id); res.json({ id });
  }));
  app.put('/api/admin/packages/:id', ...A(async (req, res) => {
    const b = await pkgBody(req.body); if (!b.title || !b.items.length) return res.status(400).json({ error: 'اسم الباقة وعرض واحد على الأقل' });
    const r = await run('UPDATE packages SET title=?,description=?,discount_pct=?,is_active=?,sort_order=? WHERE id=?', b.title, b.description, b.discount_pct, b.is_active, b.sort_order, req.params.id); if (!r.rowCount) return res.sendStatus(404);
    await savePkgItems(+req.params.id, b.items); await audit('admin', 'package.update', 'package', +req.params.id); res.json({ ok: true });
  }));
  app.delete('/api/admin/packages/:id', ...A(async (req, res) => { await run('DELETE FROM packages WHERE id=?', req.params.id); await audit('admin', 'package.delete', 'package', +req.params.id); res.json({ ok: true }); }));

  // ================= vendor (own offers only) =================
  const mine = async (req, id) => { const o = await getOffer(parseInt(id, 10) || 0); return o && o.provider_id === req.provider.id ? o : null; };
  app.get('/api/vendor/offers', needVendor, asyncH(async (req, res) => { await syncAll();
    const offers = await withChildren(await q(`${OFFER_SQL} WHERE o.provider_id=? ORDER BY o.is_primary DESC, o.id`, req.provider.id));
    const services = await q('SELECT id,slug,name_ar,category,calc_template FROM services WHERE COALESCE(is_active,1)=1 ORDER BY sort_order,id');
    res.json({ offers: offers.map(offerRow), services: services.map(s => ({ id: s.id, name: s.name_ar, template: CT.template(s.calc_template || s.category || s.slug) })), quality: QUALITY }); }));
  app.post('/api/vendor/offers', needVendor, asyncH(async (req, res) => {
    const b = req.body, f = FIELDS(b), s = await one('SELECT id,slug,category,calc_template FROM services WHERE id=? AND COALESCE(is_active,1)=1', parseInt(b.service_id, 10) || 0);
    if (!s || !f.title) return res.status(400).json({ error: 'اختر الخدمة واكتب عنوان العرض' });
    let id; try { id = await ins(`INSERT INTO service_offers(service_id,provider_id,${FCOLS.join(',')},status,pricing_model) VALUES(?,?,${FCOLS.map(() => '?').join(',')},'pending','calculator')`, s.id, req.provider.id, ...FCOLS.map(c => f[c])); }
    catch { return res.status(409).json({ error: 'لديك عرض بالعنوان نفسه في هذه الخدمة' }); }
    await run('INSERT INTO offer_pricing_rules(offer_id,version,rules,extras,created_by) VALUES(?,1,?,?,?)', id, canon(CT.clean(s.calc_template || s.category || s.slug, b.rules)), canon(cleanExtras(b.extras)), 'vendor:' + req.vendorId);
    await saveChildren(id, b); await audit('vendor:' + req.vendorId, 'offer.create', 'offer', id, { service: s.id }); res.json({ id, status: 'pending' });
  }));
  app.put('/api/vendor/offers/:id', needVendor, asyncH(async (req, res) => {
    const o = await mine(req, req.params.id); if (!o) return res.sendStatus(404); const b = req.body, f = FIELDS(b); if (!f.title) return res.status(400).json({ error: 'العنوان مطلوب' });
    if (o.pricing_model === 'invite_plan') return res.status(403).json({ error: 'غير مسموح' });
    // primary offer descriptive fields come from the profile page (vendors.js); here only offer-specific ones
    const cols = o.is_primary ? ['title', 'quality', 'min_qty', 'max_qty', 'cancellation', 'cities'] : FCOLS;
    try { await run(`UPDATE service_offers SET ${cols.map(c => c + '=?').join(',')},updated_at=now() WHERE id=?`, ...cols.map(c => f[c]), o.id); } catch { return res.status(409).json({ error: 'لديك عرض بالعنوان نفسه في هذه الخدمة' }); }
    let changed = false;
    if (b.rules !== undefined || b.extras !== undefined) {
      const rules = b.rules !== undefined ? CT.clean(tplKey(o), b.rules) : null, extras = b.extras !== undefined ? cleanExtras(b.extras) : null;
      if (o.status === 'approved' && o.pricing_model === 'calculator' && rules && !pricedRules(rules)) return res.status(400).json({ error: 'لا يُترك عرض معتمد بلا أسعار — حدد أسعاره، أو أوقف العرض' });
      // governance: with price review on, the new price waits for the platform and the current one stays in force until it is approved
      changed = await newVersion(o.id, rules, extras, 'vendor:' + req.vendorId, null, { pending: needsReview(await settings(), o, rules, extras), note: txt(b.change_note, 300) });
      if (changed === true && o.is_primary && rules) await run('UPDATE vendors SET calc=? WHERE id=?', canon(rules), req.vendorId);
    }
    if (o.status === 'rejected') await run("UPDATE service_offers SET status='pending',review_note=NULL WHERE id=?", o.id);
    await saveChildren(o.id, b); await audit('vendor:' + req.vendorId, 'offer.update', 'offer', o.id, { pricing_changed: !!changed, pricing_pending: changed === 'pending' }); res.json({ ok: true, pricing_changed: changed === true, pricing_pending: changed === 'pending' });
  }));
  app.post('/api/vendor/offers/:id/toggle', needVendor, asyncH(async (req, res) => { const o = await mine(req, req.params.id); if (!o) return res.sendStatus(404);
    if (!o.is_active && !isPriced(o)) return res.status(409).json({ error: 'حدد أسعار العرض أولاً ثم فعّله' });
    await run('UPDATE service_offers SET is_active=1-COALESCE(is_active,1),updated_at=now() WHERE id=?', o.id); await audit('vendor:' + req.vendorId, 'offer.toggle', 'offer', o.id); res.json({ ok: true }); }));
  app.delete('/api/vendor/offers/:id', needVendor, asyncH(async (req, res) => {
    const o = await mine(req, req.params.id); if (!o) return res.sendStatus(404);
    if (o.is_primary) return res.status(409).json({ error: 'العرض الأساسي يتبع صفحتك — أوقفه بدل الحذف' });
    if (await one('SELECT 1 x FROM booking_items WHERE offer_id=?', o.id) || await one('SELECT 1 x FROM package_items WHERE offer_id=?', o.id)) return res.status(409).json({ error: 'للعرض حجوزات أو باقات مرتبطة — أوقفه بدل الحذف' });
    await run('DELETE FROM service_offers WHERE id=?', o.id); await audit('vendor:' + req.vendorId, 'offer.delete', 'offer', o.id); res.json({ ok: true });
  }));
  // a vendor sees only the booking lines that belong to them
  app.get('/api/vendor/bookings', needVendor, asyncH(async (req, res) => res.json((await q(`SELECT b.id,b.customer_name,b.customer_phone,b.city,to_char(b.event_date,'YYYY-MM-DD') AS event_date,b.status,b.created_at,i.offer_id,i.amount,i.rules_version,i.snapshot
    FROM booking_items i JOIN bookings b ON b.id=i.booking_id WHERE i.provider_id=? ORDER BY b.id DESC LIMIT 100`, req.provider.id)).map(r => { const s = PE.json(r.snapshot, {}); delete r.snapshot; return { ...r, offer: s.offer && s.offer.title, service: s.service && s.service.name, lines: s.lines }; }))));

  // ---------- the partner's own profile page carries the prices of their primary offer: those edits follow the same review path
  async function profilePrice(vendorId, rules) {
    const o = await one('SELECT o.id FROM service_offers o JOIN providers p ON p.id=o.provider_id WHERE p.vendor_id=? AND o.is_primary=1', vendorId); if (!o) return null;
    const full = await getOffer(o.id);
    if (full.status === 'approved' && isPriced(full) && !pricedRules(rules)) return 'empty';
    return newVersion(o.id, rules, null, 'vendor:' + vendorId, null, { pending: needsReview(await settings(), full, rules, null) });
  }

  // ---------- history (the vendor sees their own offers; the platform sees everything)
  const histRow = (h, admin) => ({ id: h.id, offerId: h.offer_id, version: h.version, event: h.event, at: h.created_at, note: h.note, actor: admin ? h.actor : (String(h.actor).startsWith('vendor:') ? 'أنت' : 'إدارة المنصة'), old: PE.json(h.old_rules, {}), new: PE.json(h.new_rules, {}) });
  app.get('/api/vendor/offers/:id/price-history', needVendor, asyncH(async (req, res) => { const o = await mine(req, req.params.id); if (!o) return res.sendStatus(404);
    res.json((await q('SELECT * FROM pricing_history WHERE offer_id=? ORDER BY id DESC LIMIT 100', o.id)).map(h => histRow(h, false))); }));
  app.get('/api/admin/price-log', ...A(async (req, res) => {
    const where = [], args = []; if (parseInt(req.query.offer, 10)) { where.push('h.offer_id=?'); args.push(parseInt(req.query.offer, 10)); } if (parseInt(req.query.provider, 10)) { where.push('o.provider_id=?'); args.push(parseInt(req.query.provider, 10)); }
    if (['applied', 'submitted', 'approved', 'rejected'].includes(req.query.event)) { where.push('h.event=?'); args.push(req.query.event); }
    const rows = await q(`SELECT h.*, o.title, p.name provider_name, p.kind provider_kind, s.name_ar service_name FROM pricing_history h JOIN service_offers o ON o.id=h.offer_id JOIN providers p ON p.id=o.provider_id JOIN services s ON s.id=o.service_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY h.id DESC LIMIT ${Math.min(500, parseInt(req.query.limit, 10) || 200)}`, ...args);
    res.json(rows.map(h => ({ ...histRow(h, true), title: h.title, provider: h.provider_name, providerKind: h.provider_kind, service: h.service_name, shift: priceShift(PE.json(h.old_rules, {}), PE.json(h.new_rules, {})) })));
  }));
  // requests waiting for review: the current price stays in force until one is approved
  app.get('/api/admin/price-changes', ...A(async (req, res) => {
    const rows = await withChildren(await q(`${OFFER_SQL} WHERE EXISTS (SELECT 1 FROM offer_pricing_rules x WHERE x.offer_id=o.id AND x.status='pending') ORDER BY o.id`));
    const S = await settings();
    res.json({ policy: { reviewAll: !!S.vendorPriceReview, thresholdPct: Number(S.priceReviewPct) || 0 }, pending: rows.map(o => ({ offerId: o.id, title: o.title, service: o.service_name, provider: o.provider_name, providerKind: o.provider_kind, version: o.pending_price.version, by: o.pending_price.by, at: o.pending_price.at,
      current: { rules: o.rules, extras: o.extras }, requested: { rules: o.pending_price.rules, extras: o.pending_price.extras }, shift: priceShift({ r: o.rules, e: o.extras }, { r: o.pending_price.rules, e: o.pending_price.extras }), template: o.tpl })) });
  }));
  app.post('/api/admin/price-changes/:offer/:version/approve', ...A(async (req, res) => {
    const ok = await approvePrice(parseInt(req.params.offer, 10) || 0, parseInt(req.params.version, 10) || 0, 'admin:' + (req.admin && req.admin.id || ''), txt(req.body.note, 300));
    if (!ok) return res.status(404).json({ error: 'لا يوجد طلب تعديل مفتوح بهذا الرقم' });
    await audit('admin', 'price.approve', 'offer', +req.params.offer, { version: +req.params.version }); res.json({ ok: true });
  }));
  app.post('/api/admin/price-changes/:offer/:version/reject', ...A(async (req, res) => {
    const note = txt(req.body.note, 300); if (!note) return res.status(400).json({ error: 'اكتب سبب الرفض ليصل للمورد' });
    const offer = parseInt(req.params.offer, 10) || 0, version = parseInt(req.params.version, 10) || 0;
    if (!(await one("SELECT 1 x FROM offer_pricing_rules WHERE offer_id=? AND version=? AND status='pending'", offer, version))) return res.status(404).json({ error: 'لا يوجد طلب تعديل مفتوح بهذا الرقم' });
    await settle(offer, version, 'rejected', 'admin:' + (req.admin && req.admin.id || ''), note); await audit('admin', 'price.reject', 'offer', offer, { version, note }); res.json({ ok: true });
  }));

  return { syncAll, newVersion, compare, priceOffer, getOffer, profilePrice, approvePrice, isPriced, priceShift };
};
