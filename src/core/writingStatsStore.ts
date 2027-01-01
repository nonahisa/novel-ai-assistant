import * as path from "./paths";
import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import type {
  DeviceWritingStats,
  WritingMeasurement,
} from "../models/writingStats";
import { atomicWriteFile } from "./atomicWrite";
import { isNotFound } from "./fileRead";
import { workPaths } from "./workRegistry";
import {
  emptyDeviceStats,
  placeOpenBaseline,
  recordMeasurement,
  rebaseline,
  renameStatsFiles,
  sameBaseline,
  shouldPersist,
  type RecordResult,
} from "./writingStats";
import {
  collectWritingStats,
  isNewerWritingStatsFile,
  isWritingStatsFileName,
  parseWritingStatsFile,
  WRITING_STATS_DIR,
} from "./writingStatsFiles";

/**
 * 執筆量の保存先（設計書5.5.6）。
 *
 * **端末ごとに1ファイル、読むときに合算する。** 1つのファイルを全環境で
 * 共有すると、2台で書いた瞬間に必ず競合する。書き込むのは自分の端末の
 * ファイルだけなので、構造上競合しない。最終編集環境の記録
 * （`sessionStore.ts`）と同じ形をそのまま使っている。
 *
 * このファイルは拡張機能だけが書く。作者が手で編集する設定JSONとは違い、
 * そのまま置き換えてよい（`atomicWriteFile` を引数無しで呼ぶ）。
 */

/** 記録の置き場。作品フォルダー内・同期対象（読み方と一緒に `writingStatsFiles.ts` が持つ） */
const STATS_DIR = WRITING_STATS_DIR;

export class WritingStatsStore {
  constructor(
    private readonly work: WorkEntry,
    private readonly deviceId: string
  ) {}

  private directory(): string {
    return path.join(workPaths(this.work).aiwriter, STATS_DIR);
  }

  private fileFor(deviceId: string): string {
    return path.join(this.directory(), `${deviceId}.json`);
  }

  /**
   * この環境の記録。**無ければ・壊れていれば**空の記録を返す。
   *
   * 読めなかっただけのとき（別のアプリが掴んでいる など）と、形の版が新しいときは投げる。
   * 空で返すと、次の保存がこの機械の日ごとの字数を全部消す（退避は無い）。書かずに
   * おけば、基準が前のままなので、次に読めたときの差に今回の分も入る。
   */
  async loadOwn(): Promise<DeviceWritingStats> {
    const filePath = this.fileFor(this.deviceId);
    let bytes: Uint8Array;
    try {
      bytes = await vscode.workspace.fs.readFile(path.toUri(filePath));
    } catch (error) {
      if (isNotFound(error)) return emptyDeviceStats(this.deviceId);
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`字数の記録を読み込めませんでした（書き直していません）: ${detail}`);
    }
    const text = new TextDecoder().decode(bytes);
    if (isNewerWritingStatsFile(text)) {
      throw new Error("字数の記録が、新しいバージョンの形です（書き直していません）");
    }
    return parseWritingStatsFile(text) ?? emptyDeviceStats(this.deviceId);
  }

  /**
   * 全端末の記録を読む。
   *
   * **壊れた記録は黙って捨てる。** 同期対象なので競合マーカーが混ざる
   * ことがあり、そこで例外を投げると統計が二度と開けなくなる。
   */
  async loadAll(): Promise<DeviceWritingStats[]> {
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(
        path.toUri(this.directory())
      );
    } catch {
      return [];
    }

    // 壊れた記録の捨て方と並び順は `collectWritingStats` の1か所が持つ
    // （MCP の読む口も同じ関数を通す。設計書6.87.24）
    const files: Array<{ name: string; text: string }> = [];
    for (const [name, type] of entries) {
      if (type !== vscode.FileType.File || !isWritingStatsFileName(name)) continue;
      const text = await this.readText(path.join(this.directory(), name));
      if (text !== undefined) files.push({ name, text });
    }
    return collectWritingStats(files);
  }

  /**
   * 今の作品の姿を測って記録する。
   *
   * 数えなかった場合でも基準が変わっていれば保存する。
   * 増減が無かった回だけは書かない（`shouldPersist` を参照）。
   */
  async record(
    measurement: WritingMeasurement,
    options: { at?: Date; boundaryHour?: number } = {}
  ): Promise<RecordResult> {
    const current = await this.loadOwn();
    const result = recordMeasurement(current, measurement, options);
    if (shouldPersist(result)) await this.save(result.stats);
    return result;
  }

  /**
   * 記録を付けずに基準だけ置き直す。
   *
   * 別の環境の変更を取り込んだ直後に使う。取り込んだ量をこの環境の
   * 執筆量として数えると、同じ文章を2台ぶん数えることになる。
   */
  async rebaseline(
    measurement: WritingMeasurement,
    at: Date = new Date()
  ): Promise<void> {
    const current = await this.loadOwn();
    const next = rebaseline(current, measurement, at);
    /*
      **中身が変わらないなら書かない**（作者の実機報告、2026-09-15。
      設計書5.5.8）。基準は字数が1文字も変わっていなくても**測った時刻**を
      持つので、そのまま保存すると同期のたびにファイルが変わる。

      変わればGitの差分になり、「1か所の更新」として記録・送信され、
      別の機械で取り込むとそこでも同じことが起きる——**止まらない循環**に
      なっていた。作者のリポジトリには、本文を1文字も触っていないのに
      「◯◯の執筆（13件）」というコミットが積み上がっていた。

      `record` の側は前から `shouldPersist` で同じ守りをしている。
      こちらにだけ無かった。
    */
    if (sameBaseline(current.baseline, next.baseline)) return;
    await this.save(next);
  }

  /**
   * 話を開いたときの字数を、その話の起点に置く（`placeOpenBaseline`）。
   * 中身が変わらないなら書かない（`rebaseline` と同じ理由。開くたびに
   * ファイルが変わると、書いていないのに同期の差分が出る）。
   */
  async placeOpenBaseline(
    measurement: WritingMeasurement,
    fileKey: string,
    at: Date = new Date()
  ): Promise<void> {
    const current = await this.loadOwn();
    const next = placeOpenBaseline(current, measurement, fileKey, at);
    if (sameBaseline(current.baseline, next.baseline)) return;
    await this.save(next);
  }

  /** 話の名前の変更に、内訳の鍵を合わせる（`renameStatsFiles`）。変わる所が無ければ書かない */
  async renameFiles(moves: ReadonlyMap<string, string>, today: string, removedKey?: string): Promise<void> {
    const current = await this.loadOwn();
    const next = renameStatsFiles(current, moves, today, removedKey);
    if (next !== current) await this.save(next);
  }

  private async save(stats: DeviceWritingStats): Promise<void> {
    await vscode.workspace.fs.createDirectory(
      path.toUri(this.directory())
    );
    await atomicWriteFile(
      this.fileFor(this.deviceId),
      new TextEncoder().encode(`${JSON.stringify(stats, null, 2)}\n`)
    );
  }

  private async readText(filePath: string): Promise<string | undefined> {
    try {
      const bytes = await vscode.workspace.fs.readFile(path.toUri(filePath));
      return new TextDecoder().decode(bytes);
    } catch {
      return undefined;
    }
  }
}
