import { describe, expect, test } from "vitest";
import { postingDoubt, postingGaps, type PostingPlace } from "../../../src/core/postingDoubt";
import { emptyPostingLedger, type PostingLedger, type PostingRecord } from "../../../src/models/posting";

/** 記録に無い話を「まだ出していない」と読んでよいか（設計書6.68.3 の7。作者の実機 2026-12-24） */
const place = (path: string, chapter: number | null, collected = false): PostingPlace => ({ path: `本文/${path}`, chapter, collected });
/** 一覧の並び。話数の読めない話は最後に来る */
const PLACES = [1, 2, 3, 4, 5].map((n) => place(`第${n}話.txt`, n)).concat(place("登場人物紹介.txt", null), place("エピローグ.txt", null));
const ledger = (...posts: (string | Partial<PostingRecord>)[]): PostingLedger => ({
  ...emptyPostingLedger(),
  sites: [{ site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/my/works/1/episodes/new" }],
  posts: posts.map((post) => ({
    site: "kakuyomu" as const,
    postedAt: "2026-10-01T00:00:00.000Z",
    ...(typeof post === "string" ? { episodePath: `本文/${post}` } : { episodePath: "本文/全話.txt", ...post }),
  })),
});
const doubt = (held: PostingLedger, path: string, places = PLACES) =>
  postingDoubt(held, { episodePath: `本文/${path}` }, "kakuyomu", places);

describe("話ごとのファイル", () => {
  test("まとめて付けた「投稿済み」の最後の話を、付けてすぐ出し直していれば、次の話の根拠にしない", () => {
    const at = (time: string) => `2026-12-01T${time}:00.000Z`;
    const held = (revisedAt: string, path = "第2話.txt"): PostingLedger => ({
      ...ledger(
        { episodePath: "本文/第1話.txt", importedBaseline: true, postedAt: at("10:00") },
        { episodePath: "本文/第2話.txt", importedBaseline: true, postedAt: at("10:00") }
      ),
      revisions: [{ episodePath: `本文/${path}`, site: "kakuyomu", revisedAt }],
    });
    expect(doubt(held(at("10:01")), "第3話.txt")).toBe("unsure");
    // 日を置いた出し直し・手前の話の出し直し・ほかのサイトの出し直しでは、今までどおり
    expect(doubt(held("2026-12-05T10:00:00.000Z"), "第3話.txt")).toBe("none");
    expect(doubt(held(at("10:01"), "第1話.txt"), "第3話.txt")).toBe("none");
    const other = held(at("10:01"));
    expect(doubt({ ...other, revisions: other.revisions?.map((one) => ({ ...one, site: "narou" as const })) }, "第3話.txt")).toBe("none");
  });

  test("「もう出している」と答えて付けた記録は、次の話が未公開だという根拠にしない", () => {
    const held = ledger("第1話.txt", { episodePath: "本文/第2話.txt", answeredAlone: true });
    expect(doubt(held, "第3話.txt")).toBe("unsure");
    expect(doubt(ledger("第1話.txt", "第2話.txt"), "第3話.txt")).toBe("none");
  });

  test("上・中・下は、一覧の並びで決める。まとめて投稿済みにはしない", () => {
    const places = [place("2.txt", 2), place("3上.txt", 3), place("3中.txt", 3), place("3下.txt", 3), place("4.txt", 4)];
    const held = ledger("2.txt", "3上.txt");
    expect(doubt(held, "3中.txt", places)).toBe("none");
    expect(doubt(held, "3下.txt", places)).toBe("unsure");
    expect(doubt(ledger("3下.txt"), "3上.txt", places)).toBe("unsure");
    expect(postingGaps(held, { episodePath: "本文/3中.txt" }, "kakuyomu", places)).toEqual([]);
  });

  test("章ごとに第1話へ戻る作品では、一覧に無い記録を話数だけで「すぐ前」とみない", () => {
    const places = [place("一章/第1話.txt", 1), place("二章/第1話.txt", 1), place("一章/第2話.txt", 2), place("二章/第2話.txt", 2), place("一章/第3話.txt", 3)];
    // 名前を変える前の「第2話」が、どちらの章のものか分からない
    expect(doubt(ledger("第2話_旧名.txt"), "一章/第3話.txt", places)).toBe("unsure");
    expect(doubt(ledger("二章/第2話.txt"), "一章/第3話.txt", places)).toBe("none");
    // 話数の重ならない作品では、今までどおり言える
    expect(doubt(ledger("第2話_旧名.txt"), "第3話.txt")).toBe("none");
  });

  test("合本と個別が混ざっていても、合本の最後の話を出していれば、次の個別の話は言える", () => {
    const places = [place("全話.txt", 3, true), place("第4話.txt", 4)];
    expect(doubt(ledger({ chapter: 1 }, { chapter: 2 }, { chapter: 3 }), "第4話.txt", places)).toBe("none");
    expect(doubt(ledger({ chapter: 1 }), "第4話.txt", places)).toBe("unsure");
  });

  test.each([
    ["記録済みの最後の話の次は、言える", ["第1話.txt", "第2話.txt"], "第3話.txt", "none"],
    ["話数の無い話が公開済みでも、次の話は言える", ["第1話.txt", "第2話.txt", "登場人物紹介.txt"], "第3話.txt", "none"],
    ["後ろの話だけ記録がある", ["第3話.txt"], "第1話.txt", "unsure"],
    ["手前に記録の無い話が残る（先の話を名指しした）", ["第1話.txt", "第2話.txt"], "第5話.txt", "unsure"],
    ["名前が変わった話の記録も、古い名前の話数で比べる", ["第3話_旧名.txt"], "第1話.txt", "unsure"],
    ["どの話か分からない記録が残っていても、すぐ前を出していれば言える", ["第1話.txt", "消えた話.txt"], "第2話.txt", "none"],
    ["わざと出していない話が手前にあっても、すぐ前を出していれば言える", ["第1話.txt", "第3話.txt"], "第4話.txt", "none"],
    ["話数の無い話だけの記録では、話数のある話は分からない", ["登場人物紹介.txt"], "第1話.txt", "unsure"],
    ["話数の無い話は、話数のある記録と前後を決められない", ["第1話.txt"], "エピローグ.txt", "unsure"],
    ["一覧に無い話", ["第1話.txt"], "第9話.txt", "unsure"],
    ["記録が1件も無い", [], "第1話.txt", "noRecord"],
  ])("%s", (_label, posts, path, expected) => {
    expect(doubt(ledger(...posts), path)).toBe(expected);
  });

  test("話数を使わない作品は、一覧の並びで比べる", () => {
    const places = ["朝.txt", "昼.txt", "夜.txt"].map((name) => place(name, null));
    expect(doubt(ledger("朝.txt"), "昼.txt", places)).toBe("none");
    expect(doubt(ledger("昼.txt"), "朝.txt", places)).toBe("unsure");
    expect(doubt(ledger("朝.txt"), "夜.txt", places)).toBe("unsure");
  });
});

test("1ファイルに全話：話数か並び順で比べ、比べられなければ言わない", () => {
  const places = [place("全話.txt", null, true)];
  const at = (held: PostingLedger, target: object) =>
    postingDoubt(held, { episodePath: "本文/全話.txt", ...target }, "kakuyomu", places);
  const upto2 = ledger({ order: 1 }, { chapter: 1 }, { chapter: 2 });
  // 話数の無いプロローグが記録済みでも、次の話は言える
  expect(at(upto2, { chapter: 3, order: 4 })).toBe("none");
  expect(at(upto2, { chapter: 4, order: 5 })).toBe("unsure");
  expect(at(ledger({ chapter: 3 }), { chapter: 1, order: 1 })).toBe("unsure");
  expect(at(upto2, { chapter: null, order: 6 })).toBe("unsure");
  expect(at(upto2, {})).toBe("unsure");
  expect(at(ledger({ order: 1 }), { chapter: null, order: 2 })).toBe("none");
  expect(at(ledger({ order: 3 }), { chapter: null, order: 2 })).toBe("unsure");
});

test("まとめて投稿済みにするのは、記録済みの最後の話か、いま訊いている話まで。まだ出していない話を入れない", () => {
  const gaps = (held: PostingLedger, path: string) => postingGaps(held, { episodePath: `本文/${path}` }, "kakuyomu", PLACES);
  expect(gaps(ledger("第3話.txt", "登場人物紹介.txt"), "第1話.txt")).toEqual(["本文/第1話.txt", "本文/第2話.txt"]);
  expect(gaps(ledger("第1話.txt"), "第4話.txt")).toEqual(["本文/第2話.txt", "本文/第3話.txt", "本文/第4話.txt"]);
});

/**
 * 1台で名前を変えた記事を、もう1台が元の名前のまま投稿していた形（2026-12-25 のレビュー）。記録は
 * 一覧に無い元の名前を指したままで、話数も読めない。日付は走査で順に番号が付くが、名前からは読めない。
 */
describe("一覧に無い記録が、この話の前の名前かもしれないとき", () => {
  const notes = [place("2026-12-01_春.md", 1), place("2026-12-02_夏の庭.md", 2), place("2026-12-03_秋.md", 3)];

  test("同じ日付の記録が一覧に無い名前を指していれば、訊く", () => {
    expect(doubt(ledger("2026-12-01_春.md", "2026-12-02_夏.md"), "2026-12-02_夏の庭.md", notes)).toBe("unsure");
  });

  test("日付が違う（消した記事など）なら、毎回は訊かない", () => {
    expect(doubt(ledger("2026-12-01_春.md", "2026-11-20_消した記事.md"), "2026-12-02_夏の庭.md", notes)).toBe("none");
  });

  test("同じ日の2本目を出すときも、1本目が一覧に在れば訊かない", () => {
    const places = [place("2026-12-01_春.md", 1), place("2026-12-01_2_夏.md", 2)];
    expect(doubt(ledger("2026-12-01_春.md"), "2026-12-01_2_夏.md", places)).toBe("none");
  });

  test("話数も日付も使わない作品では、題が重なるときだけ訊く（消した記事があるだけでは訊かない）", () => {
    const places = ["朝.txt", "昼下がり.txt", "夜.txt"].map((name) => place(name, null));
    expect(doubt(ledger("朝.txt", "昼.txt"), "昼下がり.txt", places)).toBe("unsure");
    expect(doubt(ledger("朝.txt", "消した記事.txt"), "昼下がり.txt", places)).toBe("none");
  });

  test.each([
    ["日付だけを替えた", "2026-12-02_夏.md", "2026-12-04_夏.md"],
    ["題だけの名前に日付を付けた", "夏.md", "2026-12-04_夏.md"],
    ["日付を外した", "2026-12-02_夏.md", "夏.md"],
  ])("%sときも、題が同じなら訊く", (_, former, now) => {
    const places = [place("2026-12-01_春.md", 1), place(now, 2)];
    expect(doubt(ledger("2026-12-01_春.md", former), now, places)).toBe("unsure");
  });

  test("題だけの名前に話数を付けたときも、題が同じなら訊く", () => {
    const places = [place("001_春.txt", 1), place("002_海辺.txt", 2)];
    expect(doubt(ledger("001_春.txt", "海辺.txt"), "002_海辺.txt", places)).toBe("unsure");
    expect(doubt(ledger("001_春.txt", "山.txt"), "002_海辺.txt", places)).toBe("none");
  });
});
