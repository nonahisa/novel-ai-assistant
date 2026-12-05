import type { Character, NarratorMark } from "../models/character";
import { CHAPTER_RANGE_PATTERN } from "./characterDwelling";
import type { NarratorHint } from "./narrator";
import { sceneRanges } from "./sceneBreaks";
import { FOREIGN_SCENE_MIN_FIRST_PERSON } from "./sceneNarrators";
import { detectFirstPerson, narrationFirstPersonOf } from "./workStyleFacts";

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
      `語る話「${raw}」が読めません。${why}` +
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
function firstPersonsOf(person: Character): string[] {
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
    hints.push({ firstPerson, name });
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
  return { firstPerson: wanted, name: [...names][0] };
}

/** 印を付けた人物がいるか */
export function hasNarratorMark(people: readonly Character[]): boolean {
  return people.some((person) => person.narrates !== undefined);
}

/**
 * 設定資料の人物に語り手の欄を出すか（作者の言葉「語り手欄があるのは一人称が
 * ある作品だけ」）。
 *
 * - 作品の地の文が一人称で語られている（`detectFirstPerson`。語り手の推測と同じ線）
 * - 一人称で語られる場面が1つでもある（区切りと話の境で割った場面ごとに
 *   `narrationFirstPersonOf`。主人公でない語り手の場面〔6.5.12〕と同じ2回・6割の線。
 *   「自分」は再帰の「自分で」にも使うので数えない）——場面で語り手が替わる作品は
 *   作品全体では一人称が決まらないことがある
 * - **印を付けた人物がいれば、判定が外れても出す**（作者が書いた値を見えなくしない）
 *
 * 判定は**人物の持ち主を見ない**。`detectNarrator` は一人称の持ち主が0人か2人以上で
 * 黙るが、そこは印がいちばん要る作品（名乗らない語り手・同じ一人称の脇役）である。
 *
 * @param episodeTexts 話ごとの本文（シーンメモは空にしたもの）
 */
export function showsNarratorField(
  episodeTexts: readonly string[],
  people: readonly Character[]
): boolean {
  if (hasNarratorMark(people)) return true;
  if (detectFirstPerson(episodeTexts.join("\n"))) return true;
  for (const text of episodeTexts) {
    const lines = text.split("\n");
    for (const range of sceneRanges(lines)) {
      const body = lines.slice(range.start, range.end).join("\n");
      const found = narrationFirstPersonOf(body, FOREIGN_SCENE_MIN_FIRST_PERSON);
      if (found && found.word !== "自分") return true;
    }
  }
  return false;
}
