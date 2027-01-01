import { sha256Bytes, sha256Text } from "./hash";
import { fromUri } from "./paths";
import { canRunProcesses, hostTag, randomUuid } from "./runtime";
import * as path from "./paths";
import * as vscode from "vscode";
import { RECOVERY_DIRECTORY_NAME } from "./recoveryDirectoryName";

export const RECOVERY_GENERATIONS_PER_FILE = 5;
/**
 * 回復先の名前。**写しを作らない**ため、ここから配る
 * （`bookStore` の未保存の控えも同じ場所へ置く）。名前そのものは vscode に触らない
 * `recoveryDirectoryName.ts` に置く（編集部へ渡す写しから外す決まりがモバイル版と共有するため）
 */
export { RECOVERY_DIRECTORY_NAME };
let recoverySequence = 0;

export type AtomicWriteFileOptions =
  | { mode: "create" }
  | { mode: "replace"; expectedHash: string };

export type AtomicWritePersistenceState = "not_saved" | "ambiguous";

export class AtomicWriteFileError extends Error {
  constructor(
    message: string,
    readonly kind: "modified_externally" | "path_conflict",
    /** 新しい内容の配置結果。エラー種別から推測せず、失敗地点で確定する。 */
    readonly persistenceState: AtomicWritePersistenceState,
    readonly recoveryPaths: string[] = []
  ) {
    super(message);
    this.name = "AtomicWriteFileError";
  }
}

/**
 * 新規作成は同じディレクトリの一時ファイルから配置する。
 * 既存パスには公開FS APIで利用できる原子的CASがないため、ガード付き置換は
 * 正規パスへ書込・rename・deleteせず、提案内容を回復パスへ残して失敗を返す。
 */
/**
 * 書き込む直前に呼ばれる。設定ファイルの監視が「自分の書き込み」を
 * 見分けるために使う。
 *
 * 書き込み口を1つに絞れているので、ここに1か所だけ置けば済む。
 * 各ストアへ渡して回すと、渡し忘れたところが外部変更として誤検知される。
 */
let writeObserver: ((filePath: string) => void) | undefined;

export function setWriteObserver(
  observer: ((filePath: string) => void) | undefined
): void {
  writeObserver = observer;
}

export async function atomicWriteFile(
  filePath: string,
  bytes: Uint8Array,
  options?: AtomicWriteFileOptions
): Promise<void> {
  writeObserver?.(filePath);
  const destination = path.toUri(filePath);
  const nonce = `${hostTag()}-${randomUuid()}`;
  const temporary = path.toUri(`${filePath}.novelai-${nonce}.tmp`);
  const stagedHash = hashBytes(bytes);

  await vscode.workspace.fs.writeFile(temporary, bytes);

  if (!options) {
    try {
      if (await replaceInOneStep(fromUri(temporary), fromUri(destination))) return;
      await vscode.workspace.fs.rename(temporary, destination, { overwrite: true });
    } catch (error) {
      // 本体の上書きの移動は「保存先を消す → 名前を変える」の2手なので、2手目で投げると
      // 保存先はもう無い。そこで一時ファイルまで消すと、古い中身も新しい中身も失う。
      // 保存先が無い（または確かめられない）ときは一時ファイルを残し、場所を知らせる
      let destinationRemains = false;
      try {
        destinationRemains = (await readFileIfExists(destination)) !== undefined;
      } catch {
        destinationRemains = false;
      }
      if (!destinationRemains) {
        throw manualRecoveryError(
          `保存先「${fromUri(destination)}」を置き換えられませんでした（${errorMessage(error)}）。新しい内容は一時ファイルに残っています。`,
          [fromUri(destination), fromUri(temporary)],
          "not_saved"
        );
      }
      await deleteStagedFileBestEffort(temporary, stagedHash);
      throw error;
    }
    return;
  }

  if (options.mode === "create") {
    await placeNewFile(destination, temporary, stagedHash);
    return;
  }

  await replaceGuarded(
    destination,
    temporary,
    stagedHash,
    options.expectedHash
  );
}

