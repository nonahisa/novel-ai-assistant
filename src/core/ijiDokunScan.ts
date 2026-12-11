import {
  IJI_DOKUN_GROUPS,
  type IjiDokunGroup,
} from "./ijiDokunTable";
import {
  INTERNAL_EMPHASIS_SOURCE,
  INTERNAL_RUBY_SOURCE,
  SITE_EMPHASIS_SOURCE,
  SITE_RUBY_BARE_SOURCE,
  SITE_RUBY_BAR_SOURCE,
} from "./ruby";
import { episodeBodySources } from "./episodeChunks";
import { blankMemoLines } from "./sceneMemo";
import type { MemoMarkers } from "./memoMarkers";
import { isFixedIjiDokun, type IjiDokunChoice } from "../models/ijiDokunChoice";
import { detectionLineOf } from "../models/targetOffset";

/**
 * 異字同訓の1段目（機械。設計書6.9.4）。本文から、表の字が送り仮名つきで
 * 出てくる所を拾う。**AI は呼ばない**——ここで拾った文だけを2段目へ送る。
 *
 * ## 拾わないもの
 *
 * - **熟語**（時計・計画）：送り仮名が無いので拾わない（表の `after`）
 * - **前の漢字と結んだ語**（見計らう・心変わり）：字の前が漢字なら拾わない
 * - **ルビ・傍点の記法に重なる語**：誤字脱字の検算（`notation_mark`）と同じく、
 *   記法に触れる指摘は当てると記法が壊れるので出さない
 *
 * シーンメモの行は呼ぶ側が先に空にする（推敲と同じ。`blankMemoLines`）。
 *
 * VS Code API に依存しない純粋関数。
 */

export interface IjiDokunCandidate {
  /** 1始まりの行 */
  line: number;
  /** 行の中の字の位置（0始まり） */
  column: number;
  groupId: string;
  /** いまの字 */
  kanji: string;
  /** 字と送り仮名（画面と置き換えに使う。例：「計る」「計った」） */
  target: string;
  /** 字を含む1文（AI へ渡す。行の中で句点・感嘆符・疑問符で切る） */
  sentence: string;
  /**
   * 文の中の字の位置（0始まり）。**同じ語が1文に2度あるとき**（「聞いて、聞いて」）に、
   * AI へ渡す印と控えの鍵をどちらの語かで分けるために要る
   */
  sentenceOffset: number;
  /**
   * 行の中の錨（`target` で終わる短い文脈）。提案パネルの［適用］は、行の中で
   * 最初に当たる錨の、その中で最初に当たる `target` を置き換える
   * （`core/findingApply.ts`）。**どちらも1つ目がこの位置になる長さ**にしてある
   */
  original: string;
  /** 検知したときの行（同じ語が行に2つ以上あるときだけ。`models/targetOffset.ts`） */
  lineAtDetection?: string;
}

const NOTATION_SOURCES = [
  SITE_RUBY_BAR_SOURCE,
  SITE_RUBY_BARE_SOURCE,
  SITE_EMPHASIS_SOURCE,
  INTERNAL_RUBY_SOURCE,
  INTERNAL_EMPHASIS_SOURCE,
];

/** 文の切れ目。台詞の閉じ括弧では切らない（「…」と言った。を1文に保つ） */
const SENTENCE_END = /[。！？!?]/u;

/** 錨に添える前の文脈の字数（「体重を計る」のように、何をはかるかが見える長さ） */
const ANCHOR_CONTEXT = 6;

/** AI へ渡す文の長さの上限。長い文は字の前後で切る */
const SENTENCE_MAX = 120;

/** 送り仮名の続きを止める仮名（助詞・助動詞の頭。「計るのが」を「計る」で止める） */
const PARTICLE_STOP = /[のをがにでとはもへやよねなおか]/u;

/** 送り仮名として目に見せる長さ（表の `after` に当たった分は必ず含める） */
const OKURIGANA_EXTRA = 1;

/** 組ごとの拾い方。表から一度だけ作る */
interface GroupMatcher {
  group: IjiDokunGroup;
  pattern: RegExp;
  afterPattern: RegExp;
  quietCue?: { kanji: string; cue: RegExp };
}

function escapeForClass(text: string): string {
  return text.replace(/[\\\]^-]/g, (char) => `\\${char}`);
}

function matcherOf(group: IjiDokunGroup): GroupMatcher {
  const kanjiClass = `[${escapeForClass(group.members.map((m) => m.kanji).join(""))}]`;
  // 前の字：指定があればそれ、無ければ「漢字でない」（々・〆・ヶも漢字の続きとみなす）
  const before = group.before
    ? `(?<=${group.before})`
    : "(?<![\\p{Script=Han}々〆ヶ])";
  return {
    group,
    pattern: new RegExp(`${before}${kanjiClass}(?=${group.after})`, "gu"),
    afterPattern: new RegExp(`^(?:${group.after})`, "u"),
    quietCue: group.quiet
      ? { kanji: group.quiet.kanji, cue: new RegExp(group.quiet.cue, "u") }
      : undefined,
  };
}

