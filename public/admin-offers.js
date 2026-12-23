// Admin tab «الخدمات والعروض»: services -> providers -> offers (+ packages, bookings, audit, pricing settings).
// Uses the helpers from admin.js (act, modal, fld, sw, collect, badge, dt, $$) at call time.
window.adminOffers = async () => {
  const ST = { approved: ['معتمد', 'yes'], pending: ['بانتظار الاعتماد', 'warn'], rejected: ['معاد للتعديل', 'no'], disabled: ['موقوف', ''], draft: ['مسودة', ''] };
  const QL = { economy: 'اقتصادي', standard: 'قياسي', premium: 'مميز', luxury: 'فاخر' };
  const sb = s => { const [t, c] = ST[s] || [s, '']; return `<span class="badge ${c}">${t}</span>`; };
  const sub = (location.hash.split(':')[1]) || 'services';
  const nav = `<div class="tabs">${[['services', 'الخدمات والعروض'], ['packages', 'الباقات'], ['bookings', 'الحجوزات'], ['audit', 'سجل التدقيق'], ['prices', 'مراجعة الأسعار وسجلها'], ['rules', 'قواعد التسعير والحوكمة']].map(([k, t]) => `<button data-s="${k}" class="${k === sub ? 'on' : ''}">${t}</button>`).join('')}</div>`;
  const go = k => { location.hash = 'offers:' + k; return adminOffers(); };
  const wire = () => $$('[data-s]').forEach(b => b.onclick = () => go(b.dataset.s));
  const P = $('#pane');

  // ---------- services list
  if (sub === 'services') {
    const svc = +(sessionStorage.getItem('svc') || 0), services = await api('/api/admin/services');
    P.innerHTML = nav + `<div class="bar"><button class="btn dark" id="sadd">+ خدمة جديدة</button><small>الخدمة تُعرَّف مرة واحدة، ولكل مقدّم (المنصة أو مورد) عرضه المستقل داخلها.</small></div>
<div class="grid3">${services.map(s => `<div class="card"><h3>${esc(s.name_ar)} ${s.is_active ? '' : '<span class="badge">مؤرشفة</span>'}</h3><p><span class="tag">${s.offers} عرض</span> ${s.pending ? `<span class="badge warn">${s.pending} بانتظار الاعتماد</span>` : ''}</p>
<div class="acts"><button class="btn gold sm" data-open="${s.id}">فتح</button><button class="btn out sm" data-se="${s.id}">تعديل</button><button class="btn out sm" data-sm="${s.id}">الوسائط</button></div></div>`).join('')}</div><div id="modal"></div>`;
    wire();
    $$('[data-sm]').forEach(b => b.onclick = () => MediaDialog({ base: '/api/admin', admin: true, entity: 'service', id: +b.dataset.sm, title: services.find(x => x.id == b.dataset.sm).name_ar }));
    $$('[data-open]').forEach(b => b.onclick = () => { sessionStorage.setItem('svc', b.dataset.open); go('service'); });
    const form = (s = {}, isNew) => `<div class="grid4">${isNew ? fld('slug', '', 'المعرّف (إنجليزي)', 'text', 'dir="ltr"') : ''}${fld('name_ar', s.name_ar, 'الاسم بالعربية')}${fld('name_en', s.name_en, 'الاسم بالإنجليزية')}${fld('sort_order', s.sort_order || 0, 'الترتيب', 'number')}
${isNew ? `<label class="f">التصنيف<input data-k="category" placeholder="مثل wedding-prep" dir="ltr"></label>` : ''}${fld('calc_template', s.calc_template, 'قالب الحاسبة (اختياري)', 'text', 'dir="ltr"')}${fld('cities', (JSON.parse(s.cities || '[]')).join('، '), 'المدن المدعومة (فارغ = الكل)')}</div>${area('description', s.description, 'الوصف', 3)}${sw('is_active', s.is_active !== 0, 'الخدمة ظاهرة ومفعّلة')}<button class="btn dark" id="msave">حفظ</button>`;
    const body = () => { const b = collect($('#modal')); b.cities = String(b.cities || '').split(/[,،]/).map(x => x.trim()).filter(Boolean); return b; };
    $('#sadd').onclick = () => modal('خدمة جديدة', form({}, true), async () => { await act(() => api('/api/admin/services', 'POST', body()), 'أُضيفت الخدمة'); go('services'); });
    $$('[data-se]').forEach(b => b.onclick = () => { const s = services.find(x => x.id == b.dataset.se); modal('تعديل الخدمة', form(s), async () => { await act(() => api('/api/admin/services/' + s.id, 'PUT', body()), 'تم الحفظ'); go('services'); }); });
    return;
  }

  // ---------- one service: tabs (info, providers, offers, bookings, history)
  if (sub === 'service') {
    const id = +sessionStorage.getItem('svc'), [services, offers, providers] = await Promise.all([api('/api/admin/services'), api(`/api/admin/services/${id}/offers`), api('/api/admin/providers')]);
    const s = services.find(x => x.id === id); if (!s) return go('services');
    const cardSvc = ['wedding-cards', 'e-invitations'].some(k => s.slug === k || s.category === k);
    const saved = sessionStorage.getItem('stab') || 'offers', tab = saved === 'models' && !cardSvc ? 'offers' : saved, tabs = [['info', 'المعلومات الأساسية'], ['providers', 'مقدمو الخدمة'], ['offers', 'العروض والأسعار'], ...(cardSvc ? [['models', 'نماذج البطاقات']] : []), ['bookings', 'الحجوزات'], ['history', 'سجل التعديلات']];
    const head = `${nav}<div class="bar"><button class="btn out sm" id="back">← الخدمات</button><h3 style="margin:0">${esc(s.name_ar)}</h3></div><div class="tabs">${tabs.map(([k, t]) => `<button data-st="${k}" class="${k === tab ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    const done = () => { $('#back').onclick = () => go('services'); wire(); $$('[data-st]').forEach(b => b.onclick = () => { sessionStorage.setItem('stab', b.dataset.st); adminOffers(); }); };
    if (tab === 'models') { $('#pane').innerHTML = head + '<div class="panel" id="cmadm">جارٍ التحميل…</div>'; done(); return CardModels($('#cmadm'), { base: '/api/admin', admin: true, serviceId: id }); }
    const offerForm = (o, prov) => { // create / edit dialog
      const tpl = o.template || s.template;
      modal(o.id ? `تعديل: ${esc(o.title)}` : `عرض جديد — ${esc(prov.name)}`, `<div id="oform"></div><button class="btn dark" id="msave">حفظ العرض</button>`, async () => {
        const v = get(); if (o.id) { const r = await act(() => api('/api/admin/offers/' + o.id, 'PUT', v), 'تم الحفظ'); if (r && r.pricing_changed) toast('تم إصدار نسخة تسعير جديدة'); }
        else await act(() => api('/api/admin/offers', 'POST', { ...v, service_id: s.id, provider_id: prov.id, status: 'approved' }), 'أُضيف العرض'); adminOffers();
      });
      var get = OfferForm($('#oform'), o, { tpl, admin: true });
    };
    if (tab === 'info') {
      P.innerHTML = head + `<div class="panel">${fld('name_ar', s.name_ar, 'الاسم بالعربية')}${fld('name_en', s.name_en, 'الاسم بالإنجليزية')}${fld('calc_template', s.calc_template, 'قالب الحاسبة')}${fld('sort_order', s.sort_order, 'الترتيب', 'number')}${fld('cities', JSON.parse(s.cities || '[]').join('، '), 'المدن المدعومة')}${area('description', s.description, 'الوصف', 3)}${sw('is_active', s.is_active !== 0, 'مفعّلة وظاهرة في الدليل', 'الأرشفة تخفي الخدمة دون حذف عروضها أو حجوزاتها')}<button class="btn dark" id="isave">حفظ</button></div><div id="modal"></div>`;
      done(); $('#isave').onclick = async () => { const b = collect(P); b.cities = String(b.cities).split(/[,،]/).map(x => x.trim()).filter(Boolean); await act(() => api('/api/admin/services/' + id, 'PUT', b), 'تم الحفظ'); adminOffers(); };
      return;
    }
    if (tab === 'providers') {
      const by = pid => offers.filter(o => o.provider_id === pid);
      P.innerHTML = head + `<p>المنصة تظهر أولاً. اربط أي مقدّم بالخدمة بإنشاء عرض له — دون تكرار الخدمة.</p><div class="panel"><table><tr><th>مقدّم الخدمة</th><th>النوع</th><th>الحالة</th><th>عروضه هنا</th><th>مدن التغطية</th><th></th></tr>${providers.map(p => `<tr><td>${esc(p.name)}</td><td>${p.kind === 'platform' ? '<span class="badge yes">المنصة</span>' : 'مورد'}</td><td>${p.status === 'approved' ? '<span class="badge yes">معتمد</span>' : `<span class="badge warn">${p.status === 'suspended' ? 'موقوف' : 'بانتظار الاعتماد'}</span>`}</td>
<td>${by(p.id).length || '—'}</td><td>${esc(p.areas || 'كل المدن')} <button class="btn out sm" data-areas="${p.id}">تعديل</button></td><td><button class="btn gold sm" data-new="${p.id}">+ عرض في هذه الخدمة</button></td></tr>`).join('')}</table></div><div id="modal"></div>`;
      done();
      $$('[data-new]').forEach(b => b.onclick = () => offerForm({ title: '', quality: 'standard', rules: {}, extras: {}, features: [], availability: [], cities: [], pricing_model: 'calculator' }, providers.find(p => p.id == b.dataset.new)));
      $$('[data-areas]').forEach(b => b.onclick = () => { const p = providers.find(x => x.id == b.dataset.areas); modal('مدن تغطية ' + esc(p.name), `${fld('cities', p.areas || '', 'المدن (مفصولة بفاصلة؛ فارغ = كل المدن)')}<button class="btn dark" id="msave">حفظ</button>`, async () => { await act(() => api(`/api/admin/providers/${p.id}/areas`, 'PUT', { cities: collect($('#modal')).cities.split(/[,،]/).map(x => x.trim()).filter(Boolean) }), 'تم الحفظ'); adminOffers(); }); });
      return;
    }
    if (tab === 'offers') {
      P.innerHTML = head + `<div class="panel"><table><tr><th>مقدّم الخدمة</th><th>العرض</th><th>الجودة</th><th>السعر الابتدائي</th><th>الحالة</th><th>نسخة التسعير</th><th></th></tr>${offers.map(o => `<tr class="${o.is_active ? '' : 'dim'}"><td>${o.provider_kind === 'platform' ? '<span class="badge yes">المنصة</span> ' : ''}${esc(o.provider_name)}</td><td>${esc(o.title)}${o.is_primary ? ' <small>(أساسي)</small>' : ''}${o.pricing_model !== 'calculator' ? ` <small>[${o.pricing_model === 'quote' ? 'عرض سعر' : 'باقات المنصة'}]</small>` : ''}</td><td>${QL[o.quality]}</td><td>${o.price_from != null ? fmt(o.price_from) : '—'}</td>
<td>${sb(o.status)}${o.priced ? '' : ' <span class="badge no">بلا أسعار — لا يظهر للعملاء</span>'}${o.pending_price ? ' <span class="badge warn">تعديل سعر بانتظار المراجعة</span>' : ''}${o.is_active ? '' : ' <span class="badge">غير متاح</span>'}${o.review_note ? `<br><small>${esc(o.review_note)}</small>` : ''}</td><td>v${o.version}</td><td class="acts">${o.status !== 'approved' ? `<button class="btn gold sm" data-ap="${o.id}">اعتماد</button>` : ''}${o.status === 'pending' ? `<button class="btn out sm" data-rj="${o.id}">إعادة للتعديل</button>` : ''}
<button class="btn out sm" data-ed="${o.id}">تعديل</button><button class="btn out sm" data-om="${o.id}">الوسائط</button><button class="btn out sm" data-tg="${o.id}">${o.is_active ? 'إيقاف التوافر' : 'تفعيل'}</button><button class="btn out sm" data-hi="${o.id}">السجل</button>${o.status === 'approved' && o.pricing_model !== 'invite_plan' ? `<button class="btn out sm" data-dis="${o.id}">إيقاف العرض</button>` : ''}${o.is_primary || o.pricing_model === 'invite_plan' ? '' : `<button class="btn out sm" data-rm="${o.id}">حذف</button>`}</td></tr>`).join('') || '<tr><td colspan="7">لا توجد عروض بعد — أضف عرضاً من تبويب «مقدمو الخدمة».</td></tr>'}</table></div><div id="modal"></div>`;
      done(); const O = i => offers.find(o => o.id == i);
      const st = (i, status, note) => act(() => api(`/api/admin/offers/${i}/status`, 'POST', { status, note }), 'تم').then(adminOffers);
      $$('[data-ap]').forEach(b => b.onclick = () => st(b.dataset.ap, 'approved')); $$('[data-dis]').forEach(b => b.onclick = () => st(b.dataset.dis, 'disabled'));
      $$('[data-rj]').forEach(b => b.onclick = () => { const n = prompt('سبب الإعادة للتعديل (يظهر للمورد):'); if (n !== null) st(b.dataset.rj, 'rejected', n); });
      $$('[data-tg]').forEach(b => b.onclick = async () => { await act(() => api(`/api/admin/offers/${b.dataset.tg}/toggle`, 'POST'), 'تم'); adminOffers(); });
      $$('[data-rm]').forEach(b => b.onclick = async () => { if (confirm('حذف العرض نهائياً؟')) { await act(() => api('/api/admin/offers/' + b.dataset.rm, 'DELETE'), 'تم الحذف'); adminOffers(); } });
      $$('[data-om]').forEach(b => b.onclick = () => MediaDialog({ base: '/api/admin', admin: true, entity: 'offer', id: +b.dataset.om, title: O(b.dataset.om).title }));
      $$('[data-ed]').forEach(b => b.onclick = () => offerForm(O(b.dataset.ed)));
      $$('[data-hi]').forEach(b => b.onclick = async () => { const h = await api(`/api/admin/offers/${b.dataset.hi}/history`); modal('سجل العرض', `<p>الحجوزات المرتبطة: <b>${h.bookings}</b></p><h4>تغييرات الأسعار</h4>${h.pricing.map(p => `<div class="panel"><b>نسخة ${p.version}</b> — ${esc(p.actor)} — ${dt(p.created_at)}<br><small dir="ltr">${esc(p.new_rules)}</small></div>`).join('') || '—'}<h4>سجل التدقيق</h4>${h.audit.map(a => `<div class="ln">${esc(a.action)} · ${esc(a.actor)} · ${dt(a.created_at)}</div>`).join('') || '—'}`); });
      return;
    }
    if (tab === 'bookings') {
      const bk = (await api('/api/admin/bookings')).filter(b => b.items.some(i => offers.some(o => o.id === i.offer_id)));
      P.innerHTML = head + `<div class="panel"><table><tr><th>#</th><th>العميل</th><th>البنود في هذه الخدمة</th><th>الإجمالي</th><th>الحالة</th></tr>${bk.map(b => `<tr><td>${b.id}</td><td>${esc(b.customer_name)}<br><small dir="ltr">${esc(b.customer_phone)}</small></td><td>${b.items.filter(i => offers.some(o => o.id === i.offer_id)).map(i => `${esc(i.offer)} — ${esc(i.provider)} (${fmt(i.amount)}، نسخة ${i.version})`).join('<br>')}</td><td>${fmt(b.total)}</td><td>${b.status}</td></tr>`).join('') || '<tr><td colspan="5">لا توجد حجوزات.</td></tr>'}</table></div>`; done(); return;
    }
    const au = (await api('/api/admin/audit')).filter(a => a.entity === 'offer' && offers.some(o => o.id === a.entity_id) || a.entity === 'service' && a.entity_id === id);
    P.innerHTML = head + `<div class="panel">${au.map(a => `<div class="ln">${dt(a.created_at)} — <b>${esc(a.action)}</b> — ${esc(a.actor)} #${a.entity_id}</div>`).join('') || 'لا توجد تعديلات مسجلة.'}</div>`; done(); return;
  }

  if (sub === 'packages') {
    const [pk, svcs] = await Promise.all([api('/api/admin/packages'), api('/api/admin/services')]);
    const allOffers = (await Promise.all(svcs.map(s => api(`/api/admin/services/${s.id}/offers`).then(r => r.filter(o => o.status === 'approved' && o.pricing_model === 'calculator').map(o => ({ ...o, sname: s.name_ar }))))) ).flat();
    P.innerHTML = nav + `<div class="bar"><button class="btn dark" id="padd">+ باقة جديدة</button><small>الباقة تجمع عروضاً من عدة مقدّمين؛ خصم الباقة يُحتسب مرة واحدة على أسعار العروض دون خصوماتها الترويجية.</small></div>
${pk.map(p => `<div class="panel"><h3>${esc(p.title)} ${p.is_active ? '' : '<span class="badge">موقوفة</span>'} ${p.quote.available ? '' : '<span class="badge no">غير مكتملة التوافر</span>'}</h3><p>${p.quote.items.map(i => `${esc(i.service || '')} — ${esc(i.title || '')} <small>(${esc(i.provider || '')})</small>`).join('<br>')}</p><p>الإجمالي: <b>${fmt(p.quote.total)}</b> ر.س (خصم ${p.discount_pct}%)</p><div class="acts"><button class="btn out sm" data-pe="${p.id}">تعديل</button><button class="btn out sm" data-pd="${p.id}">حذف</button></div></div>`).join('') || '<p>لا توجد باقات.</p>'}<div id="modal"></div>`;
    wire();
    const pform = p => modal(p ? 'تعديل باقة' : 'باقة جديدة', `${fld('title', p ? p.title : '', 'اسم الباقة')}${area('description', p ? p.description : '', 'الوصف', 2)}${fld('discount_pct', p ? p.discount_pct : 0, 'خصم الباقة %', 'number')}${sw('is_active', !p || p.is_active, 'الباقة ظاهرة')}
<h4>العروض ومواصفات كل بند</h4><p><small>كل بند: اختر العرض واكتب مواصفاته بصيغة JSON، مثل {"q":{"guests":200},"o":{"level":"lux"},"a":["kosha"]}</small></p><div id="pitems"></div><button class="btn out sm" id="pmore">+ بند</button> <button class="btn dark" id="msave">حفظ</button>`, async () => {
      const items = $$('#pitems .prow').map(r => { let inp = {}; try { inp = JSON.parse(r.querySelector('textarea').value || '{}'); } catch { throw new Error('JSON غير صالح في أحد البنود'); } return { offer_id: +r.querySelector('select').value, inputs: inp }; });
      const b = collect($('#modal')); delete b.q; await act(() => api(p ? '/api/admin/packages/' + p.id : '/api/admin/packages', p ? 'PUT' : 'POST', { ...b, items }), 'تم الحفظ'); adminOffers();
    });
    const row = it => { const d = document.createElement('div'); d.className = 'prow bar'; d.innerHTML = `<select>${allOffers.map(o => `<option value="${o.id}" ${it && it.offer_id === o.id ? 'selected' : ''}>${esc(o.sname)} — ${esc(o.provider_name)} — ${esc(o.title)}</option>`).join('')}</select><textarea rows="1" dir="ltr">${esc(it ? it.inputs : '{}')}</textarea>`; $('#pitems').append(d); };
    const open = p => { pform(p); (p ? p.items : [null]).forEach(row); $('#pmore').onclick = () => row(null); };
    $('#padd').onclick = () => open(null); $$('[data-pe]').forEach(b => b.onclick = () => open(pk.find(x => x.id == b.dataset.pe)));
    $$('[data-pd]').forEach(b => b.onclick = async () => { if (confirm('حذف الباقة؟')) { await act(() => api('/api/admin/packages/' + b.dataset.pd, 'DELETE'), 'تم'); adminOffers(); } });
    return;
  }

  if (sub === 'bookings') {
    const bk = await api('/api/admin/bookings');
    P.innerHTML = nav + `<div class="panel"><table><tr><th>#</th><th>العميل</th><th>التاريخ/المدينة</th><th>البنود (مقدّم الخدمة · العرض · المبلغ المثبّت)</th><th>الإجمالي</th><th>الحالة</th></tr>${bk.map(b => `<tr><td>${b.id}<br><small>${dt(b.created_at)}</small></td><td>${esc(b.customer_name)}<br><small dir="ltr">${esc(b.customer_phone)}</small></td><td>${esc(b.event_date || '—')}<br>${esc(b.city || '')}</td>
<td>${b.items.map(i => `${esc(i.service)} · ${esc(i.provider)} · ${esc(i.offer)} · ${fmt(i.amount)} <small>(نسخة تسعير ${i.version})</small>`).join('<br>')}</td><td>${fmt(b.total)}</td><td><select data-bs="${b.id}">${['requested', 'confirmed', 'completed', 'cancelled'].map(s => `<option value="${s}" ${b.status === s ? 'selected' : ''}>${{ requested: 'طلب جديد', confirmed: 'مؤكد', completed: 'مكتمل', cancelled: 'ملغي' }[s]}</option>`).join('')}</select></td></tr>`).join('') || '<tr><td colspan="6">لا توجد حجوزات بعد.</td></tr>'}</table></div>`;
    wire(); $$('[data-bs]').forEach(s => s.onchange = () => act(() => api(`/api/admin/bookings/${s.dataset.bs}/status`, 'POST', { status: s.value }), 'تم'));
    return;
  }

  if (sub === 'audit') {
    const a = await api('/api/admin/audit');
    P.innerHTML = nav + `<div class="panel"><table><tr><th>الوقت</th><th>المنفّذ</th><th>الإجراء</th><th>الكيان</th><th>التفاصيل</th></tr>${a.map(x => `<tr><td>${dt(x.created_at)}</td><td>${esc(x.actor)}</td><td>${esc(x.action)}</td><td>${esc(x.entity)} #${x.entity_id ?? ''}</td><td><small dir="ltr">${esc(x.detail || '')}</small></td></tr>`).join('')}</table></div>`; wire(); return;
  }

  // ---------- price review queue + the log of every price change
  if (sub === 'prices') {
    const [pc, log] = await Promise.all([api('/api/admin/price-changes'), api('/api/admin/price-log?limit=200')]);
    const EV = { applied: ['طُبّق', 'yes'], submitted: ['قُدّم للمراجعة', 'warn'], approved: ['اعتُمد', 'yes'], rejected: ['رُفض', 'no'] };
    const fl = (o, p = '') => Object.entries(o || {}).flatMap(([k, v]) => v && typeof v === 'object' ? fl(v, p + k + '.') : [[p + k, v]]);
    const diff = (a, b) => { const x = Object.fromEntries(fl(a)), y = Object.fromEntries(fl(b)); return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(k => x[k] !== y[k]).map(k => `<small>${esc(k.replace(/^r\./, '').replace(/^e\./, 'إضافات: '))}: ${x[k] ?? '—'} ← ${y[k] ?? '—'}</small>`).join('<br>') || '<small>—</small>'; };
    P.innerHTML = nav + `<div class="panel"><h3>طلبات تعديل الأسعار بانتظار المراجعة</h3><p class="hint">السعر الحالي يبقى ساري المفعول للعملاء حتى الاعتماد، وعند الاعتماد يتغير فوراً في الدليل وصفحات العرض والحجز، ويُبلَّغ أصحاب السلات غير المدفوعة. الحجوزات المؤكدة لا يمسّها أي تعديل. السياسة الحالية: ${pc.policy.reviewAll ? '<b>كل تعديل من المورد يُراجع</b>' : pc.policy.thresholdPct ? `<b>يُراجع التعديل الذي يبلغ ${pc.policy.thresholdPct}% أو أكثر</b>` : '<b>لا مراجعة (تعديلات الموردين تسري فوراً)</b>'} — تُضبط من «قواعد التسعير والحوكمة».</p>
${pc.pending.length ? `<table><tr><th>العرض</th><th>مقدّم الخدمة</th><th>التغيير (الحالي ← المطلوب)</th><th>الفرق</th><th>طلبه</th><th></th></tr>${pc.pending.map(p => `<tr><td>${esc(p.service)} — ${esc(p.title)}</td><td>${esc(p.provider)}</td><td>${diff({ r: p.current.rules, e: p.current.extras }, { r: p.requested.rules, e: p.requested.extras })}</td><td>${p.shift}%</td><td><small>${esc(p.by)}<br>${dt(p.at)}</small></td><td class="acts"><button class="btn gold sm" data-pa="${p.offerId}:${p.version}">اعتماد</button><button class="btn out sm" data-pr="${p.offerId}:${p.version}">رفض</button></td></tr>`).join('')}</table>` : '<p>لا طلبات معلّقة.</p>'}</div>
<div class="panel"><h3>سجل تعديلات الأسعار</h3><div class="bar"><select id="pev"><option value="">كل الأحداث</option>${Object.entries(EV).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select></div>
<table id="plog"><tr><th>الوقت</th><th>العرض</th><th>مقدّم الخدمة</th><th>الحدث</th><th>التغيير (السابق ← الجديد)</th><th>بواسطة</th></tr>${log.map(h => `<tr data-ev="${h.event}"><td>${dt(h.at)}</td><td>${esc(h.service)} — ${esc(h.title)} <small>(v${h.version})</small></td><td>${h.providerKind === 'platform' ? '<span class="badge yes">المنصة</span> ' : ''}${esc(h.provider)}</td><td><span class="badge ${(EV[h.event] || [])[1] || ''}">${(EV[h.event] || [h.event])[0]}</span>${h.note ? `<br><small>${esc(h.note)}</small>` : ''}</td><td>${diff({ r: h.old.rules, e: h.old.extras }, { r: h.new.rules, e: h.new.extras })}</td><td><small>${esc(h.actor)}</small></td></tr>`).join('')}</table></div>`;
    wire();
    $('#pev').onchange = e => $$('#plog tr[data-ev]').forEach(r => { r.hidden = !!e.target.value && r.dataset.ev !== e.target.value; });
    $$('[data-pa]').forEach(b => { b.onclick = async () => { const [o, v] = b.dataset.pa.split(':'); await act(() => api(`/api/admin/price-changes/${o}/${v}/approve`, 'POST', {}), 'اعتُمد السعر الجديد'); adminOffers(); }; });
    $$('[data-pr]').forEach(b => { b.onclick = async () => { const n = prompt('سبب الرفض (يصل للمورد):'); if (!n) return; const [o, v] = b.dataset.pr.split(':'); await act(() => api(`/api/admin/price-changes/${o}/${v}/reject`, 'POST', { note: n }), 'رُفض الطلب'); adminOffers(); }; });
    return;
  }

  // rules & governance (settings)
  const S = await api('/api/admin/settings');
  P.innerHTML = nav + `<div class="panel" id="rs"><h3>قواعد التسعير والحوكمة</h3>${fld('vatPercent', S.vatPercent ?? 0, 'ضريبة القيمة المضافة % (تظهر كسطر مستقل في كل سعر؛ 0 = بدون)', 'number', 'min="0" max="100" step="any"')}
${fld('platformPhone', S.platformPhone || '', 'جوال واتساب المنصة (لاستقبال حجوزات عروض المنصة)', 'text', 'dir="ltr" placeholder="9665xxxxxxxx"')}
${sw('vendorPriceReview', S.vendorPriceReview, 'مراجعة كل تعديل لأسعار الموردين', 'عند التفعيل يبقى السعر المعتمد ساري المفعول ويظهر للعملاء، ويُحفظ تعديل المورد طلباً معلّقاً في «مراجعة الأسعار وسجلها» حتى يعتمده الأدمن. عروض الموردين الجديدة تحتاج اعتماداً دائماً. تعديلات المنصة نفسها تسري فوراً وتُسجَّل باسم من أجراها.')}
${fld('priceReviewPct', S.priceReviewPct ?? 0, 'أو: راجع فقط التعديل الذي يبلغ هذه النسبة % أو أكثر (0 = بلا حد؛ يعمل عندما يكون الخيار السابق مطفأً)', 'number', 'min="0" max="1000" step="any"')}
<button class="btn dark" id="rsv">حفظ</button></div>`; wire();
  $('#rsv').onclick = () => saveSettings($('#rs'));
};
