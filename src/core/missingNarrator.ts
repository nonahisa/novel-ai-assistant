import type { Character, UnnamedNarratorMark } from "../models/character";
import type { AcceptedCharacterCandidate } from "./characterExtractionValidation";
import { FIRST_PERSON_PRONOUN_WORDS } from "./genericPersonWords";
import type { ExcerptSource, MentionExcerpt } from "./mentionExcerpts";
import { collectMentionExcerpts } from "./mentionExcerpts";
import { narratorByNameUse } from "./narrator";
import { hasNarratorMark } from "./narratorMark";
import { placeUnnamedNarrator, unnamedNarratorName } from "./unnamedNarrator";
import { detectFirstPerson, narrationFirstPersonOf } from "./workStyleFacts";

/**
 * AI が語り手を返さなくても、「語り手（僕）」を登録する（作者の答え 2026-12-29「両方直す」。
 * D0162 の②。設計書6.5.9）。
 *
 * 名乗らない語り手の登録（`unnamedNarrator.ts`）は、AI が「僕」という名前の人物を返した
 * ときにだけ働く。地の文が「僕」で語られているのに、AI がその人を1度も返さない作品では、
 * 一人称の持ち主が0人のまま残り、語り手を手がかりにする機能がどれも働かなかった。
 * 地の文の一人称は本文から数えられるので、AI の答えを待たずにコードが作る。
 *
 * VS Code に依存しない（製品の抽出と MCP の保存が同じものを通る）。
 */
export interface MissingNarrator {
  firstPerson: string;
  /** その一人称で語られる話 */
  chapters: number[];
  /** その一人称で語られる話の本文（読み直しの材料） */
  sources: ExcerptSource[];
  /** 作品の全話の本文（読み直しの検算と、ほかの語り手の場面の断りに使う） */
  allSources: ExcerptSource[];
  /** 作品にある話数。無い話を根拠にした値を落とすのに使う */
  knownChapters: Set<number>;
  /**
   * 名前の出方が語り手らしい、一人称の分かっていない人物。**知らせるだけで、寄せない**
   * ——語り手が台帳にいない作品でも、よく呼ばれる脇役がこの形になることがある
   */
  resembles: string | null;
}

/**
 * 登録に使わない一人称。「自分」は三人称の地の文でも「自分の部屋」のように使うので、
 * 数だけでは語り手がいるとは言えない（作者の「自分史」の作品で、題の字を数えていた）
 */
const NOT_ENOUGH_ALONE: readonly string[] = ["自分"];

/** 1つの話の地の文に、一人称が最低これだけ出ていること（`unnamedNarrator.ts` と同じ） */
const MIN_EPISODE_HITS = 2;

/**
 * 登録の要る語り手を探す。要らなければ null。
 *
 * @param sources 話ごとの本文（シーンメモは空にしたもの）
 * @param people マージしたあとの人物
 */
export function findMissingNarrator(
  sources: readonly ExcerptSource[],
  people: readonly Character[]
): MissingNarrator | null {
  // 作者が語り手を決めている作品には足さない
  if (hasNarratorMark(people)) return null;
  const text = sources.map((source) => source.text).join("\n");
  const firstPerson = detectFirstPerson(text);
  if (!firstPerson || !FIRST_PERSON_PRONOUN_WORDS.includes(firstPerson)) return null;
  if (NOT_ENOUGH_ALONE.includes(firstPerson)) return null;
  // 持ち主がいる・仮の名前の記録がある・2人以上で決められないときは、作らない
  if (placeUnnamedNarrator(people, firstPerson).kind !== "create") return null;

  const narrated = narratedIn(sources, firstPerson);
  const chapters = [
    ...new Set(narrated.flatMap(chaptersOf)),
  ].sort((left, right) => left - right);
  const unknown = people.filter(
    (person) => !person.isMob && !person.firstPerson.default && person.firstPerson.variants.length === 0
  );
  return {
    firstPerson,
    chapters,
    sources: narrated,
    allSources: [...sources],
    knownChapters: new Set(sources.flatMap(chaptersOf)),
    resembles: narratorByNameUse(text, unknown, [...new Set(unknown.map((person) => person.name))]),
  };
}

