/**
 * 公用文の書き分け（漢字で書くか、かなで書くか）の表（設計書6.8.9）。
 *
 * 出典：
 * - 「公用文における漢字使用等について」（平成22年11月30日 内閣訓令第1号）
 *   https://www.bunka.go.jp/kokugo_nihongo/sisaku/joho/joho/kijun/sanko/koyobun/pdf/kunrei.pdf
 *   （別紙「1 漢字使用について」(2)。2026年12月7日に利用）
 * - 文化審議会「公用文作成の考え方（建議）」（令和4年1月7日）の（付）解説
 *   https://www.bunka.go.jp/seisaku/bunkashingikai/kokugo/hokoku/pdf/93651301_01.pdf
 *   （「Ⅰ 表記の原則 1 漢字の使い方 (3) 常用漢字表に使える漢字があっても仮名で書く場合」、
 *   解説の11〜12頁。2026年12月7日に利用）
 *
 * **上の2つの文書をもとに、統合小説執筆環境が作成した。国の見解ではない。**
 * 語の組（「事→こと」など）と、公用文でどちらで書くか・ただし書は文書に合わせた。
 * 本文から拾うための前後の字の決まり（`before`・`after` など）はこちらで足したもので、
 * 文書には無い。公用文の書き方は小説の決まりではないので、**作品の中で両方の書き方が
 * 出ている語だけを出し、公用文の書き方は参考として添える。** 揃える先は作者が選ぶ。
 *
 * ## 入れなかった語
 *
 * - **漢字側が文書に無いもの**：訓令の 1(2)キ は「・・・ておく」「・・・てしまう」
 *   「・・・かもしれない」などを、かなの形だけで示している（漢字の形は書いていない）。
 *   こちらで漢字の形を作ると文書に無いことを出典つきで言うことになるので、入れない
 * - **すでに表記ゆれの一覧（`KANA_KANJI_PAIRS`）にある語**（出来る・色々・沢山・丁度・全て）：
 *   同じ位置を2つの組が拾わないよう、ここには置かず、あちらの組に参考だけ添える
 *   （`KOYOBUN_REFERENCES_FOR_EXISTING_PAIRS`）
 * - **活用で字が変わる語・本文で別の語と見分けられない語**：て来る（来る／きた）・
 *   て下さる／て良い（既にある組と重なる）・共／とも（「彼と共に」は漢字）・中／内／うち・
 *   故／ゆえ・有る／在る（どちらの字かで意味が分かれる）・者（人を指す）・処・何時（なんじ）・
 *   一寸（いっすん）・今日は（「今日は晴れ」）・如何・思惑・且つ・虞・外／他・因る・等・
 *   副詞の又／接続詞のまた
 *
 * ## 拾い方（本文で紛れないための決まり）
 *
 * 文書の「事→こと」は、熟語の「事件」「大事」「願い事」には当たらない。形態素解析を
 * 持たないので、**前後の字の種類で絞る**：
 * - 形式名詞は、**直前が動詞・形容詞などの終わりのかな**（「する事」「した時」「見た所」
 *   「ある物」）のときだけ拾い、**直後が漢字**（事件・時間・所持・物語）なら拾わない。
 *   「い」で終わる形は「願い事」「買い物」と見分けられないので、事・所・物では外す
 * - 補助的な用法は、「て」の後ろで、決まった送り仮名が続くときだけ拾う
 *   （活用しても字は同じなので、置き換えるのは字の部分だけ。「て行った」→「ていった」）
 * - 接続詞（及び・並びに・又は・若しくは）は、**直前がひらがなでない**ときだけ拾う
 *   （「被害が及び」は動詞）
 *
 * 拾ってよい例と拾ってはいけない例は `test/unit/core/koyobunNotation.test.ts` の表に並べた。
 *
 * VS Code API に依存しない。
 */

/** 出典の1つ */
export interface KoyobunSource {
  readonly title: string;
  readonly url: string;
}

