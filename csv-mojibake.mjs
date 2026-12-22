/* csv_excel_fix: ExcelでCSVが文字化けしないように保存し直す（tools.first-ch.com/csv-mojibake/ と同一ロジック）。
 * 「ここからコア」〜「ここまでコア」は FirstCHTools の site/csv-mojibake/lib.mjs とバイト一致させる（site 側が正本・どちらも ES module）:
 *   diff <(sed -n '/^\/\/ ===== ここから/,/^\/\/ ===== ここまで/p' site/csv-mojibake/lib.mjs) <(sed -n '/^\/\/ ===== ここから/,/^\/\/ ===== ここまで/p' csv-mojibake.mjs)
 * 文字コード（UTF-8／UTF-8 BOM付き／Shift_JIS(CP932)／UTF-16）と改行を判定し、UTF-8（BOM付き）か Shift_JIS で書き出す。
 * Shift_JIS で表せない字は字ごとに Excel のセル番地と置き換え候補を返し、置き換えが決まっていなければ書き出さない。
 * 変換表は Node の TextDecoder('shift_jis')（full ICU）で組み立てる。完全ローカル処理・ネットワーク送信なし。 */

import { readGuarded, statGuardedOrNull } from './path-guard.mjs';
import path from 'node:path';
import { writeOutput } from './fs-safe.mjs';

// ===== ここからコア =====
export const MAX_BYTES = 20 * 1024 * 1024;

export class CsvMojibakeError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// ---- 文字コードの判定 ----
function canDecode(label, bytes) {
  try { new TextDecoder(label, { fatal: true }).decode(bytes); return true; } catch { return false; }
}

function isAscii(b) {
  for (let i = 0; i < b.length; i++) if (b[i] > 0x7f) return false;
  return true;
}

// encoding: utf-8-bom / utf-8 / ascii / shift_jis / utf-16le / utf-16be / unknown
export function detectEncoding(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) {
    return { encoding: 'utf-8-bom', bom: 3, valid: canDecode('utf-8', b.subarray(3)) };
  }
  if (b[0] === 0xff && b[1] === 0xfe) return { encoding: 'utf-16le', bom: 2, valid: canDecode('utf-16le', b.subarray(2)) };
  if (b[0] === 0xfe && b[1] === 0xff) return { encoding: 'utf-16be', bom: 2, valid: canDecode('utf-16be', b.subarray(2)) };
  if (isAscii(b)) return { encoding: 'ascii', bom: 0, valid: true };
  if (canDecode('utf-8', b)) return { encoding: 'utf-8', bom: 0, valid: true };
  if (canDecode('shift_jis', b)) return { encoding: 'shift_jis', bom: 0, valid: true };
  // どちらでも読み切れない: 読めない箇所の少ない方を仮に選ぶ
  const bad = (label) => (new TextDecoder(label).decode(b).match(/�/g) || []).length;
  const u = bad('utf-8'), s = bad('shift_jis');
  return { encoding: 'unknown', bom: 0, valid: false, guess: u <= s ? 'utf-8' : 'shift_jis', badUtf8: u, badSjis: s };
}

const LABEL = { 'utf-8-bom': 'utf-8', 'utf-8': 'utf-8', ascii: 'utf-8', shift_jis: 'shift_jis', 'utf-16le': 'utf-16le', 'utf-16be': 'utf-16be' };

// as: 'auto' か encoding の名前。読めないバイトは U+FFFD にして数を返す
export function decodeBytes(input, as) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  const det = detectEncoding(b);
  let enc = as && as !== 'auto' ? as : det.encoding === 'unknown' ? det.guess : det.encoding;
  if (!LABEL[enc]) throw new CsvMojibakeError('BAD_ENCODING', 'encoding は auto・utf-8・utf-8-bom・shift_jis・utf-16le・utf-16be のどれかです');
  let body = b;
  if (enc === 'utf-8-bom' || enc === 'utf-8') {
    if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) { body = b.subarray(3); enc = 'utf-8-bom'; }
  } else if (enc === 'utf-16le' || enc === 'utf-16be') {
    if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) body = b.subarray(2);
  }
  const text = new TextDecoder(LABEL[enc], { ignoreBOM: true }).decode(body);
  const broken = (text.match(/�/g) || []).length;
  return { text, encoding: enc, detected: det, broken };
}

