import { bigrams } from "./bm25";
import { normalizeGuideQuestion } from "./guideSelect";
import { guideMenuEntries, menuPathLine, menuPathsOf } from "./menuPath";
import { procedureActionLookup } from "./featureGuide";
import { PROCEDURES, renderProcedure } from "./procedures";
import { processCommandsUsableHere } from "./processAvailability";
import { isCommandAllowed, type WorkMode } from "./editorMode";

/**
 * 「AIに相談」（P-21）へ渡す、製品の使い方の材料の2つめと3つめ（設計書6.27.9）。
 *
 * - **よくある質問**：Discord のボットが答えに使う content/faq.md の写し（`data/helpFaq.ts`。
 *   本家はボットのリポジトリで、`scripts/syncHelpFaq.mjs` が写す）
 * - **新しくできること**：CHANGELOG の各版の「- 新しくできること」の項（`data/changelogFeatures.ts`。
 *   `scripts/syncChangelogFeatures.mjs` が写し、ずれると試験が落ちる）
 *
 * ## なぜ足すか（2026-12-08 の測り。docs/measurements/2026-12-08-chat-help-probe.md）
 *
 * 相談の材料はメニューの定義（目次・説明・手順書き）だけで、ボットが 10/10 で答えた
 * 使い方の問いに 0/10 だった。表示の意味・直した不具合・欄の使い方は、FAQ と CHANGELOG にしか
 * 書いていない。
 *
 * ## 選び方（AI は呼ばない）
 *
 * 1. **製品のことを訊いているか**（`isProductQuestion`）。創作の相談は、製品の語に近い字
 *    （語り手・位置関係・同期・――）を平気で含む。字面の近さだけで選ぶと、
 *    「主人公と親友がどちらも『僕』で、語り手を見失わないか」に FAQ の語り手の項が付き、
 *    創作の相談が使い方の答えにすり替わる。そこで先に、問いが道具（AI・画面・メニュー・
 *    GitHub・Mac など）に触れているかを見る
 * 2. **項と問いの近さ**（`scoreDocuments`）。文字2つ組みの一致を、語の珍しさ（IDF）で重みづけて
 *    足す。言い換えの問いでも当たるよう、見出しだけでなく答えの本文も照らす
 * 3. 点の高い順に、字数の予算に収まるところまで採る
 *
 * VS Code API に依存しない。
 */

export interface HelpFaqItem {
  /** よくある質問の見出し（問いの形） */
  title: string;
  /** 答え。注釈は落としてある。メニューの道は `{{道:…}}` の札のまま */
  body: string;
}

export interface ChangelogFeatureEntry {
  /** 版（「1.10.0」、まだ出していない版は「未定」） */
  version: string;
  items: readonly string[];
}

export interface HelpData {
  faq: readonly HelpFaqItem[];
  features: readonly ChangelogFeatureEntry[];
}

let loaded: Promise<HelpData> | undefined;

/**
 * 写しを読み込む。**相談を送るときだけ呼ぶ**——写しは約10万字あり、拡張機能の起動のときに
 * 読ませない（静的 import にすると、相談を一度も使わない日も起動のたびに読む）。
 * 束（esbuild）は動的 import の先も1つのファイルに入れるので、実行時にファイルは読まない（5.8）。
 */
export function loadHelpData(): Promise<HelpData> {
  loaded ??= Promise.all([import("./data/helpFaq.js"), import("./data/changelogFeatures.js")])
    .then(([faq, features]) => ({ faq: faq.HELP_FAQ, features: features.CHANGELOG_FEATURES }))
    .catch((error: unknown) => {
      // 失敗した約束を持ち続けない（次の相談で読み直す）。理由は呼ぶ側が記録する
      loaded = undefined;
      throw error;
    });
  return loaded;
}

/** よくある質問の予算（字）。B の言い換えの問いで、当たる項（長いもので約600字）が2つ入る幅 */
export const HELP_FAQ_BUDGET = 1500;