let matchers: GroupMatcher[] | undefined;
let matchersOf: readonly IjiDokunGroup[] | undefined;

function matchersFor(groups: readonly IjiDokunGroup[]): GroupMatcher[] {
  if (!matchers || matchersOf !== groups) {
    matchers = groups.map(matcherOf);
    matchersOf = groups;
  }
  return matchers;
}

/** 行の中の記法の範囲（開始, 終わりの次） */
function notationSpans(line: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const source of NOTATION_SOURCES) {
    for (const match of line.matchAll(new RegExp(source, "g"))) {
      const start = match.index ?? 0;
      spans.push([start, start + match[0].length]);
    }
  }
  return spans;
}

function isHiragana(char: string): boolean {
  return /^[ぁ-ゟ]$/u.test(char);
}

/**
 * 字に続く送り仮名を取る。表の `after` に当たった分は必ず含め、その先は
 * 1字まで（助詞の頭で止める）。**置き換えるのは字だけ**なので、どこで
 * 止めても本文の直しの中身は変わらない。画面で語が読み取れる長さにするだけ
 */
function okuriganaOf(rest: string, afterPattern: RegExp): string {
  const required = afterPattern.exec(rest)?.[0] ?? "";
  let taken = required;
  for (let i = required.length; i < required.length + OKURIGANA_EXTRA; i++) {
    const char = rest[i];
    if (!char || !isHiragana(char) || PARTICLE_STOP.test(char)) break;
    taken += char;
  }
  return taken;
}

/** 行の中の、`at` を含む1文の範囲 */
function sentenceRange(line: string, at: number): [number, number] {
  let start = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (SENTENCE_END.test(line[i])) {
      start = i + 1;
      break;
    }
  }
  let end = line.length;
  for (let i = at; i < line.length; i++) {
    if (SENTENCE_END.test(line[i])) {
      end = i + 1;
      break;
    }
  }
  return [start, end];
}

/** 字を含む1文と、その文の中の字の位置 */
function sentenceOf(
  line: string,
  at: number,
  targetLength: number
): { sentence: string; offset: number } {
  const [start, end] = sentenceRange(line, at);
  const from = Math.max(start, at - SENTENCE_MAX / 2);
  const to = Math.min(end, Math.max(at + targetLength, from + SENTENCE_MAX));
  const raw = line.slice(from, to);
  const lead = raw.length - raw.trimStart().length;
  return { sentence: raw.trim(), offset: at - from - lead };
}

/**
 * 錨を決める。行の中で最初に当たるのがこの位置で、錨の中で最初に当たる
 * `target` もこの位置になる長さを返す。前の文脈は `ANCHOR_CONTEXT` 字から縮め
 * （前に同じ語があると錨の中の1つ目がずれる）、それでも決まらなければ行頭へ
 * 伸ばす。決まらなければ undefined（当てる先が定まらないので拾わない）
 */
function anchorOf(line: string, at: number, target: string): string | undefined {
  const end = at + target.length;
  const first = Math.min(ANCHOR_CONTEXT, at);
  const contexts: number[] = [];
  for (let context = first; context >= 0; context--) contexts.push(context);
  for (let context = first + 1; context <= at; context++) contexts.push(context);
  for (const context of contexts) {
    const start = at - context;
    const original = line.slice(start, end);
    if (original.indexOf(target) === context && line.indexOf(original) === start) {
      return original;
    }
  }
  return undefined;
}

export interface FindIjiDokunOptions {
  /**
   * 手がかりの語による絞り（`quiet`。「見る」）をかけない。**字が混ざっているかを
   * 数えるときだけ使う**——絞ったあとで数えると、「見」と「診」が両方あっても、
   * 手がかりの語の無い作品では「診」だけに見えてしまう
   */
  ignoreQuiet?: boolean;
}

/**
 * 作品の中で**字が混ざっている組**の印（作者の答え 2026-12-06 の A。設計書6.9.4）。
 *
 * 「聞く」をいつも同じ字で書いている作品に「聴く」を勧めない。どの組も、作品全体で
 * 2つ以上の字が出ているときだけ2段目（AI）へ回す。**作品全体で数える**——範囲を
 * 1話に絞ったときも、1話ずつ見る MCP でも同じ答えになるように。
 *
 * 渡すのは `ignoreQuiet` で拾った候補（手がかりの語で絞る前）。
 */
