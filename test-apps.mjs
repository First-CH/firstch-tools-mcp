// apps.mjs（apps.first-ch.com の API を呼ぶ app_* ツール）のテスト。実ネットワークは使わない。
// - fetch を差し替えて、リクエストの URL・メソッド・ヘッダー・本文と、応答の受け渡し・エラーの形を確かめる
// - 定義表が FirstCHApps の functions/_shared/apps-registry.ts の一覧と一致することを確かめる
//   （隣のリポジトリが無い環境では飛ばす。場所は FIRSTCH_APPS_REPO で指定できる）
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  APP_TOOLS, callAppTool, buildRequestBody, resolveBaseUrl, AppsApiError,
  DEFAULT_APPS_BASE_URL, DEFAULT_TIMEOUT_MS, SLOW_TIMEOUT_MS,
} from './apps.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const byName = Object.fromEntries(APP_TOOLS.map((d) => [d.name, d]));
let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok - ${label}`);
};

/** 呼ばれた引数を記録し、決めた応答を返す fetch の偽物 */
function mockFetch(respond) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : undefined });
    return respond(url, init);
  };
  fn.calls = calls;
  return fn;
}
const jsonRes = (obj, status = 200, headers = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });

// ---------------------------------------------------------------------------
// 定義表そのもの
// ---------------------------------------------------------------------------
{
  assert.ok(APP_TOOLS.length >= 30, `定義が少なすぎる: ${APP_TOOLS.length}`);
  const names = new Set();
  for (const d of APP_TOOLS) {
    assert.match(d.name, /^app_[a-z0-9_]+$/, d.name);
    assert.equal(d.name, `app_${d.slug.replace(/-/g, '_')}`);
    assert.ok(!names.has(d.name), `重複: ${d.name}`);
    names.add(d.name);
    assert.match(d.apiPath, new RegExp(`^/${d.slug}/api/[a-z]+$`), `${d.name}: apiPath ${d.apiPath}`);
    assert.ok(d.title.includes('apps.first-ch.com'), `${d.name}: title に送信先が無い`);
    assert.ok(d.description.includes('apps.first-ch.com へ送って処理する'), `${d.name}: 送信の明記が無い`);
    assert.ok(d.description.includes('サーバーには保存されない'), `${d.name}: 保存しない旨が無い`);
    assert.ok('lang' in d.inputSchema, `${d.name}: lang が無い`);
    // inputSchema は z.object に包める（server.mjs と同じ扱い）
    z.object(d.inputSchema);
    assert.ok([DEFAULT_TIMEOUT_MS, SLOW_TIMEOUT_MS].includes(d.timeoutMs));
  }
  assert.equal(names.has('app_wp_check'), false);
  assert.equal(names.has('app_henji_kuru'), false);
  // AI を使う2本は回数制限を説明に書く
  for (const n of ['app_tone_check', 'app_lp_persona_check']) {
    assert.equal(byName[n].ai, true);
    assert.match(byName[n].description, /回数制限あり/);
    assert.match(byName[n].description, /1日50回/);
    assert.match(byName[n].description, /10分に5回/);
    assert.equal(byName[n].timeoutMs, SLOW_TIMEOUT_MS, 'AI 側のタイムアウト45秒より長く待つ');
  }
  assert.equal(APP_TOOLS.filter((d) => d.ai).length, 2);
  assert.match(byName.app_nap_check.description, /10分に10回/);
  assert.match(byName.app_redirect_map.description, /1分に60組/);
  assert.match(byName.app_lookalike_domain.description, /10分に30回/);
  assert.match(byName.app_lookalike_domain.description, /取引先のドメイン一覧/);
  ok(`定義表 ${APP_TOOLS.length} 件の形`);
}

// 入力スキーマの要所（API 実装の受け口に合わせているか）
{
  const parse = (name, v) => z.object(byName[name].inputSchema).safeParse(v);
  assert.ok(parse('app_meta_check', { url: 'https://example.com/' }).success);
  assert.ok(!parse('app_meta_check', {}).success);
  assert.ok(parse('app_meta_check', { url: 'https://example.com/', expected: { title: 'Example Domain', h1: 'Example' } }).success);
  assert.ok(!parse('app_meta_check', { url: 'https://example.com/', expected: { title: 'x'.repeat(501) } }).success);
  assert.ok(!parse('app_meta_check', { url: 'https://example.com/', expected: { title: 1 } }).success);
  assert.ok(parse('app_ssl', { host: 'example.com' }).success);
  assert.ok(parse('app_lookalike_domain', { sender: 'keiri@example.co.jp', trusted: ['example.co.jp'] }).success);
  assert.ok(parse('app_lookalike_domain', { sender: 'keiri@example.co.jp' }).success, 'trusted は省ける（登録日と MX だけ）');
  assert.ok(!parse('app_lookalike_domain', { trusted: ['example.co.jp'] }).success);
  assert.ok(!parse('app_lookalike_domain', { sender: 'a@b.jp', trusted: new Array(51).fill('example.co.jp') }).success);
  assert.ok(parse('app_gaibu_soushinsaki', { url: 'https://example.com/', lang: 'en' }).success);
  assert.ok(!parse('app_gaibu_soushinsaki', {}).success, 'url は必須');
  assert.ok(!parse('app_gaibu_soushinsaki', { url: 'https://example.com/' + 'a'.repeat(2048) }).success, 'URL は2,048字まで');
  assert.ok(parse('app_gazou_ichijouhou', { url: 'https://example.com/' }).success, 'offset は省ける');
  assert.ok(parse('app_gazou_ichijouhou', { url: 'https://example.com/', offset: 15, lang: 'en' }).success);
  assert.ok(!parse('app_gazou_ichijouhou', { offset: 0 }).success, 'url は必須');
  assert.ok(!parse('app_gazou_ichijouhou', { url: 'https://example.com/', offset: 3 }).success, 'offset は5の倍数');
  assert.ok(!parse('app_gazou_ichijouhou', { url: 'https://example.com/', offset: 20 }).success, 'offset は15まで');
  assert.ok(!parse('app_gazou_ichijouhou', { url: 'https://example.com/' + 'a'.repeat(2048) }).success, 'URL は2,048字まで');
  assert.ok(parse('app_shashin_sozai_moto', { url: 'https://example.com/' }).success, 'offset は省ける');
  assert.ok(parse('app_shashin_sozai_moto', { url: 'https://example.com/', offset: 20, lang: 'en' }).success);
  assert.ok(!parse('app_shashin_sozai_moto', { offset: 0 }).success, 'url は必須');
  assert.ok(!parse('app_shashin_sozai_moto', { url: 'https://example.com/', offset: 5 }).success, 'offset は10の倍数');
  assert.ok(!parse('app_shashin_sozai_moto', { url: 'https://example.com/', offset: 30 }).success, 'offset は20まで');
  assert.ok(!parse('app_shashin_sozai_moto', { url: 'https://example.com/' + 'a'.repeat(2048) }).success, 'URL は2,048字まで');
  assert.ok(parse('app_sankou_url', { url: 'https://example.com/', lang: 'ja' }).success);
  assert.ok(!parse('app_sankou_url', { lang: 'ja' }).success, 'url は必須');
  assert.ok(!parse('app_sankou_url', { url: 'https://example.com/' + 'a'.repeat(2048) }).success, 'URL は2,048字まで');
  assert.ok(parse('app_furui_js', { url: 'https://example.com/', lang: 'en' }).success);
  assert.ok(!parse('app_furui_js', { lang: 'ja' }).success, 'url は必須');
  assert.ok(!parse('app_furui_js', { url: 'https://example.com/' + 'a'.repeat(2048) }).success, 'URL は2,048字まで');
  assert.ok(!parse('app_furui_js', { url: 'https://example.com/', lang: 'fr' }).success, 'lang は ja / en だけ');
  assert.ok(parse('app_zangyo_yukyu_ichi', { url: 'https://example.com/recruit/', lang: 'ja' }).success);
  assert.ok(parse('app_zangyo_yukyu_ichi', { text: '月給280,000円（固定残業代45,000円を含む）', lang: 'en' }).success);
  assert.ok(!parse('app_zangyo_yukyu_ichi', { text: 'あ'.repeat(8001) }).success, '本文は8,000字まで');
  assert.ok(!parse('app_zangyo_yukyu_ichi', { url: 'https://example.com/' + 'a'.repeat(2048) }).success, 'URL は2,048字まで');
  assert.ok(!parse('app_zangyo_yukyu_ichi', { text: '' }).success, '空の本文は通さない');
  assert.ok(!parse('app_zangyo_yukyu_ichi', { text: '固定残業代', lang: 'fr' }).success, 'lang は ja / en だけ');
  assert.ok(parse('app_kyuryobi_ics', { rules: [{ day: 25, shift: 'prev', name: '給料日' }, { day: 'end', shift: 'next' }], months: 6, lang: 'ja' }).success);
  assert.ok(parse('app_kyuryobi_ics', { rules: [{ day: 1 }] }).success, 'shift・name・months は省ける');
  assert.ok(!parse('app_kyuryobi_ics', {}).success, 'rules は必須');
  assert.ok(!parse('app_kyuryobi_ics', { rules: [] }).success, '1行以上');
  assert.ok(!parse('app_kyuryobi_ics', { rules: Array(6).fill({ day: 1 }) }).success, '5行まで');
  assert.ok(!parse('app_kyuryobi_ics', { rules: [{ day: 32 }] }).success, '日は31まで');
  assert.ok(!parse('app_kyuryobi_ics', { rules: [{ day: 'last' }] }).success, '月末は "end" だけ');
  assert.ok(!parse('app_kyuryobi_ics', { rules: [{ day: 1, name: 'あ'.repeat(11) }] }).success, '名前は10字まで');
  assert.ok(!parse('app_kyuryobi_ics', { rules: [{ day: 1, name: '給料,賞与' }] }).success, '名前に半角のカンマは不可（サイトは 400 bad_name）');
  assert.ok(parse('app_kyuryobi_ics', { rules: [{ day: 1, name: '給料、賞与' }] }).success, '全角の読点は通る');
  assert.ok(parse('app_kyou_tsukaeru', { budget: 100000, spent: 850, period: 'payday', payday: 25, date: '2026-12-14', lang: 'ja' }).success);
  assert.ok(parse('app_kyou_tsukaeru', { budget: 1 }).success, 'budget のほかは省ける');
  assert.ok(!parse('app_kyou_tsukaeru', {}).success, 'budget は必須');
  assert.ok(!parse('app_kyou_tsukaeru', { budget: 0 }).success, 'budget は1以上');
  assert.ok(!parse('app_kyou_tsukaeru', { budget: 100000000 }).success, 'budget は99,999,999まで');
  assert.ok(!parse('app_kyou_tsukaeru', { budget: 1000, spent: 10000000 }).success, 'spent は9,999,999まで');
  assert.ok(!parse('app_kyou_tsukaeru', { budget: 1000, payday: 32 }).success, '給料日は31まで');
  assert.ok(!parse('app_kyou_tsukaeru', { budget: 1000, period: 'week' }).success, 'period は payday か month');
  assert.ok(!parse('app_kyou_tsukaeru', { budget: 1000, date: '2026/12/14' }).success, 'date は YYYY-MM-DD');
  assert.ok(parse('app_nocode_iko_check', { url: 'https://example.com/', lang: 'ja' }).success);
  assert.ok(!parse('app_nocode_iko_check', {}).success, 'url は必須');
  assert.ok(!parse('app_nocode_iko_check', { url: '' }).success, 'url は空にできない');
  assert.ok(!parse('app_nocode_iko_check', { url: 'https://example.com/' + 'a'.repeat(2100) }).success, 'url は2048字まで');
  assert.ok(!parse('app_nocode_iko_check', { url: 'https://example.com/', lang: 'fr' }).success, 'lang は ja・en だけ');
  assert.ok(!parse('app_kyuryobi_ics', { rules: [{ day: 1 }], months: 25 }).success, 'months は24まで');
  assert.ok(parse('app_hp_sumaho_check', { url: 'https://example.com/', lang: 'ja' }).success);
  assert.ok(!parse('app_hp_sumaho_check', { lang: 'ja' }).success, 'url は必須');
  assert.ok(!parse('app_hp_sumaho_check', { url: 'https://example.com/' + 'a'.repeat(2048) }).success, 'URL は2,048字まで');
  assert.ok(parse('app_hondai_wariai', { url: 'https://docs.google.com/document/d/1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT1uV/edit' }).success);
  assert.ok(parse('app_hondai_wariai', { url: 'https://drive.google.com/drive/folders/1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT1uV', lang: 'en' }).success);
  assert.ok(!parse('app_hondai_wariai', { lang: 'ja' }).success, 'url は必須');
  assert.ok(!parse('app_hondai_wariai', { url: '' }).success, 'url は空にできない');
  assert.ok(!parse('app_hondai_wariai', { url: 'https://docs.google.com/document/d/' + 'a'.repeat(2048) }).success, 'URL は2,048字まで');
  assert.ok(parse('app_mibare_check', {}).success, '日付も選択も省ける（今日の問題・0件）');
  assert.ok(parse('app_mibare_check', { day: '2026-11-15', picks: ['c1', 'c8'], final: true, lang: 'en' }).success);
  assert.ok(!parse('app_mibare_check', { picks: ['c1', 'c2', 'c3'] }).success, '言い換えは2件まで');
  assert.ok(!parse('app_mibare_check', { picks: ['c1', 'c1'] }).success, '同じ手がかりIDは重ねられない');
  assert.ok(!parse('app_mibare_check', { picks: ['c9'] }).success, '手がかりIDは c1〜c8');
  assert.ok(!parse('app_mibare_check', { day: '11/15' }).success, '日付は YYYY-MM-DD');
  assert.ok(!parse('app_mibare_check', { final: 'yes' }).success, 'final は真偽');
  assert.ok(parse('app_notice_check', { url: 'https://example.com/', lang: 'en' }).success);
  assert.ok(!parse('app_notice_check', { lang: 'ja' }).success, 'url は必須');
  assert.ok(!parse('app_notice_check', { url: 'https://example.com/' + 'a'.repeat(2048) }).success, 'URL は2,048字まで');
  assert.ok(parse('app_site_freshness', { url: 'https://example.com/', lang: 'ja' }).success);
  assert.ok(!parse('app_site_freshness', { lang: 'ja' }).success, 'url は必須');
  assert.ok(!parse('app_site_freshness', { url: 'https://example.com/' + 'a'.repeat(2048) }).success, 'URL は2,048字まで');
  assert.ok(parse('app_status_check', { urls: ['https://a.example/'] }).success);
  assert.ok(!parse('app_status_check', { urls: new Array(11).fill('https://a.example/') }).success);
  assert.ok(parse('app_redirect_map', { from: 'https://a/', to: 'https://b/' }).success);
  assert.ok(!parse('app_redirect_map', { from: 'https://a/' }).success);
  assert.ok(parse('app_robots_tester', { url: 'https://example.com/x', userAgent: 'GPTBot' }).success);
  assert.ok(parse('app_dns_propagation', { domain: 'example.com', type: 'MX', expected: '10 mx.example.com' }).success);
  assert.ok(!parse('app_dns_propagation', { domain: 'example.com', type: 'SOA' }).success);
  assert.ok(parse('app_email_dns', { domain: 'example.com', selector: 'google,selector1' }).success);
  assert.ok(parse('app_domain_availability', { name: 'firstch' }).success);
  assert.ok(parse('app_myip', {}).success);
  assert.ok(parse('app_tone_check', { text: 'お世話になっております。' }).success);
  assert.ok(!parse('app_tone_check', { text: 'あ'.repeat(2001) }).success);
  assert.ok(parse('app_lp_persona_check', { text: '無料相談', industry: 'shigyo' }).success);
  assert.ok(!parse('app_lp_persona_check', { text: '無料相談' }).success, 'industry は必須');
  assert.ok(!parse('app_lp_persona_check', { text: '無料相談', industry: 'food' }).success);
  assert.ok(parse('app_ja_readability_check', { url: 'https://example.com/', cpl: 40 }).success);
  assert.ok(!parse('app_ja_readability_check', { url: 'https://example.com/', cpl: 9 }).success);
  assert.ok(parse('app_faq_site_diff', { faq: 'https://e.example/faq/', sites: ['https://e.example/p/'] }).success);
  assert.ok(!parse('app_faq_site_diff', { faq: 'https://e.example/faq/', sites: [] }).success);
  assert.ok(!parse('app_nap_check', { urls: ['a', 'b', 'c', 'd'] }).success);
  assert.ok(parse('app_hp_seisakuhi_url', { url: 'https://example.com/', lang: 'ja' }).success);
  assert.ok(!parse('app_hp_seisakuhi_url', { lang: 'ja' }).success, 'url は必須');
  assert.ok(!parse('app_hp_seisakuhi_url', { url: 'https://example.com/' + 'a'.repeat(2100) }).success, 'URL は2,048字まで');
  assert.ok(parse('app_shuusei_irai_memo', { url: 'https://example.com/', old: '03-0123-4567', new: '03-0987-6543' }).success);
  assert.ok(!parse('app_shuusei_irai_memo', { url: 'https://example.com/', old: '03-0123-4567' }).success, 'new は必須');
  assert.ok(!parse('app_shuusei_irai_memo', { url: 'https://example.com/', old: '0'.repeat(41), new: '03-0987-6543' }).success);
  assert.ok(!parse('app_meta_check', { url: 'https://example.com/', lang: 'fr' }).success);
  ok('入力スキーマ');
}

// ---------------------------------------------------------------------------
// HTTP 呼び出し
// ---------------------------------------------------------------------------

// app_meta_check は期待値をそのまま本文の expected に入れて送る
{
  const f = mockFetch(() => jsonRes({ expectedComparison: [] }));
  await callAppTool(byName.app_meta_check, { url: 'https://example.com/', expected: { title: 'Example Domain' }, lang: 'en' }, { fetch: f, baseUrl: '' });
  assert.equal(f.calls[0].url, `${DEFAULT_APPS_BASE_URL}/en/meta-check/api/inspect`);
  assert.deepEqual(f.calls[0].body, { url: 'https://example.com/', expected: { title: 'Example Domain' } });
}

// 既定のベース URL・メソッド・ヘッダー・本文・応答の受け渡し
{
  const reply = { url: 'https://example.com/', checks: [{ key: 'title', ok: true }], stored: false };
  const f = mockFetch(() => jsonRes(reply));
  const out = await callAppTool(byName.app_meta_check, { url: 'https://example.com/' }, { fetch: f, version: '9.9.9', baseUrl: '' });
  assert.deepEqual(out, reply, '応答の JSON をそのまま返す');
  assert.equal(f.calls.length, 1);
  const { url, init, body } = f.calls[0];
  assert.equal(url, `${DEFAULT_APPS_BASE_URL}/meta-check/api/inspect`);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['content-type'], 'application/json');
  assert.equal(init.headers.accept, 'application/json');
  assert.equal(init.headers['user-agent'], 'first-ch-tools-mcp/9.9.9');
  assert.equal(init.redirect, 'manual');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(body, { url: 'https://example.com/' });
  ok('POST・UA・本文・応答の受け渡し');
}

// lang: 'en' は /en/ の API を呼び、本文には lang を入れない。undefined の項目は落とす
{
  const f = mockFetch(() => jsonRes({ ok: true }));
  await callAppTool(
    byName.app_dns_propagation,
    { domain: 'example.com', type: 'MX', expected: undefined, lang: 'en' },
    { fetch: f, baseUrl: 'http://127.0.0.1:8788/' },
  );
  assert.equal(f.calls[0].url, 'http://127.0.0.1:8788/en/dns-propagation/api/check');
  assert.deepEqual(f.calls[0].body, { domain: 'example.com', type: 'MX' });
  ok("lang='en' とベース URL の上書き");
}

// アプリごとの本文の形（配列・数値・複数項目）がそのまま届く
{
  const cases = [
    ['app_status_check', { urls: ['https://a.example/', 'https://b.example/'] }, '/status-check/api/check'],
    ['app_redirect_map', { from: 'https://old.example/a', to: 'https://new.example/a/' }, '/redirect-map/api/check'],
    ['app_robots_tester', { url: 'https://example.com/admin/', userAgent: 'Googlebot' }, '/robots-tester/api/test'],
    ['app_ssl', { host: 'example.com' }, '/ssl/api/inspect'],
    ['app_email_dns', { domain: 'example.com', selector: 'google' }, '/email-dns/api/check'],
    ['app_domain_availability', { name: 'firstch' }, '/domain-availability/api/check'],
    ['app_tone_check', { text: '先日の件、どうなっていますか？' }, '/tone-check/api/check'],
    ['app_lp_persona_check', { text: '相続の手続き、まずは無料でご相談ください。', industry: 'shigyo' }, '/lp-persona-check/api/check'],
    ['app_ja_readability_check', { url: 'https://example.com/', cpl: 40 }, '/ja-readability-check/api/check'],
    ['app_faq_site_diff', { faq: 'https://example.com/faq/', sites: ['https://example.com/pricing/'] }, '/faq-site-diff/api/check'],
    ['app_nap_check', { urls: ['https://example.com/', 'https://example.com/company/'] }, '/nap-check/api/check'],
    ['app_shuusei_irai_memo', { url: 'https://example.com/', old: '03-0123-4567', new: '03-0987-6543' }, '/shuusei-irai-memo/api/check'],
    ['app_hp_seisakuhi_url', { url: 'https://example.com/' }, '/hp-seisakuhi-url/api/parts'],
    ['app_sankou_url', { url: 'https://example.com/' }, '/sankou-url/api/cite'],
    ['app_furui_js', { url: 'https://example.com/' }, '/furui-js/api/check'],
    ['app_zangyo_yukyu_ichi', { text: '月給280,000円（固定残業代45,000円を含む）' }, '/zangyo-yukyu-ichi/api/check'],
    ['app_kyuryobi_ics', { rules: [{ day: 25, shift: 'prev', name: '給料日' }], months: 6 }, '/kyuryobi-ics/api/schedule'],
    ['app_myip', {}, '/myip/api/info'],
  ];
  for (const [name, args, path] of cases) {
    const f = mockFetch(() => jsonRes({ name }));
    const out = await callAppTool(byName[name], args, { fetch: f, baseUrl: 'https://apps.test' });
    assert.deepEqual(out, { name });
    assert.equal(f.calls[0].url, `https://apps.test${path}`, name);
    assert.deepEqual(f.calls[0].body, args, name);
  }
  ok(`本文の形 ${cases.length} 種`);
}

