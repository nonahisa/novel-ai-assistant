import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { dropFromIndex, forwardWithoutArrivals, forwardWithoutNames, markDropped } from "../../../src/core/caseTwins";
import { runGit } from "../../../src/core/git";
import { commitAll, countTrackableFiles } from "../../../src/core/gitSetup";
import { listCommits, planRestore, restoreToCommit } from "../../../src/core/gitHistory";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { foldDivergence } from "../../../src/features/resolveDivergence";
import { reconcileDiverged } from "../../../src/features/shareWithEditor";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { EPISODE, OTHER_EPISODE, PLACE_SHAPES, episode, twoMachinesTemplate, useRealFilesAndScreen, type Machine, type TwoMachines } from "../support/twoMachines";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one]));
});

/**
 * 大文字と小文字だけが違う名前の話が GitHub に2つ並び、片方が消えて届いた回（受付 T0113）を、**本物の git で**見る。
 *
 * Windows・Mac では2つの名前が同じ1つのファイルを指す。git は消えたほうの名前でそのファイルを消し、次の同期が
 * 「消した」と記録して GitHub からも消していた。大小を分けるディスク（Linux の CI など）では起きない
 */
const foldsCase = ((): boolean => {
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "case-"));
  fs.writeFileSync(nodePath.join(dir, "a"), "");
  const folds = fs.existsSync(nodePath.join(dir, "A"));
  fs.rmSync(dir, { recursive: true });
  return folds;
})();

/**
 * **CI では代表だけを流す**（2027-01-02。全部だと CI の機械でこの1本に46分かかり、75分の上限で取り消された）。
 * 守る決まり——話が消えない・片方の文に置き換わらない・決められなければ止まる・途中で切れても「消した」と
 * 訊かない——は、必ず1件ずつ残す（英字・フォルダー・全角の大小も、少なくとも1か所ずつ）。減らすのは、名前の組と
 * 手元の形の掛け合わせだけ。**手元の全件（`npm run check`・配布の検査）では全部流れる。** CI で全部を見るときは
 * `SYNC_TWINS_ALL=1`
 */
const ALL = process.env["CI"] !== "true" || process.env["SYNC_TWINS_ALL"] === "1";
/** 掛け合わせの並び。CI では `keep` の番目だけ */
const few = <T>(all: readonly T[], ...keep: number[]): readonly T[] => (ALL ? all : all.filter((_, at) => keep.includes(at)));
/** 「作品が置き場」の形を、CI でも流す分。ほかは作者の形（書庫）だけで見る */
const BOTH_SHAPES = "が消え、手元は";

const screen = useRealFilesAndScreen();
const FAILED = /完了しませんでした|最後まで通りませんでした/;
const POSTING = "設定/投稿状態.json";
const TEXT = episode("並んだ話");

/** 濁点の書き方（「が」1字と「か＋濁点」）だけが違う名前も1つのファイルになるか。Mac はなる、Windows はならない */
const foldsMarks = ((): boolean => {
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "marks-"));
  fs.writeFileSync(nodePath.join(dir, "が".normalize("NFC")), "");
  const folds = fs.existsSync(nodePath.join(dir, "が".normalize("NFD")));
  fs.rmSync(dir, { recursive: true });
  return folds;
})();

