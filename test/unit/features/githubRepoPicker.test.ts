import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 「GitHubから作品を追加」の一覧（設計書5.5.11.2）。つないでいれば一覧から選び、
 * つないでいない・取れないときは黙って URL を貼る形へ戻る。
 */

const showQuickPick = vi.fn();
vi.mock("../../../src/views/pickerFocus", () => ({
  showQuickPickKeepingFocus: (...args: unknown[]) => showQuickPick(...args),
}));
vi.mock("../../../src/views/progress", () => ({
  withProgress: (_title: string, task: () => unknown) => task(),
}));
const logFailure = vi.fn();
vi.mock("../../../src/core/logger", () => ({
  logFailure: (...args: unknown[]) => logFailure(...args),
}));

import { pickGithubRepository } from "../../../src/features/githubRepoPicker";
import { vfsRepositoryKeys } from "../../../src/features/addWorkFromGithubWeb";
import type { RepoListFetch } from "../../../src/core/githubRepoList";

type Item = { label: string; description?: string; repo?: { name: string }; paste?: true };

const twoRepos: RepoListFetch = async () => ({
  status: 200,
  json: async () => [
    { owner: { login: "nonahisa" }, name: "hoshi", private: true },
    { owner: { login: "nonahisa" }, name: "kumo", private: false },
  ],
});

beforeEach(() => {
  showQuickPick.mockReset();
  logFailure.mockReset();
});

describe("pickGithubRepository", () => {
  test("先頭に［URL を貼り付ける］、手元にあるリポジトリには印を付けて並べる", async () => {
    showQuickPick.mockImplementation(async (items: Item[]) =>
      items.find((i) => i.repo?.name === "kumo")
    );
    const result = await pickGithubRepository({
      token: async () => "t",
      fetchImpl: twoRepos,
      localKeys: async () => new Set(["github.com/nonahisa/hoshi"]),
      presentLabel: "取り寄せ済み",
    });
    const items = showQuickPick.mock.calls[0][0] as Item[];
    expect(items[0].paste).toBe(true);
    const rows = items.filter((i) => i.repo);
    expect(rows.map((i) => [i.label, i.description])).toEqual([
      ["nonahisa/hoshi", "取り寄せ済み"],
      ["nonahisa/kumo", undefined],
    ]);
    expect(result).toEqual({
      kind: "repo",
      repo: { owner: "nonahisa", name: "kumo", private: false },
      token: "t",
    });
  });

  test("［URL を貼り付ける］を選べば paste、閉じれば cancel", async () => {
    const deps = { token: async () => "t", fetchImpl: twoRepos, presentLabel: "取り寄せ済み" };
    showQuickPick.mockImplementation(async (items: Item[]) => items[0]);
    expect(await pickGithubRepository(deps)).toEqual({ kind: "paste" });
    showQuickPick.mockReset();
    showQuickPick.mockResolvedValue(undefined);
    expect(await pickGithubRepository(deps)).toEqual({ kind: "cancel" });
  });

  test("鍵が無ければ、窓を出さずに paste（ログにも残さない）", async () => {
    const fetchImpl = vi.fn(twoRepos);
    const result = await pickGithubRepository({
      token: async () => undefined,
      fetchImpl,
      presentLabel: "取り寄せ済み",
    });
    expect(result).toEqual({ kind: "paste" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(showQuickPick).not.toHaveBeenCalled();
    expect(logFailure).not.toHaveBeenCalled();
  });

  test("一覧が取れないときは、窓を出さずに paste し、理由をログに残す", async () => {
    const result = await pickGithubRepository({
      token: async () => "t",
      fetchImpl: async () => ({ status: 403, json: async () => ({}) }),
      presentLabel: "取り寄せ済み",
    });
    expect(result).toEqual({ kind: "paste" });
    expect(showQuickPick).not.toHaveBeenCalled();
    expect(logFailure).toHaveBeenCalledWith("GitHub のリポジトリの一覧", {
      詳細: "GitHub の返事 403",
    });
  });

  test("1件も無ければ paste。手元の鍵が読めなくても一覧は出す", async () => {
    expect(
      await pickGithubRepository({
        token: async () => "t",
        fetchImpl: async () => ({ status: 200, json: async () => [] }),
        presentLabel: "取り寄せ済み",
      })
    ).toEqual({ kind: "paste" });
    showQuickPick.mockResolvedValue(undefined);
    await pickGithubRepository({
      token: async () => "t",
      fetchImpl: twoRepos,
      localKeys: async () => {
        throw new Error("git が無い");
      },
      presentLabel: "取り寄せ済み",
    });
    expect(showQuickPick).toHaveBeenCalledTimes(1);
  });

  test("試験の既定では鍵なし（本物の GitHub へ出ていかない）", async () => {
    const fetchImpl = vi.fn(twoRepos);
    expect(await pickGithubRepository({ fetchImpl, presentLabel: "x" })).toEqual({ kind: "paste" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("ブラウザ版の登録済みの鍵", () => {
  test("vscode-vfs://github/所有者/名前/… から鍵を作り、ほかの場所は飛ばす", () => {
    const keys = vfsRepositoryKeys([
      "vscode-vfs://github/Nonahisa/Shoko/作品A",
      "vscode-vfs://github/nonahisa/shoko/作品B",
      "vscode-vfs://github/nonahisa/hoshi",
      "file:///c:/novels/x",
    ]);
    expect([...keys].sort()).toEqual(["github.com/nonahisa/hoshi", "github.com/nonahisa/shoko"]);
  });
});
