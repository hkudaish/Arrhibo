// Admin control panel (tabs). Each tab renders into #pane; data is loaded on demand.
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const STATUS = { paid: ['مدفوع', 'yes'], pending: ['بانتظار الدفع', 'no'], review: ['مراجعة حوالة', 'warn'], cancelled: ['ملغي', ''] };
const PLAN = { free: 'مجانية', whatsapp: 'واتساب', qr_whatsapp: 'واتساب + باركود', system: 'نظام البوابة' };
let TABS = [['overview', 'نظرة عامة'], ['ops', 'العمليات والمتابعة'], ['insights', 'المؤشرات والتنبيهات'], ['orders', 'الطلبات'], ['payments', 'الدفع'], ['pricing', 'الأسعار والميزات'], ['whatsapp', 'رسائل الواتساب'], ['scans', 'سجل البوابات'], ['offers', 'الخدمات والعروض'], ['designs', 'التصاميم'], ['distribution', 'الإرسال'], ['growth', 'النمو والشركاء'], ['content', 'السيو والمحتوى'], ['proof', 'الآراء والشعارات'], ['customers', 'العملاء'], ['vendors', 'الموردون'], ['media', 'الوسائط'], ['users', 'المستخدمون والأدوار'], ['audit', 'السجل الرقابي'], ['fees', 'العمولات والتحصيل'], ['settlements', 'تسويات الموردين'], ['refunds', 'الاسترجاع والتعويض'], ['disputes', 'النزاعات'], ['invoices', 'الفواتير'], ['finance', 'التقارير المالية'], ['changes', 'طلبات التغيير'], ['quality', 'الجودة والتقييم'], ['compliance', 'الامتثال'], ['partners', 'الرسائل والمخالفات'], ['alternates', 'البدلاء وخطط الطوارئ'], ['vendorreviews', 'اعتماد الموردين'], ['legaldrafts', 'إصدارات الشروط'], ['einvoice', 'الفوترة الإلكترونية'], ['security', 'الأمان والمصادقة'], ['settings', 'الإعدادات'], ['contact', 'الرسائل'], ['demo', 'بيانات تجريبية']];
const toast = (m, bad) => { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 2600); };
const act = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok); return r; } catch (x) { toast(x.message, true); } };
const badge = s => { const [t, c] = STATUS[s] || [s, '']; return `<span class="badge ${c}">${t}</span>`; };
const dt = v => v ? new Date(v).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' }) : '';

const A = $('#app');
A.innerHTML = `<div class="head"><h2>لوحة الإدارة</h2><span id="who" class="badge"></span> <button class="btn out sm" id="bell"><span>الإشعارات</span></button> <a class="btn out sm" href="/">الموقع</a> <button class="btn out sm" id="lo">خروج</button></div>
<div id="notes"></div>
<div class="tabs" id="tabs">${TABS.map(([k, t]) => `<button data-t="${k}">${t}</button>`).join('')}</div><div id="pane"></div>`;
$('#lo').onclick = async () => { await api('/api/auth/logout', 'POST', { role: 'admin' }); location = '/admin'; };
$('#tabs').onclick = e => { const b = e.target.closest('button'); if (b) show(b.dataset.t); };
async function show(t) { location.hash = t; $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t)); $('#pane').innerHTML = '<p>جارٍ التحميل…</p>'; await VIEWS[t](); }

