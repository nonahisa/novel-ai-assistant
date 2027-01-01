import * as vscode from "vscode";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import { scanWork } from "../core/scanner";
import { unreadableFolderStop } from "../core/unreadableFolders";
import { readTextFile } from "../core/textFile";
import { bookChaptersOf } from "../core/bookChapters";
import { extractEpisodeParts } from "../core/episodeCopy";
import { readWorkFormat } from "../core/workFormatStore";
import { readMemoMarkers } from "../core/memoMarkerStore";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import { sanitizeFileName } from "../core/episodeParser";
import { atomicWriteFile } from "../core/atomicWrite";
import type { MemoMarkers } from "../core/sceneMemo";
import { isWebRuntime } from "../core/runtime";
import { logFailure, useLogFile } from "../core/logger";
import {
  buildNeopageImportText,
  NEOPAGE_EPISODE_CHAR_LIMIT,
  overLimitEpisodes,
  toNeopageEpisode,
  type NeopageEpisode,
} from "../core/neopageImport";

/**
 * ［ネオページ一括出力］（設計書6.68.9）。
 *
 * 作品の全話を、ネオページの一括インポートに読める1つの txt にして、作者が選んだ
 * 場所へ保存する。**原稿は読むだけで、1字も書き換えない。**
 *
 * ## 止める場合（どれも、何も書かずに理由を出す）
 *
 * - 読めないフォルダー・読めない話・未解決の競合を含む話がある：作品まるごとを取り込む用途なので、
 *   1話でも抜けると、ネオページ側の話の並びがずれる。PDF のように外して続けない
 * - 1話が10万字を超える：勝手に分けない。どの話が何字かを出す
 * - 保存先が作品フォルダーの中（`.aiwriter/` の下を除く）：原稿と同じ場所に置くと、
 *   次の走査で話として拾われるうえ、原稿を選んで上書きするおそれがある
 *
 * ブラウザ版でも動く（外のプロセスを使わない。保存は `workspace.fs`）。
 */
