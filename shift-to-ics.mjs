/* 勤務表の自分の行から1か月分の予定（shift_to_ics）
 * 計算のコアは FirstCHTools の site/shift-calendar-ics/core.js と同一
 * （2箇所ルール: site側が正本・片方を直したらもう片方も同じ内容で反映する）。
 * 両ファイルの「ここからコア」〜「ここまでコア」はバイト一致する（どちらも ES module）:
 *   diff <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' site/shift-calendar-ics/core.js) <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' shift-to-ics.mjs)
 *
 * 勤務表の「日付の行」と「自分の行」（タブ区切りのまま）と記号の表から、.ics の文字列を返す。
 * 完全ローカル処理・ネットワーク送信なし。 */

// ==================== ここからコア ====================
const WDJ = '日月火水木金土';
const WDE = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WDP = '(?:\\((?:[月火水木金土日]|mon|tue|wed|thu|fri|sat|sun)\\.?\\)|[月火水木金土日]曜日?|mon|tue|wed|thu|fri|sat|sun)';
const RE_FULL = new RegExp(`^(?:(\\d{4})[/\\-.年])?(\\d{1,2})[/\\-.月](\\d{1,2})日?${WDP}?$`);
const RE_DAY = new RegExp(`^(\\d{1,2})日?${WDP}?$`);
const RE_WD = new RegExp(`^(?:${WDP}|[月火水木金土日])$`);

export class ShiftError extends Error {
  constructor(code, message, detail) { super(message); this.name = 'ShiftError'; this.code = code; this.detail = detail; }
}

const nfkc = (s) => String(s ?? '').normalize('NFKC');
const pad = (n) => String(n).padStart(2, '0');
export const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const dayNum = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / 86400000);
export const fromDayNum = (n) => { const t = new Date(n * 86400000); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; };
export const weekdayOf = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
export const isoOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
export function todayYmd(date = new Date()) { return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() }; }

// 表の貼り付け（タブ区切り・引用符つきのセルの中の改行も読む）。タブが無い行は空白で区切る。空の行は除く
export function parseGrid(text) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"' && cur === '') q = true;
    else if (c === '\t') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  row.push(cur);
  rows.push(row);
  return rows.map((r) => {
    let cells = r.map((x) => nfkc(x).replace(/\s+/g, ' ').trim());
    if (cells.length === 1 && cells[0].includes(' ')) {
      cells = cells[0].split(' ').reduce((acc, t) => {
        if (acc.length && /^\([月火水木金土日]\)$/.test(t)) acc[acc.length - 1] += t; else acc.push(t);
        return acc;
      }, []);
    }
    return cells;
  }).filter((r) => r.some((x) => x !== ''));
}
export const gridText = (rows) => rows.map((r) => r.join('\t')).join('\n');

// 日付のセル: {y?, m?, d} / {wd:true}（曜日だけ）/ null（読めない）
export function parseDateCell(s) {
  const t = nfkc(s).replace(/\s+/g, '').toLowerCase();
  if (!t) return null;
  let r = RE_FULL.exec(t);
  if (r) {
    const y = r[1] ? +r[1] : undefined; const m = +r[2]; const d = +r[3];
    if (m < 1 || m > 12 || d < 1 || d > 31 || (y !== undefined && (y < 1900 || y > 2200))) return null;
    return y === undefined ? { m, d } : { y, m, d };
  }
  r = RE_DAY.exec(t);
  if (r) { const d = +r[1]; return d >= 1 && d <= 31 ? { d } : null; }
  if (RE_WD.test(t)) return { wd: true };
  return null;
}

// 行の中で日付として読めるセルの数
const readable = (cells) => cells.reduce((n, c) => { const p = parseDateCell(c); return n + (p && p.d !== undefined ? 1 : 0); }, 0);
function bestDateRow(rows) {
  let best = null; let bestN = 0;
  rows.forEach((r, i) => { const n = readable(r); if (n > bestN) { best = i; bestN = n; } });
  return { index: best, count: bestN };
}

