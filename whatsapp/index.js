'use strict';
/**
 * WhatsApp template messages through the Meta Cloud API.
 * Settings: environment variable first, then the encrypted gateway_config table (keys prefixed "wa.").
 *
 * Templates must be created and approved in Meta Business Manager. Expected shape:
 *   invite  : body variables {{1}} guest name, {{2}} event title, {{3}} event date
 *             optional URL button whose dynamic suffix is the guest's pass token  (https://your-site/g/{{1}})
 *   welcome : body variables {{1}} host name, {{2}} event title
 * Delivery status (sent / delivered / read / failed) comes back through the webhook at /webhooks/whatsapp.
 */
const crypto = require('node:crypto');
const http = require('../payments/http');
const { key, enc, dec } = require('../secretbox');

const FIELDS = [
  { k: 'access_token', secret: true, env: 'WHATSAPP_ACCESS_TOKEN', label: 'Access token (System User, دائم)' },
  { k: 'phone_number_id', secret: false, env: 'WHATSAPP_PHONE_NUMBER_ID', label: 'Phone number ID' },
  { k: 'app_secret', secret: true, env: 'WHATSAPP_APP_SECRET', label: 'App secret (للتحقق من توقيع الويب هوك)' },
  { k: 'verify_token', secret: true, env: 'WHATSAPP_VERIFY_TOKEN', label: 'Verify token (تختاره أنت، ويُدخل في Meta)' },
  { k: 'template_invite', secret: false, env: 'WHATSAPP_TEMPLATE_INVITE', label: 'اسم قالب دعوة الضيف' },
  { k: 'template_otp', secret: false, env: 'WHATSAPP_TEMPLATE_OTP', label: 'اسم قالب رمز التحقق (Authentication)' },
  { k: 'template_welcome', secret: false, env: 'WHATSAPP_TEMPLATE_WELCOME', label: 'اسم قالب ترحيب صاحب المناسبة (اختياري)' },
  { k: 'template_case', secret: false, env: 'WHATSAPP_TEMPLATE_CASE', label: 'اسم قالب تحديثات الطلبات (متغير واحد: نص التحديث)' },
  { k: 'language', secret: false, env: 'WHATSAPP_LANGUAGE', label: 'رمز لغة القالب (مثال ar)' },
  { k: 'invite_button', secret: false, env: 'WHATSAPP_INVITE_BUTTON', label: 'القالب فيه زر رابط ديناميكي؟ (1 = نعم)' },
  { k: 'api_version', secret: false, env: 'WHATSAPP_API_VERSION', label: 'إصدار Graph API (مثال v21.0)' },
];

