// Public design gallery: filter by occasion, order through WhatsApp with the design code, or start with this design.
(async () => {
  const box = $('#gal'); if (!box) return;
  const [tpls, cfg] = await Promise.all([api('/api/invitation-templates'), api('/api/config')]);
  const CAT = { wedding: 'زفاف وخطوبة', graduation: 'تخرج', newborn: 'مولود', national: 'اليوم الوطني', general: 'عام', conference: 'مؤتمرات وقمم', gala: 'حفلات رسمية', workshop: 'ورش ومنتديات', launch: 'إطلاق منتجات', exhibition: 'معارض' };
  const code = t => '#' + t.public_code;
  // 05xxxxxxxx / 5xxxxxxxx / +966… -> 966… for wa.me
  const phone = String((cfg.pricing && cfg.pricing.platformPhone) || '').replace(/\D/g, '').replace(/^00/, '').replace(/^0/, '966');
  let shown = [], occ = localStorage.getItem('occ') === 'event' ? 'event' : 'private', cur = '';
  const draw = () => {
    const inOcc = tpls.filter(t => t.occasion === occ), cats = [...new Set(inOcc.map(t => t.category))];
    if (cur && !cats.includes(cur)) cur = '';
    const list = inOcc.filter(t => !cur || t.category === cur);
    $('#gal-occ').innerHTML = [['private', 'مناسبات خاصة', 'fa-ring'], ['event', 'الفعاليات والمؤتمرات', 'fa-people-group']].map(([k, l, i]) => `<button class="${k === occ ? 'on' : ''}" data-o="${k}"><i class="fa-solid ${i}"></i> ${l}</button>`).join('');
    $('#gal-chips').innerHTML = [['', 'الكل'], ...cats.map(c => [c, CAT[c] || c])].map(([k, l]) => `<button class="chip${k === cur ? ' on' : ''}" data-c="${k}">${l}</button>`).join('');
    shown = list;
    box.innerHTML = list.map((t, i) => `<div class="tplcard" data-open="${i}" role="button" tabindex="0" aria-label="${esc(t.name)}"><div class="tplprev">${t.previewHtml}</div><div class="tplcode"><bdi dir="ltr">${code(t)}</bdi> · ${esc(t.name)}</div></div>`).join('') || '<p>لا توجد تصاميم.</p>';
  };
  // enlarged view: the card at full size in the middle of the screen, with its code, the choose button and WhatsApp
  const lb = document.createElement('div'); lb.className = 'lb'; lb.hidden = true; lb.setAttribute('role', 'dialog'); lb.setAttribute('aria-modal', 'true'); document.body.append(lb);
  let at = 0;
  const open = i => {
    at = (i + shown.length) % shown.length; const t = shown[at];
    const msg = encodeURIComponent(`مرحباً، أرغب في طلب تصميم الدعوة رقم ${code(t)}.`);
    lb.innerHTML = `<div class="lb-in"><button class="lb-x" aria-label="إغلاق">×</button><div class="lb-card">${t.previewHtml}</div>
      <div class="tplcode"><bdi dir="ltr">${code(t)}</bdi> · ${esc(t.name)}</div>
      <div class="lb-act"><button class="btn dark" data-use="${t.id}">استخدم هذا التصميم</button>${phone ? `<a class="btn out" target="_blank" rel="noopener" href="https://wa.me/${phone}?text=${msg}"><i class="fa-brands fa-whatsapp"></i> اطلب عبر واتساب</a>` : ''}</div>
      ${shown.length > 1 ? `<div class="lb-nav"><button class="btn out sm" data-step="1">← السابق</button><span>${at + 1} / ${shown.length}</span><button class="btn out sm" data-step="-1">التالي →</button></div>` : ''}</div>`;
    lb.hidden = false; document.body.classList.add('lb-open'); lb.querySelector('[data-use]').focus();
  };
  const close = () => { lb.hidden = true; document.body.classList.remove('lb-open'); };
  lb.onclick = e => {
    if (e.target === lb || e.target.closest('.lb-x')) return close();
    const s = e.target.closest('[data-step]'); if (s) return open(at - +s.dataset.step);
    const u = e.target.closest('[data-use]'); if (!u) return;
    const t = shown[at]; localStorage.setItem('tpl', JSON.stringify({ id: t.id, at: Date.now(), occasion: t.occasion, category: t.category, slug: t.slug, name: t.name, code: code(t) }));
    location = '/checkout?plan=qr_whatsapp&kind=' + (t.occasion || 'private');
  };
  document.addEventListener('keydown', e => { if (lb.hidden) return; if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft') open(at + 1); else if (e.key === 'ArrowRight') open(at - 1); });
  box.onclick = e => { const c = e.target.closest('[data-open]'); if (c) open(+c.dataset.open); };
  box.onkeydown = e => { const c = e.target.closest('[data-open]'); if (c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(+c.dataset.open); } };
  $('#gal-occ').onclick = e => { const b = e.target.closest('[data-o]'); if (!b) return; occ = b.dataset.o; cur = ''; draw(); };
  $('#gal-chips').onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; cur = b.dataset.c; draw(); };
  draw();
})();
