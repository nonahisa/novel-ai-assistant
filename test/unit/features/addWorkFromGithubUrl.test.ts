import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * ほかの機械の作品の［取り寄せる］（設計書5.5.11.1）。URL を渡せば入力を省き、
 * 置き場所・フォルダー名・既存フォルダーでの中止はこれまでどおり通る。
 */

const askText = vi.fn();
vi.mock("../../../src/views/dialogs", () => ({
  askText: (...args: unknown[]) => askText(...args),
}));
const runGit = vi.fn();
vi.mock("../../../src/core/git", () => ({
  isGitAvailable: async () => true,
  runGit: (...args: unknown[]) => runGit(...args),
}));
const cloneWithCredential = vi.fn();
vi.mock("../../../src/features/shareWithEditor", () => ({
  cloneWithCredential: (...args: unknown[]) => cloneWithCredential(...args),
}));
const cloneRepository = vi.fn();
vi.mock("../../../src/core/gitClone", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/core/gitClone")>()),
  cloneRepository: (...args: unknown[]) => cloneRepository(...args),
  cloneWithGh: vi.fn(),
}));
vi.mock("../../../src/core/gitSetup", async (importOriginal) => ({
  validateRepositoryUrl: (
    await importOriginal<typeof import("../../../src/core/gitSetup")>()
  ).validateRepositoryUrl,
  ghAvailable: async () => false,
}));
const pathExists = vi.fn();
vi.mock("../../../src/core/fileSystem", () => ({
  pathExists: (...args: unknown[]) => pathExists(...args),
}));
vi.mock("../../../src/views/progress", () => ({
  withProgress: (_title: string, task: () => unknown) => task(),
}));
vi.mock("../../../src/features/addCollection", () => ({
  tryRegisterAsCollection: async () => ({ handled: false, added: [] }),
}));
vi.mock("../../../src/features/pickFolder", () => ({
  pickNewFolderParent: async () => "C:/novels",
}));
vi.mock("../../../src/views/notify", () => ({ notifyDone: vi.fn() }));
// 一覧（設計書5.5.11.2）。既定は「つないでいない」＝ URL を貼る形
const pickGithubRepository = vi.fn();
vi.mock("../../../src/features/githubRepoPicker", () => ({
  pickGithubRepository: (...args: unknown[]) => pickGithubRepository(...args),
  setRepoPickerTokenSourceForTests: () => undefined,
}));

import { addWorkFromGithub } from "../../../src/features/addWorkFromGithub";
import type { WorkRegistry } from "../../../src/core/workRegistry";

const registry = {
  list: () => [],
  addExisting: async (folderPath: string, title: string) => ({
    id: "w1",
    title,
    folderPath,
    registeredAt: "2026-11-17T00:00:00.000Z",
  }),
} as unknown as WorkRegistry;

beforeEach(() => {
  askText.mockReset();
  cloneRepository.mockReset();
  pathExists.mockReset();
  pathExists.mockResolvedValue(false);
  cloneRepository.mockResolvedValue({ ok: true });
  pickGithubRepository.mockReset();
  cloneWithCredential.mockReset();
  cloneWithCredential.mockResolvedValue({ ok: true });
  runGit.mockReset();
  pickGithubRepository.mockResolvedValue({ kind: "paste" });
});

describe("URL を渡した取り寄せ", () => {
  test("URL の入力を聞かずに、その URL を clone へ渡す", async () => {
    // フォルダー名と作品名だけが聞かれる
    askText.mockImplementation(async (options: { value?: string }) => options.value);
    const added = await addWorkFromGithub(registry, {
      url: "https://github.com/nonahisa/hoshi.git",
    });
    expect(cloneRepository).toHaveBeenCalledWith(
      "https://github.com/nonahisa/hoshi.git",
      expect.stringContaining("hoshi")
    );
    const titles = askText.mock.calls.map(([options]) => (options as { title: string }).title);
    expect(titles).not.toContain("GitHubから作品を取り寄せる");
    expect(added.map((entry) => entry.title)).toEqual(["hoshi"]);
  });

  test("渡された URL が受け付けない形（トークン入り）なら、取り寄せない", async () => {
    const added = await addWorkFromGithub(registry, {
      url: "https://ghp_secret@github.com/nonahisa/hoshi.git",
    });
    expect(added).toEqual([]);
    expect(cloneRepository).not.toHaveBeenCalled();
  });

  test("同じ名前のフォルダーがあれば、これまでどおり中止する", async () => {
    askText.mockImplementation(async (options: { value?: string }) => options.value);
    pathExists.mockResolvedValue(true);
    const added = await addWorkFromGithub(registry, {
      url: "https://github.com/nonahisa/hoshi.git",
    });
    expect(added).toEqual([]);
    expect(cloneRepository).not.toHaveBeenCalled();
  });

  test("渡さなければ、これまでどおり URL を聞く", async () => {
    askText.mockResolvedValue(undefined);
    await addWorkFromGithub(registry);
    expect((askText.mock.calls[0][0] as { title: string }).title).toBe(
      "GitHubから作品を取り寄せる"
    );
  });
});

