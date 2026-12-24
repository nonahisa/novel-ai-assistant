import * as vscode from "vscode";
import * as path from "./paths";
import type { WorkEntry } from "../models/types";
import { readWorkConfig, workPaths } from "./workRegistry";
import {
  emptyTimeline,
  parseTimeline,
  TIMELINE_SCHEMA_VERSION,
  type Timeline,
} from "../models/timeline";
import {
  KeepingReplaceError,
  replaceKeepingRecovery,
  type KeepingReplaceResult,
} from "./atomicWrite";
import {
  externalChangeMessage,
  keepUnsavedCopy,
  snapshotOf,
  type ReadSnapshot,
} from "./readWriteGuard";

/**
 * 作中の時間（系統・時期・話との対応）の保存先。
 *
 * 作品ごとに1ファイル（`設定/timeline.json`）。
 * `設定/` に置くのは、作者が中身を読んで手で直せる場所であり、
 * Gitで共同作業者へも渡したい情報だからである
 * （`.aiwriter/` は拡張機能の管理領域なので置かない）。
 *
 * 追加項目の定義（`custom_fields.json`）と同じく分割しない。
 * 系統も時期もたかだか数十件で、別々の時期を同時に足して競合する状況は
 * 考えにくい。
 */

export const TIMELINE_FILE = "timeline.json";

export class TimelineStoreError extends Error {
  constructor(
    message: string,
    readonly recoveryPaths: string[] = [],
    readonly kind?: "modified_externally"
  ) {
    super(message);
    this.name = "TimelineStoreError";
  }
}

export class TimelineStore {
  /** 読んだときの控え（`readWriteGuard.ts`）。書く直前の照合に使う */
  private snapshot: ReadSnapshot;

  constructor(private readonly work: WorkEntry) {}

  private async filePath(): Promise<string> {
    const config = await readWorkConfig(this.work);
    return path.join(workPaths(this.work, config).settings, TIMELINE_FILE);
  }

  /**
   * 読み込む。ファイルが無ければ「系統なし」を返す。
   *
   * 系統なしは「すべてが本編1本」を意味する（`isCanonicalEpisode` を参照）。
   * 時間を設定していない作品でも、これまでどおり動く。
   *
   * **壊れていたら例外を投げる。** 空として扱って上書きすると、
   * 作者が組み立てた年表がまるごと消える。
   */
  async load(): Promise<Timeline> {
    const target = await this.filePath();
    // 読めなかったときに前の控えが残ると、読めなかったものを上書きしてしまう
    this.snapshot = undefined;
    let bytes: Uint8Array;
    try {
      bytes = await vscode.workspace.fs.readFile(path.toUri(target));
    } catch (error) {
      if (
        error instanceof vscode.FileSystemError &&
        error.code === "FileNotFound"
      ) {
        this.snapshot = null;
        return emptyTimeline();
      }
      throw error;
    }

    try {
      const parsed = parseTimeline(JSON.parse(new TextDecoder().decode(bytes)));
      this.snapshot = snapshotOf(bytes);
      return parsed;
    } catch (error) {
      throw new TimelineStoreError(
        `${TIMELINE_FILE} を読めませんでした: ${
          error instanceof Error ? error.message : String(error)
        }`,
        [target]
      );
    }
  }

  /**
   * 読めなければ「系統なし」として扱う。
   *
   * 表示だけの用途で使う。**ただし、この既定はすべてを本編扱いにする。**
   * IF編を本編に混ぜたくない処理（人物一覧・年表・設定資料の書き出し）では
   * この関数を使わず `load()` の失敗を作者に見せること。
   */
  async loadOrEmpty(): Promise<Timeline> {
    try {
      return await this.load();
    } catch {
      return emptyTimeline();
    }
  }

  /**
   * 保存する。
   *
   * 在るファイルの置き換えは、置き場に共通の口（`atomicWrite.ts` の `replaceKeepingRecovery`）を通す：
   * 読んだときのままかを照合し、前の中身を回復先へ**写して**から、1回の名前の変更で置く
   * （動かしてから作り直さない。間で止まると、ファイルが場所から無くなる）。
   *
   * 外で変わっていれば書かずに止め、組んだ年表を回復先へ控える。
   */
  async save(timeline: Timeline): Promise<void> {
    const target = await this.filePath();
    const body = JSON.stringify(
      {
        schemaVersion: TIMELINE_SCHEMA_VERSION,
        lines: timeline.lines,
        timepoints: timeline.timepoints,
        episodes: timeline.episodes,
      },
      null,
      2
    );
    const bytes = new TextEncoder().encode(`${body}\n`);

    await vscode.workspace.fs.createDirectory(
      path.toUri(path.dirname(target))
    );

    let written: KeepingReplaceResult;
    try {
      written = await replaceKeepingRecovery(target, bytes, this.snapshot);
    } catch (error) {
      if (!(error instanceof KeepingReplaceError)) throw error;
      throw new TimelineStoreError(error.messageFor(TIMELINE_FILE), error.pathsFor(target));
    }
    if (written.kind === "changed") {
      const unsavedCopy = await keepUnsavedCopy(target, bytes);
      throw new TimelineStoreError(
        externalChangeMessage({
          label: "年表（時期・系統）",
          fileLabel: `設定/${TIMELINE_FILE}`,
          change: written.change,
          unsavedCopy,
        }),
        unsavedCopy ? [target, unsavedCopy] : [target],
        "modified_externally"
      );
    }
    // 自分で書いた中身で覚え直す。覚え直さないと、続けての保存を外部変更と取り違える
    this.snapshot = snapshotOf(bytes);
  }
}
