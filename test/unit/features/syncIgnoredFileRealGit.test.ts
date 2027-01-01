import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { pullFastForward, runGit, type GitCommandRunner } from "../../../src/core/git";
import { readIgnoredCollisions } from "../../../src/core/ignoredCollisions";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { reconcileDiverged } from "../../../src/features/shareWithEditor";
import { foldDivergence } from "../../../src/features/resolveDivergence";
import { runStartupHandoff } from "../../../src/features/handoffSync";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { git as runGitIn } from "../support/gitTemplate";
import {
  EPISODE,
  OTHER_EPISODE,
  PLACE_SHAPES,
  episode,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";
import { slowGitTests } from "../support/slowGit";

slowGitTests();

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
    expect(screen.text()).toContain("同期から除外している");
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

    expect(screen.text()).not.toContain("同期から除外している");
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
    expect(two.here.read(MEMO)).toBe(MINE);
    expect(screen.text()).toContain(`${two.inRepo("メモ")}（フォルダー）`);
  });

  test("大小だけ違う名前のフォルダーへファイルが届いても、フォルダーの中身を消さない", async () => {
    fs.appendFileSync(nodePath.join(two.here.root, ".git", "info", "exclude"), "\nmemo/\n");
    two.here.write("memo/x.txt", MINE);
    // 大文字と小文字を分けるディスク（Linux）では別の名前なので、守るものが無い
    if (!two.here.exists("MEMO/x.txt")) return;
    two.sendFromThere({ MEMO: THEIRS });
    two.here.write(OTHER_EPISODE, "このパソコンで直した別の話。\n");
    commitHere("このパソコンの直し");
    await sync();
    expect(two.here.read("memo/x.txt")).toBe(MINE);
    expect(screen.text()).toContain("同期から除外している");
  });

  test("中身が Thumbs.db だけのフォルダーと同じ名前のファイルは、止めずに取り込む", async () => {
    two.sendFromThere({ メモ: THEIRS });
    two.here.write("メモ/Thumbs.db", MINE);
    await sync();
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
    expect(two.here.read("メモ")).toBe(THEIRS);
  });

  test("外してあるファイルと同じ名前のフォルダーが届いても、ファイルを消さない", async () => {
    fs.appendFileSync(nodePath.join(two.here.root, ".git", "info", "exclude"), "\n覚え書き\n");
    for (const diverged of [false, true]) {
      if (diverged) {
        two.here.write(OTHER_EPISODE, "このパソコンで直した別の話。\n");
        commitHere("このパソコンの直し");
      } else {
        two.sendFromThere({ "覚え書き/一.txt": THEIRS });
        two.here.write("覚え書き", MINE);
      }
      await sync();
      expectStopped("覚え書き");
    }
  });

  test("手元で名前を変えたフォルダーへ git が置き直す形でも、外してあるファイルを上書きしない", async () => {
    // 半分以上の話が動いたフォルダーは、git が「名前が変わった」とみなし、もう1台が足した話も新しい側へ置く
    fs.appendFileSync(nodePath.join(two.here.root, ".git", "info", "exclude"), "\n秘密.txt\n");
    two.here.git("mv", two.inRepo("本文"), two.inRepo("原稿"));
    two.here.git("commit", "-qm", "フォルダーの名前を変えた");
    two.here.write("原稿/秘密.txt", MINE);
    two.sendFromThere({ "本文/秘密.txt": THEIRS });
    const before = head();
    await sync();
    expectStopped("原稿/秘密.txt");
    expect(head()).toBe(before);
  });

  test("確かめたあとに新しい分が取り寄せられても、確かめていない分は入らない", async () => {
    two.sendFromThere({ [EPISODE]: episode("もう1台の直し") });
    two.here.write(MEMO, MINE);
    two.here.write(OTHER_EPISODE, "このパソコンで直した別の話。\n");
    commitHere("このパソコンの直し");
    let late = false;
    await foldDivergence(
      {
        registry: { list: () => two.works } as unknown as WorkRegistry,
        run: async (args, cwd, timeout, options) => {
          if (!late && args.includes("merge")) {
            late = true;
            two.sendFromThere({ [MEMO]: THEIRS });
          }
          return runGit(args, cwd, timeout, options);
        },
      },
      { root: two.here.root, label: "作品", upstream: "origin/main" }
    );
    expect(late).toBe(true);
    expect(two.here.read(MEMO)).toBe(MINE);
    expect(two.here.read(EPISODE)).toBe(episode("もう1台の直し"));
    expect(two.here.git("log", "-1", "--format=%s").trim()).toBe("Merge remote-tracking branch 'origin/main'");
  });

  test("早送りの確かめのあとにできたファイルも、上書きしない", async () => {
    two.sendFromThere({ [MEMO]: THEIRS });
    const result = await pullFastForward(two.here.root, async (args, cwd, timeout, options) => {
      if (args.includes("merge")) two.here.write(MEMO, MINE);
      return runGit(args, cwd, timeout, options);
    });
    expect(result.ok).toBe(false);
    expect(two.here.read(MEMO)).toBe(MINE);
  });

  test("中身が同じで通したファイルは、合わせるのをやめても手元に残る", async () => {
    two.sendFromThere({ [MEMO]: THEIRS, [EPISODE]: episode("もう1台の直し") });
    two.here.write(MEMO, THEIRS);
    two.here.write(EPISODE, episode("このパソコンの直し"));
    screen.picks.push(undefined);
    screen.answers.push("そろえるのをやめる");
    await sync();
    expect(two.here.read(EPISODE)).toBe(episode("このパソコンの直し"));
    expect(two.here.read(MEMO)).toBe(THEIRS);
  });

  test("全角の英字の大小だけが違う名前も、同じファイルとして守る", async () => {
    two.here.write("メモ/メモａ.txt", MINE);
    // 大文字と小文字を分けるディスク（Linux）では別のファイルなので、守るものが無い
    if (!two.here.exists("メモ/メモＡ.txt")) return;
    two.sendFromThere({ "メモ/メモＡ.txt": THEIRS });
    await sync();
    expect(two.here.read("メモ/メモａ.txt")).toBe(MINE);
    expect(screen.text()).toContain("同期から除外している");
  });

  test("もう1台が話の名前の大小だけを変えたときは、止めない", async () => {
    two.sendFromThere({ "本文/Extra.txt": "番外。\n" });
    two.here.git("merge", "-q", "--ff-only", "@{u}");
    two.there.git("pull", "-q", "--ff-only");
    two.there.git("mv", two.inRepo("本文/Extra.txt"), two.inRepo("本文/extra.txt"));
    two.sendFromThere({});
    await sync();
    expect(screen.text()).not.toContain("同期から除外している");
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
  });

  test("外してあるフォルダーの中が別の git の置き場でも、上書きしない", async () => {
    const file = "メモ/別の置き場/覚え書き.txt";
    two.sendFromThere({ [file]: THEIRS });
    two.here.write(file, MINE);
    runGitIn(nodePath.join(two.here.work, "メモ/別の置き場"), "init", "-q");
    await sync();
    expectStopped(file);
  });

  test("OS が作り直すファイル（Thumbs.db）では止めない", async () => {
    two.sendFromThere({ "メモ/Thumbs.db": THEIRS });
    two.here.write("メモ/Thumbs.db", MINE);
    await sync();
    expect(screen.text()).not.toContain("同期から除外している");
    expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "@{u}"));
  });

  test("GitHub の側が CRLF で記録されていても、同じ中身なら止めない", async () => {
    two.here.git("config", "core.autocrlf", "true");
    two.sendFromThere({ [MEMO]: "一\r\n二\r\n" });
    two.here.write(MEMO, "一\r\n二\r\n");
    await sync();
    expect(screen.text()).not.toContain("同期から除外している");
  });

  describe("古い git（merge-tree で結果を作れない）でも", () => {
    let asked = 0;
    const old: GitCommandRunner = async (args, cwd, timeout, options) => {
      if (args[0] !== "merge-tree") return runGit(args, cwd, timeout, options);
      asked++;
      return { code: 129, stdout: "", stderr: "usage: git merge-tree <base-tree> <branch1> <branch2>" };
    };
    const collisions = async () => {
      asked = 0;
      const found = await readIgnoredCollisions(two.here.root, two.here.git("rev-parse", "@{u}").trim(), "merge", old);
      // 新しい git の道で答えていたら、この試験は何も見ていない
      expect(asked).toBe(1);
      return found;
    };

    test("同じ名前のファイルは守る", async () => {
      two.sendFromThere({ [MEMO]: THEIRS });
      two.here.write(MEMO, MINE);
      two.here.write(OTHER_EPISODE, "このパソコンで直した別の話。\n");
      commitHere("このパソコンの直し");
      expect(await collisions()).toEqual({ stop: [two.inRepo(MEMO)], passed: [] });
    });

    test("前は同期していて外したファイルは、もう1台が触っていなければ止めず、直していれば止める", async () => {
      two.sendFromThere({ [MEMO]: THEIRS });
      two.here.git("merge", "-q", "--ff-only", "@{u}");
      two.here.git("rm", "-q", "--cached", "--", two.inRepo(MEMO));
      two.here.git("commit", "-qm", "同期から外す");
      two.here.write(MEMO, MINE);

      two.sendFromThere({ [EPISODE]: episode("もう1台の直し") });
      expect(await collisions()).toEqual({ stop: [], passed: [] });
      two.sendFromThere({ [MEMO]: "もう1台が直した覚え書き\n" });
      expect(await collisions()).toEqual({ stop: [two.inRepo(MEMO)], passed: [] });
    });
  });

  test("自動で書かれる記録（.aiwriter の下）では止めない", async () => {
    const log = ".aiwriter/logs/2026-12-25.log";
    fs.appendFileSync(nodePath.join(two.here.root, ".git", "info", "exclude"), "**/.aiwriter/logs/\n");
    two.there.write(log, "もう1台の記録\n");
    two.there.git("add", "-f", "--", two.inRepo(log));
    two.sendFromThere({});
    two.here.write(log, "このパソコンの記録\n");
    await sync();

    expect(screen.text()).not.toContain("同期から除外している");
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

      expect(screen.text()).not.toContain("同期から除外している");
      expect(two.here.read(EPISODE)).toBe(episode("もう1台の直し"));
      expect(two.here.read(MEMO)).toBe(MINE);
    });

    test("編集用フォルダーの合わせ直しは、もう1台が触っていなくても上書きになるので、控えに残してから合わせる", async () => {
      // 編集者の作業フォルダーは作り直せないので止める
      expect(await reconcileDiverged(two.here.root, runGit, { ledgerOnly: true })).toMatchObject({ ok: false });
      expect(two.here.read(MEMO)).toBe(MINE);
      // 作者の側の写しは、控えに残してから合わせる
      const result = await reconcileDiverged(two.here.root, runGit);
      const place = result.ok ? (result.kept?.place ?? "") : "";
      expect(place).not.toBe("");
      expect(fs.readFileSync(nodePath.join(place, two.inRepo(MEMO)), "utf8")).toBe(MINE);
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

  test("編集用フォルダーの合わせ直しでも、控えに残さずに上書きしない", async () => {
    two.sendFromThere({ [MEMO]: THEIRS });
    two.here.write(MEMO, MINE);

    // 編集者の作業フォルダーは作り直せないので止める
    expect(await reconcileDiverged(two.here.root, runGit, { ledgerOnly: true })).toMatchObject({ ok: false });
    expect(two.here.read(MEMO)).toBe(MINE);
    // 作者の側の写しは、控えに残してから合わせる
    const result = await reconcileDiverged(two.here.root, runGit);
    const place = result.ok ? (result.kept?.place ?? "") : "";
    expect(place).not.toBe("");
    expect(fs.readFileSync(nodePath.join(place, two.inRepo(MEMO)), "utf8")).toBe(MINE);
  });
});
