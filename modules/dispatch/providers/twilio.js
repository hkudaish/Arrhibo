'use strict';
// SMS through Twilio's Programmable Messaging REST API.
// Env: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and either TWILIO_MESSAGING_SERVICE_SID or TWILIO_FROM.
// Status callbacks: POST {BASE_URL}/webhooks/dispatch/twilio, signed with X-Twilio-Signature (HMAC-SHA1 over URL + sorted form params).
const crypto = require('node:crypto');
const { ProviderError, fromStatus, call } = require('./errors');

// Twilio error codes meaning "this recipient or content will never work".
const PERMANENT = new Set(['21211', '21214', '21408', '21610', '21612', '21614', '30003', '30004', '30005', '30006', '30007', '30008']);
const STATUS = { sent: 'sent', delivered: 'delivered', undelivered: 'failed', failed: 'failed' };

module.exports = function twilioSms(env = process.env) {
  const sid = () => env.TWILIO_ACCOUNT_SID, token = () => env.TWILIO_AUTH_TOKEN;
  return {
    name: 'twilio', channel: 'sms',
    configured: async () => !!(sid() && token() && (env.TWILIO_MESSAGING_SERVICE_SID || env.TWILIO_FROM)),
    async send(m, { baseUrl }) {
      const form = new URLSearchParams({ To: m.to.startsWith('+') ? m.to : '+' + m.to.replace(/^00/, ''), Body: m.text, StatusCallback: `${baseUrl}/webhooks/dispatch/twilio` });
      if (env.TWILIO_MESSAGING_SERVICE_SID) form.set('MessagingServiceSid', env.TWILIO_MESSAGING_SERVICE_SID); else form.set('From', env.TWILIO_FROM);
      const r = await call(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid())}/Messages.json`, { headers: { Authorization: 'Basic ' + Buffer.from(`${sid()}:${token()}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: form.toString() });
      const j = r.json || {};
      if (!r.ok) { const code = j.code != null ? String(j.code) : String(r.status), e = fromStatus(r.status, j.message || r.text, code); if (PERMANENT.has(code)) e.transient = false; throw e; }
      if (!j.sid) throw new ProviderError('Twilio returned no message id', { unknown: true, code: 'NO_ID' });
      return { messageId: j.sid };
    },
    webhook: {
      // Twilio signs the exact URL it called plus the POST parameters.
      verify(req, { url }) {
        const t = token(), got = req.get('x-twilio-signature'); if (!t || !got) return false;
        const data = Object.keys(req.body || {}).sort().reduce((s, k) => s + k + req.body[k], url);
        const want = Buffer.from(crypto.createHmac('sha1', t).update(data).digest('base64')), have = Buffer.from(got);
        return want.length === have.length && crypto.timingSafeEqual(want, have);
      },
      parse(req) {
        const b = req.body || {}, raw = String(b.MessageStatus || b.SmsStatus || '').toLowerCase(), status = STATUS[raw]; if (!b.MessageSid || !status) return [];
        return [{ dedupeKey: `${b.MessageSid}:${raw}`, messageId: b.MessageSid, status, error: status === 'failed' ? (`${b.ErrorCode || ''} ${b.ErrorMessage || ''}`.trim() || 'failed') : null }];
      },
    },
  };
};
