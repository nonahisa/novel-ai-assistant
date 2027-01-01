import { hasMarkerLines, mayHaveConflictMarkers } from "./conflictMarkers";
import { hasUnsavedEdits } from "./documentDirty";
import * as vscode from "vscode";
import { fromUri } from "./paths";
import * as path from "./paths";
import { hashBytes } from "./hash";
import { decodeBytes, hasConflictMarkers } from "./textDecode";
import type { Encoding, TextFileContent } from "./textDecode";
import {
  encodePreservingFormat,
  encodeTextFragment,
} from "./textEncodePreserving";
import {
  atomicWriteFile,
  AtomicWriteFileError,
  createManagedRecoveryPath,
  newestRecoveryHolding,
  pruneManagedRecoveries,
  putBackAfterFailedCreate,
  replaceFileIfStillSame,
} from "./atomicWrite";
import type { Eol } from "../models/types";
import { notifyWorkRecordWritten } from "./workRecordSignal";
import { logLine } from "./logger";
import {
  describeSubstitutions,
  describeUnencodable,
  substituteForShiftJis,
  type UnencodableChar,
} from "./sjisFallback";
import { planUtf8Conversion } from "./sjisToUtf8";

// バイト列の読み方（文字コード・改行・ハッシュ）は `textDecode.ts` にある
// ——`vscode` の要らない部分なので、外から呼ぶ束（設計書6.87.8）が
// 同じ判定を通せるように分けてある。**使う側はこれまでどおりここを指す**
export { decodeBytes };
export type { Encoding, TextFileContent };
// 改行コードの型は `models` に置いてある（走査の結果も持つため）。
// ここからは、これまでどおりの名前で再輸出する
export type { Eol };

export async function readTextFile(
  filePath: string
): Promise<TextFileContent> {
  const bytes = await vscode.workspace.fs.readFile(path.toUri(filePath));
  return decodeBytes(bytes);
}

/**
 * 本文への書き込みの共通の入口の関所（作者の裁定、2026-10-28「校閲中の範囲は書けなくする」）。
 *
 * 編集部が校閲中の話は、作者の本文への書き込み（AI の書き戻し・提案の適用・改行の統一…）を
 * 断る。拡張機能の起動時に `features/editorLockGuard.ts` が差し込む（ここは鍵の置き場や
 * 作品の登録簿を知らない）。**断る理由の文を返す**。書いてよければ `undefined`。
 */
export type BodyWriteGuard = (filePath: string) => Promise<string | undefined>;

let bodyWriteGuard: BodyWriteGuard | undefined;

export function setBodyWriteGuard(guard: BodyWriteGuard | undefined): void {
  bodyWriteGuard = guard;
}

/**
 * その話へ書けない理由（編集部が校閲中）。書いてよければ undefined。
 *
 * **開いている文書へ当てて保存する道のため**（台本の書式への変換。設計書6.70.4）。下の書く口は
 * 関所を自分で通すが、`WorkspaceEdit` で当てる道はここを通らないので、呼ぶ側が先に訊く。
 * 判定は同じ関所——写しを作ると、片方の道だけ校閲中に書けてしまう日が来る。
 */
export async function bodyWriteRefusal(filePath: string): Promise<string | undefined> {
  return bodyWriteGuard ? bodyWriteGuard(filePath) : undefined;
}

export type WriteTextFailureReason =
  | "editor_locked"
  | "modified_externally"
  | "path_conflict"
  | "conflict_markers"
  | "unsaved_changes"
  | "encoding_error";

export type WriteTextFileResult =
  /**
   * 書けた。`recoveryPath` は書き換える前の本文を退避した先
   * （`.novelai-recovery` の中の `.bak`）。**「元に戻す」を出すのに要る**——
   * この関数は「削除→作り直し」で書くため、VS Codeの取り消し履歴には
   * 載らず Ctrl+Z では戻せない（設計書6.12.5）。
   */
  | { ok: true; recoveryPath?: string }
  | {
      ok: false;
      reason: WriteTextFailureReason;
      detail?: string;
      recoveryPaths?: string[];
    };

