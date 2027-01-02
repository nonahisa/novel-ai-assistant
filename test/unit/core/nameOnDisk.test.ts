import { afterAll, describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import * as os from "node:os";
import { commitAll, countTrackableFiles } from "../../../src/core/gitSetup";
import { readSyncStatus, runGit } from "../../../src/core/git";
import { nameOnDisk } from "../../../src/core/ignoredCollisions";
import { configureTestRepo, git } from "../support/gitTemplate";

/** ディスクの本当の名前を確かめられないときは、答えない（設計書5.5.18 ①） */
const home = fs.realpathSync.native(fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-name-")));
afterAll(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

test("無い道と、つないだ先で名前が変わる道には undefined を返す", async () => {
  fs.mkdirSync(nodePath.join(home, "本当"));
  fs.writeFileSync(nodePath.join(home, "本当", "話.txt"), "話\n");
  fs.symlinkSync(nodePath.join(home, "本当"), nodePath.join(home, "つなぎ"), "junction");
  expect(await nameOnDisk(home, "本当/話.txt")).toBe("本当/話.txt");
  expect(await nameOnDisk(home, "無い.txt")).toBeUndefined();
  expect(await nameOnDisk(home, "つなぎ/話.txt")).toBeUndefined();
});

test("本当の名前を確かめられない組は、記録から外さない", { timeout: 60_000 }, async (context) => {
  const root = nodePath.join(home, "置き場");
  const real = nodePath.join(home, "外の本文");
  fs.mkdirSync(root);
  fs.mkdirSync(real);
  git(root, "init", "-q", "-b", "main");
  configureTestRepo(root);
  const [before, after] = ["本文/第3話Ａ.txt", "本文/第3話ａ.txt"];
  fs.mkdirSync(nodePath.join(root, "本文"));
  fs.writeFileSync(nodePath.join(root, before), "三話\n");
  if (!fs.existsSync(nodePath.join(root, after))) return context.skip();
  git(root, "add", "-A");
  git(root, "commit", "-qm", "三話");
  const removed: string[][] = [];
  // 索引へ載せたあとに、本文が別の場所へのつなぎに変わった形（名前を確かめられない）
  await commitAll(root, "記録", async (args, ...rest) => {
    if (args[0] === "update-index") removed.push([...args]);
    if (args[0] === "add") {
      fs.renameSync(nodePath.join(root, before), nodePath.join(root, after));
      const added = await runGit(args, ...rest);
      fs.renameSync(nodePath.join(root, after), nodePath.join(real, "第3話ａ.txt"));
      fs.rmdirSync(nodePath.join(root, "本文"));
      fs.symlinkSync(real, nodePath.join(root, "本文"), "junction");
      return added;
    }
    return runGit(args, ...rest);
  });
  expect(removed).toEqual([]);
});

/**
 * 濁点を2字で書いた名前（NFD）の話を、Mac の git は1字に直して読み、「まだ記録していない話」として足す（受付 T0113）。
 * 記録に同じ話が2つの名前で並ぶと、ほかの機械で片方だけが直り、文が分かれる。
 * Windows では2つの名前が別のファイルになるので、1つのファイルに名前を2つ付けて（ハードリンク）同じ形を作る
 */
describe("濁点の書き方だけが違う名前が足されたら、前から記録にある名前だけを残す", { timeout: 60_000 }, () => {
  const [two, one] = ["本文/第4話が.txt".normalize("NFD"), "本文/第4話が.txt".normalize("NFC")];
  const place = (label: string, recorded: string[]): string => {
    const root = nodePath.join(home, label);
    fs.mkdirSync(nodePath.join(root, "本文"), { recursive: true });
    git(root, "init", "-q", "-b", "main");
    configureTestRepo(root);
    fs.writeFileSync(nodePath.join(root, recorded[0]), "四話\n");
    // 名前は標準入力で渡す（引数で渡すと、Mac の git が濁点の書き方をそろえてしまう）
    const feed = (input: string, ...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8", input });
    const id = feed("四話\n", "hash-object", "-w", "--stdin").trim();
    feed(recorded.map((name) => `100644 ${id}\t${name}\0`).join(""), "update-index", "-z", "--index-info");
    git(root, "commit", "-qm", "四話");
    return root;
  };
  /** 2つの名前が同じ1つのファイルを指すようにする（Mac では初めからそうなっている） */
  const share = (root: string, from: string, to: string): void => {
    if (!fs.existsSync(nodePath.join(root, to))) fs.linkSync(nodePath.join(root, from), nodePath.join(root, to));
  };
  const names = (root: string): string[] => git(root, "ls-files", "-z").split("\0").filter(Boolean).sort();

  test.each([["2字の名前", two, one], ["1字の名前", one, two]])("%sが記録にある", async (label, mine, added) => {
    const root = place(label, [mine]);
    share(root, mine, added);
    expect(await commitAll(root, "記録", runGit)).toMatchObject({ ok: true, nothingToCommit: true });
    expect(names(root)).toEqual([mine]);
    // 話を直しても、前からの名前に新しい文が入る
    fs.writeFileSync(nodePath.join(root, mine), "直した四話\n");
    expect(await commitAll(root, "記録", runGit)).toEqual({ ok: true });
    expect(names(root)).toEqual([mine]);
    expect(git(root, "-c", "core.precomposeunicode=false", "show", `HEAD:${mine}`)).toBe("直した四話\n");
  });

  test("記録していない話に数えない（どの読み方でも）。新しい話と、直した話は数える", async () => {
    const root = place("未記録", [two]);
    share(root, two, one);
    const forms = [["--porcelain"], ["--porcelain", "-z"], ["--porcelain", "-z", "--untracked-files=all"], ["--porcelain", "--", "."]];
    const read = async (args: string[], run = runGit): Promise<string> => (await run(["status", ...args], root, 10_000)).stdout;
    for (const form of forms) expect(await read(form)).toBe("");
    expect(await countTrackableFiles(root, runGit)).toBe(0);
    expect(await readSyncStatus(root, runGit)).toMatchObject({ kind: "no_remote", dirty: 0 });

    fs.writeFileSync(nodePath.join(root, "本文/第5話ぎ.txt"), "五話\n");
    fs.writeFileSync(nodePath.join(root, two), "直した四話\n");
    for (const form of forms) expect((await read(form)).split(/\n|\0/).filter(Boolean)).toHaveLength(2);
    expect(await countTrackableFiles(root, runGit)).toBe(2);
  });

  test("フォルダーの名前が2字でも、記録していない話に数えない。中に新しい話があれば数える", async () => {
    const [wide, narrow] = ["本文/が/話.txt".normalize("NFD"), "本文/が/話.txt".normalize("NFC")];
    const root = nodePath.join(home, "フォルダー");
    fs.mkdirSync(nodePath.dirname(nodePath.join(root, wide)), { recursive: true });
    git(root, "init", "-q", "-b", "main");
    configureTestRepo(root);
    fs.writeFileSync(nodePath.join(root, wide), "話\n");
    const feed = (input: string, ...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8", input });
    feed(`100644 ${feed("話\n", "hash-object", "-w", "--stdin").trim()}\t${wide}\0`, "update-index", "-z", "--index-info");
    git(root, "commit", "-qm", "話");
    fs.mkdirSync(nodePath.dirname(nodePath.join(root, narrow)), { recursive: true });
    share(root, wide, narrow);
    for (const form of [["--porcelain"], ["--porcelain", "-z", "--untracked-files=all"]]) {
      expect((await runGit(["status", ...form], root, 10_000)).stdout).toBe("");
    }
    fs.writeFileSync(nodePath.join(nodePath.dirname(nodePath.join(root, narrow)), "新しい話.txt"), "新しい話\n");
    expect((await runGit(["status", "--porcelain"], root, 10_000)).stdout).toContain("??");
    expect((await runGit(["status", "--porcelain", "-z", "--untracked-files=all"], root, 10_000)).stdout).toBe("?? 本文/が/新しい話.txt\0");
  });

  test("前の記録に両方の名前が在れば、別々の2話かもしれないので触らない", async () => {
    const root = place("両方", [two, one]);
    share(root, two, one);
    fs.writeFileSync(nodePath.join(root, two), "直した四話\n");
    expect(await commitAll(root, "記録", runGit)).toEqual({ ok: true });
    expect(names(root)).toEqual([two, one].sort());
  });

  test("別々の2つのファイルなら、どちらも記録する", async (context) => {
    const root = place("別々", [two]);
    if (fs.existsSync(nodePath.join(root, one))) return context.skip();
    fs.writeFileSync(nodePath.join(root, one), "もう1つの四話\n");
    expect(await commitAll(root, "記録", runGit)).toEqual({ ok: true });
    expect(names(root)).toEqual([two, one].sort());
  });
});
