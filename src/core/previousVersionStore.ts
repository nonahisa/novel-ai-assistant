import * as vscode from "vscode";
import * as path from "./paths";
import { AtomicWriteFileError, atomicWriteFile } from "./atomicWrite";
import { pathExists } from "./fileSystem";
import { hashBytes } from "./hash";
import {
  PREVIOUS_VERSIONS_DIR,
  PREVIOUS_VERSION_NAME_TRIES,
  previousVersionFileNames,
  previousVersionsFolder,
  type PreviousVersionLabel,
} from "./previousVersions";

export type PreviousVersionResult =
  | { ok: true; filePath: string }
  /** 写せなかった。呼ぶ側は原稿を書き換えない */
  | { ok: false; detail: string };

/**
 * 原稿を書き換える前の中身を、作品フォルダーの「以前のバージョン」へ写す（設計書6.70.4）。
 *
 * - **渡されたバイトをそのまま書く**（文字コードと改行を変えない）
 * - **既にあるファイルへは決して書かない。** 新規作成（`mode: "create"`）だけを使い、同じ名前が
 *   あれば番号を足した次の名前を試す。確かめてから書くまでの間に同じ名前ができても、新規作成の
 *   側で止まる
 * - 書いたあと読み直して、渡したバイトと同じかを確かめる。同じでなければ写せなかったことにする
 *   （できたファイルは消さない。何が書かれたかを作者が見られるように残す）
 */
export async function keepPreviousVersion(input: {
  workFolder: string;
  /** 元の原稿の場所（名前だけを使う） */
  episodePath: string;
  bytes: Uint8Array;
  at: Date;
  /** 名前の括弧に書く、何の写しか。省けば「変換前」 */
  label?: PreviousVersionLabel;
}): Promise<PreviousVersionResult> {
  const folder = previousVersionsFolder(input.workFolder);
  try {
    await vscode.workspace.fs.createDirectory(path.toUri(folder));
  } catch (error) {
    return { ok: false, detail: `「${PREVIOUS_VERSIONS_DIR}」フォルダーを作れませんでした（${messageOf(error)}）` };
  }

  for (const name of previousVersionFileNames(
    path.basename(input.episodePath),
    input.at,
    PREVIOUS_VERSION_NAME_TRIES,
    input.label
  )) {
    const target = path.join(folder, name);
    try {
      if (await pathExists(target)) continue;
      await atomicWriteFile(target, input.bytes, { mode: "create" });
    } catch (error) {
      /*
        確かめたあとで同じ名前ができていたときだけ、次の番号で書く。**「ファイルが在るか」では
        見分けない**——置いた直後に中身が変わった失敗（`ambiguous`）は自分の写しが在る形なので、
        次の番号へ進むと、壊れた写しを番号の数だけ作り続ける
      */
      if (
        error instanceof AtomicWriteFileError &&
        error.kind === "path_conflict" &&
        error.persistenceState === "not_saved"
      ) {
        continue;
      }
      return { ok: false, detail: `「${PREVIOUS_VERSIONS_DIR}」フォルダーへ保存できませんでした（${messageOf(error)}）` };
    }
    try {
      const written = await vscode.workspace.fs.readFile(path.toUri(target));
      if (hashBytes(written) === hashBytes(input.bytes)) return { ok: true, filePath: target };
    } catch (error) {
      return { ok: false, detail: `コピーを読み直せませんでした（${messageOf(error)}）` };
    }
    return { ok: false, detail: `コピーした「${name}」の内容が、元の原稿と同じになりませんでした` };
  }
  return { ok: false, detail: `「${PREVIOUS_VERSIONS_DIR}」フォルダーに同じ名前のコピーが多すぎます` };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
