import { strToU8, zipSync, type Zippable } from "fflate";
import type { AiNote } from "../models/aiNote";
import { PRINT_PAGE, relationPages, type RelationPage } from "./relationGraphPrint";
import { relationsNote } from "./settingsExportProfiles";
import type {
  ExportDocument,
  ExportField,
  ExportRecord,
  ExportSection,
} from "./settingsExportProfiles";

/**
 * 提供先別の設定資料を、Word（.docx）にする（F6、設計書6.75.1）。
 *
 * **新しい依存は足さない。** .docx は「決まった名前の XML を ZIP に詰めた
 * もの」なので、EPUB と同じ fflate（`epubPackage.ts`）で組める。入れる部品は
 * 最小の5つ——`[Content_Types].xml`・`_rels/.rels`・`word/document.xml`・
 * `word/styles.xml`・`word/_rels/document.xml.rels`。これに、Mac で書体を見つけるための
 * 書体の表（`word/fontTable.xml`。0.148.0）を足す。
 *
 * **中身は Markdown 版と同じ `ExportDocument` から描く**（判断はここに無い）。
 *
 * ## 見出しは Word の「見出し1〜4」にする
 *
 * 書式名を `heading 1` のように付けておくと、Word のナビゲーション
 * ウィンドウに目次が出て、「目次の挿入」もそのまま使える。読み戻し
 * （`docxToMarkdown.ts`）もこの名前で見出しを見分ける。
 *
 * ## 項目は表にしない
 *
 * HTML 版は表にしたが、Word では「**項目名**：値」の段落にした。受け取った
 * 側が Word で手を入れる（赤字を入れる・書き足す）とき、表の枠は邪魔に
 * なりやすい。
 *
 * VS Code API に依存しない（単体テストできる）。
 */

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

/**
 * XML 1.0 に入れられない制御文字。タブ・改行以外の C0 制御文字は、
 * 1字でも混ざると Word が「ファイルが壊れています」と言って開かない。
 * **生の制御文字はソースに置かない**（エスケープで書く）。
 */
const XML_FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

