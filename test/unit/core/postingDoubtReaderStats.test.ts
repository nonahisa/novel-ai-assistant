import { describe, expect, test } from "vitest";
import { postingDoubt, type PostingPlace } from "../../../src/core/postingDoubt";
import {
  emptyPostingLedger,
  type PostingLedger,
  type PostingRecord,
  type PostingSiteId,
  type ReaderStatsRecord,
} from "../../../src/models/posting";

/**
 * 読者の反応が、記録より先の話まで届いているとき（設計書6.68.3 の7）。公開済みの話を、訊かずに新しい話として
 * 案内していた（作者の記録 2027-01-01。記録は第1話だけ・反応は17話まで）。
 */
const places = (count: number, ...others: string[]): PostingPlace[] => [
  ...Array.from({ length: count }, (_, i) => ({ path: `本文/第${i + 1}話.txt`, chapter: i + 1, collected: false })),
  ...others.map((name) => ({ path: `本文/${name}.txt`, chapter: null, collected: false })),
];
const upTo = (last: number): number[] => Array.from({ length: last }, (_, i) => i + 1);
const day = (n: number): string => `2026-12-${String(n).padStart(2, "0")}T00:00:00.000Z`;
/** まとめて付けた「投稿済み」 */
const line = (...names: (number | string)[]): PostingRecord[] =>
  names.map((name) => ({
    episodePath: typeof name === "number" ? `本文/第${name}話.txt` : `本文/${name}.txt`,
    site: "kakuyomu",
    postedAt: day(1),
    importedBaseline: true,
  }));
/** ［投稿しました］の記録 */
const real = (chapter: number, on: number): PostingRecord => ({
  episodePath: `本文/第${chapter}話.txt`,
  site: "kakuyomu",
  postedAt: day(on),
});
const stats = (episodes: readonly (number | undefined)[], on = 10, extra: Partial<ReaderStatsRecord> = {}): ReaderStatsRecord[] =>
  episodes.map((episode) => ({
    site: "kakuyomu",
    readAt: day(on),
    scope: "episode",
    ...(episode === undefined ? {} : { episode }),
    metrics: { pv: 3 },
    source: "helper",
    ...extra,
  }));
const doubt = (
  posts: PostingRecord[],
  readerStats: ReaderStatsRecord[],
  chapter: number,
  list = places(30),
  site: PostingSiteId = "kakuyomu"
) => {
  const ledger: PostingLedger = {
    ...emptyPostingLedger(),
    sites: [{ site, newEpisodeUrl: "https://kakuyomu.jp/my/works/1/episodes/new" }],
    posts,
    readerStats,
  };
  return postingDoubt(ledger, { episodePath: `本文/第${chapter}話.txt` }, site, list);
};

describe("反応が、出す話まで届いていれば訊く", () => {
  test("記録は第1話だけ、反応は17話まで", () => {
    expect(doubt(line(1), stats(upTo(17)), 2)).toBe("unsure");
  });
  test("話のほかのページ（登場人物紹介）にも記録があり、記録の件数だけは足りている", () => {
    expect(doubt(line(1, "登場人物紹介"), stats([1, 2]), 2, places(5, "登場人物紹介"))).toBe("unsure");
  });
  test("アクセス数の2ページ目だけを取った（51〜100話）", () => {
    expect(doubt(line(...upTo(50)), stats(upTo(100).slice(50)), 51, places(100))).toBe("unsure");
  });
  test("新しい話から並ぶ別々の日の反応を合わせて数える", () => {
    expect(doubt(line(1), [...stats([1], 3), ...stats([2], 4)], 2)).toBe("unsure");
  });
  test("バックアップの反応は、0でない話だけを公開済みとみる", () => {
    expect(doubt(line(1), stats([1, 2], 10, { source: "backup" }), 2)).toBe("unsure");
    expect(doubt(line(1), stats([1, 2], 10, { source: "backup", metrics: { pv: 0 } }), 2)).toBe("none");
  });
});

describe("今までどおり訊かない", () => {
  test.each<[string, ReaderStatsRecord[]]>([
    ["反応が無い", []],
    ["反応が記録と同じ所まで", stats(upTo(5))],
    ["反応が古く、記録より手前まで", stats(upTo(3))],
    ["作品全体の反応だけ", stats([undefined], 10, { scope: "work" })],
    ["ほかのサイトの反応", stats(upTo(17), 10, { site: "alphapolis" })],
    ["どの話か分からない反応", stats([undefined, undefined, undefined, undefined, undefined, undefined])],
  ])("%s", (_name, readerStats) => {
    expect(doubt(line(...upTo(5)), readerStats, 6)).toBe("none");
  });
  test("わざと出していない話が手前にある（サイトの話数は飛び番）", () => {
    expect(doubt(line(1, 2, 4, 5), stats([1, 2, 4, 5]), 6)).toBe("none");
  });
  test("手元の話が第5話から始まる", () => {
    const from5 = places(20).slice(4);
    expect(doubt(line(5, 6, 7), stats([5, 6, 7]), 8, from5)).toBe("none");
  });
});

describe("サイトの話数が手元より多いまま続く（プロローグや、サイトから下げた話）", () => {
  // 第n話を出すと、サイトは n+extra 話になる
  test.each([
    [1, [6]],
    [3, [6]],
    // ずれが大きいと記録の抜けと見分けにくいので、続けて3話出すまで訊く
    [4, [6, 7, 8]],
    [40, [6, 7, 8]],
  ])("サイトが%i話多い作品で、出すたびに反応を取り直しても、毎話は訊かない", (extra, expected) => {
    const asked: number[] = [];
    let posts = line(...upTo(5));
    const readerStats = stats(upTo(5 + extra), 2);
    for (let chapter = 6; chapter <= 12; chapter++) {
      if (doubt(posts, readerStats, chapter) !== "none") asked.push(chapter);
      posts = [...posts, real(chapter, chapter * 2)];
      readerStats.push(...stats(upTo(chapter + extra), chapter * 2 + 1));
    }
    expect(asked).toEqual(expected);
  });
  test("いつものずれより先まで届いたら、また訊く", () => {
    const posts = [...line(...upTo(5)), real(6, 5)];
    expect(doubt(posts, [...stats(upTo(6), 2), ...stats(upTo(7), 6)], 7)).toBe("none");
    expect(doubt(posts, [...stats(upTo(6), 2), ...stats(upTo(8), 6)], 7)).toBe("unsure");
  });
  test("ずれが大きければ、前の話を投稿した記録があっても訊く（前のバージョンで訊かれずに出した回）", () => {
    expect(doubt([...line(1), real(2, 12)], stats(upTo(17)), 3)).toBe("unsure");
  });
});

test("合本の1話は、今までどおり", () => {
  const list: PostingPlace[] = [{ path: "本文/全話.txt", chapter: null, collected: true }];
  const ledger: PostingLedger = {
    ...emptyPostingLedger(),
    posts: [{ episodePath: "本文/全話.txt", site: "kakuyomu", postedAt: day(1), chapter: 1 }],
    readerStats: stats(upTo(17)),
  };
  expect(postingDoubt(ledger, { episodePath: "本文/全話.txt", chapter: 2, order: 2 }, "kakuyomu", list)).toBe("none");
});
