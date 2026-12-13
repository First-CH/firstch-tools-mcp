// apps.first-ch.com（First CH の「サーバーで動くWebアプリ」）の JSON API を呼ぶツールの定義表。
//
// 他のツール（端末内で計算する）と違い、ここのツールは入力（URL・ドメイン名・文面など）を
// apps.first-ch.com のサーバーへ送り、そこで処理した結果を受け取る薄い HTTP クライアント。
// 全アプリが認証なしの `POST https://apps.first-ch.com/<slug>/api/<action>` を持つ
// （一覧は https://apps.first-ch.com/llms.txt・正本は FirstCHApps の functions/_shared/apps-registry.ts）。
// 入力の形は各アプリの functions/<slug>/[[path]].ts の API 実装に合わせている。
//
// server.mjs は APP_TOOLS をループで登録するだけにして、apps 側の変更はこのファイルに閉じる。
import { z } from 'zod';

export const DEFAULT_APPS_BASE_URL = 'https://apps.first-ch.com';
/** テスト・検証環境向けにベース URL を差し替える環境変数 */
export const APPS_BASE_URL_ENV = 'FIRSTCH_APPS_BASE_URL';
/** 1回の呼び出しの待ち時間の既定（ミリ秒） */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** 取得件数が多い・AI を呼ぶアプリの待ち時間（AI 側のタイムアウトが45秒のため、それより長くする） */
export const SLOW_TIMEOUT_MS = 60_000;
/** 応答本文の上限（API の JSON は数十KB程度。想定外に大きい応答で固まらないための保険） */
const MAX_RESPONSE_CHARS = 5_000_000;

// ---------------------------------------------------------------------------
// 説明文の共通部品
// ---------------------------------------------------------------------------

const SENDS = (what) =>
  `**この呼び出しは${what}を First CH のサーバー apps.first-ch.com へ送って処理する**（他の First CH ツールと違い、端末内では完結しない）。` +
  '入力も結果もサーバーには保存されない。';
const FETCHES = 'apps.first-ch.com のサーバーが対象のサイトへアクセスするので、相手のサーバーにはこちらの端末ではなく apps.first-ch.com からのアクセスとして記録される。';
const RESULT = '応答は API の JSON をそのまま返す（入力の不備・相手サイトに届かない等は error と message つきのエラーになる）。';
const AI_LIMIT =
  '**回数制限あり**: 同じIPから10分に5回まで、さらに app_tone_check・app_lp_persona_check の合計で1日50回まで（日本時間9時にリセット）。' +
  '超えると HTTP 429（rate_limited / daily_limit）が返るので、間を置くか翌日に回す。AI による参考意見で、結果は毎回少し変わりうる。';

const LANG = z
  .enum(['ja', 'en'])
  .optional()
  .describe("結果の文言（判定・指摘・エラー文）の言語。既定 'ja'。'en' は英語版の API（/en/…）を呼ぶ");

const URL_PARAM = (what = '診断するページのURL') =>
  z.string().min(1).max(2048).describe(`${what}（http/https。スキームを省くと https:// を補う）`);
const DOMAIN_PARAM = z.string().min(1).max(512).describe('ドメイン名（例: example.com。URLを渡してもホスト名だけを使う）');

/** URL を1つ受けるアプリ（大半）の定義を作る */
function urlApp(slug, apiPath, title, summary, extra = {}) {
  return {
    slug,
    apiPath,
    title,
    summary,
    sends: extra.sends ?? '入力したURL',
    fetches: true,
    slow: extra.slow ?? false,
    inputSchema: { url: URL_PARAM(extra.urlLabel), lang: LANG },
  };
}

// ---------------------------------------------------------------------------
// 定義表（apps-registry.ts の APPS と同じ並び）
// ---------------------------------------------------------------------------

