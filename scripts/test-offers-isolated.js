'use strict';
process.env.ADMIN_PHONES = '0500000001';
process.env.OTP_IP_HOUR = '1000';
process.env.OTP_RESEND_SEC = '2';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arrhibo-offers-'));
  const ndb = new NetlifyDB({ directory: dir });
  let server;
  try {
    process.env.NETLIFY_DB_URL = await ndb.start();
    await ndb.applyMigrations(path.join(__dirname, '../netlify/database/migrations'));
    const db = require('../db'), app = require('../server');
    server = await new Promise(resolve => { const srv = app.listen(0, '127.0.0.1', () => resolve(srv)); });
    const exit = await new Promise(resolve => {
      const child = spawn(process.execPath, [path.join(__dirname, 'test-offers.js')], { env: { ...process.env, BASE: `http://127.0.0.1:${server.address().port}` }, stdio: 'inherit', windowsHide: true });
      child.on('exit', resolve);
    });
    process.exitCode = exit || 0;
    await new Promise(resolve => server.close(resolve)); server = null;
    await db.close();
  } finally {
    if (server) server.closeAllConnections();
    await ndb.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
