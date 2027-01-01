import * as fs from "node:fs";
import * as nodePath from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import { runGit, type GitCommandRunner } from "../../../src/core/git";
import { commitAll } from "../../../src/core/gitSetup";
import { commitAllAsking } from "../../../src/features/massDeletionAsk";
import { logFailure } from "../../../src/core/logger";
import { EPISODE, OTHER_EPISODE, PLACE_SHAPES, twoMachinesTemplate, useRealFilesAndScreen, type TwoMachines } from "../support/twoMachines";

vi.mock("../../../src/core/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/core/logger")>()),
  logFailure: vi.fn(),
}));

/**
 * 記録を止めたときに、`add` の前の索引へ戻す（2026-12-26）。**本物の git** で見る。
 *
 * 前は止めるたびに `git reset` で全部を下ろしていて、作者が `git rm --cached` で外した印まで消えた。
 * ［自分で消した］と答えても、追跡から外れないままだった。
 */
const screen = useRealFilesAndScreen();

describe.each(PLACE_SHAPES)("%s", (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  beforeEach(() => {
    setFileReaderForTests(undefined);
    screen.reset();
    two = template.copy();
  });

  const folder = (): string => two.here.work;
  /** 索引の中身（道・印・中身の番号） */
  const index = (): string => two.here.git("ls-files", "-s", "-t", "-z");
  const head = (): string => two.here.git("rev-parse", "HEAD").trim();
  const recorded = (): string[] => two.here.git("ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0");
  /** 話を手元に残したまま、作者が GitHub の記録から外した形 */
  function untrackEpisodes(): void {
    two.here.git("rm", "-r", "-q", "--cached", "--", two.inRepo("本文"));
    two.here.write(".gitignore", `${shape === "書庫" ? "" : two.here.read(".gitignore")}本文/\n`);
  }

  test("［自分で消した］と答えれば、手元のファイルを残したまま追跡から外れる", async () => {
    untrackEpisodes();
    screen.answers = ["自分で消した（同期する）"];
    const result = await commitAllAsking(folder(), "記録", runGit, "send");
    expect(screen.shown).toHaveLength(1);
    expect(result).toMatchObject({ ok: true });
    expect(recorded()).not.toContain(two.inRepo(EPISODE));
    expect(two.here.exists(EPISODE)).toBe(true);
    // もう一度記録しても、戻らない・訊き直さない
    const before = head();
    expect(await commitAllAsking(folder(), "記録", runGit, "send")).toMatchObject({ nothingToCommit: true });
    expect(head()).toBe(before);
  });

  test("止めたら、作者が付けた印・外した印・途中まで載せた中身が、頼む前のまま残る", async () => {
    // 書いている途中の版だけを載せてある・新しい話はまだ載せていない・外した話がある
    two.here.write("設定/メモ.md", "載せた時の中身\n");
    two.here.git("add", "--", two.inRepo("設定/メモ.md"));
    two.here.write("設定/メモ.md", "そのあとの書き足し\n");
    two.here.write("第3話の下書き.txt", "まだ載せていない\n");
    untrackEpisodes();
    const before = index();
    const at = head();

    const result = await commitAll(folder(), "記録", runGit);
    expect(result.massDeletion).toBeDefined();
    expect(index()).toBe(before);
    expect(head()).toBe(at);
    expect(two.here.read("設定/メモ.md")).toBe("そのあとの書き足し\n");
    expect(two.here.exists(EPISODE)).toBe(true);
  });

  test("競合の印が増えて止めたときも、頼む前の印が残る", async () => {
    two.here.git("rm", "-q", "--cached", "--", two.inRepo(OTHER_EPISODE));
    two.here.write(".gitignore", `${shape === "書庫" ? "" : two.here.read(".gitignore")}第2話.txt\n`);
    two.here.write(EPISODE, "<<<<<<< HEAD\nあ\n=======\nい\n>>>>>>> other\n");
    const before = index();
    const result = await commitAll(folder(), "記録", runGit, { acceptDeleted: [two.inRepo(OTHER_EPISODE)] });
    expect(result.undecided).toBeDefined();
    expect(index()).toBe(before);
  });

  test("話が本当に消えていて止めたときは、「消した」を索引に残さない", async () => {
    two.here.remove(EPISODE);
    two.here.remove(OTHER_EPISODE);
    const result = await commitAll(folder(), "記録", runGit);
    expect(result.massDeletion).toBeDefined();
    expect(two.here.git("diff", "--cached", "--name-only")).toBe("");
  });

  test("止める間に別の窓が記録していたら、前の索引へは戻さない（先の記録を取り消す印を作らない）", async () => {
    two.here.write("設定/メモ.md", "別の窓が記録する\n");
    two.here.remove(EPISODE);
    two.here.remove(OTHER_EPISODE);
    let done = false;
    const run: GitCommandRunner = async (args, cwd, timeout) => {
      const result = await runGit(args, cwd, timeout);
      if (args[0] === "add" && !done) {
        done = true;
        two.here.git("commit", "-q", "-m", "別の窓の記録", "--", two.inRepo("設定/メモ.md"));
      }
      return result;
    };
    const result = await commitAll(folder(), "記録", run);
    expect(result.massDeletion).toBeDefined();
    expect(two.here.git("diff", "--cached", "--name-only")).toBe("");
    expect(recorded()).toContain(two.inRepo("設定/メモ.md"));
    expect(recorded()).toContain(two.inRepo(EPISODE));
  });

  test("別の git が動いていて索引を戻せなくても、原稿と記録はそのままで、次の記録は通る", async () => {
    two.here.write(EPISODE, "書き足した本文\n");
    untrackEpisodes();
    const lock = nodePath.join(two.here.root, ".git", "index.lock");
    const at = head();
    const run: GitCommandRunner = async (args, cwd, timeout) => {
      const result = await runGit(args, cwd, timeout);
      if (args[0] === "add") fs.writeFileSync(lock, "");
      return result;
    };
    const stopped = await commitAll(folder(), "記録", run);
    fs.rmSync(lock);
    expect(stopped.ok).toBe(false);
    expect(stopped.massDeletion).toBeDefined();
    expect(stopped.detail).toContain("記録の準備を元に戻せませんでした");
    expect(stopped.detail).toContain("もう一度");
    expect(logFailure).toHaveBeenCalledWith(expect.stringContaining("索引を元に戻せなかった"), expect.anything());
    expect(head()).toBe(at);
    expect(two.here.read(EPISODE)).toBe("書き足した本文\n");
    // 次も同じ所で止まり、答えれば通る
    const again = await commitAll(folder(), "記録", runGit);
    expect(again.massDeletion?.stories).toHaveLength(2);
    expect(await commitAll(folder(), "記録", runGit, { acceptDeleted: again.massDeletion!.stories })).toMatchObject({ ok: true });
    expect(two.here.read(EPISODE)).toBe("書き足した本文\n");
  });

  test("確かめの窓で「消していない」と答えた道でも、索引を戻せなかったことを言う", async () => {
    two.here.remove(EPISODE);
    two.here.remove(OTHER_EPISODE);
    const refusing: GitCommandRunner = async (args, cwd, timeout) =>
      args[0] === "read-tree" || args[0] === "reset" ? { code: 128, stdout: "", stderr: "fatal: 索引を書けない" } : runGit(args, cwd, timeout);
    const result = await commitAllAsking(folder(), "記録", refusing, "send");
    expect(screen.shown).toHaveLength(1);
    expect(result.detail).toContain("同期を中止しました");
    expect(result.detail).toContain("記録の準備を元に戻せませんでした");
  });

  test("戻せなかったあとに話を戻してから押すと、「消した」は記録されない", async () => {
    const body = two.here.read(EPISODE);
    two.here.remove(EPISODE);
    two.here.remove(OTHER_EPISODE);
    const refusing: GitCommandRunner = async (args, cwd, timeout) =>
      args[0] === "read-tree" || args[0] === "reset" ? { code: 128, stdout: "", stderr: "fatal: 索引を書けない" } : runGit(args, cwd, timeout);
    const stopped = await commitAll(folder(), "記録", refusing);
    expect(stopped.detail).toContain("記録の準備を元に戻せませんでした");
    // 載せた「消した」が残っている形で、次を押す
    expect(two.here.git("diff", "--cached", "--name-only", "--diff-filter=D")).not.toBe("");
    two.here.write(EPISODE, body);
    two.here.write(OTHER_EPISODE, "別の話を書き直した。\n");
    expect(await commitAll(folder(), "記録", runGit)).toMatchObject({ ok: true });
    expect(recorded()).toEqual(expect.arrayContaining([two.inRepo(EPISODE), two.inRepo(OTHER_EPISODE)]));
  });

  test("戻せたときは、戻せなかったとは言わない", async () => {
    two.here.remove(EPISODE);
    two.here.remove(OTHER_EPISODE);
    expect((await commitAll(folder(), "記録", runGit)).detail).not.toContain("記録の準備");
  });

  test("消えた話の数を git が答えなかったときも、載せた分を残さない", async () => {
    untrackEpisodes();
    const before = index();
    const mute: GitCommandRunner = async (args, cwd, timeout) =>
      args.includes("--name-status") ? { code: 128, stdout: "", stderr: "fatal: 答えられない" } : runGit(args, cwd, timeout);
    expect((await commitAll(folder(), "記録", mute)).ok).toBe(false);
    expect(index()).toBe(before);
  });

  test("作業の木に出していない物の印（skip-worktree）も消さない", async () => {
    two.here.git("update-index", "--skip-worktree", "--", two.inRepo(".aiwriter/config.json"));
    two.here.remove(EPISODE);
    two.here.remove(OTHER_EPISODE);
    const before = index();
    expect(before).toContain("S 100644");
    await commitAll(folder(), "記録", runGit);
    expect(index()).toBe(before);
  });

  test("合流の途中では、合わせ終えた印を残し、止めたわけの分だけを下ろす（前と同じ）", async () => {
    two.sendFromThere({ "設定/届いた.md": "もう1台のメモ\n" });
    two.here.write("手元.md", "手元のメモ\n");
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "手元の記録");
    two.here.git("merge", "-q", "--no-commit", "--no-ff", "origin/main");
    two.here.remove(EPISODE);
    two.here.remove(OTHER_EPISODE);
    const result = await commitAll(folder(), "記録", runGit);
    expect(result.massDeletion).toBeDefined();
    expect(two.here.git("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean)).toEqual([two.inRepo("設定/届いた.md")]);
  });

  test("合流の途中で、消えた話の数を git が答えなくても、載せた分を残さず、合流の途中のまま。戻せなければそう言う", async () => {
    two.sendFromThere({ "設定/届いた.md": "もう1台のメモ\n" });
    two.here.write("手元.md", "手元のメモ\n");
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "手元の記録");
    two.here.git("merge", "-q", "--no-commit", "--no-ff", "origin/main");
    two.here.remove(EPISODE);
    const before = index();
    const merging = two.here.git("rev-parse", "MERGE_HEAD");
    const answer = (stuck: boolean): GitCommandRunner => async (args, cwd, timeout) =>
      args.includes("--name-status") || (stuck && args[0] === "read-tree")
        ? { code: 128, stdout: "", stderr: "fatal: 答えられない" }
        : runGit(args, cwd, timeout);
    const stopped = await commitAll(folder(), "記録", answer(false));
    expect(stopped.ok).toBe(false);
    expect(stopped.detail).not.toContain("記録の準備");
    expect(index()).toBe(before);
    expect(two.here.git("rev-parse", "MERGE_HEAD")).toBe(merging);

    expect((await commitAll(folder(), "記録", answer(true))).detail).toContain("記録の準備を元に戻せませんでした");
  });
});
