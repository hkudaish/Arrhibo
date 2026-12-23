'use strict';
// Cross-cutting web protections: security headers (CSP), request rate limits, the optional Cloudflare Turnstile
// human check, safe-link cleaning and security-event monitoring.
const crypto = require('node:crypto');

// ---------- links entered by people: only web addresses (and, for site buttons, pages of this site)
function webUrl(v, max = 300) {
  let s = String(v ?? '').trim(); if (!s) return '';
  if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(s)) s = 'https://' + s;           // "maps.google.com/..." typed without https
  try { const u = new URL(s); return /^https?:$/.test(u.protocol) ? u.toString().slice(0, max) : ''; } catch { return ''; }
}
const siteLink = (v, fallback) => { const s = String(v ?? '').trim(); return /^\/(?![/\\])[^\s]*$/.test(s) || /^(mailto:|tel:)[^\s]+$/i.test(s) ? s : webUrl(s) || fallback; };
// a spreadsheet must never run what a customer typed
const csvCell = v => { let s = String(v instanceof Date ? v.toISOString() : v ?? ''); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };

// ---------- headers
function headers(inlineScripts) {
  const hashes = inlineScripts.map(s => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`).join(' ');
  const base = {
    'default-src': "'self'",
    'script-src': `'self' ${hashes} https://accounts.google.com/gsi/client https://challenges.cloudflare.com`,
    'script-src-attr': "'none'",
    'style-src': "'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://accounts.google.com/gsi/style",
    'font-src': "'self' data: https://fonts.gstatic.com https://cdnjs.cloudflare.com",
    'img-src': "'self' data: blob: https:",
    'media-src': "'self' data: blob:",
    'connect-src': "'self' data: blob: https://accounts.google.com/gsi/",
    'frame-src': "'self' https://accounts.google.com/gsi/ https://challenges.cloudflare.com",
    'object-src': "'none'", 'base-uri': "'self'", 'form-action': "'self'", 'frame-ancestors': "'none'",
  };
  const join = p => Object.entries(p).map(([k, v]) => `${k} ${v}`).join('; ');
  const strict = join(base);
  // the card form of the HyperPay widget is the provider's own script and frames
  const payment = join({ ...base, 'script-src': "'self' 'unsafe-inline' 'unsafe-eval' https://*.oppwa.com", 'script-src-attr': "'unsafe-inline'", 'style-src': "'self' 'unsafe-inline' https:",
    'connect-src': "'self' https:", 'frame-src': 'https:', 'form-action': "'self' https:" });
  return (req, res, next) => {
    res.set({
      'Content-Security-Policy': /^\/pay\/widget\//i.test(req.path) ? payment : strict,
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(self)',
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',          // Google sign-in uses a pop-up
    });
    if (/^\/api\//i.test(req.path)) res.set('Cache-Control', 'no-store');   // personal data is never cached; a route may override
    next();
  };
}

// the path as Express matches it: any letter case, optional trailing slash
const routePath = req => req.path.toLowerCase().replace(/\/+$/, '') || '/';

// ---------- rate limits per client address (in memory: the production server is a single process)
const MIN = 60000;
const LIMITS = [   // [name, methods, path, requests, window]  — every matching line counts
  ['otp-request', 'POST', /^\/api\/(otp|auth\/link)\/request$/, 20, 10 * MIN],
  ['otp-verify', 'POST', /^\/api\/(otp\/verify|auth\/link\/verify|auth\/google)$/, 40, 10 * MIN],
  ['track', 'POST', /^\/api\/track$/, 20, 10 * MIN],
  ['booking', 'POST', /^\/api\/bookings$/, 15, 60 * MIN],
  ['contact', 'POST', /^\/api\/contact$/, 20, 60 * MIN],
  ['new-event', 'POST', /^\/api\/events$/, 30, 60 * MIN],
  ['cart', 'PUT', /^\/api\/cart-sync$/, 120, 10 * MIN],
  ['rsvp', 'POST', /^\/api\/pass\/[^/]+\/rsvp$/, 60, 10 * MIN],
  ['pricing', 'POST', /^\/api\/(services\/[^/]+\/compare|offers\/[^/]+\/quote|cart\/validate)$/, 240, MIN],
  ['gate', 'POST', /^\/api\/gate\//, 600, MIN],                           // many guards, one venue address
  ['writes', 'POST PUT PATCH DELETE', /^\/api\//, 900, 10 * MIN],
  ['all', 'GET HEAD POST PUT PATCH DELETE', /^\//, 1500, MIN],
];
function rateLimit({ onLimit, env = process.env } = {}) {
  const hits = new Map();
  let sweep = Date.now();
  return (req, res, next) => {
    if (!(env.RATE_LIMIT === '1' || (env.NODE_ENV === 'production' && env.RATE_LIMIT !== '0'))) return next();
    const now = Date.now(), p = routePath(req);
    if (now - sweep > MIN) { sweep = now; for (const [k, v] of hits) if (v.until <= now) hits.delete(k); }
    for (const [name, methods, re, max, win] of LIMITS) {
      if (!methods.split(' ').includes(req.method) || !re.test(p)) continue;
      const key = `${name}|${req.ip}`;
      let h = hits.get(key); if (!h || h.until <= now) hits.set(key, h = { n: 0, until: now + win });
      if (++h.n > max) {
        if (h.n === max + 1 && onLimit) onLimit(req, name);                // once per window, so a flood does not flood the log
        return res.set('Retry-After', String(Math.ceil((h.until - now) / 1000))).status(429).json({ error: 'طلبات كثيرة من جهازك، حاول لاحقاً' });
      }
    }
    next();
  };
}

// ---------- Cloudflare Turnstile ("verify you are human") on forms anyone can submit. Off until both keys are set.
const HUMAN = /^\/api\/(otp\/request|contact|bookings|track)$/;
const turnstileKeys = env => env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY ? { site: env.TURNSTILE_SITE_KEY, secret: env.TURNSTILE_SECRET_KEY } : null;
function turnstile(env = process.env) {
  return async (req, res, next) => {
    const k = turnstileKeys(env);
    if (!k || req.method !== 'POST' || !HUMAN.test(routePath(req))) return next();
    const ask = () => res.status(428).json({ error: 'أكّد أنك لست برنامجاً آلياً', captcha: k.site });
    const token = String(req.get('x-turnstile-token') || '');
    if (!token || token.length > 2048) return ask();
    try {
      const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: k.secret, response: token, remoteip: req.ip || '' }).toString(), signal: AbortSignal.timeout(8000) });
      return (await r.json()).success === true ? next() : ask();
    } catch (e) { console.error('[turnstile]', e.message); res.status(503).json({ error: 'تعذر التحقق، أعد المحاولة' }); }
  };
}