export function escapeXml(text: string): string {
  return text
    .replace(XML_FORBIDDEN, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface RunStyle {
  bold?: boolean;
  italic?: boolean;
}

/** 文字の塊。**改行は `<w:br/>` にする**（`w:t` の中の改行は空白に潰れる） */
function run(text: string, style: RunStyle = {}): string {
  const props =
    style.bold || style.italic
      ? `<w:rPr>${style.bold ? "<w:b/>" : ""}${style.italic ? "<w:i/>" : ""}</w:rPr>`
      : "";
  const pieces = text
    .replace(/\r/g, "")
    .split("\n")
    .map((piece) => `<w:t xml:space="preserve">${escapeXml(piece)}</w:t>`)
    .join("<w:br/>");
  return `<w:r>${props}${pieces}</w:r>`;
}

function paragraph(
  runs: readonly string[],
  options: { style?: string; pageBreakBefore?: boolean } = {}
): string {
  const props =
    options.style || options.pageBreakBefore
      ? `<w:pPr>${options.style ? `<w:pStyle w:val="${options.style}"/>` : ""}${
          options.pageBreakBefore ? "<w:pageBreakBefore/>" : ""
        }</w:pPr>`
      : "";
  return `<w:p>${props}${runs.join("")}</w:p>`;
}

function headingParagraph(
  level: number,
  text: string,
  pageBreakBefore = false
): string {
  return paragraph([run(text)], { style: `Heading${level}`, pageBreakBefore });
}

function fieldParagraph(field: ExportField): string {
  return paragraph([run(`${field.label}：`, { bold: true }), run(field.value)]);
}

function pagesOf(document: ExportDocument): RelationPage[] {
  return document.relations ? relationPages(document.relations.graph, document.relations.grouped) : [];
}

export function buildExportDocx(document: ExportDocument): Uint8Array {
  const pages = pagesOf(document);
  const files: Zippable = {
    "[Content_Types].xml": strToU8(contentTypes(pages.length > 0)),
    "_rels/.rels": strToU8(ROOT_RELS),
    "word/document.xml": strToU8(documentXml(document)),
    "word/styles.xml": strToU8(STYLES),
    "word/_rels/document.xml.rels": strToU8(documentRels(pages.length)),
    "word/fontTable.xml": strToU8(FONT_TABLE),
  };
  pages.forEach((page, index) => {
    files[`word/media/graph${index + 1}.svg`] = strToU8(page.svg);
  });
  if (pages.length > 0) files["word/media/blank.png"] = BLANK_PNG;
  return zipSync(files);
}

/** 本文の XML。試験で中身を見るために外へ出してある */
export function documentXml(document: ExportDocument): string {
  const header = document.header;
  const body: string[] = [
    headingParagraph(1, header.title),
    ...header.meta.map(fieldParagraph),
    headingParagraph(2, "この資料に含めた項目"),
    ...(header.included.length > 0
      ? header.included.map(fieldParagraph)
      : [paragraph([run("（何も含めていません）")])]),
    headingParagraph(2, "この資料に含めなかった項目"),
    ...(header.excluded.length > 0
      ? header.excluded.map(fieldParagraph)
      : [paragraph([run("（落とした項目はありません）")])]),
    ...header.notes.map((note) => paragraph([run(note)])),
  ];
  body.push(...graphXml(document, pagesOf(document)));
  for (const section of document.sections) body.push(...sectionXml(section));

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<w:document xmlns:w="${W_NS}"><w:body>` +
    body.join("") +
    `${PORTRAIT}</w:body></w:document>`
  );
}

/** A4縦・余白 2cm。日本の受け取り手が刷るときの既定に合わせる */
const PORTRAIT =
  '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
  '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/>' +
  "</w:sectPr>";
/** 相関図の紙。A4横。余白は図の紙が持っているので、狭くする */
const LANDSCAPE =
  '<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>' +
  '<w:pgMar w:top="454" w:right="454" w:bottom="340" w:left="454" w:header="227" w:footer="227" w:gutter="0"/>' +
  "</w:sectPr>";
/** 図の大きさ（EMU。1mm＝36000）。余白と、下の断りの1行を引いた高さに収める */
const GRAPH_HEIGHT = Math.round(188 * 36000);
const GRAPH_WIDTH = Math.round((GRAPH_HEIGHT * PRINT_PAGE.width) / PRINT_PAGE.height);

/**
 * 人物相関図（作者の答え 2026-12-29、D0175）。登場人物の章の前に、A4横で1枚ずつ入れる。
 *
 * 図は SVG のまま入れる（拡大しても荒れず、Word の「図形に変換」で直せる）。Word の決まりで
 * 画像（PNG）の控えが要るが、ここでは図を画像に焼けないので、何も無い小さい画像を置く。
 * SVG を読めない古い Word（2016 の初めの頃より前）では、図の所が空になる。代わりの文に名前を入れておく
 */
function graphXml(document: ExportDocument, pages: readonly RelationPage[]): string[] {
  if (!document.relations) return [];
  const note = relationsNote(document.relations);
  if (pages.length === 0) return [paragraph([run(`人物相関図：${note}`)])];
  return [
    `<w:p><w:pPr>${PORTRAIT}</w:pPr></w:p>`,
    ...pages.map(
      (page, index) => `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${pictureXml(page.title, index + 1)}</w:p>`
    ),
    `<w:p><w:pPr>${LANDSCAPE}</w:pPr>${note ? run(note) : ""}</w:p>`,
  ];
}

function pictureXml(title: string, number: number): string {
  const name = escapeXml(title);
  return (
    '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0">' +
    `<wp:extent cx="${GRAPH_WIDTH}" cy="${GRAPH_HEIGHT}"/><wp:docPr id="${number}" name="人物相関図${number}" descr="${name}"/>` +
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    `<pic:nvPicPr><pic:cNvPr id="${number}" name="graph${number}.svg" descr="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rIdBlank"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">' +
    `<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rIdGraph${number}"/>` +
    "</a:ext></a:extLst></a:blip><a:stretch><a:fillRect/></a:stretch></pic:blipFill>" +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${GRAPH_WIDTH}" cy="${GRAPH_HEIGHT}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    "</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"
  );
}

/** 1×1 の透明な PNG */
const BLANK_PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
  0, 0, 0, 11, 73, 68, 65, 84, 120, 156, 99, 96, 0, 2, 0, 0, 5, 0, 1, 122, 94, 171, 63, 0, 0, 0, 0, 73, 69, 78, 68, 174,
  66, 96, 130,
]);

function sectionXml(section: ExportSection): string[] {
  // 種別ごとに紙を改める。印刷して人物の束・場所の束に分けて渡せるように
  const parts = [headingParagraph(2, section.title, true)];
  const empty =
    section.groups.every((group) => group.records.length === 0) &&
    section.mobs.length === 0;
  if (empty) {
    parts.push(paragraph([run(section.emptyText)]));
    return parts;
  }
  for (const group of section.groups) {
    if (group.title !== null) parts.push(headingParagraph(3, group.title));
    const level = group.title !== null ? 4 : 3;
    for (const record of group.records) parts.push(...recordXml(record, level));
  }
  if (section.mobs.length > 0) {
    parts.push(headingParagraph(3, "モブ・集団"));
    for (const mob of section.mobs) {
      parts.push(
        paragraph([run(`・${mob.name}${mob.chapters ? `（${mob.chapters}）` : ""}`)])
      );
    }
  }
  return parts;
}