export const KOYOBUN_SOURCE_KUNREI: KoyobunSource = {
  title: "「公用文における漢字使用等について」（平成22年 内閣訓令第1号）",
  url: "https://www.bunka.go.jp/kokugo_nihongo/sisaku/joho/joho/kijun/sanko/koyobun/pdf/kunrei.pdf",
};

export const KOYOBUN_SOURCE_KANGAE: KoyobunSource = {
  title: "文化審議会「公用文作成の考え方（建議）」（令和4年）解説",
  url: "https://www.bunka.go.jp/seisaku/bunkashingikai/kokugo/hokoku/pdf/93651301_01.pdf",
};

/** 公用文の書き分けの1組 */
export interface KoyobunPair {
  /** 組の印（英字）。無視の記録とログに使う */
  readonly id: string;
  /** 置き換える漢字側（活用する語は字の部分だけ。例：「て行」） */
  readonly kanji: string;
  /** 置き換えるかな側（例：「てい」） */
  readonly kana: string;
  /** 画面に出す漢字側の形（例：「て行く」） */
  readonly kanjiLabel: string;
  /** 画面に出すかな側の形（例：「ていく」） */
  readonly kanaLabel: string;
  /** 公用文ではどちらで書くか */
  readonly official: "kanji" | "kana";
  /**
   * 直前の1字の決まり（正規表現の元の文字列。後読みとして使う）。無ければ問わない。
   * 漢字側・かな側の両方に当てる（数え方をそろえるため）
   */
  readonly before?: string;
  /** 直後の決まり（先読みの中身）。漢字側・かな側の両方に当てる */
  readonly after?: string;
  /** 漢字側だけの直後の決まり（`after` より先に見る） */
  readonly kanjiAfter?: string;
  /** かな側だけの直後の決まり（`after` より先に見る） */
  readonly kanaAfter?: string;
  /** かな側がこの語の一部なら拾わない（「くだもの」の「もの」） */
  readonly kanaExclude?: readonly string[];
  /** 出典の項目（文書の名前は `KOYOBUN_SOURCE_*` が持つ） */
  readonly items: string;
  /** ただし書（参考の文に必ず添える。文書の言い方を短く言い直した） */
  readonly proviso?: string;
}

/** 直後が漢字でない（熟語の頭を拾わない） */
const NOT_KANJI_AFTER = "(?![\\p{Script=Han}々〆ヶ])";
/** 直後がひらがなでない */
const NOT_HIRAGANA_AFTER = "(?![ぁ-ゖ])";
/** 直前がひらがなでない（接続詞を動詞と分ける） */
const NOT_HIRAGANA_BEFORE = "(?<![ぁ-ゖ])";

/**
 * 動詞・形容詞などの終わりのかな（形式名詞の前に来る字）。
 * 「い」は「願い事」「買い物」と見分けられないので入れない（「時」だけ別に足す）
 */
const VERB_END = "[るたうくすつぬむぶぐなだの]";

const ITEMS_KEISHIKI =
  "考え方 解説 Ⅰ-1-(3)ア「形式名詞」（11頁）・訓令 1(2)キ";
const ITEMS_HOJO =
  "考え方 解説 Ⅰ-1-(3)ア「動詞・形容詞などの補助的な用法」（11頁）・訓令 1(2)キ";
const ITEMS_ATEJI =
  "考え方 解説 Ⅰ-1-(3)ア「いわゆる当て字や熟字訓」（11頁）";
const ITEMS_USUI =
  "考え方 解説 Ⅰ-1-(3)ア「漢字の持つ実質的な意味が薄くなっているもの」（11頁）";
const ITEMS_SETSUZOKU =
  "訓令 1(2)オ ただし書・考え方 解説 Ⅰ-1-(3)イ〔漢字を使って書く接続詞〕（12頁）";

const PROVISO_KEISHIKI = "具体的に特定できる対象を指すときは漢字で書く";
const PROVISO_HOJO = "実際の動作・状態を表すときは漢字で書く";

/**
 * 組の一覧（32組）。並びは文書の項目の順。
 *
 * 公用文で漢字を使う組は、訓令の「次の4語は、原則として、漢字で書く」だけ。考え方の解説
 * Ⅰ-1-(3)オは、解説・広報等では仮名で書くこともあると添えている。
 */
