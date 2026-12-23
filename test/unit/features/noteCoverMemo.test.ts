import { beforeEach, describe, expect, test, vi } from "vitest";
import { fileSystemWatchers, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath, fsPathOf } from "../support/osPath";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 書く面の扉絵の枠が、製品の外で変わった絵に気づくこと（設計書6.69。2026-12-20 の作者の画面で、
 * 直に置いた扉絵が読み込み直すまで出なかった）。
 *
 * - 無かった所へ置いた・置き換えた・消した、のどれも、間を置いた確かめ直しで分かる
 * - 打つたびにはファイルを見ない
 * - 見張りが鳴る・窓が前に戻ると、すぐ確かめ直す
 */

vi.mock("../../../src/core/workRegistry", async (original) => ({
  ...(await original<typeof import("../../../src/core/workRegistry")>()),
  readWorkConfig: async () => undefined,
}));

const { NOTE_COVER_RECHECK_MS, noteCoverMemo, noteCoverViewUri, watchNoteCover } = await import(
  "../../../src/features/noteCoverHost"
);

const work: WorkEntry = { id: "w", title: "作品", folderPath: absPath("作品"), registeredAt: "" };
const episodePath = absPath("作品", "本文", "2026-12-13.md");
const coverKey = fsPathOf("作品", "設定", "note扉絵", "2026-12-13.png");

let disk: Map<string, Uint8Array>;
let mtime = 1;
let stats = 0;
let clock = 0;

beforeEach(() => {
  disk = new Map();
  mtime = 1;
  stats = 0;
  clock = 1_000_000;
  const fs = memoryFs(disk);
  workspace.fs = {
    ...fs,
    stat: async (uri: { fsPath: string }) => {
      stats += 1;
      if (!disk.has(uri.fsPath)) throw Object.assign(new Error("無い"), { code: "FileNotFound" });
      return { type: 1, ctime: 0, mtime, size: 1 };
    },
  } as never;
});

const memo = () =>
  noteCoverMemo(
    () =>
      noteCoverViewUri({
        work,
        episodePath,
        toWebview: (uri) => ({ toString: () => "w:" + uri.fsPath }),
        log: () => undefined,
      }),
    () => clock
  );

describe("枠の絵の覚え", () => {
  test("無かった所へ外から置いた・置き換えた・消した絵に、間を置いた次の便で気づく", async () => {
    const cover = memo();
    expect(await cover.now()).toBe("");
    disk.set(coverKey, Uint8Array.of(1));
    clock += NOTE_COVER_RECHECK_MS;
    expect(await cover.now()).toBe(`w:${coverKey}?v=1`);
    mtime = 2;
    clock += NOTE_COVER_RECHECK_MS;
    expect(await cover.now()).toBe(`w:${coverKey}?v=2`);
    disk.delete(coverKey);
    clock += NOTE_COVER_RECHECK_MS;
    expect(await cover.now()).toBe("");
  });

  test("間を置かない便ではファイルを見ない（打つたびに見ない）", async () => {
    const cover = memo();
    for (let i = 0; i < 50; i++) await cover.now();
    expect(stats).toBe(1);
  });

  test("すぐ確かめ直すと、変わったときだけ true", async () => {
    const cover = memo();
    await cover.now();
    expect(await cover.recheck()).toBe(false);
    disk.set(coverKey, Uint8Array.of(1));
    expect(await cover.recheck()).toBe(true);
    expect(await cover.now()).toBe(`w:${coverKey}?v=1`);
  });

  test("確かめている間に忘れたら、古い答えを覚えない", async () => {
    const answers = ["古い", "新しい"];
    let release: () => void = () => undefined;
    const cover = noteCoverMemo(
      async () => {
        const answer = answers.shift();
        if (answer === "古い") await new Promise<void>((resolve) => (release = resolve));
        return answer;
      },
      () => clock
    );
    const first = cover.now();
    cover.forget();
    const second = cover.now();
    expect(await second).toBe("新しい");
    release();
    await first;
    expect(await cover.now()).toBe("新しい");
  });
});

describe("扉絵のファイルの見張り", () => {
  test("その話の扉絵が変わったときだけ知らせ、閉じたら知らせない", async () => {
    fileSystemWatchers.length = 0;
    const recheck = vi.fn(async () => undefined);
    const watch = watchNoteCover({ work, episodePath, recheck, log: () => undefined });
    await vi.waitFor(() => expect(fileSystemWatchers.length).toBe(1));
    const watcher = fileSystemWatchers[0];
    watcher.fireCreate(absPath("作品", "設定", "note扉絵", "別の話.png"));
    expect(recheck).not.toHaveBeenCalled();
    watcher.fireCreate(coverKey);
    watcher.fireChange(coverKey);
    watcher.fireDelete(coverKey);
    expect(recheck).toHaveBeenCalledTimes(3);
    watch.dispose();
    expect(watcher.disposed).toBe(true);
    watcher.fireChange(coverKey);
    expect(recheck).toHaveBeenCalledTimes(3);
  });

  test("窓が前に戻ったら確かめる（見張りの鳴らない場所のため）", () => {
    let focus: (state: { focused: boolean }) => void = () => undefined;
    const saved = (window as { onDidChangeWindowState?: unknown }).onDidChangeWindowState;
    (window as { onDidChangeWindowState?: unknown }).onDidChangeWindowState = (listener: typeof focus) => {
      focus = listener;
      return { dispose: () => undefined };
    };
    try {
      const recheck = vi.fn(async () => undefined);
      const watch = watchNoteCover({ work, episodePath, recheck, log: () => undefined });
      focus({ focused: false });
      expect(recheck).not.toHaveBeenCalled();
      focus({ focused: true });
      expect(recheck).toHaveBeenCalledTimes(1);
      watch.dispose();
    } finally {
      (window as { onDidChangeWindowState?: unknown }).onDidChangeWindowState = saved;
    }
  });
});
