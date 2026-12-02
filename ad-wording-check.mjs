/* 広告文の要確認表現チェック（ad_wording_check）
 * 判定のコアは FirstCHTools の site/kokoku-hyogen-check/lib.mjs と同一
 * （2箇所ルール: site側が正本・片方を直したらもう片方も同じ内容で反映する）。
 * 両ファイルの「ここからコア」〜「ここまでコア」はバイト一致する（どちらも ES module）:
 *   diff <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' site/kokoku-hyogen-check/lib.mjs) <(sed -n '/^\/\/ =* ここから/,/^\/\/ =* ここまで/p' ad-wording-check.mjs)
 *
 * 和文の広告文から、薬機法（医薬品等適正広告基準）と景品表示法・健康増進法で確認が要りやすい言い回しを手元の辞書で探し、
 * 1か所ずつ理由と出典（厚生労働省・消費者庁の公開資料の該当箇所）を返す。違反かどうか・適法かどうかは判定しない。
 * 完全ローカル処理・ネットワーク送信なし。 */

// ==================== ここからコア ====================
// 広告文（プレーンテキスト）から、薬機法（医薬品等適正広告基準）と景品表示法・健康増進法で確認が要りやすい言い回しを
// 手元の辞書（正規表現）で探し、該当した箇所ごとに理由と出典（厚生労働省・消費者庁の公開資料の該当箇所）を1行ずつ返す。
// 返すのは「要確認」の印だけで、違反かどうか・適法かどうかは判定しない（表示全体・根拠資料・承認の内容で判断されるため）。
export const MAX_CHARS = 50000;
export const MAX_HITS = 300;

// 商品の種類。薬機法の基準は医薬品等（医薬品・医薬部外品・化粧品・医療機器）に、健康食品は消費者庁の留意事項に当てる
export const CATEGORIES = ['food', 'cosme', 'drug', 'device', 'other'];
export const CATEGORY_LABEL = {
  ja: { food: '健康食品・サプリ', cosme: '化粧品', drug: '医薬品・医薬部外品', device: '医療機器', other: 'その他の商品・サービス' },
  en: { food: 'Health food / supplement', cosme: 'Cosmetics', drug: 'Drug / quasi-drug', device: 'Medical device', other: 'Other goods / services' },
};
export const LAW_LABEL = {
  ja: { yakki: '薬機法', kenko: '健康増進法・景表法', keihyo: '景品表示法' },
  en: { yakki: 'PMD Act', kenko: 'Health Promotion Act / Premiums Act', keihyo: 'Premiums and Representations Act' },
};

// 出典（すべて行政機関の公開資料。確認日は CHECKED_ON）
export const CHECKED_ON = '2026-12-03';
export const SOURCES = {
  kijun: { law: 'yakki', url: 'https://www.mhlw.go.jp/file/06-Seisakujouhou-11120000-Iyakushokuhinkyoku/0000179264.pdf',
    ja: '厚生労働省「医薬品等適正広告基準」（平成29年9月29日 薬生発0929第4号）', en: 'MHLW, Standards for Fair Advertising of Pharmaceuticals etc. (29 Sep 2017)' },
  kaisetsu: { law: 'yakki', url: 'https://www.mhlw.go.jp/file/06-Seisakujouhou-11120000-Iyakushokuhinkyoku/0000179263.pdf',
    ja: '厚生労働省「医薬品等適正広告基準の解説及び留意事項等」（平成29年9月29日 薬生監麻発0929第5号）', en: 'MHLW, Commentary on the Standards for Fair Advertising of Pharmaceuticals etc. (29 Sep 2017)' },
  kenko: { law: 'kenko', url: 'https://www.caa.go.jp/policies/policy/representation/extravagant_advertisement/assets/representation_cms213_241001_01.pdf',
    ja: '消費者庁「健康食品に関する景品表示法及び健康増進法上の留意事項について」（令和4年12月5日一部改定）', en: 'CAA, Notes on Health Foods under the Premiums Act and the Health Promotion Act (rev. 5 Dec 2022)' },
  no1: { law: 'keihyo', url: 'https://www.caa.go.jp/policies/policy/representation/fair_labeling/survey/assets/representation_cms216_240926_02.pdf',
    ja: '消費者庁「No.1表示に関する実態調査報告書」（令和6年9月26日）', en: 'CAA, Survey Report on “No.1” Claims (26 Sep 2024)' },
  price: { law: 'keihyo', url: 'https://www.caa.go.jp/policies/policy/representation/fair_labeling/guideline/pdf/100121premiums_35.pdf',
    ja: '「不当な価格表示についての景品表示法上の考え方」（公正取引委員会 平成12年6月30日・消費者庁 平成28年4月1日改定）', en: 'Guidelines on Misleading Price Representations under the Premiums Act (JFTC 2000, rev. CAA 2016)' },
  uchikeshi: { law: 'keihyo', url: 'https://www.caa.go.jp/policies/policy/representation/fair_labeling/pdf/fair_labeling_180607_0004.pdf',
    ja: '消費者庁「打消し表示に関する表示方法及び表示内容に関する留意点」（平成30年6月7日）', en: 'CAA, Points on Disclaimers in Advertising (7 Jun 2018)' },
  keihyo: { law: 'keihyo', url: 'https://laws.e-gov.go.jp/law/337AC0000000134',
    ja: '不当景品類及び不当表示防止法（e-Gov法令検索）', en: 'Act against Unjustifiable Premiums and Misleading Representations (e-Gov)' },
};

