/* ドット絵の店先（dot_shopfront）
 * 絵を組むコアは FirstCHTools の site/dot-misesaki/core.js と同一
 * （2箇所ルール: site側が正本・片方を直したらもう片方も同じ内容で反映する）。
 * 両ファイルの「ここからコア」〜「ここまでコア」はバイト一致する（どちらも ES module）:
 *   diff <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' site/dot-misesaki/core.js) <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' dot-shopfront.mjs)
 *
 * 屋号・のれんの色と柄・建物の型・時間帯・大きさから、昭和の商店街風のドット絵の店先を SVG の文字列で返す。
 * Node には canvas が無いので、看板の文字はドットではなく SVG の <text> で入る（サイトはドット）。
 * 完全ローカル処理・ネットワーク送信なし。 */

// ==================== ここからコア ====================
export const SIZES = { square: { w: 72, h: 72, scale: 15 }, wide: { w: 120, h: 63, scale: 10 } }; // 1080×1080・1200×630
export const TYPES = ['nikai', 'kado', 'yatai']; // 木造2階・角店・屋台
export const TIMES = ['hiru', 'yu', 'yoru']; // 昼・夕・夜
export const NOREN = { kon: '#23365e', enji: '#8c2a2f', karashi: '#c9a227', midori: '#2f5d46', shiro: '#ece8de' };
export const GARA = ['muji', 'shima', 'maru', 'koshi']; // 無地・縞・丸紋・格子
export const MAX_NAME = 12;
export const SIGN_TEXT_H = 13; // 看板の文字の高さ（ドット）
export const SIGN_INNER_W = { nikai: 44, kado: 38, yatai: 34 }; // 看板の内側の幅（下の signboard に渡す幅 − 2）
export const DEFAULTS = { name: '〇〇堂', sign: '', noren: 'kon', gara: 'muji', type: 'nikai', time: 'yu', size: 'square' };

