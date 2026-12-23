'use strict';
// Messaging between the customer and the vendor of an order item, through the platform, with detection of attempts to take the deal off it.
//   - Contact details (phone numbers, e-mail, links, handles, bank accounts) are masked for the other side; staff see the original and the flags.
//   - A vendor's message that carries contact details or asks to be paid elsewhere opens a violation (one per message) for staff to uphold or
//     dismiss; upholding records an action (a warning, or a recommendation to suspend: nothing is suspended automatically). The vendor may
//     object within 3 working days (Sunday-Thursday) of the decision. A customer's message is masked and flagged, never penalised.
//   - Messages are never edited or deleted.
// Detection works on text normalised to Latin digits (Arabic-Indic and Persian digits count) and tolerates separators between digits.
const MASK = '••••••';
const DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };
const latin = s => s.replace(/[٠-٩۰-۹]/g, c => DIGITS[c]);                // same length, so spans map back to the original text
const noMarks = s => s.replace(/[ً-ٰٟـ]/g, '');         // diacritics and tatweel, same length is NOT kept: used for phrases only
const RANK = { info: 1, warning: 2, major: 3 };
const WORD_DIGITS = /(?:صفر|واحد|اثنين|اثنان|ثلاثة|ثلاث|اربعة|أربعة|خمسة|ستة|سبعة|ثمانية|تسعة|zero|one|two|three|four|five|six|seven|eight|nine)(?:[\s,.\-]+(?:صفر|واحد|اثنين|اثنان|ثلاثة|ثلاث|اربعة|أربعة|خمسة|ستة|سبعة|ثمانية|تسعة|zero|one|two|three|four|five|six|seven|eight|nine)){6,}/gi;
const PHRASES = /خارج\s+المنصة|بدون\s+(?:عمولة|المنصة|وسيط)|تحويل\s+مباشر|حو(?:ل|لي)\s+(?:لي|لحسابي|على)|ادفع\s+لي|حسابي\s+البنكي|رقم\s+حسابي|outside\s+the\s+platform|pay\s+me\s+directly/i;
const APPS = /واتس(?:اب)?|whats\s?app|تلجرام|تلغرام|telegram|سناب|snap(?:chat)?|انستقرام|انستا|instagram|تيك\s?توك|tiktok/i;
const PAY_LINK = /paypal|stcpay|stc\s?pay|tabby|tamara|pay\.|payment|checkout/i;

