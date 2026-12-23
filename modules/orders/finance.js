'use strict';
// HTTP surface of the finance layer: ledger and reports (admin), invoices and credit notes, the contract of an order, and the entity settings.
// Mounted from modules/orders/index.js, which supplies its helpers.
const createLedger = require('./ledger');
const createInvoices = require('./invoices');
const createContracts = require('./contracts');
const createReports = require('./reports');

module.exports = function mount(app, { db, WorkflowError, A, h, T, id, me, auth, mine, provOf, termsVersion }) {
  const fail = (code, msg, status = 400) => { throw new WorkflowError(code, msg, status); };
  const ledger = createLedger(), inv = createInvoices({ fail }), reports = createReports({ ledger });
  const ct = createContracts({ fail, termsVersion, entity: h2 => inv.entity(h2) });
  const sync = () => db.tx(tx => ledger.sync(tx));
  const page = fn => async (req, res) => {
    try { const body = await fn(req); res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }).send(body); }
    catch (e) { if (!(e instanceof WorkflowError)) throw e; res.status(e.status).type('text/plain').send(e.message); }
  };
  const csv = (name, body) => (req, res) => res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }).send(body);

  // ---------- entity details and VAT (system administrator, under the commissions permission)
  app.get('/api/admin/fees/entity', A, h(() => inv.entity(db)));
  app.put('/api/admin/fees/entity', A, h(req => T(tx => inv.setEntity(tx, req.body))));

  // ---------- ledger and reports
  const q = req => ({ from: req.query.from, to: req.query.to });
  app.get('/api/admin/finance/summary', A, h(req => T(tx => reports.finance(tx, q(req)))));
  app.get('/api/admin/finance/trial-balance', A, h(async req => { await sync(); return ledger.trialBalance(db, q(req)); }));
  app.get('/api/admin/finance/vendor-balances', A, h(async () => { await sync(); return { vendors: await ledger.vendorBalances(db) }; }));
  app.get('/api/admin/finance/unreconciled', A, h(async () => { await sync(); return { orders: await ledger.unreconciled(db) }; }));
  app.get('/api/admin/finance/ledger', A, h(async req => { await sync(); return { entries: await ledger.entries(db, { ...q(req), account: req.query.account, providerId: parseInt(req.query.providerId, 10) || null, limit: req.query.limit }) }; }));
  app.get('/api/admin/finance/vendors', A, h(req => reports.vendors(db, q(req))));
  app.get('/api/admin/finance/export/:what', A, async (req, res, next) => {
    try {
      await sync(); const f = q(req), what = String(req.params.what).replace(/\.csv$/, '');
      if (what === 'trial-balance') { const t = await ledger.trialBalance(db, f); return csv('trial-balance.csv', reports.toCsv([['code', 'الحساب'], ['name', 'الاسم'], ['debit', 'مدين'], ['credit', 'دائن'], ['balance', 'الرصيد']], t.accounts))(req, res); }
      if (what === 'vendors') return csv('vendors.csv', reports.toCsv([['provider', 'المورد'], ['accepted', 'بنود مقبولة'], ['volume', 'قيمة الخدمات'], ['commission', 'العمولة'], ['vendorCancellations', 'إلغاءات المورد'], ['disputes', 'النزاعات'], ['disputeRate', 'نسبة النزاعات ٪']], await reports.vendors(db, f)))(req, res);
      if (what === 'vendor-balances') return csv('vendor-balances.csv', reports.toCsv([['provider', 'المورد'], ['payable', 'مستحق له'], ['receivable', 'مستحق عليه'], ['net', 'الصافي']], await ledger.vendorBalances(db)))(req, res);
      if (what === 'ledger') { const rows = []; for (const e of await ledger.entries(db, { ...f, limit: 2000 })) for (const l of e.lines) rows.push({ id: e.id, at: e.at, source: e.sourceLabel, memo: e.memo, ref: e.ref || '', account: l.account, name: l.name, debit: l.debit, credit: l.credit });
        return csv('ledger.csv', reports.toCsv([['id', 'القيد'], ['at', 'التاريخ'], ['source', 'المصدر'], ['memo', 'البيان'], ['ref', 'الطلب'], ['account', 'الحساب'], ['name', 'اسم الحساب'], ['debit', 'مدين'], ['credit', 'دائن']], rows))(req, res); }
      res.status(404).type('text/plain').send('unknown report');
    } catch (e) { if (e instanceof WorkflowError) return res.status(e.status).json({ error: e.message }); next(e); }
  });

  // ---------- invoices and credit notes
  app.get('/api/admin/invoices', A, h(async req => ({ invoices: await inv.list(db, { kind: req.query.kind, caseId: parseInt(req.query.caseId, 10) || null, providerId: parseInt(req.query.providerId, 10) || null }), pending: await inv.pending(db), entity: await inv.entity(db) })));
  app.post('/api/admin/invoices/customer', A, h(req => T(tx => inv.issueCustomer(tx, (req.body || {}).caseId, me(req)))));
  app.post('/api/admin/invoices/commission', A, h(req => T(tx => inv.issueCommission(tx, req.body || {}, me(req)))));
  app.post('/api/admin/invoices/:iid/credit-note', A, h(req => T(tx => inv.creditNote(tx, id(req, 'iid'), req.body || {}, me(req)))));
  app.get('/api/admin/invoices/:iid/print', A, page(req => inv.html(db, id(req, 'iid'))));
  app.get('/api/my/invoices', auth.needUser, h(req => inv.list(db, { userId: req.user.id })));
  app.get('/api/my/invoices/:iid/print', auth.needUser, page(req => inv.html(db, id(req, 'iid'), { userId: req.user.id })));
  app.get('/api/vendor/invoices', auth.needVendor, h(async req => (await inv.list(db, { providerId: (await provOf(req)).id })).filter(i => i.kind !== 'customer')));
  app.get('/api/vendor/invoices/:iid/print', auth.needVendor, page(async req => inv.html(db, id(req, 'iid'), { providerId: (await provOf(req)).id })));

  // ---------- the contract of an order
  const contractJson = async (hh, caseId) => { const cur = await ct.current(hh, caseId), r = await hh.one('SELECT * FROM order_contracts WHERE id=?', cur.id); return { ...ct.view(r, true), intact: ct.intact(r), versions: await ct.list(hh, caseId) }; };
  app.get('/api/admin/case-contracts/:id', A, h(req => T(tx => contractJson(tx, id(req)))));
  app.get('/api/admin/case-contracts/:id/print', A, page(async req => { const r = await T(async tx => { await ct.current(tx, id(req)); return ct.get(tx, id(req), req.query.version); }); return ct.html(r); }));
  app.post('/api/admin/case-contracts/:id/accept', A, h(req => T(tx => ct.accept(tx, id(req), me(req), 'staff_recorded'))));
  app.get('/api/my/cases/:id/contract', auth.needUser, h(async req => { await mine(req); return T(tx => contractJson(tx, id(req))); }));
  app.get('/api/my/cases/:id/contract/print', auth.needUser, page(async req => { await mine(req); const r = await T(async tx => { await ct.current(tx, id(req)); return ct.get(tx, id(req), req.query.version); }); return ct.html(r); }));
  // called when the customer confirms the order: confirming is accepting the contract in front of them
  const acceptOnConfirm = async (tx, caseId, actor) => { try { await ct.accept(tx, caseId, actor, 'customer_confirmed'); } catch (e) { if (!(e instanceof WorkflowError)) throw e; } };
  return { ledger, invoices: inv, contracts: ct, reports, sync, acceptOnConfirm };
};
