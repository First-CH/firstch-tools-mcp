// Marp Markdown → スライド レンダリング（MCPツール用・Node実行）
//
// marp-core（純JS・ブラウザ非依存）で Markdown → スライドHTML を生成する。
// HTMLはテーマCSSをインラインした完全自己完結ファイルで、そのままブラウザで閲覧でき、
// 印刷（Ctrl/Cmd+P）すると1スライド=1ページのPDFになる。
//
// PDF出力はローカルにインストール済みの Chrome / Chromium を headless で呼び出して
// HTMLから印刷する（puppeteer/Chromium を同梱しない＝`npx -y` 導入を軽く保つ）。
// Chrome が見つからない場合は HTML のみ返し、PDFは skip して理由を添える。
//
// 和文テーマ firstch を marp-theme.css として同梱し、
// Markdown が theme 指示を持たないときの既定テーマにする。
//
// 通信について（既定＝外へ取りに行かない）:
// - Webフォントは読み込まない（OSにあるフォントで描く。IBM Plex Sans JP が入っていれば使う）
// - 絵文字は画像（CDNの twemoji）に置き換えず、文字のまま出す
// - 組み込みテーマ（gaia/uncover）の CSS にある外部フォントの @import は取り除く
// - PDF を作る Chrome は外部への通信を止めて起動する
// allowRemote: true を渡したときだけ、Markdown が参照する外部の画像・CSS を読み込む。

import { readFile, writeFile, rm } from 'node:fs/promises';
import { resolveGuarded } from './path-guard.mjs';
import { writeOutput, defaultOutputDir, OutputExistsError } from './fs-safe.mjs';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { Marp } from '@marp-team/marp-core';

const execFileP = promisify(execFile);
const THEME_URL = new URL('./marp-theme.css', import.meta.url);

export const BUILTIN_THEMES = ['firstch', 'default', 'gaia', 'uncover'];

let themeCssCache;
async function firstchThemeCss() {
  if (themeCssCache === undefined) themeCssCache = await readFile(THEME_URL, 'utf8');
  return themeCssCache;
}

// Chrome/Chromium を探す（env 優先 → プラットフォーム別の定番パス）。
// 見つからなければ null（PDFはスキップする）。
export function findChrome() {
  const env = process.env.MARP_CHROME_PATH || process.env.CHROME_PATH;
  if (env && existsSync(env)) return env;
  const byPlatform = {
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ],
    linux: [
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium',
    ],
    win32: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ],
  };
  const candidates = byPlatform[process.platform] || [];
  return candidates.find((p) => existsSync(p)) || null;
}

// スライド1枚の寸法（px）を取り出す。size 指示（4:3 等）にも追従する。
// 出力SVGの viewBox が実寸の正本。CSSから読むと、テーマ本体の `section{width:1280px…}` と
// size指示による上書き `section{width:960px;height:720px}` の2つが出るため先勝ちだと誤る。
// （site側 site/marp/app.js の slideSize と同じ処理・site側が正本）
function slideSize(html, css) {
  const vb = html.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  if (vb) return { w: Math.round(Number(vb[1])), h: Math.round(Number(vb[2])) };
  const rules = css.match(/section\s*\{[^}]*?width:\s*(\d+)px;\s*height:\s*(\d+)px/g);
  if (rules && rules.length) {
    const last = rules[rules.length - 1].match(/width:\s*(\d+)px;\s*height:\s*(\d+)px/);
    return { w: Number(last[1]), h: Number(last[2]) };
  }
  return { w: 1280, h: 720 };
}

