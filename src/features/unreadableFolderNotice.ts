import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { workLog } from "../core/logger";
import { setUnreadableFolderListener, type UnreadableFolderEvent } from "../core/scanner";
import { unreadableFolderNotice } from "../core/unreadableFolders";

/**
 * 走査が読めなかったフォルダーを、作者に知らせる（設計書5.4.1）。
 *
 * **知らせは走査の側から1か所で出す。** 走査を呼ぶ所は90か所ほどあり、1つずつに書くと必ず書き漏らす。
 *
 * - 画面や裏の走査：同じ場所では1度だけ。保存のたびに走査が回るので、毎回出すと書く手を止める。
 *   読めるようになったら忘れ、また読めなくなったら知らせる
 * - 作者が押した操作（`announce`）：毎回。欠けたまま「検知が済みました」と出るのを、そのつど分かるようにする。
 *   1つの操作の中で走査が2度回っても、知らせは1つ
 */

/** 1つの操作の中の走査とみなす間（ミリ秒）。確認の窓で保存してから読み直す回がある */
const SAME_RUN_MS = 10_000;

export interface UnreadableFolderNotifierDeps {
  readonly show: (message: string) => void;
  readonly log: (work: WorkEntry, folder: string, reason: string) => void;
  readonly now: () => number;
}

/** 知らせるかを決める（試験で時計と出し先を差し替えられるように、`vscode` から分ける） */
export function createUnreadableFolderNotifier(
  deps: UnreadableFolderNotifierDeps
): (event: UnreadableFolderEvent) => void {
  /** 作品ごとの、いま読めないと分かっている場所と、最後に知らせた時刻 */
  const known = new Map<string, { folders: Set<string>; shownAt: number }>();
  return ({ work, folders, announce }) => {
    if (folders.length === 0) {
      known.delete(work.id);
      return;
    }
    const before = known.get(work.id);
    const paths = folders.map((entry) => entry.path);
    const fresh = folders.filter((entry) => !before?.folders.has(entry.path));
    for (const entry of fresh) deps.log(work, entry.path, entry.reason);
    const again = announce && deps.now() - (before?.shownAt ?? -Infinity) >= SAME_RUN_MS;
    const show = fresh.length > 0 || again;
    known.set(work.id, {
      folders: new Set(paths),
      shownAt: show ? deps.now() : (before?.shownAt ?? -Infinity),
    });
    if (show) deps.show(unreadableFolderNotice(work, paths, announce));
  };
}

export function registerUnreadableFolderNotice(): vscode.Disposable {
  setUnreadableFolderListener(
    createUnreadableFolderNotifier({
      show: (message) => void vscode.window.showWarningMessage(message),
      log: (work, folder, reason) =>
        workLog(work.folderPath).failure("走査：本文のフォルダーを読めなかった", {
          作品: work.title,
          フォルダー: folder,
          内容: reason,
        }),
      now: () => Date.now(),
    })
  );
  return { dispose: () => setUnreadableFolderListener(undefined) };
}
