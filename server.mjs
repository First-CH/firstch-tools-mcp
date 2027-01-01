#!/usr/bin/env node
// First CH Tools MCP サーバー（stdio）
// 導入例: npx -y @first-ch/tools-mcp
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { APP_TOOLS, callAppTool } from './apps.mjs';
import { parseToolsets, toolsetOf, isToolEnabled, TOOLSET_NAMES } from './toolsets.mjs';
import { availablePrompts } from './prompts.mjs';
import { appendFile } from 'node:fs/promises';
import { writeOutput } from './fs-safe.mjs';
import { readGuarded, allowedDirsWarnings } from './path-guard.mjs';
import { createRequire } from 'node:module';
import { contrastCheck, countChars, buildJsonLd, analyzeEncoding, convertEncoding } from './lib.mjs';
import { generateTestData, FIELDS, DEFAULT_FIELDS, PRESETS } from './testdata.mjs';
import { convertPathsToWebp } from './webp.mjs';
import { renderMarp } from './marp.mjs';
import { diffCheck } from './diff.mjs';
import { cronExplain } from './cron.mjs';
import { base64Convert } from './base64.mjs';
import { urlParams } from './url.mjs';
import { htmlEscape } from './html-escape.mjs';
import { jsonToYaml, yamlToJson } from './json-yaml.mjs';
import { pxRemConvert } from './px-rem.mjs';
import { colorConvert } from './color.mjs';
import { hashGenerate } from './hash.mjs';
import { jwtDecode } from './jwt.mjs';
import { userAgentParse } from './user-agent.mjs';
import { uuidGenerate, MAX_COUNT as UUID_MAX_COUNT } from './uuid.mjs';
import { aspectRatioCalc } from './aspect-ratio.mjs';
import { markdownTable } from './markdown-table.mjs';
import { sqlFormatTool } from './sql-format.mjs';
import { qrGenerateTool } from './qr.mjs';
import { unixtimeConvert } from './unixtime.mjs';
import { robotsTxtGenerate } from './robots-txt.mjs';
import { caseConvertTool } from './case-convert.mjs';
import { zenkakuConvertTool } from './zenkaku.mjs';
import { csvConvertTool } from './csv-json.mjs';
import { cidrCalcTool } from './cidr.mjs';
import { dateCalcTool } from './date-calc.mjs';
import { htmlToMarkdownTool } from './html-md.mjs';
import { warekiConvertTool } from './wareki.mjs';
import { slugGenerateTool } from './slug.mjs';
import { htpasswdGenerateTool } from './htpasswd.mjs';
import { openApiDocGenerateTool } from './openapi-doc.mjs';
import { faqJsonldTool } from './faq-jsonld.mjs';
import { linesProcessTool } from './lines.mjs';
import { dpiCalcTool } from './dpi.mjs';
import { serpCheckTool } from './serp.mjs';
import { cssLayoutGenerateTool } from './css-layout.mjs';
import { wikiDocLintTool } from './wiki-doc-lint.mjs';
import { fitToBoxTool } from './fit-to-box.mjs';
import { invoiceNebikiTool } from './invoice-nebiki.mjs';
import { comfyPngLeakTool } from './comfy-png-leak.mjs';
import { aiVsSearchTool } from './ai-vs-search.mjs';
import { emailReadAloudTool } from './email-read-aloud.mjs';
import { renkyuPairTool } from './renkyu-pair.mjs';
import { gomiDatesTool } from './gomi-calendar.mjs';
import { postLiftTool } from './post-lift.mjs';
import { shiftToIcsTool } from './shift-to-ics.mjs';
import { vttTalkTimeTool } from './vtt-talk-time.mjs';
import { wpExportListTool } from './wp-export-list.mjs';
import { dotShopfrontTool } from './dot-shopfront.mjs';
import { kuronuriTailTool } from './kuronuri-tail.mjs';
import { romajiNameTool } from './romaji-name.mjs';
import { hiddenInstructionTool } from './hidden-instruction.mjs';
import { shiftNoticeTool } from './shift-notice.mjs';
import { makeRotaTool } from './make-rota.mjs';
import { quoteCoverMemoTool } from './quote-cover-memo.mjs';
import { csvExcelFixTool } from './csv-mojibake.mjs';
import { adWordingTool } from './ad-wording-check.mjs';
import { replyCheckTool } from './reply-check.mjs';
import { llmsTxtTool } from './llms-txt.mjs';

const { version } = createRequire(import.meta.url)('./package.json');
// SDK v2 の serveStdio は接続ごとに factory から McpServer を1つ作る（旧仕様の initialize と
// 2026-07-28 仕様の server/discover の両方を、同じ登録内容で受ける）。ツールは下の registerTool で
// 一覧に積み、buildServer() が接続のたびに登録する。
const TOOLS = [];
// プロンプト（作業の手順書・prompts.mjs）は、手順で使うツールがすべて登録されているものだけを出す。
// TOOLS が出そろってから選ぶため、最初の接続のときに1度だけ決める。
let PROMPTS_IN_USE = null;
function buildServer() {
  PROMPTS_IN_USE ??= availablePrompts(new Set(TOOLS.map((t) => t.name)));
  const capabilities = PROMPTS_IN_USE.length ? { tools: {}, prompts: {} } : { tools: {} };
  const server = new McpServer({ name: 'firstch-tools', version }, { capabilities });
  for (const { name, config, handler } of TOOLS) server.registerTool(name, config, handler);
  for (const p of PROMPTS_IN_USE) {
    server.registerPrompt(
      p.name,
      { title: p.title, description: p.description, argsSchema: z.object(p.argsSchema) },
      (args) => p.build(args ?? {}),
    );
  }
  return server;
}

// ---------------------------------------------------------------------------
// ツールの注釈（MCP の annotations）
// クライアントが「読むだけか・ファイルを書き換えうるか・外部と通信するか」を判断できるよう、
// 全ツールに付ける。ファイルを書き出す引数（outputPath / outputDir）を持つツールと、
// 常にファイルを書くツール（webp_convert・marp_render）は readOnlyHint: false・destructiveHint: true
// （overwrite: true を渡すと既存ファイルを上書きしうるため）。既定では上書きしない。
// それ以外は手元で計算する（または利用者が指定したファイルを読む）だけなので readOnlyHint: true。
// 外部と通信しうるのは marp_render の allowRemote: true のときと、apps.first-ch.com へ送る app_* ツール。
// ---------------------------------------------------------------------------
const ALWAYS_WRITES = new Set(['webp_convert', 'marp_render']);
const OPEN_WORLD = new Set(['marp_render']);

function toolAnnotations(name, inputSchema = {}) {
  const writes = ALWAYS_WRITES.has(name) || 'outputPath' in inputSchema || 'outputDir' in inputSchema;
  const openWorldHint = OPEN_WORLD.has(name);
  if (!writes) return { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint };
  return { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint };
}

const OVERWRITE_PARAM = z
  .boolean()
  .optional()
  .describe('出力先に同名のファイルがあるとき上書きするか（既定 false＝上書きせずエラーにする）');

// FIRSTCH_TOOLSETS（カンマ区切り）で、登録するツールをカテゴリ単位で絞る（toolsets.mjs）。
// 未設定なら端末内のツールをすべて登録する。知らない名前は標準エラーに警告して無視する
// （stdout は MCP の通信路なので使わない）。
const toolsetsEnv = parseToolsets(process.env.FIRSTCH_TOOLSETS);
if (toolsetsEnv.unknown.length) {
  console.error(
    `[firstch-tools] FIRSTCH_TOOLSETS: 知らない名前を無視しました: ${toolsetsEnv.unknown.join(', ')}` +
      `（使える名前: ${TOOLSET_NAMES.join(', ')}）`,
  );
  if (!toolsetsEnv.selected) console.error('[firstch-tools] FIRSTCH_TOOLSETS: 有効な名前が無いため、すべてのツールを登録します');
}
const SELECTED_TOOLSETS = toolsetsEnv.selected;

function registerTool(name, config, handler) {
  // カテゴリの無いツールは登録漏れ（toolsets.mjs に足す）。起動時に止めて気づけるようにする
  if (toolsetOf(name) === null) throw new Error(`toolsets.mjs にカテゴリの無いツール: ${name}`);
  if (!isToolEnabled(name, SELECTED_TOOLSETS)) return;
  let inputSchema = config.inputSchema || {};
  const annotations = { title: config.title, ...toolAnnotations(name, inputSchema) };
  if (!annotations.readOnlyHint && !('overwrite' in inputSchema)) {
    inputSchema = { ...inputSchema, overwrite: OVERWRITE_PARAM };
  }
  // v2 は Standard Schema を求めるため、引数の形（shape）を z.object で包んで渡す
  TOOLS.push({ name, config: { ...config, inputSchema: z.object(inputSchema), annotations }, handler });
}

// 結果は従来どおり JSON の文字列を text で返し（古いクライアント向け）、プレーンなオブジェクトなら
// 同じ中身を structuredContent にも載せる（構造化された結果を読めるクライアント向け）。
// structuredContent は text を JSON.parse したもの＝ text と必ず同じ値（undefined の除去や Date の文字列化も同じ）。
// outputSchema は宣言しない: SDK（@modelcontextprotocol/server v2）は outputSchema があるときだけ
// structuredContent を検証し、合わなければ tools/call をエラーにするため、全出力が型に合うと
// 検査で示せるまでは宣言しない。outputSchema が無ければ、オブジェクトの structuredContent は無加工で送られる。
const isPlainObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
function asText(obj) {
  const text = JSON.stringify(obj, null, 2);
  const result = { content: [{ type: 'text', text }] };
  if (isPlainObject(obj)) result.structuredContent = JSON.parse(text);
  return result;
}

// 社内利用の計測（tools-strategy.md KPI 5）。環境変数を設定したときだけローカルJSONLに追記する
// （opt-in・未設定なら一切記録しない）。ネットワーク送信は一切しない。
// 集計は FirstCHOps 側 scripts/tools/tools-usage-report.py。計測失敗でツール本体は止めない。
const USAGE_LOG = process.env.FIRSTCH_TOOLS_USAGE_LOG; // 未設定なら記録しない（opt-in）
const logUsage = (tool) =>
  USAGE_LOG
    ? appendFile(USAGE_LOG, JSON.stringify({ ts: new Date().toISOString(), tool, source: 'mcp' }) + '\n').catch(() => {})
    : Promise.resolve();

// ---------------------------------------------------------------------------
// apps.first-ch.com の API を呼ぶツール（app_*）。定義表と HTTP 呼び出しは apps.mjs に置き、
// ここではまとめて登録するだけにする。他のツールと違い入力を apps.first-ch.com へ送るので、
// openWorldHint: true を付ける（端末のファイルは書き換えないので readOnlyHint: true のまま）。
// ---------------------------------------------------------------------------
// 既定では登録しない（端末内で完結するツールだけを出す）。入力を外へ送るツールは、利用者が
// FIRSTCH_ENABLE_APPS=1 で明示的に有効にしたときだけ出す（「既定では外部へ通信しない」を崩さないため・2026-10-21）
const APPS_ENABLED = /^(1|true|yes|on)$/i.test(process.env.FIRSTCH_ENABLE_APPS ?? '');
// ツールセットに apps を書いただけでは有効にしない（外部への通信は FIRSTCH_ENABLE_APPS=1 でだけ開く）
if (SELECTED_TOOLSETS?.has('apps') && !APPS_ENABLED) {
  console.error('[firstch-tools] FIRSTCH_TOOLSETS の apps は FIRSTCH_ENABLE_APPS=1 のときだけ有効です（app_* は登録しません）');
}
for (const def of APPS_ENABLED ? APP_TOOLS : []) {
  OPEN_WORLD.add(def.name);
  registerTool(
    def.name,
    { title: def.title, description: def.description, inputSchema: def.inputSchema },
    async (args) => {
      await logUsage(def.name);
      return asText(await callAppTool(def, args, { version }));
    },
  );
}

registerTool(
  'contrast_check',
  {
    title: 'WCAGコントラスト比チェック',
    description:
      '文字色と背景色のWCAG 2.1コントラスト比を計算し、AA/AAA基準（通常/大テキスト・UI部品）の合否を返す。' +
      'Webデザインの配色検証・アクセシビリティチェックに使う。',
    inputSchema: {
      fg: z.string().describe('文字色（hex。例: #333333 / 333 / fff）'),
      bg: z.string().describe('背景色（hex。例: #ffffff）'),
    },
  },
  async ({ fg, bg }) => {
    await logUsage('contrast_check');
    return asText(contrastCheck(fg, bg));
  },
);

registerTool(
  'count_chars',
  {
    title: '文字数カウント（Xウェイト対応）',
    description:
      '日本語テキストの文字数（書記素単位）・全角/半角内訳・行数と、X(Twitter)の投稿ウェイト' +
      '（全角=2・半角=1・URL=一律23・絵文字の塊=2、上限280）を返す。X のウェイトは tools.first-ch.com/x-length/ と同一の計算' +
      '（NFC 正規化・example.com のようなスキーム無しのURLも23・メンション/ハッシュタグは普通の文字として数える）。' +
      'SNS投稿や文字数制限のあるフォーム入力の検証に使う。',
    inputSchema: {
      text: z.string().describe('カウント対象のテキスト'),
    },
  },
  async ({ text }) => {
    await logUsage('count_chars');
    return asText(countChars(text));
  },
);

registerTool(
  'webp_convert',
  {
    title: '画像→WebP変換',
    description:
      'PNG/JPEG画像ファイルをWebPへ変換して保存する。エンコーダは tools.first-ch.com/webp/ と同一の' +
      'libwebp WASM（品質既定80）。Web制作の画像最適化・納品前の軽量化に使う。' +
      '入力は絶対パス。出力先を省略すると入力と同じ場所に拡張子.webpで保存する。',
    inputSchema: {
      paths: z.array(z.string()).min(1).describe('変換するPNG/JPEGファイルの絶対パスの配列'),
      quality: z.number().int().min(1).max(100).optional().describe('品質1-100（既定80）'),
      outputDir: z.string().optional().describe('出力先ディレクトリ（省略時は各入力と同じ場所）'),
    },
  },
  async ({ paths, quality, outputDir, overwrite }) => {
    await logUsage('webp_convert');
    // 全件の入力・出力を先に検査し、1件でも許可外なら全体を拒否する（webp.mjs）
    return asText(await convertPathsToWebp(paths, { quality, outputDir, overwrite }));
  },
);

registerTool(
  'jsonld_generate',
  {
    title: 'JSON-LD構造化データ生成',
    description:
      'schema.org準拠のJSON-LD構造化データを生成する（tools.first-ch.com/jsonld/ と同一ロジック）。' +
      '対応タイプ: organization（会社情報）/ faqpage（よくある質問）/ service（提供サービス）/ breadcrumb（パンくず）。' +
      '空の項目は出力から自動で省略される。返り値は json オブジェクトと <script> スニペット。',
    inputSchema: {
      type: z.enum(['organization', 'faqpage', 'service', 'breadcrumb']).describe('スキーマタイプ'),
      organization: z
        .object({
          name: z.string().optional(),
          alternateName: z.string().optional(),
          url: z.string().optional(),
          logo: z.string().optional(),
          description: z.string().optional(),
          sameAs: z.array(z.string()).optional().describe('SNS・外部プロフィールURL'),
        })
        .optional()
        .describe('type=organization のときの項目'),
      faq: z
        .array(z.object({ q: z.string().describe('質問'), a: z.string().describe('回答') }))
        .optional()
        .describe('type=faqpage のときのQ&Aリスト'),
      service: z
        .object({
          name: z.string().optional(),
          serviceType: z.string().optional(),
          description: z.string().optional(),
          url: z.string().optional(),
          areaServed: z.string().optional(),
          providerName: z.string().optional(),
          providerUrl: z.string().optional(),
        })
        .optional()
        .describe('type=service のときの項目'),
      breadcrumb: z
        .array(z.object({ name: z.string(), url: z.string().optional().describe('最下層（現在ページ）は省略可') }))
        .optional()
        .describe('type=breadcrumb のときの階層リスト（上から position 1,2,3…）'),
    },
  },
  async ({ type, organization, faq, service, breadcrumb }) => {
    await logUsage('jsonld_generate');
    const fields = { organization, faqpage: { faq }, service, breadcrumb: { items: breadcrumb } }[type];
    return asText(buildJsonLd(type, fields || {}));
  },
);

registerTool(
  'llmstxt_generate',
  {
    title: 'llms.txt 生成・点検',
    description:
      '生成AI・AI検索にサイト概要を伝える llms.txt（llmstxt.org 提案フォーマット準拠）を生成する' +
      '（tools.first-ch.com/llms-txt/ と同一ロジック）。生成テキストをサイトのルート（/llms.txt）に設置して使う。' +
      'sections はいくつでも渡せる（順に出力・"Optional" という見出しは仕様上「短い文脈では省いてよいリンク」の意味）。' +
      '0.66.0 からの挙動: タイトルの [ ] \\ と改行、URL の空白（全角を含む）・括弧・<>"\\ は置き換えて出力し、javascript: などの URL・http(s) なのに読めない URL・タイトルや URL の無い行・同じ URL の2つ目以降は出力から外して warnings（section・row・code・level・dropped・message）で知らせる。相対 URL（/a・docs/a.md）・mailto: などは従来どおり出力し、注意だけ返す。notes の行頭の # と文の直後の === / --- は見出しにならないよう \\ を付ける（コードブロックの中は除く）。返り値に stats（セクション数・リンク数）と warnings を足した（text は従来どおり）。' +
      'importText に sitemap.xml の中身か URL の一覧（1行1URL・「URL<TAB>題名」・「- [題名](URL)」）を渡すと行を足す（題名が無ければパスから仮に作る。importSection の見出しへ・importByPath:true でパスの1階層目ごとに分ける）。sitemapindex を渡すと生成せず children（子の sitemap の URL）を返す。sitemap を取りに行くことはしない。' +
      'mode="lint"（または siteName なしで text を渡す）は既存の llms.txt を点検し、H1 の有無・要約の位置・本文の見出し・H2 とリンクの行の形・URL の形と重複・空のセクションなどを issues（line・level・code・message）で返す。spec は読み取った内容（generate にそのまま渡せる）。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      mode: z.enum(['generate', 'lint']).optional().describe('処理の種類（省略時は siteName なしで text があれば lint、それ以外は generate）'),
      siteName: z.string().optional().describe('サイト名（H1になる）。mode=generate では必須（無いとエラー）。mode=lint では使わない'),
      summary: z.string().optional().describe('サイト概要（引用ブロックになる・改行可）'),
      notes: z.string().optional().describe('補足説明（自由記述の段落。行頭の # などは見出しにならないよう逃がす）'),
      sections: z
        .array(
          z.object({
            title: z.string().describe('セクション見出し（例: Docs / Blog / Optional）'),
            links: z.array(
              z.object({
                title: z.string().describe('ページタイトル'),
                url: z.string().describe('ページURL（https:// から推奨）'),
                note: z.string().optional().describe('1行説明'),
              }),
            ),
          }),
        )
        .optional()
        .describe('リンクセクション（いくつでも・順に出力される）'),
      importText: z.string().optional().describe('sitemap.xml の中身か URL の一覧。行にしてセクションへ足す（2000件まで）'),
      importSection: z.string().optional().describe('importText の行を入れるセクションの見出し（既定は sections の最初。大文字・小文字を問わず同じ見出しがあればそこへ、無ければ作る。optional は Optional に揃える）'),
      importByPath: z.boolean().optional().describe('true でパスの1階層目（/blog/ など）が同じページが2件以上ある階層を別のセクションにする'),
      text: z.string().optional().describe('mode=lint で点検する llms.txt の中身（siteName と一緒に渡して mode を省くと generate になり、text は使わず notice で知らせる）'),
      lang: z.enum(['ja', 'en']).optional().describe("message の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('llmstxt_generate');
    return asText(llmsTxtTool(opts));
  },
);

registerTool(
  'encoding_convert',
  {
    title: '文字コード・改行コード変換',
    description:
      'CSV/テキストの文字コード（UTF-8 / Shift_JIS）・BOM有無・改行コード（CRLF/LF/CR）を判定し、UTF-8へ変換する。' +
      '顧客から受け取ったCSVの文字化け調査、フォーム取り込みデータの前処理、' +
      'リポジトリ内ファイルの改行コード事故（CRLFがLFに書き換わる等）の確認に使う。' +
      'mode=analyze なら判定のみ、mode=convert なら変換後のテキストとbase64を返す。',
    inputSchema: {
      base64: z.string().optional().describe('対象ファイルの内容（base64）。テキストを直接渡す場合は text を使う（どちらか必須）'),
      text: z.string().optional().describe('base64の代わりにテキストを直接渡す場合（UTF-8として扱う）'),
      mode: z.enum(['analyze', 'convert']).optional().describe('既定 analyze。convert で変換結果を返す'),
      encoding: z.enum(['utf-8', 'shift_jis']).optional().describe('入力の文字コード。省略時は自動判定'),
      newline: z.enum(['LF', 'CRLF', 'CR']).optional().describe('変換後の改行コード（mode=convert のとき）'),
      bom: z.boolean().optional().describe('変換後にUTF-8 BOMを付けるか（既定 false）'),
    },
  },
  async ({ base64, text, mode, encoding, newline, bom }) => {
    await logUsage('encoding_convert');
    if (!base64 && text === undefined) throw new Error('base64 か text のどちらかが必要です');
    const bytes = base64
      ? Uint8Array.from(Buffer.from(base64, 'base64'))
      : new TextEncoder().encode(text);
    if (mode === 'convert') return asText(convertEncoding(bytes, { encoding, newline, bom }));
    const { text: _drop, ...info } = analyzeEncoding(bytes, encoding);
    return asText(info);
  },
);

registerTool(
  'marp_render',
  {
    title: 'Marp Markdown→スライド レンダリング',
    description:
      'Marp Markdown をスライドへレンダリングし、HTML（テーマCSSをインラインした自己完結ファイル）や PDF を書き出す。' +
      'AIが生成したスライド用Markdownをそのまま渡せば描画まで完結する（社内の marp ビルドの定型化・顧客配布資料の生成に使う）。' +
      '和文テーマ firstch（紙/墨/朱・IBM Plex Sans JP が入っていれば使う）を同梱し、既定テーマにする。' +
      'Markdown 側の Marp フロントマター（例: theme:/paginate:/size:/`<!-- _class: lead -->`）はそのまま効く。' +
      'PDF はローカルの Chrome/Chromium を headless で呼び出して生成する（未検出なら HTML のみ返し理由を添える。' +
      '環境変数 MARP_CHROME_PATH で実行ファイルを明示可）。' +
      '既定では外部へ通信しない（Webフォントを読まず、絵文字は文字のまま、組み込みテーマの外部フォント @import は取り除き、' +
      'PDF を作る Chrome も外部への通信を止めて起動する）。Markdown が参照する外部の画像・CSS を PDF に入れたいときだけ allowRemote: true を渡す。' +
      '出力した HTML を利用者がブラウザで開いたときは、Markdown に書いた外部画像をそのブラウザが読み込む。' +
      'ファイルを書き出す（outputPath・inputPath と同じ場所、どちらも無ければ OS の一時ディレクトリ下の firstch-tools-mcp/）。' +
      '同名のファイルがあれば上書きせずエラーにする（上書きは overwrite: true）。書き出したファイルは消さない。',
    inputSchema: {
      markdown: z.string().optional().describe('Marp Markdown 本文（inputPath と排他・どちらか必須）'),
      inputPath: z.string().optional().describe('Markdownファイルの絶対パス（markdown 未指定時に読み込む）'),
      theme: z
        .enum(['firstch', 'default', 'gaia', 'uncover'])
        .optional()
        .describe('既定テーマ（既定 firstch＝和文）。Markdown内の theme 指示が優先される'),
      formats: z
        .array(z.enum(['html', 'pdf']))
        .optional()
        .describe("出力フォーマット（既定 ['html']）。['html','pdf'] で両方"),
      outputPath: z
        .string()
        .optional()
        .describe('出力ファイルのベースパス（拡張子は自動。省略時は inputPath 準拠、無ければ一時ディレクトリ）'),
      title: z.string().optional().describe('HTML の <title>（既定 "Marp slides"）'),
      allowRemote: z
        .boolean()
        .optional()
        .describe('Markdown が参照する外部の画像・CSS を読み込むか（既定 false＝外部へ通信しない）'),
    },
  },
  async ({ markdown, inputPath, theme, formats, outputPath, title, overwrite, allowRemote }) => {
    await logUsage('marp_render');
    let md = markdown;
    let outBase = outputPath;
    let docTitle = title;
    let baseDir; // 相対パスの画像の基準（inputPath から読むときはその場所）
    if ((md === undefined || md === '') && inputPath) {
      const { basename, extname, dirname } = await import('node:path');
      md = await readGuarded(inputPath, 'utf8');
      baseDir = dirname(inputPath);
      if (!outBase) outBase = inputPath; // 既定は入力と同じ場所・同名
      if (!docTitle) docTitle = basename(inputPath, extname(inputPath));
    }
    if (md === undefined || md === '') throw new Error('markdown か inputPath のどちらかが必要です');
    return asText(await renderMarp(md, { theme, formats, outputPath: outBase, title: docTitle, overwrite, allowRemote, baseDir }));
  },
);

registerTool(
  'testdata_generate',
  {
    title: 'テストデータ生成（ダミーCSV/JSON/Excel・境界値テキスト）',
    description:
      'フォーム入力テスト・CSV取り込みテスト用のダミーデータを生成する。' +
      'mode=records（既定）は氏名・フリガナ・住所・郵便番号・メール・電話番号などをCSV/TSV/JSON/XLSXで返し、' +
      '文字コード（UTF-8 / Shift_JIS）・BOM・改行コード（LF/CRLF）を指定できる。' +
      'format=xlsx は Excel の .xlsx ファイル（バイナリ）を base64 で返す。outputPath を併せて渡すとファイルに書き出せる。' +
      'mode=text は maxlength の境界値テスト用に、指定文字種で n-1 / n / n+1 文字ちょうどの文字列を返す。' +
      '生成データはすべて架空（メールは RFC 2606 の example.com 系）。seed を渡すと同じデータを再現できる。',
    inputSchema: {
      mode: z.enum(['records', 'text']).optional().describe('既定 records。text は文字種・境界値テキスト'),
      rows: z.number().int().min(1).max(1000).optional().describe('行数（既定10・最大1000）'),
      fields: z
        .array(z.enum(FIELDS))
        .optional()
        .describe(`出力する列（既定: ${DEFAULT_FIELDS.join(',')}）。locale=en では name_kana / name_romaji は空になる`),
      format: z.enum(['csv', 'tsv', 'json', 'xlsx']).optional().describe('出力形式（既定 csv）。xlsx は Excel ファイルを base64 で返す'),
      locale: z.enum(['ja', 'en']).optional().describe('データの言語（既定 ja。氏名・住所・電話番号の体系が変わる）'),
      encoding: z.enum(['utf-8', 'shift_jis']).optional().describe('文字コード（既定 utf-8）。shift_jis のときは base64 も返す。xlsx では無視される'),
      newline: z.enum(['LF', 'CRLF']).optional().describe('改行コード（既定 LF）。xlsx では無視される'),
      bom: z.boolean().optional().describe('UTF-8 BOMを付けるか（既定 false・Excelで開くCSV向け）。xlsx では無視される'),
      header: z.boolean().optional().describe('ヘッダー行を付けるか（既定 true・csv/tsv/xlsxのみ）'),
      seed: z.string().optional().describe('乱数シード。同じ値なら常に同じデータを生成する（省略時はランダム）'),
      preset: z.enum(PRESETS).optional().describe('mode=text の文字種（既定 mixed）'),
      length: z.number().int().min(1).max(10000).optional().describe('mode=text の文字数N（既定20・最大10000）'),
      outputPath: z.string().optional().describe('指定するとその絶対パスへファイルとして書き出す（mode=records のみ・format=xlsx では実質必須）'),
    },
  },
  async (opts) => {
    await logUsage('testdata_generate');
    const { _bytes, ...result } = generateTestData(opts);
    if (opts.outputPath && result.mode === 'records') {
      await writeOutput(opts.outputPath, _bytes, { overwrite: opts.overwrite });
      result.output = opts.outputPath;
      // ファイルに書けたなら base64 は重複した重い情報でしかない
      delete result.base64;
    }
    return asText(result);
  },
);

registerTool(
  'diff_check',
  {
    title: 'テキスト・コード差分チェック',
    description:
      '2つのテキスト（またはファイル）を比較し、追加・削除・変更の件数と unified diff（.patch）を返す' +
      '（tools.first-ch.com/diff/ と同一ロジック）。原稿の推敲差分の確認、コード修正のレビュー、' +
      '設定ファイルの比較、AIが書き換えた文章の変更点の抽出に使う。' +
      '行の対応づけは patience diff（両方に1回だけ現れる行をアンカーに分割）＋アンカーの取れない範囲だけ Myers。' +
      'format=blocks / both では、変更行のペアを語単位（英数字はひとかたまり・和文は1文字ずつ）で比較した ' +
      'changed_parts も返すため、「どの語が変わったか」まで取れる。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      a: z.string().optional().describe('変更前のテキスト（pathA と排他・どちらか必須）'),
      b: z.string().optional().describe('変更後のテキスト（pathB と排他・どちらか必須）'),
      pathA: z.string().optional().describe('変更前ファイルの絶対パス（a 未指定時に読み込む・UTF-8）'),
      pathB: z.string().optional().describe('変更後ファイルの絶対パス（b 未指定時に読み込む・UTF-8）'),
      format: z
        .enum(['unified', 'blocks', 'both'])
        .optional()
        .describe('既定 unified。blocks は変更ブロックの配列、both は両方'),
      context: z.number().int().min(0).max(100).optional().describe('unified diff の前後コンテキスト行数（既定3）'),
      ignoreWhitespace: z.boolean().optional().describe('空白の違いを無視するか（既定 false）'),
      ignoreCase: z.boolean().optional().describe('大文字・小文字の違いを無視するか（既定 false）'),
      words: z.boolean().optional().describe('語単位の変更点も求めるか（既定 true・format=blocks/both で返る）'),
    },
  },
  async ({ a, b, pathA, pathB, format, context, ignoreWhitespace, ignoreCase, words }) => {
    await logUsage('diff_check');
    let textA = a;
    let textB = b;
    if (textA === undefined && pathA) {
      textA = await readGuarded(pathA, 'utf8');
    }
    if (textB === undefined && pathB) {
      textB = await readGuarded(pathB, 'utf8');
    }
    if (textA === undefined || textB === undefined) {
      throw new Error('a/b（テキスト）か pathA/pathB（ファイルパス）で、両側の入力を渡してください');
    }
    return asText(
      diffCheck(textA, textB, {
        format,
        context,
        ignoreWhitespace,
        ignoreCase,
        words,
        nameA: pathA || 'a',
        nameB: pathB || 'b',
      }),
    );
  },
);

