'use strict';
// Local dev: starts Netlify's local Postgres (persisted in .dev-db/), applies migrations, runs the app.
//   npm run dev        (set ADMIN_PHONES / PAYMENT_MODE=demo as needed)
(async () => {
  const envPath = require('node:path').join(__dirname, '..', '.env');
  if (require('node:fs').existsSync(envPath)) process.loadEnvFile(envPath);
  if (process.env.DATABASE_URL || process.env.NETLIFY_DB_URL) throw new Error('Local Arrhibo development requires its isolated database. Remove external database URLs from this process.');
  const root = require('node:path').resolve(__dirname, '..');
  const directory = require('node:path').resolve(root, process.env.DEV_DB_DIR || '.dev-db-arrhibo');
  if (!directory.startsWith(root + require('node:path').sep)) throw new Error('DEV_DB_DIR must remain inside Arrhibo.');
  const { NetlifyDB } = await import('@netlify/database-dev');
  const db = new NetlifyDB({ directory });
  process.env.NETLIFY_DB_URL = await db.start();
  process.env.ARRHIBO_EMBEDDED_DB = '1';
  await db.applyMigrations(require('node:path').join(__dirname, '..', 'netlify', 'database', 'migrations'));
  // The admin demo uses a second database and process, with no inherited provider credentials.
  process.env.ARRHIBO_DEMO_SECRET = require('node:crypto').randomBytes(32).toString('hex');
  const demoPort = Number(process.env.ARRHIBO_DEMO_PORT || 3004);
  process.env.ARRHIBO_DEMO_URL = 'http://127.0.0.1:' + demoPort;
  const demo = await require('./demo-runner')({ port: demoPort, secret: process.env.ARRHIBO_DEMO_SECRET });
  const core = require('../server').locals.core;
  const pump = async () => { try { await core.tick({ budgetMs: 5000 }); } catch (e) { console.error('[worker]', e.message); } setTimeout(pump, 2000); };
  if (process.env.ARRHIBO_REFERENCE === '1') await require('./reconcile-reference')({ db: require('../db'), app: require('../server') });
  setTimeout(pump, 2000); // start the worker after bootstrap has committed
  require('../server').listen(process.env.PORT || 3003, '127.0.0.1', () => console.log(`Arrhibo (dev) on http://localhost:${process.env.PORT || 3003}`));
  const stop = async () => { await demo.stop(); await db.stop(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
})().catch(e => { console.error(e); process.exit(1); });
