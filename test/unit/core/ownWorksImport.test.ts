import { describe, expect, test } from "vitest";
import { mergeOwnWorkItems, parseOwnWorksClipboard, type OwnWorkItem } from "../../../src/core/ownWorksEnvelope";
import { applyOwnWork, buildOwnWorkRows, OWN_WORK_TO_FRAME } from "../../../src/core/ownWorksImport";
import { noteSeenOwnWorks } from "../../../src/core/unregisteredOwnWorks";
import { readPostingLedger, type PostingLedger } from "../../../src/models/posting";

/** ヘルパーの作品の一覧（設計書6.68.10）。下の3つは、ヘルパーの `makeOwnWorks` が作った字そのまま */
const ALPHA = '{"novelai-own-works":1,"site":"alphapolis","source":"list","readAt":"2026-12-31T14:00:00.000+09:00","page":2,"hasMore":true,"works":[{"workId":"123456789","title":"霧の港の時計師","pageUrl":"https://www.alphapolis.co.jp/novel/111222333/123456789","completion":"ongoing","tags":["海"]},{"workId":"987654321","title":"星図を編む"}]}';
const NAROU = '{"novelai-own-works":1,"site":"narou","source":"registered","readAt":"2026-12-31T14:00:00.000+09:00","works":[{"workId":"N1234AB","title":"夜明けの配達人","pageUrl":"https://ncode.syosetu.com/n1234ab/"}]}';
const KAKUYOMU = '{"novelai-own-works":1,"site":"kakuyomu","source":"registered","readAt":"2026-12-31T14:00:00.000+09:00","works":[{"workId":"1177000000000000001","title":"霧の港の時計師","pageUrl":"https://kakuyomu.jp/works/1177000000000000001"}]}';

const NOW = new Date("2027-01-01T00:00:00Z");
const ledger = (value: object = {}): PostingLedger => readPostingLedger({ schemaVersion: "1", sites: [], posts: [], ...value }).ledger;
function itemsOf(text: string): readonly OwnWorkItem[] {
  const read = parseOwnWorksClipboard(text, NOW);
  if (!read.ok) throw new Error("読めない");
  return read.items;
}
const changed = (text: string, change: (value: any) => void): string => {
  const value = JSON.parse(text);
  change(value);
  return JSON.stringify(value);
};

