import { describe, expect, test } from "vitest";
import { longNarouRubyNotice, unescapedKeptNotice } from "../../../src/core/narouRuby";
import { parenRubyLineMark } from "../../../src/core/parenRuby";
import { convertForPosting } from "../../../src/core/postingConvert";
import { postingCopyTargetFor } from "../../../src/core/postingCopyTargets";
import { fromSiteNotation } from "../../../src/core/ruby";
import type { PostingSiteId } from "../../../src/models/posting";

/**
 * 小説家になろうのルビの決まり（公式ヘルプ。2027-01-01 に作者が画面で確かめた。設計書6.12.10）：
 * 語は1〜10文字・読みは10文字まで／縦線を省けるのは、漢字の語に、かなの読みのとき／
 * 漢字の直後の丸括弧も、かなだけならルビになる／`｜(かな)` はルビにしない印
 */
const kept = (word: string, line = "") => ({ word, line, decidedAt: "" });
const to = (site: PostingSiteId, text: string, keptParens: ReturnType<typeof kept>[] = []) =>
  convertForPosting(text, postingCopyTargetFor(site), { keptParens }).text;

describe("なろう宛ての傍点", () => {
  test("10文字を超える傍点は、10文字以下ずつのルビに分ける。取り込み直しても字は変わらない", () => {
    const out = to("narou", "「{{あいうえおかきくけこさしすせ}}」");
    expect(out).toBe("「｜あいうえおかきくけこ《・・・・・・・・・・》｜さしすせ《・・・・》」");
    expect(fromSiteNotation(out).replace(/[{}]/g, "")).toBe("「あいうえおかきくけこさしすせ」");
    expect(to("narou", "《《あいうえおかきくけこさ》》")).toBe("｜あいうえおかきくけこ《・・・・・・・・・・》｜さ《・》");
    expect(to("narou", "｜あいうえおかきくけこさ《・・・》")).toBe("｜あいうえおかきくけこ《・・・・・・・・・・》｜さ《・》");
  });

  test("10文字ちょうどまでと、ほかのサイトは分けない", () => {
    expect(to("narou", "{{あいうえおかきくけこ}}")).toBe("｜あいうえおかきくけこ《・・・・・・・・・・》");
    expect(to("kakuyomu", "{{あいうえおかきくけこさしすせ}}")).toBe("《《あいうえおかきくけこさしすせ》》");
    // 字数の決まりを確かめていないサイトは変えない
    expect(to("alphapolis", "{{あいうえおかきくけこさ}}")).toBe("｜あいうえおかきくけこさ《・・・・・・・・・・・》");
  });

  test("2つ組の字と、濁点を足した字の途中では切らない", () => {
    for (const unit of ["𠮟", "か\u3099", "👩‍👧"]) {
      const parts = [...to("narou", `{{${unit.repeat(12)}}}`).matchAll(/｜([^《]+)《(・+)》/g)];
      expect(parts.length).toBeGreaterThan(1);
      expect(parts.map((one) => one[1]).join("")).toBe(unit.repeat(12));
      for (const [, base, dots] of parts) {
        expect(base.length % unit.length).toBe(0);
        expect(dots.length).toBe(base.length / unit.length);
        expect(Array.from(base).length).toBeLessThanOrEqual(10);
      }
    }
  });

  test("縦線の無い傍点には縦線を付ける（省けるのは、かなの読みのときだけ）", () => {
    expect(to("narou", "これは大事《・・》だ。港《みなと》へ")).toBe("これは｜大事《・・》だ。港《みなと》へ");
  });
});

describe("ルビにならない見込みのルビを知らせる", () => {
  test.each([
    ["語が11文字", "｜あいうえおかきくけこさ《よみ》", 1],
    ["読みが11文字", "｜漢字《あいうえおかきくけこさ》", 1],
    ["使えない記号", "｜Ａ&Ｂ《えーびー》", 1],
    ["縦線なしで読みが長い", "漢字《あいうえおかきくけこさ》", 1],
    ["10文字ずつ", "｜あいうえおかきくけこ《あいうえおかきくけこ》", 0],
    ["ふつうの括弧として使った《》", "彼は《とても長い名前の魔法の書物》を開いた", 0],
  ])("%s", (_name, text, count) => {
    const notice = longNarouRubyNotice(text, "narou");
    if (count === 0) expect(notice).toBeUndefined();
    else expect(notice).toContain(`${count}か所`);
    expect(longNarouRubyNotice(text, "kakuyomu")).toBeUndefined();
  });
});

