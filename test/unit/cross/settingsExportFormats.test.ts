import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, test } from "vitest";
import {
  buildExportDocument,
  EXPORT_AUDIENCES,
  renderExportMarkdown,
} from "../../../src/core/settingsExportProfiles";
import { buildExportHtml, buildRelationGraphHtml } from "../../../src/core/settingsExportHtml";
import { buildExportCsvFiles } from "../../../src/core/settingsExportCsv";
import { buildExportDocx } from "../../../src/core/settingsExportDocx";
import { snapshotOf } from "../../../src/core/settingsExportDiff";
import {
  AUTHOR_NOTE_TEXT,
  FIXTURE_OPTIONS,
  HIDDEN_LOCATION_NAME,
  HIDDEN_NAME,
  fixtureData,
} from "../support/settingsExportFixture";

/**
 * 形式を増やしても、伏せるものは伏せたまま（F6、設計書6.75.1）。
 *
 * 0.32.6・0.32.8 では、Markdown の書き出しから**作者だけの印の人物の名前**と
 * **まだ出ていない人物**が、関係・呼称・使い手の欄を通って漏れていた。
 * 形式ごとに判断を書けば、同じ穴が形式の数だけ開く。ここでは**同じ材料を
 * 全形式に通し**、Markdown に出ないものがどこにも出ないことを見る。
 */

function allFormats(
  audience: (typeof EXPORT_AUDIENCES)[number],
  chapter: number | null,
  fromChapter: number | null = null
) {
  const document = buildExportDocument(audience, fixtureData(), {
    ...FIXTURE_OPTIONS,
    chapter,
    fromChapter,
  });
  const docx = unzipSync(buildExportDocx(document));
  return {
    markdown: renderExportMarkdown(document),
    html: buildExportHtml(document),
    csv: buildExportCsvFiles(document)
      .map((file) => file.content)
      .join("\n"),
    // 図は別のファイルに入るので、一緒に見る
    word: Object.entries(docx)
      .filter(([name]) => name === "word/document.xml" || name.endsWith(".svg"))
      .map(([, bytes]) => strFromU8(bytes))
      .join("\n"),
    graph: buildRelationGraphHtml(document) ?? "",
    snapshot: JSON.stringify(snapshotOf(document, FIXTURE_OPTIONS.at)),
  };
}

/** 資料の全部が入る形式。相関図だけの紙には、補足や場所は元から入らない */
function wholeFormats(...args: Parameters<typeof allFormats>) {
  const { graph: _graph, ...rest } = allFormats(...args);
  return rest;
}

describe("伏せるものは、どの形式にも出ない", () => {
  for (const audience of EXPORT_AUDIENCES) {
    for (const chapter of [null, 3]) {
      const label = `${audience}・${chapter === null ? "全話" : `第${chapter}話まで`}`;

      test(`${label}：作者だけの印の人物と、作者のメモ`, () => {
        for (const [format, text] of Object.entries(allFormats(audience, chapter))) {
          expect(text, `${format} に作者だけの人物`).not.toContain(HIDDEN_NAME);
          expect(text, `${format} に作者のメモ`).not.toContain(AUTHOR_NOTE_TEXT);
        }
      });
    }
  }

  test("第3話までなら、第9話で初めて出る人物はどの形式にも出ない", () => {
    for (const [format, text] of Object.entries(allFormats("editorial", 3))) {
      expect(text, format).not.toContain("白鳥");
      // 時点で絞ったら、いつ書かれたか分からない補足も出さない
      expect(text, format).not.toContain("資料向けの補足");
    }
  });

  test("第2〜3話に絞っても、作者だけの印の人物・作者のメモ・第9話の人物・補足はどの形式にも出ない", () => {
    for (const audience of EXPORT_AUDIENCES) {
      for (const [format, text] of Object.entries(allFormats(audience, 3, 2))) {
        expect(text, `${audience}・${format}`).not.toContain(HIDDEN_NAME);
        expect(text, `${audience}・${format}`).not.toContain(AUTHOR_NOTE_TEXT);
        expect(text, `${audience}・${format}`).not.toContain("白鳥");
        expect(text, `${audience}・${format}`).not.toContain("資料向けの補足");
      }
    }
  });

  test("全話ぶんの編集部向けなら、その人物も補足も出る（材料が効いている証拠）", () => {
    for (const [format, text] of Object.entries(wholeFormats("editorial", null))) {
      expect(text, format).toContain("白鳥");
      expect(text, format).toContain("資料向けの補足");
    }
  });
});

