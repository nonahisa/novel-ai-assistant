import { describe, expect, it } from "vitest";
import { composeParts } from "../../../src/core/editorRules";
import { RIGHT_IME_LINE_SOURCE } from "../../../src/core/rightImeLineScript";
import { tcyRuns } from "../../../src/core/tateChuYoko";

/**
 * 右傍線の入力欄で、ルビと傍点を組んで見せる（設計書6.25.2「ルビ・傍点の組み」）。画面に埋めるのと
 * 同じ文字列を動かす。画面とのつなぎは `test/e2e/manuscriptRlineChunks.test.ts`
 */
interface Chunk { start: number; end: number; baseStart: number; baseEnd: number; ruby: boolean; reading: string }
interface Run { start: number; end: number }
interface Format { start: number; end: number; style: string; thickness: string }
interface State { text: string; selection: number; anchor: number; composing: boolean; formats: Format[] }
interface Api {
  rlChunksOf(text: string, partsOf: (line: string) => unknown): Chunk[];
  rlRunsOutside(runs: Run[], chunks: Chunk[]): Run[];
  rlRenderHtml(state: State, runs: Run[], memos: [], chunks: Chunk[]): string;
}
const api = new Function(`${RIGHT_IME_LINE_SOURCE}\nreturn { rlChunksOf, rlRunsOutside, rlRenderHtml };`)() as Api;

const at = (text: string, selection: number, more: Partial<State> = {}): State => ({
  text, selection, anchor: selection, composing: false, formats: [], ...more,
});
function draw(state: State, mode: string): string {
  const chunks = api.rlChunksOf(state.text, (line) => composeParts(line, mode));
  return api.rlRenderHtml(state, api.rlRunsOutside(tcyRuns(state.text), chunks), [], chunks);
}
/** 見えている字（カーソルの印の幅の無い字は除く） */
const shown = (html: string): string => html.replace(/<rt[^>]*>[^<]*<\/rt>/g, "").replace(/<[^>]*>|&#8203;/g, "");

describe("右傍線の入力欄：ルビと傍点を組む", () => {
  it.each([
    ["curly", "彼は{漢字|かんじ}を{{強調}}した", "彼は漢字を強調した"],
    ["site", "彼は｜漢字《かんじ》を《《強調》》した", "彼は漢字を強調した"],
    ["site", "彼は漢字《かんじ》を《《強調》》した", "彼は漢字を強調した"],
  ])("%s の %s：読みは rt に、傍点は字ごとの印に", (mode, text, plain) => {
    const html = draw(at(text, 0), mode);
    expect(shown(html)).toBe(plain);
    expect(html).toContain("<rt>かんじ</rt></ruby>");
    expect(html.match(/rl-em/g)).toHaveLength(2);
  });

  it("書きかけ（読みが空・印が閉じていない）は、記法の字のまま", () => {
    for (const text of ["{漢字|}", "{{強調", "{漢字|かん"]) expect(shown(draw(at(text, 0), "curly"))).toBe(text);
  });

  it("カーソル・選び始めた端が中にある塊だけ、記法に戻す。端にあるときは組んだまま", () => {
    const text = "{漢字|かんじ}と{{強調}}";
    expect(shown(draw(at(text, 0), "curly"))).toBe("漢字と強調");
    expect(shown(draw(at(text, 8), "curly"))).toBe("漢字と強調");
    expect(shown(draw(at(text, 3), "curly"))).toBe("{漢字|かんじ}と強調");
    expect(shown(draw(at(text, text.length, { anchor: 3 }), "curly"))).toBe("{漢字|かんじ}と強調");
    expect(shown(draw(at(text, 11), "curly"))).toBe("漢字と{{強調}}");
  });

  it("変換中の字が掛かる塊は組まない", () => {
    const formats = [{ start: 0, end: 4, style: "solid", thickness: "thin" }];
    expect(shown(draw(at("{{強調}}", 6, { composing: true, formats }), "curly"))).toBe("{{強調}}");
  });

  it("塊の中の数字は立てない。塊の外は立てる", () => {
    const html = draw(at("{12|じゅうに}時12分", 0), "curly");
    expect(html.match(/tcy/g)).toHaveLength(1);
  });

  it("塊を全部選ぶと、読みにも選んだ色が付く", () => {
    expect(draw(at("{漢字|かんじ}", 8, { anchor: 0 }), "curly")).toContain('<rt class="rl-sel">');
  });

  it("どこにカーソルがあっても、箱は本文をすきまなく覆い、印は1つで、入れ物は閉じている", () => {
    const samples: Array<[string, string]> = [
      ["curly", "{漢字|かんじ}{{強調}}第12話　{12|x}\n\n{{𠮷}}{a<|&}……{漢|}\n{{あ}}"],
      ["site", "｜漢字《かんじ》漢字《かんじ》《《強調》》 《《あ》》\n彼《《12》》｜𠮷《よし》"],
    ];
    for (const [mode, text] of samples) {
      for (let caret = 0; caret <= text.length; caret++) {
        for (let anchor = 0; anchor <= text.length; anchor++) {
          const html = draw(at(text, caret, { anchor }), mode);
          let next = 0;
          for (const box of html.matchAll(/data-i="(\d+)" data-n="(\d+)"/g)) {
            expect(Number(box[1])).toBe(next);
            next += Number(box[2]);
          }
          expect(next).toBe(text.length);
          expect(html.match(/class="rl-caret"/g) ?? []).toHaveLength(/[\udc00-\udfff]/.test(text.charAt(caret)) ? 0 : 1);
          const open: string[] = [];
          for (const tag of html.matchAll(/<(\/?)([a-z]+)[^>]*>/g)) {
            if (tag[1]) expect(open.pop()).toBe(tag[2]);
            else open.push(tag[2]);
          }
          expect(open).toEqual([]);
        }
      }
    }
  }, 60_000);
});
