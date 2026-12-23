// Customer: choose a template, edit the draft, send it for review, then approve / request changes / reject.
(async () => {
  const A = $('#app'), eventId = D.eventId;
  const toast = (m, bad) => { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 3200); };
  const act = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok); return r || true; } catch (x) { toast(x.message, true); return null; } };
  let sel = +(new URLSearchParams(location.search).get('v')) || 0;

  async function home() {
    const d = await api(`/api/events/${eventId}/invitations`).catch(() => null);
    if (!d) { A.innerHTML = '<div class="panel"><p class="err">المناسبة غير موجودة.</p><a class="btn out" href="/dashboard">رجوع</a></div>'; return; }
    if (!d.invitations.length) return pick(d.event);
    const inv = d.invitations[0], vs = inv.versions, v = vs.find(x => x.id === sel) || vs[vs.length - 1];
    await show(d.event, inv, v.id);
  }

  async function pick(ev) {
    const t = await api('/api/invitation-templates?occasion=' + (ev.kind === 'event' ? 'event' : 'private'));
    // a design chosen on /designs: start with it (valid for 24h, used once)
    let want = null; try { want = JSON.parse(localStorage.getItem('tpl') || 'null'); } catch {}
    if (ev.template_id) want = { id: ev.template_id, at: Date.now() };   // the design chosen with the order wins
    if (want) { localStorage.removeItem('tpl'); if (Date.now() - want.at < 864e5 && t.some(x => x.id === want.id)) { const r = await act(() => api(`/api/events/${eventId}/invitations`, 'POST', { templateId: want.id })); if (r) { sel = r.versionId; return home(); } } }
    A.innerHTML = `<a class="btn out sm" href="/dashboard">← رجوع</a><div class="head"><h2>اختر تصميم دعوة «${esc(ev.title)}»</h2><p>${ev.kind === 'event' ? 'قوالب مخصصة للفعاليات والمؤتمرات.' : 'قوالب مخصصة للمناسبات الخاصة.'} اختر الأقرب لك، ثم عدّل النصوص وأرسلها للمراجعة والاعتماد.</p></div>
    <div class="tplgrid">${t.map(x => `<button class="tplcard" data-t="${x.id}"><div class="tplprev">${x.previewHtml}</div><b>${esc(x.name)}</b></button>`).join('')}</div>`;
    A.onclick = async e => { const b = e.target.closest('[data-t]'); if (!b) return; const r = await act(() => api(`/api/events/${eventId}/invitations`, 'POST', { templateId: +b.dataset.t })); if (r) { sel = r.versionId; home(); } };
  }

  async function show(ev, inv, vid) {
    const d = await api(`/api/invitation-versions/${vid}`), v = d.version, st = v.status;
    const editable = d.editable, vs = inv.versions;
    const picker = vs.length > 1 ? `<label class="f" style="max-width:260px">النسخة<select id="vsel">${vs.map(x => `<option value="${x.id}" ${x.id === vid ? 'selected' : ''}>النسخة ${x.version_no} — ${APPROVAL.label[x.status][0]}${x.id === inv.approved_version_id ? ' ✓ المعتمدة' : ''}</option>`).join('')}</select></label>` : '';
    const isEv = v.content.occasion === 'event', form = fieldsFor(v.content.occasion).map(([k, label, type]) => type === 'area' ? `<label class="f">${label}<textarea data-k="${k}" rows="3" ${editable ? '' : 'disabled'}>${esc(v.content[k])}</textarea></label>`
      : `<label class="f">${label}<input data-k="${k}" type="${type === 'url' ? 'url' : 'text'}" value="${esc(v.content[k])}" ${editable ? '' : 'disabled'} ${type === 'url' ? 'dir="ltr"' : ''}></label>`).join('')
      + `<label class="f">الألوان<select data-k="palette" ${editable ? '' : 'disabled'}>${PALETTES.map(([k, n]) => `<option value="${k}" ${v.content.palette === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`
      + (isEv ? '' : `<label class="sw"><input type="checkbox" data-k="show_bism" ${v.content.show_bism ? 'checked' : ''} ${editable ? '' : 'disabled'}><span class="knob"></span><span><b>إظهار البسملة</b></span></label>`);
    const errs = d.checks.filter(c => c.level === 'error'), warns = d.checks.filter(c => c.level === 'warn');
    let actions = '';
    if (editable && st === 'DRAFT') actions = `<button class="btn out" id="save">حفظ ومعاينة</button> <button class="btn dark" id="submit">إرسال للمراجعة</button>`;
    else if (st === 'AWAITING_CUSTOMER_APPROVAL') actions = `<div class="panel approve"><h3>قرارك على هذا التصميم</h3><p>راجع التصميم بعناية: بعد الاعتماد لا يمكن تعديله، وأي تغيير لاحق يحتاج نسخة جديدة واعتماداً جديداً.</p>
      <label class="sw"><input type="checkbox" id="ok"><span class="knob"></span><span><b>أؤكد أنني راجعت الدعوة وأن البيانات صحيحة</b></span></label>
      <div class="bar"><button class="btn dark" id="approve" disabled>اعتماد التصميم</button></div>
      <label class="f">ملاحظاتك<textarea id="cm" rows="3" placeholder="اكتب التعديلات المطلوبة بالتفصيل"></textarea></label>
      <div class="bar"><button class="btn out" id="changes">طلب تعديلات</button> <button class="btn out" id="reject">رفض التصميم</button></div></div>`;
    else if (st === 'CUSTOMER_APPROVED') actions = `<div class="panel"><p>${d.isCurrentApproved ? '<b class="ok">هذا هو التصميم المعتمد للإرسال.</b>' : 'نسخة معتمدة سابقة.'} ${d.snapshot ? `اعتُمد في ${fmtDate(d.snapshot.approved_at)}` : ''}</p>
      <div class="bar"><button class="btn out" id="revise">إنشاء نسخة جديدة للتعديل</button> ${d.isCurrentApproved ? '<button class="btn out" id="revoke">إلغاء الاعتماد</button>' : ''}</div></div>`;
    else if (['CUSTOMER_CHANGES_REQUESTED', 'CUSTOMER_REJECTED', 'APPROVAL_REVOKED'].includes(st)) { const nxt = vs.find(x => x.parent_version_id === v.id); actions = nxt ? `<div class="panel"><a class="btn dark" href="?v=${nxt.id}">فتح النسخة الجديدة (${nxt.version_no})</a></div>` : `<div class="panel"><button class="btn dark" id="revise">إنشاء نسخة جديدة</button></div>`; }
    else actions = `<div class="panel"><p>${st === 'INTERNAL_CHANGES_REQUESTED' ? 'فريق التصميم يعمل على تعديل التصميم قبل إرساله لك.' : 'تصميمك قيد المراجعة لدى فريق التصميم، وسنخبرك فور جاهزيته للاعتماد.'}</p></div>`;

    A.innerHTML = `<a class="btn out sm" href="/dashboard">← لوحة المناسبات</a><div class="head"><h2>تصميم دعوة «${esc(ev.title)}»</h2><p>${badgeOf(st)} <small>النسخة ${v.versionNo}${v.locked ? ' · مقفلة' : ''}</small></p></div>${picker}
    <div class="designgrid"><div><div class="invbox" id="prev">${d.previewHtml}</div>${errs.length || warns.length ? `<ul class="checks">${errs.map(c => `<li class="err">${esc(c.msg)}</li>`).join('')}${warns.map(c => `<li class="hint">${esc(c.msg)}</li>`).join('')}</ul>` : ''}</div>
    <div><div class="panel" id="frm">${form}</div>${actions}<p id="err" class="err"></p><div class="panel"><h3>السجل</h3>${timelineHtml(d.history, fmtDate)}</div></div></div>`;

    const vsel = $('#vsel'); if (vsel) vsel.onchange = () => { sel = +vsel.value; history.replaceState(null, '', `?v=${sel}`); home(); };
    const collect = () => { const o = {}; A.querySelectorAll('#frm [data-k]').forEach(i => o[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.value); return o; };
    const reload = () => home();
    const save = () => act(() => api(`/api/invitation-versions/${vid}`, 'PUT', { content: collect(), rev: v.rev }));
    if ($('#save')) $('#save').onclick = async () => { if (await save()) { toast('تم الحفظ'); reload(); } };
    if ($('#submit')) $('#submit').onclick = async () => { if (!(await save())) return; if (await act(() => api(`/api/invitation-versions/${vid}/submit`, 'POST'), 'أُرسل التصميم للمراجعة')) reload(); };
    if ($('#ok')) $('#ok').onchange = e => $('#approve').disabled = !e.target.checked;
    const decide = (decision, needNote) => async () => { const comment = $('#cm').value.trim(); if (needNote && !comment) { toast('اكتب ملاحظاتك أولاً', true); return; } if (decision === 'reject' && !confirm('رفض هذا التصميم؟')) return;
      if (await act(() => api(`/api/invitation-versions/${vid}/decision`, 'POST', { decision, comment, shownHash: v.contentHash }), decision === 'approve' ? 'تم اعتماد التصميم' : 'تم إرسال ملاحظاتك')) { if (decision === 'changes') sel = 0; reload(); } };
    if ($('#approve')) { $('#approve').onclick = decide('approve'); $('#changes').onclick = decide('changes', true); $('#reject').onclick = decide('reject', true); }
    if ($('#revise')) $('#revise').onclick = async () => { const r = await act(() => api(`/api/invitation-versions/${vid}/revision`, 'POST', {}), 'أُنشئت نسخة جديدة'); if (r) { sel = r.versionId; history.replaceState(null, '', `?v=${sel}`); reload(); } };
    if ($('#revoke')) $('#revoke').onclick = async () => { const reason = prompt('سبب إلغاء الاعتماد؟'); if (reason && await act(() => api(`/api/invitation-versions/${vid}/revoke`, 'POST', { reason }), 'أُلغي الاعتماد')) reload(); };
  }
  home();
})();