/**
 * 一時ファイルを保存先へ**1回の名前の変更で**入れ替える（指定なしの道）。入れ替えたら true。
 *
 * **なぜ `vscode.workspace.fs.rename` に任せないのか**（2026-11-14、遅いノートPCの画面テスト）。
 * 本体の上書きの移動（`FileService.doMoveCopy`）は、**保存先を消してから**親フォルダーを確かめ、
 * 別の手で名前を変える（1.90 と 1.145 の束で確かめた）。その間は、同期・相談・MCP・投稿の記録の
 * 読み手から見て保存先が「無い」。Node の `rename` は Windows でも既存を置き換える1手
 * （MoveFileEx の置き換え）なので、この隙間ができない。
 *
 * **手元の OS のパスで、Node が居るときだけ**使う。ブラウザ版（実装ルール7）と URI の場所では
 * false を返し、呼び手が今までの道を通る。`node:fs/promises` は動的 import に限る。
 *
 * 読み手がちょうど開いている間は、Windows が置き換えを断る（EPERM・EACCES・EBUSY）。
 * そのときは短く間をおいて繰り返し、`ONE_STEP_RETRY_MS` を過ぎたら false で今までの道へ譲る
 * ——隙間はあっても、書き込みそのものを失敗にはしない（今までと同じ振る舞いに戻るだけ）。
 * それ以外の失敗はそのまま投げる。
 */
async function replaceInOneStep(
  temporaryPath: string,
  destinationPath: string,
  /** 入れ替える直前に毎回呼ぶ。偽なら入れ替えずに `StillSameRefused` を投げる */
  stillSame?: () => Promise<boolean>
): Promise<boolean> {
  if (!canReplaceInOneStep(temporaryPath, destinationPath)) return false;
  let renameOnDisk: (from: string, to: string) => Promise<void>;
  try {
    ({ rename: renameOnDisk } = await import("node:fs/promises"));
  } catch {
    return false;
  }
  const deadline = Date.now() + ONE_STEP_RETRY_MS;
  let pause = 2;
  for (;;) {
    // 断られて待つ間（最長0.5秒）にも変わりうるので、試すたびに照らす
    if (stillSame && !(await stillSame())) throw new StillSameRefused();
    try {
      await renameOnDisk(temporaryPath, destinationPath);
      return true;
    } catch (error) {
      const code = (error as { code?: unknown } | null | undefined)?.code;
      if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") throw error;
      if (Date.now() + pause > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, pause));
      pause = Math.min(pause * 2, 25);
    }
  }
}

/** 1手の入れ替えが使える場所か（手元のファイルで、試験が止めていない） */
function canReplaceInOneStep(temporaryPath: string, destinationPath: string): boolean {
  return canWriteOnDisk(temporaryPath) && canWriteOnDisk(destinationPath);
}

/** Node で直に書ける場所か（手元のファイル。ブラウザ版と URI の場所は違う） */
export function canWriteOnDisk(filePath: string): boolean {
  return oneStepOverride !== false && canRunProcesses() && !path.isUriString(filePath);
}

class StillSameRefused extends Error {}

/**
 * 既にあるファイルを、**直前に照らしてから1回の名前の変更で**入れ替える（本文の書き戻し。
 * 設計書5.4）。入れ替えの間、保存先が「無い」瞬間が無い。
 *
 * VS Code の `rename` は使わない——開いているタブが名前の変更に付いていくため
 * （`textFile.ts` の replaceBodyBytes）。ここで名前が変わるのは一時ファイルのほうで、
 * VS Code から見ると元のファイルの中身が変わっただけになる。
 *
 * @returns `"replaced"`＝入れ替えた。`"refused"`＝照らしたら変わっていた（何も書いていない）。
 *   `"unavailable"`＝この場所では使えない（保存先には触れていない。呼び手が今までの道へ進む）。
 *   `"not_staged"`＝新しい中身を一時ファイルに書けない（容量不足など）。**呼び手は元のファイルを
 *   消してはいけない**——作り直しも同じ理由で失敗し、その場所からファイルが無くなる
 */
