'use strict';
// E-mail through Resend (https://resend.com). Env: RESEND_API_KEY, EMAIL_FROM (a verified sender), RESEND_WEBHOOK_SECRET (whsec_...).
// Webhooks (Svix-signed): POST {BASE_URL}/webhooks/dispatch/resend.
const crypto = require('node:crypto');
const { ProviderError, fromStatus, call } = require('./errors');

const TYPES = { 'email.sent': 'sent', 'email.delivered': 'delivered', 'email.opened': 'read', 'email.bounced': 'failed', 'email.failed': 'failed' };

module.exports = function resendEmail(env = process.env) {
  return {
    name: 'resend', channel: 'email',
    configured: async () => !!(env.RESEND_API_KEY && env.EMAIL_FROM),
    async send(m) {
      const r = await call('https://api.resend.com/emails', { headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': `delivery-${m.ref}` }, body: JSON.stringify({ from: env.EMAIL_FROM, to: [m.to], subject: m.subject, html: m.html, text: m.text, ...(m.headers ? { headers: m.headers } : {}) }) });
      const j = r.json || {};
      if (!r.ok) throw fromStatus(r.status, j.message || r.text, j.name);
      if (!j.id) throw new ProviderError('Resend returned no message id', { unknown: true, code: 'NO_ID' });
      return { messageId: j.id };
    },
    webhook: {
      verify(req) {
        const secret = env.RESEND_WEBHOOK_SECRET; if (!secret || !req.rawBody) return false;
        const id = req.get('svix-id'), ts = req.get('svix-timestamp'), sigs = String(req.get('svix-signature') || ''); if (!id || !ts || !sigs) return false;
        if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;                       // replay window
        const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64'), want = crypto.createHmac('sha256', key).update(`${id}.${ts}.`).update(req.rawBody).digest('base64');
        return sigs.split(' ').some(s => { const a = Buffer.from(s.split(',')[1] || ''), b = Buffer.from(want); return a.length === b.length && crypto.timingSafeEqual(a, b); });
      },
      parse(req) {
        const b = req.body || {}, status = TYPES[b.type], id = b.data && b.data.email_id; if (!status || !id) return [];
        return [{ dedupeKey: req.get('svix-id') || `${id}:${b.type}`, messageId: id, status, error: status === 'failed' ? String((b.data.bounce && b.data.bounce.message) || b.type).slice(0, 200) : null }];
      },
    },
  };
};
