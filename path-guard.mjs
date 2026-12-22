// ファイルを読み書きするパスの境界検査（MCPツール共通）
//
// 利用者（＝AIエージェント）が渡す path / paths / outputPath / outputDir などは、
// プロンプトインジェクションで悪意あるパスにすり替えられうる。そこで、ファイルを開く前に
// 必ずこのモジュールを通し、「許可されたフォルダの中」かつ「秘密情報・起動ファイルでない」
// ことを“実体のパス”で確かめる。
//
// 許可フォルダ
//   - 環境変数 FIRSTCH_TOOLS_MCP_ALLOWED_DIRS（OS のパス区切りで複数）を設定したとき（厳格モード）:
//     そこに列挙した絶対パス（と ~ 始まり）のフォルダの中だけ。相対・存在しない項目は無視する。
//   - 未設定・空白だけのとき（既定・互換のため緩め）: ホームディレクトリ・OS の一時フォルダ
//     （darwin/linux は /tmp・/private/tmp・/var/tmp も）・プロセスの現在フォルダの中だけ（/ は除く）。
//     ただし既定モードでは、ホーム直下の「.」で始まる名前（.codex .cargo .gitconfig など）と
//     Library・bin の中は読み書きとも拒否する（厳格モードで明示すれば使える）。
//   - OS の一時フォルダ下の firstch-tools-mcp/（出力先を省略したときの置き場）は常に許可。
//
// 常に拒否（読み書きとも・環境変数でも解除できない）: 規則は「場所」ではなく「パスの部品（セグメント）」と
//   「名前」で当てる。
//   - パスのどこかのセグメントが .ssh .aws .gnupg .kube .docker .azure .oci .password-store、Library/Keychains
//   - ホーム直下の .config（例外: 厳格モードで ~/.config の2階層以上深いフォルダを明示したとき）
//   - 名前: .npmrc .netrc .git-credentials .pypirc .pgpass .vault-token、.env*、id_rsa* 等の秘密鍵名、
//     *.pem *.key *.p12 *.pfx *.ppk *.p8 *.jks *.keystore *.kdbx、credentials*、service-account*.json、
//     terraform.tfstate* *.tfstate、*_history
//   - .git/config（remote URL にトークンが入りうる）
// 書き込みだけ常に拒否
//   - シェル起動ファイル（.zshrc など。.zshrc.local・.bashrc.d のような前方一致も）
//   - .git の後ろの hooks / config / config.worktree / info/attributes（.git/modules・.git/worktrees の中も）、
//     親が *.git の hooks（bare リポジトリ）
//   - .vscode の tasks/settings/launch.json、.idea の中、Library/LaunchAgents・LaunchDaemons、cron 関連
//
// 検査は文字列ではなく実体で行う: 相対パス・`..`・シンボリックリンクを解決し、まだ無い出力先は
// 「存在する最も近い親」を realpath して残りを連結する。macOS の firmlink（/System/Volumes/Data）は
// 比較の前に外す。検査した実体のパスをそのまま開くので、検査と実際に開くパスがずれない。

