import { hasUnsavedEdits } from "./documentDirty";
import * as vscode from "vscode";
import { isNotFound } from "./fileRead";
import { fromUri } from "./paths";
import * as path from "./paths";
import { WorkEntry } from "../models/types";
import { readWorkConfig, workPaths } from "./workRegistry";
import {
  Character,
  characterFileName,
  parseCharacter,
} from "../models/character";
import {
  AtomicWriteFileError,
  atomicWriteFile,
  createManagedRecoveryPath,
  KeepingReplaceError,
  pruneManagedRecoveries,
  replaceKeepingRecovery,
  type KeepingReplaceResult,
} from "./atomicWrite";
import { hashBytes } from "./textFile";
import {
  detectJsonFileFormat,
  formatJsonForFile,
  NEW_JSON_FILE_FORMAT,
  type JsonFileFormat,
} from "./jsonFileFormat";
import { messageOf } from "./errorMessage";
import { LoadedIds, recordLoadErrorOf, type RecordLoadError } from "./recordLoadError";

interface CharacterSnapshot {
  filePath: string;
  hash: string;
}

interface PreparedCharacterSave {
  character: Character;
  destinationPath: string;
  snapshot: CharacterSnapshot | undefined;
  bytes: Uint8Array;
}

/** saveAll 失敗時の相互排他的な永続化結果。 */
export interface CharacterStoreBatchProgress {
  /** persist が最後まで完了した人物。 */
  completedIds: string[];
  /** 関連ファイルを残しており、保存成否を手動確認する人物。 */
  ambiguousIds: string[];
  /** 現在件の保存前競合と、まだ処理していない人物。 */
  remainingIds: string[];
}

export type CharacterPersistenceState = "not_saved" | "ambiguous";

interface CharacterStoreErrorOptions {
  persistenceState?: CharacterPersistenceState;
  batchProgress?: CharacterStoreBatchProgress;
  recoveryPaths?: string[];
}

export type CharacterStoreErrorKind =
  | "modified_externally"
  | "path_conflict"
  | "unsaved_changes"
  | "io_error";

export class CharacterStoreError extends Error {
  readonly persistenceState: CharacterPersistenceState;
  readonly batchProgress: CharacterStoreBatchProgress | undefined;
  readonly recoveryPaths: string[];

  constructor(
    message: string,
    readonly kind: CharacterStoreErrorKind,
    options: CharacterStoreErrorOptions = {}
  ) {
    super(message);
    this.name = "CharacterStoreError";
    this.persistenceState = options.persistenceState ?? "not_saved";
    this.batchProgress = options.batchProgress;
    this.recoveryPaths = options.recoveryPaths ?? [];
  }
}

/**
 * 登場人物の保存先。
 *
 * 1人1ファイルに分割している。大きな characters.json ひとつだと、
 * 別環境で別々の人物を追記しただけで競合するため。
 * ファイル名に人名を含めるのは、GitHubの差分画面で
 * 何の変更か判別できるようにするため。
 */
export class CharacterStore {
  private readonly snapshots = new Map<string, CharacterSnapshot>();

  constructor(private readonly work: WorkEntry) {}

  private async dir(): Promise<string> {
    const config = await readWorkConfig(this.work);
    return path.join(workPaths(this.work, config).settings, "characters");
  }

  async ensureDir(): Promise<string> {
    const d = await this.dir();
    await vscode.workspace.fs.createDirectory(path.toUri(d));
    return d;
  }

  /** 全人物を読み込む。壊れたJSONは読み飛ばし、エラーとして返す */
  /**
   * 全部読む。**一覧を取ってから読むまでに名前が変わった・消えたファイルがあれば、一覧を取り直す**
   * （2026-12-25）。別の手（名前の変更・同期）と重なっただけなのに「読めない資料がある」と言わない
   */
  async loadAll(): Promise<{
    characters: Character[];
    errors: RecordLoadError[];
  }> {
    for (let attempt = 1; ; attempt++) {
      const { vanished, ...loaded } = await this.loadOnce();
      if (!vanished || attempt >= 3) return loaded;
    }
  }