export interface WriteTextFileOptions {
  /**
   * **書かなかった行の改行コードまで、`original.eol` に揃え直す。**
   *
   * 既定（`false`）は、これまでどおり**変わらなかったところの元バイトを
   * そのまま置く**——1文字直しただけで全行が変更扱いになるのを防ぐための
   * 決まりで（設計書5.4.2）、そこには改行のバイトも含まれる。つまり
   * **本文が同じなら、`eol` に別の値を渡しても1バイトも変わらない。**
   *
   * 「改行コードを揃える」（`features/eolUnify.ts`）だけは、変えたいものが
   * その改行そのものなので、ここを `true` にして通る。**本文の文字は
   * 1文字も変わらない**（改行以外のバイトは元のまま置く）。
   */
  rewriteEol?: boolean;
}

/**
 * 読み込み時と同じ形式で書き戻す。
 *
 * @param expectedHash 読み込み時のハッシュ。ディスク上の現在の内容と
 *   一致しない場合は書き込まず `{ ok: false, reason: "modified_externally" }` を返す
 *   （外部編集による上書き事故の防止）。
 */
export async function writeTextFilePreservingFormat(
  filePath: string,
  newText: string,
  original: Pick<TextFileContent, "encoding" | "eol" | "hasTrailingNewline">,
  expectedHash: string,
  options: WriteTextFileOptions = {}
): Promise<WriteTextFileResult> {
  // 編集部が校閲中の話は書かない（理由を返す。どの道で断ったかは関所がログへ残す）
  if (bodyWriteGuard) {
    const refusal = await bodyWriteGuard(filePath);
    if (refusal) return { ok: false, reason: "editor_locked", detail: refusal };
  }

  if (hasUnsavedChanges(filePath)) {
    return { ok: false, reason: "unsaved_changes" };
  }

  if (hasConflictMarkers(newText)) {
    return { ok: false, reason: "conflict_markers" };
  }

  return replaceBodyBytes(filePath, expectedHash, (current) => {
    // バイト列の作り方は `textEncodePreserving.ts`（MCP の取り込みも同じものを通る。6.115）
    const encoded = encodePreservingFormat(current, newText, original, {
      rewriteEol: options.rewriteEol === true,
    });
    if (!encoded.ok) {
      // どの字がどこにあるかを、知らせの文に添えられるように返す（作者が直す場所を探さずに済む）
      return {
        ok: false,
        reason: "encoding_error",
        detail: unencodableDetail(encoded.unencodable),
      };
    }
    if (encoded.substitutions.length > 0) {
      // 置き換えは作者に知らせない（作者の決定 2026-11-08）。ログには、何を何に何個かだけ残す（本文の前後は書かない）
      logLine(
        `Shift_JIS の原稿へ書くため、字を置き換えました（${path.basename(filePath)}）：${describeSubstitutions(encoded.substitutions)}`
      );
    }
    return { ok: true, bytes: encoded.bytes };
  });
}

/**
 * Shift_JIS の原稿を UTF-8 にして書き直す（設計書5.4.2、0.149.0。「原稿 UTF-8 変換」）。
 *
 * **文字コードを変えるので、`writeTextFilePreservingFormat` の「変わった所だけ置き換える」は
 * 使えない**（全部の字の符号が変わる）。バイト列は `sjisToUtf8.ts` が生のバイトから作り、
 * 本文の字と改行のバイトは1つも変えない。書き込みの手順と関所（校閲中・未保存・競合の印・
 * ハッシュの3回の照合・控え→削除→作り直し・控えの世代）は、本文の書き戻しと同じものを通る
 * （写しを作ると、片方だけ直る日が来る）。
 *
 * Shift_JIS でない・読めないバイトがある話は `encoding_error` で断る（呼ぶ側は先に
 * `planUtf8Conversion` で見分けているので、ここへ来るのは照合のあとに変わったときだけ）。
 */
