'use strict';
// HyperPay (OPP/COPYandPAY): create a checkout id, render the payment widget, then verify on return.
// NOTE: written from the public API contract; verify against the HyperPay test environment before going live.
const http = require('./http');
const host = c => c.mode === 'live' ? 'https://eu-prod.oppwa.com' : 'https://eu-test.oppwa.com';
const auth = c => ({ Authorization: 'Bearer ' + c.access_token });
const OK = /^(000\.000\.|000\.100\.1|000\.[36])|^(000\.400\.0[^3]|000\.400\.100)/; // successful result codes
module.exports = {
  async create(cfg, order, { customer }) {
    const r = await http(`${host(cfg)}/v1/checkouts`, { method: 'POST', headers: auth(cfg), form: {
      entityId: cfg.entity_id, amount: order.amount.toFixed(2), currency: 'SAR', paymentType: 'DB', merchantTransactionId: String(order.id),
      'customer.email': customer.email || `user${customer.id}@example.invalid`, 'customer.givenName': customer.name || 'Customer' } });
    if (!r.id) throw Object.assign(new Error('HyperPay: ' + (r.result && r.result.description)), { status: 502 });
    return { ref: r.id, widget: this.widget(cfg, r.id) };
  },
  // the /pay/widget page loads this script and renders a card form that posts back to shopperResultUrl
  widget: (cfg, id) => ({ script: `${host(cfg)}/v1/paymentWidgets.js?checkoutId=${id}`, brands: cfg.brands || 'MADA VISA MASTER APPLEPAY' }),
  async verify(cfg, ref) {
    const q = new URLSearchParams({ entityId: cfg.entity_id }).toString();
    const r = await http(`${host(cfg)}/v1/checkouts/${encodeURIComponent(ref)}/payment?${q}`, { headers: auth(cfg) });
    return { paid: !!(r.result && OK.test(r.result.code)), amount: Number(r.amount || 0), raw: r };
  },
  webhookRef: () => null, // HyperPay confirms via the shopper return, not a webhook, in this integration
};
