import { describe, expect, test } from "vitest";
import { applyCompletion, applySitePatch, buildWorkInfo, splitTags } from "../../../src/core/worksInfo";
import { checkWorkPageUrl, workIdFromAnyPage } from "../../../src/core/postingSiteUrls";
import { readPostingLedger, siteProfile, type PostingLedger } from "../../../src/models/posting";

/** 作品情報一覧の数え方と、直しの当て方（設計書6.68.10） */
const ledgerOf = (value: Record<string, unknown>): PostingLedger => readPostingLedger({ schemaVersion: "1", sites: [], posts: [], ...value }).ledger;
const info = (value: Record<string, unknown>, blurb = "紹介文。") => buildWorkInfo({ workId: "w", title: "作品", ledger: ledgerOf(value), blurb });
const KAKUYOMU = "https://kakuyomu.jp/works/1177000000000000001";
const post = (day: string, extra: Record<string, unknown> = {}) => ({ episodePath: `本文/${day}.txt`, site: "kakuyomu", postedAt: `2026-12-${day}T03:00:00.000Z`, ...extra });

describe("未入力と未投稿サイトの数え方", () => {
  test("何も無い作品：状態とあらすじだけが未入力で、5サイトとも未投稿", () => {
    const row = info({}, " \n");
    expect(row.missingCount).toBe(2);
    expect(row.sites).toEqual([]);
    expect(row.unposted.map((one) => one.label)).toEqual(["なろう", "カクヨム", "アルファポリス", "note", "ネオページ"]);
    expect(row.completionLabel).toBeNull();
  });

  test("投稿先に登録していなくても、作品情報か投稿の記録があれば出しているサイトに数える", () => {
    const row = info({ siteProfiles: [{ site: "narou", workId: "n1234ab" }], posts: [post("01")] });
    expect(row.sites.map((one) => one.site)).toEqual(["narou", "kakuyomu"]);
    expect(row.unposted).toHaveLength(3);
  });

  test("作品ページ・ジャンル・タグはサイトごとに数える。番号からページを組めれば、作品ページは未入力にしない", () => {
    const row = info({ siteProfiles: [{ site: "narou", workId: "n1234ab" }, { site: "alphapolis", workId: "123456789", genre: "ファンタジー" }] });
    expect(row.sites[0].missing).toEqual(["genre", "tags"]);
    expect(row.sites[0].openUrl).toBe("https://ncode.syosetu.com/n1234ab/");
    expect(row.sites[1].missing).toEqual(["workUrl", "tags"]);
  });

  test("note は作品ページを数えない", () => {
    expect(info({ siteProfiles: [{ site: "note", genre: "エッセイ" }] }).sites[0].missing).toEqual(["tags"]);
  });

  test("作者用のURLは未入力に数えず、警告にする。外では開かない", () => {
    const site = info({ siteProfiles: [{ site: "kakuyomu", workUrl: "https://kakuyomu.jp/my/works/1177000000000000001", genre: "SF", tags: ["海"] }] }).sites[0];
    expect(site.missing).toEqual([]);
    expect(site.openUrl).toBeNull();
    expect(site.check).toMatchObject({ kind: "authorOnly", readerUrl: KAKUYOMU });
  });

  test("最後の投稿は、「どの話まで投稿済みか」の答えで入った日付を使わない", () => {
    expect(info({ posts: [post("01"), post("20", { importedBaseline: true })] }).lastPosted).toBe("2026-12-01");
    expect(info({ posts: [post("20", { importedBaseline: true })] })).toMatchObject({ lastPosted: null, sites: [{ posted: 1 }] });
  });

  test("サイトの印とタグは、作者が決めていなければ出す。違えば知らせる", () => {
    const facts = { site: "kakuyomu", tags: ["海", "船"], tagsAt: "2026-12-01T00:00:00.000Z", completion: "ongoing", completionAt: "2026-12-01T00:00:00.000Z" };
    const row = info({ siteProfiles: [{ site: "kakuyomu", workUrl: KAKUYOMU, genre: "SF" }], siteFacts: [facts] });
    expect(row).toMatchObject({ missingCount: 0, completion: null, completionLabel: "連載中", completionFromSite: true });
    expect(row.sites[0].siteTags).toBe("海 船");
    const own = (tags: string[]) => info({ siteProfiles: [{ site: "kakuyomu", workUrl: KAKUYOMU, genre: "SF", tags }], siteFacts: [facts] }).sites[0].siteTags;
    expect(own(["船", "海"])).toBeNull();
    expect(own(["船"])).toBe("海 船");
  });
});

