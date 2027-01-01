import * as vscode from "vscode";
import {
  emptyParenRubyKeptSet,
  PAREN_RUBY_KEPT_FILE,
  parenRubyKeptFileBody,
  parseParenRubyKeptSet,
  withParenRubyKeepChanges,
  type ParenRubyKeepChange,
  type ParenRubyKeptSet,
} from "../models/parenRubyKept";
import type { WorkEntry } from "../models/types";
import { KeepingReplaceError, replaceKeepingRecovery, type KeepingReplaceResult } from "./atomicWrite";
import { localDateKey } from "./localDate";
import * as path from "./paths";
import { externalChangeMessage, isExternalChangeError, snapshotOf, type ReadSnapshot } from "./readWriteGuard";
import { readWorkConfig, workPaths } from "./workRegistry";

/** 「そのまま」の置き場（設計書6.12.9）。守り方は `ijiDokunChoiceStore.ts` と同じ */
export class ParenRubyKeptStoreError extends Error {
  constructor(
    message: string,
    readonly recoveryPaths: string[] = [],
    /** 読み直してやり直す合図（`readWriteGuard.isExternalChangeError` が見る） */
    readonly kind?: "modified_externally"
  ) {
    super(message);
    this.name = "ParenRubyKeptStoreError";
  }
}

export class ParenRubyKeptStore {
  private snapshot: ReadSnapshot;

  constructor(private readonly work: WorkEntry) {}

  private async filePath(): Promise<string> {
    return path.join(workPaths(this.work, await readWorkConfig(this.work)).settings, PAREN_RUBY_KEPT_FILE);
  }

  async load(): Promise<ParenRubyKeptSet> {
    const target = await this.filePath();
    this.snapshot = undefined;
    let bytes: Uint8Array;
    try {
      bytes = await vscode.workspace.fs.readFile(path.toUri(target));
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
        this.snapshot = null;
        return emptyParenRubyKeptSet();
      }
      throw error;
    }
    try {
      const parsed = parseParenRubyKeptSet(JSON.parse(new TextDecoder().decode(bytes)));
      this.snapshot = snapshotOf(bytes);
      return parsed;
    } catch (error) {
      throw new ParenRubyKeptStoreError(`設定/${PAREN_RUBY_KEPT_FILE} を読み込めませんでした: ${error instanceof Error ? error.message : String(error)}`, [target]);
    }
  }

  /** 決めた分をまとめて入れる。外で書き換わっていたら、1回だけ読み直して入れ直す */
  async record(changes: readonly ParenRubyKeepChange[]): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      const next = withParenRubyKeepChanges(await this.load(), changes, localDateKey());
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

  private async save(set: ParenRubyKeptSet): Promise<void> {
    const target = await this.filePath();
    const bytes = new TextEncoder().encode(`${JSON.stringify(parenRubyKeptFileBody(set), null, 2)}\n`);
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
    let written: KeepingReplaceResult;
    try {
      written = await replaceKeepingRecovery(target, bytes, this.snapshot);
    } catch (error) {
      if (!(error instanceof KeepingReplaceError)) throw error;
      throw new ParenRubyKeptStoreError(error.messageFor(PAREN_RUBY_KEPT_FILE), error.pathsFor(target));
    }
    if (written.kind === "changed") {
      throw new ParenRubyKeptStoreError(
        externalChangeMessage({ label: "丸括弧ルビ一覧の「そのまま」", fileLabel: `設定/${PAREN_RUBY_KEPT_FILE}`, change: written.change }),
        [target],
        "modified_externally"
      );
    }
    this.snapshot = snapshotOf(bytes);
  }
}