describe("ルビを避ける縦線（｜(かな)）", () => {
  const text = "山田太郎｜(やまだたろう)と港《みなと》へ。次郎|（じろう）も。";
  test("なろうとネオページでは残し、ほかのサイトでは外す", () => {
    expect(to("narou", text)).toBe(text);
    expect(to("neopage", text)).toContain("山田太郎｜(やまだたろう)");
    expect(to("kakuyomu", text)).toBe("山田太郎(やまだたろう)と港《みなと》へ。次郎（じろう）も。");
    expect(to("alphapolis", text)).toBe("山田太郎(やまだたろう)と港《みなと》へ。次郎（じろう）も。");
    expect(to("note", text)).toBe("山田太郎(やまだたろう)と港（みなと）へ。次郎（じろう）も。");
  });
  test("読みに括弧を入れたルビの縦線は外さない（波括弧が読者に見えない）", () => {
    for (const site of ["kakuyomu", "alphapolis", "note"] as const) expect(to(site, "{漢字|（かな）}だ"), site).not.toMatch(/[{}]/);
  });
  test("表の区切りの縦線と、ルビの縦線は外さない", () => {
    expect(to("note", "| 名 | 読 |\n|---|---|\n|太郎|(たろう)|")).toContain("|太郎|(たろう)|");
    expect(to("kakuyomu", "｜思い出《おもいで》と太郎｜（1980年）")).toBe("｜思い出《おもいで》と太郎｜（1980年）");
  });
});

describe("「そのまま」と決めた丸括弧は、なろうでルビにしない", () => {
  test("直前に縦線を置く。決めていない所は変えない", () => {
    expect(to("narou", "お酒(アルコール)だ。\r\n刻守（ときもり）へ。", [kept("酒（アルコール）")])).toBe("お酒｜(アルコール)だ。\r\n刻守（ときもり）へ。");
    expect(to("narou", "お酒(アルコール)だ。")).toBe("お酒(アルコール)だ。");
  });
  test("その行だけ・1行に何か所も", () => {
    const line = "酒（さけ）と酒（さけ）。";
    expect(to("narou", `${line}\n別の酒（さけ）。`, [kept("酒（さけ）", parenRubyLineMark("酒（さけ）", line))])).toBe("酒｜（さけ）と酒｜（さけ）。\n別の酒（さけ）。");
  });
  test("足した縦線を、うしろのルビの始まりと読ませない", () => {
    expect(to("narou", "お酒(アルコール)を港《みなと》と｜灯《ひ》で。", [kept("酒（アルコール）")])).toBe("お酒｜(アルコール)を｜港《みなと》と｜灯《ひ》で。");
  });
  // 縦線のあと10文字以内に《が来ると、そこまでを語とするルビになる（見直しで見つけた。2027-01-01）
  test.each([
    ["かなのあとの《》", "彼は酒(アルコール)を《鑑定》した。"],
    ["漢字のあとの、かなでない《》", "酒(アルコール)と鬼《悪魔》"],
    ["かなの語の《》", "酒(アルコール)とベル《りん》"],
  ])("すぐうしろに、ふつうの括弧の《》があれば縦線を置かず、数を言う：%s", (_name, text) => {
    expect(to("narou", text, [kept("酒（アルコール）")])).toBe(text);
    expect(unescapedKeptNotice(text, [kept("酒（アルコール）")])).toContain("1か所");
  });
  test("《》が遠い・間に縦線がある・傍点になる《《》》なら、縦線を置く", () => {
    const sake = [kept("酒（アルコール）")];
    expect(to("narou", "酒(アルコール)を飲んでから、彼は《鑑定》した。", sake)).toBe("酒｜(アルコール)を飲んでから、彼は《鑑定》した。");
    expect(to("narou", "酒(アルコール)を《《大事》》に", sake)).toBe("酒｜(アルコール)を｜大事《・・》に");
    expect(to("narou", "酒(アルコール)と{港|みなと}", sake)).toBe("酒｜(アルコール)と｜港《みなと》");
    expect(to("narou", "酒(アルコール)と酒(アルコール)を《鑑定》", sake)).toBe("酒｜(アルコール)と酒(アルコール)を《鑑定》".replace("と酒(", "と酒("));
    expect(unescapedKeptNotice("酒(アルコール)だ。", sake)).toBe("");
  });
  test("ほかのサイトと、作者が縦線を付けたルビは変えない", () => {
    expect(to("kakuyomu", "お酒(アルコール)だ。", [kept("酒（アルコール）")])).toBe("お酒(アルコール)だ。");
    expect(to("narou", "｜花子（はなこ）", [kept("花子（はなこ）")])).toBe("｜花子（はなこ）");
  });
});