module.exports = function makeWhatsApp(db) {
  let cfg = {};
  const load = async () => { cfg = Object.fromEntries((await db.q("SELECT key,value FROM gateway_config WHERE key LIKE 'wa.%'")).map(r => [r.key, r.value])); };
  const put = async (k, v) => { await db.upsert('gateway_config', 'wa.' + k, v); cfg['wa.' + k] = v; };

  function config() {
    const out = {};
    for (const f of FIELDS) {
      let v = process.env[f.env]; const stored = cfg['wa.' + f.k];
      if (!v && stored) { try { v = dec(stored); } catch { v = ''; } }
      out[f.k] = v || '';
    }
    out.provider = 'meta';
    out.language ||= 'ar'; out.api_version ||= 'v21.0';
    return out;
  }
  const enabled = () => (process.env.WHATSAPP_ENABLED || cfg['wa.enabled']) === '1';
  const ready = () => { const c = config(); return enabled() && !!(c.access_token && c.phone_number_id && c.template_invite); };

  async function send(to, template, bodyParams, buttonParam, force) {
    const c = config();
    if (!enabled() && !force) throw new Error('الإرسال الآلي غير مفعّل');
    const credential = c.access_token;
    if (!credential || !c.phone_number_id || !template) throw new Error('إعدادات ربط واتساب غير مكتملة');
    const components = [{ type: 'body', parameters: bodyParams.map(t => ({ type: 'text', text: String(t).slice(0, 200) })) }];
    if (buttonParam) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String(buttonParam) }] });
    const base = 'https://graph.facebook.com';
    const r = await http(`${base}/${encodeURIComponent(c.api_version)}/${encodeURIComponent(c.phone_number_id)}/messages`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + credential },
      body: { messaging_product: 'whatsapp', to, type: 'template', template: { name: template, language: { code: c.language }, components } } });
    const id = r.messages && r.messages[0] && r.messages[0].id;
    if (!id) throw new Error('WhatsApp: no message id returned');
    return id;
  }

  return {
    FIELDS, load, config, enabled, ready,
    // login codes: a Meta *Authentication* template (body = the code, copy-code button = the code); independent of the guest auto-send switch
    otpReady: () => { const c = config(); return !!(c.access_token && c.phone_number_id && c.template_otp); },
    sendOtp: (phone, code) => send(phone, config().template_otp, [code], code, true),
    sendInvite: (phone, guestName, eventTitle, date, token) => { const c = config(); return send(phone, c.template_invite, [guestName, eventTitle, date], c.invite_button === '1' ? token : null); },
    // order-lifecycle updates: an approved template with ONE body variable carrying the message text
    caseReady: () => { const c = config(); return enabled() && !!(c.access_token && c.phone_number_id && c.template_case); },
    sendCase: (phone, text) => send(phone, config().template_case, [String(text).replace(/\s+/g, ' ')]),
    sendWelcome: (phone, hostName, eventTitle) => { const c = config(); return c.template_welcome ? send(phone, c.template_welcome, [hostName, eventTitle]) : null; },

    status(base) {
      const c = config();
      return { provider: c.provider, enabled: enabled(), ready: ready(), canStoreSecrets: !!key(), webhookUrl: `${base}/webhooks/whatsapp`,
        fields: FIELDS.map(f => {
          const env = f.env;
          return { k: f.k, label: f.label, secret: f.secret, options: f.options, provider: f.provider || (['access_token', 'app_secret', 'verify_token'].includes(f.k) ? 'meta' : null), env, fromEnv: !!process.env[env], set: !!c[f.k], value: f.secret ? '' : c[f.k] };
        }) };
    },
    async save(body) {
      const fields = body.fields || {};
      if (fields.api_version && !/^v\d+\.\d+$/.test(fields.api_version)) throw new Error('إصدار API غير صالح');
      if (fields.phone_number_id && !/^\d+$/.test(fields.phone_number_id)) throw new Error('Phone number ID يجب أن يحتوي أرقاماً فقط');
      if (!key() && FIELDS.some(f => f.secret && fields[f.k])) throw new Error('عيّن APP_SECRET لحفظ المفاتيح السرية من اللوحة، أو استخدم متغيرات البيئة.');
      if (body.enabled !== undefined) await put('enabled', body.enabled ? '1' : '0');
      for (const f of FIELDS) {
        const v = body.fields && body.fields[f.k]; if (v === undefined || v === '') continue; // blank = keep existing
        if (f.secret && !key()) throw new Error('عيّن APP_SECRET لحفظ المفاتيح السرية من اللوحة، أو استخدم متغيرات البيئة.');
        await put(f.k, f.secret ? enc(String(v)) : String(v).trim());
      }
    },

    // webhook helpers
    verifyChallenge(q) {
      const t = config().verify_token; if (!t || q['hub.mode'] !== 'subscribe') return null;
      const a = Buffer.from(String(q['hub.verify_token'] || '')), b = Buffer.from(t);
      return a.length === b.length && crypto.timingSafeEqual(a, b) ? String(q['hub.challenge'] || '') : null;
    },
    validSignature(raw, header) {
      const s = config().app_secret;
      if (!s) return false;
      if (!raw || !header) return false;
      const want = Buffer.from('sha256=' + crypto.createHmac('sha256', s).update(raw).digest('hex')), got = Buffer.from(String(header));
      return want.length === got.length && crypto.timingSafeEqual(want, got);
    },
    messages(body) { // inbound customer messages -> [{ id, from, type, text, mediaId, mime, name }]
      const out = [];
      for (const en of (body && body.entry) || []) for (const ch of en.changes || []) {
        const v = ch.value || {}, names = Object.fromEntries((v.contacts || []).map(c => [c.wa_id, c.profile && c.profile.name]));
        for (const m of v.messages || []) {
          if (!m.id || !m.from) continue;
          const t = m.type, body = m[t] || {};
          const text = t === 'text' ? (body.body || '') : t === 'button' ? (m.button && m.button.text) || '' : t === 'interactive' ? ((m.interactive && ((m.interactive.button_reply || m.interactive.list_reply) || {}).title) || '') : (body.caption || '');
          out.push({ id: m.id, from: m.from, type: t, text: String(text).slice(0, 1000), mediaId: ['image', 'document', 'audio', 'video', 'voice', 'sticker'].includes(t) ? body.id || null : null, mime: body.mime_type || null, name: names[m.from] || null });
        }
      }
      return out;
    },
    statuses(body) { // -> [{ id, status, error }]
      const out = [];
      const add = st => {
        if (!st.id || !['sent', 'delivered', 'read', 'failed'].includes(st.status)) return;
        const error = st.errors && st.errors[0];
        out.push({ id: st.id, status: st.status, error: error ? `${error.code || ''} ${error.title || error.message || ''}`.trim() : null });
      };
      for (const en of (body && body.entry) || []) for (const ch of en.changes || []) for (const st of (ch.value && ch.value.statuses) || [])
        add(st);
      return out;
    },
  };
};
