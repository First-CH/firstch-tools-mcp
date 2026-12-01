/* 見積書に添える「前提・含まない・未確定」と稟議用の説明文（quote_cover_memo）
 * 文面の組み立てのコアは FirstCHTools の site/soufu-haikei-memo/lib.mjs と同一
 * （2箇所ルール: site側が正本・片方を直したらもう片方も同じ内容で反映する）。
 * 両ファイルの「ここからコア」〜「ここまでコア」はバイト一致する（どちらも ES module）:
 *   diff <(sed -n '/^\/\/ ===== ここから/,/^\/\/ ===== ここまで/p' site/soufu-haikei-memo/lib.mjs) <(sed -n '/^\/\/ ===== ここから/,/^\/\/ ===== ここまで/p' quote-cover-memo.mjs)
 *
 * 欄ごとの入力（前提条件・含まないもの・未確定事項・送り手の判断が要る事項・なぜこう決めたか。1行1件）から、
 * メール本文（プレーンテキスト）・受け手が上司へ回す稟議用の説明文の雛形・受け手のAIに読ませる Markdown の3つを作る。
 * 共有リンク・閲覧の追跡・質問の受付・AIによる要約はしない。完全ローカル処理・ネットワーク送信なし。 */

// ===== ここからコア =====
export const LIST_KEYS = ['premises', 'excluded', 'pending', 'decisions', 'reasons'];
export const HEAD_KEYS = ['subject', 'sender', 'recipient', 'amount', 'schedule', 'validity'];
export const LIMITS = { head: 200, item: 500, items: 50 };

