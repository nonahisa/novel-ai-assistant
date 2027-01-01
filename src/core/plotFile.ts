import * as vscode from "vscode";
import * as path from "./paths";
import type { WorkEntry } from "../models/types";
import { PLOT_FILE, readWorkConfig, workPaths } from "./workRegistry";
import { atomicWriteFile } from "./atomicWrite";
import { readBytesIfExists } from "./ledgerRead";
import { logFailure } from "./logger";
import { updatePlotMarkdown, type PlotSections } from "./plotDoc";
import { decodeBytes } from "./textDecode";
import {
  describePreferOpenDocumentFailure,
  writeTextFilePreferringOpenDocument,
} from "./openDocumentEdit";

/**
 * プロット（`設定/plot.md`）の読み書き。
 *
 * **同じ処理が `generatePlot.ts` と `applyChatEdit.ts` に別々にあった。**
 * 3か所目（形式・ジャンルの選択）を作るところで1つにまとめた。
 * 別々に持つと、片方だけ直したときに書き方が食い違う。
 */

export async function plotPath(work: WorkEntry): Promise<string> {
  const config = await readWorkConfig(work);
  return path.join(workPaths(work, config).settings, PLOT_FILE);
}

/**
 * ファイルの中身をそのまま読む。無ければ空文字。**見せる・材料にするだけの読みのためのもの**で、
 * 読めないときも空文字を返す。読んだ中身で「どの節が空いているか」を決めて書くときは、
 * `readPlotTextToWrite` を使う
 */
export async function readPlotText(work: WorkEntry): Promise<string> {
  try {
    const bytes = await vscode.workspace.fs.readFile(
      path.toUri(await plotPath(work))
    );
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

/**
 * **書く前に**読む。無ければ空文字、在るのに読めなければ投げる（文は作者に見せられる形）。
 * 読めないのを空とみなすと、作者の書いた節を「空いている節」と数えて置き換えてしまう
 */
export async function readPlotTextToWrite(work: WorkEntry): Promise<string> {
  const bytes = await readMarkdownToWrite(await plotPath(work), PLOT_LABEL);
  return bytes ? new TextDecoder().decode(bytes) : "";
}

/**
 * 作者の Markdown（plot.md・synopsis.md）を、**書く前に**読む。**無いと分かったときだけ undefined。**
 * 読めなければ投げる（文は作者に見せられる形。もとの失敗はログへ）。
 */
export async function readMarkdownToWrite(
  target: string,
  label: string
): Promise<Uint8Array | undefined> {
  try {
    return await readBytesIfExists(target);
  } catch (error) {
    logFailure(`${label}を読めなかったので、書かずに止めた`, {
      詳細: error instanceof Error ? error.message : String(error),
    });
    throw new Error(
      `${label}を読み込めないため、保存を中止しました（元のままです）。` +
        "ほかのアプリで開いていれば閉じてから、もう一度やり直してください。"
    );
  }
}

/**
 * 節を書き足す。
 *
 * **作者の文書の形を変えない**（`updatePlotMarkdown`）。
 * 既存ファイルは上書きできない（`atomicWrite.ts`）ので、
 * 元の内容を回復先へ退避してから作り直す。作者の文書なので、
 * 失敗しても元が残るようにしておく。
 */
export async function writePlotSections(
  work: WorkEntry,
  updates: Partial<PlotSections>
): Promise<void> {
  await rewritePlotFile(await plotPath(work), (current) =>
    updatePlotMarkdown(current, updates, { workTitle: work.title })
  );
}

/**
 * plot.md を、今の中身から作り直した中身へ書き換える。書き換えたら true。
 *
 * **エディターで開いていれば、その文書へ当てて保存する**（`writeTextFilePreferringOpenDocument`）。
 * ディスクを「退避 → 消して作り直す」で書くと、開いたままのエディターが読み直す前に作者が打ったとき
 * Ctrl+S が「ファイルのほうが新しい」で断られた（0.107.8、作者の裁定「両方直す」）。
 * 開いていなければ本文と同じ書き戻しの口でディスクへ書く（読み込み時のハッシュ照合・
 * 文字コードと改行の保持・退避つき）。**未保存の変更があれば書かずに止める**——
 * これまでの `writePlotText` は確かめずに書いていたので、書きかけの分を巻き込みえた。
 *
 * 書けなければ投げる（文は作者に見せられる形）。ファイルが無ければ作る（`update("")` が空なら作らない）。
 *
 * @param update 今の中身（LF空間）から書きたい中身（LF空間）を作る
 */
export async function rewritePlotFile(
  target: string,
  update: (current: string) => string
): Promise<boolean> {
  return rewriteMarkdownFile(target, update, PLOT_LABEL);
}

/** 断りの文で使う plot.md の呼び名（AIを呼ぶ前の確かめと、書く口とで同じ言葉にする） */
export const PLOT_LABEL = "プロット（plot.md）";

/**
 * 作者が開いていそうな `設定/` の Markdown（plot.md・synopsis.md）を書き換える口。中身は
 * `rewritePlotFile` の説明のとおり（開いていれば文書へ当てて保存・未保存なら止める・ハッシュ照合）。
 *
 * synopsis.md も、相談パネル（`applyChatEdit.ts`）と名前の付け替え（`nameRename.ts`）が
 * それぞれ「退避 → 消して作り直す」を**ハッシュの照合も未保存の確かめもせず**に書いていた。
 * 開いたまま書きかけていれば巻き込むか、Ctrl+S が「ファイルのほうが新しい」で断られる。
 * plot.md と同じ事故なので、同じ口へ揃えた。
 *
 * @param label 断りの文に出す、作者が見て分かる呼び名（例「プロット（plot.md）」）
 */
export async function rewriteMarkdownFile(
  target: string,
  update: (current: string) => string,
  label: string
): Promise<boolean> {
  /*
    **「無い」と分かったときだけ作る**（2026-12-24）。在るかを stat で見て、失敗をすべて「無い」と
    読んでいたので、確かめが1回失敗しただけで、書きたい節だけの新しい文書に作り直していた
  */
  const bytes = await readMarkdownToWrite(target, label);
  if (!bytes) {
    const body = update("");
    if (body === "") return false;
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
    // 新規作成だけ。読んだあとに作られていれば、ここで止まる
    await atomicWriteFile(target, new TextEncoder().encode(body), { mode: "create" });
    return true;
  }
  const file = decodeBytes(bytes);
  const result = await writeTextFilePreferringOpenDocument(target, file, update(file.text));
  const failure = describePreferOpenDocumentFailure(result, label);
  if (failure) throw new Error(failure);
  return result.ok && result.via !== "unchanged";
}
