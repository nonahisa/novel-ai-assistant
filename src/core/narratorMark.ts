import type { Character, NarratorMark } from "../models/character";
import { CHAPTER_RANGE_PATTERN } from "./characterDwelling";
import { segmentsOf, type Chunk } from "./chunker";
import type { NarratorHint } from "./narrator";
import { detectFirstPerson } from "./workStyleFacts";

/**
 * 作者が付ける「地の文の語り手」の印（作者の答え 2026-12-06。設計書6.5.9）。
 *
 * 語り手はこれまで、地の文の一人称と人物資料から**推測で**決めていた
 * （`detectNarrator`）。推測は「主人公と同じ一人称の脇役」（6.5.12）や名乗らない
 * 語り手（6.5.9）で外れるので、作者が人物ごとに「この人物の一人称で語る話」を
 * 確定させる。ここは印の読み書きと、印から「話 n の語り手」を引く純粋な部分。
 *
 * VS Code に依存しない（製品・MCP・モバイル版が同じ関数を通る）。
 */

/** 範囲の欄が読めなかった。画面へそのまま出す文を持つ */
export class NarratorMarkEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NarratorMarkEditError";
  }
}

/** 範囲の欄に「すべて」と書いても空欄と同じに読む（画面の見本の言葉のため） */
const ALL_CHAPTERS_WORDS = new Set(["すべて", "全て", "全話"]);

/**
 * 範囲の欄の書き方。空欄は「すべて」。始まりと終わりが同じでも「〜」を入れて、
 * 読み戻したときに「何話から」に変わらないようにする（宿りの欄と同じ）
 */
export function formatNarratorChaptersForEdit(mark: NarratorMark | undefined): string {
  if (!mark) return "";
  const from = mark.fromChapter;
  const until = mark.untilChapter;
  if (from === undefined && until === undefined) return "";
  return `${from !== undefined ? `第${from}話` : ""}〜${until !== undefined ? `第${until}話` : ""}`;
}

/**
 * 範囲の欄を読む。書き方は宿りの欄と同じ（`CHAPTER_RANGE_PATTERN`）。
 * 数字1つは「何話から」と読む。読めなければ黙って「すべて」にせず止める
 * ——範囲を書いたつもりの作者の印が、全話へ広がってしまうため
 */
