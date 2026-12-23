const qs = new URLSearchParams(location.search), plan = qs.get('plan') || 'qr_whatsapp';
const names = { free: 'الباقة المجانية', whatsapp: 'واتساب فقط', qr_whatsapp: 'واتساب + باركود', system: 'نظام البوابة فقط' };
// The form follows the occasion family: private & social occasions vs events & conferences.
const SUB = {
  private: [['wedding', 'حفل زفاف'], ['engagement', 'خطوبة'], ['graduation', 'حفل تخرج'], ['newborn', 'استقبال مولود'], ['birthday', 'عيد ميلاد'], ['national', 'اليوم الوطني'], ['family', 'تجمع عائلي'], ['other', 'مناسبة أخرى']],
  event: [['conference', 'مؤتمر'], ['summit', 'ملتقى / قمة'], ['workshop', 'ورشة عمل / منتدى'], ['exhibition', 'معرض'], ['launch', 'إطلاق منتج أو مشروع'], ['gala', 'حفل عشاء رسمي'], ['other', 'فعالية أخرى']],
};
// [key, label, type, goes to: 'top' = event column, 'd' = details]
const SPEC = {
  private: [['title', 'اسم المناسبة (مثال: زفاف فيصل ونورة)', 'text', 'top'], ['host_names', 'أسماء أصحاب الدعوة', 'text', 'top'], ['date', 'تاريخ المناسبة', 'date', 'top'], ['time', 'الوقت (مثال: ٨:٠٠ مساءً)', 'text', 'd'],
    ['venue', 'القاعة / المكان', 'text', 'top'], ['map_url', 'رابط خرائط قوقل', 'text', 'top'], ['dress_code', 'الزي المطلوب (اختياري)', 'text', 'd'], ['message', 'نص الدعوة (اختياري)', 'area', 'top']],
  event: [['title', 'اسم الفعالية (مثال: ملتقى الابتكار ٢٠٢٦)', 'text', 'top'], ['organizer', 'الجهة المنظمة', 'text', 'd'], ['subtitle', 'شعار الفعالية أو محورها', 'text', 'd'], ['date', 'تاريخ الفعالية', 'date', 'top'],
    ['time', 'وقت الفعالية (مثال: ٩:٠٠ ص – ٤:٠٠ م)', 'text', 'd'], ['venue', 'المكان / القاعة', 'text', 'top'], ['map_url', 'رابط خرائط قوقل', 'text', 'top'], ['speakers', 'المتحدثون والضيوف الرئيسيون (اختياري)', 'area', 'd'],
    ['agenda', 'برنامج مختصر — افصل البنود بفاصلة منقوطة ؛ (اختياري)', 'area', 'd'], ['dress_code', 'الزي المطلوب (اختياري)', 'text', 'd'], ['entry_note', 'ملاحظة الدخول (مثال: الدخول بالباركود الشخصي)', 'text', 'd'], ['contact', 'رقم التواصل للاستفسار (اختياري)', 'text', 'd']],
};
// What a chosen card tells us about the occasion: its type and a starting title (the customer completes the names).
const subtypeOf = t => {
  if (!t) return '';
  const s = t.slug || '', c = t.category || '';
  if (t.occasion === 'event') return s.includes('summit') ? 'summit' : { conference: 'conference', workshop: 'workshop', exhibition: 'exhibition', launch: 'launch', gala: 'gala' }[c] || (s.includes('tech') ? 'conference' : 'other');
  if (s.includes('engagement')) return 'engagement';
  if (s === 'birthday') return 'birthday';
  if (s === 'family-gathering') return 'family';
  return { wedding: 'wedding', graduation: 'graduation', newborn: 'newborn', national: 'national' }[c] || 'other';
};
async function init() {
  if (qs.get('pay')) { try { const o = await api('/api/orders/' + qs.get('pay')); return o.status === 'paid' ? location = '/dashboard' : payStep(o.id, o.amount); } catch { return location = '/dashboard'; } }
  const cfg = await api('/api/config');
  if (plan === 'free' && (!cfg.freePackage.available || cfg.freePackage.used)) {
    $('#app').innerHTML = '<p role="status">' + esc(cfg.freePackage.reason) + '</p><a class="btn gold" href="/category/e-invitations#calculator">استعرض الباقات المتاحة</a>';
    return;
  }
  const q = await api(`/api/quote?plan=${plan}&invites=${qs.get('invites') || 150}`);
  // occasion family: ?kind= > the design picked in the gallery > the occasion theme chosen on the site
  let tpl = null; try { tpl = JSON.parse(localStorage.getItem('tpl') || 'null'); } catch {}
  if (tpl && Date.now() - tpl.at > 864e5) tpl = null;
  const tplOcc = tpl ? tpl.occasion || '' : '';
  let kind = [qs.get('kind'), tplOcc, localStorage.getItem('occ')].find(k => k === 'private' || k === 'event') || 'private';
  const vals = { comp: qs.get('comp') };
  if (tpl && tpl.occasion === kind) { vals.subtype = subtypeOf(tpl); const st = SUB[kind].find(x => x[0] === vals.subtype); if (st && st[0] !== 'other') vals.title = st[1]; }
  const tplNote = () => tpl && tpl.occasion === kind ? `<div class="tplpick"><span>التصميم المختار: <b><bdi dir="ltr">${esc(tpl.code || '')}</bdi> · ${esc(tpl.name || '')}</b> — تم نقل نوع المناسبة إلى النموذج.</span> <a href="/designs">تغيير التصميم</a></div>` : '';
  const keep = () => document.querySelectorAll('#frm [data-f]').forEach(i => vals[i.dataset.f] = i.value);
  const draw = () => {
    const f = ([k, label, type]) => type === 'area' ? `<label class="f">${label}<textarea data-f="${k}" rows="2">${esc(vals[k] || '')}</textarea></label>`
      : `<label class="f">${label}<input data-f="${k}" type="${type}" value="${esc(vals[k] || '')}"></label>`;
    const comp = vals.comp != null && vals.comp !== '' ? vals.comp : (kind === 'event' ? 0 : 1);
    $('#frm').innerHTML = `${tplNote()}<div class="kindsw" role="tablist"><button type="button" class="${kind === 'private' ? 'on' : ''}" data-kind="private"><i class="fa-solid fa-ring"></i> مناسبة خاصة</button><button type="button" class="${kind === 'event' ? 'on' : ''}" data-kind="event"><i class="fa-solid fa-people-group"></i> فعالية أو مؤتمر</button></div>
      <label class="f">${kind === 'event' ? 'نوع الفعالية' : 'نوع المناسبة'}<select data-f="subtype">${SUB[kind].map(([k, l]) => `<option value="${k}" ${vals.subtype === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      ${SPEC[kind].map(f).join('')}
      <label class="f">عدد المرافقين الأقصى لكل ضيف<input data-f="comp" type="number" min="0" max="10" value="${comp}"></label>`;
  };
  $('#app').innerHTML = `${plan === 'free' ? '<p class="free-conditions">' + esc(cfg.freePackage.conditions) + '</p>' : ''}<p><b>${names[plan] || plan}</b> · ${q.invites} دعوة · <b>${fmt(q.total)} ر.س</b></p>
  ${cfg.user ? '' : `<h3>تأكيد الهوية (جوال أو بريد إلكتروني)</h3><div id="otp" class="panel"></div>`}
  <h3>بيانات المناسبة</h3><div id="frm"></div>
  <button class="btn dark wide" id="go">${q.total ? 'متابعة للدفع' : 'تفعيل الباقة المجانية'}</button><p id="err" class="err"></p>`;
  draw();
  $('#frm').onclick = e => { const b = e.target.closest('[data-kind]'); if (!b || b.dataset.kind === kind) return; keep(); vals.subtype = ''; if (vals.comp === '' || vals.comp == null || ['0', '1'].includes(String(vals.comp))) vals.comp = null; kind = b.dataset.kind; draw(); };
  if (!cfg.user) { $('#go').disabled = true; otpLogin($('#otp'), { purpose: 'host', onDone: () => { cfg.user = true; authNav(); $('#otp').innerHTML = '<p><span class="badge yes">تم تأكيد الهوية</span></p>'; $('#go').disabled = false; } }); }
  $('#go').onclick = async () => {
    try {
      if (!cfg.user) throw new Error('أكّد رقم جوالك أولاً');
      keep();
      const body = { plan, invites: q.invites, kind, template_id: tpl && tpl.occasion === kind ? tpl.id : undefined, subtype: vals.subtype || SUB[kind][0][0], max_companions: vals.comp != null && vals.comp !== '' ? vals.comp : (kind === 'event' ? 0 : 1), details: {} };
      for (const [k, , , to] of SPEC[kind]) { if (to === 'top') body[k] = vals[k] || ''; else body.details[k] = vals[k] || ''; }
      const ev = await api('/api/events', 'POST', body);
      if (ev.paid) return location = '/dashboard';
      payStep(ev.orderId, q.total);
    } catch (x) { $('#err').textContent = x.message; }
  };
}
init().catch(error => { $('#app').innerHTML = '<p role="alert">' + esc(error.message) + '</p><a class="btn gold" href="/category/e-invitations#calculator">استعرض الباقات المتاحة</a>'; });

// Step 2: choose how to pay (card gateway and/or bank transfer, depending on what the admin enabled)
async function payStep(orderId, total) {
  const o = await api('/api/payment-options'), b = o.bank, box = $('#app');
  box.innerHTML = `<h3>اختر طريقة الدفع</h3><p>المبلغ المستحق: <b>${fmt(total)} ر.س</b></p><div class="pay-opts">
    ${o.card ? '<button class="btn dark wide" id="card">الدفع الإلكتروني (مدى / بطاقات / Apple Pay)</button>' : ''}
    ${b ? `<div class="bankbox"><b>التحويل البنكي</b><dl><dt>البنك</dt><dd>${esc(b.bankName)}</dd><dt>اسم صاحب الحساب</dt><dd>${esc(b.accountName)}</dd><dt>الآيبان</dt><dd dir="ltr">${esc(b.iban)}</dd>${b.accountNumber ? `<dt>رقم الحساب</dt><dd dir="ltr">${esc(b.accountNumber)}</dd>` : ''}</dl>
      <p>${esc(b.instructions)}</p><input id="bs" placeholder="اسم المحوّل"><input id="br" placeholder="رقم العملية / المرجع"><button class="btn gold wide" id="bank">تأكيد التحويل</button></div>` : ''}
    ${!o.card && !b ? '<p>لا توجد طرق دفع مفعّلة حالياً. طلبك محفوظ، وسيتواصل معك فريقنا.</p><a class="btn out" href="/dashboard">لوحة التحكم</a>' : ''}</div><p id="err" class="err"></p>`;
  const fail = x => $('#err').textContent = x.message;
  if ($('#card')) $('#card').onclick = async () => { try { const p = await api(`/api/orders/${orderId}/pay`, 'POST'); location = p.redirect || '/dashboard?pay=ok'; } catch (x) { fail(x); } };
  if ($('#bank')) $('#bank').onclick = async () => { try { await api(`/api/orders/${orderId}/bank-transfer`, 'POST', { sender: $('#bs').value, ref: $('#br').value }); location = '/dashboard?pay=review'; } catch (x) { fail(x); } };
}
