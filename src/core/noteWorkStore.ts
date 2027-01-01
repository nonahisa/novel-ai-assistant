import type { WorkEntry } from "../models/types";
import { isEditorMode } from "./actorContext";
import { rememberedFaceOf } from "./manuscriptFace";
import { rememberFace } from "./manuscriptFaceStore";
import { isNoteFile } from "./noteWork";
import { WorkConfigMissingError } from "./workKindStore";
import { readWorkConfig, updateWorkConfig } from "./workRegistry";

/**
 * 「この作品は note の記事」かを読む・書く（設計書6.69）。
 *
 * **開く画面の記録（`manuscriptFace`）から決まる**（2027-01-01、台帳 D0286）。note を選んだ作品が「はい」、
 * ほかの画面を選んだ作品と、訊かれて「いいえ」と答えた作品が「いいえ」。
 *
 * **覚えずに、毎回ファイルを読む。** 読むのは話を作る・開くときだけで、もう1台で変えて同期で届いた
 * 答えがすぐ効く。
 */

/** はい＝true、いいえ＝false、まだ決めていない＝undefined。設定が壊れていれば投げる */
export async function readNoteWork(work: WorkEntry): Promise<boolean | undefined> {
  const config = await readWorkConfig(work);
  const face = rememberedFaceOf(config);
  return face === undefined ? config?.noteArticles : face === "note";
}

/**
 * 話を開く・作るときの印。**読めなければ「決めていない」**——印のせいで話が開けなくなるほうが困る。
 */
export async function noteWorkOrUnset(work: WorkEntry): Promise<boolean | undefined> {
  try {
    return await readNoteWork(work);
  } catch {
    return undefined;
  }
}

/** 印のある作品の `.md` か（原稿（note）で開く話） */
export async function isNoteArticleFile(
  work: WorkEntry | undefined,
  filePath: string
): Promise<boolean> {
  return work !== undefined && isNoteFile(filePath) && (await noteWorkOrUnset(work)) === true;
}

/**
 * 「note の記事を書く作品ですか」の答えを書く。「はい」は note の画面を選んだもの。「いいえ」は訊いた印だけを
 * 残し、開く画面は選んでいないままにする。設定ファイルが無ければ投げる
 */
export async function writeNoteWork(work: WorkEntry, value: boolean): Promise<void> {
  if (isEditorMode()) throw new Error("編集者モードでは、作品の設定を変更できません。");
  const missing = value
    ? (await rememberFace(work, "note")).kind === "notKept"
    : (await updateWorkConfig(work, { noteArticles: false })) === "missing";
  if (missing) throw new WorkConfigMissingError();
}
