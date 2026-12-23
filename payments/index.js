'use strict';
/**
 * Payment gateway layer. One adapter per provider, all with the same interface:
 *   create(cfg, order, ctx) -> { ref, redirectUrl? , widget? }   start a payment
 *   verify(cfg, ref)        -> { paid:boolean, amount:number (SAR), raw }   ask the provider (authoritative)
 * Orders are only ever settled from verify() results (never from browser params or webhook bodies alone).
 *
 * Config resolution: environment variable first, then the encrypted gateway_config table (admin screen).
 * Secrets are stored in the DB only when APP_SECRET is set (AES-256-GCM); otherwise use env vars.
 */
const crypto = require('node:crypto');

const PROVIDERS = {
  moyasar: require('./moyasar'),
  tap: require('./tap'),
  hyperpay: require('./hyperpay'),
};

// field metadata drives the admin form and env var names
const FIELDS = {
  moyasar: [{ k: 'secret_key', secret: true, env: 'MOYASAR_SECRET_KEY' }, { k: 'webhook_secret', secret: true, env: 'MOYASAR_WEBHOOK_SECRET' }],
  tap: [{ k: 'secret_key', secret: true, env: 'TAP_SECRET_KEY' }],
  hyperpay: [{ k: 'access_token', secret: true, env: 'HYPERPAY_ACCESS_TOKEN' }, { k: 'entity_id', secret: false, env: 'HYPERPAY_ENTITY_ID' }, { k: 'brands', secret: false, env: 'HYPERPAY_BRANDS' }],
};

function makeGateway(db) {
  // gateway_config / payments tables come from netlify/database/migrations. Config is cached per cold start
  // and refreshed on every admin save (call load() at the start of each request).
  let cfg = {};
  const get = k => cfg[k];
  const load = async () => { cfg = Object.fromEntries((await db.q('SELECT key,value FROM gateway_config')).map(r => [r.key, r.value])); };
  const put = async (k, v) => { await db.upsert('gateway_config', k, v); cfg[k] = v; };

  const { key, enc, dec } = require('../secretbox');

  const active = () => process.env.PAYMENT_PROVIDER || get('active') || '';
  const mode = () => (process.env.PAYMENT_ENV || get('mode') || 'test') === 'live' ? 'live' : 'test';
  function config(name) {
    const out = { mode: mode() };
    for (const f of FIELDS[name] || []) { const v = process.env[f.env] || (get(`${name}.${f.k}`) ? (() => { try { return dec(get(`${name}.${f.k}`)); } catch { return ''; } })() : ''); out[f.k] = v || ''; }
    return out;
  }
  const required = name => (FIELDS[name] || []).filter(f => f.k !== 'brands' && f.k !== 'webhook_secret').map(f => f.k);
  const configured = name => !!PROVIDERS[name] && required(name).every(k => config(name)[k]);
  const ready = () => { const a = active(); return PROVIDERS[a] && configured(a) ? a : null; };

  return {
    PROVIDERS, FIELDS, load, active, mode, config, configured, ready,
    // admin: masked view + update
    status() {
      return { active: active(), mode: mode(), canStoreSecrets: !!key(), providers: Object.keys(PROVIDERS).map(n => ({
        name: n, configured: configured(n),
        fields: FIELDS[n].map(f => ({ k: f.k, secret: f.secret, env: f.env, fromEnv: !!process.env[f.env], set: !!config(n)[f.k], value: f.secret ? '' : config(n)[f.k] })) })) };
    },
    async save(body) {
      if (body.active !== undefined) { if (body.active && !PROVIDERS[body.active]) throw new Error('مزود غير معروف'); await put('active', body.active || ''); }
      if (body.mode) await put('mode', body.mode === 'live' ? 'live' : 'test');
      for (const [n, vals] of Object.entries(body.providers || {})) {
        if (!PROVIDERS[n]) continue;
        for (const f of FIELDS[n]) {
          const v = vals && vals[f.k]; if (v === undefined || v === '') continue; // blank = keep existing
          if (f.secret && !key()) throw new Error('عيّن APP_SECRET لحفظ المفاتيح السرية من اللوحة، أو استخدم متغيرات البيئة.');
          await put(`${n}.${f.k}`, f.secret ? enc(String(v)) : String(v));
        }
      }
    },
    // start a payment for an order; records it
    async start(order, ctx) {
      const name = ready(); if (!name) { const e = new Error('بوابة الدفع غير مفعّلة بعد'); e.status = 501; throw e; }
      const r = await PROVIDERS[name].create(config(name), order, ctx);
      await db.run('INSERT INTO payments(order_id,provider,ref,status) VALUES(?,?,?,?)', order.id, name, r.ref, 'initiated');
      return { provider: name, ...r };
    },
    // authoritative check; returns {paid, amountOk}. Caller settles the order when paid && amountOk.
    async check(order, ref) {
      const p = await db.one('SELECT * FROM payments WHERE order_id=? AND ref=? ORDER BY id DESC', order.id, ref);
      if (!p) return { paid: false, reason: 'unknown_payment' };
      const v = await PROVIDERS[p.provider].verify(config(p.provider), p.ref);
      const amountOk = Math.abs(v.amount - order.amount) < 0.01;
      await db.run('UPDATE payments SET status=?, raw=? WHERE id=?', v.paid && amountOk ? 'paid' : (v.paid ? 'amount_mismatch' : 'unpaid'), JSON.stringify(v.raw).slice(0, 4000), p.id);
      return { paid: v.paid && amountOk, amountOk, provider: p.provider };
    },
    findByRef: (provider, ref) => db.one('SELECT * FROM payments WHERE provider=? AND ref=? ORDER BY id DESC', provider, String(ref)),
    latestForOrder: id => db.one('SELECT * FROM payments WHERE order_id=? ORDER BY id DESC', id),
  };
}
module.exports = makeGateway;
