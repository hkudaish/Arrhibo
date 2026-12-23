const A = $('#app');
async function list() {
  const ev = await api('/api/events'), af = await api('/api/me/affiliate');
  const pay = new URLSearchParams(location.search).get('pay');
  A.innerHTML = `${pay ? `<p class="${pay === 'ok' || pay === 'review' ? 'ok' : 'err'}"><b>${{ ok: 'تم الدفع وتفعيل المناسبة ✅', review: 'استلمنا بيانات التحويل، وسيتم تفعيل المناسبة فور مطابقتها واعتمادها.' }[pay] || 'لم تكتمل عملية الدفع. يمكنك إعادة المحاولة.'}</b></p>` : ''}<div class="head"><h2>مرحباً ${esc(D.user.name)}</h2><a class="btn gold" href="/checkout?plan=free">+ مناسبة جديدة</a> <button class="btn out" id="lo">خروج</button></div>
  <div class="grid3">${ev.map(e => `<div class="card"><h3>${esc(e.title)}</h3><p>${esc(e.date)} · ${esc(e.plan)} ${e.paid ? '' : `${e.order_status === 'review' ? '<span class="badge warn">قيد مراجعة التحويل</span>' : `<span class="badge no">بانتظار الدفع</span> <a class="btn gold sm" href="/checkout?pay=${e.order_id}">ادفع الآن</a>`}`}</p>
  <div class="stats"><div class="stat"><b>${e.guests}/${e.quota}</b>ضيوف</div><div class="stat"><b>${e.yes}</b>مؤكد</div><div class="stat"><b>${e.no}</b>معتذر</div><div class="stat"><b>${e.entered}</b>حضر</div></div>
  <button class="btn dark sm" data-o="${e.id}">إدارة الضيوف</button> <a class="btn gold sm" href="/design/${e.id}">تصميم الدعوة</a> <a class="btn out sm" href="/distribute/${e.id}">الإرسال</a></div>`).join('') || '<p>لا توجد مناسبات بعد.</p>'}</div>
  <div id="lk" style="margin-top:20px"></div><div id="mk"></div><div class="panel" style="margin-top:20px"><h3>برنامج الإحالة</h3><p>شارك رابطك واكسب ${af.percent}% من كل طلب مدفوع: <input readonly value="${esc(af.link)}" data-selectall> · المسجلون: ${af.referred} · الأرباح: ${fmt(af.earned)} ر.س</p></div>`;
  home(); orders();
  linkContact($('#lk'), { role: 'host' });
  offers();
  $('#lo').onclick = async () => { await api('/api/auth/logout', 'POST', { role: 'user' }); location = '/'; };
  A.querySelectorAll('[data-o]').forEach(b => b.onclick = () => open(+b.dataset.o));
  A.querySelectorAll('[data-pay]').forEach(b => b.onclick = async () => { try { const p = await api(`/api/orders/${b.dataset.pay}/pay`, 'POST'); location = p.redirect || '/dashboard?pay=ok'; } catch (x) { alert(x.message); } });
}
// The customer's own choice about promotional messages
async function offers() {
  let m; try { m = await api('/api/me/marketing'); } catch { return; }
  const el = $('#mk'); el.innerHTML = `<label class="agree panel"><input type="checkbox" ${m.subscribed ? 'checked' : ''}> أوافق على استلام العروض والرسائل الترويجية</label>`;
  const box = el.querySelector('input');
  box.onchange = async () => { box.disabled = true; try { box.checked = (await api('/api/me/marketing', 'POST', { subscribed: box.checked })).subscribed; } catch (x) { box.checked = !box.checked; alert(x.message); } box.disabled = false; };
}
// Attention items, notifications and the invitation funnel across all of the owner's events (one call: /api/me/dashboard)
async function home() {
  let d; try { d = await api('/api/me/dashboard'); } catch { return; }
  const ns = await api('/api/me/notifications').catch(() => []), href = a => a.kind === 'approval' ? '/design/' + a.eventId : '/distribute/' + a.eventId;
  const rows = d.events.filter(e => e.invited), when = v => new Date(v).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' });
  const html = (d.attention.length ? '<div class="panel"><h3>يحتاج انتباهك</h3>' + d.attention.map(a => '<p><a href="' + href(a) + '">' + esc(a.text) + '</a></p>').join('') + '</div>' : '')
    + (ns.length ? '<div class="panel"><h3>الإشعارات' + (d.unread ? ' <span class="badge warn">' + d.unread + ' جديد</span>' : '') + '</h3>' + ns.slice(0, 6).map(n => '<p' + (n.read_at ? ' style="opacity:.6"' : '') + '>' + esc(n.text) + ' <small>' + when(n.created_at) + '</small></p>').join('') + (d.unread ? '<button class="btn out sm" id="nread">تعليم الكل كمقروء</button>' : '') + '</div>' : '')
    + (rows.length ? '<div class="panel"><h3>ملخص الدعوات</h3><div style="overflow:auto"><table><tr><th>المناسبة</th><th>المدعوون</th><th>أُرسلت</th><th>وصلت</th><th>فُتحت</th><th>سيحضرون</th><th>معتذرون</th><th>بلا رد</th><th>حضروا</th></tr>' + rows.map(e => '<tr><td><a href="/distribute/' + e.id + '">' + esc(e.title) + '</a></td><td>' + e.invited + '</td><td>' + e.sent + '</td><td>' + e.delivered + '</td><td>' + e.opened + '</td><td>' + e.accepted + '</td><td>' + e.declined + '</td><td>' + e.noReply + '</td><td>' + e.attended + '</td></tr>').join('') + '</table></div></div>' : '');
  if (!html) return; A.insertAdjacentHTML('afterbegin', '<div id="home">' + html + '</div>');
  const b = $('#nread'); if (b) b.onclick = async () => { await api('/api/me/notifications/read', 'POST'); $('#home').remove(); home(); };
}
async function open(id) {
  const { event: e, guests, base, templates, waAuto, card } = await api(`/api/events/${id}/guests`);
  const WAB = { sent: ['أُرسلت', ''], delivered: ['استلمها', 'yes'], read: ['قرأها', 'yes'], failed: ['فشل', 'no'] };
  const waState = g => g.wa_status ? `<span class="badge ${WAB[g.wa_status][1]}" title="${esc(g.wa_error || '')}">${WAB[g.wa_status][0]}</span>` : (g.sent ? '<small>يدوي ✓</small>' : '');
  const link = g => `${base}/g/${g.token}`;
  const fill = (t, g) => t.replace(/\{name\}/g, g.name).replace(/\{event\}/g, e.title).replace(/\{date\}/g, e.date).replace(/\{link\}/g, link(g));
  const wa = g => `https://wa.me/${g.phone}?text=${encodeURIComponent(fill(templates.invite, g))}`;
  A.innerHTML = `<button class="btn out sm" id="back">← رجوع</button><h2>${esc(e.title)}</h2>
  ${e.paid ? '' : '<p class="err">المناسبة بانتظار الدفع، لا يمكن إضافة ضيوف قبل التفعيل.</p>'}
  <p>رابط ماسح البوابة (شاركه مع المشرفين): <input readonly value="${esc(base)}/scan/${esc(e.gate_token)}" data-selectall> <a class="btn out sm" href="/print/${e.id}" target="_blank">طباعة البطاقات</a></p>
  <div class="bar"><input id="gn" placeholder="اسم الضيف"><input id="gp" placeholder="الجوال" inputmode="tel"><input id="gc" type="number" min="0" max="${e.max_companions}" value="0" style="max-width:90px" title="مرافقون"><button class="btn dark" id="add">إضافة</button></div>
  ${waAuto ? `<div class="panel"><b>الإرسال الآلي عبر واتساب الرسمي</b> <button class="btn gold" id="autosend">إرسال الدعوات لمن لم تصلهم</button> <small id="autostat"></small></div>` : ''}
  <div class="panel"><b>كرت الدعوة (التصميم)</b> <small>يظهر للضيف في صفحة بطاقته · PNG/JPG/WEBP حتى 3 ميجابايت</small><div class="bar">${card ? `<img class="cardprev" src="/api/events/${id}/card?t=${Date.now()}" alt="">` : ''}<input type="file" id="cardfile" accept="image/png,image/jpeg,image/webp">${card ? '<button class="btn out sm" id="cardrm">حذف</button>' : ''}</div></div>
  <details><summary>إضافة دفعة (سطر لكل ضيف: الاسم, الجوال, المرافقون)</summary><textarea id="bulk" rows="5"></textarea><button class="btn out" id="bk">استيراد</button></details><p id="err" class="err"></p>
  <table><tr><th>الاسم</th><th>الجوال</th><th>مرافقون</th><th>الحضور</th><th>واتساب</th><th>تهنئة</th><th></th></tr>${guests.map(g => `<tr><td>${esc(g.name)}</td><td>${esc(g.phone)}</td><td>${g.companions}</td><td><span class="badge ${g.rsvp}">${{ pending: 'بانتظار', yes: 'مؤكد', no: 'معتذر' }[g.rsvp]}</span> ${g.entered ? '· دخل' : ''}</td><td>${waState(g)}</td><td>${esc(g.wish || '')}</td>
  <td>${g.phone ? `<a class="btn gold sm" target="_blank" data-s="${g.id}" href="${esc(wa(g))}">${g.sent ? 'إعادة' : 'واتساب'}</a>` : ''} <button class="btn out sm" data-d="${g.id}">حذف</button></td></tr>`).join('')}</table>`;
  const add = async arr => { try { await api(`/api/events/${id}/guests`, 'POST', { guests: arr }); open(id); } catch (x) { $('#err').textContent = x.message; } };
  if ($('#autosend')) $('#autosend').onclick = async () => {
    const b = $('#autosend'); b.disabled = true; let tot = { sent: 0, failed: 0 };
    try { for (let i = 0; i < 50; i++) { const r = await api(`/api/events/${id}/send-whatsapp`, 'POST', {}); tot.sent += r.sent; tot.failed += r.failed; $('#autostat').textContent = `أُرسلت ${tot.sent} · فشلت ${tot.failed} · المتبقي ${r.remaining}`; if (!r.remaining || (!r.sent && !r.failed)) break; if (!r.sent) break; } }
    catch (x) { $('#err').textContent = x.message; } open(id); };
  if ($('#cardfile')) $('#cardfile').onchange = async ev => { const f = ev.target.files[0]; if (!f) return; if (f.size > 3 * 1048576) return $('#err').textContent = 'الحد الأقصى 3 ميجابايت';
    const r = await fetch(`/api/events/${id}/card`, { method: 'PUT', headers: { 'Content-Type': f.type }, body: f }); if (r.ok) open(id); else $('#err').textContent = (await r.json().catch(() => ({}))).error || 'فشل الرفع'; };
  if ($('#cardrm')) $('#cardrm').onclick = async () => { await api(`/api/events/${id}/card`, 'DELETE'); open(id); };
  $('#back').onclick = list; $('#add').onclick = () => add([{ name: $('#gn').value, phone: $('#gp').value, companions: $('#gc').value }]);
  $('#bk').onclick = () => add($('#bulk').value.split('\n').map(l => l.split(/[,،\t]/).map(s => s.trim())).filter(c => c[0]).map(c => ({ name: c[0], phone: c[1], companions: c[2] })));
  A.querySelectorAll('[data-d]').forEach(b => b.onclick = async () => { await api('/api/guests/' + b.dataset.d, 'DELETE'); open(id); });
  A.querySelectorAll('[data-s]').forEach(b => b.addEventListener('click', () => api(`/api/guests/${b.dataset.s}/sent`, 'POST')));
}
list();

