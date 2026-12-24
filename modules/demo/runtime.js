'use strict';
// Loaded ONLY by scripts/demo-instance.js, in a separate process and database.
const crypto = require('node:crypto');
const equal = (a, b) => { const x = Buffer.from(a || ''), y = Buffer.from(b || ''); return x.length === y.length && crypto.timingSafeEqual(x, y); };
module.exports = ({ db, auth }) => {
  let active = 0, resetting = false;
  const ready = new Map();
  async function persona(owner, app) {
    if (!ready.has(owner)) ready.set(owner, (async () => {
      const email = `demo-${owner}@example.invalid`, phone = '96659' + String(owner).padStart(7, '0');
      await db.run('INSERT INTO users(name,phone,email,ref_code) VALUES(?,?,?,?) ON CONFLICT(phone) DO NOTHING', 'عميل تجريبي ' + owner, phone, email, 'DEMO' + owner);
      await db.run("INSERT INTO admins(name,phone,email,role) VALUES(?,?,?,'admin') ON CONFLICT(phone) DO NOTHING", 'مدير تجريبي ' + owner, phone, email);
      let vendor = await db.one('SELECT id FROM vendors WHERE email=?', email);
      if (!vendor) { const id = await db.ins("INSERT INTO vendors(name,phone,email,category,category_label,city,status,is_active) VALUES(?,?,?,'e-invitations','دعوات إلكترونية','الرياض','approved',1)", 'مورد تجريبي ' + owner, phone, email); vendor = { id }; }
      await app.locals.offers.syncAll(true);
      return { customer: (await db.one('SELECT id FROM users WHERE phone=?', phone)).id, admin: (await db.one('SELECT id FROM admins WHERE phone=?', phone)).id, vendor: vendor.id };
    })().catch(e => { ready.delete(owner); throw e; }));
    return ready.get(owner);
  }
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store'); res.set('X-Arrhibo-Demo', '1'); res.set('X-Robots-Tag', 'noindex, nofollow');
    if (!equal(req.headers['x-arrhibo-demo-secret'], process.env.ARRHIBO_DEMO_SECRET)) return res.sendStatus(401);
    if (resetting) return res.status(503).json({ error: 'جارٍ تنظيف بيئة المحاكاة' });
    const role = req.headers['x-arrhibo-demo-role'], owner = Number(req.headers['x-arrhibo-demo-owner']);
    if (!['customer','vendor','admin'].includes(role) || !Number.isSafeInteger(owner) || owner <= 0 || owner > 9999999) return res.sendStatus(403);
    if (req.path === '/internal/demo-health' && req.method === 'GET') return res.json({ ok: true, demo: true });
    if (req.path === '/internal/demo-reset') {
      if (req.method !== 'POST' || req.body.confirm !== 'DELETE_DEMO_ONLY') return res.sendStatus(400);
      if (active) return res.status(409).json({ error: 'توجد عمليات تجريبية قيد التنفيذ؛ حاول بعد انتهائها.' });
      resetting = true;
      try {
        // The runner has already checked the DB marker. No database URLs or identifiers come from the browser.
        res.once('finish', () => setTimeout(() => req.app.locals.demoRestart(), 50));
        res.json({ ok: true, demo: true, restart: true });
      } catch (e) { resetting = false; throw e; }
      return;
    }
    if (/^\/(api\/(otp|auth\/(google|link|logout))|webhooks|payments?\/)/.test(req.path)) return res.status(403).json({ error: 'استخدم شريط المحاكاة لتبديل الدور أو العودة للإدارة؛ الاتصالات الخارجية معطلة.' });
    active++; let done = false; const finish = () => { if (!done) { done = true; active--; } }; res.once('finish', finish); res.once('close', finish);
    const ids = await persona(owner, req.app), token = crypto.createHmac('sha256', process.env.ARRHIBO_DEMO_SECRET).update(`${owner}:${role}`).digest('hex');
    const digest = crypto.createHash('sha256').update(token).digest('hex');
    await db.run(`INSERT INTO sessions(token,user_id,vendor_id,admin_id,expires_at) VALUES(?,?,?,?,now()+interval '12 hours') ON CONFLICT(token) DO UPDATE SET expires_at=EXCLUDED.expires_at`, digest, role === 'customer' ? ids.customer : null, role === 'vendor' ? ids.vendor : null, role === 'admin' ? ids.admin : null);
    req.cookies.sid = token; await auth.load(req, res);
    req.demo = { role, owner, bypass: req.headers['x-arrhibo-demo-bypass'] === '1' };
    next();
  };
};