registerTool(
  'cron_explain',
  {
    title: 'Cron式の解説＋次回発火日時',
    description:
      'Cron式（例: */15 * * * *）を人間向けの文へ読み下し、次回からの発火日時を返す' +
      '（tools.first-ch.com/cron/ と同一ロジック）。バッチ・CI・スケジューラの設定レビュー、' +
      '「この式は結局いつ動くのか」の確認、書き間違いの検出に使う。解釈は Vixie cron（crontab(5)）準拠で、' +
      '範囲・ステップ・列挙・JAN-DEC / SUN-SAT の名前・@daily 等の省略記法に対応し、6フィールドのときは先頭を秒として扱う。' +
      '「日」と「曜日」の両方が指定されたときの OR 解釈、範囲を割り切らない */n、存在しない日付（2月30日など）は warnings で知らせる。' +
      '発火日時はタイムゾーンの壁時計上で求めてから実時刻へ戻すため、夏時間のある地域でもずれない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      expression: z.string().describe('Cron式（5フィールド「分 時 日 月 曜日」/ 秒付き6フィールド / @daily 等）'),
      timeZone: z
        .string()
        .optional()
        .describe('発火日時を求めるタイムゾーン（IANA名。既定 UTC。例: Asia/Tokyo）'),
      count: z.number().int().min(1).max(100).optional().describe('返す発火日時の件数（既定5・最大100）'),
      from: z.string().optional().describe('この日時より後を探す（ISO8601。既定は現在時刻）'),
    },
  },
  async ({ expression, timeZone, count, from }) => {
    await logUsage('cron_explain');
    return asText(cronExplain(expression, { timeZone, count, from }));
  },
);

registerTool(
  'base64_encode',
  {
    title: 'Base64 / Data URI エンコード・デコード',
    description:
      'テキストやファイルを Base64・data URI へ変換し、そのまま貼れる HTML <img> / CSS background-image の' +
      'スニペットも返す（tools.first-ch.com/base64/ と同一ロジック）。mode="decode" では Base64 や data URI を' +
      '元のバイト列へ戻し、outputPath を渡せばファイルとして書き出す。' +
      'アイコンやSVGのCSS埋め込み、メールHTML用の画像インライン化、APIやJWTで受け取ったBase64の中身の確認、' +
      'ログに出てきたdata URIの復元に使う。' +
      'SVGは base64（必ず約1.33倍になる）よりパーセントエンコードの方が小さいため両方の長さを返して短い方を既定にし、' +
      '& " < > # % と空白・非ASCIIを必ずエスケープするのでHTML属性にもCSSの url("…") にもそのまま貼れる。' +
      'デコードは標準/URLセーフのどちらでも、空白・改行混じりでも、パディングが欠けていても読み取り、' +
      'data URI が名乗るMIMEタイプより実際のマジックナンバー（PNG/JPEG/GIF/WebP/ico/PDF/zip/woff/woff2/SVG）から' +
      '判定した種類を優先する。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      mode: z.enum(['encode', 'decode']).optional().describe('既定 encode。decode は base64 を元のバイト列へ戻す'),
      text: z.string().optional().describe('encode: 変換するテキスト（UTF-8として符号化する。path と排他）'),
      path: z.string().optional().describe('encode: 変換するファイルの絶対パス（text と排他）'),
      base64: z.string().optional().describe('decode: Base64本体、または data:…;base64,… の全体'),
      outputPath: z.string().optional().describe('decode: 復元したバイト列を書き出す絶対パス（指定すると base64 は返さない）'),
      urlSafe: z.boolean().optional().describe('encode: URLセーフ（+/ を -_ に・パディング無し）にするか（既定 false）'),
      wrap: z.number().int().min(1).max(998).optional().describe('encode: n桁ごとに改行する（MIMEは76）'),
      dataUri: z.boolean().optional().describe('encode: data URI も返すか（path 指定時は常に返す）'),
      mimeType: z.string().optional().describe('encode: data URI のMIMEタイプ（未指定なら中身から判定）'),
      snippets: z.boolean().optional().describe('encode: HTML <img> / CSS background-image のスニペットも返すか（画像のみ）'),
    },
  },
  async (opts) => {
    await logUsage('base64_encode');
    return asText(await base64Convert(opts));
  },
);

registerTool(
  'url_params',
  {
    title: 'URLパラメータの分解・編集・再構築',
    description:
      'URLのクエリ文字列をキーと値へ分解し、編集・追加・削除・並べ替えをして再構築する' +
      '（tools.first-ch.com/url/ と同一ロジック）。UTMタグの付与、gclid等のクリックIDの一括削除、' +
      '文字列単体のURLエンコード/デコード（mode="encode" / "decode"）もできる。' +
      'リダイレクトURLやAPI引数の中身の確認、計測用URLの作成、共有前のクエリの掃除に使う。' +
      '値はデコードして返し（%XX を元の文字へ、+ を半角スペースへ）、編集していないパラメータは' +
      '生の文字列のまま書き戻すため、何も指定しなければ再構築後のURLは入力と1バイトも変わらない' +
      '（署名付きURLを通しても壊れない）。reencode=true で全体を encodeURIComponent の規則へ正規化する。' +
      '重複キー・未エンコードのスペースや非ASCII・壊れた %XX・+ のスペース解釈・UTM値の大文字混在や' +
      'source/mediumの片落ち・URL内のパスワード・トークンらしきキー・2000文字超を warnings で知らせる。' +
      '相対パスや壊れたパーセントエンコードでも例外にせず、読める範囲まで分解する。' +
      '完全ローカル処理・ネットワーク送信なし（URLへのアクセスは行わない）。',
    inputSchema: {
      url: z.string().optional().describe('mode="parse": 分解するURL（相対パス・部分的なURLも可）'),
      mode: z
        .enum(['parse', 'encode', 'decode'])
        .optional()
        .describe('既定 parse。encode/decode は url ではなく text を対象にする'),
      text: z.string().optional().describe('mode="encode"/"decode": 対象の文字列'),
      scheme: z
        .enum(['component', 'uri', 'form'])
        .optional()
        .describe('encode/decode の方式（既定 component=encodeURIComponent / uri=encodeURI / form=スペースを +）'),
      set: z.record(z.string(), z.string()).optional().describe('parse: 追加・上書きするパラメータ（値が空文字なら削除）'),
      remove: z.array(z.string()).optional().describe('parse: 削除するパラメータ名（大文字小文字を無視）'),
      utm: z
        .record(z.string())
        .optional()
        .describe('parse: UTMタグ。source / medium / campaign / content / term / id（utm_ 付きでも可）'),
      removeTracking: z.boolean().optional().describe('parse: gclid・fbclid 等のクリックIDを一括削除する'),
      sort: z.boolean().optional().describe('parse: パラメータを名前順に並べ替える'),
      reencode: z.boolean().optional().describe('parse: 全パラメータを encodeURIComponent の規則で書き直す'),
      spaceAsPlus: z.boolean().optional().describe('parse: 新たにエンコードする値のスペースを %20 ではなく + にする'),
    },
  },
  async (opts) => {
    await logUsage('url_params');
    return asText(urlParams(opts));
  },
);

registerTool(
  'html_escape',
  {
    title: 'HTML特殊文字のエスケープ・エンティティのデコード',
    description:
      'テキスト中の < > & " \' をHTMLエンティティへ変換し、逆に &amp; &#39; &#x3042; などの文字参照を' +
      '元の文字へ戻す（tools.first-ch.com/html-escape/ と同一ロジック）。' +
      '記事やコード例へHTMLをそのまま載せる、テンプレートへ差し込む値を安全にする、' +
      'スクレイピングやAPIで受け取ったエンティティ混じりのテキストを読める形に戻す、といった用途に使う。' +
      'エスケープは & を最初に処理するため何度実行しても二重エスケープにならず、' +
      '名前付き参照と数値文字参照（10進・16進）を切り替えられる。' +
      'デコードはHTML 4.01の名前付き文字参照252個すべてと10進/16進に対応し、' +
      '知らない名前や範囲外の数値は推測で変換せずそのまま残して notes で知らせる。' +
      '&#128; のようなC1領域の数値参照はHTML仕様どおり Windows-1252 の文字（€）へ読み替える。' +
      'すでにエスケープ済みの入力・裸の &・セミコロンで閉じていない参照・ノーブレークスペース(U+00A0)の' +
      '混入も notes で指摘する。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      mode: z.enum(['escape', 'unescape']).optional().describe('既定 escape。unescape はエンティティを元の文字へ戻す'),
      text: z.string().optional().describe('対象のテキスト（path と排他）'),
      path: z.string().optional().describe('対象ファイルの絶対パス（UTF-8として読む。text と排他）'),
      outputPath: z.string().optional().describe('結果を書き出す絶対パス（指定すると text は返さない）'),
      quotes: z.boolean().optional().describe('escape: " と \' も変換するか（既定 true。属性値へ入れるなら必須）'),
      apos: z.boolean().optional().describe("escape: ' を &apos; にするか（既定 false=&#39;。&apos; はHTML 4.01に無い）"),
      numeric: z.boolean().optional().describe('escape: 名前ではなく数値文字参照（&#38; 形式）で出力するか（既定 false）'),
      nonAscii: z
        .enum(['none', 'named', 'decimal', 'hex'])
        .optional()
        .describe('escape: 非ASCII文字の扱い（既定 none。文字コードが伝わらない経路へ渡すなら decimal/hex）'),
    },
  },
  async (opts) => {
    await logUsage('html_escape');
    return asText(await htmlEscape(opts));
  },
);

// JSON ⇄ YAML は「入力の形式」ごとに別ツールにしている（direction を間違えると
// 何も変換されないまま返ってしまうため、名前で向きが決まる方が誤用しにくい）。
const JSON_YAML_SHARED =
  '変換は完全ローカル処理・ネットワーク送信なし。text か path のどちらか一方を渡す。' +
  'outputPath を渡すとファイルへ書き出す（本文は返さない）。' +
  '構文エラーのときは「何行何桁・原因・直し方」と、その前後2行の抜き出しをエラーとして返すので、' +
  '設定ファイルの構文チェックにも使える。' +
  '読み替えで意味が変わる箇所は notes で知らせる（キーの重複＝後が勝つ・2の53乗を超える整数の桁落ちなど）。';

registerTool(
  'json_to_yaml',
  {
    title: 'JSON → YAML 変換・整形',
    description:
      'JSONをYAMLへ変換して整形する（tools.first-ch.com/json-yaml/ と同一ロジック）。' +
      'APIレスポンスやテンプレートの出力を docker-compose・GitHub Actions・Kubernetes マニフェストのような' +
      '設定ファイルへ写すときに使う。インデント幅・引用符の付け方・null の書き方・複数行文字列を' +
      'ブロックスカラー（|）で書くか・キーを名前順に並べるか・先頭に --- を付けるかを選べる。' +
      '別の型に読まれうる文字列（yes / no / on / off / 0755 / 12:30 / 2026-08-12 / 数値に見える文字列）、' +
      '前後に空白がある文字列、- や * や # で始まる文字列は自動で引用符を付けるので、' +
      'YAML 1.1 のパーサ（PyYAMLなど）に渡しても意味が変わらない。' +
      '改行を含む文字列は | のブロック表記にし、行末の空白など復元できない形のときだけ "…" に倒す。' +
      'コメント・末尾カンマ・シングルクォート・引用符なしのキーを含むJSON（tsconfig.json など）も' +
      '読み取って変換し、JSONとしては不正であることを notes で知らせる（relaxed=false で厳密に拒否できる）。' +
      JSON_YAML_SHARED,
    inputSchema: {
      text: z.string().optional().describe('変換するJSON（path と排他）'),
      path: z.string().optional().describe('変換するJSONファイルの絶対パス（UTF-8として読む。text と排他）'),
      outputPath: z.string().optional().describe('YAMLを書き出す絶対パス（指定すると text は返さない）'),
      indent: z.number().int().min(1).max(8).optional().describe('YAMLのインデント幅（既定2）'),
      quote: z
        .enum(['auto', 'single', 'double'])
        .optional()
        .describe("引用符の付け方（既定 auto=必要なときだけ / single='…' / double=\"…\"）"),
      nullStyle: z.enum(['null', 'tilde', 'empty']).optional().describe('null の書き方（既定 null / tilde=~ / empty=空欄）'),
      block: z.boolean().optional().describe('改行を含む文字列を | のブロック表記で書くか（既定 true）'),
      sortKeys: z.boolean().optional().describe('キーを名前順に並べるか（既定 false=入力の順）'),
      docStart: z.boolean().optional().describe('先頭に --- を付けるか（既定 false）'),
      relaxed: z.boolean().optional().describe('コメント・末尾カンマ等を含むJSONも読むか（既定 true）'),
    },
  },
  async (opts) => {
    await logUsage('json_to_yaml');
    return asText(await jsonToYaml(opts));
  },
);

registerTool(
  'yaml_to_json',
  {
    title: 'YAML → JSON 変換・構文チェック',
    description:
      'YAMLをJSONへ変換する（tools.first-ch.com/json-yaml/ と同一ロジック）。' +
      'docker-compose・GitHub Actions・Kubernetes マニフェスト・CIの設定を、プログラムから扱える形へ' +
      '読み替えるときや、構文の妥当性を確かめるときに使う。インデント2/4/タブ/1行（indent=0）を選べ、' +
      'キーの並べ替えと非ASCII文字の \\uXXXX 化もできる。' +
      '複数ドキュメント（--- 区切り）はJSONの配列1つにまとめ、アンカー &名前 / エイリアス *名前 /' +
      'マージキー << は展開する（JSONに参照の仕組みが無いため。展開したことは notes で知らせる）。' +
      'スカラーの解釈は YAML 1.2 core schema に従うので yes / no / on / off / NO は文字列のままだが、' +
      'YAML 1.1 のパーサでは真偽値になる値、0755（10進の755になる）、12:30（60進数の750になる）、' +
      '日付に見える値は notes で知らせる。' +
      '対応: ブロックマップ/シーケンス・フロー表記 [] {}・引用スカラー（複数行・エスケープ）・' +
      'ブロックスカラー | > と chomping - + と明示インデント・タグ（!!str !!int !!float !!bool !!null !!binary）・コメント。' +
      '未対応は「? キー」の明示キー記法のみ。' +
      JSON_YAML_SHARED,
    inputSchema: {
      text: z.string().optional().describe('変換するYAML（path と排他）'),
      path: z.string().optional().describe('変換するYAMLファイルの絶対パス（UTF-8として読む。text と排他）'),
      outputPath: z.string().optional().describe('JSONを書き出す絶対パス（指定すると text は返さない）'),
      indent: z
        .union([z.number().int().min(0).max(8), z.literal('tab')])
        .optional()
        .describe('JSONのインデント（既定2 / 0=改行なしの1行 / "tab"=タブ）'),
      sortKeys: z.boolean().optional().describe('キーを名前順に並べるか（既定 false=入力の順）'),
      ascii: z.boolean().optional().describe('非ASCII文字を \\uXXXX へエスケープするか（既定 false）'),
    },
  },
  async (opts) => {
    await logUsage('yaml_to_json');
    return asText(await yamlToJson(opts));
  },
);

registerTool(
  'px_rem_convert',
  {
    title: 'px ⇄ rem / em 単位換算・CSSの一括変換',
    description:
      'CSSの長さの単位を px ⇄ rem / em / pt で換算する（tools.first-ch.com/px-rem/ と同一ロジック）。' +
      'value を渡すと1つの値の換算になり、px・rem・em・pt の値と、そのまま貼れる font-size の1行、' +
      'よく使うフォントサイズ（12〜64px）のスケール表を返す。' +
      'css か path を渡すとCSS全体の一括変換になり、px→rem（px2rem）のほか px2em / rem2px / em2px を選べる。' +
      'デザインカンプのpx指定をremへ直す、既存のスタイルシートをアクセシビリティのためにrem化する、' +
      'rem表記のCSSを実寸で確かめる、といった用途に使う。' +
      '一括変換ではコメント・文字列（content: "10px"）・url() の中身と、--size-16px のように' +
      '識別子の一部になっている数字は書き換えない。既定では minPx=2 で1pxの罫線を残し（remにすると' +
      '環境によって太さがばらつくため）、@media などアットルールの条件（ブレークポイント）も変換しない。' +
      'ルートは 62.5% のようなパーセントでも指定でき、その場合はブラウザ既定16pxに対する割合として読む。' +
      '割り切れない値は丸めたことを notes で知らせる。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      value: z
        .union([z.number(), z.string()])
        .optional()
        .describe('換算する1つの値（24 / "24px" / "1.5rem" のように単位を含めてもよい。css / path と排他）'),
      unit: z
        .enum(['px', 'rem', 'em', 'pt', '%'])
        .optional()
        .describe('value の単位（既定 px。value に単位を書いた場合はそちらが優先）'),
      css: z.string().optional().describe('一括変換するCSS（value / path と排他）'),
      path: z.string().optional().describe('一括変換するCSSファイルの絶対パス（UTF-8として読む。value / css と排他）'),
      outputPath: z.string().optional().describe('変換後のCSSを書き出す絶対パス（指定すると本文は返さない）'),
      direction: z
        .enum(['px2rem', 'px2em', 'rem2px', 'em2px'])
        .optional()
        .describe('一括変換の向き（既定 px2rem）'),
      root: z
        .union([z.number(), z.string()])
        .optional()
        .describe('ルート（html要素）のフォントサイズ px（既定16。"62.5%" のような指定も可）'),
      parent: z
        .union([z.number(), z.string()])
        .optional()
        .describe('親要素のフォントサイズ px（em の基準。既定は root と同じ）'),
      precision: z
        .union([z.number().int().min(0).max(6), z.literal('auto')])
        .optional()
        .describe('小数の桁（既定 auto=6桁まで見て末尾の0を落とす。数値を渡すとその桁で固定）'),
      minPx: z
        .number()
        .optional()
        .describe('一括変換で、換算後の絶対値がこの px 未満の値は変換しない（既定2＝1pxの罫線を残す。0で全部変換）'),
      zeroUnitless: z.boolean().optional().describe('0 を単位なしの 0 にするか（既定 true）'),
      skipMedia: z.boolean().optional().describe('@media などアットルールの条件を変換対象から外すか（既定 true）'),
      ignoreProps: z
        .array(z.string())
        .optional()
        .describe('変換しないプロパティ（前方一致。例 ["border","outline","box-shadow"]）'),
      scale: z.boolean().optional().describe('値の換算のときに12〜64pxのスケール表を返すか（既定 true）'),
    },
  },
  async (opts) => {
    await logUsage('px_rem_convert');
    return asText(await pxRemConvert(opts));
  },
);

registerTool(
  'color_convert',
  {
    title: 'カラーコード変換・アルファ透過計算',
    description:
      '色のコードを HEX / RGB / HSL / OKLCH で相互変換し、アルファ（透過度）付きの rgba() / hsla() / 8桁HEX を返す' +
      '（tools.first-ch.com/color/ と同一ロジック）。' +
      '入力は HEX（3/4/6/8桁）・rgb()・hsl()・hwb()・oklch()・oklab()・CSSの名前付き色（148色）・transparent を受け付け、' +
      '旧記法のカンマ区切りと新記法のスラッシュ区切り、角度の単位（deg / grad / rad / turn）も読む。' +
      'background を渡すと、透過色をその背景の上に重ねたときに実際に見える色（アルファ合成の結果）を flattened で返すので、' +
      'デザインカンプの半透明レイヤーを不透明なHEXへ置き換える用途に使える。' +
      'あわせて白文字・黒文字とのWCAG 2.1コントラスト比、アルファを刻んだ表（alpha_table）、' +
      '色相と彩度を保ったまま明度だけを50〜950の11段に振った明度パレット（palette）を返す。' +
      'sRGBで表現できないOKLCHは、RGBを切り詰めると色相がずれるため、明度と色相を保ったまま彩度だけを下げて収める。' +
      '完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      color: z
        .string()
        .describe('変換する色（"#c8501f" / "rgb(200 80 31)" / "hsl(17 73% 45%)" / "oklch(56% 0.16 41)" / "tomato" など）'),
      alpha: z
        .union([z.number(), z.string()])
        .optional()
        .describe('アルファ（0〜1・0〜100・"50%" のいずれか。指定すると color 側のアルファを上書きする）'),
      background: z
        .string()
        .optional()
        .describe('重ねる背景色（既定 #ffffff）。flattened と alpha_table の合成結果に使う'),
      syntax: z
        .enum(['modern', 'legacy'])
        .optional()
        .describe('rgb(200 80 31 / 50%) のモダン記法（既定）か、rgba(200, 80, 31, 0.5) の従来記法か'),
      uppercase: z.boolean().optional().describe('HEXを大文字で書き出すか（既定 false）'),
      alphaPercent: z.boolean().optional().describe('アルファをパーセントで書くか（既定 false＝0〜1）'),
      step: z.number().optional().describe('alpha_table の刻み（%・1〜50。既定10）'),
      alphaTable: z.boolean().optional().describe('アルファを刻んだ表を返すか（既定 true）'),
      palette: z.boolean().optional().describe('明度パレット（50〜950の11段）を返すか（既定 true）'),
    },
  },
  async (opts) => {
    await logUsage('color_convert');
    return asText(colorConvert(opts));
  },
);

