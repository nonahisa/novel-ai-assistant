import { hasUnsavedEdits } from "./documentDirty";
import * as vscode from "vscode";
import { isNotFound } from "./fileRead";
import { fromUri } from "./paths";
import * as path from "./paths";
import { WorkEntry } from "../models/types";
import { readWorkConfig, workPaths } from "./workRegistry";
import { readBytesIfExists } from "./ledgerRead";
import { hashBytes } from "./textFile";
import { readRecordFiles } from "./recordFiles";
import { LoadedIds, recordLoadErrorOf, type RecordLoadError } from "./recordLoadError";
import { messageOf } from "./errorMessage";
import { logFailure } from "./logger";
import { describePartialSave, holdsSameRecord, saveTogether, type SavedTogether } from "./recordSave";
import {
  detectJsonFileFormat,
  formatJsonForFile,
  NEW_JSON_FILE_FORMAT,
  type JsonFileFormat,
} from "./jsonFileFormat";
import {
  atomicWriteFile,
  replaceFileIfStillSame,
  AtomicWriteFileError,
  createManagedRecoveryPath,
  renameAndReplace,
} from "./atomicWrite";

/**
 * 能力・場所のような「1件1ファイル」の設定を保存する汎用ストア。
 *
 * 人物設定（characterStore）と同じ保護を課す。
 *   - 読み込み時のハッシュを覚え、外部で変更されていたら書き込まない
 *   - エディタに未保存の変更があれば書き込まない
 *   - 壊れたJSONを勝手に修復・上書きしない
 *   - ファイル名とIDの不一致・ID重複を検出する
 *
 * 作者はこれらのJSONを直接編集する。AIの再生成で
 * その編集を踏み潰さないことが最優先である。
 */

export type SettingsStoreErrorKind =
  | "modified_externally"
  | "path_conflict"
  | "unsaved_changes"
  | "io_error";

export class SettingsStoreError extends Error {
  constructor(
    message: string,
    readonly kind: SettingsStoreErrorKind,
    readonly recoveryPaths: string[] = []
  ) {
    super(message);
    this.name = "SettingsStoreError";
  }
}

interface Snapshot {
  filePath: string;
  hash: string;
}

/**
 * 保存対象の型が満たすべき最小限の形。
 *
 * **見出しの項目名は縛らない。** 設定資料は `name` を持つが、伏線は
 * `label` である（設計書6.35.1）。ここで `name` を必須にすると、
 * 名前を持たない台帳がこの保護（ハッシュ照合・未保存の検出・退避）を
 * 使えず、同じ処理をもう1つ書くことになる。
 * 作者へ見せる呼び名は `displayName` で受け取る。
 */
export interface StorableRecord {
  id: string;
  updatedAt: string;
}

export interface SettingsStoreOptions<T extends StorableRecord> {
  /** 設定フォルダ配下のディレクトリ名（"abilities" 等） */
  directoryName: string;
  /** IDの形式（"abil" 等）。ファイル名との整合性検査に使う */
  idPrefix: string;
  /** 作者が編集したJSONを検証する。壊れていれば例外を投げる */
  parse: (raw: unknown) => T;
  /** ファイル名を決める */
  fileName: (record: T) => string;
  /** 失敗を伝えるときに使う呼び名。IDだけでは作者にどれか分からない */
  displayName: (record: T) => string;
}

/** 書く1件と、照らしたときに分かったこと */
interface PlannedSave<T> {
  record: T;
  target: string;
  previous: Snapshot | undefined;
  format: JsonFileFormat;
}

export class SettingsStore<T extends StorableRecord> {
  private readonly snapshots = new Map<string, Snapshot>();

  constructor(
    private readonly work: WorkEntry,
    private readonly options: SettingsStoreOptions<T>
  ) {}

  /**
   * 保存先のフォルダ名。
   *
   * 外部の変更を見張る側（`externalChanges.ts`）が、
   * 実際の保存先と対応表がずれていないかを確かめるために使う。
   */
  get directoryName(): string {
    return this.options.directoryName;
  }

  private async dir(): Promise<string> {
    const config = await readWorkConfig(this.work);
    return path.join(
      workPaths(this.work, config).settings,
      this.options.directoryName
    );
  }

  async ensureDir(): Promise<string> {
    const directory = await this.dir();
    await vscode.workspace.fs.createDirectory(path.toUri(directory));
    return directory;
  }

  /** 全件を読み込む。壊れたJSONは読み飛ばし、エラーとして返す */
  /**
   * 全部読む。**一覧を取ってから読むまでに名前が変わった・消えたファイルがあれば、一覧を取り直す**
   * （2026-12-25）。別の手（名前の変更・同期）と重なっただけなのに「読めない資料がある」と言わない
   */
  async loadAll(): Promise<{
    records: T[];
    errors: RecordLoadError[];
  }> {
    for (let attempt = 1; ; attempt++) {
      const { vanished, ...loaded } = await this.loadOnce();
      if (!vanished || attempt >= 3) return loaded;
    }
  }