const DEFS = [
  urlApp(
    'geo',
    '/geo/api/diagnose',
    'GEO簡易チェッカー（AI検索に引用されやすいか）',
    'URLのページが AI検索（ChatGPT・Perplexity・Gemini・AI Overviews）に引用されやすい構造かを6軸100点で診断し、軸ごとの点数・グレード・見つかった JSON-LD の型・AIクローラーの拒否状況・改善点を返す。',
  ),
  {
    ...urlApp(
      'meta-check',
      '/meta-check/api/inspect',
      'メタタグ・SEO基本診断',
      'URLのページの title・meta description・canonical・robots・h1・OGP・lang・viewport を取得して合否つきで返す。文字数（title 全角32字・description 100〜170字）と robots.txt のクロール可否も判定する。' +
        'expected に期待する title・meta description・最初の h1 を渡すと、配信中の HTML と照合した結果（一致・不一致・未検出・比較不能）を expectedComparison に返す（保存の成功や検索エンジンへの反映は判定しない）。',
    ),
    inputSchema: {
      url: URL_PARAM(),
      expected: z
        .object({
          title: z.string().max(500).optional().describe('期待する title（500字まで）'),
          description: z.string().max(500).optional().describe('期待する meta description（500字まで）'),
          h1: z.string().max(500).optional().describe('期待する最初の h1（500字まで）'),
        })
        .optional()
        .describe('CMS で保存したつもりの値が配信 HTML に出ているかを照合する期待値（任意・3項目の合計1500字まで）。渡さなければ従来の診断だけを返す'),
      lang: LANG,
    },
  },
  urlApp(
    'headers',
    '/headers/api/inspect',
    'セキュリティヘッダー採点',
    'URLの応答の CSP・HSTS・X-Content-Type-Options・X-Frame-Options・Referrer-Policy・Permissions-Policy を100点満点で採点し、A〜Fの評価・各ヘッダーの値・解説と推奨設定例を返す。',
  ),
  {
    slug: 'ssl',
    apiPath: '/ssl/api/inspect',
    title: 'SSL/TLS証明書チェッカー',
    summary:
      'ホスト名へサーバー側から実際に TLS 接続し、配信中の証明書の有効期限・残り日数・発行者・SAN・中間証明書のチェーンを返す（期限30日切れで警告）。接続できないときは CT ログの記録から読む。',
    sends: '入力したホスト名（TLS の SNI としても送る）',
    fetches: true,
    inputSchema: {
      host: z.string().min(1).max(300).describe('ホスト名（例: example.com。URLを渡してもホスト名だけを使う。ポートは 443 のみ）'),
      lang: LANG,
    },
  },
  urlApp(
    'redirect-trace',
    '/redirect-trace/api/trace',
    'リダイレクトチェーン追跡',
    'URLから 301・302・307・308・meta refresh の転送を1ホップずつ追跡し（最大5回）、各ステップのステータス・URL・所要時間と最終到達URLを返す。3回以上の転送には SEO 上の警告を付ける。',
  ),
  {
    slug: 'status-check',
    apiPath: '/status-check/api/check',
    title: 'HTTPステータス一括チェック',
    summary:
      'URLの一覧（1回10件まで）について、HTTPステータス・応答時間・リダイレクト後の最終URLをまとめて返す。リニューアル後の疎通確認やリンク集の生存確認向け。ページ本文は読まない。11件以上は10件ずつ分けて呼ぶ。',
    sends: '入力したURLの一覧',
    fetches: true,
    slow: true,
    inputSchema: {
      urls: z.array(z.string().min(1).max(2048)).min(1).max(10).describe('確認するURLの配列（1〜10件）'),
      lang: LANG,
    },
  },
  {
    slug: 'redirect-map',
    apiPath: '/redirect-map/api/check',
    title: '301リダイレクト対応表チェッカー（1組）',
    summary:
      'サイト移転・リニューアルの「旧URL→新URL」1組について、旧URLの転送をたどり、期待した新URLへ厳密に一致して転送されているかを判定する。302の一時リダイレクト・チェーン・ループ・転送未設定・404も示す。' +
      '対応表が複数組なら1組ずつ呼ぶ（同じIPから1分に60組まで。超えると HTTP 429）。',
    sends: '旧URLと新URL',
    fetches: true,
    inputSchema: {
      from: z.string().min(1).max(2048).describe('旧URL（転送元）'),
      to: z.string().min(1).max(2048).describe('期待する新URL（転送先）'),
      lang: LANG,
    },
  },
  urlApp(
    'link-check',
    '/link-check/api/inspect',
    'リンク切れ・alt属性チェック',
    'URLのページ内のリンク（a href）を抽出して最大40件の生死を確認し、404などのリンク切れ・空のリンク文字・target=_blank の危険な指定を返す。画像の alt の欠落・ファイル名のままの alt も一覧する。同じページを指す # リンクの行き先（id）が取得した HTML にあるかも fragments に返す。対象は渡した1ページだけ（サイト全体はクロールしない）。',
    { slow: true },
  ),
  urlApp(
    'ogp-check',
    '/ogp-check/api/inspect',
    'OGP確認（URL版）',
    'URLのページの og: / twitter: タグを取得して判定し、og:image を実際に取得して寸法まで確認した結果を返す。',
  ),
  urlApp(
    'headings',
    '/headings/api/extract',
    '見出し構造（h1〜h6）抽出',
    'URLのページの h1〜h6 を出現順に返し、h1 が複数・レベル飛ばし・空見出しを指摘する。構成案に貼れる Markdown のアウトラインも返す。',
  ),
  urlApp(
    'structured-data',
    '/structured-data/api/inspect',
    '構造化データ（JSON-LD）抽出・検証',
    'URLのページ内の JSON-LD を全て取り出して @type ごとに返し、JSON の構文エラーを行・列つきで検出する。Article・FAQPage・BreadcrumbList・LocalBusiness・Organization の必須／推奨プロパティの充足も判定する。',
  ),
  urlApp(
    'ai-access',
    '/ai-access/api/check',
    'AIクローラー許可チェッカー',
    'URLのサイトの robots.txt を取得し、GPTBot・ClaudeBot・PerplexityBot・Google-Extended・CCBot・Bytespider など主要AIクローラーごとの許可／拒否と効いた Disallow を返す。llms.txt の有無と X-Robots-Tag も確認する。',
  ),
  {
    slug: 'robots-tester',
    apiPath: '/robots-tester/api/test',
    title: 'robots.txt テスター',
    summary:
      'URLのサイトの robots.txt を取得し、指定した User-agent がそのURLをクロールしてよいかを Google のマッチング仕様（最長一致・同着は Allow 優先）で判定する。効いた規則と負けた規則を行番号つきで返し、構文の警告も出す。',
    sends: '入力したURLとUser-agent名',
    fetches: true,
    inputSchema: {
      url: URL_PARAM('判定したいURL（パスまで含める）'),
      userAgent: z.string().max(300).optional().describe("User-agent 名（例: Googlebot / GPTBot。既定 'Googlebot'）"),
      lang: LANG,
    },
  },
  urlApp(
    'sitemap-check',
    '/sitemap-check/api/check',
    'sitemap.xml 検証',
    'サイトマップを取得して XML 構文を検証し、URL件数・lastmod の分布・サイトマップインデックスの中身（1階層）・エスケープ漏れなどの警告（行番号つき）と、抽出したURLの先頭200件を返す。サイトのURLを渡すと robots.txt から自動発見する。gzip（.xml.gz）にも対応。',
    { urlLabel: 'サイトマップのURL（サイトのトップURLでも可）' },
  ),
  urlApp(
    'hreflang',
    '/hreflang/api/check',
    'hreflang 相互参照チェック',
    'URLのページの hreflang 宣言（link rel=alternate・HTTP の Link ヘッダー）を抽出し、宣言先のページ（10件まで）も取得して返照（return link）があるかを検証する。自己参照・x-default の有無と無効な言語／地域コード（en-UK・jp 等）も判定する。',
    { slow: true },
  ),
  urlApp(
    'mixed-content',
    '/mixed-content/api/check',
    '混在コンテンツチェッカー',
    'https のページに残った http:// の参照（img・script・link・iframe・video・source・CSS の url()）を抽出し、行番号・タグ・直し方と、ブラウザがブロックするか自動で https 化されるかを返す。見つかった http:// のURLへはアクセスしない。',
  ),
  urlApp(
    'image-audit',
    '/image-audit/api/inspect',
    'ページ内画像診断',
    'URLのページ内の img / picture を抽出し、フォーマット（WebP・AVIF 対応）・loading=lazy・width/height の指定・alt を診断する。先頭30枚は HEAD リクエストで実際のファイルサイズと形式まで測る。',
    { slow: true },
  ),
  {
    slug: 'gazou-ichijouhou',
    apiPath: '/gazou-ichijouhou/api/check',
    title: '写真の位置情報チェック（元画像に撮影場所が残っていないか）',
    summary:
      'URLのページから表示中の JPEG と、WordPress の元画像の候補（-幅x高さ・-scaled を外した同じサーバーのURL）を組にして、Exif に撮影場所（GPS の緯度・経度）が残っていないかを調べる。' +
      '1回の呼び出しで offset から5組を判定し、組の一覧（先頭20組）・各画像の状態（found／none／unknown／unsupported）と理由・次に呼ぶ offset（next）を返す。20組すべてを調べるには next が null になるまで offset を 0・5・10・15 と変えて呼ぶ。' +
      '座標・撮影日時の値と画像のバイト列は返さない。「none」は調べた範囲で見つからなかったという意味で、安全の保証ではない。同じIPから10分に40回まで（超えると HTTP 429）。',
    sends: '入力したURL',
    fetches: true,
    slow: true,
    inputSchema: {
      url: URL_PARAM('写真を載せているページのURL'),
      offset: z
        .union([z.literal(0), z.literal(5), z.literal(10), z.literal(15)])
        .optional()
        .describe('何組目から5組を調べるか（0・5・10・15。既定 0）。前回の応答の next を渡す'),
      lang: LANG,
    },
  },
  {
    slug: 'shashin-sozai-moto',
    apiPath: '/shashin-sozai-moto/api/check',
    title: 'HP乗り換え前の写真名義チェック（素材サイト形式の名前・撮影者や権利者の記載）',
    summary:
      'URLのページの HTML にある img・srcset・picture の写真を最大30枚拾い、①ファイル名が素材サイト形式（現在は AdobeStock_数字 のみ）か（stock）、' +
      '②JPEG だけ先頭128KBの XMP・IPTC にある撮影者・クレジット・著作権表記（credits。各60字まで・URL も文字列のまま）を返す。' +
      '1回の呼び出しで offset から10枚を判定し、写真の一覧（ファイル名・URL・形式・stock）・各写真の状態（found＝記載あり／none＝JPEG を読み切って記載なし／unsupported＝JPEG 以外／unknown＝取得や解析が完了しない）と理由・次に呼ぶ offset（next）を返す。' +
      '30枚すべてを調べるには next が null になるまで offset を 0・10・20 と変えて呼ぶ。31件目以降は一覧だけで未検査。CSS の背景画像と JavaScript で後から足される画像は対象外。' +
      '画像のバイト列とページの原文は返さない。権利関係や違法性は判定しない（制作会社へ名義・譲渡・乗り換え後の利用を確かめる手がかり）。同じIPから10分に30回まで（超えると HTTP 429）。',
    sends: '入力したURL',
    fetches: true,
    slow: true,
    inputSchema: {
      url: URL_PARAM('写真を載せているページのURL'),
      offset: z
        .union([z.literal(0), z.literal(10), z.literal(20)])
        .optional()
        .describe('何枚目から10枚を調べるか（0・10・20。既定 0）。前回の応答の next を渡す'),
      lang: LANG,
    },
  },
  {
    slug: 'hp-sumaho-check',
    apiPath: '/hp-sumaho-check/api/check',
    title: 'うちのHP、スマホで見て3つ教えて｜確認依頼カード（電話リンク・横ずれ・文字と拡大）',
    summary:
      'URLのページの HTML と同じサイトの CSS（最大3本・解析は合計96KB／2,000規則まで）から、スマホで人に見てもらうべき3項目を判定する。' +
      '①電話: 本文の電話番号ごとに tel: リンクがあるか（format-detection telephone=no も併記） ②横ずれ: viewport の width=device-width と、body・#wrapper 等の900px以上の固定 width／min-width ' +
      '③文字と拡大: user-scalable=no・maximum-scale=1・body／p の12px未満。各項目を check（要確認）／none（記述なし）／unknown（判定できない・理由つき）で返し、記述の位置（HTMLの行・CSSのファイルと行）・直し方の要点と、' +
      'はい／いいえで答える質問（要確認を優先して最大3問）・ref 付きの共有URLを返す。合否・点数は出さず、実機の表示を判定したものではない。ページと CSS の原文は返さない。同じIPから10分に20回まで（超えると HTTP 429）。',
    sends: '入力したURL',
    fetches: true,
    slow: false,
    inputSchema: { url: URL_PARAM('確かめるホームページのURL'), lang: LANG },
  },
  urlApp(
    'hp-seisakuhi-url',
    '/hp-seisakuhi-url/api/parts',
    '参考サイトのURLから、制作会社に聞くことリスト',
    '参考にしたいサイトのトップページを1回だけ取得し（先頭256KBまで）、HTMLで見えた8つの部品（予約を含むリンクと行き先のホスト・フォームの数と文章欄／メール欄／電話欄の有無・検索欄・地図の埋め込みとリンク・RSS/Atom の配信リンク・hreflang と言語切替のリンク・nav と footer の同じサイトへのリンクの文言・技術スタック台帳のネットショップとの一致）を、事実の1行・根拠（タグ名・文言。1件40字まで）・見つからなければ「トップページでは見つからず」と返す。部品ごとに制作会社へ聞く質問文と、相談メモの末尾に入れる注記も返す。用途・機能の有無は断定せず、金額・相場は出さない。ページの原文は返さない。',
    { urlLabel: '参考にしたいサイトのURL' },
  ),
  urlApp(
    'tech-detect',
    '/tech-detect/api/detect',
    '技術スタック検出',
    'URLのページの HTML と応答ヘッダーのシグネチャから、CMS（WordPress・Shopify・Wix・STUDIO 等）・フレームワーク・CDN・解析タグ（GA4/GTM）・Webフォントを推定し、そう判断した根拠（どこで何に合致したか）と一緒に返す。',
  ),
  urlApp(
    'gaibu-soushinsaki',
    '/gaibu-soushinsaki/api/inventory',
    '外部タグ棚卸し（解析・広告・SNS埋め込み）',
    'URLのページを1回だけ取得し、HTMLに書かれた script の src・img・iframe の外部ホストとインラインの設置スニペットを対応表（Google・Meta・Microsoft・LinkedIn・LINEヤフー・X の主要18サービス）と照合する。会社数・サービスごとの明細（一般的な用途・止める場所・公式資料の出典）・終了済みサービス（UA・オプティマイズ）の数・表にない外部ホストと、確認用の棚卸し表（CSV）を返す。HTMLに書かれたタグだけを見るもので、実際の送信や法令への適合は判定しない（タグマネージャー経由のタグは見えない）。',
    { urlLabel: '棚卸しする自社サイトのページのURL' },
  ),
  urlApp(
    'feed-check',
    '/feed-check/api/check',
    'RSS/Atomフィード検証',
    'フィードを自動発見して取得し、XML の構文・必須要素・記事一覧・文字化け・日付形式（RSS は RFC 822・Atom は RFC 3339）を検証する。itunes 名前空間のあるフィードは Apple Podcasts の必須要素も確認する。',
    { urlLabel: 'フィードのURL（サイトのURLでも可。フィードを自動発見する）' },
  ),
  urlApp(
    'favicon-check',
    '/favicon-check/api/inspect',
    'faviconチェッカー',
    'URLのページの favicon.ico・link rel=icon・apple-touch-icon・Web App Manifest のアイコン宣言を抽出し、1件ずつ実際に取得して形式・実寸法（ICO は内包サイズ全部）・容量を返す。',
  ),
  {
    slug: 'dns',
    apiPath: '/dns/api/lookup',
    title: 'DNSレコードチェッカー',
    summary:
      'ドメインの A・AAAA・CNAME・MX・TXT・NS・SOA・CAA を Cloudflare の DNS over HTTPS（1.1.1.1）で引いて返す。www の向き先・SPF が1本か・CAA の有無も判定する。',
    sends: '入力したドメイン名',
    fetches: false,
    inputSchema: { domain: DOMAIN_PARAM, lang: LANG },
  },
  {
    slug: 'dns-propagation',
    apiPath: '/dns-propagation/api/check',
    title: 'DNS伝播チェック',
    summary:
      'ドメインとレコード種別を5つの公開DNSリゾルバ（Cloudflare・Google・OpenDNS ほか）へ同時に問い合わせ、回答が一致しているかを返す。TTL と SOA serial から「反映待ち」と「設定ミス」を切り分けられる。expected を渡すと期待する値と一致したかも判定する。',
    sends: '入力したドメイン名とレコード種別（と期待する値）',
    fetches: false,
    inputSchema: {
      domain: DOMAIN_PARAM,
      type: z.enum(['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'CAA']).optional().describe("レコード種別（既定 'A'）"),
      expected: z.string().max(256).optional().describe('期待する値（例: 192.0.2.10。渡すと各リゾルバの回答と照合する）'),
      lang: LANG,
    },
  },
  {
    slug: 'email-dns',
    apiPath: '/email-dns/api/check',
    title: 'メール設定チェッカー（MX・SPF・DKIM・DMARC）',
    summary:
      'ドメインの MX・SPF・DKIM・DMARC を引いて診断する。SPF は include: をたどって DNS ルックアップ10回の上限を実測し、DMARC のポリシーを解釈して Gmail 送信者ガイドライン（2024年〜）への適合も判定する。DKIM はセレクタが分からないと確認できないため、省略時は代表的なセレクタを当てる（見つからなくても DKIM が無いとは限らない）。',
    sends: '入力したドメイン名と DKIM セレクタ',
    fetches: false,
    inputSchema: {
      domain: DOMAIN_PARAM,
      selector: z
        .string()
        .max(200)
        .optional()
        .describe('DKIM セレクタ（例: google / selector1。カンマ区切りで3個まで。省略時は代表的なものを当てる）'),
      lang: LANG,
    },
  },
  {
    slug: 'domain-info',
    apiPath: '/domain-info/api/lookup',
    title: 'ドメイン情報・期限チェッカー（RDAP）',
    summary:
      'ドメインを RDAP（WHOIS の後継）で引き、レジストラ・作成日・有効期限と残り日数・ステータス（clientHold 等）・ネームサーバーを返す。RDAP 非対応の TLD（.jp を含む）はその旨を返す。登録者・管理者の個人情報は読まない。',
    sends: '入力したドメイン名',
    fetches: false,
    inputSchema: { domain: DOMAIN_PARAM, lang: LANG },
  },
  {
    slug: 'domain-availability',
    apiPath: '/domain-availability/api/check',
    title: 'ドメイン空き一括チェック',
    summary:
      'サービス名・屋号の候補1つについて、.com / .net / .org / .jp / .co.jp / .dev / .io / .ai / .app / .co の登録有無を RDAP と公開DNSでまとめて判定する。判定は「登録済み／未登録の可能性／判定不能」の3値で、空きは断定しない。',
    sends: '入力した名前',
    fetches: false,
    slow: true,
    inputSchema: {
      name: z.string().min(1).max(253).describe('調べる名前（例: firstch。firstch.com のように TLD つきで渡してもよい）'),
      lang: LANG,
    },
  },
  {
    slug: 'lookalike-domain',
    apiPath: '/lookalike-domain/api/check',
    title: '偽ドメイン見分け（取引先と照合）',
    summary:
      '差出人のメールアドレス（またはドメイン）を、取引先のドメイン（最大50件）と照合し、ローマ字の表記ゆれ・TLDの入れ替え・1文字違い・見た目の似た文字（punycode を含む）などで似せた偽ドメインかを判定する。違う文字の位置（diff）と、差出人のドメインの登録日（RDAP）・MX も返す。trusted を省くと照合はせず、登録日と MX だけを返す。振込先の変更や請求書のメールの確認に。' +
      '同じIPから10分に30回まで（超えると HTTP 429）。',
    sends: '差出人のアドレスと、渡した取引先のドメイン一覧',
    fetches: false,
    inputSchema: {
      sender: z
        .string()
        .min(1)
        .max(320)
        .describe('差出人のメールアドレスかドメイン（例: keiri@example.co.jp。「表示名 <addr>」の形でもよい）'),
      trusted: z
        .array(z.string().min(1).max(320))
        .max(50)
        .optional()
        .describe('照合する取引先のドメイン（最大50件。例: ["example.co.jp"]）。省くと登録日と MX だけを返す'),
      lang: LANG,
    },
  },
  {
    slug: 'myip',
    apiPath: '/myip/api/info',
    title: 'IP・リクエスト情報の確認',
    summary:
      'この MCP サーバーが動いている端末から apps.first-ch.com へ届いたリクエストを見て、グローバルIP・推定国/都市・回線（ASN）・HTTP/TLS の方式・User-Agent・主要リクエストヘッダーを返す。VPN の切り替え確認などに使う。',
    sends: 'リクエストそのもの（端末のグローバルIPとヘッダー）',
    fetches: false,
    inputSchema: { lang: LANG },
  },
  urlApp(
    'brand-fetch',
    '/brand-fetch/api/extract',
    'ブランド情報抽出',
    'サイトのロゴ・ファビコン・主要配色・会社説明を抽出して返す。配色は CSS の出現頻度順で、白地・黒地とのコントラスト比つき。画像は URL と寸法だけを返す。提案書やモックの仮ブランド作りに使う。',
    { urlLabel: 'サイトのURLまたはドメイン（例: example.com）' },
  ),
  {
    slug: 'tone-check',
    apiPath: '/tone-check/api/check',
    title: 'ビジネス文面のニュアンスチェック（AI）',
    summary:
      '日本語のビジネスメール・提案文の失礼・曖昧・二重敬語・催促のきつさを「相手にどう受け取られるか」の観点で指摘し、言い換え候補を返す。英訳して送るときの文化的な誤解ポイントも添える。',
    sends: '入力した文面',
    ai: true,
    slow: true,
    inputSchema: {
      text: z.string().min(1).max(2000).describe('確認する日本語の文面（2000文字まで）'),
      lang: LANG,
    },
  },
  {
    slug: 'hondai-wariai',
    apiPath: '/hondai-wariai/api/check',
    title: 'そのGoogleリンク、ログインなしで開く？（共有リンクの確認）',
    summary:
      'Google のドキュメント・スプレッドシート・スライド・ドライブのファイルとフォルダの共有リンクを1つ受け取り、ログインしていない状態で Google へ1回だけ問い合わせて、相手側から見た状態を返す。' +
      'verdict は login（ログインが必要）・public（ログインなしで閲覧できる見込み。fileName にファイル名）・not_found（見つからない）・unknown（判定できない。reason に理由）のどれか。直し方（steps）と Google 公式ヘルプのリンク、チームに伝える一言（share）も返す。' +
      'サーバーは URL からファイルIDだけを取り出し、docs.google.com・drive.google.com の決まった形の URL に組み直して問い合わせる（転送は追わない・5秒・64KB）。Google 以外のサービスや「ウェブに公開」の URL（/d/e/…）は受けない。同じIPから1分に5回まで。',
    sends: '入力した Google の共有リンク',
    fetches: true,
    inputSchema: {
      url: z
        .string()
        .min(1)
        .max(2048)
        .describe('Google の共有リンク（docs.google.com の document・spreadsheets・presentation、drive.google.com の file・folders・open?id=。2048文字まで）'),
      lang: LANG,
    },
  },
  {
    slug: 'lp-persona-check',
    apiPath: '/lp-persona-check/api/check',
    title: 'LP文言・ペルソナ反応チェッカー（AI）',
    summary:
      'LP・サービス紹介の訴求文を、選んだ業種（士業・EC・BtoB SaaS）の疑似ペルソナ3人の視点で読み、分かりやすさ・信頼性・購買意欲への影響の推定スコア、敬語トーンの強弱（5段階）、ペルソナごとの反応、言い換え案を返す。疑似ペルソナによる推測で、実在の顧客の反応ではない。',
    sends: '入力した訴求文と業種',
    ai: true,
    slow: true,
    inputSchema: {
      text: z.string().min(1).max(2000).describe('評価する訴求文（2000文字まで）'),
      industry: z.enum(['shigyo', 'ec', 'saas']).describe("想定する業種（'shigyo'＝士業 / 'ec'＝EC / 'saas'＝BtoB SaaS）"),
      lang: LANG,
    },
  },
  {
    slug: 'ja-readability-check',
    apiPath: '/ja-readability-check/api/check',
    title: '和文可読性チェッカー',
    summary:
      'URLのページの本文の日本語タイポグラフィを、PC とスマホの画面幅で推定して診断する。1文字だけの孤立行・句読点や閉じ括弧の行頭禁則・1行の文字数（35〜40字の目安）・和文フォントのフォールバック欠けを該当箇所つきで返す。ページとその CSS（8本まで）を取得する。',
    sends: '入力したURL',
    fetches: true,
    slow: true,
    inputSchema: {
      url: URL_PARAM(),
      cpl: z.number().int().min(10).max(80).optional().describe('1行の文字数（10〜80の整数）。省略時は CSS から推定する'),
      lang: LANG,
    },
  },
  {
    slug: 'faq-site-diff',
    apiPath: '/faq-site-diff/api/check',
    title: 'FAQ×サイト 記載差分チェッカー',
    summary:
      'FAQ・ヘルプページと本体サイトのページ（3件まで）の料金・営業時間・電話番号・日付・「〇日以内」などの記載を突き合わせ、食い違う箇所を返す。FAQ の更新漏れ探しに使う。',
    sends: '入力したURL',
    fetches: true,
    slow: true,
    inputSchema: {
      faq: URL_PARAM('FAQ・ヘルプページのURL'),
      sites: z.array(z.string().min(1).max(2048)).min(1).max(3).describe('比べる本体サイトのページURLの配列（1〜3件。FAQ と同じURLは不可）'),
      lang: LANG,
    },
  },
  {
    slug: 'nap-check',
    apiPath: '/nap-check/api/check',
    title: '会社名・住所・電話の表記ゆれチェッカー（NAP）',
    summary:
      '同じサイトのページ（3件まで・同じオリジン）の表示テキスト・フッター・tel: リンク・JSON-LD から会社名・住所・電話番号・営業時間を拾い、ページ間や構造化データとの表記ゆれ・不一致候補を返す。ローカルSEOの下調べに使う。' +
      '同じIPから10分に10回まで（超えると HTTP 429）。',
    sends: '入力したURL',
    fetches: true,
    slow: true,
    inputSchema: {
      urls: z.array(z.string().min(1).max(2048)).min(1).max(3).describe('照合するページURLの配列（1〜3件・同じサイト）'),
      lang: LANG,
    },
  },
  {
    slug: 'shuusei-irai-memo',
    apiPath: '/shuusei-irai-memo/api/check',
    title: '電話番号を変えた後、HPに残る旧番号と「押すと旧番号」を探す',
    summary:
      'HPのURLと旧番号・新番号（日本の0始まり10〜11桁）を受け取り、robots.txt を守って sitemap.xml（無ければトップの同じホストへのリンク）から同じサイトの最大10ページ（各先頭512KB・全体20秒）を1件ずつ取得し、旧番号が残る場所を返す。' +
      '比べるのは1つのテキストノードの中・tel: のリンク先・JSON-LD の telephone だけで、番号は数字だけにそろえる（全角・ハイフン・括弧を除き、+81 は 0）。別々の要素にまたがる数字はつなげない。' +
      '場所ごとにページのパス・場所の種類（本文／電話ボタンのリンク先／検索エンジン向け店舗情報）・直前の見出し・見つかった表記・前後20字を返し、表示は新番号なのにリンク先が旧番号のボタンの数（mismatch）と、確認したページ n/10・取得できなかったページ・512KBで打ち切ったページの行（scopeLine）を返す。' +
      '画像・PDF・スクリプトで出る文字は見ない。住所・料金・営業時間は探さない。ページの原文は返さない。同じIPから10分に10回まで（超えると HTTP 429）。',
    sends: '入力したURLと旧番号・新番号',
    fetches: true,
    slow: true,
    inputSchema: {
      url: URL_PARAM('調べるHPのURL（トップページ）'),
      old: z.string().min(1).max(40).describe('旧電話番号（例: 03-0123-4567。全角・括弧・+81 も可。40文字まで）'),
      new: z.string().min(1).max(40).describe('新電話番号（旧番号と別の番号。40文字まで）'),
      lang: LANG,
    },
  },
  urlApp(
    'notice-check',
    '/notice-check/api/check',
    '公開直後のダミーテキスト・消し忘れチェック',
    '公開URLのトップと、トップのナビにある同じサイトのページを最大6本（各512KB・全体12秒まで）取得し、消し忘れ候補を6種類で返す: 日本語ダミー文の定型句（ここにテキストが入ります 等）・仮の値（〇〇・【会社名】・000-0000-0000）・lorem ipsum・WordPress の初期状態（Hello world!・サンプルページ・Just another WordPress site）・デモ／placehold 系の画像・localhost や staging などテスト環境へのリンク。' +
      'ページごとに状態（checked＝検査済み / unreadable＝JavaScript で描くページ等で本文を読めず未検査 / failed＝取得不能 / limit＝12秒の上限で打ち切り）と、一致した語句・前後の短い抜粋・直近の見出しを返す。未検査のページは checked の数に入れない。' +
      '「例：」「記入例」直後の例示と script・style の中は数えない。法定表記の判定・点数化・修正案はしない。同じIPから10分に10回まで。',
    { slow: true, urlLabel: '調べる公開URL（サイトのトップページ）' },
  ),
  urlApp(
    'site-freshness',
    '/site-freshness/api/check',
    '終わった告知の残り探し（休業・キャンペーンの期限をURLで確認）',
    '入力した1ページの取得HTMLだけ（先頭512KB・8秒まで。他ページ・PDF・JavaScript で出る本文は見ない）を読み、年付きの日付（2025年12月28日・2025/12/28・2025.12.28・令和7年12月28日）と同じ文の中の告知語（休業・休診・臨時休業・営業時間・開催・説明会・キャンペーン・セール・受付・締切）がそろう箇所のうち、終了日が日本時間の今日より前のものを「期限が過ぎた告知候補」として返す。' +
      '期間（〜・から…まで）は終了日で比べ、今日・未来の終了日と、time 要素や一覧の行頭にある日付だけのもの（掲載日）は外す。各候補は種別・終了日・何日過ぎたか・前後30字の抜粋（日付の部分を分けて）を返す。年なしの日付と実在しない日付は「読めなかった日付」に分けて件数に入れない。' +
      '先頭は候補件数・確認した範囲（KB と打ち切りの有無）・次にすることの3段。日本語のページ向け。機械的な抽出のため、記録として残す告知も候補に出る。ページの原文は返さない。同じIPから10分に20回まで。',
    { urlLabel: '確認するページのURL' },
  ),
  {
    slug: 'mibare-check',
    apiPath: '/mibare-check/api/check',
    title: '最寄り駅を隠す毎日1問（架空の人の投稿を2か所だけ直す）',
    summary:
      '日本時間の日付ごとに全員共通の1問（架空の町の8駅と、架空の人の何気ない投稿8件 c1〜c8）について、言い換える投稿を2件まで選ぶと、残る候補駅の数と駅の番号を返す。' +
      'final を true にすると答え合わせも返す: 最も効いた2件の組み合わせ（手がかりID と見出し）・それぞれ単独で当てはまる駅の数・2件が重なって1駅になる経緯・各投稿の単独の駅数・2か所の選び方28通りのうち直しても1駅のまま残る割合・共有用の文。' +
      '投稿の文はページ（apps.first-ch.com/mibare-check/）にだけあり、この API は文を返さない。実在の人・地名は扱わず、利用者の投稿文やURLは受け取らない。同じIPから10分に240回まで。',
    sends: '問題の日付と選んだ投稿の番号',
    inputSchema: {
      day: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('問題の日付（YYYY-MM-DD・日本時間の今日か前日。省略時は今日）'),
      picks: z
        .array(z.enum(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8']))
        .max(2)
        .refine((a) => new Set(a).size === a.length, { message: '同じ手がかりIDを2回選べません' })
        .optional()
        .describe('言い換える投稿の手がかりID（c1〜c8・重複なしで2件まで。省略時は0件）'),
      final: z.boolean().optional().describe('true なら答え合わせ（result）も返す。既定 false'),
      lang: LANG,
    },
  },
  urlApp(
    'sankou-url',
    '/sankou-url/api/cite',
    'そのWebページ、レポートの参考文献に書ける？ URLで3項目を判定',
    'レポートで引用したいWebページを1回だけ取得し（先頭512KBまで）、題名（og:title → title）・著者（meta author → JSON-LD author）・運営者（og:site_name → JSON-LD publisher.name → 無ければホスト名で代わりに書く）・更新日（JSON-LD dateModified → article:modified_time → 本文の『更新日』『最終更新』の前後。西暦と令和だけを YYYY-MM-DD に）を、取れたか・取得元つきで返す。' +
      '著者・運営者・更新日の3項目のうち取れた数（score）と判定（ok＝書ける／caution＝確かめれば書ける／hard＝このままでは書きにくい）、取れない項目ごとの一言、SIST 02 の並びの参考文献の1行（著者. “ページ名”. サイト名. 更新日. URL, (参照 YYYY-MM-DD).・取れない項目は［　］のまま）を返す。' +
      '推測で埋めず、ページの良し悪しは判定しない。形式は授業・先生の指定が優先。ページの本文は返さない。同じIPから1分に10回まで（超えると HTTP 429）。',
    { urlLabel: '引用したいWebページのURL' },
  ),
  urlApp(
    'furui-js',
    '/furui-js/api/check',
    'URLを入れると、HPの古い部品と制作会社への依頼文が出る',
    'URLのページを1回だけ取得し、script[src] から jQuery・jQuery UI・Bootstrap・Lodash・Moment.js・AngularJS・Vue.js・Swiper の8種類を探して版を確定する（ファイル名 → CDN のパス → ?ver=〈WordPress 本体・テーマの版と同じ値、プラグイン・テーマの中の部品は使わない〉→ ファイル先頭2KBのコメント〈最大8本〉）。' +
      '版が確定した部品ごとに OSV（api.osv.dev）へ部品名と版だけを1回照会し、判定（action＝要対応：修正版のある既知の記録あり／watch＝様子見：版不明・照会できない・修正版の無い記録だけ／ok＝問題なし／none＝8種類が1つも見つからない。問題なしとは言わない）と、部品ごとの版・検出根拠・記録のID（osv.dev のリンク）・上げる先の版（該当した記録の修正版の最大値）・メジャー版をまたぐか（majorJump）を返す。' +
      '制作会社への依頼文（request）と、URLを入れない共有の1行（share）も返す。確定できない版は「版不明」として判定しない。攻撃の再現・総合点数・巡回はしない。ページの本文は返さない。同じIPから1分に5回まで（超えると HTTP 429）。',
    { urlLabel: '調べる自社HPのページのURL（そのページ1枚だけを調べる）', sends: '入力したURL（OSV へは部品名と版だけ）' },
  ),
  {
    slug: 'zangyo-yukyu-ichi',
    apiPath: '/zangyo-yukyu-ichi/api/check',
    title: '自社求人の固定残業代、掲載前に3点確認して直す',
    summary:
      '固定残業代を使う求人について、厚生労働省が求人に書くよう求める3点（①固定残業代を除いた基本給の額 ②固定残業代の時間数と金額 ③固定残業時間を超えた分を追加で払う旨）が原文にあるかを確かめる。' +
      'url を渡すと採用ページを robots.txt に従って1回だけ取得し（5秒・1MB・転送3回まで。ログインが要るページは取らない）、見出し・表・表の列ごとに募集の候補へ分けて、候補ごとに判定を返す（next=pick）。募集を見つけられない・画像だけ等のときは next=paste と理由を返す。' +
      'text を渡すとその募集1件の本文を判定する（外へは取りに行かない）。各点は found（原文の候補あり・抜き出しは1か所90字まで）／missing（この本文の中では見つからない・②は足りない方を lacks に）／unknown（本文が短い・文字化け・画像だけ）。' +
      '「固定残業代なし」の明記（none_stated）・関連する言葉が無い（no_terms）・1件に分けられない／試用期間の条件が本採用と同じ所に混ざる（blocked）は別の kind で返す。拾った数字（values）と、厚労省の記載例の形の直した文（fix）も返す。' +
      '③は時間外の記載で足り、休日・深夜の語が無いだけで不足にしない。違法かどうか・未払い額・割増の過不足は判定しない。ページの原文は返さない。URL は同じIPから1分に10回まで。',
    sends: '入力したURL、または貼り付けた募集の本文',
    fetches: true,
    inputSchema: {
      url: z.string().min(1).max(2048).optional().describe('自社の採用ページのURL（http/https。スキームを省くと https:// を補う）。url と text はどちらか1つだけ'),
      text: z.string().min(1).max(8000).optional().describe('募集1件の本文（日本語・8,000字・400行まで）。url と text はどちらか1つだけ'),
      lang: LANG,
    },
  },
  {
    slug: 'kyuryobi-ics',
    apiPath: '/kyuryobi-ics/api/schedule',
    title: '給料日・引き落とし日を、休日ずらし込みでカレンダー購読',
    summary:
      '毎月の支払日の条件（日＝1〜31 か "end"〈月末〉・休業日なら prev〈前の営業日〉／next〈後の営業日〉／none〈そのまま〉・名前10字まで）を最大5行受け、日本時間の今月から months か月分（1〜24・既定6）の、ずらした後の日付・条件どおりの日・ずれたか・休業日の理由を返す。' +
      '休業日は土曜・日曜・内閣府「国民の祝日」の表にある日（振替休日・国民の休日を含む）・12/31〜1/3。31日などが無い月は月末にする。祝日が未公表の年にかかる日は date が null。' +
      '購読用の .ics の URL（icsUrl・webcalUrl・googleUrl）と、カレンダーに入る月数（今月から祝日が公表されている年の12月まで・最長24か月）も返す。条件はURLに入るだけで保存しない。' +
      '実際の支払日は会社・カード会社の規定で確かめること。同じIPから1分に20回まで。',
    sends: '各行の日・休業日の扱い・名前（10字まで）',
    fetches: false,
    inputSchema: {
      rules: z
        .array(
          z.object({
            day: z
              .union([z.number().int().min(1).max(31), z.literal('end')])
              .describe('毎月の日（1〜31 の整数。短い月はその月の最後の日）か "end"（月末）'),
            shift: z
              .enum(['prev', 'next', 'none'])
              .optional()
              .describe('休業日のとき: prev＝前の営業日・next＝後の営業日・none＝そのまま（既定 prev）'),
            name: z.string().max(10).regex(/^[^,]*$/, '半角のカンマは使えない').optional().describe('カレンダーに出す名前（10字まで・半角のカンマは不可。省略時は「支払日」）'),
          }).strict(),
        )
        .min(1)
        .max(5)
        .describe('毎月の条件（1〜5行）'),
      months: z.number().int().min(1).max(24).optional().describe('返す月数（日本時間の今月から・1〜24・既定6）'),
      lang: LANG,
    },
  },
  {
    slug: 'kyou-tsukaeru',
    apiPath: '/kyou-tsukaeru/api/limit',
    title: '今日使える金額（残りの予算と日数から今日の上限）',
    summary:
      '残りの生活費（budget）を、今日（日本時間。date で指定も可）から期間の最後の日までの日数（今日を含む）で割り、今日の上限（円未満切り捨て）・今日使った額（spent）を引いた残り・上限を超えたかを返す。' +
      '期間は「次の給料日の前日まで」（payday＝毎月の日1〜31・31は末日・休業日なら前の営業日へずらす）か「月末まで」（period: month）。休業日は土曜・日曜・内閣府「国民の祝日」の表にある日・12/31〜1/3。' +
      '目安の計算で、実際の残高は口座で確かめること。何も保存しない。同じIPから1分に30回まで。',
    sends: '生活費・今日使った額・期間の種類・給料日・日付（任意）',
    fetches: false,
    inputSchema: {
      budget: z.number().int().min(1).max(99999999).describe('期間の最後の日までに使える残りの生活費（円・1〜99,999,999）'),
      spent: z.number().int().min(0).max(9999999).optional().describe('今日すでに使った額（円・0〜9,999,999・既定0）'),
      period: z.enum(['payday', 'month']).optional().describe('payday＝次の給料日の前日まで・month＝月末まで（既定 payday）'),
      payday: z.number().int().min(1).max(31).optional().describe('給料日（毎月の日1〜31・31は末日。period が payday のとき使う・既定25）'),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('今日として扱う日付（YYYY-MM-DD・2000-01-01〜2100-12-31・既定は日本時間の今日）'),
      lang: LANG,
    },
  },  urlApp(
    'nocode-iko-check',
    '/nocode-iko-check/api/check',
    'STUDIO・Wixから乗り換える前の移行チェック',
    '公開サイトのトップページを1回と、同じサイトの sitemap.xml（索引なら子の sitemap を最大6本）だけを取得し、使っているサービス（STUDIO・Wix・ペライチ・Framer・Webflow）の判定と根拠、sitemap から数えたページ数と、子 sitemap の名前・URLの形から推定した CMS 部分（ブログ・お知らせなど）、乗り換えで作り直しになる5項目（フォーム・予約や地図などの外部の埋め込み・動き・多言語・独自ドメイン）と、制作会社に聞く質問文を返す。全ページの巡回・コードへの変換・見た目の一致率・保存はしない。ページと sitemap の原文は返さない。同じ接続元から10分に20回までが目安。',
    { urlLabel: '今のサイトのURL（トップページ）', slow: true },
  ),
];

const toolName = (slug) => `app_${slug.replace(/-/g, '_')}`;

function buildDescription(d) {
  return [
    d.summary,
    `apps.first-ch.com${d.slug === 'myip' ? '/myip/' : `/${d.slug}/`} と同じ処理（POST ${d.apiPath}）。`,
    SENDS(d.sends),
    d.fetches ? FETCHES : '',
    d.ai ? `文面は Cloudflare Workers AI（Cloudflare 上の言語モデル）に渡して判定する。${AI_LIMIT}` : '',
    RESULT,
  ]
    .filter(Boolean)
    .join('');
}

/** server.mjs が登録する定義（name・title・description・inputSchema と呼び出しに使う値） */
export const APP_TOOLS = DEFS.map((d) => ({
  name: toolName(d.slug),
  slug: d.slug,
  apiPath: d.apiPath,
  summary: d.summary,
  title: `${d.title}［apps.first-ch.com へ送信］`,
  description: buildDescription(d),
  inputSchema: d.inputSchema,
  timeoutMs: d.slow ? SLOW_TIMEOUT_MS : DEFAULT_TIMEOUT_MS,
  ai: Boolean(d.ai),
}));

// ---------------------------------------------------------------------------
// HTTP 呼び出し
// ---------------------------------------------------------------------------

export class AppsApiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'AppsApiError';
    Object.assign(this, details);
  }
}

/** ベース URL を決める（引数 > 環境変数 > 既定）。http(s) 以外・パスつきは受けない */
export function resolveBaseUrl(raw = process.env[APPS_BASE_URL_ENV]) {
  const value = (raw ?? '').trim() || DEFAULT_APPS_BASE_URL;
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new AppsApiError(`${APPS_BASE_URL_ENV} が URL として読めません: ${value}`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new AppsApiError(`${APPS_BASE_URL_ENV} は http:// か https:// で指定してください: ${value}`);
  }
  return u.origin;
}

/** API へ送る本文（lang は送らずパスで切り替える。undefined の項目は落とす） */
export function buildRequestBody(args = {}) {
  const body = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === 'lang' || v === undefined) continue;
    body[k] = v;
  }
  return body;
}

