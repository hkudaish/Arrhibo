'use strict';
// Double-entry ledger, derived from the business records. Instead of changing every place that moves money, `sync` reads the source
// records (confirmed payments, accepted items, approved refunds, paid settlements) and posts one balanced entry per event, once
// (the entry's source_key is unique). Entries are immutable; a withdrawn refund is undone by a reversing entry. Money is whole halalas.
//
//   customer pays (platform-held)      Dr 1100 bank                         Cr 2100 customer funds held
//   customer refund paid               Dr 2100                              Cr 1100
//   item accepted, platform collected  Dr 2100 base                         Cr 2200 vendor payable (net)  Cr 4100 commission
//   item accepted, exclusive service   Dr 2100 base                         Cr 4200
//   item accepted, vendor collected    Dr 1200 receivable (commission)      Cr 4100
//   cancel, kept part (platform-held)  Dr 2100 kept                         Cr 2200 vendor share          Cr 4100 (rest) | 4200
//   cancel, vendor collected           Dr 1200 commission on the kept part  Cr 4100
//   vendor cancels                     Dr 1200 penalty                      Cr 4300
//   goodwill / dispute refund          Dr 1200 vendor share + Dr 4100 rest (or Dr 5100 when the platform bears it)   Cr 2100
//   settlement paid                    payout: Dr 2200 / Cr 1100            collect: Dr 1100 / Cr 1200
const ACCOUNTS = { bank: '1100', vendorReceivable: '1200', customerFunds: '2100', vendorPayable: '2200', commission: '4100', exclusive: '4200', penalties: '4300', platformCost: '5100' };
const SOURCE_LABEL = { payment: 'دفعة عميل', refund_payment: 'استرجاع للعميل', acceptance: 'قبول بند', refund: 'اعتماد استرجاع', refund_reversal: 'عكس استرجاع', settlement: 'تسوية مورد' };
const toHalalas = n => Math.round((Number(n) || 0) * 100);

