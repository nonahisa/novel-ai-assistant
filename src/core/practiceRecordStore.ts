import * as vscode from "vscode";
import * as path from "./paths";
import {
  emptyPracticeBook,
  parsePracticeBook,
  practiceBookBody,
  type PracticeBook,
} from "../models/practiceRecord";
import { atomicWriteFile, createManagedRecoveryPath, pruneManagedRecoveries } from "./atomicWrite";
import { messageOf } from "./errorMessage";
import { pathExists } from "./fileSystem";
import { isFileNotFound } from "./fsErrors";
import { practiceRecordPath, PRACTICE_DIR, PRACTICE_RECORD_FILE } from "./practiceFile";
import {
  detectExternalChange,
  externalChangeMessage,
  isExternalChangeError,
  snapshotOf,
  type ReadSnapshot,
} from "./readWriteGuard";

/**
 * 修行の記録（`修行/記録.json`。設計書6.110.4）の読み書き。
 *
 * 守り方は `ijiDokunChoiceStore.ts` と同じ：読んだときの控えと書く直前に照合し、元のファイルを
 * 回復先へ退避してから新規作成する（既存ファイルの上書きの道 `replaceGuarded` は使わない）。
 * 壊れた JSON は直さず止める。作品ではなくフォルダーを受け取る（修行は作品に属さない）。
 */

export class PracticeRecordError extends Error {
  constructor(
    message: string,
    /** 読み直してやり直す合図（`readWriteGuard.isExternalChangeError` が見る） */
    readonly kind?: "modified_externally"
  ) {
    super(message);
    this.name = "PracticeRecordError";
  }
}

const FILE_LABEL = `${PRACTICE_DIR}/${PRACTICE_RECORD_FILE}`;

export class PracticeRecordStore {
  private readonly target: string;
  private snapshot: ReadSnapshot;
  /** 同じ窓の中の読み書きは順に並べる（時間が来たときの控えと［書き終える］が重なりうる） */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(practiceFolder: string) {
    this.target = practiceRecordPath(practiceFolder);
  }

  /** 読み込む。ファイルが無ければ空 */
  load(): Promise<PracticeBook> {
    return this.enqueue(() => this.read());
  }

  /**
   * 記録を変える。外で書き換わっていたら1回だけ読み直してやり直す。
   *
   * @param change いまの中身から次の中身を作る。undefined なら書かない
   * @returns 書いたあとの中身。書かなかったら undefined
   */
  update(
    change: (book: PracticeBook) => PracticeBook | undefined
  ): Promise<PracticeBook | undefined> {
    const run = async (): Promise<PracticeBook | undefined> => {
      const next = change(await this.read());
      if (!next) return undefined;
      await this.save(next);
      return next;
    };
    return this.enqueue(async () => {
      try {
        return await run();
      } catch (error) {
        if (!isExternalChangeError(error)) throw error;
        return run();
      }
    });
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(job);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private async read(): Promise<PracticeBook> {
    this.snapshot = undefined;
    let bytes: Uint8Array;
    try {
      bytes = await vscode.workspace.fs.readFile(path.toUri(this.target));
    } catch (error) {
      if (!isFileNotFound(error)) throw error;
      this.snapshot = null;
      return emptyPracticeBook();
    }
    try {
      const book = parsePracticeBook(JSON.parse(new TextDecoder().decode(bytes)));
      this.snapshot = snapshotOf(bytes);
      return book;
    } catch (error) {
      throw new PracticeRecordError(`${FILE_LABEL} を読めませんでした: ${messageOf(error)}`);
    }
  }

  private async save(book: PracticeBook): Promise<void> {
    const bytes = new TextEncoder().encode(`${JSON.stringify(practiceBookBody(book), null, 2)}\n`);
    const change = await detectExternalChange(this.target, this.snapshot);
    if (change) {
      throw new PracticeRecordError(
        externalChangeMessage({ label: "修行の記録", fileLabel: FILE_LABEL, change }),
        "modified_externally"
      );
    }

    let recoveryPath: string | undefined;
    if (await pathExists(this.target)) {
      try {
        recoveryPath = await createManagedRecoveryPath(this.target);
        await vscode.workspace.fs.rename(path.toUri(this.target), path.toUri(recoveryPath), {
          overwrite: false,
        });
      } catch (error) {
        throw new PracticeRecordError(`${FILE_LABEL} を退避できませんでした: ${messageOf(error)}`);
      }
    }
    try {
      await atomicWriteFile(this.target, bytes, { mode: "create" });
    } catch (error) {
      throw new PracticeRecordError(
        recoveryPath
          ? `${FILE_LABEL} を保存できませんでした: ${messageOf(error)} 元の内容は「${recoveryPath}」にあります。手動で戻してください。`
          : `${FILE_LABEL} を保存できませんでした: ${messageOf(error)}`
      );
    }
    this.snapshot = snapshotOf(bytes);
    // 1本ごとに2〜3回書くので、退避の写しはほかの控えと同じ世代数で間引く
    await pruneManagedRecoveries(this.target);
  }
}
