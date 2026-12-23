'use strict';
// Smart price calculator templates, one per partner category (by the nature of the service).
// The partner fills in their own prices in the portal; an item without a price is hidden from visitors.
//   base: fixed starting price, always included
//   qty : a number the visitor sets (priced per unit when the partner gives a unit price;
//         other items can be multiplied by it through `per`)
//   opt : choose one of `choices` (each choice priced separately)
//   add : optional add-on checkbox
const T = {
  zaffat: { title: 'احسب تكلفة الزفة', items: [
    { k: 'base', t: 'base', label: 'الزفة الأساسية (دخول العروس)' },
    { k: 'type', t: 'opt', label: 'نوع الزفة', choices: [{ k: 'recorded', label: 'زفة مسجّلة' }, { k: 'live', label: 'فرقة حيّة' }, { k: 'mixed', label: 'مسجّلة + فرقة حيّة' }] },
    { k: 'hours', t: 'qty', label: 'ساعات الإحياء بعد الزفة', unit: 'ساعة', min: 0, max: 10, def: 2, priceLabel: 'سعر الساعة' },
    { k: 'shila', t: 'add', label: 'شيلة أو زفة باسم العروسين' },
    { k: 'sound', t: 'add', label: 'أجهزة صوت وإضاءة' },
    { k: 'video', t: 'add', label: 'تصوير الزفة فيديو' },
  ] },
  'wedding-prep': { title: 'احسب تكلفة تجهيز الحفل', items: [
    { k: 'guests', t: 'qty', label: 'عدد الضيوف', unit: 'ضيف', min: 50, max: 3000, def: 300, priceLabel: 'سعر التجهيز لكل ضيف' },
    { k: 'level', t: 'opt', label: 'مستوى التجهيز', choices: [{ k: 'classic', label: 'كلاسيكي' }, { k: 'lux', label: 'فاخر' }, { k: 'royal', label: 'ملكي' }] },
    { k: 'kosha', t: 'add', label: 'كوشة العروسين' },
    { k: 'entrance', t: 'add', label: 'ممر ومدخل القاعة' },
    { k: 'lighting', t: 'add', label: 'إضاءة وتأثيرات' },
    { k: 'hosp', t: 'add', label: 'ضيافة (قهوة وتمر وحلا)', per: 'guests', priceLabel: 'لكل ضيف' },
  ] },
  'wedding-cards': { title: 'احسب تكلفة الكروت', items: [
    { k: 'cards', t: 'qty', label: 'عدد الكروت', unit: 'كرت', min: 50, max: 5000, def: 300, priceLabel: 'سعر الكرت الواحد' },
    { k: 'paper', t: 'opt', label: 'نوع الكرت', per: 'cards', priceLabel: 'إضافة لكل كرت', choices: [{ k: 'fine', label: 'ورق فاخر' }, { k: 'velvet', label: 'مخمل' }, { k: 'acrylic', label: 'أكريليك' }] },
    { k: 'names', t: 'add', label: 'طباعة اسم الضيف على الكرت', per: 'cards', priceLabel: 'لكل كرت' },
    { k: 'wax', t: 'add', label: 'ظرف بختم الشمع', per: 'cards', priceLabel: 'لكل كرت' },
    { k: 'design', t: 'add', label: 'تصميم خاص بالعروسين' },
  ] },
  'e-invitations': { title: 'احسب تكلفة الدعوة', items: [
    { k: 'design', t: 'opt', label: 'نوع التصميم', choices: [{ k: 'still', label: 'بطاقة ثابتة' }, { k: 'motion', label: 'بطاقة متحركة' }, { k: 'video', label: 'فيديو دعوة' }] },
    { k: 'names', t: 'qty', label: 'نسخ بأسماء الضيوف', unit: 'اسم', min: 0, max: 3000, def: 0, priceLabel: 'سعر النسخة بالاسم' },
    { k: 'en', t: 'add', label: 'نسخة باللغة الإنجليزية' },
    { k: 'rev', t: 'add', label: 'جولة تعديلات إضافية' },
    { k: 'urgent', t: 'add', label: 'تسليم مستعجل' },
  ] },
  flowers: { title: 'احسب تكلفة الورود', items: [
    { k: 'bouquet', t: 'add', label: 'مسكة العروس' },
    { k: 'tables', t: 'qty', label: 'تنسيقات الطاولات', unit: 'طاولة', min: 0, max: 300, def: 20, priceLabel: 'سعر تنسيق الطاولة' },
    { k: 'bout', t: 'qty', label: 'ورود الصدر (بوتونيير)', unit: 'قطعة', min: 0, max: 100, def: 0, priceLabel: 'سعر القطعة' },
    { k: 'kosha', t: 'add', label: 'ورود الكوشة' },
    { k: 'car', t: 'add', label: 'تزيين سيارة العروس' },
  ] },
  chocolate: { title: 'احسب تكلفة التوزيعات', items: [
    { k: 'pcs', t: 'qty', label: 'عدد التوزيعات', unit: 'قطعة', min: 50, max: 5000, def: 300, priceLabel: 'سعر القطعة' },
    { k: 'pack', t: 'opt', label: 'نوع التغليف', per: 'pcs', priceLabel: 'إضافة لكل قطعة', choices: [{ k: 'box', label: 'علبة' }, { k: 'bag', label: 'كيس قماش' }, { k: 'glass', label: 'برطمان زجاجي' }] },
    { k: 'print', t: 'add', label: 'طباعة الأسماء والتاريخ', per: 'pcs', priceLabel: 'لكل قطعة' },
    { k: 'tray', t: 'add', label: 'صواني وطاولة عرض' },
    { k: 'delivery', t: 'add', label: 'التوصيل إلى القاعة' },
  ] },
  dresses: { title: 'احسب تكلفة الفستان', items: [
    { k: 'svc', t: 'opt', label: 'نوع الخدمة', choices: [{ k: 'rent', label: 'تأجير' }, { k: 'buy', label: 'شراء' }, { k: 'custom', label: 'تفصيل' }] },
    { k: 'alter', t: 'add', label: 'تعديلات القياس' },
    { k: 'veil', t: 'add', label: 'طرحة وإكسسوارات' },
    { k: 'evening', t: 'add', label: 'فستان سهرة إضافي' },
    { k: 'delivery', t: 'add', label: 'التوصيل' },
  ] },
};
// Categories the admin adds later get a general template.
const GENERIC = { title: 'احسب تكلفة الخدمة', items: [
  { k: 'base', t: 'base', label: 'سعر الخدمة الأساسي' },
  { k: 'qty', t: 'qty', label: 'الكمية', unit: 'وحدة', min: 0, max: 1000, def: 1, priceLabel: 'سعر الوحدة' },
  { k: 'delivery', t: 'add', label: 'التوصيل' },
] };

const template = cat => T[cat] || GENERIC;
// All price keys a template accepts (opt choices are `key.choice`).
const keys = tpl => tpl.items.flatMap(i => i.t === 'opt' ? i.choices.map(c => i.k + '.' + c.k) : [i.k]);
// Keep only known keys with a valid price.
function clean(cat, raw) {
  let o = raw; if (typeof o === 'string') { try { o = JSON.parse(o); } catch { o = {}; } }
  if (!o || typeof o !== 'object') o = {};
  const out = {};
  for (const k of keys(template(cat))) { const v = o[k]; if (v === '' || v == null) continue; const n = Number(v); if (Number.isFinite(n) && n >= 0 && n <= 10000000) out[k] = n; }
  return out;
}
module.exports = { template, clean, keys };
