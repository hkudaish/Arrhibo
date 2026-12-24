'use strict';
if (process.env.ARRHIBO_DEMO_INSTANCE === '1' && !globalThis[Symbol.for('arrhibo.demo.isolated-runtime')]) throw new Error('Demo instances must be started through the isolated runner');
const express = require('express');
const cookieParser = require('cookie-parser');
const QRCode = require('qrcode');
const crypto = require('node:crypto');
const path = require('node:path');
const db = require('./db');
const { q, one, run, ins, upsert } = db;
const { page } = require('./views');
const seed = require('./seed');
const security = require('./security');
const { BOOT } = require('./views');

const PORT = process.env.PORT || 3003;
const baseUrl = req => process.env.BASE_URL || process.env.URL || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.headers['x-forwarded-host'] || req.get('host')}`;
const rnd = (n = 12) => crypto.randomBytes(n).toString('base64url');

// ---------- settings (Postgres) & first-run seed
// Typed settings (n = number, b = on/off flag, t = text). Everything the admin can control lives here.
const SCHEMA = {
  basePricePerInvite: ['n', 1], rsvpPricePerInvite: ['n', 0.4], qrPricePerInvite: ['n', 0.4], qrOnlyPrice: ['n', 0.5], minInvites: ['n', 50],
  freeEnabled: ['b', 0], freeMax: ['n', 50], freeBadge: ['t', 'الباقة المجانية'], freeDesc: ['t', 'حتى 50 ضيفاً مجاناً مع بطاقات باركود وماسح البوابة والإرسال من واتسابك'],
  affiliateEnabled: ['b', 1], affiliatePercent: ['n', 10], affiliateDiscountPercent: ['n', 0],
  vendorsEnabled: ['b', 1], seoEnabled: ['b', 1], registrationOpen: ['b', 1],
  vatPercent: ['n', 0], platformPhone: ['t', ''], vendorPriceReview: ['b', 0], priceReviewPct: ['n', 0], designReview: ['t', 'manual'], channelPriceWhatsapp: ['n', 0], channelPriceSms: ['n', 0.1], channelPriceEmail: ['n', 0],
  bankEnabled: ['b', 0], bankName: ['t', ''], bankAccountName: ['t', ''], bankIban: ['t', ''], bankAccountNumber: ['t', ''],
  bankInstructions: ['t', 'اكتب رقم جوالك في ملاحظات الحوالة، ثم أدخل اسم المحوّل ورقم العملية لتأكيد طلبك.'],
  waInviteTemplate: ['t', 'مرحباً {name}،\nيسعدنا دعوتكم لـ {event} بتاريخ {date}.\nبطاقتكم وتأكيد الحضور:\n{link}'],
  waWelcomeTemplate: ['t', 'أهلاً {name}، تم تفعيل مناسبتكم. لوحة التحكم: {link}'],
};
const PUBLIC_KEYS = ['basePricePerInvite', 'rsvpPricePerInvite', 'qrPricePerInvite', 'qrOnlyPrice', 'minInvites', 'platformPhone', 'freeEnabled', 'freeMax', 'freeBadge', 'freeDesc', 'affiliateEnabled', 'vendorsEnabled', 'seoEnabled', 'registrationOpen'];
const parseSetting = (type, raw, def) => raw == null ? (type === 'b' ? !!def : def) : type === 'n' ? Number(raw) : type === 'b' ? raw === '1' : String(raw);
const settings = async () => {
  const raw = Object.fromEntries((await q('SELECT * FROM settings')).map(r => [r.key, r.value]));
  return Object.fromEntries(Object.entries(SCHEMA).map(([k, [t, d]]) => [k, parseSetting(t, raw[k], d)]));
};
const freeConditions = s => 'مناسبة واحدة لكل حساب، حتى ' + s.freeMax + ' دعوة. تخضع قنوات الإرسال لإعدادات المناسبة والمنصة.';
const publicSettings = s => ({ ...Object.fromEntries(PUBLIC_KEYS.map(k => [k, s[k]])), freeEnabled: !!s.freeEnabled && s.freeMax > 0, freeDesc: freeConditions(s) });
async function saveSettings(body) {
  for (const [k, [t]] of Object.entries(SCHEMA)) {
    if (body[k] === undefined) continue;
    let v;
    if (t === 'n') { v = Number(body[k]); if (!Number.isFinite(v) || v < 0) throw new Error(`قيمة غير صالحة: ${k}`); }
    else if (t === 'b') v = [true, 1, '1', 'true', 'on'].includes(body[k]) ? '1' : '0';
    else v = String(body[k]).slice(0, 2000);
    await upsert('settings', k, String(v));
  }
}
let ready;
const init = () => ready || (ready = (async () => {
  await seed(db);
})().catch(e => { ready = null; throw e; }));

// pricing (same model as the reference platform: per-invite, add-ons, free tier)
function price(plan, invites, s) {
  invites = Math.floor(Number(invites) || 0);
  if (plan === 'free') return { invites: Math.min(invites || s.freeMax, s.freeMax), lines: [], total: 0 };
  invites = Math.max(invites, s.minInvites);
  const lines = [];
  if (plan === 'system') lines.push(['بوابة الدخول والماسح', invites * s.qrOnlyPrice]);
  else {
    lines.push(['إرسال الدعوات عبر الواتساب', invites * s.basePricePerInvite]);
    lines.push(['تأكيد الحضور (RSVP)', invites * s.rsvpPricePerInvite]);
    if (plan === 'qr_whatsapp') lines.push(['الباركود الذكي والماسح', invites * s.qrPricePerInvite]);
  }
  return { invites, lines, total: Math.round(lines.reduce((a, l) => a + l[1], 0) * 100) / 100 };
}

// Per-marketer terms: a marketer's own commission/discount overrides the global setting; inactive marketers earn/give nothing.
function referrerOf(userId) {
  return one('SELECT r.id, r.affiliate_commission c, r.affiliate_discount d, COALESCE(r.affiliate_active,1) active FROM users u JOIN users r ON r.id=u.referred_by WHERE u.id=?', userId);
}
async function discounted(userId, p, s) {
  if (!s.affiliateEnabled || !p.total) return { ...p, discount: 0 };
  const r = await referrerOf(userId); if (!r || !r.active) return { ...p, discount: 0 };
  const pct = r.d ?? s.affiliateDiscountPercent; if (!pct) return { ...p, discount: 0 };
  const total = Math.round(p.total * (100 - pct)) / 100;
  return { ...p, discount: Math.round((p.total - total) * 100) / 100, total };
}

// ---------- auth
function hash(p, salt = rnd(8)) { return salt + ':' + crypto.scryptSync(p, salt, 32).toString('hex'); }
function verify(p, h) { const [s] = h.split(':'); const a = Buffer.from(hash(p, s)), b = Buffer.from(h); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const normPhone = p => { p = String(p || '').replace(/[^\d]/g, ''); if (p.startsWith('00')) p = p.slice(2); if (p.startsWith('05')) p = '966' + p.slice(1); else if (p.length === 9 && p[0] === '5') p = '966' + p; return p; };


const app = express();
app.set('trust proxy', 1);                 // one reverse proxy in front: req.ip is the address it saw, not what the client claims
app.disable('x-powered-by');
app.use(security.headers(BOOT));
app.use(express.json({ limit: '1mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use((req, res, next) => { req.body ||= {}; next(); });
app.use(cookieParser());
if (typeof __dirname !== 'undefined') app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' })); // local only; on Netlify the CDN serves /public
app.use((req, res, next) => securityEvents.limiter(req, res, next));
app.use('/api', (req, res, next) => auth.csrf(req, res, next));
app.use(security.turnstile());
app.use(async (req, res, next) => { await init(); if (process.env.ARRHIBO_DEMO_INSTANCE !== '1') await auth.load(req, res); req.flags = publicSettings(await settings()); next(); });
// Staff roles, notifications, audit log and the vendor approval lifecycle (modules/access).
const accessDb = require('./db'), audit = require('./modules/access/audit')({ db: accessDb }), notify = require('./modules/access/notify')({ db: accessDb, mail: require('./modules/dispatch/providers/resend')() });
const vendorFlow = require('./modules/access/vendor-flow')({ db: accessDb, notify, audit, express });
app.use((req, res, next) => demoMiddleware(req, res, next));
app.use(audit.middleware);
const securityEvent = security.monitor({ audit, notify });
const securityEvents = { limiter: security.rateLimit({ onLimit: (req, name) => securityEvent(req, 'rate_limited', { limit: name }) }) };
app.use('/api/vendor', vendorFlow.gate);

const gateway = require('./payments')(db);
const wa = require('./whatsapp')(db);
if (process.env.ARRHIBO_DEMO_INSTANCE === '1') {
  const sandboxId = async () => 'DEMO-' + crypto.randomUUID();
  Object.assign(wa, { load: async () => {}, config: () => ({ provider: 'sandbox', template_invite: 'demo', template_case: 'demo' }), enabled: () => true, ready: () => true, caseReady: () => true, otpReady: () => false, sendInvite: sandboxId, sendCase: sandboxId, sendWelcome: sandboxId, sendOtp: async () => { throw new Error('Demo OTP disabled'); } });
}
let VD; // vendor directory (mounted below, after the admin helpers exist)
// Sign-in for hosts, vendors and admins: one phone-code flow, one session (see auth.js).
const auth = require('./auth')({ db, wa, normPhone, settings, baseUrl, createHost, onSecurity: securityEvent,
  onDenied: req => audit.record(req, `denied ${req.method} ${req.originalUrl.split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id').replace(/^\/api/, '')}`, 'access', null, null),
  createVendor: async ({ name, cat, phone, email, city }) => { const id = await ins("INSERT INTO vendors(name,category,category_label,phone,email,city,pass,status) VALUES(?,?,?,?,?,?,?,'draft')", name, cat.slug, cat.label, phone || null, email || null, city, hash(rnd(24))); await app.locals.offers.syncAll(true);
    await run("UPDATE vendors SET requested_services=(SELECT '['||id||']' FROM services WHERE slug=?) WHERE id=?", cat.slug, id); return id; } });
