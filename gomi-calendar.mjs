/* ゴミの日カレンダーの日付（gomi_dates）
 * 計算のコアは FirstCHTools の site/gomi-calendar/core.js と同一
 * （2箇所ルール: site側が正本・片方を直したらもう片方も同じ内容で反映する）。
 * 両ファイルの「ここからコア」〜「ここまでコア」はバイト一致する（どちらも ES module）:
 *   diff <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' site/gomi-calendar/core.js) <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' gomi-calendar.mjs)
 *
 * 種類ごとの収集の決まり（毎週・第n週・2週ごと）と、年・始まりの月（1月か4月）・市の表で確かめた最後の月・
 * 休みの期間・臨時収集から、12か月の種類ごとの収集日と未確認の印を返す。.ics（RFC 5545・RRULE なし）も作れる。
 * 祝日は内閣府「国民の祝日について」の2026・2027年の表。完全ローカル処理・ネットワーク送信なし。 */

// ==================== ここからコア ====================
// 種類（頭文字1字・枠の形）。色は枠線だけ。白黒コピーでは形で見分ける
export const KINDS = [
  { id: 'b', ja: '燃', jaName: '燃やすごみ', en: 'B', enName: 'Burnable', shape: 'circle' },
  { id: 'r', ja: '資', jaName: '資源', en: 'R', enName: 'Recyclables', shape: 'circle-dashed' },
  { id: 'n', ja: '不', jaName: '燃やさないごみ', en: 'N', enName: 'Non-burnable', shape: 'circle-double' },
  { id: 'p', ja: 'プ', jaName: 'プラスチック', en: 'P', enName: 'Plastics', shape: 'circle-thick' },
  { id: 'c', ja: '缶', jaName: '缶・びん・ペットボトル', en: 'C', enName: 'Cans & bottles', shape: 'square-double' },
  { id: 'k', ja: '紙', jaName: '古紙', en: 'W', enName: 'Wastepaper', shape: 'square' },
  { id: 's', ja: '粗', jaName: '粗大ごみ', en: 'L', enName: 'Large items', shape: 'square-dashed' },
  { id: 'o', ja: '他', jaName: 'その他', en: 'O', enName: 'Other', shape: 'square-thick' },
];
export const KIND_IDS = KINDS.map((k) => k.id);
export const kindOf = (id) => KINDS.find((k) => k.id === id);

// 内閣府「国民の祝日について」の令和8年・令和9年の表（syukujitsu.csv・2026-12-11 に確認）。
// 2028年は内閣府の公表前なので持たない（公表後に足す）。祝日は日付に下線を引くだけで、収集の日は変えない
export const HOLIDAYS = [
  '2026-01-01', '2026-01-12', '2026-02-11', '2026-02-23', '2026-03-20', '2026-04-29', '2026-05-03', '2026-05-04',
  '2026-05-05', '2026-05-06', '2026-07-20', '2026-08-11', '2026-09-21', '2026-09-22', '2026-09-23', '2026-10-12',
  '2026-11-03', '2026-11-23',
  '2027-01-01', '2027-01-11', '2027-02-11', '2027-02-23', '2027-03-21', '2027-03-22', '2027-04-29', '2027-05-03',
  '2027-05-04', '2027-05-05', '2027-07-19', '2027-08-11', '2027-09-20', '2027-09-23', '2027-10-11', '2027-11-03',
  '2027-11-23',
];
export const HOLIDAY_YEARS = [2026, 2027];
export const HOLIDAY_SOURCE = { url: 'https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html', checked: '2026-12-11' };

export const YEAR_MIN = 2020;
export const YEAR_MAX = 2040;
export const MAX_RULES = 12;
export const MAX_RANGES = 30;
export const MAX_EXTRA = 60;
export const MARKS_PER_DAY = 3; // 1日の枠に入る印（右上1つ・下2つ）

