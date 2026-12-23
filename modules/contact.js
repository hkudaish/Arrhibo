'use strict';
// "Contact us" — public form for inquiries and suggestions; the admin reads and closes them. Admins are e-mailed when Resend is set up.
const txt = (v, n) => String(v ?? '').trim().slice(0, n);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const latin = v => String(v).replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6F0);
const PER_IP_HOUR = 5, PER_ALL_HOUR = 100;

module.exports = (app, { db, needAdmin }) => {
  const { q, one, ins, run } = db;
  const mail = require('./dispatch/providers/resend')();

  async function notify(m, id) {
    if (!(await mail.configured())) return;
    const admins = await q('SELECT email FROM admins WHERE is_active=1 AND role IN (\'admin\',\'supervisor\') AND email IS NOT NULL LIMIT 5');
    const title = m.kind === 'suggestion' ? 'مقترح جديد' : 'استفسار جديد';
    for (const [n, a] of admins.entries()) {
      await mail.send({ to: a.email, ref: `contact-${id}-${n}-${require('node:crypto').randomUUID()}`, subject: `${title} — ${m.name}`, text: `${m.name} (${m.contact})\n\n${m.message}`,
        html: `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:1.8"><p><b>${title}</b></p><p>${esc(m.name)} — <span dir="ltr">${esc(m.contact)}</span></p><p style="white-space:pre-wrap">${esc(m.message)}</p></div>` });
    }
  }

  app.post('/api/contact', async (req, res) => {
    const b = req.body || {};
    if (b.website) return res.json({ ok: true });                       // honeypot: bots fill every field
    const m = { kind: b.kind === 'suggestion' ? 'suggestion' : 'inquiry', name: txt(b.name, 80), contact: latin(txt(b.contact, 120)), message: txt(b.message, 2000) };
    if (m.name.length < 2) return res.status(400).json({ error: 'اكتب اسمك' });
    const email = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(m.contact), phone = /^\+?[\d\s-]{9,20}$/.test(m.contact);
    if (!email && !phone) return res.status(400).json({ error: 'اكتب رقم جوال أو بريداً إلكترونياً صحيحاً' });
    if (m.message.length < 5) return res.status(400).json({ error: 'اكتب رسالتك' });
    const ip = String(req.ip || '').slice(0, 64);
    const c = await one("SELECT count(*) FILTER (WHERE ip=?) mine, count(*) total FROM contact_messages WHERE created_at > now() - interval '1 hour'", ip);
    if (c.mine >= PER_IP_HOUR || c.total >= PER_ALL_HOUR) return res.status(429).json({ error: 'أرسلت عدة رسائل، حاول مرة أخرى بعد ساعة' });
    const id = await ins('INSERT INTO contact_messages(kind,name,contact,message,lang,user_id,ip) VALUES(?,?,?,?,?,?,?)', m.kind, m.name, m.contact, m.message, b.lang === 'en' ? 'en' : 'ar', req.user ? req.user.id : null, ip);
    try { await notify(m, id); } catch (e) { console.error('[contact] notify failed:', e.message); }
    res.json({ ok: true });
  });

  app.get('/api/admin/contact', needAdmin, async (req, res) => res.json(await q('SELECT id,kind,name,contact,message,lang,status,created_at FROM contact_messages ORDER BY (status=\'new\') DESC, id DESC LIMIT 300')));
  app.put('/api/admin/contact/:id', needAdmin, async (req, res) => { await run('UPDATE contact_messages SET status=? WHERE id=?', req.body.status === 'done' ? 'done' : 'new', parseInt(req.params.id, 10) || 0); res.json({ ok: true }); });
  app.delete('/api/admin/contact/:id', needAdmin, async (req, res) => { await run('DELETE FROM contact_messages WHERE id=?', parseInt(req.params.id, 10) || 0); res.json({ ok: true }); });
};