export async function replaceFileIfStillSame(
  filePath: string,
  bytes: Uint8Array,
  stillSame: () => Promise<boolean>
): Promise<"replaced" | "refused" | "unavailable" | "not_staged"> {
  const temporaryPath = `${filePath}.novelai-${hostTag()}-${randomUuid()}.tmp`;
  if (!canReplaceInOneStep(temporaryPath, filePath)) return "unavailable";
  const temporary = path.toUri(temporaryPath);
  const stagedHash = hashBytes(bytes);
  try {
    await vscode.workspace.fs.writeFile(temporary, bytes);
    const staged = await readFileIfExists(temporary);
    if (!staged || hashBytes(staged) !== stagedHash) {
      // 書きかけ（容量不足など）。自分で作った名前なので、中身が違っても片づけてよい
      await deleteOwnTemporary(temporary);
      return "not_staged";
    }
  } catch {
    await deleteOwnTemporary(temporary);
    return "not_staged";
  }
  /*
    「自分の書き込み」の印は、照らし終えて入れ替えると決まってから付ける。先に付けると、
    断ったときに、外で変わった知らせまで自分の書き込みと見なされて出なくなる
  */
  const checkedJustBefore = async (): Promise<boolean> => {
    if (!(await stillSame())) return false;
    writeObserver?.(filePath);
    return true;
  };
  try {
    if (await replaceInOneStep(temporaryPath, filePath, checkedJustBefore)) return "replaced";
  } catch (error) {
    await deleteStagedFileBestEffort(temporary, stagedHash);
    return error instanceof StillSameRefused ? "refused" : "unavailable";
  }
  await deleteStagedFileBestEffort(temporary, stagedHash);
  return "unavailable";
}

/** `replaceKeepingRecovery` の答え。`changed` のときは何も書いていない */
export type KeepingReplaceResult =
  | { kind: "placed" }
  | { kind: "changed"; change: "changed" | "deleted" | "created" };

/**
 * `replaceKeepingRecovery` が書けなかった。作者への文は、ファイルの呼び名を知る置き場が
 * `messageFor` で付ける（言い方をここ1か所に持つ）。
 */
export class KeepingReplaceError extends Error {
  constructor(
    /** 起きたこと（「ほかのアプリが…」など） */
    readonly detail: string,
    /** `recovery`＝控えへ写せなかった、`placing`＝置けなかった */
    readonly stage: "recovery" | "placing",
    /** 元のファイルがその場所に**無いときだけ**入る、元の中身の控え */
    readonly recoveryPath?: string
  ) {
    super(detail);
    this.name = "KeepingReplaceError";
  }

  /** 作者に見せる文。元がその場に在るのに「手動で戻してください」とは言わない */
  messageFor(label: string): string {
    // ファイル名（英字）で終わる呼び名のあとだけ、字の間を空ける
    const what = /[A-Za-z0-9]$/.test(label) ? `${label} を` : `${label}を`;
    if (this.stage === "recovery") return `${what}退避できませんでした: ${this.detail}`;
    return this.recoveryPath
      ? `${what}保存できませんでした: ${this.detail} 元の内容は「${this.recoveryPath}」にあります。手動で戻してください。`
      : `${what}保存できませんでした: ${this.detail}`;
  }

  /** 置き場の誤りに載せる場所。控えの場所か、触れなかったファイルそのもの */
  pathsFor(target: string): string[] {
    if (this.stage === "recovery") return [target];
    return this.recoveryPath ? [this.recoveryPath] : [];
  }
}

/**
 * 読んで・足して・書き戻す置き場（人物・あらすじ・年表・一覧の設定・作品の設定）が、在るファイルを
 * 新しい中身へ置き換える**ただ1つの口**（設計書5.4.1、共通設計書2.8）。無ければ新しく作る。
 *
 * 順は本文（`textFile.ts` の `replaceBodyBytes`）と同じ：
 * 1. 読んだときのまま（`snapshot`）かを照らす。違えば何も書かずに `changed`
 * 2. いまの中身を控えへ**写す**（いちばん新しい控えと同じ中身なら写さない）
 * 3. 置く直前にもう一度照らして、1回の名前の変更で置き換える
 * 4. それが使えない場所（ブラウザ版・ほかのアプリが掴んでいる）だけ、照らしてから消して作り直す。
 *    消せなければ、元のまま止める
 *
 * 以前は置き場ごとに「元を控えへ**動かしてから**作る」2手を写していた。作るほうが失敗する・間で
 * 落ちると、そのファイルが場所から無くなった（2026-12-24 に9つとも再現）。
 *
 * **古い控えの整理（5世代）はしない。** 前からこれらの置き場は控えを消しておらず、ここで始めると、
 * 入れ替えた日の最初の保存で、作者の前の版をまとめて消すことになる。
 *
 * @param snapshot 読んだときの中身のハッシュ。`null`＝無かった、`undefined`＝読んでいない
 *   （`readWriteGuard.ts` の `ReadSnapshot`）
 * @throws 書けなかったら `KeepingReplaceError`。いまの中身を読めなければ、その失敗をそのまま
 */
