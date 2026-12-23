// Admin tab «العمولات والتحصيل» (system administrator): the commission rate and who collects the customer's money, by level.
// Rules are never edited: a change is a new rule, an end is a revocation, and orders already placed keep what they were given.
// Uses the helpers from admin.js (act, dt, esc, api) at call time.
(() => {
  const SC = { platform: 'المنصة (عام)', category: 'تصنيف', service: 'خدمة', vendor: 'مورد', offer: 'عرض' };
  const COL = { platform: 'المنصة', vendor: 'المورد' };
  window.AdminFees = async pane => {
    const root = document.createElement('div'); pane.replaceChildren(root);
    let data = await api('/api/admin/fees'), lists = null;
    const load = async () => lists || (lists = await Promise.all([api('/api/admin/providers'), api('/api/admin/services'), api('/api/admin/vendor-categories')]).then(([p, s, c]) => ({ vendor: p.filter(x => x.kind === 'vendor').map(x => [x.id, x.name]), service: s.map(x => [x.id, x.name_ar]), category: c.map(x => [x.slug, x.label]) })));
    const when = r => r.startsOn || r.endsOn ? `${r.startsOn || '…'} ← ${r.endsOn || '…'}` : 'دائمة';
    const state = r => r.revokedAt ? '<span class="badge no">ملغاة</span>' : r.active ? '<span class="badge ok">سارية</span>' : '<span class="badge warn">خارج المدة</span>';
    function draw() {
      const c = data.config;
      root.innerHTML = `<div class="panel"><h3>العمولات وجهة تحصيل المدفوعات</h3>
<p class="hint">تُطبَّق القاعدة الأخص أولاً: العرض ثم المورد ثم الخدمة ثم التصنيف ثم الإعداد العام. الخدمات الحصرية للمنصة تحصّلها المنصة بلا عمولة. تُحسب العمولة من صافي قيمة الخدمة قبل الضريبة. القاعدة لا تُعدَّل: أضف قاعدة جديدة أو ألغِ القاعدة، والطلبات القائمة لا تتأثر بأي تغيير.</p></div>
<div class="panel"><h4>قاعدة جديدة</h4>
<div class="grid4"><label class="f">النطاق<select data-scope>${Object.entries(SC).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
<label class="f" data-refbox>الهدف<select data-ref></select></label>
<label class="f">النسبة ٪ (اختياري)<input data-rate type="number" min="0" max="100" step="0.01" inputmode="decimal" placeholder="مثال 20"></label>
<label class="f">جهة التحصيل (اختياري)<select data-col><option value="">بلا تغيير</option><option value="platform">المنصة</option><option value="vendor">المورد يحصّل مباشرة</option></select></label>
<label class="f">تبدأ في<input data-from type="date"></label><label class="f">تنتهي في<input data-to type="date"></label>
<label class="f" style="grid-column:span 2">السبب أو أساس الاتفاق (مطلوب)<input data-note maxlength="300"></label></div>
<p class="hint" data-prev></p>
<div class="row"><button type="button" class="btn dark" data-add>إضافة القاعدة</button></div></div>
<div class="panel"><h4>القواعد</h4><div class="tblwrap"><table class="tbl"><tr><th>النطاق</th><th>الهدف</th><th>النسبة</th><th>التحصيل</th><th>المدة</th><th>السبب</th><th>بواسطة</th><th></th></tr>${data.rules.map(r => `<tr><td>${SC[r.scope]}</td><td>${esc(r.refLabel || '—')}</td><td>${r.ratePct == null ? '—' : r.ratePct + '٪'}</td><td>${r.collector ? COL[r.collector] : '—'}</td><td><small>${when(r)}</small></td><td><small>${esc(r.note || '')}</small></td><td data-notr><small>${esc(r.createdBy)}<br>${dt(r.createdAt)}</small></td><td>${state(r)}${!r.revokedAt ? ` <button type="button" class="btn out sm" data-rev="${r.id}">إلغاء</button>` : ''}</td></tr>`).join('')}</table></div></div>
<div class="panel"><h4>مواعيد الاستحقاق</h4><div class="grid4">
<label class="f">تحويل مستحقات المورد بعد اكتمال التنفيذ (يوماً تقويمياً)<input data-settle type="number" min="1" max="365" value="${c.settleDays}"></label>
<label class="f">سداد العمولة إذا حصّل المورد (أيام من اكتمال التنفيذ)<input data-vcol type="number" min="1" max="90" value="${c.vendorCollectDays}"></label></div>
<div class="row"><button type="button" class="btn dark" data-cfg>حفظ المواعيد</button></div>
<p class="hint">تسري المواعيد على البنود التي تكتمل بعد الحفظ. المواعيد المسجلة لبنود سبق اكتمالها لا تتغير.</p></div>`;
      refs(); preview();
    }
    const q = s => root.querySelector(s);
    async function refs() {
      const scope = q('[data-scope]').value, box = q('[data-refbox]'), sel = q('[data-ref]');
      box.hidden = scope === 'platform'; if (scope === 'platform') return;
      if (scope === 'offer') { sel.outerHTML = '<input data-ref type="number" min="1" placeholder="رقم العرض">'; return; }
      const L = await load(); sel.outerHTML = `<select data-ref>${L[scope].map(([v, n]) => `<option value="${esc(String(v))}">${esc(n)}</option>`).join('')}</select>`;
      preview();
    }
    // what applies today to the chosen vendor / offer, so a rule is never added blind
    async function preview() {
      const scope = q('[data-scope]').value, ref = (q('[data-ref]') || {}).value, el = q('[data-prev]'); el.textContent = '';
      if (!['vendor', 'offer'].includes(scope) || !ref) return;
      try { const p = await api(`/api/admin/fees/preview?${scope === 'vendor' ? 'providerId' : 'offerId'}=${encodeURIComponent(ref)}`);
        el.textContent = `المطبّق الآن: عمولة ${p.ratePct}٪ (${p.sourceLabel}) · يحصّل ${COL[p.collector]} (${p.collectorSourceLabel}).`; } catch { /* the preview is only a help */ }
    }
    root.addEventListener('change', e => { if (e.target.matches('[data-scope]')) refs(); if (e.target.matches('[data-ref]')) preview(); });
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.add !== undefined) {
        const scope = q('[data-scope]').value, body = { scope, ref: scope === 'platform' ? null : q('[data-ref]').value, ratePct: q('[data-rate]').value, collector: q('[data-col]').value || null, startsOn: q('[data-from]').value || null, endsOn: q('[data-to]').value || null, note: q('[data-note]').value };
        if (!confirm('إضافة هذه القاعدة؟ تسري على الطلبات الجديدة فقط ولا تُعدَّل الطلبات القائمة.')) return;
        if (await act(() => api('/api/admin/fees/rules', 'POST', body), 'أُضيفت القاعدة')) { data = await api('/api/admin/fees'); draw(); }
      }
      if (b.dataset.rev && confirm('إلغاء هذه القاعدة؟ تبقى في السجل ولا تؤثر على الطلبات القائمة.')) { if (await act(() => api(`/api/admin/fees/rules/${b.dataset.rev}/revoke`, 'POST', {}), 'أُلغيت القاعدة')) { data = await api('/api/admin/fees'); draw(); } }
      if (b.dataset.cfg !== undefined && await act(() => api('/api/admin/fees/config', 'PUT', { settleDays: q('[data-settle]').value, vendorCollectDays: q('[data-vcol]').value }), 'تم الحفظ')) data = await api('/api/admin/fees');
    });
    draw();
  };
})();