export async function convertTextFileToUtf8(
  filePath: string,
  expectedHash: string,
  options: { bom: boolean }
): Promise<WriteTextFileResult> {
  if (bodyWriteGuard) {
    const refusal = await bodyWriteGuard(filePath);
    if (refusal) return { ok: false, reason: "editor_locked", detail: refusal };
  }
  if (hasUnsavedChanges(filePath)) {
    return { ok: false, reason: "unsaved_changes" };
  }
  return replaceBodyBytes(filePath, expectedHash, (current) => {
    const plan = planUtf8Conversion(current, options);
    if (plan.kind === "convert") return { ok: true, bytes: plan.bytes };
    if (plan.reason === "conflict_markers") return { ok: false, reason: "conflict_markers" };
    return {
      ok: false,
      reason: "encoding_error",
      detail:
        plan.reason === "undecodable"
          ? "Shift_JIS として読み取れないバイトがあります"
          : "Shift_JIS の原稿ではありません",
    };
  });
}

/**
 * Google ドライブで受け取った中身で、既にあるファイルを置き換える（設計書5.10.9。段階3）。
 *
 * **受け取ったバイトをそのまま書く**（文字コード・改行・BOM を手元の形へ直さない）。
 * ドライブの同期は中身のハッシュで2台をそろえるので、手元の形へ直して書くと、書けた中身の
 * ハッシュが向こうと違い、系譜が進まずに毎回「書けませんでした」になる（直すたびに送り返して
 * 2台で永久に往復する）。中身の形は、もう1台の同じファイルの形そのものである。
 *
 * それ以外の守りは本文の書き戻しと同じものを通る（写しを作ると、片方だけ直る日が来る）：
 * 校閲中の話は書かない・未保存の文書があれば書かない・受け取った中身にも今の中身にも
 * 競合の印があれば書かない・ハッシュを3回照らす・今の中身を回復先へ控えてから消して
 * 作り直す（5世代）。本文だけでなく設定資料・人物の JSON もこの道で書く——どれも控えが残る。
 */
export async function replaceFileWithReceivedBytes(
  filePath: string,
  bytes: Uint8Array,
  expectedHash: string
): Promise<WriteTextFileResult> {
  if (bodyWriteGuard) {
    const refusal = await bodyWriteGuard(filePath);
    if (refusal) return { ok: false, reason: "editor_locked", detail: refusal };
  }
  if (hasUnsavedChanges(filePath)) {
    return { ok: false, reason: "unsaved_changes" };
  }
  if (mayHaveConflictMarkers(bytes) && decodeBytes(bytes).hasConflictMarkers) {
    return { ok: false, reason: "conflict_markers" };
  }
  return replaceBodyBytes(filePath, expectedHash, () => ({ ok: true, bytes }));
}

/**
 * 競合の印の入った本文を、残すと決めた文へ置き換える（残す文を選ぶ画面。設計書5.5.4）。
 *
 * `bytes` は、いまのファイルから印の行と選ばなかった側の行を取り除いたもの（`keepConflictSide`）なので、
 * 文字コード・改行は変わらない。守りは本文の書き戻しと同じものを通る：未保存の文書があれば書かない・
 * ハッシュを3回照らす・今の中身（**2台の文が両方入ったまま**）を回復先へ控えてから置き換える（5世代）。
 *
 * 違うのは1つだけ——**今の中身に印があるのは当然**なので、それでは止めない。編集者が校閲中の話かは
 * 呼び手が見る（git の合流の続きなら、git が書き戻すのと同じなので止めない）。
 */
export async function settleConflictedText(
  filePath: string,
  bytes: Uint8Array,
  expectedHash: string
): Promise<WriteTextFileResult> {
  if (hasUnsavedChanges(filePath)) {
    return { ok: false, reason: "unsaved_changes" };
  }
  // 「=======」だけの行は作者の飾りのことがあるので、見ない（印の始まりと終わりだけを見る）
  if (hasMarkerLines(decodeBytes(bytes).text)) {
    return { ok: false, reason: "conflict_markers" };
  }
  return replaceBodyBytes(filePath, expectedHash, () => ({ ok: true, bytes }), { settling: true });
}

