// Admin tab «إصدارات الشروط»: draft -> review (by someone else) -> approved with an effective date -> in force.
// Uses the helpers from admin.js (act, dt, esc, api) at call time.
(() => {
  const NAMES = { terms: 'الشروط والأحكام', privacy: 'سياسة الخصوصية', refund: 'سياسة الاسترجاع', 'vendor-terms': 'شروط الموردين' };
  const BADGE = { draft: 'warn', in_review: 'warn', approved: 'ok', rejected: 'no', published: 'ok', withdrawn: 'no' };
  window.AdminLegalFlow = async pane => {
    const root = document.createElement('div'); pane.replaceChildren(root);
    let data = await api('/api/admin/legal-drafts'), open = null, editing = null;
    const q = s => root.querySelector(s), reload = async () => { data = await api('/api/admin/legal-drafts'); draw(); if (open) show(open); };
    function draw() {
      root.innerHTML = `<div class="panel"><h3>إصدارات الشروط والسياسات</h3>
<p class="hint">يكتب أحدهم مسودة على النص النافذ ويرسلها بملخص التغيير، فيراجعها شخص آخر ويعتمدها بتاريخ نفاذ أو يرفضها بسبب، وفي ذلك التاريخ تصير هي النص المعمول به (وتتغير نسخة الشروط التي يقبلها المستخدمون). ${data.config.enforce ? '<b>التعديل المباشر معطّل الآن.</b>' : 'التعديل المباشر من «الإعدادات» ما زال متاحاً.'}
<button type="button" class="btn ${data.config.enforce ? 'out' : 'dark'} sm" data-enforce="${data.config.enforce ? 0 : 1}">${data.config.enforce ? 'السماح بالتعديل المباشر' : 'إلزام مسار المراجعة'}</button></p></div>
<div class="panel"><div class="row"><label class="f">وثيقة جديدة<select data-slug>${Object.entries(NAMES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label><button type="button" class="btn dark sm" data-new>إنشاء مسودة من النص النافذ</button></div></div>
<div class="panel"><table class="tbl"><tr><th>#</th><th>الوثيقة</th><th>الحالة</th><th>كتبها</th><th>النفاذ</th><th></th></tr>${data.drafts.map(d => `<tr><td>${d.id}</td><td>${esc(NAMES[d.slug] || d.slug)}${d.stale ? ' <span class="badge no">قديمة</span>' : ''}<br><small>${esc(d.changeNote || '')}</small></td><td><span class="badge ${BADGE[d.status]}">${esc(d.statusLabel)}</span>${d.reviewNote ? `<br><small>${esc(d.reviewNote)}</small>` : ''}</td><td><small>${esc(d.createdBy)}${d.reviewedBy ? '<br>راجعها: ' + esc(d.reviewedBy) : ''}</small></td><td>${esc(d.effectiveOn || '—')}</td><td><button type="button" class="btn out sm" data-view="${d.id}">فتح</button></td></tr>`).join('') || '<tr><td colspan="6">لا مسودات.</td></tr>'}</table></div>
<div class="panel" data-detail hidden></div>`;
    }
    async function show(id) {
      open = id; const d = await api('/api/admin/legal-drafts/' + id), box = q('[data-detail]'); box.hidden = false; const editable = ['draft', 'rejected'].includes(d.status);
      box.innerHTML = `<h4>مسودة #${d.id} — ${esc(NAMES[d.slug] || d.slug)} <span class="badge ${BADGE[d.status]}">${esc(d.statusLabel)}</span></h4>
${d.stale ? '<p><b>تغيّر النص النافذ بعد كتابة هذه المسودة؛ لا يمكن نشرها. اسحبها واكتب مسودة جديدة.</b></p>' : ''}${d.placeholders ? `<p class="hint">في النص ${d.placeholders} موضع «(يُحدَّد لاحقاً)».</p>` : ''}
<p><b>الفرق عن النص النافذ:</b> أُضيف ${d.added.length} سطراً، وحُذف ${d.removed.length}.</p>
${d.added.length ? `<details open><summary>المضاف</summary><ul>${d.added.map(x => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}${d.removed.length ? `<details><summary>المحذوف</summary><ul>${d.removed.map(x => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
${editable ? `<label class="f">ملخص التغيير<input data-note maxlength="500" value="${esc(d.changeNote || '')}"></label><label class="f">النص<textarea data-body rows="14" style="width:100%">${esc(d.body)}</textarea></label><div class="row"><button type="button" class="btn out sm" data-save>حفظ المسودة</button> <button type="button" class="btn dark sm" data-submit>إرسال للمراجعة</button></div>` : `<details><summary>النص كاملاً</summary><pre style="white-space:pre-wrap">${esc(d.body)}</pre></details>`}
${d.status === 'in_review' ? '<div class="row"><button type="button" class="btn dark sm" data-approve>اعتماد بتاريخ نفاذ</button> <button type="button" class="btn out sm" data-reject>رفض</button></div><p class="hint">لا يراجع المسودة من كتبها أو أرسلها.</p>' : ''}
${d.status === 'approved' ? `<p>تنفذ في <b>${esc(d.effectiveOn)}</b> تلقائياً. <button type="button" class="btn dark sm" data-publish>نشر الآن (إن حلّ التاريخ)</button></p>` : ''}
${['draft', 'in_review', 'approved'].includes(d.status) ? '<div class="row"><button type="button" class="btn out sm" data-withdraw>سحب المسودة</button></div>' : ''}`;
      box.onclick = async e => {
        const b = e.target.closest('button'); if (!b) return; const run = (fn, ok) => act(fn, ok).then(good => good && reload()), bx = s => box.querySelector(s), base = `/api/admin/legal-drafts/${id}`;
        if (b.dataset.save !== undefined) await run(() => api(base, 'PUT', { body: bx('[data-body]').value, note: bx('[data-note]').value }), 'حُفظت المسودة');
        else if (b.dataset.submit !== undefined) { if (!(await act(() => api(base, 'PUT', { body: bx('[data-body]').value, note: bx('[data-note]').value }), 'حُفظت المسودة'))) return; let r; try { r = await api(base + '/submit', 'POST', {}); } catch (x) { if (/موضع/.test(x.message) && confirm(x.message)) r = await act(() => api(base + '/submit', 'POST', { acknowledge: true }), 'أُرسلت للمراجعة'); else if (!/موضع/.test(x.message)) alert(x.message); } await reload(); }
        else if (b.dataset.approve !== undefined) { const date = prompt('تاريخ النفاذ (YYYY-MM-DD)'); if (!date) return; const note = prompt('ملاحظة (اختياري)') || ''; await run(() => api(base + '/review', 'POST', { decision: 'approve', effectiveOn: date, note }), 'اعتُمدت المسودة'); }
        else if (b.dataset.reject !== undefined) { const note = prompt('سبب الرفض'); if (note) await run(() => api(base + '/review', 'POST', { decision: 'reject', note }), 'رُفضت المسودة'); }
        else if (b.dataset.publish !== undefined) await run(() => api(base + '/publish', 'POST', {}), 'نُشرت');
        else if (b.dataset.withdraw !== undefined) { if (confirm('سحب المسودة؟')) { open = null; await run(() => api(base + '/withdraw', 'POST', {}), 'سُحبت'); } }
      };
    }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; const run = (fn, ok) => act(fn, ok).then(good => good && reload());
      if (b.dataset.enforce !== undefined) await run(() => api('/api/admin/legal-drafts/config', 'PUT', { enforce: b.dataset.enforce === '1' }), 'تم الحفظ');
      else if (b.dataset.new !== undefined) { const note = prompt('ملخص التغيير الذي ستكتبه'); if (note) { try { const r = await api('/api/admin/legal-drafts', 'POST', { slug: q('[data-slug]').value, note }); open = r.id; await reload(); } catch (x) { alert(x.message); } } }
      else if (b.dataset.view) await show(b.dataset.view);
    });
    draw();
  };
})();
