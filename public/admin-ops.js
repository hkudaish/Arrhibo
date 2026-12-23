// Admin tab «العمليات والمتابعة»: every order and request on one board - stage, owner, SLA, next action, money, tasks and the full timeline.
// Uses the helpers from admin.js (act, toast, dt, $$, fld, esc, api, fmt) at call time.
window.adminOps = async () => {
  const KIND = { invitation: 'دعوات', service: 'خدمات', package: 'باقة خدمات', inquiry: 'استفسار' }, SRC = { website: 'الموقع', whatsapp: 'واتساب', portal: 'بوابة العميل', admin: 'الإدارة' };
  const BY = { team: 'فريق العمليات', customer: 'العميل', supplier: 'المورّد', system: 'النظام' };
  const LOGK = { stage: '⇄', item: '▣', note: '✎', message: '✉', attachment: '📎', payment: '﷼', notify: '🔔', escalate: '⚠', task: '☑', system: '•' };
  const NEED_REASON = ['CANCELLED', 'DISPUTED', 'REQUIREMENTS', 'SUPPLIER_UNAVAILABLE', 'REVISION'], ST_COLOR = s => ({ CLOSED: 'yes', REFUNDED: 'yes', ACCEPTED: 'yes', CANCELLED: 'no', PAYMENT_FAILED: 'no', DISPUTED: 'no', SUPPLIER_UNAVAILABLE: 'no', QUOTED: 'warn', PAYMENT_PENDING: 'warn', SATISFACTION: 'warn', IN_REVIEW: 'warn' }[s] || '');
  const prog = p => `<div class="prog" title="${p}%"><i style="width:${p}%"></i></div>`;
  const left = d => { if (!d) return ''; const m = Math.round((new Date(d) - Date.now()) / 60000), a = Math.abs(m), t = a >= 1440 ? Math.round(a / 1440) + ' يوم' : a >= 60 ? Math.round(a / 60) + ' ساعة' : a + ' د'; return m < 0 ? `<span class="badge no">متأخر ${t}</span>` : `<small>بعد ${t}</small>`; };
  const [st, provs] = await Promise.all([api('/api/admin/cases/stats'), api('/api/admin/providers').catch(() => [])]);
  const can = st.can, coords = can.assign ? await api('/api/admin/coordinators').catch(() => []) : [], meId = (await api('/api/auth/me')).admin.id;
  const coordOptions = cur => coords.map(c => `<option value="${c.id}" ${c.id === cur ? 'selected' : ''}>${esc(c.name)} (${c.open_cases})</option>`).join('');
  const tile = (n, l, cls = '') => `<div class="stat ${cls}"><b>${n}</b>${l}</div>`;
  let f = { status: 'open', stage: '', kind: '', q: '', overdue: '', escalated: '', coordinator: '' }, cur = 0;

  $('#pane').innerHTML = `<div class="stats big">${tile(st.open, 'طلبات مفتوحة')}${tile(st.overdue, 'متأخرة عن المهلة', st.overdue ? 'bad' : '')}${tile(st.escalated, 'مُصعَّدة', st.escalated ? 'bad' : '')}${tile(st.awaitingPayment, 'بانتظار الدفع')}${tile(st.pendingTransfers, 'حوالات للمطابقة', st.pendingTransfers ? 'warn' : '')}${tile(st.refundsDue, 'مبالغ للاسترجاع', st.refundsDue ? 'warn' : '')}${tile(st.openTasks + ' / ' + st.overdueTasks, 'مهام مفتوحة / متأخرة')}${tile(st.completed30, 'اكتملت (30 يوماً)')}${tile(st.avgCycleHours + ' س', 'متوسط مدة الإنجاز')}${tile(st.avgRating || '—', 'متوسط التقييم')}</div>
    <div class="bar"><input id="oq" placeholder="بحث: رقم الطلب، اسم العميل، الجوال"><select id="os"><option value="open">المفتوحة</option><option value="completed">المكتملة</option><option value="cancelled">الملغاة</option><option value="all">الكل</option></select>
      <select id="ost"><option value="">كل المراحل</option>${Object.entries(st.labels).map(([k, l]) => `<option value="${k}">${l}${st.byStage[k] ? ' (' + st.byStage[k] + ')' : ''}</option>`).join('')}</select>
      <select id="ok"><option value="">كل الأنواع</option>${Object.entries(KIND).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
      <label class="sw"><input type="checkbox" id="oo"><span class="knob"></span><span>المتأخرة فقط</span></label><label class="sw"><input type="checkbox" id="oe"><span class="knob"></span><span>المُصعَّدة</span></label>
      <button class="btn out sm" id="onew" ${can.create ? '' : 'hidden'}>+ طلب جديد (واتساب / هاتف)</button> <button class="btn out sm" id="orules" ${can.configure ? '' : 'hidden'}>قواعد الإشعارات</button></div>
    ${can.assign ? `<div class="bar"><select id="ocf"><option value="">كل المنسقين</option><option value="none">بلا منسق</option>${coordOptions()}</select><select id="obulk"><option value="">إسناد المحدد إلى منسق…</option>${coordOptions()}</select><button class="btn out sm" id="obgo">إسناد</button>${coords.length ? '' : '<small>أضف منسقاً من «المستخدمون والأدوار» لإسناد المناسبات.</small>'}</div>` : ''}
    ${can.all ? '' : '<p class="hint">تظهر لك المناسبات والمهام المسندة إليك فقط.</p>'}
    <div id="olist"></div><div id="odetail"></div>`;

  const load = async () => {
    const rows = await api('/api/admin/cases?' + new URLSearchParams(f));
    $('#olist').innerHTML = `<table><tr><th>الطلب</th><th>العميل</th><th>المرحلة</th><th>التقدم</th><th>الإجراء التالي</th><th>المهلة</th><th>المالية</th><th>المسؤول</th><th>المنسق</th></tr>${rows.map(c => `<tr class="${c.overdue ? 'late' : ''}" data-c="${c.id}" style="cursor:pointer">
      <td>${can.assign ? `<input type="checkbox" data-pick="${c.id}" aria-label="تحديد"> ` : ''}<b>${esc(c.ref)}</b><br><small>${KIND[c.kind] || c.kind} · ${SRC[c.source] || c.source}</small></td><td>${esc(c.customer || '—')}<br><small dir="ltr">${esc(c.phone || '')}</small></td>
      <td><span class="badge ${ST_COLOR(c.stage)}">${esc(c.stageLabel)}</span>${c.onHold ? ' <span class="badge warn">موقوف</span>' : ''}${c.escalation >= 2 ? ' <span class="badge no">تصعيد ' + c.escalation + '</span>' : ''}</td><td style="min-width:90px">${prog(c.progress)}<small>${c.progress}%</small></td>
      <td><small>${esc(c.nextAction || '—')}</small>${c.nextBy ? `<br><small class="mut">${BY[c.nextBy] || ''}</small>` : ''}</td><td>${left(c.slaDue)}</td><td><small>${fmt(c.paid)} / ${fmt(c.total)}</small></td><td><small>${esc(c.owner || '—')}</small></td><td><small data-notr>${esc(c.coordinator || '—')}</small></td></tr>`).join('') || '<tr><td colspan="9">لا توجد طلبات مطابقة.</td></tr>'}</table>`;
  };
  const sync = () => { f = { status: $('#os').value, stage: $('#ost').value, kind: $('#ok').value, q: $('#oq').value, overdue: $('#oo').checked ? '1' : '', escalated: $('#oe').checked ? '1' : '', coordinator: $('#ocf') ? $('#ocf').value : '' }; load(); };
  let tm; $('#oq').oninput = () => { clearTimeout(tm); tm = setTimeout(sync, 300); }; ['os', 'ost', 'ok', 'oo', 'oe'].forEach(i => $('#' + i).onchange = sync);
  $('#olist').onclick = e => { if (e.target.closest('[data-pick]')) return; const r = e.target.closest('[data-c]'); if (r) detail(+r.dataset.c); };
  if (can.assign) {
    $('#ocf').onchange = sync;
    $('#obgo').onclick = async () => {
      const ids = $$('[data-pick]:checked').map(i => +i.dataset.pick), to = $('#obulk').value;
      if (!to || !ids.length) return toast('حدّد المناسبات واختر المنسق', true);
      if (await act(() => api(`/api/admin/coordinators/${to}/cases`, 'POST', { caseIds: ids }), 'تم الإسناد')) load();
    };
  }
  $('#onew').onclick = async () => {
    const name = prompt('اسم العميل'); if (!name) return; const phone = prompt('جوال العميل (05xxxxxxxx)'); if (!phone) return; const note = prompt('ملخص الطلب / ما طلبه العميل (اختياري)') || '';
    const r = await act(() => api('/api/admin/cases', 'POST', { name, phone, note, source: 'whatsapp', kind: 'inquiry' }), 'أُنشئ الطلب'); if (r) { await load(); detail(r.id); }
  };
  $('#orules').onclick = async () => {
    const d = await api('/api/admin/cases/rules'), ch = [['inapp', 'داخل المنصة'], ['whatsapp', 'واتساب'], ['sms', 'SMS'], ['email', 'بريد']], aud = { customer: 'العميل', admin: 'الإدارة', supplier: 'المورّد' };
    $('#odetail').innerHTML = `<div class="panel"><h3>قواعد الإشعارات (من يُبلَّغ وبأي قناة)</h3><p><small>واتساب يتطلب قالباً معتمداً من Meta (اسمه في إعدادات واتساب: «قالب تحديثات الطلبات»). القنوات غير المفعّلة تُسجَّل «متخطّاة» بسببها.</small></p><table><tr><th>الحدث</th>${Object.values(aud).map(a => `<th>${a}</th>`).join('')}</tr>${Object.entries(d.rules).map(([k, r]) => `<tr><td><small>${esc(d.texts[k] || k)}</small></td>${Object.keys(aud).map(a => `<td>${ch.map(([c, l]) => `<label style="display:inline-flex;gap:3px;margin-inline-end:6px"><input type="checkbox" data-r="${k}|${a}|${c}" ${(r[a] || []).includes(c) ? 'checked' : ''}><small>${l}</small></label>`).join('')}</td>`).join('')}</tr>`).join('')}</table><button class="btn dark" id="rsave">حفظ القواعد</button></div>`;
    $('#rsave').onclick = async () => { const rules = {}; $$('[data-r]').forEach(i => { const [k, a, c] = i.dataset.r.split('|'); ((rules[k] ||= {})[a] ||= []); if (i.checked) rules[k][a].push(c); }); await act(() => api('/api/admin/cases/rules', 'PUT', { rules }), 'تم الحفظ'); };
    $('#odetail').scrollIntoView({ behavior: 'smooth' });
  };

  async function detail(id) {
    cur = id; const d = await api('/api/admin/cases/' + id), m = d.money, box = $('#odetail');
    const reasonFor = to => { if (NEED_REASON.includes(to) || to === 'CUSTOMER_CONFIRMED') { const r = prompt(to === 'CUSTOMER_CONFIRMED' ? 'سبب التأكيد نيابةً عن العميل (مثل: أكّد عبر واتساب)' : 'السبب (مطلوب)'); return r && r.trim() ? r.trim() : null; } return ''; };
    box.innerHTML = `<div class="panel ops"><div class="row" style="justify-content:space-between;align-items:center"><h3>${esc(d.ref)} — ${esc(d.customer || '')} <span class="badge ${ST_COLOR(d.stage)}">${esc(d.stageLabel)}</span>${d.onHold ? ' <span class="badge warn">موقوف: ' + esc(d.holdReason || '') + '</span>' : ''}</h3><button class="btn out sm" id="dx">إغلاق ✕</button></div>
      ${prog(d.progress)}<p><small>${KIND[d.kind]} · ${SRC[d.source]} · أُنشئ ${dt(d.createdAt)} · آخر نشاط ${dt(d.lastActivity)} · ${d.phone ? `<a href="https://wa.me/${esc(d.phone)}" target="_blank" dir="ltr">${esc(d.phone)}</a>` : ''}${d.orderId ? ` · طلب دعوات #${d.orderId}` : ''}${d.bookingId ? ` · حجز #${d.bookingId}` : ''}</small></p>
      ${d.can.assign ? `<div class="bar"><label>منسق المناسبة <select id="coord"><option value="">— بلا منسق —</option>${coordOptions(d.coordinatorId)}</select></label></div>` : `<p><b>منسق المناسبة:</b> ${esc(d.coordinator || '—')}</p>`}
      <div class="panel nextbox ${d.overdue ? 'late' : ''}"><b>الإجراء التالي:</b> ${esc(d.nextAction || '—')} <span class="badge">${BY[d.nextBy] || '—'}</span> ${left(d.slaDue)}${d.delayReason ? `<br><small>سبب التأخير: ${esc(d.delayReason)}</small>` : ''}</div>
      <p><a class="btn out sm" href="/api/admin/case-contracts/${d.id}/print" target="_blank" rel="noopener">عقد الطلب</a></p>
      <div class="bar">${d.allowed.map(a => `<button class="btn ${['CANCELLED', 'DISPUTED'].includes(a.to) ? 'out' : 'dark'} sm" data-mv="${a.to}">${esc(a.label)}</button>`).join(' ')}
        <label class="sw"><input type="checkbox" id="ovr"><span class="knob"></span><span><small>تجاوز شرط الدفع (بسبب)</small></span></label>
        <button class="btn out sm" id="hold">${d.onHold ? 'استئناف' : 'إيقاف مؤقت'}</button> <button class="btn out sm" id="cnc">إلغاء الطلب</button>
        <select id="own"><option value="">المسؤول…</option><option value="team:ops">فريق العمليات</option><option value="team:supervisor">المشرف</option><option value="team:operations-manager">مدير العمليات</option></select></div>
      <h4>البنود والموردون</h4><table><tr><th>البند</th><th>المورّد</th><th>المرحلة</th><th>الموعد</th><th>المهلة</th><th></th></tr>${d.items.map(i => `<tr><td>${esc(i.title)}<br><small>${fmt(i.amount)} ر.س${i.rescheduled ? ' · أُعيدت جدولته ' + i.rescheduled + '×' : ''}</small>${i.fee ? `<br><small>عمولة ${fmt(i.fee.commission)} ر.س (${i.fee.ratePct}٪) · للمورد ${fmt(i.fee.vendorNet)} ر.س · يحصّل: ${i.fee.collector === 'vendor' ? 'المورد' : 'المنصة'} · ${esc(i.fee.sourceLabel)}</small>` : ''}</td><td><small>${esc(i.provider || i.owner || '—')}</small></td>
        <td><span class="badge ${ST_COLOR(i.stage)}">${esc(i.stageLabel)}</span>${i.escalation ? ` <span class="badge no">تصعيد ${i.escalation}</span>` : ''}</td><td><small>${i.scheduledFor || '—'}</small></td><td>${left(i.slaDue)}</td>
        <td class="acts">${i.allowed.filter(to => to === 'CANCELLED' || ['ORDER_CONFIRMED', 'IN_FULFILMENT', 'DISPUTED', 'SATISFACTION'].includes(d.stage)).map(to => `<button class="btn out sm" data-im="${i.id}|${to}">${esc((window.ITEM_LABELS || {})[to] || to)}</button>`).join(' ')} <button class="btn out sm" data-rs="${i.id}">إعادة جدولة</button> ${['SUPPLIER_UNAVAILABLE', 'ASSIGNED', 'PENDING'].includes(i.stage) ? `<select data-ra="${i.id}"><option value="">إسناد لمورّد…</option>${provs.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>` : ''}</td></tr>`).join('') || '<tr><td colspan="6">لا بنود بعد.</td></tr>'}</table>
      <div class="bar"><input id="ait" placeholder="بند جديد: الوصف"><input id="aam" type="number" placeholder="السعر" style="max-width:110px"><input id="adp" type="number" placeholder="دفعة مقدّمة %" style="max-width:130px"><select id="apv"><option value="">مورّد…</option>${provs.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><button class="btn out sm" id="aadd">+ إضافة بند</button></div>
      ${d.invitation ? `<h4>الدعوات والضيوف</h4><p>ضيوف: <b>${d.invitation.guests}</b> · وصلت: <b>${d.invitation.delivered}</b> · تعذّر: <b>${d.invitation.failed}</b> · قبول: <b>${d.invitation.accepted}</b> · اعتذار: <b>${d.invitation.declined}</b> · حضر: <b>${d.invitation.attended}</b></p>` : ''}
      <h4>المالية</h4>${d.can.finance ? '' : '<p class="hint">تفاصيل الدفعات تظهر لمن لديه صلاحية المالية.</p>'}<div class="stats">${tile(fmt(d.total), 'إجمالي الطلب')}${tile(fmt(m.effective), 'قيمة المنفّذ/المطلوب')}${tile(fmt(d.requiredNow), 'مطلوب قبل التأكيد')}${tile(fmt(d.paid), 'مدفوع')}${tile(fmt(d.refunded), 'مسترجع')}${tile(fmt(m.balanceDue), 'متبقٍ على العميل', m.balanceDue ? 'warn' : '')}${tile(fmt(m.refundDue), 'مستحق للعميل', m.refundDue ? 'warn' : '')}${tile(m.reconciled ? 'نعم ✓' : 'لا', 'مسوّى مالياً', m.reconciled ? '' : 'warn')}</div>
      <table class="pay-list"><tr><th>النوع</th><th>المبلغ</th><th>الطريقة / المرجع</th><th>الحالة</th><th>التاريخ</th><th></th></tr>${d.payments.map(p => `<tr><td>${{ deposit: 'دفعة مقدّمة', payment: 'دفعة', refund: 'استرجاع' }[p.kind]}</td><td>${fmt(p.amount)}</td><td><small>${esc(p.method || '')} ${esc(p.ref || '')}</small></td><td><span class="badge ${p.status === 'confirmed' ? 'yes' : p.status === 'failed' ? 'no' : 'warn'}">${{ confirmed: 'مؤكدة', pending: 'بانتظار المطابقة', failed: 'فاشلة' }[p.status]}</span></td><td><small>${dt(p.created_at)}</small></td>
        <td>${p.status === 'pending' ? `<button class="btn gold sm" data-pr="${p.id}|1">اعتماد</button> <button class="btn out sm" data-pr="${p.id}|0">رفض</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6">لا دفعات بعد.</td></tr>'}</table>
      <div class="bar"><select id="pk"><option value="payment">دفعة</option><option value="deposit">دفعة مقدّمة</option><option value="refund">استرجاع</option></select><input id="pam" type="number" step="0.01" placeholder="المبلغ" style="max-width:120px"><input id="pme" placeholder="الطريقة (تحويل/نقد/بطاقة)" style="max-width:170px"><input id="pre" placeholder="المرجع"><button class="btn dark sm" id="padd">تسجيل</button></div>
      <h4>المهام</h4><table>${d.tasks.map(t => `<tr class="${t.status === 'open' && t.due_at && new Date(t.due_at) < new Date() ? 'late' : ''}"><td>${t.status === 'done' ? '✓' : t.status === 'cancelled' ? '✕' : '○'} ${esc(t.title)}</td><td><small>${esc(t.owner)}</small></td><td>${t.status === 'open' ? left(t.due_at) : ''}${t.escalation_level ? ' <span class="badge no">تصعيد</span>' : ''}</td><td>${t.status === 'open' ? `<button class="btn out sm" data-td="${t.id}">تم</button>` : ''}</td></tr>`).join('') || '<tr><td>لا مهام.</td></tr>'}</table>
      <div class="bar"><input id="tti" placeholder="مهمة جديدة"><input id="tdh" type="number" placeholder="خلال (ساعات)" style="max-width:130px"><select id="tow"><option value="team:ops">فريق العمليات</option><option value="team:supervisor">المشرف</option><option value="customer">العميل</option><option value="admin:${meId}">أنا</option>${coords.filter(c => c.id !== meId).map(c => `<option value="admin:${c.id}">${esc(c.name)}</option>`).join('')}</select><button class="btn out sm" id="tadd">+ مهمة</button></div>
      <h4>السجل الزمني</h4><div class="bar"><input id="nt" placeholder="ملاحظة أو رسالة للعميل" style="flex:1"><label class="sw"><input type="checkbox" id="npub"><span class="knob"></span><span><small>تظهر للعميل</small></span></label><button class="btn out sm" id="nadd">إضافة</button></div>
      <ol class="tl">${d.log.map(l => `<li class="${l.kind === 'escalate' ? 'late' : ''}"><b>${LOGK[l.kind] || '•'} ${esc(l.text)}</b> <small>${esc(l.actor)} · ${dt(l.created_at)}${l.public ? ' · ظاهر للعميل' : ''}</small></li>`).join('')}</ol>
      <details><summary>الإشعارات المرسلة (${d.notifications.length})</summary><table>${d.notifications.map(n => `<tr><td><small>${esc(n.audience)}</small></td><td><small>${esc(n.channel)}</small></td><td><small>${esc(n.text)}</small></td><td><span class="badge ${n.status === 'sent' ? 'yes' : n.status === 'failed' ? 'no' : ''}">${n.status}</span>${n.error ? `<br><small>${esc(n.error)}</small>` : ''}</td></tr>`).join('')}</table></details></div>`;
    const re = async () => { await load(); await detail(id); };
    $('#dx').onclick = () => box.innerHTML = '';
    // hide what this account is not allowed to do (the server enforces it as well)
    const drop = sel => $$(sel, box).forEach(x => { (x.closest('label.sw') || x).hidden = true; });
    if (!d.can.update) drop('#hold, [data-im], [data-rs], [data-td], #tti, #tdh, #tow, #tadd, #nt, #npub, #nadd');
    if (!d.can.cancel) drop('#cnc, [data-im$="|CANCELLED"]');
    if (!d.can.finance) $$('.pay-list', box).forEach(x => { x.hidden = true; });
    if (!d.can.finance) drop('#ovr, #ait, #aam, #adp, #apv, #aadd, [data-pr], #pk, #pam, #pme, #pre, #padd');
    if (!d.can.assign) drop('#own, [data-ra]');
    if ($('#coord')) $('#coord').onchange = async e => { if (await act(() => api(`/api/admin/cases/${id}/coordinator`, 'POST', { coordinatorId: +e.target.value || 0 }), 'تم الإسناد')) re(); };
    $$('[data-mv]', box).forEach(b => b.onclick = async () => {
      const to = b.dataset.mv, override = $('#ovr').checked; let reason = reasonFor(to); if (reason === null) return;
      if (override && !reason) { reason = prompt('سبب تجاوز شرط الدفع'); if (!reason) return; }
      if (await act(() => api(`/api/admin/cases/${id}/move`, 'POST', { to, reason: reason || undefined, override }), 'تم')) re();
    });
    if ($('#hold')) $('#hold').onclick = async () => { const on = !d.onHold, reason = on ? prompt('سبب الإيقاف المؤقت') : ''; if (on && !reason) return; if (await act(() => api(`/api/admin/cases/${id}/hold`, 'POST', { on, reason }), 'تم')) re(); };
    $('#cnc').onclick = async () => { const reason = prompt('سبب إلغاء الطلب'); if (reason && await act(() => api(`/api/admin/cases/${id}/cancel`, 'POST', { reason }), 'أُلغي الطلب')) re(); };
    $('#own').onchange = async e => { if (e.target.value && await act(() => api(`/api/admin/cases/${id}/assign`, 'POST', { owner: e.target.value }), 'تم الإسناد')) re(); };
    $$('[data-im]', box).forEach(b => b.onclick = async () => { const [iid, to] = b.dataset.im.split('|'), reason = NEED_REASON.includes(to) ? prompt('السبب (مطلوب)') : ''; if (reason === null || (NEED_REASON.includes(to) && !reason)) return; if (await act(() => api(`/api/admin/case-items/${iid}/move`, 'POST', { to, reason }), 'تم')) re(); });
    $$('[data-rs]', box).forEach(b => b.onclick = async () => { const date = prompt('التاريخ الجديد (YYYY-MM-DD)'), reason = date && prompt('سبب إعادة الجدولة'); if (date && reason && await act(() => api(`/api/admin/case-items/${b.dataset.rs}/reschedule`, 'POST', { date, reason }), 'تمت إعادة الجدولة')) re(); });
    $$('[data-ra]', box).forEach(s => s.onchange = async () => { if (s.value && await act(() => api(`/api/admin/case-items/${s.dataset.ra}/reassign`, 'POST', { providerId: s.value }), 'أُعيد الإسناد')) re(); });
    $('#aadd').onclick = async () => { if (await act(() => api(`/api/admin/cases/${id}/items`, 'POST', { title: $('#ait').value, amount: $('#aam').value, deposit_pct: $('#adp').value, provider_id: $('#apv').value }), 'أُضيف البند')) re(); };
    $$('[data-pr]', box).forEach(b => b.onclick = async () => { const [pid, ok] = b.dataset.pr.split('|'); if (await act(() => api(`/api/admin/case-payments/${pid}/resolve`, 'POST', { ok: ok === '1' }), 'تم')) re(); });
    $('#padd').onclick = async () => { if (await act(() => api(`/api/admin/cases/${id}/payment`, 'POST', { kind: $('#pk').value, amount: $('#pam').value, method: $('#pme').value, ref: $('#pre').value, key: String(Date.now()) + Math.random().toString(36).slice(2, 6) }), 'سُجّلت')) re(); };
    $$('[data-td]', box).forEach(b => b.onclick = async () => { if (await act(() => api(`/api/admin/case-tasks/${b.dataset.td}/done`, 'POST'), 'تم')) re(); });
    $('#tadd').onclick = async () => { if (await act(() => api('/api/admin/case-tasks', 'POST', { caseId: id, title: $('#tti').value, dueHours: $('#tdh').value, owner: $('#tow').value }), 'أُضيفت')) re(); };
    $('#nadd').onclick = async () => { if (await act(() => api(`/api/admin/cases/${id}/note`, 'POST', { text: $('#nt').value, public: $('#npub').checked, kind: $('#npub').checked ? 'message' : 'note' }), 'أُضيفت')) re(); };
    box.scrollIntoView({ behavior: 'smooth' });
  }
  window.ITEM_LABELS = { ASSIGNED: 'إسناد', ACKNOWLEDGED: 'تأكيد المورّد', IN_PRODUCTION: 'بدء التحضير', IN_REVIEW: 'للمراجعة', REVISION: 'تعديل', PARTIALLY_DELIVERED: 'تسليم جزئي', DELIVERED: 'تم التسليم', QA_PASSED: 'اجتاز الجودة', ACCEPTED: 'قبول', SUPPLIER_UNAVAILABLE: 'المورّد غير متاح', CANCELLED: 'إلغاء البند' };
  await load();
  const want = +new URLSearchParams(location.search).get('case'); if (want) detail(want);
};
