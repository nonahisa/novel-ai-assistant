import type { RelationGraph, RelationNode } from "./relationGraph";
import { starScene, wholeScene, type GraphScene, type SceneCard, type SceneLine } from "./relationGraphScene";
import { neighboursOf } from "./relationGraphStar";
import { RELATION_KINDS, type RelationKind } from "./relationLine";
import { estimateTextWidth } from "./textWidth";

/**
 * 人物相関図の印刷用の紙（作者の答え 2026-12-29、D0175。設計書6.38.6）。
 *
 * A4 横。①全体（所属の枠）②主人公が中心の図 ③主な人物の図（1枚に4人）。関係の一覧は付けない
 * （外へ渡す資料では、そこに登場人物の一覧が入る）。
 *
 * - 白黒で刷っても読めるように、線の種類は色でなく太さと破線で分ける
 * - 画面の部品を使わず、SVG の文字列を作る。書き出しは相関図の画面を開かずに走るため
 * - **出してよい人と関係だけの図を受け取る。** 出す・出さないの判断は `settingsExportProfiles.ts` にある
 */
export interface RelationPage {
  title: string;
  /** 1枚ぶんの SVG。幅と高さの比は A4 横 */
  svg: string;
}

/** 紙の大きさ（96dpi の A4 横）と、図を描く所 */
export const PRINT_PAGE = { width: 1123, height: 794 } as const;
const AREA = { x: 46, y: 84, width: 1031, height: 662 } as const;
/** 主な人物の1枚に入れる人数と、1人の図に出す相手の上限 */
const MAIN_PEOPLE = 4;
const MAIN_NEIGHBOURS_MAX = 10;
const INK = "#111111";
const SOFT = "#444444";
const FONT = "'Yu Gothic','YuGothic','Hiragino Sans','Noto Sans JP',sans-serif";

/** 線の種類。白黒で見分けられる太さと破線 */
const STROKES: Record<RelationKind, { width: number; dash: string }> = {
  family: { width: 3, dash: "" },
  mentor: { width: 2, dash: "12 4" },
  fellow: { width: 1.3, dash: "" },
  other: { width: 1.3, dash: "2 4" },
};

/**
 * 関係のある人がいなければ、空の列を返す（紙を1枚も作らない）。
 *
 * @param grouped 所属で枠を分けた図か。所属を出さない提供先では、全員を1つの枠に入れる
 */
export function relationPages(graph: RelationGraph, grouped = true): RelationPage[] {
  const linked = new Set(graph.edges.flatMap((edge) => [edge.a, edge.b]));
  if (linked.size === 0) return [];
  const shown: RelationGraph = { ...graph, nodes: graph.nodes.filter((node) => linked.has(node.id)) };
  const people = [...shown.nodes].sort(
    (a, b) =>
      Number(b.isProtagonist ?? false) - Number(a.isProtagonist ?? false) ||
      b.chapterCount - a.chapterCount ||
      degree(shown, b.id) - degree(shown, a.id) ||
      (a.id < b.id ? -1 : 1)
  );
  const alone = graph.nodes.length - shown.nodes.length;
  const pages: Array<{ title: string; body: string; legend: boolean }> = [
    ...wholePages(shown, alone, grouped),
    starPage(shown, people[0]),
  ];
  if (people.length > 1) pages.push(mainPage(shown, people.slice(1, 1 + MAIN_PEOPLE)));
  return pages.map((page, index) => ({
    title: page.title,
    svg: sheet(page.title, page.body, page.legend, `${index + 1} / ${pages.length}`),
  }));
}

function degree(graph: RelationGraph, id: string): number {
  return graph.edges.filter((edge) => edge.a === id || edge.b === id).length;
}

