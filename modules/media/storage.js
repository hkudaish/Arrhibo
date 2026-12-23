'use strict';
// Where media files live. By default in the database (nothing to set up). With the MEDIA_S3_* variables set, new files go
// to any S3-compatible object storage (AWS S3, Cloudflare R2, MinIO…); files uploaded earlier stay where they are.
const crypto = require('node:crypto');

const sha = d => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const enc = s => s.split('/').map(p => encodeURIComponent(p).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');

// AWS Signature Version 4: returns the headers to send (every header passed in is signed).
function sign({ method, url, headers = {}, payload = '', accessKey, secretKey, region, now = new Date() }) {
  const u = new URL(url), date = now.toISOString().replace(/[-:]|\.\d{3}/g, ''), day = date.slice(0, 8);
  const h = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host: u.host, 'x-amz-content-sha256': sha(payload), 'x-amz-date': date };
  const names = Object.keys(h).sort(), signed = names.join(';'), scope = `${day}/${region}/s3/aws4_request`;
  const canonical = [method, u.pathname, '', ...names.map(n => `${n}:${h[n]}`), '', signed, h['x-amz-content-sha256']].join('\n');
  const key = [day, region, 's3', 'aws4_request'].reduce((k, part) => hmac(k, part), 'AWS4' + secretKey);
  const signature = hmac(key, ['AWS4-HMAC-SHA256', date, scope, sha(canonical)].join('\n')).toString('hex');
  const { host, ...send } = h;
  return { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope},SignedHeaders=${signed},Signature=${signature}` };
}

function create(env = process.env) {
  const cfg = { endpoint: String(env.MEDIA_S3_ENDPOINT || '').replace(/\/+$/, ''), bucket: env.MEDIA_S3_BUCKET, accessKey: env.MEDIA_S3_ACCESS_KEY, secretKey: env.MEDIA_S3_SECRET_KEY, region: env.MEDIA_S3_REGION || 'auto' };
  const on = !!(cfg.endpoint && cfg.bucket && cfg.accessKey && cfg.secretKey);
  async function call(method, key, { body, headers } = {}) {
    if (!on) throw new Error('object storage is not configured (MEDIA_S3_*)');
    const url = `${cfg.endpoint}/${enc(cfg.bucket)}/${enc(key)}`;
    const r = await fetch(url, { method, body, headers: sign({ method, url, headers, payload: body || '', ...cfg }), signal: AbortSignal.timeout(30000) });
    if (!r.ok && !(method === 'DELETE' && r.status === 404)) throw new Error(`object storage ${method} failed: ${r.status}`);
    return r;
  }
  return {
    on,
    put: (key, body, mime) => call('PUT', key, { body, headers: { 'content-type': mime } }),
    get: async (key, from, to) => Buffer.from(await (await call('GET', key, { headers: from == null ? {} : { range: `bytes=${from}-${to}` } })).arrayBuffer()),
    del: key => call('DELETE', key),
  };
}

module.exports = create;
module.exports.sign = sign;