export const DEFAULTS = Object.freeze({
  year: 2027,
  startMonth: 1,
  confirmedUntil: '2027-03',
  rules: [
    { kind: 'b', mode: 'weekly', days: [2, 5] },
    { kind: 'r', mode: 'nth', days: [3], nth: [2, 4] },
    { kind: 'n', mode: 'nth', days: [5], nth: [3] },
    { kind: 'k', mode: 'biweekly', days: [5], start: '2027-01-01' },
  ],
  skip: [{ from: '2027-01-01', to: '2027-01-03' }],
  extra: [],
});

export class GomiError extends Error {
  constructor(code, message) { super(message); this.code = code; this.name = 'GomiError'; }
}

const DAY = 86400000;
const pad = (n) => String(n).padStart(2, '0');
// 日付は UTC の日の番号で持つ（時差・夏時間でずれない）
export const dayNum = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / DAY);
export function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const n = dayNum(+m[1], +m[2], +m[3]);
  return isoOf(n) === s ? n : null; // 2/30 などを弾く
}
export function isoOf(n) {
  const t = new Date(n * DAY);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
export const weekdayOf = (n) => (((n + 4) % 7) + 7) % 7; // 1970-01-01 は木曜
const ymOf = (n) => { const t = new Date(n * DAY); return [t.getUTCFullYear(), t.getUTCMonth() + 1]; };
export const reiwa = (y) => y - 2018;

/** 期間（1月始まり＝その年の1〜12月、4月始まり＝その年の4月〜翌年3月）の12か月 */
export function periodOf(year, startMonth) {
  const months = [];
  for (let i = 0; i < 12; i++) {
    const m0 = startMonth - 1 + i;
    months.push({ y: year + Math.floor(m0 / 12), m: (m0 % 12) + 1 });
  }
  const first = dayNum(months[0].y, months[0].m, 1);
  const last = dayNum(months[11].y, months[11].m + 1, 1) - 1;
  return { months, first, last };
}

/** 1つの決まりが当たる日（first〜last の日の番号） */
export function ruleDates(rule, first, last) {
  const days = new Set(rule.days);
  const out = [];
  let anchorWeek = null;
  if (rule.mode === 'biweekly') {
    const a = parseDate(rule.start);
    if (a == null) return out;
    anchorWeek = Math.floor((a + 4) / 7); // 日曜始まりの週の番号
  }
  for (let n = first; n <= last; n++) {
    if (!days.has(weekdayOf(n))) continue;
    if (rule.mode === 'nth') {
      const d = new Date(n * DAY).getUTCDate();
      if (!rule.nth.includes(Math.ceil(d / 7))) continue;
    } else if (rule.mode === 'biweekly') {
      if ((((Math.floor((n + 4) / 7) - anchorWeek) % 2) + 2) % 2 !== 0) continue;
    }
    out.push(n);
  }
  return out;
}

/** 入力をそろえる（誤りは GomiError） */
export function normalize(o = {}) {
  const year = o.year == null ? DEFAULTS.year : o.year;
  if (!Number.isInteger(year) || year < YEAR_MIN || year > YEAR_MAX) throw new GomiError('BAD_YEAR', `year must be an integer from ${YEAR_MIN} to ${YEAR_MAX}`);
  const startMonth = o.startMonth == null ? 1 : o.startMonth;
  if (startMonth !== 1 && startMonth !== 4) throw new GomiError('BAD_START_MONTH', 'startMonth must be 1 (January) or 4 (April, fiscal year)');
  let confirmedUntil = o.confirmedUntil == null ? '' : String(o.confirmedUntil);
  if (confirmedUntil && !/^\d{4}-(0[1-9]|1[0-2])$/.test(confirmedUntil)) throw new GomiError('BAD_CONFIRMED', 'confirmedUntil must be YYYY-MM or empty');
  const rawRules = o.rules == null ? DEFAULTS.rules : o.rules;
  if (!Array.isArray(rawRules) || rawRules.length > MAX_RULES) throw new GomiError('BAD_RULES', `rules must be an array of up to ${MAX_RULES}`);
  const rules = rawRules.map((r, i) => {
    if (!r || typeof r !== 'object') throw new GomiError('BAD_RULE', `rules[${i}] must be an object`);
    if (!KIND_IDS.includes(r.kind)) throw new GomiError('BAD_KIND', `rules[${i}].kind must be one of ${KIND_IDS.join(', ')}`);
    const mode = r.mode || 'weekly';
    if (!['weekly', 'nth', 'biweekly'].includes(mode)) throw new GomiError('BAD_MODE', `rules[${i}].mode must be weekly, nth or biweekly`);
    const days = [...new Set(r.days || [])].sort((a, b) => a - b);
    if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new GomiError('BAD_DAYS', `rules[${i}].days must be integers 0 (Sunday) to 6 (Saturday)`);
    const out = { kind: r.kind, mode, days };
    if (mode === 'nth') {
      const nth = [...new Set(r.nth || [])].sort((a, b) => a - b);
      if (nth.some((w) => !Number.isInteger(w) || w < 1 || w > 5)) throw new GomiError('BAD_NTH', `rules[${i}].nth must be integers 1 to 5`);
      out.nth = nth;
    }
    if (mode === 'biweekly') {
      if (parseDate(r.start) == null) throw new GomiError('BAD_START', `rules[${i}].start must be a date YYYY-MM-DD (the first collection day)`);
      out.start = r.start;
    }
    return out;
  });
  const rawSkip = o.skip == null ? [] : o.skip;
  if (!Array.isArray(rawSkip) || rawSkip.length > MAX_RANGES) throw new GomiError('BAD_SKIP', `skip must be an array of up to ${MAX_RANGES} ranges`);
  const skip = rawSkip.map((s, i) => {
    const from = parseDate(s && s.from);
    const to = parseDate(s && (s.to || s.from));
    if (from == null || to == null) throw new GomiError('BAD_SKIP', `skip[${i}] needs from (and to) as YYYY-MM-DD`);
    return from <= to ? { from: isoOf(from), to: isoOf(to) } : { from: isoOf(to), to: isoOf(from) };
  });
  const rawExtra = o.extra == null ? [] : o.extra;
  if (!Array.isArray(rawExtra) || rawExtra.length > MAX_EXTRA) throw new GomiError('BAD_EXTRA', `extra must be an array of up to ${MAX_EXTRA}`);
  const extra = rawExtra.map((e, i) => {
    if (!e || parseDate(e.date) == null) throw new GomiError('BAD_EXTRA', `extra[${i}].date must be YYYY-MM-DD`);
    if (!KIND_IDS.includes(e.kind)) throw new GomiError('BAD_KIND', `extra[${i}].kind must be one of ${KIND_IDS.join(', ')}`);
    return { date: e.date, kind: e.kind };
  });
  return { year, startMonth, confirmedUntil, rules, skip, extra };
}

/**
 * 1年分の暦。days は日の番号 → { kinds: 種類の id（決まりの順・重複なし）, skip: 休みか, extra: 臨時で足した種類 }
 * 休みの日は決まりの印を消す（臨時で足した印は残す）。confirmedUntil より後の月は unconfirmed
 */
export function buildCalendar(input) {
  const o = normalize(input);
  const { months, first, last } = periodOf(o.year, o.startMonth);
  const skipped = new Set();
  for (const s of o.skip) for (let n = Math.max(parseDate(s.from), first); n <= Math.min(parseDate(s.to), last); n++) skipped.add(n);
  const days = new Map();
  const at = (n) => { if (!days.has(n)) days.set(n, { kinds: [], extra: [], removed: [] }); return days.get(n); };
  for (const r of o.rules) {
    for (const n of ruleDates(r, first, last)) {
      const d = at(n);
      if (skipped.has(n)) { if (!d.removed.includes(r.kind)) d.removed.push(r.kind); continue; }
      if (!d.kinds.includes(r.kind)) d.kinds.push(r.kind);
    }
  }
  for (const e of o.extra) {
    const n = parseDate(e.date);
    if (n < first || n > last) continue;
    const d = at(n);
    if (!d.kinds.includes(e.kind)) { d.kinds.push(e.kind); d.extra.push(e.kind); }
  }
  for (const n of skipped) at(n).skip = true;
  const cu = o.confirmedUntil ? o.confirmedUntil.split('-').map(Number) : null;
  const isUnconfirmed = (y, m) => !cu || y > cu[0] || (y === cu[0] && m > cu[1]);
  const monthInfo = months.map(({ y, m }) => ({ y, m, unconfirmed: isUnconfirmed(y, m) }));
  const hol = new Set(HOLIDAYS);
  const byKind = {};
  const overflow = [];
  let marks = 0;
  let removed = 0;
  for (const n of [...days.keys()].sort((a, b) => a - b)) {
    const d = days.get(n);
    removed += d.removed.length;
    marks += d.kinds.length;
    if (d.kinds.length > MARKS_PER_DAY) overflow.push(isoOf(n));
    const [y, m] = ymOf(n);
    for (const k of d.kinds) (byKind[k] ||= []).push({ date: isoOf(n), unconfirmed: isUnconfirmed(y, m), extra: d.extra.includes(k) });
  }
  const years = [...new Set(months.map((x) => x.y))];
  return {
    input: o,
    first: isoOf(first),
    last: isoOf(last),
    months: monthInfo,
    days,
    byKind,
    overflow,
    counts: { days: [...days.values()].filter((d) => d.kinds.length).length, marks, removed, skipDays: skipped.size },
    isHoliday: (n) => hol.has(isoOf(n)),
    holidaysMissing: years.filter((y) => !HOLIDAY_YEARS.includes(y)),
  };
}

const WD_JA = '日月火水木金土';
const WD_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** 決まりを短い文に（凡例・.ics の説明に使う） */
export function ruleText(r, lang) {
  const en = lang === 'en';
  const wd = r.days.map((d) => (en ? WD_EN[d] : WD_JA[d])).join(en ? '/' : '・');
  if (!r.days.length) return en ? '(no weekday)' : '（曜日なし）';
  if (r.mode === 'nth') {
    const w = r.nth.map((x) => (en ? ['1st', '2nd', '3rd', '4th', '5th'][x - 1] : '第' + x)).join(en ? ' & ' : '・');
    return r.nth.length ? (en ? `${w} ${wd}` : `${w} ${wd}`) : (en ? '(no week)' : '（週なし）');
  }
  if (r.mode === 'biweekly') {
    const [, m, d] = r.start.split('-').map(Number);
    return en ? `Every other ${wd} (from ${m}/${d})` : `2週ごと ${wd}（${m}/${d}起点）`;
  }
  return en ? `Every ${wd}` : `毎週 ${wd}`;
}

/** 見出し（1月始まり＝「2027年」、4月始まり＝「2027年度（令和9年度）2027/4〜2028/3」） */
export function periodTitle(year, startMonth, lang) {
  const en = lang === 'en';
  if (startMonth === 4) {
    return en ? `FY${year} (Apr ${year} – Mar ${year + 1})` : `${year}年度（令和${reiwa(year)}年度）${year}/4〜${year + 1}/3`;
  }
  return en ? `${year}` : `${year}年`;
}

const icsEsc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
// 1行75オクテットで折り返す（RFC 5545 3.1。UTF-8 の文字の途中では切らない）
function fold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '';
  let len = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (len + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; len = 0; }
    cur += ch;
    len += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}