/** 全体。人が多くて1枚に収まらなければ、字を小さくせずに、枠の段の切れ目で紙を分ける */
function wholePages(graph: RelationGraph, alone: number, grouped: boolean): Array<{ title: string; body: string; legend: boolean }> {
  const scene = wholeScene(graph, { width: AREA.width, height: AREA.height });
  const shelves = [...new Set(scene.frames.map((frame) => frame.y))].sort((a, b) => a - b).map((y) => {
    const frames = scene.frames.filter((frame) => frame.y === y);
    return { top: y, bottom: Math.max(...frames.map((frame) => frame.y + frame.height)) };
  });
  const parts: Array<{ top: number; bottom: number }> = [];
  for (const shelf of shelves) {
    const last = parts[parts.length - 1];
    if (last && shelf.bottom - last.top <= AREA.height) last.bottom = shelf.bottom;
    else parts.push({ ...shelf });
  }
  return parts.map((part, index) => {
    const within = (y: number) => y >= part.top && y < part.bottom;
    const piece: GraphScene = {
      ...scene,
      frames: scene.frames.filter((frame) => within(frame.y)).map((frame) => ({ ...frame, y: frame.y - part.top, title: grouped ? frame.title : "登場人物" })),
      cards: scene.cards.filter((card) => within(card.y)).map((card) => ({ ...card, y: card.y - part.top })),
      lines: [],
      height: part.bottom - part.top,
    };
    const note =
      alone > 0 && index === parts.length - 1
        ? text(AREA.x, PRINT_PAGE.height - 26, `関係の記録が無い人（${alone}人）は省いています`, 12, { anchor: "start", soft: true })
        : "";
    return {
      title: parts.length > 1 ? `人物相関図　全体（${index + 1}／${parts.length}）` : "人物相関図　全体",
      body: fit(piece, AREA) + note,
      legend: false,
    };
  });
}

function starPage(graph: RelationGraph, center: RelationNode): { title: string; body: string; legend: boolean } {
  const scene = starScene(graph, center.id, { width: AREA.width, height: AREA.height }, { far: false });
  return { title: `${center.name}を中心に`, body: fit(scene, AREA), legend: true };
}

function mainPage(graph: RelationGraph, people: readonly RelationNode[]): { title: string; body: string; legend: boolean } {
  const gap = 12;
  const columns = people.length > 1 ? 2 : 1;
  const rows = people.length > 2 ? 2 : 1;
  const width = (AREA.width - gap * (columns - 1)) / columns;
  const height = (AREA.height - gap * (rows - 1)) / rows;
  const body = people.map((person, index) => {
    const x = AREA.x + (index % columns) * (width + gap);
    const y = AREA.y + Math.floor(index / columns) * (height + gap);
    const near = neighboursOf(graph, person.id);
    // 小さい図なので、登場の多い相手だけにする。省いた人数は隅に書く
    const kept = new Set(
      [...near].sort((a, b) => b.node.chapterCount - a.node.chapterCount).slice(0, MAIN_NEIGHBOURS_MAX).map((entry) => entry.node.id)
    );
    const part: RelationGraph = {
      nodes: graph.nodes.filter((node) => node.id === person.id || kept.has(node.id)),
      edges: graph.edges.filter((edge) => (edge.a === person.id && kept.has(edge.b)) || (edge.b === person.id && kept.has(edge.a))),
      unresolved: [],
    };
    const inner = { x: x + 8, y: y + 8, width: width - 16, height: height - 16 };
    const scene = starScene(part, person.id, inner, { far: false, maxFont: 14 });
    const rest = near.length - kept.size;
    return (
      `<rect x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(height)}" rx="8" fill="none" stroke="${SOFT}" stroke-width="0.8"/>` +
      fit(scene, inner) +
      (rest > 0 ? text(x + width - 8, y + height - 10, `ほか${rest}人`, 11, { anchor: "end", soft: true }) : "")
    );
  });
  return { title: "主な人物", body: body.join(""), legend: true };
}

/** 図を、決めた四角の真ん中に収める。はみ出すときだけ縮める */
function fit(scene: GraphScene, area: { x: number; y: number; width: number; height: number }): string {
  const scale = Math.min(1, area.width / scene.width, area.height / scene.height);
  const x = area.x + (area.width - scene.width * scale) / 2;
  const y = scene.mode === "all" ? area.y : area.y + (area.height - scene.height * scale) / 2;
  return `<g transform="translate(${n(x)} ${n(y)}) scale(${scale.toFixed(4)})">${drawScene(scene)}</g>`;
}

function drawScene(scene: GraphScene): string {
  const frames = scene.frames.map(
    (frame) =>
      `<rect x="${n(frame.x)}" y="${n(frame.y)}" width="${n(frame.width)}" height="${n(frame.height)}" rx="8" fill="#f5f5f5" stroke="${SOFT}" stroke-width="0.8"/>` +
      text(frame.x + 10, frame.y + frame.titleHeight / 2, frame.title, frame.fontSize, { anchor: "start", soft: true })
  );
  return [
    ...frames,
    ...scene.lines.map(drawLine),
    ...scene.lines.map(drawLabel),
    ...scene.cards.map(drawCard),
  ].join("");
}

