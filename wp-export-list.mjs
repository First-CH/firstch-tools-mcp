/* WordPress の書き出し XML（WXR）から、記事・固定ページの状態別・更新年別の件数と CSV（wp_export_list）
 * 計算のコアは FirstCHTools の site/wp-kiji-ichiran/core.js と同一
 * （2箇所ルール: site側が正本・片方を直したらもう片方も同じ内容で反映する）。
 * 両ファイルの「ここからコア」〜「ここまでコア」はバイト一致する（どちらも ES module・DOM を使わない）。
 *
 * 入力は書き出し XML のパス。返すのは件数と CSV のパスだけで、本文・メール・URL・題名は返さない。XML は端末の中で読み、通信しない。 */

// ==================== ここからコア ====================
export class WxrError extends Error {
  constructor(code, message) { super(message); this.name = 'WxrError'; this.code = code; }
}

/** 状態の区分（帯の並びもこの順） */
export const GROUPS = ['publish', 'draft', 'pending', 'private', 'future', 'other'];
export const GROUP_LABEL = { publish: '公開', draft: '下書き', pending: '承認待ち', private: '非公開', future: '予約', other: 'その他' };
export const CSV_HEAD = ['題名', 'URL', '状態', 'カテゴリ', '公開日', '最終更新日', '文字数', '画像数', 'alt空', 'alt属性なし'];
/** 何年以上更新が無い行を「古い」とするか（赤の行） */
export const STALE_YEARS = 3;
/** これを超える記事の数は読まない（端末のメモリを守る） */
export const MAX_ITEMS = 100000;

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  }
  const k = e.toLowerCase();
  return Object.prototype.hasOwnProperty.call(ENT, k) ? ENT[k] : m;
});

const CDATA_OR_TEXT = '((?:<!\\[CDATA\\[[\\s\\S]*?\\]\\]>)+|[^<]*)';
const fieldRe = (name) => new RegExp(`<${name}(?:\\s[^>]*)?>${CDATA_OR_TEXT}</${name}>`);
const RE = {};
const field = (xml, name) => {
  const re = RE[name] || (RE[name] = fieldRe(name.replace(':', '\\:')));
  const m = re.exec(xml);
  if (!m) return '';
  const v = m[1];
  if (v.startsWith('<![CDATA[')) return [...v.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)].map((x) => x[1]).join('');
  return decode(v);
};

/** 本文の日本語の字数: ブロックコメント・タグ・ショートコードを外し、空白を除いた字数（コードポイント数） */
export function countChars(html) {
  const s = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/\[\/?[A-Za-z_][\w-]*(?:\s[^\]]*)?\]/g, '')
    .replace(/<\/?[A-Za-z][^>]*>/g, '');
  return [...decode(s).replace(/[\s\u200b\ufeff]/g, '')].length;
}

const IMG_RE = /<img(?=[\s/>])(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;
const ALT_RE = /\s(alt)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?(?=[\s/>])/i;

/** 本文の画像: 数・alt が空（alt="" か空白だけ）・alt の属性そのものが無い、の3つ */
export function countImages(html) {
  const s = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  let imgs = 0, altEmpty = 0, altNone = 0;
  for (const m of s.matchAll(IMG_RE)) {
    imgs++;
    const a = ALT_RE.exec(m[0].replace(/>$/, ' >'));
    if (!a) { altNone++; continue; }
    const v = decode(a[2] ?? a[3] ?? a[4] ?? '').replace(/[\s\u200b]/g, '');
    if (!v) altEmpty++;
  }
  return { imgs, altEmpty, altNone };
}

/** 'YYYY-MM-DD hh:mm:ss' → 'YYYY-MM-DD'。0000-00-00 や空は null（記録なし） */
export function dateOnly(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '').trim());
  if (!m || m[1] === '0000' || m[2] === '00' || m[3] === '00') return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export function groupOf(status) {
  return GROUPS.includes(status) && status !== 'other' ? status : 'other';
}

/** 状態の表示名。その他は元の状態名を添える */
export function statusLabel(status) {
  const g = groupOf(status);
  return g === 'other' ? `その他（${status || '不明'}）` : GROUP_LABEL[g];
}