/** 新しくできることの予算（字）。項は1つ60〜200字なので、4〜6項 */
export const HELP_FEATURES_BUDGET = 800;

/**
 * よくある質問の当たりの下限（一致した組みの IDF の和）。
 *
 * 台（docs/measurements/2026-12-08-chat-help-probe-台.json）の言い換えの問い10問で、対応する項の点は
 * 12.5〜26.0 だった。10 にすると、それらは残り、当たりの薄い項（6〜9点）が予算を食わない。
 * **創作の相談を外すのは下限ではなく `isProductQuestion`**——創作の相談の問いは、製品の語に近い字を
 * 含むので 20〜30点が付く（台の C1・C2）。常設の見張りは `test/unit/core/helpMaterials.test.ts`。
 */
export const HELP_MIN_SCORE = 10;

/**
 * 新しくできることの当たりの下限。項は1つ60〜200字と短く、一致する組みが少ないので、
 * よくある質問より低い。10 にすると、台の言い換えの問いの半分で1項も当たらなかった。
 * ここはよくある質問に無い機能を拾う材料なので、薄めの当たりも採る（予算 800字で頭打ち）
 */
export const HELP_FEATURES_MIN_SCORE = 6;

/** 当たりに要る、一致した組みの数。1つの組みだけでは偶然と区別できない（`guideSelect.ts` と同じ考え） */
export const HELP_MIN_GRAMS = 2;

/**
 * 製品のことを訊いている印。**名前だけで道具と分かる語**と、**道具として使っている形**に分ける。
 *
 * 部分一致の語の一覧にすると、作品の中の物や題材に当たる（「書き出し」「スマホの画面」
 * 「AIが主人公」「登場人物一覧」「喫茶店のメニュー」。台の D）。そこで、作品にも出る語
 * （AI・画面・メニュー・ボタン・一覧・書き出す）は、操作の形でだけ拾う。
 *
 * **入れないもの**（創作の相談にそのまま出る）：「設定」（世界設定）・「同期」（時間が同期する）・
 * 「矛盾」・「語り手」・「一人称」・「縦書き」・「ルビ」・「取り込む」・「どうすれば」「方法」
 * （書き方の相談も同じ言い回しで訊く。`chatTopic.ts` の HOWTO_PHRASES は目次を落とさないための網で、
 * ここでは使えない）。「さくら」（人物名に多い）。
 */
const PRODUCT_NAME_CUES: readonly string[] = [
  // AI の相手
  "Ollama",
  "LM Studio",
  "Gemini",
  "ChatGPT",
  // 動く場所
  "VS Code",
  "VSCode",
  "vscode",
  "拡張機能",
  "GitHub",
  "Google ドライブ",
  "ブラウザ版",
  // 画面の部品のうち、作品には出ない名前
  "ステータスバー",
  "サイドバー",
  "入力欄",
  "原稿エディター",
  "コマンドパレット",
  "提案パネル",
  "URL",
  // 製品の機能の名前
  "設定資料",
  "抽出",
  "矛盾検知",
  "誤字脱字",
  "表記ゆれ",
  "異字同訓",
];

/**
 * 道具として使っている形。作品にも出る語（AI・画面・メニュー・ボタン・一覧・書き出す）は、ここでだけ拾う。
 *
 * - AI：「AIに〜（頼む・教える・渡す・任せる・してもらう）」「AIで」「AIが〜（取り違え・間違え・直し…）」
 *   「手元の／クラウドのAI」「AIの設定・モデル・答え」。「AIが主人公の小説」は拾わない
 * - 頼む形：動詞を道具の仕事（見る・見つける・直す・探す・調べる・確かめる）に絞る。「読者に分かって
 *   もらえますか」「教えてもらえますか」は作品の相談でも使う
 */
