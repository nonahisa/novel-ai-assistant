import * as vscode from "vscode";
import * as path from "../core/paths";
import type { EpisodeFile, WorkEntry, WorkStats } from "../models/types";
import type {
  DailyStat,
  FileCountMap,
  WritingMeasurement,
} from "../models/writingStats";
import { logFailure, useLogFile, workLog } from "../core/logger";
import {
  COUNT_RULE,
  currentStreak,
  fileCountKey,
  fileNetOn,
  mergeDailyStats,
  monthKey,
  progressAgainstGoal,
  statsDayKey,
  sumRange,
  type GoalProgress,
} from "../core/writingStats";
import { WritingStatsStore } from "../core/writingStatsStore";
import { describeWrittenAmount } from "../core/writingAmountText";
import { formatCount } from "../core/charCount";
import { OpenDayGate } from "../core/writingOpenGate";

/**
 * 執筆量の記録係（設計書6.3）。
 *
 * 保存のたびに作品全体の字数を測り、前回との差をその日の執筆量として積む。
 * 走査そのものは作品一覧の走査結果を借りる（`statsFor`）ので、
 * 1回の保存でファイルを2度読むことはない。
 *
 * **記録に失敗しても執筆は止めない。** 統計は失われても原稿は無事なので、
 * 画面には出さずログにだけ残す。
 */
/**
 * 走査の結果。**話ごとの文字数まで受け取る**（作者の指示、2026-08-29
 * 「記録の持ち方を細かくして」）。
 *
 * 集計だけでは「どのファイルで書いたか」が分からない。走査は既に話ごとの
 * 文字数を数えている（`scanner.ts`）ので、**測り直さずにそれを借りる。**
 */
export interface WorkScan {
  stats: WorkStats;
  episodes: readonly EpisodeFile[];
}

/**
 * ファイル別の記録の鍵（作品フォルダーからの相対パス）。
 *
 * **記録する側と読む側で、必ずこれを通す。** 以前は両側が
 * `path.relative()` を直に呼んでおり、ブラウザ版（`vscode-vfs://`）で
 * 鍵が食い違って**「今日 +0字」から動かなかった。**
 *
 * - 記録する側（`toMeasurement`）は、走査が返す `episode.filePath`
 *   ——ファイル名は**生のまま**（`本文/第1話.md`）
 * - 読む側（`todayFileCount`）は `paths.fromUri(document.uri)`
 *   ——非 `file:` では `uri.toString()` になり、日本語が
 *   **百分率符号化される**（`%E6%9C%AC%E6%96%87/...`）
 *
 * そこで**符号を解いてから**相対パスにする。手元のファイル（`file:`）は
 * 符号化されていないので、鍵の文字列はこれまでと変わらない
 * （既にある記録と食い違わせない）。
 *
 * @param filePath 作品の中のファイル。絶対パスかURIの文字列
 */
export function fileCountKeyFor(work: WorkEntry, filePath: string): string {
  return fileCountKey(
    path.relative(decodePathEscapes(work.folderPath), decodePathEscapes(filePath))
  );
}

/**
 * 道に入った百分率符号を解く。
 *
 * **解けなければ、そのまま返す。** `%` を含むだけのファイル名
 * （`50%OFF.txt`）で `decodeURIComponent` は例外を投げる。
 * 鍵が作れないより、符号化されたままの鍵のほうがましである
 * （少なくとも記録側と読む側で同じ結果になる）。
 */
function decodePathEscapes(location: string): string {
  if (!location.includes("%")) return location;
  try {
    return decodeURIComponent(location);
  } catch {
    return location;
  }
}

export class WritingProgressTracker {
  /** 作品ごとの直近の集計。ステータスバーが毎回ファイルを読まないために持つ */
  private readonly cache = new Map<string, WritingSummary>();

