'use strict';
// Registered customers (served or not) and promotional e-mail to them.
// Sent only to customers who agreed (a box at registration or in their account), never after they opted out.
// Every promotional message carries the customer's own unsubscribe link.
const crypto = require('node:crypto');

const AUDIENCES = ['all', 'served', 'in_progress', 'none', 'selected'];
const MAX_ATTEMPTS = 6;
const txt = (v, n) => String(v ?? '').trim().slice(0, n);
const int = v => parseInt(v, 10) || 0;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// "served": a paid order, a completed booking or a completed case. "in progress": a request still open. Otherwise "none".
const MINE = (t, col) => `(${t}.user_id=u.id OR (${t}.user_id IS NULL AND u.phone IS NOT NULL AND ${t}.${col}=u.phone))`;
const LIST = `SELECT u.id, u.name, u.phone, u.email, u.created_at, u.marketing_opt_in_at, u.marketing_opt_out_at, u.marketing_opt_out_by,
    (SELECT count(*) FROM orders o WHERE o.user_id=u.id AND o.status<>'cancelled')::int AS orders,
    (SELECT COALESCE(sum(o.amount),0) FROM orders o WHERE o.user_id=u.id AND o.status='paid')::float AS spent,
    (SELECT count(*) FROM bookings b WHERE ${MINE('b', 'customer_phone')} AND b.status<>'cancelled')::int AS bookings,
    (SELECT count(*) FROM events e WHERE e.user_id=u.id)::int AS events,
    (EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='paid')
      OR EXISTS (SELECT 1 FROM bookings b WHERE ${MINE('b', 'customer_phone')} AND b.status='completed')
      OR EXISTS (SELECT 1 FROM cases c WHERE ${MINE('c', 'customer_phone')} AND c.status='completed')) AS served,
    (EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status IN ('pending','review'))
      OR EXISTS (SELECT 1 FROM bookings b WHERE ${MINE('b', 'customer_phone')} AND b.status IN ('requested','confirmed'))
      OR EXISTS (SELECT 1 FROM cases c WHERE ${MINE('c', 'customer_phone')} AND c.status='open')) AS open
  FROM users u`;

