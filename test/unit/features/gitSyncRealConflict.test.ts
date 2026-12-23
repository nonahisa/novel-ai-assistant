import { beforeEach, describe, expect, test, vi } from "vitest";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import {
  fastForwardKeepingEdits,
  readIncomingOverlap,
  readLeftoverConflicts,
  readSyncStatus,
  readUnmergedFiles,
  runGit,
  unmergedPaths,
} from "../../../src/core/git";
import { commitAll } from "../../../src/core/gitSetup";
import { GitSyncMonitor, pullBeforeRecording } from "../../../src/features/gitSync";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { prepareEditingFolder } from "../../../src/features/shareWithEditor";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import {
  EPISODE,
  LEDGER,
  OTHER_EPISODE,
  PLACE_SHAPES,
  episode,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * 記録の前の取り込みと、記録の前の関所（設計書5.5.18 ①）。**本物の git で確かめる。**
 *
 * 以前は書きかけを退避して取り込み（`pull --ff-only --autostash`）、git の終了コード0を「取り込めた」と
 * 読んでいた。本物の git は、戻すときに食い違っても0を返す（git 2.51）。作り物の git は1を返していたので、
 * 試験は通るのに、競合マーカー入りの本文を記録して送っていた（2026-12-23）。
 *
 * ［保存・同期］を押したあとの終わりの状態は `syncOverlapRealGit.test.ts` で見る。
 */

const HERE = "手元で直した二行目";
const THERE = "もう1台が直した二行目";
const screen = useRealFilesAndScreen();

describe.each(PLACE_SHAPES)("記録の前の取り込み（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  beforeEach(() => {
    screen.reset();
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 60_000);

  const pull = async (cwd = two.here.root) => pullBeforeRecording(cwd, await readSyncStatus(cwd, runGit), runGit);
  const untouched = (body: string): void => {
    expect(two.here.read(EPISODE)).toBe(body);
    expect(two.here.git("stash", "list").trim()).toBe("");
    expect(two.here.git("log", "--format=%s").trim()).toBe("最初の記録");
  };

  test("同じファイルを直していたら、何も書き換えずに「重なり」で返す。作品のフォルダーから呼んでも同じ", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(EPISODE, episode("二行目", "手元で直した六行目"));
    for (const cwd of [two.here.root, two.here.work]) {
      expect(await pull(cwd)).toEqual({ kind: "overlapped", files: [two.inRepo(EPISODE)] });
      untouched(episode("二行目", "手元で直した六行目"));
    }
  });

  test("作者の git の設定で退避が入っていても（merge.autoStash・rebase.autoStash）、退避しない", async () => {
    two.here.git("config", "merge.autoStash", "true");
    two.here.git("config", "rebase.autoStash", "true");
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(EPISODE, episode(HERE));
    // 突き合わせのあとに保存された形にして、早送りそのものを git に断らせる
    let compared = false;
    const blind = (async (args, cwd, timeout, options) => {
      if (args[0] === "diff-tree" && !compared) {
        compared = true;
        return { code: 0, stdout: "", stderr: "" };
      }
      return runGit(args, cwd, timeout, options);
    }) as typeof runGit;
    expect(await fastForwardKeepingEdits(two.here.root, blind)).toEqual({
      ok: false,
      failure: { kind: "overlapped", files: [two.inRepo(EPISODE)] },
    });
    untouched(episode(HERE));
  });

  test("もう1台が名前を変えた話を手元で直していても、重なりに数える", async () => {
    two.sendFromThere({ [EPISODE]: undefined, "本文/第1話_改題.txt": episode("二行目") });
    two.here.write(EPISODE, episode(HERE));
    expect(await pull()).toEqual({ kind: "overlapped", files: [two.inRepo(EPISODE)] });
    untouched(episode(HERE));
  });

  test("突き合わせは、git の設定（diff.relative）と、訊く場所に左右されない", async () => {
    two.here.git("config", "diff.relative", "true");
    two.sendFromThere({ [EPISODE]: episode(THERE), [OTHER_EPISODE]: "もう1台が直した別の話。\n" });
    two.here.write(EPISODE, episode(HERE));
    fs.mkdirSync(nodePath.join(two.here.root, "空き"), { recursive: true });
    for (const cwd of [two.here.root, two.here.work, nodePath.join(two.here.root, "空き")]) {
      expect(await readIncomingOverlap(cwd, "origin/main", runGit)).toEqual([two.inRepo(EPISODE)]);
    }
  });

  test("大文字と小文字だけの違い・Mac の濁点の書き方（NFD）の違いも、重なりに数える", async () => {
    two.sendFromThere({ "本文/Extra.txt": "もう1台\n", "本文/がぎぐ.txt": "もう1台\n" });
    two.here.write("本文/EXTRA.TXT", "手元\n");
    two.here.write(`本文/${"がぎぐ.txt".normalize("NFD")}`, "手元\n");
    expect(((await readIncomingOverlap(two.here.root, "origin/main", runGit)) ?? []).sort()).toEqual(
      [two.inRepo("本文/Extra.txt"), two.inRepo("本文/がぎぐ.txt")].sort()
    );
  });

  test("受け取るだけの口は、重なっていたら記録を増やさず、何も書き換えずに「保存・同期」へ案内する", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(EPISODE, episode(HERE));
    const monitor = new GitSyncMonitor(registryOf(two) as never, { run: runGit });
    try {
      const outcome = await monitor.receive(two.work);
      expect(outcome).toMatchObject({ kind: "skipped", next: "saveAndSync" });
      if (outcome.kind === "skipped") expect(outcome.reason).toContain("（第1話.txt）");
      untouched(episode(HERE));
    } finally {
      monitor.dispose();
    }
  });

  test("［記録してから取り込む］でも、重なっていたら残す文を訊いて合わせる", async () => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(EPISODE, episode(HERE));
    screen.answers.push("記録してから取り込む", "1件ずつ選ぶ", "次へ");
    screen.picks.push("右の文を残す");
    const monitor = new GitSyncMonitor(registryOf(two) as never, { run: runGit });
    try {
      await monitor.pull(two.work);
      // 知らせの答えのあとから動く（`whenNoticePicked`）ので、合わせ終わるまで待つ
      await vi.waitFor(() => expect(two.here.git("log", "--merges", "--format=%h").trim()).not.toBe(""), 30_000);
      await vi.waitFor(() => expect(monitor.isOperating()).toBe(false), 30_000);
    } finally {
      monitor.dispose();
    }
    expect(two.here.read(EPISODE)).toBe(episode(THERE));
    expect(two.here.git("log", "--all", "-p", "--format=%s")).toContain(HERE);
    expect(two.here.git("stash", "list").trim()).toBe("");
  });
});

