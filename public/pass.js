(async () => {
  const t = D.token, d = await api('/api/pass/' + t), e = d.event, g = d.guest, A = $('#app'), R = d.rsvp; // R = null for guests outside the new distribution flow
  const SL = { PENDING_RESPONSE: 'لم تُحدَّد', ACCEPTED: 'مؤكد', DECLINED: 'معتذر', TENTATIVE: 'ربما', RSVP_EXPIRED: 'انتهت مهلة الرد' }, CLS = { PENDING_RESPONSE: 'pending', ACCEPTED: 'yes', DECLINED: 'no', TENTATIVE: 'pending', RSVP_EXPIRED: 'no' };
  let msg = '';
  const rsvpBlock = () => !R ? `<div class="row" style="justify-content:center"><button class="btn dark" data-r="yes">✅ سأحضر</button><button class="btn out" data-r="no">🙏 أعتذر</button></div>
  <p>حالتك: <span class="badge ${g.rsvp}">${{ pending: 'لم تُحدَّد', yes: 'مؤكد', no: 'معتذر' }[g.rsvp]}</span></p>`
    : `${R.deadline ? `<p><small>آخر موعد للرد: ${esc(new Date(R.deadline).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }))}</small></p>` : ''}
  ${R.open && R.status !== 'RSVP_EXPIRED' ? `${R.maxCompanions ? `<label>عدد المرافقين الذين سيحضرون <select id="comp">${Array.from({ length: R.maxCompanions + 1 }, (_, i) => `<option ${i === R.companions ? 'selected' : ''}>${i}</option>`).join('')}</select></label>` : ''}
  <div class="row" style="justify-content:center"><button class="btn dark" data-r="yes">✅ سأحضر</button>${R.tentative ? '<button class="btn out" data-r="maybe">🤔 ربما</button>' : ''}<button class="btn out" data-r="no">🙏 أعتذر</button></div>` : '<p class="err">انتهت مهلة الرد على الدعوة.</p>'}
  <p>حالتك: <span class="badge ${CLS[R.status]}">${SL[R.status]}</span></p>${msg ? `<p class="err">${esc(msg)}</p>` : ''}`;
  const draw = () => A.innerHTML = `<div class="pass">${d.design ? d.design : `${e.card ? `<img class="design" src="/card/${t}" alt="">` : ''}<div class="bism">بسم الله الرحمن الرحيم</div><p>يتشرف ${esc(e.host_names || '')} بدعوتكم لحضور</p><div class="names">${esc(e.title)}</div>
  <p>📅 ${esc(e.date)} · ${esc(e.venue)}</p><p>${esc(e.message || '')}</p>`}${e.map_url ? `<a class="btn out sm" href="${esc(e.map_url)}" target="_blank" rel="noopener">الموقع على الخريطة</a>` : ''}<hr><h3>${esc(g.name)}</h3><p>${g.companions ? `يحق لكم اصطحاب ${g.companions} مرافق` : 'دعوة لفرد واحد'}</p>
  ${g.entered ? '<p class="err"><b>تم استخدام البطاقة</b></p>' : ''}
  ${e.plan === 'whatsapp' ? '' : `<img src="/qr/${t}.svg" alt="QR">`}
  ${rsvpBlock()}
  <textarea id="wish" rows="2" placeholder="اكتب تهنئتك…">${esc(g.wish || '')}</textarea></div>`;
  draw();
  A.onclick = async ev => { const b = ev.target.closest('[data-r]'); if (!b) return; msg = '';
    try { const r = await api(`/api/pass/${t}/rsvp`, 'POST', { rsvp: b.dataset.r, wish: $('#wish').value, companions: $('#comp') ? +$('#comp').value : 0 }); g.wish = $('#wish').value;
      if (R) { R.status = r.status; R.companions = r.companions; } else g.rsvp = b.dataset.r; } catch (x) { msg = x.message; } draw(); };
})();
