import { describe, expect, test } from "vitest";
import { buildNewWorkEnvelope } from "../../../src/core/newWorkEnvelope";

/** ネオページの作品の登録（設計書6.79.11）。形はヘルパーの `parseWorkEnvelope` との約束 */
describe("作品の登録用の封筒", () => {
  test("作品名・あらすじ・タグが入り、改行は LF、タグの重なりは1つになる", () => {
    const made = buildNewWorkEnvelope({ title: " 霧の港 ", synopsis: "一行目\r\n二行目\n", tags: ["海", " 海 ", "旅"] });
    expect(made).toMatchObject({ ok: true, omitted: "" });
    expect(made.ok && JSON.parse(made.text)).toEqual({ "novelai-work": 1, site: "neopage", title: "霧の港", synopsis: "一行目\n二行目", tags: ["海", "旅"] });
  });

  test("空の欄は書かず、あらすじが無いことを言う", () => {
    const made = buildNewWorkEnvelope({ title: "霧の港", synopsis: " ", tags: [] });
    expect(made.ok && JSON.parse(made.text)).toEqual({ "novelai-work": 1, site: "neopage", title: "霧の港" });
    expect(made.ok && made.omitted).toContain("あらすじ");
  });

  test("ヘルパーが封筒ごと断るタグ（読点・コンマ・改行入り）は載せない", () => {
    const made = buildNewWorkEnvelope({ title: "あ", synopsis: "い", tags: ["海、山", "a,b", "川\n", "空"] });
    expect(made.ok && JSON.parse(made.text).tags).toEqual(["川", "空"]);
  });

  test("上限：作品名とタグは断る。長いあらすじは切らずに外して言う。字は見た目の数で数える", () => {
    expect(buildNewWorkEnvelope({ title: "𠮷".repeat(60), synopsis: "い", tags: [] }).ok).toBe(true);
    expect(buildNewWorkEnvelope({ title: "あ".repeat(61), synopsis: "い", tags: [] })).toMatchObject({ ok: false });
    expect(buildNewWorkEnvelope({ title: "あ", synopsis: "い", tags: [..."123456789"] })).toMatchObject({ ok: false });
    const long = buildNewWorkEnvelope({ title: "あ", synopsis: "い".repeat(1001), tags: [] });
    expect(long.ok && JSON.parse(long.text).synopsis).toBeUndefined();
    expect(long.ok && long.omitted).toContain("1001字");
  });
});
