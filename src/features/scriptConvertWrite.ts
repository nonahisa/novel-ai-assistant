import { hasUnsavedEdits } from "../core/documentDirty";
import { saveDocument } from "../core/documentSave";
import * as vscode from "vscode";
import * as path from "../core/paths";
import { toLf } from "../core/eolSpace";
import { logFailure, useLogFile } from "../core/logger";
import { keepPreviousVersion } from "../core/previousVersionStore";
import { PREVIOUS_VERSIONS_DIR } from "../core/previousVersions";
import type { ScriptConversion } from "../core/scriptConvert";
import { describeUnencodable } from "../core/sjisFallback";
import { hasConflictMarkers } from "../core/textDecode";
import { encodePreservingFormat } from "../core/textEncodePreserving";
import {
  bodyWriteRefusal,
  currentFileHash,
  decodeBytes,
  writeTextFilePreservingFormat,
  type TextFileContent,
} from "../core/textFile";
import { UTF8_CONVERT_HINT, asSentence } from "../core/utf8ConvertHint";
import { reloadOpenDocumentAfterWrite } from "./reloadAfterWrite";
import type { WorkEntry } from "../models/types";

/**
 * 台本の書式への変換（設計書6.70.4）の、原稿を読む所と書き換える所。画面は `scriptConvert.ts`。
 *
 * ## 既にある口（`openDocumentEdit.ts`）を使わない理由
 *
 * あちらは未保存の変更がある文書を断る。この機能は、作者が見ている中身（打ちかけの字も含む）を
 * 見せてから変えるので、未保存の文書にも当てる。あちらが持っていた守りは、ここに入れ直してある：
 *
 * - **校閲のロック**：文書へ当てる道は本文の関所を通らないので、`bodyWriteRefusal` で訊く
 * - **見せたものと同じか**：書く直前にもう一度読み、プレビューの本文と1字でも違えば書かない
 * - **変わった行だけ**：行ごとの置き換えを1つの `WorkspaceEdit` にまとめる（Ctrl+Z 1回で戻る）。
 *   間の行と改行には触れない
 * - **改行の混ざったファイル**：未保存でなければ文書へ当てずディスクへ書く（VS Code は開くときに
 *   改行を1種類へ揃えるので、保存すると触っていない行の改行まで変わる）
 */

/** いまの原稿（作者が見ている中身） */
export interface ScriptManuscript {
  filePath: string;
  /** LF 空間の本文。開いていれば未保存の字も含む */
  text: string;
  /** ディスクの中身の形（文字コード・改行・ハッシュ） */
  content: TextFileContent;
  /** ディスクのバイト */
  bytes: Uint8Array;
  /** 開いている文書へ当てるなら、その文書。無ければディスクへ書く */
  document?: vscode.TextDocument;
  /** `document` を読んだときの版 */
  version?: number;
}

export type ReadScriptManuscriptResult =
  | { ok: true; manuscript: ScriptManuscript }
  | { ok: false; message: string };

function openDocumentOf(filePath: string): vscode.TextDocument | undefined {
  return vscode.workspace.textDocuments.find(
    (document) => !document.isClosed && path.isSamePath(path.fromUri(document.uri), filePath)
  );
}

/** いまの原稿を読む。変換を始めてはいけない状態なら、作者に見せる理由を返す */
export async function readScriptManuscript(filePath: string): Promise<ReadScriptManuscriptResult> {
  const name = path.basename(filePath);
  const refusal = await bodyWriteRefusal(filePath);
  if (refusal) return { ok: false, message: refusal };

  let bytes: Uint8Array;
  try {
    bytes = await vscode.workspace.fs.readFile(path.toUri(filePath));
  } catch (error) {
    return { ok: false, message: `「${name}」を読み込めませんでした（${messageOf(error)}）。` };
  }
  const content = decodeBytes(bytes);
  const document = openDocumentOf(filePath);
  const text = document ? toLf(document.getText()) : content.text;
  if (content.hasConflictMarkers || hasConflictMarkers(text)) {
    return {
      ok: false,
      message: `「${name}」に競合の印（<<<<<<<）が残っているため、変換しません。先に、どちらの文を残すか選んで直してください。`,
    };
  }
  if (!document) return { ok: true, manuscript: { filePath, text, content, bytes } };

  if (hasUnsavedEdits(document) ? misreadEncoding(document, text, content) : text !== content.text) {
    // 文字コードの読み違い（保存すると化けた字で書かれる）か、外の変更をまだ読み直していない
    return {
      ok: false,
      message: `開いている「${name}」の中身がファイルと違うため、変換しません。原稿を開き直してから、もう一度お試しください。`,
    };
  }
  if (!hasUnsavedEdits(document) && content.hasMixedEol) {
    return { ok: true, manuscript: { filePath, text, content, bytes } };
  }
  return {
    ok: true,
    manuscript: { filePath, text, content, bytes, document, version: document.version },
  };
}