// «طلباتي»: every request from its first click (before payment) with its stage, progress and what is asked of the customer
async function orders() {
  let rows; try { rows = await api('/api/my/cases'); } catch { return; }
  if (!rows.length) return;
  const box = document.createElement('div'); box.id = 'mycases'; A.insertAdjacentElement('afterbegin', box);
  const toast = (m, bad) => { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 3000); };
  const draw = () => {
    box.innerHTML = `<div class="panel"><h3>طلباتي وتتبّعها</h3><table><tr><th>الطلب</th><th>المرحلة</th><th>التقدم</th><th>المطلوب</th><th></th></tr>${rows.map(c => `<tr class="${c.waiting ? 'late' : ''}"><td><b>${esc(c.ref)}</b><br><small>${orderView.KIND[c.kind] || ''}</small></td><td><span class="badge ${c.status === 'completed' ? 'yes' : c.status === 'cancelled' ? 'no' : 'warn'}">${esc(c.stageLabel)}</span></td><td style="min-width:90px">${orderView.bar(c.progress)}</td><td><small>${c.waiting ? esc(c.nextAction || '') : '—'}</small></td><td><button class="btn out sm" data-oc="${c.id}">التفاصيل</button></td></tr>`).join('')}</table><div id="ocd"></div></div>`;
  };
  const show = async id => { const d = await api('/api/my/cases/' + id); $('#ocd').innerHTML = orderView.detail(d, true); orderView.bind($('#ocd'), id, async () => { rows = await api('/api/my/cases'); draw(); show(id); }, toast); $('#ocd').scrollIntoView({ behavior: 'smooth' }); };
  draw(); box.onclick = e => { const b = e.target.closest('[data-oc]'); if (b) show(+b.dataset.oc); };
}
