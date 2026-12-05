import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { window } from "vscode";

/**
 * 「GitHubから作品を追加」の一覧（設計書5.5.11.2）。つないでいれば一覧から選び、
 * つないでいない・取れないときは黙って URL を貼る形へ戻る。
 *
 * **窓は一覧を待たずに先に開く**（作者の要望 2026-12-05）。確かめ中の印（busy）と
 * 「読んでいます」の薄い字を出し、［URL を貼り付ける］はすぐ選べる。一覧が届いたら行を足す。
 * 鍵が無いと先に分かるときだけは、窓を出さない。
 */

vi.mock("../../../src/views/progress", () => ({
  withProgress: (_title: string, task: () => unknown) => task(),
}));
/** ブラウザ版に見せかけるときだけ false にする（既定は手元の VS Code） */
const runtime = vi.hoisted(() => ({ processes: true }));
vi.mock("../../../src/core/runtime", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/core/runtime")>();
  return { ...real, canRunProcesses: () => runtime.processes };
});
const logFailure = vi.fn();
vi.mock("../../../src/core/logger", () => ({
  logFailure: (...args: unknown[]) => logFailure(...args),
  logStep: vi.fn(),
}));

import { pickGithubRepository } from "../../../src/features/githubRepoPicker";
import { vfsRepositoryKeys } from "../../../src/features/addWorkFromGithubWeb";
import type { RepoListFetch } from "../../../src/core/githubRepoList";
import { lastQuickPick, resetLastQuickPick, type StubQuickPick } from "../support/vscodeStub";

type Item = {
  label: string;
  description?: string;
  repo?: { name: string };
  paste?: true;
  __cancel?: true;
  kind?: number;
};

const twoRepos: RepoListFetch = async () => ({
  status: 200,
  json: async () => [
    { owner: { login: "nonahisa" }, name: "hoshi", private: true },
    { owner: { login: "nonahisa" }, name: "kumo", private: false },
  ],
});

/** 窓が開くまで待って、その窓を返す（窓は非同期の鍵の確かめのあとに開く） */
async function openedPicker(): Promise<StubQuickPick<Item>> {
  await vi.waitFor(() => expect(lastQuickPick?.shown).toBe(true));
  return lastQuickPick as unknown as StubQuickPick<Item>;
}

/** 一覧が届いて行が足されるまで待つ */
async function loadedPicker(): Promise<StubQuickPick<Item>> {
  const picker = await openedPicker();
  await vi.waitFor(() => expect(picker.busy).toBe(false));
  return picker;
}

beforeEach(() => {
  logFailure.mockReset();
  resetLastQuickPick();
});