// ---- 改行コード ----
export function countNewlines(text) {
  let crlf = 0, lf = 0, cr = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) { if (text.charCodeAt(i + 1) === 10) { crlf++; i++; } else cr++; }
    else if (c === 10) lf++;
  }
  const kinds = [crlf && 'crlf', lf && 'lf', cr && 'cr'].filter(Boolean);
  return { crlf, lf, cr, kind: kinds.length === 0 ? 'none' : kinds.length === 1 ? kinds[0] : 'mixed' };
}

// ---- CSV の読み取り（位置を Excel の行・列で返すため） ----
// 区切りは1行目（引用符の外）で一番多い , \t ; を使う
export function detectDelimiter(text) {
  const n = { ',': 0, '\t': 0, ';': 0 };
  let q = false;
  for (let i = 0; i < text.length && i < 65536; i++) {
    const c = text[i];
    if (c === '"') q = !q;
    else if (!q && (c === '\n' || c === '\r')) break;
    else if (!q && c in n) n[c]++;
  }
  let best = ',';
  for (const k of ['\t', ';']) if (n[k] > n[best]) best = k;
  return best;
}

// 1文字ずつ進め、各レコード（Excel の行）と列の番号、レコードの区切りの改行の位置を記録する。
// visit(i, row, col) を issue の位置で呼ぶ（indices は昇順）
export function walkCsv(text, delim, indices) {
  const places = [];
  const seps = [];                 // レコードの区切りの改行（引用符の外）の [start, end)
  let row = 1, col = 1, q = false, atFieldStart = true, k = 0, rows = 0, cols = 0, maxCols = 0;
  const want = indices || [];
  for (let i = 0; i < text.length; i++) {
    while (k < want.length && want[k] <= i) { places.push({ row, col }); k++; }
    const c = text.charCodeAt(i);
    if (q) {
      if (c === 34) { if (text.charCodeAt(i + 1) === 34) { i++; continue; } q = false; }
      continue;
    }
    if (c === 34 && atFieldStart) { q = true; atFieldStart = false; continue; }
    if (text[i] === delim) { col++; atFieldStart = true; continue; }
    if (c === 13 || c === 10) {
      const end = c === 13 && text.charCodeAt(i + 1) === 10 ? i + 2 : i + 1;
      seps.push([i, end]);
      cols = col; if (cols > maxCols) maxCols = cols;
      row++; col = 1; atFieldStart = true;
      i = end - 1;
      continue;
    }
    atFieldStart = false;
  }
  while (k < want.length) { places.push({ row, col }); k++; }
  const lastEmpty = seps.length && seps[seps.length - 1][1] === text.length;
  rows = lastEmpty ? row - 1 : text.length ? row : 0;
  if (!lastEmpty && text.length && col > maxCols) maxCols = col;
  return { places, seps, rows, cols: maxCols, unclosed: q };
}

// 先頭から maxRows 行を表にする（画面の見本・Excel の行・列の見出しに使う）
export function parseRows(text, delim, maxRows) {
  const out = [];
  let row = [], cell = '', q = false, i = 0;
  const limit = maxRows || Infinity;
  for (; i < text.length && out.length < limit; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
      continue;
    }
    if (c === '"' && cell === '') { q = true; continue; }
    if (c === delim) { row.push(cell); cell = ''; continue; }
    if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); out.push(row); row = []; cell = '';
      continue;
    }
    cell += c;
  }
  if (out.length < limit && (cell !== '' || row.length)) { row.push(cell); out.push(row); }
  return out;
}

