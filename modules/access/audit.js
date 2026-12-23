'use strict';
// Audit log: every successful change made by staff or a vendor is recorded (who, when, what, from where), and so is every
// refused attempt. Routes that know more (role changes, vendor decisions, assignments) add their own before/after entry.
const SECRET = /pass|secret|token|key|authorization|^code$|credential|iban/i;
const WATCHED = /^\/api\/(admin|staff|vendor|distribution|invitation-versions)\//;

function clean(v, depth = 0) {
  if (Buffer.isBuffer(v)) return `[file ${v.length} bytes]`;
  if (typeof v === 'string') return v.length > 200 ? v.slice(0, 200) + '…' : v;
  if (!v || typeof v !== 'object') return v;
  if (depth > 3) return '…';
  if (Array.isArray(v)) return v.slice(0, 30).map(x => clean(x, depth + 1));
  return Object.fromEntries(Object.entries(v).slice(0, 60).map(([k, x]) => [k, SECRET.test(k) ? '•••' : clean(x, depth + 1)]));
}

module.exports = function create({ db }) {
  const ipOf = req => String(req.ip || '').slice(0, 64);
  const who = req => req.admin ? { actor: `admin:${req.admin.id}`, name: req.admin.name || req.admin.email || req.admin.phone }
    : req.vendorId ? { actor: `vendor:${req.vendorId}`, name: null } : { actor: 'anonymous', name: null };

  async function record(req, action, entity, entityId, detail) {
    const w = who(req);
    try {
      await db.run('INSERT INTO audit_logs(actor,actor_name,ip,action,entity,entity_id,detail) VALUES(?,?,?,?,?,?,?)',
        w.actor, w.name, ipOf(req), action, entity, entityId ?? null, detail == null ? null : JSON.stringify(detail).slice(0, 4000));
    } catch (e) { console.error('[audit]', action, e.message); }
  }

  function middleware(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const path = req.originalUrl.split('?')[0];
    if (!WATCHED.test(path)) return next();
    res.on('finish', () => {
      const denied = res.statusCode === 403;
      if (!denied && res.statusCode >= 400) return;
      const staffRoute = !path.startsWith('/api/vendor/');
      if (staffRoute ? !req.admin : !req.vendorId) return;            // customers acting on their own data are covered elsewhere
      const parts = path.split('/').slice(2), entity = (parts[1] || parts[0] || '').replace(/-/g, '_'), num = parts.find(p => /^\d+$/.test(p));
      // gateway / WhatsApp bodies hold provider credentials: keep the field names only
      const body = /\/(gateway|whatsapp)\b/.test(path) ? { fields: Object.keys(req.body || {}) } : clean(req.body);
      const empty = body == null || (typeof body === 'object' && !Buffer.isBuffer(body) && !Object.keys(body).length);
      const r = staffRoute ? req : { headers: req.headers, ip: req.ip, vendorId: req.vendorId };
      record(r, `${denied ? 'denied ' : ''}${req.method} /${parts.map(p => /^\d+$/.test(p) ? ':id' : p).join('/')}`, entity, num ? +num : null, empty ? null : body);
    });
    next();
  }

  return { record, middleware, clean };
};
