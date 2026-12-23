// Admin tabs: «طلبات التغيير» (changes after confirmation), «الجودة والتقييم» (checklists, checks, vendor scorecard) and «الامتثال» (registers).
// Uses the helpers from admin.js (act, dt, esc, api) at call time.
(() => {
  const money = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const BADGE = { requested: 'warn', quoted: 'warn', applied: 'ok', declined: 'no', rejected: 'no', withdrawn: 'no' };
  const pane$ = pane => { const root = document.createElement('div'); pane.replaceChildren(root); return root; };

  // ------------------------------------------------------------------ change requests
  window.AdminChanges = async pane => {
    const root = pane$(pane); let data = await api('/api/admin/change-requests'), filter = 'open', items = [], caseId = null, info = '';
    const q = s => root.querySelector(s), reload = async () => { data = await api('/api/admin/change-requests?status=' + filter); draw(); };
    function draw() {
      root.innerHTML = `<div class="panel"><h3>طلبات تغيير الطلبات بعد التأكيد</h3>
<p class="hint">يردّ الفريق على الطلب (وبالسعر إن كانت خدمة مضافة)، ثم يوافق العميل، فيُنفَّذ التغيير. لا يُعدَّل سعر خدمة قائمة؛ الإضافة بند جديد. كل تغيير يُنتج نسخة جديدة من عقد الطلب.</p>
<div class="row"><select data-filter><option value="open"${filter === 'open' ? ' selected' : ''}>القائمة</option><option value=""${filter === '' ? ' selected' : ''}>الكل</option><option value="applied"${filter === 'applied' ? ' selected' : ''}>المنفَّذة</option></select></div></div>
<div class="panel"><table class="tbl"><tr><th>#</th><th>الطلب</th><th>النوع</th><th>التفاصيل</th><th>الحالة</th><th></th></tr>${data.requests.map(r => `<tr><td>${r.id}</td><td>${esc(r.ref)}<br><small>${esc(r.itemTitle || '')}</small></td><td>${esc(r.kindLabel)}</td><td>${esc(r.description)}${r.params.date ? `<br><small>الموعد: ${esc(r.params.date)}</small>` : ''}${r.quoteNote ? `<br><small>رد المنصة: ${esc(r.quoteNote)}${r.amount != null ? ' — ' + money(r.amount) + ' ر.س' : ''}</small>` : ''}${r.decisionNote ? `<br><small>${esc(r.decisionNote)}</small>` : ''}</td><td><span class="badge ${BADGE[r.status]}">${r.statusLabel}</span><br><small>${esc(r.side === 'customer' ? 'من العميل' : 'من الفريق')}</small></td><td>${r.status === 'requested' ? `<button type="button" class="btn dark sm" data-quote="${r.id}" data-kind="${r.kind}">رد المنصة</button> ` : ''}${r.status === 'quoted' ? `<button type="button" class="btn dark sm" data-decide="${r.id}">تسجيل موافقة العميل</button> ` : ''}${r.live ? `<button type="button" class="btn out sm" data-reject="${r.id}">رفض</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6">لا طلبات.</td></tr>'}</table></div>
<div class="panel"><h4>طلب نيابةً عن العميل</h4><div class="grid4"><label class="f">الرقم الداخلي للطلب<input data-case type="number" min="1"></label><div class="f"><span>&nbsp;</span><button type="button" class="btn out sm" data-find>بحث</button></div>
<label class="f">النوع<select data-kind>${Object.entries(data.kinds).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
<label class="f">الخدمة<select data-item><option value="">—</option>${items.map(i => `<option value="${i.id}">${esc(i.title)} (${esc(i.stageLabel || i.stage)})</option>`).join('')}</select></label>
<label class="f">الموعد الجديد / موعد الخدمة<input data-date type="date"></label><label class="f">اسم الخدمة المضافة<input data-title maxlength="160"></label>
<label class="f" style="grid-column:span 2">التفاصيل<input data-desc maxlength="1000"></label></div><p class="hint">${esc(info)}</p><div class="row"><button type="button" class="btn dark sm" data-add>رفع الطلب</button></div></div>`;
    }
    root.addEventListener('change', async e => { if (e.target.matches('[data-filter]')) { filter = e.target.value; await reload(); } });
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; const run = (fn, ok) => act(fn, ok).then(good => good && reload());
      if (b.dataset.find !== undefined) { const n = q('[data-case]').value; try { const d = await api('/api/admin/cases/' + n); items = d.items; caseId = d.id; info = d.ref + ' — ' + (d.customer || ''); } catch (x) { items = []; caseId = null; info = x.message; } draw(); q('[data-case]').value = n; }
      else if (b.dataset.add !== undefined) await run(() => api('/api/admin/change-requests', 'POST', { caseId, itemId: q('[data-item]').value || null, kind: q('[data-kind]').value, date: q('[data-date]').value, title: q('[data-title]').value, description: q('[data-desc]').value }), 'رُفع الطلب');
      else if (b.dataset.quote) { const note = prompt('رد المنصة (التوفر والتفاصيل)'); if (!note) return; const amount = b.dataset.kind === 'add_service' ? prompt('سعر الخدمة المضافة (ر.س)') : null; if (b.dataset.kind === 'add_service' && amount === null) return; await run(() => api(`/api/admin/change-requests/${b.dataset.quote}/quote`, 'POST', { note, amount }), 'سُجّل الرد'); }
      else if (b.dataset.decide) { const note = prompt('كيف وافق العميل؟ (اتصال، رسالة…)'); if (note) await run(() => api(`/api/admin/change-requests/${b.dataset.decide}/decide`, 'POST', { accept: true, note }), 'نُفِّذ التغيير'); }
      else if (b.dataset.reject) { const reason = prompt('سبب الرفض'); if (reason) await run(() => api(`/api/admin/change-requests/${b.dataset.reject}/reject`, 'POST', { reason }), 'رُفض الطلب'); }
    });
    draw();
  };

  // ------------------------------------------------------------------ quality and scorecard
  window.AdminQuality = async pane => {
    const root = pane$(pane); const today = new Date().toISOString().slice(0, 10); let from = today.slice(0, 8) + '01', to = today, tpl = await api('/api/admin/quality/templates'), card = null, form = null;
    const q = s => root.querySelector(s);
    const load = async () => { card = await api(`/api/admin/quality/scorecard?from=${from}&to=${to}`); draw(); };
    const bar = v => v == null ? '—' : `${v}٪`;
    function draw() {
      const w = card.weights;
      root.innerHTML = `<div class="panel"><h3>تقييم الموردين</h3><div class="row"><label class="f">من<input data-from type="date" value="${from}"></label><label class="f">إلى<input data-to type="date" value="${to}"></label><button type="button" class="btn dark sm" data-go>عرض</button></div>
<p class="hint">الدرجة من 100 تجمع: جودة الفحوص ${w.quality * 100}٪، وتقييم العملاء ${w.rating * 100}٪، وقلة النزاعات ${w.disputes * 100}٪، والالتزام (إلغاءات المورد وتأخر المهل) ${w.reliability * 100}٪. المكوّن الذي لا بيانات له يُستبعد. حد نجاح الفحص ${card.passMark}٪ وبلا نقطة حرجة فاشلة. هذه الأوزان قيم أولية للمراجعة.</p>
<table class="tbl"><tr><th>المورد</th><th>الدرجة</th><th>جودة الفحوص</th><th>تقييم العملاء</th><th>النزاعات</th><th>الالتزام</th><th>بنود</th></tr>${card.vendors.map(v => `<tr><td>${esc(v.provider)}</td><td><b>${v.score == null ? '—' : v.score}</b> <small>${esc(v.grade)}</small></td><td>${bar(v.components.quality)}<br><small>${v.facts.checks} فحص</small></td><td>${bar(v.components.rating)}<br><small>${v.facts.ratings} تقييم</small></td><td>${bar(v.components.disputes)}<br><small>${v.facts.disputes} نزاع</small></td><td>${bar(v.components.reliability)}<br><small>إلغاء ${v.facts.vendorCancellations} · تأخر ${v.facts.slaBreaches}</small></td><td>${v.assigned}</td></tr>`).join('') || '<tr><td colspan="7">لا موردين.</td></tr>'}</table></div>
<div class="panel"><h4>تسجيل فحص جودة</h4><div class="row"><label class="f">رقم البند<input data-item type="number" min="1"></label><button type="button" class="btn out sm" data-load>تحميل القائمة</button></div>
${form ? `<p><b>${esc(form.template.name)}</b> <small>${form.checks.length ? 'آخر فحص: ' + form.checks[0].score + '٪ — ' + (form.checks[0].passed ? 'اجتاز' : 'لم يجتز') : 'لا فحوص سابقة'}</small></p>
<table class="tbl">${form.template.items.map(p => `<tr><td>${esc(p.label)}${p.critical ? ' <span class="badge no">حرجة</span>' : ''}</td><td><label><input type="radio" name="q-${p.key}" value="1" data-pt="${p.key}" checked> مطابق</label> <label><input type="radio" name="q-${p.key}" value="0" data-pt="${p.key}"> غير مطابق</label></td><td><input data-note="${p.key}" maxlength="300" placeholder="ملاحظة"></td></tr>`).join('')}</table>
<div class="row"><button type="button" class="btn dark sm" data-save>حفظ الفحص</button></div>` : ''}</div>
<div class="panel"><h4>قوائم الجودة</h4><table class="tbl"><tr><th>الاسم</th><th>التصنيف</th><th>النقاط</th><th></th></tr>${tpl.templates.map(t => `<tr><td>${esc(t.name)}${t.active ? '' : ' <span class="badge no">متوقفة</span>'}</td><td>${esc(t.categoryLabel || 'عامة')}</td><td><small>${t.items.map(i => esc(i.label) + (i.critical ? ' (حرجة)' : '')).join('<br>')}</small></td><td><button type="button" class="btn out sm" data-active="${t.id}" data-to="${t.active ? 0 : 1}">${t.active ? 'إيقاف' : 'تفعيل'}</button></td></tr>`).join('') || '<tr><td colspan="4">لا قوائم.</td></tr>'}</table>
<h4>قائمة جديدة</h4><div class="grid4"><label class="f">الاسم<input data-tname maxlength="120"></label><label class="f">التصنيف<select data-tcat><option value="">عامة</option>${tpl.categories.map(c => `<option value="${esc(c.slug)}">${esc(c.label)}</option>`).join('')}</select></label>
<label class="f" style="grid-column:span 2">النقاط (سطر لكل نقطة، وضع «!» أول السطر للنقطة الحرجة)<textarea data-titems rows="5"></textarea></label></div><div class="row"><button type="button" class="btn dark sm" data-addtpl>إضافة القائمة</button> <small>القائمة لا تُعدَّل بعد إنشائها؛ أنشئ بديلاً وأوقف القديمة.</small></div></div>`;
    }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; const run = (fn, ok) => act(fn, ok).then(async good => { if (good) { tpl = await api('/api/admin/quality/templates'); await load(); } return good; });
      if (b.dataset.go !== undefined) { from = q('[data-from]').value || from; to = q('[data-to]').value || to; await load(); }
      else if (b.dataset.load !== undefined) { const n = q('[data-item]').value; try { form = await api('/api/admin/quality/items/' + n); form.itemId = n; if (!form.template) { form = null; alert('لا توجد قائمة جودة مناسبة'); } } catch (x) { form = null; alert(x.message); } draw(); q('[data-item]').value = n; }
      else if (b.dataset.save !== undefined) { const results = form.template.items.map(p => ({ key: p.key, ok: root.querySelector(`[data-pt="${p.key}"]:checked`).value === '1', note: root.querySelector(`[data-note="${p.key}"]`).value })); const itemId = form.itemId; if (await act(() => api('/api/admin/quality/checks', 'POST', { itemId, templateId: form.template.id, results }), 'سُجّل الفحص')) { form = null; await load(); } }
      else if (b.dataset.active) await run(() => api(`/api/admin/quality/templates/${b.dataset.active}/active`, 'POST', { active: b.dataset.to === '1' }), 'تم');
      else if (b.dataset.addtpl !== undefined) { const items = q('[data-titems]').value.split('\n').map(l => l.trim()).filter(Boolean).map(l => l.startsWith('!') ? { label: l.slice(1).trim(), critical: true } : { label: l, critical: false }); await run(() => api('/api/admin/quality/templates', 'POST', { name: q('[data-tname]').value, category: q('[data-tcat]').value || null, items }), 'أُضيفت القائمة'); }
    });
    await load();
  };

  // ------------------------------------------------------------------ compliance
  window.AdminCompliance = async pane => {
    const root = pane$(pane); let data = await api('/api/admin/compliance'), open = null;
    const q = s => root.querySelector(s), reload = async () => { data = await api('/api/admin/compliance'); draw(); if (open) hist(open); };
    const BD = { compliant: 'ok', partial: 'warn', gap: 'no', na: '' };
    function draw() {
      const s = data.summary;
      root.innerHTML = `<div class="panel"><h3>سجل الامتثال النظامي</h3>
<p class="hint">تقييم أولي كتبه النظام مما يفعله اليوم، وليس رأياً قانونياً: يؤكده المسؤول عن الامتثال أو يصحّحه، وكل مراجعة تُحفظ ولا تُعدَّل. لا يُسجَّل «ملتزم» دون دليل.</p>
<p>الإجمالي ${s.total} · ملتزم <b>${s.compliant}</b> · جزئي <b>${s.partial}</b> · فجوة <b>${s.gap}</b> · لا ينطبق ${s.na} · مراجعات مستحقة <b>${s.reviewOverdue}</b> <a class="btn out sm" href="/api/admin/compliance/export.csv">تصدير Excel</a></p></div>
<div class="panel"><div class="tblwrap"><table class="tbl"><tr><th>الرمز</th><th>المجال</th><th>المتطلب</th><th>الحالة</th><th>المسؤول</th><th>آخر مراجعة</th><th></th></tr>${data.items.map(i => `<tr><td>${esc(i.code)}</td><td>${esc(i.area)}</td><td>${esc(i.title)}<br><small>${esc(i.requirement)}</small>${i.evidence ? `<br><small>الدليل: ${esc(i.evidence)}</small>` : ''}</td><td><span class="badge ${BD[i.status]}">${i.statusLabel}</span>${i.overdue ? '<br><span class="badge no">مراجعة مستحقة</span>' : ''}</td><td>${esc(i.owner || '—')}</td><td><small>${i.lastReviewedAt ? dt(i.lastReviewedAt) + '<br>' + esc(i.lastReviewedBy) : 'لم تُراجع'}</small></td><td><button type="button" class="btn dark sm" data-rev="${i.id}">مراجعة</button> <button type="button" class="btn out sm" data-hist="${i.id}">السجل</button></td></tr>`).join('')}</table></div></div>
<div class="panel" data-hist-box hidden></div>
<div class="panel"><h4>سجل معالجة البيانات</h4><div class="tblwrap"><table class="tbl"><tr><th>الرمز</th><th>النشاط</th><th>البيانات</th><th>الغرض والأساس</th><th>المدة</th><th>الجهات المستلمة</th></tr>${data.processing.map(p => `<tr><td>${esc(p.code)}${p.active ? '' : '<br><span class="badge no">متوقف</span>'}</td><td>${esc(p.activity)}</td><td>${esc(p.dataCategories)}</td><td>${esc(p.purpose)}<br><small>${esc(p.legalBasis)}</small></td><td>${esc(p.retention)}${p.retentionOpen ? '<br><span class="badge warn">تحتاج تحديداً</span>' : ''}</td><td>${esc(p.recipients || '—')}</td></tr>`).join('')}</table></div>
<h4>إضافة أو تحديث نشاط (بالرمز نفسه)</h4><div class="grid4"><label class="f">الرمز<input data-pc maxlength="20" dir="ltr" placeholder="DP-8"></label><label class="f">النشاط<input data-pa></label><label class="f">فئات البيانات<input data-pd></label><label class="f">الغرض<input data-pp></label><label class="f">الأساس النظامي<input data-pl></label><label class="f">مدة الاحتفاظ<input data-pr></label><label class="f">الجهات المستلمة<input data-pe></label><label class="f">الضمانات<input data-ps></label></div><div class="row"><button type="button" class="btn dark sm" data-savedp>حفظ</button></div></div>
<div class="panel"><h4>إضافة متطلب</h4><div class="grid4"><label class="f">الرمز<input data-nc maxlength="20" dir="ltr"></label><label class="f">المجال<input data-na></label><label class="f">العنوان<input data-nt></label><label class="f" style="grid-column:span 2">المتطلب<input data-nr></label><label class="f">المسؤول<input data-no></label></div><div class="row"><button type="button" class="btn dark sm" data-additem>إضافة</button></div></div>`;
    }
    async function hist(id) { open = id; const r = await api(`/api/admin/compliance/items/${id}/history`), box = q('[data-hist-box]'); box.hidden = false; box.innerHTML = `<h4>سجل المراجعات</h4>${r.history.length ? `<table class="tbl"><tr><th>الحالة</th><th>الدليل</th><th>الملاحظة</th><th>بواسطة</th></tr>${r.history.map(x => `<tr><td>${esc(x.statusLabel)}</td><td>${esc(x.evidence || '')}</td><td>${esc(x.note || '')}</td><td><small>${esc(x.by)}<br>${dt(x.at)}</small></td></tr>`).join('')}</table>` : '<p class="hint">لا مراجعات بعد.</p>'}`; }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; const run = (fn, ok) => act(fn, ok).then(good => good && reload());
      if (b.dataset.hist) await hist(b.dataset.hist);
      else if (b.dataset.rev) { const status = prompt('الحالة: compliant (ملتزم) / partial (جزئي) / gap (فجوة) / na (لا ينطبق)'); if (!status) return; const evidence = status === 'compliant' ? prompt('الدليل (وثيقة أو إعداد أو رابط)') : prompt('الدليل (اختياري)') || ''; const note = prompt('ملاحظة المراجعة'); if (note) await run(() => api(`/api/admin/compliance/items/${b.dataset.rev}/review`, 'POST', { status: status.trim(), evidence, note }), 'سُجّلت المراجعة'); }
      else if (b.dataset.savedp !== undefined) await run(() => api('/api/admin/compliance/processing', 'POST', { code: q('[data-pc]').value, activity: q('[data-pa]').value, dataCategories: q('[data-pd]').value, purpose: q('[data-pp]').value, legalBasis: q('[data-pl]').value, retention: q('[data-pr]').value, recipients: q('[data-pe]').value, safeguards: q('[data-ps]').value }), 'حُفظ');
      else if (b.dataset.additem !== undefined) await run(() => api('/api/admin/compliance/items', 'POST', { code: q('[data-nc]').value, area: q('[data-na]').value, title: q('[data-nt]').value, requirement: q('[data-nr]').value, owner: q('[data-no]').value }), 'أُضيف المتطلب');
    });
    draw();
  };
})();