// 規則: [id, 当てる種類, 正規表現（正規化した文に当てる）, 理由 ja, 理由 en, 出典 { 種類: [資料, 該当箇所] , def: 既定 }]
// 正規化した文 = 1字ずつ NFKC にかけ英字を小文字にした写し（全角の英数字・％・㎏ も同じ形で当たる）
const Y = ['food', 'cosme', 'drug', 'device'];
const A = ['food', 'cosme', 'drug', 'device', 'other'];
const RULES_SRC = [
  ['hosho', Y, '(?:必ず|絶対(?:に)?|確実に|100%|誰でも(?:簡単に)?)(?:効|治|痩せ|やせ|ヤセ|改善|白く|消え|生え|若返|変わ)|効果を保証|効果保証|根治|完治|全快',
    '効き目を確実だと保証する言い方。体質・年齢・症状を問わず効くと読まれるおそれ',
    'Guarantees that it works, as if for anyone regardless of condition, age or cause',
    { def: ['kaisetsu', '第4の3(5)〈共通〉(1) 効能効果等又は安全性の保証表現'], food: ['kenko', '第4の2⑷ 最上級又はこれに類する表現（「絶対」「誰でも簡単に」）'] }],
  ['anzen', A, '副作用(?:が|の心配(?:は|が)?|の不安(?:は|が)?)?(?:ない|無い|ありません|なし|ゼロ|0)|副作用が少な|絶対(?:に)?安全|100%安全|安全性(?:は|が)?(?:確認済|実証済|保証)|刺激が少な|使用法を問わず安全|いくら(?:飲|使)んでも',
    '副作用が無い・安全だと言い切る言い方。安全性の保証と読まれるおそれ',
    'States that there are no side effects or that it is safe without condition',
    { def: ['kaisetsu', '第4の3(5)〈共通〉(1)(8)・第4の3(6)〈共通〉(4) 安全性の表現'], food: ['kenko', '第3の4⑴ア 優良誤認表示'], other: ['keihyo', '第5条第1号（優良誤認）'] }],
  ['saijo', A, '最高(?:の|級|レベル|品質)?|最強|最上級|究極の|史上最|無類の|比類(?:の)?な|世界一|日本一|業界一|最も(?:効|優れ)|ベスト(?!セラー)|の王様|のエース',
    '一番だと言い切る最上級の言い方。比べた相手と根拠が無いと優良誤認のおそれ',
    'A superlative (“best”, “strongest”, “top in Japan”) with nothing shown to compare against',
    { def: ['kaisetsu', '第4の3(6)〈共通〉(1) 最大級の表現'], food: ['kenko', '第4の2⑷ 最上級又はこれに類する表現'], other: ['keihyo', '第5条第1号（優良誤認）'] }],
  ['no1', A, 'no\\.?\\s?1(?![0-9])|ナンバー\\s?(?:ワン|1(?![0-9]))|(?<![0-9])(?:第)?1位|第一位|(?<![0-9])1番(?:人気|売れ)|売上(?:げ)?(?:第)?1(?![0-9])|ランキング(?:第)?1(?![0-9])(?:位)?|シェア(?:第)?1(?![0-9.%])',
    'No.1・1位の表示。調べた相手・対象者・方法・時期が表示どおりでないと優良誤認のおそれ。根拠の条件を近くに書く',
    'A “No.1” claim. Unless the comparison, respondents, method and period match the claim, it may mislead',
    { def: ['no1', '第3の1 基本的な考え方（①〜④）'], drug: ['kaisetsu', '第4の3(6)〈共通〉(1)「売上げNo.1」'], device: ['kaisetsu', '第4の3(6)〈共通〉(1)「売上げNo.1」'] }],
  ['percent', A, '\\d{2,3}(?:\\.\\d)?%(?:の(?:人|方|女性|男性|医師|ユーザー|お客様|利用者))?(?:が|も)?(?:満足|実感|推奨|支持|リピート|効果を|おすすめ|愛用)|(?:満足度|実感率|満足率|リピート率|推奨率|継続率)\\s?\\d{2,3}(?:\\.\\d)?%',
    '「〇%が満足・推奨」のような高評価の割合。誰に・どう聞いたかが表示と合わないと優良誤認のおそれ',
    'A share of favourable ratings (“90% satisfied”). It must match who was asked and how',
    { def: ['no1', '第4 高評価％表示に関する景品表示法上の考え方'] }],
  ['suisen', A, '(?:医師|ドクター|歯科医|薬剤師|皮膚科医|専門医|看護師|美容師|管理栄養士|病院|クリニック|大学|学会)(?:が|も|の\\d{1,3}%が)?(?:推奨|推薦|推せん|おすすめ|お墨付き|認めた|愛用|監修)',
    '医師・病院・大学などが勧めている・認めたという言い方',
    'Says doctors, hospitals or universities recommend or approve it',
    { def: ['kijun', '第4の10 医薬関係者等の推せん'], food: ['kenko', '第2の2⑶オ 医師・学者等の談話の引用'], other: ['no1', '第4 高評価％表示（「医師の90％が推奨」）'] }],
  ['ninsho', A, '(?:厚生労働省|厚労省|消費者庁|経済産業省|国|政府|who|世界保健機関)(?:が|も)?(?:認可|承認|許可|認定|推奨|お墨付き|認め)|特許(?:取得|製法|成分|技術|出願)?',
    '国・行政が認めた、特許があるという言い方。認可・承認を受けたものと読まれるおそれ',
    'Says a government body approved it, or mentions a patent, as if it were an official endorsement',
    { def: ['kaisetsu', '第4の10〈共通〉(3)特許・(5)厚生労働省認可等の表現'], food: ['kenko', '第4の2⑺ 行政機関等の認証等に関する不適切な表示'], other: ['keihyo', '第5条第1号（優良誤認）'] }],
  ['sokko', Y, '即効|速効|すぐ(?:に)?(?:効|治|痩せ|やせ|実感|変化)|速く効|早く効|一瞬で|(?:飲んで|塗って|貼って)(?:すぐ|\\d+分)|たった\\d+(?:回|日|分|秒|週間)で|\\d+(?:時間|日)(?:間)?(?:効果が|効き目が|うるおいが)?(?:持続|続く)',
    '効き始めの早さ・効き目の長さを言い切る言い方。短い期間で確かに効くと受け取られ、根拠が無いと虚偽誇大のおそれ',
    'Claims how fast it starts working or how long it lasts; read as a sure, quick effect, it may be exaggerated without evidence',
    { def: ['kaisetsu', '第4の3(7)〈共通〉(1)(2) 効能効果等の発現程度・速効性'], food: ['kenko', '第4の2⑶（短期間で容易に著しい痩身効果）・第5⑴ 措置命令の事例24（「たった７日でも」「速効性痩身茶」）'] }],
  ['kyoryoku', Y, '強力(?:な|に)?|強い(?:効|効き目|ききめ)|よく効く|よくきく|すぐれた(?:効き目|ききめ)',
    '「強力」「よく効く」のように効き目の強さを強調する言い方',
    'Stresses how strong the effect is (“powerful”, “works well”)',
    { def: ['kaisetsu', '第4の3(6)〈共通〉(3)「強力」・第4の3(5)〈共通〉(9)「よくききます」'], food: ['kenko', '第2の2⑴ 健康の保持増進の効果'] }],
  ['shippei', Y, '胃潰瘍|十二指腸潰瘍|糖尿病|高血圧|低血圧|心臓病|肝炎|白内障|性病|(?<![ぁ-ん])がん(?![ばこ])|癌|(?<![ァ-ヶ])ガン(?![ァ-ヶー])|動脈硬化|高脂血症|脂質異常症|認知症|骨粗(?:しょう|鬆)症|アトピー|花粉症|インフルエンザ|コロナ|生活習慣病|メタボ',
    '医師の診断・治療が要る病気の名前。広告に出すと、自分で治せる・防げると読まれるおそれ',
    'Names a disease that needs a doctor; readers may take it as self-treatment or prevention',
    { def: ['kaisetsu', '第4の6〈共通〉(1)(2) 医師等の治療によらなければ治癒等が期待できない疾患'], food: ['kenko', '第4の2⑵ 医師の診断・治療等によらず疾病を治癒できるかのような表示'], cosme: ['kijun', '第4の3(2) 化粧品の効能効果の範囲'] }],
  ['chiryo', ['food', 'cosme'], '治る|治す|治った|治療|治癒|予防|改善|回復|再生|医者いらず|薬(?:に頼らず|いらず|不要)|(?:医薬品|薬)(?:並み|と同じ|以上|級)|処方',
    '病気を治す・防ぐ・体の働きを良くするという言い方。医薬品のような効き目と読まれるおそれ',
    'Says it cures, prevents or repairs; may be read as a medicinal effect',
    { def: ['kenko', '第2の2⑴ア・イ 疾病の治療又は予防・身体の組織機能の増強'], cosme: ['kijun', '第4の3(2) 化粧品の効能効果の範囲'] }],
  ['yase', ['food', 'cosme', 'other'], '(?:飲む|食べる|塗る|貼る|着る|巻く)だけで|食べても(?:痩せ|やせ|ヤセ|太らな)|何もしなくても|(?:食事制限|運動)(?:なし|不要|いらず|しなくても|は不要|はいりません)|カロリー(?:を)?(?:なかったことに|カット|ゼロに)|\\d+(?:\\.\\d)?(?:kg|キロ)(?:も)?(?:減|痩せ|やせ|ダウン)|[-−]\\s?\\d+(?:\\.\\d)?(?:kg|キロ)|脂肪(?:を)?(?:燃焼|分解|溶か|落と)|楽(?:に)?(?:痩せ|やせ|ヤセ)|勝手に(?:痩せ|やせ)',
    '「〜するだけで痩せる」「運動や食事制限なし」の言い方。短期間で楽に痩せる表示は虚偽誇大のおそれ',
    '“Just take it and lose weight”, “no diet or exercise”: quick, easy weight-loss wording',
    { def: ['kenko', '第4の2⑶ 摂取するだけで短期間に著しい痩身効果が得られるかのような表示'], cosme: ['kijun', '第4の3(2) 化粧品の効能効果の範囲'], other: ['keihyo', '第5条第1号（優良誤認）'] }],
  ['biyo', ['food', 'cosme', 'drug'], 'シミ(?:が|を)?(?:消え|消す|消し|なくな|取れ|薄く)|シワ(?:が|を)?(?:消え|消す|消し|なくな|取れ)|たるみ(?:が|を)?(?:消え|なくな|解消)|若返|アンチエイジング|細胞(?:に|まで|を)?(?:届|浸透|活性|再生)|肌の奥(?:深く)?まで|真皮(?:まで|に)|美白|発毛|毛が生え|バストアップ|豊胸|ニキビ(?:が|を)?(?:治|消え|なくな)',
    'シミ・シワが消える、若返る、肌の奥まで届くなどの言い方。効能の範囲（化粧品）や承認の範囲（医薬部外品）を超えるおそれ',
    '“Erases spots or wrinkles”, “reverses ageing”, “reaches deep skin”: beyond the allowed range for cosmetics',
    { def: ['kijun', '第4の3(2) 化粧品の効能効果の範囲'], drug: ['kijun', '第4の3(1) 承認を受けた効能効果等の範囲'], food: ['kenko', '第2の2⑴イ（若返り・アンチエイジング）・⑵エ（美肌・美白）'] }],
  ['taiken', A, '個人の感想(?:です)?|効果(?:・効能)?には個人差があります|効果を保証するものではありません|効果・効能を表すものではありません',
    '打消し表示。体験談に添えても「大体の人に効く」という受け取り方はほとんど変わらないとされる',
    'A disclaimer next to testimonials; readers still tend to think it works for most people',
    { def: ['uchikeshi', '第4の1 体験談に関する景品表示法上の考え方'], food: ['kenko', '第4の2⑸ 体験談の使用方法が不適切な表示'] }],
  ['beforeafter', Y, '使用前|使用後|ビフォー\\s?アフター|before\\s?/?\\s?after|ビフォアフ',
    '使用前・使用後の比べ方。効き目や効く時間の保証と読まれるおそれ',
    'Before / after comparison; may be read as a guarantee of the result or how fast it comes',
    { def: ['kaisetsu', '第4の3(5)〈共通〉(4) 図面、写真等について'], food: ['kenko', '第4の2⑴ 身体の変化をイラストや写真で表示すること'] }],
  ['nijuu', A, '(?:当店)?通常(?:価格|販売価格|価)|通常\\s?[\\d,]+円|定価|希望小売価格|参考(?:小売)?価格|(?:元|旧)値|市価',
    '比べる元の価格（通常価格・定価など）。セール前8週間の過半にその価格で売っていた等の実績が無いと有利誤認のおそれ',
    'A reference price (“regular price”). It should be a price actually charged for most of the 8 weeks before the sale',
    { def: ['price', '第4の2(1)ア(ウ) 最近相当期間にわたって販売されていた価格'] }],
  ['waribiki', A, '\\d{1,2}(?:\\.\\d)?%\\s?(?:off|オフ|引き|割引|還元)|半額|\\d割(?:引き|オフ|off)|最大\\d{1,2}%|全品\\d{1,2}%',
    '割引率・割引額の表示。元の価格の根拠と、対象が一部の商品だけでないかを確かめる',
    'A discount rate. Check the base price and whether only some items qualify',
    { def: ['price', '第5 割引率又は割引額の表示'] }],
  ['gentei', A, '今だけ|期間限定|本日限り|今日だけ|今月(?:末)?(?:まで|限り)|今週(?:末)?(?:まで|限り)|先着\\d+(?:名|人|様)|残り(?:わずか|\\d+(?:個|名|点|枠))|在庫限り|数量限定|限定\\d+(?:個|名|セット)|終了間近|ラストチャンス|二度と',
    '期限・数量の限定。期限の後も同じ条件で売っていると有利誤認のおそれ',
    'A time or quantity limit. If the same offer continues after the deadline, it may mislead',
    { def: ['keihyo', '第5条第2号（有利誤認）'], food: ['kenko', '第4の2⑻ 価格等の取引条件について誤認させる表示'] }],
  ['muryo', A, '初回(?:無料|0円|[\\d,]+円|限定|半額)|実質(?:無料|0円|タダ)|お試し[\\d,]+円',
    '初回だけ安い・実質無料の表示。2回目以降の価格や定期購入の条件が同じ画面で分からないと有利誤認のおそれ',
    'A first-time or “effectively free” price. Later prices and subscription terms should be clear on the same screen',
    { def: ['keihyo', '第5条第2号（有利誤認）'], food: ['kenko', '第4の2⑻ 価格等の取引条件について誤認させる表示'] }],
  ['saiyasu', A, '最安(?:値)?|日本一安|他店より(?:も)?安|どこよりも安',
    '他店より安い・最安値の表示。比べた範囲と時点の根拠が要る',
    'Claims to be the cheapest; needs evidence of what was compared and when',
    { def: ['price', '第6の2イ 安さの程度を説明する用語（「他店よりも販売価格を安くします」）'] }],
  ['hatsu', A, '業界初|世界初|日本初|国内初|唯一(?:の|無二)?|オンリーワン|他(?:社|に)(?:には)?(?:ない|無い|真似できない)',
    '初・唯一など他と比べた言い方。根拠を出せないと優良誤認とみなされることがある',
    '“First” or “only” claims; without evidence they can be treated as misleading',
    { def: ['keihyo', '第5条第1号（優良誤認）・第7条第2項（合理的な根拠の資料）'], drug: ['kaisetsu', '第4の9〈共通〉(2) 比較広告'], device: ['kaisetsu', '第4の9〈共通〉(2) 比較広告'] }],
  ['hikaku', A, '他社(?:製品|商品)?(?:より|よりも|と比べ)|従来品(?:の|比)?\\s?\\d+(?:\\.\\d)?倍|\\d+(?:\\.\\d)?倍(?:の)?(?:効果|浸透|吸収|速)',
    '他社や従来品と比べた言い方。比べた条件が分からないと優良誤認のおそれ',
    'Compares with other brands or an older product without the conditions',
    { def: ['keihyo', '第5条第1号（優良誤認）'], drug: ['kaisetsu', '第4の9〈共通〉(2) 比較広告'], cosme: ['kaisetsu', '第4の9〈共通〉(2) 比較広告'], device: ['kaisetsu', '第4の9〈共通〉(2) 比較広告'] }],
  ['fuan', Y, 'こんな(?:お)?悩み|放っておくと|このままでは|手遅れ|危険です|今すぐ(?:対策|ケア)しないと',
    '不安や悩みを並べてあおる言い方。食べる・使うだけで解消すると読まれるおそれ',
    'Lists worries or fears to push the reader; may suggest the product alone solves them',
    { def: ['kijun', '第4の12 不快、迷惑、不安又は恐怖を与えるおそれのある広告'], food: ['kenko', '第2の2⑶エ・第4の2⑴ 不安や悩みなどの問題事項の例示'] }],
  ['kiku', ['food'], '効く|効き目|ききめ|効能|効果(?:あり|抜群|てきめん)|特効|薬効',
    '食品で効き目・効能をうたう言い方。医薬品のような効き目と読まれるおそれ',
    'A food claiming to “work” or have an efficacy, like a medicine',
    { def: ['kenko', '第2の2⑴ 健康の保持増進の効果'] }],
];
export const RULE_IDS = RULES_SRC.map((r) => r[0]);
export const RULES = RULES_SRC.map(([id, scopes, src, ja, en, refs]) => ({ id, scopes, re: new RegExp(src, 'gu'), reason: { ja, en }, refs }));

