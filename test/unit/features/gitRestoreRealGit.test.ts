import { beforeEach, describe, expect, test } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { listCommits, planRestore, restoreToCommit } from "../../../src/core/gitHistory";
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

// 本物の git を何十回も起こす。既定の20秒では、混んだ遅い機械で時間切れになり、続きが次の試験の画面の控えへ混ざりうる（2026-12-27、ノートPCの全件）
describe.each(PLACE_SHAPES)("復元（%s）", { timeout: 90_000 }, (shape) => {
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
    screen.picks.push(first.shortId);
    screen.answers.push("戻す");
    await restoreFromHistory(one.work, { works: one.works, run });
  };

  /** 変わるものを調べる所（`planRestore`）。戻す前の自動保存が使う diff とは分ける */
  const isPlanning = (args: readonly string[]): boolean => args[0] === "diff" && args.includes("--name-status");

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
      isPlanning(args) ? { code: -1, stdout: "", stderr: "時間切れ" } : runGit(args, cwd, timeout, ...rest)
    );
    expect(screen.text()).toContain("復元を中止しました。原稿は変更していません。");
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

  test("一覧や確かめの窓を開いている間に保存した字も、戻す前の原稿として履歴に残る", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    save("あとの直し");
    let wrote = false;
    await restoreFirst(async (args, cwd, timeout, ...rest) => {
      // 日時を選んだあとに、変わるものを調べる所。未記録は0件と、もう読んである
      if (isPlanning(args) && !wrote) {
        wrote = true;
        one.here.write(EPISODE, episode("窓を開いたまま書いた二行目"));
      }
      return runGit(args, cwd, timeout, ...rest);
    });
    expect(wrote).toBe(true);
    expect(one.here.read(EPISODE)).toBe(episode("二行目"));
    expect(one.here.git("log", "-p", "--format=%s")).toContain("窓を開いたまま書いた二行目");
  });

  test("いちばん新しい記録より前の日時でも、記録していない変更が窓の件数に入る", async () => {
    one.here.write(OTHER_EPISODE, "書き直した別の話。\n");
    save("あとの直し");
    // どちらも、まだ記録していない
    one.here.write(EPISODE, episode("記録していない二行目"));
    one.here.write(THIRD, "記録していない話。\n");
    await restoreFirst();
    expect(screen.text()).toContain("2 個のファイルが、その時点の内容に戻ります。");
    expect(screen.text()).toContain(`1 個のファイルが削除されます（その時点より後に作ったもの）:\n  ${THIRD}`);
    expect(one.here.read(EPISODE)).toBe(episode("二行目"));
    expect(one.here.exists(THIRD)).toBe(false);
    expect(one.here.git("log", "-p", "--format=%s")).toContain("記録していない二行目");
  });

  test("選んだ日時といちばん新しい記録が同じ中身でも、記録していない変更があれば「同じ内容」と言わずに戻す", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    save("あとの直し");
    one.here.write(EPISODE, episode("二行目"));
    save("元の字へ戻した");
    one.here.write(EPISODE, episode("記録していない二行目"));
    await restoreFirst();
    expect(screen.text()).not.toContain("今の内容は同じです");
    expect(one.here.read(EPISODE)).toBe(episode("二行目"));
  });

  test("窓でやめたら原稿はそのまま。残す物が無ければ記録は増えず、あれば自動保存が1つ残る", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    save("あとの直し");
    const stop = async (): Promise<number> => {
      const commits = await listCommits(one.here.work);
      screen.picks.push(commits[commits.length - 1].shortId);
      await restoreFromHistory(one.work, { works: one.works });
      expect(screen.text()).toContain("の状態に戻しますか？");
      return (await listCommits(one.here.work)).length - commits.length;
    };
    expect(await stop()).toBe(0);
    one.here.write(EPISODE, episode("記録していない二行目"));
    expect(await stop()).toBe(1);
    expect(one.here.read(EPISODE)).toBe(episode("記録していない二行目"));
  });

  test("戻したあとの記録に失敗したら、もう一度の「復元」のいちばん上から、戻す前へ返せる", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    save("あとの直し");
    await restoreFirst(async (args, cwd, timeout, ...rest) =>
      args.includes("commit") ? { code: 128, stdout: "", stderr: "fatal: だめ" } : runGit(args, cwd, timeout, ...rest)
    );
    expect(one.here.read(EPISODE)).toBe(episode("二行目"));
    const [newest] = await listCommits(one.here.work);
    screen.picks.push(newest.shortId);
    screen.answers.push("戻す");
    await restoreFromHistory(one.work, { works: one.works });
    expect(one.here.read(EPISODE)).toBe(episode("書き直した二行目"));
  });

  test("戻したあとの記録に失敗したら、記録できなかったことと、元に戻す前にすることを言う", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    save("あとの直し");
    await restoreFirst(async (args, cwd, timeout, ...rest) =>
      args.includes("commit") ? { code: 128, stdout: "", stderr: "fatal: だめ" } : runGit(args, cwd, timeout, ...rest)
    );
    expect(one.here.read(EPISODE)).toBe(episode("二行目"));
    expect(screen.text()).toContain("戻したことを履歴に残せませんでした");
    expect(screen.text()).toContain("いちばん上の日時");
    expect(screen.text()).not.toContain("fatal");
  });

  /** 「戻す」と答えて残し終えたあと、書き戻す前に、その版の名前の一覧を読む所 */
  const isJustBeforeWriting = (args: readonly string[]): boolean =>
    screen.text().includes("その時点の内容に戻ります。") && args.join(" ").startsWith("ls-tree -r -z --name-only ");

  test("残し終えてから書き戻すまでに保存した字も、履歴に残してから戻す", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    save("あとの直し");
    let wrote = false;
    await restoreFirst(async (args, cwd, timeout, ...rest) => {
      if (isJustBeforeWriting(args) && !wrote) {
        wrote = true;
        one.here.write(EPISODE, episode("書き戻す直前の二行目"));
      }
      return runGit(args, cwd, timeout, ...rest);
    });
    expect(wrote).toBe(true);
    expect(screen.text()).toContain("の状態に戻しました。");
    expect(one.here.read(EPISODE)).toBe(episode("二行目"));
    expect(one.here.git("log", "-p", "--format=%s")).toContain("書き戻す直前の二行目");
  });

  test("書き戻す直前の保存が続いたら、原稿に手を触れずにやめる", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    save("あとの直し");
    let count = 0;
    await restoreFirst(async (args, cwd, timeout, ...rest) => {
      if (isJustBeforeWriting(args)) one.here.write(EPISODE, episode(`打ち続けた二行目${++count}`));
      return runGit(args, cwd, timeout, ...rest);
    });
    expect(count).toBeGreaterThan(1);
    expect(screen.text()).toContain("復元を中止しました。原稿は変更していません。");
    expect(one.here.read(EPISODE)).toBe(episode(`打ち続けた二行目${count}`));
  });

  test("消すはずの話を、消す直前に書き直して保存したら、消さずに残す。もう一度押せば、履歴に残して消す", async () => {
    one.here.write(EPISODE, episode("書き直した二行目"));
    one.here.write(THIRD, "あとで書いた話。\n");
    save("あとの直し");
    await restoreFirst(async (args, cwd, timeout, ...rest) => {
      if (args[0] === "rm") one.here.write(THIRD, "消す直前に書いた話。\n");
      return runGit(args, cwd, timeout, ...rest);
    });
    expect(one.here.read(THIRD)).toBe("消す直前に書いた話。\n");
    expect(screen.text()).toContain("復元が途中で止まりました。");
    await restoreFirst();
    expect(one.here.exists(THIRD)).toBe(false);
    expect(one.here.git("log", "-p", "--format=%s")).toContain("消す直前に書いた話。");
  });

  describe("その時点には在って、いまは同期から外してあるファイル", () => {
    const MEMO = "メモ/覚え書き.txt";
    const OLD = "むかし同期していた覚え書き\n";
    const MINE = "そのあと書き足した覚え書き\n";
    const exclude = (line: string): void =>
      fs.appendFileSync(nodePath.join(one.here.root, ".git", "info", "exclude"), `\n${line}\n`);
    const restorePrevious = async (): Promise<void> => {
      const commits = await listCommits(one.here.work);
      screen.picks.push(commits[1].shortId);
      screen.answers.push("戻す");
      await restoreFromHistory(one.work, { works: one.works });
    };
    /** 送っていた覚え書きを、あとから同期の対象から外す */
    const stopTracking = (record: boolean): void => {
      one.here.write(MEMO, OLD);
      save("覚え書きも同期する");
      exclude("メモ/");
      one.here.git("rm", "-q", "--cached", one.inRepo(MEMO));
      one.here.write(EPISODE, episode("書き直した二行目"));
      if (record) save("覚え書きを同期から外す");
    };

    test("上書きせず、何も変える前に名前を挙げて止める。動かせば戻せる", async () => {
      stopTracking(true);
      one.here.write(MEMO, MINE);
      one.here.write(OTHER_EPISODE, "書きかけの別の話。\n");
      const before = one.here.git("rev-parse", "HEAD");
      await restorePrevious();

      expect(one.here.read(MEMO)).toBe(MINE);
      expect(screen.text()).toContain("同期から除外している");
      expect(screen.text()).toContain(MEMO);
      expect(screen.text()).not.toContain("の状態に戻しました。");
      expect(one.here.read(EPISODE)).toBe(episode("書き直した二行目"));
      expect(one.here.read(OTHER_EPISODE)).toBe("書きかけの別の話。\n");
      expect(one.here.git("rev-parse", "HEAD")).toBe(before);

      fs.renameSync(nodePath.join(one.here.work, MEMO), nodePath.join(one.here.work, "メモ/私の覚え書き.txt"));
      screen.reset();
      await restorePrevious();
      expect(screen.text()).toContain("の状態に戻しました。");
      expect(one.here.read(MEMO)).toBe(OLD);
      expect(one.here.read("メモ/私の覚え書き.txt")).toBe(MINE);
    });

    test("外したことをまだ記録していなくても、上書きしない", async () => {
      one.here.write(EPISODE, episode("一度目の直し"));
      save("一度目の直し");
      stopTracking(false);
      one.here.write(MEMO, MINE);
      const commits = await listCommits(one.here.work);
      // 戻す前の自動保存が、外したことを記録する。そのあとの書き戻しで上書きされる形
      const plan = await planRestore(one.here.work, commits[0].id);
      const { commitAll } = await import("../../../src/core/gitSetup");
      expect((await commitAll(one.here.work, "復元の前に自動保存", runGit, { acceptDeleted: "all" })).ok).toBe(true);
      expect(await restoreToCommit(one.here.work, commits[0].id, plan)).toMatchObject({ ok: false, ignored: [one.inRepo(MEMO)] });
      expect(one.here.read(MEMO)).toBe(MINE);
    });

    test("中身が同じなら、止めずに戻す", async () => {
      stopTracking(true);
      await restorePrevious();
      expect(screen.text()).toContain("の状態に戻しました。");
      expect(one.here.read(MEMO)).toBe(OLD);
      expect(one.here.read(EPISODE)).toBe(episode("二行目"));
    });

    test("製品が自分で外している、この機械だけのファイルでは止めず、いまの中身を残す。無ければ書き戻さない", async () => {
      const [mcp, readings, cache] = [".mcp.json", ".aiwriter/imeReadings.json", ".aiwriter/cache/a.json"];
      for (const file of [mcp, readings, cache]) one.here.write(file, "むかしの中身\n");
      save("機械ごとのファイルも記録していた");
      for (const file of [mcp, readings, ".aiwriter/cache/"]) exclude(one.inRepo(file));
      one.here.git("rm", "-q", "-r", "--cached", ...[mcp, readings, cache].map(one.inRepo));
      one.here.write(EPISODE, episode("書き直した二行目"));
      save("外す");
      one.here.write(mcp, "この機械の登録\n");
      one.here.write(cache, "この機械の控え\n");
      one.here.remove(readings);
      await restorePrevious();

      expect(screen.text()).toContain("の状態に戻しました。");
      expect(one.here.read(EPISODE)).toBe(episode("二行目"));
      expect(one.here.read(mcp)).toBe("この機械の登録\n");
      expect(one.here.read(cache)).toBe("この機械の控え\n");
      expect(one.here.exists(readings)).toBe(false);
      expect(one.here.git("ls-files", "-z")).not.toMatch(/mcp\.json|imeReadings|cache/);
      expect(one.here.git("status", "--porcelain")).toBe("");
    });

    test("むかし exports に記録していた原稿は、いま外してあっても戻す。ぶつかれば止まる", async () => {
      const OLD_PLACE = "exports/第5話.txt";
      one.here.write(OLD_PLACE, "五話。\n");
      save("exports に原稿");
      exclude("exports/");
      one.here.git("rm", "-q", "--cached", one.inRepo(OLD_PLACE));
      one.here.remove(OLD_PLACE);
      one.here.write("本文/第5話.txt", "五話。\n");
      save("本文へ移した");
      one.here.write(OLD_PLACE, "いまの書き出し。\n");
      await restorePrevious();
      expect(screen.text()).not.toContain("の状態に戻しました。");
      expect(one.here.read(OLD_PLACE)).toBe("いまの書き出し。\n");
      expect(one.here.read("本文/第5話.txt")).toBe("五話。\n");

      one.here.remove(OLD_PLACE);
      screen.reset();
      await restorePrevious();
      expect(screen.text()).toContain("の状態に戻しました。");
      expect(one.here.read(OLD_PLACE)).toBe("五話。\n");
    });

    test("ほかの作品で外してあるファイルでは止めない", async () => {
      if (!other()) return;
      const elsewhere = nodePath.join(one.here.root, "作品A", "メモ.txt");
      fs.writeFileSync(elsewhere, OLD);
      save("ほかの作品の覚え書き");
      exclude("作品A/メモ.txt");
      one.here.git("rm", "-q", "--cached", "作品A/メモ.txt");
      one.here.write(EPISODE, episode("書き直した二行目"));
      save("外す");
      fs.writeFileSync(elsewhere, MINE);
      await restorePrevious();
      expect(screen.text()).toContain("の状態に戻しました。");
      expect(one.here.read(EPISODE)).toBe(episode("二行目"));
      expect(fs.readFileSync(elsewhere, "utf8")).toBe(MINE);
    });
  });

  test("大文字と小文字だけの改名が履歴にあっても、戻した話を消さない", async () => {
    one.here.write("本文/Memo.txt", "はじめの文。\n");
    save("英字の名前の話");
    one.here.git("mv", one.inRepo("本文/Memo.txt"), one.inRepo("本文/MEMO.txt"));
    one.here.write("本文/MEMO.txt", "あとの文。\n");
    save("大文字にした");
    const commits = await listCommits(one.here.work);
    screen.picks.push(commits[1].shortId);
    screen.answers.push("戻す");
    await restoreFromHistory(one.work, { works: one.works });

    expect(screen.text()).toContain("の状態に戻しました。");
    expect(one.here.read("本文/Memo.txt")).toBe("はじめの文。\n");
    expect(fs.readdirSync(nodePath.join(one.here.work, "本文")).filter((name) => /memo/i.test(name))).toEqual(["Memo.txt"]);
    expect(one.here.git("ls-files", "-z").split("\0").filter((name) => /memo/i.test(name))).toEqual([one.inRepo("本文/Memo.txt")]);
    expect(one.here.git("status", "--porcelain")).toBe("");
  });

  test("全角の大文字と小文字だけの改名（git は同じファイルと見抜けない）でも、止まらずに戻る", async () => {
    one.here.write("本文/第1話ａ.txt", "はじめの文。\n");
    one.here.write("本文/第9話.txt", "九のはじめ。\n");
    save("はじめ");
    fs.renameSync(nodePath.join(one.here.work, "本文/第1話ａ.txt"), nodePath.join(one.here.work, "本文/第1話Ａ.txt"));
    one.here.write("本文/第1話Ａ.txt", "あとの文。\n");
    one.here.write("本文/第9話.txt", "九のあと。\n");
    save("あと");
    const commits = await listCommits(one.here.work);
    screen.picks.push(commits[1].shortId);
    screen.answers.push("戻す");
    await restoreFromHistory(one.work, { works: one.works });

    expect(screen.text()).toContain("の状態に戻しました。");
    expect(one.here.read("本文/第1話ａ.txt")).toBe("はじめの文。\n");
    expect(one.here.read("本文/第9話.txt")).toBe("九のはじめ。\n");
    expect(one.here.git("ls-files", "-z").split("\0").filter((name) => name.includes("第1話"))).toContain(one.inRepo("本文/第1話ａ.txt"));
    expect(one.here.git("ls-files", "-z")).not.toContain("第1話Ａ");
    expect(one.here.git("status", "--porcelain")).toBe("");
  });

  test("いまの記録に大文字小文字だけ違う名前が2つあっても、戻した話を消さない", async () => {
    one.here.write("本文/Foo.txt", "はじめの文。\n");
    save("はじめ");
    one.here.write("本文/Foo.txt", "あとの文。\n");
    one.here.git("add", "-A");
    const id = one.here.git("hash-object", "-w", "--", one.inRepo("本文/Foo.txt")).trim();
    one.here.git("-c", "core.ignorecase=false", "update-index", "--add", "--cacheinfo", `100644,${id},${one.inRepo("本文/foo.txt")}`);
    one.here.git("commit", "-qm", "名前が2つ");
    const commits = await listCommits(one.here.work);
    screen.picks.push(commits[1].shortId);
    screen.answers.push("戻す");
    await restoreFromHistory(one.work, { works: one.works });

    expect(one.here.read("本文/Foo.txt")).toBe("はじめの文。\n");
    expect(one.here.git("ls-files", "-z").split("\0").filter((name) => /foo/i.test(name))).toEqual([one.inRepo("本文/Foo.txt")]);
  });

  /** 書き戻しの途中で失敗した形。`paths` の分だけ本当に書き戻してから、失敗と答える */
  const failMidway = (paths: string[], during: () => void = () => undefined): GitCommandRunner => async (args, cwd, ...rest) => {
    if (args[0] !== "checkout" || args[1] === "HEAD") return runGit(args, cwd, ...rest);
    await runGit(["checkout", args[1], "--", ...paths], cwd, ...rest);
    during();
    return { code: 1, stdout: "", stderr: "error: unable to create file" };
  };

  test.each([[["."]], [["本文/第9話.txt", "本文/消した話.txt"]]])("書き戻しが途中で失敗したら、書き戻し済みの話を元へ返す（%s）", async (paths) => {
    one.here.write("本文/第8話.txt", "八のはじめ。\n");
    one.here.write("本文/第9話.txt", "九のはじめ。\n");
    one.here.write("本文/消した話.txt", "消した話。\n");
    save("はじめ");
    one.here.write("本文/第8話.txt", "八のあと。\n");
    one.here.write("本文/第9話.txt", "九のあと。\n");
    one.here.write("本文/第10話.txt", "十話。\n");
    fs.rmSync(nodePath.join(one.here.work, "本文/消した話.txt"));
    save("あと");
    const [, first] = await listCommits(one.here.work);
    const plan = await planRestore(one.here.work, first.id);
    const result = await restoreToCommit(one.here.work, first.id, plan, failMidway(paths));

    expect(result).toMatchObject({ ok: false });
    expect(result.mixed).toBeUndefined();
    expect(one.here.read("本文/第8話.txt")).toBe("八のあと。\n");
    expect(one.here.read("本文/第9話.txt")).toBe("九のあと。\n");
    expect(one.here.read("本文/第10話.txt")).toBe("十話。\n");
    expect(one.here.exists("本文/消した話.txt")).toBe(false);
    expect(one.here.git("status", "--porcelain")).toBe("");
  });

  test("途中で失敗したとき、待っている間に作者が打った字は残す", async () => {
    one.here.write("本文/第9話.txt", "九のはじめ。\n");
    save("はじめ");
    one.here.write("本文/第9話.txt", "九のあと。\n");
    save("あと");
    const [, first] = await listCommits(one.here.work);
    const plan = await planRestore(one.here.work, first.id);
    const typed = (): void => one.here.write("本文/第9話.txt", "いま打った字。\n");
    await restoreToCommit(one.here.work, first.id, plan, failMidway(["."], typed));
    expect(one.here.read("本文/第9話.txt")).toBe("いま打った字。\n");
  });

  describe("執筆量の記録（作者の答え 2026-12-31「統計は戻さない」）", () => {
    const MINE = ".aiwriter/stats/この端末.json";
    const LATER = ".aiwriter/stats/あとで足した端末.json";
    const GONE = ".aiwriter/stats/いまは無い端末.json";

    test("書いた日と字数は、戻しても消えず、古くもならない。数え始めは、戻したあとの原稿で置き直して記録に入れる", async () => {
      one.here.write(MINE, "はじめの記録\n");
      one.here.write(GONE, "むかしの記録\n");
      save("はじめ");
      one.here.write(EPISODE, episode("書き直した二行目"));
      one.here.write(MINE, "あとの記録\n");
      one.here.write(LATER, "あとの端末の記録\n");
      one.here.remove(GONE);
      save("あと");
      const commits = await listCommits(one.here.work);
      expect(await planRestore(one.here.work, commits[1].id)).toEqual({ changed: [EPISODE], addedSince: [], removedSince: [] });

      screen.picks.push(commits[1].shortId);
      screen.answers.push("戻す");
      const seen: string[] = [];
      await restoreFromHistory(one.work, {
        works: one.works,
        rebaseline: async () => {
          seen.push(one.here.read(EPISODE), one.here.read(MINE));
          one.here.write(MINE, "あとの記録・数え始めを置き直した\n");
        },
      });

      expect(screen.text()).toContain("の状態に戻しました。");
      expect(seen).toEqual([episode("二行目"), "あとの記録\n"]);
      expect(one.here.read(MINE)).toBe("あとの記録・数え始めを置き直した\n");
      expect(one.here.read(LATER)).toBe("あとの端末の記録\n");
      expect(one.here.exists(GONE)).toBe(false);
      expect(one.here.git("status", "--porcelain")).toBe("");
    });

    test("記録だけが違う時点は「同じ」と答え、数え始めも置き直さない", async () => {
      one.here.write(MINE, "はじめの記録\n");
      save("はじめ");
      one.here.write(MINE, "あとの記録\n");
      save("あと");
      const commits = await listCommits(one.here.work);
      screen.picks.push(commits[1].shortId);
      let called = 0;
      await restoreFromHistory(one.work, { works: one.works, rebaseline: async () => void called++ });
      expect(screen.text()).toContain("今の内容は同じです");
      expect(called).toBe(0);
      expect(one.here.read(MINE)).toBe("あとの記録\n");
    });

    test("途中で失敗して元へ返したときは、数え始めを置き直さない", async () => {
      one.here.write(EPISODE, episode("書き直した二行目"));
      save("あと");
      const commits = await listCommits(one.here.work);
      screen.picks.push(commits[1].shortId);
      screen.answers.push("戻す");
      let called = 0;
      await restoreFromHistory(one.work, { works: one.works, run: failMidway([EPISODE]), rebaseline: async () => void called++ });
      expect(screen.text()).toContain("原稿は、戻す前のままです。");
      expect(called).toBe(0);
    });
  });

  test("同期から外す設定を足す前へ戻しても、外してあるファイルは記録に入らない", async () => {
    one.here.write("本文/第9話.txt", "九のはじめ。\n");
    save("はじめ");
    one.here.write(".gitignore", "/私物.txt\n");
    one.here.write("私物.txt", "人に見せない覚え書き。\n");
    one.here.write("本文/第9話.txt", "九のあと。\n");
    save("外す設定を足した");
    const commits = await listCommits(one.here.work);
    screen.picks.push(commits[1].shortId);
    screen.answers.push("戻す");
    await restoreFromHistory(one.work, { works: one.works });

    expect(one.here.read("本文/第9話.txt")).toBe("九のはじめ。\n");
    expect(one.here.read("私物.txt")).toBe("人に見せない覚え書き。\n");
    expect(one.here.git("ls-files", "-z")).not.toContain("私物");
    expect(one.here.read(".gitignore")).toBe("/私物.txt\n");
    expect(one.here.git("status", "--porcelain")).toBe("");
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