import { realpath, lstat, readlink, stat, readFile, readdir } from 'node:fs/promises';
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
function shorten(input, max = 48) {
  const s = String(input).replace(/[\u0000-\u001f\u007f]/g, '?');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

const remedyOutsideDefault = (tmpReal) =>
  '許可するには、環境変数 FIRSTCH_TOOLS_MCP_ALLOWED_DIRS に作業フォルダの絶対パスを列挙してサーバーを起動し直してください' +
  `（複数は OS のパス区切り: macOS/Linux は「:」、Windows は「;」）。未設定のときに使えるのは、ホーム・一時フォルダ（${tmpReal || os.tmpdir()}）・現在のフォルダの中だけです。`;
const REMEDY_OUTSIDE_STRICT =
  '許可するフォルダを増やすには、環境変数 FIRSTCH_TOOLS_MCP_ALLOWED_DIRS にそのフォルダの絶対パスを追加してサーバーを起動し直してください。';
const REASON_ALWAYS = '秘密情報・認証情報・起動ファイルにあたる場所のため、常に拒否します（この規則は環境変数でも解除できません）。';

// ---------------------------------------------------------------------------
// 規則の表
// ---------------------------------------------------------------------------

// パスのどこかにこの名前のフォルダがあれば、読み書きとも常に拒否（セグメント一致）
const SECRET_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.oci', '.password-store', '.pulumi']);
const SECRET_SEQUENCES = [['library', 'keychains'], ['.m2', 'settings.xml'], ['.gradle', 'gradle.properties']];

// 名前（小文字にして比較）が当てはまるファイルは、場所を問わず読み書きとも常に拒否
const SECRET_NAME_EXACT = new Set([
  '.npmrc', '.netrc', '_netrc', '.git-credentials', '.pypirc', '.pgpass', '.vault-token',
  '.my.cnf', '.s3cfg', '.boto', '.dockercfg',
]);
const SECRET_NAME_PATTERNS = [
  /^\.env/, // .env, .env.local, .envrc …
  /^id_(rsa|dsa|ecdsa|ed25519)/, // 秘密鍵（と .pub）
  /\.(pem|key|p12|pfx|ppk|p8|jks|keystore|kdbx)$/,
  // credentials, credentials.json, .credentials.json など（credentials-guide.md・credentials.ts は対象外）
  /^\.?credentials(\.(json|toml|ya?ml|ini|xml|tfrc\.json))?$/,
  /^service-account.*\.json$/,
  /^terraform\.tfstate/,
  /\.tfstate(\.|$)/,
  /^\.[\w.-]*_history$/, // .bash_history など（コマンド履歴に秘密が残る）
];

// シェルの起動ファイル（前方一致: .zshrc.local や .bashrc.d も）。書き込みだけ拒否・場所を問わない
const STARTUP_PREFIXES = [
  '.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile',
  '.zshrc', '.zprofile', '.zshenv', '.zlogin', '.zlogout',
];

// 書き込みだけ拒否する連続したフォルダ名（場所を問わない）
const WRITE_DENY_SEQUENCES = [
  [['library', 'launchagents'], 'Library/LaunchAgents（ログイン時に自動実行される）'],
  [['library', 'launchdaemons'], 'Library/LaunchDaemons（起動時に自動実行される）'],
];
const VSCODE_EXEC_FILES = new Set(['tasks.json', 'settings.json', 'launch.json']);
// 書き込みだけ拒否する名前・連続したフォルダ名（エージェントや Git の設定＝コマンド実行・権限緩和の経路）
const WRITE_DENY_NAMES = new Set(['.gitconfig']);
const GIT_BARE_MARK = new Set(['hooks', 'config', 'config.worktree', 'info']);

// 書き込みだけ拒否する cron 関連の絶対パス（小文字・先頭一致）
const CRON_PREFIXES = [
  '/etc/cron', '/etc/anacrontab', '/etc/periodic', '/private/etc/cron', '/private/etc/periodic',
  '/var/spool/cron', '/var/spool/anacron', '/private/var/spool/cron', '/private/var/spool/anacron',
  '/var/at', '/private/var/at', '/usr/lib/cron', '/private/etc/anacrontab',
];

// 既定モードで、ホーム直下の第1階層がこれに当たれば読み書きとも拒否（「.」始まりに加えて）
const DEFAULT_HOME_DENY_TOP = new Set(['library', 'bin']);
// ただしクラウド同期の作業フォルダ（Dropbox・Google Drive・OneDrive・iCloud）は、既定でも許可する
const LIBRARY_ALLOWED_SECOND = new Set(['cloudstorage', 'mobile documents']);

// ---------------------------------------------------------------------------
// パスの正規化
// ---------------------------------------------------------------------------

const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32';
const fold = (p) => (CASE_INSENSITIVE_FS ? p.toLowerCase() : p);

// macOS の firmlink: /System/Volumes/Data/Users/x は /Users/x と同じ実体。realpath では畳まれないので外す
const FIRMLINK = '/System/Volumes/Data';
export function stripFirmlink(p) {
  if (process.platform !== 'darwin') return p;
  if (p === FIRMLINK) return '/';
  return p.startsWith(`${FIRMLINK}/`) ? p.slice(FIRMLINK.length) : p;
}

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
    return stripFirmlink(await realpath(p));
  } catch {
    return null;
  }
}

