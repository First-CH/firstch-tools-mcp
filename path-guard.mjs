// ファイルを読み書きするパスの境界検査（MCPツール共通）
//
// 利用者（＝AIエージェント）が渡す path / paths / outputPath / outputDir などは、
// プロンプトインジェクションで悪意あるパスにすり替えられうる。そこで、ファイルを開く前に
// 必ずこのモジュールを通し、「許可されたフォルダの中」かつ「秘密情報・起動ファイルでない」
// ことを“実体のパス”で確かめる。
//
// 許可フォルダ
//   - 環境変数 FIRSTCH_TOOLS_MCP_ALLOWED_DIRS（OS のパス区切りで複数）を設定したとき（厳格モード）:
//     そこに列挙したフォルダの中だけ。
//   - 未設定のとき（既定・互換のため緩め）: ホームディレクトリ・OS の一時フォルダ・
//     プロセスの現在フォルダの3つの中だけ（現在フォルダが / のときは除く）。
//   - OS の一時フォルダ下の firstch-tools-mcp/（出力先を省略したときの置き場）は常に許可。
//
// 常に拒否（読み書きとも・環境変数でも解除できない）
//   ホーム直下の .ssh .aws .gnupg .kube .docker .config など、.npmrc .netrc .git-credentials、
//   .env で始まる名前、id_rsa* 等の秘密鍵名、*.pem *.key。
//   （例外: 厳格モードで利用者が明示したフォルダが ~/.config の配下のとき、その中の .config 規則は外す）
// 書き込みだけ常に拒否
//   シェルの起動ファイル（.zshrc など）、.git/hooks と .git/config、Library/LaunchAgents など、cron 関連。
//
// 検査は文字列ではなく実体で行う: 相対パス・`..`・シンボリックリンクを解決し、まだ無い出力先は
// 「存在する最も近い親」を realpath して残りを連結する。検査した実体のパスをそのまま開くので、
// 検査と実際に開くパスがずれない（`link/..` のような抜け道を塞ぐ）。

