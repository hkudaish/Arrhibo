'use strict';
// Invitation content: the editable fields, cleaning, readiness checks and the canonical hash approval is bound to.
const crypto = require('node:crypto');

const TEXT = { title: 80, host_names: 120, intro: 120, date_text: 60, time_text: 40, venue: 120, message: 300, dress_code: 80, footer: 100, organizer: 100, subtitle: 120, speakers: 200, agenda: 300, entry_note: 100, contact: 60 };
const PALETTES = ['emerald', 'gold', 'rose', 'navy', 'ivory', 'plum', 'burgundy', 'sage', 'charcoal', 'azure', 'teal', 'copper', 'slate'];
const OCCASIONS = ['private', 'event'];
const THEMES = ['classic', 'modern', 'floral', 'festive', 'royal', 'arch', 'minimal', 'ornate', 'corporate', 'summit', 'tech', 'gala', 'forum'];
const LANGS = ['ar', 'en'];

const text = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g, '').trim().slice(0, n); // control + bidi-override characters out
const url = v => { try { const u = new URL(String(v || '').trim()); return /^https?:$/.test(u.protocol) ? u.toString().slice(0, 300) : ''; } catch { return ''; } };

// Whatever the client sends, only known fields survive, trimmed and bounded.
function clean(raw, base = {}) {
  const r = { ...base, ...(raw || {}) }, o = {};
  for (const [k, n] of Object.entries(TEXT)) o[k] = text(r[k], n);
  o.map_url = url(r.map_url);
  o.occasion = OCCASIONS.includes(r.occasion) ? r.occasion : 'private';
  o.palette = PALETTES.includes(r.palette) ? r.palette : 'gold';
  o.language = LANGS.includes(r.language) ? r.language : 'ar';
  o.show_bism = r.show_bism === true || r.show_bism === 'true' || r.show_bism === 1;
  return o;
}

// Business rules checked before a design may go to the customer. `error` blocks, `warn` is shown to the reviewer.
function checks(c) {
  const out = [], need = [['title', 'عنوان المناسبة'], ['date_text', 'التاريخ'], ['venue', 'المكان']];
  for (const [k, label] of need) if (!c[k]) out.push({ level: 'error', field: k, msg: `${label} مطلوب` });
  if (c.occasion === 'event') { if (!c.organizer) out.push({ level: 'warn', field: 'organizer', msg: 'لم تُكتب الجهة المنظمة' }); if (!c.time_text) out.push({ level: 'warn', field: 'time_text', msg: 'لم يُكتب وقت الفعالية' }); }
  else if (!c.host_names) out.push({ level: 'warn', field: 'host_names', msg: 'لم تُكتب أسماء أصحاب الدعوة' });
  if (!c.map_url) out.push({ level: 'warn', field: 'map_url', msg: 'لا يوجد رابط خريطة للموقع' });
  if (c.occasion !== 'event' && !c.message) out.push({ level: 'warn', field: 'message', msg: 'لا توجد رسالة ترحيب' });
  return out;
}

const canonical = v => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
const hash = content => crypto.createHash('sha256').update(canonical(content)).digest('hex');

module.exports = { clean, checks, hash, canonical, TEXT, PALETTES, THEMES, LANGS, OCCASIONS };
