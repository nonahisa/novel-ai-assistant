import * as vscode from "vscode";
import { canRunProcesses } from "../core/runtime";
import {
  listGithubRepositories,
  repositoryKey,
  type GithubRepoSummary,
  type RepoListFetch,
} from "../core/githubRepoList";
// ログの書き先：作品が定まらない
// 作品を選ぶ前（取り寄せる前）の一覧なので、書き先にできる `.aiwriter` が無い。
// 記録は出力チャンネルだけに出す（`addWorkFromGithub.ts` と同じ）
import { logFailure } from "../core/logger";
import { withProgress } from "../views/progress";
import { showLoadingPicker } from "../views/loadingPicker";

/**
 * 「GitHubから作品を追加」で、作者のリポジトリを一覧から選ぶ（設計書5.5.11.2）。
 *
 * - **鍵を新しく作らない・窓を新しく出さない。** VS Code の GitHub のサインインがあればその鍵
 *   （`silent`）、無ければ手元の VS Code だけ `gh` の鍵を借りる（`authorGithubLogin.ts` と同じ道。
 *   git を使う束なので動的 import。実装ルール7）
 * - **つないでいない・一覧が取れない・1件も無いときは、黙って URL を貼る形へ戻る。**
 *   取れなかった理由はログにだけ残す（実装ルール5）
 * - 手元にもうある作品のリポジトリは、行の説明に印を付ける。選べなくはしない
 *   （既にあるフォルダーへ取り寄せない守りは、このあとの道がそのまま持つ）
 */

export type RepoPickResult =
  /** `token` は一覧を引いた鍵（非公開のリポジトリの取り寄せに使う。保存しない） */
  | { kind: "repo"; repo: GithubRepoSummary; token: string }
  /** URL を貼る形へ（作者が選んだ・一覧が取れなかった） */
  | { kind: "paste" }
  | { kind: "cancel" };

export interface RepoPickerDeps {
  /** 窓を出さずに取れる鍵 */
  token?: () => Promise<string | undefined>;
  fetchImpl?: RepoListFetch;
  /** 手元の作品のリポジトリの鍵（`repositoryKey` の形） */
  localKeys?: () => Promise<Set<string>>;
  /** 手元にある行に付ける印（手元の VS Code は「取り寄せ済み」、ブラウザ版は「登録済み」） */
  presentLabel?: string;
  /** 窓の題（省けば取り寄せの題） */
  title?: string;
}

/** 一覧を待つ上限。過ぎたら URL を貼る形へ戻る */
const LIST_TIMEOUT_MS = 10_000;

const PASTE_LABEL = "$(link) URL を貼り付ける";

/**
 * 試験では鍵の出どころを差し替える（`test/unit/support/setup.ts` が毎回「鍵なし」にする）。
 * 差し替えないと、試験の中で取り寄せを呼んだときに本物の gh の鍵で GitHub へ出ていく
 */
let tokenSourceForTests: (() => Promise<string | undefined>) | undefined;

export function setRepoPickerTokenSourceForTests(
  source: (() => Promise<string | undefined>) | undefined
): void {
  tokenSourceForTests = source;
}

