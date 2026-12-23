'use strict';
// Server-side rendering of an invitation card to safe HTML (styles live in public/app.css under .inv).
// The same function renders drafts, the customer's approval preview, and the approved snapshot guests will see.
const { THEMES, PALETTES } = require('./content');

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const line = (cls, v) => v ? `<p class="${cls}">${esc(v)}</p>` : '';

function render(content, theme = 'classic') {
  const c = content || {}, th = THEMES.includes(theme) ? theme : 'classic', pal = PALETTES.includes(c.palette) ? c.palette : 'gold', ar = c.language !== 'en', ev = c.occasion === 'event';
  const when = [c.date_text, c.time_text].filter(Boolean).map(v => `<span>${esc(v)}</span>`).join('');
  const agenda = c.agenda ? `<ul class="inv-agenda">${c.agenda.split(/[\n؛;|]+/).map(x => x.trim()).filter(Boolean).slice(0, 6).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  const head = ev ? `${line('inv-org', c.organizer)}${line('inv-intro', c.intro)}${c.title ? `<h2 class="inv-title">${esc(c.title)}</h2>` : ''}${line('inv-sub', c.subtitle)}${c.speakers ? `<p class="inv-speakers"><small>بمشاركة</small>${esc(c.speakers)}</p>` : ''}`
    : `${c.show_bism && ar ? '<p class="inv-bism">بسم الله الرحمن الرحيم</p>' : ''}${line('inv-intro', c.intro)}${c.title ? `<h2 class="inv-title">${esc(c.title)}</h2>` : ''}${line('inv-hosts', c.host_names)}`;
  const tail = ev ? `${line('inv-venue', c.venue)}${agenda}${line('inv-dress', c.dress_code ? 'الزي: ' + c.dress_code : '')}${line('inv-note', c.entry_note)}${line('inv-contact', c.contact ? 'للاستفسار: ' + c.contact : '')}${line('inv-foot', c.footer)}`
    : `${line('inv-venue', c.venue)}${line('inv-msg', c.message)}${line('inv-dress', c.dress_code)}${line('inv-foot', c.footer)}`;
  return `<div class="inv inv-${th} pal-${pal}${ev ? ' inv-ev' : ''}" dir="${ar ? 'rtl' : 'ltr'}" lang="${ar ? 'ar' : 'en'}"><div class="inv-frame"><i class="inv-orn"></i>
${head}${when ? `<div class="inv-meta">${when}</div>` : ''}${tail}<i class="inv-orn"></i></div></div>`;
}

module.exports = { render, esc };
