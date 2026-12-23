'use strict';
// Reading guest files: CSV (comma / semicolon / tab) and a minimal, defensive .xlsx reader (no dependency).
// The output of both is a plain 2-D array of strings; `toRows` then maps columns by header names (Arabic or English).
const zlib = require('node:zlib');

const MAX_COLS = 100, MAX_ROWS = 2000, MAX_UNZIPPED = 8 * 1024 * 1024, MAX_ENTRIES = 200;
class ParseError extends Error { constructor(m) { super(m); this.name = 'ParseError'; } }

function parseCsv(text) {
  text = String(text).replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0], delim = [',', ';', '\t'].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; if (row.length > MAX_COLS) throw new ParseError('الملف يحوي أعمدة كثيرة جداً'); }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim() !== '')) rows.push(row); row = []; if (rows.length > MAX_ROWS + 1) throw new ParseError('الملف كبير جداً'); }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows.map(r => r.map(x => x.trim()));
}

// ---- xlsx: a zip of XML parts. We read only the first worksheet and the shared strings.
function unzip(buf) {
  let eocd = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ParseError('الملف ليس ملف Excel صالحاً');
  const n = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16); const out = new Map(); let total = 0;
  if (n > MAX_ENTRIES) throw new ParseError('ملف Excel غير صالح');
  for (let i = 0; i < n; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ParseError('ملف Excel تالف');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl); p += 46 + nl + el + cl;
    if (!/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(name)) continue;
    if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) throw new ParseError('ملف Excel تالف');
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), data = buf.subarray(start, start + csize);
    let raw; try { raw = method === 0 ? data : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_UNZIPPED }) : null; } catch { throw new ParseError('ملف Excel كبير أو تالف'); }
    if (!raw) throw new ParseError('ملف Excel غير مدعوم');
    total += raw.length; if (total > MAX_UNZIPPED) throw new ParseError('ملف Excel كبير جداً');
    out.set(name, raw.toString('utf8'));
  }
  return out;
}
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');
const colIndex = ref => { let n = 0; for (const ch of ref.replace(/[^A-Z]/gi, '').toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

function parseXlsx(buf) {
  const files = unzip(buf);
  const shared = []; if (files.has('xl/sharedStrings.xml')) for (const m of files.get('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(unxml([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join('')));
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wb = files.get('xl/workbook.xml'), rels = files.get('xl/_rels/workbook.xml.rels');
  if (wb && rels) { const rid = /<sheet\b[^>]*r:id="([^"]+)"/.exec(wb); const t = rid && /^[\w-]+$/.test(rid[1]) && new RegExp(`<Relationship\\b[^>]*Id="${rid[1]}"[^>]*>`).exec(rels); const target = t && /Target="([^"]+)"/.exec(t[0]); if (target) sheetPath = 'xl/' + target[1].replace(/^\/?(xl\/)?/, ''); }
  const xml = files.get(sheetPath); if (!xml) throw new ParseError('لا توجد ورقة بيانات في الملف');
  const rows = [];
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const r = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+\d+)"/.exec(cm[1]), type = /\bt="([^"]+)"/.exec(cm[1]), body = cm[2] || '';
      if (!ref || !(colIndex(ref[1]) < MAX_COLS)) continue; let v = '';       // a far-away cell would allocate millions of columns
      if (type && type[1] === 's') v = shared[+(/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1]] || '';
      else if (type && type[1] === 'inlineStr') v = unxml([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join(''));
      else { v = unxml((/<v>([\s\S]*?)<\/v>/.exec(body) || [, ''])[1]); if (/^-?\d+(\.\d+)?[eE][+-]?\d+$/.test(v)) v = Number(v).toFixed(0); else if (/^\d+\.0+$/.test(v)) v = v.replace(/\.0+$/, ''); }
      r[colIndex(ref[1])] = String(v).trim();
    }
    if (r.some(x => x)) rows.push(Array.from(r, x => x || ''));
    if (rows.length > MAX_ROWS + 1) throw new ParseError('الملف كبير جداً');
  }
  return rows;
}

// Map a 2-D table to guest objects. A header row is detected by names; without one the column order is
// name, phone, companions, group, email.
const HEAD = { name: /^(الاسم|اسم|اسم الضيف|name|guest|full ?name)$/i, phone: /^(الجوال|رقم الجوال|جوال|الهاتف|رقم الهاتف|phone|mobile|tel|whatsapp|رقم الواتساب|واتساب)$/i,
  companions: /^((عدد )?(ال)?مرافق(ين|ون)|companions|plus ?ones?|guests)$/i, group: /^(المجموعة|مجموعة|الفئة|group|category)$/i, email: /^(البريد|البريد الإلكتروني|ايميل|الايميل|email|e-?mail)$/i };
function toRows(table) {
  if (!table.length) return [];
  const map = {}; table[0].forEach((h, i) => { for (const [k, re] of Object.entries(HEAD)) if (re.test(String(h).trim()) && map[k] == null) map[k] = i; });
  const hasHeader = map.name != null || map.phone != null;
  if (!hasHeader) Object.assign(map, { name: 0, phone: 1, companions: 2, group: 3, email: 4 });
  return table.slice(hasHeader ? 1 : 0).map((r, i) => ({ line: i + (hasHeader ? 2 : 1), name: r[map.name] || '', phone: r[map.phone] || '', companions: r[map.companions] || '', group: r[map.group] || '', email: r[map.email] || '' }));
}

module.exports = { parseCsv, parseXlsx, toRows, ParseError, MAX_ROWS };
