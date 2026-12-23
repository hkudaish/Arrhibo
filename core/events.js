'use strict';
// Domain events + transactional outbox + relay (Shared Infrastructure / Event Bus).
//
//   emit(tx, event)   inserts the immutable event AND its outbox row inside the caller's transaction, so a committed
//                     business change always has its event, and a rolled-back one never leaks one.
//   subscribe(...)    consumers register by name for event types.
//   drain()           the relay: claims due outbox rows (SKIP LOCKED, leased), runs each consumer once per event
//                     (recorded in event_consumptions in the same tx as the consumer's effects), retries with backoff,
//                     dead-letters after MAX_ATTEMPTS. Delivery is at-least-once; consumers must be idempotent.
//
// Consumers run inside a DB transaction: they may write to the database and enqueue jobs, but must not call external
// services (do that from a job so a slow provider never holds an event open).
const crypto = require('node:crypto');
const { isKnownEvent } = require('./catalog');
const { WorkflowError } = require('./errors');

const num = (v, d) => v === undefined || v === '' ? d : Number(v);
const MAX_ATTEMPTS = num(process.env.OUTBOX_MAX_ATTEMPTS, 8), LEASE_SEC = 60, BASE_BACKOFF_SEC = num(process.env.OUTBOX_BACKOFF_SEC, 5);

module.exports = function createEvents(db) {
  const consumers = []; // { name, types:Set|null, handler }

  async function emit(h, e) {
    if (!isKnownEvent(e.type)) throw new WorkflowError('UNKNOWN_EVENT', `Unknown domain event: ${e.type}`, 500);
    if (!e.aggregateType || e.aggregateId == null) throw new WorkflowError('BAD_EVENT', 'Event needs an aggregate', 500);
    const id = crypto.randomUUID();
    await h.run('INSERT INTO domain_events(id,type,aggregate_type,aggregate_id,aggregate_version,tenant_id,correlation_id,causation_id,actor,payload) VALUES(?,?,?,?,?,?,?,?,?,?::jsonb)',
      id, e.type, e.aggregateType, String(e.aggregateId), e.aggregateVersion ?? null, e.tenantId ?? null, e.correlationId ?? null, e.causationId ?? null, e.actor ?? null, JSON.stringify(e.payload || {}));
    await h.run('INSERT INTO outbox(event_id) VALUES(?)', id);
    return id;
  }

  function subscribe(name, types, handler) {
    if (consumers.some(c => c.name === name)) throw new Error(`Consumer already registered: ${name}`);
    consumers.push({ name, types: types && types.length ? new Set(types) : null, handler });
  }

  const backoff = attempts => Math.min(BASE_BACKOFF_SEC * 2 ** Math.max(attempts - 1, 0), 3600);

  // One pass of the relay. Returns counts so a worker/health check can see progress.
  async function drain({ limit = 50 } = {}) {
    const claimed = await db.q(`UPDATE outbox SET status='processing', attempts=attempts+1, locked_until=now() + interval '${LEASE_SEC} seconds'
      WHERE id IN (SELECT id FROM outbox WHERE (status='pending' AND next_attempt_at<=now()) OR (status='processing' AND locked_until<now())
                   ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED) RETURNING id,event_id,attempts`, limit);
    const out = { claimed: claimed.length, done: 0, retried: 0, dead: 0 };
    for (const row of claimed) {
      const ev = await db.one('SELECT * FROM domain_events WHERE id=?', row.event_id);
      const mine = consumers.filter(c => !c.types || c.types.has(ev.type));
      try {
        for (const c of mine) {
          await db.tx(async h => {
            const first = await h.one('INSERT INTO event_consumptions(event_id,consumer) VALUES(?,?) ON CONFLICT DO NOTHING RETURNING consumer', ev.id, c.name);
            if (first) await c.handler(ev, h);          // a throw rolls the consumption back too, so the retry runs it again
          });
        }
        await db.run("UPDATE outbox SET status='done', processed_at=now(), locked_until=NULL, last_error=NULL WHERE id=?", row.id); out.done++;
      } catch (err) {
        const msg = String(err && err.message || err).slice(0, 500);
        if (row.attempts >= MAX_ATTEMPTS) { await db.run("UPDATE outbox SET status='dead', locked_until=NULL, last_error=? WHERE id=?", msg, row.id); out.dead++; console.error(`[outbox] dead ${ev.type} ${ev.id}: ${msg}`); }
        else { await db.run(`UPDATE outbox SET status='pending', locked_until=NULL, last_error=?, next_attempt_at=now() + interval '${backoff(row.attempts)} seconds' WHERE id=?`, msg, row.id); out.retried++; }
      }
    }
    return out;
  }

  const stats = async () => ({
    byStatus: Object.fromEntries((await db.q('SELECT status, count(*) c FROM outbox GROUP BY status')).map(r => [r.status, r.c])),
    oldestPendingSec: (await db.one("SELECT EXTRACT(EPOCH FROM now()-min(created_at))::int s FROM outbox WHERE status IN ('pending','processing')")).s || 0,
  });
  const retryDead = id => db.run("UPDATE outbox SET status='pending', attempts=0, next_attempt_at=now(), last_error=NULL WHERE id=? AND status='dead'", id);

  return { emit, subscribe, drain, stats, retryDead, consumers: () => consumers.map(c => c.name) };
};
