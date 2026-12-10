import * as vscode from "vscode";
import * as path from "../core/paths";
import { currentCountMode, excludeRubyFromCount, pickCount } from "../core/countSettings";
import { countEpisodeChars } from "../core/episodeCharCount";
import { messageOf } from "../core/errorMessage";
import { workLog } from "../core/logger";
import { isPracticeFilePath, type PracticeKind } from "../core/practiceFile";
import { PracticeRecordStore } from "../core/practiceRecordStore";
import { readTextFile } from "../core/textFile";
import {
  canCountInTimeLate,
  findPracticeEntry,
  finishedPracticeCount,
  finishPracticePatch,
  patchPracticeEntry,
  practiceDeadline,
  withPracticeEntry,
  type PracticeBook,
  type PracticeEntry,
} from "../models/practiceRecord";
import { whenNoticePicked } from "../views/notify";

/**
 * 書いている最中の修行の1本を受け持つ係（設計書6.110.3・6.110.4）。
 *
 * - 原稿エディターの下の欄へ、残り時間のもとを渡す（`open`）
 * - 時間が来たときの字数を控える（`arm`。**画面には何も出さない**——下の欄の表示が変わるだけ）
 * - ［書き終える］で記録を閉じ、知らせを1つ出す（`finish`）
 *
 * 残り時間は始めた時刻から出す。再読み込みしても、記録から始めた時刻を引き直すので続きから出る。
 */

/** 千本ノックのコマンド。［もう1本］は、型と時間を同じにしてお題から始める */
export const PRACTICE_COMMAND = "novelai.practiceKnock";

export interface PracticeAgain {
  readonly kind: PracticeKind;
  readonly minutes: number;
}

/** コマンドの引数を読む。形が合わなければ undefined（メニューから押したのと同じ） */
export function practiceAgainOf(value: unknown): PracticeAgain | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { kind, minutes } = value as Record<string, unknown>;
  if (kind !== "opening" && kind !== "short") return undefined;
  return typeof minutes === "number" && minutes > 0 ? { kind, minutes } : undefined;
}

/**
 * 下の欄の残り時間のもと。**時刻ではなく経った長さで渡す**——画面と拡張機能が別の機械で動く
 * とき（リモートの VS Code）、2つの時計がずれていても残り時間が合う
 */
export interface PracticeClock {
  readonly elapsedMs: number;
  readonly limitMs: number;
}

interface OpenDocument {
  readonly uri: vscode.Uri;
  getText(): string;
}

export class PracticeSessions implements vscode.Disposable {
  private readonly stores = new Map<string, PracticeRecordStore>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** 時間が来たときに数えた字数。記録へ書けなかったときに［書き終える］で使う */
  private readonly held = new Map<string, number>();
  /** いま書き終えの記録をしている1本（続けて2回押されても1回にする） */
  private readonly finishing = new Set<string>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /** 記録を読む（お題を引く前に呼ぶ。**読めなければ例外**——始める前に止める） */
  load(folder: string): Promise<PracticeBook> {
    return this.storeOf(folder).load();
  }

  /** 始めた1本を記録へ足し、時間を見張る */
  async start(folder: string, entry: PracticeEntry): Promise<void> {
    await this.storeOf(folder).update((book) => withPracticeEntry(book, entry));
    this.arm(path.join(folder, entry.fileName), entry);
  }

  /**
   * 原稿エディターで開かれた。書いている途中の修行なら、残り時間のもとを返す
   * （修行でない・記録に無い・もう書き終えている・記録が読めないときは undefined＝何も出さない）。
   */
  async open(document: OpenDocument): Promise<PracticeClock | undefined> {
    const filePath = path.fromUri(document.uri);
    if (!isPracticeFilePath(filePath)) return undefined;
    // 待つ前に数える（開き直した直後の字数。待つ間に打たれた字を時間内に入れない）
    const chars = countPracticeChars(document.getText());
    let entry: PracticeEntry | undefined;
    try {
      entry = findPracticeEntry(await this.load(path.dirname(filePath)), path.basename(filePath));
    } catch (error) {
      // 書くほうは止めない。記録が壊れていることは、始めるときと書き終えるときに知らせる
      this.report("修行の記録を読めませんでした", filePath, error);
      return undefined;
    }
    if (!entry || entry.finishedAt !== null) return undefined;

    const now = this.now();
    if (now <= practiceDeadline(entry)) this.arm(filePath, entry);
    else if (!this.held.has(path.pathKeyForComparison(filePath))) {
      const modifiedAt = await modifiedTime(filePath);
      if (modifiedAt !== undefined && canCountInTimeLate(entry, modifiedAt, now)) {
        await this.holdInTime(filePath, chars);
      }
    }
    return {
      elapsedMs: Math.max(0, this.now() - Date.parse(entry.startedAt)),
      limitMs: entry.limitMinutes * 60_000,
    };
  }

