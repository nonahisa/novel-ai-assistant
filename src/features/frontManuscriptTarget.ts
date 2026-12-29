import * as vscode from "vscode";
import * as path from "../core/paths";
import { fromUri } from "../core/paths";
import type { WorkEntry } from "../models/types";

/**
 * 前に出ている原稿を書き換える操作が、**どの作品のつもりで押されたか**（設計書6.124.5）。
 *
 * メニューの上には選んだ作品の名前が出ているので、作者はその作品が直ると思って押す。ところが
 * 書き換える相手は前に出ているエディターで、2つは食い違うことがある。黙って書き換えると、
 * 作者の気づかない所で別の作品の原稿が変わる。
 */
export interface FrontManuscriptTarget {
  /** メニューから渡された、選んだ作品。原稿そのものやコマンドパレットから動かしたときは無い */
  readonly work?: WorkEntry;
  /** そのファイルが入っている作品（登録簿で引く） */
  workOf(filePath: string): WorkEntry | undefined;
}

/**
 * ルビ・傍点を書き込む相手の原稿。**書き込む側と同じ順で決める**（前面の原稿エディターへ先に頼み、
 * 無ければ素のエディター）。順が違うと、確かめた原稿と別の原稿に書き込む
 *
 * @param manuscript 原稿エディターの面（`manuscriptEditor.ts` の `frontManuscript`）
 */
export function notationTargetPath(manuscript: { filePath: string; active: boolean } | undefined): string | undefined {
  if (manuscript?.active) return manuscript.filePath;
  const editor = vscode.window.activeTextEditor;
  return editor ? fromUri(editor.document.uri) : undefined;
}

/**
 * 前に出ている原稿が、渡された作品の物でなければ、わけと次にすることを出す。
 *
 * @returns 止めるか
 */
export function stopsOnOtherWork(filePath: string, target: FrontManuscriptTarget): boolean {
  const wanted = target.work;
  if (!wanted) return false;
  const front = target.workOf(filePath);
  if (front?.id === wanted.id) return false;
  const file = path.basename(filePath);
  // 同じ題の作品どうしでは、題だけだとどちらのことか分からない
  const name = (work: WorkEntry): string =>
    front && front.title === wanted.title ? `「${work.title}」（${work.folderPath}）` : `「${work.title}」`;
  void vscode.window.showWarningMessage(
    front
      ? `前に出ている原稿「${file}」は${name(front)}のものなので、直していません。` +
          `${name(wanted)}の原稿を前に出すか、メニューの作品を${name(front)}に替えてから、もう一度押してください。`
      : `前に出ている原稿「${file}」は、選んでいる${name(wanted)}のものではないので、直していません。` +
          `${name(wanted)}の原稿を前に出してから、もう一度押してください。` +
          "前に出ている原稿のほうを直すときは、コマンドパレットから実行してください。"
  );
  return true;
}
