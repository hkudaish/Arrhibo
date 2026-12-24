'use strict';
// This module runs against the REAL database. It never changes a customer's identity.
const http = require('node:http');
const roles = new Set(['customer', 'vendor', 'admin']);
module.exports = ({ db, auth }) => {
  const endpoint = process.env.ARRHIBO_DEMO_URL;
  const secret = process.env.ARRHIBO_DEMO_SECRET;
  let target;
  if (endpoint) {
    target = new URL(endpoint);
    if (target.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(target.hostname) || target.pathname !== '/' || target.username || target.password || target.search || target.hash || !secret || secret.length < 32) throw new Error('Demo requires a private loopback URL and a strong shared secret');
  }
  const allowed = req => req.admin?.role === 'admin' && !req.authSession?.impersonating;
  const state = req => req.authSession && allowed(req) ? db.one('SELECT role,bypass FROM demo_sessions WHERE token=? AND admin_id=?', req.authSession.token, req.admin.id) : null;
  const unavailable = (req,res) => {
    res.set('Cache-Control','no-store');
    if (!req.path.startsWith('/api/') && req.accepts('html')) return res.status(503).type('html').send('<!doctype html><html lang="ar" dir="rtl"><meta name="viewport" content="width=device-width,initial-scale=1"><title>بيئة المحاكاة غير متاحة</title><link rel="stylesheet" href="/demo-mode.css"><body><p>بيئة المحاكاة غير متاحة. استخدم الشريط للعودة إلى الإدارة الفعلية.</p><script src="/app.js"></script><script src="/demo-mode.js"></script></body></html>');
    return res.status(503).json({error:'بيئة المحاكاة غير متاحة؛ يمكنك العودة للإدارة الفعلية.'});
  };
  function forward(req, res, mode, internal) {
    return new Promise(resolve => {
      const headers = { ...req.headers };
      for (const key of Object.keys(headers)) if (key.startsWith('x-arrhibo-demo') || ['cookie','authorization','connection','transfer-encoding','host'].includes(key)) delete headers[key];
      Object.assign(headers, { host: target.host, 'x-forwarded-host': req.get('host'), 'x-forwarded-proto': req.protocol,
        'x-arrhibo-demo-secret': secret, 'x-arrhibo-demo-role': mode.role, 'x-arrhibo-demo-owner': String(req.admin.id), 'x-arrhibo-demo-bypass': mode.bypass ? '1' : '0' });
      const upstream = http.request(target, { path: internal || req.originalUrl, method: req.method, headers, timeout: 30000 }, response => {
        res.status(response.statusCode);
        for (const [key, value] of Object.entries(response.headers)) if (!['set-cookie','connection','transfer-encoding'].includes(key) && value !== undefined) res.setHeader(key, value);
        res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Arrhibo-Demo', '1');
        response.pipe(res); response.on('end', resolve);
      });
      upstream.on('timeout', () => upstream.destroy(new Error('Demo timeout')));
      upstream.on('error', () => { if (!res.headersSent) unavailable(req,res); else res.end(); resolve(); });
      if (req.rawBody) upstream.end(req.rawBody); else if (['GET','HEAD'].includes(req.method)) upstream.end(); else req.pipe(upstream);
    });
  }
  return async (req, res, next) => {
    if (req.path.startsWith('/internal/')) return res.sendStatus(404);
    const control = req.path.startsWith('/api/demo/');
    if (control) {
      res.set('Cache-Control', 'no-store');
      if (!allowed(req)) return res.status(req.isStaff ? 403 : 401).json({ error: 'وضع المحاكاة متاح لمدير النظام فقط' });
      const current = await state(req);
      if (req.method === 'GET' && req.path === '/api/demo/status') return res.json({ available: !!target, active: !!current, role: current?.role || 'admin', bypass: !!current?.bypass, sharedSandbox: true });
      if (req.method !== 'POST') return res.sendStatus(405);
      if (req.path === '/api/demo/mfa') return res.json(await auth.mfa.verify(req.admin.id, req.body, req.authSession.token));
      // Use the same administrative MFA gate, including a system-admin check above.
      if (req.path === '/api/demo/exit') { await db.run('DELETE FROM demo_sessions WHERE token=?', req.authSession.token); return res.json({ ok: true, redirect: '/admin' }); }
      if ((await auth.mfa.config()).enforce && !(await auth.mfa.fresh(req.authSession))) return res.status(403).json({ code: 'MFA_REQUIRED', error: 'أدخل رمز المصادقة لإتمام هذا الإجراء' });
      if (!target) return res.status(503).json({ error: 'لم تُجهّز قاعدة بيانات المحاكاة المستقلة بعد' });
      if (req.path === '/api/demo/reset') {
        if (req.body.confirm !== 'DELETE_DEMO_ONLY') return res.status(400).json({ error: 'يلزم تأكيد حذف البيانات التجريبية المشتركة' });
        return forward(req, res, current || { role: 'admin', bypass: false }, '/internal/demo-reset');
      }
      if (req.path !== '/api/demo/switch') return res.sendStatus(404);
      if (!roles.has(req.body.role) || (req.body.bypass !== undefined && typeof req.body.bypass !== 'boolean')) return res.status(400).json({ error: 'الدور أو خيار الدفع غير صالح' });
      await db.run('INSERT INTO demo_sessions(token,admin_id,role,bypass) VALUES(?,?,?,?) ON CONFLICT(token) DO UPDATE SET role=EXCLUDED.role,bypass=EXCLUDED.bypass', req.authSession.token, req.admin.id, req.body.role, req.body.bypass ?? current?.bypass ?? false);
      return res.json({ ok: true, redirect: { customer: '/', vendor: '/vendor', admin: '/admin' }[req.body.role] });
    }
    const current = await state(req);
    if (req.headers['x-arrhibo-mode'] !== undefined && req.headers['x-arrhibo-mode'] !== (current ? '1' : '0')) return res.status(409).json({ error: 'تغير وضع الجلسة. أعد تحميل الصفحة قبل المتابعة.' });
    if (!current) return next();
    if (!target) return unavailable(req,res);
    // Never fall back to production when the sandbox is down.
    return forward(req, res, current);
  };
};
