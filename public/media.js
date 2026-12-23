// Media viewer used everywhere: thumbnails (play badge on video and audio) and a lightbox with previous / next, image zoom,
// video full screen and playback controls. Players are created only when opened and removed on close, so nothing keeps playing.
//   MediaBox.html(items, { max, small })  -> thumbnails markup      MediaBox.open(items, index)
//   <div data-media-from="/api/media/vendor/5"></div>              -> filled with that gallery
(() => {
  const E = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LABEL = { image: 'صورة', video: 'مقطع فيديو', audio: 'مقطع صوتي' };
  const ICON = { video: 'fa-solid fa-film', audio: 'fa-solid fa-music', image: 'fa-solid fa-image' };

  const face = m => `${m.thumb ? `<img src="${E(m.thumb)}" alt="${E(m.title || '')}" loading="lazy" decoding="async">` : `<i class="mg-ic ${ICON[m.kind]}"></i>`}${m.kind === 'image' ? '' : '<span class="mg-play"><i class="fa-solid fa-play"></i></span>'}${m.kind !== 'image' && m.title ? `<span class="mg-cap" data-notr>${E(m.title)}</span>` : ''}`;

  function html(items, { max = 0, small = false } = {}) {
    if (!items || !items.length) return '';
    const shown = max && items.length > max ? items.slice(0, max) : items, more = items.length - shown.length;
    return `<div class="mg${small ? ' mg-sm' : ''}" data-items="${E(JSON.stringify(items))}">${shown.map((m, i) => `<button type="button" class="mg-t mg-${m.kind}" data-mi="${i}" aria-label="${LABEL[m.kind]} ${i + 1}">${face(m)}${more && i === shown.length - 1 ? `<span class="mg-more">+${more}</span>` : ''}</button>`).join('')}</div>`;
  }

  let box, items, at, zoom, pan, back;
  const el = s => box.querySelector(s);

  function stop() {
    if (!box) return;
    box.querySelectorAll('video,audio').forEach(p => { p.pause(); p.removeAttribute('src'); p.load(); p.remove(); });
  }
  function close() {
    if (!box) return;
    stop(); box.remove(); box = null;
    document.removeEventListener('keydown', key, true); document.documentElement.classList.remove('mb-open');
    if (back && back.focus) back.focus();
  }
  function paint() {
    const img = el('.mb-stage img');
    if (!img) return;
    img.style.transform = `translate(${pan.x}px,${pan.y}px) scale(${zoom})`;
    img.classList.toggle('zoomed', zoom > 1);
  }
  function setZoom(z) { zoom = Math.min(4, Math.max(1, z)); if (zoom === 1) pan = { x: 0, y: 0 }; paint(); }
  function show(i) {
    stop();
    at = (i + items.length) % items.length; zoom = 1; pan = { x: 0, y: 0 };
    const m = items[at], stage = el('.mb-stage');
    stage.className = 'mb-stage mb-' + m.kind;
    stage.innerHTML = m.kind === 'image' ? `<img src="${E(m.url)}" alt="${E(m.title || '')}" draggable="false">`
      : m.kind === 'video' ? `<video src="${E(m.url)}" ${m.thumb ? `poster="${E(m.thumb)}"` : ''} controls autoplay playsinline preload="auto"></video>`
      : `<div class="mb-audio"><i class="fa-solid fa-music"></i><audio src="${E(m.url)}" controls autoplay preload="auto"></audio></div>`;
    el('.mb-title').textContent = m.title || '';
    el('.mb-count').textContent = `${at + 1} / ${items.length}`;
    el('[data-z="in"]').hidden = el('[data-z="out"]').hidden = m.kind !== 'image';
    el('[data-full]').hidden = m.kind !== 'video';
    box.querySelectorAll('.mb-nav').forEach(b => { b.hidden = items.length < 2; });
    box.querySelectorAll('.mb-strip button').forEach((b, k) => b.classList.toggle('on', k === at));
    const on = el('.mb-strip button.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  const rtl = () => document.documentElement.dir === 'rtl';
  function key(e) {
    if (e.key === 'Escape') { if (!document.fullscreenElement) { e.preventDefault(); e.stopPropagation(); close(); } return; }
    if (e.key === 'Tab') {                                       // keep the focus inside the frame
      const f = [...box.querySelectorAll('button,video,audio')].filter(x => !x.hidden), i = f.indexOf(document.activeElement);
      e.preventDefault(); f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus(); return;
    }
    if (e.target.matches('video,audio')) return;                 // arrows seek inside a focused player
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); show(at + ((e.key === 'ArrowLeft') === rtl() ? 1 : -1)); }
    if (e.key === '+' || e.key === '=') setZoom(zoom + 0.5);
    if (e.key === '-') setZoom(zoom - 0.5);
  }

  function open(list, index = 0) {
    close();
    items = list; if (!items || !items.length) return;
    back = document.activeElement;
    box = document.createElement('div');
    box.className = 'mb'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'معاينة الوسائط');
    box.innerHTML = `<div class="mb-bar"><span class="mb-count" data-notr></span><span class="mb-title" data-notr></span><span class="mb-tools">
<button type="button" data-z="out" aria-label="تصغير"><i class="fa-solid fa-magnifying-glass-minus"></i></button><button type="button" data-z="in" aria-label="تكبير"><i class="fa-solid fa-magnifying-glass-plus"></i></button>
<button type="button" data-full aria-label="ملء الشاشة"><i class="fa-solid fa-expand"></i></button><button type="button" data-close aria-label="إغلاق"><i class="fa-solid fa-xmark"></i></button></span></div>
<div class="mb-main"><button type="button" class="mb-nav mb-prev" data-go="-1" aria-label="السابق"><i class="fa-solid fa-chevron-right"></i></button><div class="mb-stage"></div><button type="button" class="mb-nav mb-next" data-go="1" aria-label="التالي"><i class="fa-solid fa-chevron-left"></i></button></div>
<div class="mb-strip">${items.length > 1 ? items.map((m, i) => `<button type="button" class="mg-t mg-${m.kind}" data-at="${i}" aria-label="${LABEL[m.kind]} ${i + 1}">${face(m)}</button>`).join('') : ''}</div>`;
    box.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) {
        if (b.dataset.close !== undefined) return close();
        if (b.dataset.go) return show(at + +b.dataset.go);
        if (b.dataset.at) return show(+b.dataset.at);
        if (b.dataset.z) return setZoom(zoom + (b.dataset.z === 'in' ? 0.5 : -0.5));
        if (b.dataset.full !== undefined) { const v = el('video'); if (v) (v.requestFullscreen || v.webkitEnterFullscreen).call(v); return; }
      }
      if (e.target.matches('.mb-stage img')) { if (!moved) setZoom(zoom > 1 ? 1 : 2); return; }
      if (e.target.matches('.mb,.mb-main,.mb-stage')) close();
    });
    // drag a zoomed image; swipe sideways to move between files
    let start = null, moved = false;
    const stage = box.querySelector('.mb-stage');
    stage.addEventListener('pointerdown', e => { moved = false; if (e.target.matches('video,audio')) return; start = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }; if (zoom > 1) stage.setPointerCapture(e.pointerId); });
    stage.addEventListener('pointermove', e => {
      if (!start) return;
      if (Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) > 6) moved = true;
      if (zoom > 1) { pan = { x: start.px + e.clientX - start.x, y: start.py + e.clientY - start.y }; paint(); }
    });
    stage.addEventListener('pointerup', e => { if (start && zoom === 1 && Math.abs(e.clientX - start.x) > 60) show(at + ((e.clientX > start.x) === rtl() ? 1 : -1)); start = null; });
    stage.addEventListener('pointercancel', () => { start = null; });
    stage.addEventListener('wheel', e => { if (!el('.mb-stage img')) return; e.preventDefault(); setZoom(zoom + (e.deltaY < 0 ? 0.25 : -0.25)); }, { passive: false });
    document.body.append(box); document.documentElement.classList.add('mb-open');
    document.addEventListener('keydown', key, true);
    show(index);
    el('[data-close]').focus();
  }

  document.addEventListener('click', e => {
    const t = e.target.closest('.mg [data-mi]'); if (!t) return;
    e.preventDefault();
    open(JSON.parse(t.closest('.mg').dataset.items), +t.dataset.mi);
  });
  // leaving the page also stops the players
  window.addEventListener('pagehide', close);

  window.MediaBox = { html, open, close };

  document.querySelectorAll('[data-media-from]').forEach(async node => {
    try {
      const r = await fetch(node.dataset.mediaFrom); if (!r.ok) return;
      const list = await r.json(); if (!list.length) return;
      node.innerHTML = (node.dataset.mediaTitle ? `<h3>${E(node.dataset.mediaTitle)}</h3>` : '') + html(list);
      node.hidden = false;
    } catch { /* the page works without the gallery */ }
  });
})();