const HINT_BY_STATUS = {
  429: '回数制限に達しました。しばらく（AI のアプリは10分ほど・1日の上限なら日本時間9時以降）おいてから呼び直してください。',
  413: '入力が大きすぎます。',
  502: '相手のサイトに届かなかったか、応答が返りませんでした。',
};

/**
 * 定義1件ぶんの API を呼び、応答の JSON を返す。
 * 失敗（タイムアウト・接続失敗・HTTP エラー・JSON でない応答）は AppsApiError を投げる
 * （MCP ではツールのエラー＝isError として呼び出し側に返る）。
 */
export async function callAppTool(def, args = {}, opts = {}) {
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const base = resolveBaseUrl(opts.baseUrl ?? process.env[APPS_BASE_URL_ENV]);
  const version = opts.version ?? '0.0.0';
  const timeoutMs = opts.timeoutMs ?? def.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const path = `${args.lang === 'en' ? '/en' : ''}${def.apiPath}`;
  const url = `${base}${path}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  let text;
  try {
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'user-agent': `first-ch-tools-mcp/${version}`,
        },
        body: JSON.stringify(buildRequestBody(args)),
        // POST の 301/302 を追うと GET に化けて 405 になるため、転送は追わずにエラーにする
        redirect: 'manual',
        signal: controller.signal,
      });
      text = await res.text();
    } catch (err) {
      if (controller.signal.aborted) {
        throw new AppsApiError(
          `${url} の応答が ${Math.round(timeoutMs / 1000)} 秒以内に返りませんでした（タイムアウト）。時間をおいて呼び直してください。`,
          { code: 'timeout', url },
        );
      }
      const cause = err?.cause?.code || err?.cause?.message || err?.message || String(err);
      throw new AppsApiError(`${url} に接続できませんでした（${cause}）。ネットワーク接続を確認してください。`, {
        code: 'network',
        url,
      });
    }
  } finally {
    clearTimeout(timer);
  }

  const status = res.status;
  if (status >= 300 && status < 400) {
    throw new AppsApiError(
      `${url} が転送（HTTP ${status} → ${res.headers.get('location') ?? '転送先なし'}）を返しました。API のパスが変わった可能性があります。`,
      { code: 'redirect', status, url },
    );
  }
  if (text.length > MAX_RESPONSE_CHARS) {
    throw new AppsApiError(`${url} の応答が大きすぎます（${text.length} 文字）。`, { code: 'too_large', status, url });
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    const type = res.headers.get('content-type') ?? '不明';
    const head = text.replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new AppsApiError(
      `${url} の応答が JSON ではありません（HTTP ${status}・content-type: ${type}）。先頭: ${head || '（空）'}`,
      { code: 'not_json', status, url },
    );
  }

  if (!res.ok) {
    const errCode = data && typeof data === 'object' && typeof data.error === 'string' ? data.error : '';
    const message = data && typeof data === 'object' && typeof data.message === 'string' ? data.message : '';
    const parts = [`apps.first-ch.com がエラーを返しました（HTTP ${status}${errCode ? `・${errCode}` : ''}）`];
    if (message) parts.push(message);
    if (HINT_BY_STATUS[status]) parts.push(HINT_BY_STATUS[status]);
    throw new AppsApiError(parts.join(': '), { code: errCode || `http_${status}`, status, url, body: data });
  }
  return data;
}