type BytesBuildResult =
  | { ok: true; bytes: Uint8Array }
  | Extract<WriteTextFileResult, { ok: false }>;

/**
 * 本文のファイルを、作ったバイト列へ置き換える（本文の書き込みの共通の後半）。
 *
 * 読み直し → 競合の印 → ハッシュの照合 → バイト列を作る → 控えへ写す → 消す → 作り直す。
 * `build` には照合を通った**いまのディスクのバイト**を渡す。
 */
async function replaceBodyBytes(
  filePath: string,
  expectedHash: string,
  build: (current: Uint8Array) => BytesBuildResult,
  /** 競合の印を片づけるところか（いまの中身に印があっても止めない） */
  options: { settling?: boolean } = {}
): Promise<WriteTextFileResult> {
  const uri = path.toUri(filePath);
  let current: Uint8Array;
  try {
    current = await vscode.workspace.fs.readFile(uri);
  } catch {
    // ファイルが消えている場合も外部変更として扱う
    return { ok: false, reason: "modified_externally" };
  }

  if (!options.settling && decodeBytes(current).hasConflictMarkers) {
    return { ok: false, reason: "conflict_markers" };
  }

  if (hashBytes(current) !== expectedHash) {
    return { ok: false, reason: "modified_externally" };
  }

  const built = build(current);
  if (!built.ok) return built;
  const bytes = built.bytes;

  /**
   * 公開FS APIには「期待した版なら置換」を一命令で行う原子的CASが無い
   * （`atomicWrite.ts` の `replaceGuarded` は、そのため正規パスへは触れず
   * 必ず失敗する）。人物設定など既存レコードの更新と同じ
   * 「①今の原稿を回復先へコピー → ②元ファイルを削除 → ③新しい内容で作り直す」
   * の手順で書き戻す。
   *
   * **退避は `rename` ではなく「コピー＋削除」で行う。** `rename` で退避すると、
   * そのファイルがエディターで開いている場合にVS Codeが開いたタブを
   * リネーム先（回復フォルダの中の `.bak` ファイル）へ追従させてしまい、
   * 開いていたタブが本文と無関係な回復ファイルを指したまま取り残される
   * （実機で発覚、2026-08-12・2026-08-13）。`delete` はリネームと違い
   * 「追従先」が無いため、この事故が起きない。
   */
  let recoveryPath: string;
  try {
    recoveryPath = await createManagedRecoveryPath(filePath);
  } catch (error) {
    return {
      ok: false,
      reason: "path_conflict",
      detail: `回復先を準備できませんでした: ${describeError(error)}`,
    };
  }

  let recheck: Uint8Array;
  try {
    // 退避の直前にもう一度ハッシュを確かめる。ここまでの間に
    // 外部から書き換えられている可能性がわずかに残るため
    recheck = await vscode.workspace.fs.readFile(uri);
    if (hashBytes(recheck) !== expectedHash) {
      return { ok: false, reason: "modified_externally" };
    }
  } catch {
    return { ok: false, reason: "modified_externally" };
  }

  // いちばん新しい控えが同じ中身なら、それを今回の控えにする（同じものを増やすと、前の控えが5世代の枠から出る）
  const already = await newestRecoveryHolding(filePath, recheck);
  if (already) recoveryPath = already;
  try {
    // 今の原稿を回復先へコピーする（まだ元ファイルには触れない）
    if (!already) await atomicWriteFile(recoveryPath, recheck, { mode: "create" });
  } catch (error) {
    const detail =
      error instanceof AtomicWriteFileError
        ? error.message
        : describeError(error);
    return {
      ok: false,
      reason: "path_conflict",
      detail: `回復先へコピーできませんでした: ${detail}`,
    };
  }

  /*
    書き換える直前に、もう一度だけ照らす。控えを写しているあいだに外（同期・別のアプリ）で
    書かれた字は、控えにも新しい中身にも無いので、そのまま書き換えるとどこにも残らない。
    打ち始めた字（未保存）は、読み直しを待つ間のぶんも拾えるよう最後に見る。
    外で消された・動かされたときも止める（元の場所に作り直すと、同じ話が2つになりうる）
  */
  let refusal: "modified_externally" | "unsaved_changes" | undefined;
  const stillSame = async (): Promise<boolean> => {
    try {
      const latest = await vscode.workspace.fs.readFile(uri);
      refusal = hashBytes(latest) !== expectedHash ? "modified_externally" : undefined;
    } catch {
      refusal = "modified_externally";
    }
    if (!refusal && hasUnsavedChanges(filePath)) refusal = "unsaved_changes";
    return refusal === undefined;
  };
  /**
   * いま作った控えを片づける。**ディスクの原稿が照合したままと分かっているときだけ**呼ぶ
   * （控えは同じ中身の写し）。残すと、止まるたびに1つ増え、次に書けたときの整理（5世代）で
   * 前の版が押し出される。外で変わっていたときは、変わる前の唯一の写しになりうるので残す。
   * 前からあった控えを使った回は、作者のものなので消さない
   */
  const dropFreshRecovery = async (): Promise<void> => {
    if (already) return;
    try {
      await vscode.workspace.fs.delete(path.toUri(recoveryPath), { useTrash: false });
    } catch {
      // 片づけられなくても、同じ中身の控えが1つ余るだけ
    }
  };
  const stopped = async (): Promise<WriteTextFileResult> => {
    if (refusal === "unsaved_changes") await dropFreshRecovery();
    return { ok: false, reason: refusal ?? "modified_externally" };
  };
  /** 書けない事情があって、原稿に触れずに止める */
  const stoppedUntouched = async (detail: string): Promise<WriteTextFileResult> => {
    if (!(await stillSame())) return stopped();
    await dropFreshRecovery();
    return { ok: false, reason: "path_conflict", detail };
  };

  /*
    まず、1回の名前の変更で入れ替える（保存先が「無い」瞬間を作らない。2026-12-23）。
    消してから作り直す道では、その間に VS Code や PC が落ちると本文の場所にファイルが無く、
    読み手（同期・ほかのアプリ）からも一瞬「無い」と見えた
  */
  const placed = await replaceFileIfStillSame(filePath, bytes, stillSame);
  if (placed === "refused") return stopped();
  if (placed === "not_staged") {
    return stoppedUntouched("新しい内容を保存できませんでした（ディスクの空き容量の不足など）。原稿は元のままです。");
  }
  if (placed === "replaced") {
    await pruneManagedRecoveries(filePath, recoveryPath);
    notifyWorkRecordWritten(filePath);
    return { ok: true, recoveryPath };
  }

  // 1手の入れ替えが使えない場所（ブラウザ版・ほかのアプリが掴んでいる）だけ、消して作り直す
  if (!(await stillSame())) return stopped();
  try {
    await vscode.workspace.fs.delete(uri, { useTrash: false });
  } catch {
    // 削除できなければ、原稿にはまだ触れていない
    return stoppedUntouched("ほかのアプリが原稿を開いているため、書き換えられませんでした。原稿は元のままです。");
  }

  try {
    await atomicWriteFile(filePath, bytes, { mode: "create" });
  } catch (error) {
    if (await putBackAfterFailedCreate(filePath, recheck)) {
      return stoppedUntouched("新しい内容を保存できませんでした（ディスクの空き容量の不足など）。原稿は元のままです。");
    }
    // 新しい内容の配置に失敗しても、元の原稿は退避先にそのまま残っている
    const detail =
      error instanceof AtomicWriteFileError
        ? error.message
        : describeError(error);
    return {
      ok: false,
      reason: "path_conflict",
      detail: `元の原稿は「${recoveryPath}」に退避されています。${detail}`,
      recoveryPaths: [recoveryPath],
    };
  }

  await pruneManagedRecoveries(filePath, recoveryPath);
  // 退避の写しが1つ増えた。タイムラインの欄に出させる（`workspace.fs` で書いたので保存の知らせは来ない）
  notifyWorkRecordWritten(filePath);
  // 退避先を呼び出し側へ返す。いま作ったものが最新なので、
  // pruneManagedRecoveries（5世代まで残す）で消えることはない
  return { ok: true, recoveryPath };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 書けない字の場所の文（知らせの末尾に添える。`encoding_error` の `detail`） */
function unencodableDetail(found: readonly UnencodableChar[]): string | undefined {
  if (found.length === 0) return undefined;
  return `Shift_JIS で書けない字：${describeUnencodable(found)}`;
}

/**
 * 新しいファイルとして書き出すためのバイト列を作る。
 *
 * 競合の「両方を残す」（設計書5.5.4）で、別環境の版を
 * 別ファイルへ残すときに使う。**元のファイルと同じ文字コード・
 * 改行コードで書く。** 片方だけUTF-8/LFになると、あとで見比べる
 * ときに全行が変更扱いになって差分が読めなくなる。
 *
 * Shift_JISで表せない文字が混ざっていたら undefined を返す。
 * 代替文字に置き換えて「保存できた」ことにすると本文が壊れる。
 */
export function encodeForNewFile(
  text: string,
  original: Pick<TextFileContent, "encoding" | "eol" | "hasTrailingNewline">
): Uint8Array | undefined {
  let normalized = text.replace(/\r\n?/g, "\n");
  if (original.hasTrailingNewline && !normalized.endsWith("\n")) {
    normalized += "\n";
  } else if (!original.hasTrailingNewline) {
    normalized = normalized.replace(/\n+$/, "");
  }

  // 新しく作る話も、書き戻しと同じ表で置き換える（Shift_JIS の作品へ取り込んだ文の「〜」で止めない）
  if (original.encoding === "shift_jis") {
    const substituted = substituteForShiftJis(normalized);
    normalized = substituted.text;
    if (substituted.substitutions.length > 0) {
      logLine(`Shift_JIS の新しいファイルへ書くため、字を置き換えました：${describeSubstitutions(substituted.substitutions)}`);
    }
  }

  const body = encodeTextFragment(
    normalized.replace(/\n/g, original.eol),
    original.encoding
  );
  if (!body) return undefined;
  if (original.encoding !== "utf8-bom") return body;

  const withBom = new Uint8Array(body.length + 3);
  withBom.set([0xef, 0xbb, 0xbf]);
  withBom.set(body, 3);
  return withBom;
}

/**
 * 内容のハッシュは `hash.ts` へ移した（設計書6.87.3）。
 *
 * **ここに置いたままだと、`hashText` を1つ借りるだけの `chunker.ts` が
 * `vscode` 依存になる。** 呼び出し側（`textFile.hashText` と書いている
 * 箇所）は変えなくてよいように、ここから再輸出する。
 */
export { hashBytes, hashText } from "./hash";

/** 現在ディスク上にあるファイルのハッシュを取得する */
export async function currentFileHash(
  filePath: string
): Promise<string | undefined> {
  try {
    const bytes = await vscode.workspace.fs.readFile(
      path.toUri(filePath)
    );
    return hashBytes(bytes);
  } catch {
    return undefined;
  }
}

/**
 * エディタで開いている未保存の内容を優先して取得する。
 * 文字数計測では書きかけの内容を反映する必要があるため。
 */
export function getOpenDocumentText(filePath: string): string | undefined {
  const doc = vscode.workspace.textDocuments.find(
    (d) => sameFilePath(fromUri(d.uri), filePath)
  );
  if (!doc) return undefined;
  return doc.getText();
}

/** 未保存の変更があるか */
export function hasUnsavedChanges(filePath: string): boolean {
  const doc = vscode.workspace.textDocuments.find(
    (d) => sameFilePath(fromUri(d.uri), filePath)
  );
  return doc !== undefined && hasUnsavedEdits(doc);
}

/**
 * 同じファイルか。比べ方は `paths.isSamePath` の1か所（2026-09-24）。
 * ブラウザ版では、開いた文書の場所（`fromUri`）の日本語が符号化されて来るので、
 * そのまま比べると開いている話の書きかけが文字数に入らなかった
 */
export function sameFilePath(left: string, right: string): boolean {
  return path.isSamePath(left, right);
}
