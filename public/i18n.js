// English interface. Loaded only when the visitor chose English (see the boot script in <head>); needs /i18n-en.js first.
// Translates what the browser shows: page text, form labels, placeholders, tooltips, messages, and content added later.
// Text people typed themselves (names, event details) has no dictionary entry and stays as written. [data-notr] is skipped.
(() => {
  const D = window.I18N_EN || {}, AR = /[ء-ي٠-٩]/, html = document.documentElement;
  const norm = s => s.replace(/\s+/g, ' ').trim();
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // keys with {} are templates ("wait {} seconds"); {name}-style placeholders are matched the same way
  const patterns = [], plain = [];
  for (const k in D) {
    const slots = k.match(/\{\}|\{ref\}|\{item\}|\{stage\}|\{B\}/g);
    if (!slots) { if (k.length > 5) plain.push(k); continue; }
    const parts = k.split(/\{\}|\{ref\}|\{item\}|\{stage\}|\{B\}/);
    const lit = parts.reduce((a, b) => (b.trim().length > a.length ? b.trim() : a), '');
    if (lit.replace(/[^ء-ي]/g, '').length < 2) continue;
    // a literal next to a slot must stay a whole word: the template "من {}" must not match inside "مناسبات"
    const bounded = (part, i) => {
      const p = part.trim(); if (!p) return '';
      const before = i > 0 && /^\s/.test(part) && /^[ء-ي]/.test(p) ? '(?<![\\u0621-\\u064A])' : '';
      const after = i < parts.length - 1 && /\s$/.test(part) && /[ء-ي]$/.test(p) ? '(?![\\u0621-\\u064A])' : '';
      return before + escRe(p) + after;
    };
    patterns.push({ lit, weight: parts.join('').length, v: D[k], re: new RegExp('^' + parts.map(bounded).join('\\s*(.*?)\\s*') + '$') });
  }
  patterns.sort((a, b) => b.weight - a.weight);
  plain.sort((a, b) => b.length - a.length);

  const digits = s => s.replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660);
  const MONTHS = { 'يناير': 'January', 'فبراير': 'February', 'مارس': 'March', 'أبريل': 'April', 'مايو': 'May', 'يونيو': 'June', 'يوليو': 'July', 'أغسطس': 'August', 'سبتمبر': 'September', 'أكتوبر': 'October', 'نوفمبر': 'November', 'ديسمبر': 'December',
    'الأحد': 'Sunday', 'الاثنين': 'Monday', 'الإثنين': 'Monday', 'الثلاثاء': 'Tuesday', 'الأربعاء': 'Wednesday', 'الخميس': 'Thursday', 'الجمعة': 'Friday', 'السبت': 'Saturday' };
  const WORDS = { 'ر.س': 'SAR', 'ريال': 'SAR', 'ارحبوا': 'arrhiboo', 'إرررحبووا': 'arrhiboo', ...MONTHS };
  const wordRe = new RegExp('(?<![\\u0621-\\u064A])(' + Object.keys(WORDS).map(escRe).join('|') + ')(?![\\u0621-\\u064A])', 'g');
  const punct = s => s.replace(/،/g, ',').replace(/؛/g, ';').replace(/؟/g, '?').replace(/←/g, '→').replace(/٪/g, '%');

  const cache = new Map();
  function core(s, depth) {
    if (D[s] !== undefined && D[s] !== '') return D[s];
    if (depth > 3) return null;
    for (const p of patterns) {
      if (!s.includes(p.lit)) continue;
      const m = p.re.exec(s); if (!m) continue;
      let i = 1;
      return p.v.replace(/\{\}|\{ref\}|\{item\}|\{stage\}|\{B\}/g, () => { const x = m[i++]; return x === undefined ? '' : tr(x, depth + 1); });
    }
    // leading icon/bullet/number and trailing punctuation around a known phrase
    const edge = /^([^ء-ي]*)(.*?[ء-ي])([^ء-ي]*)$/.exec(s);
    if (edge && (edge[1] || edge[3])) {
      const mid = D[edge[2]] || D[edge[2] + '.'];
      if (mid) return punct(edge[1]) + mid + punct(edge[3]);
      const tail = D[edge[2] + edge[3]]; if (tail) return punct(edge[1]) + tail;
    }
    for (const sep of [' · ', ' — ', ' | ', ' - ', ' / ', '، ', ': ', ' + ']) {
      if (!s.includes(sep)) continue;
      const bits = s.split(sep), out = bits.map(b => tr(b, depth + 1));
      if (out.some((o, i) => o !== bits[i])) return out.join(punct(sep));
    }
    return null;
  }
  function tr(s, depth = 0) {
    if (!s || !AR.test(s)) return s;
    const lead = /^\s*/.exec(s)[0], trail = /\s*$/.exec(s)[0], key = norm(s);
    let out = cache.get(key);
    if (out === undefined) {
      out = core(key, depth);
      if (out === null) {   // text glued together from several pieces: replace the pieces we know
        let t = key;
        for (const k of plain) { if (k.length <= t.length && t.includes(k)) t = t.replace(new RegExp('(?<![\\u0621-\\u064A])' + escRe(k) + '(?![\\u0621-\\u064A])', 'g'), () => D[k] || k); if (!AR.test(t)) break; }
        out = t.replace(wordRe, w => WORDS[w]);
        if (!/[ء-ي]/.test(out)) out = punct(digits(out));
      }
      if (depth === 0 && cache.size < 5000) cache.set(key, out);
    }
    return lead + out + trail;
  }
  window.t = tr;

  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-label', 'label'];
  const skip = el => !el || el.closest('[data-notr],script,style,textarea,[contenteditable="true"]');
  function text(node) {
    const p = node.parentElement; if (!p || !AR.test(node.nodeValue) || skip(p)) return;
    // an <option> without value="" submits its text: keep the original value
    if (p.tagName === 'OPTION' && !p.hasAttribute('value')) p.setAttribute('value', p.textContent);
    const out = tr(node.nodeValue); if (out !== node.nodeValue) node.nodeValue = out;
  }
  function attrs(el) {
    if (el.closest('[data-notr]')) return;
    for (const a of ATTRS) { const v = el.getAttribute(a); if (v && AR.test(v)) { const o = tr(v); if (o !== v) el.setAttribute(a, o); } }
    if (el.tagName === 'INPUT' && /^(button|submit|reset)$/.test(el.type) && AR.test(el.value)) el.value = tr(el.value);
  }
  function walk(root) {
    if (root.nodeType === 3) return text(root);
    if (root.nodeType !== 1) return;
    attrs(root); root.querySelectorAll('*').forEach(attrs);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), list = [];
    while (w.nextNode()) list.push(w.currentNode);
    list.forEach(text);
  }

  // browser dialogs and dates
  for (const name of ['alert', 'confirm', 'prompt']) { const f = window[name].bind(window); window[name] = (m, ...rest) => f(tr(String(m ?? '')), ...rest); }
  for (const name of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
    const f = Date.prototype[name];
    Date.prototype[name] = function (loc, opts) { return f.call(this, typeof loc === 'string' && loc.startsWith('ar') ? 'en-GB' : loc, opts); };
  }

  function start() {
    walk(document.body);
    if (AR.test(document.title)) document.title = tr(document.title);
    new MutationObserver(list => {
      for (const m of list) {
        if (m.type === 'childList') m.addedNodes.forEach(walk);
        else if (m.type === 'characterData') text(m.target);
        else attrs(m.target);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    html.classList.remove('i18n-wait');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
