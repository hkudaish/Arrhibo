'use strict';
// E-invoicing readiness (ZATCA-style). What this does, and what it deliberately does not:
//   DOES   - gives every invoice issued after e-invoicing is switched on: a UUID, a gapless counter (ICV), the hash of the previous invoice (PIH),
//            a UBL 2.1 XML document, its SHA-256 hash, and the basic QR payload (TLV, base64) when the seller has a tax number;
//            keeps a submission queue with retries, and a transport that reports (simplified invoices) or clears (standard invoices) through
//            the authority's API with the onboarding credentials (CSID) set by the administrator.
//   DOES NOT - sign the XML. The authority only accepts invoices signed with the certificate issued to the seller at onboarding; the signer is
//            therefore a plug-in. Until one is configured every submission stays «blocked» and nothing is sent. The XML structure and the hash
//            have not been validated against the authority's sandbox, so nothing here is a claim of certification.
//   Money in the XML is whole halalas rendered with two decimals; the XML text is deterministic (no free whitespace), so its hash is reproducible.
const crypto = require('node:crypto');

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const money = h => (Number(h) / 100).toFixed(2);
const sha256b64 = s => crypto.createHash('sha256').update(s, 'utf8').digest('base64');
// the "previous invoice hash" of the very first invoice: base64 of the hex SHA-256 of "0"
const INITIAL_PIH = Buffer.from(crypto.createHash('sha256').update('0').digest('hex')).toString('base64');
const MODES = ['simulation', 'sandbox', 'production'];
const PATH = { reporting: '/invoices/reporting/single', clearance: '/invoices/clearance/single' };
const MAX_ATTEMPTS = 8;

// basic QR payload: TLV with 1 seller name, 2 tax number, 3 timestamp (UTC ISO), 4 total with VAT, 5 VAT
function tlv(fields) {
  return Buffer.concat(fields.map(([tag, value]) => { const v = Buffer.from(String(value), 'utf8'); if (v.length > 255) throw new Error('TLV value too long'); return Buffer.concat([Buffer.from([tag, v.length]), v]); })).toString('base64');
}
function untlv(b64) { const b = Buffer.from(b64, 'base64'), out = {}; for (let i = 0; i < b.length;) { out[b[i]] = b.subarray(i + 2, i + 2 + b[i + 1]).toString('utf8'); i += 2 + b[i + 1]; } return out; }