/**
 * 未保存の文書が、ファイルの文字コードを読み違えて開かれているか。
 *
 * 未保存の文書は中身がディスクと違うので、字の一致では確かめられない。VS Code が教えてくれる
 * 文字コード（1.100 から）と、読めなかった字の印（U+FFFD）で見る。
 */
function misreadEncoding(
  document: vscode.TextDocument,
  text: string,
  content: TextFileContent
): boolean {
  const replacement = String.fromCharCode(0xfffd);
  if (text.includes(replacement) && !content.text.includes(replacement)) return true;
  const declared = (document as { encoding?: unknown }).encoding;
  if (typeof declared !== "string") return false;
  // 英数字だけ・空のファイルは、文字コードがバイトから決まらない（どれで開いても同じ字になる）
  if ([...content.text].every((char) => char.charCodeAt(0) < 0x80)) return false;
  return (declared === "shiftjis") !== (content.encoding === "shift_jis");
}

export type ScriptConvertWriteResult =
  /**
   * 書けた。`saved` が偽なら、開いている原稿には入ったが保存できていない。`via` はどちらの道で
   * 書いたか（Ctrl+Z で戻るのは、文書へ当てたときだけ）
   */
  | { ok: true; saved: boolean; via: "document" | "disk"; keptPath?: string }
  /** 原稿は書き換えていない。`keptPath` があれば、写しだけは残っている */
  | { ok: false; message: string; keptPath?: string };

/**
 * 変換を原稿へ書く。
 *
 * @param shown プレビューで見せた原稿
 * @param keep 以前のバージョンを残すか。残すなら、**写しを書いて確かめてから**原稿を書き換える
 */
export async function writeScriptConversion(input: {
  work: WorkEntry;
  shown: ScriptManuscript;
  conversion: ScriptConversion;
  keep: boolean;
  at: Date;
}): Promise<ScriptConvertWriteResult> {
  const { work, shown, conversion } = input;
  const { filePath } = shown;
  const name = path.basename(filePath);
  const stale = `「${name}」は、確認している間に変わったため書き換えていません。もう一度「台本の書式への変換」を押してください。`;

  // 選んでいる間に、ほかの機能が記録の書き先を別の作品へ向けていることがある
  useLogFile(work.folderPath);
  // 選んでいる間に鍵が掛かった・打った・保存した・外で変わった、のどれでも、いまの形で読み直す
  const again = await readScriptManuscript(filePath);
  if (!again.ok) return again;
  const now = again.manuscript;
  if (now.text !== shown.text || now.content.encoding !== shown.content.encoding) {
    return { ok: false, message: stale };
  }
  /*
    **未保存の文書では、字を比べるだけではファイルの側の変化が見えない**（同期・別の機械の直しが
    ディスクに入っても、開いている中身は見せたときのまま）。ハッシュが違い、しかも見せた中身でも
    なければ、ほかの人の直しとみなして止める。見せた中身に変わっただけ（自動保存）なら進める
  */
  if (
    now.document !== undefined &&
    hasUnsavedEdits(now.document) &&
    now.content.hash !== shown.content.hash &&
    now.content.text !== shown.text
  ) {
    return { ok: false, message: stale };
  }

  let keptPath: string | undefined;
  if (input.keep) {
    const copy = previousBytesOf(now);
    const kept = copy.ok
      ? await keepPreviousVersion({
          workFolder: work.folderPath,
          episodePath: filePath,
          bytes: copy.bytes,
          at: input.at,
        })
      : copy;
    if (!kept.ok) {
      logFailure("台本の書式への変換の前の写し", { 話: name, 詳細: kept.detail });
      return {
        ok: false,
        message: `「${PREVIOUS_VERSIONS_DIR}」にコピーを保存できなかったため、「${name}」は書き換えていません。${asSentence(kept.detail)}`,
      };
    }
    keptPath = kept.filePath;
  }
  const kept = keptPath === undefined ? {} : { keptPath };

  if (!now.document) {
    const written = await writeTextFilePreservingFormat(
      filePath,
      conversion.text,
      now.content,
      now.content.hash
    );
    if (written.ok) {
      // 改行の混ざった原稿は、開いたままディスクへ書いている。画面を最新にする
      await reloadOpenDocumentAfterWrite(filePath, work);
      return { ok: true, saved: true, via: "disk", ...kept };
    }
    logFailure("台本の書式への変換", { 話: name, 詳細: `${written.reason} ${written.detail ?? ""}` });
    return { ok: false, ...kept, message: describeWriteFailure(name, written.reason, written.detail, stale) };
  }

  // 外で書き換わったファイルへは当てない（当てても、保存が「ファイルのほうが新しい」で断られる）
  if ((await currentFileHash(filePath)) !== now.content.hash) {
    return { ok: false, message: stale, ...kept };
  }
  return { ...(await applyToDocument(now.document, now.version, conversion, name, stale)), ...kept };
}

