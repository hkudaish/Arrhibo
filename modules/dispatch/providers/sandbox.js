'use strict';
// A fake provider for development and tests (DISPATCH_SANDBOX=1, never in production). Nothing leaves the machine.
// Behaviour by the last digits of the address, or by a script a test installs:
//   ...99 permanent failure   ...98 always transient failure   ...97 transient once, then success   ...96 timeout (unknown outcome)
const crypto = require('node:crypto');
const { ProviderError } = require('./errors');

module.exports = function sandbox(channel) {
  const seen = new Map(), scripts = new Map(), sent = [];
  return {
    name: 'sandbox', channel, sent, sandbox: true,
    configured: async () => true,
    script: (address, outcomes) => scripts.set(address, [...outcomes]),            // e.g. ['transient', 'ok'] or ['permanent']
    async send(m) {
      const s = scripts.get(m.to), step = s && s.length ? s.shift() : null, n = (seen.get(m.to) || 0) + 1; seen.set(m.to, n);
      const tail = m.to.slice(-2);
      const mode = step || (/bounce@/.test(m.to) || tail === '99' ? 'permanent' : tail === '98' ? 'transient' : tail === '97' && n === 1 ? 'transient' : tail === '96' ? 'timeout' : 'ok');
      if (mode === 'permanent') throw new ProviderError('Invalid recipient (sandbox)', { code: 'INVALID_RECIPIENT' });
      if (mode === 'transient') throw new ProviderError('Provider busy (sandbox)', { transient: true, code: 'BUSY' });
      if (mode === 'timeout') throw new ProviderError('No answer (sandbox)', { unknown: true, code: 'TIMEOUT' });
      const id = 'sbx_' + crypto.randomBytes(8).toString('hex'); sent.push({ id, channel, to: m.to, text: m.text, link: m.link }); return { messageId: id };
    },
  };
};