// 32ビットの FNV-1a（UTF-8 のバイト）を16進8桁に
function fnv1a(s) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(s)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/**
 * .ics（RFC 5545）。繰り返し（RRULE）は使わず、収集のある日を1日1件の終日の予定で並べる。
 * 未確認の月の予定は説明に「市の表で未確認」と書く。stamp は DTSTAMP（YYYYMMDDTHHMMSSZ）
 */
export function toIcs(cal, { lang = 'ja', stamp = '20260101T000000Z', name } = {}) {
  const en = lang === 'en';
  const o = cal.input;
  const calName = name || (en ? `Collection days ${periodTitle(o.year, o.startMonth, 'en')}` : `ゴミの日 ${periodTitle(o.year, o.startMonth, 'ja')}`);
  const cu = o.confirmedUntil ? o.confirmedUntil.split('-').map(Number) : null;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//First CH//gomi-calendar//JA', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEsc(calName)}`];
  // 1枚の印は名前と決まりから作る（休み・臨時・確かめた月を直しても変わらない）
  const sheet = fnv1a(`${calName}|${o.startMonth}|${toHash({ ...o, skip: [], extra: [], confirmedUntil: '' })}`);
  const ruleOf = (k) => o.rules.filter((r) => r.kind === k).map((r) => ruleText(r, lang)).join(en ? '; ' : '・');
  let count = 0;
  for (const n of [...cal.days.keys()].sort((a, b) => a - b)) {
    const d = cal.days.get(n);
    if (!d.kinds.length) continue;
    const [y, m] = ymOf(n);
    const unconf = !cu || y > cu[0] || (y === cu[0] && m > cu[1]);
    const names = d.kinds.map((k) => (en ? kindOf(k).enName : kindOf(k).jaName));
    const desc = d.kinds.map((k) => {
      const kk = kindOf(k);
      const why = d.extra.includes(k) ? (en ? 'extra collection' : '臨時収集') : ruleOf(k);
      return `${en ? kk.enName : kk.jaName}: ${why}`;
    });
    if (unconf) desc.push(en ? (cu ? `Not yet checked against the city table (checked up to ${cu[0]}-${String(cu[1]).padStart(2, '0')})` : 'Not yet checked against the city table') : (cu ? `市の表で未確認（${cu[0]}年${cu[1]}月まで確認済み）` : '市の表で未確認'));
    const iso = isoOf(n).replace(/-/g, '');
    // UID は日付＋1枚の印（別の地区・別の1枚を同じカレンダーに入れても、同じ日の予定を上書きしない）
    lines.push('BEGIN:VEVENT', `UID:gomi-${iso}-${sheet}@tools.first-ch.com`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${iso}`, `DTEND;VALUE=DATE:${isoOf(n + 1).replace(/-/g, '')}`,
      `SUMMARY:${icsEsc((en ? 'Collection: ' : 'ゴミ: ') + names.join(en ? ', ' : '・') + (unconf ? (en ? ' (unchecked)' : '（未確認）') : ''))}`,
      `DESCRIPTION:${icsEsc(desc.join('\n'))}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
    count++;
  }
  lines.push('END:VCALENDAR');
  return { text: lines.map(fold).join('\r\n') + '\r\n', events: count };
}

// URL の # に入れる短い形（例: y=2027&s=1&c=2027-03&r=b.w.25,r.n24.3,k.e20270101.5&x=20270101-20270103&a=20270430k）
const compact = (iso) => iso.replace(/-/g, '');
const expand = (s) => (/^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : '');
export function toHash(o) {
  const q = [`y=${o.year}`, `s=${o.startMonth}`, `c=${o.confirmedUntil || ''}`];
  q.push('r=' + o.rules.map((r) => {
    const how = r.mode === 'nth' ? 'n' + r.nth.join('') : r.mode === 'biweekly' ? 'e' + compact(r.start) : 'w';
    return `${r.kind}.${how}.${r.days.join('')}`;
  }).join(','));
  if (o.skip.length) q.push('x=' + o.skip.map((s) => compact(s.from) + (s.to !== s.from ? '-' + compact(s.to) : '')).join(','));
  if (o.extra.length) q.push('a=' + o.extra.map((e) => compact(e.date) + e.kind).join(','));
  return q.join('&');
}
/** toHash の逆。読めない所は既定に戻す（例外を出さない） */
export function fromHash(hash) {
  const q = new Map(String(hash || '').replace(/^#/, '').split('&').filter(Boolean).map((kv) => {
    const i = kv.indexOf('=');
    if (i < 0) return [kv, ''];
    try { return [kv.slice(0, i), decodeURIComponent(kv.slice(i + 1))]; } catch { return null; } // 途中で切れた %E0 など
  }).filter(Boolean));
  if (!q.has('r') && !q.has('y')) return null;
  const o = { year: +q.get('y') || DEFAULTS.year, startMonth: q.get('s') === '4' ? 4 : 1, confirmedUntil: q.get('c') || '' };
  o.rules = (q.get('r') || '').split(',').filter(Boolean).map((t) => {
    const [kind, how = 'w', ds = ''] = t.split('.');
    const days = ds.split('').map(Number).filter((d) => d >= 0 && d <= 6);
    if (how[0] === 'n') return { kind, mode: 'nth', days, nth: how.slice(1).split('').map(Number).filter((w) => w >= 1 && w <= 5) };
    if (how[0] === 'e') return { kind, mode: 'biweekly', days, start: expand(how.slice(1)) };
    return { kind, mode: 'weekly', days };
  }).filter((r) => KIND_IDS.includes(r.kind) && (r.mode !== 'biweekly' || r.start));
  o.skip = (q.get('x') || '').split(',').filter(Boolean).map((t) => {
    const [a, b] = t.split('-');
    return { from: expand(a), to: expand(b || a) };
  }).filter((s) => parseDate(s.from) != null && parseDate(s.to) != null);
  o.extra = (q.get('a') || '').split(',').filter(Boolean).map((t) => ({ date: expand(t.slice(0, 8)), kind: t.slice(8) }))
    .filter((e) => parseDate(e.date) != null && KIND_IDS.includes(e.kind));
  try { return normalize(o); } catch { return null; }
}