export function parseNarratorChaptersEdit(text: string): NarratorMark {
  const raw = text
    .replace(/[０-９]/gu, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .trim();
  if (!raw || ALL_CHAPTERS_WORDS.has(raw)) return {};
  const fail = (why: string): never => {
    throw new NarratorMarkEditError(
      `語る話「${raw}」を読み取れません。${why}` +
        "空欄（すべての話）か「第3話〜第10話」の形で書いてください（「第3話〜」「〜第10話」も書けます）。"
    );
  };
  const match = CHAPTER_RANGE_PATTERN.exec(raw);
  if (!match || (match[1] === undefined && match[2] === undefined)) fail("");
  const from = match?.[1] !== undefined ? Number(match[1]) : undefined;
  const until = match?.[2] !== undefined ? Number(match[2]) : undefined;
  if ((from !== undefined && from < 1) || (until !== undefined && until < 1)) {
    fail("話数は1から数えます。");
  }
  if (from !== undefined && until !== undefined && until < from) {
    fail("終わりの話が始まりより前です。");
  }
  const mark: NarratorMark = {};
  if (from !== undefined) mark.fromChapter = from;
  if (until !== undefined) mark.untilChapter = until;
  return mark;
}

/** 印がその話を含むか */
export function narratorMarkCovers(mark: NarratorMark, chapter: number): boolean {
  if (mark.fromChapter !== undefined && chapter < mark.fromChapter) return false;
  if (mark.untilChapter !== undefined && chapter > mark.untilChapter) return false;
  return true;
}

/** その人物が使う一人称（既定と言い分け）。`firstPersonOwners` と同じ集め方 */
export function firstPersonsOf(person: Character): string[] {
  return [person.firstPerson.default, ...person.firstPerson.variants.map((variant) => variant.form)]
    .map((form) => (form ?? "").trim())
    .filter(Boolean);
}

/**
 * 話 n に印が掛かっている語り手の一覧（資料の順。名前で畳む）。
 * `firstPerson` はその人物の既定の一人称。**一人称の無い人物は入れない**——
 * 「地の文の『僕』は○○」と名指しできないため（名乗らない語り手は、コードが
 * 一人称の欄に「僕」を入れて作る。6.5.9 の 0.101.14）
 */
export function markedNarratorsIn(
  people: readonly Character[],
  chapter: number
): NarratorHint[] {
  const hints: NarratorHint[] = [];
  for (const person of people) {
    if (!person.narrates || !narratorMarkCovers(person.narrates, chapter)) continue;
    const firstPerson = firstPersonsOf(person)[0];
    if (!firstPerson) continue;
    const name = person.name.trim();
    if (hints.some((hint) => hint.name === name)) continue;
    hints.push({ firstPerson, name, byAuthor: true });
  }
  return hints;
}

/**
 * 話 n の地の文の語り手を、作者の印から引く。印が無ければ null（推測の
 * `detectNarrator` へ任せる）。
 *
 * - `firstPerson` を渡すと、その一人称（既定か言い分け）を持つ印の人物に絞る。
 *   場面で語り手が替わる話（同じ話に印の人物が2人）は、場面の一人称で見分ける
 * - **絞れなければ決めない**（null）。推測の `detectNarrator` と同じく安全側に倒す
 *   ——作者の印でも、2人のどちらかを機械が選べば誤りうる
 */
export function markedNarratorFor(
  people: readonly Character[],
  chapter: number,
  firstPerson?: string
): NarratorHint | null {
  if (firstPerson === undefined) {
    const hints = markedNarratorsIn(people, chapter);
    return hints.length === 1 ? hints[0] : null;
  }
  const wanted = firstPerson.trim();
  const names = new Set<string>();
  for (const person of people) {
    if (!person.narrates || !narratorMarkCovers(person.narrates, chapter)) continue;
    if (!firstPersonsOf(person).includes(wanted)) continue;
    names.add(person.name.trim());
  }
  if (names.size !== 1) return null;
  return { firstPerson: wanted, name: [...names][0], byAuthor: true };
}

/**
 * 渡した話の**すべて**で、印の語り手が同じ1人に決まるとき、その人を返す
 * （印を話ごとに使う所の共通の決め方。設計書6.5.9）。
 *
 * 1話でも決まらない話（印が無い・2人いて絞れない）があれば null。話数の
 * 分からないもの（空）も null——どの所でも、決まらなければ今までの推測へ任せる
 */
export function markedNarratorThrough(
  people: readonly Character[],
  chapters: readonly number[],
  firstPerson?: string
): NarratorHint | null {
  if (chapters.length === 0 || !hasNarratorMark(people)) return null;
  let found: NarratorHint | null = null;
  for (const chapter of chapters) {
    const hint = markedNarratorFor(people, chapter, firstPerson);
    if (!hint || (found && found.name !== hint.name)) return null;
    found = hint;
  }
  return found;
}

/**
 * 印で決まった語り手の記録。名前で引くのは `markedNarratorFor` と同じ
 * （同じ人物の記録が2件ある作品は名前で畳む）。印のある記録を先に取る
 */
export function markedNarratorRecord(
  people: readonly Character[],
  hint: NarratorHint
): Character | undefined {
  return people.find((person) => person.narrates && person.name.trim() === hint.name);
}

/**
 * 本文の一人称も見て、話 n の印の語り手を引く（矛盾検知の1チャンクぶん）。
 *
 * 地の文の一人称が決まれば（`detectFirstPerson`）その一人称の印の人物に絞り、
 * 決まらなければ話の印だけで引く。**数えた一人称と違う人物は名指ししない**——
 * 印の人物が「俺」なのに、そのチャンクの地の文が「余」なら、そこは別の語り手の場面である
 */
export function markedNarratorAt(
  people: readonly Character[],
  chapter: number,
  narrationText: string
): NarratorHint | null {
  if (!hasNarratorMark(people)) return null;
  const counted = detectFirstPerson(narrationText);
  return counted
    ? markedNarratorFor(people, chapter, counted)
    : markedNarratorFor(people, chapter);
}

/**
 * 作品のすべての話に掛かる印（範囲なし）の語り手。ちょうど1人のときだけ返す。
 * 作品全体で1人の語り手を決める所（推敲の名前のよじれ・場面の歯止め）が、推測より先に見る
 */
export function markedNarratorForAll(people: readonly Character[]): NarratorHint | null {
  const hints: NarratorHint[] = [];
  for (const person of people) {
    const mark = person.narrates;
    if (!mark || mark.fromChapter !== undefined || mark.untilChapter !== undefined) continue;
    const firstPerson = firstPersonsOf(person)[0];
    if (!firstPerson) continue;
    const name = person.name.trim();
    if (hints.some((hint) => hint.name === name)) continue;
    hints.push({ firstPerson, name, byAuthor: true });
  }
  return hints.length === 1 ? hints[0] : null;
}

/** 印を付けた人物がいるか */
export function hasNarratorMark(people: readonly Character[]): boolean {
  return people.some((person) => person.narrates !== undefined);
}

/** チャンクの話数（`chapterStart`〜`chapterEnd`）。読めなければ空 */
export function chunkChapters(chunk: {
  chapterStart: number | null;
  chapterEnd: number | null;
}): number[] {
  const start = chunk.chapterStart;
  if (start === null) return [];
  const end = chunk.chapterEnd ?? start;
  const chapters: number[] = [];
  for (let chapter = start; chapter <= Math.max(start, end); chapter++) chapters.push(chapter);
  return chapters;
}

/**
 * チャンクに入っている話の話数。**話数の分からない話が1つでも混ざれば空**
 * ——人物を決める所（名乗らない語り手の登録）で、分からない話の答えを印の人物へ
 * 寄せないため。まとめたチャンクは内訳（`segmentsOf`）で数える
 */
export function knownChunkChapters(chunk: Chunk): number[] {
  const chapters = new Set<number>();
  for (const segment of segmentsOf(chunk)) {
    const own = chunkChapters(segment);
    if (own.length === 0) return [];
    for (const chapter of own) chapters.add(chapter);
  }
  return [...chapters];
}

/** 抽出（P-04a）へ渡す、作者の印の語り手1人ぶん */
export interface MarkedNarratorNote {
  firstPerson: string;
  name: string;
  /** 印の範囲（「第3話〜第10話」）。すべての話なら空 */
  range: string;
}

/**
 * チャンクの話に印が掛かる語り手（資料の順。名前で畳む）。印の無い作品・
 * 話数の読めないチャンクでは空——空なら頼み方は1文字も変わらない
 */
export function markedNarratorNotesFor(
  people: readonly Character[],
  chapters: readonly number[]
): MarkedNarratorNote[] {
  if (chapters.length === 0 || !hasNarratorMark(people)) return [];
  const notes: MarkedNarratorNote[] = [];
  for (const person of people) {
    const mark = person.narrates;
    if (!mark || !chapters.some((chapter) => narratorMarkCovers(mark, chapter))) continue;
    const firstPerson = firstPersonsOf(person)[0];
    if (!firstPerson) continue;
    const name = person.name.trim();
    if (notes.some((note) => note.name === name)) continue;
    notes.push({ firstPerson, name, range: formatNarratorChaptersForEdit(mark) });
  }
  return notes;
}

/**
 * キャッシュの鍵へ混ぜる、印の指紋の材料（印の無い作品では null）。
 * 印を付け外ししたら、その作品の抽出は読み直す（頼み方が変わるため）
 */
export function narratorMarkFingerprintSource(
  people: ReadonlyArray<
    Pick<Character, "name"> & Partial<Pick<Character, "narrates" | "firstPerson">>
  >
): string | null {
  const entries = people
    .filter((person) => person.narrates !== undefined)
    .map((person) =>
      JSON.stringify([
        person.name.trim(),
        person.firstPerson ? firstPersonsOf(person as Character)[0] ?? "" : "",
        person.narrates?.fromChapter ?? null,
        person.narrates?.untilChapter ?? null,
      ])
    )
    .sort();
  return entries.length > 0 ? entries.join("\n") : null;
}
