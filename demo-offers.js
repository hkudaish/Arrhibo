'use strict';
// Demo data for the offers layer: extra vendor offers (other quality levels), platform offers, availability/seasons,
// a multi-provider package and confirmed bookings with frozen price snapshots. Everything is tagged so demo.clear() removes it.
const TAG = ' (تجريبي)', BP = '9665997000';
const CALC = {
  zaffat: { base: 1500, 'type.recorded': 0, 'type.live': 1800, 'type.mixed': 2600, hours: 400, shila: 900, sound: 700, video: 1200 },
  'wedding-prep': { guests: 25, 'level.classic': 4000, 'level.lux': 9000, 'level.royal': 18000, kosha: 6000, entrance: 3500, lighting: 2500, hosp: 18 },
  'wedding-cards': { cards: 4, 'paper.fine': 0, 'paper.velvet': 6, 'paper.acrylic': 14, names: 1.5, wax: 3, design: 350 },
  flowers: { bouquet: 350, tables: 280, bout: 35, kosha: 9000, car: 700 },
  chocolate: { pcs: 6, 'pack.box': 4, 'pack.bag': 3, 'pack.glass': 7, print: 1, tray: 450, delivery: 150 },
};
const scale = (c, f) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v < 20 ? Math.round(v * f * 2) / 2 : Math.round(v * f / 10) * 10]));
const FEATS = {
  zaffat: [['تنسيق دخول العروس', 1], ['أجهزة صوت احترافية', 1], ['مهندس صوت', 1], ['تصوير فيديو', 0]],
  'wedding-prep': [['تصميم وتنفيذ الكوشة', 1], ['إضاءة وتأثيرات', 1], ['مشرف حفل', 1], ['ضيافة', 0]],
  'wedding-cards': [['طباعة ذهبية', 1], ['تصميم خاص', 1], ['توصيل مجاني', 0]],
  flowers: [['ورد طبيعي طازج', 1], ['تركيب في القاعة', 1], ['ضمان الاستبدال', 0]],
  chocolate: [['تغليف مخصص', 1], ['طباعة الأسماء', 1], ['توصيل للقاعة', 0]],
};

