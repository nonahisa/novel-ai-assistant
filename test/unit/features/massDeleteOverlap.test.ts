import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { readSyncStatus, runGit, type GitCommandRunner } from "../../../src/core/git";
import { commitAll } from "../../../src/core/gitSetup";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { AutoResender } from "../../../src/features/autoResend";
import { PushRejectionMemory } from "../../../src/features/pushRejectionMemory";
import { publishLedger } from "../../../src/features/finishReview";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import {
  CHARACTER,
  EPISODE,
  OTHER_EPISODE,
  PLACE_SHAPES,
  character,
  episode,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";
import { denyListing } from "../support/unreadableFolder";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * まとめて消えた形・読めない形の守り（設計書5.5.22）が、**もう1台の分と重なって先に記録する道・合流の道**
 * （5.5.18 ①）でも働くか。本物の git・2台の台で、作品＝置き場と書庫の両方を見る。
 */

const screen = useRealFilesAndScreen();
const NEWER = character({ summary: "もう1台の紹介", updatedAt: "2026-12-03T00:00:00.000Z" });
const MINE = character({ summary: "手元の紹介", updatedAt: "2026-12-02T00:00:00.000Z" });
const ASKED = "ご自身で削除しましたか？";

describe.each(PLACE_SHAPES)("まとめて消えた形と、もう1台の分（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  let restoreAccess: (() => void) | undefined;

  beforeEach(() => {
    screen.reset();
    setFileReaderForTests(undefined);
    screen.answers.push("同期する");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 60_000);
  afterEach(() => {
    restoreAccess?.();
    restoreAccess = undefined;
  });

  const sync = (run: GitCommandRunner = runGit): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run,
    });
  const state = (): string[] => [
    two.here.git("rev-parse", "HEAD"),
    two.here.git("status", "--porcelain", "-z", "--untracked-files=all"),
    two.here.git("branch", "--list"),
  ];
  const dropBody = (): void => fs.rmSync(nodePath.join(two.here.work, "本文"), { recursive: true });

  test("重なったので先に記録する道でも訊く。［消していない］なら、手元も履歴も索引も始める前のまま止まる", async () => {
    two.sendFromThere({ [EPISODE]: episode("もう1台が直した二行目") });
    dropBody();
    two.here.write(CHARACTER, MINE);
    const before = state();
    screen.answers.push("消していない（同期をやめる）");

    await sync();

    expect(screen.shown.filter((one) => one.includes(ASKED))).toHaveLength(1);
    expect(screen.text()).toContain("原稿が2話、この端末で見つからなくなっているため、同期を中止しました");
    expect(state()).toEqual(before);
    expect(two.remoteText(EPISODE)).toContain("もう1台が直した二行目");
    expect(two.remoteText(OTHER_EPISODE)).toBe("別の話。\n");
  });

  describe("［自分で消した］の答え", () => {
    const asked = (): number => screen.shown.filter((one) => one.includes(ASKED)).length;
    const offline: GitCommandRunner = async (args, cwd, timeoutMs, options) =>
      args[0] === "push" ? { code: 128, stdout: "", stderr: "fatal: unable to access" } : runGit(args, cwd, timeoutMs, options);

    test("送れたら忘れる。戻した話が、ほかの道でまた消えて記録されていたら、送る前にもう一度訊く", async () => {
      screen.answers.push("自分で消した（同期する）");
      const kept = [EPISODE, OTHER_EPISODE].map((one) => two.here.read(one));
      dropBody();
      await sync();
      expect(asked()).toBe(1);
      expect(() => two.remoteText(EPISODE)).toThrow();

      [EPISODE, OTHER_EPISODE].forEach((one, index) => two.here.write(one, kept[index]));
      await sync();
      expect(two.remoteText(OTHER_EPISODE)).toBe("別の話。\n");

      dropBody();
      two.here.git("add", "-A");
      two.here.git("commit", "-qm", "ほかの道の記録");
      screen.reset();
      screen.answers.push("同期する", "消していない（同期をやめる）");
      await sync();
      expect(asked()).toBe(1);
      expect(two.remoteText(OTHER_EPISODE)).toBe("別の話。\n");
    });

    test("自動の送り直しで送れたときも忘れる", async () => {
      screen.answers.push("自分で消した（同期する）");
      const kept = [EPISODE, OTHER_EPISODE].map((one) => two.here.read(one));
      dropBody();
      await sync(offline);
      const status = await readSyncStatus(two.here.root, runGit);
      const resender = new AutoResender({
        registry: { list: () => two.works },
        monitor: { statusFor: () => status, refresh: async () => status, isOperating: () => false } as unknown as GitSyncMonitorLike,
        run: runGit,
        isSyncBusy: () => false,
        settings: () => ({ enabled: true, intervalMinutes: 5 }),
        rejections: new PushRejectionMemory(),
      });
      expect((await resender.attempt("interval"))?.sent).toHaveLength(1);
      expect(() => two.remoteText(OTHER_EPISODE)).toThrow();

      [EPISODE, OTHER_EPISODE].forEach((one, index) => two.here.write(one, kept[index]));
      two.here.git("add", "-A");
      two.here.git("commit", "-qm", "戻した");
      two.here.git("push", "-q");
      dropBody();
      two.here.git("add", "-A");
      two.here.git("commit", "-qm", "ほかの道の記録");
      screen.reset();
      screen.answers.push("同期する", "消していない（同期をやめる）");
      await sync();
      expect(asked()).toBe(1);
      expect(two.remoteText(OTHER_EPISODE)).toBe("別の話。\n");
    });

    test("校閲の記録と一緒に、訊かない口で送れたときも忘れる", async (context) => {
      if (shape === "書庫") return context.skip(); // 校閲の記録は、作品が置き場の形だけで送る
      screen.answers.push("自分で消した（同期する）");
      const kept = [EPISODE, OTHER_EPISODE].map((one) => two.here.read(one));
      dropBody();
      await sync(offline);
      fs.mkdirSync(nodePath.join(two.here.work, ".aiwriter", "locks"), { recursive: true });
      two.here.write(".aiwriter/locks/locks.jsonl", "{}\n");
      expect(await publishLedger(two.work, "校閲の範囲を知らせる", runGit)).toBeUndefined();
      expect(() => two.remoteText(OTHER_EPISODE)).toThrow();

      [EPISODE, OTHER_EPISODE].forEach((one, index) => two.here.write(one, kept[index]));
      two.here.git("add", "-A");
      two.here.git("commit", "-qm", "戻した");
      two.here.git("push", "-q");
      dropBody();
      two.here.git("add", "-A");
      two.here.git("commit", "-qm", "ほかの道の記録");
      screen.reset();
      screen.answers.push("同期する", "消していない（同期をやめる）");
      await sync();
      expect(asked()).toBe(1);
      expect(two.remoteText(OTHER_EPISODE)).toBe("別の話。\n");
    });

    test("送れなかった回では忘れない。もう一度押したら、訊き直さずに送る", async () => {
      screen.answers.push("自分で消した（同期する）");
      dropBody();
      await sync(offline);
      expect(two.remoteText(OTHER_EPISODE)).toBe("別の話。\n");
      await sync(offline);
      await sync();
      expect(asked()).toBe(1);
      expect(() => two.remoteText(OTHER_EPISODE)).toThrow();
    });
  });

  test("もう1台がまとめて消した分を受け取って合わせても、この PC で消したと訊かない", async () => {
    two.sendFromThere({ [EPISODE]: undefined, [OTHER_EPISODE]: undefined, [CHARACTER]: NEWER });
    two.here.write(CHARACTER, MINE);

    await sync();

    expect(screen.text()).not.toContain(ASKED);
    expect(two.here.exists(EPISODE)).toBe(false);
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
  });

  test("合流の途中（まだ記録していない）を記録するときも、もう1台が消した分は数えない", async () => {
    two.sendFromThere({ [EPISODE]: undefined, [OTHER_EPISODE]: undefined });
    two.here.write(CHARACTER, MINE);
    two.here.git("commit", "-qam", "手元の直し");
    two.here.git("merge", "--no-commit", "--no-ff", "-q", "@{u}");
    expect(await commitAll(two.here.work, "合流", runGit)).toEqual({ ok: true });
  });

  test("合流の途中でも、この PC で消えた分は止める。合流の途中であることは変えない", async () => {
    two.sendFromThere({ [CHARACTER]: NEWER });
    two.here.write("メモ.md", "手元\n");
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "手元の直し");
    two.here.git("merge", "--no-commit", "--no-ff", "-q", "@{u}");
    dropBody();
    expect((await commitAll(two.here.work, "合流", runGit)).massDeletion?.stories).toHaveLength(2);
    expect(two.here.git("rev-parse", "-q", "--verify", "MERGE_HEAD").trim()).not.toBe("");
  });

  test("「本文」の一覧を読めないだけなら、もう1台の分と重なっていても、消したと記録せずに止まり、わけを言う", async (context) => {
    two.sendFromThere({ [EPISODE]: episode("もう1台が直した二行目") });
    two.here.git("config", "core.fscache", "true");
    two.here.write(CHARACTER, MINE);
    const before = two.here.git("rev-parse", "HEAD");
    const denied = denyListing(nodePath.join(two.here.work, "本文"));
    restoreAccess = denied.restore;
    if (!denied.denied) return context.skip();

    await sync();

    expect(screen.text()).toContain("読み込めないファイルかフォルダーがある");
    // Mac では、一覧を拒んでも git が中のファイルを書けるので、もう1台の直しを受け取る所までは進む。
    // 見るのは、消した記録が無いこと・こちらの記録が増えていないこと・手元の直しが残っていること
    expect(two.here.git("diff", "--name-only", "--diff-filter=D", before.trim(), "HEAD")).toBe("");
    expect(two.here.git("rev-list", "--count", "@{u}..HEAD").trim()).toBe("0");
    expect(two.remoteText(OTHER_EPISODE)).toBe("別の話。\n");
    denied.restore();
    restoreAccess = undefined;
    expect(two.here.read(CHARACTER)).toBe(MINE);
    expect(two.here.read(OTHER_EPISODE)).toBe("別の話。\n");
    expect(two.here.read(EPISODE)).toBe(two.here.git("show", `HEAD:${two.inRepo(EPISODE)}`));
  });
});
