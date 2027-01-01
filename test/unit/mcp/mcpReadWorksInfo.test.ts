import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ledgerPropose } from "../../../src/mcp/tools/proposeLedger";
import { pendingListTool } from "../../../src/mcp/tools/pendingList";
import { novelRead } from "../../../src/mcp/tools/read";

/** MCP の作品情報（`novel.read kind: worksInfo`。設計書6.68.10）。数え方は `core/worksInfo.test.ts` */
let folder: string;
const put = (relative: string, text: string) => {
  const target = nodePath.join(folder, relative);
  fs.mkdirSync(nodePath.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
};
beforeEach(() => {
  folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-worksinfo-"));
  put(".aiwriter/config.json", JSON.stringify({ schemaVersion: "1", workTitle: "灯" }));
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

test("投稿先ごとの値と、空いている欄・URLの困る所を返す。何も書かない", () => {
  put("設定/synopsis.md", "# 灯\n\n港の話。\n");
  put("設定/投稿状態.json", JSON.stringify({
    schemaVersion: "1", sites: [], posts: [],
    siteProfiles: [{ site: "kakuyomu", workUrl: "https://kakuyomu.jp/my/works/1", note: "作者のメモ", tags: ["海"] }],
  }));
  const result = novelRead({ folder, kind: "worksInfo" });
  expect(result).toMatchObject({
    kind: "worksInfo", hasBlurb: true, completion: null,
    sites: [{ site: "kakuyomu", tags: ["海"], missing: ["genre"], urlProblem: expect.stringContaining("作者だけが開ける") }],
    unposted: ["narou", "alphapolis", "note", "neopage"],
  });
  // 作者のメモは渡さない
  expect(JSON.stringify(result)).not.toContain("作者のメモ");
  expect(fs.readdirSync(nodePath.join(folder, "設定")).sort()).toEqual(["synopsis.md", "投稿状態.json"].sort());
});

test("台帳が無ければ空。壊れていれば断る", () => {
  expect(novelRead({ folder, kind: "worksInfo" })).toMatchObject({ sites: [], hasBlurb: false });
  put("設定/投稿状態.json", "{こわれた");
  expect(() => novelRead({ folder, kind: "worksInfo" })).toThrow(/読めませんでした/);
});

test("置いた案は pending.list で読める", () => {
  ledgerPropose({ folder, kind: "postingInfo", ledger: { site: "narou", genre: "SF" }, reason: "空" });
  ledgerPropose({ folder, kind: "postingInfo", ledger: { completion: "ongoing" }, reason: "連載中" });
  const { ledgerProposals } = pendingListTool({ folder, kind: "postingInfo" }) as { ledgerProposals: { items: { placed: unknown; proposed: unknown }[] } };
  expect(ledgerProposals.items.map(({ placed, proposed }) => ({ placed, proposed }))).toEqual(
    expect.arrayContaining([
      { placed: { genre: "" }, proposed: { genre: "SF" } },
      { placed: { completion: null }, proposed: { completion: "ongoing" } },
    ])
  );
});