const ALIAS = {
  type: { 木造2階: 'nikai', 木造二階: 'nikai', '2階': 'nikai', 角店: 'kado', 屋台: 'yatai' },
  time: { 昼: 'hiru', day: 'hiru', 夕: 'yu', 夕方: 'yu', 夕暮れ: 'yu', dusk: 'yu', evening: 'yu', 夜: 'yoru', night: 'yoru' },
  noren: { 紺: 'kon', navy: 'kon', えんじ: 'enji', 赤: 'enji', red: 'enji', からし: 'karashi', 黄: 'karashi', mustard: 'karashi', 深緑: 'midori', 緑: 'midori', green: 'midori', 白: 'shiro', white: 'shiro' },
  gara: { 無地: 'muji', plain: 'muji', 縞: 'shima', stripes: 'shima', 丸紋: 'maru', crest: 'maru', 格子: 'koshi', lattice: 'koshi' },
  size: { 正方形: 'square', 横長: 'wide' },
};
const pick = (kind, v, list, def) => {
  const s = String(v == null ? '' : v).trim();
  if (list.includes(s)) return s;
  const a = ALIAS[kind][s] || ALIAS[kind][s.toLowerCase()];
  return a || def;
};
const cut = (s, n) => Array.from(String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').trim()).slice(0, n).join('');

// 入力をそろえる（知らない値は既定に戻す。屋号と看板は12字まで）
export function normalize(o = {}) {
  const name = cut(o.name == null ? DEFAULTS.name : o.name, MAX_NAME);
  const sign = cut(o.sign, MAX_NAME);
  return {
    name,
    sign: sign || name,
    noren: pick('noren', o.noren, Object.keys(NOREN), DEFAULTS.noren),
    gara: pick('gara', o.gara, GARA, DEFAULTS.gara),
    type: pick('type', o.type, TYPES, DEFAULTS.type),
    time: pick('time', o.time, TIMES, DEFAULTS.time),
    size: pick('size', o.size, Object.keys(SIZES), DEFAULTS.size),
    empty: !!o.empty,
  };
}

const hex2 = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => '#' + hex2(a).map((v, i) => Math.round(v + (hex2(b)[i] - v) * t).toString(16).padStart(2, '0')).join('');

// 昼の色。夕・夜は下の tint で暗く・色を寄せる（光るものは LIT で時間帯ごとに持つ）
const BASE = {
  wall: '#8a5a3b', wall2: '#6e4630', beam: '#3f2a1f', roof: '#4b5563', roof2: '#6b7684', plaster: '#ece4d2',
  sign: '#2b2118', signframe: '#a87a36', step: '#9b948a', ground: '#b8b0a2', ground2: '#a0978a', curb: '#7d766c',
  far: '#b9c3cc', pole: '#5d5d5d', wire: '#3a3a3a', lampbody: '#cfcfcf', pot: '#9a5b3c', leaf: '#4f7a3a',
  mortar: '#cfc4b1', cornice: '#6f9a88', cornice2: '#4f7a6a', side: '#a99f8f', sideLine: '#8f8676', steel: '#3d4650',
  goods1: '#d9a441', goods2: '#b5533c', goods3: '#5b7fa6', wheel: '#3a2a20', hub: '#8a6a4a', weed: '#6f8f4a',
};
const LIT = {
  inner: ['#5a4636', '#f0b866', '#f6c86a'], glass: ['#a8c8d8', '#f3c27a', '#f7d77a'], farwin: ['#9fb0bd', '#f2c46d', '#e8bf5a'],
  lamp: ['#eeeeee', '#ffe7a0', '#fff0b0'], lantern: ['#c8402f', '#ee6a3c', '#ff8040'], lantern2: ['#7e261c', '#9a3324', '#b5401f'],
  signtxt: ['#f3e3b8', '#f6dfa8', '#f8e2a0'], groundLit: ['#b8b0a2', '#c29a7a', '#6b5a48'],
  moon: ['#ffffff', '#ffffff', '#f6efc8'], sun: ['#fff6d8', '#f7b25c', '#f7b25c'], star: ['#ffffff', '#ffffff', '#f5f0c8'],
};
const SKY = {
  hiru: ['#8fc8e8', '#a9d6ee', '#c6e4f2'],
  yu: ['#3b3a6b', '#c8607a', '#f2a65a'],
  yoru: ['#0f1631', '#18234a', '#24315e'],
};
const TINT = { hiru: null, yu: ['#6b3a5c', 0.3], yoru: ['#0d1430', 0.58] };

function norenColors(id) {
  const n = NOREN[id];
  const np = id === 'shiro' ? NOREN.kon : id === 'karashi' ? '#4a3410' : '#efe9da';
  return { n, np, nh: mix(n, '#000000', 0.25) };
}

// 色の名前 → 時間帯の色
function resolve(key, o) {
  const ti = TIMES.indexOf(o.time);
  if (key.startsWith('sky')) return SKY[o.time][+key.slice(3)];
  if (LIT[key]) return LIT[key][ti];
  const nc = norenColors(o.noren);
  const base = nc[key] || BASE[key];
  const t = TINT[o.time];
  if (!t) return base;
  // のれんは中の灯りを受けるので、暗くするのを半分にする
  return mix(base, t[0], key in nc ? t[1] / 2 : t[1]);
}

function grid(w, h) {
  const a = new Array(w * h).fill(null);
  const set = (x, y, k) => { if (x >= 0 && y >= 0 && x < w && y < h) a[y * w + x] = k; };
  const get = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? a[y * w + x] : null);
  const rect = (x, y, rw, rh, k) => { for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) set(x + i, y + j, k); };
  return { w, h, a, set, get, rect };
}

// 決まった並びの乱数（同じ入力なら同じ絵）
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function sky(g, o, gy) {
  const b1 = Math.floor(gy * 0.38);
  const b2 = Math.floor(gy * 0.7);
  for (let y = 0; y < gy; y++) {
    for (let x = 0; x < g.w; x++) {
      let k = y < b1 ? 0 : y < b2 ? 1 : 2;
      // 帯の境目は市松にしてドット絵らしく混ぜる
      if ((y === b1 || y === b2) && (x + y) % 2 === 0) k -= 1;
      g.set(x, y, 'sky' + k);
    }
  }
  if (o.time === 'yoru') {
    const r = rng(7);
    for (let i = 0; i < Math.round(g.w * 0.22); i++) g.set(Math.floor(r() * g.w), Math.floor(r() * b2), 'star');
    disc(g, g.w - 12, 7, 3, 'moon');
  }
  if (o.time === 'yu') disc(g, Math.floor(g.w * 0.16), gy - 30, 5, 'sun');
}