describe("pickGithubRepository", () => {
  test("一覧を待たずに窓を開き、確かめ中の印と［URL を貼り付ける］・取りやめるだけを出す", async () => {
    let answer: (value: Awaited<ReturnType<RepoListFetch>>) => void = () => undefined;
    const slow: RepoListFetch = () => new Promise((resolve) => (answer = resolve));
    const result = pickGithubRepository({ token: async () => "t", fetchImpl: slow, presentLabel: "x" });
    const picker = await openedPicker();
    expect(picker.busy).toBe(true);
    expect(picker.placeholder).toBe("GitHub のリポジトリを読んでいます…");
    expect(picker.ignoreFocusOut).toBe(true);
    expect(picker.items.map((i) => [Boolean(i.paste), Boolean(i.__cancel)])).toEqual([
      [true, false],
      [false, true],
    ]);
    // 一覧を待たずに貼る形を選べる
    picker.accept(picker.items[0]);
    expect(await result).toEqual({ kind: "paste" });
    // あとから一覧が届いても、閉じた窓へは足さない
    answer(await twoRepos("", { headers: {} }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(picker.items).toHaveLength(2);
  });

  test("一覧が届いたら、先頭に［URL を貼り付ける］、手元にあるリポジトリには印を付けて並べる", async () => {
    const result = pickGithubRepository({
      token: async () => "t",
      fetchImpl: twoRepos,
      localKeys: async () => new Set(["github.com/nonahisa/hoshi"]),
      presentLabel: "取り寄せ済み",
    });
    const picker = await loadedPicker();
    expect(picker.placeholder).toBe("リポジトリを選んでください");
    expect(picker.items[0].paste).toBe(true);
    expect(picker.items.at(-1)?.__cancel).toBe(true);
    const rows = picker.items.filter((i) => i.repo);
    expect(rows.map((i) => [i.label, i.description])).toEqual([
      ["nonahisa/hoshi", "取り寄せ済み"],
      ["nonahisa/kumo", undefined],
    ]);
    picker.accept(rows[1]);
    expect(await result).toEqual({
      kind: "repo",
      repo: { owner: "nonahisa", name: "kumo", private: false },
      token: "t",
    });
  });

  test("［URL を貼り付ける］を選べば paste、取りやめる・閉じれば cancel", async () => {
    const deps = { token: async () => "t", fetchImpl: twoRepos, presentLabel: "取り寄せ済み" };
    let result = pickGithubRepository(deps);
    let picker = await loadedPicker();
    picker.accept(picker.items[0]);
    expect(await result).toEqual({ kind: "paste" });

    resetLastQuickPick();
    result = pickGithubRepository(deps);
    picker = await loadedPicker();
    picker.accept(picker.items.at(-1)!);
    expect(await result).toEqual({ kind: "cancel" });

    resetLastQuickPick();
    result = pickGithubRepository(deps);
    picker = await loadedPicker();
    picker.hide();
    expect(await result).toEqual({ kind: "cancel" });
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
    expect(lastQuickPick).toBeUndefined();
    expect(logFailure).not.toHaveBeenCalled();
  });

  test("一覧が取れないときは、窓を閉じて paste し、理由をログに残す", async () => {
    const result = await pickGithubRepository({
      token: async () => "t",
      fetchImpl: async () => ({ status: 403, json: async () => ({}) }),
      presentLabel: "取り寄せ済み",
    });
    expect(result).toEqual({ kind: "paste" });
    expect(lastQuickPick?.disposed).toBe(true);
    expect(logFailure).toHaveBeenCalledWith("GitHub のリポジトリの一覧", {
      詳細: "GitHub の返事 403",
    });
  });

  test("時間内に一覧が来なければ、窓を閉じて paste する", async () => {
    vi.useFakeTimers();
    try {
      const result = pickGithubRepository({
        token: async () => "t",
        fetchImpl: () => new Promise(() => undefined),
        presentLabel: "x",
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await result).toEqual({ kind: "paste" });
      expect(lastQuickPick?.disposed).toBe(true);
      expect(logFailure).toHaveBeenCalledWith("GitHub のリポジトリの一覧", {
        詳細: "時間内に返事がありませんでした",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test("1件も無ければ paste。手元の鍵が読めなくても一覧は出す", async () => {
    expect(
      await pickGithubRepository({
        token: async () => "t",
        fetchImpl: async () => ({ status: 200, json: async () => [] }),
        presentLabel: "取り寄せ済み",
      })
    ).toEqual({ kind: "paste" });
    resetLastQuickPick();
    const result = pickGithubRepository({
      token: async () => "t",
      fetchImpl: twoRepos,
      localKeys: async () => {
        throw new Error("git が無い");
      },
      presentLabel: "取り寄せ済み",
    });
    const picker = await loadedPicker();
    expect(picker.items.filter((i) => i.repo)).toHaveLength(2);
    picker.hide();
    expect(await result).toEqual({ kind: "cancel" });
  });

  test("試験の既定では鍵なし（本物の GitHub へ出ていかない）", async () => {
    const fetchImpl = vi.fn(twoRepos);
    expect(await pickGithubRepository({ fetchImpl, presentLabel: "x" })).toEqual({ kind: "paste" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

/**
 * ブラウザ版（vscode.dev）で、窓を出さない鍵が取れなかったとき（実機確認 84、2026-12-06）。
 * 拡張機能が鍵を silent でしか求めないと、作者の［信頼された拡張機能の管理］に何も出ず、
 * 許可を出す場所が無いまま毎回 URL の入力欄になった。ブラウザ版は gh の鍵を借りる道も無いので、
 * 「許可を求めて一覧を使う」か「URL を貼る」かを選ぶ窓を出す。手元の VS Code は今までどおり
 */
describe("ブラウザ版で鍵が無いとき", () => {
  const originalQuickPick = window.showQuickPick;
  let shownLabels: string[] = [];
  /** 選ぶ窓で、行の label にこの言葉を含む行を選ぶ（undefined なら閉じる） */
  function answerWith(word: string | undefined): void {
    shownLabels = [];
    window.showQuickPick = (async (items: unknown) => {
      const rows = items as { label: string }[];
      shownLabels = rows.map((row) => row.label);
      return word === undefined ? undefined : rows.find((row) => row.label.includes(word));
    }) as typeof window.showQuickPick;
  }
  afterEach(() => {
    window.showQuickPick = originalQuickPick;
    runtime.processes = true;
  });

  test("ブラウザ版（canRunProcesses が false）では、指定が無くても選ぶ窓を出す", async () => {
    runtime.processes = false;
    answerWith("URL");
    const requestToken = vi.fn(async () => "t");
    expect(await pickGithubRepository({ token: async () => undefined, requestToken })).toEqual({
      kind: "paste",
    });
    expect(shownLabels).toHaveLength(3);
    expect(requestToken).not.toHaveBeenCalled();
  });

  test("許可を求める行と URL を貼る行の窓を出し、許可が取れたら一覧へ進む", async () => {
    answerWith("許可");
    const requestToken = vi.fn(async () => "t");
    const result = pickGithubRepository({
      token: async () => undefined,
      askForSignIn: true,
      requestToken,
      fetchImpl: twoRepos,
      presentLabel: "登録済み",
    });
    const picker = await loadedPicker();
    expect(shownLabels).toEqual([
      "$(github) GitHub の一覧を使う（GitHub の許可を求める）",
      "$(link) URL を貼り付ける",
      "$(close) 取りやめる",
    ]);
    expect(requestToken).toHaveBeenCalledTimes(1);
    const rows = picker.items.filter((i) => i.repo);
    picker.accept(rows[0]);
    expect(await result).toMatchObject({ kind: "repo", token: "t" });
  });

  test("許可を断られたら、URL を貼る形へ進む（理由はログへ）", async () => {
    answerWith("許可");
    const result = await pickGithubRepository({
      token: async () => undefined,
      askForSignIn: true,
      requestToken: async () => {
        throw new Error("User did not consent to login.");
      },
      fetchImpl: twoRepos,
    });
    expect(result).toEqual({ kind: "paste" });
    expect(lastQuickPick).toBeUndefined();
    expect(logFailure).toHaveBeenCalledWith("GitHub の許可", {
      詳細: "User did not consent to login.",
    });
  });

  test("［URL を貼り付ける］なら paste、閉じる・取りやめるなら cancel（どちらも許可は求めない）", async () => {
    const requestToken = vi.fn(async () => "t");
    answerWith("URL");
    expect(
      await pickGithubRepository({ token: async () => undefined, askForSignIn: true, requestToken })
    ).toEqual({ kind: "paste" });
    answerWith(undefined);
    expect(
      await pickGithubRepository({ token: async () => undefined, askForSignIn: true, requestToken })
    ).toEqual({ kind: "cancel" });
    answerWith("取りやめる");
    expect(
      await pickGithubRepository({ token: async () => undefined, askForSignIn: true, requestToken })
    ).toEqual({ kind: "cancel" });
    expect(requestToken).not.toHaveBeenCalled();
  });

  test("手元の VS Code（既定）では選ぶ窓を出さずに paste する（今までどおり）", async () => {
    answerWith("許可");
    const requestToken = vi.fn(async () => "t");
    expect(await pickGithubRepository({ token: async () => undefined, requestToken })).toEqual({
      kind: "paste",
    });
    expect(shownLabels).toEqual([]);
    expect(requestToken).not.toHaveBeenCalled();
  });

  test("鍵が窓を出さずに取れたら、選ぶ窓は出さずに一覧へ進む", async () => {
    answerWith("URL");
    const result = pickGithubRepository({
      token: async () => "t",
      askForSignIn: true,
      fetchImpl: twoRepos,
    });
    const picker = await loadedPicker();
    expect(shownLabels).toEqual([]);
    picker.hide();
    expect(await result).toEqual({ kind: "cancel" });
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