/*
  場所の位置関係（F1 の1段目。2026-10-09 の裁定）。書き出しにも出すが、
  読み手別の絞り込みに従う。伏せた場所が相手の関係は、名前も方角も出ない。
*/
describe("場所の位置関係は、伏せた場所が相手のものを出さない", () => {
  for (const audience of EXPORT_AUDIENCES) {
    for (const chapter of [null, 3]) {
      test(`${audience}・${chapter === null ? "全話" : `第${chapter}話まで`}：伏せた場所の名前と、その関係の値`, () => {
        for (const [format, text] of Object.entries(allFormats(audience, chapter))) {
          expect(text, `${format} に伏せた場所`).not.toContain(HIDDEN_LOCATION_NAME);
          expect(text, `${format} に伏せた場所への方角`).not.toContain("地下");
          expect(text, `${format} に伏せた場所への距離`).not.toContain("徒歩3分");
        }
      });
    }
  }

  test("編集部向けの全話ぶんなら、出してよい関係は全形式に出る（材料が効いている証拠）", () => {
    for (const [format, text] of Object.entries(wholeFormats("editorial", null))) {
      expect(text, format).toContain("王都の中");
      expect(text, format).toContain("港に隣接");
      expect(text, format).toContain("港の東");
      expect(text, format).toContain("港から船で1日");
    }
  });

  test("CSV の場所の表には「位置関係」の列がある", () => {
    const document = buildExportDocument("editorial", fixtureData(), {
      ...FIXTURE_OPTIONS,
      chapter: null,
    });
    const locations = buildExportCsvFiles(document).find((file) => file.kind === "locations");
    expect(locations?.content.split("\r\n")[0]).toContain("位置関係");
  });

  test("第3話までなら、第5話で分かる関係は出さない", () => {
    for (const [format, text] of Object.entries(wholeFormats("editorial", 3))) {
      expect(text, format).toContain("港の東");
      expect(text, format).not.toContain("船で1日");
    }
  });

  test("外観だけのイラスト発注向けには出さない", () => {
    for (const [format, text] of Object.entries(allFormats("illustration", null))) {
      expect(text, format).not.toContain("港に隣接");
    }
  });
});

/** 人物相関図は、登場人物の章の前に入り、同じ関門を通る（作者の答え 2026-12-29、D0175。設計書6.38.6） */
describe("人物相関図", () => {
  const document = (chapter: number | null, audience: (typeof EXPORT_AUDIENCES)[number] = "editorial") =>
    buildExportDocument(audience, fixtureData(), { ...FIXTURE_OPTIONS, chapter });

  test("全話ぶんなら、図にできる形式の全部に、登場人物の章より前に入る", () => {
    const html = buildExportHtml(document(null));
    expect(html.indexOf('class="sheet"')).toBeGreaterThan(0);
    expect(html.indexOf('class="sheet"')).toBeLessThan(html.indexOf("<h2>登場人物</h2>"));
    expect(buildRelationGraphHtml(document(null))).toContain("白鳥");
    const names = Object.keys(unzipSync(buildExportDocx(document(null))));
    expect(names).toContain("word/media/graph1.svg");
  });

  test("話数で絞ると、始まった話の記録が無い関係は図に入れず、数を知らせる", () => {
    const data = fixtureData();
    const [first, ...rest] = data.characters;
    const limited = buildExportDocument(
      "editorial",
      {
        ...data,
        characters: [
          {
            ...first,
            relations: [
              { name: "図の相手", relation: "旧友", firstChapter: 2 },
              { name: "図の相手", relation: "黒幕" },
              { name: "図の相手", relation: "仇", firstChapter: 8 },
            ],
          },
          { ...first, id: "char_900", name: "図の相手", aliases: [], relations: [] },
          ...rest,
        ],
      },
      { ...FIXTURE_OPTIONS, chapter: 3 }
    );
    const svg = buildRelationGraphHtml(limited) ?? "";
    expect(svg).toContain("旧友");
    expect(svg).not.toContain("黒幕");
    expect(svg).not.toContain("仇");
    expect(svg).toContain("いつの話の関係か確かめられないもの（1件）");
  });

  test("話数で絞ると、別名の相手の正体を、図でも関係の行でも明かさない", () => {
    const data = fixtureData();
    const [first] = data.characters;
    const input = {
      ...data,
      characters: [
        {
          ...first,
          relations: [
            { name: "仮面の男", relation: "宿敵", firstChapter: 2 },
            { name: "見本の兄", relation: "兄", firstChapter: 1 },
          ],
        },
        { ...first, gender: "男性", id: "char_900", name: "見本の兄", aliases: ["仮面の男"], relations: [] },
      ],
    };
    const limited = buildExportDocument("editorial", input, { ...FIXTURE_OPTIONS, chapter: 3 });
    expect(buildRelationGraphHtml(limited)).not.toContain("宿敵");
    expect(buildExportHtml(limited)).toContain("仮面の男（宿敵）、見本の兄（兄）");
    const all = buildExportHtml(buildExportDocument("editorial", input, { ...FIXTURE_OPTIONS, chapter: null }));
    expect(all).toContain("仮面の男（兄）");
    expect(all).toContain("関係の移り変わり");
  });

  test("絞って1本も残らないときも、外した数だけは知らせる", () => {
    const limited = document(9);
    expect(limited.relations?.graph.edges).toEqual([]);
    expect(buildRelationGraphHtml(limited)).toBeNull();
    expect(buildExportHtml(limited)).toContain("いつの話の関係か確かめられないもの");
  });

  test("関係を出さない提供先には入らない。所属・役割を出さない提供先では、図にも出さない", () => {
    expect(document(null, "introduction").relations).toBeNull();
    const illustration = document(null, "illustration").relations;
    expect(illustration?.grouped).toBe(false);
    expect(illustration?.graph.nodes.every((node) => node.affiliation === null && node.who === undefined)).toBe(true);
  });
});
