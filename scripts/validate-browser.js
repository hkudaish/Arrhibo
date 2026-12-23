'use strict';
// Real Chrome + real local HTTP endpoints + a fresh embedded database; providers remain sandboxed.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
for (const key of Object.keys(process.env)) if (/DATABASE|NETLIFY_DB|RESEND|EMAIL_FROM|WHATSAPP|TWILIO|GOOGLE|PAYMENT|MOYASAR|MEDIA_S3|ADMIN_|TURNSTILE/i.test(key)) delete process.env[key];
Object.assign(process.env, { NODE_ENV:'test', ARRHIBO_EMBEDDED_DB:'1', ADMIN_PHONES:'0500000001', OTP_IP_HOUR:'1000', OTP_RESEND_SEC:'1', DISPATCH_SANDBOX:'1', PAYMENT_MODE:'demo', APP_SECRET:'arrhibo-browser-test' });
const root = path.resolve(__dirname,'..'), output = path.join(root,'validation/browser'); fs.mkdirSync(output,{recursive:true});
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
const results=[], problems=[];
const pass = name => { results.push({name,status:'passed'}); console.log('PASS '+name); };
(async()=>{
  const { NetlifyDB } = await import('@netlify/database-dev');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'arrhibo-browser-db-')), profile=fs.mkdtempSync(path.join(os.tmpdir(),'arrhibo-browser-profile-'));
  const ndb=new NetlifyDB({directory}); let server,db,ws,chrome,send;
  try {
    process.env.NETLIFY_DB_URL=await ndb.start(); await ndb.applyMigrations(path.join(root,'netlify/database/migrations'));
    db=require('../db');const app=require('../server');await require('./reconcile-reference')({db,app});
    server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const base=`http://127.0.0.1:${server.address().port}`;
    chrome=spawn(process.env.CHROME_PATH || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome'),['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{windowsHide:true,stdio:'ignore'});
    const active=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!fs.existsSync(active);i++)await pause(100);
    if(!fs.existsSync(active))throw new Error('Chrome did not expose its test debugging endpoint');
    const port=fs.readFileSync(active,'utf8').split('\n')[0];const targets=await(await fetch(`http://127.0.0.1:${port}/json`)).json();
    ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
    let id=0;const pending=new Map();
    ws.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id){const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(m.error):p.resolve(m.result);}}else if(m.method==='Runtime.exceptionThrown')problems.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);else if(m.method==='Network.responseReceived'&&m.params.response.url.startsWith(base)&&m.params.response.status>=500)problems.push(`${m.params.response.status} ${m.params.response.url.replace(base,'')}`);});
    send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(new Error('CDP timeout: '+method));},20000);pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}));});
    const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
    const wait=async expression=>{for(let i=0;i<80;i++){if(await evaluate(expression))return;await pause(100);}throw new Error('UI did not reach expected state: '+expression);};
    const goto=async route=>{await send('Page.navigate',{url:base+route});await wait(`document.readyState==='complete'&&location.pathname===${JSON.stringify(route.split('?')[0])}`);await pause(350);};
    const click=selector=>evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Missing control');el.click();return true})()`);
    const fill=(selector,value)=>evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Missing field');el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    const submit=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).requestSubmit()`);
    const shot=async name=>{const r=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(output,name+'.png'),Buffer.from(r.data,'base64'));};
    await send('Page.enable');await send('Runtime.enable');await send('Network.enable');
    await send('Page.addScriptToEvaluateOnNewDocument',{source:"try{localStorage.setItem('theme','light')}catch{}"});
    for(const width of [320,390,768,1024,1440]){
      await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<800});
      for(const route of ['/','/designs','/checkout','/category/e-invitations','/cart']){
        await goto(route);await wait("!document.body.innerText.includes('جاري التحميل…')");
        const size=await evaluate('({width:innerWidth,content:document.documentElement.scrollWidth})');assert.ok(size.content<=size.width+1,`${route} overflows at ${width}: ${size.content}`);
      }
      await goto('/');
      if(width===390||width===1440)await shot('home-'+width);
      if(width<1101){
        await click('.menu-toggle');assert.equal(await evaluate("document.querySelector('.menu-toggle').getAttribute('aria-expanded')"),'true');
        assert.ok(await evaluate("document.querySelector('#main-nav').getBoundingClientRect().height>100"));
        if(width===390)await shot('menu-390');
        await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
        assert.equal(await evaluate("document.querySelector('.menu-toggle').getAttribute('aria-expanded')"),'false');
        assert.equal(await evaluate("document.activeElement.classList.contains('menu-toggle')"),true);
      }
      pass('responsive pages and keyboard menu at '+width+'px');
    }
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await goto('/host/login');await wait("!!document.querySelector('#otp [name=phone]')");await fill('#otp [name=phone]','0512345688');await submit('#otp form');
    await wait("!!document.querySelector('#otp [name=code]')");await submit('#otp form');await wait("!!document.querySelector('#otp [name=name]')");
    await fill('#otp [name=name]','عميل اختبار المتصفح');await click('#otp [name=terms]');await submit('#otp form');await wait("location.pathname==='/dashboard'");
    assert.ok(await evaluate("api('/api/auth/me').then(r=>!!r.user)"));await wait("!!document.querySelector('[data-logout]')");assert.ok(await evaluate("document.querySelector('.nav').getBoundingClientRect().height<=120"),'signed-in mobile header stays compact');pass('registration and authenticated customer dashboard through the UI');
    await wait("!!document.querySelector('[data-logout]')");await click('[data-logout]');await wait("location.pathname==='/'");
    await goto('/host/login');await wait("!!document.querySelector('#otp [name=phone]')");await fill('#otp [name=phone]','0512345688');await submit('#otp form');await wait("!!document.querySelector('#otp [name=code]')");await submit('#otp form');await wait("location.pathname==='/dashboard'");pass('logout and returning-customer login through the UI');
    await goto('/designs');await wait("document.querySelectorAll('#gal .tplcard').length>0");await click('[data-o="private"]');assert.equal(await evaluate("document.querySelectorAll('#gal .tplcard').length"),14);
    await click('[data-c="wedding"]');assert.equal(await evaluate("document.querySelectorAll('#gal .tplcard').length"),6);
    await click('[data-o="event"]');assert.equal(await evaluate("document.querySelectorAll('#gal .tplcard').length"),8);
    await click('[data-o="private"]');await click('#gal [data-open="0"]');await wait("!document.querySelector('.lb').hidden");await click('.lb [data-use]');
    await wait("location.pathname==='/checkout'&&!!document.querySelector('#frm [data-f=title]')");pass('gallery filters, enlarged preview and selected design reaching checkout');
    for(const [key,value] of Object.entries({title:'حفل اختبار المتصفح',host_names:'أحمد ونورة',date:'2027-12-12',venue:'قاعة الرياض',message:'يسعدنا حضوركم'}))await fill(`#frm [data-f="${key}"]`,value);
    await shot('checkout-390');await click('#go');await wait("!!document.querySelector('#card')");await click('#card');await wait("location.pathname==='/dashboard'");
    const events=await evaluate("api('/api/events')"),event=events.find(e=>e.title==='حفل اختبار المتصفح');assert.ok(event&&event.paid===1);assert.equal(event.template_code,'#IL01');pass('checkout and sandbox payment through the UI');
    await goto('/design/'+event.id);await wait("!!document.querySelector('#frm [data-k=title]')");await fill('#frm [data-k=title]','دعوتنا بعد التخصيص');await click('#save');await wait("document.querySelector('#prev')?.innerText.includes('دعوتنا بعد التخصيص')");
    await click('#submit');await wait("document.querySelector('#app')?.innerText.includes('قيد المراجعة')");
    const drafts=await evaluate(`api('/api/events/${event.id}/invitations')`),version=drafts.invitations[0].versions.at(-1).id;
    let adminCookie='';const adminApi=async(route,body)=>{const response=await fetch(base+route,{method:'POST',headers:{'content-type':'application/json',cookie:adminCookie},body:JSON.stringify(body)});if(response.headers.getSetCookie().length)adminCookie=response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;};
    const code=await adminApi('/api/otp/request',{phone:'0500000001',purpose:'admin'});await adminApi('/api/otp/verify',{phone:'0500000001',purpose:'admin',code:code.devCode,terms:true});
    await adminApi(`/api/invitation-versions/${version}/review`,{action:'start'});await adminApi(`/api/invitation-versions/${version}/review`,{action:'send'});
    await goto('/design/'+event.id);await wait("!!document.querySelector('#approve')");await click('#ok');await click('#approve');await wait("document.querySelector('#app')?.innerText.includes('هذا هو التصميم المعتمد')");pass('customization, review submission and customer approval through the UI');
    await goto('/category/flowers');await wait("!!document.querySelector('#ofbox [data-add]')");await click('#ofbox [data-add]');await goto('/cart');await wait("!!document.querySelector('#bk')");
    for(const [name,value] of Object.entries({name:'عميل اختبار المتصفح',phone:'0512345688',city:'الرياض',date:'2027-12-12'}))await fill(`#bk [name="${name}"]`,value);
    await click('#bk [name=terms]');await shot('cart-390');await submit('#bk');await wait("!!document.querySelector('#cartbox .done')");
    const ref=await evaluate("document.querySelector('#cartbox .done b[dir=ltr]').textContent");assert.match(ref,/^ARB-/);pass('marketplace selection, shopping cart, terms and confirmed booking through the UI');
    await goto('/track');await fill('#tf [name=ref]',ref);await fill('#tf [name=phone]','0512345688');await submit('#tf');await wait("document.querySelector('#tres').innerText.length>30");await shot('tracking-390');pass('order tracking through the UI');
    await goto('/checkout?plan=free');await wait("document.querySelector('#app').innerText.includes('غير متاحة')");assert.equal(await evaluate("!!document.querySelector('#go')"),false);pass('disabled free package displays an explanation and available-package link');
    await goto('/?lang=en');await wait("document.documentElement.lang==='en'&&document.querySelector('.menu-toggle').getAttribute('aria-label')==='Main menu'");
    await click('.menu-toggle');assert.equal(await evaluate("document.querySelector('#main-nav').getAttribute('aria-label')"),'Main navigation');
    await goto('/checkout?plan=free');await wait("document.querySelector('#app').innerText.includes('View available packages')");pass('English mobile navigation and unavailable-package messaging');
    assert.deepEqual(problems,[]);pass('no uncaught JavaScript exceptions or local HTTP 5xx responses');
  }catch(error){process.exitCode=1;results.push({name:error.message,status:'failed'});console.error(error.stack);}
  finally{
    fs.writeFileSync(path.join(root,'validation/browser-results.json'),JSON.stringify({at:new Date().toISOString(),mode:'Chrome on isolated local database; sandbox payment and delivery',results,problems},null,2));
    if(send)try{await send('Browser.close');}catch{}if(ws)ws.close();if(chrome)chrome.kill();
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}if(db)await db.close();await ndb.stop();
    // Temporary directories belong to this invocation; never touch either app's persisted database.
    for(const directoryToRemove of [directory,profile]){const resolved=path.resolve(directoryToRemove);if(resolved.startsWith(path.resolve(os.tmpdir())+path.sep))try{fs.rmSync(resolved,{recursive:true,force:true});}catch{}}
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
