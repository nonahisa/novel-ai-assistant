import { describe, expect, test } from "vitest";
import { foldAddedSites, parsePostingLedger, postingRowsForFile, readPostingLedger, unpostedSites } from "../../../src/models/posting";
import { unfoldAddedSites } from "../../../src/models/postingAddedSites";

/** あとから足した投稿先の分を、古い版が読める形に分けて置く（設計書6.68.2。D0215） */
const NEO_URL = "https://www.neopage.com/author/editor-book?bid=12345678901234567&cid=";
const KAKUYOMU_URL = "https://kakuyomu.jp/my/works/1/episodes/new";
const post = (site: string, name: string) => ({ episodePath: `本文/${name}.txt`, site, postedAt: "2026-12-01T00:00:00.000Z" });

/** 1.37 の読み手が受け取れる投稿先 */
const OLD_SITES = ["narou", "kakuyomu", "alphapolis", "note"];
/** 一番上の一覧に、1.37 の読み手が止まる行が無いか */
function readableByOld(file: Record<string, unknown>): boolean {
  return Object.entries(file)
    .filter(([name]) => name !== "addedSites")
    .every(([, rows]) => !Array.isArray(rows) || rows.every((row) => OLD_SITES.includes((row as { site: string }).site)));
}

const together = {
  schemaVersion: "1",
  sites: [{ site: "kakuyomu", newEpisodeUrl: KAKUYOMU_URL }, { site: "neopage", newEpisodeUrl: NEO_URL }],
  siteProfiles: [{ site: "neopage", workId: "12345678901234567", genre: "SF" }],
  posts: [post("neopage", "第1話"), post("kakuyomu", "第1話"), post("neopage", "第2話")],
  nothingPostedYet: { answeredAt: "2026-12-01T00:00:00.000Z", sites: ["note", "neopage"] },
  rankings: [],
};

describe("ネオページの分を分けて書く", () => {
  const file = unfoldAddedSites(together);

  test("元の一覧には、1.37 の読める行だけが残る。形式の番号が上がる", () => {
    expect(readableByOld(file)).toBe(true);
    expect(file.schemaVersion).toBe("2");
    expect(file.sites).toEqual([together.sites[0]]);
    expect(file.posts).toEqual([together.posts[1]]);
    expect("siteProfiles" in file).toBe(false);
    expect(file.nothingPostedYet).toEqual({ ...together.nothingPostedYet, sites: ["note"] });
    expect(file.addedSites).toEqual({
      sites: [together.sites[1]],
      siteProfiles: together.siteProfiles,
      posts: [together.posts[0], together.posts[2]],
      nothingPostedYet: { ...together.nothingPostedYet, sites: ["neopage"] },
    });
  });

  test("読むと1つに戻り、もう一度書いても同じ", () => {
    const read = foldAddedSites(file);
    expect(read.addedSites).toBeUndefined();
    expect(read.schemaVersion).toBe("1");
    expect(read.sites).toEqual(together.sites);
    expect(new Set(read.posts as unknown[])).toEqual(new Set(together.posts));
    expect(foldAddedSites(read)).toEqual(read);
    expect(unfoldAddedSites(read)).toEqual(file);
  });

  test("台帳として読むと、ほかの投稿先と同じに引ける", () => {
    const ledger = parsePostingLedger(file);
    expect(unpostedSites(ledger, "本文/第2話.txt")).toEqual(["kakuyomu"]);
    expect(ledger.unknownFields).toBeUndefined();
  });

  test("渡した物は書き換えない", () => {
    const before = JSON.stringify([together, file]);
    foldAddedSites(file);
    unfoldAddedSites(together);
    expect(JSON.stringify([together, file])).toBe(before);
  });
});

describe("ネオページの無い台帳", () => {
  test("1字も変わらない（形式の番号も）", () => {
    const plain = { schemaVersion: "1", sites: [together.sites[0]], posts: [together.posts[1]], rankings: [] };
    expect(JSON.stringify(unfoldAddedSites(foldAddedSites(plain)))).toBe(JSON.stringify(plain));
  });

  test("ネオページの分が全部無くなったら、形式の番号も戻る", () => {
    const { addedSites: _gone, ...rest } = unfoldAddedSites(together);
    expect(unfoldAddedSites(foldAddedSites(rest)).schemaVersion).toBe("1");
  });
});

describe("もっと新しい版が足した投稿先", () => {
  const future = {
    schemaVersion: "3",
    sites: [],
    posts: [],
    rankings: [],
    addedSites: { posts: [post("neopage", "第1話"), post("mirai", "第1話")], nothingPostedYet: { answeredAt: "x", sites: ["mirai"] }, memo: "別の欄" },
  };

  test("台帳は止まらず、知らない分は持ち回って、番号も下げない。1度知らせる材料を返す", () => {
    const { ledger, unknownValues } = readPostingLedger(future);
    expect(ledger.posts.map((one) => one.site)).toEqual(["neopage"]);
    expect(unknownValues.join()).toContain("mirai");
    const rows = postingRowsForFile(ledger);
    const written = unfoldAddedSites({ schemaVersion: ledger.schemaVersion, sites: rows.sites, posts: rows.posts, ...ledger.unknownFields });
    expect(written.schemaVersion).toBe("3");
    expect(written.addedSites).toEqual(future.addedSites);
  });

  test("元の一覧に知らないサイトがあれば、打ち間違いかもしれないので今までどおり止める", () => {
    expect(() => parsePostingLedger({ sites: [], posts: [post("kakuyomi", "第1話")] })).toThrow();
  });

  test.each([[[]], ["x"], [{ posts: "x" }], [{ posts: [{ episodePath: "a" }] }], [null]])("addedSites の形が崩れていれば止める（%j）", (addedSites) => {
    expect(() => parsePostingLedger({ sites: [], posts: [], addedSites })).toThrow();
  });
});
