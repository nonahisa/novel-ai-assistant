import { isRecord } from "./isRecord";
import { timeOf } from "./jsonCompare";

/**
 * 原稿を開く画面（縦書・横書・脚本・note）を、作品ごとに記録する（作者の決定 2027-01-01、台帳 D0286・D0289。
 * 設計書6.25.5）。
 *
 * 在り処は作品の設定（`.aiwriter/config.json` の `manuscriptFace`）。同期されるので、ほかのパソコンでも同じ画面で
 * 開く。文字の大きさ・書体は作品の種類ごと・この PC だけ（`kindAppearance.ts`）のまま。
 *
 * VS Code API に依存しない。
 */
export const MANUSCRIPT_FACES = ["vertical", "horizontal", "script", "note"] as const;
export type ManuscriptFace = (typeof MANUSCRIPT_FACES)[number];

/** 作者が選んだ画面と、選んだ時刻（ISO）。時刻は、2台で別の画面を選んだときに新しいほうを採るため */
export interface ManuscriptFaceChoice {
  face: ManuscriptFace;
  chosenAt: string;
}

/** 画面の名前。VS Code の「エディターを再度開く」に並ぶ名前（「原稿（縦書）」など）の、かっこの中と同じ */
export const MANUSCRIPT_FACE_LABELS: Readonly<Record<ManuscriptFace, string>> = {
  vertical: "縦書",
  horizontal: "横書",
  script: "脚本",
  note: "note",
};

/**
 * 作品の設定の欄を読む。**知らない画面・時刻の無い形は、無かったことにする**（投げない）——画面のせいで
 * 作品が開けなくなるほうが重い。読めない時刻は空にして画面だけ生かす（2台の合わせで負けるだけ）
 */
export function parseManuscriptFace(raw: unknown): ManuscriptFaceChoice | undefined {
  if (!isRecord(raw)) return undefined;
  const face = MANUSCRIPT_FACES.find((one) => one === raw.face);
  if (!face) return undefined;
  return { face, chosenAt: timeOf(raw.chosenAt) === undefined ? "" : String(raw.chosenAt) };
}

/** 作品の設定のうち、開く画面を決める2つの欄 */
export interface ManuscriptFaceFields {
  manuscriptFace?: ManuscriptFaceChoice;
  noteArticles?: boolean;
}

/**
 * この作品で作者が選んだ画面。まだ選んでいなければ undefined。
 *
 * **前の欄 `noteArticles` の「はい」は、note を選んだものと読む。** 画面の欄と食い違うのは、前のバージョンの
 * パソコンが後から「はい」にしたときだけなので（このバージョンは2つを一緒に書く）、「はい」が勝つ。
 * 「いいえ」は「もう訊いた」の印で、画面を選んだことにはならない
 */
export function rememberedFaceOf(fields: ManuscriptFaceFields | undefined): ManuscriptFace | undefined {
  return fields?.noteArticles === true ? "note" : fields?.manuscriptFace?.face;
}

/** 選んだ画面を書くときの2つの欄。前のバージョンのパソコンでも note で開けるよう、`noteArticles` も一緒に書く */
export function faceFieldsFor(face: ManuscriptFace, now: Date): Required<ManuscriptFaceFields> {
  return { manuscriptFace: { face, chosenAt: now.toISOString() }, noteArticles: face === "note" };
}
