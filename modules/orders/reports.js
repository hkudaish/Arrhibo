'use strict';
// Financial and operational reports for a period, read from the ledger and the order records. CSV files open in Excel (UTF-8 with a BOM);
// the on-screen report prints to PDF from the browser. Amounts in SAR.
const csvCell = v => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? '"' + s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1") + '"' : s; };   // also neutralises spreadsheet formulas
const toCsv = (columns, rows) => '﻿' + [columns.map(c => csvCell(c[1])).join(','), ...rows.map(r => columns.map(c => csvCell(r[c[0]])).join(','))].join('\r\n') + '\r\n';
const day = v => v && /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : null;

function create({ ledger }) {
  const window_ = (col, from, to, a) => { const w = []; if (from) { w.push(`${col} >= ?::date`); a.push(from); } if (to) { w.push(`${col} < (?::date + 1)`); a.push(to); } return w.length ? ' AND ' + w.join(' AND ') : ''; };

  async function finance(h, q = {}) {
    const from = day(q.from), to = day(q.to);
    await ledger.sync(h);
    const a1 = [], bank = await h.q(`SELECT e.source, COALESCE(SUM(l.debit_halalas),0)::bigint d, COALESCE(SUM(l.credit_halalas),0)::bigint c FROM ledger_lines l JOIN ledger_entries e ON e.id=l.entry_id WHERE l.account='1100'${window_('e.entry_at', from, to, a1)} GROUP BY e.source`, ...a1);
    const b = Object.fromEntries(bank.map(r => [r.source, { in: Number(r.d) / 100, out: Number(r.c) / 100 }]));
    const tb = await ledger.trialBalance(h, { from, to }), all = await ledger.trialBalance(h), bal = (t, code) => (t.accounts.find(x => x.code === code) || {}).balance || 0;
    const a2 = [], refunds = await h.q(`SELECT kind, status, count(*)::int n, COALESCE(SUM(refund_halalas),0)::bigint refund FROM refund_requests WHERE true${window_('created_at', from, to, a2)} GROUP BY kind, status ORDER BY kind, status`, ...a2);
    const a3 = [], dsp = await h.one(`SELECT count(*)::int opened, count(*) FILTER (WHERE status='resolved')::int resolved, count(*) FILTER (WHERE status='rejected')::int rejected,
      COALESCE(round(avg(extract(epoch FROM (resolved_at - created_at))/3600) FILTER (WHERE resolved_at IS NOT NULL))::int, 0) avg_hours FROM disputes WHERE true${window_('created_at', from, to, a3)}`, ...a3);
    const live = await h.one("SELECT count(*) FILTER (WHERE status IN ('open','awaiting_vendor','under_review'))::int open, count(*) FILTER (WHERE status IN ('open','awaiting_vendor','under_review') AND now() > resolve_due_at)::int overdue FROM disputes");
    const revenue = { commission: bal(tb, '4100'), exclusive: bal(tb, '4200'), penalties: bal(tb, '4300'), platformCost: bal(tb, '5100') };
    return {
      period: { from, to },
      cash: { collected: (b.payment || { in: 0 }).in, refundedToCustomers: (b.refund_payment || { out: 0 }).out, paidToVendors: (b.settlement || { out: 0 }).out, collectedFromVendors: (b.settlement || { in: 0 }).in },
      revenue: { ...revenue, net: Number((revenue.commission + revenue.exclusive + revenue.penalties - revenue.platformCost).toFixed(2)) },
      position: { customerFundsHeld: bal(all, '2100'), owedToVendors: bal(all, '2200'), owedByVendors: bal(all, '1200'), cash: bal(all, '1100') },
      refunds: refunds.map(r => ({ kind: r.kind, status: r.status, count: r.n, amount: Number(r.refund) / 100 })),
      disputes: { opened: dsp.opened, resolved: dsp.resolved, rejected: dsp.rejected, avgResolutionHours: dsp.avg_hours, openNow: live.open, overdueNow: live.overdue },
      balanced: Math.abs(all.totalDebit - all.totalCredit) < 0.005,
    };
  }
  // one row per vendor: volume, commission, cancellations and complaints in the period
  async function vendors(h, q = {}) {
    const from = day(q.from), to = day(q.to), a = [], b = [], c = [];
    const rows = await h.q(`SELECT p.id, p.name,
      (SELECT count(*) FROM item_fees f WHERE f.provider_id=p.id AND f.superseded_at IS NULL AND f.completed_at IS NOT NULL${window_('f.completed_at', from, to, a)})::int accepted,
      (SELECT COALESCE(SUM(f.base_halalas),0) FROM item_fees f WHERE f.provider_id=p.id AND f.superseded_at IS NULL AND f.completed_at IS NOT NULL${window_('f.completed_at', from, to, a.slice())})::bigint volume,
      (SELECT COALESCE(SUM(f.commission_halalas),0) FROM item_fees f WHERE f.provider_id=p.id AND f.superseded_at IS NULL AND f.completed_at IS NOT NULL${window_('f.completed_at', from, to, a.slice())})::bigint commission,
      (SELECT count(*) FROM refund_requests r JOIN item_fees f ON f.case_item_id=r.item_id AND f.superseded_at IS NULL WHERE f.provider_id=p.id AND r.kind='vendor_cancel' AND r.status IN ('approved','executed')${window_('r.created_at', from, to, b)})::int cancels,
      (SELECT count(*) FROM disputes d WHERE d.provider_id=p.id${window_('d.created_at', from, to, c)})::int disputes
      FROM providers p WHERE p.kind='vendor' ORDER BY p.name`, ...a, ...a, ...a, ...b, ...c);
    return rows.map(r => ({ providerId: r.id, provider: r.name, accepted: r.accepted, volume: Number(r.volume) / 100, commission: Number(r.commission) / 100, vendorCancellations: r.cancels, disputes: r.disputes, disputeRate: r.accepted ? Number((r.disputes / r.accepted * 100).toFixed(1)) : 0 }));
  }
  return { finance, vendors, toCsv, day };
}
module.exports = create;
module.exports.toCsv = toCsv;
module.exports.csvCell = csvCell;