export class AdWordingError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// 1字ずつ NFKC・小文字にした写しと、写しの各字が元の何字目（UTF-16 の位置）から来たかの対応表
export function normalize(text) {
  let norm = '';
  const from = [];
  const to = [];
  let i = 0;
  for (const ch of text) {
    const n = ch.normalize('NFKC').toLowerCase();
    for (let k = 0; k < n.length; k++) { from.push(i); to.push(i + ch.length); }
    norm += n;
    i += ch.length;
  }
  return { norm, from, to };
}

function lineCol(text, pos) {
  let line = 1, start = 0;
  for (let i = 0; i < pos; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) { line++; start = i + 1; }
  }
  return { line, col: [...text.slice(start, pos)].length + 1 };
}

export function refFor(rule, category) {
  const [key, section] = rule.refs[category] || rule.refs.def;
  return { key, section, law: SOURCES[key].law, url: SOURCES[key].url };
}

export function check(text, opts = {}) {
  if (typeof text !== 'string') throw new AdWordingError('BAD_INPUT', 'text must be a string');
  const category = opts.category == null ? 'food' : opts.category;
  if (!CATEGORIES.includes(category)) throw new AdWordingError('BAD_CATEGORY', `category must be one of ${CATEGORIES.join(', ')}`);
  if (text.length > MAX_CHARS) throw new AdWordingError('TOO_LONG', `text is limited to ${MAX_CHARS} characters`);
  const { norm, from, to } = normalize(text);
  const found = [];
  RULES.forEach((rule, order) => {
    if (!rule.scopes.includes(category)) return;
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(norm))) {
      if (!m[0].length) { rule.re.lastIndex++; continue; }
      found.push({ rule, order, start: from[m.index], end: to[m.index + m[0].length - 1] });
    }
  });
  // 同じ所に2つの規則が当たったら、先に始まる方→長い方→辞書の順が前の方を残す（色の印が重ならないように）
  found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || a.order - b.order);
  const hits = [];
  let lastEnd = -1;
  let omitted = 0;
  for (const f of found) {
    if (f.start < lastEnd) continue;
    lastEnd = f.end;
    if (hits.length >= MAX_HITS) { omitted++; continue; }
    const { line, col } = lineCol(text, f.start);
    const ref = refFor(f.rule, category);
    const lineStart = Math.max(text.lastIndexOf('\n', f.start - 1) + 1, f.start - 16);
    let lineEnd = text.indexOf('\n', f.end);
    if (lineEnd < 0) lineEnd = text.length;
    lineEnd = Math.min(lineEnd, f.end + 16);
    hits.push({
      n: hits.length + 1, rule: f.rule.id, law: ref.law, start: f.start, end: f.end, line, col,
      text: text.slice(f.start, f.end),
      before: text.slice(lineStart, f.start).replace(/\r$/, ''), after: text.slice(f.end, lineEnd).replace(/\r$/, ''),
      reason: f.rule.reason, source: ref,
    });
  }
  const byLaw = { yakki: 0, kenko: 0, keihyo: 0 };
  for (const h of hits) byLaw[h.law]++;
  return { category, chars: [...text].length, total: hits.length + omitted, omitted, byLaw, hits };
}