function disc(g, cx, cy, r, k) {
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r + r * 0.6) g.set(cx + x, cy + y, k);
}

// 奥の家並み（影だけ）。窓は夕・夜に灯る
function town(g, gy) {
  const ws = [9, 7, 11, 8, 10, 6, 12];
  const hs = [16, 22, 13, 19, 25, 15, 18];
  let x = 0;
  let i = 0;
  while (x < g.w) {
    const w = ws[i % ws.length];
    const h = hs[(i * 3) % hs.length];
    g.rect(x, gy - h, w, h, 'far');
    for (let yy = gy - h + 3; yy < gy - 3; yy += 5) {
      for (let xx = x + 2; xx < x + w - 2; xx += 4) if ((xx * 7 + yy * 3 + i) % 5 < 3) g.rect(xx, yy, 2, 2, 'farwin');
    }
    x += w + 1;
    i++;
  }
}

function pole(g, x, gy) {
  const top = Math.max(1, gy - 46);
  g.rect(x, top, 2, gy - top, 'pole');
  g.rect(x - 2, top + 2, 6, 1, 'pole');
  for (const dy of [2, 5]) {
    const x0 = x + 4;
    const span = g.w - x0;
    for (let i = 0; i < span; i++) {
      const t = i / span;
      g.set(x0 + i, top + dy + Math.round(4 * 4 * t * (1 - t)), 'wire');
    }
  }
}

function lamp(g, x, gy) {
  const top = gy - 30;
  g.rect(x, top, 1, 30, 'lampbody');
  g.rect(x - 3, top, 3, 1, 'lampbody');
  g.rect(x - 5, top + 1, 4, 3, 'lamp');
  g.rect(x - 5, top, 4, 1, 'lampbody');
}

function ground(g, gy) {
  for (let y = gy; y < g.h; y++) {
    for (let x = 0; x < g.w; x++) {
      const row = y - gy;
      let k = 'ground';
      if (row === 0) k = 'curb';
      else if (row % 4 === 0) k = 'ground2';
      else if ((x + (Math.floor(row / 4) % 2) * 4) % 8 === 0) k = 'ground2';
      g.set(x, y, k);
    }
  }
}

// のれん。panels 枚に分け、上の slitTop 行より下に切れ目を入れる（切れ目からは中の灯りが見える）
function noren(g, o, x, y, w, h, panels, slitTop) {
  g.rect(x - 1, y - 1, w + 2, 1, 'beam'); // 竿
  const pw = (w - (panels - 1)) / panels;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const p = Math.floor(i / (pw + 1));
      const inP = i - Math.round(p * (pw + 1));
      const slit = j >= slitTop && inP >= Math.round(pw);
      if (slit) continue;
      let k = j === h - 1 ? 'nh' : 'n';
      if (o.gara === 'shima' && i % 4 === 1 && j < h - 1) k = 'np';
      if (o.gara === 'koshi' && j < h - 1 && (i % 5 === 2 || j % 4 === 2)) k = 'np';
      g.set(x + i, y + j, k);
    }
  }
  if (o.gara === 'maru') {
    const r = Math.max(2, Math.min(3, Math.floor(h / 3)));
    for (let p = 0; p < panels; p++) {
      const cx = x + Math.round(p * (pw + 1) + pw / 2 - 0.5);
      const cy = y + Math.floor(h / 2);
      for (let yy = -r; yy <= r; yy++) for (let xx = -r; xx <= r; xx++) {
        const d = xx * xx + yy * yy;
        if (d <= r * r + 1 && d >= (r - 1) * (r - 1)) g.set(cx + xx, cy + yy, 'np');
      }
    }
  }
}

function signboard(g, x, y, w) {
  const h = SIGN_TEXT_H + 2;
  g.rect(x, y, w, h, 'signframe');
  g.rect(x + 1, y + 1, w - 2, h - 2, 'sign');
  return { x: x + 1, y: y + 1, w: w - 2, h: h - 2 };
}