import { realpath, lstat, stat, readFile, readdir } from 'node:fs/promises';
import { createReadStream, constants as fsConstants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ALLOWED_DIRS_ENV = 'FIRSTCH_TOOLS_MCP_ALLOWED_DIRS';

const MODE_JA = { read: '読み取り', write: '書き込み' };

export class PathNotAllowedError extends Error {
  constructor(rule, mode, input, reason, remedy) {
    const head = `パスへの${MODE_JA[mode] || 'アクセス'}を拒否しました（規則: ${rule}）: ${shorten(input)}`;
    super(`${head}\n理由: ${reason}${remedy ? `\n${remedy}` : ''}`);
    this.name = 'PathNotAllowedError';
    this.code = 'EPATH_NOT_ALLOWED';
    this.rule = rule;
  }
}

// 拒否の文面に出すのは入力パスの先頭だけ（長い・制御文字入りの文字列をそのまま返さない）
function shorten(input) {
  const s = String(input).replace(/[\u0000-\u001f\u007f]/g, '?');
  return s.length > 48 ? `${s.slice(0, 48)}…` : s;
}

const REMEDY_OUTSIDE_DEFAULT =
  '許可するには、環境変数 FIRSTCH_TOOLS_MCP_ALLOWED_DIRS に作業フォルダの絶対パスを列挙してサーバーを起動し直してください' +
  '（複数は OS のパス区切り: macOS/Linux は「:」、Windows は「;」）。未設定のときに使えるのは、ホーム・一時フォルダ・現在のフォルダの中だけです。';
const REMEDY_OUTSIDE_STRICT =
  '許可するフォルダを増やすには、環境変数 FIRSTCH_TOOLS_MCP_ALLOWED_DIRS にそのフォルダの絶対パスを追加してサーバーを起動し直してください。';
const REASON_ALWAYS = '秘密情報・認証情報・起動ファイルにあたる場所のため、常に拒否します（この規則は環境変数でも解除できません）。';

// ---------------------------------------------------------------------------
// 規則の表
// ---------------------------------------------------------------------------

// ホーム直下にあるこれらのフォルダの中は、読み書きとも常に拒否
const SECRET_HOME_DIRS = [
  ['.ssh'], ['.aws'], ['.gnupg'], ['.kube'], ['.docker'], ['.config'],
  ['.azure'], ['.oci'], ['.password-store'], ['library', 'keychains'],
];

// 名前（小文字にして比較）が当てはまるファイルは、場所を問わず読み書きとも常に拒否
const SECRET_NAME_EXACT = new Set(['.npmrc', '.netrc', '.git-credentials', '.pypirc', '.pgpass', '.vault-token']);
const SECRET_NAME_PATTERNS = [
  /^\.env/, // .env, .env.local, .envrc …
  /^id_(rsa|dsa|ecdsa|ed25519)/, // 秘密鍵（と .pub）
  /\.pem$/,
  /\.key$/,
  /\.(p12|pfx|ppk)$/,
  /^\.[\w.-]*_history$/, // .bash_history など（コマンド履歴に秘密が残る）
];

// 書き込みだけ常に拒否する名前（場所を問わない）
const STARTUP_FILES = new Set([
  '.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile',
  '.zshrc', '.zprofile', '.zshenv', '.zlogin', '.zlogout',
]);

// 書き込みだけ常に拒否する連続したフォルダ名（場所を問わない）
const WRITE_DENY_SEQUENCES = [
  [['.git', 'hooks'], '.git/hooks（コミット時などに自動実行される）'],
  [['.git', 'config'], '.git/config（外部コマンドを実行させる設定が書ける）'],
  [['library', 'launchagents'], 'Library/LaunchAgents（ログイン時に自動実行される）'],
  [['library', 'launchdaemons'], 'Library/LaunchDaemons（起動時に自動実行される）'],
];

// 書き込みだけ常に拒否する cron 関連の絶対パス（小文字・先頭一致）
const CRON_PREFIXES = [
  '/etc/cron', '/etc/anacrontab', '/etc/periodic', '/private/etc/cron', '/private/etc/periodic',
  '/var/spool/cron', '/var/spool/anacron', '/private/var/spool/cron', '/private/var/spool/anacron',
  '/var/at', '/private/var/at', '/usr/lib/cron', '/private/etc/anacrontab',
];

// ---------------------------------------------------------------------------
// パスの正規化
// ---------------------------------------------------------------------------

const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32';
const fold = (p) => (CASE_INSENSITIVE_FS ? p.toLowerCase() : p);

function isInside(root, p) {
  const rel = path.relative(fold(root), fold(p));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function segmentsUnder(root, p) {
  const rel = path.relative(fold(root), fold(p));
  if (rel === '') return [];
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).map((s) => s.toLowerCase());
}

const isFilesystemRoot = (p) => path.parse(p).root === p;

async function realOrNull(p) {
  try {
    return await realpath(p);
  } catch {
    return null;
  }
}

// 入力パスを実体のパスへ直す。存在しない末尾は「存在する最も近い親」の実体＋残りの連結。
async function canonicalize(input, mode) {
  if (typeof input !== 'string' || input === '') {
    throw new PathNotAllowedError('invalid-path', mode, input ?? '', 'パスが空か、文字列ではありません。');
  }
  if (input.includes('\0')) {
    throw new PathNotAllowedError('invalid-path', mode, input, 'パスに NUL 文字が含まれています。');
  }
  let candidate = path.resolve(input);
  const tail = [];
  for (let i = 0; i < 4096; i += 1) {
    try {
      const real = await realpath(candidate);
      return tail.length ? path.join(real, ...tail) : real;
    } catch (e) {
      if (e && e.code === 'ELOOP') {
        throw new PathNotAllowedError('symlink-loop', mode, input, 'シンボリックリンクが循環しています。');
      }
      if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) throw e;
      let isLink = false;
      try {
        isLink = (await lstat(candidate)).isSymbolicLink();
      } catch {
        /* 無い（または親がディレクトリでない）だけ */
      }
      if (isLink) {
        // リンク先が無いリンクは、書き込みでリンク先を勝手に作らせうる。行き先を確かめられないので拒否する。
        throw new PathNotAllowedError('dangling-symlink', mode, input, 'リンク先が存在しないシンボリックリンクです。行き先を確かめられないため拒否します。');
      }
      const parent = path.dirname(candidate);
      if (parent === candidate) throw e;
      tail.unshift(path.basename(candidate));
      candidate = parent;
    }
  }
  throw new PathNotAllowedError('invalid-path', mode, input, 'パスが深すぎます。');
}

// 許可フォルダの一覧（呼ぶたびに環境変数・ホーム・cwd を読む。実体のパスにして返す）
async function loadRoots() {
  const raw = process.env[ALLOWED_DIRS_ENV];
  const homeReal = await realOrNull(os.homedir());
  const roots = [];
  let strict = false;
  if (typeof raw === 'string' && raw.trim() !== '') {
    strict = true;
    for (let entry of raw.split(path.delimiter)) {
      entry = entry.trim();
      if (!entry) continue;
      if (entry === '~') entry = os.homedir();
      else if (entry.startsWith('~/') || entry.startsWith(`~${path.sep}`)) entry = path.join(os.homedir(), entry.slice(2));
      const real = await realOrNull(path.resolve(entry));
      if (real) roots.push(real);
    }
  } else {
    for (const p of [os.homedir(), os.tmpdir(), process.cwd()]) {
      const real = await realOrNull(p);
      // cwd や HOME が / のとき（コンテナ・GUIアプリ経由の起動）に全体を許可しない
      if (real && !isFilesystemRoot(real)) roots.push(real);
    }
  }
  // 出力先を省略したときの置き場は、どちらのモードでも許可
  const tmpReal = await realOrNull(os.tmpdir());
  const defaultOut = tmpReal ? path.join(tmpReal, 'firstch-tools-mcp') : null;
  return { strict, roots, defaultOut, homeReal };
}

function baseNameLower(p) {
  return path.basename(p).toLowerCase();
}

