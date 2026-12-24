import * as vscode from "vscode";
import * as path from "./paths";
import { isNotFound } from "./fileRead";

/**
 * 承認待ちのファイルを1つ片づける（人物・人物以外・移す案で同じもの）。
 *
 * **片づいたか（いま無いか）を返す。** 消せなくても次の一覧に残るだけだが、
 * 「片付けました」「見送りました」と言うかどうかは、これを見て決める（2026-12-24）。
 */
export async function discardPendingFile(filePath: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.delete(path.toUri(filePath));
    return true;
  } catch (error) {
    return isNotFound(error);
  }
}