export async function replaceKeepingRecovery(
  filePath: string,
  bytes: Uint8Array,
  snapshot: string | null | undefined
): Promise<KeepingReplaceResult> {
  const uri = path.toUri(filePath);
  const current = await readFileIfExists(uri);
  if (!current) {
    if (typeof snapshot === "string") return { kind: "changed", change: "deleted" };
    try {
      await atomicWriteFile(filePath, bytes, { mode: "create" });
    } catch (error) {
      if (await readFileIfExists(uri)) return { kind: "changed", change: "created" };
      throw new KeepingReplaceError(errorMessage(error), "placing");
    }
    return { kind: "placed" };
  }
  if (typeof snapshot !== "string") return { kind: "changed", change: "created" };
  if (hashBytes(current) !== snapshot) return { kind: "changed", change: "changed" };

  let change: "changed" | "deleted" | "unreadable" | undefined;
  const stillSame = async (): Promise<boolean> => {
    try {
      const latest = await readFileIfExists(uri);
      change = !latest ? "deleted" : hashBytes(latest) !== snapshot ? "changed" : undefined;
    } catch {
      change = "unreadable";
    }
    return change === undefined;
  };
  /** 照らしたら違った。読めなかっただけのときは「書き換えられた」と言わない */
  const outsideChange = (): KeepingReplaceResult => {
    if (change === "unreadable") {
      throw new KeepingReplaceError(
        "現在の内容を確認できないため、書き換えていません。ほかのアプリで開いていれば閉じてください。",
        "placing"
      );
    }
    return { kind: "changed", change: change ?? "changed" };
  };

  let kept: { path: string; fresh: boolean };
  try {
    kept = await keepRecoveryCopy(filePath, current);
  } catch (error) {
    if (!(await stillSame())) return outsideChange();
    throw new KeepingReplaceError(`${errorMessage(error)} 元のままです。`, "recovery");
  }
  /** 元に触れずに止める。いま作った控えは同じ中身の写しなので片づける（前からあった控えは消さない） */
  const stopUntouched = async (detail: string): Promise<KeepingReplaceResult> => {
    // 外で変わっていたら、控えは残す（変わる前の、ただ1つの写しになりうる）
    if (!(await stillSame())) return outsideChange();
    if (kept.fresh) await deleteOwnTemporary(path.toUri(kept.path));
    throw new KeepingReplaceError(detail, "placing");
  };

  const placed = await replaceFileIfStillSame(filePath, bytes, stillSame);
  if (placed === "replaced") return { kind: "placed" };
  if (placed === "refused") return outsideChange();
  if (placed === "not_staged") {
    return stopUntouched("新しい内容を保存できませんでした（ディスクの空き容量の不足など）。元のままです。");
  }

  if (!(await stillSame())) return outsideChange();
  try {
    await vscode.workspace.fs.delete(uri, { useTrash: false });
  } catch {
    return stopUntouched("ほかのアプリがこのファイルを開いているため、書き換えられませんでした。元のままです。");
  }
  try {
    await atomicWriteFile(filePath, bytes, { mode: "create" });
  } catch (error) {
    if (await putBackAfterFailedCreate(filePath, current)) {
      return stopUntouched("新しい内容を保存できませんでした（ディスクの空き容量の不足など）。元のままです。");
    }
    throw new KeepingReplaceError(errorMessage(error), "placing", kept.path);
  }
  return { kind: "placed" };
}

/** 名前も変わる置き換えが止まったとき */
export interface RenamedReplaceFailure {
  /** `rename`＝名前を変えられない（元のまま）、`changed`＝外で変わっていた、`write`＝中身を書けない */
  reason: "rename" | "changed" | "write";
  /** 作者に見せる文。`label` は「人物「…」のファイル」の形 */
  messageFor(label: string): string;
  /** 前の中身が、新しい名前のまま残っている（戻せなかった）。呼び手は控えの場所をここへ直す */
  stayedAt?: string;
  /** 作者が見に行く場所。**いま在るものだけ** */
  paths: string[];
}