function lantern(g, x, top) {
  g.rect(x + 1, top - 3, 1, 3, 'beam');
  g.rect(x, top, 3, 1, 'lantern2');
  g.rect(x - 1, top + 1, 5, 5, 'lantern');
  g.rect(x - 1, top + 3, 5, 1, 'lantern2');
  g.rect(x, top + 6, 3, 1, 'lantern2');
}

function plant(g, x, gy) {
  g.rect(x, gy - 3, 4, 3, 'pot');
  g.rect(x, gy - 8, 4, 1, 'leaf');
  g.rect(x - 1, gy - 7, 6, 4, 'leaf');
}

function tiles(g, x0, x1, y, k1, k2, i) {
  for (let x = x0; x <= x1; x++) g.set(x, y, (x + i) % 3 === 0 ? k2 : k1);
}

// 木造2階: 瓦屋根・2階の格子窓・庇の上の看板・1階ののれんとガラス戸
function nikai(g, o, cx, gy) {
  const W = 50;
  const x0 = cx - 25;
  const x1 = x0 + W - 1;
  // 1階
  g.rect(x0, gy - 18, W, 18, 'wall');
  g.rect(x0 + 3, gy - 17, W - 6, 16, 'inner');
  for (let x = x0 + 3; x <= x1 - 3; x += 11) g.rect(x, gy - 17, 1, 16, 'beam');
  g.rect(x0 + 3, gy - 6, W - 6, 1, 'beam');
  g.rect(x0, gy - 18, 2, 18, 'beam');
  g.rect(x1 - 1, gy - 18, 2, 18, 'beam');
  g.rect(x0 - 1, gy - 1, W + 2, 1, 'step');
  noren(g, o, x0 + 4, gy - 17, W - 8, 9, 4, 3);
  // 看板と庇
  const area = signboard(g, x0 + 2, gy - 34, W - 4);
  for (let i = 0; i < 2; i++) tiles(g, x0 - 2, x1 + 2, gy - 19 + i, 'roof', 'roof2', i);
  // 2階
  g.rect(x0 + 1, gy - 46, W - 2, 12, 'plaster');
  g.rect(x0 + 1, gy - 46, W - 2, 1, 'beam');
  g.rect(x0 + 1, gy - 46, 2, 12, 'beam');
  g.rect(x1 - 2, gy - 46, 2, 12, 'beam');
  for (const wx of [x0 + 6, x1 - 19]) {
    g.rect(wx, gy - 43, 14, 7, 'beam');
    g.rect(wx + 1, gy - 42, 12, 5, 'glass');
    for (let i = 1; i < 13; i += 2) g.rect(wx + i, gy - 42, 1, 5, 'beam');
  }
  // 屋根
  for (let i = 0; i < 5; i++) tiles(g, x0 + 3 - i, x1 - 3 + i, gy - 51 + i, 'roof', 'roof2', i);
  g.rect(x0 + 3, gy - 51, W - 6, 1, 'beam');
  lantern(g, x1 + 3, gy - 31);
  plant(g, x0 - 6, gy);
  return { area, door: [x0 + 3, x1 - 3] };
}