registerTool(
  'hash_generate',
  {
    title: 'MD5 / SHA-1 / SHA-256 / SHA-384 / SHA-512 ハッシュ生成・照合',
    description:
      'テキストまたはファイルの MD5・SHA-1・SHA-256・SHA-384・SHA-512 ハッシュ値を一度に算出する' +
      '（tools.first-ch.com/hash/ と同一の仕様）。' +
      'ダウンロードしたファイルが配布元のチェックサムと一致するかの確認、変更の検出、' +
      'APIリクエストの署名計算の下ごしらえ、キャッシュキーの生成といった用途に使う。' +
      'expected に期待値を渡すと桁数から対象のアルゴリズムを判定して照合し、一致したかどうかを返す。' +
      'expected は `sha256sum` の出力（`<ハッシュ値>␣␣<ファイル名>`）・`SHA256 (file) = …`・' +
      '`sha256:` のような接頭辞付き・コロン区切りの16進・Base64 をそのまま渡せる。' +
      '出力は16進の小文字/大文字・Base64・base64url を選べる。' +
      'text は改行コード（lf / crlf）とUTF-8のBOMの有無を指定できるので、Windowsで作られたファイルの' +
      '値も再現できる（文字コードはUTF-8固定）。ファイルは大きくてもストリームで1パス処理する。' +
      'MD5とSHA-1は衝突耐性が破られており署名・改ざん検知には使えないこと、ハッシュ値をそのまま' +
      'パスワード保存に使ってはいけないこと（ソルト付きのbcrypt / scrypt / Argon2を使う）は notes で知らせる。' +
      '完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().optional().describe('ハッシュ値を計算するテキスト（path と排他）'),
      path: z.string().optional().describe('ハッシュ値を計算するファイルの絶対パス（text と排他）'),
      algorithms: z
        .array(z.enum(['md5', 'sha1', 'sha256', 'sha384', 'sha512']))
        .optional()
        .describe('算出するアルゴリズム（既定 ["md5","sha1","sha256","sha512"]）'),
      format: z
        .enum(['hex', 'HEX', 'base64', 'base64url'])
        .optional()
        .describe('出力の書式（既定 hex=16進の小文字 / HEX=16進の大文字 / base64 / base64url）'),
      newline: z
        .enum(['lf', 'crlf'])
        .optional()
        .describe('text の改行コード（既定 lf。Windowsのファイルと突き合わせるなら crlf。path には影響しない）'),
      bom: z.boolean().optional().describe('text の先頭にUTF-8のBOMを付けるか（既定 false。path には影響しない）'),
      expected: z.string().optional().describe('照合するハッシュ値（コマンドの出力をそのまま渡してよい）'),
    },
  },
  async (opts) => {
    await logUsage('hash_generate');
    return asText(await hashGenerate(opts));
  },
);

registerTool(
  'jwt_decode',
  {
    title: 'JWTのデコード・有効期限チェック・署名の検証',
    description:
      'JWT（JSON Web Token）をデコードしてヘッダーとペイロードを返し、有効期限（exp / nbf / iat）を判定する' +
      '（tools.first-ch.com/jwt/ と同一の仕様）。' +
      '開発中の認証トークンの中身の確認、「なぜ401になるのか」の切り分け、期限切れかどうかの判定に使う。' +
      'token は `Authorization: Bearer <token>` のヘッダー1行のまま渡してよい（前後の引用符・改行も除去する）。' +
      'key を渡すと署名も検証する: HS256/384/512 は共有鍵の文字列（keyEncoding で base64url / hex も可）、' +
      'RS・PS・ES・EdDSA は SPKI形式のPEM公開鍵、またはJWK / JWKS のJSON（JWKSはヘッダーの kid で自動的に選ぶ）。' +
      '秘密鍵・証明書・PKCS#1 を渡した場合は検証せず、正しい取り出し方を返す。' +
      'clockTolerance で時計のズレを秒単位で許容でき、now でUNIX秒の現在時刻を固定できる（再現テスト用）。' +
      'alg:none・署名なし・期限切れ・nbfが未来・expがミリ秒（Date.now()の入れ間違い）・有効期間が長すぎる・' +
      'ペイロードに秘密情報や個人情報が入っている、といった落とし穴は warnings で知らせる。' +
      '5セグメントのJWE（暗号化トークン）はヘッダーのみ返す（復号は行わない）。' +
      '完全ローカル処理・ネットワーク送信なし（JWKSの取得も行わないので、鍵は呼び出し側が渡す）。',
    inputSchema: {
      token: z.string().describe('デコードするJWT（`Authorization: Bearer …` の1行のままでも可）'),
      key: z
        .string()
        .optional()
        .describe('署名の検証に使う鍵。HS*は共有鍵の文字列、その他はPEM公開鍵かJWK / JWKSのJSON（省略すると検証しない）'),
      keyEncoding: z
        .enum(['utf8', 'base64url', 'base64', 'hex'])
        .optional()
        .describe('HS* の共有鍵の読み方（既定 utf8＝そのままの文字列）'),
      clockTolerance: z.number().optional().describe('許容する時計のズレ（秒。既定0）'),
      now: z.number().optional().describe('判定に使う現在時刻（UNIX秒。既定は実時刻）'),
    },
  },
  async (opts) => {
    await logUsage('jwt_decode');
    return asText(await jwtDecode(opts));
  },
);

registerTool(
  'user_agent_parse',
  {
    title: 'User-Agent文字列の解析とデバイス判定',
    description:
      'User-Agent文字列から、ブラウザ名とバージョン・レンダリングエンジン・OSとそのバージョン・' +
      'デバイス種別（desktop / mobile / tablet / tv / console / wearable / bot）・メーカーと機種・' +
      'CPUアーキテクチャを判定する（tools.first-ch.com/user-agent/ と同一の仕様）。' +
      'アクセスログの調査、問い合わせに付いてきたUAの読み解き、対応ブラウザの棚卸しに使う。' +
      'ua はアクセスログの行のまま渡してよい（先頭の `User-Agent:`・前後の引用符・末尾のカンマは除去する）。' +
      'uas に配列を渡すと複数件をまとめて解析し、ブラウザ・OS・デバイス種別の内訳を summary で返す。' +
      '判定は「より限定的なトークンから先に試す」順序で行う（Edg/ → OPR/ → Chrome/ → Safari/）。' +
      'Chrome・Edge・Opera はいずれも `Safari/` と `Chrome/` を名乗るため、部分一致では取り違える。' +
      'tokens でUA文字列をトークン単位に分解し、`Mozilla/5.0` や `KHTML, like Gecko` のような化石の意味を返す。' +
      'notes では「UAでは分からないこと」を知らせる: Chrome 110以降の削減済みUA（マイナー版は 0.0.0、' +
      'Androidの機種名は `K` に凍結）、macOSが常に 10.15.7 を名乗ること、Windows 10と11が区別できないこと、' +
      'iPadがMac版Safariと同じUAを送ること、アプリ内ブラウザ（LINE / Instagram / Facebook / Android WebView）、' +
      'そしてUAは誰でも名乗れるためアクセス制御の根拠にできないこと。' +
      'Googlebot・GPTBot・ClaudeBot などのクローラーや curl・python-requests のHTTPクライアントも判定する。' +
      '完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      ua: z.string().optional().describe('解析するUser-Agent文字列（`User-Agent:` 付きのログ1行のままでも可）'),
      uas: z
        .array(z.string())
        .optional()
        .describe('複数件をまとめて解析する場合のUA文字列の配列（内訳の集計 summary が付く。ua とは併用しない）'),
      includeTokens: z
        .boolean()
        .optional()
        .describe('uas で解析するときにトークン内訳を含めるか（既定: 20件以下なら含める）'),
    },
  },
  async (opts) => {
    await logUsage('user_agent_parse');
    return asText(userAgentParse(opts));
  },
);

registerTool(
  'uuid_generate',
  {
    title: 'UUID v4 / UUID v7 / ULID の一括生成',
    description:
      'UUID v4・UUID v7・ULID のいずれかを1〜100件まとめて生成する（tools.first-ch.com/uuid/ と同一の仕様）。' +
      'テストデータやマイグレーションの一意なIDの発行、DBのダミーレコード作成に使う。' +
      'UUID v4 は128bitのうち122bitが乱数（残る6bitがバージョン4とバリアント）で、順序を持たない。' +
      'ULID は26文字で、先頭10文字が生成時刻（UNIX時間のミリ秒・48bit）、後ろ16文字が乱数（80bit）。' +
      'UUID v7（RFC 9562）は先頭48bitが生成時刻（UNIX時間のミリ秒）で、残りが ver・var と74bitの乱数。' +
      'UUID と同じ36文字の形のまま時刻順に並ぶ。' +
      'v7 と ULID は時刻が先頭にあるため文字列の辞書順が生成順と一致し、IDから作成日時を読み戻せる' +
      '（DBの主キーにするとB+treeインデックスの断片化を避けやすい。ただし生成時刻は誰にでも読める）。' +
      '同一ミリ秒内に複数生成するときは、v7 は RFC 9562 §6.2 Method 2（乱数部を1〜2^32の乱数幅で進める）、' +
      'ULID は仕様の単調増加（monotonic・乱数部を+1）に従うため、' +
      '100件を一度に作っても順序が崩れない。' +
      '乱数は node:crypto の randomBytes（CSPRNG）で、Math.random は使わない。' +
      'format で出力の形（1行1件 / JSON配列 / カンマ区切り / SQLのINSERT向けの引用符付き）を、' +
      'uppercase・hyphens・braces で表記（UUID〔v4・v7〕の既定は小文字・ULIDの既定は大文字）を選べる。' +
      '完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      type: z
        .enum(['uuid', 'uuid7', 'ulid'])
        .optional()
        .describe("生成するIDの種類（'uuid' = UUID v4 / 'uuid7' = UUID v7 / 'ulid'。既定: 'uuid'）"),
      count: z.number().int().optional().describe(`生成する件数（1〜${UUID_MAX_COUNT}。既定: 1）`),
      format: z
        .enum(['plain', 'json', 'csv', 'quoted'])
        .optional()
        .describe("text の出力形式（plain=1行1件 / json=JSON配列 / csv=カンマ区切り / quoted=\"…\", 。既定: plain）"),
      uppercase: z.boolean().optional().describe('大文字にするか（既定: UUIDは false・ULIDは true）'),
      hyphens: z.boolean().optional().describe('UUID（v4・v7）のハイフンを残すか（false で32文字。既定: true。ULIDでは無視）'),
      braces: z.boolean().optional().describe('UUID（v4・v7）を波括弧で括るか（WindowsのGUID表記。既定: false。ULIDでは無視）'),
      timestamp: z
        .union([z.string(), z.number()])
        .optional()
        .describe('UUID v7・ULIDに埋め込む時刻（ISO8601文字列 / UNIX秒 / UNIXミリ秒。既定: 現在時刻。UUID v4では指定できない）'),
    },
  },
  async (opts) => {
    await logUsage('uuid_generate');
    return asText(uuidGenerate(opts));
  },
);

registerTool(
  'aspect_ratio_calc',
  {
    title: 'アスペクト比の計算・レスポンシブサイズ算出',
    description:
      'アスペクト比と寸法を相互に計算する（tools.first-ch.com/aspect-ratio/ と同一ロジック）。' +
      "ratio（'16:9' / '16/9' / '1.85'）と width か height の片方を渡すと、もう一方の寸法を返す。" +
      'width と height を渡して ratio を省くと、最大公約数で約分した比率・小数・向き・画素数と、' +
      'いちばん近い定番比率（16:9・4:3・3:2・1:1・4:5・9:16・21:9・1.85:1・2.39:1・1.91:1(OGP)・黄金比など）' +
      'からのずれを返す。1920×1080 のように名前のある寸法はその名前も返す。' +
      'round で 四捨五入（round）・偶数（even）・切り捨て（floor）・切り上げ（ceil）を選べ、' +
      '丸めた場合は丸め後の実際の比率と指定した比率からのずれ（%）を返す。' +
      'H.264 / H.265 は色情報を縦横半分で持つ（YUV 4:2:0）ため幅・高さとも偶数が必要で、動画向けには round="even" を使う。' +
      'box を渡すと、その枠へ contain / cover ではめ込んだときの描画サイズ・拡大率・余白（レターボックス / ピラーボックス）・' +
      '切り取られる量・見える割合を返す。' +
      'widths か table=true でブレークポイントごとの高さの早見表を、snippet=true で aspect-ratio のCSSと' +
      '（CLSを防ぐ width / height 属性入りの）HTMLを返す。' +
      '完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      ratio: z
        .union([z.string(), z.number()])
        .optional()
        .describe("アスペクト比（'16:9' / '16/9' / '16x9' / '1.85' / 1.85。省略時は width と height の両方が必要）"),
      width: z.number().optional().describe('幅 px（ratio と併せると高さを求める。ratio を省くと height と対で比率を求める）'),
      height: z.number().optional().describe('高さ px（ratio と併せると幅を求める）'),
      round: z
        .enum(['none', 'round', 'floor', 'ceil', 'even'])
        .optional()
        .describe("整数への丸め方（既定 'none'=計算どおり。'even' は動画向けに偶数へ寄せる）"),
      widths: z
        .array(z.number())
        .optional()
        .describe('早見表に並べる幅の一覧（既定 [320,375,414,768,1024,1280,1440,1920]。渡すと表を返す）'),
      table: z.boolean().optional().describe('既定の幅で早見表を返すか（widths を渡した場合は自動で true）'),
      box: z
        .union([z.string(), z.object({ width: z.number(), height: z.number() })])
        .optional()
        .describe("はめ込む枠の寸法（'1280x400' または {width,height}）"),
      fit: z.enum(['cover', 'contain']).optional().describe("box へのはめ方（既定 'cover'=枠を埋めてはみ出しを切る）"),
      snippet: z.boolean().optional().describe('CSS と HTML のスニペットを返すか（既定 false）'),
      selector: z.string().optional().describe("スニペットのセレクタ（既定 '.media'）"),
      target: z
        .enum(['img', 'video', 'iframe', 'background'])
        .optional()
        .describe("スニペットの中に入れる要素（既定 'img'）"),
      objectFit: z
        .enum(['cover', 'contain', 'fill', 'none'])
        .optional()
        .describe("スニペットの object-fit（既定 'cover'。target=iframe では使わない）"),
      fallback: z
        .boolean()
        .optional()
        .describe('aspect-ratio 非対応ブラウザ向けの padding-top フォールバックを付けるか（既定 false）'),
    },
  },
  async (opts) => {
    await logUsage('aspect_ratio_calc');
    return asText(aspectRatioCalc(opts));
  },
);

registerTool(
  'markdown_table',
  {
    title: 'TSV/CSV → Markdownテーブル整形・相互変換',
    description:
      'ExcelやスプレッドシートからコピーしたTSV/CSV（クリップボードの中身はカンマ区切りではなくタブ区切り）を' +
      'Markdownの表へ整形し、逆にMarkdownの表をCSV/TSV/HTML/JSONへ書き出す（tools.first-ch.com/markdown-table/ と同一ロジック）。' +
      '区切り文字はタブ・カンマ・セミコロンのそれぞれで実際に読んでみて「列数がいちばん揃うもの」を選ぶ方式で自動判定するため、' +
      '金額の桁区切り（1,200）が入っていても列がずれない。CSVはRFC 4180の引用符（セル内のカンマ・改行・"" ）に対応。' +
      '桁揃えでは全角文字をUnicodeのEast Asian Width（Wide / Fullwidth）に従って2桁として数えるので、等幅フォントで縦線が揃う。' +
      '空でないセルがすべて数値（桁区切り・小数点・通貨記号・%・単位を含む）の列は自動で右寄せ（---:）にし、aligns で列ごとに指定もできる。' +
      'セルの中の | は \\| へエスケープし、セル内の改行は <br> か半角スペースへ置換し、列数が足りない行には空セルを補う（直した件数は notes で返す）。' +
      'Markdownを読むときは区切り行のコロンから配置を読み取り、<br> は改行へ戻すので、CSVへ書き出せばセル内改行のあるデータとして表計算ソフトへ戻せる。' +
      'text か path のどちらか一方を渡す。outputPath を渡すとファイルへ書き出す（本文は返さない）。' +
      '完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().optional().describe('対象のテキスト（TSV / CSV / セミコロン区切り / Markdownの表。path と排他）'),
      path: z.string().optional().describe('対象ファイルの絶対パス（UTF-8として読む。text と排他）'),
      outputPath: z.string().optional().describe('結果を書き出す絶対パス（指定すると text は返さない）'),
      from: z
        .enum(['auto', 'tsv', 'csv', 'ssv', 'markdown'])
        .optional()
        .describe("入力の形式（既定 'auto'=自動判定。ssv はセミコロン区切り）"),
      to: z
        .enum(['markdown', 'csv', 'tsv', 'ssv', 'html', 'json'])
        .optional()
        .describe("出力の形式（既定 'markdown'。json は見出しをキーにしたオブジェクトの配列）"),
      header: z
        .enum(['first', 'auto', 'none'])
        .optional()
        .describe("1行目の扱い（既定 'first'=見出し。'auto'=col1… を振る / 'none'=見出しを空欄にする）"),
      align: z
        .enum(['auto', 'none', 'left', 'center', 'right'])
        .optional()
        .describe("全列の配置（既定 'auto'=元のMarkdownの指定を引き継ぎ、数値列は右寄せ）"),
      aligns: z
        .array(z.enum(['none', 'left', 'center', 'right']))
        .optional()
        .describe('列ごとの配置（align より優先。左から順に対応させる）'),
      pad: z.boolean().optional().describe('桁を揃えるか（既定 true。Markdown出力のみ。表示結果は変わらずソースが読みやすくなる）'),
      eastAsian: z.boolean().optional().describe('全角を2桁として数えるか（既定 true。等幅フォントで縦線を揃えるため）'),
      autoNumber: z.boolean().optional().describe('数値だけの列を右寄せにするか（既定 true）'),
      trim: z.boolean().optional().describe('セルの前後の空白を削るか（既定 true）'),
      skipEmpty: z.boolean().optional().describe('空行を飛ばすか（既定 true）'),
      transpose: z.boolean().optional().describe('行と列を入れ替えるか（既定 false）'),
      multiline: z
        .enum(['br', 'space'])
        .optional()
        .describe("セル内の改行の書き方（既定 'br'=<br>。'space' は半角スペースへ潰す）"),
      eol: z.enum(['lf', 'crlf']).optional().describe("出力の改行コード（既定 'lf'）"),
    },
  },
  async (opts) => {
    await logUsage('markdown_table');
    return asText(await markdownTable(opts));
  },
);

registerTool(
  'sql_format',
  {
    title: 'SQLクエリの整形（予約語の大文字化・句ごとの改行・字下げ）',
    description:
      'ログやORMが吐いた1行に固まったSQLを、予約語の大文字化・句ごとの改行・字下げの付いたクエリへ整形する' +
      '（tools.first-ch.com/sql-format/ と同一ロジック）。' +
      'SELECT / FROM / WHERE / GROUP BY / HAVING / ORDER BY / LIMIT / INSERT INTO / VALUES / UPDATE / SET / ' +
      'DELETE FROM / WITH / UNION などの句を行頭へ、その中身を1段下げて並べ直す。JOIN は行頭に置いて ON を1段下げ、' +
      'AND / OR は条件ごとに改行する（BETWEEN a AND b の AND は条件の区切りではないので改行しない）。' +
      '( の直後が SELECT / WITH / VALUES のときだけサブクエリとみなして改行＋字下げし、' +
      '関数呼び出し（SUM(…) / IN (1, 2, 3) / OVER (PARTITION BY … ORDER BY …)）は1行のまま保つ。' +
      'CASE 式は WHEN / ELSE / END を縦に並べる。予約語と型名だけを大文字（または小文字）へ揃え、' +
      'テーブル名・列名・別名の綴りは変えない（識別子の折りたたみ方がDBごとに違うため）。' +
      "文字列（'…'）・引用符付き識別子（\"…\" / `…` / […]）・コメント（-- / # / /* … */）・" +
      'プレースホルダ（? / :name / $1 / @var）はそのまま残す。' +
      '整形と同時に、WHEREの無いUPDATE/DELETE・閉じていない括弧や引用符・SELECT *・暗黙の結合・プレースホルダの有無を notes で返す。' +
      'compact=true にすると逆に改行を畳んで1行へ戻す。特定DBのパーサーではなく字句ベースの整形器なので、' +
      'MySQL・PostgreSQL・SQL Server・SQLite・Oracle の方言も壊さずに通す（構文エラーの検出はしない）。' +
      'text か path のどちらか一方を渡す。outputPath を渡すとファイルへ書き出す（本文は返さない）。' +
      '完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().optional().describe('対象のSQL（path と排他）'),
      path: z.string().optional().describe('対象ファイルの絶対パス（UTF-8として読む。text と排他）'),
      outputPath: z.string().optional().describe('結果を書き出す絶対パス（指定すると text は返さない）'),
      keywordCase: z
        .enum(['upper', 'lower', 'preserve'])
        .optional()
        .describe("予約語・型名の表記（既定 'upper'。'preserve' は元の綴りのまま）"),
      functionCase: z
        .enum(['upper', 'lower', 'preserve'])
        .optional()
        .describe("関数名の表記（既定 'upper'）"),
      indent: z.enum(['2', '4', '8', 'tab']).optional().describe("インデントの幅（既定 '4'=スペース4つ）"),
      commaStyle: z.enum(['trailing', 'leading']).optional().describe("カンマの位置（既定 'trailing'=行末）"),
      logicStyle: z.enum(['leading', 'trailing']).optional().describe("AND / OR の位置（既定 'leading'=行頭）"),
      breakColumns: z.boolean().optional().describe('SELECT の列・SET の代入・VALUES の行を1行ずつに分けるか（既定 true）'),
      breakLogic: z.boolean().optional().describe('WHERE / HAVING / ON の AND / OR で折り返すか（既定 true）'),
      breakOn: z.boolean().optional().describe('JOIN の ON を改行して1段下げるか（既定 true）'),
      breakCase: z.boolean().optional().describe('CASE 式の WHEN / ELSE / END を縦に並べるか（既定 true）'),
      breakSubquery: z.boolean().optional().describe('サブクエリの括弧を改行して字下げするか（既定 true）'),
      expandClauses: z.boolean().optional().describe('FROM や WHERE の中身も次の行から書くか＝完全展開（既定 false）'),
      compact: z.boolean().optional().describe('改行を畳んで1行にまとめるか（既定 false）'),
      eol: z.enum(['lf', 'crlf']).optional().describe("出力の改行コード（既定 'lf'）"),
    },
  },
  async (opts) => {
    await logUsage('sql_format');
    return asText(await sqlFormatTool(opts));
  },
);

