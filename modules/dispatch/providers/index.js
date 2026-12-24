'use strict';
// The provider registry: one adapter per channel. Adding a provider = one file with { name, channel, configured(), send(msg), webhook? }.
const whatsapp = require('./whatsapp');
const twilio = require('./twilio');
const resend = require('./resend');
const sandbox = require('./sandbox');

module.exports = function createProviders({ wa, env = process.env }) {
  const sandboxOn = env.ARRHIBO_DEMO_INSTANCE === '1' || (env.DISPATCH_SANDBOX === '1' && env.NODE_ENV !== 'production' && env.CONTEXT !== 'production');
  const byChannel = sandboxOn ? { whatsapp: sandbox('whatsapp'), sms: sandbox('sms'), email: sandbox('email') } : { whatsapp: whatsapp(wa), sms: twilio(env), email: resend(env) };
  // callbacks are verified by the real providers' own signature schemes even when sending is sandboxed
  const t = byChannel.sms.webhook ? byChannel.sms : twilio(env), r = byChannel.email.webhook ? byChannel.email : resend(env), webhooks = { [t.name]: t, [r.name]: r };
  return { byChannel, webhooks, sandboxOn, get: ch => byChannel[ch] || null };
};