export const KOYOBUN_PAIRS: readonly KoyobunPair[] = [
  // ── 助詞（考え方 解説 ア「助詞」・訓令 1(2)カ）
  {
    id: "kurai",
    kanji: "位",
    kana: "くらい",
    kanjiLabel: "位",
    kanaLabel: "くらい",
    official: "kana",
    // 「の位」は位階（王の位）と見分けられないので、れ・る・た の後ろだけ
    before: "[れるた]",
    kanjiAfter: NOT_KANJI_AFTER,
    items: "考え方 解説 Ⅰ-1-(3)ア「助詞」（11頁）・訓令 1(2)カ",
  },
  {
    id: "hodo",
    kanji: "程",
    kana: "ほど",
    kanjiLabel: "程",
    kanaLabel: "ほど",
    official: "kana",
    before: "[れるたいく]",
    kanjiAfter: NOT_KANJI_AFTER,
    // ほどく・ほどける・ほどこす は別の語
    kanaAfter: "(?![かきくけこ])",
    items: "考え方 解説 Ⅰ-1-(3)ア「助詞」（11頁）・訓令 1(2)カ",
  },
  // ── 助動詞（考え方 解説 ア「助動詞」・訓令 1(2)カ）
  {
    id: "you",
    kanji: "様",
    kana: "よう",
    kanjiLabel: "様だ",
    kanaLabel: "ようだ",
    official: "kana",
    before: "[るたうくすつぬむぶぐなだのい]",
    // 「様子」「様々」は直後が漢字なので、決まった後ろの字で切る
    after: "[だでなに]",
    items: "考え方 解説 Ⅰ-1-(3)ア「助動詞」「形式名詞」（11頁）・訓令 1(2)カ",
  },
  {
    id: "nai",
    kanji: "無",
    kana: "な",
    kanjiLabel: "無い",
    kanaLabel: "ない",
    official: "kana",
    // 「しない」は動詞の否定なので「し」は入れない
    before: "[がもはくで]",
    // 「なさけない」「なかなか」を拾わないよう、送り仮名の形を決めておく
    after: "(?:い|く|かっ|けれ)",
    items: "考え方 解説 Ⅰ-1-(3)ア「助動詞」・ウ「ある（動詞）・ない（形容詞）」（11〜12頁）・訓令 1(2)キ",
    proviso: "「有無」の対照を強調するときは漢字で書く",
  },
  // ── 補助的な用法（考え方 解説 ア・訓令 1(2)キ）
  {
    id: "teiku",
    kanji: "て行",
    kana: "てい",
    kanjiLabel: "て行く",
    kanaLabel: "ていく",
    official: "kana",
    kanjiAfter: "[かきくけこっ]",
    // かな側の「ていっ」は「て言った」と紛れるので見ない
    kanaAfter: "[かきくけこ]",
    items: ITEMS_HOJO,
    proviso: PROVISO_HOJO,
  },
  {
    id: "teitadaku",
    kanji: "て頂",
    kana: "ていただ",
    kanjiLabel: "て頂く",
    kanaLabel: "ていただく",
    official: "kana",
    after: "[かきくけこい]",
    items: ITEMS_HOJO,
    proviso: PROVISO_HOJO,
  },
  {
    id: "temiru",
    kanji: "て見",
    kana: "てみ",
    kanjiLabel: "て見る",
    kanaLabel: "てみる",
    official: "kana",
    after: "[るたれろよまずなせ]",
    items: ITEMS_HOJO,
    proviso: PROVISO_HOJO,
  },
  {
    id: "tehoshii",
    kanji: "て欲し",
    kana: "てほし",
    kanjiLabel: "て欲しい",
    kanaLabel: "てほしい",
    official: "kana",
    after: "[いかくけ]",
    items: "考え方 解説 Ⅰ-1-(3)ア「動詞・形容詞などの補助的な用法」（11頁）",
    proviso: PROVISO_HOJO,
  },
  // ── 形式名詞（考え方 解説 ア・訓令 1(2)キ）
  {
    id: "koto",
    kanji: "事",
    kana: "こと",
    kanjiLabel: "事",
    kanaLabel: "こと",
    official: "kana",
    before: VERB_END,
    kanjiAfter: NOT_KANJI_AFTER,
    // ことば・ことわる・ことごとく・ことぶき・ことり は別の語（「ことばかり」は拾う）
    kanaAfter: "(?!ば(?!かり))(?![わごぶり])",
    items: ITEMS_KEISHIKI,
    proviso: PROVISO_KEISHIKI,
  },
  {
    id: "toki",
    kanji: "時",
    kana: "とき",
    kanjiLabel: "時",
    kanaLabel: "とき",
    official: "kana",
    before: "[るたいうくすつぬむぶぐなだの]",
    kanjiAfter: NOT_KANJI_AFTER,
    // ときどき・ときおり・ときめく は別の語
    kanaAfter: "(?![どおめ])",
    items: ITEMS_KEISHIKI,
    proviso: PROVISO_KEISHIKI,
  },
  {
    id: "tokoro",
    kanji: "所",
    kana: "ところ",
    kanjiLabel: "所",
    kanaLabel: "ところ",
    official: "kana",
    before: VERB_END,
    kanjiAfter: NOT_KANJI_AFTER,
    kanaAfter: "(?![ど])",
    items: ITEMS_KEISHIKI,
    proviso: PROVISO_KEISHIKI,
  },
  {
    id: "mono",
    kanji: "物",
    kana: "もの",
    kanjiLabel: "物",
    kanaLabel: "もの",
    official: "kana",
    before: VERB_END,
    kanjiAfter: NOT_KANJI_AFTER,
    // ものの（接続）・ものすごい は「物」へ揃えられない
    kanaAfter: "(?![のす])",
    kanaExclude: ["くだもの", "ものがたり", "ものごと"],
    items: ITEMS_KEISHIKI,
    proviso: PROVISO_KEISHIKI,
  },
  {
    id: "tame",
    kanji: "為",
    kana: "ため",
    kanjiLabel: "為",
    kanaLabel: "ため",
    official: "kana",
    before: "[るたうくすつぬむぶぐだの]",
    kanjiAfter: NOT_KANJI_AFTER,
    // ためらう・ためいき・ためし・ためす・ためる は別の語
    kanaAfter: "(?![らいしすせるろ])",
    items: "考え方 解説 Ⅰ-1-(3)ア「形式名詞」（11頁）",
  },
  {
    id: "toori",
    kanji: "通り",
    kana: "とおり",
    kanjiLabel: "通り",
    kanaLabel: "とおり",
    official: "kana",
    // 「銀座の通り」は道なので、の の後ろは見ない
    before: "[るた]",
    kanjiAfter: NOT_KANJI_AFTER,
    items: ITEMS_KEISHIKI,
    proviso: "「大通り」などは漢字で書く",
  },
  {
    id: "wake",
    kanji: "訳",
    kana: "わけ",
    kanjiLabel: "訳",
    kanaLabel: "わけ",
    official: "kana",
    // 「英語の訳」「言い訳」と見分けられないので、の・い の後ろは見ない
    before: "[るたうくすつぬむぶぐなだ]",
    kanjiAfter: NOT_KANJI_AFTER,
    // わける（分ける）は別の語
    kanaAfter: "(?![るてらりれろ])",
    items: ITEMS_KEISHIKI,
    proviso: "「訳あって」などは漢字で書く",
  },
  // ── 漢字の持つ実質的な意味が薄くなっているもの（考え方 解説 ア）
  {
    id: "arigatou",
    kanji: "有難う",
    kana: "ありがとう",
    kanjiLabel: "有難う",
    kanaLabel: "ありがとう",
    official: "kana",
    items: ITEMS_USUI,
    proviso: "「有り難い」は漢字で書く",
  },
  {
    id: "ohayou",
    kanji: "お早う",
    kana: "おはよう",
    kanjiLabel: "お早う",
    kanaLabel: "おはよう",
    official: "kana",
    items: ITEMS_USUI,
  },
  {
    id: "sakasama",
    kanji: "逆様",
    kana: "逆さま",
    kanjiLabel: "逆様",
    kanaLabel: "逆さま",
    official: "kana",
    items: ITEMS_USUI,
  },
  // ── いわゆる当て字や熟字訓（考え方 解説 ア）
  {
    id: "sasuga",
    kanji: "流石",
    kana: "さすが",
    kanjiLabel: "流石",
    kanaLabel: "さすが",
    official: "kana",
    items: ITEMS_ATEJI,
  },
  {
    id: "subarashii",
    kanji: "素晴らし",
    kana: "すばらし",
    kanjiLabel: "素晴らしい",
    kanaLabel: "すばらしい",
    official: "kana",
    items: ITEMS_ATEJI,
  },
  {
    id: "tabako",
    kanji: "煙草",
    kana: "たばこ",
    kanjiLabel: "煙草",
    kanaLabel: "たばこ",
    official: "kana",
    items: ITEMS_ATEJI,
  },
  {
    id: "fudan",
    kanji: "普段",
    kana: "ふだん",
    kanjiLabel: "普段",
    kanaLabel: "ふだん",
    official: "kana",
    items: ITEMS_ATEJI,
  },
  {
    id: "metta",
    kanji: "滅多",
    kana: "めった",
    kanjiLabel: "滅多",
    kanaLabel: "めった",
    official: "kana",
    items: ITEMS_ATEJI,
  },
  // ── 接続詞（訓令 1(2)オ ただし書・考え方 解説 イ）。公用文では漢字
  {
    id: "oyobi",
    kanji: "及び",
    kana: "および",
    kanjiLabel: "及び",
    kanaLabel: "および",
    official: "kanji",
    before: NOT_HIRAGANA_BEFORE,
    // およびません・およびで（お呼び）は別の語
    kanaAfter: NOT_HIRAGANA_AFTER,
    items: ITEMS_SETSUZOKU,
    proviso: "解説・広報等では仮名で書くこともある",
  },
  {
    id: "narabini",
    kanji: "並びに",
    kana: "ならびに",
    kanjiLabel: "並びに",
    kanaLabel: "ならびに",
    official: "kanji",
    before: NOT_HIRAGANA_BEFORE,
    items: ITEMS_SETSUZOKU,
    proviso: "解説・広報等では仮名で書くこともある",
  },
  {
    id: "mataha",
    kanji: "又は",
    kana: "または",
    kanjiLabel: "又は",
    kanaLabel: "または",
    official: "kanji",
    before: NOT_HIRAGANA_BEFORE,
    // また はじめる は別の語
    kanaAfter: "(?![じ])",
    items: ITEMS_SETSUZOKU,
    proviso: "解説・広報等では仮名で書くこともある",
  },
  {
    id: "moshikuha",
    kanji: "若しくは",
    kana: "もしくは",
    kanjiLabel: "若しくは",
    kanaLabel: "もしくは",
    official: "kanji",
    before: NOT_HIRAGANA_BEFORE,
    items: ITEMS_SETSUZOKU,
    proviso: "解説・広報等では仮名で書くこともある",
  },
  // ── 動詞・副詞（考え方 解説 ウ・訓令 1(2)イ／キ）
  {
    id: "iru",
    kanji: "居",
    kana: "い",
    kanjiLabel: "居る",
    kanaLabel: "いる",
    official: "kana",
    before: "[てでにがも]",
    // いたい（痛い）・いたむ・いため・いれる・いよいよ を拾わないよう、後ろの字を決める
    after: "(?:る|た(?![だいくむめみま])|て|な|ま)",
    items: "考え方 解説 Ⅰ-1-(3)ウ「動詞のうち仮名で書くもの」（12頁）・訓令 1(2)キ",
  },
  {
    id: "naru",
    kanji: "成",
    kana: "な",
    kanjiLabel: "成る",
    kanaLabel: "なる",
    official: "kana",
    // 「となり（隣）」を拾わないよう、に の後ろだけ
    before: "[に]",
    after: "(?:る|っ|り|れ|ろ|ら)",
    items: "考え方 解説 Ⅰ-1-(3)ウ「動詞のうち仮名で書くもの」（12頁）・訓令 1(2)キ",
    proviso: "「歩が金に成る」「本表と付表から成る」などは漢字で書く",
  },
  {
    id: "yohodo",
    kanji: "余程",
    kana: "よほど",
    kanjiLabel: "余程",
    kanaLabel: "よほど",
    official: "kana",
    items: "考え方 解説 Ⅰ-1-(3)ウ「副詞のうち仮名で書くもの」（12頁）・訓令 1(2)イ ただし書",
  },
  {
    id: "oomune",
    kanji: "概ね",
    kana: "おおむね",
    kanjiLabel: "概ね",
    kanaLabel: "おおむね",
    official: "kana",
    items: "考え方 解説 Ⅰ-1-(3)ウ「副詞のうち仮名で書くもの」（12頁）",
  },
  // ── 法令に倣い仮名で書く（考え方 解説 エ・訓令 1(2)オ）
  {
    id: "tadashi",
    kanji: "但し",
    kana: "ただし",
    kanjiLabel: "但し",
    kanaLabel: "ただし",
    official: "kana",
    // ただしい（正しい）・ただしく は別の語
    kanaAfter: "(?![いくかさけき])",
    items: "考え方 解説 Ⅰ-1-(3)エ（12頁）・訓令 1(2)オ",
  },
];