// toggle switch + labelled field helpers
const sw = (k, v, label, hint = '') => `<label class="sw"><input type="checkbox" data-k="${k}" ${v ? 'checked' : ''}><span class="knob"></span><span><b>${label}</b>${hint ? `<small>${hint}</small>` : ''}</span></label>`;
const fld = (k, v, label, type = 'text', extra = '') => `<label class="f">${label}<input data-k="${k}" type="${type}" value="${esc(v)}" ${extra}></label>`;
const area = (k, v, label, rows = 4) => `<label class="f">${label}<textarea data-k="${k}" rows="${rows}">${esc(v)}</textarea></label>`;
const collect = root => { const o = {}; $$('[data-k]', root).forEach(i => o[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.value); return o; };
async function saveSettings(root, msg = 'تم الحفظ') { return act(() => api('/api/admin/settings', 'PUT', collect(root)), msg); }

const VIEWS = {
  async settings() { await AdminSettings($('#pane')); },
  async fees() { await AdminFees($('#pane')); },
  async settlements() { await AdminSettlements($('#pane')); },
  async refunds() { await AdminRefunds($('#pane')); },
  async invoices() { await AdminInvoices($('#pane')); },
  async changes() { await AdminChanges($('#pane')); },
  async partners() { await AdminPartners($('#pane')); },
  async alternates() { await AdminAlternates($('#pane')); },
  async vendorreviews() { await AdminVendorReviews($('#pane')); },
  async legaldrafts() { await AdminLegalFlow($('#pane')); },
  async einvoice() { await AdminEinvoice($('#pane')); },
  async quality() { await AdminQuality($('#pane')); },
  async compliance() { await AdminCompliance($('#pane')); },
  async security() { await AdminSecurity($('#pane')); },
  async finance() { await AdminFinance($('#pane')); },
  async disputes() { await AdminDisputes($('#pane')); },
  async contact() {
    const rows = await api('/api/admin/contact'), K = { inquiry: 'استفسار', suggestion: 'مقترح' };
    $('#pane').innerHTML = `<div class="panel"><h3>الرسائل الواردة (اتصل بنا)</h3>${rows.length ? `<table class="tbl"><tr><th>التاريخ</th><th>النوع</th><th>المرسل</th><th>الرسالة</th><th>الحالة</th><th></th></tr>${rows.map(m => `<tr><td>${dt(m.created_at)}</td><td>${K[m.kind] || m.kind}</td><td data-notr>${esc(m.name)}<br><span dir="ltr">${esc(m.contact)}</span></td><td data-notr style="white-space:pre-wrap;text-align:start">${esc(m.message)}</td><td>${m.status === 'done' ? '<span class="badge yes">تمت المعالجة</span>' : '<span class="badge pending">جديدة</span>'}</td>
      <td><button class="btn out sm" data-st="${m.id}" data-v="${m.status === 'done' ? 'new' : 'done'}">${m.status === 'done' ? 'إعادة فتح' : 'تمت المعالجة'}</button> <button class="btn out sm" data-rm="${m.id}">حذف</button></td></tr>`).join('')}</table>` : '<p>لا توجد رسائل بعد.</p>'}</div>`;
    $$('[data-st]').forEach(b => b.onclick = async () => { await act(() => api('/api/admin/contact/' + b.dataset.st, 'PUT', { status: b.dataset.v }), 'تم'); VIEWS.contact(); });
    $$('[data-rm]', $('#pane')).forEach(b => b.onclick = async () => { if (confirm('حذف الرسالة؟')) { await act(() => api('/api/admin/contact/' + b.dataset.rm, 'DELETE'), 'تم الحذف'); VIEWS.contact(); } });
  },
  async ops() { await adminOps(); },
  async insights() {
    const d = await api('/api/admin/insights'), CHN = { whatsapp: 'واتساب', sms: 'SMS', email: 'بريد', manual: 'يدوي' }, tile = (n, l) => '<div class="stat"><b>' + n + '</b>' + l + '</div>', AR = { DRAFT: 'مسودة', SUBMITTED_FOR_REVIEW: 'بانتظار المراجعة', INTERNAL_REVIEW: 'قيد المراجعة', INTERNAL_CHANGES_REQUESTED: 'تعديلات داخلية', AWAITING_CUSTOMER_APPROVAL: 'بانتظار العميل', CUSTOMER_CHANGES_REQUESTED: 'العميل طلب تعديلاً', CUSTOMER_REJECTED: 'رفضه العميل', CUSTOMER_APPROVED: 'معتمد', APPROVAL_REVOKED: 'اعتماد ملغى', NOT_PREPARED: 'غير مهيأ', READY: 'جاهز', SCHEDULED: 'مجدول', QUEUED: 'في الانتظار', SENDING: 'قيد الإرسال', SENT: 'أُرسلت', DELIVERED: 'سُلّمت', FAILED: 'فشلت', RETRYING: 'إعادة محاولة', UNDELIVERABLE: 'تعذّر الإيصال', CANCELLED: 'ملغاة', EXPIRED: 'منتهية', PENDING_RESPONSE: 'لم يرد', ACCEPTED: 'سيحضر', DECLINED: 'معتذر', TENTATIVE: 'ربما', RSVP_EXPIRED: 'انتهت المهلة', NOT_CHECKED_IN: 'لم يصل', CHECKED_IN: 'حضر', CHECKED_OUT: 'غادر', NO_SHOW: 'لم يحضر' }, kv = o => Object.entries(o).map(([k, v]) => '<span class="badge">' + esc(AR[k] || k) + ': ' + v + '</span>').join(' ') || '<small>لا بيانات.</small>';
    const lv = { error: 'no', warn: 'warn' };
    $('#pane').innerHTML = (d.alerts.length ? '<div class="panel"><h3>تنبيهات تشغيلية</h3>' + d.alerts.map(a => '<p><span class="badge ' + lv[a.level] + '">' + (a.level === 'error' ? 'عاجل' : 'تنبيه') + '</span> ' + esc(a.text) + '</p>').join('') + '</div>' : '<div class="panel"><p class="ok">لا توجد تنبيهات — النظام يعمل بشكل طبيعي ✅</p></div>')
      + '<div class="stats big">' + tile(d.events.total, 'مناسبات') + tile(d.events.paid, 'مناسبات مدفوعة') + tile(d.authorizations.active, 'تفويضات إرسال سارية') + tile(d.deliverySuccessRate7d == null ? '—' : d.deliverySuccessRate7d + '%', 'نجاح الإرسال (7 أيام)') + tile(d.queuedOldestSec ? Math.round(d.queuedOldestSec / 60) + ' د' : '0', 'أقدم رسالة في الانتظار') + tile(d.jobs.dead, 'مهام فاشلة نهائياً') + '</div>'
      + '<div class="panel"><h3>القنوات خلال 7 أيام</h3><table><tr><th>القناة</th><th>الرسائل</th><th>وصلت</th><th>سُلّمت بإثبات</th><th>فشلت</th><th>النجاح</th></tr>' + d.channels.map(c => '<tr><td>' + (CHN[c.channel] || c.channel) + '</td><td>' + c.total + '</td><td>' + c.reached + '</td><td>' + c.delivered + '</td><td>' + c.failed + '</td><td>' + (c.successRate == null ? '—' : c.successRate + '%') + '</td></tr>').join('') + '</table>'
      + (d.topErrors.length ? '<h4>أكثر الأخطاء تكراراً</h4><table>' + d.topErrors.map(e => '<tr><td><small>' + esc(e.error) + '</small></td><td>' + e.count + '</td></tr>').join('') + '</table>' : '') + '</div>'
      + '<div class="panel"><h3>الحالات</h3><p><b>اعتماد التصاميم:</b> ' + kv(d.approvals) + '</p><p><b>التسليم:</b> ' + kv(d.deliveries) + '</p><p><b>الرد:</b> ' + kv(d.rsvp) + '</p><p><b>الحضور:</b> ' + kv(d.attendance) + '</p></div>'
      + '<div class="panel"><h3>البنية التشغيلية</h3><p>الأحداث: ' + kv(d.outbox.byStatus) + ' · أقدم حدث معلّق: ' + d.outbox.oldestPendingSec + ' ثانية</p><p>المهام: ' + (d.jobs.byQueue.map(q => '<span class="badge">' + q.queue + '/' + q.status + ': ' + q.c + '</span>').join(' ') || '<small>لا مهام.</small>') + '</p><small>مقاييس للمراقبة الخارجية: <code>/healthz</code> (عام) و<code>/internal/metrics</code> (بمفتاح WORKER_SECRET).</small></div>';
  },
  async distribution() {
    const [rows, s, hl] = await Promise.all([api('/api/admin/distributions'), api('/api/admin/settings'), api('/api/admin/dispatch/health')]);
    const CHN = { whatsapp: 'واتساب', sms: 'SMS', email: 'بريد' }, tot = {}; for (const x of hl.byStatus) tot[x.status] = (tot[x.status] || 0) + Number(x.c);
    const provPanel = `<div class="panel"><h3>مزوّدو الإرسال</h3><table><tr><th>القناة</th><th>المزوّد</th><th>الحالة</th></tr>${Object.entries(hl.providers).map(([ch, p]) => `<tr><td>${CHN[ch]}</td><td>${esc(p.provider)}</td><td>${p.sandbox ? '<span class="badge warn">تجريبي — لا يُرسل فعلياً</span>' : p.configured ? '<span class="badge yes">جاهز</span>' : '<span class="badge no">غير مُعدّ</span>'}</td></tr>`).join('')}</table>
      <p>${Object.entries(tot).map(([k, v]) => `<span class="badge">${k}: ${v}</span>`).join(' ') || '<small>لا رسائل بعد.</small>'}${hl.pendingEvents ? ` <span class="badge warn">إشعارات مزوّد بانتظار المطابقة: ${hl.pendingEvents}</span>` : ''}</p>
      ${hl.recentFailures.length ? `<h4>آخر الإخفاقات</h4><table>${hl.recentFailures.map(f => `<tr><td>#${f.id}</td><td>${CHN[f.channel] || f.channel}</td><td>${f.status}</td><td>${f.attempts}</td><td><small>${esc(f.last_error || '')}</small></td></tr>`).join('')}</table>` : ''}</div>`;
    $('#pane').innerHTML = provPanel + `<div class="panel"><h3>تكلفة الرسائل (للتقدير الذي يراه العميل عند التفويض)</h3><div id="pf" class="row">${fld('channelPriceWhatsapp', s.channelPriceWhatsapp, 'واتساب (ريال/رسالة)', 'number', 'step="0.01" min="0"')}${fld('channelPriceSms', s.channelPriceSms, 'SMS (ريال/رسالة)', 'number', 'step="0.01" min="0"')}${fld('channelPriceEmail', s.channelPriceEmail, 'بريد (ريال/رسالة)', 'number', 'step="0.01" min="0"')}<button class="btn dark" id="pfs">حفظ</button></div></div>
      <div class="panel"><h3>تفويضات الإرسال (${rows.length})</h3><table><tr><th>#</th><th>المناسبة</th><th>العميل</th><th>الحالة</th><th>النمط</th><th>الرسائل</th><th></th></tr>${rows.map(a => `<tr><td>${a.id}</td><td>${esc(a.title)}</td><td>${esc(a.customer || '')} <small dir="ltr">${esc(a.phone || '')}</small></td><td>${a.status === 'active' ? '<span class="badge yes">ساري</span>' : `<span class="badge no" title="${esc(a.revoke_reason || '')}">ملغى</span>`}</td><td>${a.mode === 'now' ? 'فوري' : 'مجدول ' + dt(a.scheduled_at)}</td><td>${a.deliveries} (طابور ${a.queued} · ملغاة ${a.cancelled})</td><td>${a.status === 'active' ? `<button class="btn out sm" data-rv="${a.id}">إلغاء</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7">لا توجد تفويضات.</td></tr>'}</table></div>`;
    $('#pfs').onclick = () => saveSettings($('#pf'));
    $$('[data-rv]').forEach(b => b.onclick = async () => { const reason = prompt('سبب الإلغاء (يظهر للعميل)'); if (reason && await act(() => api('/api/distribution/' + b.dataset.rv + '/revoke', 'POST', { reason }), 'أُلغي التفويض')) VIEWS.distribution(); });
  },
  async designs() {
    const isAdmin = PERMS.includes('design.manage'), canRules = PERMS.includes('settings.manage');
    const [q, ds, s, tpls] = await Promise.all([api('/api/staff/design-queue'), api('/api/staff/designers'), canRules ? api('/api/admin/settings') : null, isAdmin ? api('/api/admin/invitation-templates') : []]);
    $('#pane').innerHTML = `${isAdmin ? `<div class="panel"><h3>قواعد المراجعة</h3>${canRules ? `<label class="f" style="max-width:420px">المراجعة الداخلية<select id="drv"><option value="manual" ${s.designReview !== 'auto' ? 'selected' : ''}>يدوية — يراجع المصمم كل تصميم قبل إرساله للعميل</option><option value="auto" ${s.designReview === 'auto' ? 'selected' : ''}>تلقائية عند اجتياز الفحوصات الإلزامية</option></select></label>` : ''}
      <details><summary>القوالب (${tpls.length})</summary><div class="qlist">${tpls.map(t => `<div class="qitem"><span>${esc(t.name)} <small>${t.occasion === 'event' ? 'فعاليات' : 'مناسبات خاصة'} · ${esc(t.category)} · ${esc(t.theme)}</small></span><button class="btn out sm" data-tg="${t.id}">${t.is_active ? 'إيقاف' : 'تفعيل'}</button></div>`).join('')}</div></details></div>` : ''}
      <div class="panel"><h3>طابور التصاميم (${q.length})</h3><div class="qlist">${q.map(x => `<div class="qitem"><span><b>${esc(x.title)}</b> · النسخة ${x.version_no} <small>${esc(x.customer || '')} ${esc(x.phone || '')}</small></span><span>${badgeOf(x.status)} <button class="btn dark sm" data-o="${x.id}">فتح</button></span></div>`).join('') || '<p>لا توجد تصاميم قيد العمل.</p>'}</div></div><div id="dz"></div>`;
    if ($('#drv')) $('#drv').onchange = e => act(() => api('/api/admin/settings', 'PUT', { designReview: e.target.value }), 'تم الحفظ');
    $$('[data-tg]').forEach(b => b.onclick = async () => { const t = tpls.find(x => x.id === +b.dataset.tg); await act(() => api('/api/admin/invitation-templates/' + t.id, 'PUT', { ...t, is_active: !t.is_active }), 'تم'); VIEWS.designs(); });
    const open = async id => {
      const d = await api('/api/invitation-versions/' + id), v = d.version, st = v.status, edit = d.editable;
      const form = fieldsFor(v.content.occasion).map(([k, l, t]) => t === 'area' ? `<label class="f">${l}<textarea data-k="${k}" rows="2" ${edit ? '' : 'disabled'}>${esc(v.content[k])}</textarea></label>` : `<label class="f">${l}<input data-k="${k}" value="${esc(v.content[k])}" ${edit ? '' : 'disabled'}></label>`).join('');
      $('#dz').innerHTML = `<div class="panel"><h3>النسخة ${v.versionNo} ${badgeOf(st)} <small>${v.locked ? 'مقفلة' : ''}</small></h3><div class="designgrid"><div>${d.previewHtml}<ul class="checks">${d.checks.map(c => `<li class="${c.level === 'error' ? 'err' : 'hint'}">${esc(c.msg)}</li>`).join('')}</ul></div>
        <div><div id="sf">${form}</div><div class="bar">
        ${edit ? '<button class="btn out" id="sv">حفظ</button>' : ''}${st === 'DRAFT' ? '<button class="btn dark" id="sb">إرسال للمراجعة</button>' : ''}${st === 'SUBMITTED_FOR_REVIEW' ? '<button class="btn dark" id="rs">بدء المراجعة</button>' : ''}
        ${st === 'INTERNAL_REVIEW' ? '<button class="btn gold" id="snd">إرسال للعميل للاعتماد</button>' : ''}</div>
        ${st === 'INTERNAL_REVIEW' ? '<label class="f">طلب تعديل داخلي<textarea id="ic" rows="2" placeholder="ما الذي يجب تعديله؟"></textarea></label><button class="btn out" id="icb">طلب تعديل</button>' : ''}
        ${isAdmin && st === 'CUSTOMER_APPROVED' ? '<button class="btn out" id="rv">إلغاء الاعتماد</button>' : ''}
        ${isAdmin ? `<label class="f">المصمم المسؤول<select id="as"><option value="">—</option>${ds.map(x => `<option value="${x.id}" ${x.id === v.designerId ? 'selected' : ''}>${esc(x.name)} (${x.role === 'designer' ? 'مصمم' : 'إدارة'})</option>`).join('')}</select></label>` : ''}
        <h4>السجل</h4>${timelineHtml(d.history, fmtDate)}</div></div></div>`;
      const body = () => { const o = {}; $$('#sf [data-k]').forEach(i => o[i.dataset.k] = i.value); return o; };
      const go = (url, b, ok) => act(() => api(url, 'POST', b), ok).then(r => r && VIEWS.designs().then(() => open(id)));
      if ($('#sv')) $('#sv').onclick = async () => { if (await act(() => api('/api/invitation-versions/' + id, 'PUT', { content: { ...v.content, ...body() }, rev: v.rev }), 'تم الحفظ')) open(id); };
      if ($('#sb')) $('#sb').onclick = () => go(`/api/invitation-versions/${id}/submit`, {}, 'أُرسل للمراجعة');
      if ($('#rs')) $('#rs').onclick = () => go(`/api/invitation-versions/${id}/review`, { action: 'start' }, 'بدأت المراجعة');
      if ($('#snd')) $('#snd').onclick = () => go(`/api/invitation-versions/${id}/review`, { action: 'send' }, 'أُرسل للعميل');
      if ($('#icb')) $('#icb').onclick = () => go(`/api/invitation-versions/${id}/review`, { action: 'changes', comment: $('#ic').value }, 'تم طلب التعديل');
      if ($('#rv')) $('#rv').onclick = () => { const reason = prompt('سبب إلغاء الاعتماد (يُرسل للعميل)'); if (reason) go(`/api/invitation-versions/${id}/revoke`, { reason }, 'أُلغي الاعتماد'); };
      if ($('#as')) $('#as').onchange = e => act(() => api(`/api/invitation-versions/${id}/assign`, 'POST', { designerId: +e.target.value }), 'تم التعيين');
      $('#dz').scrollIntoView({ behavior: 'smooth' });
    };
    $$('[data-o]').forEach(b => b.onclick = () => open(+b.dataset.o));
  },
  users: () => Access.users(),
  customers: () => AdminCustomers($('#pane')),
  media: () => MediaModeration($('#pane'), { canManage: PERMS.includes('media.manage'), canLimits: PERMS.includes('settings.manage') }),
  vendors: () => Access.vendors(PERMS),
  audit: () => Access.audit(),
  offers: () => adminOffers(),
  async overview() {
    const o = await api('/api/admin/overview'), pct = o.guests ? Math.round(o.attended / o.guests * 100) : 0;
    $('#pane').innerHTML = `<div class="stats big">
      <div class="stat"><b>${fmt(o.revenue)}</b>إيرادات محصّلة (ر.س)<small>${o.paidOrders} فاتورة مسددة</small></div>
      <div class="stat warn"><b>${o.review.c}</b>بانتظار اعتماد حوالة<small>${fmt(o.review.s)} ر.س</small></div>
      <div class="stat"><b>${o.unpaid.c}</b>لم يتم الدفع<small>${fmt(o.unpaid.s)} ر.س</small></div>
      <div class="stat"><b>${o.events}</b>مناسبة<small>${o.users} عميل</small></div>
      <div class="stat"><b>${o.guests}</b>بطاقة ضيف<small>${o.seats} مقعد</small></div>
      <div class="stat"><b>${o.attended}</b>حضروا (مسح)<small>نسبة الحضور ${pct}%</small></div></div>
    <div class="panel"><h3>توزيع المناسبات حسب الباقة</h3>${Object.entries(o.plans).map(([p, c]) => `<span class="tag">${PLAN[p] || p}: ${c}</span> `).join('') || '—'}</div>`;
  },

  async orders() {
    const qs = new URLSearchParams(location.search); let f = { status: '', plan: '', q: '' };
    const load = async () => {
      const rows = await api('/api/admin/orders?' + new URLSearchParams(f));
      $('#olist').innerHTML = `<table><tr><th>#</th><th>العميل</th><th>المناسبة</th><th>الباقة</th><th>المبلغ</th><th>الحالة</th><th>الدفع</th><th>الضيوف</th><th></th></tr>${rows.map(r => `<tr>
        <td>${r.id}<br><small>${dt(r.created_at)}</small></td><td>${esc(r.uname)}<br><small dir="ltr">${esc(r.uphone)}</small></td><td>${esc(r.title)}<br><small>${esc(r.date)} · ${r.kind === 'event' ? 'فعالية' : 'مناسبة خاصة'}</small>${r.template_code ? `<br><small>التصميم: <bdi dir="ltr">${esc(r.template_code)}</bdi> · ${esc(r.template_name)}</small>` : ''}</td>
        <td>${PLAN[r.plan] || r.plan}<br><small>${r.invites} دعوة · ${r.max_companions} مرافق</small></td><td>${fmt(r.amount)}</td><td>${badge(r.status)}</td>
        <td>${r.payment_method === 'bank' ? `حوالة<br><small>${esc(r.bank_sender)} · ${esc(r.bank_ref)}</small>` : r.payment_method === 'card' ? 'إلكتروني' : '—'}</td>
        <td>${r.guests}/${r.quota}<br><small>حضر ${r.attended}</small></td>
        <td class="acts">${r.status === 'review' || r.status === 'pending' ? `<button class="btn gold sm" data-a="approve" data-id="${r.id}">اعتماد</button>` : ''}
          <button class="btn out sm" data-a="edit" data-id="${r.id}">تعديل</button><button class="btn out sm" data-a="guests" data-id="${r.id}">الضيوف</button>
          <button class="btn out sm" data-a="login" data-id="${r.id}">دخول كعميل</button><button class="btn out sm" data-a="del" data-id="${r.id}">حذف</button></td></tr>`).join('') || '<tr><td colspan="9">لا توجد طلبات</td></tr>'}</table>`;
      window._rows = Object.fromEntries(rows.map(r => [r.id, r]));
    };
    $('#pane').innerHTML = `<div class="bar"><input id="oq" placeholder="بحث بالاسم، الجوال، المناسبة، المحوّل، المرجع، رقم الطلب" value="${esc(qs.get('q') || '')}">
      <select id="os"><option value="">كل الحالات</option>${Object.entries(STATUS).map(([k, [t]]) => `<option value="${k}">${t}</option>`).join('')}</select>
      <select id="op"><option value="">كل الباقات</option>${Object.entries(PLAN).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select>
      <a class="btn out" id="csv">تصدير CSV</a></div><div id="olist"></div><div id="modal"></div>`;
    const sync = () => { f = { q: $('#oq').value, status: $('#os').value, plan: $('#op').value }; $('#csv').href = '/api/admin/orders.csv?' + new URLSearchParams(f); load(); };
    let tm; $('#oq').oninput = () => { clearTimeout(tm); tm = setTimeout(sync, 300); }; $('#os').onchange = $('#op').onchange = sync; sync();
    $('#olist').onclick = async e => {
      const b = e.target.closest('[data-a]'); if (!b) return; const id = b.dataset.id, r = window._rows[id];
      if (b.dataset.a === 'approve') { if (confirm('اعتماد الدفع وتفعيل المناسبة فوراً؟')) { await act(() => api(`/api/admin/orders/${id}/approve`, 'POST'), 'تم الاعتماد والتفعيل'); load(); } }
      if (b.dataset.a === 'del') { if (confirm(`حذف الطلب ${id} نهائياً؟ سيُحذف معه جميع المدعوين وسجلات الحضور والمدفوعات.`)) { await act(() => api('/api/admin/orders/' + id, 'DELETE'), 'تم الحذف'); load(); } }
      if (b.dataset.a === 'login') { const j = await act(() => api(`/api/admin/orders/${id}/login-as`, 'POST')); if (j) window.open(j.url, '_blank'); }
      if (b.dataset.a === 'guests') { const g = await act(() => api(`/api/admin/orders/${id}/guests`)); if (g) modal(`كشف المدعوين — ${esc(r.title)}`, `<p><a href="/scan/${esc(r.gate_token)}" target="_blank">رابط ماسح البوابة</a> · <a href="/print/${r.event_id}" target="_blank">طباعة البطاقات</a></p><table><tr><th>الاسم</th><th>الجوال</th><th>مرافقون</th><th>الحضور</th><th>واتساب</th><th>دخل</th><th>تهنئة</th></tr>${g.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.phone)}</td><td>${x.companions}</td><td>${{ pending: 'بالانتظار', yes: 'سيحضر', no: 'اعتذر' }[x.rsvp]}</td><td>${waBadge(x)}</td><td>${x.entered || ''}</td><td>${esc(x.wish || '')}</td></tr>`).join('')}</table>`); }
      if (b.dataset.a === 'edit') modal(`تعديل الطلب ${id}`, `<div class="grid4">${fld('title', r.title, 'اسم المناسبة')}${fld('date', r.date, 'التاريخ')}${fld('venue', r.venue, 'المكان')}${fld('quota', r.quota, 'سعة المدعوين', 'number')}${fld('max_companions', r.max_companions, 'أقصى مرافقين', 'number')}${fld('amount', r.amount, 'المبلغ (ر.س)', 'number', 'step="0.01"')}
        <label class="f">الحالة<select data-k="status">${Object.entries(STATUS).map(([k, [t]]) => `<option value="${k}" ${r.status === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>${area('admin_note', r.admin_note || '', 'ملاحظة داخلية', 2)}
        <h4>كرت الدعوة (التصميم)</h4><div id="cardbox"></div><p><small>تحويل الحالة إلى «مدفوع» يفعّل المناسبة ويحتسب عمولة الإحالة.</small></p><button class="btn dark" id="msave">حفظ التعديلات</button>`, async () => { await act(() => api('/api/admin/orders/' + id, 'PUT', collect($('#modal'))), 'تم حفظ التعديلات'); load(); });
      if (b.dataset.a === 'edit') cardBox('#cardbox', `/api/admin/orders/${id}/card`);
    };
  },

  async payments() {
    const [g, s] = await Promise.all([api('/api/admin/gateway'), api('/api/admin/settings')]);
    const L = { moyasar: 'Moyasar (مدى / بطاقات)', hyperpay: 'HyperPay', tap: 'Tap' };
    $('#pane').innerHTML = `<div class="panel" id="gw"><h3>الدفع الإلكتروني ${g.ready ? `<span class="badge yes">مفعّل: ${L[g.ready].split(' ')[0]}</span>` : '<span class="badge no">غير مفعّل</span>'}</h3>
      <p>رابط الإشعارات (Webhook): <input readonly value="${esc(g.webhookUrl)}" data-selectall></p>
      ${g.canStoreSecrets ? '' : '<p class="err">لحفظ المفاتيح السرية هنا عيّن APP_SECRET في البيئة، أو استخدم متغيرات البيئة.</p>'}
      <div class="bar"><select id="gact"><option value="">— إيقاف الدفع الإلكتروني —</option>${g.providers.map(p => `<option value="${p.name}" ${g.active === p.name ? 'selected' : ''}>${L[p.name]}</option>`).join('')}</select>
      <select id="gmode"><option value="test" ${g.mode === 'test' ? 'selected' : ''}>بيئة تجريبية (Test)</option><option value="live" ${g.mode === 'live' ? 'selected' : ''}>بيئة حقيقية (Live)</option></select></div>
      ${g.providers.map(p => `<details><summary>${L[p.name]} ${p.configured ? '✅ جاهز' : '(غير مكتمل)'}</summary>${p.fields.map(f => `<label class="f">${f.k} <small>${f.env}${f.fromEnv ? ' · من البيئة' : ''}</small>
        <input data-p="${p.name}" data-f="${f.k}" type="${f.secret ? 'password' : 'text'}" placeholder="${f.set && f.secret ? '•••••• (محفوظ، اتركه فارغاً للإبقاء)' : ''}" value="${esc(f.value)}" ${f.fromEnv ? 'disabled' : ''}></label>`).join('')}</details>`).join('')}
      <button class="btn dark" id="gsv">حفظ إعدادات الدفع الإلكتروني</button></div>
      <div class="panel" id="bank"><h3>التحويل البنكي المباشر</h3>${sw('bankEnabled', s.bankEnabled, 'تفعيل التحويل البنكي', 'يظهر للعميل خيار الحوالة، ثم تعتمدها أنت يدوياً من جدول الطلبات')}
      <div class="grid4">${fld('bankName', s.bankName, 'اسم البنك')}${fld('bankAccountName', s.bankAccountName, 'اسم صاحب الحساب')}${fld('bankIban', s.bankIban, 'رقم الآيبان (IBAN)', 'text', 'dir="ltr"')}${fld('bankAccountNumber', s.bankAccountNumber, 'رقم الحساب (اختياري)', 'text', 'dir="ltr"')}</div>
      ${area('bankInstructions', s.bankInstructions, 'تعليمات التحويل للعميل', 3)}<button class="btn dark" id="bsv">حفظ بيانات التحويل البنكي</button></div>`;
    $('#gsv').onclick = async () => { const providers = {}; $$('#gw [data-p]').forEach(i => { if (!i.disabled) (providers[i.dataset.p] ||= {})[i.dataset.f] = i.value; });
      if (await act(() => api('/api/admin/gateway', 'PUT', { active: $('#gact').value, mode: $('#gmode').value, providers }), 'تم حفظ إعدادات الدفع')) VIEWS.payments(); };
    $('#bsv').onclick = () => { const b = collect($('#bank')); if (b.bankEnabled && (!b.bankIban || !b.bankAccountName)) return toast('أدخل اسم الحساب والآيبان قبل التفعيل', true); saveSettings($('#bank'), 'تم حفظ بيانات التحويل'); };
  },

  async pricing() {
    const s = await api('/api/admin/settings');
    $('#pane').innerHTML = `<div class="panel" id="pr"><h3>أسعار الحاسبة (ر.س لكل دعوة)</h3><div class="grid4">${fld('basePricePerInvite', s.basePricePerInvite, 'إرسال الواتساب', 'number', 'step="0.05" min="0"')}${fld('rsvpPricePerInvite', s.rsvpPricePerInvite, 'إضافة تأكيد الحضور', 'number', 'step="0.05" min="0"')}${fld('qrPricePerInvite', s.qrPricePerInvite, 'إضافة الباركود', 'number', 'step="0.05" min="0"')}${fld('qrOnlyPrice', s.qrOnlyPrice, 'نظام البوابة فقط', 'number', 'step="0.05" min="0"')}${fld('minInvites', s.minInvites, 'الحد الأدنى للدعوات', 'number', 'min="1"')}</div>
        <p><small>مثال: ${s.minInvites} دعوة «واتساب + باركود» = ${fmt(s.minInvites * (s.basePricePerInvite + s.rsvpPricePerInvite + s.qrPricePerInvite))} ر.س (يُحدَّث بعد الحفظ)</small></p><button class="btn dark" data-save="#pr">حفظ الأسعار</button></div>
      <div class="panel" id="fe"><h3>الباقة المجانية</h3>${sw('freeEnabled', s.freeEnabled, 'تفعيل الباقة المجانية', 'مناسبة واحدة لكل حساب')}<div class="grid4">${fld('freeMax', s.freeMax, 'الحد الأقصى للضيوف', 'number', 'min="1"')}${fld('freeBadge', s.freeBadge, 'نص الشارة')}</div>${area('freeDesc', s.freeDesc, 'وصف الباقة', 2)}<button class="btn dark" data-save="#fe">حفظ الباقة المجانية</button></div>
      <div class="panel" id="ft"><h3>تشغيل وإيقاف أجزاء الموقع</h3>${sw('registrationOpen', s.registrationOpen, 'فتح التسجيل وإنشاء الحسابات', 'عند الإيقاف لا يستطيع العملاء الجدد التسجيل')}${sw('vendorsEnabled', s.vendorsEnabled, 'قسم الشركاء والخصومات', 'يظهر في الصفحة الرئيسية')}${sw('seoEnabled', s.seoEnabled, 'صفحات الخدمات والدليل الإرشادي', 'إيقافها يخفي /services و /blog وأقسامها')}${sw('affiliateEnabled', s.affiliateEnabled, 'برنامج الإحالة والعمولات')}
        <div class="grid4">${fld('affiliatePercent', s.affiliatePercent, 'عمولة المسوّق %', 'number', 'min="0" max="100" step="0.5"')}${fld('affiliateDiscountPercent', s.affiliateDiscountPercent, 'خصم العميل المُحال %', 'number', 'min="0" max="100" step="0.5"')}</div><button class="btn dark" data-save="#ft">حفظ</button></div>`;
    $$('[data-save]').forEach(b => b.onclick = async () => { if (await saveSettings($(b.dataset.save))) VIEWS.pricing(); });
  },

  async whatsapp() {
    const s = await api('/api/admin/settings');
    $('#pane').innerHTML = `<div id="wp"></div><div class="panel" id="wa"><h3>قوالب رسائل الواتساب اليدوي (واتساب العميل)</h3><p>تُستخدم عند الضغط على زر «واتساب» أمام كل ضيف في لوحة العميل. المتغيرات: <code>{name}</code> اسم الضيف · <code>{event}</code> المناسبة · <code>{date}</code> التاريخ · <code>{link}</code> رابط البطاقة.</p>
      ${area('waInviteTemplate', s.waInviteTemplate, 'رسالة دعوة الضيف', 6)}${area('waWelcomeTemplate', s.waWelcomeTemplate, 'رسالة ترحيب صاحب المناسبة (للاستخدام مع الإرسال الآلي)', 3)}
      <h4>معاينة</h4><pre id="pv" class="pv"></pre><button class="btn dark" id="wsv">حفظ القوالب</button>
</div>`;
    const pv = () => $('#pv').textContent = collect($('#wa')).waInviteTemplate.replace('{name}', 'محمد أحمد').replace('{event}', 'زفاف فيصل ونورة').replace('{date}', '2026-12-25').replace('{link}', location.origin + '/g/abc123');
    $('#wa').oninput = pv; pv(); $('#wsv').onclick = () => saveSettings($('#wa'), 'تم حفظ القوالب'); await providerPanel();
  },

  async scans() {
    let r = ''; const load = async () => { const rows = await api('/api/admin/scans' + (r ? '?result=' + r : ''));
      $('#slist').innerHTML = `<table><tr><th>التوقيت</th><th>المناسبة</th><th>الضيف</th><th>النتيجة</th><th>العدد</th><th>الآي بي</th><th>ملاحظات</th></tr>${rows.map(x => `<tr><td>${dt(x.created_at)}</td><td>${esc(x.title || '')}</td><td>${esc(x.guest_name || '—')}</td>
        <td>${{ ok: '<span class="badge yes">دخول سليم</span>', duplicate: '<span class="badge no">محاولة مكررة</span>', invalid: '<span class="badge warn">بطاقة غير صالحة</span>' }[x.result]}</td><td>${x.count || ''}</td><td dir="ltr">${esc(x.ip || '')}</td><td>${esc(x.note || '')}</td></tr>`).join('') || '<tr><td colspan="7">لا توجد عمليات مسح بعد</td></tr>'}</table>`; };
    $('#pane').innerHTML = `<div class="bar"><select id="sr"><option value="">كل العمليات</option><option value="ok">دخول سليم</option><option value="duplicate">محاولات مكررة</option><option value="invalid">بطاقات غير صالحة</option></select></div><div id="slist"></div>`;
    $('#sr').onchange = e => { r = e.target.value; load(); }; load();
  },

  async growth() {
    const [af, s, cats] = await Promise.all([api('/api/admin/affiliates'), api('/api/admin/settings'), api('/api/admin/vendor-categories').catch(() => [])]);
    $('#pane').innerHTML = `<div class="panel"><h3>المسوّقون (من أحالوا عملاء)</h3><p><small>العمولة الحالية ${s.affiliatePercent}% · خصم العميل ${s.affiliateDiscountPercent}% — تُعدّل من «الأسعار والميزات».${s.affiliateEnabled ? '' : ' <b class="err">البرنامج متوقف.</b>'}</small></p>
      <table><tr><th>الاسم</th><th>الجوال</th><th>الكود</th><th>العملاء</th><th>العمولة %</th><th>خصم العميل %</th><th>مفعّل</th><th>الأرباح (ر.س)</th><th></th></tr>${af.map(a => `<tr><td>${esc(a.name)}</td><td dir="ltr">${esc(a.phone)}</td><td>${esc(a.ref_code)}</td><td>${a.referred}</td><td>${a.affiliate_commission ?? '<small>الافتراضي ' + s.affiliatePercent + '</small>'}</td><td>${a.affiliate_discount ?? '<small>الافتراضي ' + s.affiliateDiscountPercent + '</small>'}</td><td>${a.active ? '✓' : '<span class="badge no">موقوف</span>'}</td><td>${fmt(a.earned)}</td><td><button class="btn out sm" data-ae="${a.id}">تعديل</button></td></tr>`).join('') || '<tr><td colspan="9">لا إحالات بعد</td></tr>'}</table><button class="btn dark" id="aadd">+ إضافة مسوّق بشروط خاصة</button></div>
      <div class="panel"><h3>تصنيفات الشركاء</h3><p><small>تظهر في الصفحة الرئيسية وفلاتر الدليل وعند تسجيل الشركاء. أضف تصنيفات جديدة متى شئت.</small></p>
      <table><tr><th>الاسم</th><th>الأيقونة</th><th>الترتيب</th><th>الشركاء</th><th>مفعّل</th><th></th></tr>${cats.map(c => `<tr><td>${esc(c.label)}</td><td><i class="${esc(c.icon)}"></i> <small dir="ltr">${esc(c.icon)}</small></td><td>${c.sort_order}</td><td>${c.vendors}</td><td>${c.is_active ? '✓' : '<span class="badge no">موقوف</span>'}</td><td><button class="btn out sm" data-ce="${c.id}">تعديل</button> <button class="btn out sm" data-cd="${c.id}">حذف</button></td></tr>`).join('')}</table>
      <button class="btn dark" id="cadd">+ إضافة تصنيف</button></div>
<div id="modal"></div>`;
    const catSel = cur => `<label class="f">التصنيف<select data-k="category">${cats.map(c => `<option value="${esc(c.slug)}" ${c.slug === cur ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label>`;
    const cform = c => `<div class="grid4">${fld('label', c.label || '', 'اسم التصنيف')}${fld('icon', c.icon || 'fa-solid fa-store', 'أيقونة Font Awesome', 'text', 'dir="ltr"')}${fld('sort_order', c.sort_order || 0, 'الترتيب', 'number')}</div>${sw('is_active', c.is_active !== 0, 'التصنيف مفعّل')}<button class="btn dark" id="msave">حفظ</button>`;
    $('#cadd').onclick = () => modal('إضافة تصنيف', cform({}), async () => { if (await act(() => api('/api/admin/vendor-categories', 'POST', collect($('#modal'))), 'تمت الإضافة')) VIEWS.growth(); });
    $$('[data-ce]').forEach(b => b.onclick = () => { const c = cats.find(x => x.id == b.dataset.ce); modal('تعديل تصنيف', cform(c), async () => { if (await act(() => api('/api/admin/vendor-categories/' + c.id, 'PUT', collect($('#modal'))), 'تم الحفظ')) VIEWS.growth(); }); });
    $$('[data-cd]').forEach(b => b.onclick = async () => { if (confirm('حذف التصنيف؟')) { await act(() => api('/api/admin/vendor-categories/' + b.dataset.cd, 'DELETE'), 'تم الحذف'); VIEWS.growth(); } });
    const aform = (a, isNew) => `<div class="grid4">${isNew ? fld('phone', '', 'جوال حساب مسجّل', 'text', 'dir="ltr"') : ''}${fld('ref_code', a.ref_code || '', 'كود الإحالة', 'text', 'dir="ltr"')}${fld('commission', a.affiliate_commission ?? '', 'العمولة % (فارغ = الافتراضي)', 'number', 'min="0" max="100" step="0.5"')}${fld('discount', a.affiliate_discount ?? '', 'خصم العميل % (فارغ = الافتراضي)', 'number', 'min="0" max="100" step="0.5"')}</div>${sw('active', a.active !== 0, 'المسوّق مفعّل', 'عند الإيقاف لا تُحتسب عمولة ولا خصم ولا تُقبل إحالات جديدة بكوده')}<button class="btn dark" id="msave">حفظ</button>`;
    $('#aadd').onclick = () => modal('إضافة مسوّق', aform({}, true), async () => { if (await act(() => api('/api/admin/affiliates', 'POST', collect($('#modal'))), 'تمت الإضافة')) VIEWS.growth(); });
    $$('[data-ae]').forEach(b => b.onclick = () => { const a = af.find(x => x.id == b.dataset.ae); modal('تعديل شروط: ' + a.name, aform(a), async () => { if (await act(() => api('/api/admin/affiliates/' + a.id, 'PUT', collect($('#modal'))), 'تم الحفظ')) VIEWS.growth(); }); });
  },

  async demo() {
    const d = await api('/api/admin/demo');
    $('#pane').innerHTML = `<div class="panel"><h3>بيانات تجريبية للاختبار</h3><p>تملأ كل أقسام التطبيق ببيانات وهمية لتجربتها: شركاء بصور وفيديو وصوت، مضيفون ومناسبات وضيوف، طلبات مدفوعة وحوالة بانتظار المراجعة، مسوّق بعمولات، وسجل مسح البوابات.</p>
      <p>${d.loaded ? `<span class="badge yes">محمّلة</span> ${d.vendors} شريك · ${d.users} حساب` : '<span class="badge">غير محمّلة</span>'}</p>
      <p><small>الدخول برمز التحقق (في وضع التطوير يظهر الرمز على الشاشة) · جوالات الشركاء تبدأ من 966599900001 (بوابة /vendor) · جوالات المضيفين 966599800001 إلى 966599800005 (/host/login) · كود المسوّق DEMO25. يظهر الشركاء التجريبيون للزوار إلى أن تحذف البيانات.</small></p>
      <div class="row"><button class="btn dark" id="dl">${d.loaded ? 'إعادة تحميل' : 'تحميل البيانات التجريبية'}</button>${d.loaded ? '<button class="btn out" id="dc">حذف البيانات التجريبية</button>' : ''}</div></div>`;
    $('#dl').onclick = async e => { e.target.disabled = true; e.target.textContent = 'جارٍ التحميل…'; await act(() => api('/api/admin/demo', 'POST', { action: 'load' }), 'تم تحميل البيانات التجريبية'); VIEWS.demo(); };
    if ($('#dc')) $('#dc').onclick = async () => { if (confirm('حذف كل البيانات التجريبية؟')) { await act(() => api('/api/admin/demo', 'POST', { action: 'clear' }), 'تم الحذف'); VIEWS.demo(); } };
  },

  async proof() {
    const list = await api('/api/admin/site-items'), K = { review: 'رأي عميل', client: 'شعار جهة' };
    $('#pane').innerHTML = `<div class="bar"><button class="btn dark" id="padd">+ إضافة</button> <small>تظهر في الصفحة الرئيسية فقط بعد إضافتها. أضف آراء حقيقية وشعارات جهات وافقت على ذكرها.</small></div>
      <table><tr><th>النوع</th><th>الاسم</th><th>النص</th><th>ترتيب</th><th>ظاهر</th><th></th></tr>${list.map(a => `<tr><td>${K[a.kind]}</td><td>${esc(a.title)}</td><td><small>${esc((a.body || a.image || '').slice(0, 70))}</small></td><td>${a.sort_order}</td><td>${a.is_active ? '✓' : '—'}</td><td><button class="btn out sm" data-e="${a.id}">تعديل</button> <button class="btn out sm" data-d="${a.id}">حذف</button></td></tr>`).join('') || '<tr><td colspan="6">لا توجد عناصر بعد.</td></tr>'}</table>`;
    const form = a => `<div class="grid4"><label class="f">النوع<select data-k="kind"><option value="review" ${a.kind !== 'client' ? 'selected' : ''}>رأي عميل</option><option value="client" ${a.kind === 'client' ? 'selected' : ''}>شعار جهة</option></select></label>${fld('title', a.title || '', 'الاسم')}${fld('rating', a.rating || 5, 'التقييم (1-5، للآراء)', 'number', 'min="1" max="5"')}${fld('sort_order', a.sort_order || 0, 'الترتيب', 'number')}</div>
      ${area('body', a.body || '', 'نص الرأي (للآراء)', 3)}${fld('image', a.image || '', 'رابط الشعار https:// (للجهات — اتركه فارغاً لعرض الاسم نصاً)', 'url', 'dir="ltr"')}${sw('is_active', a.is_active !== 0, 'ظاهر في الموقع')}`;
    const send = (id, root) => { const b = collect(root); b.is_active = !!b.is_active; return id ? api('/api/admin/site-items/' + id, 'PUT', b) : api('/api/admin/site-items', 'POST', b); };
    $('#padd').onclick = () => modal('إضافة', form({}), async () => { if (await act(() => send(0, $('#modal')), 'تمت الإضافة')) VIEWS.proof(); });
    $$('[data-e]').forEach(b => b.onclick = () => { const a = list.find(x => x.id == b.dataset.e); modal('تعديل', form(a), async () => { if (await act(() => send(a.id, $('#modal')), 'تم الحفظ')) VIEWS.proof(); }); });
    $$('[data-d]').forEach(b => b.onclick = async () => { if (confirm('حذف العنصر؟')) { await act(() => api('/api/admin/site-items/' + b.dataset.d, 'DELETE'), 'تم الحذف'); VIEWS.proof(); } });
  },

  async content() {
    const list = await api('/api/admin/articles');
    $('#pane').innerHTML = `<div class="bar"><button class="btn dark" id="cadd">+ صفحة جديدة</button></div><table><tr><th>النوع</th><th>العنوان</th><th>الرابط</th><th>المشاهدات</th><th>منشور</th><th></th></tr>${list.map(a => `<tr><td>${a.type === 'service' ? 'خدمة' : 'مقال'}</td><td>${esc(a.title)}</td><td dir="ltr"><a href="/${a.type === 'service' ? 'services' : 'blog'}/${esc(a.slug)}" target="_blank">${esc(a.slug)}</a></td><td>${a.views}</td><td>${a.published ? '✓' : '—'}</td><td><button class="btn out sm" data-e="${a.id}">تعديل</button> <button class="btn out sm" data-d="${a.id}">حذف</button></td></tr>`).join('')}</table><div id="modal"></div>`;
    const form = a => `<div class="grid4"><label class="f">النوع<select data-k="type"><option value="service" ${a.type === 'service' ? 'selected' : ''}>خدمة</option><option value="article" ${a.type !== 'service' ? 'selected' : ''}>مقال</option></select></label>${fld('title', a.title || '', 'العنوان')}${fld('slug', a.slug || '', 'الرابط (slug)', 'text', 'dir="ltr"')}${fld('category', a.category || '', 'التصنيف')}${fld('icon', a.icon || '', 'أيقونة (fa-solid fa-qrcode)', 'text', 'dir="ltr"')}${fld('reading_time', a.reading_time || 3, 'دقائق القراءة', 'number')}${fld('cta_text', a.cta_text || '', 'نص الزر')}${fld('cta_url', a.cta_url || '', 'رابط الزر', 'text', 'dir="ltr"')}</div>
      ${area('excerpt', a.excerpt || '', 'مقتطف (Meta description)', 2)}${area('content', a.content || '', 'المحتوى (HTML: h2 h3 p ul ol)', 10)}${area('faqsText', a.faqsText || '', 'أسئلة شائعة — سطر لكل سؤال: السؤال | الجواب', 4)}${sw('published', a.published !== 0, 'منشور')}<button class="btn dark" id="msave">حفظ</button>`;
    $('#cadd').onclick = () => modal('صفحة جديدة', form({}), async () => { if (await act(() => api('/api/admin/articles', 'POST', collect($('#modal'))), 'تم الإنشاء')) VIEWS.content(); });
    $$('[data-e]').forEach(b => b.onclick = () => { const a = list.find(x => x.id == b.dataset.e); modal('تعديل: ' + a.title, form(a), async () => { if (await act(() => api('/api/admin/articles/' + a.id, 'PUT', collect($('#modal'))), 'تم الحفظ')) VIEWS.content(); }); });
    $$('[data-d]').forEach(b => b.onclick = async () => { if (confirm('حذف الصفحة نهائياً؟')) { await act(() => api('/api/admin/articles/' + b.dataset.d, 'DELETE'), 'تم الحذف'); VIEWS.content(); } });
  },
};

const WA = { sent: ['أُرسلت', ''], delivered: ['استلمها', 'yes'], read: ['قرأها', 'yes'], failed: ['فشل', 'no'] };
const waBadge = x => x.wa_status ? `<span class="badge ${WA[x.wa_status][1]}" title="${esc(x.wa_error || '')}">${WA[x.wa_status][0]}</span>` : (x.sent ? '<small>يدوي ✓</small>' : '');

// invitation card: preview + upload + remove (url returns the image, PUT with the raw file)
function cardBox(sel, url) {
  const box = $(sel);
  const draw = () => { box.innerHTML = `<img src="${url}?t=${Date.now()}" class="cardprev" alt=""><div class="bar"><input type="file" accept="image/png,image/jpeg,image/webp"><button class="btn out sm" data-rm>حذف الكرت</button></div>`;
    $('img', box).onerror = e => e.target.replaceWith(Object.assign(document.createElement('small'), { textContent: 'لا يوجد كرت مرفوع' }));
    $('input', box).onchange = async e => { const f = e.target.files[0]; if (!f) return; if (f.size > 3 * 1048576) return toast('الحد الأقصى 3 ميجابايت', true);
      const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': f.type }, body: f }); const j = await r.json().catch(() => ({})); if (r.ok) { toast('تم رفع الكرت'); draw(); } else toast(j.error || 'فشل الرفع', true); };
    $('[data-rm]', box).onclick = async () => { await act(() => api(url, 'DELETE'), 'تم حذف الكرت'); draw(); }; };
  draw();
}

async function providerPanel() {
  const w = await api('/api/admin/whatsapp'), box = $('#wp'), F = Object.fromEntries(w.fields.map(f => [f.k, f]));
  // short labels + one-line hints; the technical env-var names only show when a value comes from the environment
  const T = { access_token: ['رمز الوصول (Access token)', 'من Meta: System User بصلاحية دائمة'], phone_number_id: ['معرّف رقم الواتساب (Phone number ID)', 'أرقام فقط، من WhatsApp ← API Setup'],
    template_invite: ['اسم قالب الدعوة', 'القالب المعتمد في حساب واتساب'], template_otp: ['اسم قالب رمز التحقق (Authentication)', 'لرسائل تسجيل الدخول برمز الجوال'], language: ['لغة القالب', 'مثال: ar'], template_welcome: ['اسم قالب الترحيب (اختياري)', ''],
    api_version: ['إصدار Graph API', 'مثال: v21.0'], app_secret: ['App secret', 'للتحقق من توقيع الويب هوك'], verify_token: ['Verify token', 'تختاره أنت وتُدخله نفسه في Meta'] };
  const inp = k => { const f = F[k]; if (!f) return ''; const [l, h] = T[k] || [f.label, ''];
    return `<label class="f">${l}${f.fromEnv ? ' <span class="badge">من البيئة</span>' : ''}${h ? `<small>${h}</small>` : ''}<input data-wf="${k}" type="${f.secret ? 'password' : 'text'}" autocomplete="off" placeholder="${f.set && f.secret ? '•••••• محفوظ — اتركه فارغاً للإبقاء' : ''}" value="${esc(f.value)}" ${f.fromEnv ? 'disabled' : ''} ${f.secret || k === 'phone_number_id' ? 'dir="ltr"' : ''}></label>`; };
  const needKey = !w.canStoreSecrets && w.fields.some(f => f.secret && !f.fromEnv);
  box.innerHTML = `<div class="panel" id="wpp"><h3>الإرسال الآلي عبر واتساب ${w.ready ? '<span class="badge yes">جاهز</span>' : '<span class="badge no">غير جاهز</span>'}</h3>
    ${sw('enabled', w.enabled, 'تفعيل الإرسال الآلي', 'يظهر للعملاء زر «إرسال آلي» في الباقات التي تتضمن واتساب')}
    <h4>الربط الأساسي</h4><div class="grid4">${inp('access_token')}${inp('phone_number_id')}${inp('template_invite')}${inp('template_otp')}${inp('language')}</div>
    <details><summary>إعدادات متقدمة <small>(تتبع حالة التسليم، قالب الترحيب)</small></summary>
      <div class="grid4">${inp('template_welcome')}${inp('api_version')}${inp('app_secret')}${inp('verify_token')}
        <label class="f">زر رابط ديناميكي في قالب الدعوة<select data-wf="invite_button"><option value="0" ${F.invite_button && F.invite_button.value === '1' ? '' : 'selected'}>لا</option><option value="1" ${F.invite_button && F.invite_button.value === '1' ? 'selected' : ''}>نعم</option></select></label></div>
      <label class="f">رابط الويب هوك <small>الصقه في Meta ← WhatsApp ← Configuration مع نفس الـ Verify token، واشترك في الحقل messages</small>
        <span class="bar"><input readonly dir="ltr" value="${esc(w.webhookUrl)}" id="whu"><button type="button" class="btn out sm" id="whc">نسخ</button></span></label>
      ${needKey ? '<p class="hint">لحفظ المفاتيح السرية من هذه اللوحة عيّن <code>APP_SECRET</code> في البيئة، أو ضعها كمتغيرات بيئة.</p>' : ''}
      <details><summary>شكل القوالب المطلوب اعتمادها في حساب واتساب</summary><pre class="pv">قالب الدعوة (Utility أو Marketing، متغيرات مرقمة):
  مرحباً {{1}}، يسعدنا دعوتكم إلى {{2}} بتاريخ {{3}}. تفضلوا ببطاقتكم وأكدوا الحضور.
  زر رابط (اختياري): https://موقعك/g/{{1}}

قالب الترحيب (اختياري):
  مرحباً {{1}}، تم تفعيل مناسبتكم {{2}}. يمكنكم إدارة الضيوف من لوحة التحكم.</pre></details></details>
    <div class="bar"><button class="btn dark" id="wpsave">حفظ</button><input id="wtest" placeholder="رقم للتجربة (966…)" dir="ltr"><button class="btn out" id="wtbtn">إرسال تجريبي</button></div></div>`;
  $('#whc').onclick = () => { navigator.clipboard && navigator.clipboard.writeText($('#whu').value); toast('تم نسخ الرابط'); };
  $('#wpsave').onclick = async () => { const fields = {}; $$('#wpp [data-wf]').forEach(i => { if (!i.disabled) fields[i.dataset.wf] = i.value; });
    if (await act(() => api('/api/admin/whatsapp', 'PUT', { enabled: $('#wpp [data-k=enabled]').checked, fields }), 'تم حفظ إعدادات الواتساب')) providerPanel(); };
  $('#wtbtn').onclick = () => act(() => api('/api/admin/whatsapp/test', 'POST', { phone: $('#wtest').value }), 'أُرسلت الرسالة التجريبية');
}

function modal(title, html, onSave) {
  const m = $('#modal'); m.innerHTML = `<div class="mask"><div class="dlg"><div class="dh"><h3>${title}</h3><button class="btn out sm" id="mx">إغلاق</button></div>${html}</div></div>`;
  $('#mx').onclick = () => m.innerHTML = ''; if (onSave && $('#msave')) $('#msave').onclick = async () => { await onSave(); m.innerHTML = ''; };
}
// each account sees only the tabs its permissions open (the server refuses the rest anyway)
const NEEDS = { fees: ['commissions.manage'], settlements: ['settlements.manage', 'settlements.approve'], refunds: ['refunds.manage', 'refunds.approve'], invoices: ['invoices.manage', 'reports.view'], changes: ['changes.manage'], partners: ['violations.manage'], alternates: ['alternates.manage', 'cases.assign'], vendorreviews: ['vendors.review_documents', 'vendors.review_legal', 'vendors.review_technical', 'vendors.approve'], legaldrafts: ['legal.manage', 'legal.review'], einvoice: ['einvoice.manage'], quality: ['quality.manage'], compliance: ['compliance.manage'], finance: ['reports.view'], disputes: ['disputes.manage'], settings: ['legal.manage'], customers: ['customers.view'], media: ['media.view'], overview: ['overview.view'], ops: ['cases.view', 'cases.view_all'], insights: ['insights.view'], orders: ['orders.view'], payments: ['payments.manage'], pricing: ['settings.manage'], whatsapp: ['whatsapp.manage'],
  scans: ['orders.view'], offers: ['catalog.view'], designs: ['design.queue', 'design.manage'], distribution: ['distribution.manage'], growth: ['growth.manage'], content: ['content.manage'], proof: ['content.manage'],
  vendors: ['vendors.view'], users: ['users.view'], audit: ['audit.view'], contact: ['messages.manage'], demo: ['settings.manage'] };
let PERMS = [];
api('/api/auth/me').then(me => {
  PERMS = (me.admin && me.admin.permissions) || [];
  TABS = TABS.filter(([k]) => k === 'security' || (NEEDS[k] || []).some(p => PERMS.includes(p)));     // every staff member can set up their own second factor
  $('#tabs').innerHTML = TABS.map(([k, t]) => `<button data-t="${k}">${t}</button>`).join('');
  $('#who').textContent = me.admin.roleName;
  Access.bell($('#bell'), $('#notes'));
  const h0 = location.hash.slice(1).split(':')[0];
  if (TABS.length) show(TABS.some(t => t[0] === h0) ? h0 : TABS[0][0]); else $('#pane').innerHTML = '<p>لا توجد صلاحيات مفعّلة لحسابك. تواصل مع مدير النظام.</p>';
});
