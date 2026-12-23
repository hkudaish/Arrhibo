'use strict';
// Public catalogue only. No credentials, customer records, writes or production database access.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const base = 'https://arrhibo.com';
async function get(route, body) {
  const response = await fetch(base + route, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(20000), headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) throw new Error(`${route}: HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > 5e6) throw new Error('Reference response exceeds limit');
  return JSON.parse(text);
}
(async () => {
  const config = await get('/api/config'), services = await get('/api/services');
  const templates = await get('/api/invitation-templates'), cards = await get('/api/card-models'), packages = await get('/api/packages');
  const comparisons = {}, quoteSamples = [];
  for (const service of services) {
    if (!/^[a-z0-9-]+$/.test(service.slug)) throw new Error('Invalid service slug');
    comparisons[service.slug] = await get(`/api/services/${service.slug}/compare`, {});
    const items = comparisons[service.slug].template.items;
    const q = Object.fromEntries(items.filter(i => i.t === 'qty').map(i => [i.k, Math.min(i.max, Math.max(i.min, (i.def || i.min || 1) * 2))]));
    const o = Object.fromEntries(items.filter(i => i.t === 'opt').map(i => [i.k, i.choices.at(-1).k]));
    const a = items.filter(i => i.t === 'add').map(i => i.k);
    for (const [label, date] of [['peak-and-addons','2027-06-10'],['blocked-date','2027-09-23']]) {
      const body = { inputs: { q, o, a, city: 'جدة', date } };
      quoteSamples.push({ service: service.slug, label, body, response: await get(`/api/services/${service.slug}/compare`, body) });
    }
  }
  const snapshot = { source: base, capturedAt: new Date().toISOString(), github: { repository: 'hkudaish/inviteline', branch: 'main', verifiedSourceCommit: '07ee632957fed68c8d810deec385328390df5ffd', deployedCommitVerified: false }, config: { pricing: config.pricing, vendors: config.vendors }, services, templates, cards, packages, comparisons, quoteSamples };
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const galleries = [];
  for (const vendor of config.vendors) galleries.push(...(await get(`/api/media/vendor/${vendor.id}`)).map(m => ({ ...m, entity: 'vendor', entityId: vendor.id, vendorId: vendor.id })));
  for (const service of services) galleries.push(...(await get('/api/media/service?slugs=' + service.slug)).map(m => ({ ...m, entity: 'service', entityId: service.id })));
  for (const comparison of Object.values(comparisons)) for (const offer of comparison.offers) galleries.push(...offer.media.filter(m => !galleries.some(g => g.id === m.id)).map(m => ({ ...m, entity: 'offer', entityId: offer.id, vendorId: offer.provider.vendorId })));
  snapshot.media = [...new Map(galleries.map(m => [m.id, m])).values()];
  for (const media of snapshot.media) {
    const response = await fetch(base + '/media/' + Number(media.id), { redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error('Public media unavailable');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 25 * 1048576) throw new Error('Media exceeds limit');
    media.referenceFile = `media-${media.id}.bin`;
    media.referenceHash = crypto.createHash('sha256').update(bytes).digest('hex');
    fs.writeFileSync(path.join(root, 'data', media.referenceFile), bytes);
  }
  for (const model of cards.models) {
    if (!/^\/card-model-img\/\d+(\?v=\d+)?$/.test(model.image)) throw new Error('Invalid card image path');
    const response = await fetch(base + model.image, { redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error('Card image unavailable');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 3 * 1048576) throw new Error('Card image too large');
    model.referenceImage = `card-${model.id}.bin`;
    model.referenceMime = response.headers.get('content-type');
    model.referenceImageHash = crypto.createHash('sha256').update(bytes).digest('hex');
    fs.writeFileSync(path.join(root, 'data', model.referenceImage), bytes);
  }
  fs.writeFileSync(path.join(root, 'data/approved-reference.json'), JSON.stringify(snapshot, null, 2) + '\n');
  console.log(`Captured ${config.vendors.length} vendors, ${services.reduce((n, s) => n + s.offers, 0)} offers, ${templates.length} templates and ${cards.models.length} card models.`);
})().catch(error => { console.error(error.message); process.exitCode = 1; });
