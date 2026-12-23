'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const normalize = require('../modules/card-model-names').normalize;
const root = path.resolve(__dirname, '..');
module.exports = async function reconcile({ db: database, reference: suppliedReference }) {
  return database.tx(async db => {
  const reference = suppliedReference || JSON.parse(fs.readFileSync(path.join(root, 'data/approved-reference.json'), 'utf8'));
  if (reference.source !== 'https://arrhibo.com') throw new Error('Unexpected approved reference');
  if (await db.one('SELECT 1 FROM reference_imports WHERE source=?', reference.source)) return;
  // Bootstrap a NEW isolated database only; never reconcile by deleting customer data or guessed ID mapping.
  if ((await db.one('SELECT count(*)::int n FROM events')).n || (await db.one('SELECT count(*)::int n FROM vendors')).n) throw new Error('Reference bootstrap requires an empty catalogue and no events. Existing databases require a reviewed import plan.');
  const vendorMap = new Map(), serviceMap = new Map(), providerMap = new Map(), offerMap = new Map();
  { const h = db;
    for (const [key, value] of Object.entries(reference.config.pricing)) {
      if (value !== null && typeof value !== 'object') await h.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
    }
    for (const service of reference.services) {
      await h.run('INSERT INTO services(slug,name_ar,name_en,description,category,calc_template) VALUES(?,?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET name_ar=EXCLUDED.name_ar,name_en=EXCLUDED.name_en,description=EXCLUDED.description', service.slug, service.name_ar, service.name_en, service.description, service.slug, service.slug);
      serviceMap.set(service.id, (await h.one('SELECT id FROM services WHERE slug=?', service.slug)).id);
    }
    const columns = ['name','category','category_label','phone','city','discount_text','sort_order','about','price_from','price_to','price_unit','price_note','lead_days','deposit_pct','service_area','instagram','terms','packages','calc'];
    for (const vendor of reference.config.vendors) {
      const values = columns.map(k => k === 'calc' ? JSON.stringify(vendor[k] || {}) : vendor[k] ?? null);
      const id = await h.ins(`INSERT INTO vendors(${columns.join(',')},status,is_active) VALUES(${columns.map(() => '?').join(',')},'approved',1)`, ...values);
      vendorMap.set(vendor.id, id);
    }
  }
  const importer = require('../offers')(require('express')(), { db, needAdmin: () => {}, settings: async () => ({ ...reference.config.pricing, vatPercent: reference.cards.vatPct }), normPhone: value => value, price: () => { throw new Error('Pricing is not invoked during catalogue bootstrap'); } });
  await importer.syncAll(true);
  await require('../demo-offers')(db, importer, '9665999000', { catalogueOnly: true });
  // Public metadata is authoritative; the pricing implementation comes from the approved GitHub seed.
  for (const [slug, comparison] of Object.entries(reference.comparisons)) {
    for (const offer of comparison.offers) {
      const provider = offer.provider.kind === 'platform' ? await db.one("SELECT id FROM providers WHERE kind='platform'") : await db.one('SELECT id FROM providers WHERE vendor_id=?', vendorMap.get(offer.provider.vendorId));
      if (!provider) throw new Error('Unmapped provider: ' + offer.provider.name);
      providerMap.set(offer.provider.id, provider.id);
      const local = await db.one('SELECT o.id FROM service_offers o JOIN services s ON s.id=o.service_id WHERE s.slug=? AND o.provider_id=? AND o.title=?', slug, provider.id, offer.title);
      if (!local) throw new Error('Approved offer has no source implementation: ' + offer.title);
      offerMap.set(offer.id, local.id);
      await db.run('UPDATE service_offers SET description=?,quality=?,lead_days=?,deposit_pct=?,terms=?,cancellation=?,cities=?,price_unit=?,price_note=?,min_qty=?,max_qty=? WHERE id=?', offer.description, offer.quality, offer.lead_days, offer.deposit_pct, offer.terms, offer.cancellation, JSON.stringify(offer.cities), offer.price_unit, offer.price_note, offer.min_qty, offer.max_qty, local.id);
    }
  }
  { const h = db;
    for (const model of reference.cards.models) {
      const image = fs.readFileSync(path.join(root, 'data', path.basename(model.referenceImage)));
      if (crypto.createHash('sha256').update(image).digest('hex') !== model.referenceImageHash) throw new Error('Card image checksum mismatch');
      await h.run("INSERT INTO card_models(service_id,provider_id,title,description,format,tiers,status,is_active,image,mime,image_at) VALUES(?,?,?,?,?,?,'approved',1,?,?,now())", serviceMap.get(model.serviceId), providerMap.get(model.providerId), normalize(model.title), model.description, model.format, JSON.stringify(model.tiers), image, model.referenceMime);
    }
    for (const media of reference.media || []) {
      const map = media.entity === 'vendor' ? vendorMap : media.entity === 'service' ? serviceMap : media.entity === 'offer' ? offerMap : null;
      if (!map || !map.has(media.entity_id ?? media.entityId)) continue;
      const bytes = fs.readFileSync(path.join(root, 'data', path.basename(media.referenceFile)));
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== media.referenceHash) throw new Error('Media checksum mismatch');
      await h.run("INSERT INTO media_assets(entity,entity_id,vendor_id,kind,mime,size,data,title,sort_order,is_primary,status) VALUES(?,?,?,?,?,?,?,?,?,?,'approved')", media.entity, map.get(media.entity_id ?? media.entityId), vendorMap.get(media.vendor_id ?? media.vendorId) || null, media.kind, media.mime, bytes.length, bytes, media.title || '', media.sort_order ?? media.sortOrder ?? 0, media.primary ? 1 : 0);
    }
    await h.run('INSERT INTO reference_imports(source,captured_at,summary) VALUES(?,?,?::jsonb)', reference.source, reference.capturedAt, JSON.stringify({ vendors: vendorMap.size, offers: offerMap.size, models: reference.cards.models.length, github: reference.github }));
  }
  console.log(`Arrhibo reference imported: ${vendorMap.size} vendors, ${offerMap.size} offers, ${reference.cards.models.length} card model(s).`);
  });
};