/**
 * 設定資料の名前が変わり、ファイルの名前も変わる置き換えの**ただ1つの口**（人物・能力・場所・組織・
 * 世界観・伏線。設計書5.4.1）。**先にファイルの名前を変え、それから中身を `replaceKeepingRecovery` で書く**
 * （2026-12-25）。前は新しいほうを作ってから元を消していて、そのあいだに一覧を読んだ所が
 * 「重複しています」と読んだ。
 *
 * - 途中で落ちても、前の中身が新しい名前で1つ読める（読む側はファイル名の頭の番号だけを見る）
 * - 中身を書けなければ名前を戻す。戻せなければ、新しい名前に在ることを `stayedAt` で返す
 * - 中身を書いたあと、外（同期・別のアプリ）が前の名前で書き直していたら、外の中身を残し、自分の分を
 *   片づけて止める。残すと同じ番号の資料が2つになる
 *
 * 1手の置き換えが使えない場所（ブラウザ版）では、中身を書くあいだ一瞬だけファイルが無い。
 * 失敗しても前の中身は控えに残る。
 *
 * @returns 書けたら undefined
 */
export async function renameAndReplace(
  from: string,
  to: string,
  bytes: Uint8Array,
  snapshot: string
): Promise<RenamedReplaceFailure | undefined> {
  const fromUri = path.toUri(from);
  const toUri = path.toUri(to);
  // 名前を変えるだけでも「作られた」と知らせが来る。自分の分と分かるようにしておく
  writeObserver?.(to);
  try {
    await vscode.workspace.fs.rename(fromUri, toUri, { overwrite: false });
  } catch (error) {
    return {
      reason: "rename",
      messageFor: (label) => `${label}の名前を変えられませんでした（元のファイルはそのままです）: ${errorMessage(error)}`,
      paths: [],
    };
  }

  const changedMessage = (label: string): string => `${label}は読み込み後に変更されています。`;
  let failure: RenamedReplaceFailure;
  try {
    const written = await replaceKeepingRecovery(to, bytes, snapshot);
    if (written.kind === "placed") {
      // 確かめる読みが失敗しただけなら、保存は済んでいる。前の名前のファイルが本当に在れば、
      // 次に読むときに番号の重なりとして見つかる
      const cameBack = await readFileIfExists(fromUri).catch(() => undefined);
      if (!cameBack) return undefined;
      const cleaned = await deleteIfOwn(toUri, bytes);
      return {
        reason: "changed",
        messageFor: (label) =>
          cleaned ? changedMessage(label) : `${changedMessage(label)} 新しい名前のファイルも残っています。`,
        paths: cleaned ? [] : [from, to],
      };
    }
    failure = { reason: "changed", messageFor: changedMessage, paths: [] };
  } catch (error) {
    failure = {
      reason: "write",
      messageFor: (label) =>
        error instanceof KeepingReplaceError
          ? error.messageFor(label)
          : `${label}を保存できませんでした: ${errorMessage(error)}`,
      // 控えの段で止まったときの「触れなかったファイル」は、名前を戻せば要らない
      paths: error instanceof KeepingReplaceError && error.recoveryPath ? [error.recoveryPath] : [],
    };
  }

  // 戻すほうも自分の操作。ただし、前の名前に外のファイルが在れば、その知らせを消さない
  if (!(await readFileIfExists(fromUri).catch(() => bytes))) writeObserver?.(from);
  try {
    await vscode.workspace.fs.rename(toUri, fromUri, { overwrite: false });
    return failure;
  } catch (error) {
    const left = await readFileIfExists(toUri).catch(() => undefined);
    // 外で消された・作り直しまで失敗した。新しい名前には無いので、在るとは言わない
    if (!left) return failure;
    return {
      ...failure,
      messageFor: (label) =>
        `${failure.messageFor(label)} ファイルの名前も元へ戻せませんでした。いまは「${to}」にあります（${errorMessage(error)}）。`,
      ...(hashBytes(left) === snapshot ? { stayedAt: to } : {}),
      paths: [...failure.paths, to],
    };
  }
}

/** 自分の書いたファイルを、**その中身のままなら**消す。消せた（もう無い）なら true */
async function deleteIfOwn(uri: vscode.Uri, bytes: Uint8Array): Promise<boolean> {
  try {
    const current = await readFileIfExists(uri);
    if (!current) return true;
    if (hashBytes(current) !== hashBytes(bytes)) return false;
    await vscode.workspace.fs.delete(uri, { useTrash: false });
    return true;
  } catch {
    return false;
  }
}