// one invoice row (with parsed seller/buyer/lines) -> UBL 2.1 text
function ubl(inv, { uuid, icv, pih, kind, original }) {
  const s = inv.seller, b = inv.buyer, at = new Date(inv.issued_at), date = at.toISOString().slice(0, 10), time = at.toISOString().slice(11, 19) + 'Z';
  const credit = inv.kind === 'credit_note', rate = inv.vat_rate_bp / 100, cat = inv.vat_rate_bp > 0 ? `<cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>${rate.toFixed(2)}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>`
    : '<cac:TaxCategory><cbc:ID>O</cbc:ID><cbc:Percent>0.00</cbc:Percent><cbc:TaxExemptionReason>غير مطبقة</cbc:TaxExemptionReason><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>';
  const party = (p, tag, id) => `<cac:${tag}><cac:Party>${p.crNumber ? `<cac:PartyIdentification><cbc:ID schemeID="CRN">${esc(p.crNumber)}</cbc:ID></cac:PartyIdentification>` : ''}<cac:PostalAddress><cbc:StreetName>${esc(p.address || '')}</cbc:StreetName><cbc:CityName>${esc(p.city || '')}</cbc:CityName><cac:Country><cbc:IdentificationCode>SA</cbc:IdentificationCode></cac:Country></cac:PostalAddress>${id ? `<cac:PartyTaxScheme><cbc:CompanyID>${esc(id)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : ''}<cac:PartyLegalEntity><cbc:RegistrationName>${esc(p.name || '')}</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:${tag}>`;
  const lines = inv.lines.map((l, i) => `<cac:InvoiceLine><cbc:ID>${i + 1}</cbc:ID><cbc:InvoicedQuantity unitCode="PCE">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="SAR">${money(l.amount)}</cbc:LineExtensionAmount><cac:Item><cbc:Name>${esc(l.title)}</cbc:Name>${cat.replace('<cac:TaxCategory>', '<cac:ClassifiedTaxCategory>').replace('</cac:TaxCategory>', '</cac:ClassifiedTaxCategory>')}</cac:Item><cac:Price><cbc:PriceAmount currencyID="SAR">${money(l.amount)}</cbc:PriceAmount></cac:Price></cac:InvoiceLine>`).join('');
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">` +
    `<cbc:ProfileID>reporting:1.0</cbc:ProfileID><cbc:ID>${esc(inv.number)}</cbc:ID><cbc:UUID>${esc(uuid)}</cbc:UUID><cbc:IssueDate>${date}</cbc:IssueDate><cbc:IssueTime>${time}</cbc:IssueTime>` +
    `<cbc:InvoiceTypeCode name="${kind === 'clearance' ? '0100000' : '0200000'}">${credit ? '381' : '388'}</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>SAR</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>SAR</cbc:TaxCurrencyCode>` +
    (credit && original ? `<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>${esc(original)}</cbc:ID></cac:InvoiceDocumentReference></cac:BillingReference>` : '') +
    `<cac:AdditionalDocumentReference><cbc:ID>ICV</cbc:ID><cbc:UUID>${icv}</cbc:UUID></cac:AdditionalDocumentReference>` +
    `<cac:AdditionalDocumentReference><cbc:ID>PIH</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${esc(pih)}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>` +
    party(s, 'AccountingSupplierParty', s.vatNumber) + party({ name: b.name, city: b.city, address: '' }, 'AccountingCustomerParty', '') +
    `<cac:TaxTotal><cbc:TaxAmount currencyID="SAR">${money(inv.vat_halalas)}</cbc:TaxAmount></cac:TaxTotal>` +
    `<cac:TaxTotal><cbc:TaxAmount currencyID="SAR">${money(inv.vat_halalas)}</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="SAR">${money(inv.subtotal_halalas)}</cbc:TaxableAmount><cbc:TaxAmount currencyID="SAR">${money(inv.vat_halalas)}</cbc:TaxAmount>${cat}</cac:TaxSubtotal></cac:TaxTotal>` +
    `<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="SAR">${money(inv.subtotal_halalas)}</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="SAR">${money(inv.subtotal_halalas)}</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="SAR">${money(inv.total_halalas)}</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="SAR">${money(inv.total_halalas)}</cbc:PayableAmount></cac:LegalMonetaryTotal>` +
    lines + '</Invoice>';
}

