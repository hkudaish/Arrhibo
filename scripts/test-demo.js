'use strict';
process.env.APP_SECRET ||= 'arrhibo-demo-acceptance-only';
process.env.ADMIN_PHONES = '0500000011'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.ARRHIBO_EMBEDDED_DB = '1';
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const root = path.join(__dirname,'..');
let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log('  ok  ', name); };
const port = () => new Promise(resolve => { const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));}); });
(async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arrhibo-demo-test-'));let main;
  if (process.env.ARRHIBO_DEMO_NATIVE_TEST === '1') {
    const url=process.env.TEST_DATABASE_URL;
    if(!url || !/^\/arrhiboo_demo_test_[a-z0-9_]+$/.test(new URL(url).pathname)) throw Error('Native acceptance requires a fresh disposable arrhiboo_demo_test_* database');
    const client=new (require('pg').Client)({connectionString:url});await client.connect();
    try {assert.equal((await client.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'")).rows[0].n,0,'native test DB must be empty');for(const file of fs.readdirSync(path.join(root,'netlify/database/migrations')).filter(f=>f.endsWith('.sql')).sort()) await client.query(fs.readFileSync(path.join(root,'netlify/database/migrations',file),'utf8'));}finally{await client.end();}
    process.env.DATABASE_URL=url;delete process.env.NETLIFY_DB_URL;main={stop:async()=>{}};
  } else {
    const {NetlifyDB}=await import('@netlify/database-dev');main=new NetlifyDB({directory:path.join(dir,'real')});
    process.env.NETLIFY_DB_URL=await main.start();await main.applyMigrations(path.join(root,'netlify/database/migrations'));
  }
  let demo, server, db;
  try {

    process.env.ARRHIBO_DEMO_SECRET=require('node:crypto').randomBytes(32).toString('hex'); const demoPort=await port();
    process.env.ARRHIBO_DEMO_URL='http://127.0.0.1:'+demoPort;
    demo=await require('./demo-runner')({directory:path.join(dir,'demo'),port:demoPort});
    db=require('../db'); const app=require('../server'); server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const base='http://127.0.0.1:'+server.address().port, jars={};
    async function call(who,method,url,body,headers={}) {const r=await fetch(base+url,{method,headers:{'content-type':'application/json',cookie:jars[who]||'',...headers},body:body===undefined?undefined:JSON.stringify(body)});if(r.headers.getSetCookie().length)jars[who]=r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');const text=await r.text();let j;try{j=JSON.parse(text);}catch{j=text;}return{s:r.status,j};}
    const ok=(r,status=200)=>{assert.equal(r.s,status,JSON.stringify(r.j));return r.j;};
    async function signIn(who,phone,purpose,extra={}){const c=ok(await call(who,'POST','/api/otp/request',{phone,purpose}));ok(await call(who,'POST','/api/otp/verify',{phone,purpose,code:c.devCode,terms:true,...extra}));}
    await signIn('admin','0500000011','admin'); const realCookie=jars.admin;
    await signIn('customer','0511000001','host',{name:'REAL CUSTOMER SENTINEL'});
    ok(await call('admin','POST','/api/admin/admins',{phone:'0522000001',name:'مشرف',role:'supervisor'}));await signIn('supervisor','0522000001','admin');
    await check('only the system administrator can activate, reset or bypass payment',async()=>{
      for(const who of ['anon','customer','supervisor']) for(const action of ['switch','reset']) assert.ok([401,403].includes((await call(who,'POST','/api/demo/'+action,{role:'customer',bypass:true,confirm:'DELETE_DEMO_ONLY'})).s));
      ok(await call('admin','POST','/api/demo/switch',{role:'root',bypass:true}),400);ok(await call('admin','POST','/api/demo/switch',{role:'customer',bypass:'true'}),400);
      ok(await call('admin','POST','/api/demo/switch',{role:'customer'},{origin:'https://evil.invalid'}),403);
      const direct=await fetch(process.env.ARRHIBO_DEMO_URL+'/api/events',{headers:{'x-arrhibo-demo-role':'admin','x-arrhibo-demo-owner':'1'}});assert.equal(direct.status,401);
    });
    const snapshot=async()=>{const tables=await db.q("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('sessions','demo_sessions') ORDER BY tablename");const result={};for(const t of tables){const name='"'+t.tablename.replace(/"/g,'""')+'"';result[t.tablename]=await db.q(`SELECT row_to_json(t)::text AS row FROM ${name} t ORDER BY row_to_json(t)::text`);}return result;};
    await check('real-session MFA is enforced for switches and cleanup while exit always remains available',async()=>{
      const enrolled=ok(await call('admin','POST','/api/admin/mfa/enroll',{}));
      const code=require('../modules/access/mfa').totp(enrolled.secret);
      const confirmed=ok(await call('admin','POST','/api/admin/mfa/confirm',{code}));
      ok(await call('admin','PUT','/api/admin/mfa/config',{enforce:true}));
      const token=require('node:crypto').createHash('sha256').update(realCookie.split('=')[1]).digest('hex');
      await db.run('UPDATE sessions SET mfa_at=NULL WHERE token=?',token);
      ok(await call('admin','POST','/api/demo/switch',{role:'customer'}),403);
      ok(await call('admin','POST','/api/demo/mfa',{recovery:confirmed.recoveryCodes[0]}));
      ok(await call('admin','POST','/api/demo/switch',{role:'customer'}));
      await db.run('UPDATE sessions SET mfa_at=NULL WHERE token=?',token);
      ok(await call('admin','POST','/api/demo/switch',{role:'vendor'}),403);ok(await call('admin','POST','/api/demo/reset',{confirm:'DELETE_DEMO_ONLY'}),403);
      ok(await call('admin','POST','/api/demo/exit',{}));
      ok(await call('admin','POST','/api/demo/mfa',{recovery:confirmed.recoveryCodes[1]}));
      ok(await call('admin','PUT','/api/admin/mfa/config',{enforce:false}));ok(await call('admin','POST','/api/admin/mfa/disable',{}));
    });
    const before=await snapshot();let event,order,version;
    await check('network backstop blocks real email, payment and HTTP calls even with configured credentials',async()=>{
      const {execFileSync}=require('node:child_process');
      const script="const assert=require('node:assert/strict');require('./modules/demo/network')();(async()=>{await assert.rejects(fetch('https://api.moyasar.com/v1/payments'),{code:'DEMO_EXTERNAL_NETWORK_DISABLED'});assert.throws(()=>require('https').request('https://example.invalid'),{code:'DEMO_EXTERNAL_NETWORK_DISABLED'});assert.throws(()=>require('http').get('http://127.0.0.1:9'),{code:'DEMO_EXTERNAL_NETWORK_DISABLED'});const mail=require('./modules/dispatch/providers/resend')({RESEND_API_KEY:'configured-test-key',EMAIL_FROM:'demo@example.invalid'});assert.equal(await mail.configured(),true);await assert.rejects(mail.send({to:'nobody@example.invalid',ref:'test'}));console.log('blocked');})().catch(e=>{console.error(e);process.exitCode=1;});";
      assert.match(execFileSync(process.execPath,['-e',script],{cwd:root,encoding:'utf8',windowsHide:true}),/blocked/);
    });
    await check('customer role uses the real UI and cannot access administrative or vendor data',async()=>{
      ok(await call('admin','POST','/api/demo/switch',{role:'customer',bypass:false}));const me=ok(await call('admin','GET','/api/auth/me'));assert.ok(me.user);assert.equal(me.admin,null);assert.equal(me.vendor,null);assert.match(me.user.name,/تجريبي/);
      assert.ok([401,403].includes((await call('admin','GET','/api/admin/overview')).s));assert.equal((await call('admin','GET','/api/vendor/account')).s,401);
      assert.match(ok(await call('admin','GET','/checkout')),/data-demo="1"/);
      assert.equal((await call('admin','GET','/api/events',undefined,{'x-arrhibo-mode':'0'})).s,409);
      ok(await call('admin','POST','/api/otp/request',{phone:'0511000001',purpose:'host'}),403);
    });
    await check('paid invitation remains unpaid without the server-authorized optional bypass',async()=>{
      const result=ok(await call('admin','POST','/api/events',{title:'DEMO invitation',host_names:'ضيف تجريبي',date:'2027-03-04',venue:'قاعة تجريبية',plan:'qr_whatsapp',invites:50}));event=result.id;order=result.orderId;assert.ok(order);assert.equal(result.paid,false);
      ok(await call('admin','POST',`/api/orders/${order}/pay`,{bypass:true}),402);
      ok(await call('admin','POST',`/api/orders/${order}/pay`,{}, {'x-arrhibo-demo-bypass':'1'}),402);
      ok(await call('admin','POST','/api/demo/switch',{role:'customer',bypass:true}));assert.equal(ok(await call('admin','POST',`/api/orders/${order}/pay`,{})).paid,true);
    });
    await check('invitation customization, staff review and customer approval use the production workflow',async()=>{
      const templates=ok(await call('admin','GET','/api/invitation-templates'));const created=ok(await call('admin','POST',`/api/events/${event}/invitations`,{templateId:templates[0].id}));version=created.versionId;
      ok(await call('admin','PUT',`/api/invitation-versions/${version}`,{content:{title:'دعوة محاكاة مكتملة',venue:'قاعة الاختبار'}}));
      ok(await call('admin','POST',`/api/invitation-versions/${version}/submit`,{}));
      ok(await call('admin','POST','/api/demo/switch',{role:'admin'}));
      ok(await call('admin','POST',`/api/invitation-versions/${version}/review`,{action:'start'}));ok(await call('admin','POST',`/api/invitation-versions/${version}/review`,{action:'send'}));
      ok(await call('admin','POST','/api/demo/switch',{role:'customer'}));const detail=ok(await call('admin','GET',`/api/invitation-versions/${version}`));
      ok(await call('admin','POST',`/api/invitation-versions/${version}/decision`,{decision:'approve',shownHash:detail.version.contentHash||detail.version.content_hash||detail.version.hash}));
    });
    await check('vendor persona is approved, has its own UI, and cannot become an administrator',async()=>{
      ok(await call('admin','POST','/api/demo/switch',{role:'vendor'}));const me=ok(await call('admin','GET','/api/auth/me'));assert.ok(me.vendor);assert.equal(me.admin,null);assert.equal(me.user,null);
      assert.equal(ok(await call('admin','GET','/api/vendor/account')).status,'approved');assert.match(ok(await call('admin','GET','/vendor')),/vendor\.js/);
      assert.ok([401,403].includes((await call('admin','GET','/api/admin/overview')).s));
    });
    await check('vendor creates and prices an offer, administrator reviews it, and customer can book it',async()=>{
      const catalogue=ok(await call('admin','GET','/api/vendor/offers')), service=catalogue.services.find(s=>s.name.includes('إلكترون'));
      assert.ok(service,'electronic invitations service');
      const offer=ok(await call('admin','POST','/api/vendor/offers',{service_id:service.id,title:'عرض محاكاة للدعوات',rules:{'design.still':120,names:2}}));
      ok(await call('admin','PUT',`/api/vendor/offers/${offer.id}`,{title:'عرض محاكاة للدعوات',rules:{'design.still':150,names:2}}));
      ok(await call('admin','POST','/api/demo/switch',{role:'admin'}));ok(await call('admin','POST',`/api/admin/offers/${offer.id}/status`,{status:'approved'}));
      ok(await call('admin','POST','/api/demo/switch',{role:'customer'}));
      const me=ok(await call('admin','GET','/api/auth/me'));
      const compared=ok(await call('admin','POST','/api/services/e-invitations/compare',{inputs:{q:{names:0},o:{design:'still'}}}));
      const selected=compared.offers.find(o=>o.offerId===offer.id||o.id===offer.id);assert.ok(selected,JSON.stringify(compared));
      const total=selected.quote?.total??selected.total;
      const booking=ok(await call('admin','POST','/api/bookings',{customer:{name:me.user.name,phone:me.user.phone,city:'الرياض',date:'2027-03-04'},acceptTerms:true,items:[{offerId:offer.id,inputs:{q:{names:0},o:{design:'still'}},expected:total}]}));
      assert.ok(booking.id);assert.match(booking.ref,/^DEMO-/);
      ok(await call('admin','POST','/api/demo/switch',{role:'vendor'}));assert.ok(ok(await call('admin','GET','/api/vendor/bookings')).some(b=>b.id===booking.id));
      const tasks=ok(await call('admin','GET','/api/vendor/cases')).filter(i=>i.ref===booking.ref);assert.equal(tasks.length,1);
      for(const to of ['ACKNOWLEDGED','IN_PRODUCTION','DELIVERED']) ok(await call('admin','POST','/api/vendor/case-items/'+tasks[0].id+'/move',{to}));
      ok(await call('admin','POST','/api/demo/switch',{role:'customer'}));
      const owned=ok(await call('admin','GET','/api/my/cases')).find(c=>c.ref===booking.ref);assert.ok(owned);
      ok(await call('admin','POST','/api/my/cases/'+owned.id+'/items/'+tasks[0].id+'/accept',{}));
      ok(await call('admin','POST','/api/my/cases/'+owned.id+'/rate',{rating:5,note:'تقييم محاكاة'}));
      assert.equal(ok(await call('admin','GET','/api/my/cases/'+owned.id)).status,'completed');
    });
    await check('invitation guest delivery is simulated, RSVP and gate attendance work without messaging',async()=>{
      ok(await call('admin','POST','/api/demo/switch',{role:'customer'}));
      ok(await call('admin','POST',`/api/events/${event}/guests`,{guests:[{name:'ضيف محاكاة',phone:'0533000002',companions:0}]}));
      const d=ok(await call('admin','GET',`/api/events/${event}/guests`)),guest=d.guests[0];
      const sent=ok(await call('admin','POST',`/api/events/${event}/send-whatsapp`,{}));assert.equal(sent.sent,1);assert.equal(sent.failed,0);
      const pass=ok(await call('admin','GET',`/api/pass/${guest.token}`));assert.ok(pass.design);
      ok(await call('admin','POST',`/api/pass/${guest.token}/rsvp`,{rsvp:'yes'}));
      const scan=ok(await call('admin','POST',`/api/gate/${d.event.gate_token}/scan`,{code:guest.token,count:1}));assert.equal(scan.status,'ok',JSON.stringify(scan));
    });
    await check('electronic invitation reaches customer acceptance, satisfaction and final closure',async()=>{
      const c=ok(await call('admin','GET','/api/my/cases')).find(x=>x.kind==='invitation');assert.ok(c);
      ok(await call('admin','POST','/api/demo/switch',{role:'admin'}));
      let detail;
      for(let i=0;i<40;i++){detail=ok(await call('admin','GET','/api/admin/cases/'+c.id));if(detail.items.find(x=>x.kind==='design')?.stage==='ACCEPTED')break;await new Promise(r=>setTimeout(r,250));}
      assert.equal(detail.items.find(x=>x.kind==='design')?.stage,'ACCEPTED');
      const pending=detail.items.filter(x=>x.stage!=='ACCEPTED');
      for(const item of pending) for(const to of ['IN_PRODUCTION','DELIVERED','QA_PASSED']) ok(await call('admin','POST','/api/admin/case-items/'+item.id+'/move',{to}));
      ok(await call('admin','POST','/api/demo/switch',{role:'customer'}));
      for(const item of pending)ok(await call('admin','POST','/api/my/cases/'+c.id+'/items/'+item.id+'/accept',{}));
      ok(await call('admin','POST','/api/my/cases/'+c.id+'/rate',{rating:5,note:'اكتملت رحلة الدعوة التجريبية'}));
      const closed=ok(await call('admin','GET','/api/my/cases/'+c.id));assert.equal(closed.status,'completed');assert.equal(closed.stage,'CLOSED');
      const me=ok(await call('admin','GET','/api/auth/me'));const tracked=ok(await call('admin','POST','/api/track',{ref:c.ref,phone:me.user.phone}));assert.equal(tracked.status,'completed');
    });
    await check('real business and financial tables remain byte-for-byte unchanged and original admin session survives',async()=>{
      ok(await call('admin','POST','/api/demo/exit',{}));assert.equal(jars.admin,realCookie);const me=ok(await call('admin','GET','/api/auth/me'));assert.equal(me.admin.role,'admin');assert.equal(me.user,null);
      assert.deepEqual(await snapshot(),before);
    });
    if(process.argv.includes('--browser')) await check('Chrome role controls, payment toggle, responsive layout and preservation of real cart',()=>require('./demo-browser.cjs')(base,jars.admin));
    await check('cleanup resets only the marked demo database and it restarts with a fresh catalogue',async()=>{
      ok(await call('admin','POST','/api/demo/switch',{role:'customer'}));ok(await call('admin','POST','/api/demo/reset',{confirm:'wrong'}),400);
      ok(await call('admin','POST','/api/demo/reset',{confirm:'DELETE_DEMO_ONLY'}));
      let ready=false;for(let i=0;i<120;i++){await new Promise(r=>setTimeout(r,250));const result=await call('admin','GET','/api/events');if(result.s===200){assert.deepEqual(result.j,[]);ready=true;break;}}assert.ok(ready,'demo did not restart');
      assert.deepEqual(await snapshot(),before);ok(await call('admin','POST','/api/demo/exit',{}));
    });
    await check('sandbox outage fails closed and the administrator can always return to real administration',async()=>{
      ok(await call('admin','POST','/api/demo/switch',{role:'customer'}));
      await demo.stop();demo=null;
      ok(await call('admin','GET','/api/events'),503);
      const recovery=ok(await call('admin','GET','/admin'),503);assert.match(recovery,/demo-mode.js/);
      ok(await call('admin','POST','/api/demo/exit',{}));
      assert.equal(ok(await call('admin','GET','/api/auth/me')).admin.role,'admin');assert.deepEqual(await snapshot(),before);
    });
    console.log(`${passed} demo acceptance groups passed; two separate databases, no live providers.`);
  } finally {if(server)await new Promise(r=>server.close(r));if(db)await db.close();if(demo)await demo.stop();await main.stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