/**
 * 消したあとに新しい中身を作れなかったとき、前の中身を元の場所へ戻す。戻せたら true。
 *
 * 1手の置き換えが使えない場所（ブラウザ版・NTFS でない置き場で掴まれたとき）だけで通る。戻さないと、
 * 控えには在っても、その場所からは無くなる。作品の設定（`config.json`）が無くなると、次から
 * 「設定なし」と読まれ、既定の置き場で動く（2026-12-24 に再現）
 */
export async function putBackAfterFailedCreate(filePath: string, previous: Uint8Array): Promise<boolean> {
  try {
    await atomicWriteFile(filePath, previous, { mode: "create" });
    return true;
  } catch {
    // 作りかけたのは前の中身なので、同じ中身で在れば戻っている。違えば、外で書かれたもの
    const now = await readFileIfExists(path.toUri(filePath)).catch(() => undefined);
    return now !== undefined && hashBytes(now) === hashBytes(previous);
  }
}

/** いまの中身を控えへ写す。いちばん新しい控えが同じ中身なら、それを使う */
export async function keepRecoveryCopy(
  filePath: string,
  current: Uint8Array
): Promise<{ path: string; fresh: boolean }> {
  const already = await newestRecoveryHolding(filePath, current);
  if (already) return { path: already, fresh: false };
  const recoveryPath = await createManagedRecoveryPath(filePath);
  await atomicWriteFile(recoveryPath, current, { mode: "create" });
  return { path: recoveryPath, fresh: true };
}

/** 置き換えを断られたときに繰り返す長さ。読み手の1回の読みは数ミリ秒で終わる */
const ONE_STEP_RETRY_MS = 500;

/**
 * 試験から1手の置き換えを止める（`false`）／製品の選び方へ戻す（`undefined`）。
 *
 * 単体テストの多くは `workspace.fs` を記憶の中の作り物にしているので、本物のディスクを
 * 触る Node の道を通すと一時ファイルが見えない。`test/unit/support/setup.ts` が全試験の前に
 * `false` を差し込み、`atomicWriteReplaceGap.test.ts` が `undefined` に戻して本物で確かめる。
 */
let oneStepOverride: false | undefined;

export function setOneStepReplaceForTests(value: false | undefined): void {
  oneStepOverride = value;
}

async function placeNewFile(
  destination: vscode.Uri,
  temporary: vscode.Uri,
  stagedHash: string
): Promise<void> {
  if (await readFileIfExists(destination)) {
    await deleteStagedFileBestEffort(temporary, stagedHash);
    throw new AtomicWriteFileError(
      `保存先「${fromUri(destination)}」は一時書き込み中に作成されました。`,
      "path_conflict",
      "not_saved",
      [fromUri(destination), fromUri(temporary)]
    );
  }

  try {
    await vscode.workspace.fs.rename(temporary, destination, {
      overwrite: false,
    });
  } catch (error) {
    await deleteStagedFileBestEffort(temporary, stagedHash);
    if (isFileExists(error) || await readFileIfExists(destination)) {
      throw new AtomicWriteFileError(
        `保存先「${fromUri(destination)}」が同時に作成されました。`,
        "path_conflict",
        "not_saved",
        [fromUri(destination), fromUri(temporary)]
      );
    }
    throw error;
  }

  const placed = await readFileIfExists(destination);
  if (!placed || hashBytes(placed) !== stagedHash) {
    throw manualRecoveryError(
      `配置直後に保存先「${fromUri(destination)}」が変更されました。`,
      [fromUri(destination)],
      "ambiguous"
    );
  }
}

