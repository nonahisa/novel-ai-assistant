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
 * 2台で別々の note の記事を取り込んだあとの［保存・同期］を、**本物の git で**終わりの状態まで見る
 * （設計書5.5.18）。決まりそのものは `core/ledgerListMerge.test.ts` が見る。前はどちらの文を残すかを
 * 訊き、選ばなかった側で取り込んだ記事の番号・公開日時・並びが消えた。
 */
const screen = useRealFilesAndScreen();
const POSTING = "設定/投稿状態.json";
const ARTICLES = "設定/note記事一覧.json";
const MAGAZINE = "マガジン/短編集.json";

const id = (digit: number): string => `n${String(digit).repeat(12)}`;
/** 記事ごとに、どの行も違う形にする（同じ行が残ると、git が行だけで合わせてしまう） */
const at = (digit: number): string => `2026-12-0${digit}T09:00:00.000Z`;
const json = (value: object): string => `${JSON.stringify(value, null, 2)}\n`;
/** その記事だけを順に取り込んだ機械のファイル */
const imported = (...digits: number[]): Record<string, string> => ({
  [POSTING]: json({
    schemaVersion: "1",
    sites: [],
    siteProfiles: [],
    posts: digits.map((digit) => ({ episodePath: `記事/題${digit}.md`, site: "note", postedAt: at(digit), siteEpisodeId: id(digit) })),
    rankings: [],
    readerStats: [],
  }),
  [ARTICLES]: json({
    schemaVersion: "1",
    account: "sample",
    articles: [...digits].reverse().map((digit) => ({ id: id(digit), title: `題${digit}`, publishedAt: at(digit), readAt: at(digit) })),
  }),
  [MAGAZINE]: json({
    schemaVersion: "1",
    id: "m111111111111",
    title: "短編集",
    readAt: at(Math.max(...digits)),
    items: digits.map((digit) => ({ kind: "note", id: id(digit), title: `題${digit}` })),
  }),
});

describe.each(PLACE_SHAPES)("2台で別々の note の記事を取り込んだとき（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 60_000);

  test.each<[string, number[]]>([
    ["前から記事がある作品", [1]],
    ["2台で別々に初めて取り込んだ作品", []],
  ])("%sで、番号・公開日時・並びが、訊かれずにどちらも残って届く", async (_, before) => {
    if (before.length > 0) {
      two.sendFromThere(imported(...before), "はじめ");
      two.here.git("merge", "-q", "--ff-only", "origin/main");
    }
    two.sendFromThere(imported(...before, 2));
    for (const [file, text] of Object.entries(imported(...before, 3))) two.here.write(file, text);
    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });

    expect(screen.quickPicks, "選ぶ窓が出ました").toEqual([]);
    const read = (file: string) => {
      expect(two.remoteText(file), file).toBe(two.here.read(file));
      return JSON.parse(two.here.read(file)) as Record<string, Array<Record<string, unknown>>>;
    };
    const wanted = [...before, 2, 3];
    const posts = read(POSTING).posts.map((post) => `${String(post.siteEpisodeId)} ${String(post.postedAt)}`).sort();
    expect(posts).toEqual(wanted.map((digit) => `${id(digit)} ${at(digit)}`));
    const articles = read(ARTICLES).articles.map((item) => `${String(item.id)} ${String(item.publishedAt)}`).sort();
    expect(articles).toEqual(wanted.map((digit) => `${id(digit)} ${at(digit)}`));
    expect(read(MAGAZINE).items.map((item) => item.id).sort()).toEqual(wanted.map(id));
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
  });
});
