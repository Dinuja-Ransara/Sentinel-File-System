'use strict';
// All file conversions. Everything runs in memory; nothing is stored.
const sharp = require('sharp'), { PDFDocument, StandardFonts, rgb } = require('pdf-lib'), YAML = require('yaml');
sharp.cache(false); sharp.concurrency(1); // keep memory low on small servers
const esm = (() => { const c = {}; return m => c[m] || (c[m] = import(m)); })(); // ESM-only libraries, loaded on demand
const MB = 1024 * 1024;

const RASTER = ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'tiff', 'tif'];
const FORMATS = {};
for (const e of RASTER) FORMATS[e] = ['jpg', 'png', 'webp', 'avif', 'gif', 'tiff', 'pdf'].filter(t => t !== e && !(e === 'jpeg' && t === 'jpg'));
Object.assign(FORMATS, {
  heic: ['jpg', 'png', 'webp', 'pdf'], heif: ['jpg', 'png', 'webp', 'pdf'], svg: ['png', 'jpg', 'webp', 'pdf'],
  txt: ['pdf', 'docx', 'html'], md: ['pdf', 'docx', 'html'], html: ['txt', 'pdf'], docx: ['txt', 'html', 'pdf'], pdf: ['txt'],
  csv: ['json', 'xlsx', 'tsv', 'yaml'], tsv: ['csv', 'json'], json: ['csv', 'xlsx', 'yaml'], yaml: ['json'], yml: ['json'], xlsx: ['csv', 'json'],
});

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = t => String(t).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const wrapHtml = (body, title = 'Document') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:16px/1.65 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:780px;margin:40px auto;padding:0 20px;color:#1b2a22}img{max-width:100%}pre,code{background:#f1f5f2;border-radius:6px}pre{padding:12px;overflow:auto}table{border-collapse:collapse}td,th{border:1px solid #d6e0da;padding:6px 10px}</style></head><body>${body}</body></html>`;

