import { LEARNING_DIRECTORY } from "./imeWorkLearningPaths";

/**
 * 拡張機能が勝手に書き換えるので、同期の件数に数えないもの（設計書5.5.13）。
 *
 * **執筆量の記録は、保存のたびに書き換わる。** 端末ごとに1ファイル持ち、
 * 同期もする（複数のPCで書いた量を合算するため）。だが**作者が何も
 * していなくても必ず変わる**ので、これを数えると、
 *
 * - 記録して送信した直後から、また「1件の変更」と出る
 * - **常に1件出ているので、本当に原稿を書いた1件と見分けが付かない**
 *
 * 作者の指摘（2026-08-24）：「GitHubと同期しても常に1件同期が残る」。
 *
 * **数えないだけで、記録からは外さない。** 送るものには入るので、
 * 執筆量は今までどおり別の環境へ同期される。
 *
 * GitHub（`git.ts`）と Google ドライブ（`driveWorkSync.ts`）が同じものを使う。
 * 写しを置いていたころ、ドライブの知らせだけが記録まで数えていた（2026-12-10）。
 *
 * **学習した文字変換の記録（`.aiwriter/ime/`）も数えない**（設計書5.5.23）。こちらは記録にも入れない
 * ——`commitAll` が外し、送信のあとに名指しした分だけが出る。
 */
export const AUTO_WRITTEN_PATHS = [".aiwriter/stats/", LEARNING_DIRECTORY] as const;

/** パス（または git の1行）が、件数に数えないものを指しているか。区切りは `/` で渡す */
export function mentionsAutoWrittenPath(text: string): boolean {
  return AUTO_WRITTEN_PATHS.some((target) => text.includes(target));
}