describe("一覧から選ぶ取り寄せ（設計書5.5.11.2）", () => {
  test("選んだ公開リポジトリの https の URL を clone へ渡し、URL は聞かない", async () => {
    pickGithubRepository.mockResolvedValue({
      kind: "repo",
      repo: { owner: "nonahisa", name: "hoshi", private: false },
      token: "list-token",
    });
    askText.mockImplementation(async (options: { value?: string }) => options.value);
    const added = await addWorkFromGithub(registry);
    expect(cloneRepository).toHaveBeenCalledWith(
      "https://github.com/nonahisa/hoshi.git",
      expect.stringContaining("hoshi")
    );
    const titles = askText.mock.calls.map(([options]) => (options as { title: string }).title);
    expect(titles).not.toContain("GitHubから作品を取り寄せる");
    expect(added.map((entry) => entry.title)).toEqual(["hoshi"]);
    // 公開のものは鍵を渡さない
    expect(cloneWithCredential).not.toHaveBeenCalled();
  });

  test("非公開は、一覧を引いた鍵で取り寄せる（URL に鍵を入れない）", async () => {
    pickGithubRepository.mockResolvedValue({
      kind: "repo",
      repo: { owner: "nonahisa", name: "himitsu", private: true },
      token: "list-token",
    });
    askText.mockImplementation(async (options: { value?: string }) => options.value);
    const added = await addWorkFromGithub(registry);
    expect(cloneWithCredential).toHaveBeenCalledWith(
      "list-token",
      "https://github.com/nonahisa/himitsu.git",
      expect.stringContaining("himitsu")
    );
    expect(cloneRepository).not.toHaveBeenCalled();
    expect(added.map((entry) => entry.title)).toEqual(["himitsu"]);
  });

  test("鍵での取り寄せが通らなければ、登録しない", async () => {
    pickGithubRepository.mockResolvedValue({
      kind: "repo",
      repo: { owner: "nonahisa", name: "himitsu", private: true },
      token: "list-token",
    });
    askText.mockImplementation(async (options: { value?: string }) => options.value);
    cloneWithCredential.mockResolvedValue({ ok: false, detail: "Authentication failed" });
    expect(await addWorkFromGithub(registry)).toEqual([]);
  });

  test("手元の作品の origin を読んで、一覧へ比べる鍵を渡す（読めない作品は飛ばす）", async () => {
    pickGithubRepository.mockResolvedValue({ kind: "cancel" });
    runGit.mockImplementation(async (_args: string[], folder: string) =>
      folder === "C:/novels/a"
        ? { code: 0, stdout: "git@github.com:Nonahisa/Shoko.git\n", stderr: "" }
        : folder === "C:/novels/b"
          ? { code: 128, stdout: "", stderr: "No such remote" }
          : Promise.reject(new Error("git が無い"))
    );
    const withWorks = {
      ...registry,
      list: () => [
        { id: "a", title: "A", folderPath: "C:/novels/a" },
        { id: "b", title: "B", folderPath: "C:/novels/b" },
        { id: "c", title: "C", folderPath: "C:/novels/c" },
      ],
    } as unknown as WorkRegistry;
    await addWorkFromGithub(withWorks);
    const deps = pickGithubRepository.mock.calls[0][0] as { localKeys: () => Promise<Set<string>> };
    expect([...(await deps.localKeys())]).toEqual(["github.com/nonahisa/shoko"]);
  });

  test("一覧から選んでも、同じ名前のフォルダーがあれば中止する", async () => {
    pickGithubRepository.mockResolvedValue({
      kind: "repo",
      repo: { owner: "nonahisa", name: "hoshi", private: false },
    });
    askText.mockImplementation(async (options: { value?: string }) => options.value);
    pathExists.mockResolvedValue(true);
    expect(await addWorkFromGithub(registry)).toEqual([]);
    expect(cloneRepository).not.toHaveBeenCalled();
  });

  test("一覧を閉じたら、URL も聞かずに止める", async () => {
    pickGithubRepository.mockResolvedValue({ kind: "cancel" });
    expect(await addWorkFromGithub(registry)).toEqual([]);
    expect(askText).not.toHaveBeenCalled();
  });

  test("手元にある印は「取り寄せ済み」", async () => {
    pickGithubRepository.mockResolvedValue({ kind: "cancel" });
    await addWorkFromGithub(registry);
    expect(pickGithubRepository.mock.calls[0][0]).toMatchObject({ presentLabel: "取り寄せ済み" });
  });
});
