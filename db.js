'use strict';
// Postgres access (Netlify Database in production). `?` placeholders are converted to $1..$n.
const pg = require('pg');

// bigint (COUNT/SUM) and numeric come back as numbers, not strings
const types = { getTypeParser: (oid, fmt) => oid === 20 ? (v => parseInt(v, 10)) : oid === 1700 ? parseFloat : pg.types.getTypeParser(oid, fmt) };

let pool;
function connectionString() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL; // explicit override
  if (process.env.NETLIFY_DB_URL) return process.env.NETLIFY_DB_URL; // injected by Netlify Database
  try { return require('@netlify/database').getConnectionString(); } catch { /* fall through */ }
  throw new Error('No database configured: set NETLIFY_DB_URL (Netlify Database) or DATABASE_URL');
}
const getPool = () => pool || (pool = new pg.Pool({ connectionString: connectionString(), types, max: 3 }));
// Convert placeholders without changing question marks inside SQL strings, identifiers or comments.
const conv = sql => {
  let out = '', count = 0, i = 0;
  while (i < sql.length) {
    const c = sql[i], next = sql[i + 1];
    if (c === "'" || c === '"') {
      const quote = c; out += c; i++;
      while (i < sql.length) { const ch = sql[i++]; out += ch; if (ch === quote) { if (sql[i] === quote) out += sql[i++]; else break; } }
    } else if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i); if (end < 0) { out += sql.slice(i); break; } out += sql.slice(i, end + 1); i = end + 1;
    } else if (c === '/' && next === '*') {
      let depth = 1; out += '/*'; i += 2;
      while (i < sql.length && depth) { const pair = sql.slice(i,i+2); if (pair === '/*') { depth++; out += pair; i += 2; } else if (pair === '*/') { depth--; out += pair; i += 2; } else out += sql[i++]; }
    } else if (c === '$' && /^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.test(sql.slice(i))) {
      const tag = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/)[0], end = sql.indexOf(tag, i + tag.length);
      if (end < 0) { out += sql.slice(i); break; } out += sql.slice(i, end + tag.length); i = end + tag.length;
    } else { out += c === '?' ? '$' + (++count) : c; i++; }
  }
  return out;
};

const q = async (sql, ...a) => (await getPool().query(conv(sql), a)).rows;
const one = async (sql, ...a) => (await q(sql, ...a))[0];
const run = async (sql, ...a) => ({ rowCount: (await getPool().query(conv(sql), a)).rowCount });
const ins = async (sql, ...a) => (await getPool().query(conv(sql) + ' RETURNING id', a)).rows[0].id; // INSERT -> new id
const upsert = (table, k, v) => run(`INSERT INTO ${table}(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`, k, v);

// Transaction: fn receives a handle with the same q/one/run/ins API bound to one connection. Throw to roll back.
// Inside fn use ONLY the handle (the pool is small; mixing in pool calls can starve it).
const bind = c => ({
  q: async (sql, ...a) => (await c.query(conv(sql), a)).rows,
  one: async (sql, ...a) => (await c.query(conv(sql), a)).rows[0],
  run: async (sql, ...a) => ({ rowCount: (await c.query(conv(sql), a)).rowCount }),
  ins: async (sql, ...a) => (await c.query(conv(sql) + ' RETURNING id', a)).rows[0].id,
});
const tx = async fn => {
  const c = await getPool().connect();
  try { await c.query('BEGIN'); const r = await fn(bind(c)); await c.query('COMMIT'); return r; }
  catch (e) { try { await c.query('ROLLBACK'); } catch { /* connection already gone */ } throw e; }
  finally { c.release(); }
};

module.exports = { q, one, run, ins, upsert, tx, getPool, close: async () => { if (pool) { await pool.end(); pool = null; } } };
