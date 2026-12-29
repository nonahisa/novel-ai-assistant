import type { RelationEdge } from "./relationGraph";
import { FAMILY_WORD } from "./characterDuplicateGroups";

/**
 * 相関図の線の種類と、線の上に出す1語（作者の答え 2026-12-29、D0171・D0174・D0175。設計書6.38.3）。
 *
 * 関係の欄は自由に書けるので、語の終わりで見分ける。見分けられない語は「そのほか」にする。
 * 画面では色、白黒の印刷では太さと破線になる。言葉そのものは変えずに見せるので、
 * 種類を取り違えても、読む内容は変わらない。
 */
export type RelationKind = "family" | "mentor" | "fellow" | "other";

/** 並べる順（同じ種類の人を隣り合わせにする）と、凡例の名前 */
export const RELATION_KINDS: ReadonlyArray<{ kind: RelationKind; label: string }> = [
  { kind: "family", label: "家族" },
  { kind: "mentor", label: "師弟" },
  { kind: "fellow", label: "仲間" },
  { kind: "other", label: "そのほか" },
];

/** 続柄の前に付いても、家族のままの語 */
const FAMILY_PREFIX = /^(元|亡き?|前の?|実の?|育ての|かつての|将来の|双子の|本当の)/u;
const FAMILY_EXTRA =
  /(両親|^親|の親|里親|親戚|親族|家族|伴侶|配偶者|婚約者|婚約者候補|許嫁|いとこ|従兄|従弟|従姉|従妹|はとこ|ハトコ|姪|甥|姉妹|兄弟|兄妹|姉弟|父娘|父子|母子|母娘|親子|義子|継子|養子|養女|子息|曾祖父|曾祖母|夫婦|夫人|生母|(義理|かつて|双子|父|母|兄|弟|姉|妹|妻|夫|子|娘|親族)の(父|母|兄|姉|弟|妹|妻|夫|祖父|祖母|息子|娘|孫))$/u;
const MENTOR =
  /(師|師匠|高弟|弟子|門下生?|同門|教え子|生徒|先生|教師|恩師|指導者|指導係|教育係|師弟|教官|教授|コーチ)$/u;
const FELLOW =
  /(仲間|友|友人|友達|親友|幼馴染み?|幼なじみ|同僚|同輩|先輩|後輩|上司|部下|上官|臣下|家臣|側近|主君|主人|主|主従|主従関係|従者|侍女|メイド|執事|使用人|護衛|雇用主|雇用者|同級生|クラスメイト|同窓生|同行者|協力者|相棒|パートナー|メンバー|運転手|秘書|親分|子分|隊員|隊長|団長|団員|騎士|共同開発者|訓練相手|稽古相手|相談相手|知人|知り合い|恋人)$/u;
/** 語の終わりが上の並びに当たっても、仲間や師弟とは言えない仕事の名 */
const NOT_TIE = /(医師|主治医|技師|牧師|詐欺師|術師|霊媒師)$/u;

export function relationKind(text: string): RelationKind {
  const word = headWord(text);
  const bare = word.replace(FAMILY_PREFIX, "");
  if (FAMILY_WORD.test(word) || FAMILY_WORD.test(bare) || FAMILY_EXTRA.test(word)) return "family";
  if (NOT_TIE.test(word)) return "other";
  if (MENTOR.test(word)) return "mentor";
  if (FELLOW.test(word)) return "fellow";
  return "other";
}

/** 線の上の1語の長さの上限（字）。これを超えたら切って「…」を付ける */
export const LINE_WORD_MAX_CHARS = 8;

/** 言い添え（括弧の中・読点や中黒の後ろ）を外した、いちばん前の語。外すと何も残らなければ括弧の中を使う */
export function headWord(text: string): string {
  const trimmed = text.trim();
  const outside = trimmed.replace(/[（(][^（）()]*[）)]/gu, "").trim();
  const base = outside || trimmed.replace(/[（）()]/gu, "").trim();
  return base.split(/[。、，・／/]/u).find((part) => part.trim() !== "")?.trim() ?? trimmed;
}

/** 線の上に出す形。全文は、押したときの詳細で読む */
export function shortWord(text: string): string {
  const chars = [...headWord(text)];
  return chars.length <= LINE_WORD_MAX_CHARS ? chars.join("") : `${chars.slice(0, LINE_WORD_MAX_CHARS - 1).join("")}…`;
}

export interface DatedRelation {
  text: string;
  firstChapter: number | null;
}

/**
 * 家族の中の立場。**親と子の取り違え**（母なのに「息子」と読んだ1件）を、数の多いほうで抑えるために使う。
 * 義母・生母・母は、言葉が違っても同じ「親」として数える
 */
const FAMILY_ROLES: ReadonlyArray<{ role: string; pattern: RegExp }> = [
  { role: "spouse", pattern: /(妻|夫|夫婦|夫人|配偶者|伴侶|婚約者|婚約者候補|許嫁)$/u },
  { role: "sibling", pattern: /(兄|弟|姉|妹|兄弟|姉妹|兄妹|姉弟)$/u },
  { role: "grandparent", pattern: /(祖父|祖母)$/u },
  { role: "parent", pattern: /(父|母|両親|親|父親|母親)$/u },
  { role: "child", pattern: /(息子|娘|子|子息|養女)$/u },
];