const registryOf = (two: TwoMachines) => ({
  list: () => two.works,
  get: (id: string) => two.works.find((one) => one.id === id),
  onDidChange: () => ({ dispose: () => undefined }),
});

/**
 * 記録の前の関所と、取り込みのあとの確かめ。この製品の取り込みでは来ない形で、作者やほかの道具が
 * git を直に使ったときだけ来る（ここでは、退避した書きかけを手で戻して食い違わせる）
 */
describe.each(PLACE_SHAPES)("食い違ったままの本文は、どの道からも記録しない（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  beforeEach(() => {
    screen.reset();
    two = template.copy();
  }, 60_000);

  const conflictByHand = (): void => {
    two.sendFromThere({ [EPISODE]: episode(THERE) });
    two.here.write(EPISODE, episode(HERE));
    two.here.git("stash", "-q");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    expect(() => two.here.git("stash", "pop")).toThrow();
  };

  test("置き場ぜんぶの食い違いを、どのフォルダーから訊いても同じ道で返す", async () => {
    conflictByHand();
    const elsewhere = nodePath.join(two.here.root, "ほかの作品");
    fs.mkdirSync(elsewhere);
    for (const cwd of [two.here.root, two.here.work, elsewhere]) {
      expect(await readUnmergedFiles(cwd, runGit)).toEqual([two.inRepo(EPISODE)]);
      expect(await readLeftoverConflicts(cwd, runGit)).toEqual([two.inRepo(EPISODE)]);
    }
    // 作品のフォルダーから訊いた道は、作品からの道
    expect(await unmergedPaths(two.here.work, runGit)).toEqual([EPISODE]);
    expect(await unmergedPaths(elsewhere, runGit)).toEqual([]);
  });

  test("記録を頼まれたら断り、履歴を増やさない。わけとファイルの名前を返す（diff.relative が入っていても）", async () => {
    conflictByHand();
    two.here.git("config", "diff.relative", "true");
    const before = two.here.git("rev-parse", "HEAD");
    for (const cwd of [two.here.root, two.here.work]) {
      const result = await commitAll(cwd, "記録", runGit);
      expect(result).toMatchObject({ ok: false, undecided: [two.inRepo(EPISODE)] });
      expect(result.detail).toBe(
        "2台で同じ所を直したファイルがあり（第1話.txt）、どちらの文を残すか決まっていません。まだ記録していません。"
      );
    }
    expect(two.here.git("rev-parse", "HEAD")).toBe(before);
  });

  test("作者が手で印を消してあれば、記録できる", async () => {
    conflictByHand();
    two.here.write(EPISODE, episode("両方を合わせた二行目"));
    expect(await commitAll(two.here.root, "記録", runGit)).toEqual({ ok: true });
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
  });

  test("印が残っているのが食い違ったファイルのほうでなければ（別の話の中の <<<<<<< など）、記録を止めない", async () => {
    conflictByHand();
    two.here.write(EPISODE, episode("両方を合わせた二行目"));
    two.here.write(OTHER_EPISODE, "<<<<<<< 本文に書いた矢印\n");
    expect(await commitAll(two.here.root, "記録", runGit)).toEqual({ ok: true });
  });

  test("食い違いが、命令の長さの上限を超えるほど多くても、調べて断る", async () => {
    const files = Array.from({ length: 220 }, (_, index) => `本文/とても長い題名の話${"あ".repeat(60)}${index}.txt`);
    two.sendFromThere(Object.fromEntries(files.map((file) => [file, "もう1台\n"])));
    for (const file of files) two.here.write(file, "手元\n");
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "手元");
    expect(() => two.here.git("merge", "origin/main")).toThrow();
    const leftover = await readLeftoverConflicts(two.here.work, runGit);
    expect(leftover).toHaveLength(files.length);
    expect((await commitAll(two.here.root, "記録", runGit)).ok).toBe(false);
  });
});

