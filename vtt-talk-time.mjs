/* 会議の字幕（.vtt）から、話した人ごとの時間・重なり・字幕なし・文字数の割合（vtt_talk_time）
 * 計算のコアは FirstCHTools の site/hatsugen-jikan/core.js と同一
 * （2箇所ルール: site側が正本・片方を直したらもう片方も同じ内容で反映する）。
 * 両ファイルの「ここからコア」〜「ここまでコア」はバイト一致する（どちらも ES module）:
 *   diff <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' site/hatsugen-jikan/core.js) <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' vtt-talk-time.mjs)
 *
 * Teams の <v 名前>発言</v> と Zoom の「名前: 発言」の WebVTT を読み、話した人ごとの秒・会議に占める割合・
 * 話した人どうしの時間の割合・文字数の割合を返す。完全ローカル処理・ネットワーク送信なし。 */

// ==================== ここからコア ====================
export class VttError extends Error {
  constructor(code, message) { super(message); this.name = 'VttError'; this.code = code; }
}

// 同じ人の続けた発言を1つにまとめるときの、間の長さの上限（秒）。これより空いたら別の発言にする
export const MERGE_GAP = 2;
export const MAX_CUES = 200000;
const HEAD_CHARS = 40;

const RE_STAMP = '(?:\\d+:)?\\d{1,2}:\\d{2}(?:[.,]\\d{1,3})?';
const RE_TIME = new RegExp(`(${RE_STAMP})\\s*-->\\s*(${RE_STAMP})`);
const RE_V = /<v(?:\.[^\s>]*)*[ \t]+([^>]*)>/gi;
const RE_COLON = /^([^:<>]{1,40}):[ \t　]+([\s\S]*)$/;
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' };

