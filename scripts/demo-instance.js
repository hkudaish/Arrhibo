'use strict';
// No worker, credentials, process state or database pool is shared with the real application.
const crypto = require('node:crypto');
const enabled = process.env.ARRHIBO_DEMO_INSTANCE === '1';
if (!enabled || !process.env.ARRHIBO_DEMO_SECRET || process.env.ARRHIBO_DEMO_SECRET.length < 32 || !process.env.DATABASE_URL || !process.env.ARRHIBO_DEMO_DATABASE_ID) throw new Error('Start demo through demo-runner.js');
// Fail closed even if an administrator configures a real provider inside the demo panel.
require('../modules/demo/network')();
(async () => {
  const db = require('../db');
  const marker = await db.one('SELECT identity FROM arrhibo_demo_identity');
  if (!marker || marker.identity !== process.env.ARRHIBO_DEMO_DATABASE_ID) throw new Error('Demo database identity mismatch');
  globalThis[Symbol.for('arrhibo.demo.isolated-runtime')] = true;
  const app = require('../server');
  // Approved PUBLIC catalogue only, with contact channels removed. Never clone production data.
  const reference = structuredClone(require('../data/approved-reference.json'));
  await require('./reconcile-reference')({ db, reference });
  await db.run("UPDATE vendors SET phone=NULL,email=NULL,instagram='' WHERE email IS NULL OR email NOT LIKE 'demo-%@example.invalid'");
  await require('../seed')(db);
  const server = app.listen(Number(process.env.PORT || 3004), '127.0.0.1', () => { console.log('[demo] isolated application listening'); if (process.send) process.send({ ready: true }); });
  // Workers also live entirely inside the demo DB. No real queue is ever polled.
  let ticking = false;
  const timer = setInterval(async () => { if (ticking) return; ticking = true; try { await app.locals.core.tick({ budgetMs: 1000 }); } catch (e) { console.error('[demo worker]', e.message); } finally { ticking = false; } }, 2000);
  app.locals.demoRestart = async () => { clearInterval(timer); server.close(); while (ticking) await new Promise(r => setTimeout(r, 20)); await db.close(); process.exit(75); };
  const stop = async () => { clearInterval(timer); server.close(); while (ticking) await new Promise(r => setTimeout(r, 20)); await db.close(); process.exit(0); };
  process.on('message', m => { if (m?.stop) stop(); });
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
})().catch(error => { console.error('[demo]', error.message); process.exit(1); });
