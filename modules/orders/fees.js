'use strict';
// Commission and payment-collection engine.
//
// Every order item gets a frozen fee snapshot when it is created: who collects the customer's money, the commission rate, the commission
// and what is left for the vendor. The snapshot is chosen by rules (table fee_rules), most specific first:
//   exclusive services of the platform  >  offer  >  vendor  >  service  >  category  >  platform default
// The rate and the collector are resolved independently (a rule may set only one of them). A rule that is revoked or outside its dates
// is ignored. Later rule changes never touch an existing item: money is whole halalas, rates are basis points, nothing is floating point.
//
// Formulas (all before VAT; VAT on the commission is not computed here):
//   commission = round_half_up(base * rate_bp / 10000)         vendor net = base - commission
const SCOPES = ['offer', 'vendor', 'service', 'category', 'platform'];          // most specific first
const DEFAULTS = { settleDays: 30, vendorCollectDays: 7 };
const DEFAULT_RATE_BP = 2000;
const SOURCE_LABEL = {
  exclusive: 'خدمة حصرية للمنصة (بلا عمولة)', offer: 'قاعدة خاصة بالعرض', vendor: 'قاعدة خاصة بالمورد', service: 'قاعدة الخدمة', category: 'قاعدة التصنيف',
  platform: 'الإعداد العام للمنصة', legacy: 'طلب سابق (بلا عمولة)', default: 'القيمة الافتراضية', reassigned: 'أُعيد الإسناد إلى مورد آخر',
};
const SCOPE_LABEL = { platform: 'المنصة (عام)', category: 'تصنيف', service: 'خدمة', vendor: 'مورد', offer: 'عرض' };

const toHalalas = amount => Math.round((Number(amount) || 0) * 100);
const commissionOf = (base, rateBp) => Math.floor((base * rateBp + 5000) / 10000);        // half up, integers only
const RIYADH_TODAY = "(now() AT TIME ZONE 'Asia/Riyadh')::date";

// rules: active rules, newest first. ctx: { exclusive, offerId, providerId, serviceId, category }
function resolve(rules, ctx) {
  if (ctx.exclusive) return { rateBp: 0, collector: 'platform', source: 'exclusive', collectorSource: 'exclusive', ruleId: null, collectorRuleId: null };
  const applies = (r, scope) => r.scope === scope && (scope === 'platform' ||
    String(r.ref) === String({ offer: ctx.offerId, vendor: ctx.providerId, service: ctx.serviceId, category: ctx.category }[scope] ?? '\u0000'));
  const pick = field => { for (const scope of SCOPES) { const r = rules.find(x => x[field] != null && applies(x, scope)); if (r) return r; } return null; };
  const rate = pick('rate_bp'), col = pick('collector');
  return {
    rateBp: rate ? rate.rate_bp : DEFAULT_RATE_BP, source: rate ? rate.scope : 'default', ruleId: rate ? rate.id : null,
    collector: col ? col.collector : 'platform', collectorSource: col ? col.scope : 'default', collectorRuleId: col ? col.id : null,
  };
}