/** その出典に入っている話数（合本は最初の話から最後の話まで） */
function chaptersOf(source: ExcerptSource): number[] {
  if (source.chapter == null) return [];
  const start = source.chapterStart ?? source.chapter;
  return Array.from({ length: Math.max(1, source.chapter - start + 1) }, (_, i) => start + i);
}

/** 登録に使う候補（AI の答えと同じ道でマージへ渡す） */
export function missingNarratorCandidate(missing: MissingNarrator): AcceptedCharacterCandidate {
  return {
    data: { name: unnamedNarratorName(missing.firstPerson), firstPerson: missing.firstPerson },
    chapters: missing.chapters,
    unnamedNarrator: { firstPerson: missing.firstPerson },
    narratorChapters: missing.chapters,
  };
}

/** 読み直しに渡す抜粋。名前が本文に無いので、地の文の一人称の出る所を集める */
export function missingNarratorExcerpts(missing: MissingNarrator): MentionExcerpt[] {
  return collectMentionExcerpts(missing.sources, [missing.firstPerson]);
}

/**
 * 仮の名前のままの語り手なら、その一人称。それ以外は null。
 * 仮の名前（「語り手（僕）」）は本文に出ないので、抜粋は一人称で集める。
 * 作者が名前を付け直したあとは、ほかの人物と同じく名前で集める
 */
export function provisionalNarratorFirstPerson(record: {
  name: string;
  unnamedNarrator?: UnnamedNarratorMark;
}): string | null {
  const firstPerson = record.unnamedNarrator?.firstPerson;
  return firstPerson && record.name === unnamedNarratorName(firstPerson) ? firstPerson : null;
}

/** 仮の名前のままの語り手の抜粋（「AIで再読込」の材料）。その一人称で語る話だけから集める */
export function provisionalNarratorExcerpts(
  firstPerson: string,
  sources: readonly ExcerptSource[]
): MentionExcerpt[] {
  return collectMentionExcerpts(narratedIn(sources, firstPerson), [firstPerson]);
}

function narratedIn(sources: readonly ExcerptSource[], firstPerson: string): ExcerptSource[] {
  return sources.filter(
    (source) => narrationFirstPersonOf(source.text, MIN_EPISODE_HITS)?.word === firstPerson
  );
}

/** 読み直しの【現在の設定】へ添える1行。だれのことを書くのかは、名前からは分からない */
export function missingNarratorNote(firstPerson: string): string {
  return (
    `この人物は、地の文を一人称「${firstPerson}」で語っている語り手です。本文に名前は出てきません。` +
    `地の文の「${firstPerson}」がこの人物です。会話文の「${firstPerson}」は、ほかの人物のことがあります。`
  );
}

/**
 * 紹介・役割から、語り手だというだけの文を外す。何も残らなければ空文字。
 *
 * gemma4:e4b は、上で添えた言葉を「語り手（僕）。地の文を一人称「僕」で語る視点人物」と
 * そのまま返した（2026-12-29 の測り。10作品中7作品）。その人が何者かは分からない文なので、値にしない
 */
export function withoutNarratorEcho(text: string): string {
  return text
    .split(/(?<=。)/u)
    .map((sentence) =>
      sentence.replace(/^(物語の|地の文の)?語り手(（[^）]*）)?(であり|で)?([、。]|$)/u, "").trim()
    )
    .filter((sentence) => sentence !== "" && !/地の文|一人称|視点人物|物語の語り手/u.test(sentence))
    .join("");
}

/** 完了報告と操作ログに添える文。似た人がいなければ空 */
export function describeNarratorResemblance(missing: MissingNarrator | undefined): string {
  if (!missing?.resembles) return "";
  return (
    `「${unnamedNarratorName(missing.firstPerson)}」は、名前の出方から「${missing.resembles}」かもしれません。` +
    "同じ人なら、設定資料で1人にまとめてください。"
  );
}
