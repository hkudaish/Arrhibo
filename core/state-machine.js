'use strict';
// Generic state-machine engine (Shared Infrastructure / Workflow Engine).
// Each machine (approval, delivery, rsvp, attendance) is a declarative definition; the engine is the ONLY code allowed
// to change a machine's state. One call to `transition` atomically: checks the allowed-transition table, the actor's role,
// the business guard, and the optimistic-lock version; persists the new state; appends the immutable transition record;
// writes the audit entry; and emits the domain event(s) through the outbox. Everything commits together or not at all.
const { WorkflowError } = require('./errors');
const { audit } = require('./audit');

// definition: { name, aggregateType, initial, states:[...], transitions:{ FROM:{ TO:{ roles:[], guard?(ctx,info)->true|string, emits?:[type]|fn(from,to,ctx), reason?:bool } } }, terminal?:[] }
function defineMachine(def) {
  const states = new Set(def.states);
  if (!states.has(def.initial)) throw new Error(`${def.name}: initial state not in states`);
  for (const [from, tos] of Object.entries(def.transitions)) {
    if (!states.has(from)) throw new Error(`${def.name}: unknown state ${from}`);
    for (const [to, rule] of Object.entries(tos)) {
      if (!states.has(to)) throw new Error(`${def.name}: unknown state ${to}`);
      if (!rule.roles || !rule.roles.length) throw new Error(`${def.name}: ${from}->${to} needs roles`);
    }
  }
  return Object.freeze({ ...def, states: [...states] });
}