describe("作品ページのURLの見分け", () => {
  test("読者向け・空は困らない", () => {
    expect(checkWorkPageUrl("kakuyomu", KAKUYOMU)).toBeUndefined();
    expect(checkWorkPageUrl("kakuyomu", " ")).toBeUndefined();
  });
  test("別のサイト・URLでない字", () => {
    expect(checkWorkPageUrl("kakuyomu", "https://ncode.syosetu.com/n1234ab/")).toEqual({ kind: "otherSite", message: "小説家になろうのURLです。カクヨムの作品ページのURLを貼ってください。" });
    expect(checkWorkPageUrl("kakuyomu", "あいう")?.kind).toBe("invalid");
    expect(checkWorkPageUrl("kakuyomu", "https://example.com/")?.kind).toBe("invalid");
  });
  test("なろうの作者用のページは、Nコードが分かるときだけ直す先を出す", () => {
    const url = "https://syosetu.com/usernovelmanage/top/ncode/1234567/";
    expect(checkWorkPageUrl("narou", url)).not.toHaveProperty("readerUrl");
    expect(checkWorkPageUrl("narou", url, "N1234AB")?.readerUrl).toBe("https://ncode.syosetu.com/n1234ab/");
  });
  test("読者向けのページから番号を読む", () => {
    expect(workIdFromAnyPage("narou", "https://ncode.syosetu.com/n1234ab/3/")).toBe("n1234ab");
    expect(workIdFromAnyPage("kakuyomu", `${KAKUYOMU}/episodes/1`)).toBe("1177000000000000001");
    expect(workIdFromAnyPage("alphapolis", "https://www.alphapolis.co.jp/novel/111111111/222222222")).toBe("222222222");
    expect(workIdFromAnyPage("note", "https://note.com/a/n/n1")).toBeUndefined();
    expect(workIdFromAnyPage("kakuyomu", "https://kakuyomu.jp/users/a")).toBeUndefined();
  });
});

describe("直しを当てる", () => {
  const base = ledgerOf({ siteProfiles: [{ site: "kakuyomu", workId: "1", genre: "SF", note: "作者のメモ", tags: ["海"] }] });
  test("変えた欄だけを書き、メモとほかの欄は残す", () => {
    const done = applySitePatch(base, "kakuyomu", { tags: { from: "海", to: "#海、船　船" } });
    expect(done.ok && siteProfile(done.ledger, "kakuyomu")).toEqual({ workId: "1", genre: "SF", note: "作者のメモ", tags: ["海", "船"] });
  });
  test("開いている間に同じ欄が変わっていたら、1つも書かない", () => {
    const done = applySitePatch(base, "kakuyomu", { genre: { from: "", to: "恋愛" }, tags: { from: "海", to: "船" } });
    expect(done).toMatchObject({ ok: false, moved: true });
    expect(!done.ok && done.message).toContain("ジャンル（いまの値：SF）");
  });
  test("ほかの欄が変わっていても止めない", () => {
    expect(applySitePatch(base, "kakuyomu", { tags: { from: "海", to: "" } })).toMatchObject({ ok: true });
  });
  test("タグを空にできる", () => {
    const done = applySitePatch(base, "kakuyomu", { tags: { from: "海", to: "" } });
    expect(done.ok && siteProfile(done.ledger, "kakuyomu")).not.toHaveProperty("tags");
  });
  test("別のサイトのURL・9桁でないアルファポリスの番号は受けない。作者用のURLは受ける", () => {
    expect(applySitePatch(base, "kakuyomu", { workUrl: { from: "", to: "https://note.com/a" } }).ok).toBe(false);
    expect(applySitePatch(base, "alphapolis", { workId: { from: "", to: "12" } }).ok).toBe(false);
    expect(applySitePatch(base, "kakuyomu", { workUrl: { from: "", to: "https://kakuyomu.jp/my/works/1" } }).ok).toBe(true);
  });
  test("状態：開いている間に変わっていたら書かない", () => {
    const held = ledgerOf({ completion: { value: "completed", setAt: "2026-12-01T00:00:00.000Z" } });
    expect(applyCompletion(held, null, "ongoing", "2026-12-31T00:00:00.000Z").ok).toBe(false);
    const done = applyCompletion(held, "completed", null, "2026-12-31T00:00:00.000Z");
    expect(done.ok && done.ledger.completion).toBeUndefined();
  });
  test("タグの割り方", () => expect(splitTags(" #海　船,港、 ")).toEqual(["海", "船", "港"]));
});