const PRODUCT_USE_PATTERNS: readonly RegExp[] = [
  /AI(に|へ)[^。？?]{0,24}?(もらえ|くれ|教え|渡|伝え|頼|任せ|させ|見せ|読ませ)/,
  /AIで(?!は(な|あり))/,
  /AIが[^。？?]{0,16}?(取り違え|間違え|読み違え|直し|直す|見つけ|返し|答え|勝手|書き換え|止ま|遅)/,
  /(手元|クラウド|別のパソコン)の\s?AI/,
  /AIの(設定|モデル|答え|返事|出力|接続|鍵|割当)/,
  /Mac(?![A-Za-z])/,
  /Windows(?![A-Za-z])/,
  /メニュー(から|の(どこ|中|項目)|に(無|な|出|あ)|で)/,
  /ボタン(を押|が(無|な|出)|で|から)|［[^］]{1,20}］(を押|ボタン)/,
  /画面(で|から|に(出|あ|無|な)|が(出|開|変)|を開|の(上|下|右|左|端))/,
  /一覧(から|で|に(出|あ|無|な)|が(出|開)|を開)/,
  /(PDF|EPUB|Word|txt|音声|ファイル|ネオページ)(に|へ|を|で)?書き出/i,
  /(見|見つけ|直し|探し|調べ|確かめ)て(もらえ|くれ)(ます|る|ない)/,
  /機能(は|って|が|も)(ある|あり|無|な[いく]|欲し|ほし)/,
  /(する|できる|くれる|という|って|みたいな|ような)機能/,
];

/** 問いが製品（道具）に触れているか。全角の英字（ＡＩ）も同じに見る */
export function isProductQuestion(sources: readonly string[]): boolean {
  return sources.some((raw) => {
    const source = raw.normalize("NFKC");
    return (
      PRODUCT_NAME_CUES.some((cue) => source.includes(cue)) ||
      PRODUCT_USE_PATTERNS.some((pattern) => pattern.test(source))
    );
  });
}

/**
 * 直前の作者の発言を足してよい問いか（追い質問の形）。
 *
 * 短くて、指し示す語（それ・そこ・その…）か場所・手順を訊く語だけの問いは、単独では何のことか
 * 決まらない。**それ以外は今回の問いだけで見る**——直前が使い方の問いだと、次の創作の相談にまで
 * よくある質問が付く。
 */
/**
 * 追い質問とみなす長さの上限（字）。「それはどこにありますか」（11字）は入り、
 * 「この場面はどこで切ればいいですか」（16字）のように話題を自分で言っている問いは入らない
 */
const FOLLOW_UP_MAX_CHARS = 15;

export function isFollowUpQuestion(question: string): boolean {
  const q = question.trim();
  if ([...q].length > FOLLOW_UP_MAX_CHARS) return false;
  return /^(それ|これ|そこ|あれ|その|この|じゃあ|では)|どこ|どうやって|どうやる|どうすれば|どうしたら|場所/.test(q);
}

/**
 * 問いの側だけの言い換え。作者の言い方と、項の書き方の橋渡し。
 *
 * - かぎ括弧で括った自称（「私」「僕」「俺」）は、一人称の話（項は「一人称」「語り手」と書く）
 * - 方角の字（東・西・南・北）は、位置関係の話（項は「位置関係」「方角」と書く）
 * - 画面の下の帯は、ステータスバー（作者は部品の名前を知らないことが多い）
 * - VS Code を開いた直後は、起動（項は「起動すると」と書く）
 *
 * 足すのは語だけで、問いの字は消さない。**どれも、それだけでは当たりにしない**——
 * 製品のことを訊いているか（`isProductQuestion`）を先に見るので、作品の相談で
 * 「僕」「北に」と書いても、ここで足した語が使い方の材料を呼ぶことはない。
 */
