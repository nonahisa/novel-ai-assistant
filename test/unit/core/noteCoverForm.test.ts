import { describe, expect, test } from "vitest";
import {
  NOTE_COVER_BOXES,
  NOTE_COVER_FORMS,
  NOTE_COVER_PLACEMENTS,
  NOTE_COVER_SERIES_MAX,
  NOTE_COVER_SERIES_STYLE,
  NOTE_COVER_SIZE,
  NOTE_COVER_TITLE_BREAK,
  NOTE_COVER_TITLE_KEEP,
  NOTE_COVER_TITLE_KEEP_QUOTE,
  noteCoverChoiceOf,
  noteCoverChoiceToKeep,
  noteCoverSeries,
  noteCoverStart,
} from "../../../src/core/noteCover";

/**
 * 扉絵の題の折り返しと、連載名の形と、字を置かない下の帯（作者の頼み 2026-12-20。設計書6.122）。
 * 実際の行の変わり目はブラウザが組むので、E2E `noteCoverTitle.test.ts` が見る
 */

const split = (title: string) => title.split(new RegExp(NOTE_COVER_TITLE_BREAK, "gu"));
const glue = (title: string, source: string) => title.replace(new RegExp(source, "gu"), "＋");

describe("題を先に分ける所", () => {
  test.each([
    ["『統合小説執筆環境』開発進捗報告6", ["『統合小説執筆環境』", "開発進捗報告6"]],
    ["同じ文を二つ見せたら、「食い違っています」と言われた", ["同じ文を二つ見せたら、", "「食い違っています」と言われた"]],
    ["できた！？「本当に！」と訊いた。終わり", ["できた！？", "「本当に！」と訊いた。", "終わり"]],
    ["「書ける」「読める」……次へ", ["「書ける」", "「読める」……", "次へ"]],
    ["道具（『無料』）の話", ["道具", "（『無料』）の話"]],
    ["「朝」・「昼」、「夜」", ["「朝」・", "「昼」、", "「夜」"]],
    ["雨の日", ["雨の日"]],
    ["Hello, World! (v1.5)", ["Hello, World! (v1.5)"]],
    ["", [""]],
  ])("%s", (title, want) => {
    expect(split(title)).toEqual(want);
    // 分けても字は減らない・増えない
    expect(split(title).join("")).toBe(title);
  });

  test("行の頭に置かない字の前と、空白のまわりでは分けない", () => {
    expect(split("終わり。」")).toEqual(["終わり。」"]);
    expect(split("完成！ 「次」 へ")).toEqual(["完成！ 「次」 へ"]);
  });
});

describe("切らない所", () => {
  test("漢字＋送り仮名1字＋漢字（食い違う・書き直す）はつなぐ。助詞はつながない", () => {
    expect(glue("食い違っています", NOTE_COVER_TITLE_KEEP)).toBe("食い＋違っています");
    expect(glue("書き直して読み返す", NOTE_COVER_TITLE_KEEP)).toBe("書き＋直して読み＋返す");
    expect(glue("本に書く。店で買う。山へ行く。雨の日", NOTE_COVER_TITLE_KEEP)).toBe("本に書く。店で買う。山へ行く。雨の日");
  });

  test("「…」と言われた は続けて読む", () => {
    expect(glue("「違う」と言われた", NOTE_COVER_TITLE_KEEP_QUOTE)).toBe("「違う」＋と＋言われた");
    expect(glue("『本』の話", NOTE_COVER_TITLE_KEEP_QUOTE)).toBe("『本』＋の話");
    expect(glue("『本』開発", NOTE_COVER_TITLE_KEEP_QUOTE)).toBe("『本』開発");
  });
});

