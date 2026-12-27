import type * as vscode from "vscode";
import type { SelectedWork } from "../core/selectedWork";
import type { TreeNode, WorkNode } from "./workTree";

/**
 * 作品一覧の行の選択と、選んだ作品（`core/selectedWork.ts`）をつなぐ（設計書6.124.5）。
 *
 * - 作品の行を選ぶと、選んだ作品になる。話や設定資料の行では替えない（話は開いた
 *   ファイルが前に出たときに替わる）
 * - ほかの所で作品が替わったら、行の選択もそちらへ移す。VS Code は**すでに選ばれて
 *   いる行を押しても知らせを出さない**ので、前の作品の行が光ったまま残ると、その行を
 *   押しても作品が替わらない
 */
export interface WorkTreeSelectionDeps {
  view: Pick<
    vscode.TreeView<TreeNode>,
    "visible" | "selection" | "reveal" | "onDidChangeSelection" | "onDidChangeVisibility"
  >;
  /** 一覧に出ている作品の行。まだ読み終えていなければ undefined */
  workRow(workId: string): WorkNode | undefined;
  selected: Pick<SelectedWork<{ id: string }>, "id" | "has" | "select" | "onDidChange">;
  /** 作者が行を押した（こちらから移した行では呼ばない） */
  picked?(): void;
}

function workIdOf(node: TreeNode): string | undefined {
  // 「ほかの機械の作品」の行も work を持つが、この機械の作品ではない
  return "work" in node && "id" in node.work ? node.work.id : undefined;
}

export function linkWorkTreeSelection(deps: WorkTreeSelectionDeps): {
  dispose(): void;
} {
  const { view, selected } = deps;
  /**
   * こちらから移した行。その知らせは、作者が押したものとして受け取らない。
   * 続けて作品を替えたとき、遅れて届いた1つ前の知らせで前の作品へ戻ってしまう
   */
  const moving = new Set<string>();

  const follow = (): void => {
    const id = selected.id();
    if (id === undefined || !view.visible) return;
    // 何も選ばれていなければ、どの行を押しても知らせが来るので触らない。
    // 同じ作品の中の行（話など）が選ばれていれば、作者の見ている行を動かさない
    if (view.selection.length === 0) return;
    if (view.selection.some((node) => workIdOf(node) === id)) return;
    const row = deps.workRow(id);
    if (!row) return;
    moving.add(id);
    const done = (): void => void moving.delete(id);
    // 行へ移せなくても作品は替わっている。止めない
    Promise.resolve(
      view.reveal(row, { select: true, focus: false, expand: false })
    ).then(done, done);
  };

  const subscriptions = [
    view.onDidChangeSelection((event) => {
      const row = event.selection.find(
        (node): node is WorkNode => node.type === "work"
      );
      if (!row) {
        if (event.selection.length > 0) deps.picked?.();
        return;
      }
      if (moving.delete(row.work.id)) {
        // 移している間に、もう一度替わっていたら追い直す
        follow();
        return;
      }
      deps.picked?.();
      if (selected.has(row.work.id)) selected.select(row.work.id);
    }),
    view.onDidChangeVisibility(() => follow()),
    selected.onDidChange(() => follow()),
  ];
  return {
    dispose: () => {
      for (const one of subscriptions) one.dispose();
    },
  };
}