module.exports = function createEngine({ db, events }) {
  const registry = new Map();
  const register = m => { registry.set(m.name, m); return m; };
  const get = name => { const m = registry.get(name); if (!m) throw new WorkflowError('UNKNOWN_MACHINE', `Unknown machine ${name}`, 500); return m; };

  const actorTag = a => a.id != null ? `${a.role}:${a.id}` : a.role;
  const matrix = name => { const m = get(name); return Object.entries(m.transitions).flatMap(([from, tos]) => Object.entries(tos).map(([to, r]) => ({ from, to, roles: r.roles, reason: !!r.reason }))); };
  const allowedFrom = (name, state, role) => { const m = get(name); return Object.entries(m.transitions[state] || {}).filter(([, r]) => !role || r.roles.includes(role)).map(([to]) => to); };

  async function current(h, name, aggregateId) {
    const m = get(name), r = await h.one('SELECT state,version FROM machine_states WHERE machine=? AND aggregate_id=?', name, String(aggregateId));
    return r || { state: m.initial, version: 0 };
  }

  /**
   * opts: { actor:{role,id}, expectedVersion?, reason?, ctx?, tenantId?, correlationId?, idempotencyKey? }
   * Runs in its own transaction unless `tx` (a handle from db.tx) is given, in which case it joins the caller's.
   */
  async function transition(name, aggregateId, to, opts = {}, tx) {
    const m = get(name);
    if (!opts.actor || !opts.actor.role) throw new WorkflowError('NO_ACTOR', 'A transition needs an actor', 400);
    const body = async h => {
      const id = String(aggregateId), ctx = opts.ctx || {};
      await h.run('INSERT INTO machine_states(machine,aggregate_id,state,version,tenant_id) VALUES(?,?,?,0,?) ON CONFLICT DO NOTHING', name, id, m.initial, opts.tenantId ?? null);
      const row = await h.one('SELECT state,version FROM machine_states WHERE machine=? AND aggregate_id=? FOR UPDATE', name, id);
      if (opts.idempotencyKey) { // checked AFTER the row lock: a concurrent duplicate waits, then replays the winner's outcome instead of failing
        const prev = await h.one('SELECT from_state,to_state,version FROM workflow_transitions WHERE machine=? AND aggregate_id=? AND idempotency_key=?', name, id, opts.idempotencyKey);
        if (prev) {
          if (prev.to_state !== to) throw new WorkflowError('IDEMPOTENCY_CONFLICT', 'This idempotency key was used for a different transition', 409);
          return { machine: name, aggregateId: id, from: prev.from_state, to: prev.to_state, version: prev.version, replayed: true };
        }
      }
      if (opts.expectedVersion != null && opts.expectedVersion !== row.version) throw new WorkflowError('VERSION_CONFLICT', 'The record changed since you loaded it — refresh and retry', 409, { current: row.version });
      const from = row.state;
      if (from === to) throw new WorkflowError('NO_CHANGE', `Already ${to}`, 409);
      const rule = (m.transitions[from] || {})[to];
      if (!rule) throw new WorkflowError('TRANSITION_NOT_ALLOWED', `${name}: ${from} -> ${to} is not allowed`, 409);
      if (!rule.roles.includes(opts.actor.role)) throw new WorkflowError('FORBIDDEN', `${opts.actor.role} may not move ${name} ${from} -> ${to}`, 403);
      if (rule.reason && !String(opts.reason || '').trim()) throw new WorkflowError('REASON_REQUIRED', 'A reason is required for this action', 400);
      if (rule.guard) { const g = rule.guard(ctx, { from, to, actor: opts.actor, aggregateId: id }); if (g !== true) throw new WorkflowError('GUARD_FAILED', typeof g === 'string' ? g : 'Precondition not met', 409); }

      const version = row.version + 1;
      await h.run('UPDATE machine_states SET state=?, version=?, updated_at=now(), tenant_id=COALESCE(?,tenant_id) WHERE machine=? AND aggregate_id=?', to, version, opts.tenantId ?? null, name, id);
      await h.run('INSERT INTO workflow_transitions(machine,aggregate_id,version,from_state,to_state,actor,actor_role,reason,ctx,correlation_id,idempotency_key,tenant_id) VALUES(?,?,?,?,?,?,?,?,?::jsonb,?,?,?)',
        name, id, version, from, to, actorTag(opts.actor), opts.actor.role, opts.reason ?? null, JSON.stringify(ctx), opts.correlationId ?? null, opts.idempotencyKey ?? null, opts.tenantId ?? null);
      await audit(h, { actor: actorTag(opts.actor), action: `${name}.${from}->${to}`, entity: m.aggregateType, entityId: id, detail: { reason: opts.reason, version }, tenantId: opts.tenantId, correlationId: opts.correlationId });
      const emits = typeof rule.emits === 'function' ? rule.emits(from, to, ctx) : (rule.emits || []);
      for (const type of emits) await events.emit(h, { type, aggregateType: m.aggregateType, aggregateId: id, aggregateVersion: version, tenantId: opts.tenantId, correlationId: opts.correlationId, actor: actorTag(opts.actor), payload: { machine: name, from, to, reason: opts.reason ?? null, ...(ctx.eventPayload || {}) } });
      return { machine: name, aggregateId: id, from, to, version, replayed: false };
    };
    // Safety net under the row lock: if two writers still collide on the unique (aggregate, version) or idempotency index,
    // the loser replays the winner's outcome (same idempotency key) or gets a retryable conflict. Never a duplicate transition.
    try { return await (tx ? body(tx) : db.tx(body)); }
    catch (e) {
      if (e && e.code === '23505' && /workflow_transitions/.test(e.constraint || e.message || '')) {
        if (opts.idempotencyKey && !tx) {
          const prev = await db.one('SELECT from_state,to_state,version FROM workflow_transitions WHERE machine=? AND aggregate_id=? AND idempotency_key=?', name, String(aggregateId), opts.idempotencyKey);
          if (prev && prev.to_state === to) return { machine: name, aggregateId: String(aggregateId), from: prev.from_state, to: prev.to_state, version: prev.version, replayed: true };
        }
        throw new WorkflowError('VERSION_CONFLICT', 'The record changed at the same moment — refresh and retry', 409);
      }
      throw e;
    }
  }

  const history = (name, aggregateId) => db.q('SELECT version,from_state,to_state,actor,actor_role,reason,correlation_id,created_at FROM workflow_transitions WHERE machine=? AND aggregate_id=? ORDER BY version', name, String(aggregateId));

  return { register, get, transition, current: (name, id) => current(db, name, id), currentIn: current, history, matrix, allowedFrom, defineMachine, names: () => [...registry.keys()] };
};
module.exports.defineMachine = defineMachine;