describe("封筒を読む", () => {
  test("一覧から読んだ分：続きの印・作品ページ・タグ・状態を読み、日時は Z にそろえる", () => {
    const read = parseOwnWorksClipboard(ALPHA, NOW);
    expect(read).toMatchObject({ ok: true, hasMore: true, dropped: 0 });
    expect(itemsOf(ALPHA)[0]).toEqual({
      site: "alphapolis", workId: "123456789", title: "霧の港の時計師", pageUrl: "https://www.alphapolis.co.jp/novel/111222333/123456789",
      completion: "ongoing", tags: ["海"], fromOwnList: true, readAt: "2026-12-31T05:00:00.000Z",
    });
  });

  test("登録した作品の分は、本人の画面から読んだことにしない", () => {
    expect(itemsOf(NAROU)[0]).toMatchObject({ workId: "N1234AB", fromOwnList: false });
  });

  test("ほかの物は中身に触れない。版・サイト・数・日時の違いは理由を言って止める", () => {
    for (const text of ["", "こんにちは", "{", '{"novelai-stats":1}']) expect(parseOwnWorksClipboard(text, NOW)).toEqual({ ok: false, kind: "notFound" });
    for (const change of [
      (v: any) => (v["novelai-own-works"] = 2),
      (v: any) => (v.site = "neopage"),
      (v: any) => (v.source = "guess"),
      (v: any) => (v.readAt = "きのう"),
      (v: any) => (v.works = {}),
      (v: any) => (v.works = Array.from({ length: 201 }, () => v.works[0])),
      (v: any) => (v.works = []),
    ]) expect(parseOwnWorksClipboard(changed(ALPHA, change), NOW)).toMatchObject({ ok: false, kind: "invalid" });
  });

  test("崩れた行だけを捨てて数える。数で来た番号も受けない（桁が落ちるため）", () => {
    const read = parseOwnWorksClipboard(changed(ALPHA, (v) => v.works.push({ workId: 123456780, title: "x" }, { workId: "12", title: "x" }, { workId: "123456781", title: " " }, null)), NOW);
    expect(read).toMatchObject({ ok: true, dropped: 4 });
    expect(read.ok && read.items).toHaveLength(2);
  });

  test("作者用・別のサイト・番号の違うURLは、URLだけを落とす", () => {
    for (const url of ["https://www.alphapolis.co.jp/mypage/novel/123456789", "https://example.com/", "https://www.alphapolis.co.jp/novel/111222333/999999999", "javascript:alert(1)"]) {
      const [item] = itemsOf(changed(ALPHA, (v) => (v.works[0].pageUrl = url)));
      expect(item.workId).toBe("123456789");
      expect(item.pageUrl).toBeUndefined();
    }
  });

  test("先の日時は、いまに直す（あとから届く値を古いと読ませない）", () => {
    expect(itemsOf(changed(ALPHA, (v) => (v.readAt = "2099-01-01T00:00:00Z")))[0].readAt).toBe(NOW.toISOString());
  });

  test("続きのページは足し合わせ、並びに無い作品を消さない。古い分で新しい題を戻さない", () => {
    const next = itemsOf(changed(ALPHA, (v) => ((v.works = [{ workId: "987654321", title: "新しい題" }]), (v.readAt = "2026-12-31T06:00:00Z"))));
    const merged = mergeOwnWorkItems(itemsOf(ALPHA), next);
    expect(merged.map((item) => item.title)).toEqual(["霧の港の時計師", "新しい題"]);
    expect(mergeOwnWorkItems(merged, itemsOf(ALPHA)).map((item) => item.title)).toEqual(["霧の港の時計師", "新しい題"]);
  });
});

describe("登録済みの作品と照らす", () => {
  const target = (workId: string, title: string, value: object | null = {}) => ({ workId, title, ledger: value && ledger(value) });

  test("番号が同じ作品だけを自動で決める。Nコードの大小・古い「作者／作品」の形・URLの中の番号も同じと見る", () => {
    for (const [text, profile] of [
      [NAROU, { site: "narou", workId: "n1234ab" }],
      [ALPHA, { site: "alphapolis", workId: "111222/123456789" }],
      [KAKUYOMU, { site: "kakuyomu", workUrl: "https://kakuyomu.jp/works/1177000000000000001" }],
    ] as const) {
      expect(buildOwnWorkRows(itemsOf(text), [target("w", "別の題", { siteProfiles: [profile] })])[0]).toMatchObject({ state: "registered", workId: "w" });
    }
  });

  test("題が同じでも選んだことにはせず、おすすめに出す。枠にも入れない", () => {
    const [row] = buildOwnWorkRows(itemsOf(ALPHA), [target("w", "霧の港の時計師")]);
    expect(row).toMatchObject({ state: "choose", suggested: ["w"], initial: "", canFrame: false });
  });

  test("枠へ並べるのは、本人の一覧から読んだ分だけ", () => {
    expect(buildOwnWorkRows(itemsOf(ALPHA), [])[1]).toMatchObject({ canFrame: true, initial: OWN_WORK_TO_FRAME });
    expect(buildOwnWorkRows(itemsOf(NAROU), [])[0]).toMatchObject({ canFrame: false, initial: "" });
  });

  test("別の番号が入っている作品は選べない。同じ番号が2作品にあれば決めない", () => {
    const other = { siteProfiles: [{ site: "alphapolis", workId: "222222222" }] };
    expect(buildOwnWorkRows(itemsOf(ALPHA), [target("w", "霧の港の時計師", other)])[0]).toMatchObject({ taken: ["w"], suggested: [] });
    const same = { siteProfiles: [{ site: "alphapolis", workId: "123456789" }] };
    expect(buildOwnWorkRows(itemsOf(ALPHA), [target("a", "あ", same), target("b", "い", same)])[0].state).toBe("held");
  });

  test("読めない台帳があれば、番号の決まらない行は登録先も枠も出さない", () => {
    const same = { siteProfiles: [{ site: "alphapolis", workId: "123456789" }] };
    const rows = buildOwnWorkRows(itemsOf(ALPHA), [target("a", "あ", same), target("bad", "読めない作品", null)]);
    expect(rows.map((row) => [row.state, row.canFrame])).toEqual([["registered", false], ["held", false]]);
    expect(rows[1].message).toContain("読めない作品");
  });
});