// Excel の列の名前（1→A・27→AA）
export function colName(n) {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

// ---- Shift_JIS(CP932) の変換表 ----
// 同じ字の別の符号位置（Windows と JIS の対応の違い）。片方しか表に無いとき、もう片方も同じ2バイトにする
const ALIAS = [[0x301c, 0xff5e], [0x2212, 0xff0d], [0x2016, 0x2225], [0x00a2, 0xffe0], [0x00a3, 0xffe1], [0x00ac, 0xffe2], [0x2014, 0x2015]];
let TABLE = null;

export function sjisTable() {
  if (TABLE) return TABLE;
  const map = new Map();
  const alias = new Set();
  const dec = new TextDecoder('shift_jis');
  const pair = new Uint8Array(2);
  for (let lead = 0x81; lead <= 0xfc; lead++) {
    if (lead >= 0xa0 && lead <= 0xdf) continue;
    for (let tr = 0x40; tr <= 0xfc; tr++) {
      if (tr === 0x7f) continue;
      const code = (lead << 8) | tr;
      if (code >= 0xed40 && code <= 0xeefc) continue;      // NEC選定IBM拡張（同じ字が FA40〜 にある）
      pair[0] = lead; pair[1] = tr;
      const s = dec.decode(pair);
      if (s.length !== 1 || s === '�') continue;
      const cp = s.charCodeAt(0);
      if (!map.has(cp)) map.set(cp, code);
    }
  }
  for (const [a, b] of ALIAS) {
    if (map.has(a) && !map.has(b)) { map.set(b, map.get(a)); alias.add(b); }
    else if (map.has(b) && !map.has(a)) { map.set(a, map.get(b)); alias.add(a); }
  }
  TABLE = { map, alias };
  return TABLE;
}

// 機種依存（Windows の拡張）: NEC特殊文字〔8740〜879C〕・IBM拡張〔FA40〜FC4B〕。Excel では読めるが JIS X 0208 には無い
export function isDependent(code) {
  return (code >= 0x8740 && code <= 0x879c) || (code >= 0xed40 && code <= 0xeefc) || (code >= 0xfa40 && code <= 0xfc4b);
}

// 1つの符号位置（コードポイント）を Shift_JIS のバイト列に。表せなければ null
export function sjisCode(cp) {
  if (cp < 0x80) return [cp];
  if (cp >= 0xff61 && cp <= 0xff9f) return [cp - 0xfec0];
  const code = sjisTable().map.get(cp);
  return code == null ? null : [code >> 8, code & 255];
}

// level: ok / alt（同じ字の別の符号位置・Excel では見た目の近い字になる）/ dep（機種依存）/ ng（表せない）
export function sjisLevel(cp) {
  if (cp < 0x80 || (cp >= 0xff61 && cp <= 0xff9f)) return 'ok';
  const t = sjisTable();
  const code = t.map.get(cp);
  if (code == null) return 'ng';
  if (t.alias.has(cp)) return 'alt';
  return isDependent(code) ? 'dep' : 'ok';
}

const GLUE = (cp) => cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef) ||
  (cp >= 0x1f3fb && cp <= 0x1f3ff) || (cp >= 0xe0020 && cp <= 0xe007f) || cp === 0x20e3;
const PICT = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

// Shift_JIS にしたときに困る字を拾う。絵文字の並び（ZWJ・肌の色・旗）と、濁点の結合文字（か＋゛）は1つにまとめる
export function scanSjis(text) {
  const out = [];
  let prevStart = -1, prevLen = 0;
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i);
    const len = cp > 0xffff ? 2 : 1;
    const lv = sjisLevel(cp);
    const last = out[out.length - 1];
    if (lv !== 'ok') {
      const ch = text.slice(i, i + len);
      if (last && last.level === 'ng' && last.index + last.length === i &&
          (GLUE(cp) || (PICT.test(ch) && /\u200d$/.test(last.text)) || (/\p{Regional_Indicator}/u.test(ch) && /^\p{Regional_Indicator}$/u.test(last.text))) && PICT.test(last.text + ch)) {
        last.text += ch; last.length += len;
      } else if ((cp === 0x3099 || cp === 0x309a) && prevStart >= 0 && (!last || last.index + last.length <= prevStart)) {
        const comp = (text.slice(prevStart, prevStart + prevLen) + ch).normalize('NFC');
        if ([...comp].length === 1 && sjisLevel(comp.codePointAt(0)) !== 'ng') out.push({ index: prevStart, length: prevLen + len, text: text.slice(prevStart, i + len), level: 'ng' });
        else out.push({ index: i, length: len, text: ch, level: 'ng' });
      } else out.push({ index: i, length: len, text: ch, level: lv });
    }
    prevStart = i; prevLen = len;
    i += len;
  }
  return out;
}

