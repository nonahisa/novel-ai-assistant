/**
 * 本と紙のルビの組み方（設計書6.33.7）。
 *
 * 見た目（頭がそろうか・隣の字にかからないか）はブラウザで測るもので、ここでは
 * 「どの決まりに当たるか」「字が1つも変わらないか」「前の形へ戻せるか」を見る。
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, test } from "vitest";
import { buildCharacterPageFragment } from "../../../src/core/epubCharacterPage";
import { buildEpub, buildEpubCss } from "../../../src/core/epubPackage";
import { buildChapterFragment } from "../../../src/core/epubXhtml";
import { escapeHtml } from "../../../src/core/htmlEscape";
import { buildPrintHtml } from "../../../src/core/printHtml";
import { closingAfterRuby, parseRubyLayout, rubyElement, rubyShape, type RubyLayout } from "../../../src/core/rubyLayout";
import { defaultBookConfig } from "../../../src/models/book";

const BODY = [
  "　{朝|あさ}の{紅葉|もみ}と{煙草|たばこ}、{志|こころざし}ある{山羊|やぎひつじ}と{{傍点}}{鳥|とり}。",
  "　{12|じゅうに}時の{大金持|おおがねもちども}は、{A&B|えーあんどびー}と{<b>|びい}。",
].join("\n");

const LAYOUTS: RubyLayout[] = ["shoulder", "center"];

function chapter(layout: RubyLayout | undefined, vertical = true): string {
  return buildChapterFragment(
    { heading: "第1話", body: BODY, notation: "curly" },
    { collapseBlankLines: true, vertical, ...(layout ? { rubyLayout: layout } : {}) }
  );
}

function print(layout: RubyLayout | undefined): string {
  return buildPrintHtml({
    workTitle: "見本",
    preset: "bunko-vertical",
    episodes: [{ heading: "第1話", body: BODY, notation: "curly" }],
    ...(layout ? { rubyLayout: layout } : {}),
  });
}

const textOf = (html: string): string => html.replace(/<[^>]*>/g, "");

describe("決まりの分け方", () => {
  test("漢字2字に読みが2字なら均等", () => {
    expect(rubyShape("紅葉", "もみ")).toEqual({ kind: "even" });
    expect(rubyShape("人々", "ひと")).toEqual({ kind: "even" });
    // サロゲートペアの漢字も1字と数える
    expect(rubyShape("𠮟咤", "しつ")).toEqual({ kind: "even" });
  });

  test("漢字2字でなければ均等にしない", () => {
    expect(rubyShape("朝", "あさ")).toEqual({ kind: "plain" });
    expect(rubyShape("あれ", "それ")).toEqual({ kind: "plain" });
    expect(rubyShape("大金持", "おお")).toEqual({ kind: "plain" });
  });

  test("親文字に収まる長さなら、頭にそろえるだけ", () => {
    expect(rubyShape("煙草", "たばこ")).toEqual({ kind: "plain" });
    expect(rubyShape("漢字", "かんじい")).toEqual({ kind: "plain" });
  });

  test("漢字2字より長ければ間を半角空け、足りないぶんは後ろを空ける", () => {
    expect(rubyShape("山羊", "やぎひつじ")).toEqual({ kind: "long", gap: 0.5, tail: 0 });
    expect(rubyShape("山羊", "やぎとひつじ")).toEqual({ kind: "long", gap: 0.5, tail: 0.5 });
  });

  test("漢字1字と3字以上は、後ろだけを空ける", () => {
    expect(rubyShape("志", "こころ")).toEqual({ kind: "long", gap: 0, tail: 0.5 });
    expect(rubyShape("大金持", "おおがねもち")).toEqual({ kind: "plain" });
    expect(rubyShape("大金持", "おおがねもちども")).toEqual({ kind: "long", gap: 0, tail: 1 });
  });

  test("半角の字は半分の幅で数える", () => {
    expect(rubyShape("12", "じゅうに")).toEqual({ kind: "long", gap: 0, tail: 1 });
    expect(rubyShape("漢", "kana")).toEqual({ kind: "plain" });
  });
});

describe("すぐあとが句読点・閉じかっこ", () => {
  const long = (base: string, reading: string, following: string): string =>
    rubyElement(base, reading, "shoulder", escapeHtml, following);

  test("はみ出したぶんだけ句読点を引き寄せ、間を空けない", () => {
    expect(long("桜", "さくら", "、四字")).toBe(
      '<ruby style="margin-inline-end:-0.5em"><span style="margin-inline-end:0.5em">桜</span><rt>さくら</rt></ruby>'
    );
    for (const following of ["。", "，", "．", "」と", "』", "）", "】", "〉", "》", "〕", "］", "｝", "〟"]) {
      expect(long("湖", "みずうみ", following)).toContain('<ruby style="margin-inline-end:-1em">');
    }
  });

  test("句読点の幅よりはみ出すぶんは、句読点の後ろで空ける（その先の字にかけない）", () => {
    expect(long("志", "こころざし", "、山")).toContain('<ruby style="margin-inline-end:-1.5em">');
    const after = (base: string, reading: string, text: string, layout: RubyLayout = "shoulder") =>
      closingAfterRuby({ base, reading }, text, layout, escapeHtml);
    expect(after("志", "こころざし", "、山")).toEqual({ html: '<span style="margin-inline-end:0.5em">、</span>', rest: "山" });
    expect(after("12", "じゅうにがつ", ")の")).toEqual({ html: '<span style="margin-inline-end:1.5em">)</span>', rest: "の" });
    // 足りている・句読点でない・真ん中そろえでは、字に触らない
    expect(after("志", "こころざし", "。」山")).toEqual({ html: "", rest: "。」山" });
    expect(after("志", "こころざし", "と山")).toEqual({ html: "", rest: "と山" });
    expect(after("志", "こころざし", "、山", "center")).toEqual({ html: "", rest: "、山" });
  });

  test("後ろの空きも、EPUBとPDFの両方へ届き、字は変わらない", () => {
    const body = "　{志|こころざし}、山を{志|こころざし}。」";
    const make = (rubyLayout: RubyLayout) => [
      buildChapterFragment({ heading: "第1話", body, notation: "curly" }, { collapseBlankLines: true, vertical: true, rubyLayout }),
      buildPrintHtml({ workTitle: "見本", preset: "bunko-vertical", rubyLayout, episodes: [{ heading: "第1話", body, notation: "curly" }] }),
    ];
    for (const html of make("shoulder")) expect(html).toContain('</ruby><span style="margin-inline-end:0.5em">、</span>山を');
    for (const html of make("center")) expect(html).toContain("</ruby>、山を");
    expect(textOf(make("shoulder")[0])).toBe(textOf(make("center")[0]));
  });

  test("ふつうの字・始めのかっこ・行の終わりでは、今までどおり空ける", () => {
    for (const following of ["", "を見る", "「と", "！", "――", "　"]) {
      expect(long("桜", "さくら", following)).toBe(long("桜", "さくら", ""));
      expect(long("桜", "さくら", following)).not.toContain("<ruby style");
    }
  });

  test("漢字2字の間の空きはそのまま。はみ出さないルビには何も足さない", () => {
    expect(long("山羊", "やぎひつじ", "、")).toBe(long("山羊", "やぎひつじ", ""));
    expect(long("山羊", "やぎとひつじ", "、")).toContain('<ruby style="margin-inline-end:-0.5em"><span style="margin-inline-end:0.5em">山</span>');
    expect(long("朝", "あさ", "、")).toBe("<ruby>朝<rt>あさ</rt></ruby>");
  });

  test("真ん中そろえでは変わらない", () => {
    expect(rubyElement("桜", "さくら", "center", escapeHtml, "、")).toBe("<ruby>桜<rt>さくら</rt></ruby>");
  });

  test("EPUBとPDFの本文から届く。続きがルビや傍点のときは引き寄せない", () => {
    const body = "　{桜|さくら}、{湖|みずうみ}を{志|こころざし}{山|やま}と{海|うみなり}{{、}}";
    const htmls = [
      buildChapterFragment({ heading: "第1話", body, notation: "curly" }, { collapseBlankLines: true, vertical: true }),
      buildPrintHtml({ workTitle: "見本", preset: "bunko-vertical", episodes: [{ heading: "第1話", body, notation: "curly" }] }),
    ];
    for (const html of htmls) expect(html.match(/<ruby style="[^"]*"/g)).toEqual(['<ruby style="margin-inline-end:-0.5em"']);
  });
});

describe("字を変えない", () => {
  test("EPUBの本文の字の並びは、どちらの組み方でも同じ（縦書き・横書き）", () => {
    for (const vertical of [true, false]) {
      expect(textOf(chapter("shoulder", vertical))).toBe(textOf(chapter("center", vertical)));
    }
  });

  test("PDFのもとの本文の字の並びも同じ", () => {
    const body = (html: string): string => textOf(html.slice(html.indexOf('id="print-source"')));
    expect(body(print("shoulder"))).toBe(body(print("center")));
  });

  test("空きを作る札の中でも、字は逃がす", () => {
    for (const layout of LAYOUTS) {
      expect(chapter(layout)).toContain("&lt;b&gt;");
      expect(chapter(layout)).not.toContain("<b>");
    }
  });

  test("1つのルビは <ruby> 1つのまま（面に割るスクリプトが1つに数える）", () => {
    for (const [base, reading] of [["紅葉", "もみ"], ["山羊", "やぎとひつじ"], ["志", "こころざし"]]) {
      const html = rubyElement(base, reading, "shoulder", escapeHtml);
      expect(html.match(/<ruby/g)).toHaveLength(1);
      expect(html.match(/<rt>/g)).toHaveLength(1);
    }
  });
});

describe("真ん中そろえへ戻す", () => {
  test("ルビの札に、何も足さない", () => {
    expect(rubyElement("山羊", "やぎとひつじ", "center", escapeHtml)).toBe(
      "<ruby>山羊<rt>やぎとひつじ</rt></ruby>"
    );
    for (const html of [chapter("center"), print("center")]) {
      expect(html).not.toContain("ruby-even");
      expect(html).not.toContain("margin-inline-end:");
    }
  });

  test("CSSは前と同じ1行だけ", () => {
    for (const css of [buildEpubCss(true, {}, {}, undefined, "center"), print("center")]) {
      expect(css).toContain("\nruby { ruby-align: center; }\nrt {");
      expect(css).not.toContain("ruby-overhang");
    }
  });

  test("設定の値の読み違いは既定にする", () => {
    expect(parseRubyLayout("center")).toBe("center");
    for (const value of ["shoulder", "まんなか", undefined, null, 1]) {
      expect(parseRubyLayout(value)).toBe("shoulder");
    }
  });
});

describe("本の全部の面へ届く", () => {
  const book = (layout: RubyLayout | undefined): Record<string, string> => {
    const files = unzipSync(
      buildEpub({
        config: defaultBookConfig("見本"),
        chapters: [{ heading: "第1話", body: BODY, notation: "curly" }],
        cover: null,
        backCover: null,
        identifier: "urn:uuid:00000000-0000-4000-8000-000000000000",
        modified: "2026-12-23T00:00:00Z",
        ...(layout ? { rubyLayout: layout } : {}),
      })
    );
    return Object.fromEntries(
      Object.entries(files).filter(([name]) => /\.(css|xhtml)$/.test(name)).map(([name, data]) => [name, strFromU8(data)])
    );
  };

  test("省略すると肩付き", () => {
    expect(book(undefined)).toEqual(book("shoulder"));
    expect(chapter(undefined)).toBe(chapter("shoulder"));
    expect(print(undefined)).toBe(print("shoulder"));
  });

  test("CSSと本文の両方が変わる", () => {
    const all = (layout: RubyLayout): string => Object.values(book(layout)).join("\n");
    expect(all("shoulder")).toContain("ruby-align: start");
    expect(all("shoulder")).toContain('<ruby class="ruby-even">紅葉');
    expect(all("center")).not.toMatch(/ruby-align: start|ruby-even/);
  });

  test("登場人物の面の名前も同じ決まり", () => {
    const entry = { name: "志", reading: "こころざし", summary: "", iconHref: null };
    expect(buildCharacterPageFragment([entry])).toContain('<span style="margin-inline-end:1.5em">志</span><rt>');
    expect(buildCharacterPageFragment([entry], undefined, undefined, "center")).toContain("<ruby>志<rt>");
  });
});
