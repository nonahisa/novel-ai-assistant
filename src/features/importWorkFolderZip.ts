import * as vscode from "vscode";
import * as path from "../core/paths";
import { atomicWriteFile } from "../core/atomicWrite";
import { messageOf } from "../core/errorMessage";
import { pathExists } from "../core/fileSystem";
import { logFailure, logStep, useLogFile } from "../core/logger";
import type { WorkLocation } from "../core/libraryHome";
import { normalizeWorkTitle } from "../core/backupMatch";
import { readWorkFolderZip, type WorkFolderZip } from "../core/workFolderZip";
import { IGNORED_PATHS, ON_USE_IGNORED_PATHS, parseWorkConfig, workPaths } from "../core/workRegistry";
import { sanitizeWorkFolderName, workTitleFromZipFileName, WorkZipError } from "../core/workZip";
import { DEFAULT_MANUSCRIPT_DIR, DEFAULT_SETTINGS_DIR, type WorkEntry } from "../models/types";
import { askText } from "../views/dialogs";
import { confirmRun } from "../views/notify";
import { withProgress } from "../views/progress";
import type { RegisterWork } from "./importWorkFromZip";
import { resolveNewWorkHome } from "./newWorkHome";

/**
 * 作品をまるごと固めた ZIP（モバイル版の［書き出す（ZIP）］）を、作品に戻す（設計書6.99.9。D0404）。
 *
 * 入口は［バックアップ取込］の1つで、投稿サイトのバックアップとは中身で見分ける。
 * こちらは本文・設定資料・記録・絵を、置いてあった場所のまま新しいフォルダーへ置く。
 * `scaffoldWorkFolder` は通さない（先に設定ファイルを作るので、ZIP の中の設定を置けなくなる）。
 *
 * 在るフォルダーには書かない。登録済みの作品へ混ぜることもしない。
 */

/**
 * 作品をまるごと固めた ZIP なら読む。違えば null（投稿サイトのバックアップとして読む）。
 * 作品の設定が壊れていることも、ここで投げる（ほかの「読めない」と同じ窓で理由を出すため）
 */
export function readPickedWorkFolder(bytes: Uint8Array): WorkFolderZip | null {
  const zip = readWorkFolderZip(bytes, [...IGNORED_PATHS, ...ON_USE_IGNORED_PATHS, ".aiwriter/ime/"]);
  if (zip) configOf(zip);
  return zip;
}

export async function importWorkFolderZip(
  works: readonly (WorkLocation & { readonly title?: string })[],
  register: RegisterWork,
  zipPath: string,
  zip: WorkFolderZip
): Promise<WorkEntry | undefined> {
  const config = configOf(zip);
  const workTitle = config?.workTitle.trim() || workTitleFromZipFileName(path.basename(zipPath));
  const under = (folder: string): number => {
    const prefix = `${folder.replace(/\\/g, "/").replace(/^(\.\/)+|\/+$/g, "").normalize("NFC")}/`;
    return zip.files.filter((file) => file.path.startsWith(prefix)).length;
  };
  const manuscripts = under(config?.manuscriptDir ?? DEFAULT_MANUSCRIPT_DIR);
  const settings = under(config?.settingsDir ?? DEFAULT_SETTINGS_DIR);

  const lines = [
    `取り込む元：${path.basename(zipPath)}（作品をまるごと書き出した ZIP）`,
    `作品名：${workTitle}`,
    "",
    `本文のファイル：${manuscripts}件`,
    `設定資料のファイル：${settings}件`,
    `そのほか（記録・絵など）：${zip.files.length - manuscripts - settings}件`,
    "",
    "新しい作品として追加します。登録済みの作品は変わりません。",
  ];
  if (manuscripts === 0) lines.push("", "本文のファイルが見つかりません。ZIP の中身をご確認ください。");
  const wanted = normalizeWorkTitle(workTitle);
  if (works.some((work) => normalizeWorkTitle(work.title ?? "") === wanted)) {
    lines.push("", "同じ名前の作品が登録されています。取り込むと、別の作品として2つ並びます。");
  }
  if (zip.skipped.length > 0) {
    lines.push("", `作品に要らないファイル${zip.skipped.length}件は入れません（名前は記録に残します）。`);
  }
  const go = await confirmRun("この内容で作品を作りますか？", "取り込む", { detail: lines.join("\n") });
  if (!go) return undefined;

  const home = await resolveNewWorkHome(works);
  if (!home) return undefined;
  const folderName = (
    await askText({
      title: home.note,
      value: sanitizeWorkFolderName(workTitle),
      prompt: "フォルダ名を確認してください",
      validateInput: (value) => {
        const name = value.trim();
        if (name === "") return "フォルダ名を入力してください";
        return /[/\\:*?"<>|]|\.$/.test(name) ? "フォルダ名に使えない文字が含まれています" : null;
      },
    })
  )?.trim();
  if (!folderName) return undefined;

  const folderPath = path.join(home.folderPath, folderName);
  if (await pathExists(folderPath)) {
    await vscode.window.showWarningMessage(`「${folderName}」はすでにあります。`, {
      modal: true,
      detail:
        `${folderPath} がすでに存在するため、取り込みを中止しました。\n\n` +
        "中のファイルを上書きしないための決まりです。別のフォルダ名でもう一度お試しください。",
    });
    return undefined;
  }

  useLogFile(folderPath);
  try {
    await withProgress("ZIPから作品を取り出しています…", async (progress) => {
      const made = new Set<string>();
      for (const [index, file] of zip.files.entries()) {
        progress.report({ message: `${zip.files.length}件中 ${index + 1}件目（${file.path}）` });
        const target = path.join(folderPath, ...file.path.split("/"));
        const folder = path.dirname(target);
        if (!made.has(folder)) {
          await vscode.workspace.fs.createDirectory(path.toUri(folder));
          made.add(folder);
        }
        await atomicWriteFile(target, file.bytes, { mode: "create" });
      }
    });
  } catch (error) {
    logFailure("作品の ZIP の取り込み", { 作品: workTitle, 詳細: messageOf(error) });
    await vscode.window.showErrorMessage(
      `取り込みが途中で止まりました。作品は登録していません：${messageOf(error)} ` +
        `途中まで作られたものが「${folderPath}」に残っています。元の ZIP はそのままです。`
    );
    return undefined;
  }
  logStep(
    `作品の ZIP を取り込みました：${path.basename(zipPath)}、${zip.files.length}件` +
      (zip.skipped.length > 0 ? `。入れなかったもの：${zip.skipped.join("、")}` : "")
  );
  return register(folderPath, workTitle, { knownSingleWork: true });
}

/** ZIP の中の作品の設定。壊れていれば直さずに止める（1文字も書く前に） */
function configOf(zip: WorkFolderZip): ReturnType<typeof parseWorkConfig> | undefined {
  if (zip.configText === null) return undefined;
  try {
    const config = parseWorkConfig(JSON.parse(zip.configText.replace(/^\uFEFF/, "")));
    // 置き場が作品の外を指していれば、ここで投げる
    workPaths({ id: "", title: "", folderPath: path.join("/", "work"), registeredAt: "" }, config);
    return config;
  } catch (error) {
    throw new WorkZipError(
      "このZIPの中の作品の設定ファイルを読み込めませんでした。",
      `1件も取り込んでいません。設定ファイル（.aiwriter/config.json）をご確認ください。\n\n${messageOf(error)}`
    );
  }
}
