// Partner portal: sign in / register, then edit service details. Media (photos, video, audio) is managed by public/media-admin.js.
(async () => {
  const A = $('#app'), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const toast = (m, bad) => { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 3000); };

  // ---------- sign in / register
  async function authView() {
    const cats = await fetch('/api/vendor/categories').then(r => r.json());
    A.innerHTML = `<div class="narrow"><div class="head"><span class="pill">بوابة الشركاء</span><h2>اعرض خدماتك لآلاف العملاء</h2><p>أدخل رقم جوالك أو بريدك الإلكتروني لنرسل لك رمز التحقق. إن كان نشاطك جديداً سنسجّله بعد التحقق، ويُعتمد من الإدارة قبل ظهوره في الدليل.</p></div><div id="otp" class="panel"></div></div>`;
    otpLogin($('#otp'), { purpose: 'vendor', categories: cats, onDone: () => location.reload() });
  }

  // ---------- dashboard
  let me;
  try { me = await api('/api/vendor/me'); } catch { return authView(); }
  let { vendor: v, categories } = me, pk = (v.packages || []).slice(), cp = { ...(v.calc || {}) };
  const mediaEl = document.createElement('div');                 // kept across redraws, so files waiting for upload are not lost
  let mediaStarted = false;
  let acc = await api('/api/vendor/account'), notes = await api('/api/vendor/notifications').catch(() => []);
  // ---------- account status, registration request (services + documents) and notifications
  const STATUS_HELP = {
    draft: 'أكمل بياناتك، واختر خدماتك، وارفع مستنداتك، ثم أرسل الطلب للمراجعة.', pending_review: 'استلمنا طلبك، وهو بانتظار المراجعة.', needs_info: 'يلزم استكمال بعض البيانات ثم إعادة الإرسال.',
    pending_approval: 'تمت مراجعة طلبك، وهو بانتظار الاعتماد النهائي.', approved: 'حسابك معتمد ومنشور.', rejected: 'لم يُقبل طلب التسجيل.', suspended: 'حسابك موقوف مؤقتاً، ولا يظهر للعملاء.', inactive: 'حسابك غير نشط.' };
  const may = area => acc.status === 'approved' && (!acc.perms || acc.perms.includes(area));
  function accountPanel() {
    const open = !['rejected', 'inactive'].includes(acc.status), editable = ['draft', 'needs_info'].includes(acc.status), unread = notes.filter(n => !n.read_at).length;
    const chosen = acc.requested_services, shown = acc.services.filter(s => open || chosen.includes(s.id));
    return `<div class="panel" id="account"><h3>حالة الحساب: <span class="badge ${acc.status === 'approved' ? 'yes' : ['rejected', 'suspended', 'inactive'].includes(acc.status) ? 'no' : 'warn'}">${esc(acc.statusLabel)}</span></h3>
      <p>${STATUS_HELP[acc.status] || ''}</p>${acc.status_note ? `<p class="err"><b>ملاحظة الإدارة:</b> <span data-notr>${esc(acc.status_note)}</span></p>` : ''}
      <h4>الخدمات التي أرغب بتقديمها</h4><div class="permgrid"><fieldset>${shown.map(s => `<label><input type="checkbox" name="vsvc" value="${s.id}" ${chosen.includes(s.id) ? 'checked' : ''} ${open ? '' : 'disabled'}> <span>${esc(s.name)}</span></label>`).join('')}</fieldset></div>
      ${acc.allowed_services ? `<p class="hint">المعتمد لك الآن: ${acc.services.filter(s => acc.allowed_services.includes(s.id)).map(s => `<span class="tag">${esc(s.name)}</span>`).join(' ')}</p>` : ''}
      ${open ? '<button type="button" class="btn out sm" id="svcsave">حفظ الخدمات</button>' : ''}
      <h4>المستندات <small>(سجل تجاري أو وثيقة عمل حر أو هوية — PDF أو صورة، حتى 3 م.ب)</small></h4>
      ${acc.documents.map(d => `<p><a href="/vdoc/${d.id}" target="_blank" rel="noopener" data-notr>${esc(d.name)}</a> <small>${(d.size / 1024).toFixed(0)} ك.ب</small> ${editable ? `<button type="button" class="btn out sm" data-docdel="${d.id}">حذف</button>` : ''}</p>`).join('') || '<p>لم ترفع مستندات بعد.</p>'}
      ${open && acc.documents.length < acc.limits.documents ? '<label class="btn out sm up">+ رفع مستند<input type="file" id="docup" accept="application/pdf,image/jpeg,image/png,image/webp" hidden></label>' : ''}
      ${acc.canSubmit ? '<p><button type="button" class="btn dark" id="submitreq">إرسال طلب التسجيل للمراجعة</button></p>' : ''}
      <details id="vnotes"><summary><span>الإشعارات</span>${unread ? ` <span class="badge no">${unread}</span>` : ''}</summary>${notes.map(n => `<p>${n.read_at ? '' : '<span class="badge warn">جديد</span> '}${esc(n.text)}</p>`).join('') || '<p>لا إشعارات.</p>'}</details></div>`;
  }
  async function reloadAccount() { acc = await api('/api/vendor/account'); notes = await api('/api/vendor/notifications').catch(() => []); syncPk(); Object.assign(v, collect()); v.status = acc.status; draw(); }
  function wireAccount() {
    const attempt = async (fn, ok) => { try { await fn(); toast(ok); await reloadAccount(); } catch (x) { toast(x.message, true); } };
    const services = () => api('/api/vendor/services', 'PUT', { ids: $$('[name=vsvc]:checked').map(i => +i.value) });
    if ($('#svcsave')) $('#svcsave').onclick = () => attempt(services, 'تم الحفظ');
    $$('[data-docdel]').forEach(b => b.onclick = () => { if (confirm('حذف هذا الملف؟')) attempt(() => api('/api/vendor/documents/' + b.dataset.docdel, 'DELETE'), 'تم الحذف'); });
    if ($('#docup')) $('#docup').onchange = e => { const f = e.target.files[0]; if (f) attempt(async () => {
      const blob = f.type === 'application/pdf' ? f : await MediaTools.toWebp(f, 2.5 * 1024 * 1024);
      const r = await fetch('/api/vendor/documents?name=' + encodeURIComponent(f.name), { method: 'PUT', headers: { 'Content-Type': blob.type || f.type }, body: blob });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'فشل الرفع');
    }, 'تم رفع المستند'); };
    if ($('#submitreq')) $('#submitreq').onclick = () => attempt(async () => {
      await api('/api/vendor/me', 'PUT', { ...collect(), packages: pk, calc: cp });        // send what is on the screen with the request
      await services(); await api('/api/vendor/submit', 'POST', {});
    }, 'أُرسل طلبك للمراجعة');
    $('#vnotes').ontoggle = e => { if (e.target.open && notes.some(n => !n.read_at)) api('/api/vendor/notifications/read', 'POST', {}).catch(() => {}); };
  }
  // smart-calculator prices: one input per template item (empty = hidden from visitors)
  const tplFor = slug => me.calcTemplates[slug] || me.calcTemplates[v.category];
  function cpRows(slug) {
    const tpl = tplFor(slug), inp = (k, label, hint) => `<label class="f">${esc(label)} <small>${esc(hint)}</small><input type="number" min="0" step="any" data-cp="${k}" value="${cp[k] ?? ''}" placeholder="فارغ = لا يظهر"></label>`;
    const flat = tpl.items.filter(i => i.t !== 'opt').map(i => inp(i.k, i.label, i.t === 'base' ? '(سعر ثابت)' : i.t === 'qty' ? `(${i.priceLabel || 'لكل ' + i.unit})` : `(${i.priceLabel || 'إضافة اختيارية'})`)).join('');
    const opts = tpl.items.filter(i => i.t === 'opt').map(i => `<p class="cpg">${esc(i.label)} <small>— يختار العميل واحداً${i.priceLabel ? ' · ' + esc(i.priceLabel) : ''}</small></p><div class="grid4">${i.choices.map(c => inp(i.k + '.' + c.k, c.label, '')).join('')}</div>`).join('');
    return `${opts}${flat ? `<div class="grid4">${flat}</div>` : ''}`;
  }
  const fld = (k, label, type = 'text', extra = '') => `<label class="f">${label}<input data-k="${k}" type="${type}" value="${esc(v[k] ?? '')}" ${extra}></label>`;
  const area = (k, label, rows = 4, ph = '') => `<label class="f">${label}<textarea data-k="${k}" rows="${rows}" placeholder="${esc(ph)}">${esc(v[k] ?? '')}</textarea></label>`;
  function pkRows() { return pk.map((p, i) => `<div class="pkrow"><input data-pk="name" data-i="${i}" placeholder="اسم الباقة" value="${esc(p.name)}"><input data-pk="price" data-i="${i}" type="number" min="0" placeholder="السعر ر.س" value="${p.price ?? ''}"><input data-pk="desc" data-i="${i}" placeholder="ماذا تشمل؟" value="${esc(p.desc)}"><button type="button" class="btn out sm" data-rm="${i}">حذف</button></div>`).join(''); }

  function draw() {
    const pending = acc.status !== 'approved';
    A.innerHTML = `<div class="head" style="text-align:start"><h2>${esc(v.name)}</h2>
      <p>${pending ? 'جهّز ملفك بالصور والأسعار، وسيظهر في الدليل بعد الاعتماد.' : ''}
      <a class="btn out sm" href="/vendors/${v.id}" target="_blank" rel="noopener">${pending ? 'معاينة صفحتي' : 'عرض صفحتي'}</a> <button class="btn out sm" id="lo">خروج</button></p></div>
    ${accountPanel()}
    <div class="panel" id="info"><h3>بيانات الخدمة</h3><div class="grid4">${fld('name', 'اسم النشاط')}
      <label class="f">التصنيف<select data-k="category">${categories.map(c => `<option value="${esc(c.slug)}" ${c.slug === v.category ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label>
      ${fld('city', 'المدينة')}${fld('phone', 'جوال واتساب', 'text', 'dir="ltr"')}${fld('service_area', 'مناطق الخدمة (مثال: الرياض وجدة)')}${fld('instagram', 'حساب انستغرام (اختياري)', 'text', 'dir="ltr" placeholder="@name"')}</div>
      ${area('about', 'وصف الخدمة وما يميزك', 5, 'اكتب نبذة عن عملك، سنوات الخبرة، أسلوبك…')}
      <h4>التسعير والتجهيز</h4><div class="grid4">${fld('price_from', 'السعر يبدأ من (ر.س)', 'number', 'min="0"')}${fld('price_to', 'إلى (ر.س) — اختياري', 'number', 'min="0"')}${fld('price_unit', 'وحدة السعر (مثال: للحفل، للقطعة، للساعة)')}
      ${fld('lead_days', 'مدة التجهيز من تاريخ الحجز (بالأيام)', 'number', 'min="0" max="730"')}${fld('deposit_pct', 'نسبة العربون % — اختياري', 'number', 'min="0" max="100"')}</div>
      ${area('price_note', 'ملاحظات السعر (ما يشمله وما لا يشمله)', 3, 'مثال: السعر لا يشمل النقل خارج المدينة')}
      <h4>أسعار الحاسبة الذكية</h4><p class="hint">تظهر في صفحتك حاسبة يختار فيها العميل ما يناسبه ويرى التكلفة التقديرية فوراً، ثم يراسلك بالتفاصيل عبر واتساب. أدخل سعرك لكل بند بالريال، والبند الفارغ لا يظهر للعميل.</p><div id="cps">${cpRows(v.category)}</div>
      <h4>الباقات <small>(حتى 6)</small></h4><div id="pks">${pkRows()}</div>${pk.length < 6 ? '<button type="button" class="btn out sm" id="pkadd">+ إضافة باقة</button>' : ''}
      ${area('terms', 'الشروط وسياسة الإلغاء والتعديل', 3, 'مثال: لا يُسترد العربون بعد بدء التنفيذ')}
      <button class="btn dark" id="save">حفظ البيانات</button></div>
    <div class="panel" id="vmediapanel"><h3>الأعمال والمرفقات</h3><p class="hint">الصورة الرئيسية هي غلاف بطاقتك في الدليل. أبقِ الصفحة ظاهرة أثناء ضغط الفيديو أو الصوت.</p></div>`;
    $('#vmediapanel').append(mediaEl);
    if (!mediaStarted) { mediaStarted = true; MediaManager(mediaEl, { base: '/api/vendor', entity: 'vendor', id: v.id }); }

    $('#info [data-k=category]').onchange = e => { syncPk(); $('#cps').innerHTML = cpRows(e.target.value); };
    $('#lo').onclick = async () => { await api('/api/auth/logout', 'POST', { role: 'vendor' }); location.reload(); };
    if ($('#pkadd')) $('#pkadd').onclick = () => { syncPk(); const s = collect(); Object.assign(v, s); pk.push({ name: '', price: null, desc: '' }); draw(); };
    $$('[data-rm]').forEach(b => b.onclick = () => { syncPk(); Object.assign(v, collect()); pk.splice(+b.dataset.rm, 1); draw(); });
    $('#save').onclick = async () => { syncPk(); try { await api('/api/vendor/me', 'PUT', { ...collect(), packages: pk, calc: cp }); Object.assign(v, collect()); toast('تم حفظ البيانات'); } catch (x) { toast(x.message, true); } };
    wireAccount();
    if (may('offers') || may('card_models')) myOffers();
    if (may('orders')) { myCases(); myFinance(); myScore(); myCompliance(); }
  }

  // ---------- my offers: one independent offer per service (own prices, features, availability, rules) + my bookings
  // الطلبات المسندة: the items of confirmed orders assigned to this supplier, with the next step and the moves a supplier may make
  // settlements (what was paid / is coming) and the disputes on the vendor's own orders, with a reply box
  async function myFinance() {
    let st, dps; try { [st, dps] = await Promise.all([api('/api/vendor/settlements'), api('/api/vendor/disputes?status=open')]); } catch { return; }
    const box = document.createElement('div'); box.className = 'panel'; box.id = 'myfinance'; A.append(box);
    const day = x => x ? new Date(x).toLocaleDateString('ar-SA-u-nu-latn') : '';
    const draw = () => { box.innerHTML = `<h3>المستحقات والتسويات</h3>
      ${st.upcoming.length ? `<p class="hint">بنود قادمة الاستحقاق:</p><table><tr><th>الطلب</th><th>الخدمة</th><th>الاستحقاق</th><th>المبلغ</th></tr>${st.upcoming.map(u => `<tr><td>${esc(u.ref)}</td><td>${esc(u.title)}</td><td>${day(u.dueAt)}</td><td>${fmt(u.amount)} ر.س ${u.direction === 'collect' ? '(عمولة عليك)' : '(لك)'}</td></tr>`).join('')}</table>` : '<p class="hint">لا بنود قادمة الاستحقاق.</p>'}
      ${st.settlements.length ? `<table><tr><th>#</th><th>النوع</th><th>المبلغ</th><th>الحالة</th><th>مرجع التحويل</th></tr>${st.settlements.map(s => `<tr><td>${s.id}</td><td>${esc(s.directionLabel)}</td><td>${fmt(s.total)} ر.س</td><td>${esc(s.statusLabel)}</td><td>${esc(s.bankRef || '')}</td></tr>`).join('')}</table>` : ''}
      <h3>النزاعات المفتوحة على طلباتك (${dps.length})</h3>
      ${dps.length ? `<table><tr><th>الطلب</th><th>الموضوع</th><th>المطلوب</th><th></th></tr>${dps.map(d => `<tr><td>${esc(d.ref)}<br><small>${esc(d.itemTitle || '')}</small></td><td>${esc(d.categoryLabel)}<br><small>${esc(d.description)}</small></td><td>${d.status === 'awaiting_vendor' ? '<b>ردّك مطلوب قبل ' + day(d.vendorDueAt) + '</b>' : esc(d.statusLabel)}${d.vendorOverdue ? ' <span class="badge no">متأخر</span>' : ''}</td><td><button class="btn dark sm" data-reply="${d.id}">رد وإرفاق دليل</button></td></tr>`).join('')}</table>` : '<p class="hint">لا توجد نزاعات مفتوحة.</p>'}`; };
    draw();
    box.onclick = async e => { const b = e.target.closest('[data-reply]'); if (!b) return; const text = prompt('اكتب ردّك على الشكوى'); if (!text) return; const url = prompt('رابط دليل (https) — اختياري') || '';
      try { await api(`/api/vendor/disputes/${b.dataset.reply}/respond`, 'POST', { text, url }); dps = await api('/api/vendor/disputes?status=open'); draw(); } catch (x) { alert(x.message); } };
  }
  // the vendor's own scorecard: the score, how it is made up, and the points that failed
  async function myScore() {
    let r; try { r = await api('/api/vendor/scorecard'); } catch { return; }
    const c = r.scorecard, box = document.createElement('div'); box.className = 'panel'; box.id = 'myscore'; A.append(box);
    const pct = x => x == null ? '—' : x + '٪', w = r.weights;
    box.innerHTML = `<h3>تقييم أدائك</h3><p><b style="font-size:1.6em">${c.score == null ? '—' : c.score}</b> / 100 — ${esc(c.grade)}</p>
      <table><tr><th>جودة الفحوص (${w.quality * 100}٪)</th><th>تقييم العملاء (${w.rating * 100}٪)</th><th>قلة النزاعات (${w.disputes * 100}٪)</th><th>الالتزام (${w.reliability * 100}٪)</th></tr><tr><td>${pct(c.components.quality)}</td><td>${pct(c.components.rating)}</td><td>${pct(c.components.disputes)}</td><td>${pct(c.components.reliability)}</td></tr></table>
      <p class="hint">يُحسب الأداء من فحوص الجودة بعد التسليم (حد النجاح ${r.passMark}٪ وبلا نقطة حرجة فاشلة)، وتقييم العملاء، والنزاعات، وإلغاءاتك وتأخرك عن مهل التنفيذ. المكوّن الذي لا بيانات له لا يدخل الحساب.</p>
      ${r.failures.length ? `<p><b>فحوص لم تُجتَز:</b></p><ul>${r.failures.map(f => `<li>${esc(f.item)}: ${f.failed.map(esc).join('، ')}</li>`).join('')}</ul>` : ''}`;
  }
  // the conversation with the customer of an item, through the platform (contact details are masked for the other side)
  function openThread(item) {
    const mask = document.createElement('div'); mask.className = 'mask'; document.body.append(mask);
    const draw = async note => {
      let t; try { t = await api(`/api/vendor/case-items/${item}/messages`); } catch (x) { mask.remove(); return alert(x.message); }
      mask.innerHTML = `<div class="dlg"><div class="dh"><h3>مراسلة العميل — ${esc(t.title)}</h3><button class="btn out sm" data-x>إغلاق</button></div><div class="db"><p class="hint">تتم المراسلة عبر المنصة. تُخفى أرقام التواصل والروابط والحسابات البنكية، وطلب الدفع أو التواصل خارج المنصة مخالفة لشروط الشراكة تُسجَّل عليك.</p>${t.messages.map(m => `<p><b>${m.side === 'vendor' ? 'أنت' : m.side === 'customer' ? 'العميل' : 'فريق المنصة'}:</b> ${esc(m.body)}</p>`).join('') || '<p class="hint">لا رسائل بعد.</p>'}${note ? `<p class="hint">${esc(note)}</p>` : ''}<div class="row"><input data-t maxlength="2000" style="flex:1"><button class="btn dark sm" data-send>إرسال</button></div></div></div>`;
      mask.querySelector('[data-x]').onclick = () => mask.remove();
      mask.querySelector('[data-send]').onclick = async () => { const body = mask.querySelector('[data-t]').value; if (!body.trim()) return; try { const r = await api(`/api/vendor/case-items/${item}/messages`, 'POST', { body }); await draw(r.flagged ? 'تنبيه: رسالتك تتضمن وسيلة تواصل أو طلب دفع خارج المنصة، أُخفيت عن العميل وسُجّلت للمراجعة.' : ''); } catch (x) { alert(x.message); } };
    };
    return draw('');
  }
  // violations recorded against the vendor, with the right to object, and the signed agreement
  async function myCompliance() {
    let vs; try { vs = await api('/api/vendor/violations'); } catch { return; }
    const box = document.createElement('div'); box.className = 'panel'; box.id = 'mycompliance'; A.append(box);
    const draw = () => { box.innerHTML = `<h3>اتفاقية الشراكة والمخالفات</h3><p><a class="btn out sm" href="/api/vendor/agreement/print" target="_blank" rel="noopener">اتفاقية الشراكة (عرض / طباعة)</a></p>
      ${vs.length ? `<table><tr><th>المخالفة</th><th>الحالة</th><th>القرار</th><th></th></tr>${vs.map(v => `<tr><td>${esc(v.kindLabel)}<br><small>${esc(v.detail || '')}</small></td><td>${esc(v.statusLabel)}</td><td>${v.decidedAt ? esc(v.actionLabel || '') + '<br><small>' + esc(v.decisionNote || '') + '</small>' : '—'}</td><td>${v.objectable ? `<button class="btn out sm" data-obj="${v.id}">اعتراض</button>` : ''}</td></tr>`).join('')}</table><p class="hint">لك الاعتراض خلال ٣ أيام عمل من القرار.</p>` : '<p class="hint">لا مخالفات مسجلة عليك.</p>'}`; };
    draw();
    box.onclick = async e => { const b = e.target.closest('[data-obj]'); if (!b) return; const text = prompt('اكتب أسباب اعتراضك'); if (!text) return; try { await api(`/api/vendor/violations/${b.dataset.obj}/object`, 'POST', { text }); vs = await api('/api/vendor/violations'); draw(); } catch (x) { alert(x.message); } };
  }
  async function myCases() {
    let rows; try { rows = await api('/api/vendor/cases'); } catch { return; }
    const box = document.createElement('div'); box.className = 'panel'; box.id = 'mycases'; A.append(box);
    const MV = { ACKNOWLEDGED: 'تأكيد الاستلام', IN_PRODUCTION: 'بدء التحضير', IN_REVIEW: 'إرسال للمراجعة', DELIVERED: 'تم التسليم', PARTIALLY_DELIVERED: 'تسليم جزئي', SUPPLIER_UNAVAILABLE: 'غير متاح' };
    // the order's value, the platform's commission, what is left for the vendor, who collects and when it is settled
    const feeNote = r => { const f = r.fee; if (!f) return ''; const due = f.dueAt ? new Date(f.dueAt).toLocaleDateString('ar-SA-u-nu-latn') : '';
      return `<br><small>${f.commission > 0 ? `العمولة ${fmt(f.commission)} ر.س (${f.ratePct}٪) · صافي مستحقك ${fmt(f.vendorNet)} ر.س` : 'بلا عمولة'} · ${f.collector === 'vendor' ? 'تحصّل المبلغ من العميل مباشرة' + (f.commission > 0 ? (due ? ' وتسدّد العمولة للمنصة قبل ' + due : ' وتسدّد العمولة للمنصة بعد اكتمال التنفيذ') : '') : 'تحصّل المنصة المبلغ' + (due ? ' وتحوّل مستحقك قبل ' + due : ' وتحوّل مستحقك بعد اكتمال التنفيذ')}</small>`; };
    box.addEventListener('click', e => { const b = e.target.closest('[data-msg]'); if (b) openThread(b.dataset.msg); });
    const late = r => r.overdue ? ' <span class="badge no">متأخر</span>' : '';
    const draw = () => { box.innerHTML = `<h3>الطلبات المسندة إليك (${rows.length})</h3><p class="hint">تظهر هنا البنود بعد تأكيد الطلب واستلام الدفعة المطلوبة من العميل. حدّث حالة كل بند ليتابعها العميل والإدارة.</p>
      <table><tr><th>الطلب</th><th>البند</th><th>العميل</th><th>الحالة</th><th>الموعد</th><th>الخطوة التالية</th><th></th></tr>${rows.map(r => `<tr class="${r.overdue ? 'late' : ''}"><td><b>${esc(r.ref)}</b></td><td>${esc(r.title)}<br><small>${fmt(r.amount)} ر.س</small>${feeNote(r)}<br><button class="btn out sm" data-msg="${r.id}">مراسلة العميل</button></td><td>${esc(r.customer || '')}<br><small dir="ltr">${esc(r.phone || '')}</small></td><td><span class="badge">${esc(r.stageLabel)}</span>${late(r)}</td><td><small>${r.scheduledFor || '—'}</small></td><td><small>${esc(r.nextAction || '')}</small></td>
        <td class="acts">${r.allowed.filter(to => MV[to]).map(to => `<button class="btn ${to === 'SUPPLIER_UNAVAILABLE' ? 'out' : 'dark'} sm" data-mv="${r.id}|${to}">${MV[to]}</button>`).join(' ')}</td></tr>`).join('') || '<tr><td colspan="7">لا توجد طلبات مسندة حالياً.</td></tr>'}</table>`; };
    draw();
    box.onclick = async e => {
      const b = e.target.closest('[data-mv]'); if (!b) return; const [id, to] = b.dataset.mv.split('|'); let reason = '';
      if (to === 'SUPPLIER_UNAVAILABLE') { reason = prompt('سبب عدم التوفر (يصل للإدارة والعميل)'); if (!reason) return; }
      const note = to === 'IN_REVIEW' || to === 'DELIVERED' ? (prompt('ملاحظة للعميل (اختياري)') || '') : '';
      try { await api(`/api/vendor/case-items/${id}/move`, 'POST', { to, reason, note }); rows = await api('/api/vendor/cases'); draw(); } catch (x) { alert(x.message); }
    };
  }
  async function myOffers() {
    if (may('card_models')) { const cmb = document.createElement('div'); cmb.className = 'panel'; cmb.id = 'mymodels'; A.append(cmb); CardModels(cmb, { base: '/api/vendor' }); }
    if (!may('offers')) return;
    const box = document.createElement('div'); box.className = 'panel'; box.id = 'myoffers'; A.append(box);
    let d, bk; try { [d, bk] = await Promise.all([api('/api/vendor/offers'), api('/api/vendor/bookings')]); } catch { return; }
    const ST = { approved: ['معتمد', 'yes'], pending: ['بانتظار الاعتماد', 'warn'], rejected: ['معاد للتعديل', 'no'], disabled: ['موقوف من الإدارة', ''], draft: ['مسودة', ''] };
    const QL = { economy: 'اقتصادي', standard: 'قياسي', premium: 'مميز', luxury: 'فاخر' };
    box.innerHTML = `<h3>عروضي وأسعاري</h3><p class="hint">لكل خدمة تقدّمها عرضٌ مستقل بأسعاره ومميزاته وتوافره، ويظهر للعملاء مقارناً بعروض الآخرين. العروض الجديدة تُراجع من الإدارة قبل ظهورها.</p>
<table><tr><th>العرض</th><th>الخدمة</th><th>الجودة</th><th>الحالة</th><th></th></tr>${d.offers.map(o => { const [t, c] = ST[o.status] || [o.status, '']; return `<tr><td>${esc(o.title)}${o.is_primary ? ' <small>(أساسي)</small>' : ''}</td><td>${esc(o.service_name)}</td><td>${QL[o.quality]}</td>
<td><span class="badge ${c}">${t}</span>${o.is_active ? '' : ' <span class="badge">غير متاح</span>'}${o.priced ? '' : '<br><span class="badge no">بلا أسعار</span> <small>لن يظهر للعملاء قبل تحديد أسعاره</small>'}${o.pending_price ? '<br><span class="badge warn">تعديل السعر بانتظار اعتماد الإدارة</span> <small>السعر الحالي ما زال ساريًا للعملاء</small>' : ''}${o.rejected_price ? `<br><span class="badge no">رُفض تعديل السعر</span> <small>${esc(o.rejected_price.note || '')}</small>` : ''}${o.review_note ? `<br><small>${esc(o.review_note)}</small>` : ''}</td>
<td class="acts"><button class="btn out sm" data-oe="${o.id}">تعديل</button><button class="btn out sm" data-om="${o.id}">الوسائط</button><button class="btn out sm" data-oh="${o.id}">سجل الأسعار</button><button class="btn out sm" data-ot="${o.id}">${o.is_active ? 'إيقاف التوافر' : 'تفعيل التوافر'}</button>${o.is_primary ? '' : `<button class="btn out sm" data-od="${o.id}">حذف</button>`}</td></tr>`; }).join('')}</table>
<button class="btn dark" id="onew">+ عرض جديد في خدمة أخرى أو بمستوى مختلف</button>
${bk.length ? `<h4>حجوزات عروضي</h4><table><tr><th>#</th><th>العميل</th><th>العرض</th><th>المبلغ المثبّت</th><th>الحالة</th></tr>${bk.map(b => `<tr><td>${b.id}</td><td>${esc(b.customer_name)}<br><small dir="ltr">${esc(b.customer_phone)}</small></td><td>${esc(b.service)} — ${esc(b.offer)}<br><small>${esc(b.event_date || '')} ${esc(b.city || '')}</small></td><td>${fmt(b.amount)}</td><td>${esc(b.status)}</td></tr>`).join('')}</table>` : ''}<div id="omodal"></div>`;
    const close = () => { $('#omodal').replaceChildren(); };
    const dlg = (title, o, tpl, onSave) => {
      $('#omodal').innerHTML = `<div class="mask"><div class="dlg"><div class="dh"><h3>${title}</h3><button class="btn out sm" id="ox">إغلاق</button></div><div id="oform"></div><button class="btn dark" id="osave">حفظ</button></div></div>`;
      $('#ox').onclick = close; const get = OfferForm($('#oform'), o, { tpl, admin: false });
      $('#osave').onclick = async () => { try { await onSave(get()); close(); await refresh(); } catch (x) { toast(x.message, true); } };
    };
    $$('[data-oe]').forEach(b => b.onclick = () => { const o = d.offers.find(x => x.id == b.dataset.oe); dlg('تعديل: ' + esc(o.title), o, o.template, async v => { const r = await api('/api/vendor/offers/' + o.id, 'PUT', v); toast(r.pricing_pending ? 'حُفظ طلب تعديل السعر وينتظر اعتماد الإدارة؛ السعر الحالي ما زال ساريًا' : r.pricing_changed ? 'حُفظت — نسخة تسعير جديدة سارية الآن' : 'تم الحفظ'); }); });
    $$('[data-oh]').forEach(b => { b.onclick = async () => { const h = await api(`/api/vendor/offers/${b.dataset.oh}/price-history`), EV = { applied: 'طُبّق', submitted: 'قُدّم للمراجعة', approved: 'اعتُمد', rejected: 'رُفض' };
      $('#omodal').innerHTML = `<div class="mask"><div class="dlg"><div class="dh"><h3>سجل أسعار العرض</h3><button class="btn out sm" id="ox">إغلاق</button></div><div class="db">${h.map(x => `<p><b>${EV[x.event] || x.event}</b> — نسخة ${x.version} — ${esc(x.actor)} — ${new Date(x.at).toLocaleString('ar-SA')}${x.note ? `<br><small>${esc(x.note)}</small>` : ''}<br><small dir="ltr">${esc(JSON.stringify(x.old.rules))} → ${esc(JSON.stringify(x.new.rules))}</small></p>`).join('') || '<p>لا تعديلات مسجلة.</p>'}</div></div></div>`; $('#ox').onclick = close; }; });
    $$('[data-om]').forEach(b => b.onclick = () => { const o = d.offers.find(x => x.id == b.dataset.om); MediaDialog({ base: '/api/vendor', entity: 'offer', id: o.id, title: o.title }); });
    $$('[data-ot]').forEach(b => b.onclick = async () => { await api(`/api/vendor/offers/${b.dataset.ot}/toggle`, 'POST'); await refresh(); });
    $$('[data-od]').forEach(b => b.onclick = async () => { if (!confirm('حذف العرض؟')) return; try { await api('/api/vendor/offers/' + b.dataset.od, 'DELETE'); await refresh(); } catch (x) { toast(x.message, true); } });
    $('#onew').onclick = () => {
      $('#omodal').innerHTML = `<div class="mask"><div class="dlg"><div class="dh"><h3>عرض جديد</h3><button class="btn out sm" id="ox">إغلاق</button></div><label class="f">الخدمة<select id="osvc">${d.services.filter(s => !acc.allowed_services || acc.allowed_services.includes(s.id)).map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><button class="btn dark" id="ogo">متابعة</button></div></div>`;
      $('#ox').onclick = close;
      $('#ogo').onclick = () => { const s = d.services.find(x => x.id == $('#osvc').value); dlg('عرض جديد — ' + esc(s.name), { title: '', quality: 'standard', rules: {}, extras: {}, features: [], availability: [], cities: [] }, s.template, async v => { await api('/api/vendor/offers', 'POST', { ...v, service_id: s.id }); toast('أُرسل للاعتماد'); }); };
    };
  }
  const syncPk = () => {
    $$('[data-pk]').forEach(i => { pk[i.dataset.i][i.dataset.pk] = i.dataset.pk === 'price' ? (i.value === '' ? null : +i.value) : i.value; });
    const next = {}; $$('[data-cp]').forEach(i => { if (i.value !== '') next[i.dataset.cp] = +i.value; });
    if ($('#cps')) cp = next;
  };
  const collect = () => { const o = {}; $$('#info [data-k]').forEach(i => o[i.dataset.k] = i.value); return o; };
  async function refresh() { syncPk(); const saved = collect(); me = await api('/api/vendor/me'); acc = await api('/api/vendor/account'); ({ vendor: v } = me); Object.assign(v, saved); pk = pk.length ? pk : v.packages; draw(); }
  draw();
})();