const { needUser, needAdmin } = auth;
const demoMiddleware = require(process.env.ARRHIBO_DEMO_INSTANCE === '1' ? './modules/demo/runtime' : './modules/demo/gateway')({ db, auth });

// ---------- public API
const freePackage = async (s, user) => {
  const available = !!s.freeEnabled && s.freeMax >= 1, used = user ? !!(await one("SELECT 1 x FROM events WHERE user_id=? AND plan='free'", user.id)) : false;
  return { available, eligible: available && !!user && !used, maxInvites: s.freeMax, requiresLogin: !user, used, reason: !available ? 'الباقة المجانية غير متاحة حالياً' : used ? 'الباقة المجانية متاحة لمناسبة واحدة لكل حساب' : !user ? 'سجّل الدخول للتحقق من أهلية الباقة المجانية' : '', conditions: freeConditions(s) };
};
app.get('/api/config', async (req, res) => { const s = await settings(); res.json({ pricing: publicSettings(s), freePackage: await freePackage(s, req.user), vendors: s.vendorsEnabled ? await VD.publicVendors() : [], user: req.user }); });
app.get('/api/quote', async (req, res) => {
  const plan = req.query.plan || 'qr_whatsapp', invites = Number(req.query.invites || 150);
  if (!['free','whatsapp','qr_whatsapp','system'].includes(plan) || !Number.isFinite(invites) || invites < 1 || invites > 100000 || !Number.isInteger(invites)) return res.status(400).json({ error: 'اختر باقة وعدداً صحيحاً من الدعوات بين 1 و100000' });
  const s = await settings(), free = await freePackage(s, req.user);
  if (plan === 'free' && (!free.available || free.used)) return res.status(400).json({ error: free.reason });
  const p = price(plan, invites, s); res.json(req.user ? await discounted(req.user.id, p, s) : p);
});

// Every role signs in with a one-time code sent to a phone (WhatsApp) or an e-mail (auth.js).
async function createHost(name, ph, ref, email, marketing) {
  const refUser = ref && (await settings()).affiliateEnabled && await one('SELECT id FROM users WHERE ref_code=? AND COALESCE(affiliate_active,1)=1', String(ref).slice(0, 12));
  return ins(`INSERT INTO users(name,phone,email,pass,ref_code,referred_by,marketing_opt_in_at) VALUES(?,?,?,?,?,?,${marketing ? 'now()' : 'NULL'})`, name, ph || null, email || null, null, rnd(5), refUser ? refUser.id : null);
}
const ownEvent = (req, id) => one('SELECT * FROM events WHERE id=? AND user_id=?', id, req.user.id);
app.get('/api/events', needUser, async (req, res) => res.json(await q(`SELECT e.*, (SELECT MAX(id) FROM orders WHERE event_id=e.id) AS order_id, (SELECT status FROM orders WHERE event_id=e.id ORDER BY id DESC LIMIT 1) AS order_status,
 (SELECT COUNT(*) FROM guests WHERE event_id=e.id) AS guests,
 (SELECT COUNT(*) FROM guests WHERE event_id=e.id AND rsvp='yes') AS "yes", (SELECT COUNT(*) FROM guests WHERE event_id=e.id AND rsvp='no') AS "no",
 (SELECT COUNT(*) FROM guests WHERE event_id=e.id AND entered>0) AS entered FROM events e WHERE user_id=? ORDER BY id DESC`, req.user.id)));

// Create event + order. Free plan activates instantly; paid plans stay unpaid until the payment gateway confirms.
let eventWrites = Promise.resolve();
const eventWrite = handler => (req, res, next) => {
  const run = () => handler(req, res).catch(next);
  if (process.env.ARRHIBO_EMBEDDED_DB === '1') { eventWrites = eventWrites.then(run, run); return eventWrites; }
  return run();
};
app.post('/api/events', needUser, eventWrite(async (req, res) => {
  const b = req.body || {};
  if (b.plan && !['free', 'whatsapp', 'qr_whatsapp', 'system'].includes(b.plan)) return res.status(400).json({ error: 'اختر باقة متاحة' });
  const plan = b.plan || 'qr_whatsapp';
  if (!b.title || !b.date) return res.status(400).json({ error: 'أدخل اسم المناسبة وتاريخها' });
  const S = await settings();
  if (b.invites !== undefined && (!Number.isInteger(Number(b.invites)) || Number(b.invites) < 1 || Number(b.invites) > 100000)) return res.status(400).json({ error: 'أدخل عدداً صحيحاً من الدعوات بين 1 و100000' });
  if (plan === 'free' && (!S.freeEnabled || S.freeMax < 1)) return res.status(400).json({ error: 'الباقة المجانية غير متاحة حالياً' });
  if (plan === 'free' && await one('SELECT 1 x FROM events WHERE user_id=? AND plan=?', req.user.id, 'free')) return res.status(400).json({ error: 'الباقة المجانية متاحة لمناسبة واحدة لكل حساب' });
  const p = await discounted(req.user.id, price(plan, b.invites, S), S); const comp = Math.min(Math.max(parseInt(b.max_companions) || 0, 0), 10);
  const paid = plan === 'free' ? 1 : 0;
  const kind = b.kind === 'event' ? 'event' : 'private', clip = (v, n) => String(v || '').trim().slice(0, n), d = b.details || {};
  const details = {}; for (const [k, n] of [['organizer', 100], ['subtitle', 120], ['speakers', 200], ['agenda', 300], ['entry_note', 100], ['contact', 60], ['time', 40], ['dress_code', 80]]) if (clip(d[k], n)) details[k] = clip(d[k], n);
  const tp = parseInt(b.template_id, 10) ? await one('SELECT id,name,occasion,public_code FROM invitation_templates WHERE id=? AND is_active=1', parseInt(b.template_id, 10)) : null;
  const tpl = tp && tp.occasion === kind ? tp : null;
  let created; try { created = await db.tx(async ({ ins }) => {
  const id = await ins('INSERT INTO events(user_id,title,host_names,date,venue,map_url,message,plan,quota,max_companions,paid,gate_token,kind,subtype,details,template_id,template_code,template_name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?::jsonb,?,?,?)',
    req.user.id, clip(b.title, 120), kind === 'event' ? clip(details.organizer, 100) : clip(b.host_names, 120), b.date, clip(b.venue, 120), security.webUrl(b.map_url), clip(b.message, 300), plan, p.invites, comp, paid, rnd(10), kind, clip(b.subtype, 30), JSON.stringify(details), tpl ? tpl.id : null, tpl ? '#' + tpl.public_code : '', tpl ? tpl.name : '');
  const orderId = await ins('INSERT INTO orders(user_id,event_id,plan,invites,amount,status) VALUES(?,?,?,?,?,?)', req.user.id, id, plan, p.invites, p.total, paid ? 'paid' : 'pending');
  return { id, orderId };
  }); } catch (e) { if (plan === 'free' && e.code === '23505') return res.status(400).json({ error: 'الباقة المجانية متاحة لمناسبة واحدة لكل حساب' }); throw e; }
  const { id, orderId } = created;
  await app.locals.orders.bridge.orderCreated(orderId);   // lifecycle record + monitoring start here, before any payment
  res.json({ id, orderId, total: p.total, paid: !!paid });
}));