  private async loadOnce(): Promise<{
    characters: Character[];
    errors: RecordLoadError[];
    /** 一覧に在ったのに、読むときには無かったファイルがあるか */
    vanished: boolean;
  }> {
    let vanished = false;
    this.snapshots.clear();
    const d = await this.dir();
    const characters: Character[] = [];
    const errors: RecordLoadError[] = [];
    const loadedIds = new LoadedIds("characters");
    const loadedSnapshots = new Map<string, CharacterSnapshot>();

    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(path.toUri(d));
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
        return { characters, errors, vanished };
      }
      throw error;
    }

    for (const [name, type] of entries) {
      if (type !== vscode.FileType.File) continue;
      if (!name.endsWith(".json")) continue;
      if (name.startsWith("_")) continue; // _index.json など

      const full = path.join(d, name);
      try {
        const bytes = await vscode.workspace.fs.readFile(
          path.toUri(full)
        );
        const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
        const character = parseCharacter(parsed);
        if (name !== `${character.id}.json` && !name.startsWith(`${character.id}_`)) {
          throw new Error(`ファイル名と人物ID「${character.id}」が一致しません。`);
        }
        try {
          loadedIds.add(character.id, name, `人物ID「${character.id}」が重複しています。`);
        } catch (error) {
          loadedSnapshots.delete(character.id);
          throw error;
        }
        characters.push(character);
        loadedSnapshots.set(character.id, {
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
    characters.sort((a, b) => a.id.localeCompare(b.id));
    return { characters, errors, vanished };
  }

  /** 人物設定ディレクトリ内で、作者がまだ保存していないJSONを返す。 */
  async dirtyDocumentPaths(): Promise<string[]> {
    const characterDir = await this.dir();
    return vscode.workspace.textDocuments
      .filter((document) => {
        const filePath = fromUri(document.uri);
        return path.extname(filePath).toLowerCase() === ".json" &&
          path.isPathInside(characterDir, filePath) &&
          hasUnsavedEdits(document);
      })
      .map((document) => fromUri(document.uri));
  }

  async save(character: Character): Promise<void> {
    const validated = parseCharacter(character);
    try {
      const prepared = await this.prepareSave(validated);
      await this.ensureDir();
      await this.persist(prepared);
    } catch (error) {
      throw asCharacterStoreError(error);
    }
  }

  async saveAll(characters: Character[]): Promise<void> {
    const validated = characters.map((character) => parseCharacter(character));
    const requestedIds = new Set<string>();
    for (const character of validated) {
      if (requestedIds.has(character.id)) {
        throw new CharacterStoreError(
          `人物ID「${character.id}」が保存対象内で重複しています。`,
          "path_conflict"
        );
      }
      requestedIds.add(character.id);
    }

    // 既知の競合で一部だけ保存されないよう、全件を最初に検証する。
    let prepared: PreparedCharacterSave[];
    try {
      prepared = await Promise.all(
        validated.map((character) => this.prepareSave(character))
      );
      if (prepared.length > 0) {
        await this.ensureDir();
      }
    } catch (error) {
      if (error instanceof CharacterStoreError) throw error;
      throw new CharacterStoreError(
        "人物設定の保存前確認でファイル操作に失敗しました。",
        "io_error",
        {
          batchProgress: {
            completedIds: [],
            ambiguousIds: [],
            remainingIds: validated.map((character) => character.id),
          },
        }
      );
    }
    // 既存パスのガード付き置換は必ず未保存になるため、独立して安全に配置できる
    // 新規人物・名前変更先を先に処理する。各群の入力順は維持し、曖昧な失敗では停止する。
    const persistenceOrder = [
      ...prepared.filter((item) => !isGuardedSamePathSave(item)),
      ...prepared.filter((item) => isGuardedSamePathSave(item)),
    ];
    const completedIds: string[] = [];
    for (let index = 0; index < persistenceOrder.length; index++) {
      const item = persistenceOrder[index];
      try {
        await this.persist(item);
        completedIds.push(item.character.id);
      } catch (error) {
        const storeError = asCharacterStoreError(error);
        const ambiguous = storeError.persistenceState === "ambiguous";
        throw new CharacterStoreError(storeError.message, storeError.kind, {
          persistenceState: storeError.persistenceState,
          recoveryPaths: storeError.recoveryPaths,
          batchProgress: {
            completedIds: [...completedIds],
            ambiguousIds: ambiguous ? [item.character.id] : [],
            remainingIds: [
              ...(!ambiguous ? [item.character.id] : []),
              ...persistenceOrder
                .slice(index + 1)
                .map((pending) => pending.character.id),
            ],
          },
        });
      }
    }
  }

  /**
   * 人物を一覧から取り下げる。同一人物を1件にまとめるときに使う。
   *
   * **ファイルを消さず、回復用の場所へ移す。** 別人をまとめてしまった場合、
   * 消えていると作者は元に戻せない。取り下げは作者の操作なので、
   * 読み込み後に外部で変更されていないことだけ確認する。
   */
  async retire(id: string): Promise<string> {
    const snapshot = await this.verifiedSnapshot(id);
    const recoveryPath = await this.moveToRecovery(id, snapshot.filePath);
    this.snapshots.delete(id);
    return recoveryPath;
  }

  /** 読み込んだときの控え。読み込んでいない・未保存の変更がある・外で変わっているなら投げる */
  private async verifiedSnapshot(id: string): Promise<CharacterSnapshot> {
    const snapshot = this.snapshots.get(id);
    if (!snapshot) {
      throw new CharacterStoreError(
        `人物「${id}」の保存先が分かりません。読み込み直してください。`,
        "path_conflict"
      );
    }

    const dirtyPaths = await this.dirtyDocumentPaths();
    if (dirtyPaths.length > 0) {
      throw new CharacterStoreError(
        "人物設定に未保存の変更があります。保存してからもう一度実行してください。",
        "unsaved_changes",
        { recoveryPaths: dirtyPaths }
      );
    }

    const current = await this.readFileIfExists(snapshot.filePath);
    if (!current || hashBytes(current) !== snapshot.hash) {
      throw new CharacterStoreError(
        `人物「${id}」は読み込み後に変更されています。`,
        "modified_externally"
      );
    }
    return snapshot;
  }

  private async moveToRecovery(id: string, filePath: string): Promise<string> {
    try {
      const recoveryPath = await createManagedRecoveryPath(filePath);
      await vscode.workspace.fs.rename(path.toUri(filePath), path.toUri(recoveryPath), {
        overwrite: false,
      });
      return recoveryPath;
    } catch (error) {
      throw new CharacterStoreError(
        `人物「${id}」のファイルを退避できませんでした: ${messageOf(error)}`,
        "io_error",
        { recoveryPaths: [filePath] }
      );
    }
  }

  /**
   * 読み込んだときの保存先とハッシュ（最後に読み込むか書いたときのもの）。
   *
   * 重複の候補の［戻す］（設計書6.5.4）が、「いまの記録がその手の直後のままか」を
   * 確かめるのに使う。写しを返す（控えを外から書き換えさせない）。
   */
  snapshotOf(id: string): { filePath: string; hash: string } | undefined {
    const snapshot = this.snapshots.get(id);
    return snapshot ? { ...snapshot } : undefined;
  }

  /** そのファイルの中身のハッシュ。無ければ undefined */
  async fileHash(filePath: string): Promise<string | undefined> {
    const bytes = await this.readFileIfExists(filePath);
    return bytes ? hashBytes(bytes) : undefined;
  }

  /**
   * 回復用の場所へ退避したファイルを、元の保存先へ戻す（設計書6.5.4 の［戻す］）。
   *
   * **新規作成でしか書かない**（`mode: "create"`。既存ファイルを上書きしない約束は同じ）。
   * 退避したファイルは消さずに残す——戻したあとで何かが起きても、元の中身は失われない。
   * 戻す前に、退避したときの中身のままか（ハッシュ）、人物の JSON として読めるか、
   * 保存先と同じ id のファイルが空いているかを確かめる。**壊れていれば直さず止める。**
   */
  async restoreRetired(
    recoveryPath: string,
    destinationPath: string,
    expectedHash: string
  ): Promise<void> {
    const bytes = await this.readFileIfExists(recoveryPath);
    if (!bytes || hashBytes(bytes) !== expectedHash) {
      throw new CharacterStoreError(
        `回復用の場所のファイルが見つからないか、退避したときから変わっています: ${recoveryPath}`,
        "modified_externally"
      );
    }
    let character: Character;
    try {
      character = parseCharacter(JSON.parse(new TextDecoder().decode(bytes)));
    } catch (error) {
      throw new CharacterStoreError(
        `回復用の場所のファイルを人物として読めません: ${messageOf(error)}`,
        "io_error",
        { recoveryPaths: [recoveryPath] }
      );
    }
    const dirtyPaths = await this.dirtyDocumentPaths();
    if (dirtyPaths.length > 0) {
      throw new CharacterStoreError(
        "人物設定に未保存の変更があります。保存してからもう一度実行してください。",
        "unsaved_changes",
        { recoveryPaths: dirtyPaths }
      );
    }
    if (
      (await this.findFilesById(character.id)).length > 0 ||
      (await this.fileExists(destinationPath))
    ) {
      throw new CharacterStoreError(
        `人物「${character.id}」の保存先はすでに存在します。`,
        "path_conflict"
      );
    }
    try {
      await atomicWriteFile(destinationPath, bytes, { mode: "create" });
    } catch (error) {
      if (error instanceof AtomicWriteFileError) {
        throw new CharacterStoreError(error.message, error.kind, {
          persistenceState: error.persistenceState,
          recoveryPaths: [recoveryPath, ...error.recoveryPaths],
        });
      }
      throw new CharacterStoreError(
        `人物「${character.id}」を元の場所へ戻せませんでした: ${messageOf(error)}`,
        "io_error",
        { recoveryPaths: [recoveryPath] }
      );
    }
    this.snapshots.set(character.id, { filePath: destinationPath, hash: expectedHash });
  }

  /**
   * 新規なら作成、既存なら書き換える。
   *
   * **既存ファイルの上書きはできない**（`atomicWrite` を参照）ので、
   * 呼び分けを間違えると保存が必ず失敗する。
   * 呼び出し側に判断させると必ず取り違えるため、ここで決める。
   */
  async saveOrUpdate(character: Character): Promise<void> {
    const known = this.snapshots.has(character.id);
    return known ? this.update(character) : this.save(character);
  }

  /**
   * 既存の人物を書き換える。
   *
   * **人物のファイルが、その場所から無くなる瞬間を作らない**（2026-12-24。以前は元を回復先へ
   * 動かしてから作り直しており、作るほうが失敗すると人物が一覧から消えた）。
   * - ファイル名が同じ：置き場に共通の口（`replaceKeepingRecovery`）。前の中身は回復先に残る
   * - 名前が変わる：新しい名前で作り、それから元を回復先へ移す（`rewriteUnderNewName`）
   */
  async update(character: Character): Promise<void> {
    const validated = parseCharacter(character);
    const id = validated.id;
    const snapshot = await this.verifiedSnapshot(id);
    let prepared: PreparedCharacterSave;
    try {
      // 元のファイルの改行で書く（CRLF のファイルを LF にしない）
      prepared = await this.prepareSave(validated);
    } catch (error) {
      throw asCharacterStoreError(error);
    }
    const { destinationPath, bytes } = prepared;
    if (!samePath(snapshot.filePath, destinationPath)) {
      await this.rewriteUnderNewName(id, snapshot, destinationPath, bytes);
      return;
    }

    let written: KeepingReplaceResult;
    try {
      written = await replaceKeepingRecovery(destinationPath, bytes, snapshot.hash);
    } catch (error) {
      if (!(error instanceof KeepingReplaceError)) throw asCharacterStoreError(error);
      throw new CharacterStoreError(error.messageFor(`人物「${id}」のファイル`), "io_error", {
        persistenceState: error.recoveryPath ? "ambiguous" : "not_saved",
        recoveryPaths: error.pathsFor(destinationPath),
      });
    }
    if (written.kind === "changed") {
      throw new CharacterStoreError(
        `人物「${id}」は読み込み後に変更されています。`,
        "modified_externally"
      );
    }
    this.snapshots.set(id, { filePath: destinationPath, hash: hashBytes(bytes) });
  }

  /**
   * 名前が変わってファイル名も変わる書き換え。**先にファイルの名前を変え、それから中身を書き換える**
   * （2026-12-25）。前は新しいほうを作ってから元を移していて、そのあいだに一覧を読んだ所
   * （設定資料パネル・抽出・別の窓）が「重複しています」と読んだ。
   *
   * この順なら、ファイルはどの瞬間も1つだけ在る。途中で落ちても、前の中身が新しい名前で読める
   * （読む側はファイル名の頭の番号だけを見る）。中身を書けなければ、名前を元へ戻す。
   */
  private async rewriteUnderNewName(
    id: string,
    snapshot: CharacterSnapshot,
    destinationPath: string,
    bytes: Uint8Array
  ): Promise<void> {
    try {
      await vscode.workspace.fs.rename(path.toUri(snapshot.filePath), path.toUri(destinationPath), {
        overwrite: false,
      });
    } catch (error) {
      throw new CharacterStoreError(
        `人物「${id}」のファイルの名前を変えられませんでした（元のファイルはそのままです）: ${messageOf(error)}`,
        "io_error"
      );
    }

    let failure: CharacterStoreError;
    try {
      const written = await replaceKeepingRecovery(destinationPath, bytes, snapshot.hash);
      // そのあいだに、外（同期・別のアプリ）が前の名前で書き直していないか。残すと同じ番号の人物が
      // 2つになる。外の中身を残し、いま書いたほうを片づけて止める（前の中身は回復先にある）
      const cameBack =
        written.kind === "placed" && (await this.readFileIfExists(snapshot.filePath)) !== undefined;
      if (written.kind === "placed" && !cameBack) {
        this.snapshots.set(id, { filePath: destinationPath, hash: hashBytes(bytes) });
        return;
      }
      if (cameBack) {
        const message = `人物「${id}」は読み込み後に変更されています。`;
        if (await this.removeOwn(destinationPath, bytes)) {
          throw new CharacterStoreError(message, "modified_externally");
        }
        throw this.manualRecoveryError(`${message} 新しい名前のファイルも片づけられませんでした。`, [
          snapshot.filePath,
          destinationPath,
        ]);
      }
      failure = new CharacterStoreError(
        `人物「${id}」は読み込み後に変更されています。`,
        "modified_externally"
      );
    } catch (error) {
      // 外の書き直しで止めた回は、名前を戻さない（戻す先に外のファイルが在る）
      if (error instanceof CharacterStoreError) throw error;
      failure =
        error instanceof KeepingReplaceError
          ? new CharacterStoreError(error.messageFor(`人物「${id}」のファイル`), "io_error", {
              persistenceState: error.recoveryPath ? "ambiguous" : "not_saved",
              recoveryPaths: error.pathsFor(destinationPath),
            })
          : asCharacterStoreError(error);
    }
    try {
      await vscode.workspace.fs.rename(path.toUri(destinationPath), path.toUri(snapshot.filePath), {
        overwrite: false,
      });
    } catch (error) {
      // 名前だけ新しいまま残る。中身は前のままで、1つしか無いので読める
      throw this.manualRecoveryError(
        `${failure.message} ファイルの名前も元へ戻せませんでした（${messageOf(error)}）。`,
        [destinationPath]
      );
    }
    throw failure;
  }

  /** 自分の書いたファイルを、**その中身のままなら**消す。消せた（もう無い）なら true */
  private async removeOwn(filePath: string, bytes: Uint8Array): Promise<boolean> {
    try {
      const current = await this.readFileIfExists(filePath);
      if (!current) return true;
      if (hashBytes(current) !== hashBytes(bytes)) return false;
      await vscode.workspace.fs.delete(path.toUri(filePath), { useTrash: false });
      return true;
    } catch {
      return false;
    }
  }

  private async prepareSave(character: Character): Promise<PreparedCharacterSave> {
    const d = await this.dir();
    const destinationPath = path.join(d, characterFileName(character));
    const snapshot = this.snapshots.get(character.id);
    const existing = await this.assertSaveAllowed(
      character.id,
      destinationPath,
      snapshot
    );

    // **改行は元のファイルに合わせる**（0.81.1）。Windows で git が CRLF に
    // したファイルを LF で書き直すと、1項目の変更で全行が差分になる。
    // 控え（snapshots の hash）は `persist` がこの bytes から取る
    const body = formatJsonForFile(
      { ...character, updatedAt: new Date().toISOString() },
      existing ?? NEW_JSON_FILE_FORMAT
    );
    return {
      character,
      destinationPath,
      snapshot,
      bytes: new TextEncoder().encode(body),
    };
  }

  private async persist(prepared: PreparedCharacterSave): Promise<void> {
    // preflight 後の外部編集も拾うため、置換の直前にもう一度確認する。
    await this.assertSaveAllowed(
      prepared.character.id,
      prepared.destinationPath,
      prepared.snapshot
    );
    const snapshot = prepared.snapshot;
    const sourcePath = snapshot?.filePath;
    try {
      await atomicWriteFile(
        prepared.destinationPath,
        prepared.bytes,
        sourcePath && samePath(sourcePath, prepared.destinationPath)
          ? { mode: "replace", expectedHash: snapshot.hash }
          : { mode: "create" }
      );
    } catch (error) {
      if (error instanceof AtomicWriteFileError) {
        throw new CharacterStoreError(error.message, error.kind, {
          persistenceState: error.persistenceState,
          recoveryPaths: error.recoveryPaths,
        });
      }
      throw new CharacterStoreError(
        `人物設定の一時ファイルを書き込めませんでした: ${messageOf(error)}`,
        "io_error"
      );
    }

    if (snapshot && sourcePath && !samePath(sourcePath, prepared.destinationPath)) {
      let sourceBeforeRetire: Uint8Array | undefined;
      try {
        sourceBeforeRetire = await this.readFileIfExists(sourcePath);
      } catch (error) {
        throw this.manualRecoveryError(
          `人物「${prepared.character.id}」の旧ファイルを新しい保存先の配置後に確認できませんでした: ${messageOf(error)}`,
          [sourcePath, prepared.destinationPath]
        );
      }
      if (
        !sourceBeforeRetire ||
        hashBytes(sourceBeforeRetire) !== snapshot.hash
      ) {
        throw this.manualRecoveryError(
          `人物「${prepared.character.id}」の旧ファイルが新しい保存先の配置中に変更されました。`,
          [sourcePath, prepared.destinationPath]
        );
      }

      let recoveryPath: string;
      try {
        recoveryPath = await createManagedRecoveryPath(sourcePath);
      } catch (error) {
        throw this.manualRecoveryError(
          `旧ファイルの回復先を準備できませんでした: ${messageOf(error)}`,
          [sourcePath, prepared.destinationPath]
        );
      }
      try {
        await vscode.workspace.fs.rename(
          path.toUri(sourcePath),
          path.toUri(recoveryPath),
          { overwrite: false }
        );
      } catch (error) {
        throw this.manualRecoveryError(
          `旧ファイルを回復パスへ移動できませんでした: ${messageOf(error)}`,
          [sourcePath, prepared.destinationPath, recoveryPath]
        );
      }

      let recoveryBytes: Uint8Array | undefined;
      try {
        recoveryBytes = await this.readFileIfExists(recoveryPath);
      } catch (error) {
        throw this.manualRecoveryError(
          `回復ファイルを確認できませんでした: ${messageOf(error)}`,
          [prepared.destinationPath, recoveryPath]
        );
      }
      if (!recoveryBytes || hashBytes(recoveryBytes) !== snapshot.hash) {
        throw this.manualRecoveryError(
          `回復ファイルが読み込み時の旧内容と一致しません。`,
          [prepared.destinationPath, recoveryPath]
        );
      }

      let destinationBytes: Uint8Array | undefined;
      try {
        destinationBytes = await this.readFileIfExists(prepared.destinationPath);
      } catch (error) {
        throw this.manualRecoveryError(
          `旧ファイル退避後に新しい保存先を確認できませんでした: ${messageOf(error)}`,
          [prepared.destinationPath, recoveryPath]
        );
      }
      if (
        !destinationBytes ||
        hashBytes(destinationBytes) !== hashBytes(prepared.bytes)
      ) {
        throw this.manualRecoveryError(
          `旧ファイル退避後に新しい保存先が変更されました。`,
          [prepared.destinationPath, recoveryPath]
        );
      }

      await pruneManagedRecoveries(sourcePath);
    }

    this.snapshots.set(prepared.character.id, {
      filePath: prepared.destinationPath,
      hash: hashBytes(prepared.bytes),
    });
  }

  /**
   * 保存してよいかを確かめる。既存の人物なら、照合に通ったファイルの
   * 改行の形を返す（新規なら undefined）。
   */
  private async assertSaveAllowed(
    id: string,
    destinationPath: string,
    snapshot: CharacterSnapshot | undefined
  ): Promise<JsonFileFormat | undefined> {
    const dirtyPaths = await this.dirtyDocumentPaths();
    if (dirtyPaths.length > 0) {
      throw new CharacterStoreError(
        "人物設定に未保存の変更があります。保存してからもう一度実行してください。",
        "unsaved_changes",
        { recoveryPaths: dirtyPaths }
      );
    }
    const filesById = await this.findFilesById(id);

    if (!snapshot) {
      if (filesById.length > 0 || await this.fileExists(destinationPath)) {
        throw new CharacterStoreError(
          `人物「${id}」の保存先はすでに存在します。`,
          "path_conflict"
        );
      }
      return undefined;
    }

    const currentBytes = await this.readFileIfExists(snapshot.filePath);
    if (!currentBytes || hashBytes(currentBytes) !== snapshot.hash) {
      throw new CharacterStoreError(
        `人物「${id}」は読み込み後に変更されています。`,
        "modified_externally"
      );
    }

    if (filesById.some((filePath) => !samePath(filePath, snapshot.filePath))) {
      throw new CharacterStoreError(
        `人物「${id}」と同じIDのファイルが別に存在します。`,
        "path_conflict"
      );
    }

    if (
      !samePath(snapshot.filePath, destinationPath) &&
      await this.fileExists(destinationPath)
    ) {
      throw new CharacterStoreError(
        `人物「${id}」の名前変更先はすでに存在します。`,
        "path_conflict"
      );
    }
    return detectJsonFileFormat(currentBytes);
  }

  private async findFilesById(id: string): Promise<string[]> {
    const d = await this.dir();
    const found: string[] = [];
    try {
      const entries = await vscode.workspace.fs.readDirectory(
        path.toUri(d)
      );
      for (const [name, type] of entries) {
        if (type !== vscode.FileType.File || !name.endsWith(".json")) continue;
        if (name.startsWith(`${id}_`) || name === `${id}.json`) {
          found.push(path.join(d, name));
        }
      }
    } catch (error) {
      if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") {
        throw error;
      }
      // ディレクトリが無い場合は該当なし
    }
    return found;
  }

  private async fileExists(filePath: string): Promise<boolean> {
    return (await this.readFileIfExists(filePath)) !== undefined;
  }

  private async readFileIfExists(
    filePath: string
  ): Promise<Uint8Array | undefined> {
    try {
      return await vscode.workspace.fs.readFile(path.toUri(filePath));
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
        return undefined;
      }
      throw error;
    }
  }

  private manualRecoveryError(
    message: string,
    paths: string[]
  ): CharacterStoreError {
    const recoveryPaths = paths.map((filePath) => path.toUri(filePath).fsPath);
    return new CharacterStoreError(
      `${message} データを失わないため回復可能なファイルを残しました。手動で確認してください: ${recoveryPaths.join(
        ", "
      )}`,
      "path_conflict",
      { persistenceState: "ambiguous", recoveryPaths }
    );
  }
}

function isGuardedSamePathSave(prepared: PreparedCharacterSave): boolean {
  const sourcePath = prepared.snapshot?.filePath;
  return sourcePath !== undefined && samePath(sourcePath, prepared.destinationPath);
}

// 比べ方は `paths.isSamePath` の1か所に任せる（2026-09-23、09-24 に符号を
// 解く比べ方へ寄せた）。ここに写しがあり、`process.platform` を素で読んで
// いたので、ブラウザ版では人物の保存が `process is not defined` で落ちていた
function samePath(left: string, right: string): boolean {
  return path.isSamePath(left, right);
}

function asCharacterStoreError(error: unknown): CharacterStoreError {
  if (error instanceof CharacterStoreError) return error;
  return new CharacterStoreError(
    "人物設定の保存中にファイル操作で失敗しました。",
    "io_error"
  );
}