export function mixedIjiDokunGroups(
  usages: Iterable<Pick<IjiDokunCandidate, "groupId" | "kanji">>
): Set<string> {
  const kanjiByGroup = new Map<string, Set<string>>();
  for (const usage of usages) {
    const set = kanjiByGroup.get(usage.groupId) ?? new Set<string>();
    set.add(usage.kanji);
    kanjiByGroup.set(usage.groupId, set);
  }
  return new Set(
    [...kanjiByGroup].filter(([, kanji]) => kanji.size >= 2).map(([groupId]) => groupId)
  );
}

/**
 * 2段目へ回す候補を絞る（設計書6.9.4。製品と MCP の両方がここを通る）。
 *
 * - **A**：作品の中で字が混ざっていない組（`mixed` に無い組）は訊かない。
 *   `mixed` に `null` を渡すと A をかけない（設定 `novelai.ijiDokun.onlyMixed` を
 *   作者が切ったとき。作者の答え 2026-12-07：既定は入）
 * - **B**：作者が［この字で通す］と決めた組と字は訊かない（A を切っても効く）
 *
 * 外した数も返す（ログと測りに使う）。
 */
export function narrowIjiDokunCandidates<T>(
  items: readonly T[],
  candidateOf: (item: T) => Pick<IjiDokunCandidate, "groupId" | "kanji">,
  mixed: ReadonlySet<string> | null,
  fixedChoices: readonly Pick<IjiDokunChoice, "group" | "kanji">[]
): { kept: T[]; unmixed: number; fixed: number } {
  const kept: T[] = [];
  let unmixed = 0;
  let fixed = 0;
  for (const item of items) {
    const candidate = candidateOf(item);
    if (mixed && !mixed.has(candidate.groupId)) {
      unmixed++;
      continue;
    }
    if (isFixedIjiDokun(candidate, fixedChoices)) {
      fixed++;
      continue;
    }
    kept.push(item);
  }
  return { kept, unmixed, fixed };
}

/**
 * 1ファイルから候補を拾う（製品と MCP の両方がここを通る）。
 *
 * **頭書き・後書き・リアクションは見ない**（推敲と同じ。`episodeBodySources`）。
 * 投稿サイトの頭書きの題名や作者の前書きは本文ではない。合本は話ごとに分ける。
 * シーンメモの行は空にする（行番号は変えない）。行番号はファイルの行に戻して返す。
 */
export function findIjiDokunCandidatesInFile(
  rawText: string,
  memoMarkers?: MemoMarkers,
  options: FindIjiDokunOptions = {}
): IjiDokunCandidate[] {
  const found: IjiDokunCandidate[] = [];
  for (const part of episodeBodySources("", rawText, { chapterStart: null, chapterEnd: null })) {
    const body = blankMemoLines(part.body, memoMarkers);
    for (const candidate of findIjiDokunCandidates(body, IJI_DOKUN_GROUPS, options)) {
      found.push({ ...candidate, line: candidate.line + part.lineOffset });
    }
  }
  return found;
}

/**
 * 本文（LF 区切り。CR が残っていてもよい）から候補を拾う。並びは行・列の順。
 */
export function findIjiDokunCandidates(
  text: string,
  groups: readonly IjiDokunGroup[] = IJI_DOKUN_GROUPS,
  options: FindIjiDokunOptions = {}
): IjiDokunCandidate[] {
  const found: IjiDokunCandidate[] = [];
  const all = matchersFor(groups);
  const lines = text.split("\n");
  lines.forEach((raw, index) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line) return;
    let spans: Array<[number, number]> | undefined;
    for (const matcher of all) {
      matcher.pattern.lastIndex = 0;
      for (const match of line.matchAll(matcher.pattern)) {
        const at = match.index ?? 0;
        const kanji = match[0];
        const target = kanji + okuriganaOf(line.slice(at + 1), matcher.afterPattern);
        spans ??= notationSpans(line);
        const end = at + target.length;
        if (spans.some(([s, e]) => at < e && end > s)) continue;
        const { sentence, offset } = sentenceOf(line, at, target.length);
        if (
          !options.ignoreQuiet &&
          matcher.quietCue &&
          matcher.quietCue.kanji === kanji &&
          !matcher.quietCue.cue.test(sentence)
        ) {
          continue;
        }
        const original = anchorOf(line, at, target);
        if (original === undefined) continue;
        found.push({
          line: index + 1,
          column: at,
          groupId: matcher.group.id,
          kanji,
          target,
          sentence,
          sentenceOffset: offset,
          original,
          ...detectionLineOf(line, at, target),
          // 直し先はまだ決まっていないので、組のほかの字にした形が行にあるときも持たせる
          ...(matcher.group.members.some(
            (member) =>
              member.kanji !== kanji && line.includes(member.kanji + target.slice(kanji.length))
          )
            ? { lineAtDetection: line }
            : {}),
        });
      }
    }
  });
  return found.sort((a, b) => a.line - b.line || a.column - b.column);
}
