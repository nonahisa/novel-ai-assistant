import * as vscode from "vscode";
import * as path from "./paths";
import type { WorkEntry } from "../models/types";
import { readWorkConfig, workPaths } from "./workRegistry";
import {
  customFieldSetToJson,
  emptyCustomFieldSet,
  fieldsFor,
  parseCustomFieldSet,
  type CustomFieldDefinition,
  type CustomFieldKind,
  type CustomFieldSet,
} from "../models/customField";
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
 * 作者が足した項目の定義の保存先。
 *
 * 作品ごとに1ファイル（`設定/custom_fields.json`）。
 * 人物設定と同じ `設定/` に置くのは、作者が中身を読める場所であり、
 * Gitでも共同作業者へ渡したい情報だからである。
 * `.aiwriter/` は拡張機能の管理領域なので、ここには置かない。
 *
 * 項目数はたかだか20件なので、1人1ファイルにしている人物設定と違い、
 * 分割しない。同時に別々の項目を足して競合する状況は考えにくい。
 */

export const CUSTOM_FIELDS_FILE = "custom_fields.json";

export class CustomFieldStoreError extends Error {
  constructor(
    message: string,
    readonly recoveryPaths: string[] = [],
    readonly kind?: "modified_externally"
  ) {
    super(message);
    this.name = "CustomFieldStoreError";
  }
}

export class CustomFieldStore {
  /** 読んだときの控え（`readWriteGuard.ts`）。書く直前の照合に使う */
  private snapshot: ReadSnapshot;

  constructor(private readonly work: WorkEntry) {}

  private async filePath(): Promise<string> {
    const config = await readWorkConfig(this.work);
    return path.join(workPaths(this.work, config).settings, CUSTOM_FIELDS_FILE);
  }

  /**
   * 定義を読み込む。ファイルが無ければ「項目なし」を返す。
   *
   * **壊れていたら例外を投げる。** 空として扱って上書きすると、
   * 作者が手で書き足した定義がまるごと消える。
   */
  async load(): Promise<CustomFieldSet> {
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
        return emptyCustomFieldSet();
      }
      throw error;
    }

    try {
      const parsed = parseCustomFieldSet(JSON.parse(new TextDecoder().decode(bytes)));
      this.snapshot = snapshotOf(bytes);
      return parsed;
    } catch (error) {
      throw new CustomFieldStoreError(
        `${CUSTOM_FIELDS_FILE} を読み込めませんでした: ${
          error instanceof Error ? error.message : String(error)
        }`,
        [target]
      );
    }
  }

  /**
   * **人物の**項目の定義。読めなければ空として扱う。
   * 表示だけの用途で、失敗させたくない場面で使う
   */
  async loadFields(): Promise<CustomFieldDefinition[]> {
    return this.loadFieldsFor("character");
  }

  /**
   * その種類の項目の定義（2026-09-23〜、人物以外にも足せるようにした）。
   * 読めなければ空として扱う（`loadFields` と同じ）
   */
  async loadFieldsFor(kind: CustomFieldKind): Promise<CustomFieldDefinition[]> {
    try {
      return fieldsFor(await this.load(), kind);
    } catch {
      return [];
    }
  }

  /** 全種類の定義。読めなければ空の集合（表示だけの用途） */
  async loadOrEmpty(): Promise<CustomFieldSet> {
    try {
      return await this.load();
    } catch {
      return emptyCustomFieldSet();
    }
  }

  /**
   * 定義を保存する。
   *
   * 在るファイルの置き換えは、置き場に共通の口（`atomicWrite.ts` の `replaceKeepingRecovery`）を通す：
   * 読んだときのままかを照合し、前の中身を回復先へ**写して**から、1回の名前の変更で置く
   * （動かしてから作り直さない。間で止まると、ファイルが場所から無くなる）。
   *
   * 外で変わっていれば書かずに止め、作者が選んで組んだ定義を回復先へ控える
   * （画面で選び直した手間を、黙って捨てない）。
   */
  async save(set: CustomFieldSet): Promise<void> {
    const target = await this.filePath();
    // 人物以外の定義（byKind）は中身のあるときだけ書く。人物だけの作品では
    // これまでと同じ形のファイルになる
    const body = JSON.stringify(customFieldSetToJson(set), null, 2);
    const bytes = new TextEncoder().encode(`${body}\n`);

    await vscode.workspace.fs.createDirectory(
      path.toUri(path.dirname(target))
    );

    let written: KeepingReplaceResult;
    try {
      written = await replaceKeepingRecovery(target, bytes, this.snapshot);
    } catch (error) {
      if (!(error instanceof KeepingReplaceError)) throw error;
      throw new CustomFieldStoreError(error.messageFor(CUSTOM_FIELDS_FILE), error.pathsFor(target));
    }
    if (written.kind === "changed") {
      const unsavedCopy = await keepUnsavedCopy(target, bytes);
      throw new CustomFieldStoreError(
        externalChangeMessage({
          label: "追加項目の定義",
          fileLabel: `設定/${CUSTOM_FIELDS_FILE}`,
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
