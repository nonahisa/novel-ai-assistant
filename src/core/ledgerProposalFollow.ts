import * as vscode from "vscode";
import * as path from "./paths";
import { atomicWriteFile } from "./atomicWrite";
import { isFileNotFound } from "./fsErrors";
import { renumberChapterSet, renumberForeshadow, type EpisodeShift, type RemovedEpisodePaths } from "./episodeRenumber";
import { logFailure } from "./logger";
import { parseLedgerProposalFile, PENDING_LEDGER_DIR, type LedgerProposal } from "../models/ledgerProposal";
import { AIWRITER_DIR, type WorkEntry } from "../models/types";

/**
 * 外部AIが置いた、まだ採っていない案（`.aiwriter/pending-ledger/`）の指し先を、話の付け替えに合わせる（設計書6.67.3）。
 *
 * 付け替えないと、差し込んだあとで作者が［採用］を押したとき、章も伏線も**差し込んだ別の話**に付く。
 * 採るときの確かめ（置いたときの値との食い違い）は、行き先にまだ章が無ければ通ってしまう。
 *
 * - 直すのは話を指す欄だけで、知らない欄は残す（読んだ JSON の、その欄だけを書き換える）
 * - 読めない形の案には触らない（採れない案なので害が無い。直さない決まり）
 *
 * @returns 付け替えた案の数と、書けなかった案（ファイル名と訳）
 */
export async function followPendingLedgerProposals(
  work: WorkEntry,
  moves: ReadonlyMap<string, string>,
  shift: EpisodeShift | undefined,
  removed?: RemovedEpisodePaths
): Promise<{ changed: number; failures: Array<{ file: string; error: unknown }> }> {
  const directory = path.join(work.folderPath, AIWRITER_DIR, PENDING_LEDGER_DIR);
  let entries: Array<[string, vscode.FileType]>;
  try {
    entries = await vscode.workspace.fs.readDirectory(path.toUri(directory));
  } catch (error) {
    if (isFileNotFound(error)) return { changed: 0, failures: [] };
    return { changed: 0, failures: [{ file: PENDING_LEDGER_DIR, error }] };
  }
  let changed = 0;
  const failures: Array<{ file: string; error: unknown }> = [];
  for (const [name, type] of entries) {
    if (type !== vscode.FileType.File || !name.endsWith(".json")) continue;
    const file = path.join(directory, name);
    try {
      const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(path.toUri(file)));
      let raw: { proposal: Record<string, unknown> };
      let proposal: LedgerProposal;
      try {
        raw = JSON.parse(text) as { proposal: Record<string, unknown> };
        proposal = parseLedgerProposalFile(raw).proposal;
      } catch (error) {
        logFailure("外部AIの案の話の付け替え（読めない案は、そのまま残す）", { 案: name, 詳細: String(error) });
        continue;
      }
      const patch = movedFields(proposal, moves, shift, removed);
      if (!patch) continue;
      const next = { ...raw, proposal: { ...raw.proposal, ...patch } };
      await atomicWriteFile(file, new TextEncoder().encode(`${JSON.stringify(next, null, 2)}\n`));
      changed++;
    } catch (error) {
      // 読む間に、別の窓で採られて消えた
      if (!isFileNotFound(error)) failures.push({ file: name, error });
    }
  }
  return { changed, failures };
}

/** 変わった欄だけ。変わらなければ undefined */
function movedFields(
  proposal: LedgerProposal,
  moves: ReadonlyMap<string, string>,
  shift: EpisodeShift | undefined,
  removed: RemovedEpisodePaths | undefined
): Record<string, unknown> | undefined {
  switch (proposal.type) {
    case "chapter": {
      // 台帳の章と同じ決まりで動かす。次の話が無い（最後の話を消した）ときは、そのまま残す
      const start = proposal.startEpisodePath;
      const result = renumberChapterSet([{ name: proposal.name, startEpisodePath: start }], moves, removed);
      const to = result.chapters[0]?.startEpisodePath;
      return to === undefined || to === start ? undefined : { startEpisodePath: to };
    }
    case "foreshadowAdd": {
      if (!shift) return undefined;
      const result = renumberForeshadow({ plantedChapter: proposal.plantedChapter, resolvedChapter: null }, shift);
      return result.changed === 0 ? undefined : { plantedChapter: result.record.plantedChapter };
    }
    case "foreshadowStatus": {
      if (!shift) return undefined;
      const result = renumberForeshadow({ plantedChapter: null, resolvedChapter: proposal.resolvedChapter }, shift);
      return result.changed === 0 ? undefined : { resolvedChapter: result.record.resolvedChapter };
    }
    // 予定の段と作品情報は、話を指さない
    case "scheduleStep":
    case "postingInfo":
    case "workCompletion":
      return undefined;
  }
}