describe("台帳へ当てる", () => {
  test("空の台帳：番号・作品ページが入り、タグと状態は「サイトから届いた値」にだけ入る", () => {
    const applied = applyOwnWork(ledger(), itemsOf(ALPHA)[0]);
    if (!applied.ok) throw new Error("断られた");
    expect(applied.ledger.siteProfiles).toEqual([{ site: "alphapolis", workId: "123456789", workUrl: "https://www.alphapolis.co.jp/novel/111222333/123456789" }]);
    expect(applied.ledger.completion).toBeUndefined();
    expect(applied.ledger.siteFacts).toEqual([expect.objectContaining({ site: "alphapolis", tags: ["海"], completion: "ongoing" })]);
  });

  test("カクヨムは投稿先にも足す。前から番号の分かる作品では、外した投稿先を戻さない", () => {
    const [item] = itemsOf(KAKUYOMU);
    const added = applyOwnWork(ledger(), item);
    expect(added.ok && added.ledger.sites.map((entry) => entry.site)).toEqual(["kakuyomu"]);
    const known = ledger({ siteProfiles: [{ site: "kakuyomu", workId: "1177000000000000001" }] });
    expect(applyOwnWork(known, item)).toEqual({ ok: true, ledger: known, changes: [] });
  });

  test("作者の書いた欄・メモ・知らない欄は変えない。別の番号には書かない", () => {
    const mine = { site: "alphapolis", workId: "123456789", workUrl: "https://www.alphapolis.co.jp/novel/1/123456789", genre: "SF", note: "メモ", tags: ["船"], later: 1 };
    const applied = applyOwnWork(ledger({ siteProfiles: [mine] }), itemsOf(ALPHA)[0]);
    const { later, ...known } = mine;
    expect(applied.ok && applied.ledger.siteProfiles).toEqual([{ ...known, unknownFields: { later } }]);
    expect(applyOwnWork(ledger({ siteProfiles: [{ site: "alphapolis", workId: "222222222" }] }), itemsOf(ALPHA)[0]).ok).toBe(false);
  });

  test("2回当てても、2回目は変わらない", () => {
    const first = applyOwnWork(ledger(), itemsOf(ALPHA)[0]);
    expect(first.ok && applyOwnWork(first.ledger, itemsOf(ALPHA)[0])).toMatchObject({ changes: [] });
  });
});

test("枠の覚え：時差つきと Z の日時が混ざっても新旧を取り違えず、出さないの印を消さない", () => {
  const held = [{ site: "alphapolis", workId: "987654321", title: "今の題", ownedVia: "owner-page", lastSeenAt: "2026-12-31T15:00:00+09:00", hidden: true }] as const;
  const seen = (readAt: string) => [{ site: "alphapolis", workId: "987654321", title: "届いた題", readAt }] as const;
  // 15:00+09:00 は 06:00Z。字で比べると、07:00Z のほうが古く見える
  expect(noteSeenOwnWorks(held, seen("2026-12-31T05:00:00.000Z"))).toBe(held);
  expect(noteSeenOwnWorks(held, seen("2026-12-31T07:00:00.000Z"))).toMatchObject([{ title: "届いた題", hidden: true }]);
});
