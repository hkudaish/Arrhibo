'use strict';
// Durable background jobs on PostgreSQL (Shared Infrastructure / Background Jobs).
// At-least-once: a job is leased while running; if the worker dies the lease expires and the job is reclaimed.
// Handlers must be idempotent (use the job's idempotency_key / business keys) and must not assume exactly-once.
//   enqueue    idempotency key -> the same business effect is queued once (returns the existing id on repeat)
//   claim      SKIP LOCKED + per-queue concurrency and rate limits
//   fail       exponential backoff with jitter up to max_attempts, then status 'dead' (the dead-letter set)
//   cancel     stops queued jobs; a running job finishes its current attempt but is not retried
const { WorkflowError } = require('./errors');

const num = (v, d) => v === undefined || v === '' ? d : Number(v);
const LEASE_SEC = num(process.env.JOB_LEASE_SEC, 120), BASE_BACKOFF_SEC = num(process.env.JOB_BACKOFF_SEC, 10);

module.exports = function createJobs(db) {
  const queues = new Map();    // name -> { concurrency, ratePerMinute }
  const handlers = new Map();  // type -> fn(job, { db })

  const defineQueue = (name, { concurrency = 5, ratePerMinute = 0 } = {}) => queues.set(name, { concurrency, ratePerMinute });
  const handle = (type, fn) => { if (handlers.has(type)) throw new Error(`Job handler already registered: ${type}`); handlers.set(type, fn); };
  const cfg = name => queues.get(name) || { concurrency: 5, ratePerMinute: 0 };

  // `h` is a transaction handle when the job must commit atomically with a business change, else the pool (db).
  async function enqueue(h, { queue, type, payload = {}, idempotencyKey, runAt, maxAttempts = 5, tenantId, correlationId }) {
    if (!queue || !type) throw new WorkflowError('BAD_JOB', 'Job needs a queue and a type', 500);
    const when = runAt ? new Date(runAt).toISOString() : null;
    const row = await h.one(`INSERT INTO jobs(queue,type,payload,idempotency_key,run_at,max_attempts,tenant_id,correlation_id) VALUES(?,?,?::jsonb,?,COALESCE(?::timestamptz, now()),?,?,?)
      ON CONFLICT(idempotency_key) DO NOTHING RETURNING id`, queue, type, JSON.stringify(payload), idempotencyKey ?? null, when, maxAttempts, tenantId ?? null, correlationId ?? null);
    if (row) return { id: row.id, created: true };
    return { id: (await h.one('SELECT id FROM jobs WHERE idempotency_key=?', idempotencyKey)).id, created: false };
  }

  // Lease up to `limit` due jobs, respecting each queue's concurrency and per-minute rate.
  async function claim({ limit = 10 } = {}) {
    await db.run("UPDATE jobs SET status='dead', last_error=COALESCE(last_error,'lease expired after the last attempt'), finished_at=now(), locked_until=NULL WHERE status='running' AND locked_until<now() AND attempts>=max_attempts");
    const names = (await db.q("SELECT DISTINCT queue FROM jobs WHERE (status='queued' AND run_at<=now()) OR (status='running' AND locked_until<now())")).map(r => r.queue);
    const out = [];
    for (const name of names) {
      if (out.length >= limit) break;
      const c = cfg(name);
      const running = (await db.one("SELECT count(*) n FROM jobs WHERE queue=? AND status='running' AND locked_until>=now()", name)).n;
      let room = Math.min(limit - out.length, c.concurrency - running);
      if (c.ratePerMinute) room = Math.min(room, c.ratePerMinute - (await db.one("SELECT count(*) n FROM jobs WHERE queue=? AND started_at > now() - interval '1 minute'", name)).n);
      if (room <= 0) continue;
      out.push(...await db.q(`UPDATE jobs SET status='running', attempts=attempts+1, started_at=now(), locked_until=now() + interval '${LEASE_SEC} seconds'
        WHERE id IN (SELECT id FROM jobs WHERE queue=? AND ((status='queued' AND run_at<=now()) OR (status='running' AND locked_until<now()))
                     ORDER BY run_at, id LIMIT ? FOR UPDATE SKIP LOCKED) RETURNING *`, name, room));
    }
    return out;
  }

  const backoff = attempts => Math.round(Math.min(BASE_BACKOFF_SEC * 2 ** Math.max(attempts - 1, 0), 3600) * (0.8 + Math.random() * 0.4));
  const complete = (id, result) => db.run("UPDATE jobs SET status='done', finished_at=now(), locked_until=NULL, result=?::jsonb, last_error=NULL WHERE id=? AND status='running'", JSON.stringify(result ?? null), id);
  async function fail(job, err) {
    const msg = String(err && err.message || err).slice(0, 500), dead = (err && err.permanent) || job.attempts >= job.max_attempts;
    if (dead) return db.run("UPDATE jobs SET status='dead', finished_at=now(), locked_until=NULL, last_error=? WHERE id=? AND status='running'", msg, job.id);
    return db.run(`UPDATE jobs SET status='queued', locked_until=NULL, last_error=?, run_at=now() + interval '${backoff(job.attempts)} seconds' WHERE id=? AND status='running'`, msg, job.id);
  }

  // Run one claimed job. A job cancelled while running is not completed or retried.
  async function execute(job) {
    const fn = handlers.get(job.type);
    if (!fn) { await fail(job, Object.assign(new Error(`No handler for job type ${job.type}`), { permanent: true })); return 'dead'; }
    try { const r = await fn(job, { db }); await complete(job.id, r); return 'done'; }
    catch (err) { await fail(job, err); return err && err.permanent ? 'dead' : 'retry'; }
  }

  async function runDue({ limit = 10, budgetMs = 20000 } = {}) {
    const t0 = Date.now(), out = { ran: 0, done: 0, retry: 0, dead: 0 };
    while (Date.now() - t0 < budgetMs) {
      const batch = await claim({ limit });
      if (!batch.length) break;
      for (const j of batch) { out[await execute(j)]++; out.ran++; }
    }
    return out;
  }

  const cancel = async (where, h = db) => (await h.run("UPDATE jobs SET status='cancelled', finished_at=now(), locked_until=NULL WHERE status IN ('queued','running') AND " + where.sql, ...where.args)).rowCount;
  const cancelById = id => cancel({ sql: 'id=?', args: [id] });
  const cancelByKeyPrefix = (prefix, h = db) => cancel({ sql: 'idempotency_key LIKE ?', args: [prefix.replace(/[%_\\]/g, '\\$&') + '%'] }, h);
  const retryDead = id => db.run("UPDATE jobs SET status='queued', attempts=0, run_at=now(), finished_at=NULL, last_error=NULL WHERE id=? AND status='dead'", id);

  const stats = async () => ({
    byQueue: await db.q("SELECT queue, status, count(*) c FROM jobs WHERE status IN ('queued','running','dead') GROUP BY queue, status ORDER BY queue, status"),
    oldestDueSec: (await db.one("SELECT EXTRACT(EPOCH FROM now()-min(run_at))::int s FROM jobs WHERE status='queued' AND run_at<=now()")).s || 0,
    dead: (await db.one("SELECT count(*) n FROM jobs WHERE status='dead'")).n,
  });

  return { defineQueue, handle, enqueue, claim, execute, runDue, cancelById, cancelByKeyPrefix, retryDead, stats };
};
