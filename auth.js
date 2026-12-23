'use strict';
// Unified sign-in for the three roles. Everyone proves a phone number (code by WhatsApp) OR an e-mail address (code by e-mail):
//   host   - customer who creates events; a new number is registered after the code is verified
//   vendor - partner offering services; a new number registers a pending partner
//   admin  - only numbers / addresses in the `admins` table (seeded from ADMIN_PHONES / ADMIN_EMAILS, managed in the admin panel)
// Signed in with one identifier, a person can verify the other one later ("link") so either works from then on.
// One httpOnly cookie (`sid`) maps to one `sessions` row (stored as a SHA-256 hash) that can carry up to three
// identities, but only ones that share a verified phone or e-mail, so a shared browser never mixes people.
// Exposes: load (per-request), csrf, needUser/needAdmin/needStaff/needVendor, impersonate, ident, mount(app).
// What a staff account may do comes from its role and personal permissions (modules/access).
const crypto = require('node:crypto');
const google = require('./google-auth');
const legal = require('./legal');
const { effective, allows, SUPERVISOR_LEVEL } = require('./modules/access/permissions');
const createMfa = require('./modules/access/mfa');

const TTL_MIN = 5, RESEND_SEC = Number(process.env.OTP_RESEND_SEC) || 60, MAX_ATTEMPTS = 5, PER_PHONE_HOUR = 5, PER_IP_HOUR = Number(process.env.OTP_IP_HOUR) || 30;
const SESSION_HOURS = 30 * 24, ADMIN_SESSION_HOURS = 12, TOUCH_MIN = 10;
const ROLES = { host: 'user_id', vendor: 'vendor_id', admin: 'admin_id' };      // purpose -> sessions column
const LOGOUT = { user: 'user_id', vendor: 'vendor_id', admin: 'admin_id' };      // logout role -> sessions column
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const txt = (v, n) => String(v ?? '').trim().slice(0, n);
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const latin = v => String(v ?? '').replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6F0);
const TABLE = { host: 'users', vendor: 'vendors', admin: 'admins' };
const NEED_TERMS = 'يجب الموافقة على الشروط والأحكام لإكمال التسجيل';

