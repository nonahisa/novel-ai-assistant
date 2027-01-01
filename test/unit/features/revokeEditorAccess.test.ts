import * as fsp from "node:fs/promises";
import * as nodePath from "node:path";
import * as os from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FileType, statusBarMessages, window, workspace } from "../support/vscodeStub";
import type { WorkEntry } from "../../../src/models/types";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * 編集部との連携の解除（作者の裁定、2026-10-28）。
 * 権利を外せなくても鍵は外れ、相手の名前は忘れる。解除の行は台帳に残る。
 */

const { revokeEditorAccessFlow } = await import("../../../src/features/revokeEditorAccess");
const { FileLockStore } = await import("../../../src/core/fileLockStore");
const { readSite, writeSite } = await import("../../../src/features/shareWithEditor");

const LOCKS = nodePath.join(".aiwriter", "locks", "locks.jsonl");

describe("編集部との連携を解除", () => {
  let base = "";
  let root = "";
  const warnings: string[] = [];

  const work = (): WorkEntry => ({
    id: "work_revoke",
    title: "氷の街",
    folderPath: root,
    registeredAt: "2026-10-28T00:00:00.000Z",
  });

  beforeEach(async () => {
    base = await fsp.mkdtemp(nodePath.join(os.tmpdir(), "novelai-revoke-"));
    root = nodePath.join(base, "氷の街");
    await fsp.mkdir(root, { recursive: true });
    warnings.length = 0;

    workspace.fs = {
      createDirectory: async (uri: { fsPath: string }) => {
        await fsp.mkdir(uri.fsPath, { recursive: true });
      },
      stat: async (uri: { fsPath: string }) => {
        const stat = await fsp.stat(uri.fsPath);
        return {
          type: stat.isDirectory() ? FileType.Directory : FileType.File,
          size: stat.size,
        };
      },
      readFile: async (uri: { fsPath: string }) =>
        new Uint8Array(await fsp.readFile(uri.fsPath)),
      writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
        await fsp.mkdir(nodePath.dirname(uri.fsPath), { recursive: true });
        await fsp.writeFile(uri.fsPath, bytes);
      },
      readDirectory: async () => [],
      delete: async () => undefined,
    } as unknown as typeof workspace.fs;
    Object.assign(window, {
      showInformationMessage: vi.fn(async () => undefined),
      showWarningMessage: vi.fn(async (text: string) => {
        warnings.push(text);
        return undefined;
      }),
      createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
    });

    // 編集部が 第2話〜第3話 を押さえている。相手の名前と送り先は覚えてある
    const store = new FileLockStore(work());
    await store.acquire(["本文/002.txt", "本文/003.txt"], "編集部", "editor", "校閲中");
    await writeSite(work(), {
      remoteUrl: "https://github.com/hisa/ice-editing.git",
      editorLogin: "octocat",
    });
  });

  afterEach(async () => {
    workspace.fs = {} as typeof workspace.fs;
    await removeTempFolderAsync(base).catch(() => undefined);
  });

  const remainingEditorLocks = async () =>
    [...(await new FileLockStore(work()).load()).values()].filter(
      (lock) => lock.holderKind === "editor"
    );

  test("鍵を外し、GitHub の権利を外し、相手の名前を忘れる", async () => {
    const revoke = vi.fn(async () => ({ ok: true as const, outcome: "removed" as const }));
    const result = await revokeEditorAccessFlow(work(), {
      confirm: async () => true,
      token: async () => "token",
      revoke,
      whoAmI: async () => "作者",
    });

    expect(result).toEqual({ kind: "done", released: 2, github: "removed" });
    expect(revoke).toHaveBeenCalledWith(
      "token",
      { owner: "hisa", repo: "ice-editing" },
      "octocat"
    );
    expect(await remainingEditorLocks()).toEqual([]);
    // 解除の行が台帳に残る（作者の名で）
    const ledger = await fsp.readFile(nodePath.join(root, LOCKS), "utf8");
    expect(ledger).toContain('"kind":"release"');
    expect(ledger).toContain('"holderKind":"author"');
    // 次に渡すとき、相手の名前を訊き直す。送り先は覚えたまま
    const site = await readSite(work());
    expect(site.editorLogin).toBeUndefined();
    expect(site.remoteUrl).toBe("https://github.com/hisa/ice-editing.git");
  });

  test("**権利を外せなくても、鍵は外れる。** 手で外す案内を出す", async () => {
    const result = await revokeEditorAccessFlow(work(), {
      confirm: async () => true,
      token: async () => "token",
      revoke: async () => ({ ok: false, reason: "noPermission", detail: "権限がありません" }),
      whoAmI: async () => "作者",
    });

    expect(result).toEqual({ kind: "done", released: 2, github: "failed" });
    expect(await remainingEditorLocks()).toEqual([]);
    expect(warnings.join("\n")).toContain("手動で解除してください");
    expect((await readSite(work())).editorLogin).toBeUndefined();
  });

  test("GitHub の鍵が取れなくても、鍵は外れる", async () => {
    const revoke = vi.fn();
    const result = await revokeEditorAccessFlow(work(), {
      confirm: async () => true,
      token: async () => undefined,
      revoke,
      whoAmI: async () => "作者",
    });
    expect(result.kind === "done" && result.github).toBe("failed");
    expect(revoke).not.toHaveBeenCalled();
    expect(await remainingEditorLocks()).toEqual([]);
  });

  test("確認で取りやめたら、何も変えない", async () => {
    const result = await revokeEditorAccessFlow(work(), {
      confirm: async () => false,
      token: async () => "token",
      whoAmI: async () => "作者",
    });
    expect(result).toEqual({ kind: "cancelled" });
    expect(await remainingEditorLocks()).toHaveLength(2);
    expect((await readSite(work())).editorLogin).toBe("octocat");
  });

  test("まだ渡していない作品では、解除するものが無いと言う", async () => {
    await fsp.rm(nodePath.join(root, ".aiwriter", "editing.json"));
    const result = await revokeEditorAccessFlow(work(), { confirm: async () => true });
    expect(result).toEqual({ kind: "notShared" });
  });

  /*
    順番（作者の決定 2026-11-07「先に送ってから権利を外す」）。外したあとでは、編集者の側へ
    「校閲中の印が外れた」が届く前に置き場が見えなくなる
  */
  describe("解除の行を送ってから、権利を外す", () => {
    /** 編集用フォルダーを覚えていて、送り先（origin）もある */
    const withEditingFolder = async () => {
      const folder = nodePath.join(base, "編集部", "氷の街-編集用");
      await fsp.mkdir(nodePath.join(folder, ".git"), { recursive: true });
      await fsp.mkdir(nodePath.join(root, ".aiwriter", "cache"), { recursive: true });
      await fsp.writeFile(
        nodePath.join(root, ".aiwriter", "cache", "editing.json"),
        JSON.stringify({ folderPath: folder })
      );
      return folder;
    };
    const run = async (args: readonly string[]) =>
      args[0] === "remote"
        ? { code: 0, stdout: "https://github.com/hisa/ice-editing.git\n", stderr: "" }
        : { code: 0, stdout: "", stderr: "" };

    test("送る → 権利を外す の順。鍵は送る前に外してある", async () => {
      await withEditingFolder();
      const order: string[] = [];
      const result = await revokeEditorAccessFlow(work(), {
        run,
        confirm: async () => true,
        token: async () => "token",
        whoAmI: async () => "作者",
        send: async () => {
          order.push("send");
          // 送る時点で、解除の行は台帳に入っている
          expect(await remainingEditorLocks()).toEqual([]);
          return { ok: true, detail: "" };
        },
        revoke: async () => {
          order.push("revoke");
          return { ok: true, outcome: "removed" };
        },
        offerDelete: async () => {
          order.push("offerDelete");
        },
      });
      expect(result).toEqual({ kind: "done", released: 2, github: "removed" });
      expect(order).toEqual(["send", "revoke", "offerDelete"]);
      expect((await readSite(work())).editorLogin).toBeUndefined();
    });

    test("送れなくても権利は外し、「送れませんでした」を知らせる", async () => {
      await withEditingFolder();
      const revoke = vi.fn(async () => ({ ok: true as const, outcome: "removed" as const }));
      const result = await revokeEditorAccessFlow(work(), {
        run,
        confirm: async () => true,
        token: async () => "token",
        whoAmI: async () => "作者",
        send: async () => ({ ok: false, detail: "送信に失敗しました" }),
        revoke,
        offerDelete: async () => undefined,
      });
      expect(result).toEqual({ kind: "done", released: 2, github: "removed" });
      expect(revoke).toHaveBeenCalledTimes(1);
      expect(warnings.join("\n")).toContain("解除の記録を編集用リポジトリへ送信できませんでした");
    });
  });

  test("解除の終わりに、編集用リポジトリも消すかを訊く。権利を外せなかったときは訊かない", async () => {
    const offered: string[] = [];
    await revokeEditorAccessFlow(work(), {
      confirm: async () => true,
      token: async () => "token",
      revoke: async () => ({ ok: true, outcome: "removed" }),
      whoAmI: async () => "作者",
      offerDelete: async (target) => {
        offered.push(target.title);
      },
    });
    expect(offered).toEqual(["氷の街"]);

    await writeSite(work(), { remoteUrl: "https://github.com/hisa/ice-editing.git", editorLogin: "octocat" });
    await revokeEditorAccessFlow(work(), {
      confirm: async () => true,
      token: async () => "token",
      revoke: async () => ({ ok: false, reason: "noPermission", detail: "権限がありません" }),
      whoAmI: async () => "作者",
      offerDelete: async (target) => {
        offered.push(target.title);
      },
    });
    expect(offered).toEqual(["氷の街"]);
  });

  /** 権利を外せていないのに「解除しました」と言わない（2026-12-24 の点検） */
  describe("だれの権利を外すか分からないとき", () => {
    const EDITING = nodePath.join(".aiwriter", "editing.json");
    /** 完了の知らせはステータスバーに出る。どこへ出ても拾えるよう、全部を集める */
    const told = (): string =>
      [...warnings, ...statusBarMessages.map((entry) => entry.text)].join("\n");
    const flow = (offered: string[] = []) =>
      revokeEditorAccessFlow(work(), {
        confirm: async () => true,
        token: async () => "token",
        revoke: vi.fn(),
        whoAmI: async () => "作者",
        offerDelete: async (target) => {
          offered.push(target.title);
        },
      });
    beforeEach(() => {
      statusBarMessages.length = 0;
    });

    test("相手の記録を読めなければ、鍵は外し、権利は外していないことと、押し直せることを言う", async () => {
      const real = workspace.fs.readFile;
      workspace.fs.readFile = (async (uri: { fsPath: string }) => {
        if (uri.fsPath.endsWith(EDITING)) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
        return real(uri as never);
      }) as typeof workspace.fs.readFile;
      const offered: string[] = [];

      const result = await flow(offered);

      expect(result).toEqual({ kind: "done", released: 2, github: "failed" });
      expect(await remainingEditorLocks()).toEqual([]);
      expect(told()).not.toContain("編集者との連携を解除しました");
      expect(told()).toContain("権限は GitHub から解除していません");
      expect(told()).toContain("もう一度");
      // 記録が壊れているなら、押し直しても外せない。手で外す場所まで言う
      expect(told()).toContain("解除できないときは、GitHub の「Settings」");
      expect(offered).toEqual([]);
      // 読めなかっただけの記録を、書き換えていない
      workspace.fs.readFile = real;
      expect((await readSite(work())).editorLogin).toBe("octocat");
    });

    test("鍵も無く、相手の記録を読めなければ、「まだ渡していません」と言わない", async () => {
      await fsp.rm(nodePath.join(root, LOCKS));
      await fsp.writeFile(nodePath.join(root, EDITING), "{ 壊れている");
      expect((await flow()).kind).toBe("done");
      expect(told()).toContain("権限は GitHub から解除していません");
    });

    test("名前の記録が無ければ、権利に触っていないことを言う（招待した人がいれば手で外せるように）", async () => {
      await writeSite(work(), { remoteUrl: "https://github.com/hisa/ice-editing.git" });
      const result = await flow();
      expect(result).toEqual({ kind: "done", released: 2, github: "skipped" });
      expect(told()).toContain("GitHub の権限は変更していません");
    });
  });

  test("確認の文に、範囲と相手の名前と、提案を返せなくなることを書く", async () => {
    let seen: { range: string | undefined; login: string | undefined } | undefined;
    await revokeEditorAccessFlow(work(), {
      confirm: async (summary) => {
        seen = summary;
        return false;
      },
    });
    expect(seen).toEqual({ range: "第2話〜第3話", login: "octocat" });
  });
});