const QUESTION_HINTS: readonly (readonly [pattern: RegExp, hint: string])[] = [
  [/「(私|僕|俺|わたし|あたし|ぼく|おれ|わたくし)」/, "一人称"],
  [/[東西南北]に/, "位置関係・方角"],
  [/下の(帯|端|バー|ところ)/, "ステータスバー"],
  [/(VS ?Code|拡張機能)を?(開い|立ち上げ|起動し)た(直後|とき|あと|後)/i, "起動"],
];

function withHints(text: string): string {
  const hints = QUESTION_HINTS.filter(([pattern]) => pattern.test(text)).map(([, hint]) => hint);
  return hints.length > 0 ? `${text}\n${hints.join("\n")}` : text;
}

/** 組みとして採る字：漢字・カタカナ・英数字 */
const CONTENT_CHAR = /[\p{Script=Han}\p{Script=Katakana}ーA-Za-z0-9]/u;
const HIRAGANA = /\p{Script=Hiragana}/u;

/**
 * 照らす組み。漢字・カタカナ・英数字どうし（「同期」「ダッ」「Ma」）と、漢字に送り仮名が
 * 1字付いたもの（「読み」「違う」）を採る。ひらがなだけの組み・約物を含む組みは、
 * どの文にも出るので採らない（`guideSelect.ts` の `isEvidenceGram` の測りと同じ理由）。
 */
export function helpGrams(text: string): Set<string> {
  const grams = new Set<string>();
  const normalized = normalizeGuideQuestion(text).normalize("NFKC").toLowerCase();
  for (const gram of bigrams(normalized)) {
    const [a = "", b = ""] = [...gram];
    const contentA = CONTENT_CHAR.test(a);
    const contentB = CONTENT_CHAR.test(b);
    if (contentA && contentB) grams.add(gram);
    else if (/\p{Script=Han}/u.test(a) && HIRAGANA.test(b)) grams.add(gram);
  }
  return grams;
}

interface Scored<T> {
  doc: T;
  score: number;
  grams: number;
}

/**
 * 問いと各文書の近さ。一致した組みの IDF（語の珍しさ）を足す。
 * **同じ組みは1回だけ数える**——長い項ほど同じ語をくり返すので、回数で足すと長い項が勝つ。
 */
function scoreDocuments<T>(
  query: ReadonlySet<string>,
  docs: readonly T[],
  textOf: (doc: T) => string
): Scored<T>[] {
  const docGrams = docs.map((doc) => helpGrams(textOf(doc)));
  const df = new Map<string, number>();
  for (const grams of docGrams) {
    for (const gram of query) if (grams.has(gram)) df.set(gram, (df.get(gram) ?? 0) + 1);
  }
  const n = docs.length;
  return docs.map((doc, i) => {
    let score = 0;
    let hits = 0;
    for (const gram of query) {
      if (!docGrams[i].has(gram)) continue;
      const d = df.get(gram) ?? 1;
      score += Math.log((n + 1) / d);
      hits++;
    }
    return { doc, score, grams: hits };
  });
}

/** 点の高い順に、予算に収まるところまで採る（入らない項を飛ばして後ろの短い項を拾わない。`guideSelect.ts` の fit と同じ） */
function fitByScore<T>(
  scored: Scored<T>[],
  budget: number,
  lengthOf: (doc: T) => number,
  /** 見出しの字数。予算は見出しを含めた段の字数で見る */
  headingChars: number
): Scored<T>[] {
  const picked: Scored<T>[] = [];
  let total = headingChars;
  for (const entry of scored) {
    const next = total + lengthOf(entry.doc);
    if (next > budget) break;
    picked.push(entry);
    total = next;
  }
  return picked;
}

/**
 * よくある質問の項を、問いに近い順に点つきで返す（下限で切る前）。試験で当たりの余裕を見るための口
 */
export function rankHelpFaq(
  question: string,
  faq: readonly HelpFaqItem[]
): { title: string; score: number; grams: number }[] {
  const query = helpGrams(withHints(question));
  return scoreDocuments(query, faq, (item) => `${item.title}\n${stripTags(item.body)}`)
    .sort((a, b) => b.score - a.score)
    .map((entry) => ({ title: entry.doc.title, score: entry.score, grams: entry.grams }));
}

