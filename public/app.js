window.D = JSON.parse(document.getElementById('data').textContent);
window.$ = (s, r = document) => r.querySelector(s);
window.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A form the server protects answers 428 with the Turnstile site key: show the check, then send the same request again.
const turnstileToken = site => new Promise((resolve, reject) => {
  const mask = document.createElement('div'); mask.className = 'mask human';
  mask.innerHTML = '<div class="dlg"><div class="dh"><h3>تأكيد أنك لست برنامجاً آلياً</h3><button type="button" class="btn out sm">إلغاء</button></div><div class="cf-box"></div></div>';
  const close = () => mask.remove();
  mask.querySelector('button').onclick = () => { close(); reject(new Error('أُلغي التحقق')); };
  document.body.append(mask);
  const draw = () => window.turnstile.render(mask.querySelector('.cf-box'), { sitekey: site, language: document.documentElement.lang === 'en' ? 'en' : 'ar', callback: t => { close(); resolve(t); } });
  if (window.turnstile) return draw();
  const s = document.createElement('script'); s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; s.onload = draw;
  s.onerror = () => { close(); reject(new Error('تعذر تحميل أداة التحقق')); }; document.head.append(s);
});
window.humanFetch = async (url, opts = {}) => {
  const r = await fetch(url, opts); if (r.status !== 428) return r;
  const site = (await r.clone().json().catch(() => ({}))).captcha; if (!site) return r;
  return fetch(url, { ...opts, headers: { ...opts.headers, 'x-turnstile-token': await turnstileToken(site) } });
};
document.addEventListener('click', e => { if (e.target.closest('[data-print]')) print(); const s = e.target.closest('[data-selectall]'); if (s) s.select(); });
window.api = async (url, method = 'GET', body, retried) => {
  const r = await humanFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  // a sensitive staff action asks for the authenticator code once, then repeats itself
  if (r.status === 403 && j.code === 'MFA_REQUIRED' && !retried && url.startsWith('/api/admin/') && !url.startsWith('/api/admin/mfa/')) {
    const code = prompt('أدخل رمز تطبيق المصادقة (6 أرقام) أو رمز استرداد'); if (code) { const v = /^\s*\d{6}\s*$/.test(code) ? { code } : { recovery: code }; await window.api(url.startsWith('/api/demo/') ? '/api/demo/mfa' : '/api/admin/mfa/verify', 'POST', v); return window.api(url, method, body, true); }
  }
  if (!r.ok) throw Object.assign(new Error(j.error || 'خطأ'), { status: r.status, code: j.code }); return j;
};
window.fmt = n => Number(n).toLocaleString('en', { maximumFractionDigits: 2 });
// Mobile navigation uses the same links as desktop, with keyboard and focus handling.
(() => {
  const button = document.querySelector('.menu-toggle'), nav = document.getElementById('main-nav');
  if (!button || !nav) return;
  const set = (open, focus) => {
    button.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('is-open', open);
    if (focus) (open ? nav.querySelector('a') : button).focus();
  };
  button.addEventListener('click', () => set(button.getAttribute('aria-expanded') !== 'true', true));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && button.getAttribute('aria-expanded') === 'true') set(false, true); });
  document.addEventListener('click', e => { if (!e.target.closest('.menu-toggle') && (!nav.contains(e.target) || e.target.closest('a'))) set(false, false); });
  const media = matchMedia('(max-width: 1100px)');
  media.addEventListener('change', () => set(false, false));
})();
// light / dark theme toggle (initial theme is set by an inline script in <head>)
(() => {
  const set = t => { document.documentElement.dataset.theme = t; try { localStorage.setItem('theme', t); } catch {} paint(); };
  const paint = () => document.querySelectorAll('#theme i').forEach(i => i.className = document.documentElement.dataset.theme === 'dark' ? 'fa-solid fa-sun' : 'fa-solid fa-moon');
  document.addEventListener('click', e => { if (e.target.closest('#theme')) set(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); });
  paint();
})();
// cart badge in the header (the cart itself lives in localStorage; see offers.js)
(() => { try { const n = JSON.parse(localStorage.getItem('il_cart') || '[]').length; document.querySelectorAll('[data-cartn]').forEach(e => { e.textContent = n; e.hidden = !n; }); } catch {} })();

// occasion theme: <html data-occasion> + localStorage "occ" (boot script in <head> applies it before paint).
// Clicking any [data-occ] picks that occasion (clicking the active switcher button again returns to the platform identity).
(() => {
  const root = document.documentElement;
  const apply = o => {
    root.classList.add('themed');
    if (o) root.dataset.occasion = o; else delete root.dataset.occasion;
    try { o ? localStorage.setItem('occ', o) : localStorage.removeItem('occ'); } catch {}
    setTimeout(() => root.classList.remove('themed'), 650);
  };
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-occ]'); if (!b) return;
    const o = b.dataset.occ, isSwitch = b.closest('.occsw');
    apply(isSwitch && root.dataset.occasion === o ? '' : o);
  });
  // theme toggle also eases
  document.addEventListener('click', e => { if (e.target.closest('#theme')) { root.classList.add('themed'); setTimeout(() => root.classList.remove('themed'), 650); } });
})();

// Header sign-in area: "تسجيل الدخول" becomes the signed-in person's name with "تسجيل خروج" (customer, partner or admin).
window.authNav = async () => {
  const box = $('#authnav'); if (!box) return;
  try {
    const me = await api('/api/auth/me');
    const who = me.user ? { name: me.user.name, href: '/dashboard' } : me.admin ? { name: me.admin.name, href: '/admin' } : me.vendor ? { name: me.vendor.name, href: '/vendor' } : null;
    box.innerHTML = who ? `<a class="btn gold sm who" href="${who.href}" data-notr>${esc(who.name || 'حسابي')}</a><button type="button" class="btn ghost sm" data-logout>تسجيل خروج</button>` : '<a class="btn ghost sm" href="/host/login" data-login>تسجيل الدخول</a>';
  } catch { /* keep what the server rendered */ }
};
authNav();
document.addEventListener('click', async e => {
  if (!e.target.closest('[data-logout]')) return;
  try { await api(document.querySelector('script[data-demo="1"]') ? '/api/demo/exit' : '/api/auth/logout', 'POST', { role: 'all' }); } finally { location.href = '/'; }
});
// Language switch (Arabic <-> English). Bare pages (invitation pass, scanner, print) get a floating button.
(() => {
  const en = document.documentElement.lang === 'en';
  if (!$('[data-lang]')) { const b = document.createElement('button'); b.type = 'button'; b.className = 'langsw floating noprint'; b.setAttribute('data-lang', ''); b.setAttribute('data-notr', ''); document.body.append(b); }
  document.querySelectorAll('[data-lang]').forEach(b => { b.textContent = en ? 'العربية' : 'EN'; b.onclick = () => { try { localStorage.setItem('lang', en ? 'ar' : 'en'); } catch {} const u = new URL(location.href); u.searchParams.delete('lang'); location.replace(u); }; });
})();
