'use strict';
// Audit trail (Shared Infrastructure). Writes to audit_logs; pass a transaction handle to make the entry atomic with the change it records.
const audit = (h, { actor, action, entity, entityId, detail, tenantId, correlationId }) => {
  const numeric = Number.isInteger(entityId) ? entityId : null;
  return h.run('INSERT INTO audit_logs(actor,action,entity,entity_id,entity_ref,detail,tenant_id,correlation_id) VALUES(?,?,?,?,?,?,?,?)',
    actor || 'system', action, entity, numeric, entityId == null ? null : String(entityId),
    detail == null ? null : JSON.stringify(detail).slice(0, 4000), tenantId ?? null, correlationId ?? null);
};
module.exports = { audit };
