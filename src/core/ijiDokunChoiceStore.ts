import * as vscode from "vscode";
import * as path from "./paths";
import type { WorkEntry } from "../models/types";
import { readWorkConfig, workPaths } from "./workRegistry";
import {
  emptyIjiDokunChoiceSet,
  IJI_DOKUN_CHOICES_FILE,
  ijiDokunChoiceFileBody,
  parseIjiDokunChoiceSet,
  withIjiDokunChoice,
  type IjiDokunChoice,
  type IjiDokunChoiceSet,
} from "../models/ijiDokunChoice";
import {
  KeepingReplaceError,
  replaceKeepingRecovery,
  type KeepingReplaceResult,
} from "./atomicWrite";
import {
  externalChangeMessage,
  isExternalChangeError,
  snapshotOf,
  type ReadSnapshot,
} from "./readWriteGuard";

/**
 * 異字同訓の「この字で通す」の保存先（`設定/iji_dokun_choices.json`。設計書6.9.4）。
 *
 * 守り方は `notationChoiceStore.ts`・`keepWordStore.ts` と同じ：読んだときの控えと
 * 書く直前に照合し、前の中身を回復先へ写してから置き換える。壊れた JSON は直さず止める。
 */

// 名前は読み書きしない側（同期の合わせ方）も見るので、モデルに置く
export { IJI_DOKUN_CHOICES_FILE };

export class IjiDokunChoiceStoreError extends Error {
  constructor(
    message: string,
    readonly recoveryPaths: string[] = [],
    /** 読み直してやり直す合図（`readWriteGuard.isExternalChangeError` が見る） */
    readonly kind?: "modified_externally"
  ) {
    super(message);
    this.name = "IjiDokunChoiceStoreError";
  }
}

/** 作品の設定フォルダーの中の置き場（設定フォルダーを替えた作品にも合わせる） */
export async function ijiDokunChoicesPath(work: WorkEntry): Promise<string> {
  const config = await readWorkConfig(work);
  return path.join(workPaths(work, config).settings, IJI_DOKUN_CHOICES_FILE);
}

export class IjiDokunChoiceStore {
  private snapshot: ReadSnapshot;

  constructor(private readonly work: WorkEntry) {}

  /** 読み込む。ファイルが無ければ「決めごとなし」を返す */
  async load(): Promise<IjiDokunChoiceSet> {
    const target = await ijiDokunChoicesPath(this.work);
    this.snapshot = undefined;
    let bytes: Uint8Array;
    try {
      bytes = await vscode.workspace.fs.readFile(path.toUri(target));
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
        this.snapshot = null;
        return emptyIjiDokunChoiceSet();
      }
      throw error;
    }
    try {
      const parsed = parseIjiDokunChoiceSet(JSON.parse(new TextDecoder().decode(bytes)));
      this.snapshot = snapshotOf(bytes);
      return parsed;
    } catch (error) {
      throw new IjiDokunChoiceStoreError(
        `${IJI_DOKUN_CHOICES_FILE} を読み込めませんでした: ${
          error instanceof Error ? error.message : String(error)
        }`,
        [target]
      );
    }
  }

  /**
   * 1件入れる。外で書き換わっていたら1回だけ読み直してやり直す（入れる件は今の中身に
   * 依らないので、読み直せば外で足された件も残る）。
   *
   * @returns 書いたなら true、同じ組・同じ字が既にあったなら false
   */
  async record(choice: IjiDokunChoice): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      const next = withIjiDokunChoice(await this.load(), choice);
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

  private async save(set: IjiDokunChoiceSet): Promise<void> {
    const target = await ijiDokunChoicesPath(this.work);
    // 読み飛ばした件も書き戻す（作者が手で書いたものを黙って消さない）
    const body = JSON.stringify(ijiDokunChoiceFileBody(set), null, 2);
    const bytes = new TextEncoder().encode(`${body}\n`);
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));

    let written: KeepingReplaceResult;
    try {
      written = await replaceKeepingRecovery(target, bytes, this.snapshot);
    } catch (error) {
      if (!(error instanceof KeepingReplaceError)) throw error;
      throw new IjiDokunChoiceStoreError(error.messageFor(IJI_DOKUN_CHOICES_FILE), error.pathsFor(target));
    }
    if (written.kind === "changed") {
      throw new IjiDokunChoiceStoreError(
        externalChangeMessage({
          label: "異字同訓の通す字",
          fileLabel: `設定/${IJI_DOKUN_CHOICES_FILE}`,
          change: written.change,
        }),
        [target],
        "modified_externally"
      );
    }
    this.snapshot = snapshotOf(bytes);
  }
}
