import * as vscode from "vscode";
import { isEditorMode } from "../core/actorContext";
import type { GitCommandRunner } from "../core/git";
import { logStep } from "../core/logger";
import { isStoryPath } from "../core/massDelete";
import { parkStrandedAutostash } from "../core/strandedAutostash";
import { whenNoticePicked } from "../views/notify";

/** 知らせに並べる話の数 */
const SHOWN = 3;
/** VS Code の Git の「スタッシュの表示...」。退避の中身を、話ごとに今の版と並べて見られる */
const SHOW_STASH_COMMAND = "git.stashView";
const SHOW_STASH = "退避の文を見る";

/**
 * 取り残された書きかけ（`core/strandedAutostash.ts`）を退避の一覧へ移し、話が入っていれば1度だけ知らせる。
 *
 * **git に記録・取り込みを頼む前に必ず呼ぶ。** 残したまま進むと、git が古い書きかけを原稿へ当て直す。
 * 移したあとは残っていないので、知らせは自然に1回になる。勝手に原稿へ戻さず、退避も消さない。
 * 知らせの答えは待たない（同期の旗の中から呼ばれる）
 */
export async function parkStrandedDraft(
  cwd: string,
  run: GitCommandRunner,
  options: { /** 編集者へ渡す写し。中身は作品から作り直せるので、ログだけに残す */ quiet?: boolean } = {}
): Promise<void> {
  const parked = await parkStrandedAutostash(cwd, run);
  if (!parked) return;
  logStep(
    `前の取り込みが途中で止まり、原稿に戻せなかった書きかけを、git の退避（スタッシュ）の一覧へ移した` +
      `（${parked.files.join("、") || "いまの原稿と同じ中身"}）`
  );
  const stories = parked.files.filter(isStoryPath);
  if (stories.length === 0 || options.quiet || isEditorMode()) return;
  const names = stories.slice(0, SHOWN).map((one) => one.slice(one.lastIndexOf("/") + 1).replace(/\.(txt|md)$/i, ""));
  whenNoticePicked(
    vscode.window.showWarningMessage(
      "前の同期が途中で止まったとき、原稿に戻せなかった書きかけがありました" +
        `（${names.join("、")}${stories.length > SHOWN ? ` ほか${stories.length - SHOWN}話` : ""}）。` +
        "消えていません。git の退避（スタッシュ）に残してあり、いまの原稿は変えていません。",
      SHOW_STASH
    ),
    async (picked) => {
      if (picked === SHOW_STASH) await vscode.commands.executeCommand(SHOW_STASH_COMMAND);
    },
    { label: "取り残された書きかけの案内" }
  );
}
