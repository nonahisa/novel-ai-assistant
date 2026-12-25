import { beforeEach, describe, expect, test } from "vitest";
import { listCommits, planRestore } from "../../../src/core/gitHistory";
import { runGit, type GitCommandRunner } from "../../../src/core/git";
import { restoreFromHistory } from "../../../src/features/gitRestore";
import {
  EPISODE,
  OTHER_EPISODE,
  PLACE_SHAPES,
  episode,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";

/**
 * 「復元」を、本物の git と本物のファイルで通す（設計書5.5.10）。
 *
 * **書庫（1つの置き場に作品が複数）でも見る。** `git diff` は、作品のフォルダーで呼んでも
 * 置き場の根からの道で全部の作品ぶんを返す。それを作品のフォルダーから `git rm` へ渡すと、
 * 本文を書き戻したあとで止まり、あとの話が残る（2026-12-24、Discord の担当が見つけた）。
 */
const THIRD = "本文/第3話.txt";
const screen = useRealFilesAndScreen();

describe.each(PLACE_SHAPES)("復元（%s）", (shape) => {
  const template = twoMachinesTemplate(shape);
  let one: TwoMachines;
  const other = (): string => (shape === "書庫" ? "作品A/" : "");
  const save = (message: string): void => {
    one.here.git("add", "-A");
    one.here.git("commit", "-qm", message);
  };

  beforeEach(() => {
    screen.reset();
    one = template.copy();
  });

  const restoreFirst = async (run: GitCommandRunner = runGit): Promise<void> => {
    const commits = await listCommits(one.here.work);
    const first = commits[commits.length - 1];
    screen.picks.push(first.date);
    screen.answers.push("戻す");
    await restoreFromHistory(one.work, { works: one.works, run });
  };

  test("あとで書いた話は消え、直した話は元に戻り、ほかの作品は変わらない", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    one.here.write(THIRD, "あとで書いた話。\n");
    if (other()) one.here.git("mv", "作品A/本文/第2話.txt", "作品A/本文/第9話.txt");
    save("あとの直し");

    await restoreFirst();

    expect(screen.text()).toContain("の状態に戻しました。");
    expect(one.here.read(EPISODE)).toBe(episode("二行目"));
    expect(one.here.exists(THIRD)).toBe(false);
    expect(one.here.exists(OTHER_EPISODE)).toBe(true);
    if (other()) expect(one.here.git("ls-files", "-z", "作品A/本文").split("\0")).toContain("作品A/本文/第9話.txt");
    // 戻したことが記録に残り、書きかけの形で終わらない
    expect(one.here.git("status", "--porcelain")).toBe("");
  });

  test("窓に出す件数は、その作品のファイルだけ", async () => {
    one.here.write(THIRD, "あとで書いた話。\n");
    if (other()) {
      const elsewhere = one.works[0].folderPath;
      const { writeFileSync } = await import("node:fs");
      writeFileSync(`${elsewhere}/本文/第7話.txt`, "ほかの作品の話。\n");
    }
    save("あとの直し");
    const commits = await listCommits(one.here.work);
    expect(await planRestore(one.here.work, commits[commits.length - 1].id)).toEqual({
      changed: [],
      addedSince: [THIRD],
      removedSince: [],
    });
  });

  test("あとの話を、作者が先に消していて記録していなくても、止まらずに戻る", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    one.here.write(THIRD, "あとで書いた話。\n");
    save("あとの直し");
    one.here.remove(THIRD);
    await restoreFirst();
    expect(screen.text()).toContain("の状態に戻しました。");
    expect(one.here.read(EPISODE)).toBe(episode("二行目"));
    expect(one.here.git("status", "--porcelain")).toBe("");
  });

  test("何が変わるかを調べられないときは、「同じ内容」と言わずに、手を触れずに止める", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    save("あとの直し");
    await restoreFirst(async (args, cwd, timeout, ...rest) =>
      args[0] === "diff" ? { code: -1, stdout: "", stderr: "時間切れ" } : runGit(args, cwd, timeout, ...rest)
    );
    expect(screen.text()).toContain("復元をやめました。原稿には手を触れていません。");
    expect(screen.text()).not.toContain("今の内容は同じです");
    expect(one.here.read(EPISODE)).toBe(episode("書き直した二行目"));
  });

  test("消す所で止まったら、途中だと言う。もう一度押せば続きが済む", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    one.here.write(THIRD, "あとで書いた話。\n");
    save("あとの直し");
    await restoreFirst(async (args, cwd, timeout, ...rest) =>
      args[0] === "rm" ? { code: 128, stdout: "", stderr: "fatal: だめ" } : runGit(args, cwd, timeout, ...rest)
    );
    expect(screen.text()).toContain("復元が途中で止まりました。");
    expect(screen.text()).not.toContain("fatal");
    await restoreFirst();
    expect(screen.text()).toContain("の状態に戻しました。");
    expect(one.here.exists(THIRD)).toBe(false);
  });

  test("名前に [ ] を含む話を消すとき、似た名前の別の話を巻き込まない", async () => {
    one.here.write("本文/第2話.txt", "別の話。\n");
    one.here.write("本文/第[2]話.txt", "あとで書いた話。\n");
    save("あとの直し");
    await restoreFirst();
    expect(one.here.exists("本文/第[2]話.txt")).toBe(false);
    expect(one.here.exists(OTHER_EPISODE)).toBe(true);
  });
});