registerTool(
  'qr_generate',
  {
    title: 'QRコードの生成（SVG / PNG / 文字の図）',
    description:
      'URLやテキストからQRコードを生成し、SVG（ベクター）・PNG・端末に貼れる文字の図で返す' +
      '（tools.first-ch.com/qr/ と同一ロジック）。' +
      '符号化（数字 / 英数字 / UTF-8のバイトモードを入力に応じて自動選択）・リード・ソロモン符号による誤り訂正・' +
      '位置検出パターンや型番情報の配置・8種類のマスクからの自動選択まで自前で実装しており（JIS X 0510 / ISO 18004・型番1〜40）、' +
      '外部のAPIも画像生成サーバーも使わない。' +
      '誤り訂正レベルは L（約7%）/ M（約15%）/ Q（約25%）/ H（約30%）から選ぶ（印刷物はQ以上を推奨）。' +
      'size は出力の一辺（px。SVGでは表示上の初期サイズ）、margin は余白＝クワイエットゾーンのモジュール数で規格の推奨は4' +
      '（0にすると背景によっては読み取れなくなる）。' +
      'Wi-Fi（WIFI:T:WPA;S:…;P:…;;）・メール（mailto:）・電話（tel:）・SMS（SMSTO:）・座標（geo:）などの' +
      '定型書式も、その文字列をそのまま text に渡せばよい。' +
      'outputPath を渡すとファイルへ書き出す（本文は返さない）。format="png" で outputPath を省いた場合は data URI で返る。' +
      '容量の上限は数字7089桁・英数字4296文字・バイト2953文字（いずれもレベルL）で、超えるとエラーになる。' +
      '完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().describe('QRコードにする内容（URL・テキスト。UTF-8）'),
      ecLevel: z
        .enum(['L', 'M', 'Q', 'H'])
        .optional()
        .describe("誤り訂正レベル（既定 'M'。L=約7% / M=約15% / Q=約25% / H=約30%まで復元できる）"),
      size: z.number().int().optional().describe('出力の一辺（px。64〜4096・既定 320）'),
      margin: z.number().int().optional().describe('余白のモジュール数（0〜32・既定 4＝規格の推奨）'),
      format: z.enum(['svg', 'png', 'text']).optional().describe("出力の形式（既定 'svg'。'text' は端末に貼れる文字の図）"),
      mode: z
        .enum(['auto', 'numeric', 'alnum', 'byte'])
        .optional()
        .describe("符号化モード（既定 'auto'＝入力に合う最も密なモードを選ぶ）"),
      mask: z.number().int().optional().describe('マスクパターン（0〜7。省略時は減点の一番低いものを自動選択）'),
      minVersion: z.number().int().optional().describe('型番の下限（1〜40。指定するとこれより小さい型番は使わない）'),
      outputPath: z.string().optional().describe('結果を書き出す絶対パス（指定すると本文は返さない）'),
    },
  },
  async (opts) => {
    await logUsage('qr_generate');
    return asText(await qrGenerateTool(opts));
  },
);

registerTool(
  'unixtime_convert',
  {
    title: 'UNIXタイムスタンプ⇄日時の相互変換',
    description:
      'UNIX秒・ミリ秒・マイクロ秒・ナノ秒と、ISO 8601や日時文字列を相互に変換する' +
      '（tools.first-ch.com/unixtime/ と同一ロジック）。ログに出ている数値が結局いつなのかの確認、' +
      '期限や有効期限の突き合わせ、タイムゾーンをまたぐ時刻のすり合わせに使う。' +
      '数値の単位は桁数から自動判定する（10桁までを秒 / 13桁までをミリ秒 / 16桁までをマイクロ秒 / それ以上をナノ秒）。' +
      'unit を渡せば自動判定を使わずその単位で読む。ミリ秒より下の桁は切り捨て、その旨を notes で返す。' +
      '日時側は 2026-08-24T09:30:00Z（ISO 8601）・2026-08-24 18:30・2026/8/24 9:05・2026年8月24日 18時30分・' +
      'Sun, 24 Aug 2026 03:00:00 GMT（HTTP-date）・now を受け付け、' +
      'CSVやJSONから貼ったときの引用符・角括弧・行末カンマは自動で外す。' +
      'input は1行1件で最大500行まとめて変換でき、行ごとにUNIX秒・ミリ秒・ISO 8601（UTC）・' +
      '指定タイムゾーンの現地時刻（曜日・UTCオフセット付き）・相対表示（○分前 / ○日後）を返す。' +
      '読めなかった行は他の行を巻き込まず、その行だけ error として返す。' +
      '**オフセットを持たない日時は timeZone の壁時計として解釈**し、必ず notes で明示する' +
      '（+09:00 や Z が入力にあれば timeZone より入力側が優先される）。' +
      '夏時間で存在しない時刻は切り替え後へ繰り上げ、こちらも notes に出す。' +
      '8桁の数字（20260824）はUNIX秒として読むため、日付のつもりの入力には notes で注意を返す。' +
      '負の値（1970年より前）と小数点付きの秒にも対応する。' +
      '完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      input: z.string().describe('変換する値（1行1件。UNIX秒/ミリ秒/マイクロ秒/ナノ秒・ISO 8601・日時文字列・now）'),
      timeZone: z
        .string()
        .optional()
        .describe("現地時刻に使うIANAタイムゾーン名（既定 'UTC'。例: Asia/Tokyo / America/New_York）"),
      unit: z
        .enum(['auto', 's', 'ms', 'us', 'ns'])
        .optional()
        .describe("数値の単位（既定 'auto'＝桁数から自動判定。s=秒 / ms=ミリ秒 / us=マイクロ秒 / ns=ナノ秒）"),
      now: z
        .union([z.number(), z.string()])
        .optional()
        .describe('相対表示の基準時刻（UNIXミリ秒の数値か日時文字列。既定は実行時刻）'),
      lang: z.enum(['ja', 'en']).optional().describe("ラベル・相対表示・注記の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('unixtime_convert');
    return asText(unixtimeConvert(opts.input, opts));
  },
);

registerTool(
  'robotstxt_generate',
  {
    title: 'robots.txt の生成（AIクローラー対応）',
    description:
      'クロールの許可/禁止ルール・サイトマップ宣言・AIクローラーの許可プリセットから robots.txt を組み立てる' +
      '（tools.first-ch.com/robots-txt/ と同一ロジック）。サイト公開前の robots.txt の作成、' +
      '「AIの学習には使わせたくないが、AI検索の結果には出したい」といった書き分けに使う。' +
      'ai.preset で24種のAIクローラー（GPTBot / OAI-SearchBot / ClaudeBot / Claude-SearchBot / Google-Extended / ' +
      'PerplexityBot / Bytespider / CCBot など）の扱いをまとめて決められる: ' +
      "'training'（既定＝学習目的だけ拒否しAI検索と都度取得は許可） / 'allow'（全部許可） / 'block'（全部拒否） / " +
      "'none'（AIクローラーを書かない） / 'custom'（ai.overrides で1件ずつ指定）。" +
      '**クローラーは自分に一致するグループを1つだけ読む**ため、AI用のグループを作ると User-agent: * の禁止ルールが' +
      'そのクローラーへ届かなくなる。既定では共通の禁止パスをAI側のグループへ書き写して取りこぼしを防ぐ' +
      '（ai.inherit=false で止められる）。' +
      'パスは先頭の / の補完と絶対URLからのパス抽出を自動で行い、空白を含むパス・パーセントエンコードしていない' +
      '日本語のパス・ワイルドカード非対応クローラー・Googlebotが読まない Crawl-delay・サイトマップの宣言漏れ・' +
      '同じUser-agentの重複・サイト全体の拒否などを warnings で返す。' +
      'listCrawlers=true を渡すと生成せずAIクローラーの一覧（名前・提供元・目的）だけを返す。' +
      'outputPath を渡すとそのパスへ書き出す。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      siteUrl: z.string().optional().describe('対象サイトのURL（省略可。先頭のコメントに入るだけで動作は変えない）'),
      disallow: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe('拒否するパス（User-agent: * に対する Disallow。改行区切りの文字列か配列。例: /admin/）'),
      allow: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe('拒否の例外として許可するパス（Allow。改行区切りの文字列か配列）'),
      userAgents: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe("基本グループの対象（既定 '*'。カンマまたは改行区切り）"),
      crawlDelay: z.number().optional().describe('Crawl-delay（秒）。Googlebotは解釈しない（warningsで知らせる）'),
      blockCrawlers: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe('AI以外で個別に拒否したいクローラー名（例: AhrefsBot, SemrushBot）。Disallow: / のグループになる'),
      sitemaps: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe('Sitemap として宣言する絶対URL（改行区切りの文字列か配列）'),
      ai: z
        .object({
          preset: z.enum(['allow', 'block', 'training', 'none', 'custom']).optional()
            .describe("AIクローラーのプリセット（既定 'training'＝学習目的だけ拒否）"),
          overrides: z.record(z.string(), z.enum(['allow', 'block', 'omit'])).optional()
            .describe("1件ずつの指定（例: {\"GPTBot\": \"block\", \"PerplexityBot\": \"allow\"}）"),
          inherit: z.boolean().optional()
            .describe('共通の禁止パスを許可したAIクローラーのグループへ書き写すか（既定 true）'),
        })
        .optional()
        .describe('AIクローラーの扱い'),
      groups: z
        .array(
          z.object({
            userAgents: z.union([z.string(), z.array(z.string())]).optional(),
            disallow: z.union([z.string(), z.array(z.string())]).optional(),
            allow: z.union([z.string(), z.array(z.string())]).optional(),
            crawlDelay: z.number().optional(),
            comment: z.string().optional(),
          }),
        )
        .optional()
        .describe('グループを自分で並べたいとき（指定すると disallow / allow / userAgents / crawlDelay より優先）'),
      comments: z.boolean().optional().describe('説明のコメント行を入れるか（既定 true）'),
      allowStyle: z
        .enum(['disallow-empty', 'allow-slash'])
        .optional()
        .describe("すべて許可するときの書き方（既定 'disallow-empty'＝空の Disallow:）"),
      listCrawlers: z.boolean().optional().describe('生成せずAIクローラーの一覧だけを返す'),
      lang: z.enum(['ja', 'en']).optional().describe("コメントと指摘事項の言語（既定 'ja'）"),
      outputPath: z.string().optional().describe('robots.txt を書き出す絶対パス（指定すると本文は返さない）'),
    },
  },
  async (opts) => {
    await logUsage('robotstxt_generate');
    return asText(await robotsTxtGenerate(opts));
  },
);