  /**
   * ［書き終える］。**保存が済んでから呼ぶ**（呼ぶ側は原稿エディター）。
   * 書き終えたら true（下の欄を片づけてよい）
   */
  async finish(document: OpenDocument): Promise<boolean> {
    const filePath = path.fromUri(document.uri);
    const key = path.pathKeyForComparison(filePath);
    const name = path.basename(filePath);
    if (this.finishing.has(key)) return false;
    this.finishing.add(key);
    const chars = countPracticeChars(document.getText());
    const at = this.now();
    let closed: PracticeEntry | undefined;
    try {
      const book = await this.storeOf(path.dirname(filePath)).update((current) => {
        const entry = findPracticeEntry(current, name);
        if (!entry || entry.finishedAt !== null) return undefined;
        const patch = finishPracticePatch(entry, chars, at, this.held.get(key));
        closed = { ...entry, ...patch };
        return patchPracticeEntry(current, name, patch);
      });
      if (!book || !closed) {
        void vscode.window.showWarningMessage(
          `「${name}」の書き終えは記録していません。修行の記録に、書いている途中のこの1本が見つかりませんでした。書いた文はファイルにあります。`
        );
        return false;
      }
      this.disarm(key);
      this.held.delete(key);
      announce(closed, finishedPracticeCount(book));
      return true;
    } catch (error) {
      this.report("修行の書き終えを記録できませんでした", filePath, error);
      void vscode.window.showErrorMessage(
        `「${name}」の書き終えは記録していません。書いた文はファイルにあります。${messageOf(error)}`
      );
      return false;
    } finally {
      this.finishing.delete(key);
    }
  }

  private storeOf(folder: string): PracticeRecordStore {
    const key = path.folderKeyForComparison(folder);
    const known = this.stores.get(key);
    if (known) return known;
    const created = new PracticeRecordStore(folder);
    this.stores.set(key, created);
    return created;
  }

  /** 時間が来る時刻に1回だけ数える */
  private arm(filePath: string, entry: PracticeEntry): void {
    const key = path.pathKeyForComparison(filePath);
    this.disarm(key);
    const wait = Math.max(0, practiceDeadline(entry) - this.now());
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        void this.countAtDeadline(filePath);
      }, wait)
    );
  }

  private disarm(key: string): void {
    const timer = this.timers.get(key);
    if (timer) clearTimeout(timer);
    this.timers.delete(key);
  }

  private async countAtDeadline(filePath: string): Promise<void> {
    const key = path.pathKeyForComparison(filePath);
    // 開いていれば、まだ保存していない字まで数える
    const open = vscode.workspace.textDocuments.find(
      (document) => path.pathKeyForComparison(path.fromUri(document.uri)) === key
    );
    try {
      const text = open ? open.getText() : (await readTextFile(filePath)).text;
      await this.holdInTime(filePath, countPracticeChars(text));
    } catch (error) {
      this.report("修行の時間内の字数を数えられませんでした", filePath, error);
    }
  }

  /** 時間内の字数を記録へ控える。書けなくても知らせない（手を止めさせない。［書き終える］でまた書く） */
  private async holdInTime(filePath: string, chars: number): Promise<void> {
    this.held.set(path.pathKeyForComparison(filePath), chars);
    const name = path.basename(filePath);
    try {
      await this.storeOf(path.dirname(filePath)).update((book) => {
        const entry = findPracticeEntry(book, name);
        if (!entry || entry.finishedAt !== null || entry.inTimeChars !== null) return undefined;
        return patchPracticeEntry(book, name, { inTimeChars: chars });
      });
    } catch (error) {
      this.report("修行の時間内の字数を記録できませんでした", filePath, error);
    }
  }

  private report(label: string, filePath: string, error: unknown): void {
    // 修行は作品に属さないので保管庫へ。共有の書き先は動かさない（時間が来たときの控えは、
    // 作者が別の作品で何かを走らせている最中にも起きる）
    workLog(undefined).failure(label, { ファイル: filePath, 詳細: messageOf(error) });
  }
}

/** 原稿エディターの「このファイル」と同じ数え方（先頭の見出しは、頭の欄として外れる） */
export function countPracticeChars(text: string): number {
  return pickCount(
    countEpisodeChars(text, { ext: ".md", excludeRuby: excludeRubyFromCount() }),
    currentCountMode()
  );
}

/** 書き終えた知らせ。**良し悪しは言わない**（設計書6.110.5） */
export function practiceDoneMessage(entry: PracticeEntry, finishedCount: number): string {
  const digits = (value: number): string => `${value.toLocaleString("ja-JP")}字`;
  const inTime = entry.inTimeChars === null ? "" : `時間内 ${digits(entry.inTimeChars)}・`;
  return `${finishedCount}本目を書き終えました（${inTime}全部で ${digits(entry.totalChars ?? 0)}）。`;
}

function announce(entry: PracticeEntry, finishedCount: number): void {
  const again: PracticeAgain = { kind: entry.kind, minutes: entry.limitMinutes };
  whenNoticePicked(
    vscode.window.showInformationMessage(practiceDoneMessage(entry, finishedCount), "もう1本"),
    (picked) =>
      picked === "もう1本" ? vscode.commands.executeCommand(PRACTICE_COMMAND, again) : undefined,
    { label: "千本ノック" }
  );
}

async function modifiedTime(filePath: string): Promise<number | undefined> {
  try {
    return (await vscode.workspace.fs.stat(path.toUri(filePath))).mtime;
  } catch {
    // 見られなければ「分からない」（時間内の字数を言い切らない）
    return undefined;
  }
}
