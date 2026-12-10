import type { PracticeKind } from "./practiceFile";

/**
 * 修行のお題（設計書6.110.2）。同梱の題材と縛りを組み合わせて1枚にする。AIは使わない。
 *
 * **題材はこの拡張機能のために書いたもの**で、他人の作品・公募・サイトから写していない。
 * 足すときも同じ（人を傷つける題材・実在の人物や事件も入れない）。
 */

/** 題材（一語〜一句）。**書き方を決めつけない**——明るくも暗くも、どのジャンルにも振れる語にする */
export const PRACTICE_THEMES: readonly string[] = [
  "落とし物",
  "最後の授業",
  "雨宿り",
  "合鍵",
  "空席",
  "遅れてきた手紙",
  "終電のあと",
  "半分こ",
  "知らない番号からの電話",
  "引っ越しの朝",
  "古い地図",
  "約束の時間",
  "屋上",
  "迷子の犬",
  "止まった時計",
  "右だけの手袋",
  "祭りの前の日",
  "借りたままの本",
  "海の見えない海辺",
  "三日目のカレー",
  "渡せなかったお土産",
  "となりの部屋の音",
  "橋の真ん中",
  "初雪",
  "名前を忘れた花",
  "写真の端に写った人",
  "だれも降りない駅",
  "嘘がひとつ",
  "帰り道の寄り道",
  "灯台",
  "閉店の知らせ",
  "はじめてのおつかい",
  "片方だけの靴",
  "窓の明かり",
  "折れた傘",
  "転校生",
  "鍵のかかった引き出し",
  "朝いちばんのパン屋",
  "使われていない井戸",
  "二通の招待状",
  "負けた試合の帰り",
  "星の名前",
  "預かりもの",
  "長い階段",
  "真夜中の台所",
  "しゃべらない店主",
  "壊れたラジオ",
  "春の嵐",
  "三つの願いの三つめ",
  "見張り番",
  "最後の一枚",
  "隠し味",
  "渡り鳥",
  "旅の荷物",
  "待ち合わせの相手",
  "湯気",
  "留守番",
  "古い楽譜",
  "地図にない道",
  "弟子入り",
  "影の長さ",
  "返事のない挨拶",
  "廃線の線路",
  "読めない文字",
  "ひとつ多い椅子",
  "砂時計",
  "満月の市場",
  "忘れ物を届ける人",
  "風邪をひいた魔法使い",
  "動かないエレベーター",
  "四つ葉",
  "名札",
];

/** 縛りの仲間。**同じ仲間からは1つしか出さない**（「600字以内」と「800字以内」が並ばない） */
export type PracticeConstraintGroup =
  | "person"
  | "beginning"
  | "ending"
  | "banned"
  | "limit"
  | "dialogue"
  | "scene"
  | "cast";

export interface PracticeConstraint {
  readonly id: string;
  readonly group: PracticeConstraintGroup;
  /** 作者に見せる文 */
  readonly text: string;
  /** 出してよい型 */
  readonly kinds: readonly PracticeKind[];
  /** 一緒に出さない縛り（`id`）。片方に書けば足りる */
  readonly conflicts?: readonly string[];
  /** 使ってはいけない語。**題材に入っている語は、その題材とは組まない** */
  readonly bannedWords?: readonly string[];
}

const BOTH: readonly PracticeKind[] = ["opening", "short"];
const OPENING: readonly PracticeKind[] = ["opening"];
const SHORT: readonly PracticeKind[] = ["short"];