// 入力パスを実体のパスへ直す。存在しない末尾は「存在する最も近い親」の実体＋残りの連結。
// 権限などで解決できないときは UNRESOLVABLE を返す（呼び出し側が「許可外」と同じ文面で断る）。
const UNRESOLVABLE = Symbol('unresolvable');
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
      const real = stripFirmlink(await realpath(candidate));
      return tail.length ? path.join(real, ...tail) : real;
    } catch (e) {
      if (e && e.code === 'ELOOP') {
        throw new PathNotAllowedError('symlink-loop', mode, input, 'シンボリックリンクが循環しています。');
      }
      if (e && (e.code === 'EACCES' || e.code === 'EPERM')) return UNRESOLVABLE;
      if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) throw e;
      let isLink = false;
      try {
        isLink = (await lstat(candidate)).isSymbolicLink();
      } catch (e2) {
        if (e2 && (e2.code === 'EACCES' || e2.code === 'EPERM')) return UNRESOLVABLE;
        /* 無い（または親がディレクトリでない）だけ */
      }
      if (isLink) {
        // リンク先が無いリンクは、書き込みでリンク先を勝手に作らせうる。行き先を確かめられないので拒否する。
        throw new PathNotAllowedError('dangling-symlink', mode, input, 'リンク先が存在しないシンボリックリンクです。行き先を確かめられないため拒否します。');
      }
      const parent = path.dirname(candidate);
      if (parent === candidate) return UNRESOLVABLE;
      tail.unshift(path.basename(candidate));
      candidate = parent;
    }
  }
  throw new PathNotAllowedError('invalid-path', mode, input, 'パスが深すぎます。');
}

// 環境変数の値を項目に分けて、使える絶対パスと、無視する項目（と理由）に振り分ける
function parseAllowedEntries(raw) {
  const used = [];
  const ignored = [];
  for (const piece of raw.split(path.delimiter)) {
    let entry = piece.trim();
    if (!entry) continue; // 空要素（a::b や末尾の区切り）は黙って飛ばす
    if (entry === '~') entry = os.homedir();
    else if (entry.startsWith('~/') || entry.startsWith(`~${path.sep}`)) entry = path.join(os.homedir(), entry.slice(2));
    if (!path.isAbsolute(entry)) ignored.push({ entry: piece.trim(), reason: '絶対パスではありません（相対パス・展開されない $HOME などは使えません。~ だけは展開します）' });
    else used.push({ entry: piece.trim(), abs: path.resolve(entry) });
  }
  return { used, ignored };
}

// 許可フォルダの一覧（呼ぶたびに環境変数・ホーム・cwd を読む。実体のパスにして返す）
async function loadRoots() {
  const raw = process.env[ALLOWED_DIRS_ENV];
  const homeReal = await realOrNull(os.homedir());
  const tmpReal = await realOrNull(os.tmpdir());
  const roots = [];
  let strict = false;
  if (typeof raw === 'string' && raw.trim() !== '') {
    strict = true;
    for (const { abs } of parseAllowedEntries(raw).used) {
      const real = await realOrNull(abs);
      if (real) roots.push(real);
    }
  } else {
    const cands = [os.homedir(), os.tmpdir(), process.cwd()];
    if (process.platform !== 'win32') cands.push('/tmp', '/private/tmp', '/var/tmp');
    for (const p of cands) {
      const real = await realOrNull(p);
      // cwd や HOME が / のとき（コンテナ・GUIアプリ経由の起動）に全体を許可しない
      if (real && !isFilesystemRoot(real)) roots.push(real);
    }
  }
  // 出力先を省略したときの置き場は、どちらのモードでも許可
  const defaultOut = tmpReal ? path.join(tmpReal, 'firstch-tools-mcp') : null;
  const homeLex = stripFirmlink(path.resolve(os.homedir()));
  const tmpLex = stripFirmlink(path.resolve(os.tmpdir()));
  const homes = [...new Set([homeReal, homeLex].filter(Boolean))];
  const tmpExempt = [...new Set([tmpReal, tmpLex, defaultOut].filter(Boolean))];
  return { strict, roots, defaultOut, homeReal, tmpReal, homes, tmpExempt };
}