async function settle(o) {
  if (o.status === 'paid') return;
  const r = await run("UPDATE orders SET status='paid' WHERE id=? AND status<>'paid'", o.id);
  if (!r.rowCount) return; // already settled by a concurrent callback
  await run('UPDATE events SET paid=1 WHERE id=?', o.event_id);
  await app.locals.orders.bridge.orderPaid(o.id);       // payment is recorded on the case; the order is NOT complete until delivered, accepted and reconciled
  const S = await settings(), ref = await referrerOf(o.user_id);
  if (ref && ref.active && S.affiliateEnabled && o.amount > 0 && !(await one('SELECT 1 x FROM commissions WHERE order_id=?', o.id)))
    await run('INSERT INTO commissions(user_id,order_id,amount) VALUES(?,?,?)', ref.id, o.id, Math.round(o.amount * (ref.c ?? S.affiliatePercent)) / 100);
  // optional welcome message to the host (never blocks or fails the payment)
  try {
    await wa.load();
    if (wa.ready() && wa.config().template_welcome) {
      const h = await one('SELECT u.name, u.phone, e.title FROM orders o JOIN users u ON u.id=o.user_id JOIN events e ON e.id=o.event_id WHERE o.id=?', o.id);
      if (h && h.phone) await wa.sendWelcome(h.phone, h.name, h.title);
    }
  } catch (e) { console.error('welcome whatsapp:', e.message); }
}

// Start payment: demo mode settles instantly (dev only); otherwise the configured gateway creates a session.
const guard = fn => (req, res) => fn(req, res).catch(e => { console.error('payment:', e.message); res.status(e.status || 500).json({ error: e.status === 501 ? e.message : 'تعذر إتمام عملية الدفع، حاول لاحقاً' }); });
app.post('/api/orders/:id/pay', needUser, guard(async (req, res) => {
  const o = await one('SELECT * FROM orders WHERE id=? AND user_id=?', req.params.id, req.user.id);
  if (!o) return res.status(404).json({ error: 'الطلب غير موجود' });
  if (o.status === 'paid') return res.json({ ok: true, paid: true });
  await run("UPDATE orders SET payment_method='card' WHERE id=?", o.id);
  await app.locals.orders.bridge.paymentRetry(o.id);
  if (process.env.ARRHIBO_DEMO_INSTANCE === '1' && !req.demo?.bypass) return res.status(402).json({ error: 'الدفع الفعلي محظور في المحاكاة. فعّل تجاوز الدفع من شريط مدير النظام لإكمال الطلب.' });
  if (req.demo?.bypass || (process.env.PAYMENT_MODE === 'demo' && process.env.NODE_ENV !== 'production')) { await settle(o); return res.json({ ok: true, paid: true }); }
  await gateway.load();
  const base = baseUrl(req);
  const s = await gateway.start(o, { customer: req.user, returnUrl: `${base}/pay/return/${o.id}`, callbackUrl: `${base}/webhooks/payments` });
  res.json({ ok: true, redirect: s.redirectUrl || `/pay/widget/${o.id}` });
}));
// What the customer can use to pay: card gateway (if configured) and/or manual bank transfer.
app.get('/api/payment-options', needUser, async (req, res) => {
  await gateway.load(); const S = await settings();
  res.json({ card: process.env.ARRHIBO_DEMO_INSTANCE === '1' || !!gateway.ready() || (process.env.PAYMENT_MODE === 'demo' && process.env.NODE_ENV !== 'production'),
    bank: S.bankEnabled ? { bankName: S.bankName, accountName: S.bankAccountName, iban: S.bankIban, accountNumber: S.bankAccountNumber, instructions: S.bankInstructions } : null });
});
app.get('/api/orders/:id', needUser, async (req, res) => { const o = await one('SELECT id,amount,status,plan FROM orders WHERE id=? AND user_id=?', req.params.id, req.user.id); o ? res.json(o) : res.sendStatus(404); });
// Customer reports a bank transfer; the admin matches it against the bank statement and approves.
app.post('/api/orders/:id/bank-transfer', needUser, async (req, res) => {
  if (!(await settings()).bankEnabled) return res.status(400).json({ error: 'التحويل البنكي غير متاح' });
  const o = await one('SELECT * FROM orders WHERE id=? AND user_id=?', req.params.id, req.user.id);
  if (!o) return res.sendStatus(404); if (o.status === 'paid') return res.json({ ok: true });
  if (o.status === 'cancelled') return res.status(409).json({ error: 'الطلب ملغى' });
  const sender = String(req.body.sender || '').trim().slice(0, 120), ref = String(req.body.ref || '').trim().slice(0, 80);
  if (!sender || !ref) return res.status(400).json({ error: 'أدخل اسم المحوّل ورقم العملية' });
  await run("UPDATE orders SET status='review', payment_method='bank', bank_sender=?, bank_ref=? WHERE id=?", sender, ref, o.id);
  await app.locals.orders.bridge.bankReported(o.id, sender, ref);
  res.json({ ok: true });
});
// Browser returns from the gateway: verify with the provider (never trust query params), then settle.
app.get('/pay/return/:id', async (req, res) => {
  try {
    await gateway.load();
    const o = await one('SELECT * FROM orders WHERE id=?', req.params.id), p = o && await gateway.latestForOrder(o.id);
    if (!p) return res.redirect('/dashboard?pay=failed');
    const r = await gateway.check(o, p.ref); if (r.paid) await settle(o); else await app.locals.orders.bridge.paymentFailed(o.id, 'gateway: not paid');
    res.redirect('/dashboard?pay=' + (r.paid ? 'ok' : 'failed'));
  } catch (e) { console.error('return:', e.message); res.redirect('/dashboard?pay=failed'); }
});
// Server-to-server notification (Moyasar/Tap). The body only tells us WHICH payment to re-verify with the provider.
app.post('/webhooks/payments', async (req, res) => {
  try {
    await gateway.load();
    for (const name of Object.keys(gateway.PROVIDERS)) {
      if (!gateway.configured(name)) continue;
      const ref = gateway.PROVIDERS[name].webhookRef(req.body || {}, gateway.config(name)); if (!ref) continue;
      const p = await gateway.findByRef(name, ref); if (!p) continue;
      const o = await one('SELECT * FROM orders WHERE id=?', p.order_id);
      if ((await gateway.check(o, p.ref)).paid) await settle(o);
      break;
    }
  } catch (e) { console.error('webhook:', e.message); return res.sendStatus(500); }
  res.sendStatus(200);
});
// HyperPay hosted widget page
app.get('/pay/widget/:id', needUser, async (req, res) => {
  await gateway.load();
  const o = await one('SELECT * FROM orders WHERE id=? AND user_id=?', req.params.id, req.user.id), p = o && await gateway.latestForOrder(o.id);
  if (!p || p.provider !== 'hyperpay') return res.redirect('/dashboard');
  const w = require('./payments/hyperpay').widget(gateway.config('hyperpay'), p.ref);
  res.send(page('widget', { data: { script: w.script, brands: w.brands, action: `${baseUrl(req)}/pay/return/${o.id}`, amount: o.amount } }));
});

