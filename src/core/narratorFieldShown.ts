import type { Character } from "../models/character";
import { hasNarratorMark } from "./narratorMark";
import { sceneRanges } from "./sceneBreaks";
import { FOREIGN_SCENE_MIN_FIRST_PERSON } from "./sceneNarrators";
import { detectFirstPerson, narrationFirstPersonOf } from "./workStyleFacts";

/**
 * 設定資料の人物に「地の文の語り手」の欄を出すか（作者の答え 2026-12-06。設計書6.5.9）。
 *
 * `narratorMark.ts` から分けた。場面の線（`FOREIGN_SCENE_MIN_FIRST_PERSON`）を
 * `sceneNarrators.ts` から引くので、あちらが印を引く（`narratorMark.ts` を読む）と
 * 互いに読み合う形になるため。
 */

/**
 * 場面の判定で欄を出すのに要る、一人称で語られる場面の数（2026-12-06 の指示で締めた）。
 * 1場面だけでは、三人称の作品の地の文に心の声の「僕」が2回混じっただけで出る
 * （実データ「長命ハイエルフの投資運用」は23場面のうち1場面だけが当たっていた）
 */
export const MIN_FIRST_PERSON_SCENES = 2;

/**
 * 欄を出すか（作者の言葉「語り手欄があるのは一人称がある作品だけ」）。
 *
 * - 作品の地の文が一人称で語られている（`detectFirstPerson`。語り手の推測と同じ線）
 * - 一人称で語られる場面が2つ以上ある（`MIN_FIRST_PERSON_SCENES`。区切りと話の境で
 *   割った場面ごとに `narrationFirstPersonOf`。主人公でない語り手の場面〔6.5.12〕と同じ
 *   2回・6割の線。「自分」は再帰の「自分で」にも使うので数えない）——場面で語り手が
 *   替わる作品は、作品全体では一人称が決まらないことがある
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
  let firstPersonScenes = 0;
  for (const text of episodeTexts) {
    const lines = text.split("\n");
    for (const range of sceneRanges(lines)) {
      const body = lines.slice(range.start, range.end).join("\n");
      const found = narrationFirstPersonOf(body, FOREIGN_SCENE_MIN_FIRST_PERSON);
      if (!found || found.word === "自分") continue;
      firstPersonScenes++;
      if (firstPersonScenes >= MIN_FIRST_PERSON_SCENES) return true;
    }
  }
  return false;
}
