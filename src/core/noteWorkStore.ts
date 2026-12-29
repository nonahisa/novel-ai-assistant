import type { WorkEntry } from "../models/types";
import { isNoteFile } from "./noteWork";
import { WorkConfigMissingError } from "./workKindStore";
import { readWorkConfig, updateWorkConfig } from "./workRegistry";

/**
 * 「この作品は note の記事」の印を読む・書く（設計書6.69）。
 *
 * **覚えずに、毎回ファイルを読む。** 読むのは話を作る・開くときだけで、もう1台で変えて同期で届いた
 * 答えがすぐ効く。
 */

/** はい＝true、いいえ＝false、まだ決めていない＝undefined。設定が壊れていれば投げる */
export async function readNoteWork(work: WorkEntry): Promise<boolean | undefined> {
  return (await readWorkConfig(work))?.noteArticles;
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

/** 印を書く。`undefined` は「まだ決めていない」へ戻す。設定ファイルが無ければ投げる */
export async function writeNoteWork(work: WorkEntry, value: boolean | undefined): Promise<void> {
  if ((await updateWorkConfig(work, { noteArticles: value })) === "missing") {
    throw new WorkConfigMissingError();
  }
}
