import { expect, test } from "vitest";
import { announceWorkUrlDraft } from "../../../src/core/announceConfig";
import { parseOwnWorksClipboard } from "../../../src/core/ownWorksEnvelope";
import { applyOwnWork } from "../../../src/core/ownWorksImport";
import { workListUrlsOf } from "../../../src/core/snsShare";
import { readPostingLedger, type PostingLedger } from "../../../src/models/posting";

/**
 * ヘルパーの作品一覧を取り込んだあと、告知の作品URLの欄に何が入るかを通しで見る（受付 T0131）。
 * アルファポリスの作品ページは作品の番号だけでは作れないので、一覧から届いたアドレスが最後まで残ることが要る
 */
const ALPHA_PAGE = "https://www.alphapolis.co.jp/novel/111222333/123456789";
const KAKUYOMU_ID = "1177000000000000001";

function imported(ledger: PostingLedger, site: string, work: object): PostingLedger {
  const text = JSON.stringify({ "novelai-own-works": 1, site, source: "list", readAt: "2026-12-31T14:00:00.000+09:00", works: [work] });
  const read = parseOwnWorksClipboard(text, new Date("2027-01-01T00:00:00Z"));
  if (!read.ok) throw new Error("読めない");
  const applied = applyOwnWork(ledger, read.items[0]);
  if (!applied.ok) throw new Error(applied.message);
  return applied.ledger;
}
const empty = () => readPostingLedger({ schemaVersion: "1", sites: [], posts: [] }).ledger;
const alpha = (ledger: PostingLedger) => imported(ledger, "alphapolis", { workId: "123456789", title: "霧の港の時計師", pageUrl: ALPHA_PAGE });
const draft = (ledger: PostingLedger) => announceWorkUrlDraft("", workListUrlsOf(ledger).map(({ url }) => url));

test("アルファポリスだけの作品では、一覧から届いた作品ページが告知の欄に入る", () => {
  expect(draft(alpha(empty()))).toBe(ALPHA_PAGE);
});

test("カクヨムにも登録した作品では、候補が2つになり、欄は空のまま", () => {
  const both = imported(alpha(empty()), "kakuyomu", { workId: KAKUYOMU_ID, title: "霧の港の時計師" });
  expect(workListUrlsOf(both)).toEqual([
    { site: "alphapolis", url: ALPHA_PAGE },
    { site: "kakuyomu", url: `https://kakuyomu.jp/works/${KAKUYOMU_ID}` },
  ]);
  expect(draft(both)).toBe("");
});
