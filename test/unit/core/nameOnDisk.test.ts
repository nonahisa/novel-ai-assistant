import { afterAll, expect, test } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import * as os from "node:os";
import { commitAll } from "../../../src/core/gitSetup";
import { runGit } from "../../../src/core/git";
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
    if (args[0] === "rm") removed.push([...args]);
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
