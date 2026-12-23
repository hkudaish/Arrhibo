'use strict';
// Keeps the site copy (services + guide articles from content.js) in sync, once per content VERSION.
const { VERSION, rows } = require('./content');

module.exports = async function syncContent(db) {
  const cur = await db.one("SELECT value FROM settings WHERE key='content_version'");
  if (cur && Number(cur.value) >= VERSION) return;
  for (const r of rows) {
    await db.run(`INSERT INTO articles(type,slug,title,category,icon,excerpt,content,faqs,cta_text,cta_url,reading_time) VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(slug) DO UPDATE SET type=EXCLUDED.type,title=EXCLUDED.title,category=EXCLUDED.category,icon=EXCLUDED.icon,excerpt=EXCLUDED.excerpt,content=EXCLUDED.content,faqs=EXCLUDED.faqs,cta_text=EXCLUDED.cta_text,cta_url=EXCLUDED.cta_url,reading_time=EXCLUDED.reading_time`, ...r);
  }
  await db.upsert('settings', 'content_version', String(VERSION));
};
