import { describe, expect, test } from "vitest";
import {
  allowedFactContradictionFileBody,
  allowedFactContradictionSides,
  allowedFactContradictionTitle,
  describeAllowedReach,
  emptyAllowedFactContradictionSet,
  parseAllowedFactContradictionSet,
  withAllowedFactContradiction,
  withoutAllowedFactContradiction,
  type AllowedFactContradiction,
} from "../../../src/models/allowedFactContradiction";

/**
 * 事実の照合の容認リスト（設計書6.88.8）。作者が書いたデータとして扱う：
 * 壊れていれば止める・手で書いた件を書き戻しで消さない・自動で消さない。
 */

const entry: AllowedFactContradiction = {
  key: "aaa",
  scope: "value",
  type: "状態",
  subject: "春人",
  predicate: "怪我",
  before: "左の足首",
  after: "右足のギプス",
  beforeChapter: 2,
  afterChapter: 4,
  decidedAt: "2026-12-10T00:00:00.000Z",
};

describe("読む", () => {
  test("壊れた JSON は直さずに例外を投げる", () => {
    expect(() => parseAllowedFactContradictionSet([])).toThrow();
    expect(() => parseAllowedFactContradictionSet({ entries: "aaa" })).toThrow();
    expect(() => parseAllowedFactContradictionSet({})).toThrow();
  });

  test("書いて読むと同じになる", () => {
    const set = withAllowedFactContradiction(emptyAllowedFactContradictionSet(), entry)!;
    const body = JSON.parse(JSON.stringify(allowedFactContradictionFileBody(set)));
    expect(parseAllowedFactContradictionSet(body).entries).toEqual([entry]);
  });

  test("鍵の無い件・同じ鍵の2件目は読み飛ばし、書き戻すときは残す", () => {
    const raw = { schemaVersion: 1, entries: [entry, { subject: "千夏" }, { ...entry }, "覚え書き"] };
    const set = parseAllowedFactContradictionSet(raw);
    expect(set.entries).toEqual([entry]);
    expect(allowedFactContradictionFileBody(set).entries).toEqual(raw.entries);
  });

  test("鍵だけの件でも効く（ほかの欄は作者が読むための写し）", () => {
    const set = parseAllowedFactContradictionSet({ entries: [{ key: "bbb" }] });
    expect(set.entries).toHaveLength(1);
    expect(set.entries[0].beforeChapter).toBeNull();
  });
});

describe("出し入れ", () => {
  test("同じ鍵が既にあれば書かない", () => {
    const one = withAllowedFactContradiction(emptyAllowedFactContradictionSet(), entry)!;
    expect(withAllowedFactContradiction(one, { ...entry, decidedAt: "" })).toBeUndefined();
  });

  test("外すと、同じ鍵の2件目も一緒に外れる（残すと次に読んだとき効き直す）", () => {
    const set = parseAllowedFactContradictionSet({
      entries: [entry, { ...entry }, { subject: "千夏" }],
    });
    const next = withoutAllowedFactContradiction(set, "aaa")!;
    expect(allowedFactContradictionFileBody(next).entries).toEqual([{ subject: "千夏" }]);
    expect(withoutAllowedFactContradiction(next, "aaa")).toBeUndefined();
  });
});

test("一覧の見出しと両側の書き方", () => {
  expect(allowedFactContradictionTitle(entry)).toBe("春人の怪我");
  expect(allowedFactContradictionSides(entry)).toBe("第2話：左の足首 ／ 第4話：右足のギプス");
  // 設定資料の側は話数が無い
  expect(allowedFactContradictionSides({ ...entry, beforeChapter: null })).toBe(
    "左の足首 ／ 第4話：右足のギプス"
  );
});

test("登録の知らせは、どの話でも効くのか、この場面だけなのかを言う", () => {
  expect(describeAllowedReach(entry)).toBe("同じ項目の同じ値の組は、別の話でも出しません。");
  expect(describeAllowedReach({ ...entry, scope: "scene" })).toBe(
    "効くのはこの場面（第2話と第4話の組）だけで、別の話で起きれば、また出します。"
  );
  expect(describeAllowedReach({ ...entry, scope: "scene", afterChapter: 2 })).toContain("（第2話）");
  expect(describeAllowedReach({ ...entry, scope: "scene", beforeChapter: null })).toContain(
    "この場面だけ"
  );
});
