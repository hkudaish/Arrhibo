// Card models manager, shared by the admin panel (any provider) and the partner portal (own models).
//   CardModels(el, { base: '/api/admin' | '/api/vendor', admin, serviceId? })
(() => {
  const ST = { approved: ['معتمد', 'yes'], pending: ['بانتظار الاعتماد', 'warn'], rejected: ['معاد للتعديل', 'no'] };
  const say = (m, bad) => { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 3200); };
  const run = async (fn, ok) => { try { const r = await fn(); if (ok) say(ok); return r === undefined ? true : r; } catch (x) { say(x.message, true); return null; } };

  // shrink large photos in the browser before upload (long side 1600px, JPEG)
  async function shrink(file) {
    const img = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    return new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('تعذر قراءة الصورة')), 'image/jpeg', 0.86));
  }
  async function upload(url, file) {
    const blob = await shrink(file).catch(() => { throw new Error('تعذر قراءة الصورة'); });
    const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'فشل الرفع');
  }

  window.CardModels = async (el, { base, admin = false, serviceId } = {}) => {
    const url = base + '/card-models';
    let d; try { d = await api(url + (serviceId ? '?service=' + serviceId : '')); } catch (x) { el.innerHTML = `<p class="err">${esc(x.message)}</p>`; return; }
    if (!admin && !d.services.length) { el.remove(); return; }          // this partner does not sell cards
    const reload = () => window.CardModels(el, { base, admin, serviceId });
    const money = t => t.some(x => x.price <= 0.01) ? '<li><span class="err">لم يُحدَّد السعر بعد</span></li>' : t.map(x => `<li><span>من ${x.from} بطاقة</span><b>${x.price} ر.س</b></li>`).join('');

    el.innerHTML = `<div class="cm-head"><div><h3>نماذج البطاقات</h3><p class="hint">ارفع صور نماذج البطاقات المطبوعة أو الإلكترونية مع الاسم والوصف وسعر البطاقة حسب الكمية، ليستعرضها العميل ويختار منها.${admin ? '' : ' تظهر للعملاء بعد اعتماد الإدارة.'}</p></div>
<button type="button" class="btn dark sm" data-new>+ نموذج جديد</button></div>
<div data-form></div>
<div class="cm-grid">${d.models.map(m => { const [t, c] = ST[m.status] || [m.status, '']; return `<article class="cm">
<div class="cm-img">${m.image ? `<img src="${esc(m.image)}" alt="" loading="lazy">` : '<span class="cm-noimg">بلا صورة — لن يظهر للعملاء</span>'}</div>
<div class="cm-body"><h4 data-notr>${esc(m.title)}</h4><p class="cm-meta"><span class="badge ${c}">${t}</span> <span class="badge">${m.format === 'digital' ? 'إلكترونية' : 'مطبوعة'}</span>${m.active ? '' : ' <span class="badge">موقوف</span>'}</p>
<small>${admin ? `<span data-notr>${esc(m.provider)}</span> · ` : ''}${esc(m.service)}</small><ul class="cm-tiers">${money(m.tiers)}</ul></div>
<div class="cm-acts"><button type="button" class="btn out sm" data-edit="${m.id}">تعديل</button><button type="button" class="btn out sm" data-media="${m.id}">الوسائط</button><button type="button" class="btn out sm" data-toggle="${m.id}">${m.active ? 'إيقاف' : 'تفعيل'}</button>
${admin && m.status !== 'approved' ? `<button type="button" class="btn dark sm" data-ok="${m.id}">اعتماد</button>` : ''}${admin && m.status !== 'rejected' && m.providerKind === 'vendor' ? `<button type="button" class="btn out sm" data-no="${m.id}">رفض</button>` : ''}
<button type="button" class="btn out sm" data-del="${m.id}">حذف</button></div></article>`; }).join('') || '<p>لا توجد نماذج بعد.</p>'}</div>`;

    const form = (m = {}) => {
      const box = el.querySelector('[data-form]'), tiers = m.tiers && m.tiers.length ? m.tiers.map(t => t.price <= 0.01 ? { from: t.from, price: '' } : t) : [{ from: 50, price: '' }];
      const row = t => `<div class="cm-tier"><label>من كمية<input type="number" min="1" step="1" data-from value="${t.from ?? ''}"></label><label>سعر البطاقة (ر.س)<input type="number" min="0" step="0.01" data-price value="${t.price ?? ''}"></label><button type="button" class="btn out sm" data-rmtier>✕</button></div>`;
      box.innerHTML = `<form class="panel cm-form" novalidate><h4>${m.id ? 'تعديل النموذج' : 'نموذج جديد'}</h4><div class="grid4">
${m.id ? '' : `<label class="f">الخدمة<select name="service_id">${d.services.map(s => `<option value="${s.id}" ${s.id === serviceId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>`}
${!m.id && admin ? `<label class="f">مقدّم الخدمة<select name="provider_id">${d.providers.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>` : ''}
<label class="f">اسم النموذج<input name="title" maxlength="120" value="${esc(m.title || '')}"></label>
<label class="f">نوع البطاقة<select name="format"><option value="printed">مطبوعة</option><option value="digital" ${m.format === 'digital' ? 'selected' : ''}>إلكترونية</option></select></label></div>
<label class="f">الوصف<textarea name="description" rows="2" maxlength="1000" placeholder="الخامة، المقاس، طريقة التنفيذ…">${esc(m.description || '')}</textarea></label>
<label class="f">صورة النموذج ${m.image ? '<small>(اتركها فارغة للإبقاء على الصورة الحالية)</small>' : ''}<input type="file" name="image" accept="image/png,image/jpeg,image/webp"></label>
<p class="cpg">السعر حسب الكمية <small>— أول كمية هي الحد الأدنى للطلب</small></p><div data-tiers>${tiers.map(row).join('')}</div>
<button type="button" class="btn out sm" data-addtier>+ شريحة كمية</button>
<div class="row"><button type="submit" class="btn dark">حفظ النموذج</button><button type="button" class="btn out" data-cancel>إلغاء</button></div><p class="err" data-err></p></form>`;
      const f = box.querySelector('form'), list = f.querySelector('[data-tiers]'), err = f.querySelector('[data-err]');
      f.querySelector('[data-addtier]').onclick = () => list.insertAdjacentHTML('beforeend', row({}));
      list.onclick = e => { if (e.target.closest('[data-rmtier]') && list.children.length > 1) e.target.closest('.cm-tier').remove(); };
      f.querySelector('[data-cancel]').onclick = () => { box.innerHTML = ''; };
      f.onsubmit = async e => {
        e.preventDefault(); err.textContent = '';
        const data = Object.fromEntries(new FormData(f)); const file = data.image && data.image.size ? data.image : null; delete data.image;
        data.tiers = [...list.children].map(r => ({ from: r.querySelector('[data-from]').value, price: r.querySelector('[data-price]').value })).filter(t => t.from && t.price);
        if (!data.title.trim()) { err.textContent = 'اكتب اسم النموذج'; return; }
        if (!data.tiers.length) { err.textContent = 'أضف سعراً واحداً على الأقل (الكمية وسعر البطاقة)'; return; }
        if (!m.id && !file) { err.textContent = 'اختر صورة النموذج'; return; }
        const btn = f.querySelector('[type=submit]'); btn.disabled = true;
        try {
          if (m.id) await api(`${url}/${m.id}`, 'PUT', data); else m.id = (await api(url, 'POST', data)).id;   // keep the id so a failed upload can be retried
          if (file) await upload(`${url}/${m.id}/image`, file);
          say('تم الحفظ'); reload();
        } catch (x) { err.textContent = x.message; btn.disabled = false; }
      };
      f.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };

    el.onclick = async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.new !== undefined) return form();
      if (b.dataset.media) return MediaDialog({ base, admin, entity: 'card_model', id: +b.dataset.media, title: d.models.find(m => m.id === +b.dataset.media).title });
      if (b.dataset.edit) return form(d.models.find(m => m.id === +b.dataset.edit));
      if (b.dataset.toggle) { if (await run(() => api(`${url}/${b.dataset.toggle}/toggle`, 'POST'))) reload(); }
      if (b.dataset.ok) { if (await run(() => api(`${url}/${b.dataset.ok}/status`, 'POST', { status: 'approved' }), 'تم الاعتماد')) reload(); }
      if (b.dataset.no) { if (await run(() => api(`${url}/${b.dataset.no}/status`, 'POST', { status: 'rejected' }), 'تم')) reload(); }
      if (b.dataset.del && confirm('حذف النموذج؟')) { if (await run(() => api(`${url}/${b.dataset.del}`, 'DELETE'), 'تم الحذف')) reload(); }
    };
  };
})();
