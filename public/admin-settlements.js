// Admin tab «تسويات الموردين»: what is due to each vendor (or owed by them), and the draft -> approved -> paid flow.
// The person who creates a settlement cannot approve it. Uses the helpers from admin.js (act, dt, esc, api) at call time.
(() => {
  const money = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const BADGE = { draft: 'warn', approved: 'warn', paid: 'ok', cancelled: 'no' };
  window.AdminSettlements = async pane => {
    const root = document.createElement('div'); pane.replaceChildren(root);
    let data = await api('/api/admin/settlements'), open = null;
    const reload = async () => { data = await api('/api/admin/settlements'); draw(); };
    function draw() {
      root.innerHTML = `<div class="panel"><h3>تسويات الموردين</h3>
<p class="hint">تظهر هنا البنود التي حان استحقاقها بعد اكتمال التنفيذ. «مستحق للمورد» حين حصّلت المنصة المبلغ، و«عمولة على المورد» حين حصّل المورد المبلغ بنفسه. تُنشأ التسوية مسودة، ثم يعتمدها موظف آخر، ثم تُسجَّل دفعتها بمرجع التحويل.</p></div>
<div class="panel"><h4>مستحق الآن</h4>${data.due.length ? `<div class="tblwrap"><table class="tbl"><tr><th>المورد</th><th>النوع</th><th>البنود</th><th>المبلغ (ر.س)</th><th>أقدم استحقاق</th><th></th></tr>${data.due.map(d => `<tr><td>${esc(d.provider)}</td><td>${esc(d.directionLabel)}</td><td>${d.items}</td><td>${money(d.total)}</td><td><small>${dt(d.oldest)}</small></td><td><button type="button" class="btn dark sm" data-new="${d.providerId}" data-dir="${d.direction}">إنشاء تسوية</button></td></tr>`).join('')}</table></div>` : '<p class="hint">لا توجد بنود مستحقة الآن.</p>'}</div>
<div class="panel"><h4>التسويات</h4><div class="tblwrap"><table class="tbl"><tr><th>#</th><th>المورد</th><th>النوع</th><th>البنود</th><th>المبلغ</th><th>الحالة</th><th>أنشأها</th><th></th></tr>${data.settlements.map(s => `<tr><td>${s.id}</td><td>${esc(s.provider)}</td><td>${esc(s.directionLabel)}</td><td>${s.items}</td><td>${money(s.total)}</td><td><span class="badge ${BADGE[s.status]}">${s.statusLabel}</span>${s.bankRef ? `<br><small>${esc(s.bankRef)}</small>` : ''}</td><td><small>${esc(s.createdBy)}<br>${dt(s.createdAt)}</small></td><td><button type="button" class="btn out sm" data-view="${s.id}">تفاصيل</button>${s.status === 'draft' ? ` <button type="button" class="btn dark sm" data-ap="${s.id}">اعتماد</button>` : ''}${s.status === 'approved' ? ` <button type="button" class="btn dark sm" data-pay="${s.id}">تسجيل الدفع</button>` : ''}${['draft', 'approved'].includes(s.status) ? ` <button type="button" class="btn out sm" data-x="${s.id}">إلغاء</button>` : ''}</td></tr>`).join('')}</table></div></div>
<div class="panel" data-detail hidden></div>`;
      if (open) show(open);
    }
    async function show(id) {
      open = id; const d = await api(`/api/admin/settlements/${id}`), box = root.querySelector('[data-detail]'); box.hidden = false;
      box.innerHTML = `<h4>تسوية #${d.id} — ${esc(d.provider)} (${esc(d.directionLabel)})</h4><div class="tblwrap"><table class="tbl"><tr><th>الطلب</th><th>الخدمة</th><th>القيمة</th><th>النسبة</th><th>العمولة</th><th>صافي المورد</th><th>مبلغ التسوية</th></tr>${d.lines.map(l => `<tr><td>${esc(l.ref)}</td><td>${esc(l.title)}</td><td>${money(l.base)}</td><td>${l.ratePct}٪</td><td>${money(l.commission)}</td><td>${money(l.vendorNet)}</td><td>${money(l.amount)}</td></tr>`).join('')}</table></div><p><b>الإجمالي: ${money(d.total)} ر.س</b>${d.approvedBy ? ` · اعتمدها ${esc(d.approvedBy)}` : ''}${d.paidBy ? ` · سجّل الدفع ${esc(d.paidBy)}` : ''}${d.cancelReason ? ` · سبب الإلغاء: ${esc(d.cancelReason)}` : ''}</p>`;
    }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      const run = (fn, ok) => act(fn, ok).then(good => good && reload());
      if (b.dataset.new) { if (confirm('إنشاء تسوية بكل البنود المستحقة لهذا المورد؟')) await run(() => api('/api/admin/settlements', 'POST', { providerId: b.dataset.new, direction: b.dataset.dir }), 'أُنشئت التسوية مسودة'); }
      else if (b.dataset.view) await show(b.dataset.view);
      else if (b.dataset.ap) { if (confirm('اعتماد هذه التسوية؟')) await run(() => api(`/api/admin/settlements/${b.dataset.ap}/approve`, 'POST', {}), 'اعتُمدت التسوية'); }
      else if (b.dataset.pay) { const ref = prompt('مرجع التحويل البنكي أو الإيصال'); if (ref) await run(() => api(`/api/admin/settlements/${b.dataset.pay}/pay`, 'POST', { bankRef: ref }), 'سُجّلت الدفعة'); }
      else if (b.dataset.x) { const why = prompt('سبب الإلغاء'); if (why) await run(() => api(`/api/admin/settlements/${b.dataset.x}/cancel`, 'POST', { reason: why }), 'أُلغيت التسوية'); }
    });
    draw();
  };
})();
