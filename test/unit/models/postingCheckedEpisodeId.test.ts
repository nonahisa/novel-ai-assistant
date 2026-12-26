import { describe, expect, test } from "vitest";
import {
  checkedSiteEpisodeIdFor,
  parsePostingLedger,
  siteEpisodeIdFor,
  withPost,
  withSiteEpisodeId,
} from "../../../src/models/posting";

/**
 * サイトの題と照らして確かめた話の番号（設計書6.68.8）。
 *
 * 別の話の番号で編集画面を直に開くと、公開中の別の話を書き換えうるので、確かめた番号だけを使う。
 */
const at = "2026-12-01T00:00:00.000Z";
const ledgerOf = (posts: Record<string, unknown>[]) =>
  parsePostingLedger({
    schemaVersion: "1",
    sites: [],
    siteProfiles: [],
    rankings: [],
    posts: posts.map((post) => ({ site: "kakuyomu", postedAt: at, ...post })),
  });

describe("確かめた番号だけで編集画面を開く", () => {
  test("印の無い番号・印が別の番号を指す記録では開かない", () => {
    const ledger = ledgerOf([
      { episodePath: "a.txt", siteEpisodeId: "1" },
      { episodePath: "b.txt", siteEpisodeId: "2", siteEpisodeIdChecked: "1" },
      { episodePath: "c.txt", siteEpisodeId: "3", siteEpisodeIdChecked: "3" },
    ]);
    expect(checkedSiteEpisodeIdFor(ledger, "a.txt", "kakuyomu")).toBeUndefined();
    expect(checkedSiteEpisodeIdFor(ledger, "b.txt", "kakuyomu")).toBeUndefined();
    expect(checkedSiteEpisodeIdFor(ledger, "c.txt", "kakuyomu")).toBe("3");
  });

  test("なろうの番号は、いつも作者が話を選んで付けるので、そのまま使う", () => {
    const ledger = ledgerOf([{ episodePath: "a.txt", site: "narou", siteEpisodeId: "1" }]);
    expect(checkedSiteEpisodeIdFor(ledger, "a.txt", "narou")).toBe("1");
  });

  test("note の番号は、取り込みで記事と照らして付くので、そのまま使う。同じ番号を2つの話が持つときは使わない", () => {
    const one = { episodePath: "a.md", site: "note", siteEpisodeId: "n1fc4142b07db" };
    expect(checkedSiteEpisodeIdFor(ledgerOf([one]), "a.md", "note")).toBe("n1fc4142b07db");
    const twice = ledgerOf([one, { ...one, episodePath: "b.md" }]);
    expect(checkedSiteEpisodeIdFor(twice, "a.md", "note")).toBeUndefined();
    expect(checkedSiteEpisodeIdFor(twice, "b.md", "note")).toBeUndefined();
    // 数えるのは話。同じ話の行が重なっていても（2台の台帳を合わせたときなど）、どちらの記事かは迷わない
    expect(checkedSiteEpisodeIdFor(ledgerOf([one, one]), "a.md", "note")).toBe("n1fc4142b07db");
  });

  test("投稿し直しても、番号と一緒に印を引き継ぐ", () => {
    const ledger = ledgerOf([{ episodePath: "a.txt", siteEpisodeId: "1", siteEpisodeIdChecked: "1" }]);
    const next = withPost(ledger, "a.txt", "kakuyomu", "2026-12-02T00:00:00.000Z");
    expect(checkedSiteEpisodeIdFor(next, "a.txt", "kakuyomu")).toBe("1");
  });

  test("確かめずに番号だけを替えると、前の印は効かない", () => {
    const ledger = ledgerOf([{ episodePath: "a.txt", siteEpisodeId: "1", siteEpisodeIdChecked: "1" }]);
    const next = withSiteEpisodeId(ledger, "a.txt", "kakuyomu", "9");
    expect(next && siteEpisodeIdFor(next, "a.txt", "kakuyomu")).toBe("9");
    expect(next && checkedSiteEpisodeIdFor(next, "a.txt", "kakuyomu")).toBeUndefined();
  });

  test("付け替えは、同じサイトの同じ番号だけを外す", () => {
    const ledger = ledgerOf([
      { episodePath: "a.txt" },
      { episodePath: "b.txt", siteEpisodeId: "1" },
      { episodePath: "b.txt", site: "alphapolis", siteEpisodeId: "1" },
      { episodePath: "c.txt", siteEpisodeId: "2" },
    ]);
    const next = withSiteEpisodeId(ledger, "a.txt", "kakuyomu", "1", { checked: true, takeFromOthers: true });
    expect(next?.posts.map((post) => post.siteEpisodeId)).toEqual(["1", undefined, "1", "2"]);
  });
});
