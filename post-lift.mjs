/* 投稿の自分比（post_lift）
 * 計算のコアは FirstCHTools の site/toko-jibunhi/core.js と同一
 * （2箇所ルール: site側が正本・片方を直したらもう片方も同じ内容で反映する）。
 * 両ファイルの「ここからコア」〜「ここまでコア」はバイト一致する（どちらも ES module）:
 *   diff <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' site/toko-jibunhi/core.js) <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' post-lift.mjs)
 *
 * 投稿ごとの数（リーチ・表示回数・視聴回数など）を、その日より前の30日間（同じ日を含まない）の自分の投稿の
 * 中央値と比べた倍率にする（前30日に3本未満なら全期間の中央値）。完全ローカル処理・ネットワーク送信なし。 */

// ==================== ここからコア ====================
export const WINDOW_DAYS = 30; // 基準にする「その日より前」の日数
export const MIN_WINDOW_POSTS = 3; // 前30日の投稿がこれより少なければ全期間の真ん中の値を使う
export const MAX_ROWS = 5000;

const norm = (s) => String(s == null ? '' : s).replace(/^﻿/, '').trim().toLowerCase().replace(/\s+/g, ' ');

// CSV / TSV を表にする（"" の中の区切り・改行・"" を読む）。区切りは1行目に多い方（, か タブ か ;）
export function parseCsv(text) {
  const src = String(text || '').replace(/^﻿/, '');
  const first = src.slice(0, src.search(/\r?\n|$/));
  const count = (c) => first.split(c).length - 1;
  const cands = [[',', count(',')], ['\t', count('\t')], [';', count(';')]].sort((a, b) => b[1] - a[1]);
  const sep = cands[0][1] > 0 ? cands[0][0] : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

// 数（"1,234"・"1 234"・"12%"・"--" を読む）。読めなければ null
export function parseNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v == null ? '' : v).replace(/[,\s ]/g, '').replace(/%$/, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n) => String(n).padStart(2, '0');
function ymd(y, m, d) {
  if (!(y >= 1970 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1) return null; // 2/30 など
  return `${y}-${pad(m)}-${pad(d)}`;
}

// 日付を YYYY-MM-DD にする。2026-11-04・2026/11/04・2026年11月4日・11/04/2026 19:02（Business Suite の英語版）・
// Nov 4, 2026（YouTube Studio の英語版）・4 Nov 2026。a/b/yyyy は月/日、a が 12 より大きいときだけ日/月と読む
export function parseDate(v) {
  const s = String(v == null ? '' : v).trim();
  let m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(s);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(s);
  if (m) return +m[1] > 12 ? ymd(+m[3], +m[2], +m[1]) : ymd(+m[3], +m[1], +m[2]);
  m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(s);
  if (m && MONTHS.includes(m[1].toLowerCase())) return ymd(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  m = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})/.exec(s);
  if (m && MONTHS.includes(m[2].toLowerCase())) return ymd(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  return null;
}

// 列の名前の候補（小文字・前の方ほど優先）。完全一致を先に、無ければ含むもの
const DATE_NAMES = ['publish time', 'video publish time', '公開時刻', '公開日時', '動画公開時刻', '投稿日時', '公開日', '投稿日', 'date', '日付', 'time', '日時'];
const TITLE_NAMES = ['description', 'video title', '説明', '動画のタイトル', 'title', 'タイトル', 'caption', 'キャプション', '本文', 'post message', 'メッセージ'];
const REACH_NAMES = ['reach', 'リーチ', 'リーチ数', 'accounts reached', 'リーチしたアカウント数'];
const IMPRESSION_NAMES = ['impressions', 'インプレッション', 'インプレッション数', '表示回数', 'views', 'ビュー', 'ビュー数', '閲覧数', '再生回数', '視聴回数'];
const VIEW_NAMES = ['views', '視聴回数', '再生回数', 'ビュー', 'ビュー数', '閲覧数'];

function findCol(header, names) {
  const h = header.map(norm);
  for (const n of names) { const i = h.indexOf(n); if (i >= 0) return i; }
  for (const n of names) { const i = h.findIndex((x) => x.includes(n)); if (i >= 0) return i; }
  return -1;
}

// 列の名前から書き出し元を見分け、日付・題・比べる数の列を選ぶ。
// kind: 'meta'（Meta Business Suite の投稿の書き出し）・'youtube'（YouTube Studio の表データ）・'other'
export function detectColumns(header, body = []) {
  const h = header.map(norm);
  const has = (...ns) => ns.some((n) => h.includes(n));
  let kind = 'other';
  if (has('video publish time', '動画公開時刻', 'video title', '動画のタイトル')) kind = 'youtube';
  else if (has('publish time', '公開時刻', 'permalink', 'パーマリンク', 'post type', '投稿タイプ', 'post id', '投稿id')) kind = 'meta';
  const numeric = header.map((_, i) => {
    const vals = body.map((r) => r[i]).filter((v) => v != null && String(v).trim() !== '');
    return vals.length > 0 && vals.filter((v) => parseNum(v) != null).length >= vals.length / 2;
  });
  const dateCol = findCol(header, DATE_NAMES);
  let titleCol = findCol(header, TITLE_NAMES);
  if (titleCol === dateCol) titleCol = -1;
  let metricCol = -1;
  const pick = (names) => { const i = findCol(header, names); if (i >= 0 && i !== dateCol && (numeric[i] || !body.length)) metricCol = i; };
  if (kind === 'youtube') pick(VIEW_NAMES);
  if (metricCol < 0) pick(REACH_NAMES);
  if (metricCol < 0) pick(IMPRESSION_NAMES);
  if (metricCol < 0) metricCol = numeric.findIndex((v, i) => v && i !== dateCol);
  return { kind, dateCol, titleCol, metricCol, numeric };
}

export function median(nums) {
  const a = nums.filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

const dayNo = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
export const round = (n, d = 2) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);

// 表（1行目が列の名前）から投稿の行にする。日付か数が読めない行（YouTube の Total の行など）は skipped に行番号で残す
export function rowsFromTable(table, cols) {
  const [, ...body] = table;
  const rows = [];
  const skipped = [];
  body.forEach((r, i) => {
    const date = parseDate(r[cols.dateCol]);
    const value = parseNum(r[cols.metricCol]);
    if (!date || value == null) { skipped.push(i + 2); return; }
    rows.push({ date, title: cols.titleCol >= 0 ? String(r[cols.titleCol] || '') : '', value, line: i + 2 });
  });
  return { rows: rows.slice(0, MAX_ROWS), skipped, truncated: rows.length > MAX_ROWS };
}

export function shortTitle(s, n = 20) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(t);
  return chars.length > n ? chars.slice(0, n).join('') + '…' : t;
}