/** 「翌年にする」: 年を1つ進め、休み・臨時・確かめた月を空にする（決まりと起点日は残す）。上限の年では何も変えない */
export function nextYear(o) {
  if (o.year >= YEAR_MAX) return o;
  return { ...o, year: o.year + 1, skip: [], extra: [], confirmedUntil: '' };
}
// ==================== ここまでコア ====================

// ---- MCP の入口 ----
const SHARE_BASE = 'https://tools.first-ch.com/';

export function gomiDatesTool(opts = {}) {
  const lang = opts.lang === 'en' ? 'en' : 'ja';
  const cal = buildCalendar({
    year: opts.year,
    startMonth: opts.start_month,
    confirmedUntil: opts.confirmed_until,
    rules: opts.rules,
    skip: opts.skip,
    extra: opts.extra,
  });
  const o = cal.input;
  const byKind = {};
  for (const k of KINDS) {
    const rules = o.rules.filter((r) => r.kind === k.id);
    const dates = cal.byKind[k.id] || [];
    if (!rules.length && !dates.length) continue;
    byKind[k.id] = {
      name: lang === 'en' ? k.enName : k.jaName,
      letter: lang === 'en' ? k.en : k.ja,
      shape: k.shape,
      rules: rules.map((r) => ruleText(r, lang)),
      count: dates.length,
      dates,
    };
  }
  const skipped = [];
  for (const [n, d] of [...cal.days.entries()].sort((a, b) => a[0] - b[0])) {
    if (d.skip && d.removed.length) skipped.push({ date: isoOf(n), removed: d.removed });
  }
  const out = {
    title: periodTitle(o.year, o.startMonth, lang),
    first: cal.first,
    last: cal.last,
    input: o,
    months: cal.months.map((m) => ({ month: `${m.y}-${String(m.m).padStart(2, '0')}`, unconfirmed: m.unconfirmed })),
    byKind,
    removedBySkip: skipped,
    overflow: cal.overflow,
    counts: cal.counts,
    holidays: {
      underlined: HOLIDAYS.filter((d) => d >= cal.first && d <= cal.last),
      missingYears: cal.holidaysMissing,
      source: HOLIDAY_SOURCE.url,
      checked: HOLIDAY_SOURCE.checked,
    },
    url: SHARE_BASE + (lang === 'en' ? 'en/' : '') + 'gomi-calendar/#' + toHash(o),
  };
  if (opts.ics) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const ics = toIcs(cal, { lang, stamp });
    out.ics = ics.text;
    out.icsEvents = ics.events;
  }
  return out;
}