module.exports = function create({ db, wa, normPhone, settings, baseUrl, createHost, createVendor, onDenied, onSecurity }) {
  const { q, one, run, ins } = db;
  const rnd = () => crypto.randomBytes(32).toString('base64url');
  // One text field, two kinds of identifier: anything with an "@" is an e-mail, anything else must be a phone number.
  const ident = raw => {
    const s = latin(raw).trim();
    if (s.includes('@')) { const e = s.toLowerCase(); return e.length <= 120 && EMAIL_RE.test(e) ? { type: 'email', id: e } : null; }
    const p = normPhone(s); return /^\d{11,15}$/.test(p) ? { type: 'phone', id: p } : null;
  };
  const badIdent = 'اكتب رقم جوال صحيحاً (مثال: 05xxxxxxxx) أو بريداً إلكترونياً صحيحاً';
  const findAcct = (purpose, i) => one(`SELECT id,phone,email FROM ${TABLE[purpose]} WHERE ${i.type}=?${purpose === 'admin' ? ' AND is_active=1' : ''} ORDER BY id LIMIT 1`, i.id);
  let mailer; const mail = () => mailer || (mailer = require('./modules/dispatch/providers/resend')());
  async function sendCode(i, code, ref) {                 // -> 'whatsapp' | 'email'; throws when no channel can deliver
    if (i.type === 'phone') { if (!wa.otpReady()) throw new Error('no channel'); await wa.sendOtp(i.id, code); return 'whatsapp'; }
    if (!(await mail().configured())) throw new Error('no channel');
    await mail().send({ to: i.id, ref, subject: `رمز التحقق ${code} — arrhiboo`,
      text: `رمز التحقق الخاص بك: ${code}\nصالح لمدة ${TTL_MIN} دقائق. لا تشاركه مع أحد.`,
      html: `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:16px;line-height:1.8"><p>رمز التحقق الخاص بك في arrhiboo:</p><p style="font-size:32px;letter-spacing:6px;font-weight:700;direction:ltr;text-align:right">${code}</p><p>صالح لمدة ${TTL_MIN} دقائق. لا تشاركه مع أحد، وإن لم تطلبه فتجاهل هذه الرسالة.</p></div>` });
    return 'email';
  }
  const msg = { login: 'سجّل الدخول أولاً', admin: 'غير مصرح' };
  const devMode = () => process.env.OTP_DEBUG === '1' || (!process.env.NETLIFY && process.env.NODE_ENV !== 'production');
  let devSecret;
  const secret = () => {
    const s = process.env.APP_SECRET || process.env.ADMIN_PASSWORD; if (s) return s;
    if (devMode()) return devSecret || (devSecret = crypto.randomBytes(32).toString('hex'));
    throw new Error('APP_SECRET is not set');
  };
  const hashCode = (phone, code) => crypto.createHmac('sha256', secret()).update(phone + ':' + code).digest('hex');
  const ipOf = req => String(req.ip || '').slice(0, 64);
  const cookie = (req, hours) => ({ httpOnly: true, sameSite: 'lax', secure: baseUrl(req).startsWith('https'), path: '/', ...(hours ? { maxAge: hours * 36e5 } : {}) });

  // ---------- admins
  let adminsReady;
  const ensureAdmins = () => adminsReady || (adminsReady = (async () => {
    const phones = (process.env.ADMIN_PHONES || '').split(/[,;\s]+/).map(normPhone).filter(p => /^\d{11,15}$/.test(p));
    for (const p of phones) await run('INSERT INTO admins(phone,name) VALUES(?,?) ON CONFLICT(phone) DO NOTHING', p, 'مدير');
    const mails = (process.env.ADMIN_EMAILS || '').split(/[,;\s]+/).map(e => e.toLowerCase()).filter(e => EMAIL_RE.test(e));
    for (const e of mails) await run('INSERT INTO admins(email,name) VALUES(?,?) ON CONFLICT(email) DO NOTHING', e, 'مدير');
    if (!(await one('SELECT 1 x FROM admins WHERE is_active=1'))) {
      if (devMode()) { await run('INSERT INTO admins(phone,name) VALUES(?,?) ON CONFLICT(phone) DO UPDATE SET is_active=1', '966500000000', 'مدير تجريبي'); console.log('[auth] dev admin: 0500000000 (set ADMIN_PHONES to use your own number)'); }
      else console.warn('[auth] no admin accounts: set ADMIN_PHONES / ADMIN_EMAILS to your phone number(s) / e-mail(s)');
    }
  })().catch(e => { adminsReady = null; throw e; }));

  // ---------- sessions
  // Runs on every request: fills req.user / req.vendorId / req.isStaff / req.admin from the cookie.
  async function load(req, res) {
    req.user = null; req.vendorId = null; req.isAdmin = false; req.isStaff = false; req.admin = null; req.authSession = null; req.can = () => false;
    const tok = req.cookies.sid; if (typeof tok !== 'string' || !tok || tok.length > 100) return;
    const s = await one(`SELECT s.token,s.user_id,s.vendor_id,s.admin_id,s.impersonating,s.mfa_at,s.last_seen_at<now()-interval '${TOUCH_MIN} minutes' AS stale,
        u.id u_id,u.name u_name,u.phone u_phone,u.email u_email,u.ref_code u_ref, a.id a_id,a.name a_name,a.phone a_phone,a.email a_email,a.role a_role,a.grants a_grants,a.denies a_denies,r.name r_name,r.level r_level,r.permissions r_perms, v.id v_id,v.phone v_phone,v.email v_email
      FROM sessions s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN admins a ON a.id=s.admin_id AND a.is_active=1 LEFT JOIN roles r ON r.slug=a.role LEFT JOIN vendors v ON v.id=s.vendor_id
      WHERE s.token=? AND s.expires_at>now()`, sha(tok));
    if (!s) { res.clearCookie('sid', cookie(req)); return; }
    if (s.stale) await run('UPDATE sessions SET last_seen_at=now() WHERE token=?', s.token);
    req.authSession = s;
    if (s.u_id) req.user = { id: s.user_id, name: s.u_name, phone: s.u_phone, email: s.u_email, ref_code: s.u_ref };
    if (s.v_id) req.vendorId = s.vendor_id;
    // isStaff = any panel account; isAdmin = system administrator or supervisor; everything else asks req.can(permission).
    // Read on every request, so a disabled account or a changed role takes effect immediately.
    if (s.a_id) {
      const perms = effective(s.a_role, s.r_perms, s.a_grants, s.a_denies);
      req.isStaff = true; req.isAdmin = s.r_level >= SUPERVISOR_LEVEL;
      req.admin = { id: s.admin_id, name: s.a_name, phone: s.a_phone, email: s.a_email, role: s.a_role, roleName: s.r_name, level: s.r_level, perms };
      req.can = p => perms.has(p);
    }
  }

  // Start a session for `role` ('host' | 'vendor' | 'admin'). Always a fresh token (no fixation). Identities already on
  // the old session survive only if they share a phone or e-mail with the account signing in; everything else on it is dropped.
  async function issue(req, res, role, id, acct) {
    const cur = req.authSession, keep = { user_id: null, vendor_id: null, admin_id: null };
    const ph = v => (v ? normPhone(v) : null), em = v => (v ? String(v).toLowerCase() : null);
    const same = (p, e) => (acct.phone && ph(p) === ph(acct.phone)) || (acct.email && em(e) === em(acct.email));
    if (cur) {
      if (cur.u_id && same(cur.u_phone, cur.u_email) && !cur.impersonating) keep.user_id = cur.user_id;
      if (cur.v_id && same(cur.v_phone, cur.v_email)) keep.vendor_id = cur.vendor_id;
      if (cur.a_id && same(cur.a_phone, cur.a_email)) keep.admin_id = cur.admin_id;
    }
    keep[ROLES[role]] = id;
    const hours = keep.admin_id ? ADMIN_SESSION_HOURS : SESSION_HOURS, tok = rnd();
    await run(`INSERT INTO sessions(token,user_id,vendor_id,admin_id,ip,ua,expires_at) VALUES(?,?,?,?,?,?, now() + interval '${hours} hours')`,
      sha(tok), keep.user_id, keep.vendor_id, keep.admin_id, ipOf(req), txt(req.headers['user-agent'], 200));
    if (cur) await run('DELETE FROM sessions WHERE token=?', cur.token);
    res.cookie('sid', tok, cookie(req, hours));
  }

  // Support: an admin opens a customer's dashboard inside their own session (ends with logout of the 'user' role).
  async function impersonate(req, userId) {
    if (!req.can('orders.impersonate') || !req.authSession) throw new Error('not allowed');
    await run('UPDATE sessions SET user_id=?, impersonating=1 WHERE token=?', userId, req.authSession.token);
  }

  // role: 'user' | 'vendor' | 'admin' | 'all'. everywhere: also end the person's other sessions for those roles.
  async function logout(req, res, role = 'all', everywhere = false) {
    const s = req.authSession; if (!s) { res.clearCookie('sid', cookie(req)); return; }
    const cols = role === 'all' ? Object.values(LOGOUT) : LOGOUT[role] ? [LOGOUT[role]] : [];
    for (const c of cols) {
      if (everywhere && s[c] && !(c === 'user_id' && s.impersonating)) await run(`DELETE FROM sessions WHERE ${c}=? AND impersonating=0`, s[c]);
      await run(`UPDATE sessions SET ${c}=NULL${c === 'user_id' ? ', impersonating=0' : ''} WHERE token=?`, s.token);
    }
    await run('DELETE FROM sessions WHERE user_id IS NULL AND vendor_id IS NULL AND admin_id IS NULL AND token=?', s.token);
    if (!(await one('SELECT 1 x FROM sessions WHERE token=?', s.token))) res.clearCookie('sid', cookie(req));
  }

  // ---------- guards
  const needUser = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'يجب تسجيل الدخول' });
  const refuse = (req, res) => { if (req.isStaff && onDenied && (req.method === 'GET' || req.method === 'HEAD')) onDenied(req); res.status(req.isStaff ? 403 : 401).json({ error: msg.admin }); };
  // Staff routes: the permission needed for this method and path comes from the policy in modules/access/permissions.js.
  const mfa = createMfa({ db, secretbox: require('./secretbox') });
  const needAdmin = (req, res, next) => req.isStaff && allows(req.admin, req.method, req.originalUrl.split('?')[0]) ? mfa.gate(req, res, next) : refuse(req, res);
  const needStaff = (req, res, next) => req.can('design.queue') || req.can('design.manage') ? next() : refuse(req, res);
  const needStaffAny = (req, res, next) => req.isStaff ? next() : refuse(req, res);
  const needVendor = (req, res, next) => req.vendorId ? next() : res.status(401).json({ error: 'سجّل دخول الشريك' });
  // Browsers always send Origin on cross-site writes; refuse API writes whose Origin is not this site.
  const csrf = (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const o = req.headers.origin; if (!o) return next();
    try { if (new URL(o).host === (req.headers['x-forwarded-host'] || req.headers.host)) return next(); } catch { /* fall through */ }
    res.status(403).json({ error: 'طلب غير مسموح' });
  };

  const sending = new Set();   // identifiers a code is being issued for right now: parallel requests get one code
  function mount(app) {
    // ----- request a code (login: purpose host|vendor|admin; link: tag "link:<role>", signed in)
    // The identifier is a phone (code by WhatsApp) or an e-mail (code by e-mail). Same replies either way, so nothing leaks about who has an account.
    async function startCode(req, res, i, tag, gate) {
      if (sending.has(i.id)) return res.status(429).json({ error: 'انتظر قليلاً قبل طلب رمز جديد', resendIn: RESEND_SEC });
      sending.add(i.id);
      try { return await issueCode(req, res, i, tag, gate); } finally { sending.delete(i.id); }
    }
    async function issueCode(req, res, i, tag, gate) {
      try { secret(); } catch { return res.status(503).json({ error: 'تسجيل الدخول غير مهيأ على الخادم' }); }
      await ensureAdmins();
      await run("DELETE FROM otp_codes WHERE created_at < now() - interval '1 day'");
      const last = await one('SELECT EXTRACT(EPOCH FROM (now() - created_at))::int AS age FROM otp_codes WHERE phone=? ORDER BY id DESC LIMIT 1', i.id);
      if (last && last.age < RESEND_SEC) return res.status(429).json({ error: `انتظر ${RESEND_SEC - last.age} ثانية قبل طلب رمز جديد`, resendIn: RESEND_SEC - last.age });
      if ((await one("SELECT count(*) c FROM otp_codes WHERE phone=? AND created_at > now() - interval '1 hour'", i.id)).c >= PER_PHONE_HOUR) return res.status(429).json({ error: 'تجاوزت عدد المحاولات المسموح بها، حاول بعد ساعة' });
      const ip = ipOf(req);
      if (ip && (await one("SELECT count(*) c FROM otp_codes WHERE ip=? AND created_at > now() - interval '1 hour'", ip)).c >= PER_IP_HOUR) return res.status(429).json({ error: 'طلبات كثيرة من جهازك، حاول لاحقاً' });
      const channel = i.type === 'email' ? 'email' : 'whatsapp', code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      // Unknown admin identifiers get the same reply as real ones but nothing is sent.
      if (gate === 'silent') {
        await run("INSERT INTO otp_codes(phone,purpose,code_hash,ip,used,expires_at) VALUES(?,?,?,?,1, now())", i.id, tag, hashCode(i.id, code), ip);
        return res.json({ ok: true, resendIn: RESEND_SEC, channel });
      }
      await run('UPDATE otp_codes SET used=1 WHERE phone=? AND used=0', i.id);       // only the newest code works
      const id = await ins("INSERT INTO otp_codes(phone,purpose,code_hash,ip,expires_at) VALUES(?,?,?,?, now() + interval '" + TTL_MIN + " minutes')", i.id, tag, hashCode(i.id, code), ip);
      try { await sendCode(i, code, `otp-${id}-${crypto.randomUUID()}`); }
      catch (e) {
        if (e.message === 'no channel' && devMode()) { console.log(`[otp] ${i.id} -> ${code} (dev mode: no delivery channel configured for ${channel})`); return res.json({ ok: true, resendIn: RESEND_SEC, channel, devCode: code }); }
        await run('UPDATE otp_codes SET used=1 WHERE id=?', id);
        console.error('[otp] delivery failed:', e.message);
        return res.status(503).json({ error: 'تعذر إرسال رمز التحقق حالياً، حاول لاحقاً' });
      }
      res.json({ ok: true, resendIn: RESEND_SEC, channel });
    }
    // Checks the newest live code for (identifier, purpose tag); counts wrong tries. Returns the otp row, or null after replying with the error.
    async function checkCode(req, res, i, tag) {
      const code = latin(req.body.code).replace(/\D/g, '');
      if (!/^\d{6}$/.test(code)) { res.status(400).json({ error: 'اكتب الرمز المكوّن من 6 أرقام' }); return null; }
      try { secret(); } catch { res.status(503).json({ error: 'تسجيل الدخول غير مهيأ على الخادم' }); return null; }
      const row = await one('SELECT * FROM otp_codes WHERE phone=? AND used=0 AND expires_at > now() ORDER BY id DESC LIMIT 1', i.id);
      if (!row || row.purpose !== tag) { res.status(401).json({ error: 'الرمز منتهي أو غير صحيح، اطلب رمزاً جديداً' }); return null; }
      // a try is taken before the code is compared, in one statement: guesses sent in parallel cannot share it
      const claim = await one('UPDATE otp_codes SET attempts=attempts+1 WHERE id=? AND used=0 AND attempts<? RETURNING attempts', row.id, MAX_ATTEMPTS);
      if (!claim) { res.status(401).json({ error: 'الرمز منتهي أو غير صحيح، اطلب رمزاً جديداً' }); return null; }
      const a = Buffer.from(hashCode(i.id, code)), b = Buffer.from(row.code_hash);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        const att = claim.attempts;
        if (att >= MAX_ATTEMPTS) { await run('UPDATE otp_codes SET used=1 WHERE id=?', row.id); if (onSecurity) onSecurity(req, 'otp_locked', { purpose: tag, identifier: i.type }); }
        res.status(401).json({ error: att >= MAX_ATTEMPTS ? 'تجاوزت عدد المحاولات، اطلب رمزاً جديداً' : `الرمز غير صحيح (متبقي ${MAX_ATTEMPTS - att} محاولات)` }); return null;
      }
      await run('UPDATE otp_codes SET attempts=attempts-1 WHERE id=?', row.id);   // the right code does not use up a try
      return row;
    }
    const raw = req => req.body.identifier ?? req.body.phone;          // `phone` kept for older clients

    app.post('/api/otp/request', async (req, res) => {
      const purpose = String(req.body.purpose || 'host'), i = ident(raw(req));
      if (!ROLES[purpose]) return res.status(400).json({ error: 'طلب غير صحيح' });
      const S = await settings();
      if (purpose === 'vendor' && !S.vendorsEnabled) return res.status(404).json({ error: 'غير متاح' });
      if (!i) return res.status(400).json({ error: badIdent });
      if (purpose === 'host' && !S.registrationOpen && !(await findAcct('host', i))) return res.status(403).json({ error: 'التسجيل مغلق حالياً' });
      await ensureAdmins();
      return startCode(req, res, i, purpose, purpose === 'admin' && !(await findAcct('admin', i)) ? 'silent' : '');
    });

    // ----- verify the code and sign in. A new host/vendor identifier needs a few details first; the same code stays valid meanwhile.
    app.post('/api/otp/verify', async (req, res) => {
      const purpose = String(req.body.purpose || 'host'), i = ident(raw(req));
      if (!ROLES[purpose] || !i) return res.status(400).json({ error: i ? 'طلب غير صحيح' : badIdent });
      const row = await checkCode(req, res, i, purpose); if (!row) return;
      return signIn(req, res, purpose, i, () => run('UPDATE otp_codes SET used=1 WHERE id=?', row.id));
    });

    // The identifier `i` is now proven (one-time code or Google): sign into its account, registering a new host/vendor first.
    async function signIn(req, res, purpose, i, consume, suggestedName) {
      const acctOf = id => one(`SELECT id,phone,email FROM ${TABLE[purpose]} WHERE id=?`, id);
      const mine = { phone: i.type === 'phone' ? i.id : null, email: i.type === 'email' ? i.id : null };
      // nobody is registered without accepting the terms; existing accounts sign in as before
      const accepted = req.body.terms === true;
      const record = async id => {
        const v = await legal.version(db, 'terms') + (purpose === 'vendor' ? ` vendor-terms:${await legal.version(db, 'vendor-terms')}` : '');
        await run(`UPDATE ${TABLE[purpose]} SET terms_accepted_at=now(), terms_version=? WHERE id=?`, v, id);
      };

      if (purpose === 'admin') {
        const ad = await findAcct('admin', i);
        if (!ad) return res.status(401).json({ error: suggestedName === undefined ? 'الرمز منتهي أو غير صحيح، اطلب رمزاً جديداً' : 'هذا البريد غير مسجّل كمدير' });
        await consume(); await run('UPDATE admins SET last_login_at=now() WHERE id=?', ad.id);
        await issue(req, res, 'admin', ad.id, ad); return res.json({ ok: true });
      }
      if (purpose === 'host') {
        let u = await findAcct('host', i), isNew = false;
        if (!u) {
          const typed = txt(req.body.name, 80), name = typed || txt(suggestedName, 80);
          if (typed && !accepted) return res.status(400).json({ error: NEED_TERMS });
          if (!name || !accepted) return res.json({ needDetails: ['name'], suggestedName: name || undefined });
          if (!(await settings()).registrationOpen) return res.status(403).json({ error: 'التسجيل مغلق حالياً' });
          u = await acctOf(await createHost(name, mine.phone, req.body.ref, mine.email, req.body.marketing === true)); isNew = true;   // consent only when ticked
          await record(u.id);
        }
        await consume(); await issue(req, res, 'host', u.id, u); return res.json({ ok: true, isNew });
      }
      // vendor: sign in, or register a new pending partner
      let v = await findAcct('vendor', i), isNew = false;
      if (!v) {
        const d = req.body.vendor || {}, name = txt(d.name, 80), cat = await one('SELECT slug,label FROM vendor_categories WHERE slug=? AND is_active=1', String(d.category || ''));
        if (name && cat && !accepted) return res.status(400).json({ error: NEED_TERMS });
        if (!name || !cat) return res.json({ needDetails: ['name', 'category', 'city'] });
        v = await acctOf(await createVendor({ name, cat, phone: mine.phone, email: mine.email, city: txt(d.city, 60) })); isNew = true;
        await record(v.id);
      }
      await consume(); await issue(req, res, 'vendor', v.id, v); res.json({ ok: true, isNew });
    }

    // ----- Sign in with Google (shown only when GOOGLE_CLIENT_ID is set)
    const googleId = () => String(process.env.GOOGLE_CLIENT_ID || '').trim() || null;
    app.get('/api/auth/providers', (req, res) => res.json({ google: googleId() }));
    app.post('/api/auth/google', async (req, res) => {
      const purpose = String(req.body.purpose || 'host'), clientId = googleId();
      if (!clientId) return res.status(404).json({ error: 'غير متاح' });
      if (!ROLES[purpose]) return res.status(400).json({ error: 'طلب غير صحيح' });
      if (purpose === 'vendor' && !(await settings()).vendorsEnabled) return res.status(404).json({ error: 'غير متاح' });
      let g;
      try { g = await google.verify(req.body.credential, clientId, (devMode() && process.env.GOOGLE_CERTS_URL) || undefined); }
      catch (e) { console.error('[google]', e.message); return res.status(503).json({ error: 'تعذر الاتصال بـ Google، حاول لاحقاً' }); }
      if (!g) return res.status(401).json({ error: 'تعذر التحقق من حساب Google، أعد المحاولة' });
      if (!g.authoritative) return res.status(401).json({ error: 'استخدم حساب Gmail، أو سجّل الدخول برمز التحقق على بريدك' });
      await ensureAdmins();
      return signIn(req, res, purpose, { type: 'email', id: g.email }, async () => {}, g.name);
    });

    // ----- link the other identifier to the account you are signed in with (add an e-mail to a phone account, or the reverse)
    const mineOf = (req, role) => role === 'host' ? req.user && { table: 'users', id: req.user.id } : role === 'vendor' ? req.vendorId && { table: 'vendors', id: req.vendorId } : role === 'admin' ? req.admin && { table: 'admins', id: req.admin.id } : null;
    // staff viewing a customer's account must not add a way for themselves to sign in to it
    const viewingAs = (req, role) => role === 'host' && !!(req.authSession && req.authSession.impersonating);
    const notWhileViewing = res => res.status(403).json({ error: 'غير مسموح أثناء العرض كعميل' });
    app.post('/api/auth/link/request', async (req, res) => {
      if (viewingAs(req, String(req.body.role || 'host'))) return notWhileViewing(res);
      const role = String(req.body.role || 'host'), acc = mineOf(req, role), i = ident(raw(req));
      if (!acc) return res.status(401).json({ error: 'سجّل الدخول أولاً' });
      if (!i) return res.status(400).json({ error: badIdent });
      const cur = await one(`SELECT phone,email FROM ${acc.table} WHERE id=?`, acc.id);
      if (cur[i.type]) return res.status(400).json({ error: i.type === 'email' ? 'لحسابك بريد إلكتروني مرتبط بالفعل' : 'لحسابك رقم جوال مرتبط بالفعل' });
      if (await one(`SELECT 1 x FROM ${acc.table} WHERE ${i.type}=?`, i.id)) return res.status(409).json({ error: i.type === 'email' ? 'هذا البريد مرتبط بحساب آخر' : 'هذا الرقم مرتبط بحساب آخر' });
      return startCode(req, res, i, 'link:' + role, '');
    });
    app.post('/api/auth/link/verify', async (req, res) => {
      if (viewingAs(req, String(req.body.role || 'host'))) return notWhileViewing(res);
      const role = String(req.body.role || 'host'), acc = mineOf(req, role), i = ident(raw(req));
      if (!acc || !i) return res.status(acc ? 400 : 401).json({ error: acc ? badIdent : 'سجّل الدخول أولاً' });
      const row = await checkCode(req, res, i, 'link:' + role); if (!row) return;
      try { await run(`UPDATE ${acc.table} SET ${i.type}=? WHERE id=? AND ${i.type} IS NULL`, i.id, acc.id); }
      catch { return res.status(409).json({ error: 'مرتبط بحساب آخر' }); }
      await run('UPDATE otp_codes SET used=1 WHERE id=?', row.id);
      res.json({ ok: true, [i.type]: i.id });
    });

    // ----- who am I / sign out
    app.get('/api/auth/me', async (req, res) => res.json({
      user: req.user && { id: req.user.id, name: req.user.name, phone: req.user.phone, email: req.user.email },
      vendor: req.vendorId ? { id: req.vendorId, name: ((await one('SELECT name FROM vendors WHERE id=?', req.vendorId)) || {}).name } : null,
      admin: req.admin && { id: req.admin.id, name: req.admin.name, role: req.admin.role, roleName: req.admin.roleName, level: req.admin.level, permissions: [...req.admin.perms], phone: req.admin.phone, email: req.admin.email }, impersonating: !!(req.authSession && req.authSession.impersonating),
    }));
    app.post('/api/auth/logout', async (req, res) => {
      const role = String(req.body.role || 'all');
      if (role !== 'all' && !LOGOUT[role]) return res.status(400).json({ error: 'طلب غير صحيح' });
      await logout(req, res, role, !!req.body.everywhere); res.json({ ok: true });
    });
  }

  // effective permissions of an account row joined with its role (role, permissions, grants, denies)
  const permsOf = a => effective(a.role, a.permissions, a.grants, a.denies);
  return { mfa, load, csrf, issue, impersonate, logout, needUser, needAdmin, needStaff, needStaffAny, needVendor, ident, permsOf, ensureAdmins, mount };
};
