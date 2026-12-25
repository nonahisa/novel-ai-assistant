import { beforeEach, describe, expect, test, vi } from "vitest";
import { runGit } from "../../../src/core/git";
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

describe.each(PLACE_SHAPES)("2台で投稿の記録と話の並びを変えたあとの［保存・同期］（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
    two.sendFromThere(filesOf(START), "はじめ");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
  }, 60_000);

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
});