async function replaceGuarded(
  destination: vscode.Uri,
  temporary: vscode.Uri,
  stagedHash: string,
  expectedHash: string
): Promise<void> {
  let proposal: vscode.Uri;
  try {
    proposal = path.toUri(await createManagedRecoveryPath(fromUri(destination)));
  } catch (error) {
    throw manualRecoveryError(
      `回復ディレクトリを準備できませんでした: ${errorMessage(error)}`,
      [fromUri(destination), recoveryDirectoryFor(fromUri(destination)), fromUri(temporary)],
      "not_saved"
    );
  }

  try {
    await vscode.workspace.fs.rename(temporary, proposal, { overwrite: false });
  } catch (error) {
    throw manualRecoveryError(
      `提案内容を回復パスへ移動できませんでした: ${errorMessage(error)}`,
      [fromUri(destination), fromUri(proposal), fromUri(temporary)],
      "not_saved"
    );
  }

  let retainedProposal: Uint8Array | undefined;
  try {
    retainedProposal = await readFileIfExists(proposal);
  } catch (error) {
    throw manualRecoveryError(
      `提案内容の回復ファイルを確認できませんでした: ${errorMessage(error)}`,
      [fromUri(destination), fromUri(proposal)],
      "not_saved"
    );
  }
  if (!retainedProposal || hashBytes(retainedProposal) !== stagedHash) {
    throw manualRecoveryError(
      `提案内容の回復ファイルが一時書き込み時の内容と一致しません。`,
      [fromUri(destination), fromUri(proposal)],
      "not_saved"
    );
  }

  let current: Uint8Array | undefined;
  try {
    current = await readFileIfExists(destination);
  } catch (error) {
    throw manualRecoveryError(
      `保存先を確認できませんでした: ${errorMessage(error)}`,
      [fromUri(destination), fromUri(proposal)],
      "not_saved"
    );
  }
  if (!current || hashBytes(current) !== expectedHash) {
    await pruneManagedRecoveries(fromUri(destination));
    throw new AtomicWriteFileError(
      `保存先「${fromUri(destination)}」は読み込み後に変更されました。提案内容は手動適用用に「${fromUri(proposal)}」へ残しました。`,
      "modified_externally",
      "not_saved",
      [fromUri(destination), fromUri(proposal)]
    );
  }

  // 公開FS APIには「期待した版なら置換」を一命令で行うCASがない。
  // ここから正規パスへ触れないことで、失敗時に拡張機能が正規ファイルを
  // 消失・上書きしていない、という不変条件を外部保存やクラッシュ越しにも守る。
  await pruneManagedRecoveries(fromUri(destination));
  throw new AtomicWriteFileError(
    `安全に既存ファイルを自動置換できないため保存しませんでした。提案内容を「${fromUri(proposal)}」から手動で反映してください。`,
    "path_conflict",
    "not_saved",
    [fromUri(destination), fromUri(proposal)]
  );
}

/** この呼び出しが作った一時ファイル（名前が乱数で、ほかの誰のものでもない）を片づける */
async function deleteOwnTemporary(file: vscode.Uri): Promise<void> {
  try {
    await vscode.workspace.fs.delete(file);
  } catch {
    // 作れてもいないか、消せない。残っても原稿には触れない
  }
}

async function deleteStagedFileBestEffort(
  file: vscode.Uri,
  expectedHash: string
): Promise<void> {
  try {
    const bytes = await readFileIfExists(file);
    if (!bytes || hashBytes(bytes) !== expectedHash) return;
    await vscode.workspace.fs.delete(file);
  } catch {
    // 同一性を確認できない一時ファイルは残し、本来の競合を呼び出し元へ返す。
  }
}

export async function createManagedRecoveryPath(
  canonicalPath: string
): Promise<string> {
  const directory = recoveryDirectoryFor(canonicalPath);
  await vscode.workspace.fs.createDirectory(path.toUri(directory));
  recoverySequence += 1;
  const timestamp = String(Date.now()).padStart(13, "0");
  const sequence = String(recoverySequence).padStart(8, "0");
  return path.join(
    directory,
    `${recoveryKey(canonicalPath)}-${timestamp}-${sequence}-${randomUuid()}.bak`
  );
}

/** 退避の写しの名前の形。**作る側（上）・整理（下）・一覧（`listManagedRecoveries`）で同じものを見る** */
function managedRecoveryPattern(key: string): RegExp {
  return new RegExp(
    `^${key}-(\\d{13})-\\d{8}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.bak$`,
    "i"
  );
}

export interface ManagedRecoveryEntry {
  /** 写しの場所 */
  path: string;
  /** 退避した時刻（名前の13桁。ミリ秒） */
  timestamp: number;
}

