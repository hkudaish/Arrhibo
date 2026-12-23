// Admin tab «الاسترجاع والتعويض»: a refund is a path (calculated -> approved by another person -> executed with a bank reference).
// Also shows and edits the cancellation policy. Uses the helpers from admin.js (act, dt, esc, api) at call time.
(() => {
  const money = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const BADGE = { requested: 'warn', approved: 'warn', executed: 'ok', rejected: 'no', cancelled: 'no' };
  window.AdminRefunds = async pane => {
    const root = document.createElement('div'); pane.replaceChildren(root);
    let data = await api('/api/admin/refunds'), items = [], caseId = null, caseInfo = '';
    const q = s => root.querySelector(s), reload = async () => { data = await api('/api/admin/refunds'); draw(); };
    const tierRow = t => `<div class="row" data-tier><label class="f">قبل الموعد بـ (أيام فأكثر)<input data-days type="number" min="0" max="365" step="1" value="${t.days}"></label><label class="f">يُرد للعميل ٪<input data-pct type="number" min="0" max="100" step="1" value="${t.pct}"></label></div>`;
    function draw() {
      const p = data.policy, kinds = Object.entries(data.kinds), resp = Object.entries(data.responsibilities).filter(([k]) => ['platform', 'vendor'].includes(k));
      root.innerHTML = `<div class="panel"><h3>الاسترجاع وتعويض الإلغاء</h3>
<p class="hint">يُحسب الاسترجاع وفق سياسة الإلغاء التي حُجز بها البند. بعد الاحتساب يعتمده موظف آخر ثم يُنفَّذ بمرجع التحويل. تُسجَّل على المورد تلقائياً حصته من رسم الإلغاء أو تعويضه أو ما يتحمله، وتدخل في تسويات الموردين.</p></div>
<div class="panel"><h4>احتساب جديد</h4><div class="grid4">
<label class="f">رقم الطلب<input data-ref placeholder="ARB-2026-000123"></label><div class="f"><span>&nbsp;</span><button type="button" class="btn out sm" data-find>بحث</button></div>
<label class="f">البند<select data-item><option value="">—</option>${items.map(i => `<option value="${i.id}">${esc(i.title)} — ${money(i.amount)} ر.س (${esc(i.stageLabel || i.stage)})</option>`).join('')}</select></label>
<label class="f">النوع<select data-kind>${kinds.map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
<label class="f" data-manual hidden>المبلغ (ر.س)<input data-amount type="number" min="0" step="0.01" inputmode="decimal"></label>
<label class="f" data-respbox hidden>يتحمّله<select data-resp>${resp.map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
<label class="f" style="grid-column:span 2">السبب (مطلوب)<input data-reason maxlength="500"></label></div>
<p class="hint" data-caseinfo>${esc(caseInfo)}</p><div data-quote></div>
<div class="row"><button type="button" class="btn out" data-calc>احتساب</button> <button type="button" class="btn dark" data-add>رفع للاعتماد</button></div></div>
<div class="panel"><h4>الطلبات</h4><div class="tblwrap"><table class="tbl"><tr><th>#</th><th>الطلب</th><th>النوع</th><th>للعميل (ر.س)</th><th>محتجز</th><th>الحالة</th><th>أنشأه</th><th></th></tr>${data.refunds.map(r => `<tr><td>${r.id}</td><td>${esc(r.ref)}<br><small>${esc(r.itemTitle || '')}</small></td><td>${esc(r.kindLabel)}<br><small>يتحمّل: ${esc(r.responsibilityLabel)}</small></td><td>${money(r.refund)}</td><td>${money(r.calc.retainedTotal != null ? r.calc.retainedTotal / 100 : r.retained)}</td><td><span class="badge ${BADGE[r.status]}">${r.statusLabel}</span>${r.bankRef ? `<br><small>${esc(r.bankRef)}</small>` : ''}${r.decisionNote ? `<br><small>${esc(r.decisionNote)}</small>` : ''}</td><td><small>${esc(r.createdBy)}<br>${dt(r.createdAt)}</small></td><td>${r.status === 'requested' ? `<button type="button" class="btn dark sm" data-ap="${r.id}">اعتماد</button> <button type="button" class="btn out sm" data-rj="${r.id}">رفض</button>` : ''}${r.status === 'approved' ? `<button type="button" class="btn dark sm" data-ex="${r.id}">تنفيذ</button>` : ''}${['requested', 'approved'].includes(r.status) ? ` <button type="button" class="btn out sm" data-cx="${r.id}">إلغاء</button>` : ''}</td></tr>`).join('')}</table></div></div>
<div class="panel"><h4>سياسة الإلغاء</h4><p class="hint">نسبة ما يُرد للعميل بحسب الأيام المتبقية قبل موعد الخدمة. تسري على الحجوزات الجديدة فقط؛ البند المحجوز يحتفظ بالسياسة التي حُجز بها. القيم الأولية تحتاج اعتماد الإدارة والمراجعة القانونية.</p>
<div class="grid4" data-tiers>${p.tiers.map(tierRow).join('')}</div><div class="row"><button type="button" class="btn out sm" data-addtier>إضافة شريحة</button></div>
<div class="grid4"><label class="f">تعويض إلغاء المورد (٪ من قيمة الخدمة)<input data-pen type="number" min="0" max="100" step="1" value="${p.vendorPenaltyPct}"></label></div>
<div class="row"><button type="button" class="btn dark" data-savepol>حفظ السياسة</button></div></div>`;
      kindChanged();
    }
    const kindChanged = () => { const k = q('[data-kind]').value, manual = ['goodwill', 'dispute'].includes(k); q('[data-manual]').hidden = !manual; q('[data-respbox]').hidden = !manual; };
    const body = () => ({ caseId, itemId: q('[data-item]').value || null, kind: q('[data-kind]').value, responsibility: q('[data-resp]').value, amount: q('[data-amount]').value, reason: q('[data-reason]').value });
    root.addEventListener('change', e => { if (e.target.matches('[data-kind]')) kindChanged(); });
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      const run = (fn, ok) => act(fn, ok).then(good => good && reload());
      if (b.dataset.find !== undefined) {
        const ref = q('[data-ref]').value.trim(); if (!ref) return;
        try {
          const l = await api('/api/admin/cases?status=all&q=' + encodeURIComponent(ref)), c = l[0];
          if (!c) { caseInfo = 'لا يوجد طلب بهذا الرقم'; items = []; caseId = null; }
          else { const d = await api('/api/admin/cases/' + c.id); items = d.items; caseId = c.id; caseInfo = `${c.ref} — ${c.customer || ''}`; }
        } catch (err) { caseInfo = err.message || 'تعذر البحث'; items = []; caseId = null; }
        draw(); q('[data-ref]').value = ref;
      } else if (b.dataset.calc !== undefined) {
        try {
          const o = body(), p = new URLSearchParams({ itemId: o.itemId || '', caseId: o.caseId || '', kind: o.kind, responsibility: o.responsibility, amount: o.amount }), r = await api('/api/admin/refunds/quote?' + p);
          q('[data-quote]').innerHTML = `<div class="panel"><b>للعميل: ${money(r.refund)} ر.س</b>${r.calc.refundPct != null ? ` · نسبة الاسترجاع ${r.calc.refundPct}٪${r.calc.noDate ? ' (لا يوجد موعد للخدمة)' : ` (متبقٍ ${r.calc.daysLeft} يوماً)`}` : ''}${r.calc.retainedTotal != null ? ` · محتجز ${money(r.calc.retainedTotal / 100)} ر.س` : ''}${r.adjustments.map(a => `<br><small>${a.amount > 0 ? 'للمورد' : 'على المورد'} ${money(Math.abs(a.amount))} ر.س — ${esc(a.note)}</small>`).join('')}${r.refund === 0 ? '<br><small>لا مبلغ تردّه المنصة (حصّل المورد المبلغ أو احتُجز كاملاً).</small>' : ''}</div>`;
        } catch (err) { q('[data-quote]').innerHTML = `<p class="hint">${esc(err.message || 'تعذر الاحتساب')}</p>`; }
      } else if (b.dataset.add !== undefined) { if (confirm('رفع طلب الاسترجاع للاعتماد؟')) await run(() => api('/api/admin/refunds', 'POST', body()), 'رُفع للاعتماد'); }
      else if (b.dataset.ap) { if (confirm('اعتماد هذا الاحتساب؟ ستُسجَّل تعديلات المورد المترتبة عليه.')) await run(() => api(`/api/admin/refunds/${b.dataset.ap}/approve`, 'POST', {}), 'تم الاعتماد'); }
      else if (b.dataset.ex) { const ref = prompt('مرجع التحويل أو الإيصال'); if (ref) await run(() => api(`/api/admin/refunds/${b.dataset.ex}/execute`, 'POST', { bankRef: ref }), 'سُجّل الاسترجاع'); }
      else if (b.dataset.rj) { const why = prompt('سبب الرفض'); if (why) await run(() => api(`/api/admin/refunds/${b.dataset.rj}/reject`, 'POST', { reason: why }), 'رُفض الطلب'); }
      else if (b.dataset.cx) { const why = prompt('سبب الإلغاء'); if (why) await run(() => api(`/api/admin/refunds/${b.dataset.cx}/cancel`, 'POST', { reason: why }), 'أُلغي الطلب'); }
      else if (b.dataset.addtier !== undefined) q('[data-tiers]').insertAdjacentHTML('beforeend', tierRow({ days: 0, pct: 0 }));
      else if (b.dataset.savepol !== undefined) {
        const tiers = [...root.querySelectorAll('[data-tier]')].map(r => ({ days: Number(r.querySelector('[data-days]').value), pct: Number(r.querySelector('[data-pct]').value) }));
        await run(() => api('/api/admin/fees/refund-policy', 'PUT', { tiers, vendorPenaltyPct: Number(q('[data-pen]').value) }), 'حُفظت السياسة');
      }
    });
    draw();
  };
})();
