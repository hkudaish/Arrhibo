'use strict';
// How a provider failure is classified decides what happens next:
//   transient  -> safe to try again (rate limit, provider 5xx, connection refused before anything was sent)
//   permanent  -> will never work (invalid number, rejected content): the delivery is UNDELIVERABLE
//   unknown    -> the request may have reached the provider (timeout): NOT retried automatically, to avoid a duplicate message
class ProviderError extends Error {
  constructor(message, { transient = false, unknown = false, code = null } = {}) { super(message); this.name = 'ProviderError'; this.transient = transient && !unknown; this.unknown = unknown; this.code = code; }
}
const NO_CONNECT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
// Classify a fetch failure.
function fromNetwork(e) {
  const c = e && ((e.cause && e.cause.code) || e.code);
  if (NO_CONNECT.has(c)) return new ProviderError('Could not reach the provider', { transient: true, code: c });
  return new ProviderError('No answer from the provider (outcome unknown)', { unknown: true, code: (e && e.name) || 'NETWORK' });
}
const fromStatus = (status, message, code) => new ProviderError(`${status}: ${String(message || '').slice(0, 200)}`, { transient: status === 429 || status >= 500, code: code != null ? String(code) : String(status) });

// fetch with a hard timeout; returns { status, ok, json, text }
async function call(url, { method = 'POST', headers = {}, body, timeoutMs = 15000 } = {}) {
  let r;
  try { r = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) }); } catch (e) { throw fromNetwork(e); }
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, ok: r.ok, json, text };
}
module.exports = { ProviderError, fromNetwork, fromStatus, call };