// 全定義について、パスが registry の apiPath どおりに組み立てられる
{
  for (const d of APP_TOOLS) {
    const f = mockFetch(() => jsonRes({}));
    await callAppTool(d, {}, { fetch: f, baseUrl: 'https://apps.test' });
    assert.equal(f.calls[0].url, `https://apps.test${d.apiPath}`);
    assert.equal(f.calls[0].init.method, 'POST');
  }
  ok('全定義の呼び出し先');
}

// HTTP エラー（API の error/message を含める・429 は回数制限の案内）
{
  const f400 = mockFetch(() => jsonRes({ error: 'invalid_url', message: 'URLの形式が正しくありません。' }, 400));
  await assert.rejects(
    () => callAppTool(byName.app_meta_check, { url: 'x' }, { fetch: f400 }),
    (e) => {
      assert.ok(e instanceof AppsApiError);
      assert.equal(e.status, 400);
      assert.equal(e.code, 'invalid_url');
      assert.match(e.message, /HTTP 400・invalid_url/);
      assert.match(e.message, /URLの形式が正しくありません/);
      assert.deepEqual(e.body, { error: 'invalid_url', message: 'URLの形式が正しくありません。' });
      return true;
    },
  );
  const f429 = mockFetch(() => jsonRes({ error: 'daily_limit', message: '本日の上限に達しました。' }, 429));
  await assert.rejects(
    () => callAppTool(byName.app_tone_check, { text: 'a' }, { fetch: f429 }),
    (e) => e.status === 429 && /daily_limit/.test(e.message) && /回数制限/.test(e.message),
  );
  const f502 = mockFetch(() => jsonRes({ error: 'timeout' }, 502));
  await assert.rejects(
    () => callAppTool(byName.app_geo, { url: 'https://example.com/' }, { fetch: f502 }),
    (e) => e.status === 502 && /相手のサイトに届かなかった/.test(e.message),
  );
  ok('HTTP エラーの伝え方');
}

