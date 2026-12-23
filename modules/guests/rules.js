'use strict';
// Guest data rules: cleaning, contact validation, duplicate detection and the canonical hash of a recipient list.
const crypto = require('node:crypto');

const text = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g, '').trim().slice(0, n);
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

// Normalise one guest. `normPhone` is injected (the platform's phone rule). Returns the clean row and what is wrong with it.
function clean(raw, { normPhone, maxCompanions = 10 }) {
  const phone = normPhone(raw.phone), email = text(raw.email, 120).toLowerCase(), issues = [];
  const name = text(raw.name, 80), group = text(raw.group, 40);
  const comp = Math.min(Math.max(parseInt(raw.companions, 10) || 0, 0), maxCompanions);
  const phoneOk = /^\d{11,15}$/.test(phone), emailOk = EMAIL.test(email);
  if (!name) issues.push({ level: 'error', code: 'name', msg: 'الاسم مطلوب' });
  if (raw.phone && String(raw.phone).trim() && !phoneOk) issues.push({ level: 'error', code: 'phone', msg: 'رقم الجوال غير صالح' });
  if (email && !emailOk) issues.push({ level: 'error', code: 'email', msg: 'البريد الإلكتروني غير صالح' });
  if (!phoneOk && !emailOk && !issues.some(i => i.code === 'phone' || i.code === 'email')) issues.push({ level: 'error', code: 'contact', msg: 'لا توجد وسيلة تواصل (جوال أو بريد)' });
  if (parseInt(raw.companions, 10) > maxCompanions) issues.push({ level: 'warn', code: 'companions', msg: `خُفّض عدد المرافقين إلى الحد الأقصى (${maxCompanions})` });
  return { name, phone: phoneOk ? phone : '', email: emailOk ? email : '', companions: comp, group, phoneOk, emailOk, issues };
}

// Keys that identify "the same person": a phone number or an e-mail address.
const keysOf = g => [g.phone && 'p:' + g.phone, g.email && 'e:' + g.email].filter(Boolean);

// Mark rows that share a phone/e-mail with an earlier row or with someone already on the list.
function duplicates(rows, existing = []) {
  const seen = new Map(existing.flatMap(g => keysOf(g).map(k => [k, { source: 'list', name: g.name }]))), out = [];
  rows.forEach((r, i) => { const hit = keysOf(r).map(k => seen.get(k)).find(Boolean); out[i] = hit || null; keysOf(r).forEach(k => { if (!seen.has(k)) seen.set(k, { source: 'file', name: r.name, row: i }); }); });
  return out;
}

const canonical = v => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
// The list as the customer reviews it, in a stable order; its hash is what approval and authorization are bound to.
const listContent = guests => guests.slice().sort((a, b) => a.id - b.id).map(g => ({ id: g.id, name: g.name, phone: g.phone || '', email: g.email || '', companions: g.companions || 0, group: g.group || '' }));
const listHash = content => crypto.createHash('sha256').update(canonical(content)).digest('hex');

module.exports = { clean, duplicates, keysOf, listContent, listHash, text };
