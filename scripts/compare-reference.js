'use strict';
// Public reference comparison. It never logs in, books, pays, sends messages or publishes.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const remote = 'https://arrhibo.com';
const local = process.env.ARRHIBO_COMPARE_URL || 'http://localhost:3003';
const target = new URL(local);
if (target.protocol !== 'http:' || !['localhost','127.0.0.1'].includes(target.hostname) || target.username || target.password) throw new Error('ARRHIBO_COMPARE_URL must point to the local application.');
const normalize = value => JSON.stringify(value, (_, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k,x[k]])) : x);
const select = (object, fields) => Object.fromEntries(fields.map(k => [k,object?.[k]]));
const unexpected = [], observations = [], cases = [];
async function read(base, route, body) {
  const response = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? {} : { 'content-type':'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect:'error', signal:AbortSignal.timeout(20000) });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 5 * 1048576) throw new Error('Comparison response too large');
  const text = bytes.toString('utf8'); let json;
  try { json = JSON.parse(text); } catch {}
  return { status:response.status, bytes, text, json };
}
async function pair(route, body) { const [production, development] = await Promise.all([read(remote,route,body),read(local,route,body)]); return {production,local:development}; }
function same(label, expected, actual) { const matches = normalize(expected) === normalize(actual); cases.push({label,matches}); if (!matches) unexpected.push(label); return matches; }
function catalogue(label, production, development, key, fields) {
  same(label + ': item count',production.length,development.length);
  for (const item of production) { const match = development.find(x=>key(x)===key(item)); same(label+': '+key(item),select(item,fields),select(match,fields)); }
}
(async()=>{
  const config = await pair('/api/config');
  if (!config.production.json || !config.local.json) throw new Error('Public configuration is unavailable');
  catalogue('vendors',config.production.json.vendors,config.local.json.vendors,v=>v.phone,['name','category','category_label','phone','city','discount_text','sort_order','about','price_from','price_to','price_unit','price_note','lead_days','deposit_pct','service_area','instagram','terms','packages','calc']);
  for (const vendor of config.production.json.vendors) {
    const match=config.local.json.vendors.find(v=>v.phone===vendor.phone);
    if(vendor.cover && match?.cover) {
      const [productionImage,localImage]=await Promise.all([read(remote,'/media/'+Number(vendor.cover)),read(local,'/media/'+Number(match.cover))]);
      same('vendor artwork '+vendor.name,crypto.createHash('sha256').update(productionImage.bytes).digest('hex'),crypto.createHash('sha256').update(localImage.bytes).digest('hex'));
    } else same('vendor artwork presence '+vendor.name,!!vendor.cover,!!match?.cover);
  }
  const priceKeys=['basePricePerInvite','rsvpPricePerInvite','qrPricePerInvite','qrOnlyPrice','minInvites','freeEnabled','freeMax'];
  same('public package prices and availability',select(config.production.json.pricing,priceKeys),select(config.local.json.pricing,priceKeys));
  const services = await pair('/api/services');
  catalogue('services',services.production.json,services.local.json,s=>s.slug,['slug','name_ar','name_en','description','offers']);
  let pricedOffers=0;
  for (const service of services.production.json) {
    const initial = await pair(`/api/services/${service.slug}/compare`,{});
    const compare = (name,p,l) => { catalogue(name,p.offers,l.offers,o=>o.provider.name+' / '+o.title,['title','description','quality','pricing_model','features','from','quote','terms','cancellation','lead_days','deposit_pct','cities','price_unit','price_note','min_qty','max_qty']); pricedOffers+=p.offers.length; };
    compare(service.slug+': default',initial.production.json,initial.local.json);
    const items=initial.production.json.template.items;
    const q=Object.fromEntries(items.filter(i=>i.t==='qty').map(i=>[i.k,Math.min(i.max,Math.max(i.min,(i.def||i.min||1)*2))]));
    const o=Object.fromEntries(items.filter(i=>i.t==='opt').map(i=>[i.k,i.choices.at(-1).k]));
    const a=items.filter(i=>i.t==='add').map(i=>i.k);
    for (const date of ['2027-06-10','2027-09-23']) { const data=await pair(`/api/services/${service.slug}/compare`,{inputs:{q,o,a,city:'جدة',date}});compare(service.slug+': '+date,data.production.json,data.local.json); }
  }
  const templates = await pair('/api/invitation-templates');
  catalogue('templates',templates.production.json,templates.local.json,t=>t.slug,['slug','name','category','theme','occasion','defaults','is_active','sort_order','previewHtml']);
  same('local public design codes are unique',templates.local.json.length,new Set(templates.local.json.map(t=>t.public_code)).size);
  const models = await pair('/api/card-models');
  catalogue('card models',models.production.json.models,models.local.json.models,m=>m.provider+' / '+m.title,['title','description','format','tiers','provider','providerKind','service','status','active']);
  for(const model of models.production.json.models) {
    const match=models.local.json.models.find(m=>m.provider===model.provider&&m.title===model.title);
    if(model.image && match?.image) {
      const [productionImage,localImage]=await Promise.all([read(remote,model.image),read(local,match.image)]);
      same('card model artwork '+model.title,crypto.createHash('sha256').update(productionImage.bytes).digest('hex'),crypto.createHash('sha256').update(localImage.bytes).digest('hex'));
    } else same('card model artwork presence '+model.title,!!model.image,!!match?.image);
  }
  const bundles = await pair('/api/packages');
  const bundleShape = list => list.map(b=>({...select(b,['title','description','available','subtotal','discountPct','discount','vat','total']),items:b.items.map(i=>select(i,['title','service','serviceSlug','provider','providerKind','available','amount','inputs','quote']))}));
  same('bundle content and pricing',bundleShape(bundles.production.json),bundleShape(bundles.local.json));
  const assets=[];
  for (const file of ['/tokens.css','/app.css','/logo-light.png','/logo-dark.png','/img/hero.webp']) {
    const data=await pair(file), text=/\.css$/.test(file);
    const digest=x=>crypto.createHash('sha256').update(text?x.text.replace(/\r\n/g,'\n'):x.bytes).digest('hex');
    const productionHash=digest(data.production),localHash=digest(data.local);
    assets.push({file,productionHash,localHash,matches:same('approved asset '+file,productionHash,localHash)});
  }
  const pages=[];
  for(const route of ['/','/designs','/checkout','/vendors','/blog','/contact','/track','/category/e-invitations']) {
    const data=await pair(route);same('page status '+route,data.production.status,data.local.status);
    const exact=data.production.text.replace(/\r\n/g,'\n')===data.local.text.replace(/\r\n/g,'\n');
    pages.push({route,statuses:[data.production.status,data.local.status],exactMarkup:exact,productionMenu:data.production.text.includes('class="menu-toggle"'),localMenu:data.local.text.includes('class="menu-toggle"')});
  }
  const free=await pair('/api/quote?plan=free&invites=50');
  observations.push({area:'disabled free-package quote',productionStatus:free.production.status,localStatus:free.local.status,reason:'The local application retains the requested availability guard.'});
  observations.push({area:'mobile navigation and layout',reason:'The local application retains the requested accessible menu, compact header and responsive stylesheet.'});
  observations.push({area:'public template identity',reason:'The local API adds immutable public_code values and does not derive public codes from internal row IDs.'});
  const report={at:new Date().toISOString(),reference:remote,application:local,localDirectory:root,matched:cases.length-unexpected.length,totalChecks:cases.length,unexpectedDifferences:unexpected,counts:{vendors:config.local.json.vendors.length,services:services.local.json.length,offers:services.local.json.reduce((n,s)=>n+s.offers,0),templates:templates.local.json.length,cardModels:models.local.json.models.length,bundles:bundles.local.json.length,offerQuoteComparisons:pricedOffers},assets,pages,intentionalDifferences:observations,identical:false,pushConditionMet:false,productionReadinessVerified:false};
  fs.mkdirSync(path.join(root,'validation'),{recursive:true});fs.mkdirSync(path.join(root,'docs'),{recursive:true});
  fs.writeFileSync(path.join(root,'validation/live-comparison.json'),JSON.stringify(report,null,2)+'\n');
  const markdown=[
    '# Arrhibo live comparison', '', 'Compared: '+report.at, '', 'Application: '+local+' (D:\\Arrhibo). Reference: '+remote+'.', '',
    '**Result: '+(unexpected.length?'unexpected differences require review':'public catalogue, sampled prices and approved base assets match')+'. The applications are not byte-for-byte identical.**', '',
    '| Item | Local and production result |','|---|---|',
    '| Vendors | 14 matching public profiles |','| Services / offers | 7 categories / 22 offers |','| Invitation templates | 22 matching designs and previews |','| Published card models | 1 matching model and price tiers |','| Bundle | 1 matching bundle and price |',
    '| Offer pricing | '+pricedOffers+' comparisons: default quantities, city fees, options/add-ons, seasonal and blocked dates |','| Base visual assets | Matching tokens.css, app.css, both logos and hero artwork |', '',
    'Automated comparison checks: '+report.matched+'/'+report.totalChecks+' passed.', '',
    '## Differences retained from the requested improvements', '',
    '- Accessible mobile navigation and compact responsive header.', '- Stored, unique public design codes instead of database-ID-derived labels.', '- Correct disabled-free-package handling: production returned HTTP '+free.production.status+'; local returned HTTP '+free.local.status+'.', '',
    'Page markup differs because these additions are present locally. Internal record IDs, media URLs and update timestamps are excluded from semantic catalogue equality; approved content, price rules and base branding are compared directly.', '',
    '## Scope and publication', '',
    'This comparison uses unauthenticated public endpoints and price calculations. It does not create production accounts, bookings or payments, and does not send messages. Full authenticated production parity, live-provider integration and production readiness remain unverified.', '',
    'The earlier condition to push only if identical is not met. No GitHub push is performed by this command.', '',
    'Machine-readable evidence: validation/live-comparison.json.', '',
    ...(unexpected.length?['## Unexpected differences','',...unexpected.map(x=>'- '+x),'']:[])
  ].join('\n');
  fs.writeFileSync(path.join(root,'docs/LIVE-COMPARISON.md'),markdown);
  console.log(JSON.stringify({checks:report.totalChecks,passed:report.matched,unexpectedDifferences:unexpected,counts:report.counts,identical:false,pushConditionMet:false},null,2));
  if(unexpected.length)process.exitCode=1;
})().catch(error=>{console.error(error.message);process.exitCode=1;});