function recordXml(record: ExportRecord, level: number): string[] {
  const parts = [
    headingParagraph(
      level,
      `${record.name}${record.reading ? `（${record.reading}）` : ""}`
    ),
  ];
  if (record.lead) parts.push(paragraph([run(record.lead)]));
  parts.push(...record.fields.map(fieldParagraph));
  if (record.aiNotes.length > 0) parts.push(...aiNotesXml(record.aiNotes));
  return parts;
}

/** 掘り下げは引用の書式（字下げ・灰色）にして、本文から取った事実と分ける */
function aiNotesXml(notes: readonly AiNote[]): string[] {
  const parts = [
    paragraph([
      run("AIによる掘り下げ", { bold: true }),
      run("（作者が承認したもの。本文からの解釈を含みます）"),
    ]),
  ];
  for (const note of notes) {
    const label = [note.topic || "全体", note.model].filter((p) => p).join(" / ");
    parts.push(
      paragraph([run(label, { italic: true })], { style: "Quote" }),
      paragraph([run(note.text)], { style: "Quote" })
    );
  }
  return parts;
}

const contentTypes = (images: boolean): string =>
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  (images
    ? '<Default Extension="png" ContentType="image/png"/><Default Extension="svg" ContentType="image/svg+xml"/>'
    : "") +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  '<Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>' +
  "</Types>";

const ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  "</Relationships>";

const IMAGE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";

const documentRels = (graphs: number): string =>
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/>' +
  (graphs > 0 ? `<Relationship Id="rIdBlank" Type="${IMAGE_REL}" Target="media/blank.png"/>` : "") +
  Array.from(
    { length: graphs },
    (_, index) => `<Relationship Id="rIdGraph${index + 1}" Type="${IMAGE_REL}" Target="media/graph${index + 1}.svg"/>`
  ).join("") +
  "</Relationships>";

/**
 * 書体の表（`word/fontTable.xml`）。**Mac の Word が游明朝・游ゴシックを見つけられるように、
 * Mac での名前を代わりの名（`w:altName`）として持たせる**（2026-11-08、Mac の実機）。
 *
 * Mac に入っている游明朝は「游明朝体」「YuMincho」、游ゴシックは「游ゴシック体」「YuGothic」と
 * 名乗り、Windows の名前（「游明朝」「Yu Mincho」）では見つからない。`w:altName` は1つの書体に
 * 1つしか持てないので、英語の名（YuMincho・YuGothic）を選んだ。本文の書体の指定（`w:rFonts`）は
 * 変えない——Windows の Word は今までと同じ名前で引く。
 *
 * `w:charset` 80 は日本語（SHIFTJIS_CHARSET）。`w:family` は明朝が roman、ゴシックが swiss。
 * Word for Mac が altName で読み替えるかは、Mac の実機で確かめる（実機確認リスト）
 */
const FONT_TABLE =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  `<w:fonts xmlns:w="${W_NS}">` +
  '<w:font w:name="游明朝"><w:altName w:val="YuMincho"/><w:charset w:val="80"/><w:family w:val="roman"/><w:pitch w:val="variable"/></w:font>' +
  '<w:font w:name="游ゴシック"><w:altName w:val="YuGothic"/><w:charset w:val="80"/><w:family w:val="swiss"/><w:pitch w:val="variable"/></w:font>' +
  "</w:fonts>";

/** 見出し1つ分の書式。大きさは半ポイント単位（32＝16pt） */
function headingStyle(level: number, size: number): string {
  return (
    `<w:style w:type="paragraph" w:styleId="Heading${level}">` +
    `<w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/>` +
    '<w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>' +
    `<w:pPr><w:keepNext/><w:spacing w:before="${level <= 2 ? 360 : 240}" w:after="120"/>` +
    `<w:outlineLvl w:val="${level - 1}"/></w:pPr>` +
    `<w:rPr><w:rFonts w:ascii="游ゴシック" w:eastAsia="游ゴシック" w:hAnsi="游ゴシック"/><w:b/><w:sz w:val="${size}"/></w:rPr>` +
    "</w:style>"
  );
}

const STYLES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  `<w:styles xmlns:w="${W_NS}">` +
  "<w:docDefaults><w:rPrDefault><w:rPr>" +
  '<w:rFonts w:ascii="游明朝" w:eastAsia="游明朝" w:hAnsi="游明朝"/>' +
  '<w:sz w:val="21"/><w:lang w:val="ja-JP" w:eastAsia="ja-JP"/>' +
  "</w:rPr></w:rPrDefault>" +
  '<w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="320" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
  "</w:docDefaults>" +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  headingStyle(1, 36) +
  headingStyle(2, 30) +
  headingStyle(3, 26) +
  headingStyle(4, 22) +
  '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:ind w:left="567"/></w:pPr><w:rPr><w:color w:val="555555"/></w:rPr></w:style>' +
  "</w:styles>";
