import * as vscode from "vscode";
import * as path from "./paths";
import type { WorkEntry } from "../models/types";
import { readWorkConfig, workPaths } from "./workRegistry";
import {
  ALLOWED_FACT_CONTRADICTIONS_FILE,
  allowedFactContradictionFileBody,
  emptyAllowedFactContradictionSet,
  parseAllowedFactContradictionSet,
  withAllowedFactContradiction,
  withoutAllowedFactContradiction,
  type AllowedFactContradiction,
  type AllowedFactContradictionSet,
} from "../models/allowedFactContradiction";
import { atomicWriteFile, createManagedRecoveryPath } from "./atomicWrite";
import {
  detectExternalChange,
  externalChangeMessage,
  isExternalChangeError,
  snapshotOf,
  type ReadSnapshot,
} from "./readWriteGuard";

/**
 * 矛盾検知（事実の照合）の［これは意図的］の保存先
 * （`設定/allowed_fact_contradictions.json`。設計書6.88.8）。
 *
 * 守り方は `ijiDokunChoiceStore.ts`・`keepWordStore.ts` と同じ：読んだときの控えと
 * 書く直前に照合し、元のファイルを回復先へ退避してから新規作成する（既存ファイルの
 * 上書きの道 `replaceGuarded` は使わない）。壊れた JSON は直さず止める。
 */

export class AllowedFactContradictionStoreError extends Error {
  constructor(
    message: string,
    readonly recoveryPaths: string[] = [],
    /** 読み直してやり直す合図（`readWriteGuard.isExternalChangeError` が見る） */
    readonly kind?: "modified_externally"
  ) {
    super(message);
    this.name = "AllowedFactContradictionStoreError";
  }
}

/** 作品ごとの、書き込みの順番待ち（Store は押すたびに作るので、作品の道で引く） */
const writeQueues = new Map<string, Promise<void>>();

/** 作品の設定フォルダーの中の置き場（設定フォルダーを替えた作品にも合わせる） */
export async function allowedFactContradictionsPath(work: WorkEntry): Promise<string> {
  const config = await readWorkConfig(work);
  return path.join(workPaths(work, config).settings, ALLOWED_FACT_CONTRADICTIONS_FILE);
}

export class AllowedFactContradictionStore {
  private snapshot: ReadSnapshot;

  constructor(private readonly work: WorkEntry) {}

  /** 読み込む。ファイルが無ければ「1件も無い」を返す。**壊れていれば投げる** */
  async load(): Promise<AllowedFactContradictionSet> {
    const target = await allowedFactContradictionsPath(this.work);
    this.snapshot = undefined;
    let bytes: Uint8Array;
    try {
      bytes = await vscode.workspace.fs.readFile(path.toUri(target));
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
        this.snapshot = null;
        return emptyAllowedFactContradictionSet();
      }
      throw error;
    }
    try {
      const parsed = parseAllowedFactContradictionSet(
        JSON.parse(new TextDecoder().decode(bytes))
      );
      this.snapshot = snapshotOf(bytes);
      return parsed;
    } catch (error) {
      throw new AllowedFactContradictionStoreError(
        `設定/${ALLOWED_FACT_CONTRADICTIONS_FILE} を読めませんでした: ${
          error instanceof Error ? error.message : String(error)
        }`,
        [target]
      );
    }
  }

  /** @returns 書いたなら true、同じ鍵が既にあったなら false */
  async record(entry: AllowedFactContradiction): Promise<boolean> {
    return this.change((set) => withAllowedFactContradiction(set, entry));
  }

  /** @returns 外したなら true、もともと無かったなら false */
  async remove(key: string): Promise<boolean> {
    return this.change((set) => withoutAllowedFactContradiction(set, key));
  }

  /**
   * 1件の出し入れ。外で書き換わっていたら1回だけ読み直してやり直す（出し入れする件は
   * 今の中身に依らないので、読み直せば外で足された件も残る）。
   *
   * **同じ作品の出し入れは、押した順に1つずつ流す。** 2行を続けて押すと、退避して
   * から新しく作る間に相手が割り込み、後の1件が「保存できませんでした」になる
   */
  private change(
    edit: (set: AllowedFactContradictionSet) => AllowedFactContradictionSet | undefined
  ): Promise<boolean> {
    const queue = path.normalizeForComparison(this.work.folderPath);
    const before = writeQueues.get(queue) ?? Promise.resolve();
    const result = before.then(() => this.changeNow(edit));
    // 失敗しても次は流す（失敗は押した側が `result` で受け取る）
    const settled = result.then(
      () => undefined,
      () => undefined
    );
    writeQueues.set(queue, settled);
    void settled.then(() => {
      if (writeQueues.get(queue) === settled) writeQueues.delete(queue);
    });
    return result;
  }

  private async changeNow(
    edit: (set: AllowedFactContradictionSet) => AllowedFactContradictionSet | undefined
  ): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      const next = edit(await this.load());
      if (!next) return false;
      await this.save(next);
      return true;
    };
    try {
      return await run();
    } catch (error) {
      if (!isExternalChangeError(error)) throw error;
      return run();
    }
  }

  private async save(set: AllowedFactContradictionSet): Promise<void> {
    const target = await allowedFactContradictionsPath(this.work);
    const body = JSON.stringify(allowedFactContradictionFileBody(set), null, 2);
    const bytes = new TextEncoder().encode(`${body}\n`);
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));

    const change = await detectExternalChange(target, this.snapshot);
    if (change) {
      throw new AllowedFactContradictionStoreError(
        externalChangeMessage({
          label: "意図的とした食い違い",
          fileLabel: `設定/${ALLOWED_FACT_CONTRADICTIONS_FILE}`,
          change,
        }),
        [target],
        "modified_externally"
      );
    }

    let recoveryPath: string | undefined;
    if (await exists(target)) {
      try {
        recoveryPath = await createManagedRecoveryPath(target);
        await vscode.workspace.fs.rename(path.toUri(target), path.toUri(recoveryPath), {
          overwrite: false,
        });
      } catch (error) {
        throw new AllowedFactContradictionStoreError(
          `設定/${ALLOWED_FACT_CONTRADICTIONS_FILE} を退避できませんでした: ${
            error instanceof Error ? error.message : String(error)
          }`,
          [target]
        );
      }
    }

    try {
      await atomicWriteFile(target, bytes, { mode: "create" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new AllowedFactContradictionStoreError(
        `設定/${ALLOWED_FACT_CONTRADICTIONS_FILE} を保存できませんでした: ${detail}` +
          (recoveryPath
            ? ` 元の内容は「${recoveryPath}」にあります。手動で戻してください。`
            : ""),
        recoveryPath ? [recoveryPath] : []
      );
    }
    this.snapshot = snapshotOf(bytes);
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(path.toUri(target));
    return true;
  } catch {
    return false;
  }
}
