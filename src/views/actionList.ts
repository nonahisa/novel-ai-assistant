/*
  操作の木（`ACTION_TREE`）と、`vscode` の要らない判断は `core/actionTree.ts` にある
  （外から呼ぶ相談が、製品と同じ「使い方の束」を組むため。設計書6.87.3）。
  画面は `views/mainMenuHtml.ts`、並びは `core/mainMenuModel.ts`。

  ここは出し直しだけ。画面側と試験の読み込み先を変えずに済ませるためで、写しではない。
*/
export * from "../core/actionTree";