function passes(entry: Scored<unknown>, minScore: number): boolean {
  return entry.score >= minScore && entry.grams >= HELP_MIN_GRAMS;
}

export interface HelpMaterials {
  /** 本文側へ置く文（見出しつき）。当たりが無ければ空 */
  text: string;
  /** よくある質問の当たりの見出し（記録用） */
  faq: string[];
  /** 新しくできることの当たり（「1.10.0：頭の20字」。記録用） */
  features: string[];
  /** よくある質問の段の字数（見出しを含む） */
  faqChars: number;
  /** 新しくできることの段の字数（見出しを含む） */
  featureChars: number;
  /** 当たりがあったか。あれば話題を創作の相談に倒さない */
  hit: boolean;
}

/** 当たりの無い回（写しを読めなかった回も同じ） */
export const NO_HELP_MATERIALS: HelpMaterials = Object.freeze({
  text: "",
  faq: [],
  features: [],
  faqChars: 0,
  featureChars: 0,
  hit: false,
});
const NO_HELP = NO_HELP_MATERIALS;

/**
 * 本文側の見出し。**名前だけにする**——指示の言葉は答えに返ってくる（CLAUDE.md の失敗3）。
 * 使い分け（使い方の問いにだけ使う・資料の名前を出さない）は、システム側の使い方の節の2行が言う
 * （`prompts/workChat.ts` の HELP_MATERIALS_LINES。見出しの名前と字をそろえる）。
 */
export const HELP_FAQ_HEADING = "【使い方の補足】";
export const HELP_FEATURES_HEADING = "【最近足した機能】";

/**
 * 問いに合うよくある質問と新しくできることを選び、本文側へ置く文にする。
 *
 * 札（`{{道:…}}`・`{{手順:…}}`）は、いまのモードの道で埋める。**埋まらない札を含む項は
 * 渡さない**——札のまま渡すと AI が `{{道:…}}` を答えに写し、名前だけにすると道の無い案内になる。
 */
