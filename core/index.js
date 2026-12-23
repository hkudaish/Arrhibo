'use strict';
// Shared Infrastructure facade: one place that wires the engine, event bus, outbox relay, jobs and audit,
// plus the worker tick and the operations API. Business modules import this and nothing deeper.
const crypto = require('node:crypto');
const createEvents = require('./events');
const createJobs = require('./jobs');
const createEngine = require('./state-machine');
const machines = require('./machines');
const { audit } = require('./audit');
const { EVENTS } = require('./catalog');
const { WorkflowError } = require('./errors');

module.exports = function createCore(db) {
  const events = createEvents(db), jobs = createJobs(db), engine = createEngine({ db, events });
  machines.all.forEach(engine.register);

  // One pass of all asynchronous work: relay outbox events (-> consumers, which may enqueue jobs), then run due jobs.
  async function tick({ budgetMs = 20000 } = {}) {
    const t0 = Date.now(), out = { events: await events.drain() };
    out.jobs = await jobs.runDue({ budgetMs: Math.max(budgetMs - (Date.now() - t0), 1000) });
    out.hooks = [];
    for (const fn of hooks) { try { out.hooks.push(await fn()); } catch (e) { console.error('[tick hook]', e.message); out.hooks.push({ error: e.message }); } }
    return out;
  }
  const hooks = [];                                   // modules register periodic maintenance (e.g. stale-send recovery)
  const onTick = fn => { hooks.push(fn); };

  // Routes: worker tick for the scheduler (shared secret) and an operations view for admins.
  function mount(app, { needAdmin }) {
    const secretOk = req => {
      const want = process.env.WORKER_SECRET; if (!want) return false;
      const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const a = Buffer.from(got), b = Buffer.from(want); return a.length === b.length && crypto.timingSafeEqual(a, b);
    };
    app.post('/internal/worker/tick', async (req, res) => { if (!secretOk(req)) return res.sendStatus(401); res.json(await tick({ budgetMs: 20000 })); });

    const health = async () => ({ outbox: await events.stats(), jobs: await jobs.stats(), machines: engine.names() });
    app.get('/api/admin/ops/health', needAdmin, async (req, res) => res.json(await health()));
    app.get('/api/admin/ops/dead', needAdmin, async (req, res) => res.json({
      jobs: await db.q("SELECT id,queue,type,attempts,last_error,finished_at FROM jobs WHERE status='dead' ORDER BY id DESC LIMIT 100"),
      events: await db.q("SELECT o.id,e.type,e.aggregate_type,e.aggregate_id,o.attempts,o.last_error FROM outbox o JOIN domain_events e ON e.id=o.event_id WHERE o.status='dead' ORDER BY o.id DESC LIMIT 100") }));
    const retry = (kind, fn) => app.post(`/api/admin/ops/${kind}/:id/retry`, needAdmin, async (req, res) => {
      const id = parseInt(req.params.id, 10); if (!id) return res.sendStatus(400);
      const r = await fn(id); await audit(db, { actor: 'admin:' + (req.admin && req.admin.id), action: `ops.${kind}.retry`, entity: kind, entityId: id });
      res.json({ ok: r.rowCount > 0 });
    });
    retry('jobs', jobs.retryDead); retry('events', events.retryDead);
    app.post('/api/admin/ops/jobs/:id/cancel', needAdmin, async (req, res) => {
      const n = await jobs.cancelById(parseInt(req.params.id, 10) || 0); await audit(db, { actor: 'admin:' + (req.admin && req.admin.id), action: 'ops.jobs.cancel', entity: 'jobs', entityId: parseInt(req.params.id, 10) || 0 });
      res.json({ ok: n > 0 });
    });
    // Read-only inspection of the workflow definitions and one aggregate's history (guest activity timelines build on this).
    app.get('/api/admin/ops/machines', needAdmin, (req, res) => res.json(Object.fromEntries(engine.names().map(n => [n, engine.matrix(n)]))));
    app.get('/api/admin/ops/machines/:name/:id', needAdmin, async (req, res) => { try { res.json({ state: await engine.current(req.params.name, req.params.id), history: await engine.history(req.params.name, req.params.id) }); } catch (e) { if (e instanceof WorkflowError) return res.status(e.status).json({ error: e.message }); throw e; } });
  }

  return { events, jobs, engine, machines, tick, onTick, mount, audit, catalog: EVENTS, WorkflowError };
};
