import * as vscode from "vscode";
import { logStep } from "../core/logger";
import { isPickerOpen } from "./pickerFocus";

/** その画面が、いま打っている列の前のタブか（並べた列で隣に打っている間は false） */
export function isInFront(panel: Pick<vscode.WebviewPanel, "active">): boolean {
  try {
    return panel.active !== false;
  } catch {
    return false; // 閉じた画面
  }
}

/**
 * 画面の「前にいるか」（`frontFocusScript.ts` の `askFront`）に答える。**裏なのに焦点を持っていたら、
 * 前の画面へ返す**——返さないと、作者の打つ字が裏の画面に入り続ける。
 *
 * 前後は、問いより先に届いている（VS Code は、タブが替わった知らせを先に送り、便は順に届く）。
 * 選ぶ窓が出ている間は返さない（窓へ戻すのは `reclaimPickerFocus`）
 */
export function answerFront(
  panel: Pick<vscode.WebviewPanel, "active">,
  message: { holds?: unknown },
  post: (message: { type: "front"; on: boolean; answer: true }) => void,
  from: string
): void {
  const on = isInFront(panel);
  post({ type: "front", on, answer: true });
  if (on || message.holds !== true || isPickerOpen()) return;
  logStep(`裏に回っている${from}が焦点を取ったので、前の画面へ返しました`);
  void Promise.resolve(vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup")).catch((error: unknown) => {
    logStep(`前の画面へ焦点を返せませんでした: ${error instanceof Error ? error.message : String(error)}`);
  });
}
