// «الأسعار والميزات»: fair comparison of every provider's offer for one service, plus the cart and booking flow.
// All prices come from the server (/api/.../compare, /api/cart/validate, /api/bookings); nothing is computed here.
(() => {
  const QL = { economy: 'اقتصادي', standard: 'قياسي', premium: 'مميز', luxury: 'فاخر' };
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const toast = (m, bad) => { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 3200); };
  const sar = n => n === 0 ? 'مشمول' : `${fmt(n)} ر.س`;
  // the cart is also kept on the server (token in this browser; the signed-in user's open cart follows them to another device) so an abandoned cart can be recovered
  const tok = () => { let t = localStorage.getItem('il_ct'); if (!t) { t = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)).replace(/[^\w-]/g, ''); localStorage.setItem('il_ct', t); } return t; };
  let syncTm; const syncCart = () => { clearTimeout(syncTm); syncTm = setTimeout(() => { let c = {}; try { c = JSON.parse(localStorage.getItem('il_cust') || '{}'); } catch {}
    fetch('/api/cart-sync', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: tok(), name: c.name, phone: c.phone, items: cart.get().map(i => ({ offerId: i.offerId, modelId: i.modelId, title: i.title, provider: i.provider, inputs: i.inputs, total: i.total })) }) }).catch(() => {}); }, 700); };
  const cart = { get: () => { try { return JSON.parse(localStorage.getItem('il_cart') || '[]'); } catch { return []; } }, set: v => { localStorage.setItem('il_cart', JSON.stringify(v)); cart.badge(); syncCart(); },
    badge: () => $$('[data-cartn]').forEach(e => { const n = cart.get().length; e.textContent = n; e.hidden = !n; }) };
  window.ilCart = cart; cart.badge();
  if (!cart.get().length) fetch('/api/cart-sync?token=' + encodeURIComponent(tok())).then(r => r.json()).then(j => { if (j.items && j.items.length && !cart.get().length) { localStorage.setItem('il_cart', JSON.stringify(j.items)); cart.badge(); if (document.getElementById('cartbox')) location.reload(); } }).catch(() => {});

  // ---------- comparison on a service page
  const box = document.getElementById('ofbox');
  if (box && D.svcs && D.svcs.length) {
    const fresh = () => ({ city: '', date: '', q: {}, o: {}, a: [], quality: '', sort: 'priority' }); let S = fresh(), svc = D.svcs[0].slug, data, picked = new Set(), tm, seq = 0;
    const inputs = () => ({ city: S.city, date: S.date, q: S.q, o: S.o, a: S.a });
    async function load() {
      const my = ++seq;
      try { const r = await fetch(`/api/services/${svc}/compare`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inputs: inputs(), quality: S.quality, sort: S.sort }) });
        if (my !== seq) return; if (!r.ok) throw 0; const first = !data; data = await r.json(); if (first) controls(); list();
      } catch { box.querySelector('#oflist').innerHTML = '<div class="panel">تعذر تحميل العروض حالياً، حاول مرة أخرى.</div>'; }
    }
    const later = () => { clearTimeout(tm); tm = setTimeout(load, 250); };

    function controls() {
      const t = data.template, qty = t.items.filter(i => i.t === 'qty'), opt = t.items.filter(i => i.t === 'opt'), add = t.items.filter(i => i.t === 'add');
      qty.forEach(i => S.q[i.k] = i.def);
      box.querySelector('#ofctl').innerHTML = `${D.svcs.length > 1 ? `<label class="f">الخدمة<select data-svc>${D.svcs.map(x => `<option value="${esc(x.slug)}" ${x.slug === svc ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>` : ''}<div class="ofgrid">
<label class="f">المدينة<select data-c="city"><option value="">أي مدينة</option>${data.cities.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>
<label class="f">تاريخ المناسبة<input type="date" data-c="date" min="${new Date().toISOString().slice(0, 10)}"></label>
${qty.map(i => `<label class="f">${esc(i.label)}<input type="number" data-q="${i.k}" min="${i.min}" max="${i.max}" value="${i.def}"></label>`).join('')}
${opt.map(i => `<label class="f">${esc(i.label)}<select data-o="${i.k}"><option value="">الأقل سعراً لدى كل مقدّم</option>${i.choices.map(c => `<option value="${c.k}">${esc(c.label)}</option>`).join('')}</select></label>`).join('')}
<label class="f">مستوى الجودة<select data-c="quality"><option value="">الكل</option>${Object.entries(QL).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
<label class="f">الترتيب<select data-c="sort"><option value="priority">الافتراضي</option><option value="price">الأقل سعراً</option><option value="quality">الأعلى جودة</option></select></label></div>
${add.length ? `<div class="adds">${add.map(i => `<label class="add"><input type="checkbox" data-a="${i.k}"><span>${esc(i.label)}</span></label>`).join('')}</div>` : ''}`;
      const ctl = box.querySelector('#ofctl');
      ctl.oninput = ctl.onchange = e => {
        const el = e.target, d = el.dataset;
        if (d.svc !== undefined) { svc = el.value; S = fresh(); picked = new Set(); data = null; box.querySelector('#ofctl').innerHTML = ''; return load(); }
        if (d.c) S[d.c] = el.value; else if (d.q !== undefined) { const i = t.items.find(x => x.k === d.q); if (el.value === '') return; S.q[d.q] = Math.min(i.max, Math.max(i.min, Math.round(+el.value))); }
        else if (d.o !== undefined) { if (el.value) S.o[d.o] = el.value; else delete S.o[d.o]; }
        else if (d.a !== undefined) S.a = el.checked ? [...new Set([...S.a, d.a])] : S.a.filter(x => x !== d.a);
        later();
      };
      ctl.addEventListener('change', e => { const d = e.target.dataset; if (d.q !== undefined) e.target.value = S.q[d.q]; });
    }

    const feat = f => `<li class="${f.included ? 'y' : 'n'}"><i class="fa-solid ${f.included ? 'fa-check' : 'fa-xmark'}"></i> ${esc(f.label)}</li>`;
    function card(o) {
      const p = o.provider, qt = o.quote, plat = p.kind === 'platform';
      const price = qt.external ? `<div class="ofp"><small>${esc(qt.note)}</small><b>${sar(qt.total)}</b></div>`
        : qt.quoteOnly ? `<div class="ofp"><b>بطلب عرض سعر</b></div>`
        : qt.available ? `<div class="ofp"><small>السعر لمواصفاتك</small><b>${fmt(qt.total)} <i>ر.س</i></b></div>`
        : `<div class="ofp na"><b>غير متاح بهذه المواصفات</b><small>${esc(qt.reason || '')}</small></div>`;
      const lines = qt.available && !qt.external && !qt.quoteOnly ? `<details class="ofd"><summary>تفاصيل السعر</summary>${qt.lines.map(l => `<div class="ln"><span>${esc(l.label)}</span><b>${sar(l.amount)}</b></div>`).join('')}
${qt.discount ? `<div class="ln"><span>خصم (${qt.discountPct}%)</span><b>- ${sar(qt.discount)}</b></div>` : ''}${qt.vat ? `<div class="ln"><span>ضريبة القيمة المضافة (${qt.vatPct}%)</span><b>${sar(qt.vat)}</b></div>` : ''}
${qt.missing && qt.missing.length ? `<p class="ofm">غير متوفر لدى المقدّم: ${qt.missing.map(esc).join('، ')}</p>` : ''}</details>` : '';
      const terms = (o.terms || o.cancellation || o.lead_days != null || o.deposit_pct != null) ? `<details class="ofd"><summary>شروط الحجز والإلغاء</summary>${o.lead_days != null ? `<p>مدة التجهيز: ${o.lead_days} يوم</p>` : ''}${o.deposit_pct != null ? `<p>عربون الحجز: ${o.deposit_pct}%</p>` : ''}${o.terms ? `<p>${esc(o.terms)}</p>` : ''}${o.cancellation ? `<p><b>الإلغاء:</b> ${esc(o.cancellation)}</p>` : ''}</details>` : '';
      const act = qt.external ? `<a class="btn dark sm" href="${esc(qt.link)}">ابدأ الآن</a>` : `<button class="btn dark sm" data-add="${o.id}" ${qt.available && !qt.quoteOnly ? '' : 'disabled'}><i class="fa-solid fa-cart-plus"></i> أضف للسلة</button>`;
      return `<article class="ofc${plat ? ' plat' : ''}${qt.available ? '' : ' off'}">
<div class="oft">${plat ? '<span class="badge yes"><i class="fa-solid fa-circle-check"></i> مقدمة من المنصة</span>' : `<span class="tag">${esc(p.name)}</span>`}<span class="badge">${QL[o.quality]}</span></div>
<div class="ofh">${p.cover ? `<img loading="lazy" src="/media/${p.cover}/thumb" alt="">` : `<span class="ofi"><i class="fa-solid ${plat ? 'fa-crown' : 'fa-store'}"></i></span>`}<div><h3>${esc(o.title)}</h3><small>${plat ? 'ارحبوا' : esc(p.name)}${o.cities.length ? ' · ' + esc(o.cities.slice(0, 3).join('، ')) : ''}</small></div></div>
${o.description ? `<p class="ofdesc">${esc(o.description.slice(0, 160))}</p>` : ''}
${window.MediaBox ? MediaBox.html(o.media, { max: 4, small: true }) : ''}
${o.features.length ? `<ul class="off">${o.features.slice(0, 6).map(feat).join('')}</ul>` : ''}
${price}${lines}${terms}
<div class="ofa">${act}${p.vendorId ? `<a class="btn out sm" href="/vendors/${p.vendorId}">عن المورد</a>` : ''}${qt.external ? '' : `<label class="cmp"><input type="checkbox" data-cmp="${o.id}" ${picked.has(o.id) ? 'checked' : ''}> قارن</label>`}</div></article>`;
    }
    function list() {
      const L = box.querySelector('#oflist');
      L.innerHTML = data.offers.length ? data.offers.map(card).join('') : '<div class="panel">لا توجد عروض معتمدة لهذه الخدمة حالياً.</div>';
      const n = data.offers.filter(o => o.quote.available && !o.quote.external && !o.quote.quoteOnly).length;
      box.querySelector('#ofcount').textContent = `${data.offers.length} عرض · ${n} متاح بهذه المواصفات`;
      table();
    }
    function table() {
      const T = box.querySelector('#oftable'), sel = data.offers.filter(o => picked.has(o.id));
      if (sel.length < 2) { T.innerHTML = picked.size ? '<p class="note">اختر عرضاً آخر على الأقل للمقارنة.</p>' : ''; return; }
      const feats = [...new Set(sel.flatMap(o => o.features.map(f => f.label)))], best = Math.min(...sel.filter(o => o.quote.available && !o.quote.quoteOnly).map(o => o.quote.total));
      const row = (k, fn) => `<tr><th>${k}</th>${sel.map(o => `<td>${fn(o)}</td>`).join('')}</tr>`;
      T.innerHTML = `<div class="panel"><h3>مقارنة العروض المختارة</h3><div class="tscroll"><table class="cmpt"><tr><th></th>${sel.map(o => `<th>${esc(o.title)}<br><small>${esc(o.provider.kind === 'platform' ? 'المنصة' : o.provider.name)}</small></th>`).join('')}</tr>
${row('السعر لمواصفاتك', o => o.quote.available && !o.quote.quoteOnly ? `<b class="${o.quote.total === best ? 'best' : ''}">${fmt(o.quote.total)} ر.س</b>${o.quote.total === best ? ' <span class="badge yes">الأقل</span>' : ''}` : '<span class="badge no">غير متاح</span>')}
${row('مستوى الجودة', o => QL[o.quality])}${row('مدة التجهيز', o => o.lead_days != null ? o.lead_days + ' يوم' : '—')}${row('العربون', o => o.deposit_pct != null ? o.deposit_pct + '%' : '—')}
${feats.map(f => row(esc(f), o => { const x = o.features.find(y => y.label === f); return x ? (x.included ? '<i class="fa-solid fa-check yes"></i>' : '<i class="fa-solid fa-xmark no"></i>') : '<i class="fa-solid fa-xmark no"></i>'; })).join('')}
${row('الإلغاء', o => esc(o.cancellation || '—'))}</table></div></div>`;
    }
    box.onclick = e => {
      const a = e.target.closest('[data-add]'); if (a) {
        const o = data.offers.find(x => x.id === +a.dataset.add); if (!o || !o.quote.available) return;
        const c = cart.get().filter(x => x.offerId !== o.id); c.push({ offerId: o.id, title: o.title, provider: o.provider.name, service: data.service.name, inputs: o.quote.inputs, total: o.quote.total, version: o.version }); cart.set(c);
        toast('أُضيف إلى السلة'); }
    };
    box.onchange = e => { const c = e.target.dataset.cmp; if (c) { e.target.checked ? picked.add(+c) : picked.delete(+c); table(); } };
    load();
  }

  // ---------- service packages (multi-provider bundles)
  const pk = document.getElementById('pkbox');
  if (pk && D.svcs) fetch('/api/packages').then(r => r.json()).then(all => {
    const mine = all.filter(p => p.items.some(i => D.svcs.some(x => x.slug === i.serviceSlug))); if (!mine.length) return;
    pk.innerHTML = `<section class="sec alt"><div class="head"><span class="pill">باقات جاهزة</span><h2>باقات تجمع عدة مقدّمي خدمة بخصم واحد</h2></div><div class="grid3">${mine.map(p => `<div class="card"><h3>${esc(p.title)}</h3><p>${esc(p.description || '')}</p>
<ul class="off">${p.items.map(i => `<li class="y"><i class="fa-solid fa-check"></i> ${esc(i.service)} — ${esc(i.provider)}</li>`).join('')}</ul>
<div class="ofp"><small>${p.discountPct ? `بعد خصم الباقة ${p.discountPct}%` : 'إجمالي الباقة'}</small><b>${fmt(p.total)} <i>ر.س</i></b></div><a class="btn dark sm" href="/cart?package=${p.id}">احجز الباقة</a></div>`).join('')}</div></section>`;
  }).catch(() => {});

  // ---------- cart + booking page
  const cp = document.getElementById('cartbox'); if (!cp) return;
  const pid = +new URLSearchParams(location.search).get('package') || 0;
  let items = [], pkg = null, accepted = false;
  const money = n => `${fmt(n)} ر.س`;
  async function render() {
    let body = '', total = 0, empty = false;
    if (pid) {
      pkg = (await fetch('/api/packages').then(r => r.json())).find(p => p.id === pid);
      if (!pkg) { cp.innerHTML = '<div class="panel">الباقة غير متاحة حالياً. <a class="more" href="/vendors">تصفح الخدمات</a></div>'; return; }
      total = pkg.total;
      body = `<div class="panel"><h3>${esc(pkg.title)}</h3>${pkg.items.map(i => `<div class="ln"><span>${esc(i.service)} — ${esc(i.title)} <small>(${esc(i.provider)})</small></span><b>${money(i.amount)}</b></div>`).join('')}
${pkg.discount ? `<div class="ln"><span>خصم الباقة (${pkg.discountPct}%)</span><b>- ${money(pkg.discount)}</b></div>` : ''}${pkg.vat ? `<div class="ln"><span>الضريبة</span><b>${money(pkg.vat)}</b></div>` : ''}</div>`;
    } else {
      const raw = cart.get(); empty = !raw.length;
      if (!empty) { const v = await fetch('/api/cart/validate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: raw }) }).then(r => r.json());
        items = raw.map((it, i) => ({ ...it, v: v.items[i] })); }
      total = items.reduce((a, i) => a + (i.v.available ? i.v.total : 0), 0);
      body = items.map((i, n) => { const v = i.v, ch = v.changed && v.available;
        return `<div class="panel ci${v.available ? '' : ' off'}"><div class="oft"><b>${esc(i.service)}</b><button class="btn out sm" data-rm="${n}">إزالة</button></div><h3>${esc(i.title)} <small>— ${esc(i.provider)}</small></h3>
${v.available ? `${ch ? `<p class="notice">تغيّر السعر من ${money(i.total)} إلى <b>${money(v.total)}</b>. يلزم موافقتك لإكمال الحجز.</p>` : ''}${v.quote.lines.map(l => `<div class="ln"><span>${esc(l.label)}</span><b>${sar(l.amount)}</b></div>`).join('')}<div class="ln"><span><b>الإجمالي</b></span><b>${money(v.total)}</b></div>` : `<p class="notice">${esc(v.reason || 'لم يعد العرض متاحاً')} — أزله أو اختر عرضاً آخر.</p>`}</div>`; }).join('');
    }
    if (empty) { cp.innerHTML = '<div class="panel">السلة فارغة. <a class="more" href="/vendors">تصفح الخدمات</a></div>'; return; }
    const changed = items.some(i => i.v.changed && i.v.available), bad = items.some(i => !i.v.available);
    cp.innerHTML = `<div class="vgrid"><div>${body}</div><aside class="sum"><h3>بيانات الحجز</h3>
<form id="bk"><input name="name" placeholder="الاسم" required><input name="phone" placeholder="جوال واتساب" inputmode="tel" required><input name="city" placeholder="مدينة المناسبة"><label class="f">تاريخ المناسبة<input name="date" type="date"></label><textarea name="notes" rows="2" placeholder="ملاحظات (اختياري)"></textarea>
<div class="tot"><span>الإجمالي</span><b>${fmt(total)}</b><small>ريال سعودي</small></div>
${changed ? '<label class="add"><input type="checkbox" name="okchg" required><span>أوافق على الأسعار المحدّثة أعلاه</span></label>' : ''}
<label class="add"><input type="checkbox" name="terms" required><span>أوافق على شروط الحجز وسياسة الإلغاء للعروض المختارة</span></label>
<button class="btn dark wide" ${bad ? 'disabled' : ''}>تأكيد الحجز</button><p class="err" id="err"></p><p class="pay">تُثبَّت الأسعار والشروط لحظة التأكيد ولا تتأثر بأي تعديل لاحق.</p></form></aside></div>`;
    cp.onclick = e => { const r = e.target.closest('[data-rm]'); if (r) { cart.set(cart.get().filter((_, i) => i !== +r.dataset.rm)); render(); } };
    document.getElementById('bk').onchange = e => { const f = Object.fromEntries(new FormData(e.currentTarget)); localStorage.setItem('il_cust', JSON.stringify({ name: f.name, phone: f.phone })); syncCart(); };   // name + phone known -> the cart becomes a tracked request
    document.getElementById('bk').onsubmit = async e => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)), err = document.getElementById('err'); err.textContent = '';
      localStorage.setItem('il_cust', JSON.stringify({ name: f.name, phone: f.phone }));
      const payload = { customer: { name: f.name, phone: f.phone, city: f.city, date: f.date, notes: f.notes }, acceptTerms: !!f.terms, cartToken: tok() };
      if (pid) { payload.packageId = pid; payload.expected = pkg.total; } else payload.items = items.map(i => ({ offerId: i.offerId, modelId: i.modelId, inputs: i.inputs, expected: i.v.total }));
      const r = await humanFetch('/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }), j = await r.json();
      if (r.status === 409) return render().then(() => { document.getElementById('err').textContent = j.error; }); // prices changed meanwhile: re-validate and ask again
      if (!r.ok) { err.textContent = j.error || 'تعذر إتمام الحجز'; return; }
      if (!pid) cart.set([]);
      cp.innerHTML = `<div class="panel done"><h2><i class="fa-solid fa-circle-check"></i> تم تسجيل الحجز رقم ${j.id}</h2>${j.ref ? `<p>رقم المتابعة: <b dir="ltr">${esc(j.ref)}</b> — <a href="/track?ref=${encodeURIComponent(j.ref)}">تتبّع طلبك</a></p>` : ''}<p>الإجمالي ${money(j.total)} — ثُبّتت الأسعار والمواصفات. تواصل مع كل مقدّم خدمة لتأكيد الموعد والعربون:</p>
<div class="row">${j.whatsapp.map(w => w.url ? `<a class="btn dark" target="_blank" rel="noopener" href="${esc(w.url)}"><i class="fa-brands fa-whatsapp"></i> ${esc(w.provider)}</a>` : `<span class="tag">${esc(w.provider)}: سيتواصل معك فريقنا</span>`).join('')}</div></div>`;
    };
  }
  render();
})();