/**
 * 編集者へ渡すフォルダー（`prepareEditingFolder`）。送りかけの変更が残ったまま GitHub が先へ進むと、
 * 止めるだけでは以後ずっと渡せない。中身は作者の側から作り直せるので、台帳の行だけ混ぜて合わせ直す
 */
describe("編集者へ渡すフォルダーが食い違ったとき（本物の git）", { timeout: 60_000 }, () => {
  const template = twoMachinesTemplate("作品が置き場");
  const PROPOSALS = ".aiwriter/proposals/proposals.jsonl";
  let two: TwoMachines;
  beforeEach(() => {
    screen.reset();
    two = template.copy();
  }, 60_000);
  const lines = (file: string): string[] => two.here.read(file).trim().split("\n").sort();

  test("残っていた変更と重なっても止まらず、台帳は両方の行が残る", async () => {
    two.sendFromThere({ [PROPOSALS]: '{"id":"編集者"}\n', [EPISODE]: episode(THERE) });
    two.here.write(PROPOSALS, '{"id":"作者"}\n');
    two.here.write(EPISODE, episode(HERE));
    expect(await prepareEditingFolder(two.here.root, runGit)).toBeUndefined();
    expect(lines(PROPOSALS)).toEqual(['{"id":"作者"}', '{"id":"編集者"}']);
    expect(two.here.read(EPISODE)).toBe(episode(THERE));
    expect(two.here.git("ls-files", "-u").trim()).toBe("");
  });

  test("前に食い違ったまま止まっていたフォルダーも、次からは渡せる。台帳は両方の行が残り、印は残らない", async () => {
    two.sendFromThere({ [LEDGER]: '{"at":"0"}\n{"at":"there"}\n' });
    two.here.write(LEDGER, '{"at":"0"}\n{"at":"here"}\n');
    two.here.git("stash", "-q");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    expect(() => two.here.git("stash", "pop")).toThrow();
    expect(await prepareEditingFolder(two.here.root, runGit)).toBeUndefined();
    expect(lines(LEDGER)).toEqual(['{"at":"0"}', '{"at":"here"}', '{"at":"there"}']);
    expect(two.here.git("ls-files", "-u").trim()).toBe("");
  });
});