export function selectHelpMaterials(input: {
  question: string;
  recentAuthorTurns?: readonly string[];
  data: HelpData;
  mode: WorkMode;
  runtimeAllowsProcesses?: boolean;
  faqBudget?: number;
  featuresBudget?: number;
}): HelpMaterials {
  // 印も照らす語も今回の問いだけで見る。直前の発言を足すのは、今回の問いが追い質問の形のときだけ
  // （直前が使い方の問いでも、次の創作の相談によくある質問を付けない）
  const sources = isFollowUpQuestion(input.question)
    ? [input.question, ...(input.recentAuthorTurns ?? [])]
    : [input.question];
  if (!isProductQuestion(sources)) return NO_HELP;
  const query = new Set<string>();
  for (const source of sources) for (const gram of helpGrams(withHints(source))) query.add(gram);
  if (query.size === 0) return NO_HELP;

  const runtime = input.runtimeAllowsProcesses ?? processCommandsUsableHere();
  const faqBudget = input.faqBudget ?? HELP_FAQ_BUDGET;
  const faqScored = scoreDocuments(query, input.data.faq, (item) => `${item.title}\n${stripTags(item.body)}`)
    .filter((entry) => passes(entry, HELP_MIN_SCORE))
    .sort((a, b) => b.score - a.score);
  const faqResolved: Scored<HelpFaqItem>[] = [];
  for (const entry of faqScored) {
    const expanded = expandHelpTags(entry.doc.body, input.mode, runtime);
    if (expanded.unresolved.length > 0) continue;
    const doc = { title: entry.doc.title, body: expanded.text };
    // 1項だけで予算を超える項は、どう並べても入らない。ここで外さないと、先頭に来たときに
    // 後ろの項まで1つも採れなくなる（`fitByScore` は入らない項で止まる）
    if (HELP_FAQ_HEADING.length + renderFaqItem(doc).length + 2 > faqBudget) continue;
    faqResolved.push({ ...entry, doc });
  }
  // 項は空行1つで区切る（区切りの2字を項の字数に足す）
  const faqPicked = fitByScore(
    faqResolved,
    faqBudget,
    (item) => renderFaqItem(item).length + 2,
    HELP_FAQ_HEADING.length
  );

  const featureDocs = input.data.features.flatMap((entry) =>
    entry.items.map((item) => ({ version: entry.version, item }))
  );
  const featuresBudget = input.featuresBudget ?? HELP_FEATURES_BUDGET;
  const featureScored = scoreDocuments(query, featureDocs, (doc) => doc.item)
    .filter((entry) => passes(entry, HELP_FEATURES_MIN_SCORE))
    .sort((a, b) => b.score - a.score);
  const featurePicked = fitByScore(
    // よくある質問と同じく、1項だけで予算を超える項は前もって外す
    featureScored.filter(
      (entry) => HELP_FEATURES_HEADING.length + renderFeature(entry.doc).length + 1 <= featuresBudget
    ),
    featuresBudget,
    (doc) => renderFeature(doc).length + 1,
    HELP_FEATURES_HEADING.length
  );
  /*
    **当たったかは、下限を通ったかで決める**（予算に収まったかではない）。収まらずに
    何も渡せなかった回でも、問いは使い方の問いなので、話題を創作の相談に倒さない
    （倒すと目次まで落ちる）
  */
  //
  // 新しくできることの薄い当たり（下限 6〜10点）だけでは当たりにしない。項が短く、道具の語
  // （「AI」など）を含む創作の相談でも6点に届くことがあり、それだけで話題を変えると目次まで付く
  const hit =
    faqScored.length > 0 || featureScored.some((entry) => entry.score >= HELP_MIN_SCORE);
  if (!hit) return NO_HELP;

  const blocks: string[] = [];
  let faqChars = 0;
  let featureChars = 0;
  if (faqPicked.length > 0) {
    const block = [HELP_FAQ_HEADING, ...faqPicked.map((entry) => renderFaqItem(entry.doc))].join("\n\n");
    faqChars = block.length;
    blocks.push(block);
  }
  if (featurePicked.length > 0) {
    const block = [HELP_FEATURES_HEADING, ...featurePicked.map((entry) => renderFeature(entry.doc))].join("\n");
    featureChars = block.length;
    blocks.push(block);
  }
  if (blocks.length === 0) return { ...NO_HELP, hit: true };
  return {
    text: blocks.join("\n\n"),
    faq: faqPicked.map((entry) => entry.doc.title),
    features: featurePicked.map((entry) => `${entry.doc.version}：${[...entry.doc.item].slice(0, 20).join("")}`),
    faqChars,
    featureChars,
    hit: true,
  };
}

function renderFaqItem(item: HelpFaqItem): string {
  return `■ ${item.title}\n${item.body}`;
}

/**
 * 新しくできることの1項。版は項の頭に添える——版ごとの見出しにまとめると、見出しの字数が
 * 選んだ項しだいで変わり、予算どおりに収まらない
 */
function renderFeature(doc: { version: string; item: string }): string {
  return `- （${doc.version}）${doc.item}`;
}

/** 照らすときは札を名前だけにする（`{{道:異字同訓}}` → 異字同訓） */
function stripTags(text: string): string {
  return text.replace(/\{\{(道|手順):(?:編集者:)?([^}:]+)[^}]*\}\}/g, "$2");
}

/* ---------------- 札を埋める ---------------- */

/** 名前の揺れを吸収する（ボットの menuMap.ts の normalizeMenuLabel と同じ規則） */
function normalizeMenuLabel(label: string): string {
  return label
    .normalize("NFKC")
    .replace(/\(AIを使う\)/g, "")
    .replace(/[「」『』]/g, "")
    .replace(/\s+/g, "")
    .trim();
}

