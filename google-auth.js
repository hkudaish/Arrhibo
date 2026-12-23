'use strict';
// Verifies the ID token ("credential") returned by Google Identity Services. Needs only GOOGLE_CLIENT_ID, no secret.
const crypto = require('node:crypto');

const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
let cache = { url: '', until: 0, keys: [] };

async function keys(url, force) {
  if (!force && cache.url === url && Date.now() < cache.until) return cache.keys;
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('google certs ' + r.status);
  const maxAge = Number((/max-age=(\d+)/.exec(r.headers.get('cache-control') || '') || [])[1]) || 3600;
  cache = { url, until: Date.now() + maxAge * 1000, keys: (await r.json()).keys || [] };
  return cache.keys;
}

const part = s => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

// -> { email, name, authoritative } or null when the token is not a valid, current Google token for this client.
// Throws only when Google's keys cannot be fetched.
async function verify(token, clientId, url = CERTS_URL) {
  const bits = String(token || '').split('.');
  if (bits.length !== 3 || token.length > 4000) return null;
  let head, body;
  try { head = part(bits[0]); body = part(bits[1]); } catch { return null; }
  if (head.alg !== 'RS256' || !head.kid) return null;
  const find = list => list.find(k => k.kid === head.kid);
  const jwk = find(await keys(url)) || find(await keys(url, true));        // Google rotates keys
  if (!jwk) return null;
  const ok = crypto.verify('RSA-SHA256', Buffer.from(bits[0] + '.' + bits[1]), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(bits[2], 'base64url'));
  const now = Math.floor(Date.now() / 1000);
  if (!ok || body.aud !== clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(body.iss)) return null;
  if (!(body.exp > now - 60) || (body.iat && body.iat > now + 300)) return null;
  const email = String(body.email || '').toLowerCase();
  if (!email || (body.email_verified !== true && body.email_verified !== 'true')) return null;
  // Google is only the authority for its own mailboxes (gmail.com) and Workspace domains (hd).
  return { email, name: String(body.name || '').trim(), authoritative: email.endsWith('@gmail.com') || !!body.hd };
}

module.exports = { verify };
