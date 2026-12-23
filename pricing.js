'use strict';
// One pricing engine for the whole platform. It extends the existing calculator templates (calc-templates.js):
// each offer keeps its own prices (rules) and extras; the maths is shared and runs on the server only,
// so the offer page, cart, booking summary and stored snapshot always agree.
//   rules  : { "<item>": price, "<opt>.<choice>": price }            (see calc-templates.js)
//   extras : { city_fees:{city:n}, discount_pct:n, min_order:n, tiers:[{from:n, price:n}] }
//   inputs : { q:{key:n}, o:{key:choice}, a:[keys], city, date:'YYYY-MM-DD' }
const CT = require('./calc-templates');

const r2 = n => Math.round(n * 100) / 100;
const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };
const json = (v, d) => { if (v && typeof v === 'object') return v; try { const x = JSON.parse(v); return x && typeof x === 'object' ? x : d; } catch { return d; } };

// The main quantity of a service: the first quantity item that is priced or that other priced items multiply by.
function mainQty(tpl, P) {
  return tpl.items.find(i => i.t === 'qty' && (P[i.k] != null || tpl.items.some(j => j.per === i.k && (j.t === 'opt' ? j.choices.some(c => P[j.k + '.' + c.k] != null) : P[j.k] != null))));
}

// Normalise raw client input against the template (unknown keys dropped, quantities clamped).
function cleanInputs(tpl, raw) {
  raw = json(raw, {}); const q = {}, o = {}, a = [];
  for (const i of tpl.items) {
    if (i.t === 'qty') { const rq = raw.q && raw.q[i.k]; q[i.k] = rq === undefined || rq === '' ? i.def : Math.round(num(rq, i.min, i.max) ?? i.def); }
    if (i.t === 'opt' && raw.o && i.choices.some(c => c.k === raw.o[i.k])) o[i.k] = raw.o[i.k];
    if (i.t === 'add' && Array.isArray(raw.a) && raw.a.includes(i.k)) a.push(i.k);
  }
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw.date || '') && !Number.isNaN(Date.parse(raw.date)) ? raw.date : '';
  return { q, o, a, city: String(raw.city || '').trim().slice(0, 60), date };
}

const inRange = (d, a, b) => d >= a && d <= b; // ISO date strings compare lexicographically