interface Place {
  line: string;
  entrance: boolean;
}

const placeCache = new Map<string, Map<string, Place>>();

/** そのモードの画面の、操作の名前 → 最初の一押しからの道（ボットの menu-paths.json と同じ作り方） */
function placesOf(mode: WorkMode, runtime: boolean): Map<string, Place> {
  const key = `${mode}|${runtime}`;
  const cached = placeCache.get(key);
  if (cached) return cached;
  const places = new Map<string, Place>();
  for (const { label, command } of guideMenuEntries(mode)) {
    // 編集者モードで押せない操作（詳細メニューに灰色で並ぶもの）は、編集者へ案内しない（ボットと同じ）
    if (!isCommandAllowed(command, mode)) continue;
    const first = menuPathsOf(command, mode, runtime)[0];
    if (!first) continue;
    const name = normalizeMenuLabel(label);
    if (!name) continue;
    const place = { line: menuPathLine(first), entrance: first.place === "entrance" };
    const had = places.get(name);
    // 同じ名前なら先のものを残す。入口しか無い操作にメニューの道が見つかったら、道のほうを使う
    if (!had || (had.entrance && !place.entrance)) places.set(name, place);
  }
  placeCache.set(key, places);
  return places;
}

function lookupPlace(places: Map<string, Place>, label: string): Place | undefined {
  const name = normalizeMenuLabel(label);
  if (!name) return undefined;
  const hit = places.get(name);
  if (hit) return hit;
  // 括弧の補足だけが違う（「Word 原稿変換」と「Word 原稿変換（docx をまとめて変換）」）
  const bare = (s: string): string => s.replace(/\(.*?\)$/u, "");
  for (const [k, p] of places) if (bare(k) === bare(name)) return p;
  return undefined;
}

/**
 * 札をいまのモードの道で埋める。**もう一方のモードの道へは引き直さない**——編集者の画面に無い
 * 作者メニューの道（またはその逆）を案内することになる。いまのモードで埋まらない札は
 * `unresolved` に返し、呼ぶ側はその項を渡さない。
 *
 * - `{{道:名前}}`：いまのモードの画面の道（もう一方のモードには引き直さない）
 * - `{{道:編集者:名前}}`：編集者モードの道。**項の書き手が「編集者モードの道」と名指した札**なので、
 *   作者モードの相談でも編集者モードの道で埋める（「編集者として参加するには」は作者モードで訊かれる）
 * - `{{手順:鍵:モード}}`：名指したモードの手順書き（製品の `renderProcedure` の字。題で手順の主が分かる）。
 *   モードを書いていない札は、いまのモード
 */
export function expandHelpTags(
  text: string,
  mode: WorkMode,
  runtimeAllowsProcesses: boolean = processCommandsUsableHere()
): { text: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const out = text.replace(/\{\{(道|手順):([^}]+)\}\}/g, (whole, kind: string, arg: string) => {
    if (kind === "道") {
      const editorOnly = arg.startsWith("編集者:");
      const name = editorOnly ? arg.slice("編集者:".length) : arg;
      const place = lookupPlace(
        placesOf(editorOnly ? "editor" : mode, runtimeAllowsProcesses),
        name
      );
      if (place) return place.line;
      unresolved.push(whole);
      return name;
    }
    const [key, procMode] = arg.split(":");
    const want = (procMode === "editor" || procMode === "author" ? procMode : mode) as WorkMode;
    const procedure = PROCEDURES.find(
      (p) => p.key === key && (!p.modes || p.modes.includes(want))
    );
    const rendered = procedure
      ? renderProcedure(procedure, (command) => procedureActionLookup(command, want))
      : "";
    if (!rendered) {
      unresolved.push(whole);
      return "";
    }
    return rendered;
  });
  return { text: out, unresolved };
}