/**
 * サーバー起動時の警告文（厳格モードで無視した項目・有効なルートが0件・空白だけの値）。
 * 秘密は含めない（利用者が書いた設定値と、その理由だけ）。
 */
export async function allowedDirsWarnings() {
  const raw = process.env[ALLOWED_DIRS_ENV];
  if (typeof raw !== 'string') return [];
  const out = [];
  if (raw.trim() === '') {
    out.push(`${ALLOWED_DIRS_ENV} が空（または空白だけ）なので、未設定と同じ既定モード（ホーム・一時フォルダ・現在のフォルダ）で動きます。`);
    return out;
  }
  const { used, ignored } = parseAllowedEntries(raw);
  let effective = 0;
  for (const u of used) {
    if (await realOrNull(u.abs)) effective += 1;
    else ignored.push({ entry: u.entry, reason: 'フォルダが存在しません' });
  }
  for (const ig of ignored) out.push(`${ALLOWED_DIRS_ENV} の項目を無視しました: ${shorten(ig.entry, 200)}（${ig.reason}）`);
  if (effective === 0) out.push(`${ALLOWED_DIRS_ENV} に有効なフォルダが1つもないため、ファイルの読み書きはすべて拒否されます（出力先を省略したときの一時フォルダを除く）。`);
  return out;
}

const segsOf = (real) => real.split(path.sep).filter(Boolean).map((s) => s.toLowerCase());

