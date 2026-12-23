// Admin tab «النزاعات»: complaints with deadlines (first response, vendor reply, resolution), evidence from every side, a recorded decision.
// Uses the helpers from admin.js (act, dt, esc, api) at call time.
(() => {
  const BADGE = { open: 'warn', awaiting_vendor: 'warn', under_review: 'warn', resolved: 'ok', rejected: 'no' };
  const SIDE = { customer: 'العميل', vendor: 'المورد', staff: 'المنصة', system: 'النظام' };
  window.AdminDisputes = async pane => {
    const root = document.createElement('div'); pane.replaceChildren(root);
    let data = await api('/api/admin/disputes?status=open'), open = null, filter = 'open';
    const q = s => root.querySelector(s), reload = async () => { data = await api('/api/admin/disputes' + (filter ? '?status=' + filter : '')); draw(); if (open) show(open); };
    const flags = d => [d.firstOverdue ? '<span class="badge no">تأخر الرد الأول</span>' : '', d.vendorOverdue ? '<span class="badge no">تأخر المورد</span>' : '', d.resolveOverdue ? '<span class="badge no">تجاوز مهلة الحل</span>' : ''].join(' ');
    function draw() {
      const s = data.summary;
      root.innerHTML = `<div class="panel"><h3>النزاعات والشكاوى</h3>
<p class="hint">مهلة الرد الأول ${data.hours.first} ساعة، ورد المورد ${data.hours.vendor} ساعة من طلبه، وحل النزاع ${data.hours.resolve} ساعة من فتحه. المفتوحة الآن: <b>${s.open}</b> · تأخر ردها الأول: <b>${s.firstOverdue}</b> · تجاوزت مهلة الحل: <b>${s.resolveOverdue}</b>.</p>
<div class="row"><select data-filter><option value="open"${filter === 'open' ? ' selected' : ''}>المفتوحة</option><option value=""${filter === '' ? ' selected' : ''}>الكل</option><option value="resolved"${filter === 'resolved' ? ' selected' : ''}>المحلولة</option><option value="rejected"${filter === 'rejected' ? ' selected' : ''}>المرفوضة</option></select></div></div>
<div class="panel"><div class="tblwrap"><table class="tbl"><tr><th>#</th><th>الطلب</th><th>المورد</th><th>التصنيف</th><th>الحالة</th><th>الحل قبل</th><th></th></tr>${data.disputes.map(d => `<tr><td>${d.id}</td><td>${esc(d.ref)}<br><small>${esc(d.customer || '')}${d.itemTitle ? ' — ' + esc(d.itemTitle) : ''}</small></td><td>${esc(d.provider || '—')}</td><td>${esc(d.categoryLabel)}</td><td><span class="badge ${BADGE[d.status]}">${d.statusLabel}</span> ${flags(d)}</td><td><small>${dt(d.resolveDueAt)}</small></td><td><button type="button" class="btn out sm" data-view="${d.id}">فتح</button></td></tr>`).join('') || '<tr><td colspan="7">لا توجد نزاعات.</td></tr>'}</table></div></div>
<div class="panel"><h4>فتح نزاع نيابةً عن العميل</h4><div class="grid4"><label class="f">الرقم الداخلي للطلب<input data-ncase type="number" min="1"></label><label class="f">رقم البند (اختياري)<input data-nitem type="number" min="1"></label>
<label class="f">التصنيف<select data-ncat>${Object.entries(data.categories).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label><label class="f" style="grid-column:span 2">الوصف<input data-ndesc maxlength="2000"></label></div><div class="row"><button type="button" class="btn dark sm" data-newdispute>فتح النزاع</button></div></div>
<div class="panel" data-detail hidden></div>`;
    }
    async function show(id) {
      open = id; const d = await api('/api/admin/disputes/' + id), box = q('[data-detail]'); box.hidden = false; const live = ['open', 'awaiting_vendor', 'under_review'].includes(d.status);
      box.innerHTML = `<h4>نزاع #${d.id} — ${esc(d.ref)} — ${esc(d.categoryLabel)} <span class="badge ${BADGE[d.status]}">${d.statusLabel}</span> ${flags(d)}</h4>
<p>${esc(d.description)}</p>${d.outcome ? `<p><b>القرار: ${esc(d.outcomeLabel)}</b> — ${esc(d.outcomeNote)} (${esc(d.resolvedBy || '')})${d.refundRequestId ? ` · طلب الاسترجاع #${d.refundRequestId}` : ''}</p>` : ''}
<div class="tblwrap"><table class="tbl"><tr><th>الجهة</th><th>الرسالة</th><th>الظهور</th><th>الوقت</th></tr>${d.events.map(e => `<tr><td>${SIDE[e.side]}<br><small>${esc(e.actor || '')}</small></td><td>${esc(e.text || '')}${e.url ? `<br><a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">الدليل المرفق</a>` : ''}</td><td><small>${e.toCustomer === false && e.toVendor === false ? 'للموظفين فقط' : (e.toCustomer === false ? '' : 'العميل ') + (e.toVendor === false ? '' : 'المورد')}</small></td><td><small>${dt(e.at)}</small></td></tr>`).join('')}</table></div>
${live ? `<div class="grid4"><label class="f" style="grid-column:span 2">رسالة أو ملاحظة<input data-text maxlength="2000"></label><label class="f">رابط دليل (https)<input data-url dir="ltr"></label>
<label class="f"><span><input type="checkbox" data-tocust checked> يراها العميل</span><span><input type="checkbox" data-tovend checked> يراها المورد</span></label></div>
<div class="row"><button type="button" class="btn dark sm" data-say>إرسال</button> <button type="button" class="btn out sm" data-askv>طلب رد المورد</button> <button type="button" class="btn out sm" data-rev>قيد المراجعة</button></div>
<h4>إصدار القرار</h4><div class="grid4"><label class="f">النتيجة<select data-outcome>${Object.entries(data.outcomes).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
<label class="f" data-rfbox hidden>مبلغ الاسترجاع (ر.س)<input data-amt type="number" min="0" step="0.01"></label><label class="f" data-rfbox hidden>يتحمّله<select data-who><option value="platform">المنصة</option><option value="vendor">المورد</option></select></label>
<label class="f" style="grid-column:span 2">أساس القرار (مطلوب)<input data-note maxlength="1000"></label></div><div class="row"><button type="button" class="btn dark sm" data-resolve>إصدار القرار</button></div>` : ''}
<div class="row"><button type="button" class="btn out sm" data-pack>تنزيل ملف النزاع</button></div>`;
      const sync = () => { const r = box.querySelector('[data-outcome]'); box.querySelectorAll('[data-rfbox]').forEach(x => { x.hidden = !r || r.value !== 'refund'; }); }; sync();
      box.onchange = e => { if (e.target.matches('[data-outcome]')) sync(); };
      box.onclick = async e => {
        const b = e.target.closest('button'); if (!b) return; const run = (fn, ok) => act(fn, ok).then(good => good && reload());
        const bx = s => box.querySelector(s);
        if (b.dataset.say !== undefined) await run(() => api(`/api/admin/disputes/${id}/message`, 'POST', { text: bx('[data-text]').value, url: bx('[data-url]').value, toCustomer: bx('[data-tocust]').checked, toVendor: bx('[data-tovend]').checked }), 'أُرسلت');
        else if (b.dataset.askv !== undefined) await run(() => api(`/api/admin/disputes/${id}/ask-vendor`, 'POST', { note: bx('[data-text]').value }), 'طُلب رد المورد');
        else if (b.dataset.rev !== undefined) await run(() => api(`/api/admin/disputes/${id}/review`, 'POST', {}), 'قيد المراجعة');
        else if (b.dataset.resolve !== undefined) { if (confirm('إصدار القرار وإغلاق النزاع؟')) await run(() => api(`/api/admin/disputes/${id}/resolve`, 'POST', { outcome: bx('[data-outcome]').value, note: bx('[data-note]').value, amount: bx('[data-amt]').value, responsibility: bx('[data-who]').value }), 'أُغلق النزاع'); }
        else if (b.dataset.pack !== undefined) { const p = await api(`/api/admin/disputes/${id}/pack`), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' })); a.download = `dispute-${id}.json`; a.click(); URL.revokeObjectURL(a.href); }
      };
    }
    root.addEventListener('change', async e => { if (e.target.matches('[data-filter]')) { filter = e.target.value; open = null; await reload(); } });
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.view) await show(b.dataset.view);
      if (b.dataset.newdispute !== undefined && await act(() => api('/api/admin/disputes', 'POST', { caseId: q('[data-ncase]').value, itemId: q('[data-nitem]').value || null, category: q('[data-ncat]').value, description: q('[data-ndesc]').value }), 'فُتح النزاع')) await reload();
    });
    draw();
  };
})();