/**
 * すでに表記ゆれの一覧（`KANA_KANJI_PAIRS`）にある語へ添える参考。
 * 鍵は「漢字|かな」（あちらの組の鍵と同じ並び）。
 */
export const KOYOBUN_REFERENCES_FOR_EXISTING_PAIRS: Readonly<
  Record<string, Pick<KoyobunPair, "official" | "items" | "proviso">>
> = {
  "出来る|できる": {
    official: "kana",
    items: "考え方 解説 Ⅰ-1-(3)ウ「動詞のうち仮名で書くもの」（12頁）・訓令 1(2)キ",
    proviso: "「出来が良い」などは漢字で書く",
  },
  "色々|いろいろ": {
    official: "kana",
    items: "考え方 解説 Ⅰ-1-(3)ウ「副詞のうち仮名で書くもの」（12頁）",
  },
  "沢山|たくさん": {
    official: "kana",
    items: "考え方 解説 Ⅰ-1-(3)ウ「副詞のうち仮名で書くもの」（12頁）",
  },
  "丁度|ちょうど": {
    official: "kana",
    items: "考え方 解説 Ⅰ-1-(3)ウ「副詞のうち仮名で書くもの」（12頁）",
  },
  "全て|すべて": {
    official: "kanji",
    items: "訓令 1(2)イ「副詞」",
  },
};

/** 公用文の書き方の参考（表記ゆれの組に添える） */
export interface KoyobunReference {
  /** 公用文での書き方（画面に出す形） */
  readonly officialLabel: string;
  /** 公用文での書き方の、置き換えに使う形（組の `forms` の表記と同じ） */
  readonly officialSurface: string;
  readonly items: string;
  readonly proviso?: string;
}

/** 参考の1文（指摘の理由に添える）。出典の文書名と URL まで書く */
export function describeKoyobunReference(reference: KoyobunReference): string {
  const sources = reference.items.includes("訓令") && reference.items.includes("考え方")
    ? [KOYOBUN_SOURCE_KANGAE, KOYOBUN_SOURCE_KUNREI]
    : reference.items.includes("訓令")
      ? [KOYOBUN_SOURCE_KUNREI]
      : [KOYOBUN_SOURCE_KANGAE];
  return (
    `参考：公用文では「${reference.officialLabel}」と書く` +
    (reference.proviso ? `（ただし、${reference.proviso}）` : "") +
    `。出典：${reference.items}。` +
    sources.map((source) => `${source.title}${source.url}`).join("、") +
    "。統合小説執筆環境がまとめたもので、国の見解ではありません。"
  );
}
