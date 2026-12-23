'use strict';
// AES-256-GCM encryption for secrets stored in the database. Needs APP_SECRET in the environment.
const crypto = require('node:crypto');
const key = () => process.env.APP_SECRET && crypto.createHash('sha256').update(process.env.APP_SECRET).digest();
const enc = v => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv), b = Buffer.concat([c.update(v, 'utf8'), c.final()]); return 'enc:' + Buffer.concat([iv, c.getAuthTag(), b]).toString('base64'); };
const dec = v => { if (!v.startsWith('enc:')) return v; if (!key()) return ''; const b = Buffer.from(v.slice(4), 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); };
module.exports = { key, enc, dec };
