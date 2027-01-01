import * as vscode from "vscode";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import { workPaths } from "../core/workRegistry";
import {
  EXTERNAL_ACCESS_DIRECTORY,
  EXTERNAL_ACCESS_FILE,
  parseExternalAccessLog,
  pendingExternalAccessKnocks,
  type ExternalAccessKnock,
  type ExternalAccessEntry,
} from "../core/externalAccessLog";
import { askAboutKnock } from "./externalAccessPermission";
import { ExternalAccessPermissionStore } from "../core/externalAccessPermissionStore";
import { isToolAllowed } from "../core/externalAccessPermission";
import { verifiedState } from "../core/verifiedMemento";

/**
 * 外部AIのノックを見つけて、その場で作者に尋ねる（設計書6.87.14）。
 *
 * **作者の指示（2026-09-16）**：「MCP承認を検知した場合は、拡張機能の
 * 画面上にポップアップさせてください」。
 *
 * ## なぜ見張る形なのか
 *
 * **MCPサーバーは別プロセスで、VS Code が起動していなくても動く**（6.87.8）。
 * だからサーバーの側から画面を出すことはできない。サーバーは断って記録へ
 * 1行書き、**拡張機能がその記録を見張って知らせる。**
 *
 * **閉じている間のノックも取りこぼさない。** 起動したときに一度読むので、
 * VS Code を開いていなかった間に来たものも、次に開いたときに出る。
 *
 * ## 知らせるのは「断った回」だけ
 *
 * 許可済みの呼び出しまでポップアップにすると、作者は**画面を閉じることを
 * 覚えてしまう**——そして本当に知らせたい回まで閉じられる。許可済みの
 * 記録は編集履歴の画面で見られるので、そちらに任せる。
 *
 * ## 同じノックで何度も呼ばない
 *
 * 外部AIは同じ道具を続けて呼ぶ（チャンクごとに1回）。全部に出すと
 * **数十回のポップアップ**になるので、**接続元と道具の組ごとに1回**へ畳む。
 * どこまで知らせたかは `globalState`（VS Code の持ち物。同期しない）に持つ
 * ——**この機械で知らせたかどうか**の話なので、作品と一緒に持ち運ばない。
 *
 * ## 答えの出たノックは出さない（2026-09-24）
 *
 * 窓Aで許可したノックが、あとで開いた窓Bでもう一度出た。**覚えに頼るだけ
 * では足りない**ので、答えを3つの所から拾う——①覚え（この機械で見せた
 * 時刻）②許可の印（いまその道具が通るか）③記録（そのノックより後に
 * 同じ組が通った回があるか。別の機械で許可した分もここに届く）。
 * 覚えは**モーダルに答えた直後**に書く（そのあとの知らせを待たない）。
 */

/** どこまで知らせたかの覚え。作品の場所ごとに、最後に見た時刻を持つ */
const SEEN_KEY = "novelai.externalAccess.lastKnockAt";

export class ExternalAccessWatcher {
  private readonly watchers: vscode.FileSystemWatcher[] = [];
  /** いま尋ねている最中か。**重ねて出さない**（モーダルが積み上がる） */
  private asking = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly works: () => readonly WorkEntry[],
    private readonly onChanged: () => void
  ) {}

  /**
   * 見張りを始める。
   *
   * **作品が増減したら呼び直す**（`refresh`）。台帳に無い作品の記録は
   * 見に行かない——どの作品か分からないものは、作者にも知らせようがない。
   */
  refresh(): void {
    this.dispose();
    for (const work of this.works()) {
      const pattern = new vscode.RelativePattern(
        path.toUri(
          path.join(workPaths(work).aiwriter, EXTERNAL_ACCESS_DIRECTORY)
        ),
        EXTERNAL_ACCESS_FILE
      );
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      const check = (): void => void this.check(work);
      watcher.onDidCreate(check);
      watcher.onDidChange(check);
      this.watchers.push(watcher);
      // **起動したときに一度読む。** 閉じている間のノックを取りこぼさない
      void this.check(work);
    }
  }

  dispose(): void {
    for (const watcher of this.watchers.splice(0)) watcher.dispose();
  }

  private async check(work: WorkEntry): Promise<void> {
    if (this.asking) return;
    this.asking = true;
    try {
      const unseen = await this.unseenKnocks(work);
      if (unseen.length === 0) return;
      /*
        **いまの許可の印で、もう通る道具は尋ねない**（2026-09-24、窓Bが
        処理済みのノックを出し直した件）。窓Aで許可したあとに開いた窓でも、
        覚え（`globalState`）が何かの理由で残っていなくても、**印を見れば
        答えは出ている**。許可済みの道具に「断りました」と出すと、作者は
        許可が効いていないと読む。
      */
      const permission = await new ExternalAccessPermissionStore(work).load();
      const knocks = unseen.filter(
        (knock) => !isToolAllowed(permission, knock.client, knock.key)
      );
      if (knocks.length === 0) {
        await this.remember(work, unseen[0].at);
        return;
      }

      /*
        **いちばん新しいものを1件出す。** 続けて呼ばれたぶんは、
        接続元と道具が同じなら同じ判断になるので、まとめて1回尋ねる。
      */
      const latest = knocks[0];
      const others = knocks.length - 1;
      const decided = await askAboutKnock(work, latest);
      if (others > 0) {
        void vscode.window.setStatusBarMessage(
          `$(shield) ほかに ${others} 件のノックがありました（編集履歴で確認できます）`,
          8_000
        );
      }
      // **決めても決めなくても、見たことは覚える。** 覚えないと、
      // ファイルが変わるたびに同じノックで尋ね続けることになる。
      // 覚えるのは許可済みで飛ばした分も含めた、いちばん新しい時刻
      await this.remember(work, unseen[0].at);
      if (decided) this.onChanged();
    } finally {
      this.asking = false;
    }
  }

  /** まだ知らせていないノックを、新しい順に返す（絞り方は core に置いた） */
  private async unseenKnocks(work: WorkEntry): Promise<ExternalAccessKnock[]> {
    return pendingExternalAccessKnocks(
      await this.readLog(work),
      this.seenAt(work)
    );
  }

  private async readLog(work: WorkEntry): Promise<ExternalAccessEntry[]> {
    const target = path.join(
      workPaths(work).aiwriter,
      EXTERNAL_ACCESS_DIRECTORY,
      EXTERNAL_ACCESS_FILE
    );
    try {
      const bytes = await vscode.workspace.fs.readFile(path.toUri(target));
      return parseExternalAccessLog(new TextDecoder().decode(bytes));
    } catch {
      // 記録がまだ無い（＝ノックされていない）
      return [];
    }
  }

  private seenAt(work: WorkEntry): string {
    const seen = this.context.globalState.get<Record<string, string>>(SEEN_KEY);
    return seen?.[work.folderPath] ?? "";
  }

  /**
   * **確かめて書き、その作品の分だけを当てる**（設計書5.7.8）。消えると、
   * 一度答えたノックをもう一度尋ねることになる
   */
  private async remember(work: WorkEntry, at: string): Promise<void> {
    await verifiedState(this.context.globalState).patch<Record<string, string>>(
      SEEN_KEY,
      {},
      (seen) => ({ ...(seen ?? {}), [work.folderPath]: at })
    );
  }
}