function create({ fail }) {
  const activeRules = h => h.q(`SELECT * FROM fee_rules WHERE revoked_at IS NULL AND (starts_on IS NULL OR starts_on <= ${RIYADH_TODAY}) AND (ends_on IS NULL OR ends_on >= ${RIYADH_TODAY}) ORDER BY id DESC`);

  async function contextOf(h, { provider_id, offer_id }) {
    const provider = provider_id ? await h.one('SELECT id, kind FROM providers WHERE id=?', provider_id) : null;
    const offer = offer_id ? await h.one('SELECT o.id, o.service_id, s.category FROM service_offers o JOIN services s ON s.id=o.service_id WHERE o.id=?', offer_id) : null;
    return { exclusive: !provider || provider.kind === 'platform', providerId: provider ? provider.id : null, offerId: offer ? offer.id : null, serviceId: offer ? offer.service_id : null, category: offer ? offer.category : null };
  }
  const row = (it, r, extra = {}) => {
    const base = toHalalas(it.amount), commission = commissionOf(base, r.rateBp);
    return { base, commission, net: base - commission, ...extra };
  };

  // Frozen snapshot of a new item. Returns the collector so the caller knows whether the platform takes this item's money.
  async function snapshot(h, it) {
    const ctx = await contextOf(h, it), r = resolve(await activeRules(h), ctx), f = row(it, r);
    await h.run(`INSERT INTO item_fees(case_item_id, provider_id, base_halalas, rate_bp, commission_halalas, vendor_net_halalas, collector, source, collector_source, rule_id, collector_rule_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`, it.id, ctx.providerId, f.base, r.rateBp, f.commission, f.net, r.collector, r.source, r.collectorSource, r.ruleId, r.collectorRuleId);
    return r.collector;
  }
  const current = (h, itemId) => h.one('SELECT * FROM item_fees WHERE case_item_id=? AND superseded_at IS NULL', itemId);
  const collectorOf = async (h, itemId) => ((await current(h, itemId)) || {}).collector || 'platform';

  // The supplier of an item changed: the customer already paid under the original collector, so that stays; the commission follows
  // the new supplier's rules. The previous row is kept (superseded), never changed.
  async function reassign(h, it, providerId) {
    const old = await current(h, it.id); if (!old) return;
    if (it.provider_id === providerId && old.provider_id === providerId) return;
    const ctx = await contextOf(h, { provider_id: providerId, offer_id: it.offer_id }), r = resolve(await activeRules(h), ctx), f = row(it, r);
    await h.run('UPDATE item_fees SET superseded_at=now() WHERE id=?', old.id);
    await h.run(`INSERT INTO item_fees(case_item_id, provider_id, base_halalas, rate_bp, commission_halalas, vendor_net_halalas, collector, source, collector_source, rule_id, collector_rule_id, completed_at, due_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, it.id, ctx.providerId, f.base, r.rateBp, f.commission, f.net, old.collector, r.source === 'default' ? 'default' : r.source, old.collector_source, r.ruleId, old.collector_rule_id, old.completed_at, old.due_at);
  }

  async function config(h) {
    try { const r = await h.one("SELECT value FROM gateway_config WHERE key='fees.config'"); return { ...DEFAULTS, ...(r ? JSON.parse(r.value) : {}) }; } catch { return { ...DEFAULTS }; }
  }
  // execution complete (the item was accepted): start the clock of the vendor payout, or of the commission the vendor owes
  async function complete(h, itemId) {
    const cfg = await config(h);
    await h.run(`UPDATE item_fees SET completed_at=now(), due_at=CASE WHEN source='exclusive' OR (collector='vendor' AND commission_halalas=0) THEN NULL ELSE now() + make_interval(days => CASE WHEN collector='vendor' THEN ?::int ELSE ?::int END) END
      WHERE case_item_id=? AND superseded_at IS NULL AND completed_at IS NULL`, cfg.vendorCollectDays, cfg.settleDays, itemId);
  }

  // ---- views
  const view = f => f && ({
    ratePct: f.rate_bp / 100, base: f.base_halalas / 100, commission: f.commission_halalas / 100, vendorNet: f.vendor_net_halalas / 100, collector: f.collector,
    source: f.source, sourceLabel: SOURCE_LABEL[f.source] || f.source, collectorSource: f.collector_source, collectorSourceLabel: SOURCE_LABEL[f.collector_source] || f.collector_source,
    completedAt: f.completed_at, dueAt: f.due_at,
  });
  const forItems = async (h, ids) => {
    if (!ids.length) return {};
    const rows = await h.q(`SELECT * FROM item_fees WHERE superseded_at IS NULL AND case_item_id IN (${ids.map(() => '?').join(',')})`, ...ids);
    return Object.fromEntries(rows.map(r => [r.case_item_id, r]));
  };

  // ---- rules (admin)
  const ruleView = r => ({ id: r.id, scope: r.scope, scopeLabel: SCOPE_LABEL[r.scope], ref: r.ref, refLabel: r.ref_label || r.ref, ratePct: r.rate_bp == null ? null : r.rate_bp / 100, collector: r.collector,
    startsOn: r.starts_on, endsOn: r.ends_on, note: r.note, createdBy: r.created_by, createdAt: r.created_at, revokedAt: r.revoked_at, revokedBy: r.revoked_by, active: r.active });
  async function rules(h) {
    const rows = await h.q(`SELECT r.*, to_char(r.starts_on,'YYYY-MM-DD') starts_on, to_char(r.ends_on,'YYYY-MM-DD') ends_on,
      (r.revoked_at IS NULL AND (r.starts_on IS NULL OR r.starts_on <= ${RIYADH_TODAY}) AND (r.ends_on IS NULL OR r.ends_on >= ${RIYADH_TODAY})) active,
      CASE r.scope WHEN 'vendor' THEN (SELECT name FROM providers WHERE id::text=r.ref) WHEN 'service' THEN (SELECT name_ar FROM services WHERE id::text=r.ref)
        WHEN 'offer' THEN (SELECT title FROM service_offers WHERE id::text=r.ref) WHEN 'category' THEN (SELECT label FROM vendor_categories WHERE slug=r.ref) END ref_label
      FROM fee_rules r ORDER BY r.id DESC LIMIT 500`);
    return rows.map(ruleView);
  }
  const isoDate = v => v == null || v === '' ? null : (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !isNaN(new Date(v)) ? String(v) : false);
  async function addRule(h, b, actor) {
    b = b || {};
    const scope = String(b.scope || ''); if (!SCOPES.includes(scope)) fail('BAD_SCOPE', 'اختر نطاق القاعدة');
    let ref = null;
    if (scope !== 'platform') {
      ref = String(b.ref ?? '').trim(); if (!ref) fail('BAD_REF', 'حدّد المورد أو الخدمة أو العرض أو التصنيف');
      const ok = { vendor: () => h.one('SELECT 1 x FROM providers WHERE id=? AND kind=?', parseInt(ref, 10) || 0, 'vendor'), service: () => h.one('SELECT 1 x FROM services WHERE id=?', parseInt(ref, 10) || 0),
        offer: () => h.one('SELECT 1 x FROM service_offers WHERE id=?', parseInt(ref, 10) || 0), category: () => h.one('SELECT 1 x FROM vendor_categories WHERE slug=?', ref) }[scope];
      if (!(await ok())) fail('BAD_REF', 'العنصر المحدد غير موجود', 404);
      if (scope !== 'category') ref = String(parseInt(ref, 10));
    }
    let rateBp = null;
    if (b.ratePct !== undefined && b.ratePct !== null && b.ratePct !== '') {
      const pct = Number(b.ratePct); if (!isFinite(pct) || pct < 0 || pct > 100 || Math.abs(pct * 100 - Math.round(pct * 100)) > 1e-9) fail('BAD_RATE', 'النسبة من 0 إلى 100 بحد أقصى خانتين عشريتين');
      rateBp = Math.round(pct * 100);
    }
    const collector = b.collector ? String(b.collector) : null; if (collector && !['platform', 'vendor'].includes(collector)) fail('BAD_COLLECTOR', 'جهة التحصيل: المنصة أو المورد');
    if (rateBp == null && !collector) fail('EMPTY_RULE', 'حدّد النسبة أو جهة التحصيل (أو كليهما)');
    const starts = isoDate(b.startsOn), ends = isoDate(b.endsOn); if (starts === false || ends === false) fail('BAD_DATE', 'تاريخ غير صحيح');
    if (starts && ends && ends < starts) fail('BAD_DATE', 'تاريخ الانتهاء قبل البداية');
    const note = String(b.note || '').trim().slice(0, 300) || null;
    if (!note) fail('NOTE_REQUIRED', 'اكتب سبب القاعدة أو أساس الاتفاق');
    const id = await h.ins('INSERT INTO fee_rules(scope,ref,rate_bp,collector,starts_on,ends_on,note,created_by) VALUES(?,?,?,?,?::date,?::date,?,?)', scope, ref, rateBp, collector, starts, ends, note, actor);
    return { id };
  }
  async function revoke(h, id, actor) {
    const r = await h.one('SELECT * FROM fee_rules WHERE id=?', id); if (!r) fail('NOT_FOUND', 'القاعدة غير موجودة', 404);
    if (r.revoked_at) return { ok: true };
    if (r.scope === 'platform' && !(await h.one("SELECT 1 x FROM fee_rules WHERE scope='platform' AND revoked_at IS NULL AND id<>? AND rate_bp IS NOT NULL", id))) fail('LAST_DEFAULT', 'لا يمكن إلغاء الإعداد العام الوحيد؛ أضف بديلاً أولاً', 409);
    await h.run('UPDATE fee_rules SET revoked_at=now(), revoked_by=? WHERE id=?', actor, id);
    return { ok: true };
  }
  async function setConfig(h, b) {
    const n = (v, lo, hi) => { const x = parseInt(v, 10); if (!(x >= lo && x <= hi)) fail('BAD_CONFIG', `القيمة بين ${lo} و${hi}`); return x; };
    const cfg = { settleDays: n(b.settleDays, 1, 365), vendorCollectDays: n(b.vendorCollectDays, 1, 90) };
    await h.run('INSERT INTO gateway_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', 'fees.config', JSON.stringify(cfg)); return cfg;
  }
  // what would apply to a given vendor / offer right now, and where it comes from (shown before a rule is added)
  async function preview(h, { providerId, offerId }) {
    let pid = parseInt(providerId, 10) || null; const oid = parseInt(offerId, 10) || null;
    if (!pid && oid) pid = ((await h.one('SELECT provider_id FROM service_offers WHERE id=?', oid)) || {}).provider_id || null;
    const ctx = await contextOf(h, { provider_id: pid, offer_id: oid }), r = resolve(await activeRules(h), ctx);
    return { ratePct: r.rateBp / 100, collector: r.collector, source: r.source, sourceLabel: SOURCE_LABEL[r.source], collectorSource: r.collectorSource, collectorSourceLabel: SOURCE_LABEL[r.collectorSource], ruleId: r.ruleId, collectorRuleId: r.collectorRuleId };
  }
  return { snapshot, current, collectorOf, reassign, complete, config, setConfig, view, forItems, rules, addRule, revoke, preview, SOURCE_LABEL };
}

module.exports = create;
module.exports.resolve = resolve;
module.exports.commissionOf = commissionOf;
module.exports.toHalalas = toHalalas;
module.exports.SCOPES = SCOPES;
module.exports.DEFAULTS = DEFAULTS;
