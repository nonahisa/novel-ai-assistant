import type { WorkEntry } from "../models/types";
import { isEditorMode } from "./actorContext";
import {
  faceFieldsFor,
  rememberedFaceOf,
  type ManuscriptFace,
  type ManuscriptFaceFields,
} from "./manuscriptFace";
import { readWorkConfig, updateWorkConfig } from "./workRegistry";

/**
 * 原稿を開く画面の記録を読む・書く（設計書6.25.5）。
 *
 * **控えを持たずに、毎回ファイルを読む。** もう1台で選んで同期で届いた画面が、次に開くときから効く。
 */

/** 作者が選んだ画面。まだ選んでいなければ undefined。設定が壊れていれば投げる */
export async function readRememberedFace(work: WorkEntry): Promise<ManuscriptFace | undefined> {
  return rememberedFaceOf(await readWorkConfig(work));
}

/** 話を開くときの記録。**読めなければ「選んでいない」**——記録のせいで話が開けなくなるほうが困る */
export async function rememberedFaceOrUnset(work: WorkEntry): Promise<ManuscriptFace | undefined> {
  try {
    return await readRememberedFace(work);
  } catch {
    return undefined;
  }
}

export type RememberFaceResult =
  /** 書いた。`before` は［元に戻す］で戻す、前の2つの欄 */
  | { kind: "written"; before: ManuscriptFaceFields }
  /** もうその画面だった。時刻だけの書き換えはしない（同期に出る変更を増やさない） */
  | { kind: "same" }
  /** 作品の設定ファイルが無い・編集者として開いている。書かない */
  | { kind: "notKept" };

/**
 * 作者が選んだ画面を書く。**作者が選んだときだけ呼ぶ**（開いた・前後の話へ移った・ウィンドウが戻った、では呼ばない）。
 *
 * @throws 設定を読めない・壊れている・書けない
 */
export async function rememberFace(
  work: WorkEntry,
  face: ManuscriptFace,
  now: Date = new Date()
): Promise<RememberFaceResult> {
  // 作品の設定は作者が決める。編集者の側で書くと、校閲の返却に作者の知らない変更が混ざる
  if (isEditorMode()) return { kind: "notKept" };
  let before: ManuscriptFaceFields | undefined;
  const result = await updateWorkConfig(work, (current) => {
    before = undefined;
    if (rememberedFaceOf(current) === face) return undefined;
    before = { manuscriptFace: current.manuscriptFace, noteArticles: current.noteArticles };
    return faceFieldsFor(face, now);
  });
  if (result === "missing") return { kind: "notKept" };
  return result === "written" && before ? { kind: "written", before } : { kind: "same" };
}

/**
 * ［元に戻す］。`rememberFace` の前の2つの欄へ戻す。
 *
 * **知らせを出したあとで別の画面に替わっていたら、戻さない**（作者の新しい選択・もう1台の選択を消さない）。
 * 前に画面を選んであったなら、時刻はいまにする——元の時刻へ戻すと、2台の合わせで、いま取り消した選択に負ける
 *
 * @returns 戻したら true
 */
export async function restoreFace(
  work: WorkEntry,
  written: ManuscriptFace,
  before: ManuscriptFaceFields,
  now: Date = new Date()
): Promise<boolean> {
  const result = await updateWorkConfig(work, (current) => {
    if (rememberedFaceOf(current) !== written) return undefined;
    return {
      manuscriptFace: before.manuscriptFace && { ...before.manuscriptFace, chosenAt: now.toISOString() },
      noteArticles: before.noteArticles,
    };
  });
  return result === "written";
}
