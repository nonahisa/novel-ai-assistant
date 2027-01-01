import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { workLog } from "../core/logger";
import {
  MANUSCRIPT_FACE_LABELS,
  rememberedFaceOf,
  type ManuscriptFace,
  type ManuscriptFaceFields,
} from "../core/manuscriptFace";
import { rememberFace, rememberedFaceOrUnset, restoreFace, type RememberFaceResult } from "../core/manuscriptFaceStore";
import { whenNoticePicked } from "../views/notify";
import { applyNoteAssociation } from "./noteWork";

/**
 * 作者が選んだ画面を作品に記録し、開いている原稿へ知らせる（設計書6.25.5。台帳 D0286）。
 *
 * 書くのは必ずここを通す。**同じ作品の書き込みは順番に並べる**——［縦書きにする］［横書きにする］を続けて
 * 押したとき、後から押したほうが残る。ファイルの見張りもこの並びの後ろで読むので、書いている途中の古い
 * 画面を、もう1台から届いたものと取り違えない。
 */

/** @param source 選んだ画面（自分で替えた分を当て直さない）。もう1台から届いたときは undefined */
type FaceListener = (work: WorkEntry, face: ManuscriptFace | undefined, source: unknown) => void;

const listeners = new Set<FaceListener>();
const turns = new Map<string, Promise<unknown>>();

/** 作品の記録が変わった（開いている原稿の縦書き・横書きを、その場でそろえるため） */
export function onRememberedFace(listener: FaceListener): vscode.Disposable {
  listeners.add(listener);
  return { dispose: () => void listeners.delete(listener) };
}

function tell(work: WorkEntry, face: ManuscriptFace | undefined, source?: unknown): void {
  for (const listener of [...listeners]) listener(work, face, source);
}

/** 同じ作品の前の番が終わってから走らせる。前の番の失敗は、次の番を止めない */
export function inFaceTurn<T>(work: WorkEntry, run: () => Promise<T>): Promise<T> {
  const before = turns.get(work.id) ?? Promise.resolve();
  const mine = before.then(run, run);
  const settled = mine.catch(() => undefined);
  turns.set(work.id, settled);
  void settled.then(() => {
    if (turns.get(work.id) === settled) turns.delete(work.id);
  });
  return mine;
}

/**
 * 作者が画面を選んだ。作品に記録し、note との行き来なら VS Code の割り当ての1行（台帳 D0081）も合わせる。
 *
 * 記録できなくても、いまの画面はそのまま使えるので投げない。次に開くときに戻ることは知らせる
 *
 * @returns 書けなければ undefined
 */
export function chooseManuscriptFace(
  work: WorkEntry,
  face: ManuscriptFace,
  source?: unknown
): Promise<RememberFaceResult | undefined> {
  return inFaceTurn(work, async () => {
    try {
      const result = await rememberFace(work, face);
      if (result.kind === "notKept") return result;
      if (result.kind === "written" && (face === "note" || rememberedFaceOf(result.before) === "note")) {
        await applyNoteAssociation(work, face === "note");
      }
      tell(work, face, source);
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      workLog(work.folderPath).line(`原稿を開く画面を記録できませんでした：${reason}`);
      void vscode.window.showWarningMessage(
        `「${work.title}」の次に開く画面は、変更前のままです。作品の設定に保存できませんでした（${reason}）。`
      );
      return undefined;
    }
  });
}

/**
 * いまの画面と替え方を1文で示す（コマンド `novelai.setNoteWork`）。
 *
 * ［作品別設定］の［note の記事］は 1.40.0 で無くした（作者の決定、台帳 D0286）。コマンドは、キー割り当てを
 * 外さないために残してある
 */
export async function explainManuscriptFace(work: WorkEntry): Promise<void> {
  const face = await rememberedFaceOrUnset(work);
  const now =
    face === undefined
      ? "の原稿を開く画面は、まだ選択していません。選択"
      : `の原稿は${faceName(face)}で開きます。変更`;
  void vscode.window.showInformationMessage(
    `「${work.title}」${now}するときは、原稿を開き、VS Code の「エディターを再度開く」で画面を選択してください。`
  );
}

/** 文の中に置く画面の名前（英字の note は前後を空ける） */
function faceName(face: ManuscriptFace): string {
  return face === "note" ? " note " : MANUSCRIPT_FACE_LABELS[face];
}

const UNDO = "元に戻す";

/**
 * 次から開く画面が替わったことを、右下に1行で知らせる。押し間違いで替えた・替わったことに気づけるように、
 * ［元に戻す］を付ける。**いま開いている画面は閉じない・開き直さない**（打っている字に触らない）。
 *
 * @param undoKind 種類ごとの向きの記録も、選ぶ前へ戻す
 */
export function announceManuscriptFace(
  work: WorkEntry,
  face: ManuscriptFace,
  before: ManuscriptFaceFields,
  undoKind?: () => Promise<unknown> | undefined
): void {
  whenNoticePicked(
    vscode.window.showInformationMessage(`「${work.title}」は、これから${faceName(face)}で開きます。`, UNDO),
    async (picked) => {
      if (picked !== UNDO) return;
      await inFaceTurn(work, async () => {
        if (!(await restoreFace(work, face, before))) return;
        await undoKind?.();
        const now = rememberedFaceOf(before);
        if ((now === "note") !== (face === "note")) await applyNoteAssociation(work, now === "note");
        tell(work, now);
      });
    },
    { label: "原稿を開く画面", workFolder: work.folderPath }
  );
}

/** 作品の設定が外から変わった（同期で届いた・別のウィンドウで選んだ）。開いている原稿へ知らせる */
export function refreshRememberedFace(work: WorkEntry): Promise<void> {
  return inFaceTurn(work, async () => tell(work, await rememberedFaceOrUnset(work)));
}
