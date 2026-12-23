// Media management, shared by the admin panel and the partner portal.
//   MediaManager(el, { base: '/api/admin' | '/api/vendor', entity, id, admin })     upload, preview, order, replace, delete
//   MediaDialog({ ...same, title })                                                 the same in a pop-up
//   MediaModeration(el, { canManage, canLimits })                                   review queue and upload limits
// Files are checked, compressed and thumbnailed here before they are sent; the server checks them again.
(() => {
  const E = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const say = (m, bad) => { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 3600); };
  const mb = n => n >= 1048576 ? `${(n / 1048576).toFixed(2)} م.ب` : `${Math.max(1, Math.round(n / 1024))} ك.ب`;
  const KINDS = { image: ['الصور', 'صور'], video: ['مقاطع الفيديو', 'مقاطع فيديو'], audio: ['المقاطع الصوتية', 'مقاطع صوتية'] };
  const ST = { approved: ['منشور', 'yes'], pending: ['بانتظار المراجعة', 'warn'], hidden: ['مخفي من الإدارة', ''], rejected: ['مرفوض', 'no'] };
  const ENTITY = { vendor: 'صفحة المورد', offer: 'عرض', card_model: 'نموذج بطاقة', service: 'خدمة المنصة' };
  const ALIAS = { 'audio/x-m4a': 'audio/mp4', 'audio/m4a': 'audio/mp4', 'audio/aac': 'audio/aac', 'audio/mp3': 'audio/mpeg', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'image/jpg': 'image/jpeg' };
  const EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav' };
  const typeOf = f => { const t = (f.type || '').split(';')[0]; return ALIAS[t] || t || EXT[f.name.split('.').pop().toLowerCase()] || ''; };
  const names = list => list.map(f => f.split('/')[1].toUpperCase()).join('، ');

  // ---------------------------------------------------------------- optimisation (in the browser)
  const canvasBlob = (c, type, q) => new Promise(r => c.toBlob(r, type, q));
  function drawScaled(source, w, h, max, white) {
    const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const g = c.getContext('2d'); if (white) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
    g.drawImage(source, 0, 0, c.width, c.height);
    return c;
  }
  async function thumbOf(source, w, h) {
    const c = drawScaled(source, w, h, 480, false);
    let out = await canvasBlob(c, 'image/webp', 0.75);
    if (!out || out.type !== 'image/webp') out = await canvasBlob(drawScaled(source, w, h, 480, true), 'image/jpeg', 0.75);   // old browsers
    return out;
  }
  // resize to 1600px and re-encode until the file fits
  async function squeezeImage(file, lim, formats = ['image/webp', 'image/jpeg']) {
    const bmp = await createImageBitmap(file).catch(() => { throw new Error('تعذر قراءة الصورة'); });
    const out = formats.includes('image/webp') ? 'image/webp' : formats.includes('image/jpeg') ? 'image/jpeg' : null;
    const type = typeOf(file), small = Math.max(bmp.width, bmp.height) <= 1600 && file.size <= lim && formats.includes(type);
    if (out) {
      let max = 1600, q = 0.84;
      for (let i = 0; i < 8; i++) {
        const c = drawScaled(bmp, bmp.width, bmp.height, max, out === 'image/jpeg');
        let blob = await canvasBlob(c, out, q);
        if (blob && blob.type !== out) blob = await canvasBlob(drawScaled(bmp, bmp.width, bmp.height, max, true), 'image/jpeg', q);
        if (blob && blob.size <= lim) return { blob: small && file.size <= blob.size ? file : blob, bmp };
        q = Math.max(0.55, q - 0.07); max = Math.round(max * 0.85);
      }
    }
    if (small) return { blob: file, bmp };
    throw new Error(`الصورة أكبر من الحد المسموح (${mb(lim)}) حتى بعد الضغط`);
  }
  const pickMime = list => window.MediaRecorder && list.find(t => MediaRecorder.isTypeSupported(t));
  function loadMedia(tag, file) {
    const el = document.createElement(tag); el.preload = 'auto'; el.playsInline = true; el.src = URL.createObjectURL(file);
    return new Promise((ok, no) => { el.onloadedmetadata = () => ok(el); el.onerror = () => no(new Error('تعذر قراءة الملف')); });
  }
  // re-encode by playing the file through MediaRecorder (real time; the tab must stay visible)
  async function recode(el, { canvas, mime, vbps, abps }, progress) {
    const ac = new (window.AudioContext || window.webkitAudioContext)(), dst = ac.createMediaStreamDestination();
    ac.createMediaElementSource(el).connect(dst); await ac.resume();
    const tracks = [...(canvas ? canvas.captureStream(24).getVideoTracks() : []), ...dst.stream.getAudioTracks()];
    const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime, videoBitsPerSecond: vbps, audioBitsPerSecond: abps }), chunks = [];
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    const done = new Promise(ok => rec.onstop = ok);
    let raf; if (canvas) { const ctx = canvas.getContext('2d'); const draw = () => { ctx.drawImage(el, 0, 0, canvas.width, canvas.height); raf = requestAnimationFrame(draw); }; draw(); }
    rec.start(500); const tick = setInterval(() => progress(Math.min(99, Math.round(el.currentTime / el.duration * 100))), 400);
    el.onended = () => rec.stop(); el.currentTime = 0; await el.play();
    await done; clearInterval(tick); cancelAnimationFrame(raf); ac.close();
    return new Blob(chunks, { type: mime.split(';')[0] });
  }
  // a still frame for the thumbnail
  async function poster(video) {
    try {
      await new Promise((ok, no) => { video.onseeked = ok; video.onerror = no; setTimeout(no, 4000); video.currentTime = Math.min(1, (video.duration || 2) / 2); });
      return await thumbOf(video, video.videoWidth, video.videoHeight);
    } catch { return null; }
  }
  async function squeezePlayable(kind, file, rule, progress) {
    const lim = Math.floor(rule.mb * 1048576), el = await loadMedia(kind, file);
    if (rule.seconds && el.duration !== Infinity && el.duration > rule.seconds + 1) throw new Error(`مدة المقطع أطول من ${rule.seconds} ثانية، قصّه أولاً`);
    const thumb = kind === 'video' ? await poster(el) : null;
    if (file.size <= lim) return { blob: file, thumb };
    const mime = pickMime(kind === 'video' ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'] : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']);
    if (!mime || !rule.formats.includes(mime.split(';')[0]) || (kind === 'video' && !HTMLCanvasElement.prototype.captureStream))
      throw new Error(`الملف أكبر من الحد المسموح (${rule.mb} ميجابايت) ولا يمكن ضغطه في هذا المتصفح`);
    let canvas = null;
    if (kind === 'video') {
      const s = Math.min(1, 640 / Math.max(el.videoWidth, el.videoHeight)); canvas = document.createElement('canvas');
      canvas.width = Math.max(2, Math.round(el.videoWidth * s / 2) * 2); canvas.height = Math.max(2, Math.round(el.videoHeight * s / 2) * 2);
    }
    const blob = await recode(el, kind === 'video' ? { canvas, mime, vbps: 600e3, abps: 48e3 } : { mime, abps: 40e3 }, progress);
    if (blob.size > lim) throw new Error(`الملف أكبر من الحد المسموح (${rule.mb} ميجابايت) حتى بعد الضغط`);
    return { blob, thumb };
  }
  // check a chosen file against the rules, then compress it
  async function prepare(file, kind, rule, progress) {
    const type = typeOf(file);
    if (!rule.formats.includes(type)) throw new Error(`صيغة الملف غير مسموحة. المسموح: ${names(rule.formats)}`);
    if (file.size > 100 * 1048576) throw new Error('الملف كبير جداً (أكثر من 100 ميجابايت)');
    if (kind === 'image') {
      const { blob, bmp } = await squeezeImage(file, Math.floor(rule.mb * 1048576), rule.formats);
      return { blob, thumb: await thumbOf(bmp, bmp.width, bmp.height) };
    }
    return squeezePlayable(kind, file, rule, progress);
  }

  // upload with progress
  const send = (method, url, blob, progress) => new Promise((ok, no) => {
    const x = new XMLHttpRequest(); x.open(method, url);
    x.setRequestHeader('Content-Type', (blob.type || 'application/octet-stream').split(';')[0]);
    if (progress) x.upload.onprogress = e => e.lengthComputable && progress(Math.round(e.loaded / e.total * 100));
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch {} x.status < 300 ? ok(j) : no(new Error(j.error || (x.status === 413 ? 'الملف أكبر من الحد المسموح' : 'فشل الرفع'))); };
    x.onerror = () => no(new Error('تعذر الاتصال بالخادم'));
    x.send(blob);
  });
  const call = async (url, method, body) => {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'خطأ'); return j;
  };

  // ---------------------------------------------------------------- manager of one thing's media
  function MediaManager(el, { base, entity, id, admin = false }) {
    const url = `${base}/media/${entity}/${id}`;
    let data, staged = [], busy = false;
    el.classList.add('mm');

    const load = async () => {
      try { data = await call(url, 'GET'); } catch (x) { el.innerHTML = `<p class="err">${E(x.message)}</p>`; return; }
      draw();
    };
    const count = kind => data.items.filter(m => m.kind === kind).length + staged.filter(s => s.kind === kind && !s.target && !s.error).length;
    const drop = s => { if (s.preview) URL.revokeObjectURL(s.preview); staged = staged.filter(x => x !== s); };

    async function add(files, kind, target) {
      const rule = data.limits[kind];
      let list = [...files];
      if (!target) {
        const room = Math.max(0, rule.max - count(kind));
        if (list.length > room) say(room ? `المتاح ${room} فقط — أقصى عدد ${rule.max} ${KINDS[kind][1]}` : `بلغت الحد الأقصى: ${rule.max} ${KINDS[kind][1]}`, true);
        list = list.slice(0, room);
      } else staged.filter(s => s.target === target).forEach(drop);
      for (const file of list) {
        const s = { kind, target, name: file.name, original: file.size, title: '', status: 'جارٍ التجهيز…', progress: 0 };
        staged.push(s); drawStage();
        try {
          const out = await prepare(file, kind, rule, p => { s.status = `جارٍ الضغط… ${p}%`; s.progress = p; drawStage(); });
          Object.assign(s, { blob: out.blob, thumb: out.thumb, preview: URL.createObjectURL(out.blob), status: '', progress: 0 });
        } catch (x) { s.error = x.message; s.status = ''; say(`${file.name}: ${x.message}`, true); }
        drawStage();
      }
    }

    async function publish() {
      if (busy) return; busy = true;
      for (const s of staged.filter(x => x.blob)) {
        const at = p => { s.progress = p; s.status = `جارٍ الرفع… ${p}%`; drawStage(); };
        try {
          at(0);
          const r = s.target ? await send('PUT', `${url}/${s.target}/file`, s.blob, at) : await send('PUT', `${url}?kind=${s.kind}&title=${encodeURIComponent(s.title)}`, s.blob, at);
          s.target = r.id;                                        // a retry replaces instead of adding a second copy
          if (s.thumb) await send('PUT', `${url}/${r.id}/thumb`, s.thumb);
          drop(s);
        } catch (x) { s.error = x.message; s.status = ''; say(x.message, true); }
        drawStage();
      }
      busy = false;
      if (!staged.length) say(data.review ? 'تم الرفع، وستظهر للعملاء بعد اعتماد الإدارة' : 'تم الرفع');
      await load();
    }

    const preview = s => !s.preview ? '<i class="fa-solid fa-gear fa-spin"></i>' : s.kind === 'image' ? `<img src="${s.preview}" alt="">`
      : s.kind === 'video' ? `<video src="${s.preview}" controls preload="metadata" playsinline></video>` : `<audio src="${s.preview}" controls preload="metadata"></audio>`;
    // a card is kept while only its numbers change, so a preview being played is not restarted
    function drawStage() {
      const box = el.querySelector('[data-stage]'); if (!box) return;
      box.hidden = !staged.length;
      if (!staged.length) { box.innerHTML = ''; return; }
      if (!box.firstChild) box.innerHTML = `<h4>معاينة قبل الحفظ والنشر</h4><div class="mm-staged"></div><div class="row"><button type="button" class="btn dark" data-publish>رفع ونشر</button><button type="button" class="btn out" data-clear>إلغاء الكل</button></div>`;
      const list = box.querySelector('.mm-staged');
      for (const node of [...list.children]) if (!staged.includes(node.item)) node.remove();
      for (const s of staged) {
        let node = [...list.children].find(n => n.item === s);
        if (!node) {
          node = document.createElement('div'); node.className = 'mm-new'; node.item = s;
          node.innerHTML = `<div class="mm-prev"></div><div class="mm-info"><small data-notr></small><small data-size></small>${s.target ? '<small><b>بديل لملف موجود</b></small>' : '<input data-title maxlength="120" placeholder="عنوان الملف (اختياري)">'}<progress max="100" hidden></progress><small data-state></small></div><button type="button" class="btn out sm" data-remove>إزالة</button>`;
          node.querySelector('[data-notr]').textContent = s.name;
          list.append(node);
        }
        const prev = node.querySelector('.mm-prev');
        if (prev.dataset.src !== (s.preview || '-')) { prev.dataset.src = s.preview || '-'; prev.innerHTML = s.error && !s.preview ? '<i class="fa-solid fa-triangle-exclamation"></i>' : preview(s); }
        node.querySelector('[data-size]').textContent = !s.blob ? mb(s.original) : s.blob.size < s.original ? `${mb(s.original)} ← ${mb(s.blob.size)} بعد الضغط` : mb(s.blob.size);
        const bar = node.querySelector('progress'); bar.hidden = !s.progress; bar.value = s.progress;
        const state = node.querySelector('[data-state]'); state.textContent = s.error || s.status; state.className = s.error ? 'err' : '';
      }
      box.querySelector('[data-publish]').disabled = busy || !staged.some(s => s.blob) || staged.some(s => !s.blob && !s.error);
    }

    function item(m, i, list) {
      const [label, cls] = ST[m.status] || [m.status, ''];
      return `<article class="mm-item" draggable="true" data-id="${m.id}">
<div class="mm-face" data-items="${E(JSON.stringify([m]))}"><button type="button" class="mg-t mg-${m.kind}" data-open="${m.id}" aria-label="معاينة">${m.thumb ? `<img src="${E(m.thumb)}" alt="" loading="lazy" draggable="false">` : `<i class="mg-ic fa-solid ${m.kind === 'video' ? 'fa-film' : m.kind === 'audio' ? 'fa-music' : 'fa-image'}"></i>`}${m.kind === 'image' ? '' : '<span class="mg-play"><i class="fa-solid fa-play"></i></span>'}</button></div>
<p><span class="badge ${cls}">${label}</span>${m.primary ? ' <span class="badge yes">الرئيسية</span>' : ''}</p>
${m.title ? `<small data-notr>${E(m.title)}</small>` : ''}<small>${mb(m.size)}</small>${m.note ? `<small class="err" data-notr>${E(m.note)}</small>` : ''}
<div class="mm-acts">
<button type="button" data-move="-1" aria-label="تقديم" title="تقديم" ${i ? '' : 'disabled'}><i class="fa-solid fa-arrow-right"></i></button><button type="button" data-move="1" aria-label="تأخير" title="تأخير" ${i < list.length - 1 ? '' : 'disabled'}><i class="fa-solid fa-arrow-left"></i></button>
${m.kind === 'image' ? `<button type="button" data-primary aria-label="اجعلها الصورة الرئيسية" title="اجعلها الصورة الرئيسية" ${m.primary ? 'disabled' : ''}><i class="fa-${m.primary ? 'solid' : 'regular'} fa-star"></i></button>` : ''}
<button type="button" data-rename aria-label="تعديل العنوان" title="تعديل العنوان"><i class="fa-solid fa-pen"></i></button>
<label aria-label="استبدال الملف" title="استبدال الملف"><i class="fa-solid fa-rotate"></i><input type="file" data-replace="${m.kind}" accept="${data.limits[m.kind].formats.join(',')}" hidden></label>
<button type="button" data-del aria-label="حذف" title="حذف"><i class="fa-solid fa-trash"></i></button>
${admin && m.status !== 'approved' ? '<button type="button" data-st="approved" class="mm-ok">اعتماد</button>' : ''}${admin && m.status === 'approved' ? '<button type="button" data-st="hidden">إخفاء</button>' : ''}${admin && m.status === 'pending' && m.entity !== 'service' ? '<button type="button" data-st="rejected">رفض</button>' : ''}
</div></article>`;
    }

    function draw() {
      const group = kind => {
        const rule = data.limits[kind], list = data.items.filter(m => m.kind === kind), full = list.length >= rule.max;
        return `<section class="mm-group" data-kind="${kind}"><h4>${KINDS[kind][0]} <small data-notr>${list.length} / ${rule.max}</small></h4>
<p class="hint">حتى ${rule.max} ${KINDS[kind][1]}، ${rule.mb} ميجابايت للملف. الصيغ: <span data-notr>${names(rule.formats)}</span>${rule.seconds ? ` — حتى ${rule.seconds} ثانية` : ''}</p>
<div class="mm-grid">${list.map(item).join('')}
${full ? '' : `<label class="mm-add"><i class="fa-solid fa-plus"></i><span>إضافة</span><small>أو اسحب الملفات هنا</small><input type="file" data-up="${kind}" accept="${rule.formats.join(',')}" multiple hidden></label>`}</div></section>`;
      };
      el.innerHTML = `${data.review ? '<p class="hint">ما ترفعه أو تعدّله يظهر للعملاء بعد اعتماد الإدارة.</p>' : ''}<p class="hint">اسحب الملفات لإعادة ترتيبها، وحدّد الصورة الرئيسية بالنجمة.</p>
<div class="mm-stagebox" data-stage hidden></div>${Object.keys(KINDS).map(group).join('')}`;
      drawStage();
    }

    const reorder = async (kind, ids) => {
      const all = Object.keys(KINDS).flatMap(k => k === kind ? ids : data.items.filter(m => m.kind === k).map(m => m.id));
      try { await call(url + '/order', 'PUT', { ids: all }); } catch (x) { say(x.message, true); }
      await load();
    };
    const attempt = async (fn, ok) => { try { await fn(); if (ok) say(ok); } catch (x) { say(x.message, true); } await load(); };

    el.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b || !el.contains(b)) return;
      e.preventDefault();
      if (b.dataset.publish !== undefined) return publish();
      if (b.dataset.clear !== undefined) { [...staged].forEach(drop); return drawStage(); }
      if (b.dataset.remove !== undefined) { drop(b.closest('.mm-new').item); return drawStage(); }
      if (b.dataset.open) return MediaBox.open(data.items, data.items.findIndex(m => m.id === +b.dataset.open));
      const card = b.closest('.mm-item'); if (!card) return;
      const m = data.items.find(x => x.id === +card.dataset.id), one = `${url}/${m.id}`;
      if (b.dataset.move) {
        const ids = data.items.filter(x => x.kind === m.kind).map(x => x.id), i = ids.indexOf(m.id), j = i + +b.dataset.move;
        [ids[i], ids[j]] = [ids[j], ids[i]]; return reorder(m.kind, ids);
      }
      if (b.dataset.primary !== undefined) return attempt(() => call(one + '/primary', 'POST'), 'أصبحت الصورة الرئيسية');
      if (b.dataset.rename !== undefined) { const t = prompt('عنوان الملف', m.title); if (t !== null) return attempt(() => call(one, 'PUT', { title: t })); return; }
      if (b.dataset.del !== undefined) { if (confirm('حذف هذا الملف؟')) return attempt(() => call(one, 'DELETE'), 'تم الحذف'); return; }
      if (b.dataset.st) {
        const note = b.dataset.st === 'approved' ? '' : prompt(b.dataset.st === 'rejected' ? 'سبب الرفض (يصل إلى المورد)' : 'ملاحظة للمورد (اختياري)', '');
        if (note === null) return;
        return attempt(() => call(`/api/admin/media/${m.id}/status`, 'POST', { status: b.dataset.st, note }), 'تم');
      }
    });
    el.addEventListener('input', e => { if (e.target.matches('[data-title]')) e.target.closest('.mm-new').item.title = e.target.value; });
    el.addEventListener('change', e => {
      const i = e.target;
      if (i.dataset.up) { add(i.files, i.dataset.up); i.value = ''; }
      if (i.dataset.replace && i.files[0]) { add([i.files[0]], i.dataset.replace, +i.closest('.mm-item').dataset.id); i.value = ''; }
    });
    // drag and drop: reorder inside a group, or drop new files on it
    let dragged = null;
    el.addEventListener('dragstart', e => { const c = e.target.closest('.mm-item'); if (!c) return; dragged = c; c.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.dataset.id); });
    el.addEventListener('dragend', () => { if (dragged) dragged.classList.remove('drag'); dragged = null; });
    el.addEventListener('dragover', e => { if (e.target.closest('.mm-group')) e.preventDefault(); });
    el.addEventListener('drop', e => {
      const group = e.target.closest('.mm-group'); if (!group) return;
      e.preventDefault();
      const kind = group.dataset.kind;
      if (!dragged) { if (e.dataTransfer.files.length) add(e.dataTransfer.files, kind); return; }
      const over = e.target.closest('.mm-item');
      if (!over || over === dragged || dragged.closest('.mm-group') !== group) return;
      const ids = data.items.filter(m => m.kind === kind).map(m => m.id), from = ids.indexOf(+dragged.dataset.id), to = ids.indexOf(+over.dataset.id);
      ids.splice(to, 0, ids.splice(from, 1)[0]); reorder(kind, ids);
    });

    el.innerHTML = '<p>جارٍ التحميل…</p>';
    load();
    return { reload: load };
  }

  function MediaDialog({ title, ...options }) {
    const mask = document.createElement('div'); mask.className = 'mask mm-mask';
    mask.innerHTML = '<div class="dlg mm-dlg"><div class="dh"><h3></h3><button type="button" class="btn out sm" data-x>إغلاق</button></div><div class="mm-body"></div></div>';
    mask.querySelector('h3').textContent = `الوسائط — ${title || ''}`;
    mask.querySelector('[data-x]').onclick = () => mask.remove();
    document.body.append(mask);
    MediaManager(mask.querySelector('.mm-body'), options);
  }

  // ---------------------------------------------------------------- platform: review queue and limits
  async function MediaModeration(pane, { canManage = false, canLimits = false } = {}) {
    const el = document.createElement('div'); pane.replaceChildren(el);      // own node: the admin pane is reused by other tabs
    const f = { status: 'pending', entity: '', kind: '' };
    const select = (k, label, opts) => `<label class="f">${label}<select data-f="${k}">${opts.map(([v, t]) => `<option value="${v}" ${f[k] === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`;
    el.innerHTML = `<div class="panel"><h3>مراجعة الوسائط <span class="badge warn" data-count hidden></span></h3><p class="hint">اعتمد ما يرفعه الموردون أو أخفِه أو احذفه. اضغط على المصغّر للمعاينة.</p>
<div class="grid4">${select('status', 'الحالة', [['pending', 'بانتظار المراجعة'], ['approved', 'منشور'], ['hidden', 'مخفي'], ['rejected', 'مرفوض'], ['', 'الكل']])}${select('entity', 'مرتبط بـ', [['', 'الكل'], ...Object.entries(ENTITY)])}${select('kind', 'النوع', [['', 'الكل'], ...Object.entries(KINDS).map(([k, v]) => [k, v[0]])])}</div>
<div data-list>جارٍ التحميل…</div></div><div data-limits></div>`;
    const list = el.querySelector('[data-list]');
    let items = [];
    const load = async () => {
      let d; try { d = await call('/api/admin/media?' + new URLSearchParams(f), 'GET'); } catch (x) { list.innerHTML = `<p class="err">${E(x.message)}</p>`; return; }
      items = d.items;
      const badge = el.querySelector('[data-count]'); badge.hidden = !d.pending; badge.textContent = d.pending;
      list.innerHTML = items.length ? `<div class="mm-grid">${items.map((m, i) => { const [label, cls] = ST[m.status] || [m.status, '']; return `<article class="mm-item" data-i="${i}">
<button type="button" class="mg-t mg-${m.kind}" data-open aria-label="معاينة">${m.thumb ? `<img src="${E(m.thumb)}" alt="" loading="lazy">` : `<i class="mg-ic fa-solid ${m.kind === 'video' ? 'fa-film' : 'fa-music'}"></i>`}${m.kind === 'image' ? '' : '<span class="mg-play"><i class="fa-solid fa-play"></i></span>'}</button>
<p><span class="badge ${cls}">${label}</span> <span class="badge">${ENTITY[m.entity]}</span></p><small data-notr>${E(m.provider)}${m.subject && m.subject !== m.provider ? ' · ' + E(m.subject) : ''}</small>${m.title ? `<small data-notr>${E(m.title)}</small>` : ''}<small>${mb(m.size)}</small>${m.note ? `<small class="err" data-notr>${E(m.note)}</small>` : ''}
${canManage ? `<div class="mm-acts">${m.status !== 'approved' ? '<button type="button" data-st="approved" class="mm-ok">اعتماد</button>' : '<button type="button" data-st="hidden">إخفاء</button>'}${m.status === 'pending' ? '<button type="button" data-st="rejected">رفض</button>' : ''}<button type="button" data-del aria-label="حذف"><i class="fa-solid fa-trash"></i></button></div>` : ''}</article>`; }).join('')}</div>` : '<p>لا توجد وسائط هنا.</p>';
    };
    el.addEventListener('change', e => { if (e.target.dataset.f) { f[e.target.dataset.f] = e.target.value; load(); } });
    list.onclick = async e => {
      const b = e.target.closest('button'); if (!b) return;
      const i = +b.closest('.mm-item').dataset.i, m = items[i];
      if (b.dataset.open !== undefined) return MediaBox.open(items.map(x => ({ ...x, title: x.title || x.provider })), i);
      try {
        if (b.dataset.st) {
          const note = b.dataset.st === 'approved' ? '' : prompt(b.dataset.st === 'rejected' ? 'سبب الرفض (يصل إلى المورد)' : 'ملاحظة للمورد (اختياري)', '');
          if (note === null) return;
          await call(`/api/admin/media/${m.id}/status`, 'POST', { status: b.dataset.st, note });
        } else if (b.dataset.del !== undefined) {
          if (!confirm('حذف هذا الملف؟')) return;
          await call(`/api/admin/media/${m.entity}/${m.entityId}/${m.id}`, 'DELETE');
        }
        say('تم');
      } catch (x) { say(x.message, true); }
      load();
    };
    load();
    if (canLimits) drawLimits(el.querySelector('[data-limits]'));
  }

  async function drawLimits(el) {
    let d; try { d = await call('/api/admin/media/limits', 'GET'); } catch { return; }
    const L = d.limits;
    const row = kind => `<fieldset class="mm-limit" data-kind="${kind}"><legend>${KINDS[kind][0]}</legend><div class="grid4">
<label class="f">أقصى عدد لكل منتج أو خدمة<input type="number" data-n="max" min="0" max="30" value="${L[kind].max}"></label>
<label class="f">أقصى حجم للملف (ميجابايت)<input type="number" data-n="mb" min="0.1" max="25" step="0.1" value="${L[kind].mb}"></label>
${L[kind].seconds ? `<label class="f">أقصى مدة (ثانية)<input type="number" data-n="seconds" min="5" max="3600" value="${L[kind].seconds}"></label>` : ''}</div>
<p class="mm-formats">الصيغ المسموحة: ${d.available[kind].map(x => `<label><input type="checkbox" value="${x}" ${L[kind].formats.includes(x) ? 'checked' : ''}> <span data-notr>${x.split('/')[1].toUpperCase()}</span></label>`).join(' ')}</p></fieldset>`;
    el.innerHTML = `<div class="panel"><h3>حدود رفع الملفات</h3><p class="hint">تسري على الرفع الجديد فقط، ولا تحذف الملفات الموجودة.</p>${Object.keys(KINDS).map(row).join('')}
<label class="sw"><input type="checkbox" data-review ${L.review ? 'checked' : ''}><span class="knob"></span><span><b>مراجعة وسائط الموردين قبل نشرها</b><small>عند إيقافها يظهر ما يرفعه المورد المعتمد مباشرة.</small></span></label>
<p><small>${d.storage === 's3' ? 'التخزين الحالي: تخزين كائني (Object Storage).' : 'التخزين الحالي: قاعدة البيانات.'}</small></p><button type="button" class="btn dark" data-save>حفظ الحدود</button></div>`;
    el.querySelector('[data-save]').onclick = async () => {
      const body = { review: el.querySelector('[data-review]').checked };
      el.querySelectorAll('.mm-limit').forEach(set => {
        const o = { formats: [...set.querySelectorAll('input[type=checkbox]:checked')].map(i => i.value) };
        set.querySelectorAll('[data-n]').forEach(i => o[i.dataset.n] = i.value);
        body[set.dataset.kind] = o;
      });
      try { await call('/api/admin/media/limits', 'PUT', body); say('تم الحفظ'); drawLimits(el); } catch (x) { say(x.message, true); }
    };
  }

  window.MediaManager = MediaManager;
  window.MediaDialog = MediaDialog;
  window.MediaModeration = MediaModeration;
  window.MediaTools = { toWebp: async (file, lim) => (await squeezeImage(file, lim)).blob };
})();