module.exports = async function demoOffers(db, OF, VP, { catalogueOnly = false } = {}) {
  const { q, one, run, ins } = db;
  await OF.syncAll(true);
  const plat = (await one("SELECT id FROM providers WHERE kind='platform'")).id;
  const svc = Object.fromEntries((await q('SELECT id,slug FROM services')).map(s => [s.slug, s.id]));
  const primaries = await q(`SELECT o.id,o.provider_id,v.category,p.status pst FROM service_offers o JOIN providers p ON p.id=o.provider_id JOIN vendors v ON v.id=p.vendor_id WHERE o.is_primary=1 AND v.phone LIKE ? ORDER BY v.id`, VP + '%');

  const addFeatures = async (id, cat) => { let n = 0; for (const [l, inc] of FEATS[cat] || []) await run('INSERT INTO offer_features(offer_id,label,included,sort_order) VALUES(?,?,?,?)', id, l, inc, n++); };
  const mk = async (cat, provider, o) => {
    const id = await ins(`INSERT INTO service_offers(service_id,provider_id,title,description,quality,pricing_model,status,lead_days,deposit_pct,terms,cancellation,cities,priority,min_qty)
      VALUES(?,?,?,?,?,'calculator','approved',?,?,?,?,?,?,?)`, svc[cat], provider, o.title + TAG, o.desc, o.quality, o.lead, o.dep, o.terms || null, o.cancel, JSON.stringify(o.cities || []), o.priority || 0, o.min ?? null);
    await run('INSERT INTO offer_pricing_rules(offer_id,version,rules,extras,created_by) VALUES(?,1,?,?,?)', id, JSON.stringify(o.rules), JSON.stringify(o.extras || {}), 'demo');
    await addFeatures(id, cat);
    for (const a of o.av || []) await run('INSERT INTO offer_availability(offer_id,kind,date_from,date_to,surcharge_pct,note) VALUES(?,?,?,?,?,?)', id, a[0], a[1], a[2], a[3] || 0, a[4] || null);
    return id;
  };

  // primary offers of demo vendors: features, cancellation policy, quality level, coverage
  const quality = ['economy', 'standard', 'premium', 'standard', 'luxury'];
  let n = 0; const firstOf = {};
  for (const p of primaries) {
    await run('UPDATE service_offers SET quality=?, cancellation=? WHERE id=?', quality[n++ % quality.length], 'إلغاء مجاني قبل 14 يوماً من الموعد، وبعدها يُخصم العربون.', p.id);
    await run('DELETE FROM offer_features WHERE offer_id=?', p.id); await addFeatures(p.id, p.category);
    firstOf[p.category] ||= p;
  }
  // a second, different offer from the first vendor of some services (e.g. economy / luxury level)
  for (const [cat, f, quality, title] of [['wedding-prep', 1.45, 'luxury', 'تجهيز ملكي شامل'], ['zaffat', 0.7, 'economy', 'زفة اقتصادية'], ['flowers', 1.3, 'premium', 'باقة الكوشة الفاخرة']]) {
    const p = firstOf[cat]; if (!p) continue;
    await mk(cat, p.provider_id, { title, desc: 'عرض مستقل بمواصفات وأسعار مختلفة عن العرض الأساسي لنفس المقدّم.', quality, rules: scale(CALC[cat], f), lead: 14, dep: 30, cancel: 'لا يُسترد العربون بعد بدء التنفيذ.', extras: f > 1 ? { discount_pct: 5 } : {} });
  }
  // the platform as a provider (listed first in every service)
  const P = {};
  P.prep = await mk('wedding-prep', plat, { title: 'تجهيز حفلات من المنصة', desc: 'تنفيذ مباشر من فريق ارحبوا بإشراف كامل حتى نهاية الحفل.', quality: 'premium', rules: scale(CALC['wedding-prep'], 1.1), lead: 10, dep: 25, cancel: 'إلغاء مجاني قبل 21 يوماً.', priority: -5, min: 100,
    extras: { city_fees: { 'جدة': 1500, 'الدمام': 1800 }, tiers: [{ from: 0, price: 28 }, { from: 400, price: 24 }] },
    av: [['peak', '2027-06-01', '2027-08-31', 15, 'موسم الصيف'], ['blocked', '2027-09-22', '2027-09-24', 0, 'اليوم الوطني']] });
  P.zaffat = await mk('zaffat', plat, { title: 'زفات من المنصة', desc: 'فرقة معتمدة من المنصة بنماذج صوتية مضمونة.', quality: 'premium', rules: scale(CALC.zaffat, 1.1), lead: 7, dep: 30, cancel: 'إلغاء مجاني قبل 10 أيام.', priority: -5, extras: { discount_pct: 8 } });
  P.flowers = await mk('flowers', plat, { title: 'ورود وتنسيقات من المنصة', desc: 'ورد طازج وتنسيقات حسب ثيم الحفل.', quality: 'standard', rules: scale(CALC.flowers, 1.05), lead: 5, dep: 20, cancel: 'إلغاء مجاني قبل 7 أيام.', priority: -5, extras: { min_order: 1200 } });
  P.cards = await mk('wedding-cards', plat, { title: 'كروت أفراح من المنصة', desc: 'طباعة فاخرة وتوصيل لجميع المدن.', quality: 'standard', rules: scale(CALC['wedding-cards'], 1.05), lead: 12, dep: 30, cancel: 'لا إلغاء بعد الموافقة على التصميم.', priority: -5 });

  // a package mixing the platform and vendors, with a single package discount
  const vz = (await q("SELECT o.id FROM service_offers o JOIN providers p ON p.id=o.provider_id JOIN vendors v ON v.id=p.vendor_id WHERE v.category='zaffat' AND o.is_primary=1 AND v.phone LIKE ? ORDER BY v.id LIMIT 1", VP + '%'))[0];
  const vf = (await q("SELECT o.id FROM service_offers o JOIN providers p ON p.id=o.provider_id JOIN vendors v ON v.id=p.vendor_id WHERE v.category='flowers' AND o.is_primary=1 AND v.phone LIKE ? ORDER BY v.id LIMIT 1", VP + '%'))[0];
  const pk = await ins('INSERT INTO packages(title,description,discount_pct,sort_order) VALUES(?,?,?,1)', 'باقة الحفل المتكاملة' + TAG, 'تجهيز القاعة من المنصة مع زفة وورود من شركائنا بخصم واحد على الباقة.', 10);
  const items = [[P.prep, { q: { guests: 300 }, o: { level: 'lux' }, a: ['kosha'] }], vz && [vz.id, { o: { type: 'live' }, q: { hours: 2 }, a: ['sound'] }], vf && [vf.id, { q: { tables: 20 }, a: ['bouquet'] }]].filter(Boolean);
  let i = 0; for (const [oid, inp] of items) await run('INSERT INTO package_items(package_id,offer_id,inputs,sort_order) VALUES(?,?,?,?)', pk, oid, JSON.stringify(inp), i++);

  if (catalogueOnly) return;

  // confirmed bookings with a frozen snapshot (later price edits do not touch them)
  const book = async (n, name, status, date, lines) => {
    let total = 0; const rows = [];
    for (const [oid, inputs] of lines) {
      const o = await OF.getOffer(oid), qt = await OF.priceOffer(o, { ...inputs, date }, 0, {});
      if (!qt.available) continue; total += qt.total;
      rows.push([o, qt]);
    }
    if (!rows.length) return;
    const b = await ins('INSERT INTO bookings(customer_name,customer_phone,city,event_date,status,total) VALUES(?,?,?,?,?,?)', name, BP + String(n).padStart(2, '0'), 'الرياض', date, status, Math.round(total * 100) / 100);
    for (const [o, qt] of rows) await run('INSERT INTO booking_items(booking_id,service_id,offer_id,provider_id,rules_version,inputs,amount,snapshot) VALUES(?,?,?,?,?,?,?,?)', b, o.service_id, o.id, o.provider_id, o.pricing_version, JSON.stringify(qt.inputs), qt.total,
      JSON.stringify({ at: new Date().toISOString(), service: { id: o.service_id, name: o.service_name }, offer: { id: o.id, title: o.title, quality: o.quality }, provider: { id: o.provider_id, name: o.provider_name, kind: o.provider_kind }, pricing_version: o.pricing_version, inputs: qt.inputs, lines: qt.lines, subtotal: qt.subtotal, discount: qt.discount, vat: qt.vat, total: qt.total, terms: o.terms, cancellation: o.cancellation, lead_days: o.lead_days, deposit_pct: o.deposit_pct, features: o.features }));
  };
  await book(1, 'لولوة الدوسري (تجريبي)', 'confirmed', '2027-03-18', [[P.prep, { q: { guests: 250 }, o: { level: 'lux' }, a: ['kosha'] }], vz && [vz.id, { o: { type: 'live' }, q: { hours: 2 } }]].filter(Boolean));
  await book(2, 'سعود المالكي (تجريبي)', 'requested', '2027-04-02', [vf && [vf.id, { q: { tables: 15 }, a: ['bouquet'] }], [P.cards, { q: { cards: 300 }, o: { paper: 'velvet' } }]].filter(Boolean));
  await book(3, 'هدى الشهري (تجريبي)', 'completed', '2026-10-20', [[P.zaffat, { o: { type: 'recorded' } }]]);
};
module.exports.BP = BP;
