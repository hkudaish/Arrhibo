'use strict';
// Every suite uses a throw-away database. No original app server or production providers are used.
const fs = require('node:fs'), path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const logs = path.join(root, 'validation/logs'); fs.mkdirSync(logs, { recursive: true });
const suites = fs.readdirSync(__dirname).filter(f => /^test-.*\.js$/.test(f) && f !== 'test-offers.js').sort();
const env = { ...process.env };
for (const key of Object.keys(env)) if (/DATABASE|NETLIFY_DB|RESEND|EMAIL_FROM|WHATSAPP|TWILIO|GOOGLE|PAYMENT|MOYASAR|TAP_|MYFATOORAH|MEDIA_S3|WORKER_SECRET|TEST_DATABASE|BASE_URL|ADMIN_|TURNSTILE/i.test(key)) delete env[key];
Object.assign(env, { ARRHIBO_EMBEDDED_DB: '1', NODE_ENV: 'test', DISPATCH_SANDBOX: '', APP_SECRET: 'arrhibo-isolated-validation', OTP_IP_HOUR: '1000', OTP_RESEND_SEC: '1' });
const results = [];
async function suite(file) {
  const started = Date.now(), output = [];
  const result = await new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, file)], { cwd: root, env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    child.stdout.on('data', b => output.push(b.toString())); child.stderr.on('data', b => output.push(b.toString()));
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 240000);
    child.on('error', e => { output.push(e.message); });
    child.on('exit', code => { clearTimeout(timer); resolve({ suite: file, exitCode: code, timedOut }); });
  });
  const text = output.join(''); fs.writeFileSync(path.join(logs, file + '.log'), text);
  Object.assign(result, { seconds: Math.round((Date.now()-started)/100)/10, checks: (text.match(/^\s+ok\s+/gm) || []).length, failures: text.split('\n').filter(line => /\bFAIL\b/.test(line)) });
  results.push(result); fs.writeFileSync(path.join(root, 'validation/test-results.json'), JSON.stringify({ at: new Date().toISOString(), mode: 'isolated-local', results }, null, 2));
  console.log(`${result.exitCode === 0 && !result.timedOut ? 'PASS' : 'FAIL'} ${file}: ${result.checks} checks, ${result.seconds}s`);
}
(async () => {
  // Two independent databases at a time keeps the embedded engine's memory usage bounded.
  for (let i=0;i<suites.length;i+=2) await Promise.all(suites.slice(i,i+2).map(suite));
  process.exitCode = results.some(r => r.exitCode !== 0 || r.timedOut || r.failures.length) ? 1 : 0;
  console.log(`${results.length} suites; ${results.reduce((n,r)=>n+r.checks,0)} checks; ${process.exitCode ? 'failures require resolution' : 'all passed'}. Live-provider acceptance remains separate.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
