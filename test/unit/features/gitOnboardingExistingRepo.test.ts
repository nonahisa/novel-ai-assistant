import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 送り先の「既にあるリポジトリを指定する」（設計書5.5.9・5.5.11.2）。
 * つないでいれば一覧から選び、つないでいない・［URL を貼り付ける］ならこれまでの URL の入力。
 */

const pickGithubRepository = vi.fn();
vi.mock("../../../src/features/githubRepoPicker", () => ({
  pickGithubRepository: (...args: unknown[]) => pickGithubRepository(...args),
  setRepoPickerTokenSourceForTests: () => undefined,
}));
const askText = vi.fn();
vi.mock("../../../src/views/dialogs", () => ({
  askText: (...args: unknown[]) => askText(...args),
  cancelItem: () => ({ label: "取りやめる" }),
}));

import { chooseExistingRepository } from "../../../src/features/gitOnboarding";
import type { SyncTarget } from "../../../src/core/syncTarget";

const target = { folderPath: "/tmp/w", label: "書庫", works: [] } as unknown as SyncTarget;

beforeEach(() => {
  pickGithubRepository.mockReset();
  askText.mockReset();
});

describe("chooseExistingRepository", () => {
  test("一覧から選べば、資格情報の無い https の URL を返し、URL は訊かない", async () => {
    pickGithubRepository.mockResolvedValue({
      kind: "repo",
      repo: { owner: "nonahisa", name: "shoko", private: true },
      token: "t",
    });
    expect(await chooseExistingRepository(target)).toBe("https://github.com/nonahisa/shoko.git");
    expect(askText).not.toHaveBeenCalled();
    expect(pickGithubRepository.mock.calls[0][0]).toMatchObject({ title: "書庫 の送り先" });
  });

  test("［URL を貼り付ける］・つないでいないときは、これまでの URL の入力", async () => {
    pickGithubRepository.mockResolvedValue({ kind: "paste" });
    askText.mockResolvedValue("https://github.com/a/b.git");
    expect(await chooseExistingRepository(target)).toBe("https://github.com/a/b.git");
    expect((askText.mock.calls[0][0] as { title: string }).title).toBe("リポジトリのURL");
  });

  test("一覧を閉じたら、何も登録しない", async () => {
    pickGithubRepository.mockResolvedValue({ kind: "cancel" });
    expect(await chooseExistingRepository(target)).toBeUndefined();
    expect(askText).not.toHaveBeenCalled();
  });
});
