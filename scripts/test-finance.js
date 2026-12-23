'use strict';
// Ledger, invoices and credit notes, order contract, dispute escalation and finance reports (modules/orders/ledger.js, invoices.js, contracts.js, reports.js).
// Runs the real app in-process on a throw-away local Postgres (PGlite).   node scripts/test-finance.js
process.env.ADMIN_PHONES = '0500000071'; process.env.OTP_IP_HOUR = '1000'; process.env.OTP_RESEND_SEC = '1'; process.env.DISPATCH_SANDBOX = '1';
process.env.OUTBOX_BACKOFF_SEC = '0'; process.env.JOB_BACKOFF_SEC = '0';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0; const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n      ', e.stack.split('\n').slice(0, 4).join('\n       ')); process.exitCode = 1; } };

(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inviteline-finance-test-')), ndb = new NetlifyDB({ directory: dir });
  process.env.NETLIFY_DB_URL = process.env.TEST_DATABASE_URL || await ndb.start(); await ndb.applyMigrations(path.join(root, 'netlify', 'database', 'migrations'));
  const db = require('../db'), app = require('../server'), OMS = app.locals.orders, svc = OMS.svc;
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }), BASE = `http://127.0.0.1:${srv.address().port}`;
  const jars = {}; const call = async (who, method, url, body) => {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: Object.entries(jars[who] || {}).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); (jars[who] ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; } return { s: r.status, j };
  };
  const signIn = async (who, phone, purpose, extra = {}) => { const r = await call(who, 'POST', '/api/otp/request', { phone, purpose }); assert.equal(r.s, 200, JSON.stringify(r.j)); const v = await call(who, 'POST', '/api/otp/verify', { phone, purpose, code: r.j.devCode, ...extra }); assert.equal(v.s, 200, JSON.stringify(v.j)); };
  const ok = (r, s = 200) => { assert.equal(r.s, s, JSON.stringify(r.j)); return r.j; };
  const tx = fn => db.tx(fn), one = (sql, ...a) => db.one(sql, ...a), q = (sql, ...a) => db.q(sql, ...a);
  const rejects = async (p, code) => { try { await p; } catch (e) { if (code) assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return e; } assert.fail('expected a rejection'); };
  const SYS = svc.SYS, ADM = { role: 'admin', id: 1 };

  await signIn('admin', '0500000071', 'admin');
  ok(await call('admin', 'POST', '/api/admin/admins', { phone: '0522000071', name: 'مشرفة', role: 'supervisor' })); await signIn('sup', '0522000071', 'admin');

  const mkVendor = async (name, phone) => { const v = await db.ins("INSERT INTO vendors(name,category,category_label,phone,city) VALUES(?,?,?,?,?)", name, 'flowers', 'x', phone, 'الرياض'); return db.ins("INSERT INTO providers(kind,vendor_id,name,phone) VALUES('vendor',?,?,?)", v, name, phone); };
  const platform = (await one("SELECT id FROM providers WHERE kind='platform'")).id, pA = await mkVendor('مورد أ', '966500411111'), pB = await mkVendor('مورد ب', '966500422222');
  const svcId = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('fin-flowers','flowers','ورد')"), svc2 = await db.ins("INSERT INTO services(slug,category,name_ar) VALUES('fin-other','wedding-prep','تجهيز')");
  const offer = (service, provider, title) => db.ins('INSERT INTO service_offers(service_id,provider_id,title,status) VALUES(?,?,?,?)', service, provider, title, 'approved');
  const oA = await offer(svcId, pA, 'عرض أ'), oB = await offer(svcId, pB, 'عرض ب'), oC = await offer(svc2, pB, 'عرض ج'), oP = await offer(svcId, platform, 'عرض المنصة');
  let n = 0; const mkCase = async (items, kind = 'service') => tx(async h => { const r = await svc.open(h, { kind, source: 'admin', name: 'عميل', phone: '96655071' + String(++n).padStart(4, '0'), idemKey: 'finance:' + n, items }); return r.id; });
  const fail = (c, m, s) => { const e = new Error(m); e.code = c; e.status = s; throw e; };
  const LG = require('../modules/orders/ledger')(), INVm = require('../modules/orders/invoices')({ fail }), RPT = require('../modules/orders/reports');
  const A = (method, url, body) => call('admin', method, url, body), S = (method, url, body) => call('sup', method, url, body);
  const bal = async (code, provider) => { const r = await one(`SELECT COALESCE(SUM(l.debit_halalas),0)::bigint d, COALESCE(SUM(l.credit_halalas),0)::bigint c FROM ledger_lines l WHERE l.account=?${provider ? ' AND l.provider_id=' + provider : ''}`, code); return { d: Number(r.d), c: Number(r.c), debitBal: Number(r.d) - Number(r.c) }; };
  const sync = () => tx(h => LG.sync(h));
  // an order paid in full whose single item is accepted (the vendor payout / commission clock started)
  const accepted = async (provider, offerId, amount, { daysAgo = 40 } = {}) => {
    const c = await mkCase([{ title: 'خدمة', provider_id: provider, offer_id: offerId, amount, deposit_pct: 100 }]); const i = (await one('SELECT id FROM case_items WHERE case_id=?', c)).id;
    if (provider !== pB) await tx(h => svc.recordPayment(h, { caseId: c, kind: 'payment', amount, method: 'bank', idemKey: 'fin-pay-' + c }));
    await q("UPDATE case_items SET stage='ACCEPTED' WHERE id=?", i); await tx(h => svc.fees.complete(h, i));
    const d = await one('SELECT due_at FROM item_fees WHERE case_item_id=?', i); if (d.due_at) await q('UPDATE item_fees SET due_at=now() - make_interval(days => ?::int) WHERE case_item_id=?', daysAgo, i);
    return { c, i };
  };
  const cancelledPaid = async (provider, offerId, amount, inDays) => {
    const c = await mkCase([{ title: 'خدمة', provider_id: provider, offer_id: offerId, amount, deposit_pct: 100 }]); const i = (await one('SELECT id FROM case_items WHERE case_id=?', c)).id;
    await q("UPDATE case_items SET scheduled_for=((now() AT TIME ZONE 'Asia/Riyadh')::date + ?::int) WHERE id=?", inDays, i);
    await tx(h => svc.recordPayment(h, { caseId: c, kind: 'payment', amount, method: 'bank', idemKey: 'fin-pay-' + c })); await tx(h => svc.cancel(h, c, ADM, 'طلب العميل')); return { c, i };
  };
  const caseFunds = async c => { const r = await one("SELECT COALESCE(SUM(credit_halalas - debit_halalas),0)::bigint f FROM ledger_lines WHERE account='2100' AND case_id=?", c); return Number(r.f); };

  console.log('ledger');
  const a1 = await accepted(pA, oA, 1000);
  await t('a payment and an acceptance post balanced entries: bank, customer funds, vendor payable (net) and commission', async () => {
    assert.ok((await sync()) >= 2);
    const e = await q("SELECT l.account, l.debit_halalas d, l.credit_halalas c FROM ledger_lines l JOIN ledger_entries e ON e.id=l.entry_id WHERE e.case_id=? ORDER BY e.id, l.id", a1.c);
    assert.deepEqual(e.map(x => [x.account, Number(x.d), Number(x.c)]), [['1100', 100000, 0], ['2100', 0, 100000], ['2100', 100000, 0], ['2200', 0, 80000], ['4100', 0, 20000]]);
    assert.equal(await caseFunds(a1.c), 0, 'the customer funds of a fully delivered order net to zero');
  });
  await t('syncing again posts nothing (one entry per event); the books balance', async () => {
    assert.equal(await sync(), 0); const tb = await tx(h => LG.trialBalance(h)); assert.equal(Math.round(tb.totalDebit * 100), Math.round(tb.totalCredit * 100));
    assert.equal(tb.accounts.find(x => x.code === '4100').balance, 200); assert.equal(tb.accounts.find(x => x.code === '2200').balance, 800);
  });
  await t('an exclusive platform service is revenue; a vendor-collected item is a commission receivable', async () => {
    const e = await accepted(platform, oP, 300); await sync(); const rows = await q("SELECT l.account, l.credit_halalas c FROM ledger_lines l JOIN ledger_entries e ON e.id=l.entry_id WHERE e.case_id=? AND l.credit_halalas>0 AND e.source='acceptance'", e.c); assert.deepEqual(rows.map(r => [r.account, Number(r.c)]), [['4200', 30000]]);
    ok(await A('POST', '/api/admin/fees/rules', { scope: 'vendor', ref: pB, collector: 'vendor', note: 'يحصّل بنفسه' }));
    const v = await accepted(pB, oB, 500); await sync(); const vr = await q("SELECT l.account, l.debit_halalas d, l.credit_halalas c, l.provider_id FROM ledger_lines l JOIN ledger_entries e ON e.id=l.entry_id WHERE e.case_id=? ORDER BY l.id", v.c);
    assert.deepEqual(vr.map(r => [r.account, Number(r.d), Number(r.c)]), [['1200', 10000, 0], ['4100', 0, 10000]]); assert.equal(vr[0].provider_id, pB);
  });
  await t('a paid settlement moves the vendor payable to the bank; a collected one clears the receivable', async () => {
    const before = await bal('2200', pA), s = ok(await A('POST', '/api/admin/settlements', { providerId: pA, direction: 'payout' })); ok(await S('POST', `/api/admin/settlements/${s.id}/approve`, {})); ok(await S('POST', `/api/admin/settlements/${s.id}/pay`, { bankRef: 'B-1' }));
    await sync(); const after = await bal('2200', pA); assert.equal(after.d - before.d, Math.round(s.total * 100));
    const cs = ok(await A('POST', '/api/admin/settlements', { providerId: pB, direction: 'collect' })); ok(await S('POST', `/api/admin/settlements/${cs.id}/approve`, {})); ok(await S('POST', `/api/admin/settlements/${cs.id}/pay`, { bankRef: 'B-2' })); await sync();
    assert.equal((await bal('1200', pB)).debitBal, 0, 'the vendor paid its commission');
    const vb = await tx(h => LG.vendorBalances(h)); assert.ok(!vb.some(x => x.providerId === pB && x.receivable !== 0));
  });
  await t('a cancellation with a kept fee: the customer funds net to zero, the vendor gets its share, the platform its commission; the order closes reconciled', async () => {
    const o = await cancelledPaid(pA, oA, 1000, 5), r = ok(await A('POST', '/api/admin/refunds', { itemId: o.i, kind: 'customer_cancel', reason: 'اختبار' }));
    ok(await S('POST', `/api/admin/refunds/${r.id}/approve`, {})); ok(await S('POST', `/api/admin/refunds/${r.id}/execute`, { bankRef: 'RF-9' })); await sync();
    assert.equal(await caseFunds(o.c), 0); assert.deepEqual((await tx(h => LG.unreconciled(h))).filter(x => x.caseId === o.c), []);
    const rows = await q("SELECT l.account, l.debit_halalas d, l.credit_halalas c FROM ledger_lines l JOIN ledger_entries e ON e.id=l.entry_id WHERE e.case_id=? AND e.source='refund' ORDER BY l.id", o.c);
    assert.deepEqual(rows.map(x => [x.account, Number(x.d), Number(x.c)]), [['2100', 50000, 0], ['2200', 0, 40000], ['4100', 0, 10000]]);
  });
  await t('a withdrawn refund approval is undone by a reversing entry, not by editing', async () => {
    const o = await cancelledPaid(pA, oA, 600, 5), r = ok(await A('POST', '/api/admin/refunds', { itemId: o.i, kind: 'customer_cancel', reason: 'اختبار' })); ok(await S('POST', `/api/admin/refunds/${r.id}/approve`, {})); await sync();
    ok(await A('POST', `/api/admin/refunds/${r.id}/cancel`, { reason: 'خطأ' })); assert.ok((await sync()) >= 1);
    const net = await one("SELECT COALESCE(SUM(l.credit_halalas - l.debit_halalas),0)::bigint n FROM ledger_lines l JOIN ledger_entries e ON e.id=l.entry_id WHERE e.case_id=? AND e.source IN ('refund','refund_reversal')", o.c); assert.equal(Number(net.n), 0);
    assert.equal(await sync(), 0, 'reversed once');
  });
  await t('a vendor penalty is a receivable and income; goodwill borne by the platform is an expense', async () => {
    const o = await cancelledPaid(pA, oA, 1000, 2), r = ok(await A('POST', '/api/admin/refunds', { itemId: o.i, kind: 'vendor_cancel', reason: 'ألغى المورد' })); ok(await S('POST', `/api/admin/refunds/${r.id}/approve`, {})); ok(await S('POST', `/api/admin/refunds/${r.id}/execute`, { bankRef: 'RF-8' })); await sync();
    const rows = await q("SELECT l.account, l.debit_halalas d, l.credit_halalas c FROM ledger_lines l JOIN ledger_entries e ON e.id=l.entry_id WHERE e.case_id=? AND e.source='refund'", o.c); assert.deepEqual(rows.map(x => [x.account, Number(x.d), Number(x.c)]), [['1200', 25000, 0], ['4300', 0, 25000]]);
    assert.equal(await caseFunds(o.c), 0);
    const g = await accepted(pA, oA, 400), gr = ok(await A('POST', '/api/admin/refunds', { itemId: g.i, kind: 'goodwill', responsibility: 'platform', amount: 40, reason: 'اعتذار' })); ok(await S('POST', `/api/admin/refunds/${gr.id}/approve`, {})); await sync();
    assert.equal((await bal('5100')).debitBal, 4000);
  });
  await t('the database rejects an unbalanced entry and any edit or delete of ledger rows', async () => {
    await assert.rejects(tx(async h => { const id = await h.ins("INSERT INTO ledger_entries(source_key,source,memo,entry_at) VALUES('bad:1','payment','x',now())"); await h.run("INSERT INTO ledger_lines(entry_id,account,debit_halalas) VALUES(?,'1100',5)", id); }));
    await assert.rejects(q("UPDATE ledger_lines SET debit_halalas=1")); await assert.rejects(q('DELETE FROM ledger_entries')); await assert.rejects(q("UPDATE ledger_entries SET memo='x'"));
  });

  console.log('invoices and credit notes');
  await t('nothing is invoiced until the entity is set; VAT needs a tax number; the CR and tax numbers are validated', async () => {
    const e = await A('POST', '/api/admin/invoices/customer', { caseId: a1.c }); assert.equal(e.s, 409); assert.equal(e.j.code, 'ENTITY_REQUIRED');
    assert.equal((await A('PUT', '/api/admin/fees/entity', { name: 'مؤسسة اختبار', vatNumber: '123' })).s, 400); assert.equal((await A('PUT', '/api/admin/fees/entity', { name: 'م', crNumber: '12' })).s, 400);
    assert.equal((await A('PUT', '/api/admin/fees/entity', { name: 'م', vatRatePct: 15 })).s, 400, 'VAT needs the tax number');
    ok(await A('PUT', '/api/admin/fees/entity', { name: 'مؤسسة اختبار', crNumber: '1010000000', city: 'الرياض' }));
    assert.equal((await S('PUT', '/api/admin/fees/entity', { name: 'x' })).s, 403, 'only the system administrator edits the entity');
  });
  let inv1;
  await t('a customer invoice is numbered, frozen and refused a second time while it stands', async () => {
    const r = ok(await A('POST', '/api/admin/invoices/customer', { caseId: a1.c })); inv1 = r; assert.match(r.number, /^INV-\d{4}-000001$/); assert.equal(r.total, 1000);
    const again = await A('POST', '/api/admin/invoices/customer', { caseId: a1.c }); assert.equal(again.s, 409); assert.equal(again.j.code, 'ALREADY_INVOICED');
    await assert.rejects(q('UPDATE invoices SET total_halalas=1 WHERE id=?', r.id)); await assert.rejects(q('DELETE FROM invoices WHERE id=?', r.id));
    const c2 = (await accepted(pA, oA, 200)).c, r2 = ok(await A('POST', '/api/admin/invoices/customer', { caseId: c2 })); assert.match(r2.number, /-000002$/, 'gapless numbering');
  });
  await t('credit notes reduce an invoice, never beyond its total; a fully credited invoice can be issued again', async () => {
    const c = ok(await A('POST', `/api/admin/invoices/${inv1.id}/credit-note`, { amount: 300, reason: 'خصم' })); assert.match(c.number, /^CN-\d{4}-000001$/);
    assert.equal((await A('POST', `/api/admin/invoices/${inv1.id}/credit-note`, { amount: 800, reason: 'x' })).j.code, 'OVER_CREDIT');
    assert.equal((await A('POST', `/api/admin/invoices/${inv1.id}/credit-note`, { amount: 100 })).s, 400, 'a reason is required');
    assert.equal((await A('POST', `/api/admin/invoices/${c.id}/credit-note`, { amount: 10, reason: 'x' })).s, 409, 'no credit note on a credit note');
    ok(await A('POST', `/api/admin/invoices/${inv1.id}/credit-note`, { amount: 700, reason: 'إلغاء كامل' })); ok(await A('POST', '/api/admin/invoices/customer', { caseId: a1.c }));
  });
  await t('VAT is added only when set: 15% on 1000 gives 150, and a credit note splits the VAT out of what it returns', async () => {
    ok(await A('PUT', '/api/admin/fees/entity', { name: 'مؤسسة اختبار', crNumber: '1010000000', vatNumber: '300000000000003', vatRatePct: 15 }));
    const c = (await accepted(pA, oA, 1000)).c, r = ok(await A('POST', '/api/admin/invoices/customer', { caseId: c })); assert.equal(r.total, 1150);
    const cn = ok(await A('POST', `/api/admin/invoices/${r.id}/credit-note`, { amount: 230, reason: 'جزئي' })); const row = await one('SELECT subtotal_halalas s, vat_halalas v FROM invoices WHERE id=?', cn.id); assert.deepEqual([Number(row.s), Number(row.v)], [20000, 3000]);
  });
  await t('commission invoices cover each accepted item once; crediting one fully frees its items', async () => {
    const p = (await A('GET', '/api/admin/invoices')).j.pending.find(x => x.providerId === pA); assert.ok(p && p.items >= 1);
    const r = ok(await A('POST', '/api/admin/invoices/commission', { providerId: pA })); assert.equal(r.items, p.items);
    assert.equal((await A('POST', '/api/admin/invoices/commission', { providerId: pA })).j.code, 'NOTHING_TO_INVOICE');
    ok(await A('POST', `/api/admin/invoices/${r.id}/credit-note`, { amount: r.total, reason: 'فاتورة خاطئة' })); assert.ok(ok(await A('POST', '/api/admin/invoices/commission', { providerId: pA })).id);
  });
  await t('the printable document escapes what it prints and is limited to its owner', async () => {
    const c = (await accepted(pA, oA, 100)).c; await q("UPDATE cases SET customer_name='<script>alert(1)</script>' WHERE id=?", c);
    const r = ok(await A('POST', '/api/admin/invoices/customer', { caseId: c })), html = await tx(h => INVm.html(h, r.id)); assert.ok(!html.includes('<script>alert') && html.includes('&lt;script&gt;'));
    await rejects(tx(h => INVm.html(h, r.id, { userId: 987654 })), 'NOT_FOUND'); await rejects(tx(h => INVm.html(h, r.id, { providerId: pA })), 'NOT_FOUND', 'a vendor never reads a customer invoice');
    const page = await fetch(BASE + `/api/admin/invoices/${r.id}/print`, { headers: { cookie: Object.entries(jars.admin).map(([k, v]) => `${k}=${v}`).join('; ') } }); assert.match(page.headers.get('content-type'), /text\/html/);
  });
  await t('CSV cells that could run as a spreadsheet formula are neutralised', async () => {
    const out = RPT.toCsv([['a', 'x']], [{ a: '=HYPERLINK("http://e")' }, { a: '+1' }, { a: 'plain' }]); assert.ok(out.startsWith('﻿')); assert.ok(out.includes("\"'=HYPERLINK") || out.includes("'=HYPERLINK")); assert.ok(out.includes("'+1")); assert.ok(out.includes('plain'));
  });

  console.log('order contract');
  const k = await accepted(pA, oA, 700); let c1;
  await t('a contract freezes what was agreed, with the terms version, the cancellation tiers and a digest; unchanged orders reuse it', async () => {
    const r = ok(await A('GET', `/api/admin/case-contracts/${k.c}`)); c1 = r; assert.deepEqual([r.version, r.intact, r.acceptedAt], [1, true, null]); assert.equal(r.body.items.length, 1); assert.equal(r.body.total, 700); assert.ok(r.body.items[0].cancellation.length >= 2);
    assert.equal(r.body.termsVersion, require('../legal').VERSION); assert.equal(ok(await A('GET', `/api/admin/case-contracts/${k.c}`)).id, r.id);
  });
  await t('accepting is final; when the order changes a NEW version is issued and must be accepted again', async () => {
    const a = ok(await A('POST', `/api/admin/case-contracts/${k.c}/accept`, {})); assert.deepEqual([a.version, a.acceptedHow], [1, 'staff_recorded']); assert.ok(a.acceptedAt);
    await assert.rejects(q('UPDATE order_contracts SET accepted_at=NULL WHERE id=?', c1.id)); await assert.rejects(q("UPDATE order_contracts SET body='{}'::jsonb WHERE id=?", c1.id)); await assert.rejects(q('DELETE FROM order_contracts WHERE id=?', c1.id));
    ok(await A('POST', `/api/admin/cases/${k.c}/items`, { title: 'خدمة إضافية', amount: 100, deposit_pct: 100 }));
    const r2 = ok(await A('GET', `/api/admin/case-contracts/${k.c}`)); assert.deepEqual([r2.version, r2.acceptedAt, r2.body.total, r2.versions.length], [2, null, 800, 2]);
    assert.ok(ok(await A('GET', `/api/admin/case-contracts/${k.c}`)).versions.find(v => v.version === 1).acceptedAt, 'version 1 keeps its acceptance');
  });
  await t('the printable contract shows parties, services, the version and the acceptance', async () => {
    const r = await fetch(BASE + `/api/admin/case-contracts/${k.c}/print?version=1`, { headers: { cookie: Object.entries(jars.admin).map(([a, v]) => `${a}=${v}`).join('; ') } }); const html = await r.text();
    assert.ok(html.includes('عقد طلب خدمات') && html.includes('تمت الموافقة') && html.includes(require('../legal').VERSION));
  });
  await t('a customer confirmation records acceptance through the confirm hook', async () => {
    const m = await mkCase([{ title: 'خدمة', provider_id: pA, offer_id: oA, amount: 90, deposit_pct: 100 }]);
    const cm = require('../modules/orders/contracts')({ fail, termsVersion: () => 'T', entity: h => INVm.entity(h) }); const a = await tx(h => cm.accept(h, m, 'customer:7', 'customer_confirmed')); assert.deepEqual([a.acceptedBy, a.acceptedHow], ['customer:7', 'customer_confirmed']);
  });

  console.log('dispute escalation');
  const dc = await mkCase([{ title: 'تصوير', provider_id: pA, offer_id: oA, amount: 500, deposit_pct: 100 }]), di = (await one('SELECT id FROM case_items WHERE case_id=?', dc)).id;
  const dd = ok(await A('POST', '/api/admin/disputes', { caseId: dc, itemId: di, category: 'delay', description: 'تأخر' })).id;
  const tasks = async pattern => Number((await one("SELECT count(*) n FROM case_tasks WHERE case_id=? AND title LIKE ?", dc, pattern)).n);
  await t('a missed first-response deadline raises one task for the supervisor and a staff-only note, once', async () => {
    await q("UPDATE disputes SET first_response_due_at=now() - interval '10 minutes' WHERE id=?", dd); await OMS.maintain(); await OMS.maintain();
    assert.equal(await tasks('%تجاوز مهلة الرد الأول'), 1); const d = await one('SELECT escalation_level FROM disputes WHERE id=?', dd); assert.equal(d.escalation_level, 1);
    const ev = await q("SELECT visible_customer c, visible_vendor v FROM dispute_events WHERE dispute_id=? AND side='system'", dd); assert.equal(ev.length, 1); assert.deepEqual([ev[0].c, ev[0].v], [false, false]);
    assert.equal((await one("SELECT owner FROM case_tasks WHERE case_id=? AND title LIKE '%الرد الأول'", dc)).owner, 'team:supervisor');
  });
  await t('a missed resolution deadline escalates to the operations manager; a silent vendor is chased once', async () => {
    await q("UPDATE disputes SET resolve_due_at=now() - interval '1 minute' WHERE id=?", dd); await OMS.maintain(); await OMS.maintain();
    assert.equal(await tasks('%تجاوز مهلة الحل'), 1); assert.equal((await one('SELECT escalation_level FROM disputes WHERE id=?', dd)).escalation_level, 2);
    ok(await A('POST', `/api/admin/disputes/${dd}/ask-vendor`, {})); await q("UPDATE disputes SET vendor_due_at=now() - interval '1 minute' WHERE id=?", dd); await OMS.maintain(); await OMS.maintain();
    assert.equal(await tasks('%لم يرد المورد%'), 1); assert.equal((await one('SELECT vendor_escalated v FROM disputes WHERE id=?', dd)).v, true);
  });
  await t('a resolved dispute is no longer escalated', async () => {
    ok(await A('POST', `/api/admin/disputes/${dd}/resolve`, { outcome: 'reject', note: 'غير مستحقة' })); const before = await tasks('%'); await OMS.maintain(); assert.equal(await tasks('%'), before);
  });

  console.log('reports');
  await t('the finance summary agrees with the ledger and reports a balanced book', async () => {
    const s = ok(await S('GET', '/api/admin/finance/summary')), tb = ok(await S('GET', '/api/admin/finance/trial-balance'));
    assert.equal(s.balanced, true); assert.equal(s.revenue.commission, tb.accounts.find(x => x.code === '4100').balance); assert.equal(s.position.owedToVendors, tb.accounts.find(x => x.code === '2200').balance);
    assert.ok(s.cash.collected > 0 && s.cash.paidToVendors > 0 && s.disputes.opened >= 1);
    assert.ok(s.refunds.some(r => r.kind === 'customer_cancel' && r.status === 'executed'));
    const past = ok(await S('GET', '/api/admin/finance/summary?from=2020-01-01&to=2020-01-31')); assert.equal(past.cash.collected, 0); assert.equal(past.revenue.commission, 0);
  });
  await t('vendor performance counts accepted items, commission, cancellations and disputes', async () => {
    const v = ok(await S('GET', '/api/admin/finance/vendors')).find(x => x.providerId === pA); assert.ok(v.accepted >= 3 && v.commission > 0 && v.vendorCancellations >= 1 && v.disputes >= 1);
  });
  await t('exports are CSV with a BOM, the ledger lists every line, and unknown reports are refused', async () => {
    for (const w of ['trial-balance', 'vendors', 'vendor-balances', 'ledger']) { const r = await fetch(BASE + `/api/admin/finance/export/${w}.csv`, { headers: { cookie: Object.entries(jars.sup).map(([a, b]) => `${a}=${b}`).join('; ') } }); assert.equal(r.status, 200, w + ' ' + r.status); assert.match(r.headers.get('content-type'), /text\/csv/); const b = new Uint8Array(await r.arrayBuffer()); assert.deepEqual([b[0], b[1], b[2]], [0xEF, 0xBB, 0xBF], w + ' BOM'); }
    assert.equal((await fetch(BASE + '/api/admin/finance/export/nothing.csv', { headers: { cookie: Object.entries(jars.sup).map(([a, b]) => `${a}=${b}`).join('; ') } })).status, 404);
    const le = ok(await S('GET', '/api/admin/finance/ledger?limit=5')); assert.ok(le.entries.length === 5 && le.entries.every(e => e.lines.length >= 2));
  });
  await t('the reconciliation check is clean, and finance permissions exist and refuse anonymous callers', async () => {
    assert.deepEqual(ok(await S('GET', '/api/admin/finance/unreconciled')).orders, []);
    const P = require('../modules/access/permissions'); for (const key of ['reports.view', 'invoices.manage']) { assert.ok(P.KEYS.includes(key), key); assert.ok(!P.SYSTEM_ONLY.includes(key)); }
    for (const u of ['/api/admin/finance/summary', '/api/admin/invoices', '/api/admin/case-contracts/1']) assert.ok([401, 403].includes((await call('nobody', 'GET', u)).s), u);
  });

  srv.close(); await ndb.stop(); await db.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} checks passed`); process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