  private async loadOnce(): Promise<{
    records: T[];
    errors: RecordLoadError[];
    /** 一覧に在ったのに、読むときには無かったファイルがあるか */
    vanished: boolean;
  }> {
    let vanished = false;
    this.snapshots.clear();
    const directory = await this.dir();
    const records: T[] = [];
    const errors: RecordLoadError[] = [];
    const loadedIds = new LoadedIds(this.options.directoryName);
    const loadedSnapshots = new Map<string, Snapshot>();

    for (const file of await readRecordFiles(directory)) {
      const { name, fullPath: full } = file;
      try {
        if ("error" in file) throw file.error;
        const { bytes } = file;
        const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
        const record = this.options.parse(parsed);
        if (
          name !== `${record.id}.json` &&
          !name.startsWith(`${record.id}_`)
        ) {
          throw new Error(`ファイル名とID「${record.id}」が一致しません。`);
        }
        try {
          loadedIds.add(record.id, name, `ID「${record.id}」が重複しています。`);
        } catch (error) {
          loadedSnapshots.delete(record.id);
          throw error;
        }
        records.push(record);
        loadedSnapshots.set(record.id, {
          filePath: full,
          hash: hashBytes(bytes),
        });
      } catch (e) {
        // 作者が手で編集して壊れた可能性がある。
        // 勝手に修復・上書きせず、エラーとして報告する。
        if (isNotFound(e)) vanished = true;
        errors.push(recordLoadErrorOf(name, e));
      }
    }

    for (const [id, snapshot] of loadedSnapshots) {
      this.snapshots.set(id, snapshot);
    }
    records.sort((a, b) => a.id.localeCompare(b.id));
    return { records, errors, vanished };
  }

  /** このディレクトリ内で、作者がまだ保存していないJSONを返す */
  async dirtyDocumentPaths(): Promise<string[]> {
    const directory = await this.dir();
    return vscode.workspace.textDocuments
      .filter((document) => {
        const filePath = fromUri(document.uri);
        return (
          path.extname(filePath).toLowerCase() === ".json" &&
          path.isPathInside(directory, filePath) &&
          hasUnsavedEdits(document)
        );
      })
      .map((document) => fromUri(document.uri));
  }

  async saveAll(records: T[]): Promise<void> {
    const requestedIds = new Set<string>();
    for (const record of records) {
      if (requestedIds.has(record.id)) {
        throw new SettingsStoreError(
          `ID「${record.id}」が保存対象内で重複しています。`,
          "path_conflict"
        );
      }
      requestedIds.add(record.id);
    }

    // 途中まで書いて止まらないよう、書き込み前に全件を検証する
    const unsaved = await this.dirtyDocumentPaths();
    if (unsaved.length > 0) {
      throw new SettingsStoreError(
        "未保存の変更があるため保存しませんでした。",
        "unsaved_changes",
        unsaved
      );
    }
    // **改行は元のファイルに合わせる**（0.81.1）。照合で読んだバイトから
    // 拾う——Windows で git が CRLF にしたファイルを LF で書き直すと、
    // 1項目の変更で全行が差分になる（ノートPCの実機確認、2026-09-23）
    const directory = await this.dir();
    const planned: PlannedSave<T>[] = [];
    for (const record of records) {
      const target = path.join(directory, this.options.fileName(record));
      const previous = this.snapshots.get(record.id);
      const current = await this.assertSaveAllowed(record);
      const format = current ? detectJsonFileFormat(current) : NEW_JSON_FILE_FORMAT;
      // 変わっていない資料は書かない。控え（`snapshots`）は、照らしたとおり今のファイルに合っている。
      // 書くと、更新の時刻だけが変わった資料が、同期のたびに差分として並ぶ
      if (current && previous && isSamePath(previous.filePath, target) && holdsSameRecord(current, record, format)) continue;
      planned.push({ record, target, previous, format });
    }

    if (planned.length === 0) return;
    await this.ensureDir();
    const result = await saveTogether(
      planned,
      ({ target, previous }) => (previous ? [previous.filePath, target] : [target]),
      (one) => this.saveOne(one)
    );
    if (result.failed.length > 0) throw this.stoppedError(planned, result);
  }