// 各投稿の倍率 = その投稿の数 ÷ 基準。基準は「その日より前の30日間（同じ日を含まない）」の自分の投稿の真ん中の値。
// 前30日の投稿が3本より少なければ、ファイルの全期間の真ん中の値。基準が0なら倍率は null。
// 返す並びは倍率の大きい順（null は最後・同じ倍率は日付の新しい順）
export function postLift(rows) {
  const posts = rows.filter((r) => r && parseDate(r.date) && Number.isFinite(r.value))
    .map((r) => ({ ...r, date: parseDate(r.date), d: dayNo(parseDate(r.date)) }))
    .sort((a, b) => a.d - b.d);
  const all = median(posts.map((p) => p.value));
  const out = posts.map((p) => {
    const win = posts.filter((q) => q.d < p.d && q.d >= p.d - WINDOW_DAYS).map((q) => q.value);
    const useWin = win.length >= MIN_WINDOW_POSTS;
    const base = useWin ? median(win) : all;
    const o = { date: p.date, title: p.title == null ? '' : String(p.title), value: p.value, base, lift: base > 0 ? round(p.value / base) : null, basis: useWin ? 'prev30' : 'all', basisCount: useWin ? win.length : posts.length };
    if (p.line != null) o.line = p.line;
    return o;
  });
  return out.sort((a, b) => {
    if (a.lift == null || b.lift == null) return (a.lift == null) - (b.lift == null) || b.date.localeCompare(a.date);
    return b.lift - a.lift || b.date.localeCompare(a.date);
  });
}

// 最後の投稿の月（YYYY-MM）
export const lastMonth = (rows) => rows.reduce((m, r) => (r.date.slice(0, 7) > m ? r.date.slice(0, 7) : m), '');

// CSV の文字列から一度に: 列を見分け、倍率を出す。scope: 'month'（最後の月だけ並べる・基準は全期間の投稿から）か 'all'
export function analyzeCsv(text, opts = {}) {
  const table = parseCsv(text);
  if (table.length < 2) return { error: 'empty', table };
  const header = table[0];
  const auto = detectColumns(header, table.slice(1, 200));
  const cols = {
    kind: auto.kind,
    dateCol: opts.dateCol ?? auto.dateCol,
    titleCol: opts.titleCol ?? auto.titleCol,
    metricCol: opts.metricCol ?? auto.metricCol,
  };
  if (cols.dateCol < 0 || cols.metricCol < 0) return { error: 'columns', header, cols, numeric: auto.numeric };
  const { rows, skipped, truncated } = rowsFromTable(table, cols);
  if (!rows.length) return { error: 'rows', header, cols, numeric: auto.numeric, skipped };
  const lifted = postLift(rows);
  const month = lastMonth(rows);
  const scope = opts.scope === 'all' ? 'all' : 'month';
  const list = scope === 'all' ? lifted : lifted.filter((r) => r.date.startsWith(month));
  const byValue = [...list].sort((a, b) => b.value - a.value || b.date.localeCompare(a.date));
  return { header, cols, numeric: auto.numeric, rows, skipped, truncated, month, scope, list, byValue, top: list.filter((r) => r.lift != null).slice(0, 3), metric: header[cols.metricCol] };
}
// ==================== ここまでコア ====================

