import { describe, expect, test } from "vitest";
import { mergePostingLedgers, type PostingTrees } from "../../../src/core/postingLedgerMerge";
import type { PostingRecord } from "../../../src/models/posting";

/**
 * 作者が外した「投稿済み」が、2台の合わせで戻らないか（設計書6.68.11）。
 *
 * まとめて付けた印は、日時もサイトも同じで番号が無い。残っている隣の話の印を「同じ1回の投稿」と読むと、
 * 外した印がもう1台から戻り、未公開の話が投稿済みのままになる
 */
const PATH = "設定/投稿状態.json";
const file = (n: number): string => `本文/第${n}話.txt`;
type Post = Partial<PostingRecord> & { episodePath: string };
const ledger = (posts: Post[]): string =>
  JSON.stringify({
    schemaVersion: "1",
    sites: [{ site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/my/works/1177354054/episodes/new" }],
    posts: posts.map((post) => ({ site: "kakuyomu", ...post })),
  });
const BULK = "2026-11-02T00:00:00.000Z";
const bulk = (n: number): Post => ({ episodePath: file(n), postedAt: BULK, importedBaseline: true });
const real = (n: number, at: number = n): Post => ({ episodePath: file(at), postedAt: `2026-11-1${n}T00:00:00.000Z`, siteEpisodeId: `9${n}` });

const tree = (count: number, skip = 0): Map<string, string> =>
  new Map(Array.from({ length: count }, (_, at) => [file(at + 1), [1, 2, 3, 4].map((line) => `${at + 1 + skip}話めの${line}行目の文です。`).join("\n")]));

async function merged(base: Post[], ours: Post[], theirs: Post[], trees: Partial<PostingTrees> = {}): Promise<string[]> {
  const same = tree(6);
  const text = await mergePostingLedgers(
    { path: PATH, base: ledger(base), ours: ledger(ours), theirs: ledger(theirs) },
    { base: same, ours: same, theirs: same, merged: same, read: async (oid) => oid, ...trees }
  );
  const posts = (JSON.parse(text ?? "{}") as { posts: PostingRecord[] }).posts;
  return posts.map((post) => `${/\d+/u.exec(post.episodePath)?.[0]}${post.siteEpisodeId ? `#${post.siteEpisodeId}` : ""}`).sort();
}

describe("外した「投稿済み」は、2台の合わせで戻らない", () => {
  const all = [1, 2, 3, 4].map(bulk);
  test.each(["この PC", "もう1台"])("まとめて付けた印を%sで外し、もう片方は別の話を投稿した", async (who) => {
    const [off, posted] = [all.slice(0, 2), [...all, real(5)]];
    const [ours, theirs] = who === "この PC" ? [off, posted] : [posted, off];
    expect(await merged(all, ours, theirs)).toEqual(["1", "2", "5#95"]);
  });

  test("投稿した印（番号つき）を外し、もう片方は別の話を投稿した", async () => {
    const was = [real(1), real(2), real(3)];
    expect(await merged(was, [real(1), real(2)], [...was, real(4)])).toEqual(["1#91", "2#92", "4#94"]);
  });

  test("もう片方が前に1話差し込んでいても、外した話の印だけが無くなる（まとめて付けた印は、どの話の物か言えないので残す）", async () => {
    const [before, after] = [tree(4), new Map([[file(1), "差し込んだ新しい話の文です。\n二行目です。"], ...[...tree(4).values()].map((body, at): [string, string] => [file(at + 2), body])])];
    const trees = { base: before, ours: before, theirs: after, merged: after };
    const was = [1, 2, 3, 4].map((n) => real(n));
    // こちらで第4話の印を外した。合わせた並びでは第5話
    expect(await merged(was, was.slice(0, 3), [1, 2, 3, 4].map((n) => real(n, n + 1)), trees)).toEqual(["2#91", "3#92", "4#93"]);
    expect(await merged(all, all.slice(0, 3), all.map((_, at) => bulk(at + 2)), trees)).toEqual(["2", "3", "4", "5"]);
  });

  test("話ごと消しただけなら、残した話の印は外さない", async () => {
    const [full, less] = [tree(4), tree(3)];
    expect(await merged(all, all.slice(0, 3), [...all, real(5)], { base: full, ours: less, theirs: full, merged: full })).toContain("4");
  });
});