  /** 1件を書く。控えは、書けた件だけを新しくする */
  private async saveOne({ record, target, previous, format }: PlannedSave<T>): Promise<void> {
    const bytes = new TextEncoder().encode(
      formatJsonForFile({ ...record, updatedAt: new Date().toISOString() }, format)
    );
    // 名前が変わったときは、人物と同じ共通の口を通す（`renameAndReplace`。ここだけは前の中身を控えに残す）。
    // **同じファイルかどうかは文字列比較では決まらない。**
    // Windowsは大文字小文字を区別しないので、`Fire`→`fire` の改名では
    // 移す先と「古いファイル」が同じ1つのファイルになる
    if (previous && !isSamePath(previous.filePath, target)) {
      const failure = await renameAndReplace(previous.filePath, target, bytes, previous.hash);
      if (failure) {
        // 名前を変えたのは自分なので、控えも付いていく
        if (failure.stayedAt) this.snapshots.set(record.id, { ...previous, filePath: failure.stayedAt });
        throw new SettingsStoreError(
          failure.messageFor(`「${this.options.displayName(record)}」のファイル`),
          failure.reason === "changed" ? "modified_externally" : "io_error",
          failure.paths
        );
      }
    } else {
      try {
        await this.placeRecord(record, target, bytes, previous?.hash);
      } catch (error) {
        if (error instanceof AtomicWriteFileError) {
          throw new SettingsStoreError(
            `「${this.options.displayName(record)}」の保存に失敗しました。${error.message}`,
            "io_error",
            error.recoveryPaths ?? []
          );
        }
        throw error;
      }
    }

    this.snapshots.set(record.id, {
      filePath: target,
      hash: hashBytes(bytes),
    });
  }

  /** 途中で止まった知らせ。済んだ物とまだの物を名前で言う（残りも済んだと思わせない） */
  private stoppedError(
    planned: readonly PlannedSave<T>[],
    { saved, failed }: SavedTogether<PlannedSave<T>>
  ): unknown {
    const first = failed[0].error;
    const nameOf = ({ record }: PlannedSave<T>): string => this.options.displayName(record);
    const savedNames = saved.map(nameOf);
    const waiting = planned.filter((one) => !saved.includes(one)).map(nameOf);
    if (planned.length > 1) {
      logFailure("設定資料のまとめ保存が途中で止まった", {
        置き場: this.options.directoryName,
        わけ: failed.map(({ item, error }) => `${nameOf(item)}：${messageOf(error)}`).join("\n"),
        保存していない: waiting.join("、"),
        保存できた: savedNames.join("、"),
      });
    }
    const partial = describePartialSave(waiting, savedNames);
    // 並べて進めるので、2件めの失敗もありうる。手で見る場所のある分は、わけも言う（1件めがどんな失敗でも）
    const others = failed.slice(1).flatMap(({ error }) => (error instanceof SettingsStoreError && error.recoveryPaths.length > 0 ? [error] : []));
    const known = first instanceof SettingsStoreError ? first : undefined;
    if (!known && others.length === 0 && partial === "") return first;
    return new SettingsStoreError(
      [messageOf(first), ...others.map((one) => one.message)].join(" ") + partial,
      known?.kind ?? "io_error",
      [...(known ? [known] : []), ...others].flatMap((one) => one.recoveryPaths)
    );
  }

  /**
   * レコードを取り下げる（人物の `CharacterStore.retire` と同じ考え方）。
   *
   * **ファイルを消さず、回復用の場所へ移す。** AIの抽出は誤ったレコードを
   * 作ることがあり（名前が「null」の組織が実データにできていた）、
   * 作者が消せる手段は要る。だが消し間違いは取り返しがつかないので、
   * 実体は `.novelai-recovery` へ残して戻せるようにする。
   *
   * 取り下げは作者の操作なので、AIの保存と違って中身は問わない。
   * ただし**読み込み後に外部で書き換えられていないこと**だけは確かめる。
   * パネルに出ている内容と、いま消すものが違っていては困る。
   *
   * @returns 退避先のパス（作者へ「ここに残っています」と伝えるため）
   */
  async retire(id: string): Promise<string> {
    const snapshot = this.snapshots.get(id);
    if (!snapshot) {
      throw new SettingsStoreError(
        `「${id}」の保存先が分かりません。読み込み直してください。`,
        "path_conflict"
      );
    }

    const unsaved = await this.dirtyDocumentPaths();
    if (unsaved.length > 0) {
      throw new SettingsStoreError(
        "未保存の変更があるため取り下げませんでした。",
        "unsaved_changes",
        unsaved
      );
    }

    let current: Uint8Array | undefined;
    try {
      current = await vscode.workspace.fs.readFile(
        path.toUri(snapshot.filePath)
      );
    } catch (error) {
      if (
        error instanceof vscode.FileSystemError &&
        error.code === "FileNotFound"
      ) {
        // 既に無い。目的は達成されているので、成功として扱う
        this.snapshots.delete(id);
        return snapshot.filePath;
      }
      throw error;
    }

    if (hashBytes(current) !== snapshot.hash) {
      throw new SettingsStoreError(
        `「${id}」は読み込み後に変更されました。作者の変更を保護するため取り下げませんでした。`,
        "modified_externally",
        [snapshot.filePath]
      );
    }

    let recoveryPath: string;
    try {
      recoveryPath = await createManagedRecoveryPath(snapshot.filePath);
      await vscode.workspace.fs.rename(
        path.toUri(snapshot.filePath),
        path.toUri(recoveryPath),
        { overwrite: false }
      );
    } catch (error) {
      throw new SettingsStoreError(
        `「${id}」のファイルを退避できませんでした: ${
          error instanceof Error ? error.message : String(error)
        }`,
        "io_error",
        [snapshot.filePath]
      );
    }

    this.snapshots.delete(id);
    return recoveryPath;
  }

