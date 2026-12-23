'use strict';
// Second factor for staff: a time-based one-time code from an authenticator app (RFC 6238, SHA-1, 6 digits, 30 s), plus one-time recovery codes.
//   - enrolment: the server issues a secret (stored encrypted), the person adds it to their app and confirms with a first code;
//   - step-up: a session proves the factor and keeps it for a window (default 30 min); sensitive actions need a fresh proof;
//   - a code can be used once (the last accepted 30-second step is remembered); five wrong codes lock the account for ten minutes;
//   - enforcement is a switch the system administrator turns on once they are enrolled themselves, so nobody is locked out by accident.
// Sensitive actions are the writes that move money or change who may do what (see SENSITIVE).
const crypto = require('node:crypto');
const { needs } = require('./permissions');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', STEP = 30, WINDOW_STEPS = 1, MAX_FAILS = 5, LOCK_MIN = 10, DEFAULT_WINDOW_MIN = 30;
const SENSITIVE = ['settlements.manage', 'settlements.approve', 'refunds.manage', 'refunds.approve', 'invoices.manage', 'cases.finance', 'commissions.manage', 'payments.manage',
  'legal.manage', 'legal.review', 'einvoice.manage', 'users.manage', 'roles.manage', 'whatsapp.manage', 'mfa.manage', 'compliance.manage'];
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function b32encode(buf) { let bits = 0, v = 0, out = ''; for (const b of buf) { v = (v << 8) | b; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(v << (5 - bits)) & 31]; return out; }
function b32decode(s) { let bits = 0, v = 0; const out = []; for (const c of String(s).toUpperCase().replace(/=+$/, '')) { const i = B32.indexOf(c); if (i < 0) throw new Error('bad base32'); v = (v << 5) | i; bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }
function hotp(key, counter, digits = 6) {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(buf).digest(), o = h[h.length - 1] & 15;
  return String(((h[o] & 0x7f) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 10 ** digits).padStart(digits, '0');
}
const totp = (secret, ms = Date.now(), digits = 6) => hotp(b32decode(secret), Math.floor(ms / 1000 / STEP), digits);
// the step number the code belongs to (within the allowed drift), or null; steps at or below `lastStep` are refused (no replay)
function check(secret, code, lastStep = 0, ms = Date.now()) {
  code = String(code || '').replace(/\s/g, ''); if (!/^\d{6}$/.test(code)) return null;
  const key = b32decode(secret), now = Math.floor(ms / 1000 / STEP);
  for (let w = -WINDOW_STEPS; w <= WINDOW_STEPS; w++) { const step = now + w; if (step <= lastStep) continue; const want = hotp(key, step); if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(code))) return step; }
  return null;
}