// 常に拒否する規則に当たるか。当たらなければ null、当たれば { rule, why }。
function matchAlwaysDeny(real, mode, ctx) {
  const name = baseNameLower(real);
  if (SECRET_NAME_EXACT.has(name) || SECRET_NAME_PATTERNS.some((re) => re.test(name))) {
    return { rule: 'secret-name', why: '秘密鍵・環境変数ファイル・認証情報の名前です' };
  }
  if (ctx.homeReal) {
    const segs = segmentsUnder(ctx.homeReal, real);
    if (segs && segs.length) {
      for (const dir of SECRET_HOME_DIRS) {
        if (dir.every((d, i) => segs[i] === d)) {
          // 厳格モードで、利用者が ~/.config の中（またはそれ自体）を明示したときだけ .config の規則を外す
          if (dir[0] === '.config' && ctx.strict) {
            const cfg = path.join(ctx.homeReal, '.config');
            if (ctx.roots.some((r) => isInside(cfg, r) && isInside(r, real))) continue;
          }
          return { rule: 'secret-dir', why: `ホームの ${dir.join('/')} は認証情報や設定の置き場です` };
        }
      }
    }
  }
  if (mode === 'write') {
    if (STARTUP_FILES.has(name)) return { rule: 'write-startup-file', why: 'シェルの起動ファイルへの書き込みは、次のログインで任意のコマンドが実行される経路になります' };
    const all = real.split(path.sep).map((s) => s.toLowerCase());
    for (const [seq, label] of WRITE_DENY_SEQUENCES) {
      for (let i = 0; i + seq.length <= all.length; i += 1) {
        if (seq.every((s, k) => all[i + k] === s)) return { rule: 'write-autorun', why: `${label}への書き込みです` };
      }
    }
    const posix = real.split(path.sep).join('/').toLowerCase();
    if (CRON_PREFIXES.some((pre) => posix === pre || posix.startsWith(pre))) {
      return { rule: 'write-cron', why: 'cron など定期実行の設定への書き込みです' };
    }
  }
  return null;
}

/**
 * 入力パスを検査し、通れば「検査した実体のパス」を返す（この返り値を開くこと）。
 * @param {string} input
 * @param {'read'|'write'} mode
 */
export async function resolveGuarded(input, mode = 'read') {
  const real = await canonicalize(input, mode);
  const ctx = await loadRoots();
  const hit = matchAlwaysDeny(real, mode, ctx);
  if (hit) throw new PathNotAllowedError(hit.rule, mode, input, `${hit.why}。${REASON_ALWAYS}`);
  const allowed = ctx.roots.some((r) => isInside(r, real)) || (ctx.defaultOut && isInside(ctx.defaultOut, real));
  if (!allowed) {
    throw new PathNotAllowedError(
      'outside-allowed-dirs', mode, input,
      ctx.strict ? `${ALLOWED_DIRS_ENV} に列挙されたフォルダの外です。` : '許可されたフォルダ（ホーム・一時フォルダ・現在のフォルダ）の外です。',
      ctx.strict ? REMEDY_OUTSIDE_STRICT : REMEDY_OUTSIDE_DEFAULT,
    );
  }
  return real;
}

// ---------------------------------------------------------------------------
// 検査つきの fs ラッパー
// ---------------------------------------------------------------------------

// 最後の部品がシンボリックリンクなら開かない（検査後にリンクへすり替えられる競合を狭める）
const O_NOFOLLOW = fsConstants.O_NOFOLLOW || 0;

/** node:fs/promises の readFile と同じ使い方（第2引数は encoding か options） */
export async function readGuarded(input, options) {
  const real = await resolveGuarded(input, 'read');
  const opts = typeof options === 'string' ? { encoding: options } : { ...(options || {}) };
  if (opts.flag === undefined) opts.flag = fsConstants.O_RDONLY | O_NOFOLLOW;
  return readFile(real, opts);
}

export async function statGuarded(input, options) {
  return stat(await resolveGuarded(input, 'read'), options);
}

/** stat して、無ければ null。ただし検査の拒否は握りつぶさず投げる（`.catch(() => null)` で隠れないように） */
export async function statGuardedOrNull(input) {
  try {
    return await statGuarded(input);
  } catch (e) {
    if (e instanceof PathNotAllowedError) throw e;
    return null;
  }
}

export async function readdirGuarded(input, options) {
  return readdir(await resolveGuarded(input, 'read'), options);
}

export async function createReadStreamGuarded(input, options) {
  const real = await resolveGuarded(input, 'read');
  return createReadStream(real, { ...(options || {}), flags: fsConstants.O_RDONLY | O_NOFOLLOW });
}

/** 書き込み用: 検査して、開く実体のパスと open フラグ（最後の部品のリンクは辿らない）を返す */
export async function resolveForWrite(input, { overwrite = false } = {}) {
  const real = await resolveGuarded(input, 'write');
  const flag = fsConstants.O_WRONLY | fsConstants.O_CREAT | O_NOFOLLOW | (overwrite ? fsConstants.O_TRUNC : fsConstants.O_EXCL);
  return { real, flag };
}
