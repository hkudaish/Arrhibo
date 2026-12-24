'use strict';
// Supplies a minimal environment; never forward real gateway, messaging or object-store credentials.
const { fork } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const root = path.resolve(__dirname, '..');
async function start(options = {}) {
  const secret = options.secret || process.env.ARRHIBO_DEMO_SECRET;
  if (!secret || secret.length < 32) throw new Error('ARRHIBO_DEMO_SECRET must contain at least 32 characters');
  let local, url = options.databaseUrl || process.env.ARRHIBO_DEMO_DATABASE_URL;
  const migrations = path.join(root, 'netlify/database/migrations');
  if (!url) {
    if (process.env.NODE_ENV === 'production') throw new Error('Production requires a separately provisioned ARRHIBO_DEMO_DATABASE_URL');
    const directory = options.directory || path.join(root, '.dev-db-demo');
    const { NetlifyDB } = await import('@netlify/database-dev'); local = new NetlifyDB({ directory }); url = await local.start();
  } else {
    const parsed = new URL(url), real = process.env.DATABASE_URL || process.env.NETLIFY_DB_URL;
    if (!/_demo$/.test(parsed.pathname) || !/_demo$/.test(parsed.username) || (real && new URL(real).pathname === parsed.pathname && new URL(real).host === parsed.host)) throw new Error('Demo needs a distinct database and dedicated user whose names end in _demo');
  }
  const pg = require('pg'); const pool = new pg.Pool({ connectionString: url, max: 1 });
  let id;
  const migrate = async connection => {
    await connection.query('CREATE TABLE IF NOT EXISTS schema_migrations(name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT now())');
    for (const file of fs.readdirSync(migrations).filter(f => f.endsWith('.sql')).sort()) {
      if ((await connection.query('SELECT 1 FROM schema_migrations WHERE name=$1', [file])).rowCount) continue;
      await connection.query('BEGIN'); try { await connection.query(fs.readFileSync(path.join(migrations,file),'utf8')); await connection.query('INSERT INTO schema_migrations(name) VALUES($1)',[file]); await connection.query('COMMIT'); } catch (e) { await connection.query('ROLLBACK'); throw e; }
    }
  };
  try {
    if (!local) { const role = (await pool.query('SELECT rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0]; if ((await pool.query('SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)')).rowCount) throw new Error('Demo database user must have no inherited roles'); if (Object.values(role).some(Boolean)) throw new Error('Demo database user must have no elevated database privileges'); }
    const identity = await pool.query("SELECT to_regclass('public.arrhibo_demo_identity') AS marker");
    if (!identity.rows[0].marker) {
      // Refuse to claim a populated database, even if someone names it *_demo.
      const tables = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> 'schema_migrations'")).rows;
      for (const t of tables) { const name = '"' + t.tablename.replace(/"/g,'""') + '"'; if ((await pool.query(`SELECT EXISTS(SELECT 1 FROM ${name}) AS populated`)).rows[0].populated) throw new Error('Refusing a populated unmarked database'); }
      id = crypto.randomUUID(); await pool.query('CREATE TABLE arrhibo_demo_identity(identity TEXT PRIMARY KEY)'); await pool.query('INSERT INTO arrhibo_demo_identity VALUES($1)', [id]);
    } else id = (await pool.query('SELECT identity FROM arrhibo_demo_identity')).rows[0]?.identity;
    if (!id) throw new Error('Missing demo identity');
    // Native Postgres migrations, matching the app deployment convention.
    await migrate(pool);
  } finally { await pool.end(); }
  const env = {};
  for (const key of ['PATH','Path','SystemRoot','SYSTEMROOT','TEMP','TMP','HOME','USERPROFILE']) if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, { NODE_ENV: 'production', ARRHIBO_DEMO_INSTANCE: '1', ARRHIBO_DEMO_SECRET: secret, ARRHIBO_DEMO_DATABASE_ID: id, DATABASE_URL: url, APP_SECRET: crypto.randomBytes(32).toString('hex'), PORT: String(options.port || process.env.ARRHIBO_DEMO_PORT || 3004), DISPATCH_SANDBOX: '1', ...(local ? { ARRHIBO_EMBEDDED_DB: '1' } : {}) });
  let child, stopping = false;
  const reset = async () => {
    const connection = new pg.Client({ connectionString: url }); await connection.connect();
    try {
      if ((await connection.query('SELECT identity FROM arrhibo_demo_identity')).rows[0]?.identity !== id) throw new Error('Refusing reset: database marker changed');
      await connection.query('BEGIN');
      try { await connection.query('DROP SCHEMA public CASCADE'); await connection.query('CREATE SCHEMA public'); await connection.query('CREATE TABLE arrhibo_demo_identity(identity TEXT PRIMARY KEY)'); await connection.query('INSERT INTO arrhibo_demo_identity VALUES($1)',[id]); await connection.query('COMMIT'); } catch (e) { await connection.query('ROLLBACK'); throw e; }
      await migrate(connection);
    } finally { await connection.end(); }
  };
  const launch = () => { child = fork(path.join(__dirname,'demo-instance.js'), [], { cwd: root, env, windowsHide: true, stdio: ['ignore','inherit','inherit','ipc'] }); child.on('exit', async code => { if (!stopping && code === 75) { try { await reset(); if (!stopping) launch(); } catch (e) { console.error('[demo reset]', e.message); } } }); return child; };
  const first = launch();
  try { await new Promise((resolve, reject) => { first.once('message', m => m.ready && resolve()); first.once('exit', code => reject(new Error('Demo startup failed: ' + code))); }); } catch(e) { if(local) await local.stop(); throw e; }
  return { get child() { return child; }, stop: async () => { stopping = true; if (child && child.exitCode === null) { const exit = new Promise(r => child.once('exit',r)); child.send({ stop: true }); const timer = setTimeout(() => child.kill(), 10000); await exit; clearTimeout(timer); } if (local) await local.stop(); } };
}
module.exports = start;
if (require.main === module) start().then(runtime => { for (const sig of ['SIGINT','SIGTERM']) process.on(sig, async () => { await runtime.stop(); process.exit(0); }); }).catch(e => { console.error(e.message); process.exit(1); });
