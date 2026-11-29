import * as path from "../core/paths";
import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { isGitAvailable, runGit } from "../core/git";
import {
  cloneRepository,
  cloneWithGh,
  folderNameFromUrl,
  type CloneResult,
} from "../core/gitClone";
import { ghAvailable, validateRepositoryUrl } from "../core/gitSetup";
import { pathExists } from "../core/fileSystem";
// ログの書き先：作品が定まらない
// **取り寄せに失敗したときの記録**で、まだ作品のフォルダーが無い
// （あっても中身が揃っていない）。書き先にできる `.aiwriter` が無いので、
// 記録は出力チャンネルだけに出す。
import { logFailure } from "../core/logger";
import type { WorkRegistry } from "../core/workRegistry";
import { withProgress } from "../views/progress";
import { askText } from "../views/dialogs";
import { tryRegisterAsCollection } from "./addCollection";
import { pickNewFolderParent } from "./pickFolder";
import { notifyDone } from "../views/notify";
import { pickGithubRepository } from "./githubRepoPicker";
import { localRepositoryKeys, repositoryCloneUrl } from "../core/githubRepoList";

export interface AddWorkFromGithubOptions {
  /**
   * 取り寄せる URL。渡されたら URL の入力を省く（ほかの機械の作品の［取り寄せる］。
   * 設計書5.5.11.1）。置き場所・フォルダー名・既にあるフォルダーでの中止はそのまま通る
   */
  url?: string;
}

/**
 * GitHubにある作品を取り寄せて登録する（設計書5.5.11）。
 *
 * 別のPCで書いている作品を、新しい環境で開くための入口。
 * **既にあるフォルダーへは絶対に取り寄せない。** 同名のフォルダーがあれば
 * 中止する。上書きすると、その環境で書いた原稿が消える。
 */