export async function pickGithubRepository(deps: RepoPickerDeps): Promise<RepoPickResult> {
  const startedAt = Date.now();
  /*
    **鍵は窓を出す前に確かめる。** 鍵が無い機械（つないでいない）では一覧の窓を出さずに
    URL を貼る形へ進む——開いてすぐ閉じる窓を見せない（E2E `addWorkFromGithubOffline`）。
    gh の鍵を借りる道は外のプロセスを待つので、これまでと同じく上限と進捗の表示を付ける
  */
  const token = await Promise.resolve(
    withProgress("GitHub のリポジトリを読んでいます…", () =>
      withTimeout((deps.token ?? peekGithubToken)(), LIST_TIMEOUT_MS)
    )
  ).catch((error: unknown) => {
    logFailure("GitHub のリポジトリの一覧", {
      詳細: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  });
  if (!token) return { kind: "paste" };

  type RepoItem = vscode.QuickPickItem & { repo?: GithubRepoSummary; paste?: true };
  const pasteItem: RepoItem = { label: PASTE_LABEL, paste: true };

  /*
    **窓を先に開き、一覧が届いたら行を足す**（作者の要望 2026-12-05）。
    ［URL を貼り付ける］は待たずに選べる（待ちの目的そのもの）。
    取れなかったとき（時間切れ・失敗・1件も無い）は、これまでと同じく貼る形へ進む
  */
  const picked = await showLoadingPicker<RepoItem>(
    {
      title: deps.title ?? "GitHubから作品を取り寄せる",
      placeholder: "GitHub のリポジトリを読んでいます…",
      items: [pasteItem],
      busy: true,
      matchOnDescription: true,
      ignoreFocusOut: true,
    },
    async (picker) => {
      // 鍵の確かめに使った分も含めて、待つのは合わせて上限まで
      const remaining = Math.max(0, LIST_TIMEOUT_MS - (Date.now() - startedAt));
      const loaded = await withTimeout(loadChoices(deps, token), remaining).catch(
        (error: unknown) => {
          logFailure("GitHub のリポジトリの一覧", {
            詳細: error instanceof Error ? error.message : String(error),
          });
          return undefined;
        }
      );
      if (!loaded || loaded.repos.length === 0) {
        picker.finish(pasteItem);
        return;
      }
      const { repos, localKeys } = loaded;
      picker.update({
        busy: false,
        placeholder: "リポジトリを選んでください",
        items: [
          pasteItem,
          { label: "", kind: vscode.QuickPickItemKind.Separator },
          ...repos.map((repo): RepoItem => ({
            label: `${repo.owner}/${repo.name}`,
            ...(deps.presentLabel && localKeys.has(repositoryKey(repo))
              ? { description: deps.presentLabel }
              : {}),
            repo,
          })),
          { label: "", kind: vscode.QuickPickItemKind.Separator },
        ],
      });
    }
  );
  if (!picked) return { kind: "cancel" };
  if (picked.paste) return { kind: "paste" };
  return picked.repo ? { kind: "repo", repo: picked.repo, token } : { kind: "cancel" };
}

async function loadChoices(
  deps: RepoPickerDeps,
  token: string
): Promise<{ repos: GithubRepoSummary[]; localKeys: Set<string> } | undefined> {
  const [list, localKeys] = await Promise.all([
    listGithubRepositories(token, deps.fetchImpl),
    (deps.localKeys ?? (async () => new Set<string>()))().catch(() => new Set<string>()),
  ]);
  if (!list.ok) {
    logFailure("GitHub のリポジトリの一覧", { 詳細: list.detail });
    return undefined;
  }
  return { repos: list.repos, localKeys };
}

/**
 * 窓を出さずに取れる GitHub の鍵（無ければ undefined）。編集者として参加の招待の一覧も使う。
 * 試験では `setRepoPickerTokenSourceForTests` の差し替えが効く
 */
export function peekGithubToken(): Promise<string | undefined> {
  return (tokenSourceForTests ?? silentToken)();
}

async function silentToken(): Promise<string | undefined> {
  try {
    const session = await vscode.authentication.getSession("github", ["repo"], { silent: true });
    if (session?.accessToken) return session.accessToken;
  } catch {
    // サインインが確かめられないだけ。gh の道へ
  }
  if (!canRunProcesses()) return undefined;
  const { acquireGithubToken } = await import("./shareWithEditor.js");
  // サインインは上で無いと分かっているので、gh の鍵だけを借りる（どちらも窓を出さない）
  return acquireGithubToken(false, { hasSession: async () => false });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      logFailure("GitHub のリポジトリの一覧", { 詳細: "時間内に返事がありませんでした" });
      resolve(undefined);
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