/**
 * ほかのアプリがファイルを掴んでいるとき（Windows だけ）。以前は、書きかけを退避したあとの取り込みが
 * 途中で断られると、書きかけが退避にだけ残り、押し直すと「済ませました」と出て、書いた文が手元にも
 * GitHub にも無くなった
 */
describe.runIf(process.platform === "win32").each(PLACE_SHAPES)(
  "ほかのアプリがファイルを掴んでいるときの［保存・同期］（%s・本物の git）",
  { timeout: 120_000 },
  (shape) => {
    const template = twoMachinesTemplate(shape);
    let two: TwoMachines;
    beforeEach(() => {
      screen.reset();
      screen.answers.push("同期する", "次へ");
      useConflictProvider(new ConflictContentProvider());
      two = template.copy();
    }, 60_000);

    /** ほかの人の書き換え・削除を許さずに開いたままにする。返す関数で放す */
    const hold = async (file: string): Promise<() => Promise<void>> => {
      const path = nodePath.join(two.here.work, file);
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$f=[IO.File]::Open($env:HOLD_PATH,'Open','Read','Read'); [Console]::Out.WriteLine('held'); [void][Console]::In.ReadLine(); $f.Close()",
        ],
        { env: { ...process.env, HOLD_PATH: path }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true }
      );
      await new Promise<void>((resolve, reject) => {
        child.stdout.on("data", (chunk: Buffer) => chunk.toString().includes("held") && resolve());
        child.on("exit", () => reject(new Error("ファイルを掴めませんでした")));
      });
      return () =>
        new Promise((resolve) => {
          child.removeAllListeners("exit");
          child.on("exit", () => resolve());
          child.stdin.end("\n");
        });
    };
    const sync = (): Promise<void> =>
      syncAllWorks({
        registry: { list: () => two.works } as unknown as WorkRegistry,
        monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
        run: runGit,
      });

    test.each([
      ["もう1台が直した話を掴んでいる", EPISODE],
      ["手元で直した話を掴んでいる", OTHER_EPISODE],
    ])("%s：手元で直した文は1字も変わらず、退避にも残らない。放して押し直せば、両方の文が GitHub に届く", async (_, held) => {
      two.sendFromThere({ [EPISODE]: episode(THERE) });
      two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
      const release = await hold(held);
      try {
        await sync();
        expect(two.here.read(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
        expect(two.here.git("stash", "list").trim()).toBe("");
        expect(two.here.git("ls-files", "-u").trim()).toBe("");
      } finally {
        await release();
      }
      await sync();
      expect(two.here.read(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
      expect(two.here.read(EPISODE)).toBe(episode(THERE));
      expect(two.remoteText(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
      expect(two.remoteText(EPISODE)).toBe(episode(THERE));
    });

    test("もう1台の直しの一部だけが入って止まっても、文は失われず、そのことを言う。放して押し直せば届く", async () => {
      two.sendFromThere({ [EPISODE]: episode(THERE), "本文/第3話.txt": "もう1台が書いた新しい話。\n" });
      two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
      const release = await hold(EPISODE);
      try {
        await sync();
        expect(two.here.read(OTHER_EPISODE)).toBe("手元で直した別の話。\n");
        expect(screen.text()).toContain("最後まで通りませんでした");
        // git の英語の文は画面に出さない
        expect(screen.text()).not.toMatch(/error:|unlink|fatal/);
      } finally {
        await release();
      }
      await sync();
      for (const [file, body] of [
        [EPISODE, episode(THERE)],
        [OTHER_EPISODE, "手元で直した別の話。\n"],
        ["本文/第3話.txt", "もう1台が書いた新しい話。\n"],
      ]) {
        expect(two.here.read(file)).toBe(body);
        expect(two.remoteText(file)).toBe(body);
      }
    });
  }
);
