import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { atomicWriteFile } from "./atomicWrite";
import * as path from "./paths";
import { EMPTY_WORLD_GROUP_DRAFT, parseWorldGroupDraft, type WorldGroupDraft } from "./worldGrouping";
import { workPaths } from "./workRegistry";

/**
 * 世界観のまとまりの案の置き場（`.aiwriter/cache/world_groups.json`。設計書6.5.14）。
 *
 * 100組を超えることがあり、作者が見るのは後日になりうるので、画面を閉じても残す。
 * 作り直せる案なので、読めなければ空として扱い、回復先への退避は持たない（チャンクキャッシュと同じ）
 */
function draftPath(work: WorkEntry): string {
  return path.join(workPaths(work).aiwriter, "cache", "world_groups.json");
}

export async function readWorldGroupDraft(work: WorkEntry): Promise<WorldGroupDraft> {
  try {
    const bytes = await vscode.workspace.fs.readFile(path.toUri(draftPath(work)));
    return parseWorldGroupDraft(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return EMPTY_WORLD_GROUP_DRAFT;
  }
}

export async function writeWorldGroupDraft(work: WorkEntry, draft: WorldGroupDraft): Promise<void> {
  const file = draftPath(work);
  await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(file)));
  await atomicWriteFile(file, new TextEncoder().encode(`${JSON.stringify(draft, null, 1)}\n`));
}