// ---- 置き換え候補 ----
const DICT = {
  '𠮷': '吉', '𡈽': '土', '鷗': '鴎', '剝': '剥', '頰': '頬', '塡': '填', '屛': '屏', '摑': '掴', '噓': '嘘', '繫': '繋', '醬': '醤',
  '蔣': '蒋', '𣘺': '橋', '𩸽': 'ほっけ', '髙': '高', '﨑': '崎', '德': '徳', '濵': '浜', '栁': '柳', '瀨': '瀬', '琇': '秀', '昻': '昂',
  '№': 'No.', '℡': 'TEL', '¥': '￥', '–': '－', '•': '・', '·': '・', '✓': 'レ', '✔': 'レ', '〜': '～', '−': '－', '‖': '∥',
  '¢': '￠', '£': '￡', '¬': '￢', '—': '―', '♡': '♥', '❤': '♥', '\u00a0': ' ',
  'ø': 'o', 'Ø': 'O', 'æ': 'ae', 'Æ': 'AE', 'œ': 'oe', 'Œ': 'OE', 'ß': 'ss', 'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ı': 'i', 'þ': 'th', 'ð': 'd',
};

function encodableStrict(s, allowDep) {
  if (!s) return true;
  for (const ch of s) {
    const lv = sjisLevel(ch.codePointAt(0));
    if (lv === 'ng' || (!allowDep && lv === 'dep')) return false;
  }
  return true;
}