/** WordPress の書き出し XML を読む。post と page だけを items に、trash はごみ箱の件数だけを返す */
export function parseWxr(xml) {
  const text = String(xml || '');
  if (!/<rss[\s>]/.test(text) || !/<wp:wxr_version>/.test(text)) {
    throw new WxrError('NOT_WXR', 'WordPress の書き出し XML（ツール→エクスポート→すべてのコンテンツ）ではありません');
  }
  const items = [];
  let trash = 0;
  let skipped = 0;
  for (const m of text.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const it = m[1];
    const type = field(it, 'wp:post_type');
    if (type !== 'post' && type !== 'page') { skipped++; continue; }
    const status = field(it, 'wp:status');
    if (status === 'trash') { trash++; continue; }
    if (items.length >= MAX_ITEMS) throw new WxrError('TOO_MANY', `記事が ${MAX_ITEMS} 件を超えています。期間やカテゴリで分けて書き出してください`);
    const body = field(it, 'content:encoded');
    const img = countImages(body);
    const cats = [...it.matchAll(/<category\s[^>]*domain="category"[^>]*>((?:<!\[CDATA\[[\s\S]*?\]\]>)+|[^<]*)<\/category>/g)]
      .map((x) => (x[1].startsWith('<![CDATA[') ? [...x[1].matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)].map((y) => y[1]).join('') : decode(x[1])).trim())
      .filter(Boolean);
    items.push({
      id: field(it, 'wp:post_id') || String(items.length + 1),
      title: field(it, 'title').trim() || '（題名なし）',
      url: field(it, 'link').trim(),
      type,
      status,
      cats,
      published: dateOnly(field(it, 'wp:post_date')),
      modified: dateOnly(field(it, 'wp:post_modified')),
      chars: countChars(body),
      imgs: img.imgs,
      altEmpty: img.altEmpty,
      altNone: img.altNone,
    });
  }
  if (!items.length && !trash) throw new WxrError('NO_POSTS', '記事（post）も固定ページ（page）も見つかりません。「すべてのコンテンツ」で書き出したか確かめてください');
  return { items, trash, skipped };
}