function standing(word: string, kind: RelationKind): string {
  if (kind !== "family") return word;
  return FAMILY_ROLES.find(({ pattern }) => pattern.test(word))?.role ?? word;
}

/** 相手との間柄を言い切らない、広い言葉。はっきりした間柄があれば、そちらを先に選ぶ */
const VAGUE_FAMILY = /^(親族|家族|親戚)$/u;

/** 2人をまとめて指す語と、性別を言わない語。終わりの字だけで性別を決めない */
const NO_GENDER = /(兄弟|姉妹|兄妹|姉弟|父母|夫妻|母子|父子|父娘|母娘|[師徒門子]弟)$/u;
const MALE_WORD = /(父|父親|祖父|兄|弟|夫|息子|甥)$/u;
const FEMALE_WORD = /(母|母親|祖母|姉|妹|妻|嫁|娘|姪)$/u;

/**
 * 相手の性別と合わない続柄か（女性の相手に「兄」）。**向きを逆に読んだ関係**を、選ぶときだけ外す。
 * 数の多さでは防げない（実データで、妹への関係に「兄」が2件入り「妹」と同数になった。2026-12-30）
 */
export function contradictsGender(word: string, gender: string | null): boolean {
  if (NO_GENDER.test(word)) return false;
  if (gender === "女性") return MALE_WORD.test(word);
  return gender === "男性" && FEMALE_WORD.test(word);
}

/** 選ぶ順（小さいほど先） */
function rankOf(word: string, kind: RelationKind): number {
  if (kind === "family") return VAGUE_FAMILY.test(word) ? 3 : 0;
  // 「教師」でもあり「恋人」でもある相手は、恋人を先に。終わった恋は仲間と同じ所に置く
  if (word === "恋人") return 1;
  if (kind === "mentor") return 2;
  return kind === "fellow" ? 4 : 5;
}

/**
 * いまの関係を1つ選ぶ。家族 → 恋人 → 師弟 → 仲間 → そのほかの順。同じ所の中では、
 * 立場の数が多いもの → 同じ言葉の数が多いもの → 始まった話が新しいもの → 短いもの → 先に書かれたもの。
 * `gender`（相手の性別。「男性」「女性」のとき）と合わない続柄は、ほかに何も無いときだけ使う
 */
export function pickRelation<T extends DatedRelation>(
  relations: readonly T[],
  gender: string | null = null
): T | null {
  if (relations.length <= 1) return relations[0] ?? null;
  const fitting = relations.filter((relation) => !contradictsGender(headWord(relation.text), gender));
  const entries = (fitting.length > 0 ? fitting : relations).map((relation, index) => {
    const kind = relationKind(relation.text);
    const word = headWord(relation.text);
    return { relation, index, rank: rankOf(word, kind), word, standing: standing(word, kind) };
  });
  const count = (match: (entry: (typeof entries)[number]) => boolean): number => entries.filter(match).length;
  const scored = entries.map((entry) => ({
    ...entry,
    standingVotes: count((other) => other.rank === entry.rank && other.standing === entry.standing),
    wordVotes: count((other) => other.word === entry.word),
  }));
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.standingVotes - a.standingVotes ||
      b.wordVotes - a.wordVotes ||
      (b.relation.firstChapter ?? -1) - (a.relation.firstChapter ?? -1) ||
      [...a.relation.text].length - [...b.relation.text].length ||
      a.index - b.index
  );
  return scored[0].relation;
}

export interface LineWord {
  text: string;
  kind: RelationKind;
}

/**
 * 中心の人の線の上に出す1語を選ぶ。
 *
 * - 中心の人から見た関係 → 相手から見た関係（頭に「←」）→ 中心の人からの呼び方 → 相手からの呼び方の順
 * - 同じ向きに関係がいくつもあれば、`pickRelation` で1つ選ぶ
 * - 呼び方しか無い線は「そのほか」にする
 */
export function lineWord(
  edge: RelationEdge,
  centerId: string,
  genderOf: (id: string) => string | null = () => null
): LineWord | null {
  const otherId = edge.a === centerId ? edge.b : edge.a;
  const directions = [
    { from: centerId, mark: "" },
    { from: otherId, mark: "←" },
  ];
  for (const { from, mark } of directions) {
    const found = pickRelation(
      edge.labels.filter((label) => label.kind === "relation" && label.from === from),
      genderOf(from === edge.a ? edge.b : edge.a)
    );
    if (found) return { text: mark + shortWord(found.text), kind: relationKind(found.text) };
  }
  for (const { from, mark } of directions) {
    const label = edge.labels.find((entry) => entry.kind === "address" && entry.from === from);
    if (label) return { text: `${mark}『${shortWord(label.text)}』`, kind: "other" };
  }
  return null;
}