// 候補の配列（先頭がおすすめ）。'' は「消す」。level=dep の候補は JIS X 0208 の字だけにする
export function candidatesFor(str, level) {
  const allowDep = level === 'ng';
  const cand = [];
  const add = (s) => { if (s != null && s !== str && !cand.includes(s) && encodableStrict(s, allowDep)) cand.push(s); };
  if (level === 'alt') return [];
  const cp = str.codePointAt(0);
  const pict = PICT.test(str) || [...str].every((c) => GLUE(c.codePointAt(0)));
  if (pict) { add(''); add('〓'); add('?'); return cand; }
  if (DICT[str] != null) add(DICT[str]);
  if (cp >= 0x2460 && cp <= 0x2473) add('(' + (cp - 0x245f) + ')');
  if (cp >= 0x2474 && cp <= 0x2487) add('(' + (cp - 0x2473) + ')');
  add(str.normalize('NFKC'));
  add(str.normalize('NFC'));
  add(str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC'));
  if (/^[\u200b-\u200f\u2060\ufeff\u00ad]$/.test(str)) add('');
  add('〓'); add('?'); add('');
  return cand;
}

// ---- 書き出し ----
// newline: crlf / lf / keep。変えるのはレコードの区切りの改行だけ（セルの中の改行はそのまま）
export function setNewlines(text, delim, newline) {
  if (newline !== 'crlf' && newline !== 'lf') return text;
  const nl = newline === 'crlf' ? '\r\n' : '\n';
  const { seps } = walkCsv(text, delim);
  let out = '', at = 0;
  for (const [s, e] of seps) { out += text.slice(at, s) + nl; at = e; }
  return out + text.slice(at);
}

function utf8Bom(text) {
  const body = new TextEncoder().encode(text);
  const out = new Uint8Array(body.length + 3);
  out.set([0xef, 0xbb, 0xbf]); out.set(body, 3);
  return out;
}

// replace: { 字: 置き換え }（ng は必須・dep は replaceDependent のときだけ使う）。
// 置き換えの無い ng が残れば UNRESOLVED で止める（黙って ? にしない）
export function encodeSjis(text, replace, replaceDependent) {
  const rep = replace || {};
  const issues = scanSjis(text);
  const missing = [];
  for (const it of issues) {
    if (it.level === 'ng' && rep[it.text] == null && !missing.includes(it.text)) missing.push(it.text);
    if ((it.level === 'ng' || (it.level === 'dep' && replaceDependent)) && rep[it.text] != null && !encodableStrict(rep[it.text], true)) throw new CsvMojibakeError('BAD_REPLACEMENT', '置き換えの「' + rep[it.text] + '」も Shift_JIS で表せません');
  }
  if (missing.length) {
    const e = new CsvMojibakeError('UNRESOLVED', 'Shift_JIS で表せない字に置き換えが決まっていません: ' + missing.slice(0, 10).join(' '));
    e.missing = missing;
    throw e;
  }
  // 置き換えは元の字より長くなりうる（𩸽→ほっけ・㍍→メートル）ので、足りなくなったら倍に広げる。
  // Uint8Array は範囲の外への書き込みを黙って捨てるため、固定の長さで確保すると末尾が切れる
  let buf = new Uint8Array(text.length * 2 + 16);
  let n = 0, k = 0;
  const put = (s) => {
    for (const ch of s) {
      const b = sjisCode(ch.codePointAt(0));
      if (n + b.length > buf.length) {
        const wide = new Uint8Array(Math.max(buf.length * 2, n + b.length));
        wide.set(buf.subarray(0, n));
        buf = wide;
      }
      for (const x of b) buf[n++] = x;
    }
  };
  for (let i = 0; i < text.length;) {
    const it = issues[k];
    if (it && it.index === i) {
      k++;
      const r = it.level === 'ng' || (it.level === 'dep' && replaceDependent && rep[it.text] != null) ? rep[it.text] : null;
      if (r != null) { put(r); i += it.length; continue; }
    }
    const cp = text.codePointAt(i);
    const len = cp > 0xffff ? 2 : 1;
    put(text.slice(i, i + len));
    i += len;
  }
  return buf.slice(0, n);
}

// 1か所ずつの issue を字ごとにまとめ、Excel の行・列を付ける
export function summarizeIssues(text, delim, issues, maxPlaces) {
  const lim = maxPlaces || 20;
  const { places } = walkCsv(text, delim, issues.map((x) => x.index));
  const by = new Map();
  issues.forEach((it, j) => {
    let g = by.get(it.text);
    if (!g) {
      g = { text: it.text, level: it.level, count: 0, codepoints: [...it.text].map((c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')).join(' '), candidates: candidatesFor(it.text, it.level), places: [] };
      by.set(it.text, g);
    }
    g.count++;
    if (g.places.length < lim) g.places.push({ row: places[j].row, col: places[j].col, cell: colName(places[j].col) + places[j].row });
  });
  const order = { ng: 0, dep: 1, alt: 2 };
  return [...by.values()].sort((a, b) => order[a.level] - order[b.level] || a.places[0].row - b.places[0].row || a.places[0].col - b.places[0].col);
}

// 読み込んだ CSV を調べる（画面と MCP の共通の入口）
export function analyzeCsv(input, opts) {
  const o = opts || {};
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b.length > MAX_BYTES) throw new CsvMojibakeError('TOO_LARGE', '20MB を超えるファイルは読みません');
  const d = decodeBytes(b, o.encoding);
  const text = d.text;
  const delim = o.delimiter && o.delimiter !== 'auto' ? o.delimiter : detectDelimiter(text);
  const w = walkCsv(text, delim);
  // 行の区切りの改行（引用符の外）と、セルの中の改行を分けて数える
  const nl = { crlf: 0, lf: 0, cr: 0 };
  for (const [s, e] of w.seps) { if (e - s === 2) nl.crlf++; else if (text.charCodeAt(s) === 13) nl.cr++; else nl.lf++; }
  const all = countNewlines(text);
  const kinds = ['crlf', 'lf', 'cr'].filter((k) => nl[k]);
  nl.kind = kinds.length === 0 ? 'none' : kinds.length === 1 ? kinds[0] : 'mixed';
  nl.inCell = all.crlf + all.lf + all.cr - w.seps.length;
  const issues = scanSjis(text);
  const chars = summarizeIssues(text, delim, issues, o.maxPlaces);
  const count = (lv) => chars.filter((c) => c.level === lv).reduce((s, c) => s + c.count, 0);
  // 今のバイト列を Excel（日本語版）がダブルクリックで開いたとき: BOM の無い UTF-8 は Shift_JIS として読まれる
  const excelReads = d.encoding === 'utf-8' ? 'shift_jis' : d.encoding === 'ascii' || d.encoding === 'shift_jis' ? 'ok' : d.encoding === 'utf-8-bom' ? 'ok' : 'other';
  return {
    encoding: d.encoding, detected: d.detected.encoding, broken: d.broken, bytes: b.length,
    newline: nl, delimiter: delim, rows: w.rows, cols: w.cols, unclosedQuote: w.unclosed,
    excelGarbled: excelReads === 'shift_jis' && d.detected.encoding === 'utf-8',
    sjis: { ng: count('ng'), dep: count('dep'), alt: count('alt'), chars },
    text,
  };
}

// 書き出す。to: utf-8-bom / shift_jis。newline: crlf（既定）/ lf / keep
export function convertCsv(input, opts) {
  const o = opts || {};
  const a = typeof input === 'string' ? null : analyzeCsv(input, o);
  const text = a ? a.text : String(input);
  const delim = a ? a.delimiter : (o.delimiter && o.delimiter !== 'auto' ? o.delimiter : detectDelimiter(text));
  const nl = o.newline || 'crlf';
  if (!['crlf', 'lf', 'keep'].includes(nl)) throw new CsvMojibakeError('BAD_NEWLINE', 'newline は crlf・lf・keep のどれかです');
  const body = setNewlines(text, delim, nl);
  const to = o.to || 'utf-8-bom';
  let bytes;
  if (to === 'utf-8-bom') bytes = utf8Bom(body);
  else if (to === 'shift_jis') bytes = encodeSjis(body, o.replace, o.replaceDependent);
  else throw new CsvMojibakeError('BAD_TARGET', 'to は utf-8-bom か shift_jis です');
  return { bytes, to, newline: nl };
}

// 書き出したファイルの名前（元の名前_excel.csv）
export function outName(name, to) {
  const base = String(name || 'data.csv').replace(/\.(csv|tsv|txt)$/i, '');
  const ext = /\.tsv$/i.test(String(name || '')) ? '.tsv' : '.csv';
  return base + (to === 'shift_jis' ? '_sjis' : '_utf8bom') + ext;
}
// ===== ここまでコア =====

// ---- MCP の入口 ----
const NOTE = {
  ja: {
    'utf-8': 'BOM の無い UTF-8 です。日本語版の Excel はダブルクリックで開くと Shift_JIS として読むため化けます。to=utf-8-bom で保存し直すと化けません。',
    'utf-8-bom': 'すでに Excel で化けない形（UTF-8・BOM付き）です。Shift_JIS を求める取り込み先に渡すときだけ to=shift_jis で書き出します。',
    ascii: '英数字だけなので、どの文字コードでも同じです。',
    shift_jis: 'Shift_JIS です。日本語版の Excel はこのままでも読めます。日本語以外の設定の PC や UTF-8 を求める取り込み先へ渡すなら to=utf-8-bom に。',
    'utf-16le': 'UTF-16（LE）です。CSV として使うなら to=utf-8-bom に。',
    'utf-16be': 'UTF-16（BE）です。CSV として使うなら to=utf-8-bom に。',
    broken: 'UTF-8 としても Shift_JIS としても読めないバイトがあります（読めない箇所は broken の数）。元のファイルが壊れていないか確かめてください。',
  },
  en: {
    'utf-8': 'UTF-8 without a BOM. Excel opens it in the PC’s legacy code page on double-click, so it garbles. Save with to=utf-8-bom.',
    'utf-8-bom': 'Already in a form Excel opens correctly (UTF-8 with BOM). Use to=shift_jis only when a system asks for Shift_JIS.',
    ascii: 'Plain ASCII: the same in every encoding.',
    shift_jis: 'Shift_JIS. Japanese Excel opens it as is; for other language setups or UTF-8 systems use to=utf-8-bom.',
    'utf-16le': 'UTF-16 (LE). Use to=utf-8-bom to use it as a CSV.',
    'utf-16be': 'UTF-16 (BE). Use to=utf-8-bom to use it as a CSV.',
    broken: 'Some bytes are neither valid UTF-8 nor Shift_JIS (see broken). Check whether the file is damaged.',
  },
};

async function readInput(opts) {
  if (opts.base64 != null) {
    const b64 = String(opts.base64).replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64)) throw new CsvMojibakeError('INVALID_BASE64', 'base64 が正しくありません');
    return { bytes: new Uint8Array(Buffer.from(b64, 'base64')), name: opts.fileName || 'data.csv', source: 'base64' };
  }
  if (opts.text != null) return { bytes: new TextEncoder().encode(String(opts.text)), name: opts.fileName || 'data.csv', source: 'text' };
  if (opts.path) {
    if (!path.isAbsolute(opts.path)) throw new CsvMojibakeError('PATH_NOT_ABSOLUTE', 'path は絶対パスで渡してください');
    const st = await statGuardedOrNull(opts.path);
    if (!st || !st.isFile()) throw new CsvMojibakeError('NOT_FOUND', 'ファイルが見つかりません: ' + opts.path);
    if (st.size > MAX_BYTES) throw new CsvMojibakeError('TOO_LARGE', '20MB を超えるファイルは読みません');
    return { bytes: new Uint8Array(await readGuarded(opts.path)), name: path.basename(opts.path), source: 'path' };
  }
  throw new CsvMojibakeError('NO_INPUT', 'base64・path・text のどれかを渡してください');
}

export async function csvExcelFixTool(opts = {}) {
  const lang = opts.lang === 'en' ? 'en' : 'ja';
  const { bytes, name, source } = await readInput(opts);
  const a = analyzeCsv(bytes, { encoding: opts.encoding, delimiter: opts.delimiter, maxPlaces: opts.maxPlaces || 20 });
  const { text, ...info } = a;
  const out = {
    ok: true, source, fileName: name, ...info,
    note: (a.detected === 'unknown' ? NOTE[lang].broken + ' ' : '') + (NOTE[lang][a.encoding] || ''),
  };
  if (text != null && opts.preview !== false) out.preview = parseRows(text, a.delimiter, 5);
  if (!opts.to) return out;
  const r = convertCsv(bytes, { encoding: opts.encoding, delimiter: opts.delimiter, to: opts.to, newline: opts.newline, replace: opts.replace, replaceDependent: opts.replaceDependent });
  const file = outName(name, r.to);
  out.output = { to: r.to, newline: r.newline, fileName: file, bytes: r.bytes.length };
  if (opts.outputPath) {
    if (!path.isAbsolute(opts.outputPath)) throw new CsvMojibakeError('PATH_NOT_ABSOLUTE', 'outputPath は絶対パスで渡してください');
    await writeOutput(opts.outputPath, r.bytes, { overwrite: opts.overwrite });
    out.output.path = opts.outputPath;
  } else {
    out.output.base64 = Buffer.from(r.bytes).toString('base64');
  }
  return out;
}
