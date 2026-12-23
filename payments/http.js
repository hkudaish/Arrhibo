'use strict';
module.exports = async function http(url, { method = 'GET', headers = {}, body, form } = {}) {
  const h = { Accept: 'application/json', ...headers };
  let payload;
  if (form) { h['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
  else if (body) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(url, { method, headers: h, body: payload, signal: AbortSignal.timeout(20000) });
  const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = { raw: text }; }
  if (!r.ok && !j.result) { const e = new Error(`gateway ${r.status}: ${(j.message || (j.error && j.error.message) || j.errors || text).toString().slice(0, 200)}`); e.status = 502; e.body = j; throw e; }
  return j;
};