/**
 * そのファイルの退避の写しを、新しいものから並べる（タイムラインの欄。設計書6.119）。
 *
 * **名前の決め方を写さないためにここへ置いた。** 鍵（`recoveryKey`）と
 * 置き場（`recoveryDirectoryFor`）を外で組み直すと、片方を直した日に
 * 写しが見つからなくなる。読めなければ空を返す（欄が出ないだけで済む）。
 */
export async function listManagedRecoveries(
  canonicalPath: string
): Promise<ManagedRecoveryEntry[]> {
  const directory = recoveryDirectoryFor(canonicalPath);
  const pattern = managedRecoveryPattern(recoveryKey(canonicalPath));
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(path.toUri(directory));
  } catch {
    return [];
  }
  const found: ManagedRecoveryEntry[] = [];
  for (const [name, type] of entries) {
    if (type !== vscode.FileType.File) continue;
    const match = pattern.exec(name);
    if (!match) continue;
    found.push({ path: path.join(directory, name), timestamp: Number(match[1]) });
  }
  // 同じミリ秒に2つ作ることがあるので、時刻が同じなら連番まで見る（下の整理と同じ順）
  return found.sort((left, right) => right.timestamp - left.timestamp || right.path.localeCompare(left.path));
}

/**
 * いちばん新しい控えの中身が `bytes` と同じなら、その控えの場所。違う・無い・読めないなら undefined（写す側へ倒す）。
 *
 * **同じ中身の控えを増やさないため**（2026-12-24）。控えは1つの原稿につき5世代で、同じものが並ぶと、
 * そこにしか無い前の文が枠から押し出されて消える。見るのはいちばん新しい1つだけ——古い控えに同じ中身が
 * あっても、そちらは先に整理されるので、写したことにできない。
 */
export async function newestRecoveryHolding(
  canonicalPath: string,
  bytes: Uint8Array
): Promise<string | undefined> {
  const [newest] = await listManagedRecoveries(canonicalPath);
  if (!newest) return undefined;
  try {
    const kept = await vscode.workspace.fs.readFile(path.toUri(newest.path));
    return hashBytes(kept) === hashBytes(bytes) ? newest.path : undefined;
  } catch {
    return undefined;
  }
}

export async function pruneManagedRecoveries(
  canonicalPath: string,
  /** いま写した控え。パソコンの時計が戻っていて「古い」に並んでも、これは消さない */
  justKept?: string
): Promise<void> {
  const directory = recoveryDirectoryFor(canonicalPath);
  const key = recoveryKey(canonicalPath);
  const pattern = managedRecoveryPattern(key);

  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(path.toUri(directory));
  } catch {
    return;
  }

  // 同一ファイルの手動適用用提案は、この拡張機能が作った最新5件だけを残す。
  const obsolete = entries
    .filter(([name, type]) => type === vscode.FileType.File && pattern.test(name))
    .map(([name]) => name)
    .sort((left, right) => right.localeCompare(left))
    .slice(RECOVERY_GENERATIONS_PER_FILE)
    .filter((name) => justKept === undefined || name !== path.basename(justKept));
  for (const name of obsolete) {
    try {
      await vscode.workspace.fs.delete(path.toUri(path.join(directory, name)));
    } catch {
      // 回復物の整理失敗で、完了済みの保存を失敗扱いにしない。
    }
  }
}

async function readFileIfExists(uri: vscode.Uri): Promise<Uint8Array | undefined> {
  try {
    return await vscode.workspace.fs.readFile(uri);
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
}

function manualRecoveryError(
  message: string,
  paths: string[],
  persistenceState: AtomicWritePersistenceState
): AtomicWriteFileError {
  return new AtomicWriteFileError(
    `${message} データを失わないため関連ファイルを残しました。手動で確認してください: ${paths.join(
      ", "
    )}`,
    "path_conflict",
    persistenceState,
    paths
  );
}

function recoveryDirectoryFor(canonicalPath: string): string {
  return path.join(path.dirname(canonicalPath), RECOVERY_DIRECTORY_NAME);
}

function recoveryKey(canonicalPath: string): string {
  return sha256Text(path.normalizeForComparison(canonicalPath));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isFileNotFound(error: unknown): boolean {
  return error instanceof vscode.FileSystemError && error.code === "FileNotFound";
}

function isFileExists(error: unknown): boolean {
  return error instanceof vscode.FileSystemError && error.code === "FileExists";
}

function hashBytes(bytes: Uint8Array): string {
  return sha256Bytes(bytes);
}