app.put('/api/events/:id', needUser, async (req, res) => {
  const e = await ownEvent(req, req.params.id); if (!e) return res.sendStatus(404);
  const b = { ...e, ...req.body }, clip = (v, n) => String(v ?? '').trim().slice(0, n);
  await run('UPDATE events SET title=?,host_names=?,date=?,venue=?,map_url=?,message=?,max_companions=? WHERE id=?', clip(b.title, 120) || e.title, clip(b.host_names, 120), clip(b.date, 20) || e.date, clip(b.venue, 120), security.webUrl(b.map_url), clip(b.message, 300), Math.min(Math.max(parseInt(b.max_companions) || 0, 0), 10), e.id);
  res.json({ ok: true });
});
app.get('/api/events/:id/guests', needUser, async (req, res) => {
  const e = await ownEvent(req, req.params.id); if (!e) return res.sendStatus(404);
  const S = await settings();
  res.json({ event: e, guests: await q('SELECT * FROM guests WHERE event_id=? ORDER BY id', e.id), base: baseUrl(req), templates: { invite: S.waInviteTemplate }, waAuto: await waAutoFor(e), card: !!(await one('SELECT 1 x FROM event_cards WHERE event_id=?', e.id)) });
});
app.post('/api/events/:id/guests', needUser, async (req, res) => {
  const e = await ownEvent(req, req.params.id); if (!e) return res.sendStatus(404);
  if (!e.paid) return res.status(402).json({ error: 'أكمل الدفع لتفعيل المناسبة' });
  const list = Array.isArray(req.body.guests) ? req.body.guests : [req.body];
  let have = (await one('SELECT COUNT(*) c FROM guests WHERE event_id=?', e.id)).c, added = 0;
  for (const g of list) {
    if (have >= e.quota) return res.status(402).json({ error: `بلغت الحد الأقصى للضيوف (${e.quota})`, added });
    const name = String(g.name || '').trim(); if (!name) continue;
    await run('INSERT INTO guests(event_id,name,phone,companions,token) VALUES(?,?,?,?,?)', e.id, name, normPhone(g.phone), Math.min(Math.max(parseInt(g.companions) || 0, 0), e.max_companions), rnd(9));
    have++; added++;
  }
  res.json({ added });
});
app.delete('/api/guests/:id', needUser, async (req, res) => {
  if (!(await app.locals.guests.canDelete(parseInt(req.params.id, 10) || 0))) return res.status(409).json({ error: 'لهذا الضيف دعوة قيد الإرسال — ألغِ تفويض الإرسال أولاً' });
  await run('DELETE FROM guests WHERE id=? AND event_id IN (SELECT id FROM events WHERE user_id=?)', req.params.id, req.user.id); res.json({ ok: true });
});
app.post('/api/guests/:id/sent', needUser, async (req, res) => {
  await run('UPDATE guests SET sent=1 WHERE id=? AND event_id IN (SELECT id FROM events WHERE user_id=?)', req.params.id, req.user.id); res.json({ ok: true });
});
app.get('/api/me/affiliate', needUser, async (req, res) => res.json({
  link: `${baseUrl(req)}/?ref=${req.user.ref_code}`, referred: (await one('SELECT COUNT(*) c FROM users WHERE referred_by=?', req.user.id)).c,
  earned: (await one('SELECT COALESCE(SUM(amount),0) s FROM commissions WHERE user_id=?', req.user.id)).s, percent: (await settings()).affiliatePercent }));

// ---------- official WhatsApp sending (paid WhatsApp plans, when the admin has connected a provider)
async function waAutoFor(e) { await wa.load(); return wa.ready() && !!e.paid && ['whatsapp', 'qr_whatsapp'].includes(e.plan); }
app.post('/api/events/:id/send-whatsapp', needUser, async (req, res) => {
  const e = await ownEvent(req, req.params.id); if (!e) return res.sendStatus(404);
  if (!(await waAutoFor(e))) return res.status(400).json({ error: 'الإرسال الآلي غير متاح لهذه المناسبة' });
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Number.isFinite) : null;
  const where = ids ? `id = ANY(?::int[])` : `(wa_status IS NULL OR wa_status='failed')`;
  const batch = await q(`SELECT * FROM guests WHERE event_id=? AND phone<>'' AND ${where} ORDER BY id LIMIT 20`, ...(ids ? [e.id, ids] : [e.id]));
  let sent = 0, failed = 0;
  const one1 = async g => {
    try { const id = await wa.sendInvite(g.phone, g.name, e.title, e.date, g.token);
      await run("UPDATE guests SET sent=1, wa_status='sent', wa_msg_id=?, wa_error=NULL, wa_at=now() WHERE id=?", id, g.id); sent++; }
    catch (x) { await run("UPDATE guests SET wa_status='failed', wa_error=?, wa_at=now() WHERE id=?", String(x.message).slice(0, 200), g.id); failed++; }
  };
  for (let i = 0; i < batch.length; i += 5) await Promise.all(batch.slice(i, i + 5).map(one1));
  const remaining = (await one(`SELECT COUNT(*) c FROM guests WHERE event_id=? AND phone<>'' AND (wa_status IS NULL OR wa_status='failed')`, e.id)).c;
  res.json({ sent, failed, remaining });
});
// WhatsApp webhook: Meta subscription handshake and delivery statuses.
app.get('/webhooks/whatsapp', async (req, res) => { await wa.load(); const c = wa.verifyChallenge(req.query); c === null ? res.sendStatus(403) : res.type('text/plain').send(c); });
app.post('/webhooks/whatsapp', async (req, res) => {
  try {
    await wa.load();
    const signatureHeader = 'x-hub-signature-256';
    if (!wa.validSignature(req.rawBody, req.get(signatureHeader))) return res.sendStatus(401);
    const rank = { sent: 1, delivered: 2, read: 3 };
    // the same verified callbacks also drive the Delivery state machine (modules/dispatch); a failure there makes Meta retry
    await app.locals.dispatch.ingest('whatsapp', wa.statuses(req.body).map(st => ({ dedupeKey: `${st.id}:${st.status}`, messageId: st.id, status: st.status, error: st.error })));
    await app.locals.orders.ingestInbound(wa.messages(req.body));   // customer conversations are filed on their order (deduplicated by message id)
    for (const st of wa.statuses(req.body)) {
      if (st.status === 'failed') await run("UPDATE guests SET wa_status='failed', wa_error=?, wa_at=now() WHERE wa_msg_id=? AND COALESCE(wa_status,'') NOT IN ('delivered','read','failed')", st.error, st.id);
      else if (rank[st.status]) await run(`UPDATE guests SET wa_status=?, wa_error=NULL, wa_at=now() WHERE wa_msg_id=? AND COALESCE(CASE wa_status WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 END,0) < ? AND (COALESCE(wa_status,'') <> 'failed' OR ? > 1)`, st.status, st.id, rank[st.status], rank[st.status]);
    }
  } catch (e) { console.error('wa webhook:', e.message); return res.sendStatus(500); }
  res.sendStatus(200);
});

