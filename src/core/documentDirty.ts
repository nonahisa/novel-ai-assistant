import * as vscode from "vscode";
import * as path from "./paths";

/**
 * 開いている文書に、保存していない変更が**本当に**残っていないか（設計書6.25.9）。
 *
 * **`document.isDirty` だけでは足りない。** VS Code は書き終わりの知らせで、拡張機能の側の
 * 印を無条件で下ろす。書いている途中に字が入ると、本体の文書は未保存（タブの●）のままなのに
 * `isDirty` は false になり、次に何か打つまで戻らない。それを見て「未保存は無い」と決めると、
 * ファイルへ書いて読み直したときに、まだファイルに無い字を捨てる。
 *
 * タブの印（`Tab.isDirty`）は本体の状態を映すので、どちらかが立っていれば未保存とみなす。
 * 自動保存を短くしている間はタブの印が出ないことがあるが、そのときは自動保存がすぐ書く。
 */
export function hasUnsavedEdits(document: vscode.TextDocument): boolean {
  return document.isDirty || hasDirtyTab(path.fromUri(document.uri));
}

function hasDirtyTab(filePath: string): boolean {
  try {
    return vscode.window.tabGroups.all.some((group) =>
      group.tabs.some((tab) => {
        if (!tab.isDirty) return false;
        // 素のエディターと原稿エディター（テキスト型のカスタムエディター）は `uri`、差分の画面は
        // `modified` に文書の場所を持つ。原稿エディターでも、文書は同じもの
        const input = tab.input as { uri?: vscode.Uri; modified?: vscode.Uri } | undefined;
        const uri = input?.uri ?? input?.modified;
        return uri !== undefined && path.isSamePath(path.fromUri(uri), filePath);
      })
    );
  } catch {
    // タブを読めない環境（試験の代役など）では、文書の印だけで決める
    return false;
  }
}