export function sourceLine(source, lang = 'ja') {
  return `${SOURCES[source.key][lang === 'en' ? 'en' : 'ja']} ${source.section}`;
}

export function memo(result, lang = 'ja') {
  const en = lang === 'en';
  const out = [];
  out.push(en ? `Ad wording check (${CATEGORY_LABEL.en[result.category]}) — ${result.total} to review` : `広告文の要確認表現（${CATEGORY_LABEL.ja[result.category]}）— ${result.total}か所`);
  for (const h of result.hits) {
    out.push('');
    out.push(en ? `${h.n}. Line ${h.line}: “${h.text}” [${LAW_LABEL.en[h.law]}]` : `${h.n}. ${h.line}行目「${h.text}」［${LAW_LABEL.ja[h.law]}］`);
    out.push((en ? '   Why: ' : '   理由: ') + h.reason[en ? 'en' : 'ja']);
    out.push((en ? '   Source: ' : '   出典: ') + sourceLine(h.source, lang) + ' ' + h.source.url);
  }
  if (result.omitted) out.push('', en ? `${result.omitted} more not listed.` : `ほか${result.omitted}か所は省略。`);
  out.push('');
  out.push(en
    ? 'These are marks to review, not findings of a violation. Whether an ad is lawful depends on the whole ad, the evidence and the product’s approval. Phrases not in the list are not checked.'
    : '「要確認」の印で、違反かどうかは判定していません。適法かどうかは表示全体・根拠資料・商品の承認や届出の内容で判断されます。辞書に無い言い回しは調べていません。');
  return out.join('\n');
}
// ==================== ここまでコア ====================