export async function addWorkFromGithub(
  registry: WorkRegistry,
  options: AddWorkFromGithubOptions = {}
): Promise<WorkEntry[]> {
  if (!(await isGitAvailable())) {
    const action = await vscode.window.showInformationMessage(
      "Gitが見つかりませんでした。GitHubから取り寄せるにはGitが必要です。",
      "導入方法を見る",
      "閉じる"
    );
    if (action === "導入方法を見る") {
      await vscode.env.openExternal(
        vscode.Uri.parse("https://git-scm.com/downloads")
      );
    }
    return [];
  }

  // ほかの機械の作品（設計書5.5.11.1）から来たときは URL がもう決まっている。
  // 同期で届いた値なので、入力と同じ確かめを通してから使う
  const given = options.url?.trim();
  if (given !== undefined && validateRepositoryUrl(given)) {
    vscode.window.showErrorMessage(
      "取り寄せ先の URL が読めない形だったため、取り寄せを中止しました。"
    );
    return [];
  }
  const chosen = given !== undefined ? { url: given } : await chooseRepositoryUrl(registry);
  if (!chosen?.url) return [];
  const url = chosen.url;

  // **既定の場所を明示する**（設計書6.97.6）。渡さないとVS Codeは
  // 「最後に使った場所」を開き、直前に原稿を触っていれば**作品フォルダーの中**
  // が開いた状態で立ち上がる。そのまま押せば、原稿の中に別の書庫が入る
  const parentPath = await pickNewFolderParent({
    purpose: "作品フォルダを置く場所を選択",
    openLabel: "ここに取り寄せる",
    works: registry.list(),
  });
  if (!parentPath) return [];

  const suggested = folderNameFromUrl(url);
  const folderName = await askText({
    title: "フォルダー名",
    prompt: "作品フォルダーの名前（あとから作品名は変えられます）",
    value: suggested,
    ignoreFocusOut: true,
    validateInput: (value) => {
      const trimmed = value.trim();
      if (trimmed.length === 0) return "フォルダー名を入力してください";
      if (/[/\\:*?"<>|]/.test(trimmed)) {
        return "フォルダー名に使えない文字が含まれています";
      }
      return null;
    },
  });
  if (!folderName) return [];

  const destination = path.join(parentPath, folderName.trim());
  if (await pathExists(destination)) {
    vscode.window.showErrorMessage(
      `「${destination}」はすでに存在します。` +
        "中身を失わないため、取り寄せを中止しました。別の名前を指定してください。"
    );
    return [];
  }

  const listToken = chosen.privateToken;
  let result = await withProgress("GitHubから取り寄せています…", () =>
    listToken
      ? cloneWithListToken(listToken, url.trim(), destination)
      : cloneRepository(url.trim(), destination)
  );

  // 非公開のリポジトリは、認証を聞かれた時点で失敗する。
  // ghが使えるならそちらへ回すと、認証を持っているので通る
  if (!result.ok && result.needsAuth && (await ghAvailable())) {
    const retry = await vscode.window.showWarningMessage(
      "認証が必要なリポジトリのようです。GitHub CLI（gh）で取り寄せますか？",
      "ghで取り寄せる",
      "中止"
    );
    if (retry === "ghで取り寄せる") {
      result = await withProgress("GitHub CLIで取り寄せています…", () =>
        cloneWithGh(url.trim(), destination)
      );
    }
  }

  if (!result.ok) {
    logFailure("GitHubからの取り寄せ", {
      URL: url.trim(),
      詳細: result.detail ?? "",
    });
    const action = await vscode.window.showErrorMessage(
      result.needsAuth
        ? "取り寄せられませんでした。非公開のリポジトリなら、GitHub CLI（gh）を入れて " +
            "`gh auth login` を済ませてからもう一度お試しください。"
        : `取り寄せられませんでした: ${result.detail ?? "理由は不明です"}`,
      "ログを表示",
      "閉じる"
    );
    if (action === "ログを表示") {
      await vscode.commands.executeCommand("novelai.showLog");
    }
    return [];
  }

  // **取り寄せたものが書庫かもしれない。** 中に作品フォルダーが並んでいたら、
  // まとめて登録する（設計書5.7）。作者は1リポジトリに複数作品を置いており、
  // 以前はリポジトリ全体が1作品として登録されていた
  const collection = await tryRegisterAsCollection(registry, destination);
  if (collection.handled) return collection.added;

  const title = await askText({
    title: "作品名",
    prompt: "一覧に表示する作品名",
    value: folderName.trim(),
    ignoreFocusOut: true,
    validateInput: (value) =>
      value.trim().length === 0 ? "作品名を入力してください" : null,
  });
  // 名前を決めずに閉じても、取り寄せは終わっている。フォルダー名で登録する
  const entry = await registry.addExisting(
    destination,
    (title ?? folderName).trim()
  );
  if (!entry) return [];

  notifyDone(
    `「${entry.title}」を取り寄せて登録しました。`
  );
  return [entry];
}

/**
 * 取り寄せるリポジトリの URL を決める（設計書5.5.11.2）。
 *
 * GitHub につないでいれば一覧から選ぶ。つないでいない・一覧が取れないときと、
 * 作者が［URL を貼り付ける］を選んだときは、これまでの URL の入力になる。
 */
async function chooseRepositoryUrl(
  registry: WorkRegistry
): Promise<{ url: string | undefined; privateToken?: string } | undefined> {
  const picked = await pickGithubRepository({
    presentLabel: "取り寄せ済み",
    localKeys: async () =>
      localRepositoryKeys(
        await Promise.all(
          registry
            .list()
            // 編集者として参加した作品も手元にある（同じリポジトリをもう一度取り寄せさせない）
            .map((work) => readOrigin(work.folderPath).catch(() => undefined))
        )
      ),
  });
  if (picked.kind === "cancel") return undefined;
  if (picked.kind === "repo") {
    return {
      url: repositoryCloneUrl(picked.repo),
      // 非公開は、一覧を引いた鍵で取り寄せる（gh が無く VS Code のサインインだけの機械でも通す）
      ...(picked.repo.private ? { privateToken: picked.token } : {}),
    };
  }
  const pasted = await askText({
    title: "GitHubから作品を取り寄せる",
    prompt: "リポジトリのURLを貼り付けてください",
    placeHolder: "https://github.com/ユーザー名/リポジトリ名.git",
    ignoreFocusOut: true,
    validateInput: (value) => validateRepositoryUrl(value) ?? null,
  });
  return { url: pasted };
}

/**
 * 一覧から選んだ非公開のリポジトリを、一覧を引いた鍵で取り寄せる（設計書5.5.11.2）。
 *
 * 編集用リポジトリの取り寄せと同じ道（`cloneWithCredential`）を通す：鍵は URL へ埋め込まず
 * git の資格情報の保管へ github.com の分だけ渡し、通らなければ gh で取り寄せ、失敗したら
 * 途中のフォルダーを消す。git を使う束なので動的 import（`extension.ts` からも動的に読まれる）
 */
async function cloneWithListToken(
  token: string,
  url: string,
  destination: string
): Promise<CloneResult> {
  const { cloneWithCredential } = await import("./shareWithEditor.js");
  const result = await cloneWithCredential(token, url, destination);
  return result.ok ? { ok: true } : { ok: false, detail: result.detail };
}

/** 作品フォルダーの origin の URL（無ければ undefined） */
async function readOrigin(folderPath: string): Promise<string | undefined> {
  const result = await runGit(["remote", "get-url", "origin"], folderPath, ORIGIN_TIMEOUT_MS);
  if (result.code !== 0) return undefined;
  const url = result.stdout.trim();
  return url.length > 0 ? url : undefined;
}

/** origin を読む上限。ローカルだけで終わる問い合わせ */
const ORIGIN_TIMEOUT_MS = 5_000;
