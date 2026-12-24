'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
module.exports=async(base,cookie)=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'arrhibo-demo-browser-')),output=path.join(__dirname,'../validation/browser');fs.mkdirSync(output,{recursive:true});
  const pause=ms=>new Promise(r=>setTimeout(r,ms));let ws,chrome;
  try {
    chrome=spawn(process.env.CHROME_PATH||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':'/usr/bin/google-chrome'),['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
    const active=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!fs.existsSync(active);i++)await pause(100);assert.ok(fs.existsSync(active),'Chrome unavailable');
    const port=fs.readFileSync(active,'utf8').split('\n')[0],targets=await(await fetch('http://127.0.0.1:'+port+'/json')).json();ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});
    let id=0;const pending=new Map(),errors=[];
    ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(m.error):p.resolve(m.result);}}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);});
    const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>reject(Error('CDP timeout '+method)),15000);pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}));});
    const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
    const wait=async expression=>{for(let i=0;i<100;i++){if(await evaluate(expression))return;await pause(100);}throw Error('UI wait failed: '+expression);};
    const goto=async route=>{await send('Page.navigate',{url:base+route});await wait(`location.pathname===${JSON.stringify(route)}&&document.readyState==='complete'&&!!document.querySelector('.demo-bar')`);};
    await send('Page.enable');await send('Runtime.enable');await send('Network.enable');
    await send('Network.setCookie',{name:'sid',value:cookie.split('=')[1],url:base,httpOnly:true,sameSite:'Lax'});
    await goto('/admin');
    await evaluate(`localStorage.setItem('il_cart','REAL-CART-SENTINEL');document.querySelector('.demo-bar input').checked=true;document.querySelector('[data-demo-switch]').click()`);
    await wait("location.pathname==='/'&&document.querySelector('script[data-demo=\"1\"]')&&!!document.querySelector('.demo-bar')");
    assert.equal(await evaluate("document.querySelector('.demo-bar select').value"),'customer');assert.equal(await evaluate("localStorage.getItem('il_cart')"),null);
    await evaluate("localStorage.setItem('il_cart','[]')");
    for(const width of [320,390,768,1440]){
      await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<768});await goto('/checkout');
      await wait("!!document.querySelector('#app form')||!document.body.innerText.includes('جاري التحميل…')");
      const size=await evaluate('({w:innerWidth,s:document.documentElement.scrollWidth})');assert.ok(size.s<=size.w+1,'Demo overflows at '+width+': '+size.s);
      if(width===390){const shot=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(output,'demo-390.png'),Buffer.from(shot.data,'base64'));}
    }
    await evaluate("document.querySelector('.demo-bar select').value='vendor';document.querySelector('[data-demo-switch]').click()");await wait("location.pathname==='/vendor'&&!!document.querySelector('.demo-bar')");assert.equal(await evaluate("document.querySelector('.demo-bar select').value"),'vendor');
    await evaluate("document.querySelector('.demo-bar select').value='admin';document.querySelector('[data-demo-switch]').click()");await wait("location.pathname==='/admin'&&!!document.querySelector('.demo-bar')");
    await evaluate("document.querySelector('[data-demo-exit]').click()");await wait("location.pathname==='/admin'&&!!document.querySelector('script[data-demo=\"0\"]')&&!!document.querySelector('.demo-bar')");
    assert.equal(await evaluate("localStorage.getItem('il_cart')"),'REAL-CART-SENTINEL');assert.equal(await evaluate("!!document.querySelector('[data-demo-exit]')"),false);assert.deepEqual(errors,[]);
    await evaluate("window.confirm=()=>true;document.querySelector('[data-demo-reset]').click()");
    await wait("document.querySelector('.demo-bar [role=status]').textContent.includes('حُذفت')");
    assert.equal(await evaluate("localStorage.getItem('il_cart')"),'REAL-CART-SENTINEL','cleanup from real admin must preserve real cart');
    await fetch(base+'/api/demo/switch',{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify({role:'customer'})});
    let restarted=false;for(let i=0;i<120;i++){await pause(250);const r=await fetch(base+'/api/events',{headers:{cookie}});if(r.ok){restarted=true;break;}}assert.ok(restarted,'sandbox restart after UI cleanup');
    await goto('/');await evaluate("document.querySelector('[data-demo-exit]').click()");await wait("location.pathname==='/admin'&&!!document.querySelector('script[data-demo=\"0\"]')");
    return {widths:[320,390,768,1440],roles:['customer','vendor','admin'],realCartPreserved:true,javascriptErrors:errors};
  } finally {if(ws)ws.close();if(chrome)chrome.kill();}
};
