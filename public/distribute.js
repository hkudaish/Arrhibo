// Customer: manage the guest list, approve it, then explicitly authorize sending (separate from approving the design).
(async () => {
  const A = $('#app'), eventId = D.eventId, st = { q: '', group: '', sel: new Set(), imp: null };
  const toast = (m, bad) => { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 3500); };
  const act = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok); return r || true; } catch (x) { toast(x.message, true); return null; } };
  const DS = { NOT_PREPARED: 'قيد التجهيز', READY: 'جاهزة', SCHEDULED: 'مجدولة', QUEUED: 'في طابور الإرسال', SENDING: 'جارٍ الإرسال', SENT: 'أُرسلت', DELIVERED: 'وصلت', FAILED: 'فشلت', RETRYING: 'إعادة المحاولة', UNDELIVERABLE: 'تعذّر الوصول', CANCELLED: 'أُلغيت', EXPIRED: 'منتهية' };
  const CH = { whatsapp: 'واتساب', sms: 'رسائل SMS', email: 'البريد الإلكتروني', manual: 'مشاركة يدوية (رابط لكل ضيف)' };
  const BUSY = ['NOT_PREPARED', 'SCHEDULED', 'QUEUED', 'SENDING', 'RETRYING'];
  let poll = null, dst = { status: '' };
  const modal = (title, html, onSave) => { const m = document.createElement('div'); m.innerHTML = `<div class="mask"><div class="dlg"><div class="dh"><h3>${title}</h3><button class="btn out sm" data-x>إغلاق</button></div>${html}${onSave ? '<div class="bar"><button class="btn dark" data-ok>حفظ</button></div>' : ''}</div></div>`; document.body.append(m);
    m.querySelector('[data-x]').onclick = () => m.remove(); if (onSave) m.querySelector('[data-ok]').onclick = async () => { if (await onSave(m)) m.remove(); }; return m; };
  const L = `/api/events/${eventId}/guest-list`;

  async function load() {
    let g, r; try { [g, r] = await Promise.all([api(`${L}?q=${encodeURIComponent(st.q)}&group=${encodeURIComponent(st.group)}`), api(`/api/events/${eventId}/distribution`)]); } catch (x) { A.innerHTML = `<div class="panel"><p class="err">${esc(x.message)}</p><a class="btn out" href="/dashboard">رجوع</a></div>`; return; }
    draw(g, r);
  }

  function draw(g, r) {
    const s = g.summary, ap = g.approval;
    const badges = x => `${x.issues.map(i => `<span class="badge no" title="${esc(i.msg)}">${esc(i.msg)}</span>`).join(' ')}${x.duplicate ? ' <span class="badge warn">مكرر</span>' : ''}`;
    const apState = ap.state === 'approved' ? `<span class="badge yes">معتمدة · النسخة ${ap.latest.versionNo}</span>` : ap.state === 'changed' ? `<span class="badge warn">تغيّرت بعد الاعتماد (آخر اعتماد: النسخة ${ap.latest.versionNo})</span>` : '<span class="badge">غير معتمدة</span>';
    A.innerHTML = `<a class="btn out sm" href="/dashboard">← لوحة المناسبات</a> <a class="btn out sm" href="/design/${eventId}">تصميم الدعوة</a>
    <div class="head"><h2>الإرسال — «${esc(g.event.title)}»</h2><p>١) جهّز قائمة المدعوين واعتمدها · ٢) افحص التصميم المعتمد · ٣) فوّض الإرسال صراحةً</p></div>

    <div class="panel"><h3>قائمة المدعوين</h3>
      <div class="stats"><div class="stat"><b>${s.total}/${g.event.quota}</b>ضيف</div><div class="stat"><b>${s.people}</b>شخص مع المرافقين</div><div class="stat"><b>${s.invalid}</b>بيانات ناقصة</div><div class="stat"><b>${s.duplicates}</b>مكرر</div></div>
      <div class="bar"><input id="q" placeholder="بحث بالاسم أو الجوال" value="${esc(st.q)}"><select id="gf"><option value="">كل المجموعات</option><option value="none" ${st.group === 'none' ? 'selected' : ''}>بدون مجموعة</option>${g.groups.map(x => `<option value="${x.id}" ${String(x.id) === String(st.group) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
        <button class="btn out sm" id="addg">+ ضيف</button><button class="btn out sm" id="grp">المجموعات</button></div>
      <details id="impd" ${st.imp ? 'open' : ''}><summary>استيراد من ملف Excel / CSV</summary><p><small>الأعمدة: الاسم، الجوال، المرافقون، المجموعة، البريد (يُتعرَّف عليها من العناوين). الحد 900 كيلوبايت و2000 صف.</small></p><input type="file" id="file" accept=".xlsx,.csv,.txt"><div id="imp"></div></details>
      <div class="bar" id="bulk" ${st.sel.size ? '' : 'hidden'}><b>${st.sel.size} محدد</b> <input id="bg" placeholder="اسم المجموعة" style="max-width:160px"><button class="btn out sm" id="bgo">نقل للمجموعة</button><input id="bc" type="number" min="0" max="${g.event.maxCompanions}" placeholder="مرافقون" style="max-width:100px"><button class="btn out sm" id="bco">تعيين المرافقين</button><button class="btn out sm" id="bdel">حذف</button></div>
      <div style="overflow:auto"><table><tr><th><input type="checkbox" id="all"></th><th>الاسم</th><th>الجوال</th><th>البريد</th><th>مرافقون</th><th>المجموعة</th><th></th><th></th></tr>${g.guests.map(x => `<tr><td><input type="checkbox" data-s="${x.id}" ${st.sel.has(x.id) ? 'checked' : ''}></td><td>${esc(x.name)}</td><td dir="ltr">${esc(x.phone)}</td><td dir="ltr">${esc(x.email || '')}</td><td>${x.companions}</td><td>${esc(x.group || '')}</td><td>${badges(x)}</td><td><button class="btn out sm" data-e="${x.id}">تعديل</button></td></tr>`).join('') || '<tr><td colspan="8">لا يوجد ضيوف بعد.</td></tr>'}</table></div>
      <div class="bar"><span>الاعتماد: ${apState}</span><button class="btn dark" id="appr" ${s.total && !s.invalid ? '' : 'disabled'}>اعتماد قائمة المدعوين</button></div>
      ${s.invalid ? '<p class="err">صحّح بيانات الضيوف الناقصة أو احذفهم قبل الاعتماد.</p>' : ''}
    </div>

    <div class="panel"><h3>تفويض الإرسال</h3>${r.ready ? authPanel(g, r) : `<p>لا يمكن الإرسال بعد:</p><ul class="checks">${r.blockers.map(b => `<li class="err">${esc(b)}</li>`).join('')}</ul>`}</div>
    <div class="panel"><h3>تفويضات الإرسال السابقة</h3>${history(r.authorizations)}</div>
    ${r.authorizations.length ? '<div class="panel"><h3>حالة التسليم</h3><div id="dl"></div></div><div class="panel"><h3>الردود والحضور</h3><div id="rs"></div></div><div class="panel"><h3>التذكير والتحليلات</h3><div id="au"></div></div>' : ''}`;
    wire(g, r); if (r.authorizations.length) { deliveries(); responses(); automation(); } else clearTimeout(poll);
  }

  function authPanel(g, r) {
    const d = r.design, c = r.counts;
    return `<div class="designgrid"><div><div class="invbox" style="position:static">${d.html}</div><p><small>التصميم المعتمد: النسخة ${d.versionNo} · القائمة المعتمدة: النسخة ${r.list.versionNo} (${r.list.guestCount} ضيف)</small></p></div>
    <div><h4>قنوات الإرسال</h4>${r.channels.map(ch => `<label class="sw"><input type="checkbox" data-ch="${ch}" ${ch === 'whatsapp' ? 'checked' : ''}><span class="knob"></span><span><b>${CH[ch]}</b><small>${c[ch].eligible} مستلم مؤهل${c[ch].noContact ? ` · ${c[ch].noContact} بلا وسيلة تواصل` : ''}${c[ch].alreadyQueued ? ` · ${c[ch].alreadyQueued} أُدرجوا مسبقاً` : ''}</small></span></label>`).join('')}
      <label class="sw" id="fbw" hidden><input type="checkbox" id="fb"><span class="knob"></span><span><b>رسالة SMS احتياطية</b><small>تُرسل فقط لمن تفشل رسالة واتساب له (بدلاً من إرسالها للجميع)</small></span></label>
      <h4>التوقيت</h4><label><input type="radio" name="mode" value="now" checked> الآن</label> <label><input type="radio" name="mode" value="scheduled"> جدولة</label> <input type="datetime-local" id="when" disabled>
      <p id="cost" class="pv"></p>
      <label class="sw"><input type="checkbox" id="okk"><span class="knob"></span><span><b>أفوّض إرسال هذه الدعوة بالتصميم المعتمد إلى المستلمين المعتمدين عبر القنوات المحددة</b></span></label>
      <div class="bar"><button class="btn dark" id="now" disabled>تفويض وإرسال الآن</button><button class="btn gold" id="sched" disabled>تفويض وجدولة</button><button class="btn out" id="ret">إعادة للتعديل</button></div></div></div>`;
  }

  function history(auths) {
    if (!auths.length) return '<p>لا توجد تفويضات.</p>';
    return auths.map(a => `<div class="qitem" style="display:block"><div class="bar" style="margin:0"><b>تفويض #${a.id}</b> ${a.status === 'active' ? '<span class="badge yes">ساري</span>' : '<span class="badge no">ملغى</span>'} <small>${fmtDate(a.authorized_at)} · ${a.mode === 'now' ? 'فوري' : 'مجدول ' + fmtDate(a.scheduled_at)} · ${a.channels.map(x => CH[x]).join('، ')}${a.fallback ? ' (SMS احتياطي)' : ''} · تصميم ${a.design_version} · قائمة ${a.list_version}</small>
      ${a.status === 'active' && a.channels.includes('manual') ? `<button class="btn dark sm" data-ml="${a.id}">روابط المشاركة</button>` : ''}${a.status === 'active' ? `<button class="btn out sm" data-rv="${a.id}">إلغاء التفويض</button>` : ''}</div>
      <p>${Object.entries(a.progress).map(([k, v]) => `<span class="badge">${DS[k] || k}: ${v}</span>`).join(' ') || '<small>قيد التجهيز…</small>'}</p>${a.revoke_reason ? `<p class="err">سبب الإلغاء: ${esc(a.revoke_reason)}</p>` : ''}
    </div>`).join('');
  }

  function wire(g, r) {
    const reload = () => load(), sel = () => [...A.querySelectorAll('[data-s]:checked')].map(i => +i.dataset.s);
    let t; $('#q').oninput = e => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value; reload(); }, 300); }; $('#gf').onchange = e => { st.group = e.target.value; reload(); };
    $('#all').onchange = e => { A.querySelectorAll('[data-s]').forEach(i => { i.checked = e.target.checked; }); sync(); };
    const sync = () => { st.sel = new Set(sel()); $('#bulk').hidden = !st.sel.size; $('#bulk b').textContent = st.sel.size + ' محدد'; };
    A.querySelectorAll('[data-s]').forEach(i => i.onchange = sync);
    const bulk = (action, value) => act(() => api(`${L}/bulk`, 'POST', { ids: [...st.sel], action, value }), 'تم').then(x => { if (x) { st.sel.clear(); reload(); } });
    $('#bgo').onclick = () => bulk('set_group', $('#bg').value); $('#bco').onclick = () => bulk('set_companions', $('#bc').value); $('#bdel').onclick = () => confirm('حذف الضيوف المحددين؟') && bulk('delete');
    const form = x => `<label class="f">الاسم<input name="name" value="${esc(x.name || '')}"></label><label class="f">الجوال<input name="phone" dir="ltr" value="${esc(x.phone || '')}"></label><label class="f">البريد<input name="email" dir="ltr" value="${esc(x.email || '')}"></label>
      <label class="f">المرافقون<input name="companions" type="number" min="0" max="${g.event.maxCompanions}" value="${x.companions || 0}"></label><label class="f">المجموعة<input name="group" list="gl" value="${esc(x.group || '')}"><datalist id="gl">${g.groups.map(y => `<option value="${esc(y.name)}">`).join('')}</datalist></label>`;
    const val = m => Object.fromEntries([...m.querySelectorAll('input[name]')].map(i => [i.name, i.value]));
    $('#addg').onclick = () => modal('إضافة ضيف', form({}), async m => { let body = val(m); try { await api(`${L}/guests`, 'POST', body); } catch (x) { if (x.status === 409 && confirm(x.message + '\nإضافته رغم ذلك؟')) { try { await api(`${L}/guests`, 'POST', { ...body, allowDuplicate: true }); } catch (y) { toast(y.message, true); return false; } } else { toast(x.message, true); return false; } } reload(); return true; });
    A.querySelectorAll('[data-e]').forEach(b => b.onclick = () => { const x = g.guests.find(y => y.id === +b.dataset.e); modal('تعديل ضيف', form(x), async m => { try { await api(`/api/guest-list/guests/${x.id}`, 'PUT', val(m)); reload(); return true; } catch (e) { toast(e.message, true); return false; } }); });
    $('#grp').onclick = () => { const m = modal('المجموعات', `<div class="qlist">${g.groups.map(x => `<div class="qitem"><span>${esc(x.name)}</span><span><button class="btn out sm" data-gr="${x.id}">إعادة تسمية</button> <button class="btn out sm" data-gd="${x.id}">حذف</button></span></div>`).join('') || '<p>لا مجموعات.</p>'}</div><div class="bar"><input id="gn" placeholder="مجموعة جديدة"><button class="btn dark sm" id="gadd">إضافة</button></div>`);
      m.querySelector('#gadd').onclick = async () => { if (await act(() => api(`${L}/groups`, 'POST', { name: m.querySelector('#gn').value }))) { m.remove(); reload(); } };
      m.querySelectorAll('[data-gr]').forEach(b => b.onclick = async () => { const n = prompt('الاسم الجديد'); if (n && await act(() => api(`${L}/groups/${b.dataset.gr}`, 'PUT', { name: n }))) { m.remove(); reload(); } });
      m.querySelectorAll('[data-gd]').forEach(b => b.onclick = async () => { if (confirm('حذف المجموعة؟ يبقى ضيوفها بلا مجموعة.') && await act(() => api(`${L}/groups/${b.dataset.gd}`, 'DELETE'))) { m.remove(); reload(); } }); };

    // import
    const showImp = () => { const p = st.imp; if (!p) { $('#imp').innerHTML = ''; return; } const s = p.summary, SL = { ok: ['جاهز', 'yes'], invalid: ['غير صالح', 'no'], duplicate: ['مكرر', 'warn'] };
      $('#imp').innerHTML = `<p><b>${s.total}</b> صف · <span class="ok">${s.ok} جاهز</span> · <span class="err">${s.invalid} غير صالح</span> · <span>${s.duplicate} مكرر</span> · المتاح في الباقة: ${s.quotaLeft}</p>
        <div style="max-height:260px;overflow:auto"><table>${p.rows.slice(0, 300).map(x => `<tr><td>${x.line}</td><td>${esc(x.name)}</td><td dir="ltr">${esc(x.phone)}</td><td><span class="badge ${SL[x.status][1]}">${SL[x.status][0]}</span> ${x.issues.map(i => `<small>${esc(i.msg)}</small>`).join(' ')}${x.duplicateOf ? `<small>يطابق «${esc(x.duplicateOf)}»</small>` : ''}</td></tr>`).join('')}</table></div>
        <label class="sw"><input type="checkbox" id="incd"><span class="knob"></span><span><b>إضافة المكرر أيضاً</b></span></label><div class="bar"><button class="btn dark" id="icommit" ${s.ok || s.duplicate ? '' : 'disabled'}>استيراد الصفوف الصالحة</button></div>`;
      $('#icommit').onclick = async () => { const r2 = await act(() => api(`${L}/import/commit`, 'POST', { rows: st.imp.rows, includeDuplicates: $('#incd').checked })); if (r2) { toast(`أُضيف ${r2.added} · غير صالح ${r2.invalid} · مكرر ${r2.duplicates}${r2.overQuota ? ' · فوق الحد ' + r2.overQuota : ''}`); st.imp = null; reload(); } }; };
    showImp();
    $('#file').onchange = async e => { const f = e.target.files[0]; if (!f) return; const buf = new Uint8Array(await f.arrayBuffer()); let bin = ''; for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
      const p = await act(() => api(`${L}/import/preview`, 'POST', { filename: f.name, data: btoa(bin) })); if (p) { st.imp = p; showImp(); } };

    $('#appr').onclick = async () => { if (await act(() => api(`${L}/approve`, 'POST', { listHash: g.approval.currentHash }), 'تم اعتماد القائمة')) reload(); };

    // authorization
    if ($('#now')) {
      const chosen = () => [...A.querySelectorAll('[data-ch]:checked')].map(i => i.dataset.ch), mode = () => A.querySelector('[name=mode]:checked').value;
      const upd = () => { const ch = chosen(), n = ch.reduce((a, c) => a + r.counts[c].eligible, 0), tot = ch.reduce((a, c) => a + r.counts[c].eligible * (r.unitPrices[c] || 0), 0);
        $('#cost').textContent = `${n} رسالة مؤهلة · التكلفة التقديرية: ${fmt(tot)} ريال`; $('#when').disabled = mode() !== 'scheduled';
        const okk = $('#okk').checked && ch.length > 0 && n > 0; $('#now').disabled = !(okk && mode() === 'now'); $('#sched').disabled = !(okk && mode() === 'scheduled' && $('#when').value); };
      A.querySelectorAll('[data-ch],[name=mode],#okk,#when').forEach(i => i.onchange = upd); upd();
      const go = async () => { const body = { channels: chosen(), mode: mode(), scheduledAt: mode() === 'scheduled' ? new Date($('#when').value).toISOString() : null, listHash: r.list.contentHash, designHash: r.design.contentHash, fallback: !!($('#fb') && $('#fb').checked) };
        const x = await act(() => api(`/api/events/${eventId}/distribution/authorize`, 'POST', body), 'تم التفويض — جارٍ تجهيز الدعوات'); if (x) reload(); };
      $('#now').onclick = go; $('#sched').onclick = go;
      $('#ret').onclick = async () => { const c = prompt('ما الذي تريد تعديله قبل الإرسال؟'); if (c && await act(() => api(`/api/events/${eventId}/distribution/return`, 'POST', { comment: c }), 'سُجّلت ملاحظاتك')) reload(); };
    }
    const upf = () => { const ch = [...A.querySelectorAll('[data-ch]:checked')].map(i => i.dataset.ch); if ($('#fbw')) { $('#fbw').hidden = !(ch.includes('whatsapp') && ch.includes('sms')); if ($('#fbw').hidden) $('#fb').checked = false; } };
    A.querySelectorAll('[data-ch]').forEach(i => i.addEventListener('change', upf)); upf();
    A.querySelectorAll('[data-ml]').forEach(b => b.onclick = () => manual(+b.dataset.ml));
    A.querySelectorAll('[data-rv]').forEach(b => b.onclick = async () => { const reason = prompt('سبب إلغاء التفويض؟'); if (reason && await act(() => api(`/api/distribution/${b.dataset.rv}/revoke`, 'POST', { reason }), 'أُلغي التفويض')) reload(); });
  }
  // ---------- delivery status (polls while anything is still in flight) and manual sharing
  const cls = k => k === 'DELIVERED' ? 'yes' : (k === 'FAILED' || k === 'UNDELIVERABLE') ? 'no' : '';
  async function deliveries() {
    clearTimeout(poll); const box = $('#dl'); if (!box) return;
    let d; try { d = await api('/api/events/' + eventId + '/deliveries?limit=200' + (dst.status ? '&status=' + dst.status : '')); } catch (x) { box.innerHTML = '<p class="err">' + esc(x.message) + '</p>'; return; }
    const tot = {}; for (const x of d.summary) tot[x.status] = (tot[x.status] || 0) + Number(x.c);
    box.innerHTML = '<p>' + Object.entries(tot).map(([k, v]) => '<span class="badge ' + cls(k) + '">' + (DS[k] || k) + ': ' + v + '</span>').join(' ') + '</p>'
      + '<div class="bar"><select id="dsf"><option value="">كل الحالات</option>' + Object.keys(DS).map(k => '<option value="' + k + '"' + (dst.status === k ? ' selected' : '') + '>' + DS[k] + '</option>').join('') + '</select></div>'
      + '<div style="max-height:360px;overflow:auto"><table><tr><th>الضيف</th><th>القناة</th><th>الحالة</th><th>محاولات</th><th>آخر تحديث</th><th></th></tr>' + d.rows.map(x => '<tr><td>' + esc(x.name) + (x.held ? ' <small>(احتياطي)</small>' : '') + '</td><td>' + esc(CH[x.channel] || x.channel) + '</td><td><span class="badge ' + cls(x.status) + '">' + (DS[x.status] || x.status) + '</span>' + (x.last_error && ['FAILED', 'UNDELIVERABLE', 'RETRYING'].includes(x.status) ? ' <small>' + esc(x.last_error) + '</small>' : '') + '</td><td>' + x.attempts + '</td><td><small>' + (x.read_at ? 'قُرئت ' + fmtDate(x.read_at) : x.delivered_at ? 'وصلت ' + fmtDate(x.delivered_at) : x.sent_at ? 'أُرسلت ' + fmtDate(x.sent_at) : '') + '</small></td><td><button class="btn out sm" data-tl="' + x.id + '">السجل</button></td></tr>').join('') + '</table></div>'
      + '<p><small>«وصلت» تُسجَّل فقط بإثبات من مزوّد الرسائل. المشاركة اليدوية تُسجَّل «أُرسلت» ولا تُعد وصولاً مؤكداً.</small></p>';
    $('#dsf').onchange = e => { dst.status = e.target.value; deliveries(); };
    box.querySelectorAll('[data-tl]').forEach(b => b.onclick = async () => { const t = await act(() => api('/api/deliveries/' + b.dataset.tl + '/timeline')); if (!t) return;
      modal('سجل التسليم', '<div class="qlist">' + t.history.map(h => '<div class="qitem"><span>' + (DS[h.to_state] || h.to_state) + '</span><small>' + fmtDate(h.created_at) + (h.reason ? ' · ' + esc(h.reason) : '') + '</small></div>').join('') + '</div><h4>محاولات المزوّد</h4><div class="qlist">' + (t.attempts.map(a => '<div class="qitem"><span>#' + a.attempt_no + ' ' + esc(a.provider || '') + ' — ' + (a.status === 'accepted' ? 'قُبلت' : a.status === 'failed' ? 'فشلت' : 'جارية') + '</span><small>' + esc(a.error_message || '') + '</small></div>').join('') || '<p>لا محاولات.</p>') + '</div>'); });
    if (d.rows.some(x => BUSY.includes(x.status) || x.status === 'SENT')) poll = setTimeout(deliveries, 5000);
  }
  async function manual(aid) {
    const links = await act(() => api('/api/distribution/' + aid + '/manual-links')); if (!links) return;
    const m = modal('روابط المشاركة اليدوية', '<p><small>انسخ رابط كل ضيف وأرسله بنفسك، ثم اضغط «تمت المشاركة». لا نستطيع التأكد من وصولها.</small></p><div class="qlist">' + links.map(l => '<div class="qitem"><span>' + esc(l.name) + '</span><span>' + (l.status === 'SENT' ? '<span class="badge yes">تمت المشاركة</span>' : '<button class="btn out sm" data-cp="' + l.deliveryId + '">نسخ الرابط</button> <a class="btn out sm" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(l.name + '، ' + l.link) + '">واتساب</a> <button class="btn dark sm" data-sh="' + l.deliveryId + '">تمت المشاركة</button>') + '</span></div>').join('') + '</div>');
    m.querySelectorAll('[data-cp]').forEach(b => b.onclick = async () => { const l = links.find(x => x.deliveryId === +b.dataset.cp); try { await navigator.clipboard.writeText(l.link); toast('تم النسخ'); } catch { prompt('انسخ الرابط', l.link); } });
    m.querySelectorAll('[data-sh]').forEach(b => b.onclick = async () => { if (await act(() => api('/api/deliveries/' + b.dataset.sh + '/shared', 'POST'), 'سُجّلت المشاركة')) { b.replaceWith(Object.assign(document.createElement('span'), { className: 'badge yes', textContent: 'تمت المشاركة' })); deliveries(); } });
  }
  // ---------- reminders and analytics
  async function automation() {
    const box = $('#au'); if (!box) return; let r, a; try { [r, a] = await Promise.all([api('/api/events/' + eventId + '/reminders'), api('/api/events/' + eventId + '/analytics')]); } catch (x) { box.innerHTML = '<p class="err">' + esc(x.message) + '</p>'; return; }
    const CH = { whatsapp: 'واتساب', sms: 'SMS', email: 'بريد', manual: 'يدوي' }, mx = Math.max(1, ...a.days.map(d => Math.max(d.sent, d.responded, d.checkedIn)));
    const why = !r.authorized ? 'لا يوجد تفويض إرسال ساري' : r.deadlinePassed ? 'انتهت مهلة الرد' : !r.eligible ? 'لا يوجد من يحتاج تذكيراً الآن' : '';
    box.innerHTML = '<div class="bar"><button class="btn gold" id="rm-go"' + (why ? ' disabled' : '') + '>تذكير غير المجيبين (' + r.eligible + ')</button> <small>' + (why || 'يُرسل عبر نفس القناة التي وصلت منها الدعوة وبنفس التفويض') + '</small></div>'
      + '<p><small>الحد الأقصى ' + r.rules.max + ' تذكيرات لكل مدعو وبفاصل ' + r.rules.minHours + ' ساعة على الأقل.' + (r.rules.autoHours ? ' التذكير التلقائي: قبل المهلة بـ ' + r.rules.autoHours + ' ساعة' + (r.rules.autoSentAt ? ' (أُرسل)' : '') + '.' : '') + '</small></p>'
      + '<div class="stats">' + [[a.response.medianHours == null ? '—' : a.response.medianHours + ' س', 'الوسيط لزمن الرد'], [a.reminders.guests, 'مدعو أُرسل له تذكير'], [a.reminders.answered_after, 'ردّوا بعد التذكير']].map(([n, l]) => '<div class="stat"><b>' + n + '</b>' + l + '</div>').join('') + '</div>'
      + (a.channels.length ? '<table><tr><th>القناة</th><th>الرسائل</th><th>أُرسلت أو سُلّمت</th><th>سُلّمت بإثبات</th><th>فشلت</th></tr>' + a.channels.map(c => '<tr><td>' + (CH[c.channel] || c.channel) + '</td><td>' + c.total + '</td><td>' + c.reached + '</td><td>' + c.delivered + '</td><td>' + c.failed + '</td></tr>').join('') + '</table><small>القناة اليدوية لا تُحتسب «سُلّمت» لأن التسليم لا يمكن إثباته.</small>' : '')
      + (a.days.length ? '<h4>النشاط اليومي</h4><table><tr><th>اليوم</th><th>أُرسلت</th><th>ردود</th><th>حضور</th></tr>' + a.days.map(d => '<tr><td>' + d.date + '</td>' + [d.sent, d.responded, d.checkedIn].map(v => '<td><span style="display:inline-block;height:8px;border-radius:4px;background:var(--gold,#c9a24d);width:' + Math.round(v / mx * 90) + 'px"></span> ' + v + '</td>').join('') + '</tr>').join('') + '</table>' : '');
    const go = $('#rm-go'); if (go) go.onclick = async () => { if (!confirm('إرسال تذكير إلى ' + r.eligible + ' من المدعوين الذين لم يردّوا؟')) return; go.disabled = true; if (await act(() => api('/api/events/' + eventId + '/reminders', 'POST'), 'جارٍ إرسال التذكير')) deliveries(); automation(); };
  }
  // ---------- RSVP and attendance
  const RS = { PENDING_RESPONSE: ['لم يرد', ''], ACCEPTED: ['سيحضر', 'yes'], DECLINED: ['معتذر', 'no'], TENTATIVE: ['ربما', 'warn'], RSVP_EXPIRED: ['انتهت المهلة', 'no'] };
  const AS = { NOT_CHECKED_IN: ['لم يصل', ''], CHECKED_IN: ['حضر', 'yes'], CHECKED_OUT: ['غادر', ''], NO_SHOW: ['لم يحضر', 'no'] };
  const lt = v => v ? new Date(new Date(v).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
  async function responses() {
    const box = $('#rs'); if (!box) return; let d; try { d = await api('/api/events/' + eventId + '/responses'); } catch (x) { box.innerHTML = '<p class="err">' + esc(x.message) + '</p>'; return; }
    const f = d.funnel, st = d.settings, tile = (n, l) => '<div class="stat"><b>' + n + '</b>' + l + '</div>';
    box.innerHTML = '<div class="stats">' + tile(f.invited, 'مدعو') + tile(f.sent, 'أُرسلت') + tile(f.delivered, 'وصلت (بإثبات)') + tile(f.opened, 'فتحوا الدعوة') + tile(f.accepted, 'سيحضرون') + tile(f.tentative, 'ربما') + tile(f.declined, 'معتذرون') + tile(f.pending + f.expired, 'بلا رد') + tile(f.attending_people, 'شخص مؤكد مع المرافقين') + tile(f.people_entered, 'دخلوا فعلياً') + tile(f.no_show, 'لم يحضروا') + '</div>'
      + '<details><summary>قواعد الرد والحضور</summary><div class="row"><label class="f">آخر موعد للرد<input type="datetime-local" id="s-dl" value="' + lt(st.rsvp_deadline) + '"></label><label class="f">إغلاق الحضور (بعده يُعدّ الغائب «لم يحضر»)<input type="datetime-local" id="s-co" value="' + lt(st.attendance_cutoff) + '"></label><label class="f">تذكير تلقائي قبل المهلة بـ (ساعات، فارغ = بدون)<input type="number" min="1" max="720" id="s-rh" value="' + (st.rsvp_reminder_hours || '') + '"></label></div>'
      + '<label class="sw"><input type="checkbox" id="s-tt"' + (st.rsvp_tentative ? ' checked' : '') + '><span class="knob"></span><span><b>السماح بالرد «ربما»</b></span></label><label class="sw"><input type="checkbox" id="s-ck"' + (st.checkout_enabled ? ' checked' : '') + '><span class="knob"></span><span><b>تسجيل الخروج عند البوابة</b></span></label><label class="sw"><input type="checkbox" id="s-re"' + (st.reentry_allowed ? ' checked' : '') + '><span class="knob"></span><span><b>السماح بإعادة الدخول</b></span></label><div class="bar"><button class="btn dark sm" id="s-save">حفظ القواعد</button></div></details>'
      + '<div style="max-height:420px;overflow:auto"><table><tr><th>الضيف</th><th>الرد</th><th>مرافقون</th><th>الحضور</th><th>دخل</th><th>تهنئة</th><th></th></tr>' + d.rows.map(x => '<tr><td>' + esc(x.name) + (x.opened_at ? ' <small>👁</small>' : '') + '</td><td><span class="badge ' + RS[x.rsvp_status][1] + '">' + RS[x.rsvp_status][0] + '</span></td><td>' + (x.rsvp_status === 'ACCEPTED' || x.rsvp_status === 'TENTATIVE' ? x.rsvp_companions : '') + '</td><td><span class="badge ' + AS[x.attendance_status][1] + '">' + AS[x.attendance_status][0] + '</span></td><td>' + x.entered + '</td><td><small>' + esc(x.wish || '') + '</small></td><td><button class="btn out sm" data-bh="' + x.id + '">رد نيابةً</button> <button class="btn out sm" data-ad="' + x.id + '">إدخال يدوي</button></td></tr>').join('') + '</table></div>'
      + '<p><small>الرد والحضور حالتان مستقلتان: يمكن إدخال من اعتذر، وقد لا يحضر من أكّد. «رد نيابةً» و«إدخال يدوي» يُسجَّلان باسمك مع السبب.</small></p>';
    $('#s-save').onclick = async () => { const v = id => $(id).value ? new Date($(id).value).toISOString() : null; if (await act(() => api('/api/events/' + eventId + '/rsvp-settings', 'PUT', { rsvpDeadline: v('#s-dl'), attendanceCutoff: v('#s-co'), rsvpTentative: $('#s-tt').checked, checkoutEnabled: $('#s-ck').checked, reentryAllowed: $('#s-re').checked, rsvpReminderHours: $('#s-rh').value || null }), 'حُفظت القواعد')) responses(); };
    box.querySelectorAll('[data-bh]').forEach(b => b.onclick = () => { const x = d.rows.find(y => y.id === +b.dataset.bh);
      modal('تسجيل رد «' + esc(x.name) + '» نيابةً عنه', '<label class="f">الرد<select name="rsvp"><option value="yes">سيحضر</option><option value="maybe">ربما</option><option value="no">معتذر</option></select></label><label class="f">عدد المرافقين<input name="companions" type="number" min="0" max="' + x.max_companions + '" value="0"></label><label class="f">السبب (مثلاً: اتصل بي)<input name="reason"></label>',
        async m => { const body = Object.fromEntries([...m.querySelectorAll('[name]')].map(i => [i.name, i.value])); if (!await act(() => api('/api/guest-invitations/' + x.id + '/rsvp', 'POST', body), 'سُجّل الرد')) return false; responses(); return true; }); });
    box.querySelectorAll('[data-ad]').forEach(b => b.onclick = () => { const x = d.rows.find(y => y.id === +b.dataset.ad);
      modal('إدخال «' + esc(x.name) + '» يدوياً', '<label class="f">عدد الداخلين<input name="count" type="number" min="1" max="' + (x.max_companions + 1) + '" value="1"></label><label class="f">السبب (مثلاً: فقد هاتفه)<input name="reason"></label>',
        async m => { const body = Object.fromEntries([...m.querySelectorAll('[name]')].map(i => [i.name, i.value])); if (!await act(() => api('/api/guest-invitations/' + x.id + '/admit', 'POST', body), 'سُجّل الدخول')) return false; responses(); return true; }); });
  }
  load();
})();