function nearestYear(m, d, now) {
  const base = dayNum(now.y, now.m, now.d);
  let pick = now.y; let gap = Infinity;
  for (const y of [now.y - 1, now.y, now.y + 1]) {
    if (d > daysInMonth(y, m)) continue;
    const g = Math.abs(dayNum(y, m, d) - base);
    if (g < gap) { gap = g; pick = y; }
  }
  return pick;
}

// 日付の行（セルの並び）を年月日に直す。start={y,m} があれば最初の列の年月をそれにする
export function resolveDates(cells, { now = todayYmd(), start = null } = {}) {
  const parsed = cells.map(parseDateCell);
  let i0 = -1; let i1 = -1;
  parsed.forEach((p, i) => { if (p && p.d !== undefined) { if (i0 < 0) i0 = i; i1 = i; } });
  const days = cells.map(() => null);
  const errors = [];
  if (i0 < 0) return { days, errors, i0, i1 };
  let y = null; let m = null; let prev = 0; let first = true; let shift = 0;
  for (let i = i0; i <= i1; i++) {
    const c = parsed[i];
    if (!c || c.d === undefined) { errors.push({ col: i + 1, text: cells[i], reason: 'unreadable' }); continue; }
    if (c.m !== undefined) {
      if (first) { y = c.y !== undefined ? c.y : nearestYear(c.m, c.d, now); m = c.m; } else {
        if (c.y !== undefined) y = c.y; else if (c.m < m) y += 1;
        m = c.m;
      }
    } else if (first) {
      let ym = { y: now.y, m: now.m };
      if (c.d === 1) { ym = { y: now.y + (now.m === 12 ? 1 : 0), m: now.m === 12 ? 1 : now.m + 1 }; }
      y = ym.y; m = ym.m;
    } else if (c.d < prev) {
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    // 最初の列に年月があるときは、その列を start に合わせて全体を同じ月数だけ動かす（後ろの列の年月まで上書きしない）
    if (first && start) { if (c.m !== undefined) shift = start.y * 12 + start.m - (y * 12 + m); else { y = start.y; m = start.m; } }
    first = false;
    prev = c.d;
    const idx = y * 12 + m - 1 + shift;
    const ey = Math.floor(idx / 12); const em = (idx % 12 + 12) % 12 + 1;
    if (c.d > daysInMonth(ey, em)) { errors.push({ col: i + 1, text: cells[i], reason: 'nodate' }); continue; }
    days[i] = { y: ey, m: em, d: c.d, iso: isoOf(ey, em, c.d), wd: weekdayOf(ey, em, c.d) };
  }
  return { days, errors, i0, i1 };
}

// 末尾の空セルを除く（自分の行は空欄＝休みの列数が名前の列の判定に要るので、貼ったまま残す）
const trimEnd = (cells) => { const c = cells.slice(); while (c.length && c[c.length - 1] === '') c.pop(); return c; };

// 2つの貼り付けから「日付の行」と「自分の行」を決める（日付が読める方が日付の行。逆なら入れ替える）
export function pickInputs(datesText, mineText) {
  const r1 = parseGrid(datesText);
  const r2 = parseGrid(mineText);
  const b1 = bestDateRow(r1);
  const b2 = bestDateRow(r2);
  const swapped = b2.count >= 2 && b2.count > b1.count;
  const dr = swapped ? r2 : r1;
  const mr = swapped ? r1 : r2;
  const bd = swapped ? b2 : b1;
  const dateCells = bd.index === null ? [] : trimEnd(dr[bd.index]);
  const mineIdx = mr.findIndex((r) => r.length);
  const mineCells = mineIdx < 0 ? [] : mr[mineIdx];
  return { swapped, dateRows: dr, dateRowIndex: bd.index, dateCells, mineRows: mr, mineRowIndex: mineIdx, mineCells };
}

// 自分の行を日付の列に合わせる。名前の列が付いて長いときは先頭を、日付の行にだけ見出しの列があるときは先頭をずらす
export function alignOffset(dateCells, mineCells, i0, i1 = -1, isSym = null) {
  const dn = dateCells.length; const sn = mineCells.length;
  if (sn > dn) {
    // 末尾に数字だけの列（合計時間など）があれば、その分は先頭の名前の列に数えない
    let n = sn;
    while (n > dn && /^[\d.:]+$/.test(mineCells[n - 1])) n--;
    return n - dn;
  }
  if (i0 > 0 && i1 >= i0 && sn >= i1 - i0 + 1 && sn <= dn - i0) {
    // 日付の列ぶんより長いときは、先頭が名前の列か末尾が備考の欄かで読みが割れる
    const len = i1 - i0 + 1;
    if (sn > len) {
      if (isSym) {
        // 日付の列に当たる範囲で、記号でも空欄でもないマス（名前・備考）が少ない読みを選ぶ
        const stray = (from) => mineCells.slice(from, from + len).filter((c) => c !== '' && !isSym(c)).length;
        const a = stray(i0); const b = stray(0);
        if (a !== b) return a < b ? 0 : -i0;
      }
      // 決め手が無いときは、末尾が埋まっていれば名前つき（ずらさない）、空欄なら備考の欄
      if (mineCells[sn - 1] !== '') return 0;
    }
    return -i0;
  }
  return 0;
}

// ---- 記号の表 ----
export function normSym(s) { return nfkc(s).replace(/\s+/g, '').toUpperCase(); }
export function parseHm(s) {
  const t = nfkc(s).replace(/\s+/g, '').replace(/^翌/, '');
  const r = /^(\d{1,2})(?::(\d{2})|時(?:(\d{1,2})分?)?)?$/.exec(t);
  if (!r) return null;
  const h = +r[1]; const mm = r[2] !== undefined ? +r[2] : r[3] !== undefined ? +r[3] : 0;
  if (h > 23 || mm > 59) return null;
  return h * 60 + mm;
}
export const hmText = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
export function parseRange(s) {
  const t = nfkc(s).replace(/\s+/g, '');
  const parts = t.split(/[-–—~〜→]/);
  if (parts.length !== 2) return null;
  const a = parseHm(parts[0]); const b = parseHm(parts[1]);
  return a === null || b === null ? null : { start: hmText(a), end: hmText(b) };
}
export function defaultCodes(lang = 'ja') {
  const en = lang === 'en';
  return {
    早: { title: en ? 'Early shift' : '早番', start: '09:00', end: '17:00' },
    遅: { title: en ? 'Late shift' : '遅番', start: '13:00', end: '22:00' },
    夜: { title: en ? 'Night shift' : '夜勤', start: '22:00', end: '07:00' },
    休: null, 公: null, 明: null, 有: null,
  };
}
// codes の値: null/'予定なし'/'off' は予定なし、'9:00-17:00'・{title,start,end} は時刻。表に無い記号は未設定
function normCode(sym, v, lang) {
  if (v === null || v === undefined || v === false) return { off: true };
  if (typeof v === 'string') {
    const t = nfkc(v).trim().toLowerCase();
    if (t === '' || t === 'off' || t === 'none' || t === '予定なし' || t === '休み') return { off: true };
    const rg = parseRange(v);
    if (!rg) throw new ShiftError('BAD_CODE', `記号「${sym}」の時刻が読めません: ${v}（例: 9:00-17:00・22:00-翌7:00・予定なし）`);
    return { title: sym, ...rg };
  }
  if (typeof v === 'object') {
    if (v.off === true) return { off: true };
    const a = parseHm(v.start); const b = parseHm(v.end);
    if (a === null || b === null) throw new ShiftError('BAD_CODE', `記号「${sym}」の開始・終了の時刻が読めません`);
    return { title: String(v.title || v.name || sym), start: hmText(a), end: hmText(b) };
  }
  throw new ShiftError('BAD_CODE', `記号「${sym}」の指定が読めません`);
}
export function buildCodeTable(extra = {}, lang = 'ja') {
  const table = new Map();
  const base = defaultCodes(lang);
  for (const [k, v] of Object.entries(base)) table.set(normSym(k), normCode(k, v, lang));
  for (const [k, v] of Object.entries(extra || {})) { const s = normSym(k); if (s) table.set(s, normCode(s, v, lang)); }
  return table;
}

// ---- 計画: 日付の列ごとの記号・予定 ----
export function planShifts({ dates, mine, codes = {}, now = todayYmd(), start = null, lang = 'ja' }) {
  const pk = pickInputs(dates, mine);
  const table = buildCodeTable(codes, lang);
  const res = resolveDates(pk.dateCells, { now, start });
  const offset = alignOffset(pk.dateCells, pk.mineCells, res.i0, res.i1, (c) => table.has(normSym(c)));
  const cols = [];
  const events = [];
  const unset = [];
  pk.dateCells.forEach((text, i) => {
    const date = res.days[i];
    const raw = pk.mineCells[i + offset] ?? '';
    const sym = normSym(raw);
    const inRun = res.i0 >= 0 && i >= res.i0 && i <= res.i1;
    let state = 'off';
    let code = null;
    if (!date) state = inRun ? 'bad' : 'label';
    else if (sym === '') state = 'off';
    else if (!table.has(sym)) { state = 'unset'; if (!unset.includes(sym)) unset.push(sym); } else {
      code = table.get(sym);
      state = code.off ? 'off' : 'event';
    }
    cols.push({ col: i + 1, text, date, raw, sym, state });
    if (date && state === 'event') {
      const sm = parseHm(code.start); const em = parseHm(code.end);
      const next = em <= sm;
      const e = next ? fromDayNum(dayNum(date.y, date.m, date.d) + 1) : { y: date.y, m: date.m, d: date.d };
      events.push({ sym, title: code.title, y: date.y, m: date.m, d: date.d, wd: date.wd, start: code.start, end: code.end, endY: e.y, endM: e.m, endD: e.d, next });
    }
  });
  const dated = cols.filter((c) => c.date).map((c) => c.date);
  const period = dated.length ? { start: dated[0], end: dated[dated.length - 1], days: dated.length } : null;
  if (period) period.span = dayNum(period.end.y, period.end.m, period.end.d) - dayNum(period.start.y, period.start.m, period.start.d) + 1;
  return { swapped: pk.swapped, pick: pk, offset, cols, errors: res.errors, unset, events, period, table };
}

// ---- 出力 ----
const wdName = (n, lang) => (lang === 'en' ? WDE[n] : WDJ[n]);
export function dateLabel({ y, m, d }, lang = 'ja', withYear = false) {
  const w = wdName(weekdayOf(y, m, d), lang);
  const md = `${withYear ? `${y}/` : ''}${m}/${d}`;
  return lang === 'en' ? `${w} ${md}` : `${md}(${w})`;
}
export function periodText(period, lang = 'ja') {
  if (!period) return '';
  return lang === 'en'
    ? `${dateLabel(period.start, 'en', true)} – ${dateLabel(period.end, 'en', true)}`
    : `${dateLabel(period.start, 'ja', true)}〜${dateLabel(period.end, 'ja', true)}`;
}
const hmShort = (t) => { const [h, m] = t.split(':'); return `${+h}:${m}`; };
export function timeText(ev, lang = 'ja') {
  const tail = ev.next ? (lang === 'en' ? `${hmShort(ev.end)} (+1)` : `翌${hmShort(ev.end)}`) : hmShort(ev.end);
  return `${hmShort(ev.start)}-${tail}`;
}
export function listText(events, lang = 'ja') {
  return events.map((e) => `${dateLabel(e, lang)} ${e.title} ${timeText(e, lang)}`).join('\n');
}

const icsEsc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) {
  const out = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const b = ch.codePointAt(0) < 0x80 ? 1 : ch.codePointAt(0) < 0x800 ? 2 : ch.codePointAt(0) < 0x10000 ? 3 : 4;
    if (bytes + b > limit) { out.push(cur); cur = ' '; bytes = 1; limit = 75; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out;
}
const stampOf = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
const dtOf = (y, m, d, hm) => `${y}${pad(m)}${pad(d)}T${hm.replace(':', '')}00`;
// 日付ごとに決まった UID を付ける（1日1件。記号や時刻が変わった表を取り込み直しても、同じ日の予定は置き換わる。
// 予定なしに変えた日の古い予定は消えないので、カレンダー側で消す）
export function toIcs(events, { stamp = new Date() } = {}) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//First CH//Shift Calendar ICS//JA', 'CALSCALE:GREGORIAN',
    'BEGIN:VTIMEZONE', 'TZID:Asia/Tokyo', 'BEGIN:STANDARD', 'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'TZNAME:JST', 'DTSTART:19700101T000000', 'END:STANDARD', 'END:VTIMEZONE',
  ];
  const ds = stampOf(stamp);
  for (const e of events) {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:shift-${e.y}${pad(e.m)}${pad(e.d)}@tools.first-ch.com`);
    lines.push(`DTSTAMP:${ds}`);
    lines.push(`DTSTART;TZID=Asia/Tokyo:${dtOf(e.y, e.m, e.d, e.start)}`);
    lines.push(`DTEND;TZID=Asia/Tokyo:${dtOf(e.endY, e.endM, e.endD, e.end)}`);
    lines.push(`SUMMARY:${icsEsc(e.title)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.flatMap(fold).join('\r\n')}\r\n`;
}

export function icsFileName(period) {
  if (!period) return 'shift.ics';
  const f = (p) => isoOf(p.y, p.m, p.d);
  return `shift-${f(period.start)}_${f(period.end)}.ics`;
}

// 年月の指定（'2027-01'・'2027/1'・'2027年1月'）
export function parseYm(s) {
  const r = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*月?$/.exec(nfkc(s).trim());
  if (!r) return null;
  const y = +r[1]; const m = +r[2];
  return m >= 1 && m <= 12 ? { y, m } : null;
}

export function lineMessage(lang = 'ja', url = 'https://tools.first-ch.com/shift-calendar-ics/') {
  return lang === 'en'
    ? `Found a free page that puts your row of the shift sheet into your phone's calendar: paste the date row and your row, and night shifts run through to the next morning. ${url}`
    : `勤務表の自分の行を、日付の行と2回貼るだけでカレンダーに入れられるページがありました（無料・夜勤の日またぎもそのまま）。${url}`;
}