// ---------- invitation card (design image) per event
const IMG = express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '4mb' });
const imageKind = b => !b || b.length < 12 ? null : b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG' ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null;
async function saveCard(eventId, req, res) {
  const buf = req.body, kind = Buffer.isBuffer(buf) ? imageKind(buf) : null;
  if (!kind) return res.status(400).json({ error: 'ارفع صورة PNG أو JPG أو WEBP' });
  if (buf.length > 3 * 1024 * 1024) return res.status(413).json({ error: 'حجم الصورة يجب ألا يتجاوز 3 ميجابايت' });
  await run('INSERT INTO event_cards(event_id,mime,data,updated_at) VALUES(?,?,?,now()) ON CONFLICT(event_id) DO UPDATE SET mime=EXCLUDED.mime, data=EXCLUDED.data, updated_at=now()', eventId, kind, buf);
  res.json({ ok: true });
}
async function sendCard(eventId, req, res, cache) {
  const c = await one('SELECT mime,data,updated_at FROM event_cards WHERE event_id=?', eventId); if (!c) return res.sendStatus(404);
  const etag = `"${new Date(c.updated_at).getTime()}"`; res.set({ 'Cache-Control': cache, ETag: etag });
  if (req.get('if-none-match') === etag) return res.sendStatus(304);
  res.type(c.mime).send(c.data);
}
app.put('/api/events/:id/card', needUser, IMG, async (req, res) => { const e = await ownEvent(req, req.params.id); if (!e) return res.sendStatus(404); await saveCard(e.id, req, res); });
app.get('/api/events/:id/card', needUser, async (req, res) => { const e = await ownEvent(req, req.params.id); if (!e) return res.sendStatus(404); await sendCard(e.id, req, res, 'private, max-age=60'); });
app.delete('/api/events/:id/card', needUser, async (req, res) => { const e = await ownEvent(req, req.params.id); if (!e) return res.sendStatus(404); await run('DELETE FROM event_cards WHERE event_id=?', e.id); res.json({ ok: true }); });
app.get('/card/:token', async (req, res) => { const g = await one('SELECT event_id FROM guests WHERE token=?', req.params.token); if (!g) return res.sendStatus(404); await sendCard(g.event_id, req, res, 'public, max-age=300'); });

// ---------- guest pass (public, token-based)
app.get('/api/pass/:token', async (req, res) => {
  const g = await one('SELECT * FROM guests WHERE token=?', req.params.token); if (!g) return res.sendStatus(404);
  const e = await one('SELECT title,host_names,date,venue,map_url,message,plan FROM events WHERE id=?', g.event_id);
  e.card = !!(await one('SELECT 1 x FROM event_cards WHERE event_id=?', g.event_id));
  e.map_url = security.webUrl(e.map_url);
  const design = await app.locals.invitations.approvedFor(g.event_id); // only a customer-approved design is ever shown to guests
  const rsvp = await app.locals.rsvp.passInfo(req.params.token); // null for guests outside the new distribution flow
  res.json({ guest: { name: g.name, companions: g.companions, rsvp: g.rsvp, wish: g.wish, entered: g.entered }, event: e, design, rsvp });
});
app.post('/api/pass/:token/rsvp', async (req, res) => {
  if (!(await one('SELECT 1 x FROM guests WHERE token=?', req.params.token))) return res.sendStatus(404);
  try { const out = await app.locals.rsvp.respond(req.params.token, req.body || {}); if (out) return res.json({ ok: true, ...out }); }
  catch (e) { if (e && e.status) return res.status(e.status).json({ error: e.message, code: e.code }); throw e; }
  const r = req.body.rsvp === 'no' ? 'no' : 'yes'; // legacy guests (not distributed through the new flow)
  await run('UPDATE guests SET rsvp=?, wish=COALESCE(?,wish) WHERE token=?', r, String(req.body.wish || '').slice(0, 300) || null, req.params.token); res.json({ ok: true });
});
app.get('/qr/:file', async (req, res) => {
  const m = /^([\w-]+)\.svg$/.exec(req.params.file); if (!m) return res.sendStatus(404);
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=3600').send(await QRCode.toString(`${baseUrl(req)}/g/${m[1]}`, { type: 'svg', margin: 1, color: { dark: '#0F3D2E' } }));
});

// ---------- gate scanner (supervisors use gate_token link, no login/app needed)
async function gate(req, res) { const e = await one('SELECT * FROM events WHERE gate_token=? AND paid=1', req.params.gate); if (!e) { res.sendStatus(404); return null; } return e; }
app.get('/api/gate/:gate', async (req, res) => { const e = await gate(req, res); if (!e) return;
  res.json({ title: e.title, total: (await one('SELECT COALESCE(SUM(1+companions),0) c FROM guests WHERE event_id=?', e.id)).c, inside: (await one('SELECT COALESCE(SUM(entered),0) c FROM guests WHERE event_id=?', e.id)).c }); });
app.post('/api/gate/:gate/scan', async (req, res) => {
  const e = await gate(req, res); if (!e) return;
  res.json(await app.locals.attendance.scan(e, req.body.code, req.body.count, req.ip));
});

// ---------- admin
const A = fn => [needAdmin, fn];
const intOr = (v, d = 0) => Number.isFinite(parseInt(v)) ? parseInt(v) : d;

// dashboard numbers
app.get('/api/admin/overview', ...A(async (req, res) => {
  const [rev, st, ev, gu, plans] = await Promise.all([
    one("SELECT COALESCE(SUM(amount),0) s, COUNT(*) c FROM orders WHERE status='paid' AND amount>0"),
    q("SELECT status, COUNT(*) c, COALESCE(SUM(amount),0) s FROM orders GROUP BY status"),
    one('SELECT COUNT(*) c FROM events'),
    one('SELECT COUNT(*) c, COUNT(*) FILTER (WHERE entered>0) att, COALESCE(SUM(1+companions),0) seats FROM guests'),
    q('SELECT plan, COUNT(*) c FROM events GROUP BY plan')]);
  const by = Object.fromEntries(st.map(r => [r.status, r]));
  res.json({ revenue: rev.s, paidOrders: rev.c, review: by.review || { c: 0, s: 0 }, unpaid: by.pending || { c: 0, s: 0 }, events: ev.c, guests: gu.c, attended: gu.att, seats: gu.seats,
    users: (await one('SELECT COUNT(*) c FROM users')).c, plans: Object.fromEntries(plans.map(r => [r.plan, r.c])) });
}));

// orders: list / filter / search / edit / delete / approve / login-as
const ORDER_SQL = `SELECT o.id, o.status, o.plan, o.invites, o.amount, o.payment_method, o.bank_sender, o.bank_ref, o.admin_note, o.created_at, o.event_id, o.user_id,
  u.name uname, u.phone uphone, e.title, e.date, e.venue, e.quota, e.max_companions, e.gate_token, e.kind, e.subtype, e.template_code, e.template_name,
  (SELECT COUNT(*) FROM guests WHERE event_id=e.id) guests, (SELECT COUNT(*) FROM guests WHERE event_id=e.id AND entered>0) attended
  FROM orders o JOIN users u ON u.id=o.user_id JOIN events e ON e.id=o.event_id`;
