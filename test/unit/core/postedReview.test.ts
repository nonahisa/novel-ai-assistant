import { describe, expect, test } from "vitest";
import {
  applyReview,
  reviewRows,
  storiesShifted,
  suggestedMoves,
  undoReview,
  type ReviewChoice,
  type ReviewFiles,
  type ReviewStory,
} from "../../../src/core/postedReview";
import { postingDoubt, type PostingPlace } from "../../../src/core/postingDoubt";
import { mergePostingLedgers } from "../../../src/core/postingLedgerMerge";
import { postingNotationTextHash, postingTextHashes } from "../../../src/core/postingBodyHash";
import {
  checkedSiteEpisodeIdFor,
  emptyPostingLedger,
  isPosted,
  parsePostingLedger,
  revisionNeed,
  withPost,
  withRevision,
  type PostingLedger,
  type PostingRecord,
} from "../../../src/models/posting";

const SITE = "kakuyomu";
const NOW = "2027-01-01T00:00:00.000Z";
const file = (n: number): string => `本文/第${n}話.txt`;
const story = (n: number, body = `${n}話めの本文です。`): ReviewStory => ({
  target: { episodePath: file(n) },
  label: `第${n}話`,
  hashes: postingTextHashes(null, body),
});
const places = (count: number): PostingPlace[] => Array.from({ length: count }, (_, at) => ({ path: file(at + 1), chapter: at + 1, collected: false }));
/** 第 `at` 話の名前に付いた印。投稿したのは `of` 話めの本文 */
const post = (at: number, of = at, extra: Partial<PostingRecord> = {}): PostingRecord => ({
  episodePath: file(at),
  site: SITE,
  postedAt: `2026-12-1${of}T00:00:00.000Z`,
  bodyHash: postingNotationTextHash(null, `${of}話めの本文です。`),
  siteEpisodeId: `90${of}`,
  siteEpisodeIdChecked: `90${of}`,
  ...extra,
});
const ledgerOf = (...posts: PostingRecord[]): PostingLedger => ({
  ...emptyPostingLedger(),
  sites: [{ site: SITE, newEpisodeUrl: "https://kakuyomu.jp/my/works/1/episodes/new" }],
  posts,
});
const choice = (part: Partial<ReviewChoice>): ReviewChoice => ({ remove: [], add: [], move: [], ...part });
const marks = (ledger: PostingLedger): string[] => ledger.posts.map((one) => `${/\d+/u.exec(one.episodePath)?.[0]}:${one.siteEpisodeId ?? "-"}`).sort();

describe("投稿済みの見直し：別の話に付いた印を見つける", () => {
  test("1話差し込んだあとに1つずつずれた印は、全部を1つ後ろへ移す案になる", () => {
    // 前に1話差し込んで第2〜4話になったのに、印は第1〜3話のまま
    const stories = [story(1, "差し込んだ話です。"), story(2, "1話めの本文です。"), story(3, "2話めの本文です。"), story(4, "3話めの本文です。")];
    const ledger = ledgerOf(post(1), post(2), post(3));
    const rows = reviewRows(ledger, SITE, stories);
    expect(rows.map((row) => row.sameAs?.label)).toEqual(["第2話", "第3話", "第4話", undefined]);
    const moves = suggestedMoves(rows, stories);
    const { ledger: next } = applyReview(ledger, SITE, choice({ move: moves }), NOW);
    expect(marks(next)).toEqual(["2:901", "3:902", "4:903"]);
    expect(isPosted(next, file(1), SITE)).toBe(false);
    for (const one of stories.slice(1)) expect(revisionNeed(next, one.target, SITE, one.hashes!)).toBe("same");
  });

  test("投稿のあとに直した話・同じ中身が2つある話・まとめて付けた印には、案を出さない", () => {
    const stories = [story(1, "投稿のあとに直した本文です。"), story(2, "同じ下書き"), story(3, "同じ下書き"), story(4)];
    const twin = { bodyHash: postingNotationTextHash(null, "同じ下書き") };
    const baseline = { importedBaseline: true, bodyHash: undefined };
    const rows = reviewRows(ledgerOf(post(1), post(4, 4, twin), post(2, 2, baseline)), SITE, stories);
    expect(rows.every((row) => row.sameAs === undefined)).toBe(true);
  });

  test("出し直した本文が自分の話と同じなら、別の話の印とは言わない", () => {
    const stories = [story(1, "直した本文です。"), story(2, "1話めの本文です。")];
    const ledger = withRevision(ledgerOf(post(1)), file(1), SITE, NOW, postingNotationTextHash(null, "直した本文です。"));
    expect(reviewRows(ledger, SITE, stories)[0].sameAs).toBeUndefined();
  });

  test("行き先に別の印が残っている・読めない話があるときは、移す案にしない", () => {
    const stories = [story(1, "2話めの本文です。"), story(2, "投稿のあとに直した本文です。"), story(3)];
    const busy = reviewRows(ledgerOf(post(3, 2), post(1, 9)), SITE, stories);
    expect(busy.find((row) => row.label === "第3話")?.sameAs?.label).toBe("第1話");
    expect(suggestedMoves(busy, stories)).toEqual([]);
    const { hashes: _unread, ...unread } = story(2);
    expect(reviewRows(ledgerOf(post(3, 2)), SITE, [stories[0], unread, stories[2]]).every((row) => !row.sameAs)).toBe(true);
  });
});

