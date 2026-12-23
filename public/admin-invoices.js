// Admin tab «الفواتير والإشعارات الدائنة»: entity details and VAT, customer invoices per order, commission invoices per vendor, credit notes.
// Uses the helpers from admin.js (act, dt, esc, api) at call time.
(() => {
  const money = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  window.AdminInvoices = async pane => {
    const root = document.createElement('div'); pane.replaceChildren(root);
    let data = await api('/api/admin/invoices'), canEntity = true, entity = data.entity;
    const q = s => root.querySelector(s), reload = async () => { data = await api('/api/admin/invoices'); entity = data.entity; draw(); };
    const F = [['name', 'الاسم النظامي للمنشأة'], ['crNumber', 'السجل التجاري (10 أرقام)'], ['vatNumber', 'الرقم الضريبي (15 رقماً)'], ['city', 'المدينة'], ['address', 'العنوان'], ['email', 'البريد'], ['phone', 'الجوال'], ['iban', 'الآيبان']];
    function draw() {
      root.innerHTML = `<div class="panel"><h3>الفواتير والإشعارات الدائنة</h3>
<p class="hint">الفاتورة مرقّمة بلا فجوات ولا تُعدَّل بعد إصدارها؛ التصحيح بإشعار دائن. لا تُضاف ضريبة القيمة المضافة إلا بعد تحديد نسبتها أدناه. هذه وثائق داخلية، وربطها بمنظومة الفوترة الإلكترونية خطوة مستقلة.</p></div>
<div class="panel"><h4>بيانات المنشأة والضريبة</h4><div class="grid4">${F.map(([k, l]) => `<label class="f">${l}<input data-e="${k}" value="${esc(entity[k] || '')}" maxlength="${k === 'address' ? 300 : 120}"></label>`).join('')}
<label class="f">نسبة ضريبة القيمة المضافة ٪ (0 = غير مطبقة)<input data-e="vatRatePct" type="number" min="0" max="100" step="0.01" value="${entity.vatRatePct || 0}"></label></div>
<div class="row"><button type="button" class="btn dark sm" data-saveentity>حفظ</button> <small>التعديل لمدير النظام فقط.</small></div></div>
<div class="panel"><h4>فاتورة عميل</h4><div class="row"><label class="f">الرقم الداخلي للطلب<input data-case type="number" min="1"></label><button type="button" class="btn dark sm" data-cust>إصدار فاتورة</button></div></div>
<div class="panel"><h4>عمولات غير مفوترة</h4>${data.pending.length ? `<table class="tbl"><tr><th>المورد</th><th>البنود</th><th>العمولة (ر.س)</th><th></th></tr>${data.pending.map(p => `<tr><td>${esc(p.provider)}</td><td>${p.items}</td><td>${money(p.total)}</td><td><button type="button" class="btn dark sm" data-comm="${p.providerId}">إصدار فاتورة عمولة</button></td></tr>`).join('')}</table>` : '<p class="hint">لا عمولات غير مفوترة.</p>'}</div>
<div class="panel"><h4>الفواتير</h4><table class="tbl"><tr><th>الرقم</th><th>النوع</th><th>الطلب / المورد</th><th>الإجمالي</th><th>الضريبة</th><th>أُصدرت</th><th></th></tr>${data.invoices.map(i => `<tr><td>${esc(i.number)}</td><td>${esc(i.kindLabel)}${i.reason ? `<br><small>${esc(i.reason)}</small>` : ''}</td><td>${esc(i.ref || i.provider || '')}</td><td>${money(i.total)}${i.credited ? `<br><small>أُشعر دائناً: ${money(i.credited)}</small>` : ''}</td><td>${i.vatRatePct ? money(i.vat) + ' (' + i.vatRatePct + '٪)' : '—'}</td><td><small>${esc(i.issuedBy)}<br>${dt(i.issuedAt)}</small></td><td><a class="btn out sm" href="/api/admin/invoices/${i.id}/print" target="_blank" rel="noopener">عرض / طباعة</a>${i.kind !== 'credit_note' ? ` <button type="button" class="btn out sm" data-cn="${i.id}">إشعار دائن</button>` : ''}</td></tr>`).join('')}</table></div>`;
    }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      const run = (fn, ok) => act(fn, ok).then(good => good && reload());
      if (b.dataset.saveentity !== undefined) { const body = {}; root.querySelectorAll('[data-e]').forEach(i => { body[i.dataset.e] = i.value; }); await run(() => api('/api/admin/fees/entity', 'PUT', body), 'حُفظت البيانات'); }
      else if (b.dataset.cust !== undefined) await run(() => api('/api/admin/invoices/customer', 'POST', { caseId: q('[data-case]').value }), 'صدرت الفاتورة');
      else if (b.dataset.comm) { if (confirm('إصدار فاتورة بكل عمولات هذا المورد غير المفوترة؟')) await run(() => api('/api/admin/invoices/commission', 'POST', { providerId: b.dataset.comm }), 'صدرت فاتورة العمولة'); }
      else if (b.dataset.cn) { const amt = prompt('مبلغ الإشعار الدائن (ر.س شامل الضريبة)'); if (!amt) return; const why = prompt('السبب'); if (why) await run(() => api(`/api/admin/invoices/${b.dataset.cn}/credit-note`, 'POST', { amount: amt, reason: why }), 'صدر الإشعار الدائن'); }
    });
    draw();
  };
})();
