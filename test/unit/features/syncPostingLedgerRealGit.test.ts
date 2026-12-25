import { beforeEach, describe, expect, test, vi } from "vitest";
import { readIncomingOverlap, runGit } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import {
  PLACE_SHAPES,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type Machine,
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
 * 話数で呼ぶ作品で、2台とも投稿の記録や話の並びを変えてから［保存・同期］したとき（設計書5.5.18）を、
 * **本物の git で**終わりの状態まで見る。見るのは1つ：**印と番号が、本当に出した話に付いていること。**
 *
 * 前は、ぶつかれば選ばなかった側の印が落ち、git が黙って合わせた回は印が別の話に付いた。どちらも、
 * 公開済みの話が「まだ」に見えて、2本目を出させる。
 */
const screen = useRealFilesAndScreen();
const POSTING = "設定/投稿状態.json";
const fileOf = (n: number): string => `本文/第${n}話.txt`;
/** 話の名札ごとの中身。どの行も話ごとに違う（似ていると git が行で混ぜる） */
const bodyOf = (name: string): string =>
  [1, 2, 3, 4, 5, 6].map((n) => `${name}の話の${n}行目。${name}だけが知っている出来事を書いた文です。\n`).join("");
/** サイトの話の番号。話の名札から決まるので、別の話に付いていれば分かる */
const idOf = (name: string): string => String(name.codePointAt(0));

/** 1台の中の作品：話の並びと、出した話 */
interface Story {
  names: string[];
  posted: string[];
}
const START: Story = { names: ["甲", "乙", "丙", "丁", "戊"], posted: ["甲", "乙"] };
const insert = (from: Story, at: number, name: string): Story => ({
  ...from,
  names: [...from.names.slice(0, at - 1), name, ...from.names.slice(at - 1)],
});
const publish = (from: Story, ...names: string[]): Story => ({ ...from, posted: [...from.posted, ...names] });
const when = (name: string): string => `2026-12-0${"甲乙丙丁戊新別".indexOf(name) + 1}T09:00:00.000Z`;

/** 製品が置く形（話を差し込むと、記録の話の道もずれる） */
const filesOf = (story: Story): Record<string, string> => ({
  ...Object.fromEntries(story.names.map((name, at) => [fileOf(at + 1), bodyOf(name)])),
  [POSTING]: `${JSON.stringify(
    {
      schemaVersion: "1",
      sites: [{ site: "narou", newEpisodeUrl: "https://syosetu.com/draftepisode/input/ncode/1234567/" }],
      siteProfiles: [],
      posts: story.names.flatMap((name, at) =>
        story.posted.includes(name)
          ? [{ episodePath: fileOf(at + 1), site: "narou", postedAt: when(name), siteEpisodeId: idOf(name) }]
          : []
      ),
      rankings: [],
      readerStats: [],
    },
    null,
    2
  )}\n`,
});

type Post = { episodePath: string; siteEpisodeId?: string; answeredAlone?: boolean };
const postsOn = (machine: Machine): Post[] => (JSON.parse(machine.read(POSTING)) as { posts: Post[] }).posts;
/** 印の付いた話 → 番号。話は、いまファイルに入っている文で見分ける */
const marks = (machine: Machine): string[] =>
  postsOn(machine)
    .map((post) => {
      const name = machine.exists(post.episodePath) ? machine.read(post.episodePath).slice(0, 1) : "（無い話）";
      return `${name}：${post.siteEpisodeId ?? "番号なし"}${post.answeredAlone ? "（次の話では訊く）" : ""}`;
    })
    .sort();
const right = (...names: string[]): string[] => names.map((name) => `${name}：${idOf(name)}`).sort();

describe.each(PLACE_SHAPES)("2台で投稿の記録と話の並びを変えたあとの［保存・同期］（%s・本物の git）", { timeout: 300_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
    two.sendFromThere(filesOf(START), "はじめ");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
  }, 300_000);

  const sync = () =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });

  const cases: Array<[string, Story, Story, string[]]> = [
    ["2台がそれぞれ別の話を投稿した", publish(START, "丙"), publish(START, "丁"), ["甲", "乙", "丙", "丁"]],
    ["もう1台が記録の前へ差し込み、こちらが投稿した", publish(START, "丙"), insert(START, 2, "新"), ["甲", "乙", "丙"]],
    ["こちらが記録の前へ差し込み、もう1台が投稿した", insert(START, 2, "新"), publish(START, "丙"), ["甲", "乙", "丙"]],
    ["もう1台が記録の無い所へ差し込み、こちらが投稿した", publish(START, "丙", "丁"), insert(START, 4, "新"), ["甲", "乙", "丙", "丁"]],
    ["こちらが記録の無い所へ差し込み、もう1台が投稿した", insert(START, 4, "新"), publish(START, "丙", "丁"), ["甲", "乙", "丙", "丁"]],
  ];

  test.each(cases)("%s：訊かれずに、どの印も出した話に付く", async (_, here, there, posted) => {
    two.sendFromThere(filesOf(there));
    for (const [file, text] of Object.entries(filesOf(here))) two.here.write(file, text);
    // 記録済みの形（合流になる）
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "こちらの記録");
    await sync();

    expect(screen.quickPicks, "選ぶ窓が出ました").toEqual([]);
    expect(marks(two.here)).toEqual(right(...posted));
    expect(two.remoteText(POSTING)).toBe(two.here.read(POSTING));
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
  });

  test.each(cases)("%s（こちらはまだ記録していない）：訊かれずに、どの印も出した話に付く", async (_, here, there, posted) => {
    two.sendFromThere(filesOf(there));
    for (const [file, text] of Object.entries(filesOf(here))) two.here.write(file, text);
    await sync();

    expect(screen.quickPicks, "選ぶ窓が出ました").toEqual([]);
    expect(marks(two.here)).toEqual(right(...posted));
    expect(two.remoteText(POSTING)).toBe(two.here.read(POSTING));
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
  });

  test("git を直に使って合流し、記録の片方を選んだまま止まっていても、［保存・同期］でどの印も出した話に付く", async () => {
    two.sendFromThere(filesOf(insert(publish(START, "丁"), 2, "新")));
    for (const [file, text] of Object.entries(filesOf(publish(START, "丙")))) two.here.write(file, text);
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "こちらの記録");
    await runGit(["merge", "--no-commit", "origin/main"], two.here.root, 30_000);
    await runGit(["checkout", "--ours", "--", two.inRepo(POSTING)], two.here.root, 30_000);
    two.here.git("add", "-A");
    await sync();

    expect(marks(two.here)).toEqual(right("甲", "乙", "丙", "丁"));
    expect(two.remoteText(POSTING)).toBe(two.here.read(POSTING));
  });

  test("合流の途中で［投稿しました］を押した分も残る", async () => {
    two.sendFromThere(filesOf(insert(START, 4, "新")));
    for (const [file, text] of Object.entries(filesOf(publish(START, "丙")))) two.here.write(file, text);
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "こちらの記録");
    await runGit(["merge", "--no-commit", "origin/main"], two.here.root, 30_000);
    // 合わせ終わった並びは、甲・乙・丙・新・丁・戊
    const book = JSON.parse(two.here.read(POSTING)) as { posts: unknown[] };
    book.posts.push({ episodePath: fileOf(4), site: "narou", postedAt: when("新"), siteEpisodeId: idOf("新") });
    two.here.write(POSTING, JSON.stringify(book, null, 2));
    await sync();

    expect(marks(two.here)).toEqual(right("甲", "乙", "丙", "新"));
    expect(two.remoteText(POSTING)).toBe(two.here.read(POSTING));
  });

  /** 合流を手で始めて、記録の前で止める */
  const stopHalfway = async (here: Story, there: Story): Promise<void> => {
    two.sendFromThere(filesOf(there));
    for (const [file, text] of Object.entries(filesOf(here))) two.here.write(file, text);
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "こちらの記録");
    await runGit(["merge", "--no-commit", "origin/main"], two.here.root, 30_000);
  };

  test("合流の途中で書いた順位・作品情報・番号も残る", async () => {
    await stopHalfway(publish(START, "丙"), insert(START, 3, "新"));
    const book = JSON.parse(two.here.read(POSTING)) as Record<string, unknown[]>;
    book.rankings.push({ site: "narou", recordedAt: "2026-12-09T09:00:00.000Z", board: "日間", rank: 3 });
    two.here.write(POSTING, JSON.stringify(book, null, 2));
    await sync();

    expect(marks(two.here)).toEqual(right("甲", "乙", "丙"));
    expect((JSON.parse(two.here.read(POSTING)) as { rankings: unknown[] }).rankings).toHaveLength(1);
    expect(two.remoteText(POSTING)).toBe(two.here.read(POSTING));
  });

  test("合流の途中でこのパソコンが話を差し込んでも、番号は出した話に付く", async () => {
    await stopHalfway(publish(START, "丙"), insert(START, 4, "新"));
    // 合わせ終わった並び（甲乙丙新丁戊）の2へ差し込む
    const halfway: Story = { names: ["甲", "乙", "丙", "新", "丁", "戊"], posted: ["甲", "乙", "丙"] };
    for (const [file, text] of Object.entries(filesOf(insert(halfway, 2, "別")))) two.here.write(file, text);
    await sync();
    expect(marks(two.here)).toEqual(right("甲", "乙", "丙"));
  });

  test.each<[string, boolean]>([
    ["このパソコン", true],
    ["もう1台", false],
  ])("%sが初めて投稿を記録し、もう片方が差し込んだ", async (_, mine) => {
    // 記録のファイルそのものが、まだ無い作品
    two.sendFromThere({ [POSTING]: undefined }, "記録を始める前");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    const first = filesOf(publish({ ...START, posted: [] }, "甲", "乙", "丙"));
    const { [POSTING]: _none, ...moved } = filesOf(insert(START, 2, "新"));
    two.sendFromThere(mine ? moved : first);
    for (const [file, text] of Object.entries(mine ? first : moved)) two.here.write(file, text);
    await sync();
    expect(screen.quickPicks, "選ぶ窓が出ました").toEqual([]);
    expect(marks(two.here)).toEqual(right("甲", "乙", "丙"));
  });

  test("末尾の話の前へ差し込んで、その末尾の話も直した：番号は別の話に付かない", async () => {
    const there = filesOf(insert(START, 5, "新"));
    there[fileOf(6)] += "書き足した文。\n";
    two.sendFromThere(there);
    for (const [file, text] of Object.entries(filesOf(publish(START, "戊")))) two.here.write(file, text);
    await sync();
    expect(marks(two.here).filter((one) => one.startsWith("新") && !one.includes("番号なし"))).toEqual([]);
    expect(postsOn(two.here).every((one) => one.answeredAlone)).toBe(true);
  });

  /** 20行の話。直しは行の頭から数えて当てる */
  const long = (name: string, edited = 0, how: "少し" | "全部" = "少し"): string =>
    Array.from({ length: 20 }, (_, at) => {
      if (at >= edited) return `${name}の${at + 1}行目に、${name}だけが知っている出来事を書いた。\n`;
      return how === "少し"
        ? `${name}の${at + 1}行目に、${name}だけが知っている出来事を書き直した。\n`
        : `直しの${at + 1}行目は、${name}${at}をまるごと別の文にした。\n`;
    }).join("");
  const longFiles = (names: string[]): Record<string, string | undefined> => ({
    ...Object.fromEntries(names.map((name, at) => [fileOf(at + 1), long(name)])),
    [POSTING]: filesOf(START)[POSTING],
  });
  const FOUR = ["甲", "乙", "丙", "丁"];
  /** 分かれる前＝甲乙が済み。こちらは丁を投稿し、もう1台は直しただけ */
  const edits: Array<[string, Record<string, string>]> = [
    ["丁を25%直し、次の話を書いた", { [fileOf(4)]: long("丁", 5, "全部"), [fileOf(5)]: long("戊") }],
    ["丁を40%直し、丙も少し直した", { [fileOf(4)]: long("丁", 8, "全部"), [fileOf(3)]: long("丙", 2) }],
    ["全部の話を40%ずつ直した", Object.fromEntries(FOUR.map((name, at) => [fileOf(at + 1), long(name, 8, "全部")]))],
    ["丁だけを80%直した", { [fileOf(4)]: long("丁", 16, "全部") }],
    ["丁の全部の行を少しずつ直した", { [fileOf(4)]: long("丁", 20) }],
  ];
  test.each(edits)("もう1台が%s：訊かれずに、番号も印の強さも残る", async (_, there) => {
    two.sendFromThere({ ...longFiles(FOUR), [fileOf(5)]: undefined }, "長い話");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere(there);
    two.here.write(POSTING, filesOf(publish(START, "丁"))[POSTING]);
    await sync();
    expect(screen.quickPicks, "選ぶ窓が出ました").toEqual([]);
    expect(postsOn(two.here).map((one) => [one.episodePath, one.siteEpisodeId, one.answeredAlone])).toEqual(
      [["甲", 1], ["乙", 2], ["丁", 4]].map(([name, at]) => [fileOf(at as number), idOf(name as string), undefined])
    );
    expect(two.remoteText(POSTING)).toBe(two.here.read(POSTING));
  });

  test("1段落だけの話の1字を直した：番号が残る", async () => {
    const one = (word: string): string => `丁の朝は早い。まだ暗いうちに起きて、井戸の水を${word}、それから長い手紙を書き始めるのが、丁の毎日の決まりだった。`;
    two.sendFromThere({ [fileOf(4)]: one("汲み"), [fileOf(5)]: undefined }, "短い話");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere({ [fileOf(4)]: one("くみ") });
    two.here.write(POSTING, filesOf(publish(START, "丁"))[POSTING]);
    await sync();
    expect(postsOn(two.here).at(-1)).toMatchObject({ episodePath: fileOf(4), siteEpisodeId: idOf("丁") });
    expect(postsOn(two.here).some((each) => each.answeredAlone)).toBe(false);
  });

  test("同じフォルダーに4MBを越えるファイルがあっても、［保存・同期］が通る", async () => {
    two.sendFromThere({ "本文/全文.txt": "とても長い全文の1行です。\n".repeat(150_000) }, "大きいファイル");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere(filesOf(insert(START, 2, "新")));
    for (const [file, text] of Object.entries(filesOf(publish(START, "丙")))) two.here.write(file, text);
    await sync();
    expect(marks(two.here)).toEqual(right("甲", "乙", "丙"));
    expect(two.remoteText(POSTING)).toBe(two.here.read(POSTING));
  });

  test("合流の途中で届いた番号は、話の名前が動く回でも、出した話に付く", async () => {
    const { posted: _p, ...rest } = START;
    const here = JSON.parse(filesOf({ ...rest, posted: ["甲", "乙", "丙"] })[POSTING]) as { posts: Post[] };
    delete here.posts[2].siteEpisodeId;
    two.sendFromThere(filesOf(insert(START, 3, "新")));
    two.here.write(POSTING, JSON.stringify(here, null, 2));
    two.here.git("add", "-A");
    two.here.git("commit", "-qm", "こちらの記録");
    await runGit(["merge", "--no-commit", "origin/main"], two.here.root, 30_000);
    const book = JSON.parse(two.here.read(POSTING)) as { posts: Post[] };
    book.posts[2].siteEpisodeId = idOf("丙");
    two.here.write(POSTING, JSON.stringify(book, null, 2));
    await sync();
    expect(marks(two.here)).toEqual(right("甲", "乙", "丙"));
  });

  test("Shift_JIS の原稿でも、差し込まれた話を追う", async () => {
    // 「あ」〜「お」の並びだけの行（UTF-8 として読むと、どの話も同じ字に化ける）
    const kana = (seed: number): Buffer =>
      Buffer.concat(Array.from({ length: 20 }, (_, row) =>
        Buffer.concat([...Array.from({ length: 12 }, (_, at) => Buffer.from([0x82, 0xa0 + ((seed * 7 + row * 5 + at * at * seed) % 60)])), Buffer.from([0x81, 0x42, 0x0a])])
      ));
    const sjis = (seeds: number[]): Record<string, string | Buffer> => Object.fromEntries(seeds.map((seed, at) => [fileOf(at + 1), kana(seed)]));
    two.sendFromThere(sjis([1, 2, 3, 4, 5]) as Record<string, string>, "古い原稿");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    two.sendFromThere({ ...sjis([1, 9, 2, 3, 4, 5]), [POSTING]: filesOf(insert(START, 2, "新"))[POSTING] } as Record<string, string>);
    two.here.write(POSTING, filesOf(publish(START, "丁"))[POSTING]);
    await sync();
    expect(postsOn(two.here).map((one) => [one.episodePath, one.siteEpisodeId, one.answeredAlone])).toEqual(
      [["甲", 1], ["乙", 3], ["丁", 5]].map(([name, at]) => [fileOf(at as number), idOf(name as string), undefined])
    );
  });

  test("git から話の中身を読めなければ、合わせずに元へ戻す（印を消したまま送らない）", async () => {
    two.sendFromThere(filesOf(insert(START, 2, "新")));
    for (const [file, text] of Object.entries(filesOf(publish(START, "丙")))) two.here.write(file, text);
    let reads = 0;
    const flaky: typeof runGit = async (args, cwd, timeout, options) =>
      args[0] === "cat-file" && ++reads > 3 ? { code: -1, stdout: "", stderr: "時間切れ" } : runGit(args, cwd, timeout, options);
    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: flaky,
    });
    expect(marks(two.here)).toEqual(right("甲", "乙", "丙"));
    expect(two.here.git("ls-files", "-u").trim()).toBe("");
    expect((JSON.parse(two.remoteText(POSTING)) as { posts: Post[] }).posts).toHaveLength(2);
  });

  test("受け取るだけの口は、話を直しただけ・順位を書いただけでは断らない。差し込みなら断る", async () => {
    const edited = filesOf(START);
    edited[fileOf(3)] += "書き足した文。\n";
    edited[fileOf(4)] += "書き足した文。\n";
    two.sendFromThere({ ...edited, "設定/メモ.md": "メモ\n" });
    two.here.write(POSTING, filesOf(publish(START, "丙"))[POSTING]);
    expect(await readIncomingOverlap(two.here.root, "origin/main", runGit)).toEqual([]);
    two.sendFromThere(filesOf(insert(START, 4, "新")));
    expect(await readIncomingOverlap(two.here.root, "origin/main", runGit)).toEqual([two.inRepo(POSTING)]);
    const book = JSON.parse(filesOf(START)[POSTING]) as { rankings: unknown[] };
    book.rankings.push({ site: "narou", recordedAt: "2026-12-09T09:00:00.000Z", board: "日間", rank: 3 });
    two.here.write(POSTING, `${JSON.stringify(book, null, 2)}\n`);
    expect(await readIncomingOverlap(two.here.root, "origin/main", runGit)).toEqual([]);
  });

  test("受け取るだけの口は、次の話やメモを足しただけでは断らない（どちらの向きでも）", async () => {
    const next = { [fileOf(6)]: bodyOf("新"), "メモ/案.md": "案\n" };
    two.sendFromThere(next);
    two.here.write(POSTING, filesOf(publish(START, "丙"))[POSTING]);
    expect(await readIncomingOverlap(two.here.root, "origin/main", runGit)).toEqual([]);
  });
  test("受け取るだけの口は、手元で次の話を書き、もう1台が投稿しただけでは断らない", async () => {
    two.sendFromThere({ [POSTING]: filesOf(publish(START, "丙"))[POSTING] });
    two.here.write(fileOf(6), bodyOf("新"));
    expect(await readIncomingOverlap(two.here.root, "origin/main", runGit)).toEqual([]);
  });

  test.each(["資料/設定/投稿状態.json", "投稿状態.json"])("設定の置き場が違う作品（%s）でも、早送りの前に差し込みに気づく", async (place) => {
    two.sendFromThere({ [POSTING]: undefined, [place]: filesOf(START)[POSTING], ".aiwriter/config.json": "{}\n" }, "置き場を変えた");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    const { [POSTING]: _ledger, ...stories } = filesOf(insert(START, 4, "新"));
    two.sendFromThere(stories);
    two.here.write(place, filesOf(publish(START, "丁"))[POSTING]);
    expect(await readIncomingOverlap(two.here.root, "origin/main", runGit)).toEqual([two.inRepo(place)]);
  });
});