async function listOrders(req) {
  const w = [], a = [];
  if (req.query.status) { w.push('o.status=?'); a.push(req.query.status); }
  if (req.query.plan) { w.push('o.plan=?'); a.push(req.query.plan); }
  if (req.query.q) { const l = `%${req.query.q}%`; w.push('(u.name ILIKE ? OR u.phone LIKE ? OR e.title ILIKE ? OR o.bank_sender ILIKE ? OR o.bank_ref ILIKE ? OR CAST(o.id AS TEXT)=?)'); a.push(l, l, l, l, l, String(req.query.q)); }
  return q(`${ORDER_SQL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY o.id DESC LIMIT 300`, ...a);
}
app.get('/api/admin/orders', ...A(async (req, res) => res.json(await listOrders(req))));
app.get('/api/admin/orders.csv', ...A(async (req, res) => {
  const rows = await listOrders(req), cols = ['id', 'created_at', 'uname', 'uphone', 'title', 'kind', 'subtype', 'template_code', 'template_name', 'date', 'plan', 'invites', 'amount', 'status', 'payment_method', 'bank_sender', 'bank_ref'];
  res.type('text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="orders.csv"').send('﻿' + [cols.join(','), ...rows.map(r => cols.map(c => security.csvCell(r[c])).join(','))].join('\n'));
}));
app.get('/api/admin/orders/:id/guests', ...A(async (req, res) => {
  const o = await one('SELECT event_id FROM orders WHERE id=?', req.params.id); if (!o) return res.sendStatus(404);
  res.json(await q('SELECT name,phone,companions,rsvp,sent,entered,wish,wa_status,wa_error FROM guests WHERE event_id=? ORDER BY id', o.event_id));
}));
app.put('/api/admin/orders/:id', ...A(async (req, res) => {
  const o = await one('SELECT * FROM orders WHERE id=?', req.params.id); if (!o) return res.sendStatus(404);
  const b = req.body, ev = await one('SELECT * FROM events WHERE id=?', o.event_id);
  await run('UPDATE events SET title=?, date=?, venue=?, quota=?, max_companions=? WHERE id=?', b.title ?? ev.title, b.date ?? ev.date, b.venue ?? ev.venue, intOr(b.quota, ev.quota), Math.min(Math.max(intOr(b.max_companions, ev.max_companions), 0), 10), ev.id);
  await run('UPDATE orders SET amount=?, admin_note=? WHERE id=?', b.amount !== undefined && Number.isFinite(Number(b.amount)) ? Number(b.amount) : o.amount, b.admin_note ?? o.admin_note, o.id);
  if (b.status && b.status !== o.status) {
    if (b.status === 'paid') await settle(await one('SELECT * FROM orders WHERE id=?', o.id));
    else if (['pending', 'review', 'cancelled'].includes(b.status)) { await run('UPDATE orders SET status=? WHERE id=?', b.status, o.id); await run('UPDATE events SET paid=0 WHERE id=?', o.event_id); if (b.status === 'cancelled') await app.locals.orders.bridge.orderCancelled(o.id, 'إلغاء من الإدارة'); }
  }
  res.json({ ok: true });
}));
app.post('/api/admin/orders/:id/approve', ...A(async (req, res) => { const o = await one('SELECT * FROM orders WHERE id=?', req.params.id); if (!o) return res.sendStatus(404); await settle(o); res.json({ ok: true }); }));
app.delete('/api/admin/orders/:id', ...A(async (req, res) => {
  const o = await one('SELECT * FROM orders WHERE id=?', req.params.id); if (!o) return res.sendStatus(404);
  // approvals, approved guest lists and send authorizations are kept as evidence: such an event cannot be erased
  if (await one('SELECT 1 x FROM invitation_versions v JOIN invitations i ON i.id=v.invitation_id WHERE i.event_id=? AND v.locked_at IS NOT NULL UNION ALL SELECT 1 FROM guest_list_snapshots WHERE event_id=? UNION ALL SELECT 1 FROM distribution_authorizations WHERE event_id=?', o.event_id, o.event_id, o.event_id)) return res.status(409).json({ error: 'للمناسبة اعتمادات وتفويضات إرسال محفوظة كسجل ولا يمكن حذفها' });
  await app.locals.orders.bridge.orderCancelled(o.id, 'حُذف الطلب من الإدارة');
  await run('DELETE FROM commissions WHERE order_id=?', o.id); await run('DELETE FROM payments WHERE order_id=?', o.id); await run('DELETE FROM orders WHERE id=?', o.id);
  if (!(await one('SELECT 1 x FROM orders WHERE event_id=?', o.event_id))) { await run('DELETE FROM scan_log WHERE event_id=?', o.event_id); await run('DELETE FROM events WHERE id=?', o.event_id); } // guests cascade
  res.json({ ok: true });
}));
// support: open the customer's dashboard (keeps the admin flag so /admin still works)
app.post('/api/admin/orders/:id/login-as', ...A(async (req, res) => {
  const o = await one('SELECT user_id FROM orders WHERE id=?', req.params.id); if (!o) return res.sendStatus(404);
  await auth.impersonate(req, o.user_id); res.json({ url: '/dashboard' });
}));

// payment gateways + settings
const gwView = async req => ({ ...gateway.status(), ready: gateway.ready(), webhookUrl: `${baseUrl(req)}/webhooks/payments`, returnUrl: `${baseUrl(req)}/pay/return/{orderId}` });
app.get('/api/admin/gateway', ...A(async (req, res) => { await gateway.load(); res.json(await gwView(req)); }));
app.put('/api/admin/gateway', ...A(async (req, res) => { try { await gateway.load(); await gateway.save(req.body || {}); res.json(await gwView(req)); } catch (e) { res.status(400).json({ error: e.message }); } }));
app.get('/api/admin/settings', ...A(async (req, res) => res.json(await settings())));
app.put('/api/admin/settings', ...A(async (req, res) => {
  if (['waInviteTemplate', 'waWelcomeTemplate'].some(k => (req.body || {})[k] !== undefined) && !req.can('whatsapp.manage')) return res.status(403).json({ error: 'إعدادات واتساب لمدير النظام فقط' });
  try { await saveSettings(req.body || {}); res.json(await settings()); } catch (e) { res.status(400).json({ error: e.message }); } }));

// gate scan audit log
app.get('/api/admin/scans', ...A(async (req, res) => res.json(await q(`SELECT l.*, e.title FROM scan_log l LEFT JOIN events e ON e.id=l.event_id
  ${req.query.result ? 'WHERE l.result=?' : ''} ORDER BY l.id DESC LIMIT 200`, ...(req.query.result ? [req.query.result] : [])))));

// growth: affiliates + vendors
app.get('/api/admin/affiliates', ...A(async (req, res) => res.json(await q(`SELECT u.id, u.name, u.phone, u.ref_code, u.created_at, u.affiliate_commission, u.affiliate_discount, COALESCE(u.affiliate_active,1) AS active,
  (SELECT COUNT(*) FROM users r WHERE r.referred_by=u.id) referred, COALESCE((SELECT SUM(amount) FROM commissions c WHERE c.user_id=u.id),0) earned
  FROM users u WHERE EXISTS (SELECT 1 FROM users r WHERE r.referred_by=u.id) OR u.affiliate_commission IS NOT NULL OR u.affiliate_discount IS NOT NULL OR COALESCE(u.affiliate_active,1)=0
  ORDER BY earned DESC, referred DESC LIMIT 200`))));
const pctOrNull = v => v === '' || v == null ? null : (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 100 ? Number(v) : undefined);
async function applyAffiliate(id, b) {
  const c = pctOrNull(b.commission), d = pctOrNull(b.discount);
  if (c === undefined || d === undefined) throw new Error('النسبة يجب أن تكون بين 0 و 100');
  if (b.ref_code !== undefined && b.ref_code !== '') {
    if (!/^[\w-]{3,20}$/.test(b.ref_code)) throw new Error('الكود: 3-20 حرفاً إنجليزياً أو أرقاماً');
    if (await one('SELECT 1 x FROM users WHERE ref_code=? AND id<>?', b.ref_code, id)) throw new Error('الكود مستخدم مسبقاً');
    await run('UPDATE users SET ref_code=? WHERE id=?', b.ref_code, id);
  }
  await run('UPDATE users SET affiliate_commission=?, affiliate_discount=?, affiliate_active=? WHERE id=?', c, d, b.active === false || b.active === 0 ? 0 : 1, id);
}
app.put('/api/admin/affiliates/:id', ...A(async (req, res) => { try { await applyAffiliate(req.params.id, req.body); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: e.message }); } }));
app.post('/api/admin/affiliates', ...A(async (req, res) => { // make an existing customer a marketer with their own terms
  const u = await one('SELECT id FROM users WHERE phone=?', normPhone(req.body.phone)); if (!u) return res.status(404).json({ error: 'لا يوجد حساب بهذا الجوال. يجب أن يسجّل أولاً.' });
  try { await applyAffiliate(u.id, req.body); res.json({ id: u.id }); } catch (e) { res.status(400).json({ error: e.message }); } }));

