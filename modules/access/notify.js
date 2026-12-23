'use strict';
// Automatic notifications to staff and vendors: an in-app row always, plus an e-mail when e-mail is configured and the
// account has an address. A delivery problem never fails the action that caused it.
const crypto = require('node:crypto');
const { effective } = require('./permissions');

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const TABLE = { admin: 'admins', vendor: 'vendors' };

module.exports = function create({ db, mail }) {
  const { q, one, run } = db;

  async function send(kind, id, type, text, link) {
    try {
      await run('INSERT INTO account_notifications(kind,account_id,type,text,link) VALUES(?,?,?,?,?)', kind, id, type, text.slice(0, 500), link || null);
      const a = await one(`SELECT email FROM ${TABLE[kind]} WHERE id=?`, id);
      if (!a || !a.email || !mail || !(await mail.configured())) return;
      await mail.send({ to: a.email, ref: `note-${crypto.randomUUID()}`, subject: `arrhiboo — ${text.slice(0, 90)}`, text,
        html: `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.8"><p>${esc(text)}</p></div>` });
    } catch (e) { console.error('[notify]', type, e.message); }
  }

  return {
    admin: (id, type, text, link) => send('admin', id, type, text, link),
    vendor: (id, type, text, link) => send('vendor', id, type, text, link),
    // every active staff account holding a permission (e.g. everyone who may approve vendors)
    async staff(perm, type, text, link) {
      const rows = await q('SELECT a.id,a.role,a.grants,a.denies,r.permissions FROM admins a JOIN roles r ON r.slug=a.role WHERE a.is_active=1 ORDER BY r.level DESC, a.id LIMIT 200');
      for (const a of rows.filter(a => effective(a.role, a.permissions, a.grants, a.denies).has(perm)).slice(0, 20)) await send('admin', a.id, type, text, link);
    },
    list: (kind, id) => q('SELECT id,type,text,link,read_at,created_at FROM account_notifications WHERE kind=? AND account_id=? ORDER BY id DESC LIMIT 50', kind, id),
    read: (kind, id) => run('UPDATE account_notifications SET read_at=now() WHERE kind=? AND account_id=? AND read_at IS NULL', kind, id),
  };
};