function detect(text) {
  const t = String(text ?? ''), n = latin(t), spans = [], flags = new Map();
  const add = (type, severity, from, to, mask = true) => { const cur = flags.get(type); if (!cur || RANK[severity] > RANK[cur]) flags.set(type, severity); if (mask) spans.push([from, to]); };
  for (const m of n.matchAll(/\bSA\d{2}(?:[ \-]?[0-9A-Z]{4}){5}\b/gi)) add('iban', 'major', m.index, m.index + m[0].length);
  const emails = [];
  for (const m of n.matchAll(/[^\s@<>"'()]+@[^\s@<>"'()]+\.[a-z]{2,}/gi)) { add('email', 'warning', m.index, m.index + m[0].length); emails.push([m.index, m.index + m[0].length]); }
  for (const m of n.matchAll(/(?:https?:\/\/|www\.)\S+|\b[a-z0-9][a-z0-9-]*\.(?:com|net|org|sa|me|io|co|app|link|ly|gl|ae)\b(?:\/\S*)?|\b(?:wa\.me|t\.me|bit\.ly)\/\S*/gi)) if (!emails.some(([a, b]) => m.index >= a && m.index < b)) add(PAY_LINK.test(m[0]) ? 'payment_link' : 'link', PAY_LINK.test(m[0]) ? 'major' : 'warning', m.index, m.index + m[0].length);
  for (const m of n.matchAll(/(?:\+|00)?\d(?:[\s.\-()]{0,2}\d){8,14}/g)) {
    const d = m[0].replace(/\D/g, ''); if (/^(?:00966|966|0)?5\d{8}$/.test(d) || /^(?:00966|966|0)?1[1-9]\d{7}$/.test(d)) add('phone', 'warning', m.index, m.index + m[0].length);
  }
  for (const m of n.matchAll(WORD_DIGITS)) add('phone_words', 'warning', m.index, m.index + m[0].length);
  for (const m of n.matchAll(/(?:^|[\s(])(@[a-z0-9_.]{3,})/gi)) add('handle', 'warning', m.index + m[0].length - m[1].length, m.index + m[0].length);
  if (PHRASES.test(noMarks(n))) add('payment_redirect', 'major', 0, 0, false);
  if (APPS.test(n)) add('app_mention', 'info', 0, 0, false);
  // mask the spans (merged), keeping the rest of the text as typed
  spans.sort((a, b) => a[0] - b[0]); const merged = [];
  for (const s of spans) { const last = merged[merged.length - 1]; if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]); else merged.push([...s]); }
  let out = '', pos = 0; for (const [a, b] of merged) { out += t.slice(pos, a) + MASK; pos = b; } out += t.slice(pos);
  const list = [...flags].map(([type, severity]) => ({ type, severity })), top = list.reduce((m, f) => Math.max(m, RANK[f.severity]), 0);
  return { flags: list, masked: out, changed: out !== t, severity: top === 3 ? 'major' : top === 2 ? 'warning' : top === 1 ? 'info' : null };
}

// whole working days (Sunday-Thursday, Riyadh) after `from` up to `to`
function workingDaysBetween(from, to) {
  const ri = d => new Date(new Date(d).toLocaleString('en-US', { timeZone: 'Asia/Riyadh' })); let a = ri(from), b = ri(to), n = 0;
  a = new Date(a.getFullYear(), a.getMonth(), a.getDate()); b = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  for (let d = new Date(a.getTime() + 864e5); d <= b; d = new Date(d.getTime() + 864e5)) if (![5, 6].includes(d.getDay())) n++;
  return n;
}
const OBJECTION_DAYS = 3, ESCALATE_AT = 3;
const KIND_LABEL = { off_platform_contact: 'مشاركة وسيلة تواصل خارج المنصة', payment_redirect: 'محاولة الدفع خارج المنصة', other: 'أخرى' };
const STATUS_LABEL = { open: 'قيد المراجعة', upheld: 'مثبتة', dismissed: 'مرفوضة', objected: 'اعتراض المورد قيد النظر' };
const ACTION_LABEL = { none: 'بلا إجراء', warning: 'إنذار', suspension_recommended: 'يُوصى بالإيقاف' };

function create({ fail, log }) {
  const parse = v => typeof v === 'string' ? JSON.parse(v) : v;
  async function post(h, { itemId, side, sender, body }, scope = {}) {
    const it = await h.one('SELECT i.*, c.user_id, c.status case_status, c.stage case_stage FROM case_items i JOIN cases c ON c.id=i.case_id WHERE i.id=?', parseInt(itemId, 10) || 0); if (!it) fail('NOT_FOUND', 'الخدمة غير موجودة', 404);
    if (side === 'customer' && it.user_id !== scope.userId) fail('NOT_FOUND', 'الخدمة غير موجودة', 404);
    if (side === 'vendor' && it.provider_id !== scope.providerId) fail('NOT_FOUND', 'الخدمة غير موجودة', 404);
    const prov = it.provider_id ? await h.one('SELECT kind FROM providers WHERE id=?', it.provider_id) : null;
    if (!prov || prov.kind !== 'vendor') fail('NO_VENDOR', 'هذه الخدمة تنفّذها المنصة؛ راسل فريق الدعم من صفحة الطلب', 409);
    if (side !== 'staff' && (it.case_status !== 'open' || ['PENDING', 'CANCELLED'].includes(it.stage))) fail('NOT_OPEN', 'المراسلة متاحة بعد إسناد الخدمة وما دام الطلب قائماً', 409);
    const text = String(body ?? '').replace(/\r\n/g, '\n').trim().slice(0, 2000); if (!text) fail('EMPTY', 'اكتب رسالتك');
    if (Number((await h.one("SELECT count(*) n FROM case_messages WHERE item_id=? AND side=? AND created_at > now() - interval '1 hour'", it.id, side)).n) >= 30) fail('SLOW_DOWN', 'رسائل كثيرة في وقت قصير، حاول بعد قليل', 429);
    const d = side === 'staff' ? { flags: [], masked: text, changed: false, severity: null } : detect(text);
    const id = await h.ins('INSERT INTO case_messages(case_id,item_id,provider_id,side,sender,body,original,flags,masked) VALUES(?,?,?,?,?,?,?,?::jsonb,?)', it.case_id, it.id, it.provider_id, side, sender, d.masked, text, JSON.stringify(d.flags), d.changed);
    if (d.severity && d.severity !== 'info') await log(h, it.case_id, sender, 'message_flag', `رسالة مرصودة (${d.flags.map(f => f.type).join('، ')}) على «${it.title}»`, { messageId: id }, { itemId: it.id });
    // a vendor trying to take the customer away from the platform opens a violation for staff to rule on
    const redirect = d.flags.some(f => ['payment_redirect', 'iban', 'payment_link'].includes(f.type)), contact = d.flags.some(f => ['phone', 'phone_words', 'email', 'link', 'handle'].includes(f.type));
    if (side === 'vendor' && (redirect || contact)) await h.run("INSERT INTO vendor_violations(provider_id,kind,severity,message_id,case_id,detail) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING", it.provider_id, redirect ? 'payment_redirect' : 'off_platform_contact', redirect ? 'major' : 'warning', id, it.case_id, `رسالة على «${it.title}»: ${d.flags.map(f => f.type).join('، ')}`);
    return { id, masked: d.changed, flagged: !!d.severity && d.severity !== 'info' };
  }
  const mview = (m, staff) => ({ id: m.id, itemId: m.item_id, side: m.side, body: m.body, at: m.created_at, masked: m.masked, ...(staff ? { sender: m.sender, original: m.original, flags: parse(m.flags), reviewedBy: m.reviewed_by, reviewedAt: m.reviewed_at } : {}) });
  async function thread(h, itemId, side, scope = {}) {
    const it = await h.one('SELECT i.provider_id, i.title, c.user_id FROM case_items i JOIN cases c ON c.id=i.case_id WHERE i.id=?', parseInt(itemId, 10) || 0); if (!it) fail('NOT_FOUND', 'الخدمة غير موجودة', 404);
    if (side === 'customer' && it.user_id !== scope.userId) fail('NOT_FOUND', 'الخدمة غير موجودة', 404);
    if (side === 'vendor' && it.provider_id !== scope.providerId) fail('NOT_FOUND', 'الخدمة غير موجودة', 404);
    return { title: it.title, messages: (await h.q('SELECT * FROM case_messages WHERE item_id=? ORDER BY id', itemId)).map(m => mview(m, side === 'staff')) };
  }
  async function flagged(h, { reviewed } = {}) {
    const rows = await h.q(`SELECT m.*, c.ref, i.title, p.name provider FROM case_messages m JOIN cases c ON c.id=m.case_id JOIN case_items i ON i.id=m.item_id LEFT JOIN providers p ON p.id=m.provider_id WHERE m.flags <> '[]'::jsonb ${reviewed === false ? 'AND m.reviewed_at IS NULL' : ''} ORDER BY m.id DESC LIMIT 200`);
    return rows.map(m => ({ ...mview(m, true), ref: m.ref, item: m.title, provider: m.provider }));
  }
  async function review(h, id, actor) { if (!(await h.one('SELECT 1 x FROM case_messages WHERE id=?', id))) fail('NOT_FOUND', 'الرسالة غير موجودة', 404); await h.run('UPDATE case_messages SET reviewed_by=?, reviewed_at=now() WHERE id=? AND reviewed_at IS NULL', actor, id); return { ok: true }; }

  // ---- violations
  const vview = v => ({ id: v.id, providerId: v.provider_id, provider: v.provider, kind: v.kind, kindLabel: KIND_LABEL[v.kind], severity: v.severity, messageId: v.message_id, ref: v.ref, detail: v.detail, status: v.status, statusLabel: STATUS_LABEL[v.status],
    action: v.action, actionLabel: ACTION_LABEL[v.action], decisionNote: v.decision_note, decidedBy: v.decided_by, decidedAt: v.decided_at, objection: v.objection, objectedAt: v.objected_at, createdAt: v.created_at,
    objectable: ['open', 'upheld'].includes(v.status) && (v.status === 'open' || (v.decided_at && workingDaysBetween(v.decided_at, new Date()) <= OBJECTION_DAYS)) });
  async function violations(h, { providerId, status } = {}) {
    const w = [], a = []; if (providerId) { w.push('v.provider_id=?'); a.push(providerId); } if (status && STATUS_LABEL[status]) { w.push('v.status=?'); a.push(status); }
    return (await h.q(`SELECT v.*, p.name provider, c.ref FROM vendor_violations v JOIN providers p ON p.id=v.provider_id LEFT JOIN cases c ON c.id=v.case_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY (v.status IN ('open','objected')) DESC, v.id DESC LIMIT 300`, ...a)).map(vview);
  }
  async function standing(h) {
    return (await h.q(`SELECT v.provider_id, p.name, count(*) FILTER (WHERE v.status='upheld' AND v.created_at > now() - interval '12 months')::int upheld, count(*) FILTER (WHERE v.status IN ('open','objected'))::int pending
      FROM vendor_violations v JOIN providers p ON p.id=v.provider_id GROUP BY v.provider_id, p.name ORDER BY 3 DESC, 4 DESC`)).map(r => ({ providerId: r.provider_id, provider: r.name, upheld12m: r.upheld, pending: r.pending, escalate: r.upheld >= ESCALATE_AT }));
  }
  async function decide(h, id, { outcome, action, note }, actor) {
    const v = await h.one('SELECT * FROM vendor_violations WHERE id=? FOR UPDATE', id); if (!v) fail('NOT_FOUND', 'المخالفة غير موجودة', 404);
    if (!['open', 'objected'].includes(v.status)) fail('BAD_STATE', 'صدر قرار في هذه المخالفة', 409);
    if (!['upheld', 'dismissed'].includes(outcome)) fail('BAD_OUTCOME', 'اختر: إثبات المخالفة أو رفضها');
    const why = String(note || '').trim().slice(0, 500); if (!why) fail('NOTE_REQUIRED', 'اكتب أساس القرار');
    if (outcome === 'upheld' && !['none', 'warning', 'suspension_recommended'].includes(action)) fail('ACTION_REQUIRED', 'اختر الإجراء: بلا إجراء أو إنذار أو التوصية بالإيقاف');
    await h.run('UPDATE vendor_violations SET status=?, action=?, decision_note=?, decided_by=?, decided_at=now() WHERE id=?', outcome, outcome === 'upheld' ? action : 'none', why, actor, id); return { ok: true };
  }
  async function object(h, id, text, providerId) {
    const v = await h.one('SELECT * FROM vendor_violations WHERE id=? FOR UPDATE', id); if (!v || v.provider_id !== providerId) fail('NOT_FOUND', 'المخالفة غير موجودة', 404);
    if (v.status === 'dismissed' || v.status === 'objected') fail('BAD_STATE', v.status === 'objected' ? 'اعتراضك قيد النظر' : 'رُفضت المخالفة', 409);
    if (v.status === 'upheld' && !(v.decided_at && workingDaysBetween(v.decided_at, new Date()) <= OBJECTION_DAYS)) fail('TOO_LATE', `انتهت مهلة الاعتراض (${OBJECTION_DAYS} أيام عمل من القرار)`, 409);
    const t = String(text || '').trim().slice(0, 1000); if (!t) fail('EMPTY', 'اكتب أسباب اعتراضك');
    await h.run("UPDATE vendor_violations SET status='objected', objection=?, objected_at=now() WHERE id=?", t, id); return { ok: true };
  }
  return { post, thread, flagged, review, violations, standing, decide, object, KIND_LABEL, STATUS_LABEL, ACTION_LABEL };
}
module.exports = create;
module.exports.detect = detect;
module.exports.workingDaysBetween = workingDaysBetween;
module.exports.MASK = MASK;
