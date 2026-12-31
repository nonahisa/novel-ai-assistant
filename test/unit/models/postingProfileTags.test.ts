import { expect, test } from "vitest";
import { mergePostingLedgers } from "../../../src/core/postingLedgerMerge";
import { readPostingLedger, siteProfile, withSiteProfile } from "../../../src/models/posting";

/** 作者が打ったタグ（`siteProfiles[].tags`。設計書6.68.10）が、ほかの操作で消えない */
const file = (profile: Record<string, unknown>) => ({ schemaVersion: "1", sites: [], siteProfiles: [{ site: "kakuyomu", ...profile }], posts: [] });

test("タグだけの行も、作品情報として読む", () => {
  expect(siteProfile(readPostingLedger(file({ tags: ["海", " ", "船 "] })).ledger, "kakuyomu")).toEqual({ tags: ["海", "船"] });
});

test("タグを知らない呼び手が作品情報を組み直しても残る。空の並びを渡せば消える", () => {
  const { ledger } = readPostingLedger(file({ workId: "1", tags: ["海"] }));
  expect(siteProfile(withSiteProfile(ledger, "kakuyomu", { workId: "2" }), "kakuyomu")).toEqual({ workId: "2", tags: ["海"] });
  expect(siteProfile(withSiteProfile(ledger, "kakuyomu", undefined), "kakuyomu")).toEqual({ tags: ["海"] });
  expect(siteProfile(withSiteProfile(ledger, "kakuyomu", { workId: "2", tags: [] }), "kakuyomu")).toEqual({ workId: "2" });
});

test("タグの形が違えば、直さずに止める", () => {
  expect(() => readPostingLedger(file({ tags: "海" }))).toThrow(/tags/);
});

test("2台の合わせ：片方がジャンル、片方がタグを変えたら、両方残る", async () => {
  const trees = { base: new Map(), ours: new Map(), theirs: new Map(), merged: new Map(), read: async (oid: string) => oid };
  const merged = await mergePostingLedgers(
    {
      path: "設定/投稿状態.json",
      base: JSON.stringify(file({ workId: "1", genre: "SF", tags: ["海"] })),
      ours: JSON.stringify(file({ workId: "1", genre: "恋愛", tags: ["海"] })),
      theirs: JSON.stringify(file({ workId: "1", genre: "SF", tags: ["海", "船"] })),
    },
    trees
  );
  expect(JSON.parse(merged ?? "null").siteProfiles).toEqual([{ site: "kakuyomu", workId: "1", genre: "恋愛", tags: ["海", "船"] }]);
});