// <title> へ入れる文字列のエスケープ（</title><script> の注入を防ぐ）
export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// CSS の外部 @import（例: gaia テーマの fonts.bunny.net）を取り除く。取り除いた URL を返す。
export function stripRemoteImports(css) {
  const removed = [];
  const out = css.replace(/@import\s+(?:url\(\s*)?(["']?)((?:https?:)?\/\/[^"')\s;]+)\1\s*\)?[^;]*;/gi, (_m, _q, url) => {
    removed.push(url);
    return '';
  });
  return { css: out, removed };
}

function buildHtmlDoc({ html, css, size, title }) {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
${css}
</style>
<style>
/* ビューア/印刷の枠組み（テーマCSSとは分離） */
html, body { margin: 0; padding: 0; }
body { background: #e8e4db; }
.marpit { padding: 24px 0; }
.marpit > svg[data-marpit-svg] {
  display: block;
  width: min(96vw, ${size.w}px);
  height: auto;
  margin: 0 auto 20px;
  box-shadow: 0 4px 18px rgba(0, 0, 0, .14);
}
@media print {
  html, body { background: #fff; }
  .marpit { padding: 0; }
  .marpit > svg[data-marpit-svg] {
    width: 100%;
    height: 100%;
    margin: 0;
    box-shadow: none;
    break-after: page;
  }
  .marpit > svg[data-marpit-svg]:last-of-type { break-after: auto; }
  @page { size: ${size.w}px ${size.h}px; margin: 0; }
}
</style>
</head>
<body>
${html}
</body>
</html>`;
}

// Chrome の起動引数。サンドボックスは既定で有効のまま。
// root で動かすコンテナなどサンドボックスが使えない環境だけ、利用者が
// MARP_CHROME_NO_SANDBOX=1 を設定して外す（サーバーが勝手に外さない）。
export function chromeArgs({ htmlFile, pdfPath, userDataDir, allowRemote = false, env = process.env }) {
  const args = ['--headless', '--disable-gpu', '--no-pdf-header-footer'];
  if (env.MARP_CHROME_NO_SANDBOX === '1') args.push('--no-sandbox');
  if (!allowRemote) {
    // 外部への通信を止める（名前解決を全部失敗させ、IP直書きも届かないプロキシへ向ける）。
    // file:// で開くローカルの HTML と、その中に埋め込んだデータは影響を受けない。
    args.push('--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=127.0.0.1:9', '--proxy-bypass-list=<-loopback>');
  }
  args.push(
    '--virtual-time-budget=8000', // 画像の読み込みを待つ
    `--user-data-dir=${userDataDir}`,
    `--print-to-pdf=${pdfPath}`,
    pathToFileURL(htmlFile).href,
  );
  return args;
}

async function htmlToPdf(chrome, htmlFile, pdfPath, { allowRemote } = {}) {
  const userDataDir = path.join(os.tmpdir(), `marp-chrome-${process.pid}-${Date.now()}`);
  const args = chromeArgs({ htmlFile, pdfPath, userDataDir, allowRemote });
  try {
    await execFileP(chrome, args, { timeout: 60000, maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    const msg = String((e && (e.stderr || e.message)) || e);
    if (/sandbox/i.test(msg)) {
      throw new Error(
        'Chrome をサンドボックス付きで起動できませんでした（root で動かすコンテナ等）。' +
          'この環境で使う場合は、利用者の判断で環境変数 MARP_CHROME_NO_SANDBOX=1 を設定してください。',
      );
    }
    throw e;
  } finally {
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
  if (!existsSync(pdfPath)) throw new Error('Chrome がPDFを生成しませんでした');
}

/**
 * Marp Markdown をスライドへレンダリングする。
 * @param {string} markdown  Marp Markdown 本文
 * @param {object} opts
 *   - theme    {string}   'firstch'（既定）/ 'default' / 'gaia' / 'uncover'。md内 theme 指示が優先される
 *   - formats  {string[]} ['html'] 既定。'html' / 'pdf' を指定
 *   - outputPath {string} 出力ファイルのベースパス（拡張子は format 側で決まる）。省略時は OS の一時ディレクトリ下の firstch-tools-mcp/
 *   - title    {string}   HTML の <title>（既定 'Marp slides'・エスケープして入れる）
 *   - overwrite {boolean} 既存ファイルを上書きするか（既定 false＝同名があればエラー）
 *   - allowRemote {boolean} Markdown が参照する外部の画像・CSS を読むか（既定 false＝外へ通信しない）
 * @returns {Promise<object>} { theme, slides, size, outputs: {html?, pdf?}, pdf_skipped? }
 */
export async function renderMarp(markdown, opts = {}) {
  if (typeof markdown !== 'string' || markdown.trim() === '') {
    throw new Error('markdown が空です');
  }
  const theme = opts.theme || 'firstch';
  if (!BUILTIN_THEMES.includes(theme)) {
    throw new Error(`未対応のテーマ: ${theme}（対応: ${BUILTIN_THEMES.join(' / ')}）`);
  }
  const formats = Array.isArray(opts.formats) && opts.formats.length ? opts.formats : ['html'];
  for (const f of formats) {
    if (f !== 'html' && f !== 'pdf') throw new Error(`未対応の format: ${f}（html / pdf のみ）`);
  }

  const overwrite = opts.overwrite === true;
  const allowRemote = opts.allowRemote === true;
  const base = opts.outputPath
    ? opts.outputPath.replace(/\.(html?|pdf)$/i, '')
    : path.join(await defaultOutputDir(), `marp-${process.pid}-${Date.now()}`);
  const title = opts.title || 'Marp slides';

  // marp-core は html:false（marp-cli既定と同じ）で生HTML注入を無効化。ディレクティブ用コメントは有効。
  // 絵文字は CDN の画像へ置き換えない（文字のまま）。
  const marp = new Marp({ html: false, emoji: { shortcode: true, unicode: false } });
  marp.themeSet.add(await firstchThemeCss());
  marp.themeSet.default = marp.themeSet.get(theme);
  const rendered = marp.render(markdown);
  const html = rendered.html;
  let css = rendered.css;
  let removedImports = [];
  if (!allowRemote) ({ css, removed: removedImports } = stripRemoteImports(css));

  const slides = (html.match(/<section id=/g) || []).length;
  const size = slideSize(html, css);
  const doc = buildHtmlDoc({ html, css, size, title });

  const outputs = {};
  const wantHtml = formats.includes('html');
  const wantPdf = formats.includes('pdf');

  let htmlForPrint;
  // PDF は Chrome が書くので、上書きの確認を先に済ませる
  // Chrome は writeOutput を通らずに書くので、PDF の出力先もここで検査し、検査した実体のパスへ書かせる
  let pdfTarget;
  if (wantPdf) {
    pdfTarget = await resolveGuarded(`${base}.pdf`, 'write');
    if (!overwrite && existsSync(pdfTarget)) throw new OutputExistsError(`${base}.pdf`);
  }
  // html も先に検査する（html の書き込みが済んでから pdf だけ拒否される、という中途半端な状態を作らない）
  if (wantHtml) await resolveGuarded(`${base}.html`, 'write');
  if (wantHtml) {
    outputs.html = `${base}.html`;
    await writeOutput(outputs.html, doc, { overwrite });
    htmlForPrint = outputs.html;
  }

  const result = { theme, slides, size, outputs };
  if (removedImports.length) result.removed_remote_imports = removedImports;

  if (wantPdf) {
    const chrome = findChrome();
    if (!chrome) {
      result.pdf_skipped =
        'PDF出力にはローカルの Chrome/Chromium が必要ですが見つかりませんでした。' +
        '環境変数 MARP_CHROME_PATH で実行ファイルを指定できます。' +
        'または生成された HTML をブラウザで開き、印刷→PDFで保存してください（1スライド=1ページ）。';
    } else {
      // html を出力しない場合は印刷用の一時HTMLを使う
      let tempHtml;
      if (!htmlForPrint) {
        tempHtml = path.join(os.tmpdir(), `marp-print-${process.pid}-${Date.now()}.html`);
        await writeFile(tempHtml, doc);
        htmlForPrint = tempHtml;
      }
      try {
        outputs.pdf = `${base}.pdf`;
        await htmlToPdf(chrome, htmlForPrint, pdfTarget, { allowRemote });
      } catch (e) {
        delete outputs.pdf;
        result.pdf_skipped = `PDF生成に失敗しました: ${String(e.message || e)}`;
      } finally {
        if (tempHtml) await rm(tempHtml, { force: true }).catch(() => {});
      }
    }
  }

  return result;
}