// 角店: 角の側面が見える看板建築。上の飾り帯・大きな看板・2階の窓・1階のショーケースと入口ののれん
function kado(g, o, cx, gy) {
  const W = 44;
  const SW = 10;
  const x0 = cx - Math.floor((W + SW) / 2) + SW;
  const x1 = x0 + W - 1;
  // 側面
  g.rect(x0 - SW, gy - 45, SW, 45, 'side');
  for (let y = gy - 43; y < gy; y += 3) g.rect(x0 - SW, y, SW, 1, 'sideLine');
  g.rect(x0 - SW + 3, gy - 38, 4, 9, 'beam');
  g.rect(x0 - SW + 4, gy - 37, 2, 7, 'glass');
  g.rect(x0 - SW + 3, gy - 20, 4, 10, 'beam');
  g.rect(x0 - SW + 4, gy - 19, 2, 8, 'glass');
  // 正面
  g.rect(x0, gy - 48, W, 48, 'mortar');
  g.rect(x0, gy - 48, W, 3, 'cornice');
  for (let x = x0; x < x1; x += 3) g.set(x, gy - 46, 'cornice2');
  const area = signboard(g, x0 + 2, gy - 44, W - 4);
  for (let k = 0; k < 3; k++) {
    const wx = x0 + 3 + k * 14;
    g.rect(wx, gy - 27, 10, 7, 'steel');
    g.rect(wx + 1, gy - 26, 8, 5, 'glass');
    g.rect(wx + 5, gy - 26, 1, 5, 'steel');
  }
  g.rect(x0, gy - 19, W, 1, 'steel');
  for (const sx of [x0 + 2, x1 - 12]) {
    g.rect(sx, gy - 17, 11, 15, 'steel');
    g.rect(sx + 1, gy - 16, 9, 13, 'glass');
    const r = rng(sx);
    for (let yy = gy - 9; yy < gy - 3; yy += 3) for (let xx = sx + 2; xx < sx + 9; xx += 2) g.rect(xx, yy, 1, 2, ['goods1', 'goods2', 'goods3'][Math.floor(r() * 3)]);
    g.rect(sx + 1, gy - 6, 9, 1, 'steel');
  }
  g.rect(x0 + 14, gy - 17, W - 28, 16, 'inner');
  noren(g, o, x0 + 13, gy - 17, W - 26, 9, 2, 3);
  g.rect(x0 - SW, gy - 1, W + SW + 1, 1, 'step');
  plant(g, x1 + 3, gy);
  return { area, door: [x0 + 14, x1 - 14] };
}

// 屋台: 車輪の付いた台・柱・板屋根・屋根の上の看板・短いのれん・提灯・丸椅子
function yatai(g, o, cx, gy) {
  const W = 40;
  const x0 = cx - 20;
  const x1 = x0 + W - 1;
  g.rect(x0, gy - 17, W, 11, 'wall');
  for (let y = gy - 15; y < gy - 6; y += 3) g.rect(x0, y, W, 1, 'wall2');
  g.rect(x0 - 2, gy - 18, W + 4, 1, 'beam');
  for (const wx of [x0 + 7, x1 - 7]) {
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
      const d = x * x + y * y;
      if (d <= 18 && d >= 8) g.set(wx + x, gy - 5 + y, 'wheel');
    }
    g.rect(wx, gy - 5, 1, 1, 'hub');
  }
  g.rect(x0 + 3, gy - 32, W - 6, 14, 'inner');
  g.rect(x0 + 1, gy - 33, 2, 15, 'beam');
  g.rect(x1 - 2, gy - 33, 2, 15, 'beam');
  g.rect(cx - 4, gy - 22, 8, 4, 'pot');
  for (let i = 0; i < 4; i++) tiles(g, x0 - 3, x1 + 3, gy - 37 + i, 'roof', 'roof2', i);
  noren(g, o, x0 + 3, gy - 32, W - 6, 7, 5, 2);
  const area = signboard(g, x0 + 2, gy - 52, W - 4);
  lantern(g, x1 + 4, gy - 33);
  for (const sx of [x0 - 7, x1 + 3]) {
    g.rect(sx, gy - 6, 5, 2, 'wall2');
    g.rect(sx + 2, gy - 4, 1, 4, 'beam');
  }
  return { area, door: [x0 + 3, x1 - 3] };
}

const BUILD = { nikai, kado, yatai };