// WhatsApp provider
const waView = async req => { await wa.load(); return wa.status(baseUrl(req)); };
app.get('/api/admin/whatsapp', ...A(async (req, res) => res.json(await waView(req))));
app.put('/api/admin/whatsapp', ...A(async (req, res) => { try { await wa.load(); await wa.save(req.body || {}); res.json(await waView(req)); } catch (e) { res.status(400).json({ error: e.message }); } }));
app.post('/api/admin/whatsapp/test', ...A(async (req, res) => {
  await wa.load(); if (!wa.ready()) return res.status(400).json({ error: 'الربط غير مكتمل أو غير مفعّل' });
  const to = normPhone(req.body.phone); if (to.length < 11) return res.status(400).json({ error: 'أدخل رقماً صحيحاً بالصيغة الدولية' });
  try { res.json({ ok: true, id: await wa.sendInvite(to, 'ضيف تجريبي', 'مناسبة تجريبية', new Date().toISOString().slice(0, 10), 'test') }); } catch (e) { res.status(502).json({ error: e.message }); }
}));
// invitation card upload/preview from the admin side
app.put('/api/admin/orders/:id/card', needAdmin, IMG, async (req, res) => { const o = await one('SELECT event_id FROM orders WHERE id=?', req.params.id); if (!o) return res.sendStatus(404); await saveCard(o.event_id, req, res); });
app.get('/api/admin/orders/:id/card', ...A(async (req, res) => { const o = await one('SELECT event_id FROM orders WHERE id=?', req.params.id); if (!o) return res.sendStatus(404); await sendCard(o.event_id, req, res, 'private, max-age=30'); }));
app.delete('/api/admin/orders/:id/card', ...A(async (req, res) => { const o = await one('SELECT event_id FROM orders WHERE id=?', req.params.id); if (o) await run('DELETE FROM event_cards WHERE event_id=?', o.event_id); res.json({ ok: true }); }));


// SEO content: services + articles
const slugify = t => String(t).trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80);
const artBody = b => { const faqs = String(b.faqsText || '').split('\n').map(l => l.split('|').map(x => x.trim())).filter(x => x[0] && x[1]).map(x => ({ question: x[0], answer: x[1] }));
  return [b.type === 'service' ? 'service' : 'article', slugify(b.slug || b.title) || rnd(4), b.title, b.category || '', b.icon || '', b.excerpt || '', b.content || '', JSON.stringify(faqs), b.cta_text || 'ابدأ بدعوتك الآن', security.siteLink(b.cta_url, '/checkout'), intOr(b.reading_time, 3), b.published === false || b.published === 0 ? 0 : 1]; };
app.get('/api/admin/articles', ...A(async (req, res) => res.json((await q('SELECT * FROM articles ORDER BY type, id DESC')).map(a => ({ ...a, faqsText: JSON.parse(a.faqs || '[]').map(f => `${f.question} | ${f.answer}`).join('\n') })))));
app.post('/api/admin/articles', ...A(async (req, res) => { if (!req.body.title) return res.status(400).json({ error: 'العنوان مطلوب' });
  try { res.json({ id: await ins('INSERT INTO articles(type,slug,title,category,icon,excerpt,content,faqs,cta_text,cta_url,reading_time,published) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', ...artBody(req.body)) }); } catch (e) { res.status(400).json({ error: 'الرابط (slug) مستخدم مسبقاً' }); } }));
app.put('/api/admin/articles/:id', ...A(async (req, res) => { try { await run('UPDATE articles SET type=?,slug=?,title=?,category=?,icon=?,excerpt=?,content=?,faqs=?,cta_text=?,cta_url=?,reading_time=?,published=? WHERE id=?', ...artBody(req.body), req.params.id); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: 'الرابط (slug) مستخدم مسبقاً' }); } }));
app.delete('/api/admin/articles/:id', ...A(async (req, res) => { await run('DELETE FROM articles WHERE id=?', req.params.id); res.json({ ok: true }); }));

// ---------- vendors: categories, accounts, media (see vendors.js)
VD = require('./vendors')(app, { db, needAdmin, settings, hash, verify, normPhone, rnd, baseUrl, vendorFlow, notify, audit });
vendorFlow.mount(app, { auth, needAdmin });
require('./modules/access')(app, { db: accessDb, auth, audit, notify });
auth.mount(app);
// Workflow infrastructure: state machines, domain events + outbox, durable jobs (see core/ and docs/architecture.md).
const core = app.locals.core = require('./core')(db);
core.mount(app, { needAdmin });
// Invitation design, internal review, customer approval, revisions and approval snapshots (modules/invitations).
app.locals.invitations = require('./modules/invitations')(app, { db, core, auth, settings });
// Guest list (groups, import, validation, approved list snapshots) and distribution authorization (modules/guests, modules/distribution).
app.locals.guests = require('./modules/guests')(app, { db, core, auth, normPhone, rnd });
app.locals.distribution = require('./modules/distribution')(app, { db, core, auth, settings, guests: app.locals.guests, invitations: app.locals.invitations });
// Provider sending, delivery attempts, webhooks, retries, SMS fallback, manual sharing (modules/dispatch).
app.locals.dispatch = require('./modules/dispatch')(app, { db, core, auth, wa, express, distribution: app.locals.distribution, baseUrl: req => process.env.BASE_URL || process.env.URL || (req ? baseUrl(req) : `http://localhost:${process.env.PORT || 3001}`) });
// RSVP (guest answers, deadline, funnel) and attendance (gate check-in/out, manual admission, no-show) (modules/rsvp, modules/attendance).
app.locals.rsvp = require('./modules/rsvp')(app, { db, core, auth });
app.locals.attendance = require('./modules/attendance')(app, { db, core, auth });
// Reminders to non-responders (same authorization) and dashboards/analytics/metrics (modules/reminders, modules/insights).
app.locals.reminders = require('./modules/reminders')(app, { db, core, auth, distribution: app.locals.distribution });
app.locals.insights = require('./modules/insights')(app, { db, core, auth });
// Order lifecycle: one trackable record per request from the first click, SLAs, owners, tasks, reconciliation, escalation (modules/orders).
app.locals.orders = require('./modules/orders')(app, { db, core, auth, wa, notify, normPhone, createProviders: require('./modules/dispatch/providers'), termsVersion: () => require('./legal').VERSION, secretbox: require('./secretbox'), baseUrl: req => process.env.BASE_URL || process.env.URL || (req ? baseUrl(req) : `http://localhost:${process.env.PORT || 3000}`) });
// services -> independent provider offers -> packages -> bookings (see offers.js; prices come from pricing.js only)
// images, video and audio of partners, offers, card models and platform services (modules/media)
app.locals.media = require('./modules/media')(app, { db, express, needAdmin, notify, audit });
app.locals.cardModels = require('./modules/card-models')(app, { db, needAdmin, settings, express, media: app.locals.media });
const OF = app.locals.offers = require('./offers')(app, { db, needAdmin, settings, price, normPhone });
// demo / test data (loadable and removable from the admin panel)
const demo = require('./demo')(db, hash, OF);
app.get('/api/admin/demo', ...A(async (req, res) => res.json(await demo.status())));
app.post('/api/admin/demo', ...A(async (req, res) => { if (req.body.action === 'clear') await demo.clear(); res.json(req.body.action === 'clear' ? await demo.status() : await demo.load()); }));
const vendorsOn = async (req, res, next) => (await settings()).vendorsEnabled ? next() : res.status(404).send(page('notfound', {}));

require('./modules/contact')(app, { db, needAdmin });
// registered customers and promotional e-mail to them (modules/customers)
require('./legal').mount(app, { db, needAdmin, needVendor: auth.needVendor, audit });
core.onTick(async () => ({ legalPublished: await require('./legal').publishDue() }));   // terms and policies, editable by the system administrator
require('./modules/customers')(app, { db, core: app.locals.core, needAdmin, needUser, audit, mail: require('./modules/dispatch/providers/resend')(), baseUrl: req => process.env.BASE_URL || process.env.URL || baseUrl(req) });