function drawLine(line: SceneLine): string {
  const stroke = STROKES[line.kind];
  const points = line.points.map((point) => `${n(point.x)},${n(point.y)}`).join(" ");
  return `<polyline points="${points}" fill="none" stroke="${INK}" stroke-width="${stroke.width}"${stroke.dash ? ` stroke-dasharray="${stroke.dash}"` : ""}/>`;
}

function drawLabel(line: SceneLine): string {
  if (!line.label) return "";
  const [from, to] = [line.points[0], line.points[line.points.length - 1]];
  const x = from.x + (to.x - from.x) * line.label.at;
  const y = from.y + (to.y - from.y) * line.label.at;
  return (
    `<rect x="${n(x - line.label.width / 2)}" y="${n(y - line.label.height / 2)}" width="${n(line.label.width)}" height="${n(line.label.height)}" fill="#ffffff"/>` +
    text(x, y, line.label.text, line.label.fontSize)
  );
}

function drawCard(card: SceneCard): string {
  const middle = card.x + card.width / 2;
  const step = card.fontSize * 1.3;
  const noteStep = card.note ? card.noteFontSize * 1.4 : 0;
  let y = card.y + (card.height - card.nameLines.length * step - noteStep) / 2;
  const lines = card.nameLines.map((line) => {
    const drawn = text(middle, y + step / 2, line, card.fontSize, { bold: card.role === "center" });
    y += step;
    return drawn;
  });
  const note = card.note ? text(middle, y + noteStep / 2, card.note, card.noteFontSize, { soft: true }) : "";
  const stroke = card.role === "center" ? 3 : [1, 1.6, 2.4][card.weight - 1];
  return (
    `<rect x="${n(card.x)}" y="${n(card.y)}" width="${n(card.width)}" height="${n(card.height)}" rx="5" fill="#ffffff" stroke="${INK}" stroke-width="${stroke}"/>` +
    lines.join("") +
    note
  );
}

function sheet(title: string, body: string, legend: boolean, pageNumber: string): string {
  const { width, height } = PRINT_PAGE;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" font-family="${FONT}">` +
    `<title>${escapeSvg(title)}</title><rect width="${width}" height="${height}" fill="#ffffff"/>` +
    text(AREA.x, 48, title, 22, { anchor: "start", bold: true }) +
    (legend ? drawLegend() : "") +
    `<line x1="${AREA.x}" y1="68" x2="${AREA.x + AREA.width}" y2="68" stroke="${INK}" stroke-width="0.8"/>` +
    body +
    text(AREA.x + AREA.width, height - 26, pageNumber, 13, { anchor: "end", soft: true }) +
    "</svg>"
  );
}

function drawLegend(): string {
  let x = AREA.x + AREA.width;
  const parts: string[] = [];
  for (const { kind, label } of [...RELATION_KINDS].reverse()) {
    x -= estimateTextWidth(label, 13);
    parts.push(text(x, 50, label, 13, { anchor: "start" }));
    const stroke = STROKES[kind];
    parts.push(
      `<line x1="${n(x - 46)}" y1="50" x2="${n(x - 6)}" y2="50" stroke="${INK}" stroke-width="${stroke.width}"${stroke.dash ? ` stroke-dasharray="${stroke.dash}"` : ""}/>`
    );
    x -= 64;
  }
  return parts.join("");
}

/** 字の真ん中を y に合わせる。`dominant-baseline` は Word が読まないので、字の大きさから下へずらす */
function text(
  x: number,
  y: number,
  value: string,
  size: number,
  options: { anchor?: "start" | "middle" | "end"; bold?: boolean; soft?: boolean } = {}
): string {
  return (
    `<text x="${n(x)}" y="${n(y + size * 0.36)}" font-size="${n(size)}" text-anchor="${options.anchor ?? "middle"}" fill="${options.soft ? SOFT : INK}"` +
    `${options.bold ? ' font-weight="700"' : ""}>${escapeSvg(value)}</text>`
  );
}

function n(value: number): string {
  return String(Math.round(value * 10) / 10);
}

/** 名前の中の記号で図が壊れないようにする。XML に入れられない制御文字は落とす（混ざると Word が開かない） */
function escapeSvg(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu, "")
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}
