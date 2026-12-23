'use strict';
// Tap Payments Charges API (redirect flow). Amounts are decimal SAR. Docs: https://developers.tap.company
// NOTE: written from the public API contract; verify against the Tap sandbox before going live.
const http = require('./http');
const BASE = 'https://api.tap.company/v2';
const auth = c => ({ Authorization: 'Bearer ' + c.secret_key });
module.exports = {
  async create(cfg, order, { returnUrl, callbackUrl, customer }) {
    const ch = await http(`${BASE}/charges`, { method: 'POST', headers: auth(cfg), body: {
      amount: Number(order.amount.toFixed(2)), currency: 'SAR', description: `طلب رقم ${order.id}`, reference: { order: String(order.id) },
      customer: { first_name: customer.name || 'Customer', phone: { country_code: '966', number: String(customer.phone || '').replace(/^966/, '') } },
      source: { id: 'src_all' }, redirect: { url: returnUrl }, post: { url: callbackUrl } } });
    return { ref: ch.id, redirectUrl: ch.transaction && ch.transaction.url };
  },
  async verify(cfg, ref) {
    const ch = await http(`${BASE}/charges/${encodeURIComponent(ref)}`, { headers: auth(cfg) });
    return { paid: ch.status === 'CAPTURED', amount: Number(ch.amount || 0), raw: ch };
  },
  webhookRef: body => body && body.id || null,
};
