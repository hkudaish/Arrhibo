// Customer gallery of card models: browse, enlarge, pick a quantity (price updates) and add the chosen model to the cart.
(() => {
  const box = document.getElementById('cmbox'); if (!box) return;
  const query = box.dataset.vendor ? 'vendor=' + encodeURIComponent(box.dataset.vendor) : 'services=' + encodeURIComponent((D.svcs || []).map(s => s.slug).join(','));
  const money = n => `${fmt(n)} ر.س`;
  const toast = m => { const t = document.createElement('div'); t.className = 'toast'; t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 3200); };
  let models = [], vat = 0, filter = '';
  const unitFor = (m, q) => { const t = m.tiers.filter(x => x.from <= q).pop(); return t ? t.price : null; };
  const totalText = (m, q) => { const u = unitFor(m, q); return u == null ? `الحد الأدنى ${m.tiers[0].from} بطاقة` : `${money(Math.round(q * u * (100 + vat)) / 100)}`; };

  const card = m => `<article class="cm" data-id="${m.id}">
<button type="button" class="cm-img" data-zoom aria-label="تكبير الصورة"><img src="${esc(m.image)}" alt="${esc(m.title)}" loading="lazy"></button>
${MediaBox.html(m.media, { max: 4, small: true })}
<div class="cm-body"><h4 data-notr>${esc(m.title)}</h4><p class="cm-meta"><span class="badge">${m.format === 'digital' ? 'إلكترونية' : 'مطبوعة'}</span> <small data-notr>${esc(m.provider)}</small></p>
${m.description ? `<p class="cm-desc" data-notr>${esc(m.description)}</p>` : ''}
<ul class="cm-tiers">${m.tiers.map(t => `<li><span>من ${t.from} بطاقة</span><b>${money(t.price)}</b></li>`).join('')}</ul>
<label class="f">الكمية<input type="number" data-qty min="${m.tiers[0].from}" max="100000" value="${m.tiers[0].from}"></label>
<div class="cm-total"><span>${vat ? 'الإجمالي شامل الضريبة' : 'الإجمالي'}</span><b data-total>${totalText(m, m.tiers[0].from)}</b></div>
<button type="button" class="btn dark wide" data-pick>اختر هذا النموذج</button></div></article>`;

  function draw() {
    const shown = models.filter(m => !filter || m.format === filter), both = new Set(models.map(m => m.format)).size > 1;
    box.innerHTML = `<section class="sec" id="models"><div class="head"><span class="pill">نماذج البطاقات</span><h2>استعرض النماذج واختر بطاقتك</h2><p>اضغط على الصورة لتكبيرها، وحدّد الكمية لترى السعر، ثم أضف النموذج إلى السلة.</p></div>
${both ? `<div class="chips cm-filter">${[['', 'الكل'], ['printed', 'مطبوعة'], ['digital', 'إلكترونية']].map(([k, t]) => `<button type="button" class="${k === filter ? 'on' : ''}" data-f="${k}">${t}</button>`).join('')}</div>` : ''}
<div class="cm-grid">${shown.map(card).join('')}</div></section>`;
  }
  // the model's own picture, then its extra photos, video and audio
  const gallery = m => [{ kind: 'image', url: m.image, thumb: m.image, title: m.title }, ...(m.media || [])];

  box.oninput = e => {
    if (!e.target.matches('[data-qty]')) return;
    const c = e.target.closest('.cm'), m = models.find(x => x.id === +c.dataset.id);
    c.querySelector('[data-total]').textContent = totalText(m, Math.round(+e.target.value) || 0);
  };
  box.onclick = e => {
    const f = e.target.closest('[data-f]'); if (f) { filter = f.dataset.f; return draw(); }
    const z = e.target.closest('[data-zoom]'); if (z) return MediaBox.open(gallery(models.find(x => x.id === +z.closest('.cm').dataset.id)));
    const p = e.target.closest('[data-pick]'); if (!p) return;
    const c = p.closest('.cm'), m = models.find(x => x.id === +c.dataset.id), q = Math.round(+c.querySelector('[data-qty]').value) || 0, u = unitFor(m, q);
    if (u == null) return toast(`الحد الأدنى ${m.tiers[0].from} بطاقة`);
    const items = ilCart.get().filter(x => x.modelId !== m.id);
    items.push({ modelId: m.id, title: m.title, provider: m.provider, service: m.service, inputs: { q: { qty: q } }, total: Math.round(q * u * (100 + vat)) / 100 });
    ilCart.set(items); toast('أُضيف إلى السلة');
    if (!c.querySelector('.cm-go')) p.insertAdjacentHTML('afterend', '<a class="btn gold wide cm-go" href="/cart">إتمام الطلب من السلة</a>');
  };

  fetch('/api/card-models?' + query).then(r => r.json()).then(j => { models = (j.models || []).filter(m => m.tiers.length); vat = j.vatPct || 0; if (models.length) draw(); }).catch(() => {});
})();