export class SoufuMemoError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// 行頭の箇条書きの印（・ - * • ● ■ 1. 1) (1) ① など）
// 「-」「−」「→」などは後ろが数字なら負の値・記号つきの項目として残す（-5% を 5% にしない）
const BULLET = /^(?:[・･*＊•●○◦▪■□◆◇▶►✓✔]|[\-−–—→](?![0-9０-９.．,，%％])|(?:\d{1,2}|[０-９]{1,2})[.)．）、](?![0-9０-９])|[（(](?:\d{1,2}|[０-９]{1,2})[)）]|[①-⑳])[ \t　]*/;
// 未確定事項に「いつ決まるか」が書いてあるとみなす言い方（「月」「週」1字・数字1つ・「未定」だけでは当てない）
const WHEN = /[0-9０-９]{4}\s*[\-./／．－]\s*[0-9０-９]{1,2}|[0-9０-９]{1,2}\s*[/／]\s*[0-9０-９]{1,2}|[0-9０-９]+\s*(?:年|月|日|週|か月|ヶ月|カ月|ヵ月|箇月|営業日|時)|[一二三四五六七八九十]+(?:か月|ヶ月|カ月|週間|[日月週])|まで|以降|の後|後に|次回|決まり次第|頃|ごろ|上旬|中旬|下旬|月末|月初|年内|年度内|年明け|週明け|今期|来期|今月|来月|翌月|再来月|今週|来週|翌週|再来週|今年|来年|\b(?:until|after|before|when|once|tbd|tbc|q[1-4])\b|\b(?:next|this|end of(?: the)?|by(?: the)?)\s+(?:week|month|quarter|year)\b|\bby\s+(?:\d|end|mid|early|late|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b\d+\s*(?:business\s+)?(?:days?|weeks?|months?)\b|\b(?:january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\b|\bmay\s+\d|\b\d{1,2}\s+may\b/i;

// 1行1件で読む（空の行は飛ばす）。行頭の箇条書きの印は外す
export function splitItems(text) {
  if (Array.isArray(text)) text = text.map((x) => String(x == null ? '' : x).replace(/[\r\n]+/g, ' ')).join('\n');
  if (text == null) return [];
  const out = [];
  for (const raw of String(text).split(/\r\n|\r|\n/)) {
    const line = raw.trim().replace(BULLET, '').trim();
    if (line) out.push(line);
  }
  return out;
}

// 形（YYYY-MM-DD）に加えて、暦に実在する日か（2026-13-45・2026-02-30 を通さない）
function isRealDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return false;
  const y = +m[1], mo = +m[2], day = +m[3];
  const t = new Date(Date.UTC(y, mo - 1, day));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === day;
}

function oneLine(v) {
  return String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

export function normalize(input) {
  const src = input || {};
  const m = { lists: {} };
  for (const k of HEAD_KEYS) {
    const v = oneLine(src[k]);
    if (v.length > LIMITS.head) throw new SoufuMemoError('TOO_LONG', k + ' は' + LIMITS.head + '字までです（' + v.length + '字）');
    m[k] = v;
  }
  for (const k of LIST_KEYS) {
    const items = splitItems(src[k]);
    if (items.length > LIMITS.items) throw new SoufuMemoError('TOO_MANY', k + ' は' + LIMITS.items + '件までです（' + items.length + '件）');
    items.forEach((it, i) => {
      if (it.length > LIMITS.item) throw new SoufuMemoError('TOO_LONG', k + ' の' + (i + 1) + '件目は' + LIMITS.item + '字までです（' + it.length + '字）');
    });
    m.lists[k] = items;
  }
  const d = oneLine(src.date);
  if (d && !isRealDate(d)) throw new SoufuMemoError('BAD_DATE', 'date は実在する日付を YYYY-MM-DD で渡してください');
  m.date = d;
  return m;
}

export const T = {
  ja: {
    head: { subject: '件名', sender: '送り手', recipient: '宛先', amount: '金額', schedule: '納期・期間', validity: '見積の有効期限', date: '作成日' },
    list: {
      premises: '前提条件',
      excluded: '含まないもの',
      pending: '未確定事項',
      decisions: '送り手の判断が要る事項（値引き・日程など）',
      reasons: 'なぜこう決めたか',
    },
    none: '記載なし',
    mail: {
      to: (r) => (r || '（宛名）'),
      greet: (s) => 'いつもお世話になっております。' + (s || '（お名前）') + 'です。',
      send: (subj) => (subj ? subj + 'のお見積書をお送りします。' : 'お見積書をお送りします。'),
      lead: '金額の前提と、お見積りに含まれないものを下にまとめました。社内でご確認いただく際にお使いください。',
      summary: 'お見積りの概要',
      sec: {
        premises: '前提条件',
        excluded: 'お見積りに含まれないもの',
        pending: '未確定の事項',
        decisions: 'ご相談いただければ当方で判断する事項',
        reasons: 'この内容にした理由',
      },
      close: 'ご不明な点がありましたら、このメールにご返信ください。',
      bullet: '・',
      open: '【', shut: '】', colon: '：',
    },
    ringi: {
      title: (subj) => '件名：' + (subj ? subj + 'の発注について' : '発注について') + '（ご承認のお願い）',
      lead: (sender, subj) => (sender || '（依頼先）') + 'から' + (subj ? subj + 'の' : '') + '見積を受け取りました。内容と前提を下にまとめます。ご確認のうえ、発注のご承認をお願いします。',
      heads: {
        overview: '依頼先と金額',
        premises: '見積の前提（この条件で金額が決まっています）',
        excluded: '見積に含まれないもの（別の費用か、社内の作業が要るもの）',
        pending: 'まだ決まっていないこと',
        decisions: '先方と相談できること（値引き・日程など、先方が判断する事項）',
        reasons: '先方がこの内容にした理由',
        ask: '承認をお願いしたいこと',
      },
      over: { sender: '依頼先', amount: '金額', schedule: '納期・期間', validity: '見積の有効期限' },
      ask: '【発注の可否・予算の科目・社内の担当者などを記入】',
      voice: /御社|貴社|当方|弊社/,
      quoted: '※ 見積の項目は先方の書き方のままです（「御社」「貴社」は当社、「当方」「弊社」は先方のことです）。',
      end: '以上',
      indent: '　', bullet: '・', colon: '：',
      num: (n) => n + '. ',
    },
    md: {
      title: (subj) => '# 見積の背景メモ' + (subj ? '：' + subj : ''),
      note: '> このメモは見積書に添える背景情報です。見積書を読むときの前提として使ってください。ここに書かれていない事項は「記載なし」とし、推測で補わないでください。「送り手の判断が要る事項」は、送り手に確認するまで決まっていないものとして扱ってください。',
      th: '| 項目 | 内容 |',
    },
    notes: {
      excluded: '「含まないもの」が空です。後から「入っていると思った」と言われやすいのはここです。',
      premises: '「前提条件」が空です。金額が何を前提にしているかを1行でも書くと、追加の費用を説明しやすくなります。',
      pending: (nums) => '「未確定事項」の' + nums.map((n) => n + '件目').join('・') + 'に、いつ決まるか（日付や「打ち合わせの後」など）が書かれていません。',
      subject: '件名が空です。メールと稟議用の説明文の件名が「お見積書」「発注について」だけになります。',
    },
    file: { mail: 'mail', ringi: 'ringi', markdown: 'memo' },
  },
  en: {
    head: { subject: 'Subject', sender: 'From', recipient: 'To', amount: 'Amount', schedule: 'Delivery / period', validity: 'Quote valid until', date: 'Date written' },
    list: {
      premises: 'Assumptions',
      excluded: 'Not included',
      pending: 'Not yet decided',
      decisions: 'Points the sender decides (discounts, dates, etc.)',
      reasons: 'Why it was decided this way',
    },
    none: 'Not stated',
    mail: {
      to: (r) => (r ? 'Dear ' + r + ',' : 'Dear (name),'),
      greet: (s) => (s ? 'This is ' + s + '.' : 'This is (your name).'),
      send: (subj) => (subj ? 'Please find attached our quote for ' + subj + '.' : 'Please find attached our quote.'),
      lead: 'Below are the assumptions behind the price and what the quote does not include, for when you review it internally.',
      summary: 'Quote summary',
      sec: {
        premises: 'Assumptions',
        excluded: 'Not included in this quote',
        pending: 'Not yet decided',
        decisions: 'Points we can decide on if you ask',
        reasons: 'Why we quoted it this way',
      },
      close: 'If anything is unclear, just reply to this email.',
      bullet: '- ',
      open: '', shut: '', colon: ': ',
    },
    ringi: {
      title: (subj) => 'Subject: Approval request — ' + (subj ? 'order for ' + subj : 'order'),
      lead: (sender, subj) => 'We received a quote from ' + (sender || '(supplier)') + (subj ? ' for ' + subj : '') + '. The content and assumptions are summarised below. Please review and approve the order.',
      heads: {
        overview: 'Supplier and price',
        premises: 'Assumptions (the price depends on these)',
        excluded: 'Not included (needs a separate cost or internal work)',
        pending: 'Not yet decided',
        decisions: 'Open to discussion with the supplier (discounts, dates — the supplier decides)',
        reasons: 'Why the supplier quoted it this way',
        ask: 'What we ask you to approve',
      },
      over: { sender: 'Supplier', amount: 'Amount', schedule: 'Delivery / period', validity: 'Quote valid until' },
      ask: '[Fill in: whether to order, budget line, person in charge]',
      voice: /\b(?:you|your|we|our|us)\b/i,
      quoted: 'Note: the quoted items keep the supplier\'s wording ("you" means us, "we" means the supplier).',
      end: '',
      indent: '   ', bullet: '- ', colon: ': ',
      num: (n) => n + '. ',
    },
    md: {
      title: (subj) => '# Background notes for the quote' + (subj ? ': ' + subj : ''),
      note: '> These notes come with the quote. Use them as the assumptions when reading it. Treat anything not written here as "Not stated" and do not fill it in by guessing. Treat "Points the sender decides" as undecided until the sender confirms.',
      th: '| Item | Detail |',
    },
    notes: {
      excluded: '"Not included" is empty. This is where "I thought that was included" usually comes from.',
      premises: '"Assumptions" is empty. Even one line on what the price assumes makes extra costs easier to explain.',
      pending: (nums) => 'Under "Not yet decided", item' + (nums.length > 1 ? 's ' : ' ') + nums.join(', ') + (nums.length > 1 ? ' do' : ' does') + ' not say when it will be decided (a date, or "after the meeting").',
      subject: 'The subject is empty, so the email and approval memo only say "quote" and "order".',
    },
    file: { mail: 'mail', ringi: 'approval', markdown: 'memo' },
  },
};

function tt(lang) { return T[lang === 'en' ? 'en' : 'ja']; }

export function buildMail(m, lang) {
  const t = tt(lang).mail;
  const L = [t.to(m.recipient), '', t.greet(m.sender), t.send(m.subject), t.lead];
  const over = ['amount', 'schedule', 'validity'].filter((k) => m[k]);
  if (over.length) {
    L.push('', t.open + t.summary + t.shut);
    for (const k of over) L.push(tt(lang).head[k] + t.colon + m[k]);
  }
  for (const k of LIST_KEYS) {
    const items = m.lists[k];
    if (!items.length) continue;
    L.push('', t.open + t.sec[k] + t.shut);
    for (const it of items) L.push(t.bullet + it);
  }
  L.push('', t.close);
  return L.join('\n') + '\n';
}

export function buildRingi(m, lang) {
  const t = tt(lang).ringi;
  const L = [t.title(m.subject), '', t.lead(m.sender, m.subject)];
  if (LIST_KEYS.some((k) => m.lists[k].some((x) => t.voice.test(x)))) L.push(t.quoted);
  let n = 0;
  const sec = (head, lines) => {
    n += 1;
    L.push('', t.num(n) + head);
    for (const x of lines) L.push(t.indent + x);
  };
  const over = ['sender', 'amount', 'schedule', 'validity'].filter((k) => m[k]).map((k) => t.over[k] + t.colon + m[k]);
  if (over.length) sec(t.heads.overview, over);
  for (const k of LIST_KEYS) {
    if (m.lists[k].length) sec(t.heads[k], m.lists[k].map((x) => t.bullet + x));
  }
  sec(t.heads.ask, [t.bullet + t.ask]);
  if (t.end) L.push('', t.end);
  return L.join('\n') + '\n';
}

function cell(s) { return String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|'); }

export function buildMarkdown(m, lang) {
  const tx = tt(lang);
  const t = tx.md;
  const L = [t.title(m.subject), '', t.note, '', t.th, '|---|---|'];
  for (const k of [...HEAD_KEYS, 'date']) L.push('| ' + tx.head[k] + ' | ' + (m[k] ? cell(m[k]) : tx.none) + ' |');
  for (const k of LIST_KEYS) {
    L.push('', '## ' + tx.list[k], '');
    const items = m.lists[k];
    if (!items.length) L.push('- ' + tx.none);
    for (const it of items) L.push('- ' + it);
  }
  return L.join('\n') + '\n';
}

// 抜けの指摘（止めはしない）
export function memoNotes(m, lang) {
  const t = tt(lang).notes;
  const out = [];
  if (!m.lists.excluded.length) out.push({ code: 'excluded', text: t.excluded });
  if (!m.lists.premises.length) out.push({ code: 'premises', text: t.premises });
  const nums = [];
  m.lists.pending.forEach((it, i) => { if (!WHEN.test(it)) nums.push(i + 1); });
  if (nums.length) out.push({ code: 'pending', text: t.pending(nums), items: nums });
  if (!m.subject) out.push({ code: 'subject', text: t.subject });
  return out;
}

export function fileNames(m, lang) {
  const f = tt(lang).file;
  const base = 'quote-notes' + (m.date ? '-' + m.date : '');
  return { mail: base + '-' + f.mail + '.txt', ringi: base + '-' + f.ringi + '.txt', markdown: base + '-' + f.markdown + '.md' };
}

export function buildAll(input, lang) {
  const lg = lang === 'en' ? 'en' : 'ja';
  const m = normalize(input);
  const counts = {};
  for (const k of LIST_KEYS) counts[k] = m.lists[k].length;
  return {
    lang: lg,
    mail: buildMail(m, lg),
    ringi: buildRingi(m, lg),
    markdown: buildMarkdown(m, lg),
    notes: memoNotes(m, lg),
    counts,
    files: fileNames(m, lg),
  };
}
// ===== ここまでコア =====

function todayIso() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// MCP の入口。date を渡さなければ今日（実行している端末の日付）を作成日にする。formats で返す文を絞れる
export function quoteCoverMemoTool(opts = {}) {
  const lang = opts.lang === 'en' ? 'en' : 'ja';
  if (opts.lang != null && opts.lang !== 'ja' && opts.lang !== 'en') throw new SoufuMemoError('BAD_LANG', "lang は 'ja' か 'en' です");
  const input = {};
  for (const k of [...HEAD_KEYS, ...LIST_KEYS]) input[k] = opts[k];
  input.date = opts.date == null ? todayIso() : opts.date;
  const r = buildAll(input, lang);
  const formats = Array.isArray(opts.formats) && opts.formats.length ? opts.formats : ['mail', 'ringi', 'markdown'];
  for (const f of formats) {
    if (!['mail', 'ringi', 'markdown'].includes(f)) throw new SoufuMemoError('BAD_FORMAT', 'formats は mail・ringi・markdown から選んでください: ' + f);
  }
  const out = { lang: r.lang };
  for (const f of formats) out[f] = r[f];
  out.notes = r.notes;
  out.counts = r.counts;
  out.files = {};
  for (const f of formats) out.files[f] = r.files[f];
  return out;
}