/** MCP の入口。広告文（text）を受け取り、要確認の一覧を返す */
export function adWordingTool(opts = {}) {
  const text = opts.text;
  if (text == null) throw new AdWordingError('NO_INPUT', 'pass text');
  const lang = opts.lang === 'en' ? 'en' : 'ja';
  const r = check(text, { category: opts.category });
  const out = {
    category: r.category,
    categoryLabel: CATEGORY_LABEL[lang][r.category],
    chars: r.chars,
    total: r.total,
    byLaw: r.byLaw,
    hits: r.hits.map((h) => ({
      n: h.n, line: h.line, col: h.col, start: h.start, end: h.end, text: h.text, rule: h.rule,
      law: h.law, lawLabel: LAW_LABEL[lang][h.law],
      reason: h.reason[lang],
      source: { document: SOURCES[h.source.key][lang], section: h.source.section, url: h.source.url },
    })),
    omitted: r.omitted,
    checkedOn: CHECKED_ON,
    note: lang === 'en'
      ? 'Marks are “to review”, not findings of a violation. Whether an ad is lawful depends on the whole ad, the evidence and the product’s approval. Phrases outside the list are not checked.'
      : '「要確認」の印で、違反かどうかは判定していません。適法かどうかは表示全体・根拠資料・商品の承認や届出の内容で判断されます。辞書に無い言い回しは調べていません。',
  };
  if (opts.memo !== false) out.memo = memo(r, lang);
  return out;
}