function create({ fail, secretbox, signer = null, fetchImpl = (...a) => fetch(...a) }) {
  const parse = v => typeof v === 'string' ? JSON.parse(v) : v;
  async function config(h) {
    let c = { enabled: false, mode: 'simulation', baseUrl: '', csid: '', hasSecret: false, enabledAt: null };
    try { const r = await h.one("SELECT value FROM gateway_config WHERE key='einvoice.config'"); if (r) { const j = JSON.parse(r.value); c = { ...c, ...j, hasSecret: !!j.secret }; delete c.secret; } } catch { /* default */ }
    return c;
  }
  const rawConfig = async h => { try { const r = await h.one("SELECT value FROM gateway_config WHERE key='einvoice.config'"); return r ? JSON.parse(r.value) : {}; } catch { return {}; } };
  async function setConfig(h, b) {
    b = b || {}; const cur = await rawConfig(h), mode = String(b.mode || cur.mode || 'simulation'); if (!MODES.includes(mode)) fail('BAD_MODE', 'الوضع: محاكاة أو تجريبي أو إنتاج');
    const baseUrl = String(b.baseUrl ?? cur.baseUrl ?? '').trim();
    if (baseUrl) { let u; try { u = new URL(baseUrl); } catch { fail('BAD_URL', 'رابط الخدمة غير صالح'); } if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) fail('BAD_URL', 'رابط الخدمة يجب أن يكون https'); }
    const csid = String(b.csid ?? cur.csid ?? '').trim().slice(0, 4000);
    let secret = cur.secret || ''; if (b.secret) { if (!secretbox.key()) fail('NO_KEY', 'مفتاح التشفير غير مهيأ على الخادم', 503); secret = secretbox.enc(String(b.secret).slice(0, 4000)); }
    const enabled = !!b.enabled;
    if (enabled && mode !== 'simulation' && !(baseUrl && csid && secret)) fail('INCOMPLETE', 'الوضع التجريبي والإنتاج يحتاجان رابط الخدمة وبيانات الاعتماد (CSID وسرّه)');
    const enabledAt = enabled ? (cur.enabled && cur.enabledAt ? cur.enabledAt : new Date().toISOString()) : cur.enabledAt || null;
    await h.run('INSERT INTO gateway_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', 'einvoice.config', JSON.stringify({ enabled, mode, baseUrl, csid, secret, enabledAt }));
    await h.run("UPDATE einvoice_submissions SET status='pending', last_error=NULL WHERE status='blocked'");     // a changed setup gets another go
    return config(h);
  }

  // give every invoice issued since the switch-on its document, in issue order, extending the chain
  async function prepare(h) {
    const cfg = await config(h); if (!cfg.enabled || !cfg.enabledAt) return 0;
    const rows = await h.q(`SELECT i.* FROM invoices i WHERE i.issued_at >= ?::timestamptz AND NOT EXISTS (SELECT 1 FROM einvoice_documents d WHERE d.invoice_id=i.id) ORDER BY i.id LIMIT 200`, cfg.enabledAt);
    if (!rows.length) return 0;
    const chain = await h.one('SELECT * FROM einvoice_chain WHERE id=1 FOR UPDATE'); let icv = chain.last_icv, last = chain.last_hash || INITIAL_PIH, n = 0;
    for (const r of rows) {
      const inv = { ...r, seller: parse(r.seller), buyer: parse(r.buyer), lines: parse(r.lines) }, original = r.credit_for ? (await h.one('SELECT number FROM invoices WHERE id=?', r.credit_for) || {}).number : null;
      const kind = (r.kind === 'commission' || (r.credit_for && (await h.one('SELECT kind FROM invoices WHERE id=?', r.credit_for) || {}).kind === 'commission')) ? 'clearance' : 'reporting';
      icv += 1; const uuid = crypto.randomUUID(), xml = ubl(inv, { uuid, icv, pih: last, kind, original }), hash = sha256b64(xml);
      const qr = inv.seller.vatNumber ? tlv([[1, inv.seller.name], [2, inv.seller.vatNumber], [3, new Date(r.issued_at).toISOString().slice(0, 19) + 'Z'], [4, money(r.total_halalas)], [5, money(r.vat_halalas)]]) : null;
      await h.run('INSERT INTO einvoice_documents(invoice_id,uuid,icv,previous_hash,invoice_hash,xml,qr) VALUES(?,?,?,?,?,?,?)', r.id, uuid, icv, last, hash, xml, qr);
      await h.run('INSERT INTO einvoice_submissions(invoice_id,mode) VALUES(?,?)', r.id, kind);
      last = hash; n++;
    }
    await h.run('UPDATE einvoice_chain SET last_icv=?, last_hash=? WHERE id=1', icv, last); return n;
  }

  // send what is due. Without a signer nothing is sent: the submission is marked blocked and says why.
  async function process(h) {
    const cfg = await config(h), raw = await rawConfig(h); if (!cfg.enabled) return { sent: 0 };
    const due = await h.q("SELECT s.*, d.xml, d.invoice_hash, d.uuid FROM einvoice_submissions s JOIN einvoice_documents d ON d.invoice_id=s.invoice_id WHERE s.status IN ('pending','failed') AND s.attempts < ? AND s.next_attempt_at <= now() ORDER BY s.id LIMIT 50", MAX_ATTEMPTS);
    let sent = 0;
    for (const s of due) {
      const block = why => h.run("UPDATE einvoice_submissions SET status='blocked', last_error=?, updated_at=now() WHERE id=?", why, s.id);
      if (cfg.mode === 'simulation') { await block('وضع المحاكاة: لم يُرسل شيء إلى الهيئة'); continue; }
      if (!signer) { await block('التوقيع الرقمي غير مهيأ: لا يُرسل شيء قبل ربط شهادة التوقيع'); continue; }
      let status = 'failed', error = null, response = null;
      try {
        const signed = await signer({ xml: s.xml, hash: s.invoice_hash, uuid: s.uuid }), secret = secretbox.dec(raw.secret || '');
        const res = await fetchImpl(cfg.baseUrl.replace(/\/$/, '') + PATH[s.mode], { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Accept-Version': 'V2', 'Accept-Language': 'ar', Authorization: 'Basic ' + Buffer.from(`${cfg.csid}:${secret}`).toString('base64') },
          body: JSON.stringify({ invoiceHash: signed.invoiceHash || s.invoice_hash, uuid: s.uuid, invoice: Buffer.from(signed.xml, 'utf8').toString('base64') }), signal: AbortSignal.timeout(20000) });
        const text = await res.text(); try { response = JSON.parse(text); } catch { response = { raw: text.slice(0, 500) }; }
        if (res.status === 200 || res.status === 202) { status = s.mode === 'clearance' ? 'cleared' : 'reported'; sent++; }
        else if (res.status >= 400 && res.status < 500) { status = 'rejected'; error = `رفضته الهيئة (${res.status})`; }
        else error = `خطأ من الخدمة (${res.status})`;
      } catch (e) { error = 'تعذر الاتصال: ' + String(e.message || e).slice(0, 200); }
      const attempts = s.attempts + 1, wait = Math.min(720, 5 * 2 ** attempts);
      await h.run('UPDATE einvoice_submissions SET status=?, attempts=?, last_error=?, response=?::jsonb, next_attempt_at=now() + make_interval(mins => ?::int), updated_at=now() WHERE id=?', status, attempts, error, response ? JSON.stringify(response) : null, wait, s.id);
    }
    return { sent };
  }
  async function status(h) {
    const cfg = await config(h), counts = await h.q('SELECT status, count(*)::int n FROM einvoice_submissions GROUP BY status'), chain = await h.one('SELECT last_icv FROM einvoice_chain WHERE id=1');
    const reasons = []; if (!cfg.enabled) reasons.push('الفوترة الإلكترونية غير مفعّلة');
    if (cfg.mode === 'simulation') reasons.push('وضع المحاكاة: لا إرسال إلى الهيئة'); else if (!cfg.baseUrl || !cfg.csid || !cfg.hasSecret) reasons.push('بيانات الاعتماد لدى الهيئة غير مكتملة');
    if (!signer) reasons.push('التوقيع الرقمي بالشهادة غير مهيأ، ولن تقبل الهيئة فاتورة غير موقعة');
    return { config: cfg, counts: Object.fromEntries(counts.map(c => [c.status, c.n])), lastIcv: chain.last_icv, readyToSend: reasons.length === 0, reasons };
  }
  async function submissions(h) {
    return (await h.q(`SELECT s.id, s.invoice_id, s.mode, s.status, s.attempts, s.last_error, s.next_attempt_at, s.updated_at, i.number, d.icv, d.qr IS NOT NULL has_qr FROM einvoice_submissions s JOIN invoices i ON i.id=s.invoice_id JOIN einvoice_documents d ON d.invoice_id=s.invoice_id ORDER BY s.id DESC LIMIT 200`))
      .map(r => ({ id: r.id, invoiceId: r.invoice_id, number: r.number, icv: r.icv, mode: r.mode, status: r.status, attempts: r.attempts, error: r.last_error, nextAttemptAt: r.next_attempt_at, updatedAt: r.updated_at, hasQr: r.has_qr }));
  }
  const documentOf = (h, invoiceId) => h.one('SELECT * FROM einvoice_documents WHERE invoice_id=?', invoiceId);
  return { config, setConfig, prepare, process, status, submissions, documentOf, MODES };
}
module.exports = create;
module.exports.tlv = tlv;
module.exports.untlv = untlv;
module.exports.ubl = ubl;
module.exports.INITIAL_PIH = INITIAL_PIH;
module.exports.sha256b64 = sha256b64;