  /** 記録・基準の置き直し・開いたときの起点を、1列に並べて走らせる尾 */
  private tail: Promise<unknown> = Promise.resolve();
  /**
   * 取り込んだあとの基準の置き直しが済んでいない作品。**このまま記録すると、取り込んだ
   * 字を「今日書いた字」に数える**ので、次の記録の代わりに置き直す
   */
  private readonly awaitingRebaseline = new Set<string>();
  /** その日にもう起点を置いた話（開き直しで置き直さない） */
  private readonly openGate = new OpenDayGate();

  constructor(
    private readonly deviceId: string,
    private readonly statsFor: (work: WorkEntry) => Promise<WorkScan>
  ) {}

  /**
   * 同じ記録ファイルを読んで書く処理を、1つずつ走らせる。
   *
   * 話を開いた直後に保存が来ると、起点を置く処理と記録の処理が同じファイルを
   * 同時に読み書きして、片方の結果が消える。届いた順に並べれば、
   * 「開いたとき→保存」の順がそのまま守られる。
   */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * 話を開いたとき（VS Code が文書を開いたとき・日付が変わったとき）に呼ぶ。
   * その日にその話の起点がまだ無ければ、いまの字数を起点に置く
   * （作者の答え、2026-11-12）。置いても書いた量には数えない。
   *
   * 失敗しても執筆は止めない（ログにだけ残し、次に開いたとき置き直す）。
   */
  async noteOpened(work: WorkEntry, filePath: string): Promise<void> {
    if (!this.enabled()) return;
    const day = statsDayKey(new Date(), boundaryHour());
    const key = fileCountKeyFor(work, filePath);
    const gateKey = `${work.id}\u0000${key}`;
    if (!this.openGate.claim(gateKey, day)) return;
    await this.serial(async () => {
      try {
        const scan = await this.statsFor(work);
        await this.store(work).placeOpenBaseline(toMeasurement(work, scan), key);
        this.cache.delete(work.id);
      } catch (error) {
        this.openGate.release(gateKey);
        useLogFile(work.folderPath);
        logFailure("執筆量の起点を置けなかった", {
          作品: work.title,
          詳細: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  /** 設定で記録そのものを止められる。書いた量を残したくない作者もいる */
  private enabled(): boolean {
    return vscode.workspace
      .getConfiguration("novelai")
      .get<boolean>("stats.enabled", true);
  }

  /**
   * 保存されたときに呼ぶ。差があればその日の執筆量に積む。
   *
   * 何が起きたかを返す（目標の達成を祝うかの判断に使う。設計書6.3.8）。
   * 記録を止めている・記録に失敗したときは undefined。
   */
  async record(work: WorkEntry): Promise<RecordOutcome | undefined> {
    if (!this.enabled()) return undefined;
    return this.serial(() => this.recordNow(work));
  }

  private async recordNow(work: WorkEntry): Promise<RecordOutcome | undefined> {
    if (this.awaitingRebaseline.has(work.id)) {
      // この回に書いた字は数えない（取り込んだ字と見分けられない。水増しよりは軽い）
      await this.rebaselineNow(work);
      return undefined;
    }
    try {
      const scan = await this.statsFor(work);
      const result = await this.store(work).record(toMeasurement(work, scan), {
        boundaryHour: boundaryHour(),
      });
      // 記録が変わったので、次にステータスバーが必要としたときに読み直す
      this.cache.delete(work.id);
      return {
        // **数えた回で、しかも増えたときだけ「書いた」とする。** 取り込み
        // （ファイル数の変化）や削った保存で「目標に届いた」と祝わない
        wrote: result.counted && result.delta > 0,
        written: scan.stats.totals.net,
      };
    } catch (error) {
      // **記録の直前に書き先を向ける**（0.43.3 と同じ）
      useLogFile(work.folderPath);
      logFailure("執筆量の記録に失敗", {
        作品: work.title,
        詳細: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * 記録を付けずに基準だけ置き直す。
   *
   * 別の環境の変更を取り込んだ直後（git pull）に呼ぶ。取り込んだ量を
   * この環境で書いたことにすると、同じ文章を2台ぶん数えることになる。
   */
  async rebaseline(work: WorkEntry): Promise<void> {
    if (!this.enabled()) return;
    await this.serial(() => this.rebaselineNow(work));
  }

  /**
   * 話の名前が変わったとき、この話の今日の字数と起点を新しい名前へ移す（`renameStatsFiles`）。
   *
   * **書くのはこの端末の記録だけ。** もう1台の記録に書くと、向こうの保存とぶつかる（設計書5.5.6）。
   * 失敗しても改名は済んでいるので、投げずにログへ残す。
   */
  async followRenames(
    work: WorkEntry,
    renames: ReadonlyArray<{ fromPath: string; toPath: string }>,
    removedPath?: string
  ): Promise<void> {
    if (!this.enabled()) return;
    const moves = new Map(
      renames.map((one) => [fileCountKeyFor(work, one.fromPath), fileCountKeyFor(work, one.toPath)])
    );
    await this.serial(async () => {
      try {
        await this.store(work).renameFiles(
          moves,
          statsDayKey(new Date(), boundaryHour()),
          removedPath === undefined ? undefined : fileCountKeyFor(work, removedPath)
        );
        this.cache.delete(work.id);
      } catch (error) {
        workLog(work.folderPath).failure("執筆量の記録の名前の付け替えに失敗", {
          作品: work.title,
          詳細: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  private async rebaselineNow(work: WorkEntry): Promise<void> {
    this.awaitingRebaseline.add(work.id);
    try {
      const scan = await this.statsFor(work);
      await this.store(work).rebaseline(toMeasurement(work, scan));
      this.awaitingRebaseline.delete(work.id);
      this.cache.delete(work.id);
    } catch (error) {
      useLogFile(work.folderPath);
      logFailure("執筆量の基準の置き直しに失敗", {
        作品: work.title,
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** ステータスバー用の要約。読めなければ undefined */
  async summary(work: WorkEntry): Promise<WritingSummary | undefined> {
    if (!this.enabled()) return undefined;
    const today = statsDayKey(new Date(), boundaryHour());
    const cached = this.cache.get(work.id);
    if (cached && cached.today === today) return cached;

    try {
      const sets = await this.store(work).loadAll();
      const summary = summarize(mergeDailyStats(sets), today);
      this.cache.set(work.id, summary);
      return summary;
    } catch {
      // 統計が読めなくても文字数表示は続ける
      return undefined;
    }
  }

  /**
   * そのファイルで今日書いた純文字数（作者の指示、2026-08-29）。
   *
   * 原稿エディタの上の列に出す。**全端末ぶんを合算する**——同じ話を
   * ノートPCと自宅の両方で書いた日に、片方しか出ないのはおかしい
   * （合算するのは日ごとの記録と同じ流儀。設計書5.5.6）。
   *
   * 記録そのものを止めている作者には `undefined` を返す。0を返すと
   * 「今日は1字も書いていない」と読めてしまう。
   */
  async todayFileCount(
    work: WorkEntry,
    filePath: string
  ): Promise<number | undefined> {
    if (!this.enabled()) return undefined;
    try {
      const sets = await this.store(work).loadAll();
      const today = statsDayKey(new Date(), boundaryHour());
      // **鍵の作り方は記録する側と同じ関数を通す**（`fileCountKeyFor`）。
      // 別々に組み立てていたため、ブラウザ版では一致せず常に0だった
      return fileNetOn(mergeDailyStats(sets), today, fileCountKeyFor(work, filePath));
    } catch {
      // 統計が読めなくても本文の字数表示は続ける
      return undefined;
    }
  }

  invalidate(workId?: string): void {
    if (workId) {
      this.cache.delete(workId);
    } else {
      this.cache.clear();
    }
  }

  private store(work: WorkEntry): WritingStatsStore {
    return new WritingStatsStore(work, this.deviceId);
  }
}

/** 保存1回の記録の結果（設計書6.3.8） */
export interface RecordOutcome {
  /** 数えた回で、字数が増えたか */
  wrote: boolean;
  /** 保存した作品の、いまの純文字数 */
  written: number;
}

export interface WritingSummary {
  /** 集計した日（日付境界を適用済み） */
  today: string;
  todayProgress: GoalProgress;
  monthProgress: GoalProgress;
  /** 今月書いた日数 */
  monthActiveDays: number;
  streak: number;
}

/** 全端末ぶんを合算した記録から、今日・今月・連続日数をまとめる */
export function summarize(days: DailyStat[], today: string): WritingSummary {
  const month = monthKey(today);
  const todayTotal = sumRange(days, today, today);
  const monthTotal = sumRange(days, `${month}-01`, `${month}-31`);
  return {
    today,
    todayProgress: progressAgainstGoal(todayTotal.net, dailyGoal()),
    monthProgress: progressAgainstGoal(monthTotal.net, monthlyGoal()),
    monthActiveDays: monthTotal.activeDays,
    streak: currentStreak(days, today),
  };
}

/**
 * 走査の結果を、記録の入力へ。
 *
 * **内訳の鍵は作品フォルダーからの相対パス**にする。絶対パスだと、
 * 同じ作品を別の場所へ置いた環境（`C:\小説` と `~/novels`）で
 * 別のファイルとして数えられ、合算したときに二重になる。
 */
function toMeasurement(work: WorkEntry, scan: WorkScan): WritingMeasurement {
  const files: FileCountMap = {};
  for (const episode of scan.episodes) {
    // 競合を含む話は走査が0字として扱う（集計からも外れている）。
    // 内訳にも載せない——直った瞬間に「数万字書いた」ことになる
    if (episode.hasConflictMarkers) continue;
    const key = fileCountKeyFor(work, episode.filePath);
    files[key] = { net: episode.counts.net, gross: episode.counts.gross };
  }
  return {
    net: scan.stats.totals.net,
    gross: scan.stats.totals.gross,
    fileCount: scan.stats.fileCount,
    conflictedCount: scan.stats.conflictedCount,
    files,
    countRule: COUNT_RULE,
  };
}

export function boundaryHour(): number {
  return vscode.workspace
    .getConfiguration("novelai")
    .get<number>("stats.dayBoundaryHour", 4);
}

/** 今日の日付の鍵（一日の区切りの時刻 `boundaryHour` で切る）。公募の画面などが使う */
export function todayKey(): string {
  return statsDayKey(new Date(), boundaryHour());
}

export function weekStart(): number {
  const value = vscode.workspace
    .getConfiguration("novelai")
    .get<string>("stats.weekStart", "monday");
  return value === "sunday" ? 0 : 1;
}

export function dailyGoal(): number {
  return vscode.workspace
    .getConfiguration("novelai")
    .get<number>("stats.dailyGoal", 0);
}

export function monthlyGoal(): number {
  return vscode.workspace
    .getConfiguration("novelai")
    .get<number>("stats.monthlyGoal", 0);
}

/**
 * ステータスバーに出す一言。
 *
 * **目標が未設定なら「今日 +560字」だけにする。** 目標を設定していない作者に
 * 「0/0」のような意味のない数字を見せない。
 *
 * **削った日は「今日 削った 12字」**（作者の指定、2026-09-06）。
 * 言い方は `describeWrittenAmount` の1か所が持つ——執筆量パネルと
 * 食い違うと、同じ日の同じ数字が2通りに読める。
 */
export function describeStatusBarProgress(summary: WritingSummary): string {
  const { written, goal } = summary.todayProgress;
  if (goal <= 0) return `今日 ${describeWrittenAmount(written)}`;
  // 目標があるときは達成度（12/1,000字）を出す。**ここでも負の数は出さない**
  // ——目標に対してどれだけ書いたかを見る場所なので、削った日は
  // 「削った」と言ってから、そのままの目標を添える
  if (written < 0) {
    return `今日 ${describeWrittenAmount(written)}（目標 ${formatCount(
      goal
    )}字）`;
  }
  return `今日 ${formatCount(written)}/${formatCount(goal)}字`;
}