// ---------- monitoring: every event goes to the audit log; repeated or serious ones alert the system's reviewers
const ALERTS = {   // type -> [events within 10 minutes that raise an alert, text]
  otp_locked: [1, 'تنبيه أمني: محاولات متكررة لتخمين رمز دخول'],
  rate_limited: [5, 'تنبيه أمني: طلبات كثيرة تجاوزت الحد المسموح'],
};
function monitor({ audit, notify }) {
  const seen = new Map(), alerted = new Map();
  return function event(req, type, detail) {
    const now = Date.now(), recent = (seen.get(type) || []).filter(t => now - t < 10 * MIN).concat(now).slice(-100);
    seen.set(type, recent);
    const done = audit.record(req, 'security.' + type, 'security', null, { ...detail, ip: req.ip });
    const rule = ALERTS[type];
    if (rule && recent.length >= rule[0] && !(now - (alerted.get(type) || 0) < 60 * MIN)) {
      alerted.set(type, now);                                                // at most one alert of a kind an hour
      done.then(() => notify.staff('audit.view', 'security.' + type, `${rule[1]} — راجع السجل الرقابي (العنوان ${req.ip}).`, '/admin#audit')).catch(e => console.error('[security]', e.message));
    }
  };
}

module.exports = { webUrl, siteLink, csvCell, headers, rateLimit, turnstile, monitor, LIMITS };