// JSON でない応答・転送・接続失敗・タイムアウト
{
  const html = mockFetch(() => new Response('<!doctype html><title>Oops</title>', { status: 500, headers: { 'content-type': 'text/html' } }));
  await assert.rejects(
    () => callAppTool(byName.app_geo, { url: 'https://example.com/' }, { fetch: html }),
    (e) => e.code === 'not_json' && /JSON ではありません/.test(e.message) && /HTTP 500/.test(e.message) && /text\/html/.test(e.message),
  );
  const okHtml = mockFetch(() => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
  await assert.rejects(() => callAppTool(byName.app_geo, { url: 'https://example.com/' }, { fetch: okHtml }), (e) => e.code === 'not_json');

  const moved = mockFetch(() => new Response(null, { status: 301, headers: { location: 'https://apps.first-ch.com/geo/' } }));
  await assert.rejects(
    () => callAppTool(byName.app_geo, { url: 'https://example.com/' }, { fetch: moved }),
    (e) => e.code === 'redirect' && /HTTP 301/.test(e.message),
  );

  const down = async () => {
    throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
  };
  await assert.rejects(
    () => callAppTool(byName.app_geo, { url: 'https://example.com/' }, { fetch: down }),
    (e) => e.code === 'network' && /接続できませんでした（ECONNREFUSED）/.test(e.message),
  );

  // 応答が返らない fetch。signal の abort で止まること
  const hang = (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  const t0 = Date.now();
  await assert.rejects(
    () => callAppTool(byName.app_geo, { url: 'https://example.com/' }, { fetch: hang, timeoutMs: 50 }),
    (e) => e.code === 'timeout' && /タイムアウト/.test(e.message),
  );
  assert.ok(Date.now() - t0 < 2000);
  ok('JSON でない応答・転送・接続失敗・タイムアウト');
}

// ベース URL の決め方と本文の組み立て
{
  assert.equal(resolveBaseUrl(''), DEFAULT_APPS_BASE_URL);
  assert.equal(resolveBaseUrl(undefined), DEFAULT_APPS_BASE_URL);
  assert.equal(resolveBaseUrl('http://localhost:8788/'), 'http://localhost:8788');
  assert.throws(() => resolveBaseUrl('ftp://example.com'), AppsApiError);
  assert.throws(() => resolveBaseUrl('not a url'), AppsApiError);
  const saved = process.env.FIRSTCH_APPS_BASE_URL;
  process.env.FIRSTCH_APPS_BASE_URL = 'http://127.0.0.1:9999';
  try {
    const f = mockFetch(() => jsonRes({}));
    await callAppTool(byName.app_dns, { domain: 'example.com' }, { fetch: f });
    assert.equal(f.calls[0].url, 'http://127.0.0.1:9999/dns/api/lookup');
  } finally {
    if (saved === undefined) delete process.env.FIRSTCH_APPS_BASE_URL;
    else process.env.FIRSTCH_APPS_BASE_URL = saved;
  }
  assert.deepEqual(buildRequestBody({ url: 'u', lang: 'en', cpl: undefined }), { url: 'u' });
  ok('ベース URL（環境変数 FIRSTCH_APPS_BASE_URL）と本文');
}

// ---------------------------------------------------------------------------
// FirstCHApps の apps-registry.ts と一致するか（隣のリポジトリがあるときだけ）
// ---------------------------------------------------------------------------
{
  const candidates = [
    process.env.FIRSTCH_APPS_REPO,
    join(here, '..', 'FirstCHApps'),
  ].filter(Boolean);
  const repo = candidates.find((p) => existsSync(join(p, 'functions', '_shared', 'apps-registry.ts')));
  if (!repo) {
    console.log('  skip - apps-registry.ts との突合（FirstCHApps が見つからない。FIRSTCH_APPS_REPO で場所を指定できる）');
  } else {
    const src = readFileSync(join(repo, 'functions', '_shared', 'apps-registry.ts'), 'utf8');
    // APPS 配列の各要素の slug と apiPath を出現順に拾う
    // 2026-11 以降、実体は ALL_APPS（退役 retired: true を含む）で、APPS はそこから退役を除いたもの
    const from = src.indexOf('const ALL_APPS');
    const list = src.slice(from === -1 ? src.indexOf('export const APPS') : from, from === -1 ? undefined : src.indexOf('\n];', from));
    const registry = [];
    for (const entry of list.split(/^  \{\s*$/m).slice(1)) {
      if (/^    retired:\s*true/m.test(entry)) continue;
      const slug = entry.match(/^    slug:\s*"([^"]+)"/m)?.[1];
      const apiPath = entry.match(/^    apiPath:\s*"([^"]+)"/m)?.[1];
      // ブラウザで完結するアプリと、MCP で提供しない WordPress 診断を除く。
      if (slug && apiPath && slug !== 'wp-check') registry.push({ slug, apiPath });
    }
    assert.ok(registry.length >= 30, `registry の読み取りに失敗: ${registry.length} 件`);
    assert.deepEqual(
      APP_TOOLS.map((d) => ({ slug: d.slug, apiPath: d.apiPath })),
      registry,
      'apps.mjs の定義表と apps-registry.ts の APPS（slug・apiPath・並び）が食い違う',
    );
    // 各アプリの API 実装が、こちらが送る項目名を読んでいるか（本文の項目名の打ち間違いを拾う）
    for (const d of APP_TOOLS) {
      const handler = readFileSync(join(repo, 'functions', d.slug, '[[path]].ts'), 'utf8');
      assert.ok(handler.includes(d.apiPath.slice(d.slug.length + 2)) || handler.includes(d.apiPath), `${d.slug}: API パスが実装に無い`);
      for (const key of Object.keys(d.inputSchema)) {
        if (key === 'lang') continue;
        assert.match(handler, new RegExp(`[.?]${key}\\b`), `${d.slug}: 実装が "${key}" を読んでいない`);
      }
    }
    ok(`apps-registry.ts との突合（${registry.length} 件・${repo}）`);
  }
}

console.log(`apps tests passed (${passed})`);
