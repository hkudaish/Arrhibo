// Admin tab «التقارير المالية»: the books (trial balance, vendor balances, reconciliation), the period summary, vendor performance and the ledger.
// Exports open in Excel. The page prints to PDF from the browser. Uses the helpers from admin.js (dt, esc, api) at call time.
(() => {
  const money = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const KIND = { customer_cancel: 'إلغاء من العميل', vendor_cancel: 'إلغاء من المورد', force_majeure: 'قوة قاهرة', goodwill: 'تعويض أو استرضاء', dispute: 'نتيجة نزاع' };
  const ST = { requested: 'بانتظار الاعتماد', approved: 'معتمد', rejected: 'مرفوض', executed: 'نُفّذ', cancelled: 'ملغى' };
  window.AdminFinance = async pane => {
    const root = document.createElement('div'); pane.replaceChildren(root);
    const today = new Date().toISOString().slice(0, 10), first = today.slice(0, 8) + '01';
    let from = first, to = today, showLedger = false;
    const qs = () => `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    async function draw() {
      root.innerHTML = '<p>جارٍ التحميل…</p>';
      const [s, tb, vb, un, vs] = await Promise.all([api('/api/admin/finance/summary?' + qs()), api('/api/admin/finance/trial-balance?' + qs()), api('/api/admin/finance/vendor-balances'), api('/api/admin/finance/unreconciled'), api('/api/admin/finance/vendors?' + qs())]);
      const led = showLedger ? (await api('/api/admin/finance/ledger?limit=100&' + qs())).entries : null;
      root.innerHTML = `<div class="panel"><h3>التقارير المالية والتشغيلية</h3>
<div class="row"><label class="f">من<input data-from type="date" value="${esc(from)}"></label><label class="f">إلى<input data-to type="date" value="${esc(to)}"></label>
<button type="button" class="btn dark sm" data-go>عرض</button> <button type="button" class="btn out sm" data-print>طباعة / PDF</button></div>
<p class="hint">${s.balanced ? 'الدفاتر متوازنة: مجموع المدين يساوي مجموع الدائن.' : '<b>تنبيه: الدفاتر غير متوازنة، راجع الدعم الفني.</b>'} الأرقام بالريال، وقبل الضريبة ما لم تُذكر.</p></div>
<div class="panel"><h4>الإيرادات والنقد في الفترة</h4><table class="tbl"><tr><th>المحصَّل من العملاء</th><th>المردود للعملاء</th><th>المدفوع للموردين</th><th>المحصَّل من الموردين</th></tr>
<tr><td>${money(s.cash.collected)}</td><td>${money(s.cash.refundedToCustomers)}</td><td>${money(s.cash.paidToVendors)}</td><td>${money(s.cash.collectedFromVendors)}</td></tr></table>
<table class="tbl"><tr><th>عمولات</th><th>خدمات المنصة الحصرية</th><th>تعويضات ومخالفات الموردين</th><th>تعويضات تتحملها المنصة</th><th>صافي الإيراد</th></tr>
<tr><td>${money(s.revenue.commission)}</td><td>${money(s.revenue.exclusive)}</td><td>${money(s.revenue.penalties)}</td><td>${money(s.revenue.platformCost)}</td><td><b>${money(s.revenue.net)}</b></td></tr></table></div>
<div class="panel"><h4>المركز المالي الآن</h4><table class="tbl"><tr><th>النقد والبنك</th><th>أموال عملاء محتجزة</th><th>مستحق للموردين</th><th>مستحق على الموردين</th></tr>
<tr><td>${money(s.position.cash)}</td><td>${money(s.position.customerFundsHeld)}</td><td>${money(s.position.owedToVendors)}</td><td>${money(s.position.owedByVendors)}</td></tr></table>
${un.orders.length ? `<p><b>طلبات مغلقة وفي أموال العميل المحتجزة فرق:</b> ${un.orders.map(o => `${esc(o.ref)} (${money(o.held)})`).join('، ')}</p>` : '<p class="hint">لا فروق في مطابقة الطلبات المغلقة.</p>'}</div>
<div class="panel"><h4>أرصدة الموردين</h4>${vb.vendors.length ? `<table class="tbl"><tr><th>المورد</th><th>مستحق له</th><th>مستحق عليه</th><th>الصافي</th></tr>${vb.vendors.map(v => `<tr><td>${esc(v.provider)}</td><td>${money(v.payable)}</td><td>${money(v.receivable)}</td><td>${money(v.net)}</td></tr>`).join('')}</table>` : '<p class="hint">لا أرصدة.</p>'}</div>
<div class="panel"><h4>أداء الموردين في الفترة</h4><table class="tbl"><tr><th>المورد</th><th>بنود مقبولة</th><th>قيمة الخدمات</th><th>العمولة</th><th>إلغاءات المورد</th><th>النزاعات</th><th>نسبة النزاعات</th></tr>${vs.map(v => `<tr><td>${esc(v.provider)}</td><td>${v.accepted}</td><td>${money(v.volume)}</td><td>${money(v.commission)}</td><td>${v.vendorCancellations}</td><td>${v.disputes}</td><td>${v.disputeRate}٪</td></tr>`).join('') || '<tr><td colspan="7">لا موردين.</td></tr>'}</table></div>
<div class="panel"><h4>الاسترجاع والنزاعات في الفترة</h4><table class="tbl"><tr><th>النوع</th><th>الحالة</th><th>العدد</th><th>المبلغ</th></tr>${s.refunds.map(r => `<tr><td>${esc(KIND[r.kind] || r.kind)}</td><td>${esc(ST[r.status] || r.status)}</td><td>${r.count}</td><td>${money(r.amount)}</td></tr>`).join('') || '<tr><td colspan="4">لا طلبات.</td></tr>'}</table>
<p>نزاعات فُتحت: <b>${s.disputes.opened}</b> · حُلّت: <b>${s.disputes.resolved}</b> · رُفضت: <b>${s.disputes.rejected}</b> · متوسط زمن الحل: <b>${s.disputes.avgResolutionHours}</b> ساعة · مفتوحة الآن: <b>${s.disputes.openNow}</b> · متأخرة الآن: <b>${s.disputes.overdueNow}</b></p></div>
<div class="panel"><h4>ميزان المراجعة</h4><table class="tbl"><tr><th>الحساب</th><th>الاسم</th><th>مدين</th><th>دائن</th><th>الرصيد</th></tr>${tb.accounts.map(a => `<tr><td>${a.code}</td><td>${esc(a.name)}</td><td>${money(a.debit)}</td><td>${money(a.credit)}</td><td>${money(a.balance)}</td></tr>`).join('')}<tr><td colspan="2"><b>المجموع</b></td><td><b>${money(tb.totalDebit)}</b></td><td><b>${money(tb.totalCredit)}</b></td><td></td></tr></table>
<div class="row np"><a class="btn out sm" href="/api/admin/finance/export/trial-balance.csv?${qs()}">ميزان المراجعة Excel</a> <a class="btn out sm" href="/api/admin/finance/export/vendors.csv?${qs()}">أداء الموردين Excel</a> <a class="btn out sm" href="/api/admin/finance/export/vendor-balances.csv">أرصدة الموردين Excel</a> <a class="btn out sm" href="/api/admin/finance/export/ledger.csv?${qs()}">دفتر القيود Excel</a>
<button type="button" class="btn out sm" data-ledger>${showLedger ? 'إخفاء' : 'عرض'} آخر القيود</button></div></div>
${led ? `<div class="panel"><h4>آخر القيود</h4><table class="tbl"><tr><th>#</th><th>التاريخ</th><th>البيان</th><th>الطلب</th><th>الحسابات</th></tr>${led.map(e => `<tr><td>${e.id}</td><td><small>${dt(e.at)}</small></td><td>${esc(e.sourceLabel)}<br><small>${esc(e.memo)}</small></td><td>${esc(e.ref || '')}</td><td><small>${e.lines.map(l => `${l.account} ${esc(l.name)}: ${l.debit ? 'مدين ' + money(l.debit) : 'دائن ' + money(l.credit)}`).join('<br>')}</small></td></tr>`).join('')}</table></div>` : ''}`;
    }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.go !== undefined) { from = root.querySelector('[data-from]').value || first; to = root.querySelector('[data-to]').value || today; await draw(); }
      else if (b.dataset.print !== undefined) window.print();
      else if (b.dataset.ledger !== undefined) { showLedger = !showLedger; await draw(); }
    });
    await draw();
  };
})();