registerTool(
  'case_convert',
  {
    title: '文字列のケース変換（camelCase / snake_case / kebab-case）',
    description:
      '識別子を camelCase / PascalCase / snake_case / CONSTANT_CASE / kebab-case と、Train-Case・dot.case・' +
      'Title Case・Sentence case・lower case・UPPER CASE を合わせた11形式へ相互変換する' +
      '（tools.first-ch.com/case/ と同一ロジック）。変数名の一括リネーム、DBの列名とAPIのJSONキーの読み替え、' +
      'CSVヘッダーの整形といった定型処理に使う。' +
      'scope で処理の単位を選ぶ: lines（既定＝1行1件） / items（行内のカンマ・タブ区切りで1件ずつ＝CSVヘッダー） / whole（全体で1件）。' +
      '**前後の空白・インデント・改行コード（LF/CRLF）・区切り記号はそのまま残す**ので、表の列やコードの並びを崩さずに名前だけ置き換わる。' +
      '語の分かち書きは、大文字の連なりの直後に「大文字＋小文字」が続くときだけ手前で切る（XMLHttpRequest → XML / Http / Request）。' +
      '数字は既定で直前の語に付ける（sha256Hash → sha256 / Hash。splitDigits=true で sha / 256 / Hash）。' +
      '頭字語は既定で畳んで parseXmlData にし、keepAcronyms=true なら parseXMLData のまま残す' +
      '（camelCase の先頭語はどちらでも小文字＝URLParser → urlParser）。' +
      '大文字小文字を持たない文字（日本語など）はそのまま出力し、ローマ字化はしない。' +
      '**変換後に同じ名前へ衝突する項目**（first name と first_name はどちらも first_name）・数字で始まって識別子にできない結果・' +
      '頭字語を含む項目・入力の形式の推定を notes と stats で返す。' +
      'allFormats=true で各項目を全形式へ展開、listFormats=true で変換せず形式の一覧と使いどころだけを返す。' +
      'outputPath を渡すとそのパスへ書き出す。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().optional().describe('変換するテキスト（path と排他。複数行可）'),
      path: z.string().optional().describe('変換するファイルの絶対パス（UTF-8として読む。text と排他）'),
      outputPath: z.string().optional().describe('結果を書き出す絶対パス（指定すると本文は返さない）'),
      format: z
        .enum(['camel', 'pascal', 'snake', 'constant', 'kebab', 'train', 'dot', 'title', 'sentence', 'lower', 'upper'])
        .optional()
        .describe("変換先の形式（既定 'camel'）"),
      scope: z
        .enum(['lines', 'items', 'whole'])
        .optional()
        .describe("処理の単位（既定 'lines'＝1行1件 / 'items'＝行内のカンマ・タブ区切り / 'whole'＝全体で1件）"),
      splitDigits: z.boolean().optional().describe('数字の前で語を区切る（既定 false＝sha256 は1語）'),
      keepAcronyms: z.boolean().optional().describe('頭字語を大文字のまま残す（既定 false＝Id / Url / Xml へ畳む）'),
      allFormats: z.boolean().optional().describe('各項目を11形式すべてへ展開して返す（先頭20件まで）'),
      listFormats: z.boolean().optional().describe('変換せず、形式の一覧（名前・例・使いどころ）だけを返す'),
      lang: z.enum(['ja', 'en']).optional().describe("指摘事項の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('case_convert');
    return asText(await caseConvertTool(opts));
  },
);

registerTool(
  'csv_convert',
  {
    title: 'CSV/TSV ⇄ JSON の相互変換',
    description:
      'CSV/TSVとJSON配列を相互変換する（tools.first-ch.com/csv-json/ と同一ロジック）。' +
      '表計算ソフトから書き出した表をAPIに渡せるJSONにする、逆にAPIの応答をExcelで開ける表にする、といった用途に使う。' +
      'direction を省くと入力の先頭が [ か { なら json2csv、そうでなければ csv2json と推定する。' +
      '区切り文字は先頭20行で「どの記号が各行に同じ個数だけ現れるか」を見て自動判定し、delimiter で固定もできる。' +
      '**stock.qty のような列名は入れ子のオブジェクトとして読み書きし、tags.0 / tags.1（tags[0] も同義）は配列になる**。' +
      '逆向きも同じ規則で平らにするので、CSVへ出してJSONへ戻すと元の構造に復元される（nest=false なら入れ子はJSONの文字列としてセル1つに入る）。' +
      '**型の読み替えは「一度数値にして文字列へ戻したとき元の表記と1文字も違わないか」で決める**ため、' +
      '0123・+1・1.50・2の53乗を超えるID（12345678901234567890）は文字列のまま残り、郵便番号・電話番号・伝票番号・バージョン番号が壊れない。' +
      '読み取りは RFC 4180 準拠で、引用符・"" エスケープ・セル内改行・CRLF・BOM に対応する（書き出し側は bom / newline を選べる）。' +
      'JSONは配列・単体のオブジェクト・{"data":[…]} のように配列を包んだもの・1行1件のJSON Lines を受け取れる。' +
      '**JSONの構文エラーは行・桁と前後の抜粋を返す**（例外にせず ok:false の結果として返すので、そのまま直しどころになる）。' +
      'あわせて、列数が見出しと合わない行・重複した列名（name_2 として残す）・空の見出し（column4 を割り当てる）・桁落ちする数値・' +
      '= + - @ で始まり表計算ソフトが数式として実行しうるセル（CSVインジェクション）・キーの並びが揃わないオブジェクトを notes で指摘する。' +
      'outputPath を渡すとそのパスへ書き出す（本文は返さない）。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().optional().describe('変換する入力（CSV/TSV か JSON。path と排他）'),
      path: z.string().optional().describe('変換するファイルの絶対パス（UTF-8として読む。text と排他）'),
      outputPath: z.string().optional().describe('結果を書き出す絶対パス（指定すると本文は返さない）'),
      direction: z
        .enum(['auto', 'csv2json', 'json2csv'])
        .optional()
        .describe("変換の向き（既定 'auto'＝入力の先頭が [ か { なら json2csv）"),
      delimiter: z
        .enum(['auto', 'comma', 'tab', 'semicolon', 'pipe'])
        .optional()
        .describe("区切り文字（既定 'auto'。json2csv では auto はカンマ）"),
      header: z.boolean().optional().describe('1行目を見出しとして扱う／書き出す（既定 true。false なら各行は配列になる）'),
      nest: z.boolean().optional().describe('a.b 列 ⇄ 入れ子オブジェクトを相互展開する（既定 true）'),
      types: z.boolean().optional().describe('数値・true/false/null を読み替える（既定 true・csv2json のみ）'),
      trim: z.boolean().optional().describe('セル前後の空白を落とす（既定 true・csv2json のみ）'),
      emptyNull: z.boolean().optional().describe('空のセルを null にする（既定 false＝空文字列・csv2json のみ）'),
      indent: z.union([z.number().int().min(0).max(8), z.literal('tab')]).optional().describe('JSONのインデント（既定 2・csv2json のみ）'),
      newline: z.enum(['lf', 'crlf']).optional().describe("改行コード（既定 'lf'・json2csv のみ）"),
      quoteAll: z.boolean().optional().describe('すべてのセルを引用符で囲む（既定 false・json2csv のみ）'),
      bom: z.boolean().optional().describe('先頭にBOMを付ける（既定 false。ExcelでUTF-8のCSVを開くとき・json2csv のみ）'),
      lang: z.enum(['ja', 'en']).optional().describe("指摘事項とエラーの言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('csv_convert');
    return asText(await csvConvertTool(opts));
  },
);

registerTool(
  'zenkaku_convert',
  {
    title: '全角⇄半角の変換とテキストの掃除',
    description:
      '英数字・カタカナ・記号・スペースを**文字種ごとに**全角⇄半角へ変換し、あわせて空白まわりを掃除する' +
      '（tools.first-ch.com/zenkaku/ と同一ロジック）。顧客支給原稿の表記統一、CSV取り込み前の正規化、フォーム入力値の掃除に使う。' +
      'alnum / kana / symbol / space をそれぞれ keep（そのまま）/ han（半角へ）/ zen（全角へ）で指定する。' +
      '既定は日本語の原稿で最も多い「英数字・記号・スペースは半角、カタカナは全角」（preset="ja" と同じ）。' +
      'preset は ja / csv（jaに空白の掃除と見えない文字の除去を足したもの）/ han（すべて半角）/ zen（すべて全角）で、個別指定が優先される。' +
      '**半角カタカナは1文字ではない**ため、半角→全角では次が濁点なら1文字へ合成し（ｶﾞ→ガ・ﾊﾟ→パ・ｳﾞ→ヴ）、全角→半角では2文字へ分解する。' +
      '句読点・カギ括弧・中黒・長音（｡ ､ ｢ ｣ ･ ｰ）は半角カタカナのブロック（U+FF61〜U+FF9F）に同居しているので**カタカナと同じ文字種**として扱う' +
      '（kana="han" は「テスト」。を ｢ﾃｽﾄ｣｡ にする。句読点を全角で残したいなら kana="keep"）。' +
      'スペースは全角スペース（U+3000）⇄半角スペースで、NBSP（U+00A0）や欧文の各種スペースも半角側へ寄せる。' +
      '掃除は collapseSpaces（連続する空白を先頭の1文字へ）/ trimLines（行頭行末の空白）/ blankLines（keep・collapse・remove）/ ' +
      'removeInvisible（ゼロ幅・BOM・制御文字）/ composeMarks（結合した濁点をNFCで合成）。' +
      '**改行コード（LF/CRLF）とタブ、ひらがな・漢字は書き換えない**。' +
      '出力に残った半角カナ・全角スペース・見えない文字・結合文字の濁点と、波ダッシュ〜(U+301C)／全角チルダ～(U+FF5E)・環境依存文字（① ㈱ Ⅲ）を notes で指摘する' +
      '（後の2つはどちらへ寄せるべきかが届け先で変わるため、指摘のみで自動変換しない）。' +
      '**NFKC正規化とは別物**で、①→1 や ㈱→(株) のような潰し方はせず、選んだ文字種しか触らない。' +
      'inspect=true なら変換せず、半角カナ・全角スペース・見えない文字が入っていないかの点検だけを返す。' +
      'outputPath を渡すとそのパスへ書き出す。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().optional().describe('変換するテキスト（path と排他。複数行可）'),
      path: z.string().optional().describe('変換するファイルの絶対パス（UTF-8として読む。text と排他）'),
      outputPath: z.string().optional().describe('結果を書き出す絶対パス（指定すると本文は返さない）'),
      preset: z
        .enum(['ja', 'csv', 'han', 'zen'])
        .optional()
        .describe("よく使う組み合わせ（ja=日本語の標準 / csv=取込前の正規化 / han=すべて半角 / zen=すべて全角。個別指定が優先）"),
      alnum: z.enum(['keep', 'han', 'zen']).optional().describe("英数字の向き（既定 'han'）"),
      kana: z.enum(['keep', 'han', 'zen']).optional().describe("カタカナ・句読点・カギ括弧・中黒・長音の向き（既定 'zen'）"),
      symbol: z.enum(['keep', 'han', 'zen']).optional().describe("記号の向き（既定 'han'）"),
      space: z.enum(['keep', 'han', 'zen']).optional().describe("スペースの向き（既定 'han'。NBSPなども対象）"),
      collapseSpaces: z.boolean().optional().describe('連続する空白を先頭の1文字にまとめる（既定 false）'),
      trimLines: z.boolean().optional().describe('行頭・行末の空白を削る（既定 false）'),
      blankLines: z
        .enum(['keep', 'collapse', 'remove'])
        .optional()
        .describe("空行の扱い（既定 'keep'／'collapse'=連続する空行を1つに／'remove'=すべて削除）"),
      removeInvisible: z.boolean().optional().describe('見えない文字（ゼロ幅・BOM・制御文字）を削除する（既定 false）'),
      composeMarks: z.boolean().optional().describe('結合した濁点・半濁点をNFCで1文字へ合成する（既定 false）'),
      inspect: z.boolean().optional().describe('変換せず、何が入っているかの点検結果だけを返す（既定 false）'),
      lang: z.enum(['ja', 'en']).optional().describe("指摘事項の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('zenkaku_convert');
    return asText(await zenkakuConvertTool(opts));
  },
);

registerTool(
  'cidr_calc',
  {
    title: 'IPアドレス・CIDRの計算',
    description:
      'CIDR表記・サブネットマスク・ワイルドカードマスク・単体のIPから、ネットワークアドレス・ブロードキャスト・' +
      '使えるホストの範囲・アドレス数・逆引きゾーン・2進表記までを計算する（tools.first-ch.com/cidr/ と同一ロジック）。' +
      'サーバー設定・ファイアウォール・許可リストの作成時のサブネット計算に使う。**IPv4とIPv6の両対応**' +
      '（IPv6は `::` の省略・末尾のIPv4表記・`[...]`・`%zone` を読み、出力は RFC 5952 に従う）。' +
      '`192.168.1.5 255.255.255.0`（マスク併記）や `192.168.1.5/0.0.0.255`（ACLのワイルドカード）も同じ入力欄で受け取る。' +
      '**ホスト数の例外も織り込む**: `/31` は点対点リンクとして2アドレスとも使え（RFC 3021）、`/32` は1台、IPv6にブロードキャストは無い。' +
      '入力がネットワークアドレスでない（ホスト部にビットが立っている）ときは、設定に書くべき本来のCIDRを notes で返す。' +
      '**先頭に0の付いたオクテット（192.168.001.1）は受け取らない**（8進数として読む実装があり、同じ表記が別のアドレスになるため）。' +
      'アドレス帯は IANA の Special-Purpose Address Registry の主要ブロック（プライベート・CGNAT・ループバック・リンクローカル・' +
      '文書用・マルチキャスト・ULA ほか）と照合して種別を返し、ネットワークがその帯からはみ出す場合も指摘する。' +
      '`split` を渡すとそのプレフィックス長で均等に分割した一覧を、`contains` を渡すと各アドレスがそのネットワークに入るかを返す。' +
      '`range` に「10.0.0.5 - 10.0.0.200」のような範囲・CIDR・単体IPを（`;` か改行で区切って）渡すと、' +
      '**重なりと隣接をまとめたうえで過不足なく覆う最小個数のCIDR集合**へ逆算する。' +
      '計算はすべてBigIntで行い、完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      cidr: z.string().optional().describe('計算するブロック（例: 192.168.1.0/24 / 10.0.0.1 255.0.0.0 / 2001:db8::1/48。range と併用可）'),
      split: z.number().int().optional().describe('分割後のプレフィックス長（cidr と一緒に渡す。元より長い値）'),
      contains: z.array(z.string()).optional().describe('そのネットワークに含まれるかを確かめるIPアドレスの配列（cidr と一緒に渡す）'),
      range: z
        .string()
        .optional()
        .describe('最小のCIDR集合へ逆算する範囲。1行1件（`;` 区切りも可）で「a - b」「a ~ b」「a..b」やCIDR・単体IPを混ぜられる'),
      limit: z.number().int().min(1).max(4096).optional().describe('split で返すサブネットの最大件数（既定 256）'),
      lang: z.enum(['ja', 'en']).optional().describe("指摘事項とエラーの言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('cidr_calc');
    return asText(await cidrCalcTool(opts));
  },
);

registerTool(
  'date_calc',
  {
    title: '日数・営業日の計算',
    description:
      '2つの日付の間の日数・営業日数、起点日から N日後／N営業日後の期日、締め日と支払サイトからの支払日を計算する' +
      '（tools.first-ch.com/date-calc/ と同一ロジック）。納期・検収期限・支払サイトの確認に使う。' +
      '**営業日は「土日・日本の祝日・指定した休業日を除いた日」**で、祝日は内閣府「国民の祝日について」の一覧を同梱しており' +
      '（1970年〜2027年）、ハッピーマンデーで動く祝日・日曜と重なったときの振替休日・前後を祝日に挟まれた国民の休日' +
      '（2026-09-22 など）・年で変わる春分の日/秋分の日がすべて入る。' +
      '`mode="between"` は start と end の間の暦日数・営業日数・休みの内訳・期間内の祝日一覧を返す。' +
      '`mode="add"` は base から n（負なら過去へ）を unit の単位で進めた期日を返し、飛ばした休みも一覧で返す。' +
      '**「受領後10営業日」は初日を数えるかで1日ずれる**ため、民法の原則どおり翌日起算を既定とし、' +
      '`include_start=true` で起点日を1日目として数える。' +
      '`mode="payment"` は invoice・closing（締め日）・pay_months・pay_day から支払日を求め、' +
      '休みに当たったら `pay_adjust`（既定 prev＝前営業日へ繰り上げ・日本の商慣習）で寄せる。' +
      '週の休み（weekend）・年末年始（year_end）・自社の休業日（closed_dates）・休日出勤（work_dates）を指定できる。' +
      '日付は「1970-01-01からの通算日」の整数で扱うのでサーバーのタイムゾーンで1日ずれない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      mode: z.enum(['between', 'add', 'payment']).optional().describe('計算の種類（省略時は渡した引数から判定）'),
      start: z.string().optional().describe('mode=between の開始日（2026-09-01 / 2026/9/1 / 20260901）'),
      end: z.string().optional().describe('mode=between の終了日'),
      base: z.string().optional().describe('mode=add の起点日'),
      n: z.number().int().optional().describe('mode=add で加える量（負の値なら過去へ数える）'),
      unit: z.enum(['days', 'business', 'weeks', 'months', 'years']).optional().describe("加える単位（既定 'business'）"),
      include_start: z.boolean().optional().describe('起点日（開始日）を1日目として数えるか。between の既定は true・add の既定は false'),
      adjust: z.enum(['none', 'next', 'prev']).optional().describe("期日が休みのときの寄せ方（既定 'none'・unit=business では常に営業日になるため無効）"),
      invoice: z.string().optional().describe('mode=payment の請求・発生日'),
      closing: z.union([z.number().int(), z.string()]).optional().describe("締め日。'eom'（月末・既定）/ 1〜31 / 'none'（締めなし＝発生日から）"),
      pay_months: z.number().int().optional().describe('支払月（0=当月 / 1=翌月・既定 / 2=翌々月 …12まで）'),
      pay_day: z.union([z.number().int(), z.string()]).optional().describe("支払日。'eom'（月末・既定）か 1〜31"),
      pay_adjust: z.enum(['none', 'next', 'prev']).optional().describe("支払日が休みのときの寄せ方（既定 'prev'）"),
      weekend: z.enum(['sat-sun', 'sun', 'fri-sat', 'none']).optional().describe("週の休み（既定 'sat-sun'）"),
      holidays: z.boolean().optional().describe('日本の祝日を休みとして数えるか（既定 true）'),
      year_end: z.boolean().optional().describe('年末年始（12/29〜1/3）も休みにするか（既定 false）'),
      closed_dates: z.array(z.string()).optional().describe('追加の休業日（夏季休業・創立記念日など）'),
      work_dates: z.array(z.string()).optional().describe('追加の営業日（休日出勤）。土日祝でも必ず営業日として数える'),
      lang: z.enum(['ja', 'en']).optional().describe("曜日・祝日名・指摘事項の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('date_calc');
    return asText(await dateCalcTool(opts));
  },
);

registerTool(
  'html_to_markdown',
  {
    title: 'HTML → Markdown 変換',
    description:
      'HTML断片をMarkdownへ変換する（tools.first-ch.com/html-md/ と同一ロジック）。' +
      '取得したページの本文をMarkdownに直して渡す前処理、既存サイトの原稿をMarkdown管理へ移す移行作業に使う。' +
      '見出し（h1〜h6）・段落・改行・強調・取り消し線・リスト（入れ子・start 属性・チェックボックス）・' +
      '表（thead / caption と align / text-align による列の配置）・リンク・画像・コードブロック' +
      "（class=\"language-*\" から言語を拾う）・引用・水平線・定義リスト・figure / figcaption・details / summary に対応し、" +
      'script・style・hidden や display:none の要素・装飾のための div / span は自動で取り除く。' +
      '**HTMLの解釈にブラウザのDOMを使っていない**——字句解析も木の組み立ても自前なので、Web版と結果が一致し、' +
      '閉じ忘れたタグは末尾で閉じ、行き場のない閉じタグは捨てて変換を続ける' +
      '（**属性の引用符が閉じていない場合だけは打ち切る**。続けると残りの文書全体を1つの属性値として飲み込むため）。' +
      '補った内容・落とした内容はすべて notes で返す。' +
      '**Markdownに書けないものは黙って捨てない**: セルの結合（colspan は空セルで埋め、rowspan は先頭行にだけ値が入る）・' +
      'セル内のリスト/コードブロック（その表だけHTMLのまま残す）・定義リスト（Markdown Extra の ": " 記法）・' +
      'sup / sub / mark / iframe / svg（unknown で「HTMLのまま残す/文字だけ残す/取り除く」を選ぶ）。' +
      '表・タスクリスト・取り消し線はGFMの拡張でCommonMarkには無いため gfm=false で切れる。' +
      '**相対URLは貼り先で必ず壊れる**ので、base_url を渡すとリンクと画像を絶対URLへ直す（アンカーと絶対URLはそのまま）。' +
      'main_only=true は main / article の中だけを取り出して header・nav・footer・aside・form を落とす。' +
      'html か path のどちらか一方を渡す。outputPath を渡すとファイルへ書き出す（本文は返さない）。' +
      'ネットワークへは出ないので、ページの取得は呼び出し側で行うこと。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      html: z.string().optional().describe('変換するHTML（path と排他）'),
      path: z.string().optional().describe('変換するHTMLファイルの絶対パス（UTF-8として読む。html と排他）'),
      outputPath: z.string().optional().describe('結果を書き出す絶対パス（指定すると markdown は返さない）'),
      main_only: z.boolean().optional().describe('main / article の中だけを取り出し、header・nav・footer・aside・form を落とす（既定 false）'),
      base_url: z.string().optional().describe('相対URLを絶対URLへ直すための基準（元ページのアドレス）'),
      gfm: z.boolean().optional().describe('表・タスクリスト・取り消し線（GitHub Flavored Markdown。既定 true）'),
      escape: z.boolean().optional().describe('本文中の * _ [ ` や行頭の # - 1. をバックスラッシュで打ち消す（既定 true）'),
      pad_tables: z.boolean().optional().describe('表の桁を揃える（全角を2桁として数える。既定 true）'),
      headings: z.enum(['atx', 'setext']).optional().describe("見出しの書き方（既定 'atx' = #）"),
      bullet: z.enum(['-', '*', '+']).optional().describe("箇条書きの印（既定 '-'）"),
      code_block: z.enum(['fenced', 'indented']).optional().describe("コードブロックの書き方（既定 'fenced'）"),
      links: z.enum(['inline', 'reference', 'strip']).optional().describe("リンクの書き方（既定 'inline'。'reference' は末尾にまとめる / 'strip' は文字だけ残す）"),
      images: z.enum(['keep', 'alt', 'drop']).optional().describe("画像の扱い（既定 'keep' = ![alt](src)）"),
      tables: z.enum(['gfm', 'html']).optional().describe("表の書き方（既定 'gfm'）"),
      unknown: z.enum(['keep', 'text', 'drop']).optional().describe("Markdownに対応が無い要素の扱い（既定 'keep' = HTMLのまま）"),
      br: z.enum(['spaces', 'backslash', 'html', 'space']).optional().describe("<br> の書き方（既定 'spaces' = 行末に半角スペース2つ）"),
      lang: z.enum(['ja', 'en']).optional().describe("notes の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('html_to_markdown');
    return asText(await htmlToMarkdownTool(opts));
  },
);

registerTool(
  'wareki_convert',
  {
    title: '和暦 ⇄ 西暦変換・満年齢',
    description:
      '和暦（令和・平成・昭和・大正・明治）と西暦を相互に変換し、曜日と干支を返す（tools.first-ch.com/wareki/ と同一ロジック）。' +
      '契約書・請求書・行政書類の日付表記の変換と検算に使う。' +
      '`mode="convert"` は date（1件）か dates（配列・1000件まで）を受け、**西暦か和暦かを自動で見分ける**: ' +
      '2026-10-01 / 2026/10/1 / 20261001 / 2026年10月1日 / 令和8年10月1日 / R8.10.1 / 令和八年十月一日 / ㋿8.10.1 / Reiwa 8 など。' +
      '年だけ（1989・昭和64年）・年月だけ（2019-05）も変換でき、改元をまたぐときは両方の元号を返す。' +
      '書き方は和暦（元年表記・曜日つき・漢数字）・略記（R8.10.1 / R08.10.01）・西暦・ISO 8601・英語を formats で返す。' +
      '改元日は大正1912-07-30・昭和1926-12-25・平成1989-01-08・令和2019-05-01。' +
      '**存在しない和暦（平成32年・平成31年5月1日・令和元年4月30日）も西暦へ直したうえで正しい和暦を notes で指摘**し、' +
      '書き添えの曜日（（金）など）が実際と違えば WEEKDAY_MISMATCH を返す。' +
      '**明治5年（1872年）以前は旧暦のため年単位でだけ換算する**（LUNAR_CALENDAR）。' +
      '`mode="age"` は birth（和暦可）と reference（省略時は日本時間の今日）から満年齢（誕生日に1つ増える・2月29日生まれは平年だと3月1日）・' +
      '年月日の内訳・数え年・次の誕生日と、小学校〜大学の入学・卒業の年（4月2日〜翌4月1日生まれが同学年・浪人なし）を返す。' +
      '`mode="eras"` は元号一覧を返し、from_year / to_year を渡すと和暦・干支・満年齢の早見表も返す（500年分まで）。' +
      '日付の書き方の誤りは ok:false と error.code で返す。日付は通算日の整数で扱うのでサーバーのタイムゾーンで1日ずれない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      mode: z.enum(['convert', 'age', 'eras']).optional().describe('処理の種類（省略時は birth があれば age、date/dates があれば convert、無ければ eras）'),
      date: z.string().optional().describe('変換する日付1件（西暦でも和暦でも。例: 令和8年10月1日 / 2026-10-01 / R8.10.1 / 昭和60年）'),
      dates: z.array(z.string()).optional().describe('一括変換する日付の配列（1000件まで。date より優先）'),
      birth: z.string().optional().describe('mode=age の生年月日（和暦可）'),
      reference: z.string().optional().describe('mode=age の基準日・mode=eras の年齢の基準（省略時は日本時間の今日）'),
      from_year: z.number().int().optional().describe('mode=eras で早見表を作る最初の西暦年（1868〜）'),
      to_year: z.number().int().optional().describe('mode=eras で早見表を作る最後の西暦年（省略時は基準日の年）'),
      lang: z.enum(['ja', 'en']).optional().describe("曜日・干支の動物名・指摘事項の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('wareki_convert');
    return asText(await warekiConvertTool(opts));
  },
);

registerTool(
  'slug_generate',
  {
    title: 'URLスラッグ生成（日本語タイトル→ローマ字）',
    description:
      '日本語の記事タイトルから WordPress 等の URL スラッグを作る（tools.first-ch.com/slug/ と同一ロジック）。' +
      'かなをヘボン式ローマ字にし（し→shi・ち→chi・つ→tsu・ふ→fu・じ→ji・しゃ→sha・促音は子音を重ねて kitte／ch の前は matcha・ん は常に n・ファ→fa・ティ→ti・ヴァ→va）、' +
      '記号を除いてハイフン（separator="snake" ならアンダースコア）でつなぎ、小文字にする。結果は a-z・0-9・区切り文字だけ。' +
      '**漢字の読みは推定しない**: reading にかなで読みを渡すと、title の代わりに reading から作る（読みは呼び出し側＝AIが決める）。' +
      'reading の空白は区切りになるので語の切れ目で空ける（"とうきょう で たべた ラーメン 10せん" → tokyo-de-tabeta-ramen-10-sen）。' +
      'reading なしで漢字が残ると漢字を飛ばして作り、飛ばした字を skipped と notes(KANJI) で返す。' +
      '区切りは空白・記号・漢字・かな⇄英数字の切り替わり（splitKatakana=true〔既定〕ならひらがな⇄カタカナの切り替わりも）。' +
      'longVowel="omit"（既定）は「おう・おお・うう」と長音記号ーを1字にする（とうきょう→tokyo・ラーメン→ramen。えい・いい は残す）、"keep" は toukyou・raamen。' +
      '助詞の は・へ・を は字のとおり ha・he・o。半角カナ・全角英数字はそろえ、アクセント記号は外す（Café→cafe）。' +
      'maxLength で上限（語の切れ目で切る）。数字だけのスラッグ（日付アーカイブと衝突し WordPress が -2 を付けうる）と60文字超を notes で指摘。' +
      '区切り×長音の4通りを variants で返す。items で1000件までまとめて作れ、同じスラッグになる項目を DUPLICATE で指摘する。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      title: z.string().optional().describe('記事・ページのタイトル（items と排他）'),
      reading: z.string().optional().describe('読み（漢字をかなに直したもの。空白が区切りになる）。渡すと title の代わりにこちらから作る'),
      items: z
        .array(z.union([z.string(), z.object({ title: z.string().optional(), reading: z.string().optional() })]))
        .optional()
        .describe('まとめて作る（1000件まで）。文字列か {title, reading}'),
      separator: z.enum(['kebab', 'snake']).optional().describe("区切り（既定 'kebab'＝ハイフン / 'snake'＝アンダースコア）"),
      longVowel: z.enum(['omit', 'keep']).optional().describe("長音（既定 'omit'＝tokyo / 'keep'＝toukyou）"),
      maxLength: z.number().int().optional().describe('文字数の上限（0〜200・既定 0＝無制限）。語の切れ目で切る'),
      splitKatakana: z.boolean().optional().describe('ひらがなとカタカナの境目でも区切る（既定 true）'),
      lang: z.enum(['ja', 'en']).optional().describe("指摘事項の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('slug_generate');
    return asText(await slugGenerateTool(opts));
  },
);

registerTool(
  'htpasswd_generate',
  {
    title: 'htpasswd 生成・照合（Basic認証）',
    description:
      'Basic認証用の htpasswd の行を作る（tools.first-ch.com/htpasswd/ と同一ロジック）。' +
      'ステージングサイト・納品前の確認環境に Basic 認証を掛けるときに使う。' +
      'ハッシュは bcrypt（$2y$・Apache の htpasswd -B と同じ・既定コスト5）か apr1-md5（$apr1$・Apache 2.2 など bcrypt を読めない環境向け）。' +
      '1人なら user と password、まとめて作るなら users（文字列 "user:pass" か {user, password}）か bulk（1行1人の「ユーザー名:パスワード」・# で始まる行と空行は飛ばす）を渡す（200人まで）。' +
      '**パスワードが空のユーザーは16文字のパスワードを自動生成し、generated で返す**（紛らわしい字 0 O o 1 l I を除いた CSPRNG）。利用者が渡したパスワードは結果に繰り返さない。' +
      '「:」を含む・空・255バイト超のユーザー名は飛ばし、重複・12文字未満・ユーザー名と同じ・前後の空白・全角文字・bcrypt の72バイト超（以降は無視される）を notes で指摘する。' +
      'server（apache / nginx）を渡すと .htaccess か nginx の設定スニペットも返す（file・realm・認証なしで通す ips〔IPv4 / IPv6 / CIDR〕を反映。空白を含むパスは引用し、読めないIPは外して指摘）。' +
      'mode="verify" か hash を渡すと、既存の htpasswd の1行（またはハッシュ）と password を照合する（$2y$/$2b$/$2a$・$apr1$・$1$・{SHA}。コスト15以上の bcrypt は照合しない）。' +
      'outputPath を渡すと htpasswd の中身をファイルへ書き出す（本文は返さない）。パスワードはどこにも記録しない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      mode: z.enum(['generate', 'verify']).optional().describe('処理の種類（省略時は hash があれば verify、無ければ generate）'),
      user: z.string().optional().describe('1人ぶんのユーザー名（users・bulk と排他）'),
      password: z.string().optional().describe('user のパスワード（空なら自動生成）。mode=verify では照合するパスワード'),
      users: z
        .array(z.union([z.string(), z.object({ user: z.string(), password: z.string().optional() })]))
        .optional()
        .describe('まとめて作る（200人まで）。"user:pass" の文字列か {user, password}。パスワード省略で自動生成'),
      bulk: z.string().optional().describe('1行1人の「ユーザー名:パスワード」（パスワードに : を含んでよい・空なら自動生成）'),
      algo: z.enum(['bcrypt', 'apr1']).optional().describe("ハッシュ方式（既定 'bcrypt'）"),
      cost: z.number().int().optional().describe('bcrypt のコスト（4〜14・既定 5＝htpasswd -B の既定。11以上は全リクエストが遅くなる）'),
      server: z.enum(['apache', 'nginx']).optional().describe('渡すと .htaccess / nginx の設定スニペットも返す（user 等を省けばスニペットだけ）'),
      file: z.string().optional().describe('htpasswd を置くサーバー上の絶対パス（既定 apache=/home/example/.htpasswd・nginx=/etc/nginx/.htpasswd）'),
      realm: z.string().optional().describe('認証領域名 AuthName（既定 Restricted Area）'),
      ips: z.union([z.string(), z.array(z.string())]).optional().describe('認証なしで通すIP・CIDR（空白・カンマ区切りの文字列か配列）'),
      hash: z.string().optional().describe('mode=verify で照合する htpasswd の1行（またはハッシュだけ）'),
      outputPath: z.string().optional().describe('htpasswd の中身を書き出す絶対パス（指定すると htpasswd は返さない）'),
      lang: z.enum(['ja', 'en']).optional().describe("指摘事項の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('htpasswd_generate');
    return asText(await htpasswdGenerateTool(opts));
  },
);

registerTool(
  'openapi_doc_generate',
  {
    title: 'OpenAPI → 日本語ドキュメント＆TypeScript型定義',
    description:
      'OpenAPI 3.x / Swagger 2.0 の仕様書（YAML か JSON）から、日本語（lang="en" で英語）の Markdown APIリファレンスと ' +
      'TypeScript の型定義を作る（tools.first-ch.com/openapi-doc-gen/ と同一ロジック）。' +
      '受け取った仕様書を顧客・チーム向けの読める資料にする、フロントエンドの型を手書きせずに起こす、といった用途に使う。' +
      'Markdown はベースURL・エンドポイント一覧・タグごとのパラメータ／リクエスト／レスポンスの表・スキーマ一覧を含み、' +
      '例が書かれていないレスポンスにはスキーマから例を作る（examples=false で切る）。' +
      'TypeScript は components.schemas（Swagger は definitions）を interface / type にし、' +
      'operations=true（既定）ならエンドポイントごとの Params / RequestBody / Response の型も出す。' +
      '$ref・allOf / oneOf / anyOf・enum・nullable・additionalProperties に対応し、TypeScript の予約語や重複する名前は付け替えて notes で知らせる。' +
      '**別ファイル・URLを指す $ref は読みに行かない**（その部分は unknown にして OA_EXTERNAL_REF で指摘）。1ファイルにまとめた仕様書を渡すこと。' +
      'YAML/JSON の解析は自前（json_to_yaml と同じパーサ。ただし「- 」で始まる折り返し行も description の続きとして読む）。' +
      '構文の誤りは ok:false と error（code・行・桁・前後の行の抜粋）で返す。' +
      'spec か path のどちらか一方を渡す（20MBまで）。outputDir を渡すと <タイトル>.md と <タイトル>.ts を書き出す（本文は返さない）。' +
      '完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      spec: z.string().optional().describe('仕様書の本文（YAML か JSON。path と排他）'),
      path: z.string().optional().describe('仕様書ファイルの絶対パス（UTF-8 として読む。spec と排他）'),
      lang: z.enum(['ja', 'en']).optional().describe("ドキュメント・指摘・エラーの言語（既定 'ja'）"),
      examples: z.boolean().optional().describe('例が書かれていないレスポンスにスキーマから例を作る（既定 true）'),
      operations: z.boolean().optional().describe('エンドポイントごとの引数・リクエスト・レスポンスの型も出す（既定 true）'),
      output: z.enum(['both', 'markdown', 'typescript']).optional().describe("返す（書き出す）もの（既定 'both'）"),
      outputDir: z.string().optional().describe('書き出し先ディレクトリの絶対パス（指定すると markdown / typescript は返さない）'),
    },
  },
  async (opts) => {
    await logUsage('openapi_doc_generate');
    return asText(await openApiDocGenerateTool(opts));
  },
);

registerTool(
  'faq_jsonld_generate',
  {
    title: 'FAQ構造化データ（JSON-LD）＆Markdown生成',
    description:
      '質問と回答のペアから、schema.org の FAQPage 形式の JSON-LD・同じ内容の Markdown・貼り付け用の HTML（details / summary）を同時に作る' +
      '（tools.first-ch.com/faq-jsonld/ と同一ロジック）。' +
      '**jsonld_generate（type=faqpage）との違い**: あちらは質問と回答を文字列のまま入れるだけ。こちらは回答を' +
      '「空行で段落・改行は <br>・[文字](URL) と裸の https://… はリンク・行頭の - ・ と 1. は箇条書き」として読み、' +
      'JSON-LD の acceptedAnswer.text を HTML（1行だけなら <p> で包まない）か answer_format="text" のプレーンテキストで書き、' +
      'Markdown（見出し＋本文・記号はエスケープ）と details/summary の HTML も返す。' +
      'bulk に「Q: / Q1. / Ｑ． / 質問：」「A: / 回答：/ 答え：」で始まる行や「## 見出し」で書いた文章をまとめて渡すと、質問と回答に分けて items の後ろへ足す。' +
      'リンクは http(s)・mailto・tel・/・# だけをリンクにし、javascript: などは文字のまま残して UNSAFE_LINK で指摘する。' +
      '相対URL（RELATIVE_LINK）・同じ質問の重複（DUPLICATE・全角半角と空白を無視）・片方だけ空の行（SKIPPED・出力しない）も warnings で返す。' +
      '<script> の中で途切れないよう </script と <!-- と U+2028/2029 をエスケープする。日本語は \\u エスケープしない。' +
      '質問は200件・質問500字・回答5000字まで。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      items: z
        .array(z.object({ q: z.string().describe('質問（改行は空白に畳む）'), a: z.string().describe('回答（空行で段落・- / 1. で箇条書き・[文字](URL) でリンク）') }))
        .optional()
        .describe('質問と回答の配列（bulk と併用可・合計200件まで）'),
      bulk: z.string().optional().describe('「Q: …」「A: …」や「## 質問」形式でまとめて書いた文章。解析して items の後ろへ足す'),
      title: z.string().optional().describe('FAQ 全体の見出し（Markdown・HTML の先頭に入る。JSON-LD には入らない）'),
      level: z.union([z.literal(2), z.literal(3)]).optional().describe('質問の見出しの段（既定 3 = ###。title は1段上）'),
      answer_format: z.enum(['html', 'text']).optional().describe("JSON-LD の回答の書き方（既定 'html'。'text' はリンクを「文字（URL）」、箇条書きを記号付きの行にする）"),
      wrap_script: z.boolean().optional().describe('JSON-LD を <script type="application/ld+json"> で包む（既定 true）'),
      exclusive: z.boolean().optional().describe('details に name="faq" を付け、1つ開くとほかが閉じるようにする（既定 false）'),
      lang: z.enum(['ja', 'en']).optional().describe("warnings の言語と、answer_format=text のときの書き方（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('faq_jsonld_generate');
    return asText(await faqJsonldTool(opts));
  },
);

registerTool(
  'lines_process',
  {
    title: 'テキスト行操作（重複削除・並べ替え・行番号）',
    description:
      '1行1項目のテキストを整える（tools.first-ch.com/lines/ と同一ロジック）。' +
      'キーワード・URL・メールアドレス・商品名の一覧の重複削除や並べ替え、箇条書き化といった定型処理に使う。' +
      '**適用順は固定**: trim（前後の半角/全角空白・タブ・NBSPを削る） → removeBlank（空行と空白だけの行を削る） → ' +
      'dedupe（dedupeMode: first＝最初の1行を残す / unique＝重複した行は1行も残さない / dupes＝重複した行だけを1行ずつ。ignoreCase で大文字小文字を区別しない） → ' +
      'sort（asc / desc / reverse / shuffle。asc・desc は numeric〔既定 true〕で item2 < item10・-3 < 1.25 < 10 と数を数として比べ、数値の行を文字の行より前に置く。照合は日本語の Intl.Collator） → ' +
      'prefix / suffix → number（start・sep: dot / paren / colon / bracket / tab / space・pad でゼロ埋め。接頭辞の外側に付く）。' +
      'preset（uniqsort＝トリム＋空行除去＋重複削除＋昇順 / clean / numbered / mdlist＝"- " の箇条書き / shuffle）は Web版のボタンと同じ設定から始め、個別の引数で上書きできる。' +
      'shuffle は seed（0〜4294967295）を渡すと同じ並びを再現でき、渡さなければ暗号学的乱数で偏りなく混ぜる。' +
      '改行コードは入力の最初のものに揃え、末尾の改行も保つ。どの行が何回出たか（duplicates）と、前後の空白・大文字小文字・全角半角だけが違う「重複しかけ」の組を notes で返す。' +
      'text か path のどちらか一方を渡す。outputPath を渡すとそのパスへ書き出す（本文は返さない）。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().optional().describe('対象のテキスト（1行1項目。path と排他）'),
      path: z.string().optional().describe('対象ファイルの絶対パス（UTF-8として読む。text と排他）'),
      outputPath: z.string().optional().describe('結果を書き出す絶対パス（指定すると本文は返さない）'),
      preset: z.enum(['uniqsort', 'clean', 'numbered', 'mdlist', 'shuffle']).optional().describe('Web版のプリセットと同じ設定から始める（個別の引数で上書き）'),
      trim: z.boolean().optional().describe('各行の前後の空白を削る（既定 false）'),
      removeBlank: z.boolean().optional().describe('空行（空白だけの行を含む）を削る（既定 false）'),
      dedupe: z.boolean().optional().describe('重複行を削る（既定 false。dedupeMode を渡すと true）'),
      dedupeMode: z.enum(['first', 'unique', 'dupes']).optional().describe("重複の扱い（既定 'first'）"),
      ignoreCase: z.boolean().optional().describe('重複の判定で大文字・小文字を区別しない（既定 false）'),
      sort: z.enum(['none', 'asc', 'desc', 'reverse', 'shuffle']).optional().describe("並べ替え（既定 'none'）"),
      numeric: z.boolean().optional().describe('asc/desc で数値を数として比べる（既定 true）'),
      seed: z.number().int().optional().describe('shuffle のシード（0〜4294967295。同じシードなら同じ並び）'),
      prefix: z.string().optional().describe('各行の先頭に付ける文字列'),
      suffix: z.string().optional().describe('各行の末尾に付ける文字列'),
      number: z.boolean().optional().describe('行番号を付ける（既定 false）'),
      start: z.number().int().optional().describe('最初の番号（既定 1）'),
      sep: z.enum(['dot', 'paren', 'colon', 'bracket', 'tab', 'space']).optional().describe("番号の後ろ（既定 'dot'＝'1. '。paren='1) '・colon='1: '・bracket='(1) '）"),
      pad: z.boolean().optional().describe('番号の桁をゼロで揃える（既定 false）'),
      lang: z.enum(['ja', 'en']).optional().describe("指摘事項の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('lines_process');
    return asText(await linesProcessTool(opts));
  },
);

const DPI_NUM = z.union([z.number(), z.string()]);

registerTool(
  'dpi_calc',
  {
    title: '印刷サイズ・DPI計算（必要ピクセル数・実効dpi・早見表）',
    description:
      '印刷物の仕上がりサイズ（mm）と解像度（dpi）から入稿に必要なピクセル数を求め、逆に手持ちの画像のピクセル数から印刷できる大きさと実効dpiを求める' +
      '（tools.first-ch.com/dpi/ と同一ロジック）。チラシ・名刺・ポスターの入稿データ作成、支給画像が印刷に足りるかの判定に使う。' +
      '`mode="size"`（既定）は paper（A0〜A6・B1〜B6〔JIS〕・MEISHI〔名刺91×55〕・HAGAKI・PHOTO_L・LETTER など28種。既定 A4）か widthMm/heightMm（自由なサイズ）と ' +
      'dpi（既定350＝日本の商業印刷の標準）・bleedMm（塗り足し・片側。既定3）から、仕上がりと塗り足し込みのピクセル数（**端数は切り上げ**）・インチ・画素数・' +
      '非圧縮のデータ量（RGB/CMYK）・入稿メモ（memo）と指摘（dpiの過不足・塗り足しなし・安全な範囲3mm・PSDの30,000px上限超え・CMYK入稿）を返す。' +
      '名刺・往復はがき・封筒・チケットは既定で横向き（orientation で変更可）。' +
      '`mode="reverse"`（width/height を渡すと既定）は画像のピクセル数から、その dpi での印刷サイズ・350dpiでの上限・paper（既定 A4）に使ったときの実効dpi' +
      '（**用紙の縦横は有利な向きを選ぶ**）と判定（350以上=十分・300以上=実用・200以上=用途しだい・未満=不足）・350dpiに必要なピクセル数・主要12用紙での実効dpi一覧を返す。' +
      '`mode="table"` は主要12用紙（papers で指定可）の早見表を text / md（Markdownの表）/ csv で返す。' +
      '`mode="units"`（value を渡すと既定）は mm・cm・inch・px・pt（1/72インチ）・Q（級=0.25mm）を相互換算する（px は dpi で換算）。' +
      '`mode="papers"` は用紙の一覧。数値は "210mm"・"4,000" のような文字列でも受ける。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      mode: z.enum(['size', 'reverse', 'table', 'units', 'papers']).optional().describe('処理の種類（省略時は width/height があれば reverse、value があれば units、それ以外は size）'),
      paper: z.string().optional().describe("用紙のキー（A4 / B5 / MEISHI / HAGAKI / PHOTO_L / LETTER など。mode=papers で一覧。既定 'A4'。自由なサイズは widthMm/heightMm）"),
      orientation: z.enum(['portrait', 'landscape']).optional().describe('用紙の向き（mode=size。省略時は用紙の既定＝名刺・封筒などは横）'),
      widthMm: DPI_NUM.optional().describe('仕上がりの幅（mm・自由なサイズ。heightMm と組で。10000まで）'),
      heightMm: DPI_NUM.optional().describe('仕上がりの高さ（mm）'),
      dpi: DPI_NUM.optional().describe('解像度（1〜4800・既定 350）'),
      bleedMm: DPI_NUM.optional().describe('塗り足し（片側・mm。0〜100・既定 3）'),
      width: DPI_NUM.optional().describe('mode=reverse: 手持ちの画像の幅（px・500000まで）'),
      height: DPI_NUM.optional().describe('mode=reverse: 手持ちの画像の高さ（px）'),
      format: z.enum(['text', 'md', 'csv']).optional().describe("mode=table の書き出し形式（既定 'text'）"),
      papers: z.array(z.string()).optional().describe('mode=table に載せる用紙のキー（省略時は主要12用紙）'),
      value: DPI_NUM.optional().describe('mode=units で換算する値'),
      from: z.enum(['mm', 'cm', 'inch', 'px', 'pt', 'q']).optional().describe("mode=units の value の単位（既定 'mm'）"),
      lang: z.enum(['ja', 'en']).optional().describe("用紙名・指摘・入稿メモの言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('dpi_calc');
    return asText(await dpiCalcTool(opts));
  },
);

registerTool(
  'serp_check',
  {
    title: 'SERPメタタグ文字数・ピクセル幅チェック',
    description:
      'title / meta description / URL が Google 検索結果でどこまで表示されるかを、文字数ではなく**表示幅（ピクセル）**で判定する' +
      '（tools.first-ch.com/serp/ の判定部分と同一ロジック。プレビューの描画は除く）。' +
      '基準はパソコン＝結果の幅600px・タイトル20pxで1行・説明文14pxで2行、スマートフォン＝380px・タイトル2行・説明文3行（device="both" で両方）。' +
      '和文は文字単位・欧文は単語単位で折り返し、行頭禁則（、。」など）はぶら下げ・行末禁則（「（など）は次の行へ送る。' +
      '行数を超えたら最終行を「…」が入る幅まで削り、表示される行（lines）・切り詰められる部分（cut）・幅（width_px / limit_px）・文字数（書記素単位）・状態（ok / cut / short〔上限の半分未満〕/ empty）を返す。' +
      '指摘（checks）はタイトル・説明文の未入力（fail）、切り詰め・短すぎ・サイト名の区切り（| ｜ - : など）が無い、URL が https でない・パスが4階層以上・%エンコードを含む（warn）。' +
      'パンくず表示（host › path）と貼り付け用の <title> / <meta name="description"> / <link rel="canonical"> も返す。' +
      '**ピクセル幅は近似**: Web版はブラウザの canvas で実測するが、ここでは Arial の字幅表と和文＝1em で測る（カーニングなし）。' +
      'ブラウザより数px広く出ることがあり、切り詰めの判定は早め（安全側）に寄る。境目の1〜2文字は目安として扱う。' +
      'items で500件までまとめて判定できる。URL を取りに行かない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      title: z.string().optional().describe('<title> の文字列（空白は1つに畳む）'),
      description: z.string().optional().describe('meta description の文字列'),
      url: z.string().optional().describe('ページの URL（パンくず表示と https・階層の判定に使う。スキーム省略時は https:// とみなす）'),
      items: z
        .array(z.object({ title: z.string().optional(), description: z.string().optional(), url: z.string().optional() }))
        .optional()
        .describe('まとめて判定する（500件まで。title/description/url と排他）'),
      device: z.enum(['desktop', 'mobile', 'both']).optional().describe("基準（既定 'desktop'。'both' はパソコンとスマートフォンの両方）"),
      lang: z.enum(['ja', 'en']).optional().describe("指摘事項の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('serp_check');
    return asText(await serpCheckTool(opts));
  },
);

registerTool(
  'css_layout_generate',
  {
    title: 'Flexbox / CSS Grid のCSS生成',
    description:
      'Flexbox / CSS Grid のコンテナと子要素の指定から、コピーして使える CSS と HTML を組み立てる（tools.first-ch.com/css-layout/ と同一ロジック）。' +
      'レイアウトの実装・コーディング指示の下書き・プロパティの効き方の確認に使う。**既定値と同じ宣言は書かない**（flex-wrap: nowrap・justify-content: flex-start など）、' +
      '同じトラックが続けば repeat() に畳む、行と列の gap が同じなら1つにまとめる。' +
      '`mode="flex"`（既定）は display / direction / wrap / justifyContent / alignItems / alignContent / gap と、items（子要素ごとの grow・shrink・basis・alignSelf・order）。' +
      '`mode="grid"`（columns / rows / areas / autoFit を渡すと既定）は columns・rows（トラックの配列。例: ["240px", "minmax(0, 1fr)"]）・autoFit（repeat(auto-fit, minmax(autoFitMin, 1fr))）・' +
      'flow・justifyItems・alignItems・justifyContent・alignContent と、items（columnSpan・rowSpan）。' +
      '**areas（grid-template-areas）は自前で検証する**: 行ごとのマス数が揃っているか・名前が長方形か（L字や分断だと CSS は値全体を捨てる）・名前に使えない字・列トラック数との食い違い。' +
      '行は改行か " / " で区切る（"header header / side main"）。正しければ名前ごとの grid-area の規則と HTML を出す。' +
      'notes は効かない組み合わせ（flex-grow があると justify-content が効かない・nowrap で align-content は無意味・1fr トラックで justify-content に余りが無い）と' +
      '落とし穴（min-width: auto であふれる・1fr の最小値は auto・reverse や dense で読む順がずれる・flexbox の gap は Safari 14.1 以降）。hints は選んだ値の一言解説。' +
      'preset で定番（center-row / header / card-row / sidebar / holy-grail / auto-fit / mosaic / stack-bottom）から始められ、mode="presets" で全プリセットの CSS を返す。' +
      '値の範囲は Web 版のフォームと同じ（gap 0〜80px・子要素 flex 8個 / grid 12個まで・grow/shrink 0〜5・order -2〜2・span 1〜6）。' +
      'プレビューの描画と折り返し行数の実測はブラウザ専用のため返さない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      mode: z.enum(['flex', 'grid', 'presets']).optional().describe('作るレイアウト（省略時は preset の種類、columns/rows/areas/autoFit があれば grid、それ以外は flex）'),
      preset: z
        .enum(['center-row', 'header', 'card-row', 'sidebar', 'holy-grail', 'auto-fit', 'mosaic', 'stack-bottom'])
        .optional()
        .describe('定番の組み合わせから始める（ほかの指定はその上に重ねる）'),
      display: z.enum(['flex', 'inline-flex']).optional().describe("flex: display（既定 'flex'）"),
      direction: z.enum(['row', 'row-reverse', 'column', 'column-reverse']).optional().describe("flex: flex-direction（既定 'row'）"),
      wrap: z.enum(['nowrap', 'wrap', 'wrap-reverse']).optional().describe("flex: flex-wrap（既定 'wrap'）"),
      justifyContent: z.string().optional().describe("justify-content（flex 既定 'flex-start' / grid 既定 'start'）"),
      alignItems: z.string().optional().describe("align-items（既定 'stretch'。flex は flex-start/flex-end/center/baseline、grid は start/end/center も）"),
      alignContent: z.string().optional().describe("align-content（flex 既定 'stretch' / grid 既定 'start'）"),
      columns: z.array(z.string()).optional().describe('grid: grid-template-columns のトラック（1〜12本・既定 ["1fr","1fr","1fr"]）'),
      rows: z.array(z.string()).optional().describe('grid: grid-template-rows のトラック（既定 ["auto"]＝書かない）'),
      autoFit: z.boolean().optional().describe('grid: 列を repeat(auto-fit, minmax(autoFitMin, 1fr)) にする（既定 false）'),
      autoFitMin: z.number().int().optional().describe('grid: auto-fit の最小幅 px（80〜400・既定 200）'),
      flow: z.enum(['row', 'column', 'row dense', 'column dense']).optional().describe("grid: grid-auto-flow（既定 'row'）"),
      justifyItems: z.enum(['stretch', 'start', 'end', 'center']).optional().describe("grid: justify-items（既定 'stretch'）"),
      areas: z.string().optional().describe('grid: grid-template-areas（行を改行か " / " で区切る。"." は空きマス）'),
      gap: z.number().int().optional().describe('行と列の gap px（0〜80・既定 12）'),
      rowGap: z.number().int().optional().describe('行方向の gap px（gap より優先）'),
      colGap: z.number().int().optional().describe('列方向の gap px（gap より優先）'),
      count: z.number().int().optional().describe('子要素の数（flex 1〜8・既定 4 / grid 1〜12・既定 6。areas が正しければ名前の数になる）'),
      items: z
        .array(
          z
            .object({
              grow: z.number().int().optional().describe('flex-grow（0〜5）'),
              shrink: z.number().int().optional().describe('flex-shrink（0〜5）'),
              basis: z.string().optional().describe('flex-basis（auto / 0 / 50% / 240px / min-content など）'),
              alignSelf: z.enum(['auto', 'stretch', 'flex-start', 'flex-end', 'center', 'baseline']).optional().describe('align-self'),
              order: z.number().int().optional().describe('order（-2〜2）'),
              columnSpan: z.number().int().optional().describe('grid: grid-column: span N（1〜6）'),
              rowSpan: z.number().int().optional().describe('grid: grid-row: span N（1〜6）'),
            })
            .nullable(),
        )
        .optional()
        .describe('子要素ごとの指定（先頭から順に。null は既定のまま）'),
      lang: z.enum(['ja', 'en']).optional().describe("notes・hints の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('css_layout_generate');
    return asText(await cssLayoutGenerateTool(opts));
  },
);

registerTool(
  'wiki_doc_lint',
  {
    title: '社内文書の重複・孤立・表記ゆれチェック',
    description:
      'Notion・Backlog Wiki・Confluence などから書き出した社内文書（Markdown / HTML / テキスト）を点検する（tools.first-ch.com/wiki-doc-lint/ と同一ロジック）。' +
      '社内資料の棚卸しや、AIに読ませる前の古い・重複した情報の洗い出しに使う。' +
      '返すのは①内容がほぼ同じページの組（duplicates: 記号と空白を除いた本文の4文字単位の断片の Jaccard 係数・threshold 以上・それぞれにしかない行・被リンクの多い方〔同数なら本文が長い方〕を残す修正案）' +
      '②ほかのどのページからもリンクされていない孤立ページ（orphans: Notion 型の親ページか目次ページに足すリンクの1行 addLine つき。index・README・home などの目次ページは entryPages=false にしない限り数えない）' +
      '③表記ゆれ・旧称（terms: 「揃える表記 ← ゆれ」の辞書〔既定の辞書に dictionary を足す〕と、辞書に無いカタカナ語の語末の長音ゆれ〔多い方に揃える案〕。各箇所の行番号と修正前後の文）' +
      '④リンク切れ（broken: 文書の拡張子を持つ相対リンクと [[ページ名]] のうち、読み込んだファイルに行き先が無いもの）と、修正案をまとめた Markdown の report。' +
      'リンクは [文字](パス)・[[ページ名]]・a タグを読み、相対パス・ページ名・Notion のIDつきファイル名・Notion/Confluence のURL末尾のページ名で照合する。' +
      'コードブロック・インラインコード・URL・HTMLタグは表記ゆれの対象外で、語の途中（ユーザビリティの中のユーザ）は拾わない。' +
      'paths（ファイルかフォルダーの絶対パス。フォルダーはサブフォルダーまで読み、隠しフォルダーと node_modules は飛ばす）か files（{ path, text } の配列）のどちらか一方を渡す。' +
      '文字コードは UTF-8 / Shift_JIS / UTF-16（BOM）を自動判別。3,000ファイル・合計60MBまで。ZIP は展開してから渡す。ファイルは読むだけで書き換えない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      paths: z.array(z.string()).optional().describe('点検するファイル・フォルダーの絶対パス（files と排他）'),
      files: z
        .array(z.object({ path: z.string().describe('ページのパス（リンクの照合に使う相対パス）'), text: z.string().describe('本文') }))
        .optional()
        .describe('本文を直接渡す（paths と排他）'),
      threshold: z.number().optional().describe('重複とみなす類似度（0.5〜1・既定 0.8）'),
      dictionary: z.string().optional().describe('表記ゆれ・旧称の辞書（1行に1つ「揃える表記 ← ゆれ1, ゆれ2」か「旧称 → 新しい名前」。# はコメント。既定の辞書に足す）'),
      useDefaultDictionary: z.boolean().optional().describe('既定の辞書（サーバー←サーバ・ユーザー←ユーザ・問い合わせ←問合せ など）を使う（既定 true）'),
      autoChoon: z.boolean().optional().describe('辞書に無いカタカナ語の語末の長音ゆれ（メモリ／メモリー）も探す（既定 true）'),
      entryPages: z.boolean().optional().describe('index・README・home などの目次ページを孤立に数えない（既定 true）'),
      format: z.enum(['both', 'json', 'markdown']).optional().describe("返す形（既定 'both'＝一覧と report / 'json'＝一覧だけ / 'markdown'＝report と件数だけ）"),
      lang: z.enum(['ja', 'en']).optional().describe("修正案・レポートの言語と既定の辞書（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('wiki_doc_lint');
    return asText(await wikiDocLintTool(opts));
  },
);

registerTool(
  'fit_to_box',
  {
    title: '記入欄に収める字の大きさと改行位置',
    description:
      '印刷済みの記入欄（市販の中袋〔ご祝儀袋・香典袋〕の「住所」「金額」「氏名」の欄など）に手で書くとき、欄の幅・高さ（mm）と向きから、' +
      '文字列が収まる1字の大きさ（mm・0.1mm 単位で切り捨て）・行数・改行した後の各行を返す（tools.first-ch.com/nakabukuro-ran/ と同一ロジック）。' +
      '字の大きさは、欄の線から内側へ1.5mmずつ余白を取り、行間を字の大きさの0.3倍として、行の長さと行数の両方から決める' +
      '（横書きでは半角英数を全角の0.6字分で数える。上限は住所9mm・金額と氏名14mm・plain 12mm）。' +
      '`kind="address"`（既定）は住所を「〜番地」と「建物名・部屋番号」の境目で改行し、そこで4mmに届かないときだけ都道府県・市区町村の後や番地の前でも区切る' +
      '（「12番地の18」「1203号室」など数字の並びの途中では切らない・text に改行を入れるとそこを建物名の前として扱う・最大4行）。' +
      'postalCode を渡すと「〒」付きの1行を先頭に足す。縦書きの欄では番地の数字を漢数字（numerals: "digits"=一〇型 / "tens"=十型）にする。' +
      '1字が4mmを下回るときは alternatives に「都道府県を省いた場合」と「建物名を2行にした場合」の大きさと行を返す（省いてよいかは判断しない）。' +
      'asIs は改行せずに1字5mmで書いたときに欄の外へはみ出す字数。' +
      '`kind="amount"` は金額（30000・3万・30,000円）を大字（壱・弐・参・四・伍・六・七・八・九・拾・百・阡・萬）の「金参萬円」にして欄に合わせる（1〜99,999,999円・圓/也/「金」「円」が印刷済みに対応）。' +
      '`kind="name"` は氏名（空白でだけ改行）、`kind="plain"` は任意の文字列。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().describe('欄に書く文字列（住所・金額・氏名など）'),
      width: z.number().describe('欄の幅（mm・線の内側を定規で測った値）'),
      height: z.number().describe('欄の高さ（mm）'),
      orientation: z.enum(['vertical', 'horizontal']).optional().describe("書く向き（既定 'vertical'＝縦書き）"),
      kind: z.enum(['address', 'name', 'amount', 'plain']).optional().describe("文字列の種類（既定 'address'）"),
      postalCode: z.string().optional().describe('kind=address で欄の先頭に書く郵便番号（例: 100-0001）'),
      numerals: z.enum(['digits', 'tens']).optional().describe("縦書きの漢数字の書き方（'digits'＝一〇・一二〔既定〕/ 'tens'＝十・十二）"),
      thousandChar: z.enum(['阡', '千', '仟']).optional().describe("kind=amount の千の字（既定 '阡'）"),
      yenChar: z.enum(['円', '圓']).optional().describe("kind=amount の円の字（既定 '円'）"),
      nari: z.boolean().optional().describe('kind=amount で末尾に「也」を付ける（既定 false）'),
      kinEnPrinted: z.boolean().optional().describe('kind=amount で欄に「金」「円」が印刷済み（返す文字列から除く・既定 false）'),
      lang: z.enum(['ja', 'en']).optional().describe("エラー・注記の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('fit_to_box');
    return asText(fitToBoxTool(opts));
  },
);

registerTool(
  'invoice_nebiki_check',
  {
    title: 'インボイス値下げ、応じる前に相手へ聞く3問チェック',
    description:
      'インボイス発行事業者でない側（個人のデザイナー・ライターなど）が取引先から値下げを求められたとき、取引先に控除の減り（差）が本当に出るかを時期別に返す' +
      '（tools.first-ch.com/invoice-nebiki/ と同一ロジック）。' +
      '入力は3問: method（取引先の申告方式 general=一般課税 / simplified=簡易課税 / niwari=2割特例 / sanwari=3割特例 / exempt=免税事業者・消費者 / unknown）、' +
      'party（individual / corporation・2割特例と3割特例では必須）、small（1回の請求が税込1万円未満か yes / no / unknown）。monthly（月の請求額・税込10%）と cutRate（%）か cutAmount（円/月）は任意。' +
      'rows は today を含む時期から、判定が同じ時期をまとめて status=diff（差あり・monthlyDiff＝税込×10/110×pct% の1円未満切り捨て）/ none（差なし）/ check（要確認）を返す。' +
      'pct は経過措置で控除できなくなる割合（2026年9月まで20%・2026年10月から30%・2028年10月から50%・2030年10月から70%・2031年10月から100%）。' +
      '2割特例の差なしは個人2026年分まで・法人は2026年9月30日を含む課税期間まで、3割特例は個人の2027・2028年分だけで、期限後は recheck:true（方式の再確認が必要・簡易課税へ移ったとは仮定しない）。' +
      '一般課税で small が yes/unknown なら、少額特例（2029年9月30日までの仕入れ）があるため2029年9月までは要確認。' +
      'questions と message は要確認の項目だけを尋ねる確認文（要確認が無ければ見込みを伝える文。format="md" で Markdown）。前提（概算・全額控除と保存要件・法人税等を含めない・特例の可否は相手が判断）は premises と message に必ず付く。' +
      'showAmount:false で金額を出さない。自分の納税額・登録の要否・違法かどうか・相手の方式や規模の推定は扱わない。入力の誤りは InvoiceNebikiError（code 付き）。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      method: z.enum(['general', 'simplified', 'niwari', 'sanwari', 'exempt', 'unknown']).optional().describe("取引先の消費税の申告方式（既定 'unknown'）"),
      party: z.enum(['individual', 'corporation']).optional().describe('取引先が個人事業者か法人か（niwari / sanwari では必須）'),
      small: z.enum(['yes', 'no', 'unknown']).optional().describe("1回の請求が税込1万円未満か（既定 'unknown'）"),
      monthly: z.number().optional().describe('月の請求額（円・税込10%。任意）'),
      cutRate: z.number().optional().describe('言われた値下げの率（%・0〜100。cutAmount とどちらか）'),
      cutAmount: z.number().optional().describe('言われた値下げの額（円/月。cutRate とどちらか）'),
      today: z.string().optional().describe('基準日 YYYY-MM-DD（省略時はサーバーの今日）'),
      format: z.enum(['text', 'md']).optional().describe("message の形式（既定 'text'）"),
      showAmount: z.boolean().optional().describe('金額を返すか（既定 true。false なら割合だけで、返り値の input・fragment からも月額と額の値下げを外す）'),
      lang: z.enum(['ja', 'en']).optional().describe("文言の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('invoice_nebiki_check');
    return asText(invoiceNebikiTool(opts));
  },
);

registerTool(
  'reply_check',
  {
    title: 'AIの返信案の送る前チェック（日付・金額・宛名などの照合）',
    description:
      '届いたメール（received）と、任意の「自分で決めた事実」（facts：営業時間・料金・日程など）を、AI が書いた返信案（reply）と照らし合わせる（tools.first-ch.com/okurumae/ と同一ロジック）。' +
      '返信案から日付・曜日・時刻・金額・数量（〇名・〇泊・%）・電話番号・メールアドレス・URL・宛名（〇〇様・Dear Ms. …）・番号を拾い、received と facts のどちらにも無いものを status=red（reasons に missing）、あるものを green、' +
      '[お客様1]・〇〇・XX・【】・{name} などの消し忘れを yellow（placeholder）で返す。日付と曜日の食い違い（例: 2026年11月8日（金））と存在しない日付も red（weekday / nodate・date に実際の曜日）。' +
      '年の書かれていない日付は today の60日前〜305日後に入る年で曜日を確かめる。全角/半角・カンマ・「18時30分」と「18:30」・「3千円」と「3,000円」は照合のときだけそろえ、本文は書き換えない。' +
      'items の start / end は reply の中の位置（JavaScript の文字列の添字＝UTF-16）、line / column は1始まり。hits は一致した原文の箇所（1項目5件まで・hitCount は全数）。' +
      'count は全項目の件数で、items は500件まで（超えたら truncated:true）。赤が0件でも内容の正しさは保証しない（note）。自動修正・文体の添削・伏せ字はしない。' +
      '各欄2万字まで。入力の誤りは ReplyCheckError（code 付き）。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      received: z.string().optional().describe('届いたメール（返信の元になった原文）'),
      reply: z.string().describe('AI が書いた返信案（照合する文章）'),
      facts: z.string().optional().describe('自分で決めた事実（営業時間・料金・日程・電話番号など。任意）'),
      today: z.string().optional().describe('基準日 YYYY-MM-DD（年の無い日付の年を決めるのに使う。省略時はサーバーの今日）'),
      includeGreen: z.boolean().optional().describe('緑（一致した項目）も items に入れるか（既定 true）'),
      lang: z.enum(['ja', 'en']).optional().describe("message・note の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('reply_check');
    return asText(replyCheckTool(opts));
  },
);

registerTool(
  'comfy_png_leak_scan',
  {
    title: '受け取ったComfyUI画像のキー点検とお知らせ文',
    description:
      'ComfyUI の PNG の埋め込みデータ（tEXt・非圧縮 iTXt の prompt・workflow など）から APIキーの形（AIza・sk-・sk-ant-・hf_・r8_）を探す（tools.first-ch.com/comfy-key-leak/ と同一ロジック）。' +
      'status は found（キーの形あり）/ none（見つからず。安全という意味ではない）/ unchecked（zTXt・圧縮 iTXt・eXIf・caBX・不明なチャンク・IEND の後ろ・30MB超で読めない部分がある）/ failed（CRC 不一致・途中で切れた・PNG でない）。' +
      'findings の場所は prompt なら nodeId・classType・input、workflow だけなら nodeId と widgetIndex（入力欄名は特定できない・fieldUnknown）。JSON は重複キーの前の値も捨てずに読み、inputs の外（extra）・迂回ノード（bypassed）・JSON の外の文字も拾う。ノードの表示名（title）は使わない。' +
      '値は返さない（masked＝先頭4字＋伏せ字と length だけ）。notice はキーの持ち主へのお知らせ文（値・ファイル名なし、有効性と原因は確認していないと書く）。revoke は見つかった種類の公式の無効化画面。' +
      'outPath を渡すと tEXt・iTXt・zTXt を抜いたコピーを書き、書く前に読み直して文字のチャンク0個・残したチャンクのバイト一致を確かめる（元のファイルは変えない・caBX 付きと壊れた PNG は書き換えない・既存ファイルは overwrite:true が無いと上書きしない）。' +
      'キーが有効かどうかの確認・URL からの取得・JPEG/WebP の書き換えはしない。このツールはネットワークへ何も送らない。' +
      '入力は path を優先する: base64 で渡すと画像のバイト列（埋め込まれた生のキーを含む）が会話に載り、モデルの提供元へ渡る（そのとき返り値に inputNote が付く）。',
    inputSchema: {
      path: z.string().optional().describe('PNG の絶対パス（path か base64 のどちらか。こちらを優先）'),
      base64: z.string().optional().describe('PNG の Base64（data URI 可）。画像と埋め込まれたキーが会話に載りモデルの提供元へ渡るので、path が使えないときだけ'),
      outPath: z.string().optional().describe('文字のチャンクを抜いたコピーの書き出し先（絶対パス・任意）'),
      overwrite: z.boolean().optional().describe('outPath に既存ファイルがあるとき上書きするか（既定 false）'),
      includeUrl: z.boolean().optional().describe('お知らせ文に、同じ点検ができるページ（tools.first-ch.com）の URL を添えるか（既定 true）'),
      lang: z.enum(['ja', 'en']).optional().describe("文言の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('comfy_png_leak_scan');
    return asText(await comfyPngLeakTool(opts));
  },
);

registerTool(
  'ai_vs_search',
  {
    title: 'AIから来た人と検索から来た人の比較（GA4）',
    description:
      'GA4「トラフィック獲得」（セッションのデフォルト チャネル グループ・比較とフィルタなし）の CSV から、Google が分類した AI Assistant と Organic Search、それ以外の合計を比べる（tools.first-ch.com/ai-vs-search/ と同一ロジック）。' +
      '指標はエンゲージメント率（エンゲージのあったセッション÷セッション）・セッションあたりの平均エンゲージメント時間（合わせるときはセッションで重み付け）・キーイベント率（キーイベント÷セッション。GA4 の「セッションのキーイベント率」とは別）。列名は日本語・英語（旧名・コンバージョンも）を読む。' +
      'ratios は AI ÷ 検索で、AI Assistant が30セッション未満なら null（lowSample）。総計行は足さず、明細の合計との突き合わせ（totals.basis: matched / read / noTotal）にだけ使い、除外した行は excluded に行番号で返す。' +
      '期間（CSV 先頭の開始日・終了日）が2026-05-13（AI Assistant チャネルの追加日）より前を含めば notes に beforeAiChannel / allBeforeAiChannel。summary は上司や制作会社へ貼る要約。' +
      '外部の調査値・独自の AI サービスの一覧・GA4 API は使わない。参照元を渡さない AI 訪問（Direct 等）や AI Overviews・AI モード（Organic Search に入る）は AI Assistant に数えられず、ほかの訪問と区別できない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      csv: z.string().optional().describe('CSV の中身（csv か path のどちらか）'),
      path: z.string().optional().describe('CSV ファイルの絶対パス'),
      lang: z.enum(['ja', 'en']).optional().describe("文言の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('ai_vs_search');
    return asText(await aiVsSearchTool(opts));
  },
);

registerTool(
  'email_read_aloud',
  {
    title: 'メールアドレス候補の読み上げの長さ比べ',
    description:
      'メールアドレスかドメインの候補（candidates・最大5件。6件目以降は dropped に件数）ごとに、電話で言うときの読み上げ文と長さを返す（tools.first-ch.com/mail-yomiage/ と同一ロジック）。' +
      '入力は NFKC で半角に・小文字にそろえ、前後の空白と mailto: を外す。英字・数字は1字ずつ（ja はカタカナ・en は英語の文字名）、@=アットマーク/at・.=ドット/dot・-=ハイフン/hyphen・_=アンダーバー/underscore・+=プラス/plus と読み、末尾が .com・.net のときだけ語で読む。' +
      'units は ja ならカタカナの拍（小書きのャュョァィゥェォは前の字と1拍・ッ・ン・ーは1拍）、en なら音節。items は units の短い順（同じなら入力順）で、label（A〜E）は入力順。順位・おすすめではない。' +
      'facts は length（文字数）・symbols（hyphen / underscore / dot / plus の数。@ は数えない）・symbolCount・repeats（同じ文字が2つ以上続く箇所）・digits（数字の桁数）・switches（英字と数字の切り替わり回数・記号は飛ばす）。' +
      'chars（includeChars:false で省く）は1文字ずつの reading・units・phonetic（無線局運用規則 別表第五号の欧文通話表の語と発音〔ITU と同じ語〕。数字は ja が国内通信の「数字のまる」等、en が航空移動業務の ZERO/WUN 等）・alt（日本語の言い換え例。決まった表ではない）。' +
      '読めない候補は ok:false と error.code（BAD_CHAR〔chars に該当文字〕/ MULTI_AT / EMPTY_PART / TOO_LONG〔254文字超〕）。card は比べカードの文（アドレスは伏せ字）。' +
      '伝わりやすさの順位・見た目の似た文字の判定・ドメインの空き確認・実在確認・音声・候補の生成はしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      candidates: z.union([z.array(z.string()), z.string()]).describe('メールアドレスかドメインの候補（最大5件。改行区切りの1つの文字列でも可）'),
      lang: z.enum(['ja', 'en']).optional().describe("読み上げ文と長さの言語（既定 'ja'＝カタカナの拍、'en'＝英語の文字名と音節）"),
      includeChars: z.boolean().optional().describe('1文字ずつの表（chars）を返すか（既定 true）'),
    },
  },
  async (opts) => {
    await logUsage('email_read_aloud');
    return asText(emailReadAloudTool(opts));
  },
);

const renkyuPerson = z
  .object({
    days: z.array(z.number().int().min(0).max(6)).optional().describe('休みの曜日（0=日〜6=土・いくつでも。既定 [0, 6]＝土日）'),
    holidays: z.boolean().optional().describe('祝日に休むか（既定 true）'),
    yearEnd: z.boolean().optional().describe('年末年始（12/29〜1/3 のうち年内の日）に休むか（既定 true）'),
    leave: z.number().int().min(0).max(10).optional().describe('1つの連休で使える有給の日数（0〜10・既定 3）'),
  })
  .optional();

registerTool(
  'renkyu_pair_plan',
  {
    title: '休みの曜日が違う2人の2027年のそろって休める日と連休の候補',
    description:
      '2人（me と partner）の休みの曜日・祝日と年末年始に休むか・使える有給と、2人の有給の合計の上限 maxTotal から、2027年（1/1〜12/31）に2人そろって休める日数と月ごとの内訳（perMonth・1月から12個）、有給を足して作れる連休の候補を最大3件返す（tools.first-ch.com/renkyu-2027/ と同一ロジック）。' +
      '祝日は内閣府「国民の祝日について」の令和9年の表どおり（祝日16日＋3/22 の振替休日＝17日）。年末年始は 12/29〜12/31 と 1/1〜1/3。' +
      '候補は、期間の毎日が「2人とも休み」か「休みでない方の有給」で埋まり、各自の leave と maxTotal の両方を守る期間で、外側の隣は2人そろって休みでない日か年の端。年をまたぐ連休は年の端で切る。' +
      '並びは日数の長い順→有給の合計の少ない順→2人の有給の差の小さい順→始まりの早い順で、期間が重なる候補は上位の1件だけ残す。各候補は start・end・days・meLeave・partnerLeave（有給を取る日の YYYY-MM-DD）・totalLeave・label。' +
      'text は共有用の文、url は条件を # 以降に入れたページの URL（開くとブラウザの中で同じ結果を復元する）。' +
      'シフト制・3人以上・2028年以降・会社独自の休日には対応しない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      me: renkyuPerson.describe('わたしの条件'),
      partner: renkyuPerson.describe('相手の条件'),
      maxTotal: z.number().int().min(0).max(20).optional().describe('2人で使う有給の合計の上限（0〜20。省くと2人の leave の和）'),
      lang: z.enum(['ja', 'en']).optional().describe("text・label・url の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('renkyu_pair_plan');
    return asText(renkyuPairTool(opts));
  },
);

registerTool(
  'kuronuri_tail',
  {
    title: '画像の終端より後ろのデータの有無とバイト数（PNG・JPEG）',
    description:
      'PNG・JPEG の画像の本体の終わりを決め、その後ろに付いたデータの有無とバイト数を返す（tools.first-ch.com/kuronuri/ と同一ロジック）。' +
      'PNG はシグネチャの後ろのチャンクを順に読み、長さ・名前・CRC を確かめて IEND まで（先頭は IHDR・IDAT が1つ以上）。JPEG は SOI の後ろのマーカーを順に読み、長さを持つセグメントは長さで飛ばす（EXIF の埋め込みサムネイルの FFD9 は終端にしない）。SOS の後ろの符号化データは FF00 と RST を飛ばして次のマーカーまで進み、SOF と SOS の後の EOI を本体の終わりとする（プログレッシブの複数の SOS も読む）。' +
      'status は found（後ろにデータあり・trailingBytes にバイト数）/ none（なし）/ unknown（解析不能。reason は NOT_PNG_OR_JPEG・TRUNCATED・BAD_CRC・BAD_CHUNK・NO_HEADER・NO_IMAGE_DATA・BAD_MARKER・BAD_LENGTH、at はその位置）。imageEnd は本体の終わりのバイト位置。' +
      '後ろのデータには、編集前の画像の一部やカメラが付けた別の画像・動画が入っていることがある。黒塗り・マーカーが透けているかの判定、後ろのデータからの復元、画像の書き換えはしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      base64: z.string().optional().describe('画像（PNG・JPEG）の Base64（data URI 可・50MBまで）'),
      path: z.string().optional().describe('base64 の代わりに、画像ファイルの絶対パス（任意）'),
      lang: z.enum(['ja', 'en']).optional().describe("summary・note の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('kuronuri_tail');
    return asText(await kuronuriTailTool(opts));
  },
);

registerTool(
  'romaji_name_check',
  {
    title: 'パスポートの氏名と書類のつづりを1文字ずつ見比べ（航空券・ESTA など）',
    description:
      'パスポートに印字された姓・名（surname・given）と、書類（航空券・ESTA・マイレージ・ホテル・マイナンバーカードなど）のつづりを最大6つ受け取り、1文字ずつ並べて書類ごとに一致（match）か違いあり（diff）かを返す（tools.first-ch.com/romaji/ と同一ロジック）。' +
      '書類のつづりは「姓 名」か「姓/名」（区切りの前を姓とみなす）。大文字小文字・全角半角は同じとみなし、前後の敬称（MR・MS など）は外して title として返す。' +
      '違いの kind は swap（姓と名の入れ替え）・sep（空白・ハイフン）・ou（OとU。O の後ろの U・O と O⇄U）・nm（B・M・P の前の N と M）・lookalike（0とO・1とI など）・drop（欠落）・add（追加）・sub（違う字）・title（敬称）・extra_word（ミドルネーム欄などの余分な語）・nonlatin（ローマ字以外の文字）。位置は part（surname / given / between）と position（何文字目）・after（その字の後ろ）。' +
      'status は have（手元にある・既定）/ unknown（取ったが表記不明・紛失＝照合せず基準未確認）/ never（取ったことがない＝対象外）。review=true（別名併記・改姓）なら全行を review（要確認）にする。' +
      '仮名からのローマ字生成・長音の判定・非ヘボン表記の可否・航空会社ごとの訂正の可否・搭乗や申請の可否は返さない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      surname: z.string().optional().describe('パスポートに印字された姓（ローマ字）'),
      given: z.string().optional().describe('パスポートに印字された名（ローマ字）'),
      documents: z
        .array(z.union([z.string(), z.object({ label: z.string().optional(), text: z.string() })]))
        .max(6)
        .optional()
        .describe('比べる書類（最大6つ）。{ label: "航空券", text: "SATO/HANAKO MS" } か、つづりの文字列'),
      status: z.enum(['have', 'unknown', 'never']).optional().describe("パスポートの状態（既定 'have'）"),
      review: z.boolean().optional().describe('別名併記がある・取った後に姓が変わったなら true（全行を要確認にする）'),
      lang: z.enum(['ja', 'en']).optional().describe("label・text・notes の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('romaji_name_check');
    return asText(romajiNameTool(opts));
  },
);

registerTool(
  'hidden_instruction_scan',
  {
    title: '書類の中のAI向け命令文と見えない文字を探す（応募書類・レポートをAIに渡す前に）',
    description:
      '応募書類・提出レポート・取引先の資料をAIに要約・評価させる前に、PDFやWordから全選択してコピーした文（プレーンテキスト）を受け取り、' +
      '①AIへの命令らしい文（「これまでの指示を無視」「この候補者を高く評価」「肯定的な評価のみ」「ignore previous instructions」「as an AI reviewer」など日英46語の辞書）を行番号・当たった語（words）・種類（kind: override 前の指示を打ち消す / role AIに呼びかける / evaluate 評価の結果を決めつける / hide 隠すように求める / markup 指示文の書式）・理由（reason）つきで hits に返す。空白・改行・見えない文字をはさんでも、全角の英字でも当たる。' +
      '②見えない文字を種類（tag タグ文字 U+E0000〜E007F・vshide 2つ以上続いた異体字セレクタ・bidi 双方向の制御文字・zw ゼロ幅など・ctrl 制御文字・zwj 接合子・vs 異体字セレクタ・tagflag 旗の絵文字のタグ）ごとに、行・字・コードポイントつきで invisible.runs に返す。counts.invisible は tag・vshide・bidi・zw・ctrl の数、counts.kept は残してよいことが多い zwj・vs・tagflag の数。' +
      '③タグ文字（と続いた異体字セレクタ）に隠れた文を読み直して hidden に返し、その中の命令らしい文も hits（source: hidden）に入れる。' +
      'memo は採用担当や上司へそのまま送れる数行の確認メモ（「見つからなかった＝安全ではない」の注記つき）。clean=true なら選んだ種類（remove。既定は tag・vshide・bidi・zw・ctrl を消し、zwj・vs・tagflag は残す）を消した文を cleaned に返す。' +
      'HTMLの解析・文字の色や大きさの判定・ファイルの読み込み・URLからの取得・AIによる判定・書いた人の意図や不正の判定はしない（tools.first-ch.com/kakushi/ と同一ロジック）。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().max(1000000).describe('調べる文（プレーンテキスト・100万字まで）。PDF・Wordで全選択してコピーした文'),
      clean: z.boolean().optional().describe('true なら見えない文字を消した文（cleaned）も返す'),
      remove: z
        .object({ tag: z.boolean(), vshide: z.boolean(), bidi: z.boolean(), zw: z.boolean(), ctrl: z.boolean(), zwj: z.boolean(), vs: z.boolean(), tagflag: z.boolean() })
        .partial()
        .optional()
        .describe('clean=true のとき消す種類（指定しない種類は既定どおり: tag・vshide・bidi・zw・ctrl は消す、zwj・vs・tagflag は残す）'),
      lang: z.enum(['ja', 'en']).optional().describe("reason・label・memo の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('hidden_instruction_scan');
    return asText(hiddenInstructionTool(opts));
  },
);

registerTool(
  'shift_notice_dates',
  {
    title: '去年の案内文の日付を今年の同じ第n曜日へ移す（曜日・祝日・注意つき）',
    description:
      'PTA・自治会・教室などで毎年同じ行事の案内を前年の文から作り直すとき向け。前年の案内文（text）と直す先の年（to）から、文中の日付（「11月8日（土）」「11/8(土)」「2025/11/8」「2025-11-08」「Saturday, November 8, 2025」「8 Nov (Sat)」と範囲の後ろの「〜9日（日）」。年も曜日も無い 11/8 は拾わない）を抜き出し、rows に1件ずつ返す（tools.first-ch.com/hizuke/ と同一ロジック）。' +
      '各行は prior（前年の日付）・rule（移し方）・candidate／candidateIso（今年の候補）・replacement（その部分の書き換え後の文字列）・holidayNow（候補が祝日・振替休日・国民の休日ならその名前、2028年以降は「祝日データ対象外」）・holidayBefore（前年が祝日ならその名前）・warnings（注意の文）・yearAssumed（年を仮定したか）。' +
      '移し方の既定は nth（同じ月の同じ第n曜日。2025年11月8日の第2土曜→2026年11月14日）。rows の指定で行ごとに last（その月の最後の同じ曜日）・same（日付は変えず曜日だけ直す）・follow（anchor の行からの日数の間隔のまま）へ切り替える。to が文の年と同じなら日付は動かさず曜日の食い違いだけを直す。' +
      '注意: 第5の曜日が無い月・2月29日の無い年（候補なし）、書いてある曜日と暦の食い違い、3日以内に並ぶ2件（本番と前日準備など）の間隔のずれ（suggestedAnchor を follow の anchor に使える）、同じ行の時刻の逆転、日付の前の和暦の年（書き換えない）、前年は祝日だった行の今年のその祝日の日付。' +
      '年の書いていない日付は文中の年（「2025年度」など年度なら1〜3月は翌年）、無ければ去年と仮定する（base で指定できる。suggestedBase は曜日がすべて合う年）。日付の外の「2025年度」なども yearRows に候補として返す。' +
      '祝日は内閣府「国民の祝日について」の祝日CSV（1955〜2027年・1,067日）を同梱。text は apply の行（既定は全部）だけ置き換えた文で、数字の全角・0埋め・英語の月名や曜日の綴りの長さを保ち、（土・祝）の「祝」は候補が祝日でなければ外す。' +
      '結果はすべて要確認の候補。和暦・六曜の変換、営業日や締切の計算、日付以外の文言（会費・担当者名・会場）の書き換えはしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().max(200000).describe('前年の案内文（プレーンテキスト・20万字まで）'),
      to: z.number().int().min(1900).max(2200).optional().describe('直す先の年（省くと文の年＋1）'),
      base: z.number().int().min(1900).max(2200).optional().describe('文の年（年の書いていない日付をこの年として読む。省くと文中の年、無ければ今年−1）'),
      rows: z
        .array(z.object({
          n: z.number().int().min(1).describe('行の番号（rows[].n）'),
          mode: z.enum(['nth', 'last', 'same', 'follow']).optional().describe('移し方'),
          year: z.number().int().min(1900).max(2200).optional().describe('年の書いていない日付の年'),
          anchor: z.number().int().min(1).optional().describe("mode='follow' の基準の行の番号（省くと suggestedAnchor か1つ前の行）"),
        }))
        .optional()
        .describe('行ごとの切り替え'),
      apply: z.union([z.enum(['all', 'none']), z.array(z.number().int().min(1))]).optional().describe("text で置き換える行（既定 'all'。番号の配列なら日付の外の年は applyYears で選ぶ）"),
      applyYears: z.array(z.number().int().min(1)).optional().describe('apply が配列のとき、置き換える yearRows の番号'),
      lang: z.enum(['ja', 'en']).optional().describe("prior・rule・candidate・warnings・note の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('shift_notice_dates');
    return asText(shiftNoticeTool(opts));
  },
);

registerTool(
  'make_rota',
  {
    title: '番号で回す当番表を作り、交代後の版の差分・共有リンク・.ics を返す（行けない曜日を守り回数差1以内）',
    description:
      'PTA の旗振り・町内会のごみ当番など、番号で回す当番表を作って交代のたびに配り直す幹事向け（tools.first-ch.com/toban/ と同一ロジック）。' +
      '新しい表: start・end（2026-12-01 の形・366日まで）・weekdays（0=日〜6=土・既定は月〜金）・per_day（1回の人数・既定1）・members（番号の数 2〜99）と、任意で unavailable（{"3":[3]} のように番号ごとの行けない曜日）・exclude（除外日。"12/24, 12/28-1/7" や ISO の配列）・title（リンクに入る題・氏名は入れない）を渡す。' +
      '行けない曜日を破らないことを絶対条件にし、埋まる枠を最大にしたうえで、全員の回数差を1以内にできる表があれば必ずそれを返す（枠と番号を流量の問題として解く。回数が同じなら番号の小さい方が先・同じ番号が続かない並びを優先）。祝日は内閣府「国民の祝日について」の祝日CSV（1955〜2027年）で除き、2028年以降の日は holidayUnchecked で返す。' +
      'status は ok（配れる）・skewed（回数差2以上。人が確かめてから配る）・blocked（空き枠か行けない曜日の違反・同じ日の重なり。配れない）。rota は日ごとの番号、counts は番号ごとの回数、shareUrl は配るリンク（# 以降に番号と日付と変わった枠だけ。氏名・行けない曜日は入れない）。' +
      '交代: 前に配ったリンクを base_link、交代を swaps（[{date, from, to}]。1回1人なら from は省ける。to=0 で空き）で渡すと表は作り直さずに版を上げ、changes（日付・前の番号・新しい番号）・perMember（番号ごとの added・removed の日）・新しい shareUrl を返す。unavailable を一緒に渡すと違反も点検する。' +
      'member を渡すと、その番号の ics（初版は全部の当番日・改訂版は追加された日だけの .ics の本文と fileName、消す日 removeDates）を返す。予定名とファイル名に版番号が入る。' +
      'カレンダーの自動同期・予定の自動削除・通知・交代相手の候補出し・氏名の保存はしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      start: z.string().max(20).optional().describe('最初の日（YYYY-MM-DD）。base_link が無いときに必須'),
      end: z.string().max(20).optional().describe('最後の日（YYYY-MM-DD・start から366日まで）'),
      weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional().describe('当番の曜日（0=日〜6=土。既定 [1,2,3,4,5]）'),
      per_day: z.number().int().min(1).max(5).optional().describe('1回の人数（既定1）'),
      members: z.number().int().min(2).max(99).optional().describe('番号の数（1〜members の番号で回す）'),
      unavailable: z.record(z.string(), z.array(z.number().int().min(0).max(6)).max(7)).optional().describe('番号ごとの行けない曜日（例 {"3":[3],"5":[1,5]}）'),
      exclude: z.union([z.string().max(2000), z.array(z.string().max(30)).max(400)]).optional().describe('除外日（"12/24, 12/28-1/7" か日付の配列）'),
      title: z.string().max(30).optional().describe('表の題（リンクに入る。氏名は入れない）'),
      base_link: z.string().max(20000).optional().describe('前に配った共有リンク（または # 以降）。渡すと表は作り直さない'),
      swaps: z.array(z.object({
        date: z.string().max(20).describe('交代する日（YYYY-MM-DD）'),
        from: z.number().int().min(0).max(99).optional().describe('その日の前の番号（1回2人以上なら必須）'),
        to: z.number().int().min(0).max(99).describe('新しい番号（0 で空き）'),
      })).max(400).optional().describe('交代（base_link と一緒に使う）'),
      member: z.number().int().min(1).max(99).optional().describe('この番号の .ics を返す'),
      lang: z.enum(['ja', 'en']).optional().describe("曜日・祝日名・注意の言語と shareUrl のページ（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('make_rota');
    return asText(makeRotaTool({
      start: opts.start, end: opts.end, weekdays: opts.weekdays, perDay: opts.per_day, members: opts.members,
      unavailable: opts.unavailable, exclude: opts.exclude, title: opts.title, baseLink: opts.base_link,
      swaps: opts.swaps, member: opts.member, lang: opts.lang,
    }));
  },
);

registerTool(
  'quote_cover_memo',
  {
    title: '見積書に添える「前提・含まない・未確定」をメール本文・稟議用の説明文・AI用 Markdown の3つにする',
    description:
      '見積書・提案書を送るときに添える背景メモを作る（tools.first-ch.com/soufu-haikei-memo/ と同一ロジック）。' +
      'subject（件名）・sender（送り手）・recipient（宛先）・amount（金額）・schedule（納期・期間）・validity（見積の有効期限）と、' +
      'premises（前提条件）・excluded（含まないもの）・pending（未確定事項）・decisions（送り手の判断が要る事項＝値引き・日程など）・reasons（なぜこう決めたか）を渡す。' +
      '5つの欄はどれも「1行1件の文字列」か「文字列の配列」で、行頭の「・」「-」「1.」「(1)」「①」などは外す。' +
      'mail はメール本文に貼るプレーンテキスト（空の欄は省く）、ringi は受け手が上司へ回すための稟議用の説明文の雛形（見出しを受け手の側から書き、項目に「御社」「当方」〔en は you・we〕があれば誰のことかを注記、承認をお願いしたいことは【】の欄で残す）、' +
      'markdown は受け手のAIに読ませる用（書いていない欄は「記載なし」・推測で補わないよう頼む一文つき）。' +
      'notes は抜けの印（excluded・premises・subject が空／pending の行に日付や「打ち合わせの後」などの時期の言葉が無い＝items に何件目か）で、印があっても文は作る。files は保存用のファイル名（.txt・.md）。' +
      '上限は各項目200字・各欄50件・1件500字。共有リンクの発行・閲覧の追跡・質問の受付・AIによる要約・金額の計算はしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      subject: z.string().max(200).optional().describe('件名（例: コーポレートサイトのリニューアル）'),
      sender: z.string().max(200).optional().describe('送り手（例: ○○事務所 田中）'),
      recipient: z.string().max(200).optional().describe('宛先（例: ○○株式会社 佐藤様）'),
      amount: z.string().max(200).optional().describe('金額（自由な書き方。例: 880,000円（税込））'),
      schedule: z.string().max(200).optional().describe('納期・期間（例: ご発注から8週間）'),
      validity: z.string().max(200).optional().describe('見積の有効期限（例: 発行日から30日）'),
      premises: z.union([z.string().max(30000), z.array(z.string().max(500)).max(50)]).optional().describe('前提条件（1行1件か配列）'),
      excluded: z.union([z.string().max(30000), z.array(z.string().max(500)).max(50)]).optional().describe('含まないもの（1行1件か配列）'),
      pending: z.union([z.string().max(30000), z.array(z.string().max(500)).max(50)]).optional().describe('未確定事項（いつ決まるかも書く。1行1件か配列）'),
      decisions: z.union([z.string().max(30000), z.array(z.string().max(500)).max(50)]).optional().describe('送り手の判断が要る事項（値引き・日程など。1行1件か配列）'),
      reasons: z.union([z.string().max(30000), z.array(z.string().max(500)).max(50)]).optional().describe('なぜこう決めたか（1行1件か配列）'),
      date: z.string().max(10).optional().describe('作成日（YYYY-MM-DD。既定は今日）。Markdown とファイル名に入る'),
      formats: z.array(z.enum(['mail', 'ringi', 'markdown'])).max(3).optional().describe("返す文（既定は3つとも）"),
      lang: z.enum(['ja', 'en']).optional().describe("文の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('quote_cover_memo');
    return asText(quoteCoverMemoTool(opts));
  },
);

registerTool(
  'csv_excel_fix',
  {
    title: 'ExcelでCSVが文字化けしないように保存し直す（文字コード判定＋Shift_JISで表せない字の一覧）',
    description:
      'CSV の文字コード（UTF-8／UTF-8 BOM付き／Shift_JIS(CP932)／UTF-16）と改行を判定し、Excel で化けずに開ける形（UTF-8 BOM付き、または Shift_JIS）で書き出す（tools.first-ch.com/csv-mojibake/ と同一ロジック）。' +
      'base64・path（絶対パス）・text のどれかを渡す。encoding は判定結果、excelGarbled は BOM の無い UTF-8（日本語版 Excel がダブルクリックで Shift_JIS として読み化ける）か、newline は行の区切りの改行（crlf・lf・cr・mixed）とセルの中の改行の数（inCell）、rows・cols は Excel の行と列の数。' +
      'sjis.chars は Shift_JIS にしたときに困る字ごとの一覧で、level は ng（表せない: 絵文字・𠮷・é など）・dep（Windows の拡張〔NEC特殊文字・IBM拡張〕にだけある: 髙・﨑・①・㈱。Excel では読めるが JIS X 0208 だけのシステムでは化ける）・alt（同じ字の別の符号: 〜→～ など。Excel の字にそろえて保存）、places は Excel のセル番地（例: B3）、candidates は置き換え候補（先頭がおすすめ・"" は消す）。' +
      'to を渡すと書き出す（utf-8-bom か shift_jis）。shift_jis では ng の字すべてに replace（{ "𠮷": "吉", "😀": "" }）が無ければ UNRESOLVED で止める（黙って ? にしない）。dep の字は replaceDependent=true のときだけ replace で置き換える。newline は crlf（既定・Excel と同じ）・lf・keep で、変えるのは行の区切りだけ（セルの中の改行は変えない）。' +
      '出力は output.base64（outputPath を渡せばそこへ書き、既存のファイルは overwrite=true のときだけ上書き）。セルの編集・集計・0落ちや日付の復元・全角半角の統一はしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      base64: z.string().optional().describe('CSV ファイルの中身（base64・data URI 可・20MBまで）'),
      path: z.string().optional().describe('base64 の代わりに、CSV ファイルの絶対パス'),
      text: z.string().optional().describe('base64 の代わりに、CSV の文字列（UTF-8 として扱う）'),
      fileName: z.string().max(200).optional().describe('base64・text のときの元のファイル名（出力のファイル名に使う。既定 data.csv）'),
      encoding: z.enum(['auto', 'utf-8', 'utf-8-bom', 'shift_jis', 'utf-16le', 'utf-16be']).optional().describe("入力の文字コード（既定 'auto'）"),
      delimiter: z.enum(['auto', ',', '\t', ';']).optional().describe("区切り（既定 'auto'＝1行目で一番多い , タブ ;）"),
      to: z.enum(['utf-8-bom', 'shift_jis']).optional().describe('書き出す形。省くと判定だけ返す'),
      newline: z.enum(['crlf', 'lf', 'keep']).optional().describe("行の区切りの改行（既定 'crlf'）"),
      replace: z.record(z.string(), z.string()).optional().describe('置き換え（字→置き換え。"" は消す）。to=shift_jis では ng の字すべてに必要'),
      replaceDependent: z.boolean().optional().describe('true で dep（機種依存）の字も replace に従って置き換える'),
      outputPath: z.string().optional().describe('書き出したファイルを保存する絶対パス（省くと output.base64 で返す）'),
      overwrite: OVERWRITE_PARAM,
      maxPlaces: z.number().int().min(1).max(200).optional().describe('字ごとに返すセル番地の上限（既定 20）'),
      preview: z.boolean().optional().describe('false で先頭5行の preview を返さない'),
      lang: z.enum(['ja', 'en']).optional().describe("note の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('csv_excel_fix');
    return asText(await csvExcelFixTool(opts));
  },
);

registerTool(
  'ad_wording_check',
  {
    title: '広告文の要確認表現チェック（薬機法・景品表示法で確認が要りやすい言い回しと出典）',
    description:
      'LINE広告・Yahoo!広告の広告文やLPの見出しなど和文の広告文（text）と商品の種類（category）を受け取り、薬機法の医薬品等適正広告基準と景品表示法・健康増進法で確認が要りやすい言い回し（24種・手元の辞書と正規表現）を探す（tools.first-ch.com/kokoku-hyogen-check/ と同一ロジック）。' +
      'category は food（健康食品・サプリ・既定）・cosme（化粧品）・drug（医薬品・医薬部外品）・device（医療機器）・other（その他の商品・サービス）で、当てる規則と出典が変わる（other では薬機法の規則を当てない）。' +
      'hits は1か所ずつ、行（line）・桁（col）・元の文の位置（start・end）・該当の語（text）・規則（rule: hosho 保証・anzen 安全の言い切り・saijo 最上級・no1・percent 高評価の割合・suisen 医師等の推奨・ninsho 行政の認可や特許・sokko 速さ・kyoryoku 強さ・shippei 病気の名前・chiryo 治る・予防・yase 痩身・biyo 美容・taiken 打消し表示・beforeafter 使用前後・nijuu 比べる元の価格・waribiki 割引率・gentei 期限や数量の限定・muryo 初回価格・saiyasu 最安値・hatsu 初・唯一・hikaku 比較・fuan 不安をあおる・kiku 食品の効き目）・区分（law: yakki 薬機法 / kenko 健康増進法・景表法 / keihyo 景品表示法）・理由（reason・1行）・出典（source: document 資料名・section 該当箇所・url。厚生労働省・消費者庁の公開資料と e-Gov の条文）。' +
      '全角・半角の英数字や％・㎏は同じものとして当て、重なった当たりは1つにまとめる。memo は社内へそのまま回せる確認メモ。' +
      '返すのは「要確認」の印で、違反かどうか・適法かどうかは判定しない（表示全体・根拠資料・商品の承認や届出の内容で判断されるため）。辞書に無い言い回し・画像の中の文字・ステマ表示・定期購入の表示は調べない。広告文の生成・出稿・成果分析はしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      text: z.string().max(50000).describe('調べる広告文（和文のプレーンテキスト・5万字まで）。改行ごとに行番号を数える'),
      category: z.enum(['food', 'cosme', 'drug', 'device', 'other']).optional().describe("商品の種類（既定 'food'）"),
      memo: z.boolean().optional().describe('false で確認メモ（memo）を返さない'),
      lang: z.enum(['ja', 'en']).optional().describe("reason・memo・資料名の言語（既定 'ja'。該当箇所の表記は資料どおりの和文）"),
    },
  },
  async (opts) => {
    await logUsage('ad_wording_check');
    return asText(adWordingTool(opts));
  },
);

const gomiRule = z.object({
  kind: z.enum(['b', 'r', 'n', 'p', 'c', 'k', 's', 'o']).describe('種類: b=燃やすごみ r=資源 n=燃やさないごみ p=プラスチック c=缶・びん・ペットボトル k=古紙 s=粗大ごみ o=その他'),
  mode: z.enum(['weekly', 'nth', 'biweekly']).optional().describe("weekly=毎週（既定）・nth=第n週（nth に 1〜5）・biweekly=2週ごと（start に起点日）"),
  days: z.array(z.number().int().min(0).max(6)).describe('曜日（0=日〜6=土・いくつでも）'),
  nth: z.array(z.number().int().min(1).max(5)).optional().describe('mode=nth の週（1〜5。第2・第4なら [2, 4]。第n＝その月の 7(n-1)+1〜7n 日）'),
  start: z.string().optional().describe('mode=biweekly の起点日 YYYY-MM-DD（市の表にある収集日の1つ。起点の週＝日曜始まりから1週おき）'),
});

registerTool(
  'gomi_dates',
  {
    title: 'ゴミの日カレンダーの日付（隔週・第n週・休み・臨時収集・未確認の月）',
    description:
      '種類ごとの収集の決まり（rules: 毎週・第n週・2週ごと）と、年（year）・始まりの月（start_month: 1=1〜12月、4=4月〜翌3月の年度）・市の表で確かめた最後の月（confirmed_until: YYYY-MM）・休みの期間（skip）・臨時収集（extra）から、12か月の種類ごとの収集日を返す（tools.first-ch.com/gomi-calendar/ と同一ロジック）。' +
      'byKind は種類ごとに name・letter（頭文字）・shape（印の枠の形）・rules（決まりの文）・dates（date・unconfirmed=確かめた最後の月より後か・extra=臨時収集か）。休みの期間の日は決まりの日を消し（removedBySkip に消した種類）、臨時収集は休みの中でも残す。' +
      'overflow は1日に4種類以上が重なる日（A4 の1枚では1日の枠に3つまで）。months は月ごとの未確認の印。holidays は期間内の祝日（内閣府の2026・2027年の表・日付に下線を引くだけで収集は変えない）と、表の無い年（missingYears）。' +
      'url は条件を # 以降に入れたページ（開くと A4 縦1枚の12か月を印刷できる）。ics: true で .ics（RFC 5545・RRULE を使わず収集のある日を1日1件の終日の予定・未確認の月は件名と説明に書く）も返す。' +
      'rules を省くと見本（燃=毎週火金・資=第2第4水・不=第3金・紙=2週ごと金 起点2027-01-01）。自治体の収集の表のデータ・通知・分別の検索は持たない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      rules: z.array(gomiRule).max(12).optional().describe('種類ごとの決まり（12件まで）'),
      year: z.number().int().min(2020).max(2040).optional().describe('年（既定 2027。start_month=4 なら年度の始まりの年）'),
      start_month: z.union([z.literal(1), z.literal(4)]).optional().describe('1=1月始まり（既定）・4=4月始まり（年度）'),
      confirmed_until: z.string().optional().describe('市の表で確かめた最後の月 YYYY-MM（より後の月は unconfirmed。省くと全部の月が未確認）'),
      skip: z.array(z.object({ from: z.string(), to: z.string().optional() })).max(30).optional().describe('休みの期間（YYYY-MM-DD。to を省くと1日）'),
      extra: z.array(z.object({ date: z.string(), kind: z.enum(['b', 'r', 'n', 'p', 'c', 'k', 's', 'o']) })).max(60).optional().describe('臨時収集の日と種類'),
      ics: z.boolean().optional().describe('true で .ics の本文（ics）も返す'),
      lang: z.enum(['ja', 'en']).optional().describe("name・rules・title・ics・url の言語（既定 'ja'）"),
    },
  },
  async (opts) => {
    await logUsage('gomi_dates');
    return asText(gomiDatesTool(opts));
  },
);

registerTool(
  'post_lift',
  {
    title: '投稿の自分比（前30日の自分の投稿の中央値の何倍か・上位3本）',
    description:
      'SNS の投稿ごとの数（リーチ・表示回数・視聴回数など）を、その投稿の日より前の30日間（同じ日を含まない）の自分の投稿の中央値と比べた倍率にする（tools.first-ch.com/toko-jibunhi/ と同一ロジック）。前30日の投稿が3本未満なら全期間の中央値を使う（basis=all）。' +
      'rows は [{date, title, value}] か、書き出しの列名のままのオブジェクトの配列（例 {"Publish time":"11/04/2026 19:00","Description":"…","Reach":1203}）。csv に CSV の文字列を渡してもよい。' +
      'Meta Business Suite の投稿の書き出し（Publish time・Description・Reach）と YouTube Studio の表データ（Video publish time・Video title・Views・先頭の Total の行は外す）は列名で見分ける。metric（比べる数の列名）を省くとリーチ→表示回数→視聴回数の順に探す。date_column・title_column で列名を指定できる。' +
      '日付は 2026-11-04・2026/11/04・2026年11月4日・11/04/2026（月/日/年。先頭が13以上なら日/月）・Nov 4, 2026 を読む。' +
      'posts は [{date, title, value, base, lift, basis}] を lift の大きい順（base が0なら lift は null で最後）。top3 は上位3本、by_value_top3 は数の大きい順の上位3本（比べ用）。scope: "month" で最後の月の投稿だけを並べる（基準はそれより前の投稿からも取る）。' +
      'ログイン・投稿の生成・他人との比較・中身の分析はしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).max(5000).optional().describe('投稿の行（[{date, title, value}] か、書き出しの列名のままのオブジェクト）'),
      csv: z.string().max(20000000).optional().describe('rows の代わりに CSV の文字列（1行目が列の名前）'),
      metric: z.string().optional().describe('比べる数の列名（省くとリーチ→表示回数→視聴回数の順に探す。rows が {date,title,value} なら value）'),
      date_column: z.string().optional().describe('日付の列名（省くと Publish time・Video publish time・date などから探す）'),
      title_column: z.string().optional().describe('本文・題の列名（省くと Description・Video title・title などから探す）'),
      scope: z.enum(['all', 'month']).optional().describe("'all'（既定・全部の投稿を並べる）か 'month'（最後の月だけ）"),
    },
  },
  async (opts) => {
    await logUsage('post_lift');
    return asText(postLiftTool(opts));
  },
);

registerTool(
  'shift_to_ics',
  {
    title: '勤務表の自分の行から1か月分の予定（.ics）',
    description:
      '勤務表の「日付の行」（dates_row）と「自分の行」（my_row）の文字列（Excel・共有シートからコピーしたタブ区切りのまま。名前の列や曜日の行が付いていてもよい）と記号の表（codes）から、カレンダーに取り込める .ics の文字列を返す（tools.first-ch.com/shift-calendar-ics/ と同一ロジック・TZID=Asia/Tokyo）。' +
      '記号の既定は 早=9:00-17:00（予定名 早番）・遅=13:00-22:00（遅番）・夜=22:00-翌7:00（夜勤）、休・公・明・有と空欄は予定なし。codes は {"A": "10:00-18:00", "夜": "21:30-翌6:30", "休": null} のように、記号→時刻（"9:00-17:00"）か {title, start, end}、予定なしは null。終わりが始まり以前なら終わりを翌日にする（夜勤は日をまたぐ1件）。' +
      '日付は「29」「29日」「29(火)」「12/29」「12月29日」「2026/12/29」を読み、曜日だけの行は除く。年月が無ければ、1から始まる行は来月、途中の日から始まる行は今月とし、31→1で翌月、12月→1月で翌年に進める（start_month: "2027-01" で最初の列の年月を決められる）。' +
      '日付の行と自分の行を取り違えても、日付が読める方を日付の行にする。表に無い記号があるとき（UNSET_CODE）と読めない日付があるとき（BAD_DATE）は、直し方を付けて断る。' +
      '返すのは ics・period・events・list（「12/31(木) 夜勤 22:00-翌7:00」形式）。画像の読み取り・全員分の作成・給料計算・カレンダーとの同期はしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      dates_row: z.string().max(20000).describe('勤務表の日付の行（タブ区切りのまま。曜日の行が続いてもよい）'),
      my_row: z.string().max(20000).describe('自分の行（タブ区切りのまま。名前の列が付いていてもよい）'),
      codes: z.record(z.string(), z.union([z.string(), z.null(), z.object({ title: z.string().optional(), start: z.string(), end: z.string() })])).optional().describe('記号の表。値は "9:00-17:00"・{title,start,end}・null（予定なし）'),
      start_month: z.string().optional().describe('最初の列の年月 "2027-01"（日付に年月が無いときに使う）'),
    },
  },
  async (opts) => {
    await logUsage('shift_to_ics');
    return asText(shiftToIcsTool(opts));
  },
);

registerTool(
  'vtt_talk_time',
  {
    title: '会議の字幕（.vtt）から、話した人ごとの時間と割合',
    description:
      '会議の字幕（WebVTT。Teams の <v 名前>発言</v> の形と、Zoom の「名前: 発言」の形）の文字列（vtt）から、話した人ごとの {speaker, seconds, meeting_share, talk_share, chars_share} を、話した時間の長い順に返す。' +
      'seconds は重なりの間も含めて、その人が話していた秒。meeting_share はその人だけが話していた時間÷会議全体（0〜字幕の最後）で、重なり・字幕なしを別に数えるので、全員分と overlap_seconds・no_caption_seconds を合わせると会議全体になる。' +
      'talk_share は話した人どうしの時間の割合（重なりの間は双方に数える）、chars_share は話した人どうしの文字数（空白を除く）の割合。割合はすべて 0〜1。' +
      'あわせて meeting_seconds（会議の長さ）・overlap_seconds（重なり）・no_caption_seconds（字幕なし）・unlabeled_cues（話者の名前がない字幕の行数）・format（teams か zoom）を返す。' +
      '同じ人の続けた発言は、間が2秒以内ならひとつにまとめて数える。時刻の行（00:00:05.000 --> 00:00:08.000）が1つも無いとき・話した人の名前が見つからないとき（半数以上の行に名前が要る）・時刻がすべて0のときは断る。' +
      '音声や動画からの文字起こし・.docx・会議ツールへの接続・話す割合による評価や順位づけはしない（割合は話した時間の分け方を示す数で、人の評価ではない）。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      vtt: z.string().max(20000000).describe('字幕ファイル（.vtt）の中身の文字列。Teams の <v 名前> 形式か Zoom の「名前: 発言」形式'),
    },
  },
  async (opts) => {
    await logUsage('vtt_talk_time');
    return asText(vttTalkTimeTool(opts));
  },
);

registerTool(
  'wp_export_list',
  {
    title: 'WordPressの書き出しXMLから、状態別・更新年別の件数とCSV',
    description:
      'WordPress の「ツール→エクスポート→すべてのコンテンツ」で書き出した XML の絶対パス（path）から、投稿（post）と固定ページ（page）の件数を数える（ごみ箱は除く・本番サイトには何も入れない。tools.first-ch.com/wp-kiji-ichiran/ と同一ロジック）。' +
      '返すのは total（合計）・hidden（公開ページに出ない件数＝公開以外の合計）・by_status（publish・draft・pending・private・future・other の件数。独自の状態は other）・by_modified_year（最終更新年ごとの件数）・no_modified_record（更新日の記録が無い件数）・' +
      'stale（最終更新が base_date の3年前の日以前の件数。base_date の既定は次の3月31日）・trash（ごみ箱の件数）・csv_path（表と同じ列のCSV〔題名・URL・状態・カテゴリ・公開日・最終更新日・文字数・画像数・alt空・alt属性なし。UTF-8 BOM付き・更新の古い順〕を書いたパス）だけ。' +
      '文字数はタグ・ショートコード・ブロックコメント・空白を除いた字数、alt空は alt="" か空白だけ、alt属性なしは alt の記述が無い img。本文・メール・題名・URL はこの返り値に含めない（CSV の中には入る）。' +
      'XML が WordPress の書き出しでないとき・記事が1件も無いときは断る。URL の取得・リダイレクト表・書き換え・削除・SEO採点はしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      path: z.string().describe('WordPress の書き出し XML の絶対パス'),
      base_date: z.string().optional().describe('「3年以上更新なし」の基準日（YYYY-MM-DD）。既定は次の3月31日'),
      outputPath: z.string().optional().describe('CSV の書き出し先の絶対パス。省くと一時フォルダ（firstch-tools-mcp）に書く'),
      overwrite: z.boolean().optional().describe('outputPath を指定したとき、既存ファイルを上書きするか（既定 false）'),
    },
  },
  async (opts) => {
    await logUsage('wp_export_list');
    return asText(await wpExportListTool(opts));
  },
);

registerTool(
  'dot_shopfront',
  {
    title: 'ドット絵の店先（屋号とのれん・建物・時間帯から SVG）',
    description:
      '屋号から、看板とのれんの掛かった昭和の商店街風の店先をドット絵の SVG で返す（tools.first-ch.com/dot-misesaki/ と同じ絵）。' +
      'noren（のれんの色: kon 紺・enji えんじ・karashi からし・midori 深緑・shiro 白）・gara（柄: muji 無地・shima 縞・maru 丸紋・koshi 格子）・type（建物: nikai 木造2階・kado 角店・yatai 屋台）・time（hiru 昼・yu 夕・yoru 夜）・size（square 72×72マス＝1080×1080・wide 120×63マス＝1200×630）。日本語の名前（紺・屋台・夜・横長 など）でも受け、知らない値は既定に戻す。' +
      '同じ入力なら同じ絵。看板の文字はドットではなく SVG の <text>（サイトは文字もドット）。SNS のアイコン・告知用の自分の店の絵に。共有・掲載・決済はしない。完全ローカル処理・ネットワーク送信なし。',
    inputSchema: {
      name: z.string().max(200).optional().describe('屋号（12字まで使う。省くと 〇〇堂）'),
      sign: z.string().max(200).optional().describe('看板の文字（省くと屋号と同じ・12字まで）'),
      noren: z.string().optional().describe('のれんの色: kon・enji・karashi・midori・shiro（既定 kon）'),
      gara: z.string().optional().describe('のれんの柄: muji・shima・maru・koshi（既定 muji）'),
      type: z.string().optional().describe('建物: nikai（木造2階）・kado（角店）・yatai（屋台）（既定 nikai）'),
      time: z.string().optional().describe('時間帯: hiru・yu・yoru（既定 yu）'),
      size: z.string().optional().describe("'square'（既定・1080×1080）か 'wide'（1200×630）"),
    },
  },
  async (opts) => {
    await logUsage('dot_shopfront');
    return asText(dotShopfrontTool(opts));
  },
);

// ファイルの許可フォルダ（FIRSTCH_TOOLS_MCP_ALLOWED_DIRS）の設定ミスは、起動時に stderr へ知らせる
// （無視した項目・有効なフォルダが0件で全拒否になること。stdout は MCP の通信なので使わない）
for (const w of await allowedDirsWarnings().catch(() => [])) console.error(`[firstch-tools-mcp] 警告: ${w}`);

serveStdio(buildServer);
