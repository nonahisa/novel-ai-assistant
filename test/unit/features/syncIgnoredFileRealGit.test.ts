import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { pullFastForward, runGit } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { reconcileDiverged } from "../../../src/features/shareWithEditor";
import { runStartupHandoff } from "../../../src/features/handoffSync";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import {
  EPISODE,
  OTHER_EPISODE,
  PLACE_SHAPES,
  episode,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";

// ログは書かない（作品の `.aiwriter/logs/` に書くと、git の状態が試験の見たい形からずれる）
vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * このパソコンで同期から外してあるファイルと同じ名前のものが、もう1台から届いたとき（設計書5.5.18 ①）。
 *
 * git は、外してあるファイルを「消えてよいもの」とみなし、早送りでも合流でも何も言わずに上書きする
 * （2.51 の本物の git で確かめた。2026-12-25）。外してあるので履歴にも無く、戻せない。
 */

const screen = useRealFilesAndScreen();
const MEMO = "メモ/覚え書き.txt";
const MINE = "このパソコンだけの覚え書き\n";
const THEIRS = "もう1台の覚え書き\n";

describe.each(PLACE_SHAPES)("同期から外してあるファイルと同じ名前のものが届いたとき（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
    // このパソコンでだけ外す。もう1台では外していないので送られてくる
    fs.appendFileSync(nodePath.join(two.here.root, ".git", "info", "exclude"), "\nメモ/\n");
  }, 60_000);

  const sync = (): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });
  const head = (): string => two.here.git("rev-parse", "HEAD").trim();
  const commitHere = (message: string): void => {
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", message);
  };
  const expectStopped = (file = MEMO): void => {
    expect(two.here.read(file)).toBe(MINE);
    expect(screen.text()).toContain("同期から外してある");
    expect(screen.text()).toContain(file);
    expect(two.here.git("branch", "--list", "backup/*").trim(), "使わない控えのブランチが残っています").toBe("");
  };

  test("取り込むだけのとき、上書きせずに名前を挙げて止める", async () => {
    two.sendFromThere({ [MEMO]: THEIRS, [EPISODE]: episode("もう1台の直し") });
    two.here.write(MEMO, MINE);
    const before = head();
    await sync();

    expectStopped();
    expect(head()).toBe(before);
    expect(two.here.read(EPISODE)).toBe(episode("二行目"));
  });

  test("書きかけがあるとき、記録も始めずに止める（書きかけはそのまま）", async () => {
    two.sendFromThere({ [MEMO]: THEIRS });
    two.here.write(MEMO, MINE);
    two.here.write(OTHER_EPISODE, "書きかけの別の話。\n");
    const before = head();
    await sync();

    expectStopped();
    expect(head()).toBe(before);
    expect(two.here.read(OTHER_EPISODE)).toBe("書きかけの別の話。\n");
  });

  test("2台で分かれているとき、合わせずに止める", async () => {
    two.sendFromThere({ [MEMO]: THEIRS });
    two.here.write(MEMO, MINE);
    two.here.write(OTHER_EPISODE, "このパソコンで直した別の話。\n");
    commitHere("このパソコンの直し");
    const before = head();
    await sync();

    expectStopped();
    expect(head()).toBe(before);
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
  });

  test("ファイルを片づければ、もう一度押して取り込める", async () => {
    two.sendFromThere({ [MEMO]: THEIRS });
    two.here.write(MEMO, MINE);
    await sync();
    expectStopped();

    fs.renameSync(nodePath.join(two.here.work, MEMO), nodePath.join(two.here.work, "メモ/私の覚え書き.txt"));
    await sync();
    expect(two.here.read(MEMO)).toBe(THEIRS);
    expect(two.here.read("メモ/私の覚え書き.txt")).toBe(MINE);
  });

  test("中身が同じなら止めない（改行の違いだけのときも）", async () => {
    two.here.git("config", "core.autocrlf", "true");
    two.sendFromThere({ [MEMO]: THEIRS });
    two.here.write(MEMO, THEIRS.replace("\n", "\r\n"));
    await sync();

    expect(screen.text()).not.toContain("同期から外してある");
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
  });

  test("名前に [ ] があっても見落とさない", async () => {
    const file = "メモ/第1話[改].txt";
    two.sendFromThere({ [file]: THEIRS });
    two.here.write(file, MINE);
    await sync();
    expectStopped(file);
  });

  test("外してあるフォルダーと同じ名前のファイルが届いても、フォルダーの中身を消さない", async () => {
    two.sendFromThere({ メモ: THEIRS });
    two.here.write(MEMO, MINE);
    await sync();
    expectStopped();
  });

  test("自動で書かれる記録（.aiwriter の下）では止めない", async () => {
    const log = ".aiwriter/logs/2026-12-25.log";
    fs.appendFileSync(nodePath.join(two.here.root, ".git", "info", "exclude"), "**/.aiwriter/logs/\n");
    two.there.write(log, "もう1台の記録\n");
    two.there.git("add", "-f", "--", two.inRepo(log));
    two.sendFromThere({});
    two.here.write(log, "このパソコンの記録\n");
    await sync();

    expect(screen.text()).not.toContain("同期から外してある");
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
  });

  describe("前は同期していて、このパソコンでだけ外したファイル", () => {
    beforeEach(() => {
      two.sendFromThere({ [MEMO]: THEIRS });
      two.here.git("merge", "-q", "--ff-only", "@{u}");
      two.here.git("rm", "-q", "--cached", "--", two.inRepo(MEMO));
      two.here.git("commit", "-qm", "同期から外す");
      two.here.write(MEMO, MINE);
    });

    test("もう1台が触っていなければ、毎回止まらずに合わせられる", async () => {
      two.sendFromThere({ [EPISODE]: episode("もう1台の直し") });
      await sync();

      expect(screen.text()).not.toContain("同期から外してある");
      expect(two.here.read(EPISODE)).toBe(episode("もう1台の直し"));
      expect(two.here.read(MEMO)).toBe(MINE);
    });

    test("もう1台が直していれば、上書きせずに止める", async () => {
      two.sendFromThere({ [MEMO]: "もう1台が直した覚え書き\n" });
      await sync();
      expectStopped();
    });
  });

  test("1作品の取り込みでも、名前を返して止める", async () => {
    two.sendFromThere({ [MEMO]: THEIRS });
    two.here.write(MEMO, MINE);

    expect(await pullFastForward(two.here.work, runGit)).toEqual({
      ok: false,
      failure: { kind: "ignored_files", files: [two.inRepo(MEMO)] },
    });
    expect(two.here.read(MEMO)).toBe(MINE);
  });

  test.each([false, true])("開いたときの点検でも、上書きせずに名前を知らせる（分かれている：%s）", async (diverged) => {
    two.sendFromThere({ [MEMO]: THEIRS });
    two.here.write(MEMO, MINE);
    if (diverged) {
      two.here.write(OTHER_EPISODE, "このパソコンで直した別の話。\n");
      commitHere("このパソコンの直し");
    }
    const before = head();
    const store = new Map<string, unknown>();
    await runStartupHandoff({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined, statusFor: () => undefined } as unknown as GitSyncMonitorLike,
      storage: {
        get: <T>(key: string) => store.get(key) as T | undefined,
        update: async (key: string, value: unknown) => void store.set(key, value),
      },
      run: runGit,
    });

    expectStopped();
    expect(head()).toBe(before);
  });

  test("編集用フォルダーの合わせ直しでも、上書きしない", async () => {
    two.sendFromThere({ [MEMO]: THEIRS });
    two.here.write(MEMO, MINE);

    const result = await reconcileDiverged(two.here.root, runGit);
    expect(result.ok ? "" : result.detail).toContain(MEMO);
    expect(two.here.read(MEMO)).toBe(MINE);
  });
});