// 常に拒否する規則に当たるか。当たらなければ null、当たれば { rule, why }。
function matchAlwaysDeny(real, mode, ctx) {
  const segs = segsOf(real);
  const name = segs[segs.length - 1] || '';
  if (SECRET_NAME_EXACT.has(name) || SECRET_NAME_PATTERNS.some((re) => re.test(name))) {
    return { rule: 'secret-name', why: '秘密鍵・環境変数ファイル・認証情報の名前です' };
  }
  const gitAt = segs.indexOf('.git');
  const underGit = (gitAt !== -1 && gitAt < segs.length - 1) || (segs.length >= 2 && segs[segs.length - 2].endsWith('.git'));
  if (underGit && (name === 'config' || name === 'config.worktree')) {
    return { rule: 'secret-name', why: '.git の設定ファイルです（remote の URL にトークンが入りうる）' };
  }
  for (const s of segs) {
    if (SECRET_SEGMENTS.has(s)) return { rule: 'secret-dir', why: `${s} は認証情報の置き場です` };
  }
  for (const seq of SECRET_SEQUENCES) {
    for (let i = 0; i + seq.length <= segs.length; i += 1) {
      if (seq.every((s, k) => segs[i + k] === s)) return { rule: 'secret-dir', why: `${seq.join('/')} は認証情報の置き場です` };
    }
  }
  let hiddenHit = null;
  // ホームは実体と字句（HOME が別名のとき）の両方で見る。一時フォルダの下は隠しエントリの規則から外す（TMPDIR が ~/.tmp でも既定の出力先を使える）
  let homeSegs = null;
  for (const h of ctx.homes) {
    const hs = segmentsUnder(h, real);
    if (hs && hs.length) {
      homeSegs = hs;
      break;
    }
  }
  const inTmp = ctx.tmpExempt.some((t) => isInside(t, real));
  if (homeSegs && homeSegs.length) {
    if (homeSegs[0] === '.config') {
      // 厳格モードで、利用者が ~/.config の2階層以上深いフォルダ（例 ~/.config/app/work）を明示したときだけ外す
      const exempt = ctx.strict && ctx.roots.some((r) => {
        const rs = ctx.homes.map((h) => segmentsUnder(h, r)).find((x) => x && x.length);
        return rs && rs[0] === '.config' && rs.length >= 3 && isInside(r, real);
      });
      if (!exempt) return { rule: 'secret-dir', why: 'ホームの .config は認証情報や設定の置き場です' };
    }
    const cloudLibrary = homeSegs[0] === 'library' && LIBRARY_ALLOWED_SECOND.has(homeSegs[1] || '');
    if (!ctx.strict && !inTmp && !cloudLibrary && (homeSegs[0].startsWith('.') || DEFAULT_HOME_DENY_TOP.has(homeSegs[0]))) {
      // 書き込み規則のほうが具体的なので、そちらに当たらなかったときに最後に返す
      hiddenHit = { rule: 'home-hidden', why: 'ホーム直下の「.」で始まる名前と Library・bin は、設定・認証情報・個人データの置き場のため、既定モードでは読み書きとも拒否します', env: true };
    }
  }
  if (mode === 'write') {
    if (WRITE_DENY_NAMES.has(name)) {
      return { rule: 'write-autorun', why: 'Git のグローバル設定（外部コマンドの実行を仕込める）への書き込みです' };
    }
    for (let i = 0; i < segs.length; i += 1) {
      if (segs[i] === '.config' && segs[i + 1] === 'git') return { rule: 'write-autorun', why: '.config/git（Git の設定）への書き込みです' };
      if (segs[i] === '.claude' && (segs[i + 1] === 'hooks' || /^settings.*\.json$/.test(segs[i + 1] || ''))) {
        return { rule: 'write-autorun', why: 'Claude Code の設定・hooks（任意のコマンドを実行させられる）への書き込みです' };
      }
      if (segs[i] === '.codex' && segs[i + 1] === 'config.toml') return { rule: 'write-autorun', why: 'Codex の設定への書き込みです' };
      if (STARTUP_PREFIXES.some((p) => segs[i].startsWith(p))) {
        return { rule: 'write-startup-file', why: 'シェルの起動ファイルへの書き込みは、次のログインで任意のコマンドが実行される経路になります' };
      }
      if (segs[i] === '.git') {
        for (let j = i + 1; j < segs.length; j += 1) {
          if (segs[j] === 'hooks' || segs[j] === 'config' || segs[j] === 'config.worktree' || (segs[j] === 'info' && segs[j + 1] === 'attributes')) {
            return { rule: 'write-autorun', why: '.git の hooks・config・info/attributes（コミット時などに外部コマンドが実行されうる）への書き込みです' };
          }
        }
      }
      if (segs[i].endsWith('.git') && (segs[i + 1] === 'hooks' || segs[i + 1] === 'config')) {
        return { rule: 'write-autorun', why: 'Git の hooks・config（コミット時などに外部コマンドが実行されうる）への書き込みです' };
      }
      if (segs[i] === '.idea' && i < segs.length - 1) return { rule: 'write-autorun', why: '.idea の実行設定への書き込みです' };
      if (segs[i] === '.vscode' && VSCODE_EXEC_FILES.has(segs[i + 1])) return { rule: 'write-autorun', why: '.vscode の実行設定（tasks / settings / launch）への書き込みです' };
    }
    for (const [seq, label] of WRITE_DENY_SEQUENCES) {
      for (let i = 0; i + seq.length <= segs.length; i += 1) {
        if (seq.every((s, k) => segs[i + k] === s)) return { rule: 'write-autorun', why: `${label}への書き込みです` };
      }
    }
    const posix = real.split(path.sep).join('/').toLowerCase();
    if (CRON_PREFIXES.some((pre) => posix === pre || posix.startsWith(pre))) {
      return { rule: 'write-cron', why: 'cron など定期実行の設定への書き込みです' };
    }
  }
  return hiddenHit;
}

