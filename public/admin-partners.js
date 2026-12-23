// Admin tabs for the partner layer: «الرسائل والمخالفات», «البدلاء وخطط الطوارئ», «اعتماد الموردين», «الفوترة الإلكترونية».
// Uses the helpers from admin.js (act, dt, esc, api) at call time.
(() => {
  const pane$ = pane => { const root = document.createElement('div'); pane.replaceChildren(root); return root; };
  const money = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const SEV = { info: 'ملاحظة', warning: 'تحذير', major: 'جسيمة' }, SB = { open: 'warn', objected: 'warn', upheld: 'no', dismissed: 'ok' };

  // ------------------------------------------------------------------ messages and violations
  window.AdminPartners = async pane => {
    const root = pane$(pane); let msgs = (await api('/api/admin/messages?reviewed=0')).messages, vio = await api('/api/admin/violations'), thread = null;
    const q = s => root.querySelector(s), reload = async () => { [msgs, vio] = [(await api('/api/admin/messages?reviewed=0')).messages, await api('/api/admin/violations')]; draw(); };
    const flags = fl => fl.map(f => `<span class="badge ${f.severity === 'major' ? 'no' : 'warn'}">${esc(f.type)}</span>`).join(' ');
    function draw() {
      root.innerHTML = `<div class="panel"><h3>الرسائل المرصودة والمخالفات</h3>
<p class="hint">تُخفى وسائل التواصل (أرقام، بريد، روابط، حسابات بنكية) عن الطرف الآخر ويراها الموظف كما كُتبت. رسالة المورد التي تحمل وسيلة تواصل أو تطلب الدفع خارج المنصة تفتح مخالفة للبتّ فيها، ولا يُوقَف أحد تلقائياً. للمورد الاعتراض خلال ٣ أيام عمل من القرار.</p></div>
<div class="panel"><h4>رسائل مرصودة لم تُراجع (${msgs.length})</h4><table class="tbl"><tr><th>الطلب</th><th>الجهة</th><th>النص الأصلي</th><th>الرصد</th><th></th></tr>${msgs.map(m => `<tr><td>${esc(m.ref)}<br><small>${esc(m.item)}</small></td><td>${esc(m.side === 'vendor' ? 'المورد ' + (m.provider || '') : m.side === 'customer' ? 'العميل' : 'الفريق')}</td><td>${esc(m.original)}</td><td>${flags(m.flags)}</td><td><button type="button" class="btn out sm" data-thread="${m.itemId}">المحادثة</button> <button type="button" class="btn dark sm" data-seen="${m.id}">تمت المراجعة</button></td></tr>`).join('') || '<tr><td colspan="5">لا رسائل.</td></tr>'}</table></div>
${thread ? `<div class="panel"><h4>محادثة «${esc(thread.title)}»</h4>${thread.messages.map(m => `<p><b>${esc(m.side === 'vendor' ? 'المورد' : m.side === 'customer' ? 'العميل' : 'الفريق')}:</b> ${esc(m.original)}${m.masked ? ' <small>(أُخفيت وسيلة تواصل عن الطرف الآخر)</small>' : ''} <small>${dt(m.at)}</small></p>`).join('')}<div class="row"><input data-say maxlength="2000" style="flex:1"><button type="button" class="btn dark sm" data-send="${thread.itemId}">رسالة من الفريق</button></div></div>` : ''}
<div class="panel"><h4>مخالفات الموردين</h4><table class="tbl"><tr><th>المورد</th><th>المخالفة</th><th>الحالة</th><th>القرار</th><th></th></tr>${vio.violations.map(v => `<tr><td>${esc(v.provider)}<br><small>${esc(v.ref || '')}</small></td><td>${esc(v.kindLabel)} <span class="badge ${v.severity === 'major' ? 'no' : 'warn'}">${esc(SEV[v.severity])}</span><br><small>${esc(v.detail || '')}</small></td><td><span class="badge ${SB[v.status]}">${esc(v.statusLabel)}</span>${v.objection ? `<br><small>اعتراض المورد: ${esc(v.objection)}</small>` : ''}</td><td>${v.decidedBy ? `${esc(v.actionLabel || '')}<br><small>${esc(v.decisionNote || '')}</small>` : '—'}</td><td>${['open', 'objected'].includes(v.status) ? `<button type="button" class="btn dark sm" data-up="${v.id}">إثبات</button> <button type="button" class="btn out sm" data-dis="${v.id}">رفض</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5">لا مخالفات.</td></tr>'}</table></div>
<div class="panel"><h4>سجل الموردين (آخر ١٢ شهراً)</h4><table class="tbl"><tr><th>المورد</th><th>مخالفات مثبتة</th><th>قيد النظر</th><th></th></tr>${vio.standing.map(s => `<tr><td>${esc(s.provider)}</td><td>${s.upheld12m}</td><td>${s.pending}</td><td>${s.escalate ? '<span class="badge no">يُنظر في إيقافه</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="4">لا بيانات.</td></tr>'}</table></div>`;
    }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; const run = (fn, ok) => act(fn, ok).then(good => good && reload());
      if (b.dataset.thread) { try { thread = await api('/api/admin/messages/item/' + b.dataset.thread); thread.itemId = b.dataset.thread; } catch (x) { alert(x.message); } draw(); }
      else if (b.dataset.seen) await run(() => api(`/api/admin/messages/${b.dataset.seen}/review`, 'POST', {}), 'تمت المراجعة');
      else if (b.dataset.send) { const body = q('[data-say]').value; if (await act(() => api('/api/admin/messages/item/' + b.dataset.send, 'POST', { body }), 'أُرسلت')) { thread = await api('/api/admin/messages/item/' + b.dataset.send); thread.itemId = b.dataset.send; draw(); } }
      else if (b.dataset.up) { const act_ = prompt('الإجراء: warning (إنذار) / suspension_recommended (التوصية بالإيقاف) / none (بلا إجراء)'); if (!act_) return; const note = prompt('أساس القرار'); if (note) await run(() => api(`/api/admin/violations/${b.dataset.up}/decide`, 'POST', { outcome: 'upheld', action: act_.trim(), note }), 'أُثبتت المخالفة'); }
      else if (b.dataset.dis) { const note = prompt('سبب الرفض'); if (note) await run(() => api(`/api/admin/violations/${b.dataset.dis}/decide`, 'POST', { outcome: 'dismissed', note }), 'رُفضت المخالفة'); }
    });
    draw();
  };

  // ------------------------------------------------------------------ alternates and contingency plans
  window.AdminAlternates = async pane => {
    const root = pane$(pane); let plans = (await api('/api/admin/alternates/plans')).plans, sug = null, itemId = '';
    const q = s => root.querySelector(s), reload = async () => { plans = (await api('/api/admin/alternates/plans')).plans; draw(); };
    function draw() {
      root.innerHTML = `<div class="panel"><h3>الموردون البدلاء وخطط الطوارئ</h3>
<p class="hint">تُقترح أولاً البدائل المسجَّلة في خطة المورد بترتيبها، ثم موردون آخرون يقدّمون الخدمة نفسها (معتمدون ونشطون وغير محجوبين في موعد الخدمة) مرتّبين بتقييمهم وقرب السعر. الإسناد يُعيد احتساب العمولة للمورد الجديد، ولا يتغير سعر العميل (الفرق طلب تغيير). عند اعتذار المورد أو إلغائه تُفتح مهمة واحدة للفريق بأفضل المرشحين.</p>
<div class="row"><label class="f">رقم البند<input data-item type="number" min="1" value="${esc(itemId)}"></label><button type="button" class="btn dark sm" data-suggest>اقتراح بدائل</button></div>
${sug ? `<table class="tbl"><tr><th>المورد</th><th>العرض</th><th>السعر</th><th>الفرق عن سعر البند</th><th>التقييم</th><th></th></tr>${sug.map(s => `<tr><td>${esc(s.provider)}${s.planned ? ` <span class="badge ok">خطة (${s.rank})</span>` : ''}</td><td>${esc(s.offerTitle)}</td><td>${s.price == null ? '—' : money(s.price)}</td><td>${s.priceDiff == null ? '—' : money(s.priceDiff)}</td><td>${s.score == null ? '—' : s.score} <small>${esc(s.grade || '')}</small></td><td><button type="button" class="btn dark sm" data-assign="${s.providerId}" data-offer="${s.offerId}">إسناد</button></td></tr>`).join('') || '<tr><td colspan="6">لا مرشحين مناسبين.</td></tr>'}</table>` : ''}</div>
<div class="panel"><h4>خطط الطوارئ</h4><table class="tbl"><tr><th>المورد</th><th>بديله</th><th>الخدمة</th><th>الترتيب</th><th></th></tr>${plans.map(p => `<tr><td>${esc(p.provider)}</td><td>${esc(p.backup)}${p.note ? `<br><small>${esc(p.note)}</small>` : ''}</td><td>${esc(p.service || 'أي خدمة')}</td><td>${p.rank}</td><td>${p.active ? `<button type="button" class="btn out sm" data-stop="${p.id}">إيقاف</button>` : '<span class="badge no">متوقفة</span>'}</td></tr>`).join('') || '<tr><td colspan="5">لا خطط.</td></tr>'}</table>
<h4>خطة جديدة</h4><div class="grid4"><label class="f">رقم جهة المورد<input data-pp type="number" min="1"></label><label class="f">رقم جهة البديل<input data-pb type="number" min="1"></label><label class="f">رقم الخدمة (اختياري)<input data-ps type="number" min="1"></label><label class="f">الترتيب (1-9)<input data-pr type="number" min="1" max="9" value="1"></label><label class="f" style="grid-column:span 2">ملاحظة<input data-pn maxlength="300"></label></div><div class="row"><button type="button" class="btn dark sm" data-addplan>إضافة</button></div></div>`;
    }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; const run = (fn, ok) => act(fn, ok).then(good => good && reload());
      if (b.dataset.suggest !== undefined) { itemId = q('[data-item]').value; try { sug = (await api('/api/admin/alternates/suggest?itemId=' + encodeURIComponent(itemId))).suggestions; } catch (x) { sug = null; alert(x.message); } draw(); }
      else if (b.dataset.assign) { if (confirm('إسناد البند لهذا المورد؟ ستُعاد احتساب العمولة عليه.')) { if (await act(() => api('/api/admin/alternates/assign', 'POST', { itemId, providerId: b.dataset.assign, offerId: b.dataset.offer }), 'أُسند البند')) { sug = null; draw(); } } }
      else if (b.dataset.stop) await run(() => api(`/api/admin/alternates/plans/${b.dataset.stop}/stop`, 'POST', {}), 'أُوقفت الخطة');
      else if (b.dataset.addplan !== undefined) await run(() => api('/api/admin/alternates/plans', 'POST', { providerId: q('[data-pp]').value, backupProviderId: q('[data-pb]').value, serviceId: q('[data-ps]').value || null, rank: q('[data-pr]').value, note: q('[data-pn]').value }), 'أُضيفت الخطة');
    });
    draw();
  };

  // ------------------------------------------------------------------ staged vendor approval
  window.AdminVendorReviews = async pane => {
    const root = pane$(pane); let data = await api('/api/admin/vendor-reviews');
    const reload = async () => { data = await api('/api/admin/vendor-reviews'); draw(); };
    const DB = { approved: 'ok', rejected: 'no', changes: 'warn' };
    function draw() {
      root.innerHTML = `<div class="panel"><h3>اعتماد الموردين على مراحل</h3>
<p class="hint">مراجعة الوثائق ثم المراجعة القانونية ثم الفنية، كلٌّ بصلاحيتها وبملاحظة، ولا يعتمد الشخص نفسه مرحلتين لمورد واحد. ${data.config.enforce ? '<b>الإلزام مفعّل:</b> لا يُعتمد مورد قبل اكتمال المراحل.' : 'الإلزام غير مفعّل: يمكن الاعتماد بخطوة واحدة كما كان.'} <button type="button" class="btn ${data.config.enforce ? 'out' : 'dark'} sm" data-enforce="${data.config.enforce ? 0 : 1}">${data.config.enforce ? 'إيقاف الإلزام' : 'تفعيل الإلزام'}</button></p></div>
<div class="panel"><table class="tbl"><tr><th>المورد</th><th>الحالة</th>${['documents', 'legal', 'technical'].map(s => `<th>${esc(data.labels[s])}</th>`).join('')}</tr>${data.vendors.map(v => `<tr><td>${esc(v.name)}<br><small>${esc(v.category || '')} ${esc(v.city || '')}</small></td><td>${esc(v.status)}</td>${v.stages.map(s => `<td><span class="badge ${DB[s.decision] || ''}">${esc(s.decisionLabel)}</span>${s.note ? `<br><small>${esc(s.note)}</small>` : ''}<br><button type="button" class="btn out sm" data-rv="${v.id}|${s.stage}">قرار</button></td>`).join('')}</tr>`).join('') || '<tr><td colspan="5">لا طلبات قيد المراجعة.</td></tr>'}</table></div>`;
    }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; const run = (fn, ok) => act(fn, ok).then(good => good && reload());
      if (b.dataset.enforce !== undefined) await run(() => api('/api/admin/vendor-reviews/config', 'PUT', { enforce: b.dataset.enforce === '1' }), 'تم الحفظ');
      else if (b.dataset.rv) { const [id, stage] = b.dataset.rv.split('|'); const decision = prompt('القرار: approved (اعتماد) / rejected (رفض) / changes (يحتاج تعديلاً)'); if (!decision) return; const note = prompt('ملاحظة المراجعة'); if (note) await run(() => api(`/api/admin/vendor-reviews/${id}/${stage}`, 'POST', { decision: decision.trim(), note }), 'سُجّل القرار'); }
    });
    draw();
  };

  // ------------------------------------------------------------------ e-invoicing
  window.AdminEinvoice = async pane => {
    const root = pane$(pane); let data = await api('/api/admin/einvoice/status');
    const reload = async () => { data = await api('/api/admin/einvoice/status'); draw(); };
    const SB2 = { pending: 'warn', blocked: 'warn', reported: 'ok', cleared: 'ok', rejected: 'no', failed: 'no' }, SL = { pending: 'بانتظار الإرسال', blocked: 'موقوفة', reported: 'أُبلغ', cleared: 'اعتُمدت', rejected: 'رفضتها الهيئة', failed: 'فشل وستُعاد' };
    function draw() {
      const c = data.config;
      root.innerHTML = `<div class="panel"><h3>الفوترة الإلكترونية (جاهزية الربط)</h3>
<p class="hint">لكل فاتورة تصدر بعد التفعيل: رقم تسلسلي بلا فجوات، وبصمة الفاتورة السابقة، ومستند UBL، وبيانات رمز الاستجابة السريعة. الإرسال إلى الهيئة يحتاج توقيع الفاتورة بشهادة المنشأة، وهي خطوة لم تُربط بعد: <b>لا يُرسل شيء قبل ربط التوقيع</b>، ولم تُختبر البنية في بيئة الهيئة التجريبية، فليس هذا ادعاء اعتماد.</p>
${data.reasons.length ? `<ul>${data.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : '<p><b>جاهز للإرسال.</b></p>'}
<p>آخر رقم تسلسلي: <b>${data.lastIcv}</b> · ${Object.entries(data.counts).map(([k, n]) => `${SL[k] || k}: ${n}`).join(' · ') || 'لا فواتير بعد'}</p></div>
<div class="panel"><h4>الإعداد</h4><div class="grid4"><label class="f"><span><input type="checkbox" data-on ${c.enabled ? 'checked' : ''}> مفعّلة</span></label><label class="f">الوضع<select data-mode>${[['simulation', 'محاكاة (لا إرسال)'], ['sandbox', 'تجريبي'], ['production', 'إنتاج']].map(([k, v]) => `<option value="${k}"${c.mode === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
<label class="f" style="grid-column:span 2">رابط الخدمة<input data-url dir="ltr" value="${esc(c.baseUrl)}"></label><label class="f">CSID<input data-csid dir="ltr" value="${esc(c.csid)}"></label><label class="f">السر ${c.hasSecret ? '(محفوظ، اتركه فارغاً للإبقاء)' : ''}<input data-secret type="password" autocomplete="new-password" dir="ltr"></label></div>
<div class="row"><button type="button" class="btn dark sm" data-save>حفظ</button> <button type="button" class="btn out sm" data-run>تجهيز وإرسال الآن</button></div></div>
<div class="panel"><h4>الفواتير الإلكترونية</h4><table class="tbl"><tr><th>#</th><th>الفاتورة</th><th>النوع</th><th>الحالة</th><th>المحاولات</th><th></th></tr>${data.submissions.map(s => `<tr><td>${s.icv}</td><td>${esc(s.number)}</td><td>${s.mode === 'clearance' ? 'اعتماد (أعمال)' : 'إبلاغ (مبسطة)'}</td><td><span class="badge ${SB2[s.status]}">${SL[s.status]}</span>${s.error ? `<br><small>${esc(s.error)}</small>` : ''}</td><td>${s.attempts}</td><td><a class="btn out sm" href="/api/admin/einvoice/${s.invoiceId || ''}/xml" data-xml="${esc(s.number)}">XML</a></td></tr>`).join('') || '<tr><td colspan="6">لا فواتير إلكترونية بعد.</td></tr>'}</table></div>`;
    }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; const run = (fn, ok) => act(fn, ok).then(good => good && reload());
      if (b.dataset.save !== undefined) await run(() => api('/api/admin/einvoice/config', 'PUT', { enabled: root.querySelector('[data-on]').checked, mode: root.querySelector('[data-mode]').value, baseUrl: root.querySelector('[data-url]').value, csid: root.querySelector('[data-csid]').value, secret: root.querySelector('[data-secret]').value || undefined }), 'حُفظ الإعداد');
      else if (b.dataset.run !== undefined) await run(() => api('/api/admin/einvoice/run', 'POST', {}), 'تم');
    });
    draw();
  };
})();
