'use strict';
// Moyasar Invoices API (hosted payment page). Amounts are in halalas. Docs: https://docs.moyasar.com
// NOTE: written from the public API contract; verify against the Moyasar sandbox before going live.
const http = require('./http');
const BASE = 'https://api.moyasar.com/v1';
const auth = c => ({ Authorization: 'Basic ' + Buffer.from(c.secret_key + ':').toString('base64') });
module.exports = {
  async create(cfg, order, { returnUrl, callbackUrl }) {
    const inv = await http(`${BASE}/invoices`, { method: 'POST', headers: auth(cfg), body: {
      amount: Math.round(order.amount * 100), currency: 'SAR', description: `طلب رقم ${order.id}`,
      success_url: returnUrl, back_url: returnUrl, callback_url: callbackUrl, metadata: { order_id: String(order.id) } } });
    return { ref: inv.id, redirectUrl: inv.url };
  },
  async verify(cfg, ref) {
    const inv = await http(`${BASE}/invoices/${encodeURIComponent(ref)}`, { headers: auth(cfg) });
    return { paid: inv.status === 'paid', amount: (inv.amount || 0) / 100, raw: inv };
  },
  // webhook body -> invoice ref (null if not for us). Shared secret is checked by the caller.
  webhookRef(body, cfg) {
    if (cfg.webhook_secret && body.secret_token !== cfg.webhook_secret) return null;
    return (body.data && (body.data.invoice_id || body.data.id)) || null;
  },
};
