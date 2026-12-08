import { bigrams } from "./bm25";
import { normalizeGuideQuestion } from "./guideSelect";
import { guideMenuEntries, menuPathLine, menuPathsOf } from "./menuPath";
import { procedureActionLookup } from "./featureGuide";
import { PROCEDURES, renderProcedure } from "./procedures";
import { processCommandsUsableHere } from "./processAvailability";
import type { WorkMode } from "./editorMode";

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
  loaded ??= Promise.all([import("./data/helpFaq.js"), import("./data/changelogFeatures.js")]).then(
    ([faq, features]) => ({ faq: faq.HELP_FAQ, features: features.CHANGELOG_FEATURES })
  );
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
 * 製品のことを訊いている印（道具の名前・画面の部品）。
 *
 * **入れないもの**（創作の相談にそのまま出る）：「設定」（世界設定）・「同期」（時間が同期する）・
 * 「矛盾」・「語り手」・「一人称」・「どうすれば」「方法」（書き方の相談も同じ言い回しで訊く。
 * `chatTopic.ts` の HOWTO_PHRASES は目次を落とさないための網で、ここでは使えない）。
 */
const PRODUCT_CUES: readonly string[] = [
  // AI と、その相手
  "AI",
  "Ollama",
  "LM Studio",
  "Gemini",
  "ChatGPT",
  "Claude",
  // 「さくら」は入れない（人物名に多い。さくらのAI は「AI」で拾える）
  // 動く場所
  "VS Code",
  "VSCode",
  "vscode",
  "拡張機能",
  "GitHub",
  "Mac",
  "Windows",
  "ブラウザ版",
  "Google ドライブ",
  // 画面の部品
  "メニュー",
  "ボタン",
  "画面",
  "パネル",
  "ステータスバー",
  "入力欄",
  "一覧",
  "原稿エディター",
  "サイドバー",
  "コマンド",
  "URL",
  // 製品の機能の名前（2文字組みでは作品の相談にも当たるので、名前の形で持つ）
  "設定資料",
  "抽出",
  "矛盾検知",
  "誤字脱字",
  "表記ゆれ",
  "異字同訓",
  "縦書き",
  "ルビ",
  "傍点",
  "書き出",
  "取り込",
  "取り寄せ",
];

/**
 * 道具に頼む形（「見てもらえますか」「直してくれる」）。創作の相談は「どう書けばいいか」と
 * 自分のことを訊き、道具に「〜してもらえるか」とは訊かない。
 * **動詞を道具の仕事に絞る**——「読者に分かってもらえますか」「納得してもらえるでしょうか」は
 * 作品の相談の言い回しなので拾わない。
 * 「機能」を道具の意味で使う形は `chatTopic.ts` の FEATURE_ASKING_PATTERNS と同じ考え。
 */
const PRODUCT_REQUEST_PATTERNS: readonly RegExp[] = [
  // 「教えてもらえますか」「チェックしてもらえますか」は書き方の相談でも使うので入れない。
  // 「見てもらえますか」は作品を見せる頼みにも使うが、それだけでは当たらない（項との近さの下限が要る）
  /(見|見つけ|直し|探し|調べ|確かめ)て(もらえ|くれ)(ます|る|ない)/,
  /機能(は|って|が|も)(ある|あり|無|な[いく]|欲し|ほし)/,
  /(する|できる|くれる|という|って|みたいな|ような)機能/,
];

/** 問いが製品（道具）に触れているか */
export function isProductQuestion(sources: readonly string[]): boolean {
  return sources.some(
    (source) =>
      PRODUCT_CUES.some((cue) => source.includes(cue)) ||
      PRODUCT_REQUEST_PATTERNS.some((pattern) => pattern.test(source))
  );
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
 * 本文側の見出し。**答えに写されても困らない字にする**——指示の言葉は答えに返ってくる
 * （CLAUDE.md の失敗3）。「よくある質問によると」と前置きさせないことは、システム側の節で言う。
 */
export const HELP_FAQ_HEADING =
  "【製品の使い方のよくある質問（この拡張機能の使い方を訊かれたときだけ使う。作品の相談には使わない）】";
export const HELP_FEATURES_HEADING =
  "【版ごとに新しくできたこと（この拡張機能の使い方を訊かれたときだけ使う。作品の相談には使わない）】";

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
  const sources = [input.question, ...(input.recentAuthorTurns ?? [])];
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
  const featureScored = scoreDocuments(query, featureDocs, (doc) => doc.item)
    .filter((entry) => passes(entry, HELP_FEATURES_MIN_SCORE))
    .sort((a, b) => b.score - a.score);
  const featurePicked = fitByScore(
    featureScored,
    input.featuresBudget ?? HELP_FEATURES_BUDGET,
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
 * 札をいまのモードの道で埋める。
 *
 * - `{{道:名前}}`：いまのモードの画面の道。そのモードに無ければもう一方のモードの道
 *   （ボットと同じ引き方。作者モードで「編集者：」を付け忘れた項も引ける）
 * - `{{道:編集者:名前}}`：編集者モードの道
 * - `{{手順:鍵:モード}}`：そのモードの手順書き（製品の `renderProcedure` の字）
 */
export function expandHelpTags(
  text: string,
  mode: WorkMode,
  runtimeAllowsProcesses: boolean = processCommandsUsableHere()
): { text: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const other: WorkMode = mode === "editor" ? "author" : "editor";
  const out = text.replace(/\{\{(道|手順):([^}]+)\}\}/g, (whole, kind: string, arg: string) => {
    if (kind === "道") {
      const editorOnly = arg.startsWith("編集者:");
      const name = editorOnly ? arg.slice("編集者:".length) : arg;
      const order: WorkMode[] = editorOnly ? ["editor", "author"] : [mode, other];
      const first = lookupPlace(placesOf(order[0], runtimeAllowsProcesses), name);
      const second = lookupPlace(placesOf(order[1], runtimeAllowsProcesses), name);
      // 先のモードで入口（メニューの外）しか無く、もう一方のモードにメニューの道があれば、道のほうを使う
      // （編集者メニューにしか無い操作を、作者モードの項が名指したとき）
      const place = first && !(first.entrance && second && !second.entrance) ? first : (second ?? first);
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
