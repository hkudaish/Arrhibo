// Admin tab «الإعدادات» (system administrator): the terms and policies shown to customers and vendors.
// Uses the helpers from admin.js (act, dt, esc, api) at call time.
(() => {
  window.AdminSettings = async pane => {
    const root = document.createElement('div'); pane.replaceChildren(root);
    let docs = (await api('/api/admin/legal')).docs, slug = docs[0].slug;
    const doc = () => docs.find(d => d.slug === slug);
    function draw() {
      const d = doc();
      root.innerHTML = `<div class="panel"><h3>الشروط والسياسات</h3><p class="hint">ما تحفظه هنا يظهر فوراً للعملاء والموردين. تبقى النسخ السابقة محفوظة. السطر الذي يبدأ بـ ## عنوان بند، والسطر الذي يبدأ بـ - نقطة في قائمة، وغير ذلك فقرة. النص المعدّل لا يُترجم تلقائياً إلى الإنجليزية.</p>
<label class="f">المستند<select data-doc>${docs.map(x => `<option value="${x.slug}" ${x.slug === slug ? 'selected' : ''}>${esc(x.title)}</option>`).join('')}</select></label>
<p><a class="btn out sm" href="/${d.slug}" target="_blank" rel="noopener">عرض الصفحة المنشورة</a> <span class="badge">${d.edited ? 'نص معدّل' : 'النص الأصلي'}</span> <span class="badge warn" data-todo></span></p>
<label class="f">النص<textarea data-body rows="22" maxlength="60000"></textarea></label>
<div class="row"><button type="button" class="btn dark" data-save>حفظ ونشر</button>${d.edited ? '<button type="button" class="btn out" data-reset>استعادة النص الأصلي</button>' : ''}</div>
${d.revisions.length ? `<h4>النسخ المحفوظة</h4><table class="tbl"><tr><th>التاريخ</th><th>بواسطة</th><th></th></tr>${d.revisions.map(r => `<tr><td>${dt(r.at)}</td><td data-notr>${esc(r.by || '')}</td><td><button type="button" class="btn out sm" data-rev="${r.id}">عرضها في المحرر</button></td></tr>`).join('')}</table>` : ''}</div>`;
      fill(d.body);
    }
    const box = () => root.querySelector('[data-body]');
    const todo = () => { const n = box().value.split('يُحدَّد').length - 1, el = root.querySelector('[data-todo]'); el.hidden = !n; el.textContent = `مواضع لم تُحدَّد بعد: ${n}`; };
    const fill = text => { box().value = text; todo(); };
    const dirty = () => box().value.trim() !== doc().body.trim();
    const save = async body => {
      const d = doc(), r = await act(() => api('/api/admin/legal/' + d.slug, 'PUT', { body, rev: d.rev }), 'تم الحفظ والنشر');
      if (r) { docs = docs.map(x => x.slug === r.slug ? r : x); draw(); }
    };
    root.addEventListener('input', e => { if (e.target.matches('[data-body]')) todo(); });
    root.addEventListener('change', e => {
      if (!e.target.matches('[data-doc]')) return;
      if (dirty() && !confirm('لديك تعديلات لم تُحفظ. هل تريد تركها؟')) { e.target.value = slug; return; }
      slug = e.target.value; draw();
    });
    root.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.save !== undefined && confirm('نشر هذا النص للعملاء والموردين؟')) save(box().value);
      if (b.dataset.reset !== undefined && confirm('استعادة النص الأصلي ونشره؟')) save(null);
      if (b.dataset.rev) { const r = doc().revisions.find(x => x.id === +b.dataset.rev); fill(r.body || doc().initial); box().focus(); }
    });
    draw();
  };
})();
