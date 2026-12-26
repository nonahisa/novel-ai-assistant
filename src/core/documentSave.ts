import * as vscode from "vscode";
import { hasUnsavedEdits } from "./documentDirty";
import { toLf } from "./eolSpace";
import * as path from "./paths";
import { readTextFile } from "./textFile";

/** 開いている文書を保存した結果。`written` と `pending` は別々に起きる */
export interface DocumentSaveResult {
  /** 保存を頼んだときの本文が、ファイルに入っているか。**確かめられなければ false** */
  written: boolean;
  /**
   * まだ保存していない字が残っているか（保存の間に打ち足した・書けなかった）。このあとファイルを
   * 書き換える・名前を変える・記録する処理は、書けていても進めない
   */
  pending: boolean;
}

/**
 * 開いている文書を保存し、**ファイルに書けたか**と、**まだ残りの字があるか**を分けて返す（2026-12-26）。
 *
 * `TextDocument.save()` が返すのは「いま未保存でないか」で、「書けたか」ではない。書けていても、書いている
 * 間に次の字が打たれれば false になる。それを失敗と読むと、書けているのに「保存できませんでした」と出る。
 *
 * 書き終わりの知らせ（`onDidSaveTextDocument`）では決めない。先に走っていた自動保存の知らせかもしれず、
 * 頼んだときの字が入ったとは言えない。**ファイルの中身が、頼んだときの本文と同じときだけ**書けたとする。
 * 保存の前の加工（行末の空白を落とす設定など）と打ち足しが重なると、中身が合わずに「書けていない」側へ
 * 外れるが、余分に知らせるだけで済む。
 *
 * 保存が投げた失敗は、そのまま投げる（わけを出すかは呼び出し側が決める）。
 */
export async function saveDocument(document: vscode.TextDocument): Promise<DocumentSaveResult> {
  const wanted = toLf(document.getText());
  const clean = await document.save();
  if (clean && (await staysClean(document))) return { written: true, pending: false };
  const written = await fileHolds(path.fromUri(document.uri), wanted);
  return { written, pending: hasUnsavedEdits(document) };
}

/** タブの未保存の印（●）が下りるのを待つ長さ。書き終わりとは別の知らせで届くので、少し遅れうる */
const TAB_MARK_WAIT_MS = 300;
const TAB_MARK_STEP_MS = 25;

/** 「未保存でない」と返ったあと、本当に残りの字が無いか。遅れて下りるタブの印を、残りの字と読まない */
async function staysClean(document: vscode.TextDocument): Promise<boolean> {
  for (let waited = 0; waited < TAB_MARK_WAIT_MS; waited += TAB_MARK_STEP_MS) {
    if (!hasUnsavedEdits(document)) return true;
    // 文書の側の印が立っていれば、保存のあとに打った字がある
    if (document.isDirty) return false;
    await new Promise((resolve) => setTimeout(resolve, TAB_MARK_STEP_MS));
  }
  return !hasUnsavedEdits(document);
}

/** ファイルの本文が、渡した本文（改行は LF）と同じか。読めなければ false（書けたとは言えない） */
export async function fileHolds(filePath: string, lfText: string): Promise<boolean> {
  try {
    return (await readTextFile(filePath)).text === lfText;
  } catch {
    return false;
  }
}