// offer: { pricing_model, cities[], min_qty, max_qty }  availability: [{kind,date_from,date_to,surcharge_pct,note}]
// Returns { available, reason?, lines[], subtotal, discount, vat, total, missing[] }
function quote({ tpl, offer, rules, extras, availability = [], inputs, vatPct = 0 }) {
  const P = rules || {}, X = extras || {}, I = cleanInputs(tpl, inputs), lines = [], missing = [];
  const no = reason => ({ available: false, reason, lines: [], subtotal: 0, discount: 0, vat: 0, total: 0, missing, inputs: I });
  if (offer.pricing_model === 'quote') return { ...no('السعر بطلب عرض سعر'), quoteOnly: true, available: true, reason: 'يُحدَّد السعر بعد طلب عرض سعر' };
  if (!Object.keys(P).length) return no('لم يحدد مقدم الخدمة أسعاره بعد');
  if (offer.cities && offer.cities.length && I.city && !offer.cities.includes(I.city)) return no('غير متاح في ' + I.city);
  if (I.date) for (const b of availability) if (b.kind === 'blocked' && inRange(I.date, b.date_from, b.date_to)) return no('غير متاح في هذا التاريخ');

  const main = mainQty(tpl, P), mq = main ? I.q[main.k] : null;
  if (mq != null && offer.min_qty != null && mq < offer.min_qty) return no(`الحد الأدنى ${offer.min_qty} ${main.unit}`);
  if (mq != null && offer.max_qty != null && mq > offer.max_qty) return no(`الحد الأقصى ${offer.max_qty} ${main.unit}`);

  const mult = i => i.per ? (I.q[i.per] ?? 1) : 1;
  for (const i of tpl.items) {
    if (i.t === 'base') { if (P[i.k] != null) lines.push({ k: i.k, label: i.label, kind: 'base', amount: P[i.k] }); }
    else if (i.t === 'qty') {
      if (P[i.k] == null) continue;
      let unit = P[i.k];
      if (i === main && Array.isArray(X.tiers) && X.tiers.length) { // tiered pricing by quantity
        const t = X.tiers.filter(t => Number(t.from) <= I.q[i.k] && Number.isFinite(Number(t.price))).sort((a, b) => b.from - a.from)[0]; if (t) unit = Number(t.price);
      }
      lines.push({ k: i.k, label: `${i.label} (${I.q[i.k]} ${i.unit})`, kind: 'qty', amount: r2(I.q[i.k] * unit) });
    } else if (i.t === 'opt') {
      const live = i.choices.filter(c => P[i.k + '.' + c.k] != null);
      if (!live.length) continue;
      const pick = I.o[i.k] || live[0].k, c = live.find(c => c.k === pick);
      if (!c) return no(`«${i.choices.find(c => c.k === pick).label}» غير متاح بهذه المواصفات`); // fair comparison: never show a wrong price
      lines.push({ k: i.k, label: `${i.label}: ${c.label}`, kind: 'opt', amount: r2(P[i.k + '.' + c.k] * mult(i)) });
    } else if (i.t === 'add' && I.a.includes(i.k)) {
      if (P[i.k] == null) missing.push(i.label); else lines.push({ k: i.k, label: i.label, kind: 'add', amount: r2(P[i.k] * mult(i)) });
    }
  }
  if (!lines.length) return no('لا توجد بنود مسعّرة');
  if (I.city && X.city_fees && Number(X.city_fees[I.city]) > 0) lines.push({ k: 'city', label: 'رسوم الموقع والنقل: ' + I.city, kind: 'fee', amount: Number(X.city_fees[I.city]) });
  let subtotal = r2(lines.reduce((a, l) => a + l.amount, 0));
  if (I.date) { // peak season surcharge: the highest matching rule applies once
    const pk = availability.filter(b => b.kind === 'peak' && Number(b.surcharge_pct) > 0 && inRange(I.date, b.date_from, b.date_to)).sort((a, b) => b.surcharge_pct - a.surcharge_pct)[0];
    if (pk) { const f = r2(subtotal * pk.surcharge_pct / 100); lines.push({ k: 'peak', label: `${pk.note || 'موسم ذروة'} (+${pk.surcharge_pct}%)`, kind: 'fee', amount: f }); subtotal = r2(subtotal + f); }
  }
  const minOrder = Number(X.min_order) || 0;
  if (minOrder && subtotal < minOrder) { lines.push({ k: 'min', label: 'تكملة للحد الأدنى للطلب', kind: 'fee', amount: r2(minOrder - subtotal) }); subtotal = minOrder; }
  const dpct = Math.min(100, Math.max(0, Number(X.discount_pct) || 0)), discount = r2(subtotal * dpct / 100);
  const after = r2(subtotal - discount), vat = r2(after * (Number(vatPct) || 0) / 100);
  return { available: true, lines, subtotal, discountPct: dpct, discount, vatPct: Number(vatPct) || 0, vat, total: r2(after + vat), missing, inputs: I };
}

// The "from" price shown on a card before the customer enters specs: cheapest valid combination at default quantities.
function startingPrice(tpl, offer, rules, extras) {
  const P = rules || {}; if (offer.pricing_model !== 'calculator' || !Object.keys(P).length) return null;
  const o = {};
  for (const i of tpl.items) if (i.t === 'opt') { const best = i.choices.filter(c => P[i.k + '.' + c.k] != null).sort((a, b) => P[i.k + '.' + a.k] - P[i.k + '.' + b.k])[0]; if (best) o[i.k] = best.k; }
  const qt = quote({ tpl, offer, rules: P, extras, inputs: { o } });
  return qt.available && !qt.quoteOnly ? qt.total : null;
}

module.exports = { quote, startingPrice, cleanInputs, mainQty, json, r2 };