module.exports = function mount(app, { db, core, needAdmin, needUser, mail, audit, baseUrl, env = process.env }) {
  const { q, one, run, ins } = db;
  const secret = env.APP_SECRET || crypto.randomBytes(32).toString('hex');   // never a guessable key
  const sig = id => crypto.createHmac('sha256', secret).update('unsubscribe:' + id).digest('base64url').slice(0, 24);
  const token = id => `${id}.${sig(id)}`;
  const userOf = t => { const [id, s] = String(t || '').split('.'); const a = Buffer.from(s || ''), b = Buffer.from(sig(int(id))); return int(id) && a.length === b.length && crypto.timingSafeEqual(a, b) ? int(id) : 0; };

  const all = async () => (await q(`${LIST} ORDER BY u.id DESC LIMIT 5000`)).map(u => ({ id: u.id, name: u.name, phone: u.phone, email: u.email, created_at: u.created_at, orders: u.orders, spent: u.spent, bookings: u.bookings, events: u.events,
    status: u.served ? 'served' : u.open ? 'in_progress' : 'none', consented: !!u.marketing_opt_in_at, optedOut: !!u.marketing_opt_out_at, optedOutBy: u.marketing_opt_out_by }));

  // ---------- the message itself
  function compose({ subject, body }, user, base) {
    const link = `${base}/unsubscribe/${token(user.id)}`, name = user.name || 'عميلنا الكريم';
    const fill = s => s.replace(/\{name\}|\{الاسم\}/g, () => name);
    const text = fill(body);
    return {
      subject: fill(subject).replace(/[\r\n]+/g, ' '),
      text: `${text}\n\n—\nتصلك هذه الرسالة لأنك مسجّل في arrhiboo. لإيقاف الرسائل الترويجية: ${link}`,
      html: `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:1.9;color:#1A1B2E;max-width:600px;margin:auto">
<div style="white-space:pre-wrap">${esc(text).replace(/https?:\/\/[^\s<]+/g, u => `<a href="${u}">${u}</a>`)}</div>
<hr style="border:0;border-top:1px solid #ddd;margin:24px 0"><p style="font-size:12px;color:#777">تصلك هذه الرسالة لأنك مسجّل في arrhiboo. <a href="${link}">إيقاف الرسائل الترويجية</a></p></div>`,
      headers: { 'List-Unsubscribe': `<${link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    };
  }

  // ---------- sending: one background job per recipient, at most one a second
  core.jobs.defineQueue('marketing', { concurrency: 1, ratePerMinute: 60 });
  core.jobs.handle('marketing.send', async job => {
    const r = await one(`SELECT r.id, r.email, r.status, r.user_id, c.subject, c.body, c.base_url, u.name, u.email AS current_email, u.marketing_opt_in_at, u.marketing_opt_out_at
      FROM marketing_recipients r JOIN marketing_campaigns c ON c.id=r.campaign_id LEFT JOIN users u ON u.id=r.user_id WHERE r.id=?`, int(job.payload.recipientId));
    if (!r || r.status !== 'queued') return { skipped: true };
    const done = (status, error) => run('UPDATE marketing_recipients SET status=?, error=?, sent_at=CASE WHEN ?=\'sent\' THEN now() END WHERE id=?', status, error || null, status, r.id);
    // checked at send time: someone may have unsubscribed while the message was waiting
    if (!r.user_id || !r.marketing_opt_in_at || r.marketing_opt_out_at || !r.current_email) { await done('skipped', 'ألغى الاشتراك أو حُذف'); return { skipped: true }; }
    try {
      await mail.send({ to: r.current_email, ref: `marketing-${r.id}-${job.id}`, ...compose(r, { id: r.user_id, name: r.name }, r.base_url) });
    } catch (e) {
      if (e.transient && job.attempts < job.max_attempts) throw e;      // rate or daily limit, provider down: try later
      await done('failed', txt(e.message, 300)); return { failed: true };   // never resent when the outcome is unknown
    }
    await done('sent'); return { sent: true };
  });

  // ---------- admin
  app.get('/api/admin/customers', needAdmin, async (req, res) => res.json({ customers: await all(), canMessage: req.can('customers.message') }));

  app.post('/api/admin/customers/:id/opt-out', needAdmin, async (req, res) => {
    const id = int(req.params.id), u = await one('SELECT marketing_opt_out_by FROM users WHERE id=?', id); if (!u) return res.sendStatus(404);
    if (req.body.optOut) await run("UPDATE users SET marketing_opt_out_at=COALESCE(marketing_opt_out_at, now()), marketing_opt_out_by=COALESCE(marketing_opt_out_by,'admin') WHERE id=?", id);
    // what a customer switched off themselves stays off
    else if (u.marketing_opt_out_by === 'customer') return res.status(409).json({ error: 'ألغى العميل اشتراكه بنفسه، ولا يمكن إعادته من اللوحة' });
    else await run('UPDATE users SET marketing_opt_out_at=NULL, marketing_opt_out_by=NULL WHERE id=?', id);
    res.json({ ok: true });
  });

  app.get('/api/admin/customers/campaigns', needAdmin, async (req, res) => res.json({
    emailReady: await mail.configured(),
    campaigns: await q(`SELECT c.id, c.subject, c.audience, c.created_at, count(r.id)::int AS total,
        count(*) FILTER (WHERE r.status='sent')::int AS sent, count(*) FILTER (WHERE r.status='queued')::int AS queued,
        count(*) FILTER (WHERE r.status='failed')::int AS failed, count(*) FILTER (WHERE r.status='skipped')::int AS skipped,
        max(r.error) FILTER (WHERE r.status='failed') AS error
      FROM marketing_campaigns c LEFT JOIN marketing_recipients r ON r.campaign_id=c.id GROUP BY c.id ORDER BY c.id DESC LIMIT 50`),
  }));

  const message = (req, res) => {
    const m = { subject: txt((req.body || {}).subject, 150), body: txt((req.body || {}).body, 5000) };
    if (m.subject.length < 3 || m.body.length < 10) { res.status(400).json({ error: 'اكتب عنوان الرسالة ونصها' }); return null; }
    return m;
  };
  const ready = async res => (await mail.configured()) || (res.status(409).json({ error: 'البريد غير مهيأ على الخادم (RESEND_API_KEY وEMAIL_FROM)' }), false);

  // a copy to the signed-in staff member only, to see how it looks
  app.post('/api/admin/customers/campaigns/test', needAdmin, async (req, res) => {
    const m = message(req, res); if (!m || !(await ready(res))) return;
    if (!req.admin.email) return res.status(400).json({ error: 'لا يوجد بريد في حسابك لإرسال النسخة التجريبية إليه' });
    const msg = compose(m, { id: 0, name: req.admin.name }, baseUrl(req));
    try { await mail.send({ to: req.admin.email, ref: `marketing-test-${crypto.randomUUID()}`, ...msg, subject: '[تجربة] ' + msg.subject }); }
    catch (e) { return res.status(502).json({ error: 'تعذر الإرسال: ' + txt(e.message, 200) }); }
    res.json({ ok: true, to: req.admin.email });
  });

  app.post('/api/admin/customers/campaigns', needAdmin, async (req, res) => {
    const m = message(req, res); if (!m || !(await ready(res))) return;
    const audience = AUDIENCES.includes(req.body.audience) ? req.body.audience : null; if (!audience) return res.status(400).json({ error: 'اختر من تصلهم الرسالة' });
    const ids = new Set((Array.isArray(req.body.ids) ? req.body.ids : []).map(int));
    const to = (await all()).filter(u => u.email && u.consented && !u.optedOut && (audience === 'all' || (audience === 'selected' ? ids.has(u.id) : u.status === audience)));
    if (!to.length) return res.status(400).json({ error: 'لا يوجد عملاء لديهم بريد ووافقوا على الرسائل ضمن هذا الاختيار' });
    if (await one("SELECT 1 x FROM marketing_campaigns WHERE subject=? AND body=? AND created_at > now() - interval '10 minutes'", m.subject, m.body))
      return res.status(409).json({ error: 'أُرسلت هذه الرسالة نفسها قبل قليل' });
    const campaign = await ins('INSERT INTO marketing_campaigns(subject,body,audience,base_url,created_by) VALUES(?,?,?,?,?)', m.subject, m.body, audience, baseUrl(req), req.admin.id);
    for (const u of to) {
      const rid = await ins('INSERT INTO marketing_recipients(campaign_id,user_id,email) VALUES(?,?,?)', campaign, u.id, u.email);
      await core.jobs.enqueue(db, { queue: 'marketing', type: 'marketing.send', payload: { recipientId: rid }, idempotencyKey: `mkt:${campaign}:${rid}`, maxAttempts: MAX_ATTEMPTS, correlationId: `campaign:${campaign}` });
    }
    if (audit) await audit.record(req, 'marketing.send', 'campaign', campaign, { subject: m.subject, audience, recipients: to.length });
    res.json({ id: campaign, recipients: to.length });
  });

  // ---------- the customer's own choice, from their account
  const choice = async id => !!(await one('SELECT 1 x FROM users WHERE id=? AND marketing_opt_in_at IS NOT NULL AND marketing_opt_out_at IS NULL', id));
  app.get('/api/me/marketing', needUser, async (req, res) => res.json({ subscribed: await choice(req.user.id) }));
  app.post('/api/me/marketing', needUser, async (req, res) => {
    // staff viewing a customer's account cannot agree on their behalf
    if (req.authSession && req.authSession.impersonating) return res.status(403).json({ error: 'غير مسموح أثناء العرض كعميل' });
    if (req.body.subscribed === true) await run('UPDATE users SET marketing_opt_in_at=now(), marketing_opt_out_at=NULL, marketing_opt_out_by=NULL WHERE id=?', req.user.id);
    else await run("UPDATE users SET marketing_opt_out_at=COALESCE(marketing_opt_out_at, now()), marketing_opt_out_by='customer' WHERE id=?", req.user.id);
    res.json({ subscribed: await choice(req.user.id) });
  });

  // ---------- the customer's own link: opening it only asks; the button (or the mail app's one-click) unsubscribes
  const page = (title, html) => `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} | arrhiboo</title><link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/app.css"></head><body><main><section class="sec narrow"><div class="panel" style="text-align:center"><h2>${title}</h2>${html}<p><a href="/">الصفحة الرئيسية</a></p></div></section></main></body></html>`;
  const bad = res => res.status(404).send(page('رابط غير صالح', '<p>تعذر التعرف على هذا الرابط.</p>'));
  app.get('/unsubscribe/:token', (req, res) => userOf(req.params.token)
    ? res.send(page('إيقاف الرسائل الترويجية', '<p>لن تصلك عروضنا بعد التأكيد. رسائل طلباتك ورموز الدخول لا تتأثر.</p><form method="post"><button class="btn dark">تأكيد الإيقاف</button></form>')) : bad(res));
  app.post('/unsubscribe/:token', async (req, res) => {
    const id = userOf(req.params.token); if (!id) return bad(res);
    await run("UPDATE users SET marketing_opt_out_at=COALESCE(marketing_opt_out_at, now()), marketing_opt_out_by='customer' WHERE id=?", id);
    res.send(page('تم إيقاف الرسائل الترويجية', '<p>لن تصلك رسائل ترويجية بعد الآن.</p>'));
  });
};