// ---- safety checks ----
function zipOk(buf, maxTotal = 200 * MB, maxEntries = 5000) { // refuse zip bombs (docx/xlsx are zips)
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) return false;
  const min = Math.max(0, buf.length - 65557); let i = buf.length - 22;
  for (; i >= min; i--) if (buf.readUInt32LE(i) === 0x06054b50) break;
  if (i < min) return false;
  const n = buf.readUInt16LE(i + 10); let off = buf.readUInt32LE(i + 16), total = 0;
  if (n > maxEntries) return false;
  for (let k = 0; k < n; k++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) return false;
    total += buf.readUInt32LE(off + 24); if (total > maxTotal) return false;
    off += 46 + buf.readUInt16LE(off + 28) + buf.readUInt16LE(off + 30) + buf.readUInt16LE(off + 32);
  }
  return true;
}
function checkSvg(buf) {
  const t = buf.toString('utf8');
  if (/<!ENTITY|<!DOCTYPE[^>]*\[|<script|<foreignObject|<image[^>]+href\s*=\s*["'](?!data:|#)|(?:xlink:)?href\s*=\s*["']\s*(?:file|https?|ftp):/i.test(t)) throw new Error('This SVG contains external references, so it was blocked for safety');
}

// ---- text to PDF (Latin text; other scripts are shown as ?) ----
async function textPdf(text) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), W = 595, H = 842, M = 50, S = 11;
  let pg = doc.addPage([W, H]), y = H - M;
  const draw = l => { if (y < M) { pg = doc.addPage([W, H]); y = H - M; } pg.drawText(l, { x: M, y, size: S, font, color: rgb(.1, .1, .1) }); y -= S * 1.5; };
  for (const para of String(text).replace(/\t/g, '  ').replace(/[^\n\r\x20-\x7E\xA0-\xFF]/g, '?').split(/\r?\n/)) {
    let line = '';
    for (const w of para.split(' ')) {
      const t = line ? line + ' ' + w : w;
      if (font.widthOfTextAtSize(t, S) > W - 2 * M && line) { draw(line); line = w; } else line = t;
    }
    draw(line);
  }
  return Buffer.from(await doc.save());
}

// ---- images ----
const px = (b, ext) => sharp(b, { limitInputPixels: 40e6, failOn: 'error', density: ext === 'svg' ? 192 : undefined });
async function imageTo(buf, ext, to) {
  let b = buf;
  if ((ext === 'heic' || ext === 'heif') && buf.length > 30 * MB) throw new Error('HEIC files over 30 MB are not supported here');
  if (ext === 'heic' || ext === 'heif') b = Buffer.from(await require('heic-convert')({ buffer: buf, format: 'PNG' }));
  if (ext === 'svg') checkSvg(buf);
  if (to === 'pdf') {
    const png = await px(b, ext).png().toBuffer(), doc = await PDFDocument.create(), im = await doc.embedPng(png);
    doc.addPage([im.width, im.height]).drawImage(im, { x: 0, y: 0, width: im.width, height: im.height });
    return Buffer.from(await doc.save());
  }
  const f = { jpg: 'jpeg', png: 'png', webp: 'webp', avif: 'avif', gif: 'gif', tiff: 'tiff' }[to];
  let p = px(b, ext);
  if (f === 'jpeg') p = p.flatten({ background: '#ffffff' });
  return p.toFormat(f, f === 'jpeg' ? { quality: 90, mozjpeg: true } : {}).toBuffer();
}

// ---- tables ----
function parseDelimited(t, d = ',') {
  t = String(t).replace(/^\uFEFF/, ''); const rows = []; let r = [], c = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const h = t[i];
    if (q) { if (h === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += h; }
    else if (h === '"') q = true;
    else if (h === d) { r.push(c); c = ''; }
    else if (h === '\n' || h === '\r') { if (h === '\r' && t[i + 1] === '\n') i++; r.push(c); c = ''; rows.push(r); r = []; }
    else c += h;
  }
  if (c || r.length) { r.push(c); rows.push(r); }
  return rows.filter(x => x.length > 1 || x[0] !== '');
}
const cell = (v, d = ',') => { v = v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'object' ? JSON.stringify(v) : String(v); return v.includes(d) || /["\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const toDelimited = (rows, d = ',') => '\uFEFF' + rows.map(r => r.map(v => cell(v, d)).join(d)).join('\n');
const objs = (rows, typed) => { const [h, ...r] = rows, keys = (h || []).map((k, i) => String(k || '').trim() || 'column ' + (i + 1)); return r.map(x => Object.fromEntries(keys.map((k, i) => [k, typed ? num(x[i] ?? '') : (x[i] ?? '')]))); };
const num = s => (typeof s === 'string' && /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(s)) ? Number(s) : s;
function jsonRows(text) {
  const a = JSON.parse(text);
  if (!Array.isArray(a) || !a.every(o => o && typeof o === 'object' && !Array.isArray(o))) throw new Error('JSON must be a list of objects, like [{"name":"Ann"}]');
  const keys = [...new Set(a.flatMap(o => Object.keys(o)))];
  return [keys, ...a.map(o => keys.map(k => o[k]))];
}
async function toXlsx(rows) {
  if (rows.length > 200000 || (rows[0] || []).length > 500) throw new Error('This table is too large to convert');
  const write = (await esm('write-excel-file/node')).default;
  const data = rows.map((r, i) => r.map(v => {
    if (v === null || v === undefined || v === '') return { value: '' };
    if (typeof v === 'number') return { value: v, type: Number };
    if (typeof v === 'boolean') return { value: v, type: Boolean };
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v); const n = i ? num(s) : s;
    return typeof n === 'number' ? { value: n, type: Number } : i === 0 ? { value: s, fontWeight: 'bold' } : { value: s };
  }));
  return write(data).toBuffer();
}
async function xlsxRows(buf) {
  if (!zipOk(buf)) throw new Error('This file looks unsafe or corrupted');
  const sheets = await (await esm('read-excel-file/node')).default(buf);
  const rows = (sheets[0] && sheets[0].data) || [];
  if (rows.length > 200000) throw new Error('This sheet is too large to convert');
  return rows;
}

// ---- documents ----
async function docxTo(buf, to) {
  if (!zipOk(buf)) throw new Error('This file looks unsafe or corrupted');
  const mammoth = require('mammoth');
  if (to === 'html') return Buffer.from(wrapHtml((await mammoth.convertToHtml({ buffer: buf })).value, 'Document'));
  const t = (await mammoth.extractRawText({ buffer: buf })).value;
  return to === 'txt' ? Buffer.from(t) : textPdf(t);
}
async function pdfToTxt(buf) {
  const { extractText, getDocumentProxy } = await esm('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  if (pdf.numPages > 500) throw new Error('This PDF has too many pages (limit 500)');
  const { text } = await extractText(pdf, { mergePages: true });
  const out = (Array.isArray(text) ? text.join('\n\n') : text).trim();
  if (!out) throw new Error('No selectable text found. This may be a scanned PDF.');
  return Buffer.from(out);
}
async function textToDocx(text, md) {
  const { Document, Packer, Paragraph, HeadingLevel, TextRun } = await esm('docx');
  const H = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
  const paras = clean(text).split(/\r?\n/).map(l => { const m = md && /^(#{1,3})\s+(.*)/.exec(l); return m ? new Paragraph({ text: m[2], heading: H[m[1].length - 1] }) : new Paragraph({ children: [new TextRun(l)] }); });
  return Packer.toBuffer(new Document({ sections: [{ children: paras }] }));
}
async function markdownToHtml(text) {
  const { Marked } = await esm('marked');
  const mk = new Marked({ renderer: {
    html(t) { return esc(typeof t === 'string' ? t : t.text); }, // never pass raw HTML through
    link(t) { const h = String(t.href || ''); const inner = this.parser.parseInline(t.tokens); return /^\s*(javascript|data|vbscript):/i.test(h) ? inner : `<a href="${esc(h)}">${inner}</a>`; },
  } });
  return wrapHtml(mk.parse(text), 'Document');
}
const htmlToText = h => h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();

async function convertInner(buf, ext, to) {
  ext = String(ext).toLowerCase(); to = String(to).toLowerCase();
  if (!(FORMATS[ext] || []).includes(to)) throw new Error('That conversion is not supported');
  if (RASTER.includes(ext) || ['heic', 'heif', 'svg'].includes(ext)) return imageTo(buf, ext, to === 'tif' ? 'tiff' : to);
  const text = () => buf.toString('utf8');
  switch (ext + '>' + to) {
    case 'txt>pdf': case 'md>pdf': return textPdf(text().slice(0, 2e6));
    case 'txt>docx': return textToDocx(text().slice(0, 2e6), false);
    case 'md>docx': return textToDocx(text().slice(0, 2e6), true);
    case 'md>html': return Buffer.from(await markdownToHtml(text().slice(0, 2e6)));
    case 'txt>html': return Buffer.from(wrapHtml('<pre style="white-space:pre-wrap;background:none">' + esc(text().slice(0, 2e6)) + '</pre>'));
    case 'html>txt': return Buffer.from(htmlToText(text()));
    case 'html>pdf': return textPdf(htmlToText(text()));
    case 'pdf>txt': return pdfToTxt(buf);
  }
  if (ext === 'docx') return docxTo(buf, to);
  if (ext === 'xlsx') { const r = await xlsxRows(buf); return to === 'csv' ? Buffer.from(toDelimited(r)) : Buffer.from(JSON.stringify(objs(r), null, 2)); }
  if (ext === 'csv' || ext === 'tsv') {
    const rows = parseDelimited(text(), ext === 'tsv' ? '\t' : ',');
    if (to === 'json') return Buffer.from(JSON.stringify(objs(rows, true), null, 2));
    if (to === 'yaml') return Buffer.from(YAML.stringify(objs(rows, true)));
    if (to === 'tsv') return Buffer.from(toDelimited(rows, '\t'));
    if (to === 'csv') return Buffer.from(toDelimited(rows));
    if (to === 'xlsx') return toXlsx(rows);
  }
  if (ext === 'json') {
    if (to === 'yaml') return Buffer.from(YAML.stringify(JSON.parse(text())));
    const rows = jsonRows(text());
    return to === 'csv' ? Buffer.from(toDelimited(rows)) : toXlsx(rows);
  }
  if (ext === 'yaml' || ext === 'yml') return Buffer.from(JSON.stringify(YAML.parse(text()), null, 2));
  throw new Error('That conversion is not supported');
}

async function convert(buf, ext, to) {
  try { return await convertInner(buf, ext, to); }
  catch (e) {
    const x = String(ext).toLowerCase();
    if (e && /pixel limit/i.test(String(e.message))) throw new Error('This image is too large to convert here (over 40 megapixels)');
    if (e instanceof SyntaxError) throw new Error('This file is not valid ' + x.toUpperCase());
    if (e && (e.name === 'YAMLParseError' || e.name === 'YAMLWarning')) throw new Error('This file is not valid YAML');
    throw e;
  }
}

module.exports = { FORMATS, convert };