function create({ db, secretbox }) {   // secretbox (encryption at rest) is injected: modules never reach outside themselves
  const { one, run } = db;
  let cache = { at: 0, cfg: null };
  async function config() {
    if (cache.cfg && Date.now() - cache.at < 15000) return cache.cfg;
    let cfg = { enforce: false, windowMin: DEFAULT_WINDOW_MIN };
    try { const r = await one("SELECT value FROM gateway_config WHERE key='mfa.config'"); if (r) cfg = { ...cfg, ...JSON.parse(r.value) }; } catch { /* default */ }
    cache = { at: Date.now(), cfg }; return cfg;
  }
  const forget = () => { cache = { at: 0, cfg: null }; };
  const err = (status, code, error) => Object.assign(new Error(error), { status, code, error });
  const row = id => one('SELECT * FROM admin_mfa WHERE admin_id=?', id);
  const open = r => secretbox.dec(r.secret);

  async function status(adminId, session) {
    const r = await row(adminId), cfg = await config();
    const until = session && session.mfa_at ? new Date(new Date(session.mfa_at).getTime() + cfg.windowMin * 60000) : null;
    return { enrolled: !!(r && r.enabled_at), pending: !!(r && !r.enabled_at), enforce: cfg.enforce, windowMin: cfg.windowMin, verifiedUntil: until && until > new Date() ? until : null, recoveryLeft: r && r.enabled_at ? (r.recovery || []).length : 0 };
  }
  async function enroll(adminId, label) {
    if (!secretbox.key()) throw err(503, 'NO_KEY', 'مفتاح التشفير غير مهيأ على الخادم');
    const r = await row(adminId); if (r && r.enabled_at) throw err(409, 'ALREADY', 'المصادقة الثنائية مفعّلة بالفعل');
    const secret = b32encode(crypto.randomBytes(20));
    await run('INSERT INTO admin_mfa(admin_id,secret) VALUES(?,?) ON CONFLICT(admin_id) DO UPDATE SET secret=EXCLUDED.secret, failed=0, locked_until=NULL, last_step=0', adminId, secretbox.enc(secret));
    const issuer = 'Arrhiboo';
    return { secret, uri: `otpauth://totp/${encodeURIComponent(issuer + ':' + (label || 'admin'))}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30` };
  }
  async function locked(r) { if (r.locked_until && new Date(r.locked_until) > new Date()) throw err(429, 'LOCKED', 'محاولات خاطئة كثيرة. حاول بعد دقائق'); }
  async function miss(r) {
    const failed = r.failed + 1;
    await run('UPDATE admin_mfa SET failed=?, locked_until=CASE WHEN ?>=? THEN now() + make_interval(mins => ?::int) END WHERE admin_id=?', failed, failed, MAX_FAILS, LOCK_MIN, r.admin_id);
    throw err(401, 'BAD_CODE', 'الرمز غير صحيح');
  }
  const mark = (token) => run('UPDATE sessions SET mfa_at=now() WHERE token=?', token);
  async function confirm(adminId, code, token) {
    const r = await row(adminId); if (!r || r.enabled_at) throw err(409, 'NOT_PENDING', 'ابدأ التفعيل أولاً');
    await locked(r); const step = check(open(r), code, 0); if (step == null) await miss(r);
    const codes = Array.from({ length: 8 }, () => crypto.randomBytes(5).toString('hex').replace(/^(.{5})(.{5})$/, '$1-$2'));
    await run('UPDATE admin_mfa SET enabled_at=now(), last_step=?, failed=0, locked_until=NULL, recovery=?::jsonb WHERE admin_id=?', step, JSON.stringify(codes.map(sha)), adminId);
    if (token) await mark(token); return { recoveryCodes: codes };
  }
  // prove the factor for this session: a current code, or one recovery code (used up)
  async function verify(adminId, { code, recovery }, token) {
    const r = await row(adminId); if (!r || !r.enabled_at) throw err(409, 'NOT_ENROLLED', 'لم تُفعَّل المصادقة الثنائية لحسابك');
    await locked(r);
    if (recovery) {
      const h = sha(String(recovery).trim().toLowerCase()), list = r.recovery || [];
      if (!list.includes(h)) await miss(r);
      await run('UPDATE admin_mfa SET recovery=?::jsonb, failed=0, locked_until=NULL WHERE admin_id=?', JSON.stringify(list.filter(x => x !== h)), adminId); await mark(token); return { ok: true, recoveryLeft: list.length - 1 };
    }
    const step = check(open(r), code, Number(r.last_step)); if (step == null) await miss(r);
    await run('UPDATE admin_mfa SET last_step=?, failed=0, locked_until=NULL WHERE admin_id=?', step, adminId); await mark(token); return { ok: true };
  }
  async function disable(adminId, session) {
    if ((await config()).enforce) throw err(409, 'ENFORCED', 'الإلزام مفعّل؛ اطلب من مدير النظام إعادة ضبط حسابك');
    const r = await row(adminId); if (r && r.enabled_at && !(await fresh(session))) throw err(403, 'MFA_REQUIRED', 'أدخل رمز المصادقة أولاً');
    await run('DELETE FROM admin_mfa WHERE admin_id=?', adminId); return { ok: true };
  }
  async function reset(adminId) { await run('DELETE FROM admin_mfa WHERE admin_id=?', adminId); await run('UPDATE sessions SET mfa_at=NULL WHERE admin_id=?', adminId); return { ok: true }; }
  async function fresh(session) { const cfg = await config(); return !!(session && session.mfa_at && Date.now() - new Date(session.mfa_at).getTime() < cfg.windowMin * 60000); }
  async function setEnforce(actor, session, enforce) {
    if (enforce) {
      const r = await row(actor.id); if (!r || !r.enabled_at) throw err(409, 'NOT_ENROLLED', 'فعّل المصادقة الثنائية لحسابك أولاً قبل الإلزام');
      if (!(await fresh(session))) throw err(403, 'MFA_REQUIRED', 'أدخل رمز المصادقة أولاً');
    }
    const cfg = { ...(await config()), enforce: !!enforce };
    await run('INSERT INTO gateway_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', 'mfa.config', JSON.stringify(cfg)); forget(); return cfg;
  }
  async function users() {
    return (await db.q(`SELECT a.id, a.name, a.phone, a.email, a.role, m.enabled_at, m.locked_until FROM admins a LEFT JOIN admin_mfa m ON m.admin_id=a.id WHERE a.is_active=1 ORDER BY a.id`)).map(u => ({ id: u.id, name: u.name, phone: u.phone, email: u.email, role: u.role, enrolled: !!u.enabled_at, since: u.enabled_at, locked: !!(u.locked_until && new Date(u.locked_until) > new Date()) }));
  }
  // Express middleware: sensitive writes need a fresh proof once enforcement is on
  async function gate(req, res, next) {
    try {
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
      const perms = needs(req.method, req.originalUrl.split('?')[0]); if (!perms || !perms.some(p => SENSITIVE.includes(p))) return next();
      const cfg = await config(); if (!cfg.enforce) return next();
      const r = await row(req.admin.id);
      if (!r || !r.enabled_at) return res.status(403).json({ error: 'فعّل المصادقة الثنائية لحسابك لإتمام هذا الإجراء', code: 'MFA_ENROLL' });
      if (!(await fresh(req.authSession))) return res.status(403).json({ error: 'أدخل رمز المصادقة لإتمام هذا الإجراء', code: 'MFA_REQUIRED' });
      next();
    } catch (e) { next(e); }
  }
  return { config, status, enroll, confirm, verify, disable, reset, setEnforce, users, gate, fresh, forget };
}
module.exports = create;
module.exports.totp = totp;
module.exports.check = check;
module.exports.b32encode = b32encode;
module.exports.b32decode = b32decode;
module.exports.SENSITIVE = SENSITIVE;
