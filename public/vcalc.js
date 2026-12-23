// Smart calculator for a partner's service: renders into `el` from a template + the partner's own prices.
// cfg = { tpl, prices, name, phone }. Returns false when the partner has priced nothing.
window.buildCalc = (el, { tpl, prices: P, name, phone }) => {
  const has = k => P[k] != null, sar = n => n === 0 ? 'مشمول' : `${fmt(n)} ر.س`;
  const optKeys = i => i.choices.filter(c => has(i.k + '.' + c.k));
  const live = i => i.t === 'opt' ? optKeys(i).length > 0 : has(i.k);
  const unitOf = k => (tpl.items.find(i => i.k === k) || {}).unit || '';
  const each = i => i.per ? ` / ${esc(unitOf(i.per))}` : '';
  const qtyUsed = i => has(i.k) || tpl.items.some(j => j.per === i.k && live(j));
  const ctl = tpl.items.map(i => {
    if (i.t === 'qty' && qtyUsed(i)) return `<label class="lbl">${esc(i.label)}${has(i.k) ? ` <small>(${sar(P[i.k])} / ${esc(i.unit)})</small>` : ''}</label>
<div class="rng"><input type="number" data-q="${i.k}" min="${i.min}" max="${i.max}" value="${i.def}" aria-label="${esc(i.label)}"><input type="range" data-qr="${i.k}" min="${i.min}" max="${i.max}" value="${i.def}" aria-hidden="true" tabindex="-1"></div>`;
    if (i.t === 'opt' && live(i)) return `<label class="lbl">${esc(i.label)}</label><div class="opts" data-o="${i.k}">${optKeys(i).map((c, n) => `<button type="button" data-c="${c.k}" class="${n ? '' : 'on'}"><b>${esc(c.label)}</b><small>${sar(P[i.k + '.' + c.k])}${each(i)}</small></button>`).join('')}</div>`;
    return '';
  }).join('');
  const adds = tpl.items.filter(i => i.t === 'add' && has(i.k)), base = tpl.items.find(i => i.t === 'base' && has(i.k));
  if (!ctl && !adds.length && !base) { el.innerHTML = ''; return false; }
  el.innerHTML = `<div class="calc"><div class="calc-c">${base ? `<div class="basel"><i class="fa-solid fa-circle-check"></i> ${esc(base.label)} <b>${sar(P[base.k])}</b></div>` : ''}${ctl}
${adds.length ? `<label class="lbl">إضافات اختيارية</label><div class="adds">${adds.map(i => `<label class="add"><input type="checkbox" data-a="${i.k}"><span>${esc(i.label)}</span><small>+ ${sar(P[i.k])}${each(i)}</small></label>`).join('')}</div>` : ''}</div>
<aside class="sum"><h3>ملخص التكلفة</h3><div data-lines></div><div class="tot"><span>الإجمالي التقديري</span><b data-total>0</b><small>ريال سعودي</small></div>
<a class="btn dark wide" data-go href="#" target="_blank" rel="noopener"><i class="fa-brands fa-whatsapp"></i> اطلب الحجز بهذه التفاصيل</a><p class="pay">التكلفة تقديرية وتؤكَّد مباشرة مع مقدّم الخدمة.</p></aside></div>`;
  const q = {}, o = {}, $$ = s => [...el.querySelectorAll(s)];
  $$('[data-q]').forEach(i => q[i.dataset.q] = +i.value);
  $$('[data-o]').forEach(g => o[g.dataset.o] = g.querySelector('.on').dataset.c);
  const clamp = (k, v) => { const it = tpl.items.find(i => i.k === k); return Math.min(it.max, Math.max(it.min, Math.round(+v || 0))); };
  function calc() {
    const L = [], mult = i => i.per ? (q[i.per] ?? 1) : 1;
    for (const i of tpl.items) {
      if (i.t === 'base' && has(i.k)) L.push([i.label, P[i.k]]);
      else if (i.t === 'qty' && i.k in q) L.push([`${i.label} (${fmt(q[i.k])} ${i.unit})`, has(i.k) ? q[i.k] * P[i.k] : null]);
      else if (i.t === 'opt' && o[i.k]) { const c = i.choices.find(c => c.k === o[i.k]); L.push([`${i.label}: ${c.label}`, P[i.k + '.' + c.k] * mult(i)]); }
      else if (i.t === 'add' && el.querySelector(`[data-a="${i.k}"]`)?.checked) L.push([i.label, P[i.k] * mult(i)]);
    }
    const t = L.reduce((a, l) => a + (l[1] || 0), 0);
    el.querySelector('[data-lines]').innerHTML = L.map(l => `<div class="ln"><span>${esc(l[0])}</span><b>${l[1] == null ? '' : sar(l[1])}</b></div>`).join('');
    el.querySelector('[data-total]').textContent = fmt(t);
    const msg = `السلام عليكم، أرغب بحجز خدمة «${name}» عبر ارحبوا بالتفاصيل التالية:\n` + L.map(l => `• ${l[0]}${l[1] == null ? '' : ' — ' + sar(l[1])}`).join('\n') + `\nالإجمالي التقديري: ${fmt(t)} ر.س`;
    el.querySelector('[data-go]').href = `https://wa.me/${encodeURIComponent(phone || '')}?text=${encodeURIComponent(msg)}`;
  }
  el.oninput = e => {
    const k = e.target.dataset.q || e.target.dataset.qr; if (!k) return calc();
    const v = e.target.dataset.qr ? +e.target.value : e.target.value === '' ? q[k] : clamp(k, e.target.value);
    q[k] = v; el.querySelector(`[data-qr="${k}"]`).value = v; if (e.target.dataset.qr) el.querySelector(`[data-q="${k}"]`).value = v; calc();
  };
  el.onchange = e => { if (e.target.dataset.q) e.target.value = q[e.target.dataset.q]; calc(); };
  el.onclick = e => { const b = e.target.closest('[data-o] button'); if (!b) return; const g = b.parentElement; g.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); o[g.dataset.o] = b.dataset.c; calc(); };
  calc(); return true;
};