/** 開いている文書へ、変わった行だけを1回の編集で当ててから保存する */
async function applyToDocument(
  document: vscode.TextDocument,
  version: number | undefined,
  conversion: ScriptConversion,
  name: string,
  stale: string
): Promise<ScriptConvertWriteResult> {
  // **ここから当てるまで await を挟まない。** 挟むと、その間に打った字の上へ当てうる
  if (document.isClosed || document.version !== version) return { ok: false, message: stale };
  const edit = new vscode.WorkspaceEdit();
  for (const change of conversion.changed) {
    const index = change.line - 1;
    if (index >= document.lineCount || document.lineAt(index).text !== change.before) {
      return { ok: false, message: stale };
    }
    edit.replace(document.uri, document.lineAt(index).range, change.after);
  }
  if (!(await vscode.workspace.applyEdit(edit))) {
    return { ok: false, message: `開いている「${name}」に保存できませんでした。原稿を開き直してから、もう一度お試しください。` };
  }
  try {
    return { ok: true, saved: (await saveDocument(document)).written, via: "document" };
  } catch (error) {
    logFailure("台本の書式への変換の保存", { 話: name, 詳細: messageOf(error) });
    return { ok: true, saved: false, via: "document" };
  }
}

/**
 * 「以前のバージョン」へ写すバイト。**プレビューで見せた原稿**を写す。
 *
 * 未保存の字が無ければファイルのバイトそのまま。あれば、開いている中身を元の文字コード・改行で
 * 書く（打っていない所は、ファイルのバイトがそのまま残る。VS Code は開くときに改行を1種類へ
 * 揃えるので、文書の改行をそのまま書くと、混ざった原稿の写しが元と違ってしまう）。Shift_JIS に
 * 無い字は、保存のときと同じ表で置き換える。表に無い字（♡ など）は写せないので、写せなかった
 * ことにして原稿の書き換えも止める
 */
export function previousBytesOf(
  manuscript: ScriptManuscript
): { ok: true; bytes: Uint8Array } | { ok: false; detail: string } {
  const { document, bytes, content, text } = manuscript;
  if (!document || !hasUnsavedEdits(document)) return { ok: true, bytes };
  const encoded = encodePreservingFormat(bytes, text, {
    encoding: content.encoding,
    eol: content.eol,
    // 末尾の改行は、ファイルでなく見せた中身に合わせる（打ちかけで足した・消した改行も写す）
    hasTrailingNewline: text.endsWith("\n"),
  });
  if (encoded.ok) return { ok: true, bytes: encoded.bytes };
  return {
    ok: false,
    detail: `Shift_JIS で保存できない文字があります：${describeUnencodable(encoded.unencodable)}。${UTF8_CONVERT_HINT}`,
  };
}

function describeWriteFailure(
  name: string,
  reason: string,
  detail: string | undefined,
  stale: string
): string {
  switch (reason) {
    case "unsaved_changes":
    case "modified_externally":
      return stale;
    case "editor_locked":
      return detail ?? `「${name}」は編集者が校閲中のため、書き換えていません。`;
    case "conflict_markers":
      return `「${name}」に競合の印（<<<<<<<）が残っているため、書き換えていません。`;
    default:
      return `「${name}」に保存できませんでした。${asSentence(detail)}`;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
