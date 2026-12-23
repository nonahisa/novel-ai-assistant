import { describe, expect, it } from "vitest";
import { isSameTopic, topicWords } from "../../../src/core/topicSimilarity";

/** topic の語の揺れ（設計書6.88.6）。本物の語は 2026-12-23 の記録①のもの */
describe("言い方の違う topic をつなぐ", () => {
  it.each([
    ["王が亡くなった", "王の死"],
    ["盗んだのは番頭だ。床板の下に袋がある", "番頭が盗んだのだ"],
    ["宿を売ること", "この宿を売ることにした"],
    ["金庫の番号", "店の金庫の番号"],
    // 1つの言葉でも、一字一句同じなら同じ
    ["番号", "番号"],
  ])("つなぐ：%s／%s", (a, b) => {
    expect(isSameTopic(a, b)).toBe(true);
    expect(isSameTopic(b, a)).toBe(true);
  });

  it.each([
    // 短い一般の語だけの重なり
    ["番号", "金庫の番号"],
    ["電話の番号", "金庫の番号"],
    ["娘の名", "娘の名前"],
    ["男の名前", "男の名前と場所"],
    // 1つの言葉だけの重なり（記録①の chishiki-02。「抜け穴」は1語と数える）
    ["抜け穴", "この井戸の底には、抜け穴がある"],
    ["白鳥丸は岬の沖で沈んだ", "船が沈んだこと"],
    // 同じ人物の別の事柄
    ["王の死", "王の病"],
    ["番頭が盗んだ金", "番頭が盗んだ袋"],
    // 打ち消しの有無
    ["宿を売ること", "宿を売らないこと"],
    ["", ""],
  ])("つながない：%s／%s", (a, b) => {
    expect(isSameTopic(a, b)).toBe(false);
    expect(isSameTopic(b, a)).toBe(false);
  });

  it("助詞や「この」「こと」は言葉に数えない", () => {
    expect(topicWords("この宿を売ることにした")).toEqual(["宿", "売"]);
    expect(topicWords("井戸の底の抜け穴")).toEqual(["井戸", "底", "抜け穴"]);
  });
});
