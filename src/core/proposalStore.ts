import * as vscode from "vscode";
import * as path from "./paths";
import type { WorkEntry } from "../models/types";
import { runSerialized } from "./ledgerQueue";
import { mergeProposalJsonl } from "./editingRepo";
import { workPaths } from "./workRegistry";
import { notifyWorkRecordWritten } from "./workRecordSignal";
import {
  resolveProposals,
  type Proposal,
  type ProposalDecision,
  type ProposalLine,
  type ProposalView,
} from "../models/proposal";
import { appendJsonlBytes } from "./jsonlAppend";
import { readLedgerBytes, readLedgerText } from "./ledgerRead";
import {
  PROPOSAL_DIRECTORY,
  PROPOSAL_FILE,
  decisionLinesOf,
  parseProposalLines,
  proposalLinesOf,
  withFreeId,
} from "./proposalLines";

/**
 * 編集部からの提案の置き場（設計書5.6）。
 *
 * `.aiwriter/proposals/proposals.jsonl`。**同期される**
 * （`.gitignore` で外れているのは `cache/` と `logs/` だけ）。
 *
 * **1行1件の追記だけ。** 編集履歴と同じ理由である。
 *
 * - 追記どうしなら git がそのまま繋げられることが多い
 * - 競合しても、両方の行を残せば正しい状態になる
 *
 * **提案そのものを書き換えない。** 承認も却下も、それを指す行を足す。
 * 書き換える作りにすると、編集部と作者が同時に触ったときに
 * **どちらかの記録が消える。**
 */

export class ProposalStore {
  constructor(private readonly work: WorkEntry) {}

  private get filePath(): string {
    return path.join(
      workPaths(this.work).aiwriter,
      PROPOSAL_DIRECTORY,
      PROPOSAL_FILE
    );
  }

  /**
   * 提案を足す。既に同じ番号があっても足す（読むときに1つへ畳む）。
   *
   * 別の所への提案が番号を使っていれば、ここで別の番号にする（`withFreeId`）。**追記と同じ鎖の中で
   * 台帳を読む**——続けて2件置いたとき、どちらも相手の無い台帳を見て同じ番号になるのを防ぐ
   */
  async propose(proposals: Proposal[]): Promise<void> {
    await runSerialized(this.filePath, async () => {
      const known = await this.loadOrThrow();
      const settled: Proposal[] = [];
      for (const proposal of proposals) {
        const next = withFreeId(known, proposal);
        settled.push(next);
        if (!known.some((view) => view.id === next.id)) known.push({ ...next, status: "pending" });
      }
      await this.appendLinesNow(proposalLinesOf(settled));
    });
  }

  /** 承認・却下を足す。**提案そのものは書き換えない** */
  async decide(decisions: ProposalDecision[]): Promise<void> {
    await this.appendLines(decisionLinesOf(decisions));
  }

  /** いまの状態。無ければ空、**読めなければ投げる**（「提案は無い」と読むと困る所のため） */
  async loadOrThrow(): Promise<ProposalView[]> {
    return resolveProposals(parseProposalLines(await readLedgerText(this.filePath)));
  }

  /** いまの状態。未決が先に並ぶ。**無い・読めないなら空**（並べるだけの所のため） */
  async load(): Promise<ProposalView[]> {
    try {
      const bytes = await vscode.workspace.fs.readFile(
        path.toUri(this.filePath)
      );
      return resolveProposals(parseProposalLines(new TextDecoder().decode(bytes)));
    } catch {
      return [];
    }
  }

  /**
   * 未決の件数。**読めなければ投げる**——0件と読むと、採否を決め終えたことにして編集者へ送り返す
   */
  async pendingCount(): Promise<number> {
    return (await this.loadOrThrow()).filter((entry) => entry.status === "pending")
      .length;
  }

  /**
   * 編集部から届いた台帳の行を混ぜる。**追記の鎖に通す**（`appendLines` と同じ鎖）。
   *
   * 取り込みと採否の書き込みが重なると、後から書いたほうが先の行を巻き戻して
   * 行が消える。ここで鎖に載せて1本ずつ通す。足した行数を返す。
   */
  async mergeIncoming(incoming: string): Promise<number> {
    const target = this.filePath;
    return runSerialized(target, async () => {
      const uri = path.toUri(target);
      const existing = await readLedgerText(target);
      const merged = mergeProposalJsonl(existing, incoming);
      if (merged.text.length === 0) return 0;
      if (merged.added === 0 && merged.text === existing) return 0;
      await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(merged.text));
      notifyWorkRecordWritten(target);
      return merged.added;
    });
  }

  private appendLines(lines: ProposalLine[]): Promise<void> {
    return runSerialized(this.filePath, () => this.appendLinesNow(lines));
  }

  private async appendLinesNow(lines: ProposalLine[]): Promise<void> {
    if (lines.length === 0) return;
    const target = this.filePath;
    await vscode.workspace.fs.createDirectory(
      path.toUri(path.dirname(target))
    );
    const uri = path.toUri(target);
    const existing = await readLedgerBytes(target);
    await vscode.workspace.fs.writeFile(uri, appendJsonlBytes(existing, lines));
    // 提案や採否の行が増えたら、タイムラインの欄をすぐ読み直させる（保存の知らせは来ない）
    notifyWorkRecordWritten(target);
  }
}

/*
  行の読み方（`parseProposalLines`）と足す行の作り方は `core/proposalLines.ts` に在る（1.14.6）。
  モバイル版が同じ決まりで台帳を読み書きするため、`vscode` に触らない側へ移した。
  これまでどおりここからも使える
*/
export { parseProposalLines };