  /**
   * 1件を置く。**置く直前にもう一度照らす**——全件を照らしてから書くので、件数が多いと、後ろの資料は
   * 照らしてから何秒もたってから書かれる。その間に別の窓・外部のAI・同期が書いた中身を上書きしない
   */
  private async placeRecord(record: T, target: string, bytes: Uint8Array, expected: string | undefined): Promise<void> {
    const changed = (): SettingsStoreError =>
      new SettingsStoreError(
        `「${this.options.displayName(record)}」は、保存している間に別の所で書き換えられました。その変更を守るため保存しませんでした。`,
        "modified_externally",
        [target]
      );
    const stillSame = async (): Promise<boolean> => {
      const now = await readBytesIfExists(target);
      return expected === undefined ? now === undefined : now !== undefined && hashBytes(now) === expected;
    };
    if (expected === undefined) {
      if (!(await stillSame())) throw changed();
    } else {
      const placed = await replaceFileIfStillSame(target, bytes, stillSame);
      if (placed === "replaced") return;
      if (placed === "refused") throw changed();
      if (placed === "not_staged") {
        throw new AtomicWriteFileError("新しい内容を保存できませんでした（ディスクの空き容量の不足など）。元のままです。", "path_conflict", "not_saved");
      }
      if (!(await stillSame())) throw changed();
    }
    await atomicWriteFile(target, bytes);
  }

  /**
   * 読み込み後に外部から変更されていないか確認する。
   * AI応答には時間がかかり、その間に作者や他のツールが
   * ファイルを書き換えている可能性があるため。
   *
   * 通れば、照合したファイルの中身を返す（新規なら undefined）。
   */
  private async assertSaveAllowed(record: T): Promise<Uint8Array | undefined> {
    const snapshot = this.snapshots.get(record.id);
    if (!snapshot) {
      // 控えが無い＝新規、とは限らない。読み込んだ瞬間に無かったファイル（ほかの書き手の
      // 置き換えの最中・あとから同期で届いた・壊れていて読み飛ばした）も控えを持たない。
      // 書き込みは上書きの道なので、そこに既にあれば作者の中身を黙って消してしまう（2026-11-15）
      const target = path.join(await this.dir(), this.options.fileName(record));
      let existing = false;
      try {
        await vscode.workspace.fs.readFile(path.toUri(target));
        existing = true;
      } catch (error) {
        if (
          !(error instanceof vscode.FileSystemError && error.code === "FileNotFound")
        ) {
          throw error;
        }
      }
      if (existing) {
        throw new SettingsStoreError(
          `「${this.options.displayName(record)}」は読み込んだあとに作られました（または読み込めませんでした）。作者の記録を守るため保存しませんでした。`,
          "modified_externally",
          [target]
        );
      }
      return undefined;
    }

    let current: Uint8Array;
    try {
      current = await vscode.workspace.fs.readFile(
        path.toUri(snapshot.filePath)
      );
    } catch (error) {
      if (
        error instanceof vscode.FileSystemError &&
        error.code === "FileNotFound"
      ) {
        // 読み込み後に削除された。作者の意図かもしれないので上書きしない
        throw new SettingsStoreError(
          `「${this.options.displayName(record)}」は読み込み後に削除されました。`,
          "modified_externally",
          [snapshot.filePath]
        );
      }
      throw error;
    }

    if (hashBytes(current) !== snapshot.hash) {
      throw new SettingsStoreError(
        `「${this.options.displayName(
          record
        )}」は読み込み後に変更されました。作者の変更を保護するため保存しませんでした。`,
        "modified_externally",
        [snapshot.filePath]
      );
    }
    return current;
  }
}

/**
 * 同じファイルを指すパスか。
 *
 * Windowsは大文字小文字を区別しないため、文字列が違っても
 * 同じファイルであることがある。比べ方は `paths.isSamePath` の1か所
 * （人物側の `characterStore.ts` の `samePath` も同じ。2026-09-24）。
 */
function isSamePath(left: string, right: string): boolean {
  return path.isSamePath(left, right);
}