// 入力の字句パス（path.resolve で正規化）と、途中のシンボリックリンクを1つずつ辿ったときに現れる字句パスを集める。
// 実体のパスだけで判定すると、~/.codex -> ~/dotfiles/codex のようなリンク（stow など）で
// 「ホーム直下の隠しエントリ」や ".ssh" の規則をすり抜けるため、これらにも同じ規則を掛ける。
async function lexicalPaths(input) {
  const out = [];
  let cur = stripFirmlink(path.resolve(input));
  out.push(cur);
  for (let hop = 0; hop < 40; hop += 1) {
    const { root } = path.parse(cur);
    const parts = cur.slice(root.length).split(path.sep).filter(Boolean);
    let prefix = root;
    let replaced = null;
    for (let i = 0; i < parts.length; i += 1) {
      prefix = path.join(prefix, parts[i]);
      let st;
      try {
        st = await lstat(prefix);
      } catch {
        break; // 無い・読めない: これより先は辿れない
      }
      if (st.isSymbolicLink()) {
        let target;
        try {
          target = await readlink(prefix);
        } catch {
          break;
        }
        replaced = stripFirmlink(path.resolve(path.dirname(prefix), target, ...parts.slice(i + 1)));
        break;
      }
    }
    if (!replaced) break;
    out.push(replaced);
    cur = replaced;
  }
  return out;
}

// bare リポジトリ・別置きの git ディレクトリ（HEAD・objects/・refs/ が揃う）の hooks / config / info への書き込みか
async function isGitDirInternalWrite(real) {
  const isGitDir = async (dir) => {
    try {
      const [h, o, r] = await Promise.all([stat(path.join(dir, 'HEAD')), stat(path.join(dir, 'objects')), stat(path.join(dir, 'refs'))]);
      return h.isFile() && o.isDirectory() && r.isDirectory();
    } catch {
      return false;
    }
  };
  let p = real;
  for (let i = 0; i < 64; i += 1) {
    const parent = path.dirname(p);
    if (parent === p) return false;
    if (GIT_BARE_MARK.has(path.basename(p).toLowerCase()) && (await isGitDir(parent))) return true;
    p = parent;
  }
  return false;
}

function outsideError(ctx, mode, input) {
  return new PathNotAllowedError(
    'outside-allowed-dirs', mode, input,
    ctx.strict ? `${ALLOWED_DIRS_ENV} に列挙されたフォルダの外です。` : '許可されたフォルダ（ホーム・一時フォルダ・現在のフォルダ）の外です。',
    ctx.strict ? REMEDY_OUTSIDE_STRICT : remedyOutsideDefault(ctx.tmpReal),
  );
}

/**
 * 入力パスを検査し、通れば「検査した実体のパス」を返す（この返り値を開くこと）。
 * @param {string} input
 * @param {'read'|'write'} mode
 */
export async function resolveGuarded(input, mode = 'read') {
  const ctx = await loadRoots();
  const real = await canonicalize(input, mode);
  // 権限などで解決できないパスは、存在・権限を探られないよう「許可外」と同じ文面で断る
  if (real === UNRESOLVABLE) throw outsideError(ctx, mode, input);
  // 実体のパス・字句のパス・リンクの途中ホップのどれかが常時拒否の規則に当たれば拒否する
  let hit = null;
  for (const p of [real, ...(await lexicalPaths(input))]) {
    hit = matchAlwaysDeny(p, mode, ctx);
    if (hit) break;
  }
  if (!hit && mode === 'write' && (await isGitDirInternalWrite(real))) {
    hit = { rule: 'write-autorun', why: 'Git ディレクトリ（bare リポジトリ等）の hooks・config・info への書き込みです' };
  }
  if (hit) {
    throw new PathNotAllowedError(
      hit.rule, mode, input,
      hit.env ? `${hit.why}。` : `${hit.why}。${REASON_ALWAYS}`,
      hit.env ? `使うには、環境変数 ${ALLOWED_DIRS_ENV} に、必要なフォルダの絶対パスを明示してサーバーを起動し直してください（厳格モードではこの規則は掛かりません。ただし秘密情報の規則は残ります）。` : undefined,
    );
  }
  const allowed = ctx.roots.some((r) => isInside(r, real)) || (ctx.defaultOut && isInside(ctx.defaultOut, real));
  if (!allowed) throw outsideError(ctx, mode, input);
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