const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  }
  return Object.prototype.hasOwnProperty.call(ENT, e.toLowerCase()) ? ENT[e.toLowerCase()] : m;
});
const plain = (s) => decode(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
const nameOf = (s) => decode(s).normalize('NFKC').replace(/\s+/g, ' ').trim();
const countChars = (s) => Array.from(s.replace(/\s/g, '')).length;

function stampSeconds(s) {
  const p = s.replace(',', '.').split(':').map(Number);
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
}

// 字幕（WebVTT。Teams の <v 名前>…</v> と、Zoom の「名前: 発言」を読む）→ 発言の並び
export function parseVtt(text) {
  const lines = String(text ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const cues = [];
  for (let i = 0; i < lines.length; i++) {
    const m = RE_TIME.exec(lines[i]);
    if (!m) continue;
    const body = [];
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== '' && !RE_TIME.test(lines[j])) { body.push(lines[j]); j++; }
    cues.push({ start: stampSeconds(m[1]), end: stampSeconds(m[2]), body });
    if (cues.length > MAX_CUES) throw new VttError('TOO_MANY', `字幕の区切りが ${MAX_CUES} 件を超えています。`);
    i = j - 1;
  }
  if (!cues.length) throw new VttError('NO_CUES', '字幕の時刻の行（00:00:05.000 --> 00:00:08.000 の形）が見つかりません。');
  const joined = cues.map((c) => c.body.join('\n'));
  const teams = joined.some((b) => /<v[\s.]/i.test(b));
  const entries = [];
  let unlabeled = 0;
  if (teams) {
    cues.forEach((c, k) => {
      const parts = [];
      let last = null;
      for (const v of joined[k].matchAll(RE_V)) {
        if (last) last.text = joined[k].slice(last.from, v.index);
        last = { speaker: nameOf(v[1]), from: v.index + v[0].length, text: '' };
        parts.push(last);
      }
      if (last) last.text = joined[k].slice(last.from);
      const segs = parts.map((p) => ({ speaker: p.speaker, text: plain(p.text) })).filter((p) => p.speaker);
      if (!segs.length) { unlabeled++; return; }
      // 1つの区切りに2人以上の発言があるときは、文字数に比例して時間を分ける
      const total = segs.reduce((a, p) => a + Math.max(1, countChars(p.text)), 0);
      let t = c.start;
      const dur = Math.max(0, c.end - c.start);
      segs.forEach((p, n) => {
        const share = n === segs.length - 1 ? c.start + dur - t : dur * (Math.max(1, countChars(p.text)) / total);
        entries.push({ speaker: p.speaker, start: t, end: t + share, text: p.text });
        t += share;
      });
    });
  } else {
    const hit = cues.map((c) => RE_COLON.exec(c.body.join(' ')));
    if (hit.filter(Boolean).length * 2 < cues.length) {
      throw new VttError('NO_SPEAKERS', '話した人の名前が見つかりません。Teams（<v 名前>）か Zoom（名前: 発言）の字幕を選んでください。');
    }
    cues.forEach((c, k) => {
      const h = hit[k];
      if (!h) { unlabeled++; return; }
      entries.push({ speaker: nameOf(h[1]), start: c.start, end: c.end, text: plain(h[2]) });
    });
  }
  if (!entries.length) throw new VttError('NO_SPEAKERS', '話した人の名前が見つかりません。Teams（<v 名前>）か Zoom（名前: 発言）の字幕を選んでください。');
  for (const e of entries) { if (!(e.end >= e.start)) e.end = e.start; e.chars = countChars(e.text); }
  return { format: teams ? 'teams' : 'zoom', cueCount: cues.length, unlabeled, entries };
}

// 同じ人の続けた発言（間が gap 秒以内）を1つにまとめる
export function mergeTurns(entries, gap = MERGE_GAP) {
  const sorted = entries.map((e, i) => ({ e, i })).sort((x, y) => x.e.start - y.e.start || x.e.end - y.e.end || x.i - y.i).map((x) => x.e);
  const turns = [];
  for (const e of sorted) {
    const t = turns[turns.length - 1];
    if (t && t.speaker === e.speaker && e.start - t.end <= gap) {
      t.end = Math.max(t.end, e.end);
      t.chars += e.chars;
      t.n++;
    } else {
      turns.push({ speaker: e.speaker, start: e.start, end: e.end, head: Array.from(e.text).slice(0, HEAD_CHARS).join(''), chars: e.chars, n: 1 });
    }
  }
  return turns;
}

// 字幕の文字列 → 話した人ごとの時間・文字数と、帯に塗る区間
export function analyze(text, opts = {}) {
  const parsed = parseVtt(text);
  const turns = mergeTurns(parsed.entries, opts.gap ?? MERGE_GAP);
  const names = [];
  const idx = new Map();
  for (const t of turns) { if (!idx.has(t.speaker)) { idx.set(t.speaker, names.length); names.push(t.speaker); } }
  const meeting = parsed.entries.reduce((a, e) => Math.max(a, e.end), 0);
  if (!(meeting > 0)) throw new VttError('EMPTY', '字幕の時刻がすべて 0 のため、時間を数えられません。');
  const n = names.length;
  const ev = [];
  for (const t of turns) { if (t.end > t.start) ev.push([t.start, 1, idx.get(t.speaker)], [t.end, -1, idx.get(t.speaker)]); }
  ev.sort((a, b) => a[0] - b[0]);
  const act = new Array(n).fill(0);
  const on = new Set();
  const secs = new Array(n).fill(0);
  const solo = new Array(n).fill(0);
  const rawPieces = [];
  let overlap = 0;
  let none = 0;
  let prev = 0;
  let i = 0;
  const put = (a, b) => {
    const d = b - a;
    if (on.size === 0) { none += d; return; }
    for (const k of on) secs[k] += d;
    const key = on.size === 1 ? [...on][0] : -1;
    if (key === -1) overlap += d; else solo[key] += d;
    const p = rawPieces[rawPieces.length - 1];
    if (p && p.k === key && p.b === a) p.b = b; else rawPieces.push({ a, b, k: key });
  };
  while (i < ev.length) {
    const t = ev[i][0];
    if (t > prev) { put(prev, t); prev = t; }
    while (i < ev.length && ev[i][0] === t) {
      const [, d, k] = ev[i++];
      act[k] += d;
      if (d > 0 && act[k] === 1) on.add(k);
      if (d < 0 && act[k] === 0) on.delete(k);
    }
  }
  if (meeting > prev) put(prev, meeting);
  const chars = new Array(n).fill(0);
  const count = new Array(n).fill(0);
  for (const t of turns) { chars[idx.get(t.speaker)] += t.chars; count[idx.get(t.speaker)]++; }
  const sumSecs = secs.reduce((a, b) => a + b, 0);
  const sumChars = chars.reduce((a, b) => a + b, 0);
  const order = names.map((_, k) => k).sort((a, b) => secs[b] - secs[a] || a - b);
  const rank = new Array(n);
  order.forEach((k, r) => { rank[k] = r; });
  const speakers = order.map((k) => ({
    name: names[k],
    seconds: secs[k],
    soloSeconds: solo[k],
    chars: chars[k],
    turns: count[k],
    meetingShare: solo[k] / meeting,
    talkShare: sumSecs > 0 ? secs[k] / sumSecs : 0,
    charsShare: sumChars > 0 ? chars[k] / sumChars : 0,
  }));
  return {
    format: parsed.format,
    cueCount: parsed.cueCount,
    unlabeled: parsed.unlabeled,
    meetingSeconds: meeting,
    overlapSeconds: overlap,
    silenceSeconds: none,
    speakers,
    turns: turns.map((t) => ({ a: t.start, b: t.end, k: rank[idx.get(t.speaker)], head: t.head, chars: t.chars })),
    pieces: rawPieces.map((p) => ({ a: p.a, b: p.b, k: p.k === -1 ? -1 : rank[p.k] })),
  };
}

// 割合（合計が1に近い数の並び）→ 合計がちょうど100になる整数の%（切り捨てて、端数の大きい順に1ずつ足す）
export function roundShares(values) {
  const total = values.reduce((a, b) => a + Math.max(0, b), 0);
  if (!(total > 0)) return values.map(() => 0);
  const raw = values.map((v) => (Math.max(0, v) / total) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  raw.map((r, k) => [r - Math.floor(r), k]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).forEach(([, k]) => { if (left > 0) { out[k]++; left--; } });
  return out;
}

export const minText = (sec) => (sec / 60).toFixed(1);
export const pctText = (x) => `${(x * 100).toFixed(1)}%`;

// 表計算に貼る表（タブ区切り）。名前の先頭が = + - @ のときは、式と読まれないよう ' を付ける
export function tableRows(res, lang = 'ja', mark = '') {
  const en = lang === 'en';
  const safe = (s) => { const t = String(s).replace(/[\t\r\n]+/g, ' '); return /^[=+\-@]/.test(t) ? `'${t}` : t; };
  const head = en
    ? ['Name', 'Minutes', 'Share of meeting', 'Share of talk time (among speakers)', 'Share of characters (among speakers)']
    : ['名前', '分', '会議に占める割合', '時間の割合（話した人どうし）', '文字数の割合（話した人どうし）'];
  const rows = [head];
  for (const s of res.speakers) rows.push([safe(s.name + mark), minText(s.seconds), pctText(s.meetingShare), pctText(s.talkShare), pctText(s.charsShare)]);
  rows.push([en ? 'Overlap' : '重なり', minText(res.overlapSeconds), pctText(res.overlapSeconds / res.meetingSeconds), '', '']);
  rows.push([en ? 'No captions' : '字幕なし', minText(res.silenceSeconds), pctText(res.silenceSeconds / res.meetingSeconds), '', '']);
  return rows;
}
export const tableTsv = (res, lang = 'ja', mark = '') => tableRows(res, lang, mark).map((r) => r.join('\t')).join('\n');

// MCP が返す形（割合は 0〜1・小数4桁まで。seconds は重なりの間も含めた、その人が話していた秒）
export function talkTimeResult(vtt, opts = {}) {
  const r = analyze(vtt, opts);
  const q = (x, d) => Math.round(x * d) / d;
  return {
    format: r.format,
    meeting_seconds: q(r.meetingSeconds, 10),
    overlap_seconds: q(r.overlapSeconds, 10),
    no_caption_seconds: q(r.silenceSeconds, 10),
    unlabeled_cues: r.unlabeled,
    speakers: r.speakers.map((s) => ({
      speaker: s.name,
      seconds: q(s.seconds, 10),
      meeting_share: q(s.meetingShare, 10000),
      talk_share: q(s.talkShare, 10000),
      chars_share: q(s.charsShare, 10000),
    })),
  };
}
// ==================== ここまでコア ====================

// ==================== ツールの入口 ====================
export function vttTalkTimeTool(opts = {}) {
  const { vtt } = opts;
  if (typeof vtt !== 'string' || !vtt.trim()) throw new VttError('NO_VTT', 'vtt（字幕の文字列）を渡してください');
  return talkTimeResult(vtt);
}