export class PostLiftError extends Error {
  constructor(code, message) { super(message); this.code = code; this.name = 'PostLiftError'; }
}

const KEYS = { date: ['date'], title: ['title'], value: ['value'] };

// rows: [{date, title, value}] か、書き出しの列名のままのオブジェクトの配列。csv: CSV の文字列（rows の代わり）。
// metric: 比べる数の列名（省くとリーチ → 表示回数 → 視聴回数の順に探す）。date_column・title_column で列名を指定できる。
// scope: 'all'（既定・全部の投稿）か 'month'（最後の月だけ並べる。基準はそれより前の投稿からも取る）
export function postLiftTool(opts = {}) {
  const scope = opts.scope === 'month' ? 'month' : 'all';
  let table;
  if (typeof opts.csv === 'string' && opts.csv.trim()) {
    table = parseCsv(opts.csv);
  } else if (Array.isArray(opts.rows) && opts.rows.length) {
    const rows = opts.rows;
    if (rows.some((r) => r === null || typeof r !== 'object' || Array.isArray(r))) throw new PostLiftError('BAD_ROWS', 'rows はオブジェクトの配列にしてください（例 [{"date":"2026-11-04","title":"…","value":1203}]）');
    const header = [];
    for (const r of rows) for (const k of Object.keys(r)) if (!header.includes(k)) header.push(k);
    table = [header, ...rows.map((r) => header.map((h) => (r[h] == null ? '' : String(r[h]))))];
  } else {
    throw new PostLiftError('NO_INPUT', 'rows（投稿の行の配列）か csv（CSV の文字列）を渡してください');
  }
  if (table.length < 2) throw new PostLiftError('NO_INPUT', '1行目（列の名前）の下に行がありません');
  if (table.length - 1 > MAX_ROWS) throw new PostLiftError('TOO_MANY_ROWS', `行は ${MAX_ROWS} 行までです`);
  const header = table[0];
  const col = (name, label) => {
    if (name == null) return undefined;
    const i = header.findIndex((h) => h.trim().toLowerCase() === String(name).trim().toLowerCase());
    if (i < 0) throw new PostLiftError('BAD_COLUMN', `${label} の列「${name}」がありません（列: ${header.join(', ')}）`);
    return i;
  };
  const pickKey = (names) => { const i = header.findIndex((h) => names.includes(h.trim().toLowerCase())); return i >= 0 ? i : undefined; };
  const plain = opts.csv == null;
  const r = analyzeCsv(toCsv(table), {
    scope,
    dateCol: col(opts.date_column, 'date_column') ?? (plain ? pickKey(KEYS.date) : undefined),
    titleCol: col(opts.title_column, 'title_column') ?? (plain ? pickKey(KEYS.title) : undefined),
    metricCol: col(opts.metric, 'metric') ?? (plain ? pickKey(KEYS.value) : undefined),
  });
  if (r.error === 'columns') throw new PostLiftError('NO_COLUMNS', `日付か比べる数の列が分かりません。date_column・metric で列名を指定してください（列: ${header.join(', ')}）`);
  if (r.error) throw new PostLiftError('NO_ROWS', '日付と数の両方が読める行がありません');
  const pick = (x) => ({ date: x.date, title: x.title, value: x.value, base: x.base, lift: x.lift, basis: x.basis });
  return {
    source: r.cols.kind,
    metric: r.metric,
    date_column: header[r.cols.dateCol],
    title_column: r.cols.titleCol >= 0 ? header[r.cols.titleCol] : null,
    scope,
    month: r.month,
    count: r.list.length,
    posts: r.list.map(pick),
    top3: r.top.map(pick),
    by_value_top3: r.byValue.slice(0, 3).map(pick),
    skipped_lines: r.skipped,
    note: 'lift = value ÷ base。base はその日より前の30日間（同じ日を含まない）の自分の投稿の中央値（basis=prev30）、3本未満なら全期間の中央値（basis=all）。base が0なら lift は null',
  };
}

// 表を CSV に戻す（analyzeCsv に渡すため）
function toCsv(table) {
  return table.map((r) => r.map((v) => (/[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)).join(',')).join('\n') + '\n';
}
