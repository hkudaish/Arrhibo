// Shared offer editor (admin panel + partner portal). OfferForm(el, offer, { tpl, admin }) renders the form into `el`
// and returns a function that reads it back as the JSON the /api/{admin,vendor}/offers endpoints expect.
(() => {
  const QL = { economy: 'اقتصادي', standard: 'قياسي', premium: 'مميز', luxury: 'فاخر' };
  const lines = s => String(s || '').split('\n').map(x => x.trim()).filter(Boolean);
  const val = v => v == null ? '' : esc(v);
  window.OfferForm = (el, o, { tpl, admin }) => {
    const R = o.rules || {}, X = o.extras || {};
    const inp = (k, label, hint) => `<label class="f">${esc(label)}${hint ? ` <small>${esc(hint)}</small>` : ''}<input type="number" min="0" step="any" data-r="${k}" value="${val(R[k])}" placeholder="غير متوفر"></label>`;
    const flat = tpl.items.filter(i => i.t !== 'opt').map(i => inp(i.k, i.label, i.t === 'base' ? '(ثابت)' : i.t === 'qty' ? `(${i.priceLabel || 'لكل ' + i.unit})` : i.per ? `(${i.priceLabel || 'لكل ' + (tpl.items.find(j => j.k === i.per) || {}).unit})` : '(إضافة)')).join('');
    const opts = tpl.items.filter(i => i.t === 'opt').map(i => `<p class="cpg">${esc(i.label)} <small>— مستويات الخيار${i.per ? ' (لكل وحدة)' : ''}</small></p><div class="grid4">${i.choices.map(c => inp(i.k + '.' + c.k, c.label)).join('')}</div>`).join('');
    const f = (k, label, type = 'text', extra = '') => `<label class="f">${label}<input data-f="${k}" type="${type}" value="${val(o[k])}" ${extra}></label>`;
    const feat = (o.features || []).map(x => (x.included ? '' : '- ') + x.label).join('\n');
    const av = (o.availability || []).map(a => [a.kind === 'peak' ? 'ذروة' : 'حجب', a.date_from, a.date_to, ...(a.kind === 'peak' ? [a.surcharge_pct] : []), a.note || ''].join('|')).join('\n');
    const cf = Object.entries(X.city_fees || {}).map(([c, v]) => `${c}=${v}`).join('\n'), tiers = (X.tiers || []).map(t => `${t.from}=${t.price}`).join('\n');
    el.innerHTML = `<div class="grid4">${f('title', 'عنوان العرض', 'text', 'maxlength="120"')}
<label class="f">مستوى الجودة<select data-f="quality">${Object.entries(QL).map(([k, v]) => `<option value="${k}" ${o.quality === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
${admin ? `<label class="f">نوع التسعير<select data-f="pricing_model" ${o.pricing_model === 'invite_plan' ? 'disabled' : ''}><option value="calculator" ${o.pricing_model !== 'quote' ? 'selected' : ''}>حاسبة (أسعار محددة)</option><option value="quote" ${o.pricing_model === 'quote' ? 'selected' : ''}>بطلب عرض سعر</option>${o.pricing_model === 'invite_plan' ? '<option value="invite_plan" selected>باقات الدعوات (تسعيرة المنصة)</option>' : ''}</select></label>${f('priority', 'أولوية الظهور (الأصغر أولاً)', 'number')}` : ''}</div>
<label class="f">وصف العرض<textarea data-f="description" rows="2">${val(o.description)}</textarea></label>
<div class="grid4">${f('min_qty', 'أقل كمية/عدد', 'number', 'min="0"')}${f('max_qty', 'أقصى كمية/عدد', 'number', 'min="0"')}${f('lead_days', 'مدة التجهيز (يوم)', 'number', 'min="0"')}${f('deposit_pct', 'العربون %', 'number', 'min="0" max="100"')}
${f('price_from', 'سعر ابتدائي للعرض', 'number', 'min="0"')}${f('price_to', 'إلى', 'number', 'min="0"')}${f('price_unit', 'وحدة السعر')}</div>
<label class="f">المدن المغطاة <small>(مفصولة بفاصلة؛ فارغ = كل المدن)</small><input data-f="cities" value="${val((o.cities || []).join('، '))}"></label>
<h4>أسعار هذا العرض <small>(اترك الحقل فارغاً لما لا تقدمه)</small></h4>${opts}${flat ? `<div class="grid4">${flat}</div>` : ''}
<h4>قواعد إضافية</h4><div class="grid4"><label class="f">خصم ترويجي %<input type="number" min="0" max="90" step="any" data-x="discount_pct" value="${val(X.discount_pct)}"></label><label class="f">حد أدنى للطلب (ر.س)<input type="number" min="0" data-x="min_order" value="${val(X.min_order)}"></label></div>
<div class="grid4"><label class="f">رسوم المدن/النقل <small>(سطر لكل مدينة: المدينة=الرسوم)</small><textarea data-x="city_fees" rows="3">${esc(cf)}</textarea></label>
<label class="f">شرائح الكمية <small>(سطر: من الكمية=سعر الوحدة)</small><textarea data-x="tiers" rows="3">${esc(tiers)}</textarea></label></div>
<label class="f">المميزات <small>(سطر لكل ميزة؛ ابدأ بـ «-» للميزة غير المتوفرة)</small><textarea data-f="features" rows="4">${esc(feat)}</textarea></label>
<label class="f">التوافر والمواسم <small>(سطر: حجب|من|إلى|ملاحظة — أو — ذروة|من|إلى|نسبة الزيادة%|ملاحظة؛ التاريخ بصيغة 2027-06-30)</small><textarea data-f="availability" rows="3" dir="ltr">${esc(av)}</textarea></label>
<label class="f">الشروط<textarea data-f="terms" rows="2">${val(o.terms)}</textarea></label><label class="f">سياسة الإلغاء<textarea data-f="cancellation" rows="2">${val(o.cancellation)}</textarea></label>`;
    return () => {
      const out = {}; el.querySelectorAll('[data-f]').forEach(i => out[i.dataset.f] = i.value);
      out.cities = out.cities.split(/[,،]/).map(s => s.trim()).filter(Boolean);
      out.features = lines(out.features).map(l => l.startsWith('-') ? { label: l.slice(1).trim(), included: false } : { label: l, included: true });
      out.availability = lines(out.availability).map(l => { const p = l.split('|').map(s => s.trim()); return p[0] === 'ذروة' ? { kind: 'peak', date_from: p[1], date_to: p[2], surcharge_pct: p[3], note: p[4] } : { kind: 'blocked', date_from: p[1], date_to: p[2], note: p[3] }; });
      out.rules = {}; el.querySelectorAll('[data-r]').forEach(i => { if (i.value !== '') out.rules[i.dataset.r] = i.value; });
      const x = k => el.querySelector(`[data-x="${k}"]`).value;
      out.extras = { discount_pct: x('discount_pct'), min_order: x('min_order'), city_fees: Object.fromEntries(lines(x('city_fees')).map(l => l.split('=')).filter(p => p[1] !== undefined).map(p => [p[0].trim(), p[1].trim()])),
        tiers: lines(x('tiers')).map(l => l.split('=')).map(p => ({ from: p[0], price: p[1] })) };
      return out;
    };
  };
})();