export const PRACTICE_CONSTRAINTS: readonly PracticeConstraint[] = [
  // 人称
  { id: "first-person", group: "person", text: "一人称で書く", kinds: BOTH },
  { id: "third-person", group: "person", text: "三人称で書く", kinds: BOTH },
  { id: "second-person", group: "person", text: "「あなた」に語りかけて書く", kinds: BOTH },
  {
    id: "no-names",
    group: "person",
    text: "登場人物の名前を出さない",
    kinds: BOTH,
    conflicts: ["begin-name"],
  },
  // 書き出しの形。書き出しの型の練習なので、短編には「台詞から」「音から」だけを出す
  { id: "begin-line", group: "beginning", text: "台詞から始める", kinds: BOTH },
  { id: "begin-scenery", group: "beginning", text: "情景から始める", kinds: OPENING },
  { id: "begin-conclusion", group: "beginning", text: "結論から始める", kinds: OPENING },
  { id: "begin-action", group: "beginning", text: "動いている途中から始める", kinds: OPENING },
  { id: "begin-name", group: "beginning", text: "主人公の名前から始める", kinds: OPENING },
  { id: "begin-sound", group: "beginning", text: "音から始める", kinds: BOTH },
  { id: "begin-short", group: "beginning", text: "最初の一文を十字以内にする", kinds: OPENING },
  // 終わりの形。書き出しには終わりが無いので、短編だけ
  { id: "end-line", group: "ending", text: "台詞で終わる", kinds: SHORT },
  { id: "end-same", group: "ending", text: "最初の一文と同じ一文で終わる", kinds: SHORT },
  { id: "end-turn", group: "ending", text: "最後の一行で見え方を変える", kinds: SHORT },
  // 使ってはいけない語
  { id: "ban-sky", group: "banned", text: "「空」という字を使わない", kinds: BOTH, bannedWords: ["空"] },
  { id: "ban-eye", group: "banned", text: "「目」という字を使わない", kinds: BOTH, bannedWords: ["目"] },
  { id: "ban-think", group: "banned", text: "「思う」「思った」を使わない", kinds: BOTH, bannedWords: ["思"] },
  { id: "ban-suddenly", group: "banned", text: "「突然」「急に」を使わない", kinds: BOTH, bannedWords: ["突然", "急に"] },
  { id: "ban-like", group: "banned", text: "「ような」「ように」を使わない", kinds: BOTH, bannedWords: ["ような", "ように"] },
  { id: "ban-rain", group: "banned", text: "「雨」という字を使わない", kinds: BOTH, bannedWords: ["雨"] },
  { id: "ban-theme", group: "banned", text: "お題の言葉をそのまま使わない", kinds: BOTH },
  // 字数の上限
  { id: "limit-400", group: "limit", text: "400字以内", kinds: OPENING },
  { id: "limit-600", group: "limit", text: "600字以内", kinds: OPENING },
  { id: "limit-800", group: "limit", text: "800字以内", kinds: OPENING },
  { id: "limit-1500", group: "limit", text: "1,500字以内", kinds: SHORT },
  { id: "limit-2000", group: "limit", text: "2,000字以内", kinds: SHORT },
  { id: "limit-4000", group: "limit", text: "4,000字以内", kinds: SHORT },
  // 会話
  {
    id: "no-dialogue",
    group: "dialogue",
    text: "台詞を使わない",
    kinds: BOTH,
    conflicts: ["begin-line", "end-line"],
  },
  {
    id: "only-dialogue",
    group: "dialogue",
    text: "台詞だけで書く",
    kinds: BOTH,
    conflicts: [
      "first-person",
      "third-person",
      "second-person",
      "begin-line",
      "end-line",
      "begin-scenery",
      "begin-conclusion",
      "begin-action",
      "begin-name",
      "begin-sound",
      "begin-short",
      "cast-one",
      "cast-none",
      "letter",
    ],
  },
  // 場面
  { id: "one-place", group: "scene", text: "場所を一つも移らない", kinds: BOTH, conflicts: ["begin-action"] },
  { id: "one-hour", group: "scene", text: "物語の中の一時間だけを書く", kinds: SHORT },
  {
    id: "letter",
    group: "scene",
    text: "手紙の形で書く",
    kinds: SHORT,
    conflicts: ["third-person", "begin-line", "begin-sound", "end-line", "no-dialogue", "cast-none"],
  },
  // 人の数
  { id: "cast-one", group: "cast", text: "登場人物は一人だけ", kinds: BOTH, conflicts: ["begin-line", "end-line", "letter"] },
  { id: "cast-two", group: "cast", text: "登場人物は二人だけ", kinds: BOTH },
  {
    id: "cast-none",
    group: "cast",
    text: "人を出さない",
    kinds: OPENING,
    conflicts: ["first-person", "third-person", "second-person", "no-names", "begin-line", "begin-name"],
  },
];

/** 1枚のお題 */
export interface PracticePrompt {
  readonly theme: string;
  readonly constraints: readonly PracticeConstraint[];
}

/** 乱数（0以上1未満）。試験では決まった並びを渡す */
export type PracticeRandom = () => number;

/**
 * 直近に出した題材を、この数だけ避ける。題材が違えば組み合わせも違うので、
 * 「同じ組み合わせを続けて出さない」はこれで足りる
 */
export const PRACTICE_RECENT_THEMES = 20;

/** その縛りを、いまの題材・もう決まった縛りと一緒に出してよいか */
export function canCombineConstraint(
  candidate: PracticeConstraint,
  kind: PracticeKind,
  theme: string,
  chosen: readonly PracticeConstraint[]
): boolean {
  if (!candidate.kinds.includes(kind)) return false;
  if (candidate.bannedWords?.some((word) => theme.includes(word))) return false;
  return chosen.every(
    (other) =>
      other.group !== candidate.group &&
      !other.conflicts?.includes(candidate.id) &&
      !candidate.conflicts?.includes(other.id)
  );
}

/**
 * お題を1枚引く。縛りは1〜3個。
 *
 * @param recentThemes 直近に出した題材（**新しいものが後ろ**。引き直して見送ったものも入れる）
 */
export function drawPracticePrompt(
  kind: PracticeKind,
  recentThemes: readonly string[],
  random: PracticeRandom
): PracticePrompt {
  const avoid = new Set(recentThemes.slice(-PRACTICE_RECENT_THEMES));
  const theme = pickOne(
    PRACTICE_THEMES.filter((candidate) => !avoid.has(candidate)),
    random
  );
  const wanted = 1 + Math.floor(random() * 3);
  const constraints: PracticeConstraint[] = [];
  while (constraints.length < wanted) {
    const candidates = PRACTICE_CONSTRAINTS.filter((candidate) =>
      canCombineConstraint(candidate, kind, theme, constraints)
    );
    if (candidates.length === 0) break;
    // 先に仲間を引く（数の多い仲間ばかりが出ないようにする）
    const group = pickOne([...new Set(candidates.map((candidate) => candidate.group))], random);
    constraints.push(
      pickOne(
        candidates.filter((candidate) => candidate.group === group),
        random
      )
    );
  }
  return { theme, constraints };
}

function pickOne<T>(items: readonly T[], random: PracticeRandom): T {
  const index = Math.min(items.length - 1, Math.floor(random() * items.length));
  return items[index];
}