describe("投稿済みの見直し：付け外し", () => {
  test("外すと、番号と出し直しの記録も無くなり、ほかのサイトの印には触らない", () => {
    const other = { ...post(2), site: "narou" as const };
    const ledger = withRevision({ ...ledgerOf(post(1), post(2)), posts: [post(1), post(2), other] }, file(2), SITE, NOW, "v3:" + "0".repeat(64));
    const { ledger: next } = applyReview(ledger, SITE, choice({ remove: [file(2)] }), NOW);
    expect(next.posts).toEqual([post(1), other]);
    expect(next.revisions).toEqual([]);
    expect(ledger.posts).toHaveLength(3);
  });

  test("付けた印は「その話は出した」としか言わない。次の話は、まだ訊かれる", () => {
    const { ledger: next } = applyReview(ledgerOf(post(1)), SITE, choice({ add: [{ episodePath: file(2) }] }), NOW);
    expect(postingDoubt(next, { episodePath: file(2) }, SITE, places(4))).toBe("none");
    expect(postingDoubt(next, { episodePath: file(3) }, SITE, places(4))).toBe("unsure");
  });

  test("移した番号は、題と照らし直すまで、編集画面を直に開くのに使わない", () => {
    const stories = [story(1, "差し込んだ話です。"), story(2, "1話めの本文です。")];
    const ledger = ledgerOf(post(1));
    expect(checkedSiteEpisodeIdFor(ledger, file(1), SITE)).toBe("901");
    const move = suggestedMoves(reviewRows(ledger, SITE, stories), stories);
    const { ledger: next } = applyReview(ledger, SITE, choice({ move }), NOW);
    expect(next.posts[0]).toMatchObject({ episodePath: file(2), siteEpisodeId: "901" });
    expect(checkedSiteEpisodeIdFor(next, file(2), SITE)).toBeUndefined();
  });

  test("合本：ファイル全体の印は1行で出し、外すと話ごとの行になる", () => {
    const book = "本文/全話.txt";
    const parts: ReviewStory[] = [1, 2].map((n) => ({ ...story(n), target: { episodePath: book, chapter: n, order: n } }));
    const ledger = ledgerOf(post(1, 1, { episodePath: book, bodyHash: undefined, importedBaseline: true }));
    const [row, ...rest] = reviewRows(ledger, SITE, parts);
    expect([row.whole, row.label, rest.length]).toEqual([true, "全話.txt（全話）", 0]);
    const { ledger: next } = applyReview(ledger, SITE, choice({ remove: [row.key] }), NOW);
    expect(reviewRows(next, SITE, parts).map((one) => [one.label, one.record])).toEqual([["第1話", undefined], ["第2話", undefined]]);
    const added = applyReview(next, SITE, choice({ add: [parts[0].target] }), NOW).ledger;
    expect(added.posts[0]).toMatchObject({ episodePath: book, chapter: 1, answeredAlone: true });
    expect(isPosted(added, parts[1].target, SITE)).toBe(false);
  });

  test("いまの原稿に無い話を指す印も出し、外せる", () => {
    const ledger = ledgerOf(post(1), post(9));
    const rows = reviewRows(ledger, SITE, [story(1)]);
    expect(rows.map((row) => [row.label, row.missing])).toEqual([["第1話", false], ["第9話.txt", true]]);
    expect(marks(applyReview(ledger, SITE, choice({ remove: [rows[1].key] }), NOW).ledger)).toEqual(["1:901"]);
  });

  test("見直したあとの台帳は、読み直しても同じ", () => {
    const { ledger: next } = applyReview(withPost(ledgerOf(post(1)), file(3), SITE, NOW), SITE, choice({ remove: [file(1)], add: [{ episodePath: file(2) }] }), NOW);
    expect(parsePostingLedger(JSON.parse(JSON.stringify(next))).posts).toEqual(next.posts);
  });
});