/** 複数ファイルに分かれた書き出しを1つにする（同じサイトの同じ ID は先のものを残し、除いた数を dupes に返す） */
export function mergeParsed(list) {
  const seen = new Set();
  const items = [];
  let trash = 0;
  let dupes = 0;
  const origin = (u) => { const m = /^(https?:\/\/[^/?#]+)/i.exec(String(u || '')); return m ? m[1].toLowerCase() : ''; };
  for (const p of list) {
    trash += p.trash;
    for (const it of p.items) {
      // 投稿 ID はサイトごとに振られるので、サイト（URL の先頭）も見る
      const k = origin(it.url) + '|' + it.type + ':' + it.id;
      if (seen.has(k)) { dupes++; continue; }
      seen.add(k);
      items.push(it);
    }
  }
  return { items, trash, skipped: 0, dupes };
}

const pad = (n) => String(n).padStart(2, '0');
const isoDay = (y, m, d) => `${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}`;

/** 今日から見て次の3月31日（今日が3月31日なら今日）。'YYYY-MM-DD' */
export function nextMarch31(now = new Date()) {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  return m <= 3 ? isoDay(y, 3, 31) : isoDay(y + 1, 3, 31);
}

/** 基準日から3年前の日。更新日がこの日以前なら「3年以上更新なし」。2/29 は 2/28 に寄せる */
export function staleLine(base, years = STALE_YEARS) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(base || ''));
  if (!m) return null;
  const y = +m[1] - years;
  let mo = +m[2];
  let d = +m[3];
  if (mo === 2 && d === 29 && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) d = 28;
  return isoDay(y, mo, d);
}

/** 3年以上更新なしか。更新日が無い（記録なし）行は false */
export function isStale(item, base) {
  const line = staleLine(base);
  return !!(line && item.modified && item.modified <= line);
}

/** 公開ページに出ない件数・状態ごとの件数・更新年ごとの件数 */
export function summarize(items, base) {
  const byGroup = Object.fromEntries(GROUPS.map((g) => [g, 0]));
  const byYear = {};
  let noRecord = 0;
  let stale = 0;
  for (const it of items) {
    byGroup[groupOf(it.status)]++;
    const st = isStale(it, base);
    if (st) stale++;
    if (!it.modified) { noRecord++; continue; }
    const y = it.modified.slice(0, 4);
    (byYear[y] || (byYear[y] = { total: 0, stale: 0 }));
    byYear[y].total++;
    if (st) byYear[y].stale++;
  }
  const hidden = items.length - byGroup.publish;
  return { total: items.length, hidden, byGroup, byYear, noRecord, stale };
}

/** 並べ替え。key: modified | published | chars | imgs | altEmpty | altNone | title | status | url | cats。既定は更新の古い順（記録なしは先頭） */
export function sortItems(items, key = 'modified', dir = 1) {
  const val = (it) => {
    if (key === 'status') return GROUPS.indexOf(groupOf(it.status));
    if (key === 'cats') return it.cats.join('、');
    const v = it[key];
    return v === null || v === undefined ? '' : v;
  };
  return items.map((it, i) => [it, i]).sort((a, b) => {
    const x = val(a[0]);
    const y = val(b[0]);
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ja');
    return (c * dir) || (a[1] - b[1]);
  }).map((p) => p[0]);
}

/** 表の1行（CSV と同じ列・同じ値） */
export function rowOf(it) {
  return [it.title, it.url, statusLabel(it.status), it.cats.join('、'), it.published || '記録なし', it.modified || '記録なし', it.chars, it.imgs, it.altEmpty, it.altNone];
}

/** CSV の1セル。数式として開かれないよう、= + - @ で始まる文字には ' を付ける */
export function csvCell(v) {
  let s = String(v ?? '');
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV 本文（BOM なし・改行は CRLF）。保存するときは先頭に \ufeff を付ける */
export function csvText(items) {
  return [CSV_HEAD, ...items.map(rowOf)].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
// ==================== ここまでコア ====================

// ==================== ツールの入口 ====================
import { basename, extname } from 'node:path';
import { readGuarded } from './path-guard.mjs';
import { writeOutput, defaultOutputDir } from './fs-safe.mjs';
import { join } from 'node:path';

const MAX_BYTES = 300 * 1024 * 1024;

// base_date の既定は今日（画面の基準日の既定と同じ。未来の日付で「3年以上更新なし」を多く数えない）
function todayIso(now = new Date()) { return isoDay(now.getFullYear(), now.getMonth() + 1, now.getDate()); }

export async function wpExportListTool(opts = {}) {
  const { path, base_date: baseDate, outputPath, overwrite } = opts;
  if (typeof path !== 'string' || !path.trim()) throw new WxrError('NO_PATH', 'path（書き出した XML の絶対パス）を渡してください');
  const base = baseDate || todayIso();
  if (!staleLine(base)) throw new WxrError('BAD_DATE', 'base_date は YYYY-MM-DD の形で渡してください');
  const buf = await readGuarded(path);
  if (buf.length > MAX_BYTES) throw new WxrError('TOO_BIG', `XML が大きすぎます（${MAX_BYTES / 1024 / 1024}MB まで）。期間やカテゴリで分けて書き出してください`);
  const parsed = parseWxr(buf.toString('utf8'));
  const s = summarize(parsed.items, base);
  const rows = sortItems(parsed.items, 'modified', 1);
  const out = outputPath || join(await defaultOutputDir(), `${basename(path, extname(path)).replace(/[^\w.-]/g, '_')}-list.csv`);
  await writeOutput(out, Buffer.from('\ufeff' + csvText(rows), 'utf8'), { overwrite: overwrite ?? !outputPath });
  const byYear = Object.fromEntries(Object.entries(s.byYear).sort().map(([y, v]) => [y, v.total]));
  return {
    total: s.total,
    hidden: s.hidden,
    by_status: Object.fromEntries(GROUPS.map((g) => [g, s.byGroup[g]])),
    by_modified_year: byYear,
    no_modified_record: s.noRecord,
    stale: s.stale,
    base_date: base,
    trash: parsed.trash,
    csv_path: out,
  };
}