// ---------- pages
const P = (name, opts = {}) => (req, res) => res.send(page(name, { ...opts, user: req.user, req }));
// Customer reviews and client logos shown on the home page (entered by the admin; nothing is shown until added).
const siteItems = kind => q('SELECT id,title,body,image,rating FROM site_items WHERE kind=? AND is_active=1 ORDER BY sort_order,id', kind);
const siteItemBody = b => {
  const kind = b.kind === 'client' ? 'client' : 'review', title = String(b.title || '').trim().slice(0, 80), image = String(b.image || '').trim();
  if (!title) throw new Error('الاسم مطلوب');
  if (image && !/^https:\/\/\S+$/i.test(image)) throw new Error('رابط الشعار يجب أن يبدأ بـ https://');
  if (kind === 'review' && !String(b.body || '').trim()) throw new Error('نص الرأي مطلوب');
  return [kind, title, String(b.body || '').trim().slice(0, 600), image.slice(0, 500), Math.min(5, Math.max(1, parseInt(b.rating, 10) || 5)), parseInt(b.sort_order, 10) || 0, b.is_active === false || b.is_active === 0 || b.is_active === '0' ? 0 : 1];
};
app.get('/api/admin/site-items', ...A(async (req, res) => res.json(await q('SELECT * FROM site_items ORDER BY kind,sort_order,id'))));
app.post('/api/admin/site-items', ...A(async (req, res) => { try { res.json({ id: await ins('INSERT INTO site_items(kind,title,body,image,rating,sort_order,is_active) VALUES(?,?,?,?,?,?,?)', ...siteItemBody(req.body || {})) }); } catch (e) { res.status(400).json({ error: e.message }); } }));
app.put('/api/admin/site-items/:id', ...A(async (req, res) => { try { await run('UPDATE site_items SET kind=?,title=?,body=?,image=?,rating=?,sort_order=?,is_active=? WHERE id=?', ...siteItemBody(req.body || {}), req.params.id); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: e.message }); } }));
app.delete('/api/admin/site-items/:id', ...A(async (req, res) => { await run('DELETE FROM site_items WHERE id=?', req.params.id); res.json({ ok: true }); }));

app.get('/', async (req, res) => { if (req.query.ref) res.cookie('ref', String(req.query.ref).slice(0, 12), { maxAge: 30 * 864e5 });
  const S = await settings();
  P('landing', { data: { pricing: publicSettings(S), vendors: S.vendorsEnabled ? await VD.publicVendors(null, 6) : [], cats: S.vendorsEnabled ? await VD.categories() : [], services: S.seoEnabled ? await q("SELECT * FROM articles WHERE type='service' AND published=1 ORDER BY id") : [], articles: S.seoEnabled ? await q("SELECT * FROM articles WHERE type='article' AND published=1 ORDER BY id DESC LIMIT 3") : [], reviews: await siteItems('review'), clients: await siteItems('client') } })(req, res); });
app.get('/checkout', P('checkout'));
app.get('/host/login', P('login'));
app.get('/track', P('track'));
app.get('/dashboard', (req, res) => req.user ? P('dashboard', { data: { user: req.user } })(req, res) : res.redirect('/host/login'));
app.get('/print/:id', async (req, res) => { if (!req.user) return res.redirect('/host/login'); const e = await ownEvent(req, req.params.id); if (!e) return res.sendStatus(404);
  P('print', { data: { event: e, guests: await q('SELECT name,companions,token FROM guests WHERE event_id=? ORDER BY id', e.id) } })(req, res); });
app.get('/g/:token', async (req, res) => (await one('SELECT 1 x FROM guests WHERE token=?', req.params.token)) ? P('pass', { data: { token: req.params.token } })(req, res) : res.status(404).send(page('notfound', {})));
app.get('/scan/:gate', (req, res) => P('scanner', { data: { gate: req.params.gate } })(req, res));
app.get('/vendors', vendorsOn, async (req, res) => { const cats = await VD.categories();
  if (cats.find(c => c.slug === req.query.cat)) return res.redirect(301, '/category/' + req.query.cat);
  P('vendors', { data: { cats, cur: '', vendors: await VD.publicVendors() } })(req, res); });
// every service (category) has its own landing page
app.get('/category/:slug', vendorsOn, async (req, res) => { const cats = await VD.categories(), cur = cats.find(c => c.slug === req.params.slug);
  if (!cur) return res.status(404).send(page('notfound', {}));
  await OF.syncAll();
  const data = { cats, cur, tpl: VD.template(cur.slug), vendors: await VD.publicVendors(cur.slug),
    svcs: (await q('SELECT slug,name_ar AS name FROM services WHERE category=? AND COALESCE(is_active,1)=1 ORDER BY (slug=?) DESC, sort_order, id', cur.slug, cur.slug)) };
  if (cur.slug === 'e-invitations') { const S = await settings(); data.pricing = publicSettings(S); data.services = S.seoEnabled ? (await q("SELECT * FROM articles WHERE type='service' AND published=1 ORDER BY id")).filter(a => !/[?&]plan=free(?:&|$)/.test(a.cta_url || '') || (S.freeEnabled && S.freeMax > 0)).map(a => /[?&]plan=free(?:&|$)/.test(a.cta_url || '') ? { ...a, excerpt: freeConditions(S) } : a) : []; }
  P('category', { data })(req, res); });
app.get('/vendors/:id', vendorsOn, async (req, res) => { const v = await VD.detail(parseInt(req.params.id, 10) || 0, req); if (!v) return res.status(404).send(page('notfound', {})); P('vendor', { data: { v } })(req, res); });
app.get('/vendor', vendorsOn, P('vendorportal'));
app.get('/cart', vendorsOn, P('cart'));
app.get('/admin', (req, res) => P(req.isStaff ? 'admin' : 'adminlogin')(req, res));
app.get('/designs', P('designs'));
app.get('/distribute/:eventId', (req, res) => req.user ? P('distribute', { data: { eventId: parseInt(req.params.eventId, 10) || 0 } })(req, res) : res.redirect('/host/login'));
app.get('/design/:eventId', (req, res) => req.user ? P('design', { data: { eventId: parseInt(req.params.eventId, 10) || 0 } })(req, res) : res.redirect('/host/login'));
app.get(['/blog', '/services', '/blog/:slug', '/services/:slug'], async (req, res, next) => (await settings()).seoEnabled ? next() : res.status(404).send(page('notfound', {})));
// «خدماتنا» now lives inside the «دعوات إلكترونية» page of the services directory.
app.get('/services', async (req, res, next) => (await settings()).vendorsEnabled ? res.redirect(301, '/category/e-invitations') : next());
app.get(['/blog', '/services'], async (req, res) => { const t = req.path === '/blog' ? 'article' : 'service';
  P('list', { data: { type: t, items: (await q('SELECT * FROM articles WHERE type=? AND published=1 ORDER BY id DESC', t)).filter(a => t !== 'service' || !/[?&]plan=free(?:&|$)/.test(a.cta_url || '') || req.flags.freeEnabled) } })(req, res); });
app.get(['/blog/:slug', '/services/:slug'], async (req, res) => { const a = await one('SELECT * FROM articles WHERE slug=? AND published=1', req.params.slug);
  if (a && /[?&]plan=free(?:&|$)/.test(a.cta_url || '')) { const s = await settings(); if (!s.freeEnabled || s.freeMax < 1) return res.redirect(302, '/category/e-invitations#calculator'); a.excerpt = freeConditions(s); a.content = '<p>' + a.excerpt + '</p>'; }
  if (!a) return res.status(404).send(page('notfound', {})); await run('UPDATE articles SET views=views+1 WHERE id=?', a.id); a.faqs = JSON.parse(a.faqs || '[]'); P('article', { data: { a } })(req, res); });
app.get('/contact', (req, res) => P('contact')(req, res));
app.get(['/terms', '/privacy', '/refund', '/vendor-terms'], async (req, res) => {
  const which = req.path.split('/')[1].toLowerCase();
  P('legal', { data: { which, saved: await require('./legal').current(db, which) } })(req, res);
});
app.use((req, res) => res.status(404).send(page('notfound', {})));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'طلب غير صحيح' });   // unreadable or oversized body
  console.error(err); res.status(500).json({ error: 'خطأ في الخادم' });
});

module.exports = app;
if (require.main === module) app.listen(PORT, () => console.log(`Arrhibo running on http://localhost:${PORT}`));