describe("題字の枠", () => {
  test("どの置き場でも、下の約2割（X の題の札が重なる所）に字を置かない", () => {
    for (const [key, box] of Object.entries(NOTE_COVER_BOXES)) {
      expect(box.bottom, key).toBeLessThanOrEqual(NOTE_COVER_SIZE.height * 0.8);
      expect(box.top, key).toBeGreaterThanOrEqual(0);
      // いちばん大きい字（88px）の3行が入る高さ
      expect(box.bottom - box.top, key).toBeGreaterThanOrEqual(88 * 1.35 * 3);
      const left = box.align === "left" ? box.x : box.align === "right" ? box.x - box.width : box.x - box.width / 2;
      expect(left, key).toBeGreaterThanOrEqual(0);
      expect(left + box.width, key).toBeLessThanOrEqual(NOTE_COVER_SIZE.width);
    }
  });

  test("中央の題は前と同じく絵の真ん中（前に作った扉絵と見え方が変わらない）", () => {
    const { top, bottom, x, width } = NOTE_COVER_BOXES.center;
    expect([(top + bottom) / 2, x, width]).toEqual([335, 640, 1088]);
  });

  test("連載名は帯と題字に重ならない", () => {
    const { band, top, size } = NOTE_COVER_SERIES_STYLE;
    expect(band).toBeLessThan(NOTE_COVER_BOXES.series.x);
    expect(top + size * 1.35).toBeLessThanOrEqual(NOTE_COVER_BOXES.series.top);
  });

  test("形は AI に選ばせる置き場の一覧（P-56）に混ぜない。既定は前からの形", () => {
    expect([...NOTE_COVER_PLACEMENTS]).toEqual(["center", "bottomLeft", "topLeft", "bottomRight"]);
    expect(NOTE_COVER_FORMS.map((form) => form.key)).toEqual(["title", "series"]);
  });
});

describe("形と連載名の覚え", () => {
  test("形の合う値だけを受ける。知らない形・長すぎる連載名・違う型は捨てる", () => {
    expect(noteCoverChoiceOf({ form: "series", series: "作業場だより" })).toEqual({ form: "series", series: "作業場だより" });
    expect(noteCoverChoiceOf({ form: "series", series: "" })).toEqual({ form: "series", series: "" });
    expect(noteCoverChoiceOf({ form: "title" })).toEqual({ form: "title" });
    const longest = "あ".repeat(NOTE_COVER_SERIES_MAX);
    expect(noteCoverChoiceOf({ form: "series", series: longest })?.series).toBe(longest);
    for (const bad of [
      undefined,
      null,
      "series",
      [],
      {},
      { form: "band", series: "x" },
      { form: "series", series: 3 },
      { form: "series", series: longest + "あ" },
    ]) {
      expect(noteCoverChoiceOf(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });

  test("覚えがあればそれで始め、空も空のまま。無ければ題だけと作品の名前", () => {
    expect(noteCoverStart(undefined, "作品", "雨の日")).toEqual({ form: "title", series: "作品" });
    expect(noteCoverStart({ form: "series", series: "" }, "作品", "雨の日")).toEqual({ form: "series", series: "" });
    expect(noteCoverStart({ form: "series" }, "作品", "雨の日")).toEqual({ form: "series", series: "作品" });
  });

  test("連載名が初めの値のままなら形だけを覚える（前の連載名から作品の名前へ打ち直したときも）", () => {
    const untouched = { form: "series", series: "作品" } as const;
    expect(noteCoverChoiceToKeep(untouched, undefined, "作品", "雨の日")).toEqual({ form: "series" });
    expect(noteCoverChoiceToKeep(untouched, { form: "series", series: "だより" }, "作品", "雨の日")).toEqual({ form: "series" });
    const edited = { form: "series", series: "だより" } as const;
    expect(noteCoverChoiceToKeep(edited, undefined, "作品", "雨の日")).toEqual(edited);
  });

  test("空を覚えるのは作者が空にしたときだけ（題が作品の名前と同じで初めから空の欄は覚えない）", () => {
    const blank = { form: "series", series: "" } as const;
    expect(noteCoverChoiceToKeep(blank, undefined, "作品", "雨の日")).toEqual(blank);
    expect(noteCoverChoiceToKeep(blank, undefined, "作品", "作品")).toEqual({ form: "series" });
    expect(noteCoverChoiceToKeep(blank, { form: "series", series: "だより" }, "作品", "作品")).toEqual(blank);
    expect(noteCoverChoiceToKeep(blank, blank, "作品", "作品")).toEqual(blank);
  });
});

describe("連載名の初めの値", () => {
  test("作品の名前。記事の題と同じ・作品の外なら空", () => {
    expect(noteCoverSeries("作業場だより", "第1回")).toBe("作業場だより");
    expect(noteCoverSeries("雨の日", "雨の日")).toBe("");
    expect(noteCoverSeries(undefined, "雨の日")).toBe("");
    expect(Array.from(noteCoverSeries("あ".repeat(100), "題"))).toHaveLength(NOTE_COVER_SERIES_MAX);
  });
});