describe("投稿済みの見直し：元に戻す", () => {
  const stories = [story(1, "差し込んだ話です。"), story(2, "1話めの本文です。"), story(3), story(4)];
  const before = withRevision(ledgerOf(post(1), post(3), post(4)), file(3), SITE, "2026-12-20T00:00:00.000Z", "v3:" + "a".repeat(64));
  const move = suggestedMoves(reviewRows(before, SITE, stories), stories);
  const done = applyReview(before, SITE, choice({ remove: [file(3)], add: [{ episodePath: file(1) }], move }), NOW);

  test("番号・出し直しの記録まで、前と同じになる", () => {
    const back = undoReview(done.ledger, done.change);
    const sorted = (ledger?: PostingLedger) => [...(ledger?.posts ?? [])].sort((a, b) => (a.episodePath < b.episodePath ? -1 : 1));
    expect(sorted(back)).toEqual(sorted(before));
    expect(back?.revisions).toEqual(before.revisions);
  });

  test("見直しのあとに別の話を投稿していても、戻せる。その記録は残る", () => {
    const later = withPost(done.ledger, file(5), SITE, NOW);
    expect(isPosted(undoReview(later, done.change)!, file(5), SITE)).toBe(true);
  });

  test("外した話をもう一度投稿した・付けた印が変わったときは、戻さない", () => {
    expect(undoReview(withPost(done.ledger, file(3), SITE, NOW), done.change)).toBeUndefined();
    expect(undoReview(withPost(done.ledger, file(1), SITE, "2027-01-02T00:00:00.000Z"), done.change)).toBeUndefined();
  });

  test("話の並びが動いていれば戻さない。直しただけ・後ろに足しただけなら戻せる", () => {
    const files: ReviewFiles = Object.fromEntries([1, 2, 3, 4].map((n) => [file(n), `中身${n}`]));
    expect(storiesShifted(files, files, done.change)).toBe(false);
    expect(storiesShifted(files, { ...files, [file(3)]: "直した", [file(5)]: "新しい" }, done.change)).toBe(false);
    expect(storiesShifted(files, { [file(1)]: "新しい", [file(2)]: "中身1", [file(3)]: "中身2", [file(4)]: "中身3", [file(5)]: "中身4" }, done.change)).toBe(true);
    expect(storiesShifted(files, { ...files, [file(1)]: "中身2", [file(2)]: "中身1" }, done.change)).toBe(true);
    const { [file(3)]: _gone, ...less } = files;
    expect(storiesShifted(files, less, done.change)).toBe(true);
  });
});

test("移したあとに2台で合わせても、間違った印は戻らない", async () => {
  const stories = [story(1, "差し込んだ話です。"), story(2, "1話めの本文です。"), story(3, "2話めの本文です。"), story(4, "4話めの本文です。")];
  const was = ledgerOf(post(1), post(2));
  const move = suggestedMoves(reviewRows(was, SITE, stories), stories);
  const { ledger: ours } = applyReview(was, SITE, choice({ move }), NOW);
  const theirs = withPost(was, file(4), SITE, NOW);
  const tree = new Map([1, 2, 3, 4].map((n) => [file(n), `${n}番目のファイルの中身です。${n}つめの文が続きます。`]));
  for (const [a, b] of [[ours, theirs], [theirs, ours]]) {
    const text = await mergePostingLedgers(
      { path: "設定/投稿状態.json", base: JSON.stringify(was), ours: JSON.stringify(a), theirs: JSON.stringify(b) },
      { base: tree, ours: tree, theirs: tree, merged: tree, read: async (oid) => oid }
    );
    expect(marks(parsePostingLedger(JSON.parse(text!)))).toEqual(["2:901", "3:902", "4:-"]);
  }
});
