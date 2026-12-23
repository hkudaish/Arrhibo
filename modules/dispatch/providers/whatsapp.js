'use strict';
// WhatsApp (Meta Cloud API) through the existing connector (`wa`, injected). Webhooks arrive at /webhooks/whatsapp (signature-checked there).
const { ProviderError } = require('./errors');

// Meta error codes worth retrying; every other coded error is treated as permanent.
const TRANSIENT = new Set(['4', '2', '1', '130429', '131016', '131048', '131056', '80007']);

module.exports = function whatsappProvider(wa) {
  return {
    name: 'whatsapp', channel: 'whatsapp',
    async configured() { await wa.load(); return wa.ready(); },
    async send(m) {
      let id;
      try { id = await wa.sendInvite(m.to, m.guestName, m.eventTitle, m.eventDate, m.token); }
      catch (e) {
        const body = e && e.body && e.body.error, code = body && body.code != null ? String(body.code) : null, msg = String((e && e.message) || e);
        if ((e && e.name === 'TimeoutError') || /aborted|timeout/i.test(msg)) throw new ProviderError('No answer from WhatsApp (outcome unknown)', { unknown: true, code: 'TIMEOUT' });
        if (code) throw new ProviderError(`WhatsApp ${code}: ${String(body.message || body.error_user_msg || '').slice(0, 160)}`, { transient: TRANSIENT.has(code), code });
        const st = /gateway (\d+)/.exec(msg), n = st ? Number(st[1]) : 0;
        if (n === 429 || n >= 500) throw new ProviderError(msg.slice(0, 200), { transient: true, code: String(n) });
        if (/fetch failed|ECONN|ENOTFOUND/i.test(msg)) throw new ProviderError('Could not reach WhatsApp', { transient: true, code: 'NETWORK' });
        throw new ProviderError(msg.slice(0, 200), { code: 'REJECTED' });
      }
      return { messageId: id };
    },
  };
};