export async function exportNeopageImport(
  work: WorkEntry,
  /** 登録してある全作品のフォルダー。どの作品の中へも書かない */
  workFolders: readonly string[]
): Promise<void> {
  const scan = await scanWork(work);
  const blocked = unreadableFolderStop("書き出していません", work, scan);
  if (blocked) {
    await vscode.window.showErrorMessage(blocked);
    return;
  }
  if (scan.episodes.length === 0) {
    void vscode.window.showInformationMessage(`「${work.title}」に本文のファイルが見つかりません。`);
    return;
  }

  const format = await readWorkFormat(work);
  let memoMarkers: MemoMarkers;
  try {
    memoMarkers = await readMemoMarkers(work);
  } catch (error) {
    // 壊れた設定で既定に倒すと、作者が選んだ印の行が本文に混ざって出る
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("ネオページ用txt：メモの印の設定を読めなかった", { 作品: work.title, 内容: message });
    await vscode.window.showErrorMessage(
      `作品の設定（メモの印）を読み込めないため、書き出しませんでした。${message}`
    );
    return;
  }

  const episodes: NeopageEpisode[] = [];
  const conflicted: string[] = [];
  /** 本文が無くて入れなかった話（知らせに出す） */
  const empty: string[] = [];
  for (const episode of scan.episodes) {
    let text: string;
    try {
      const file = await readTextFile(episode.filePath);
      if (file.hasConflictMarkers) {
        conflicted.push(episode.fileName);
        continue;
      }
      text = file.text;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      useLogFile(work.folderPath);
      logFailure("ネオページ用txt：本文を読めなかった", { ファイル: episode.fileName, 内容: message });
      await vscode.window.showErrorMessage(
        `${episode.fileName} を読み込めないため、書き出しませんでした。${message}`
      );
      return;
    }
    // 合本は話ごとに割る（PDF・EPUB と同じ切り分け。頭書き・後書きもここで外れる）
    const parts = bookChaptersOf(episode, text, format);
    for (const part of parts) {
      const converted = toNeopageEpisode(
        {
          ...part,
          // **題は投稿キットが題名の欄へ渡すものと同じにする**（設計書6.68.9）。単話は
          // ファイルの中の【タイトル】をそのまま（話数ごと）、無ければファイル名の題。
          // 合本の話は区切りごとの題（キットと同じ `CollectedEpisode.title`）
          title:
            part.insideOrder === null
              ? extractEpisodeParts(text, episode.subtitle).subtitle ?? part.title
              : part.title,
          fileName: episode.fileName,
        },
        memoMarkers
      );
      // 本文の無い話（メモだけ）は入れられない。**黙って減らさない**（PDF の `emptyNote` と同じ）
      if (converted) episodes.push(converted);
      else empty.push(part.insideOrder === null ? episode.fileName : `${episode.fileName}の${part.heading}`);
    }
    // 区切りしか無い合本は、割った結果が0話になる
    if (parts.length === 0) empty.push(episode.fileName);
  }

  if (conflicted.length > 0) {
    await vscode.window.showErrorMessage(
      `どちらの文を残すか決まっていない話があるため、書き出しませんでした（${conflicted.join("、")}）。` +
        "1話でも抜けると、取り込んだ先で話の並びがずれます。残す文を選んでから、もう一度お試しください。"
    );
    return;
  }
  if (episodes.length === 0) {
    void vscode.window.showWarningMessage(`「${work.title}」に書き出せる本文がありませんでした。`);
    return;
  }

  const over = overLimitEpisodes(episodes);
  if (over.length > 0) {
    const list = over
      .map((episode) => `${episode.fileName}「${episode.title}」${episode.chars.toLocaleString("ja-JP")}字`)
      .join("、");
    await vscode.window.showErrorMessage(
      `ネオページの上限（1話${NEOPAGE_EPISODE_CHAR_LIMIT.toLocaleString("ja-JP")}字。改行は数えず、ルビ・傍点の記号は数えた字数）を超える話があるため、書き出しませんでした：${list}。` +
        "話を分けてから、もう一度お試しください。"
    );
    return;
  }

  const config = await readWorkConfig(work);
  const exportsDir = path.join(workPaths(work, config).aiwriter, "exports");
  const fileName = `${sanitizeFileName(work.title) || "作品"}_ネオページ取込用.txt`;
  const picked = await vscode.window.showSaveDialog({
    title: `ネオページ一括インポート用txtの保存先（${episodes.length}話）`,
    defaultUri: path.toUri(path.join(exportsDir, fileName)),
    filters: { テキスト: ["txt"] },
    saveLabel: "保存",
  });
  if (!picked) return;
  const target = path.fromUri(picked);

  const refusedIn = refusingFolder(target, [work.folderPath, ...workFolders]);
  if (refusedIn) {
    void vscode.window.showWarningMessage(
      "作品フォルダーの中には保存しません（原稿と同じ場所に置くと話として読み込まれ、原稿を上書きするおそれもあるため）。" +
        "作品の外か、最初に表示される保存先（.aiwriter の exports）を選んでください。"
    );
    return;
  }

  try {
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
    // 書き出した txt はいつでも作り直せる写しで、作者のデータではない。上書きの経路で書く
    // （同じ場所へ2回目を書き出せるように）
    await atomicWriteFile(target, new TextEncoder().encode(buildNeopageImportText(episodes)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("ネオページ用txt：保存できなかった", { 作品: work.title, 場所: target, 内容: message });
    await vscode.window.showErrorMessage(`保存できませんでした。${message}`);
    return;
  }

  const reveal = "フォルダーを開く";
  // 入れなかった話があれば先に言う（作者は最初の1文で成否を読む）
  const emptyNote =
    empty.length > 0 ? `本文がないため含めなかった話が${empty.length}件あります（${empty.join("、")}）。` : "";
  const answer = await vscode.window.showInformationMessage(
    emptyNote +
    `${episodes.length}話を1つのファイルにしました：${path.basename(target)}（UTF-8・改行CRLF）。原稿はそのままです。` +
      "ネオページの［作品をインポートする］→［一括インポート］で選んでください。",
    ...(isWebRuntime() ? [] : [reveal])
  );
  if (answer === reveal) {
    await vscode.commands.executeCommand("revealFileInOS", picked);
  }
}

/**
 * 保存を断るか。作品フォルダーの中なら断る。ただし `.aiwriter/` の下は書き出しの置き場
 * （`.gitignore` で除外済み・走査の外）なので通す。
 *
 * @returns 断るときはその作品フォルダー
 */
export function refusingFolder(target: string, workFolders: readonly string[]): string | undefined {
  return workFolders.find(
    (folder) =>
      (path.isPathInside(folder, target) || path.isSamePath(folder, target)) &&
      !path.isPathInside(path.join(folder, ".aiwriter"), target)
  );
}