// 店先の点の並び。signBits = { w, h, bits: '0101…'（w*h 文字）} を渡すと看板の文字をドットで描く
export function buildScene(input = {}, signBits) {
  const o = normalize(input);
  const { w, h } = SIZES[o.size];
  const g = grid(w, h);
  const gy = h - 9;
  const cx = Math.floor(w / 2);
  sky(g, o, gy);
  town(g, gy);
  pole(g, 3, gy);
  ground(g, gy);
  let shop = null;
  if (o.empty) {
    const r = rng(11);
    for (let i = 0; i < 14; i++) {
      const x = cx - 24 + Math.floor(r() * 48);
      g.rect(x, gy - 2, 1, 2, 'weed');
      g.set(x + 1, gy - 1, 'weed');
    }
  } else {
    shop = BUILD[o.type](g, o, cx, gy);
    // 夕・夜は戸口の灯りが道に落ちる
    if (o.time !== 'hiru') for (let y = gy + 1; y < gy + 4; y++) for (let x = shop.door[0]; x <= shop.door[1]; x++) if (g.get(x, y) === 'ground') g.set(x, y, 'groundLit');
  }
  lamp(g, w - 5, gy);
  let text = null;
  if (shop && o.sign) {
    const A = shop.area;
    if (signBits && signBits.w > 0 && signBits.h > 0 && typeof signBits.bits === 'string') {
      const ox = A.x + Math.floor((A.w - signBits.w) / 2);
      const oy = A.y + Math.floor((A.h - signBits.h) / 2);
      for (let j = 0; j < signBits.h; j++) for (let i = 0; i < signBits.w; i++) {
        const x = ox + i;
        const y = oy + j;
        if (signBits.bits[j * signBits.w + i] === '1' && x >= A.x && x < A.x + A.w && y >= A.y && y < A.y + A.h) g.set(x, y, 'signtxt');
      }
    } else {
      text = { ...A, value: o.sign };
    }
  }
  return { o, w, h, scale: SIZES[o.size].scale, keys: g.a, area: shop ? shop.area : null, text, dots: w * h };
}

const escXml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 点の並び → SVG（色ごとに1本の path。横に続く同じ色は1つの長方形）
export function sceneToSvg(sc, opts = {}) {
  const { w, h, o } = sc;
  const scale = opts.scale || sc.scale;
  const paths = new Map();
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      const k = sc.keys[y * w + x];
      let n = 1;
      while (x + n < w && sc.keys[y * w + x + n] === k) n++;
      if (k) {
        const c = resolve(k, o);
        paths.set(c, (paths.get(c) || '') + `M${x} ${y}h${n}v1h-${n}z`);
      }
      x += n;
    }
  }
  const title = o.empty ? '空き地' : (o.sign || o.name) ? `${o.sign || o.name}の店先` : '店先';
  let body = '';
  for (const [c, d] of paths) body += `<path fill="${c}" d="${d}"/>`;
  if (sc.text) {
    const t = sc.text;
    const len = Array.from(t.value).length;
    const fs = Math.min(t.h - 2, (t.w - 2) / Math.max(1, len) / 0.95);
    body += `<text x="${t.x + t.w / 2}" y="${t.y + t.h / 2}" fill="${resolve('signtxt', o)}" font-size="${fs.toFixed(2)}" font-weight="700" font-family="'Hiragino Kaku Gothic ProN','Hiragino Sans','Yu Gothic','Meiryo','Noto Sans CJK JP',sans-serif" text-anchor="middle" dominant-baseline="central">${escXml(t.value)}</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w * scale}" height="${h * scale}" shape-rendering="crispEdges"><title>${escXml(title)}</title>${body}</svg>`;
}

export function shopfrontSvg(input = {}, signBits) {
  return sceneToSvg(buildScene(input, signBits));
}
// ==================== ここまでコア ====================

export class DotShopfrontError extends Error {
  constructor(code, message) { super(message); this.code = code; this.name = 'DotShopfrontError'; }
}

// name: 屋号（12字まで・省くと 〇〇堂）、sign: 看板の文字（省くと屋号）、noren・gara・type・time・size は日本語の名前でも受ける
export function dotShopfrontTool(opts = {}) {
  for (const k of ['name', 'sign']) {
    if (opts[k] != null && typeof opts[k] !== 'string') throw new DotShopfrontError('BAD_INPUT', `${k} は文字列にしてください`);
  }
  const o = normalize(opts);
  const sc = buildScene(o);
  const svg = sceneToSvg(sc);
  return {
    svg,
    width: sc.w * sc.scale,
    height: sc.h * sc.scale,
    grid: { width: sc.w, height: sc.h, dots: sc.dots },
    options: { name: o.name, sign: o.sign, noren: o.noren, gara: o.gara, type: o.type, time: o.time, size: o.size },
    note: '看板の文字は SVG の <text>（閲覧側の書体で描かれる）。PNG にするときは SVG を width×height で描画する。知らない値は既定（noren=kon・gara=muji・type=nikai・time=yu・size=square）に戻す',
  };
}
