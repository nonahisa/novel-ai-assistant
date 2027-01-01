import { afterEach, beforeEach, describe, expect, test } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { runGit } from "../../../src/core/git";
import { commitAll } from "../../../src/core/gitSetup";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import { configureTestRepo, git } from "../support/gitTemplate";
import { denyListing } from "../support/unreadableFolder";
import { removeTempFolder } from "../support/tempFolder";

/**
 * 「読めない」を「消した」と記録しない（設計書5.5.22。2026-12-24）。**本物の git** で見る。
 *
 * 「本文」フォルダーの一覧だけが失敗すると、git for Windows（`core.fscache=true` が既定）は警告を出すだけで
 * 終了コード0のまま、全話を「消した」として記録していた。送ると、もう1台の本文も消える。
 */

let base: string | undefined;
let restoreAccess: (() => void) | undefined;

// 下ごしらえ（`setup.ts`）が作り物に固定する読み口を、本物のディスクへ戻す
beforeEach(() => setFileReaderForTests(undefined));
afterEach(() => {
  restoreAccess?.();
  restoreAccess = undefined;
  if (base) removeTempFolder(base);
  base = undefined;
});

/** 話が `episodes` 話ある作品。1つ目の記録まで済ませて、メモだけ書き換えてある */
function makeWork(episodes = 6): string {
  base = fs.mkdtempSync(nodePath.join(os.tmpdir(), "yomenai_"));
  git(base, "init", "--quiet", "-b", "main");
  configureTestRepo(base);
  fs.mkdirSync(nodePath.join(base, "本文"));
  for (let number = 1; number <= episodes; number++) {
    fs.writeFileSync(episodePath(number), `第${number}話の本文。${"あいうえお".repeat(number)}\n`, "utf8");
  }
  fs.writeFileSync(nodePath.join(base, "memo.md"), "メモ\n", "utf8");
  git(base, "add", "-A");
  git(base, "commit", "--quiet", "-m", "最初の記録");
  fs.writeFileSync(nodePath.join(base, "memo.md"), "書き足したメモ\n", "utf8");
  return base;
}
const episodePath = (number: number): string => nodePath.join(base!, "本文", `第${number}話.txt`);
const head = (): string => git(base!, "rev-parse", "HEAD").trim();
const recorded = (): string[] =>
  git(base!, "ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0").filter((one) => one !== "");
const staged = (): string => git(base!, "diff", "--cached", "--name-only", "--diff-filter=D", "-z");

describe("「本文」フォルダーの一覧だけを読めないとき", () => {
  test("話を消したと記録せずに止め、読めないフォルダーの名前を言う", async (context) => {
    const work = makeWork();
    // 手元の設定に関わらず、不具合の起きる形（git for Windows の既定）にする
    git(work, "config", "core.fscache", "true");
    const before = head();
    const denied = denyListing(nodePath.join(work, "本文"));
    restoreAccess = denied.restore;
    if (!denied.denied) return context.skip();

    const result = await commitAll(work, "記録", runGit);

    expect(result.ok).toBe(false);
    expect(result.detail).toContain("読み込めないファイルかフォルダーがある");
    expect(result.detail).toContain("本文");
    expect(head()).toBe(before);
    // 消したことにした印を索引に残さない（ソース管理の画面や、別の記録が拾う）
    expect(staged()).toBe("");

    // 読めるようになれば、そのまま記録できて、話は全部残る
    denied.restore();
    restoreAccess = undefined;
    expect(await commitAll(work, "記録", runGit)).toMatchObject({ ok: true });
    expect(recorded()).toHaveLength(7);
  });

  test("読めないのが、記録の無いフォルダーだけなら、今までどおり記録する", async (context) => {
    const work = makeWork();
    const folder = nodePath.join(work, "ほかの物");
    fs.mkdirSync(folder);
    fs.writeFileSync(nodePath.join(folder, "a.txt"), "a\n");
    const denied = denyListing(folder);
    restoreAccess = denied.restore;
    if (!denied.denied) return context.skip();
    expect(await commitAll(work, "記録", runGit)).toMatchObject({ ok: true });
  });
});