function create() {
  async function post(h, { key, source, memo, caseId = null, providerId = null, at, lines }) {
    lines = lines.filter(l => l.amount > 0);
    if (!lines.length) return false;
    const d = lines.filter(l => l.side === 'debit').reduce((a, l) => a + l.amount, 0), c = lines.filter(l => l.side === 'credit').reduce((a, l) => a + l.amount, 0);
    if (d !== c) throw new Error(`ledger entry ${key} does not balance (${d} / ${c})`);
    const row = await h.one('INSERT INTO ledger_entries(source_key,source,memo,case_id,provider_id,entry_at) VALUES(?,?,?,?,?,?) ON CONFLICT(source_key) DO NOTHING RETURNING id', key, source, memo, caseId, providerId, at);
    if (!row) return false;
    for (const l of lines) await h.run('INSERT INTO ledger_lines(entry_id,account,debit_halalas,credit_halalas,case_id,provider_id,item_id) VALUES(?,?,?,?,?,?,?)',
      row.id, l.account, l.side === 'debit' ? l.amount : 0, l.side === 'credit' ? l.amount : 0, l.caseId ?? caseId, l.providerId ?? providerId, l.itemId ?? null);
    return true;
  }
  const D = (account, amount, extra = {}) => ({ account, amount, side: 'debit', ...extra });
  const C = (account, amount, extra = {}) => ({ account, amount, side: 'credit', ...extra });

  async function sync(h) {
    let n = 0;
    // ---- customer payments and refunds actually paid
    for (const p of await h.q(`SELECT p.* FROM case_payments p WHERE p.status='confirmed' AND NOT EXISTS (SELECT 1 FROM ledger_entries e WHERE e.source_key = CASE WHEN p.kind='refund' THEN 'refund-payment:' ELSE 'payment:' END || p.id) ORDER BY p.id LIMIT 1000`)) {
      const amt = toHalalas(p.amount), refund = p.kind === 'refund';
      n += await post(h, { key: (refund ? 'refund-payment:' : 'payment:') + p.id, source: refund ? 'refund_payment' : 'payment', memo: refund ? `استرجاع للعميل (${p.ref || ''})` : `دفعة عميل (${p.method || ''})`, caseId: p.case_id, at: p.created_at,
        lines: refund ? [D(ACCOUNTS.customerFunds, amt), C(ACCOUNTS.bank, amt)] : [D(ACCOUNTS.bank, amt), C(ACCOUNTS.customerFunds, amt)] }) ? 1 : 0;
    }
    // ---- accepted items: what the platform earned and what it owes the vendor
    for (const f of await h.q(`SELECT f.*, i.case_id FROM item_fees f JOIN case_items i ON i.id=f.case_item_id WHERE f.superseded_at IS NULL AND f.completed_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ledger_entries e WHERE e.source_key = 'acceptance:' || f.id) ORDER BY f.id LIMIT 1000`)) {
      const base = Number(f.base_halalas), com = Number(f.commission_halalas), net = Number(f.vendor_net_halalas), x = { itemId: f.case_item_id };
      let lines;
      if (f.source === 'exclusive') lines = [D(ACCOUNTS.customerFunds, base, x), C(ACCOUNTS.exclusive, base, x)];
      else if (f.collector === 'vendor') lines = [D(ACCOUNTS.vendorReceivable, com, x), C(ACCOUNTS.commission, com, x)];
      else lines = [D(ACCOUNTS.customerFunds, base, x), C(ACCOUNTS.vendorPayable, net, x), C(ACCOUNTS.commission, com, x)];
      n += await post(h, { key: 'acceptance:' + f.id, source: 'acceptance', memo: 'قبول بند', caseId: f.case_id, providerId: f.provider_id, at: f.completed_at, lines }) ? 1 : 0;
    }
    // ---- refunds: the kept part, the vendor's share, penalties; a withdrawn approval is reversed
    for (const r of await h.q(`SELECT r.* FROM refund_requests r WHERE r.status IN ('approved','executed','cancelled') ORDER BY r.id LIMIT 1000`)) {
      const calc = typeof r.calc === 'string' ? JSON.parse(r.calc) : r.calc, fee = r.item_id ? await h.one('SELECT * FROM item_fees WHERE case_item_id=? AND superseded_at IS NULL', r.item_id) : null;
      const providerId = fee ? fee.provider_id : null, vendorSide = !!(fee && fee.provider_id && fee.source !== 'exclusive'), adj = k => (calc.adjustments || []).filter(a => a.kind === k).reduce((a, x) => a + Math.abs(x.amount), 0);
      const lines = [], ex = { itemId: r.item_id }, refund = Number(r.refund_halalas), kept = Number(r.retained_halalas);
      if (r.kind === 'customer_cancel') {
        if (kept > 0) { const share = adj('cancel_share'); lines.push(D(ACCOUNTS.customerFunds, kept, ex), C(ACCOUNTS.vendorPayable, share, ex), C(vendorSide ? ACCOUNTS.commission : ACCOUNTS.exclusive, kept - share, ex)); }
        const com = adj('commission_on_retained'); if (com > 0) lines.push(D(ACCOUNTS.vendorReceivable, com, ex), C(ACCOUNTS.commission, com, ex));
      } else if (r.kind === 'vendor_cancel') { const pen = adj('penalty'); if (pen > 0) lines.push(D(ACCOUNTS.vendorReceivable, pen, ex), C(ACCOUNTS.penalties, pen, ex)); }
      else if (r.kind === 'goodwill' || r.kind === 'dispute') {
        if (refund > 0) { const share = adj('clawback'); lines.push(D(ACCOUNTS.vendorReceivable, share, ex)); lines.push(r.responsibility === 'vendor' ? D(ACCOUNTS.commission, refund - share, ex) : D(ACCOUNTS.platformCost, refund, ex)); lines.push(C(ACCOUNTS.customerFunds, refund, ex)); }
      }
      const live = r.status !== 'cancelled', at = r.decided_at || r.created_at, memo = `استرجاع #${r.id}`;
      if (live) n += await post(h, { key: 'refund:' + r.id, source: 'refund', memo, caseId: r.case_id, providerId, at, lines }) ? 1 : 0;
      else if (await h.one("SELECT 1 x FROM ledger_entries WHERE source_key=?", 'refund:' + r.id) && lines.length)
        n += await post(h, { key: 'refund-reversal:' + r.id, source: 'refund_reversal', memo: memo + ' (عكس)', caseId: r.case_id, providerId, at: r.decided_at || new Date(), lines: lines.map(l => ({ ...l, side: l.side === 'debit' ? 'credit' : 'debit' })) }) ? 1 : 0;
    }
    // ---- settlements paid
    for (const s of await h.q(`SELECT s.* FROM settlements s WHERE s.status='paid' AND NOT EXISTS (SELECT 1 FROM ledger_entries e WHERE e.source_key = 'settlement:' || s.id) ORDER BY s.id LIMIT 500`)) {
      const t = Number(s.total_halalas), payout = s.direction === 'payout';
      n += await post(h, { key: 'settlement:' + s.id, source: 'settlement', memo: `تسوية مورد #${s.id}${s.bank_ref ? ' (' + s.bank_ref + ')' : ''}`, providerId: s.provider_id, at: s.paid_at,
        lines: payout ? [D(ACCOUNTS.vendorPayable, t), C(ACCOUNTS.bank, t)] : [D(ACCOUNTS.bank, t), C(ACCOUNTS.vendorReceivable, t)] }) ? 1 : 0;
    }
    return n;
  }

  // ---- reads
  const range = (from, to, a) => { const w = []; if (from) { w.push('e.entry_at >= ?::date'); a.push(from); } if (to) { w.push("e.entry_at < (?::date + 1)"); a.push(to); } return w.length ? ' AND ' + w.join(' AND ') : ''; };
  async function trialBalance(h, { from, to } = {}) {
    const a = [], rows = await h.q(`SELECT a.code, a.name, a.type, a.normal, COALESCE(SUM(l.debit_halalas),0)::bigint debit, COALESCE(SUM(l.credit_halalas),0)::bigint credit
      FROM ledger_accounts a LEFT JOIN (SELECT l.* FROM ledger_lines l JOIN ledger_entries e ON e.id=l.entry_id WHERE true${range(from, to, a)}) l ON l.account=a.code GROUP BY a.code, a.name, a.type, a.normal ORDER BY a.code`, ...a);
    const out = rows.map(r => { const d = Number(r.debit), c = Number(r.credit); return { code: r.code, name: r.name, type: r.type, debit: d / 100, credit: c / 100, balance: (r.normal === 'debit' ? d - c : c - d) / 100 }; });
    return { accounts: out, totalDebit: out.reduce((s, r) => s + r.debit, 0), totalCredit: out.reduce((s, r) => s + r.credit, 0) };
  }
  // per vendor: what the platform owes it (2200) and what it owes the platform (1200)
  async function vendorBalances(h) {
    const rows = await h.q(`SELECT l.provider_id, p.name, COALESCE(SUM(CASE WHEN l.account='2200' THEN l.credit_halalas - l.debit_halalas END),0)::bigint payable,
      COALESCE(SUM(CASE WHEN l.account='1200' THEN l.debit_halalas - l.credit_halalas END),0)::bigint receivable
      FROM ledger_lines l JOIN providers p ON p.id=l.provider_id WHERE l.account IN ('1200','2200') AND l.provider_id IS NOT NULL GROUP BY l.provider_id, p.name ORDER BY p.name`);
    return rows.filter(r => Number(r.payable) !== 0 || Number(r.receivable) !== 0).map(r => ({ providerId: r.provider_id, provider: r.name, payable: Number(r.payable) / 100, receivable: Number(r.receivable) / 100, net: (Number(r.payable) - Number(r.receivable)) / 100 }));
  }
  // orders whose customer funds do not net to zero once they are closed or refunded: a reconciliation alarm
  async function unreconciled(h) {
    const rows = await h.q(`SELECT c.id, c.ref, c.stage, (SUM(l.credit_halalas) - SUM(l.debit_halalas))::bigint held FROM ledger_lines l JOIN cases c ON c.id=l.case_id WHERE l.account='2100' AND c.stage IN ('CLOSED','REFUNDED') GROUP BY c.id, c.ref, c.stage HAVING SUM(l.credit_halalas) <> SUM(l.debit_halalas) ORDER BY c.id LIMIT 200`);
    return rows.map(r => ({ caseId: r.id, ref: r.ref, stage: r.stage, held: Number(r.held) / 100 }));
  }
  async function entries(h, { from, to, account, providerId, limit = 500 } = {}) {
    const a = [], w = [range(from, to, a)]; if (account) { w.push('AND EXISTS (SELECT 1 FROM ledger_lines x WHERE x.entry_id=e.id AND x.account=?)'); a.push(String(account)); } if (providerId) { w.push('AND e.provider_id=?'); a.push(providerId); }
    const es = await h.q(`SELECT e.*, c.ref FROM ledger_entries e LEFT JOIN cases c ON c.id=e.case_id WHERE true ${w.join(' ')} ORDER BY e.id DESC LIMIT ${Math.min(2000, parseInt(limit, 10) || 500)}`, ...a);
    if (!es.length) return [];
    const ls = await h.q(`SELECT l.*, a.name FROM ledger_lines l JOIN ledger_accounts a ON a.code=l.account WHERE l.entry_id IN (${es.map(() => '?').join(',')}) ORDER BY l.id`, ...es.map(e => e.id));
    return es.map(e => ({ id: e.id, source: e.source, sourceLabel: SOURCE_LABEL[e.source], memo: e.memo, ref: e.ref, providerId: e.provider_id, at: e.entry_at,
      lines: ls.filter(l => l.entry_id === e.id).map(l => ({ account: l.account, name: l.name, debit: Number(l.debit_halalas) / 100, credit: Number(l.credit_halalas) / 100 })) }));
  }
  return { sync, post, trialBalance, vendorBalances, unreconciled, entries, ACCOUNTS, SOURCE_LABEL };
}
module.exports = create;
module.exports.ACCOUNTS = ACCOUNTS;