// 一度に: 2つの貼り付けと記号の表から .ics まで。未設定の記号・読めない日付があれば止める
export function shiftToIcs({ dates, mine, codes = {}, start = null, now = todayYmd(), stamp = new Date(), lang = 'ja' }) {
  const p = planShifts({ dates, mine, codes, now, start, lang });
  if (!p.period) throw new ShiftError('NO_DATES', '日付の行が読めません。「29」「12/29」「12月29日」のような日付が横に並んだ行を渡してください');
  if (p.errors.length) throw new ShiftError('BAD_DATE', `${p.errors.map((e) => `${e.col}列目「${e.text}」`).join('・')}が日付として読めません`, p.errors);
  if (!p.pick.mineCells.length) throw new ShiftError('NO_MINE', '自分の行が空です');
  if (p.unset.length) throw new ShiftError('UNSET_CODE', `記号 ${p.unset.map((s) => `「${s}」`).join('')} の時刻が決まっていません。codes で時刻（例 "9:00-17:00"）か予定なし（null）を渡してください`, p.unset);
  return { ...p, ics: toIcs(p.events, { stamp }), list: listText(p.events, lang), periodText: periodText(p.period, lang) };
}
// ==================== ここまでコア ====================

// ==================== ツールの入口 ====================
export function shiftToIcsTool(opts = {}) {
  const { dates_row: dates, my_row: mine, codes, start_month: sm } = opts;
  if (typeof dates !== 'string' || !dates.trim()) throw new ShiftError('NO_DATES', 'dates_row（勤務表の日付の行の文字列）を渡してください');
  if (typeof mine !== 'string') throw new ShiftError('NO_MINE', 'my_row（自分の行の文字列）を渡してください');
  let start = null;
  if (sm !== undefined && sm !== null && sm !== '') {
    start = parseYm(sm);
    if (!start) throw new ShiftError('BAD_START_MONTH', 'start_month は "2027-01" のように年と月で渡してください');
  }
  const r = shiftToIcs({ dates, mine, codes: codes || {}, start });
  return {
    ics: r.ics,
    period: { start: r.period.start.iso, end: r.period.end.iso, days: r.period.days, text: r.periodText },
    event_count: r.events.length,
    events: r.events.map((e) => ({ date: `${e.y}-${String(e.m).padStart(2, '0')}-${String(e.d).padStart(2, '0')}`, title: e.title, start: e.start, end: e.end, ends_next_day: e.next })),
    list: r.list,
    swapped_inputs: r.swapped,
  };
}
