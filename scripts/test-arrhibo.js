'use strict';
process.env.ADMIN_PHONES = '0500000001'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1';
process.env.ARRHIBO_EMBEDDED_DB = '1'; process.env.DISPATCH_SANDBOX = '1'; process.env.PAYMENT_MODE = 'demo';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const reference = require('../data/approved-reference.json');
let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (error) { process.exitCode = 1; console.error('  FAIL', name, '\n', error.stack); } };
(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'arrhibo-acceptance-'));
  const ndb = new NetlifyDB({ directory }); let server, db;
  try {
    process.env.NETLIFY_DB_URL = await ndb.start();
    await ndb.applyMigrations(path.join(root, 'netlify/database/migrations'));
    db = require('../db'); const app = require('../server');
    const corrupted = structuredClone(reference); corrupted.cards.models[0].referenceImageHash = 'invalid';
    await test('a failed reference import rolls back vendors, offers and pricing together', async () => {
      await assert.rejects(require('./reconcile-reference')({ db, reference: corrupted }), /checksum/);
      for (const table of ['vendors','reference_imports','card_models']) assert.equal((await db.one(`SELECT count(*)::int n FROM ${table}`)).n,0,table);
      assert.equal((await db.one('SELECT count(*)::int n FROM service_offers')).n,0);
    });
    await require('./reconcile-reference')({ db, app });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`, jars = {};
    const call = async (who, method, route, body) => {
      const response = await fetch(base + route, { method, redirect: 'manual', headers: { 'content-type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k,v]) => k + '=' + v).join('; ') }, body: body === undefined ? undefined : JSON.stringify(body) });
      for (const cookie of response.headers.getSetCookie()) { const [kv] = cookie.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0,i)] = kv.slice(i+1); }
      const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: response.status, data, headers: response.headers };
    };
    const ok = response => { assert.equal(response.status, 200, JSON.stringify(response.data)); return response.data; };
    const signIn = async (who, phone, purpose = 'host') => { const code = ok(await call(who, 'POST', '/api/otp/request', { phone, purpose })); return ok(await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: code.devCode, terms: true, name: 'عميل تحقق ارحبوا' })); };
    let customer, templates, paidEvent;

    assert.ok(require.resolve('express').startsWith(path.join(root, 'node_modules')));
    if (fs.existsSync(path.join(root, 'validation/original-baseline.json'))) await test('original Inviteline tracked files and original configuration are unchanged', () => {
      const baseline = JSON.parse(fs.readFileSync(path.join(root, 'validation/original-baseline.json')));
      for (const [file, hash] of Object.entries(baseline.files)) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(baseline.root,file))).digest('hex'), hash, file);
    });
    else console.log('  SKIP original-file comparison: standalone checkout has no original Inviteline baseline');
    await test('all approved vendors and seven categories match the captured production catalogue', async () => {
      const config = ok(await call('public','GET','/api/config'));
      assert.equal(config.vendors.length, reference.config.vendors.length);
      const fields = ['name','phone','city','category','price_from','price_to','calc','packages'];
      for (const vendor of reference.config.vendors) { const local = config.vendors.find(v => v.phone === vendor.phone); assert.ok(local); for (const k of fields) assert.deepEqual(local[k], vendor[k], vendor.name + ':' + k); }
      const services = ok(await call('public','GET','/api/services')); assert.equal(services.length,7);
      for (const service of reference.services) assert.equal(services.find(s=>s.slug===service.slug).offers,service.offers,service.slug);
    });
    await test('all 22 public offer prices and specifications match the approved default quotes', async () => {
      for (const [slug, comparison] of Object.entries(reference.comparisons)) {
        const local = ok(await call('public','POST',`/api/services/${slug}/compare`,{}));
        assert.equal(local.offers.length,comparison.offers.length,slug);
        for (const offer of comparison.offers) {
          const actual = local.offers.find(o=>o.title===offer.title && o.provider.name===offer.provider.name);
          assert.ok(actual,offer.title); assert.deepEqual(actual.quote,offer.quote,slug+':'+offer.title);
          for (const key of ['quality','pricing_model','terms','cancellation','lead_days','deposit_pct','cities','min_qty','max_qty']) assert.deepEqual(actual[key],offer[key],key);
        }
      }
    });
    await test('approved card model, media inventory and bundle are reconciled', async () => {
      const cards = ok(await call('public','GET','/api/card-models')); assert.equal(cards.models.length,1); assert.equal(cards.models[0].title,reference.cards.models[0].title);
      assert.deepEqual(cards.models[0].tiers,reference.cards.models[0].tiers);
      assert.equal((await db.one('SELECT count(*)::int n FROM media_assets')).n,reference.media.length);
      const packages = ok(await call('public','GET','/api/packages')); assert.equal(packages.length,1); assert.equal(packages[0].total,reference.packages[0].total);
    });
    await test('seasonal dates, city fees, quantity options, add-ons and unavailable offers match production samples', async () => {
      assert.equal(reference.quoteSamples.length,14);
      for (const sample of reference.quoteSamples) {
        const actual = ok(await call('public','POST',`/api/services/${sample.service}/compare`,sample.body));
        for (const expected of sample.response.offers) {
          const offer = actual.offers.find(o=>o.title===expected.title && o.provider.name===expected.provider.name);
          assert.ok(offer); assert.deepEqual(offer.quote,expected.quote,sample.service+':'+sample.label+':'+offer.title);
        }
      }
    });
    await test('reference import is idempotent and creates no synthetic customer accounts or orders', async () => {
      await require('./reconcile-reference')({ db, app });
      assert.equal((await db.one('SELECT count(*)::int n FROM vendors')).n,14);
      for (const table of ['users','events','orders','bookings']) assert.equal((await db.one(`SELECT count(*)::int n FROM ${table}`)).n,0,table);
    });
    await test('registration and authenticated session use the real OTP endpoints with development transport', async () => {
      customer = await signIn('customer','0512345678'); assert.equal(customer.ok,true);
      assert.ok(ok(await call('customer','GET','/api/auth/me')).user);
      await signIn('other','0512345679'); await signIn('admin','0500000001','admin');
    });
    await test('canonical public codes match production despite different local IDs and survive edits', async () => {
      templates = ok(await call('customer','GET','/api/invitation-templates'));
      for (const tpl of reference.templates) assert.equal(templates.find(t=>t.slug===tpl.slug).public_code,'IL'+String(tpl.id).padStart(2,'0'));
      assert.equal(new Set(templates.map(t=>t.public_code)).size,22);
      const royal = templates.find(t=>t.slug==='wedding-royal');
      await db.run('UPDATE invitation_templates SET id=? WHERE id=?',700,royal.id);
      templates = ok(await call('customer','GET','/api/invitation-templates'));
      assert.equal(templates.find(t=>t.id===700).public_code,'IL07','a different internal ID retains the approved public code');
      const id = await db.ins("INSERT INTO invitation_templates(slug,name) VALUES('custom-persistent','تصميم خاص')");
      assert.equal((await db.one('SELECT public_code FROM invitation_templates WHERE id=?',id)).public_code,'IL-CUSTOM-PERSISTENT');
      await db.run('UPDATE invitation_templates SET name=? WHERE id=?','اسم موحد',id);
      await assert.rejects(db.run('UPDATE invitation_templates SET public_code=? WHERE id=?','CHANGED',id),/immutable/);
      await assert.rejects(db.run("INSERT INTO invitation_templates(slug,name,public_code) VALUES('other-code','آخر','IL01')"));
    });
    await test('disabled free package has no zero-price quote, checkout action or legacy promotional card', async () => {
      await db.run("INSERT INTO articles(type,slug,title,excerpt,content,cta_url) VALUES('service','legacy-free','الباقة المجانية للمناسبات الصغيرة','قديمة','قديمة','/checkout?plan=free')");
      const config = ok(await call('customer','GET','/api/config')); assert.equal(config.freePackage.available,false);
      assert.equal((await call('customer','GET','/api/quote?plan=free&invites=50')).status,400);
      assert.equal((await call('customer','POST','/api/events',{title:'مجاني',date:'2027-12-12',plan:'free',invites:50})).status,400);
      const html = ok(await call('public','GET','/category/e-invitations')); const at = html.indexOf('الباقة المجانية للمناسبات الصغيرة'); assert.equal(at, -1, html.slice(Math.max(0,at-150),at+350));
      assert.equal((await call('public','GET','/services/legacy-free')).status,302);
    });
    await test('invitation quote validation and approved plan pricing agree with checkout', async () => {
      for (const [plan,total] of [['whatsapp',70],['qr_whatsapp',90],['system',25]]) assert.equal(ok(await call('customer','GET',`/api/quote?plan=${plan}&invites=50`)).total,total);
      for (const value of ['NaN','Infinity','-1','1.5','100001']) assert.equal((await call('customer','GET','/api/quote?invites='+value)).status,400,value);
      assert.equal(ok(await call('customer','GET','/api/quote?plan=qr_whatsapp&invites=10')).invites,50);
    });
    await test('service selection creates an unpaid event, persistent selected design code and trackable order', async () => {
      const tpl = templates.find(t=>t.slug==='wedding-royal');
      paidEvent = ok(await call('customer','POST','/api/events',{title:'حفل تحقق',host_names:'أحمد ونورة',date:'2027-12-12',venue:'قاعة الرياض',plan:'qr_whatsapp',invites:50,template_id:tpl.id}));
      assert.equal(paidEvent.total,90); assert.equal(paidEvent.paid,false);
      const event = await db.one('SELECT * FROM events WHERE id=?',paidEvent.id); assert.equal(event.template_code,'#IL07');
      assert.ok(await db.one('SELECT ref FROM cases WHERE order_id=?',paidEvent.orderId));
    });
    await test('invitation customization is persisted and isolated from another customer', async () => {
      const draft = ok(await call('customer','POST',`/api/events/${paidEvent.id}/invitations`,{templateId:templates[0].id}));
      ok(await call('customer','PUT',`/api/invitation-versions/${draft.versionId}`,{content:{title:'دعوتنا المخصصة',palette:'emerald'},rev:0}));
      const detail = ok(await call('customer','GET',`/api/invitation-versions/${draft.versionId}`)); assert.equal(detail.version.content.title,'دعوتنا المخصصة');
      assert.equal((await call('other','GET',`/api/invitation-versions/${draft.versionId}`)).status,404);
    });
    await test('sandbox payment settles the order once, preserves the total, and tracking verifies the phone', async () => {
      assert.equal((await call('other','POST',`/api/orders/${paidEvent.orderId}/pay`,{})).status,404);
      assert.equal(ok(await call('customer','POST',`/api/orders/${paidEvent.orderId}/pay`,{})).paid,true);
      assert.equal(ok(await call('customer','POST',`/api/orders/${paidEvent.orderId}/pay`,{})).paid,true);
      const order = ok(await call('customer','GET',`/api/orders/${paidEvent.orderId}`)); assert.equal(order.status,'paid'); assert.equal(order.amount,90);
      const tracking = await db.one('SELECT ref FROM cases WHERE order_id=?',paidEvent.orderId);
      ok(await call('public','POST','/api/track',{ref:tracking.ref,phone:'0512345678'}));
      assert.equal((await call('public','POST','/api/track',{ref:tracking.ref,phone:'0512345679'})).status,404);
    });
    await test('shopping cart uses server repricing and refuses stale totals before booking', async () => {
      const comparison = ok(await call('customer','POST','/api/services/flowers/compare',{})); const offer = comparison.offers[0];
      const item = {offerId:offer.id,inputs:offer.quote.inputs,total:offer.quote.total};
      assert.equal(ok(await call('customer','POST','/api/cart/validate',{items:[item]})).changed,false);
      assert.equal(ok(await call('customer','POST','/api/cart/validate',{items:[{...item,total:1}]})).changed,true);
      const booking = ok(await call('customer','POST','/api/bookings',{acceptTerms:true,customer:{name:'عميل تحقق',phone:'0512345678',city:'الرياض',date:'2027-12-12'},items:[{...item,expected:item.total}]}));
      assert.ok(booking.id && booking.ref); assert.equal(booking.total,item.total);
      assert.equal((await db.one('SELECT count(*)::int n FROM booking_items WHERE booking_id=?',booking.id)).n,1);
    });
    await test('card model names are normalized and duplicate API/DB writes are refused', async () => {
      const sid = (await db.one("SELECT id FROM services WHERE slug='wedding-cards'")).id, pid = (await db.one("SELECT id FROM providers WHERE kind='platform'")).id;
      const body = {service_id:sid,provider_id:pid,title:'  كرت   ملكي cm123456  ',format:'printed',tiers:[{from:50,price:10}]};
      const created = ok(await call('admin','POST','/api/admin/card-models',body));
      assert.equal((await db.one('SELECT title FROM card_models WHERE id=?',created.id)).title,'كرت ملكي');
      assert.equal((await call('admin','POST','/api/admin/card-models',{...body,title:'كرت ملكي'})).status,409);
      await assert.rejects(db.run("INSERT INTO card_models(service_id,provider_id,title,format,tiers) VALUES(?,?,'كرت ملكي','printed','[]')",sid,pid));
      await assert.rejects(db.run("INSERT INTO card_models(service_id,provider_id,title,format,tiers) VALUES(?,?,'  كرت   ملكي cm111  ','printed','[]')",sid,pid));
      assert.equal((await call('customer','POST','/api/admin/card-models',body)).status,401);
    });
    await test('free eligibility reflects configured capacity and concurrent creation allows one event only', async () => {
      await db.upsert('settings','freeEnabled','1'); await db.upsert('settings','freeMax','25');
      let config = ok(await call('customer','GET','/api/config')); assert.equal(config.freePackage.eligible,true); assert.equal(config.freePackage.maxInvites,25); assert.ok(config.freePackage.conditions.includes('25'));
      const body = {title:'مناسبة مجانية',date:'2027-12-12',plan:'free',invites:50};
      const responses = await Promise.all([call('customer','POST','/api/events',body),call('customer','POST','/api/events',body)]);
      assert.deepEqual(responses.map(r=>r.status).sort(),[200,400]);
      const userId = (await db.one("SELECT id FROM users WHERE phone='966512345678'")).id;
      assert.equal((await db.one("SELECT count(*)::int n FROM events WHERE user_id=? AND plan='free'",userId)).n,1);
      config = ok(await call('customer','GET','/api/config')); assert.equal(config.freePackage.eligible,false); assert.equal(config.freePackage.used,true);
      assert.equal((await call('customer','GET','/api/quote?plan=free&invites=25')).status,400);
    });
    await test('foreign keys and event/order consistency remain valid after the journey', async () => {
      assert.deepEqual(await db.q('SELECT e.id FROM events e LEFT JOIN orders o ON o.event_id=e.id WHERE o.id IS NULL'),[]);
      assert.deepEqual(await db.q('SELECT id FROM orders WHERE amount<0 OR invites<1'),[]);
      const caseRow = await db.one('SELECT id FROM cases WHERE order_id=?',paidEvent.orderId); assert.ok(caseRow.id);
      await assert.rejects(db.run('INSERT INTO events(user_id,title) VALUES(-999,?)','يتيم'));
    });
    await test('logout ends the customer session and private pages redirect to sign-in', async () => {
      ok(await call('customer','POST','/api/auth/logout',{role:'all'}));
      assert.equal(ok(await call('customer','GET','/api/auth/me')).user,null);
      assert.equal((await call('customer','GET','/dashboard')).status,302);
    });
    console.log(`\n${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`);
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); }
    if (db) await db.close(); await ndb.stop(); fs.rmSync(directory,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