describe.skipIf(!foldsCase).each(PLACE_SHAPES)("大小だけ違う名前の片方が消えて届く（%s・本物の git）", { timeout: 300_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  beforeEach((context) => {
    if (!ALL && shape !== "書庫" && !context.task.name.includes(BOTH_SHAPES)) context.skip();
    screen.reset();
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 300_000);

  const sync = (...picks: string[]): Promise<string> => syncWith(runGit, ...picks);
  const syncWith = async (run: typeof runGit, ...picks: string[]): Promise<string> => {
    screen.reset();
    screen.picks.push(...picks);
    screen.answers.push("同期する", "次へ");
    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run,
    });
    return screen.text();
  };
  /** 記録にある名前（作品からの道） */
  const recorded = (machine: Machine, ref: string): string[] => {
    const prefix = two.inRepo("本文/").replace(/本文\/$/, "");
    return machine
      .git("ls-tree", "-r", "-z", "--name-only", "--full-tree", ref)
      .split("\0")
      .filter((name) => name.includes("番外"))
      .map((name) => name.slice(prefix.length));
  };
  /** もう1台が、ディスクを通さずに記録して送る（大小を分ける機械・GitHub の画面の代わり） */
  const send = (files: Record<string, string | undefined>): void => {
    const git = two.there.git;
    for (const [name, body] of Object.entries(files)) {
      // 名前は標準入力で渡す（引数で渡すと、Mac の git が濁点の書き方をそろえてしまう）
      const row = (mode: string, id: string): void => {
        execFileSync("git", ["update-index", "-z", "--index-info"], {
          cwd: two.there.root,
          input: `${mode} ${id}\t${two.inRepo(name)}\0`,
        });
      };
      if (body === undefined) {
        row("0", "0".repeat(40));
        continue;
      }
      const draft = nodePath.join(two.there.root, "draft.tmp");
      fs.writeFileSync(draft, body);
      const id = git("hash-object", "-w", "--no-filters", "draft.tmp").trim();
      fs.rmSync(draft);
      row("100644", id);
    }
    git("commit", "-qm", "もう1台の記録");
    git("push", "-q", "origin", "HEAD:main");
  };
  const expectKept = async (name: string): Promise<void> => {
    expect(two.here.exists(name)).toBe(true);
    expect(two.here.read(name)).toBe(TEXT);
    two.here.git("fetch", "-q");
    expect(recorded(two.here, "origin/main")).toEqual([name]);
    // 製品が数える「未記録」は0。Mac の git だけは、2字の名前の話を1字の名前でも「?? 」と出し続ける（受付 T0119）
    expect(await countTrackableFiles(two.here.root, runGit)).toBe(0);
    const left = two.here.git("status", "--porcelain", "-z", "--untracked-files=all").split("\0").filter((row) => row !== "");
    expect(left.filter((row) => name === name.normalize("NFC") || row !== `?? ${two.inRepo(name.normalize("NFC"))}`)).toEqual([]);
  };

  /** 止まった知らせは、名前を変える場所を言う。選んでも同じわけで止まるので、選ぶボタンは出さない */
  const expectOnlyRename = (text: string): void => {
    expect(text).toContain("まったく別の名前");
    expect(screen.buttons).not.toContain("どちらを残すか選ぶ");
    expect(text).toContain("「作品フォルダを開く」");
  };

  const PAIRS = [
    ["本文/番外A.txt", "本文/番外a.txt"],
    ["本文/番外a.txt", "本文/番外A.txt"],
    // フォルダーの名前だけが違う
    ["本文/番外B/話.txt", "本文/番外b/話.txt"],
    ...(foldsMarks
      ? [
          ["本文/番外が.txt".normalize("NFD"), "本文/番外が.txt".normalize("NFC")],
          ["本文/番外が.txt".normalize("NFC"), "本文/番外が.txt".normalize("NFD")],
        ]
      : []),
  ];
  for (const [gone, left] of few(PAIRS, 0, 2)) {
    for (const local of few(["何も直していない", "別の話を直した", "2台で分かれた"], 2)) {
      test(`${gone} ${BOTH_SHAPES}${local}`, async () => {
        send({ [gone]: TEXT, [left]: TEXT });
        await sync();
        send({ [gone]: undefined });
        if (local !== "何も直していない") two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
        if (local === "2台で分かれた") {
          two.here.git("add", "--", two.inRepo(OTHER_EPISODE));
          two.here.git("commit", "-qm", "手元の記録");
        }

        const first = await sync();
        expect(first).not.toMatch(FAILED);
        await expectKept(left);
        await sync();
        await expectKept(left);
      });
    }
  }

  /*
    **git が同じ名前と分からない組。** git がまとめて見るのは英字の大小だけで、濁点の書き方（Mac）・全角の大小・大小を
    分ける設定の置き場では、外した名前のファイルを「知らないファイルが消える」と見て早送りを断る（2027-01-02、Mac の画面の
    試験で見つかった）。濁点は Mac でしか流れないので、同じ断られ方をここで作る。fscache は Windows の git だけの
    物で、Mac では効かない（切らないと、手前の別の所で止まる）
  */
  const UNSEEN: Array<[string, string, string, Record<string, string>]> = [
    ["大小を分ける設定", "本文/番外A.txt", "本文/番外a.txt", { "core.ignorecase": "false" }],
    ["大小を分ける設定・フォルダー", "本文/番外B/話.txt", "本文/番外b/話.txt", { "core.ignorecase": "false" }],
    ["全角の大小", "本文/番外Ａ.txt", "本文/番外ａ.txt", {}],
    ["全角の大小・逆", "本文/番外ａ.txt", "本文/番外Ａ.txt", {}],
  ];
  for (const [label, gone, left, config] of few(UNSEEN, 1, 2)) {
    for (const local of few(["何も直していない", "別の話を直した", "2台で分かれた"], 2)) {
      test(`git が同じ名前と分からない組でも、片方が消えて届けば取り込み、残る話を消さない（${label}・手元は${local}）`, async () => {
        for (const [name, value] of Object.entries({ "core.fscache": "false", ...config })) two.here.git("config", name, value);
        send({ [gone]: TEXT, [left]: TEXT });
        await sync();
        send({ [gone]: undefined, [EPISODE]: episode("もう1台の直し") });
        if (local !== "何も直していない") two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
        if (local === "2台で分かれた") {
          two.here.git("add", "--", two.inRepo(OTHER_EPISODE));
          two.here.git("commit", "-qm", "手元の記録");
        }
        for (let round = 0; round < 2; round += 1) {
          expect(await sync()).not.toMatch(FAILED);
          expect(two.here.read(left)).toBe(TEXT);
          expect(two.here.read(EPISODE)).toBe(episode("もう1台の直し"));
          two.here.git("fetch", "-q");
          // 名前はディスクにある書き方に替わることがある。話は1つのまま、文も変わらない
          const names = recorded(two.here, "origin/main");
          expect(names).toHaveLength(1);
          expect(textAt("origin/main", names[0])).toBe(TEXT);
          expect(two.here.read(OTHER_EPISODE)).toBe(textAt("origin/main", OTHER_EPISODE));
          expect(two.here.git("for-each-ref", "refs/novelai").trim()).toBe("");
        }
        expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "origin/main"));
      });
    }
  }

  describe("git が断る組の早送りは、手元の文に当たるなら何も書き換えない", () => {
    const [gone, left] = ["本文/番外A.txt", "本文/番外a.txt"];
    /** 2つ並び、片方が消えて届き、もう1台の直しと新しい話も届いた所。消える名前は索引から外してある */
    const ready = async (): Promise<{ target: string; names: string[] }> => {
      two.here.git("config", "core.ignorecase", "false");
      send({ [gone]: TEXT, [left]: TEXT });
      await sync();
      send({ [gone]: undefined, [EPISODE]: episode("もう1台の直し"), "本文/番外の新しい話.txt": OTHER_TEXT });
      two.here.git("fetch", "-q");
      const names = [two.inRepo(gone)];
      expect(await dropFromIndex(two.here.root, names, runGit)).toBe(true);
      return { target: two.here.git("rev-parse", "origin/main").trim(), names };
    };
    const go = (target: string, names: string[], run = runGit) => forwardWithoutNames(two.here.root, names, target, run, 60_000);

    test.each([
      ["同じ話を直している", EPISODE],
      ["同じ名前の、記録していない話がある", "本文/番外の新しい話.txt"],
    ])("%s", async (_label, name) => {
      const { target, names } = await ready();
      two.here.write(name, MINE);
      const head = two.here.git("rev-parse", "HEAD");
      const before = two.here.git("status", "--porcelain");
      expect((await go(target, names)).code).toBeGreaterThan(0);
      expect(two.here.read(name)).toBe(MINE);
      expect(two.here.read(left)).toBe(TEXT);
      expect(two.here.git("rev-parse", "HEAD")).toBe(head);
      expect(two.here.git("status", "--porcelain")).toBe(before);
    });

    test("別の話を直していれば、その文を残して進む（記録の準備をしてあっても）", async () => {
      const { target, names } = await ready();
      two.here.write(OTHER_EPISODE, MINE);
      two.here.git("add", "--", two.inRepo(OTHER_EPISODE));
      expect((await go(target, names)).code).toBe(0);
      expect(two.here.read(OTHER_EPISODE)).toBe(MINE);
      expect(two.here.read(EPISODE)).toBe(episode("もう1台の直し"));
      expect(two.here.git("rev-parse", "HEAD").trim()).toBe(target);
      expect(two.here.git("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean)).toEqual([two.inRepo(OTHER_EPISODE)]);
    });

    test("先頭の記録を進められなければ、ファイルも元へ戻す", async () => {
      const { target, names } = await ready();
      const head = two.here.git("rev-parse", "HEAD");
      const before = two.here.git("status", "--porcelain");
      const mute: typeof runGit = async (args, ...rest) =>
        args[0] === "update-ref" ? { code: 1, stdout: "", stderr: "断られた" } : runGit(args, ...rest);
      expect((await go(target, names, mute)).code).toBe(1);
      expect(two.here.git("rev-parse", "HEAD")).toBe(head);
      expect(two.here.git("status", "--porcelain")).toBe(before);
      expect(two.here.exists("本文/番外の新しい話.txt")).toBe(false);
      expect(two.here.read(left)).toBe(TEXT);
    });

    test.each(["動く前", "動いたあと"])("途中で切れても（%s）、次の同期で「消した」と訊かず、話も残る", async (when) => {
      two.here.git("config", "core.ignorecase", "false");
      two.here.git("config", "core.fscache", "false");
      send({ [gone]: TEXT, [left]: TEXT });
      await sync();
      send({ [gone]: undefined, [EPISODE]: episode("もう1台の直し") });
      let first = 0;
      const cut: typeof runGit = async (args, ...rest) => {
        if (args[0] !== "read-tree" || first++ > 0) return await runGit(args, ...rest);
        if (when === "動いたあと") await runGit(args, ...rest);
        return { code: -1, stdout: "", stderr: "timeout" };
      };
      await syncWith(cut, "左");
      expect(first).toBe(1);
      two.here.write(OTHER_EPISODE, "切れたあとに直した別の話。\n");
      await sync("左");
      await sync("左");
      expect(screen.quickPicks).toEqual([]);
      two.here.git("fetch", "-q");
      expect(two.here.read(left)).toBe(TEXT);
      const names = recorded(two.here, "origin/main");
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) expect(textAt("origin/main", name)).toBe(TEXT);
      expect(textAt("origin/main", EPISODE)).toBe(episode("もう1台の直し"));
      expect(textAt("origin/main", OTHER_EPISODE)).toBe("切れたあとに直した別の話。\n");
    });
  });

  test("編集用フォルダーを GitHub の最新へ合わせ直す回も、残るほうの話を消さない", async () => {
    const [gone, left] = PAIRS[0];
    send({ [gone]: TEXT, [left]: TEXT });
    await sync();
    send({ [gone]: undefined });
    two.here.git("fetch", "-q");
    const done = await reconcileDiverged(two.here.root, runGit, {});
    expect(done.ok).toBe(true);
    await expectKept(left);
  });

  test("大小だけの改名が届いた回は、話が残り、中身も届く", async () => {
    send({ "本文/番外A.txt": TEXT });
    await sync();
    send({ "本文/番外A.txt": undefined, "本文/番外a.txt": TEXT });
    await sync();
    await expectKept("本文/番外a.txt");
  });

  test("投稿の記録は、残った話の分がそのまま残り、消えた話の分と入れ替わらない", async () => {
    const [gone, left] = PAIRS[0];
    const ledger = (...posts: Array<[string, string]>): string =>
      `${JSON.stringify({ schemaVersion: "1", sites: [], siteProfiles: [], posts: posts.map(([episodePath, siteEpisodeId]) => ({ episodePath, site: "narou", postedAt: "2026-12-01T09:00:00.000Z", siteEpisodeId })), rankings: [], readerStats: [] }, null, 2)}\n`;
    send({ [gone]: TEXT, [left]: TEXT, [POSTING]: ledger([gone, "11"], [left, "22"]) });
    await sync();
    // もう1台は片方の話と記録を消し、こちらは別の話を投稿した
    send({ [gone]: undefined, [POSTING]: ledger([left, "22"]) });
    two.here.write(POSTING, ledger([gone, "11"], [left, "22"], [OTHER_EPISODE, "33"]));
    await sync();
    await expectKept(left);
    const posts = (JSON.parse(two.here.read(POSTING)) as { posts: Array<{ episodePath: string; siteEpisodeId?: string }> }).posts;
    const numbers = Object.fromEntries(posts.map((post) => [post.episodePath, post.siteEpisodeId]));
    expect(numbers[left]).toBe("22");
    expect(numbers[OTHER_EPISODE]).toBe("33");
    expect([undefined, "11"]).toContain(numbers[gone]);
  });

  const OTHER_TEXT = episode("もう片方の話");
  const MINE = episode("手元で直した話");
  // Mac の git は、引数の濁点の書き方を1字の形にそろえる。そのままだと、もう片方の名前の文が返る
  const textAt = (ref: string, name: string): string =>
    two.here.git("-c", "core.precomposeunicode=false", "show", `${ref}:${two.inRepo(name)}`);
  const STUCK: Array<[string, string, string, boolean]> = [
    ["2つの文が違う", "本文/番外A.txt", "本文/番外a.txt", false],
    ["2つの文が違い、その話を直している", "本文/番外A.txt", "本文/番外a.txt", true],
    ["全角の大小で2つ並ぶ", "本文/番外Ａ.txt", "本文/番外ａ.txt", false],
  ];
  for (const [label, upper, lower, edited] of few(STUCK, 1)) {
    test(`どちらを残すか決められない形は、文を消さずに止まり、わけと抜け方を言う（${label}）`, async () => {
      send({ [upper]: TEXT, [lower]: OTHER_TEXT });
      await sync();
      const here = fs.readdirSync(nodePath.join(two.here.work, "本文")).find((name) => name.includes("番外")) as string;
      if (edited) two.here.write(`本文/${here}`, MINE);
      const before = two.here.read(`本文/${here}`);
      send({ [upper]: undefined });

      const text = await sync();
      expectOnlyRename(text);
      expect(text).toContain("選ばなかった文と、前からあった名前は、GitHub の一覧に表示されなくなることがあります");
      expect(text).not.toContain("両方とも残ります");
      expect(text).toContain(upper.slice(3));
      expect(text).toContain(lower.slice(3));
      expect(two.here.read(`本文/${here}`)).toBe(before);
      two.here.git("fetch", "-q");
      // もう片方の文を、手元にある文で書き換えて送っていない
      expect(textAt("origin/main", lower)).toBe(OTHER_TEXT);

      // 知らせのとおりに名前を変えると、抜けられる
      fs.renameSync(nodePath.join(two.here.work, "本文", here), nodePath.join(two.here.work, "本文", "番外手元.txt"));
      // 直した話は、消した・書き換えたが食い違うので、どちらの文を残すか訊かれる。左がこのパソコン
      const after = await sync("左");
      expect(after).not.toMatch(FAILED);
      expect(two.here.read("本文/番外手元.txt")).toBe(before);
      two.here.git("fetch", "-q");
      expect(textAt("origin/main", "本文/番外手元.txt")).toBe(before);
      // 知らせのとおり、前からあった名前は GitHub に残らない
      expect(recorded(two.here, "origin/main")).toEqual(["本文/番外手元.txt"]);
    });
  }

  test("知らせのとおり、選ばなかった文は一覧から無くなっても、GitHub の変更の履歴には残る", async () => {
    send({ "本文/番外A.txt": TEXT, "本文/番外a.txt": OTHER_TEXT });
    await sync();
    const here = fs.readdirSync(nodePath.join(two.here.work, "本文")).find((name) => name.includes("番外")) as string;
    two.here.write(`本文/${here}`, MINE);
    send({ "本文/番外A.txt": undefined });
    await sync();
    fs.renameSync(nodePath.join(two.here.work, "本文", here), nodePath.join(two.here.work, "本文", "番外手元.txt"));
    // 右はもう1台。そちらでは消えている
    expect(await sync("右")).not.toMatch(FAILED);
    expect(screen.quickPicks).toHaveLength(1);
    two.here.git("fetch", "-q");
    expect(recorded(two.here, "origin/main")).toEqual([]);
    const kept = two.here.git("rev-list", "--objects", "origin/main");
    for (const body of [TEXT, OTHER_TEXT, MINE]) {
      const id = execFileSync("git", ["hash-object", "--stdin"], { cwd: two.here.root, input: body, encoding: "utf8" }).trim();
      expect(kept).toContain(id);
    }
  });

  test("2つ並んだ話の片方を直しても、もう片方の文を GitHub で書き換えない", async () => {
    send({ "本文/番外A.txt": TEXT, "本文/番外a.txt": OTHER_TEXT });
    await sync();
    const here = fs.readdirSync(nodePath.join(two.here.work, "本文")).find((name) => name.includes("番外")) as string;
    const other = here === "番外a.txt" ? "番外A.txt" : "番外a.txt";
    const otherText = textAt("origin/main", `本文/${other}`);
    two.here.write(`本文/${here}`, MINE);
    await sync();
    two.here.git("fetch", "-q");
    expect(two.here.read(`本文/${here}`)).toBe(MINE);
    expect(textAt("origin/main", `本文/${other}`)).toBe(otherText);
    expect(textAt("origin/main", `本文/${here}`)).toBe(MINE);
  });

  test("前の同期で消えた話は、［復元］で消える前の記録を選ぶと戻る", async () => {
    const [gone, left] = PAIRS[0];
    send({ [gone]: TEXT, [left]: TEXT });
    await sync();
    const safe = two.here.git("rev-parse", "HEAD").trim();
    // 1.39.1 までの終わりの形：手元にも記録にも、どちらの話も無い
    send({ [gone]: undefined, [left]: undefined });
    two.here.git("fetch", "-q");
    two.here.git("reset", "-q", "--hard", "origin/main");
    expect(two.here.exists(left)).toBe(false);

    const done = await restoreToCommit(two.here.work, safe, await planRestore(two.here.work, safe, runGit), runGit);
    expect(done.ok).toBe(true);
    expect(two.here.read(left)).toBe(TEXT);
  });

  // ここから下：手元に片方だけある所へ、大小だけ違う名前が「新しく届く」・直って届く形
  const LONG = (name: string): string => Array.from({ length: 12 }, (_, at) => `${name}の${at + 1}行目。${name}にしか無い文です。\n`).join("");
  const ARRIVALS: Array<[string, string]> = [
    ["本文/番外a.txt", "本文/番外A.txt"],
    ["本文/番外A.txt", "本文/番外a.txt"],
    ["本文/番外b/話.txt", "本文/番外B/話.txt"],
    ["本文/番外ａ.txt", "本文/番外Ａ.txt"],
    ...(foldsMarks ? ([["本文/番外が.txt".normalize("NFC"), "本文/番外が.txt".normalize("NFD")]] as Array<[string, string]>) : []),
  ];
  for (const [mine, arriving] of few(ARRIVALS, 0, 2)) {
    for (const local of few(["何も直していない", "その話を直した", "2台で分かれ、選ぶ窓を閉じた"], 2)) {
      test(`${mine} がある所へ ${arriving} が届いても、手元の文を消さずに止まり、名前を変えると両方残る（${local}）`, async () => {
        send({ [mine]: LONG("手元の話") });
        await sync();
        send({ [arriving]: LONG("届いた話"), ...(local.startsWith("2台") ? { [EPISODE]: episode("もう1台の直し") } : {}) });
        let kept = LONG("手元の話");
        if (local === "その話を直した") two.here.write(mine, (kept = `${LONG("手元の話")}足した行。\n`));
        if (local.startsWith("2台")) two.here.write(EPISODE, episode("手元の直し"));

        for (let press = 1; press <= 2; press += 1) {
          const text = await sync();
          expectOnlyRename(text);
          expect(text).toContain("両方とも残ります");
          expect(two.here.exists(mine)).toBe(true);
          expect(two.here.read(mine)).toBe(kept);
          two.here.git("fetch", "-q");
          expect(textAt("origin/main", mine)).toBe(LONG("手元の話"));
          expect(textAt("origin/main", arriving)).toBe(LONG("届いた話"));
        }
        // 断った回が、使わない控えのブランチを残していない
        expect(two.here.git("branch", "--list", "backup/*").trim()).toBe("");

        // 知らせのとおりに、このパソコンの話（フォルダー）の名前を変える
        const renamed = mine.includes("/話") ? "本文/手元番外/話.txt" : "本文/手元番外.txt";
        const at = (name: string): string => nodePath.join(two.here.work, name.includes("/話") ? nodePath.dirname(name) : name);
        fs.renameSync(at(mine), at(renamed));
        expect(await sync("左", "左")).not.toMatch(FAILED);
        two.here.git("fetch", "-q");
        expect(two.here.read(renamed)).toBe(kept);
        expect(two.here.read(arriving)).toBe(LONG("届いた話"));
        expect(textAt("origin/main", renamed)).toBe(kept);
        expect(textAt("origin/main", arriving)).toBe(LONG("届いた話"));
      });
    }
  }

  test("手元の記録にも2つの名前が並んでしまった所へ届いた回は、「両方とも残ります」と言い、そのとおりになる", async () => {
    // Mac の git は、濁点を分けて書いた名前の話を記録するとき、1字で書いた名前でも足す
    send({ "本文/番外a.txt": LONG("手元の話") });
    await sync();
    const id = two.here.git("rev-parse", `HEAD:${two.inRepo("本文/番外a.txt")}`).trim();
    execFileSync("git", ["update-index", "-z", "--index-info"], { cwd: two.here.root, input: `100644 ${id}\t${two.inRepo("本文/番外A.txt")}\0` });
    two.here.git("commit", "-qm", "手元の記録");
    send({ "本文/番外A.txt": LONG("届いた話") });

    const text = await sync();
    expectOnlyRename(text);
    expect(text).toContain("両方とも残ります");
    expect(text).not.toContain("表示されなくなることがあります");
    fs.renameSync(nodePath.join(two.here.work, "本文/番外a.txt"), nodePath.join(two.here.work, "本文/番外手元.txt"));
    expect(await sync()).not.toMatch(FAILED);
    expect(screen.quickPicks).toEqual([]);
    two.here.git("fetch", "-q");
    for (const [name, wanted] of [["本文/番外手元.txt", LONG("手元の話")], ["本文/番外A.txt", LONG("届いた話")]]) {
      expect(two.here.read(name)).toBe(wanted);
      expect(textAt("origin/main", name)).toBe(wanted);
    }
  });

  test("まだ記録していない新しい話と、大小だけ違う名前が届いても、手元の文を消さない", async () => {
    two.here.write("本文/番外a.txt", LONG("手元の話"));
    send({ "本文/番外A.txt": LONG("届いた話") });
    for (let press = 1; press <= 2; press += 1) {
      expect(await sync()).toContain("まったく別の名前");
      expect(two.here.read("本文/番外a.txt")).toBe(LONG("手元の話"));
      two.here.git("fetch", "-q");
      expect(textAt("origin/main", "本文/番外A.txt")).toBe(LONG("届いた話"));
    }
  });

  /*
    **同じ文で2つ並んだ話が、もう1台で直って届く回**（受付 T0113）。ディスクの上では1つの話なので、話1つとして比べる。
    Mac の git は、濁点を2字で書いた名前の話を1回同期するだけで、この並びを作る（受付 T0119）。止めると、もう1台で
    話を直すたびに止まり続ける
  */
  const ALIKE: Array<[string, string, string, Record<string, string>]> = [
    ["英字の大小", "本文/番外A.txt", "本文/番外a.txt", {}],
    ["フォルダー", "本文/番外B/話.txt", "本文/番外b/話.txt", {}],
    ["全角の大小", "本文/番外Ａ.txt", "本文/番外ａ.txt", { "core.fscache": "false" }],
    ...(foldsMarks ? ([["濁点", "本文/番外が.txt".normalize("NFC"), "本文/番外が.txt".normalize("NFD"), {}]] as Array<[string, string, string, Record<string, string>]>) : []),
  ];
  const [WAS, NEW, OTHER_NEW] = [LONG("並んだ話"), `${LONG("並んだ話")}もう1台で足した行。\n`, `${LONG("並んだ話")}もう片方に足した行。\n`];
  const LOCALS = ["元のまま", "別の話を直した", "2台で分かれた"];
  for (const [label, one, other, config] of few(ALIKE, 0)) {
    const ready = async (local: string, arrived: Record<string, string | undefined>): Promise<void> => {
      for (const [name, value] of Object.entries(config)) two.here.git("config", name, value);
      send({ [one]: WAS, [other]: WAS });
      await sync();
      if (Object.keys(arrived).length > 0) send(arrived);
      if (local !== "元のまま") two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
      if (local === "2台で分かれた") {
        two.here.git("add", "--", two.inRepo(OTHER_EPISODE));
        two.here.git("commit", "-qm", "手元の記録");
      }
    };
    const expectBoth = (wanted: string): void => {
      two.here.git("fetch", "-q");
      for (const name of [one, other]) {
        expect(two.here.read(name)).toBe(wanted);
        expect(textAt("origin/main", name)).toBe(wanted);
      }
      expect(two.here.read(OTHER_EPISODE)).toBe(textAt("origin/main", OTHER_EPISODE));
      expect(two.here.git("rev-parse", "HEAD")).toBe(two.here.git("rev-parse", "origin/main"));
    };
    // 手元の形の総当たりは2組だけ（全部の組で回すと数分延びる。2027-01-02 に全部の組で通ることは見た）
    for (const local of label === "英字の大小" || label === "濁点" ? few(LOCALS, 2) : ["別の話を直した"]) {
      test.each([
        ["1つ目だけが", { [one]: NEW }],
        ["2つ目だけが", { [other]: NEW }],
        ["両方が同じ文に", { [one]: NEW, [other]: NEW }],
      ])(`同じ文で2つ並んだ話の、%s直って届いたら、止めずに取り込む（${label}・手元は${local}）`, async (_what, arrived) => {
        await ready(local, arrived);
        expect(await sync()).not.toMatch(FAILED);
        expect(two.here.read(one)).toBe(NEW);
        expect(await sync()).not.toMatch(FAILED);
        expect(screen.quickPicks).toEqual([]);
        expectBoth(NEW);
      });

      test(`同じ文で2つ並んだ話の、両方が違う文に直って届いたら、どちらも捨てずに止まる（${label}・手元は${local}）`, async () => {
        await ready(local, { [one]: NEW, [other]: OTHER_NEW });
        for (let press = 1; press <= 2; press += 1) {
          expectOnlyRename(await sync());
          expect(two.here.read(one)).toBe(WAS);
          two.here.git("fetch", "-q");
          expect(textAt("origin/main", one)).toBe(NEW);
          expect(textAt("origin/main", other)).toBe(OTHER_NEW);
        }
      });

      test(`同じ文で2つ並んだ話の、片方が消え、残るほうが直って届いたら、直った話が残る（${label}・手元は${local}）`, async () => {
        await ready(local, { [one]: undefined, [other]: NEW });
        expect(await sync()).not.toMatch(FAILED);
        expect(await sync()).not.toMatch(FAILED);
        two.here.git("fetch", "-q");
        expect(two.here.read(other)).toBe(NEW);
        const names = recorded(two.here, "origin/main");
        expect(names.length).toBeGreaterThan(0);
        for (const name of names) expect(textAt("origin/main", name)).toBe(NEW);
      });
    }

    /*
      前のバージョンの Mac は、濁点を2字で書いた名前の話を、1字の名前でも足して送る（受付 T0119）。こちらには
      「もう片方の名前が、同じ文で新しく届く」形になる
    */
    for (const local of few(["元のまま", "その話を直した", "2台で分かれた"], 1)) {
      test.each([
        ["同じ文で", { [other]: WAS }, WAS],
        ["両方が同じ新しい文で", { [one]: NEW, [other]: NEW }, NEW],
      ])(`もう片方の名前が、%s新しく届いたら、止めずに両方へそろえる（${label}・手元は${local}）`, async (how, arrived, text) => {
        for (const [name, value] of Object.entries(config)) two.here.git("config", name, value);
        send({ [one]: WAS });
        await sync();
        send(arrived as Record<string, string>);
        if (local === "その話を直した") two.here.write(one, MINE);
        if (local === "2台で分かれた") {
          two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
          two.here.git("add", "--", two.inRepo(OTHER_EPISODE));
          two.here.git("commit", "-qm", "手元の記録");
        }
        const first = await sync();
        if (local === "その話を直した" && how !== "同じ文で") {
          // 両方で直しているので、止まるか訊くか。手元の文は捨てない
          expect(two.here.read(one)).toBe(MINE);
          return;
        }
        expect(first).not.toMatch(FAILED);
        expect(await sync()).not.toMatch(FAILED);
        expect(screen.quickPicks).toEqual([]);
        expectBoth(local === "その話を直した" ? MINE : (text as string));
      });
    }

    test(`新しく届いた名前へ文を割り当てる前に切れても、次の同期で「消した」と記録しない（${label}）`, async () => {
      for (const [name, value] of Object.entries(config)) two.here.git("config", name, value);
      send({ [one]: WAS });
      await sync();
      send({ [other]: WAS });
      two.here.git("fetch", "-q");
      await markDropped(two.here.root, runGit);
      expect((await forwardWithoutArrivals(two.here.root, [two.inRepo(other)], "origin/main", runGit, 30_000)).code).toBe(0);
      expect(await sync()).not.toMatch(FAILED);
      expect(screen.quickPicks).toEqual([]);
      two.here.git("fetch", "-q");
      for (const name of [one, other]) expect(textAt("origin/main", name)).toBe(WAS);
      expect(two.here.read(one)).toBe(WAS);
    });

    test.each(["1つ目", "2つ目"])(`手元でもその話を直しているときに、%sだけが直って届いたら、どちらの文も捨てない（${label}）`, async (which) => {
      const name = which === "1つ目" ? one : other;
      await ready("元のまま", { [name]: NEW });
      two.here.write(one, MINE);
      for (let press = 1; press <= 2; press += 1) {
        // 窓を閉じた（選ばなかった）回も含む
        await sync();
        expect(two.here.read(one)).toBe(MINE);
        two.here.git("fetch", "-q");
        expect(textAt("origin/main", name)).toBe(NEW);
      }
    });

    test(`2台で分かれ、ほかの話の食い違いが一緒にある回は、選ぶ窓を閉じると元へ戻り、選べば両方に届く（${label}）`, async () => {
      await ready("元のまま", { [one]: NEW, [EPISODE]: episode("もう1台の直し") });
      two.here.write(EPISODE, episode("手元の直し"));
      await sync();
      expect(two.here.read(one)).toBe(WAS);
      expect(two.here.read(EPISODE)).toBe(episode("手元の直し"));
      expect(two.here.git("status", "--porcelain")).toBe("");
      expect(await sync("左", "左")).not.toMatch(FAILED);
      expect(await sync()).not.toMatch(FAILED);
      expectBoth(NEW);
    });

    test(`同じ文で2つ並んだ話を手元で直しても、止まらず、ほかの話と一緒に届く（${label}）`, async () => {
      await ready("元のまま", {});
      two.here.write(one, MINE);
      two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
      for (let press = 1; press <= 2; press += 1) expect(await sync()).not.toMatch(FAILED);
      two.here.git("fetch", "-q");
      expect(two.here.read(one)).toBe(MINE);
      expect([one, other].map((name) => textAt("origin/main", name))).toContain(MINE);
      expect(textAt("origin/main", OTHER_EPISODE)).toBe("手元で直した別の話。\n");
    });

    test(`取り込んだあと、もう片方へ写す記録の前に、同じ側がまた直って届いても、止まらない（${label}）`, async () => {
      await ready("元のまま", { [one]: NEW });
      await sync();
      const again = `${NEW}さらに足した行。\n`;
      send({ [one]: again });
      expect(await sync()).not.toMatch(FAILED);
      expect(await sync()).not.toMatch(FAILED);
      expect(screen.quickPicks).toEqual([]);
      expectBoth(again);
    });
  }

  test("フォルダーの大小だけが違う2つの話で、断られて足し直す回も、学習した文字変換の記録を入れない", async () => {
    send({ "本文/番外B/話.txt": TEXT, "本文/番外b/話.txt": TEXT });
    await sync();
    two.here.write("本文/番外B/話.txt", MINE);
    two.here.write(".aiwriter/ime/a.jsonl", "{}\n");
    const added: string[] = [];
    const done = await commitAll(two.here.root, "記録", async (args, ...rest) => {
      if (args[0] !== "add") return runGit(args, ...rest);
      added.push(args.join(" "));
      // 本物の git は、断る回と、片方だけを足して通る回がある（同じ手順で揺れる。2027-01-02）。断る回を必ず通す
      return added.length === 1
        ? { code: 128, stdout: "", stderr: "fatal: will not add file alias '話.txt' ('話.txt' already exists in index)" }
        : runGit(args, ...rest);
    });
    expect(done.ok).toBe(true);
    // 1回目が断られ、足し直している
    expect(added).toHaveLength(2);
    expect(two.here.git("ls-tree", "-r", "--name-only", "HEAD")).not.toContain(".aiwriter/ime");
  });

  test("フォルダーの大小だけが違う2つの話を手元で直しても、git が断る回も片方だけ足す回も、止まらずに文が届く", async () => {
    const [one, other] = ["本文/番外B/話.txt", "本文/番外b/話.txt"];
    send({ [one]: TEXT, [other]: TEXT });
    await sync();
    two.here.write(one, MINE);
    two.here.write(".aiwriter/ime/a.jsonl", "{}\n");
    for (let press = 1; press <= 2; press += 1) expect(await sync()).not.toMatch(FAILED);
    two.here.git("fetch", "-q");
    expect(two.here.read(one)).toBe(MINE);
    expect([one, other].map((name) => textAt("origin/main", name))).toContain(MINE);
    expect(two.here.git("ls-tree", "-r", "--name-only", "origin/main")).not.toContain(".aiwriter/ime");
  });

  test("違う文で2つ並んだ話の片方だけが直って届いた回は、もう片方の文を書き換えずに止まる", async () => {
    send({ "本文/番外A.txt": TEXT, "本文/番外a.txt": OTHER_TEXT });
    await sync();
    const shown = two.here.read("本文/番外a.txt");
    send({ "本文/番外A.txt": NEW });
    for (let press = 1; press <= 2; press += 1) {
      expect(await sync()).toContain("まったく別の名前");
      expect(two.here.read("本文/番外a.txt")).toBe(shown);
      two.here.git("fetch", "-q");
      expect(textAt("origin/main", "本文/番外a.txt")).toBe(OTHER_TEXT);
      expect(textAt("origin/main", "本文/番外A.txt")).toBe(NEW);
    }
  });

  for (const changed of [false, true]) {
    test(`2台で分かれ、片方が別の名前に変わって届いた回は、訊かずに両方残す（${changed ? "文も直した" : "名前だけ"}）`, async () => {
      const body = LONG("並んだ話");
      const arrived = changed ? `${body}足した行。\n` : body;
      send({ "本文/番外A.txt": body, "本文/番外a.txt": body });
      await sync();
      send({ "本文/番外A.txt": undefined, "本文/別名.txt": arrived });
      two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
      two.here.git("add", "--", two.inRepo(OTHER_EPISODE));
      two.here.git("commit", "-qm", "手元の記録");

      const text = await sync();
      expect(screen.quickPicks).toEqual([]);
      expect(text).not.toMatch(FAILED);
      two.here.git("fetch", "-q");
      for (const [name, wanted] of [["本文/番外a.txt", body], ["本文/別名.txt", arrived]]) {
        expect(two.here.read(name)).toBe(wanted);
        expect(textAt("origin/main", name)).toBe(wanted);
      }
      expect(two.here.git("status", "--porcelain").trim()).toBe("");
    });
  }

  const commitHere = (): void => {
    two.here.git("add", "--", two.inRepo(OTHER_EPISODE));
    two.here.git("commit", "-qm", "手元の記録");
  };

  for (const gone of few(["本文/番外AB.txt", "本文/番外ab.txt"], 0)) {
    for (const apart of [false, true]) {
      test(`3つ並んだ名前の1つだけが消えて届いても、話は残る（${gone}・${apart ? "2台で分かれた" : "早送り"}）`, async () => {
        const all = ["本文/番外AB.txt", "本文/番外Ab.txt", "本文/番外ab.txt"];
        send(Object.fromEntries(all.map((name) => [name, TEXT])));
        await sync();
        send({ [gone]: undefined });
        if (apart) {
          two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
          commitHere();
        }
        expect(await sync()).not.toMatch(FAILED);
        await sync();
        expect(two.here.read(gone)).toBe(TEXT);
        two.here.git("fetch", "-q");
        expect(recorded(two.here, "origin/main").sort()).toEqual(all.filter((name) => name !== gone).sort());
        expect(two.here.git("status", "--porcelain").trim()).toBe("");
      });
    }
  }

  for (const pick of ["左", "右"]) {
    test(`手元で足したよく似た話を「もう1台が消した」と訊かない（訊かれたら${pick}を選ぶ）`, async () => {
      const added = `${LONG("並んだ話")}足した行。\n`;
      send({ "本文/番外A.txt": LONG("並んだ話"), "本文/番外a.txt": LONG("並んだ話") });
      await sync();
      two.here.write("本文/新しい話.txt", added);
      two.here.git("add", "--", two.inRepo("本文/新しい話.txt"));
      two.here.git("commit", "-qm", "新しい話");
      send({ "本文/番外A.txt": undefined });

      const text = await sync(pick);
      expect(screen.quickPicks).toEqual([]);
      expect(text).not.toMatch(FAILED);
      two.here.git("fetch", "-q");
      for (const [name, wanted] of [["本文/番外a.txt", LONG("並んだ話")], ["本文/新しい話.txt", added]]) {
        expect(two.here.read(name)).toBe(wanted);
        expect(textAt("origin/main", name)).toBe(wanted);
      }
      expect(recorded(two.here, "origin/main")).toEqual(["本文/番外a.txt"]);
      expect(two.here.git("status", "--porcelain").trim()).toBe("");
    });
  }

  for (const edited of [false, true]) {
    test(`手元で足したよく似た話と、もう1台の名前の変更が重なっても、訊かずに全部残る（${edited ? "文も直した" : "名前だけ"}）`, async () => {
      const body = LONG("並んだ話");
      const wanted: Array<[string, string]> = [
        ["本文/番外a.txt", body],
        ["本文/新しい話.txt", `${body}手元で足した行。\n`],
        ["本文/別名.txt", edited ? `もう1台で足した行。\n${body}` : body],
      ];
      send({ "本文/番外A.txt": body, "本文/番外a.txt": body });
      await sync();
      two.here.write(...wanted[1]);
      two.here.git("add", "--", two.inRepo("本文/新しい話.txt"));
      two.here.git("commit", "-qm", "新しい話");
      send({ "本文/番外A.txt": undefined, "本文/別名.txt": wanted[2][1] });

      expect(await sync("左")).not.toMatch(FAILED);
      expect(screen.quickPicks).toEqual([]);
      two.here.git("fetch", "-q");
      for (const [name, text] of wanted) {
        expect(two.here.read(name)).toBe(text);
        expect(textAt("origin/main", name)).toBe(text);
      }
      expect(two.here.git("status", "--porcelain").trim()).toBe("");
    });
  }

  const ledger = (...posts: Array<[string, string]>): string =>
    `${JSON.stringify(
      {
        schemaVersion: "1",
        sites: [],
        siteProfiles: [],
        posts: posts.map(([episodePath, siteEpisodeId]) => ({ episodePath, site: "narou", postedAt: "2026-12-01T09:00:00.000Z", siteEpisodeId })),
        rankings: [],
        readerStats: [],
      },
      null,
      2
    )}\n`;
  for (const renamed of [false, true]) {
    test(`2台で分かれ、投稿の記録も届いた回は、印が残った話に付いたまま（${renamed ? "名前の変更" : "削除"}）`, async () => {
      const body = LONG("並んだ話");
      const [A, a] = ["本文/番外A.txt", "本文/番外a.txt"];
      send({ [A]: body, [a]: body, [POSTING]: ledger([A, "11"], [a, "22"]) });
      await sync();
      two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
      commitHere();
      const after = renamed ? ledger(["本文/別名.txt", "11"], [a, "22"]) : ledger([a, "22"]);
      send({ [A]: undefined, [POSTING]: after, ...(renamed ? { "本文/別名.txt": body } : {}) });

      expect(await sync("左")).not.toMatch(FAILED);
      expect(screen.quickPicks).toEqual([]);
      two.here.git("fetch", "-q");
      expect(two.here.read(POSTING)).toBe(after);
      expect(textAt("origin/main", POSTING)).toBe(after);
      expect(two.here.read(a)).toBe(body);
    });
  }

  test("手元で2つとも同じに直し、もう1台が片方の名前を変えた回も、訊かずに両方へ直しが入る", async () => {
    const body = LONG("並んだ話");
    const edited = `${body}足した行。\n`;
    const both = ["本文/番外A.txt", "本文/番外a.txt"];
    send(Object.fromEntries(both.map((name) => [name, body])));
    await sync();
    two.here.write("本文/番外a.txt", edited);
    const id = two.here.git("hash-object", "-w", "--no-filters", two.inRepo("本文/番外a.txt")).trim();
    execFileSync("git", ["update-index", "-z", "--index-info"], {
      cwd: two.here.root,
      input: both.map((name) => `100644 ${id}\t${two.inRepo(name)}\0`).join(""),
    });
    two.here.git("commit", "-qm", "手元の直し");
    send({ "本文/番外A.txt": undefined, "本文/別名.txt": body });

    const text = await sync("左");
    expect(screen.quickPicks).toEqual([]);
    expect(text).not.toMatch(FAILED);
    two.here.git("fetch", "-q");
    for (const name of ["本文/番外a.txt", "本文/別名.txt"]) {
      expect(two.here.read(name)).toBe(edited);
      expect(textAt("origin/main", name)).toBe(edited);
    }
  });

  test("合わせる git が途中で切れても、次の同期で「消した」と訊かない", async () => {
    const body = LONG("並んだ話");
    send({ "本文/番外A.txt": body, "本文/番外a.txt": body });
    await sync();
    send({ "本文/番外A.txt": undefined, "本文/別名.txt": body });
    two.here.write(OTHER_EPISODE, "手元で直した別の話。\n");
    commitHere();

    let first = 0;
    const cut: typeof runGit = async (args, ...rest) =>
      args.includes("merge") && first++ === 0 ? { code: -1, stdout: "", stderr: "timeout" } : runGit(args, ...rest);
    await syncWith(cut, "左");
    await sync("左");
    expect(screen.quickPicks).toEqual([]);
    two.here.git("fetch", "-q");
    for (const name of ["本文/番外a.txt", "本文/別名.txt"]) {
      expect(two.here.read(name)).toBe(body);
      expect(textAt("origin/main", name)).toBe(body);
    }
  });

  for (const line of few(["まっすぐ", "分かれた"], 1)) {
    for (const [how, record] of [
      ["ほかの話だけの記録", () => two.here.git("commit", "-qm", "作者の記録", "--", two.inRepo(OTHER_EPISODE))],
      ["復元の前の自動保存", () => commitAll(two.here.work, "復元の前に自動保存", runGit, { acceptDeleted: "all", acceptMarkers: true })],
    ] as const) {
      test(`合わせる git が途中で切れ、次の同期の前に${how}が入っても、「消した」と訊かない（${line}）`, async () => {
        const body = LONG("並んだ話");
        send({ "本文/番外A.txt": body, "本文/番外a.txt": body });
        await sync();
        send({ "本文/番外A.txt": undefined, "本文/別名.txt": `${body}もう1台の直し。\n` });
        if (line === "分かれた") {
          two.here.write(EPISODE, episode("手元の直し"));
          two.here.git("add", "--", two.inRepo(EPISODE));
          two.here.git("commit", "-qm", "手元の記録");
        }
        let first = 0;
        const cut: typeof runGit = async (args, ...rest) =>
          args.includes("merge") && first++ === 0 ? { code: -1, stdout: "", stderr: "timeout" } : runGit(args, ...rest);
        await syncWith(cut, "左");
        expect(first).toBeGreaterThan(0);
        two.here.write(OTHER_EPISODE, "切れたあとに直した別の話。\n");
        await record();

        await sync("左");
        expect(screen.quickPicks).toEqual([]);
        two.here.git("fetch", "-q");
        expect(textAt("origin/main", "本文/番外a.txt")).toBe(body);
        expect(textAt("origin/main", "本文/別名.txt")).toBe(`${body}もう1台の直し。\n`);
        expect(two.here.read("本文/番外a.txt")).toBe(body);
        expect(two.here.git("status", "--porcelain").trim()).toBe("");
        expect(two.here.git("for-each-ref", "refs/novelai").trim()).toBe("");
      });
    }
  }

  /*
    **残した形**（受付 T0113）。切れたあと、次の同期より前に作者が git で全部を記録すると、外した名前は「消した」と
    記録に入る。索引を戻しても、ふつうの改名を片づける所がもう一度外すので、戻せない。**黙って消えないこと**
    （訊く・右なら両方残る・左でも履歴から［復元］で戻る）だけを見張る
  */
  for (const line of few(["まっすぐ", "分かれた"], 1)) {
    for (const pick of ["左", "右"]) {
      test(`合わせる git が途中で切れ、次の同期の前に全部の記録が入った回は、黙って消さずに訊く（${line}・${pick}を選ぶ）`, async () => {
        const body = LONG("並んだ話");
        const edited = `${body}もう1台の直し。\n`;
        send({ "本文/番外A.txt": body, "本文/番外a.txt": body });
        await sync();
        send({ "本文/番外A.txt": undefined, "本文/別名.txt": edited });
        if (line === "分かれた") {
          two.here.write(EPISODE, episode("手元の直し"));
          two.here.git("add", "--", two.inRepo(EPISODE));
          two.here.git("commit", "-qm", "手元の記録");
        }
        let first = 0;
        const cut: typeof runGit = async (args, ...rest) =>
          args.includes("merge") && first++ === 0 ? { code: -1, stdout: "", stderr: "timeout" } : runGit(args, ...rest);
        await syncWith(cut, "左");
        expect(first).toBeGreaterThan(0);
        two.here.write(OTHER_EPISODE, "切れたあとに直した別の話。\n");
        two.here.git("add", "-A");
        two.here.git("commit", "-qm", "作者の記録");

        await sync(pick);
        expect(screen.quickPicks.some((one) => JSON.stringify(one).includes("別名"))).toBe(true);
        two.here.git("fetch", "-q");
        expect(two.here.read("本文/番外a.txt")).toBe(body);
        expect(textAt("origin/main", "本文/番外a.txt")).toBe(body);
        expect(two.here.exists("本文/別名.txt")).toBe(pick === "右");
        if (pick === "右") {
          expect(textAt("origin/main", "本文/別名.txt")).toBe(edited);
          return;
        }
        // 左を選んだあとも、［復元］の一覧にある前の記録から戻せる
        const before = (await listCommits(two.here.work, undefined, runGit)).find((one) => one.subject === "もう1台の記録");
        expect(before).toBeDefined();
        const plan = await planRestore(two.here.work, before!.id, runGit);
        expect((await restoreToCommit(two.here.work, before!.id, plan, runGit)).ok).toBe(true);
        expect(two.here.read("本文/別名.txt")).toBe(edited);
        expect(two.here.read("本文/番外a.txt")).toBe(body);
      });
    }
  }

  test("ほかの話の食い違いが一緒にある回は、何にも触らずに止まり、案内のとおりに名前を変えると進む", async () => {
    const body = LONG("並んだ話");
    send({ "本文/番外A.txt": body, "本文/番外a.txt": body });
    await sync();
    two.here.write(EPISODE, episode("手元の直し"));
    two.here.git("add", "--", two.inRepo(EPISODE));
    two.here.git("commit", "-qm", "手元の直し");
    send({ "本文/番外A.txt": undefined, "本文/別名.txt": body, [EPISODE]: episode("もう1台の直し") });
    const head = two.here.git("rev-parse", "HEAD");
    for (let press = 1; press <= 2; press += 1) {
      expectOnlyRename(await sync("左", "左"));
      expect(screen.quickPicks).toEqual([]);
      expect(two.here.git("rev-parse", "HEAD")).toBe(head);
      expect(two.here.git("status", "--porcelain").trim()).toBe("");
      expect(two.here.git("branch", "--list", "backup/*").trim()).toBe("");
      expect(two.here.read("本文/番外a.txt")).toBe(body);
    }
    fs.renameSync(nodePath.join(two.here.work, "本文/番外a.txt"), nodePath.join(two.here.work, "本文/番外手元.txt"));
    expect(await sync("左", "左", "左")).not.toMatch(FAILED);
    two.here.git("fetch", "-q");
    expect(two.here.read("本文/番外手元.txt")).toBe(body);
    expect(textAt("origin/main", "本文/番外手元.txt")).toBe(body);
    expect(two.here.read(EPISODE)).toBe(episode("手元の直し"));
  });

  test("自動で合わせる道が食い違いで止まるたびに、控えのブランチを残さない", async () => {
    send({ "本文/番外A.txt": TEXT, "本文/番外a.txt": TEXT });
    await sync();
    send({ "本文/番外A.txt": undefined, [EPISODE]: episode("もう1台の直し") });
    two.here.write(EPISODE, episode("手元の直し"));
    two.here.git("add", "--", two.inRepo(EPISODE));
    two.here.git("commit", "-qm", "手元の直し");
    two.here.git("fetch", "-q");
    const head = two.here.git("rev-parse", "HEAD");
    for (let round = 0; round < 2; round += 1) {
      const folded = await foldDivergence(
        { registry: { list: () => two.works } as unknown as WorkRegistry, run: runGit },
        { root: two.here.root, label: "作品B", upstream: "origin/main" },
        { automatic: true, authorChoice: "stop" }
      );
      expect(folded.ok).toBe(false);
      expect(two.here.git("branch", "--list", "backup/*").trim()).toBe("");
      expect(two.here.git("rev-parse", "HEAD")).toBe(head);
      expect(two.here.read("本文/番外a.txt")).toBe(TEXT);
    }
  });

  test("名前で止まった置き場の隣で、本当に分かれた置き場のボタンは残る", async () => {
    const next = template.copy();
    try {
      send({ "本文/番外a.txt": LONG("手元の話") });
      await sync();
      send({ "本文/番外A.txt": LONG("届いた話"), [EPISODE]: episode("もう1台の直し") });
      two.here.write(EPISODE, episode("手元の直し"));
      next.there.write(EPISODE, episode("隣のもう1台の直し"));
      next.there.git("commit", "-qam", "隣のもう1台の直し");
      next.there.git("push", "-q", "origin", "HEAD:main");
      next.here.write(EPISODE, episode("隣の手元の直し"));

      const works = [...two.works, ...next.works.map((work) => ({ ...work, id: `隣-${work.id}` }))];
      screen.reset();
      screen.answers.push("同期する", "次へ", "どちらを残すか選ぶ");
      await syncAllWorks({
        registry: { list: () => works } as unknown as WorkRegistry,
        monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
        run: runGit,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.text()).toContain("まったく別の名前");
      const opened = screen.executed.find((one) => one.command === "novelai.resolveDivergence");
      expect((opened?.args[0] as { work: { id: string } } | undefined)?.work.id).toContain("隣-");
    } finally {
      fs.rmSync(nodePath.dirname(next.here.root), { recursive: true, force: true });
    }
  });

  test("合流を先に計算できない古い git では、違いを合わせられなければ戻して止まり、案内のとおりに名前を変えると進む", async () => {
    const other = LONG("別の話");
    two.there.git("fetch", "-q");
    send({ "本文/番外A.txt": LONG("並んだ話"), "本文/番外a.txt": LONG("並んだ話"), "本文/前の名前.txt": other });
    await sync();
    two.here.write("本文/前の名前.txt", `${other}手元で足した行。\n`);
    two.here.git("commit", "-qam", "手元の直し");
    send({ "本文/番外A.txt": undefined, "本文/前の名前.txt": undefined, "本文/後の名前.txt": other });

    const old: typeof runGit = async (args, ...rest) =>
      args.includes("merge-tree") && args.includes("--write-tree")
        ? { code: 129, stdout: "", stderr: "usage: git merge-tree <base-tree> <branch1> <branch2>" }
        : runGit(args, ...rest);
    const head = two.here.git("rev-parse", "HEAD");
    expectOnlyRename(await syncWith(old));
    expect(screen.quickPicks).toEqual([]);
    expect(two.here.git("rev-parse", "HEAD")).toBe(head);
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
    expect(two.here.read("本文/番外a.txt")).toBe(LONG("並んだ話"));

    const at = (name: string): string => nodePath.join(two.here.work, name);
    fs.renameSync(at("本文/番外a.txt"), at("本文/番外手元.txt"));
    expect(await syncWith(old, "左", "左")).not.toMatch(FAILED);
    two.here.git("fetch", "-q");
    for (const [name, wanted] of [["本文/番外手元.txt", LONG("並んだ話")], ["本文/後の名前.txt", `${other}手元で足した行。\n`]]) {
      expect(two.here.read(name)).toBe(wanted);
      expect(textAt("origin/main", name)).toBe(wanted);
    }
  });

  const RENAMES: Array<[string, string]> = [
    ["本文/番外a.txt", "本文/番外A.txt"],
    ["本文/番外A.txt", "本文/番外a.txt"],
    ["本文/番外b/話.txt", "本文/番外B/話.txt"],
  ];
  for (const [from, to] of few(RENAMES, 2)) {
    for (const who of ["もう1台が改名し、手元が直した", "手元が改名し、もう1台が直した"]) {
      test(`大小だけのふつうの改名と直しが重なっても、止めずに1つの話にまとめる（${from} → ${to}・${who}）`, async () => {
        const body = LONG("ふつうの話");
        const edited = `${body}足した行。\n`;
        send({ [from]: body });
        await sync();
        if (who.startsWith("もう1台が改名")) {
          send({ [from]: undefined, [to]: body });
          two.here.write(from, edited);
        } else {
          send({ [from]: edited });
          two.here.git("-c", "core.ignorecase=false", "mv", two.inRepo(from.includes("/話") ? nodePath.posix.dirname(from) : from), two.inRepo("本文/移す途中"));
          two.here.git("-c", "core.ignorecase=false", "mv", two.inRepo("本文/移す途中"), two.inRepo(to.includes("/話") ? nodePath.posix.dirname(to) : to));
          two.here.git("commit", "-qm", "手元の改名");
        }
        await sync();
        await sync();
        expect(screen.text()).not.toContain("まったく別の名前");
        expect(two.here.read(to)).toBe(edited);
        two.here.git("fetch", "-q");
        expect(recorded(two.here, "origin/main")).toEqual([to]);
        expect(textAt("origin/main", to)).toBe(edited);
      });
    }
  }

});
