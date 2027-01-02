import { NO_AFFILIATION_KEY, type RelationGraph, type RelationNode } from "./relationGraph";
import { spreadLanes, type LaneCorner, type LaneEdge } from "./relationGraphLanes";
import { estimateTextWidth } from "./textWidth";

/**
 * 人物相関図の並べ方：所属ごとの枠を、欄いっぱいに敷き詰める（作者の答え 2026-12-29、D0153。設計書6.38.2）。
 *
 * 前は円周に並べていたので、真ん中と四隅が空いた。ここでは、欄の幅と高さを受け取り、枠の並びと名札の
 * 大きさを、欄に収まるいちばん大きい形に決める。**モバイル版と Windows版も同じ計算を使う**ので、画面の
 * 部品にも VS Code にも依存しない。
 *
 * - **同じ材料と同じ欄からは、いつも同じ並びになる。** 枠は所属の名前順（所属なしは最後）、枠の中は名前順。
 *   順番を入れ替えて隙間を詰めることはしない——人が1人増えただけで、前に見た場所が大きく動くため
 * - 狭い欄でも計算は同じ。1段に入る枠が減るので、枠は縦に積まれる
 * - 線は名札と枠の名前を避けて通す
 */

export interface TileOptions {
  /** 図を描く欄の幅と高さ（画素） */
  width: number;
  height: number;
}

/** 所属の枠。名前はいちばん上の帯に書く */
export interface TileFrame {
  /** 所属の名前。所属なしは null */
  affiliation: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 枠の名前を書く帯の高さ（枠の上の端から） */
  titleHeight: number;
}

/** 人の名札。中に名前（1〜2行）と、その下の1行（話数か、選んだ人から見た関係）が入る */
export interface TileCard {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 名前を折り返した行 */
  nameLines: string[];
  /** 登場の多さ。枠線の太さにする（3＝多い） */
  weight: 1 | 2 | 3;
}

export interface TilePoint {
  x: number;
  y: number;
}

/** 2人を結ぶ線。端は名札の縁、途中の点で名札を避ける */
export interface TileEdge {
  a: string;
  b: string;
  points: TilePoint[];
}

export interface TileLayout {
  width: number;
  /** 中身の高さ。欄に収まらない人数のときは、欄より高くなる */
  height: number;
  /** 名前の字の大きさ */
  fontSize: number;
  /** 名前の下の1行の字の大きさ */
  noteFontSize: number;
  frames: TileFrame[];
  cards: TileCard[];
  edges: TileEdge[];
}

/** 名前の字の大きさ。欄に収まる中でいちばん大きいものを選ぶ。下限より小さくはせず、縦に伸ばす */
export const TILE_FONT = { min: 12, max: 26 } as const;
/** 名前の1行に入れる字数。これより長い名前は2行に折る */
const NAME_LINE_CHARS = 8;
/** 名札が欄に合わせて広がってよい割合。これより余る分は、名札の間に回す */
const CARD_STRETCH = { width: 1.6, height: 1.5 } as const;
/** 線を通す、名札からの離れ */
const CLEARANCE = 5;

interface Metrics {
  font: number;
  note: number;
  cardWidth: number;
  cardHeight: number;
  gap: number;
  framePad: number;
  titleHeight: number;
  frameGap: number;
}

interface Group {
  affiliation: string | null;
  nodes: RelationNode[];
}

/** 枠の1段。groups の start〜end（end は含まない）を、縦に rows 枚ずつ並べる */
interface Shelf {
  start: number;
  end: number;
  rows: number;
}

export function layoutTiles(graph: RelationGraph, options: TileOptions): TileLayout {
  const width = Math.max(160, options.width);
  const groups = groupsOf(graph.nodes);
  const nameLines = new Map(graph.nodes.map((node) => [node.id, foldName(node.name)]));
  const longest = longestLine(nameLines);
  const lines = Math.max(1, ...[...nameLines.values()].map((value) => value.length));

  let metrics = metricsOf(TILE_FONT.min, longest, lines);
  let shelves = breakIntoShelves(groups, width, metrics);
  for (let font = TILE_FONT.max; font > TILE_FONT.min; font--) {
    const tryMetrics = metricsOf(font, longest, lines);
    const tryShelves = breakIntoShelves(groups, width, tryMetrics);
    if (!tryShelves || heightOf(tryShelves, tryMetrics) > options.height) continue;
    metrics = tryMetrics;
    shelves = tryShelves;
    break;
  }
  // いちばん小さい字でも幅に入らない（ごく狭い欄）ときは、1枠ずつ縦に積む
  const used = shelves ?? groups.map((group, index) => ({ start: index, end: index + 1, rows: group.nodes.length }));

  const { frames, cards, height } = place(groups, used, width, options.height, metrics, graph.nodes, nameLines);
  return {
    width,
    height,
    fontSize: metrics.font,
    noteFontSize: metrics.note,
    frames,
    cards,
    edges: routeEdges(graph, frames, cards),
  };
}

function groupsOf(nodes: readonly RelationNode[]): Group[] {
  const byName = new Map<string, RelationNode[]>();
  for (const node of nodes) {
    const key = node.affiliation ?? NO_AFFILIATION_KEY;
    const list = byName.get(key);
    if (list) list.push(node);
    else byName.set(key, [node]);
  }
  return [...byName.entries()]
    .sort(([a], [b]) => {
      if (a === NO_AFFILIATION_KEY) return 1;
      if (b === NO_AFFILIATION_KEY) return -1;
      return a.localeCompare(b, "ja");
    })
    .map(([key, list]) => ({
      affiliation: key === NO_AFFILIATION_KEY ? null : key,
      // 同じ名前が2人いても並びが決まるよう、番号でも比べる
      nodes: [...list].sort((a, b) => a.name.localeCompare(b.name, "ja") || (a.id < b.id ? -1 : 1)),
    }));
}

/** 長い名前を2行に折る。区切りの「・」があればそこで折る。入りきらない分は「…」にする */
export function foldName(name: string): string[] {
  const chars = Array.from(name);
  if (chars.length <= NAME_LINE_CHARS) return [name];
  const dot = chars.slice(0, NAME_LINE_CHARS + 1).lastIndexOf("・");
  const cut = dot >= 2 ? dot + 1 : Math.min(NAME_LINE_CHARS, Math.ceil(chars.length / 2));
  const rest = chars.slice(cut);
  const second = rest.length > NAME_LINE_CHARS ? [...rest.slice(0, NAME_LINE_CHARS - 1), "…"] : rest;
  return [chars.slice(0, cut).join(""), second.join("")];
}

/** 所属の無い人の枠の名前 */
export const NO_AFFILIATION_TITLE = "所属なし";

/** 枠の名前の字の大きさ */
export function frameTitleFont(frame: Pick<TileFrame, "titleHeight">): number {
  return Math.round(frame.titleHeight * 0.55);
}

/**
 * 名札の下の1行（話数・選んだ人から見た関係）を、名札の幅に収める。入らなければ終わりを「…」にする。
 * 「ほか3」は数が分かるように残し、前の言葉のほうを切る
 */
export function fitCardNote(text: string, card: Pick<TileCard, "width">, fontSize: number): string {
  const room = card.width - 8;
  if (estimateTextWidth(text, fontSize) <= room) return text;
  const tail = / ほか\d+$/.exec(text)?.[0] ?? "";
  const chars = Array.from(text.slice(0, text.length - tail.length));
  while (chars.length > 1 && estimateTextWidth(`${chars.join("")}…${tail}`, fontSize) > room) chars.pop();
  return `${chars.join("").replace(/[…・]+$/, "")}…${tail}`;
}

function longestLine(nameLines: ReadonlyMap<string, readonly string[]>): number {
  let longest = 3;
  for (const lines of nameLines.values()) {
    for (const line of lines) longest = Math.max(longest, estimateTextWidth(line, 1));
  }
  return longest;
}

function metricsOf(font: number, longest: number, lines: number): Metrics {
  const note = Math.max(10, Math.round(font * 0.72));
  return {
    font,
    note,
    // 下の1行には「師匠・兄 ほか2」ほどの関係が入る。名前が短い作品でも、その幅を残す
    cardWidth: Math.ceil(Math.max(longest * font, note * 7) + font * 1.1),
    cardHeight: Math.ceil(lines * font * 1.3 + note * 1.5 + font * 0.6),
    // 名札の間を、線が3本通れる幅（縁から4・8・12）
    gap: Math.max(16, Math.round(font * 0.9)),
    framePad: Math.max(10, Math.round(font * 0.7)),
    titleHeight: Math.ceil(font * 1.7),
    frameGap: Math.max(10, Math.round(font * 0.7)),
  };
}

/** columns 枚を横に並べた枠の幅 */
function frameWidth(columns: number, m: Metrics): number {
  return columns * m.cardWidth + (columns - 1) * m.gap + m.framePad * 2;
}

function shelfHeight(rows: number, m: Metrics): number {
  return m.titleHeight + rows * m.cardHeight + (rows - 1) * m.gap + m.framePad;
}

function heightOf(shelves: readonly Shelf[], m: Metrics): number {
  return shelves.reduce((sum, shelf) => sum + shelfHeight(shelf.rows, m), 0) + m.frameGap * (shelves.length + 1);
}

/**
 * 枠の並び（順番は変えない）を、全体がいちばん低くなるように段へ分ける。どう分けても幅に入らなければ null
 */
function breakIntoShelves(groups: readonly Group[], width: number, m: Metrics): Shelf[] | null {
  const best: Array<{ height: number; shelf: Shelf | null }> = [{ height: 0, shelf: null }];
  for (let end = 1; end <= groups.length; end++) {
    best[end] = { height: Infinity, shelf: null };
    for (let start = end - 1; start >= 0; start--) {
      const rows = fewestRows(groups.slice(start, end), width, m);
      // 枠を足すほど幅は増えるので、入らなくなったら、それより前から始めても入らない
      if (rows === null) break;
      const height = best[start].height + shelfHeight(rows, m) + m.frameGap;
      if (height < best[end].height) best[end] = { height, shelf: { start, end, rows } };
    }
    if (best[end].shelf === null) return null;
  }
  const shelves: Shelf[] = [];
  for (let at = groups.length; at > 0; ) {
    const shelf = best[at].shelf;
    if (!shelf) return null;
    shelves.unshift(shelf);
    at = shelf.start;
  }
  return shelves;
}

/** その枠たちを1段に並べるのに要る、名札の縦の枚数。1枚ずつ縦にしても幅に入らなければ null */
function fewestRows(groups: readonly Group[], width: number, m: Metrics): number | null {
  const tallest = Math.max(...groups.map((group) => group.nodes.length));
  for (let rows = 1; rows <= tallest; rows++) {
    const needed =
      groups.reduce((sum, group) => sum + frameWidth(Math.ceil(group.nodes.length / rows), m), 0) +
      m.frameGap * (groups.length + 1);
    if (needed <= width) return rows;
  }
  return null;
}

function place(
  groups: readonly Group[],
  shelves: readonly Shelf[],
  width: number,
  paneHeight: number,
  m: Metrics,
  nodes: readonly RelationNode[],
  nameLines: ReadonlyMap<string, string[]>
): { frames: TileFrame[]; cards: TileCard[]; height: number } {
  const frames: TileFrame[] = [];
  const cards: TileCard[] = [];
  const most = nodes.reduce((max, node) => Math.max(max, node.chapterCount), 0);
  const rowTotal = shelves.reduce((sum, shelf) => sum + shelf.rows, 0);
  // 縦に余った分を、名札の行に均等に配る。どの段でも名札の高さがそろう
  const spareRow = rowTotal === 0 ? 0 : Math.max(0, paneHeight - heightOf(shelves, m)) / rowTotal;
  const cardHeight = Math.min(m.cardHeight * CARD_STRETCH.height, m.cardHeight + spareRow * 0.6);
  const rowStep = m.cardHeight + m.gap + spareRow;

  let y = m.frameGap;
  for (const shelf of shelves) {
    const members = groups.slice(shelf.start, shelf.end);
    const columns = members.map((group) => Math.ceil(group.nodes.length / shelf.rows));
    const needed =
      columns.reduce((sum, count) => sum + frameWidth(count, m), 0) + m.frameGap * (members.length + 1);
    const spareColumn = Math.max(0, width - needed) / columns.reduce((sum, count) => sum + count, 0);
    const cardWidth = Math.min(m.cardWidth * CARD_STRETCH.width, m.cardWidth + spareColumn * 0.7);
    const columnStep = m.cardWidth + m.gap + spareColumn;
    const height = m.titleHeight + shelf.rows * rowStep - m.gap + m.framePad;

    let x = m.frameGap;
    members.forEach((group, index) => {
      const count = columns[index];
      const frame: TileFrame = {
        affiliation: group.affiliation,
        x,
        y,
        width: count * columnStep - m.gap + m.framePad * 2,
        height,
        titleHeight: m.titleHeight,
      };
      frames.push(frame);
      // 人数の少ない枠は、使う行だけで縦に広げる
      const rows = Math.ceil(group.nodes.length / count);
      const innerHeight = height - m.titleHeight - m.framePad;
      const step = Math.min(rowStep * 1.4, (innerHeight + m.gap) / rows);
      const top = y + m.titleHeight + Math.max(0, innerHeight - (rows * step - (step - cardHeight))) / 2;
      group.nodes.forEach((node, at) => {
        const row = Math.floor(at / count);
        // 終わりの行の人数が足りなくても、左から詰める（前の行と縦の筋をそろえる）
        const column = at % count;
        cards.push({
          id: node.id,
          x: x + m.framePad + column * columnStep + (columnStep - m.gap - cardWidth) / 2,
          y: top + row * step,
          width: cardWidth,
          height: cardHeight,
          nameLines: nameLines.get(node.id) ?? [node.name],
          weight: weightOf(node.chapterCount, most),
        });
      });
      x += frame.width + m.frameGap;
    });
    y += height + m.frameGap;
  }
  return { frames, cards, height: y };
}

function weightOf(chapters: number, most: number): 1 | 2 | 3 {
  if (most <= 0) return 1;
  const share = chapters / most;
  return share >= 0.6 ? 3 : share >= 0.25 ? 2 : 1;
}

/* ── 線の通し方 ───────────────────────────── */

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * 線を、間の名札と枠の名前を避けて引く。まっすぐ引けるものはまっすぐ、引けないものは名札の角を伝う
 * いちばん短い道にする。どこも通れなければ、まっすぐ引く（画面は線を名札の下に敷くので、字は隠れない）
 */
function routeEdges(graph: RelationGraph, frames: readonly TileFrame[], cards: readonly TileCard[]): TileEdge[] {
  const cardOf = new Map(cards.map((card) => [card.id, card]));
  const names: Rect[] = frames.map((frame) => ({
    left: frame.x,
    top: frame.y,
    right:
      frame.x +
      Math.min(frame.width, estimateTextWidth(frame.affiliation ?? NO_AFFILIATION_TITLE, frameTitleFont(frame)) + 12),
    bottom: frame.y + frame.titleHeight - 4,
  }));
  const blocks = [...cards.map((card) => rectAround(card, CLEARANCE - 1)), ...names];
  const corners: TilePoint[] = [];
  for (const card of cards) {
    const r = rectAround(card, CLEARANCE);
    corners.push({ x: r.left, y: r.top }, { x: r.right, y: r.top }, { x: r.left, y: r.bottom }, { x: r.right, y: r.bottom });
  }
  const isClear = sightOver(blocks);
  // 角どうしが見通せるかは、線ごとに同じ答えになる。2度計算しない（0＝まだ・1＝見通せる・2＝遮られる）
  const seen = new Uint8Array(corners.length * corners.length);
  const cornersSee = (i: number, j: number): boolean => {
    const key = i < j ? i * corners.length + j : j * corners.length + i;
    if (seen[key] === 0) seen[key] = isClear(corners[i], corners[j], -1, -1) ? 1 : 2;
    return seen[key] === 1;
  };
  const indexOf = new Map(cards.map((card, index) => [card.id, index]));

  const routed: LaneEdge[] = [];
  for (const edge of graph.edges) {
    const a = cardOf.get(edge.a);
    const b = cardOf.get(edge.b);
    if (!a || !b) continue;
    const start = centerOf(a);
    const goal = centerOf(b);
    // 両端の人の名札は、避ける物に数えない（blocks の先頭は cards と同じ並び）
    const skipA = indexOf.get(edge.a) ?? -1;
    const skipB = indexOf.get(edge.b) ?? -1;
    const sees = (from: TilePoint, to: TilePoint): boolean => isClear(from, to, skipA, skipB);
    const middle = sees(start, goal) ? [] : pathAround(start, goal, corners, cornersSee, sees);
    routed.push({ a: edge.a, b: edge.b, corners: middle.map((at) => cornerAt(cards, at)) });
  }

  // ずらした線も、名札の枠に触れて見えない所までしか寄せない
  const near = sightOver([...cards.map((card) => rectAround(card, CLEARANCE - 1)), ...names]);
  const paths = spreadLanes(routed, {
    clearance: CLEARANCE,
    ends: (edge, middle) => {
      const a = cardOf.get(edge.a) as TileCard;
      const b = cardOf.get(edge.b) as TileCard;
      const points = [centerOf(a), ...middle, centerOf(b)];
      points[0] = borderPoint(a, points[1]);
      points[points.length - 1] = borderPoint(b, points[points.length - 2]);
      return points;
    },
    isClear: (edge, points) => {
      const skipA = indexOf.get(edge.a) ?? -1;
      const skipB = indexOf.get(edge.b) ?? -1;
      return points.every((point, i) => i === 0 || near(points[i - 1], point, skipA, skipB));
    },
    around: (edge, avoid) => {
      const skipA = indexOf.get(edge.a) ?? -1;
      const skipB = indexOf.get(edge.b) ?? -1;
      const sees = (from: TilePoint, to: TilePoint): boolean => isClear(from, to, skipA, skipB);
      const start = centerOf(cards[skipA]);
      const goal = centerOf(cards[skipB]);
      return pathAround(start, goal, corners, cornersSee, sees, avoid).map((at) => cornerAt(cards, at));
    },
    boxOf: (id) => {
      const card = cardOf.get(id);
      return card && rectAround(card, 0);
    },
  });
  return routed.map(({ a, b }, index) => ({ a, b, points: paths[index] }));
}

/** 角の番号（名札ごとに 左上・右上・左下・右下）から、どの名札のどの角かを引く */
function cornerAt(cards: readonly TileCard[], at: number): LaneCorner {
  return { id: at, card: rectAround(cards[Math.floor(at / 4)], 0), right: at % 2 === 1, bottom: at % 4 >= 2 };
}

function rectAround(card: TileCard, margin: number): Rect {
  return {
    left: card.x - margin,
    top: card.y - margin,
    right: card.x + card.width + margin,
    bottom: card.y + card.height + margin,
  };
}

function centerOf(card: TileCard): TilePoint {
  return { x: card.x + card.width / 2, y: card.y + card.height / 2 };
}

/** 名札の真ん中から to へ向かう線が、名札の縁と交わる点 */
function borderPoint(card: TileCard, to: TilePoint): TilePoint {
  const from = centerOf(card);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const scale = Math.min(
    dx === 0 ? Infinity : card.width / 2 / Math.abs(dx),
    dy === 0 ? Infinity : card.height / 2 / Math.abs(dy)
  );
  return Number.isFinite(scale) ? { x: from.x + dx * scale, y: from.y + dy * scale } : from;
}

/**
 * 2点を結ぶ線が、どの四角の中も通らないかを答える関数を作る（skipA・skipB 番の四角は見ない）。
 *
 * 200人の図では1枚につき数百万回訊かれるので、割り算の前に「線の囲みと重ならない四角」を落とし、
 * 前に線を遮った四角から先に見る。順番を替えても答えは同じ
 */
function sightOver(rects: readonly Rect[]): (from: TilePoint, to: TilePoint, skipA: number, skipB: number) => boolean {
  let last = 0;
  const blocks = (from: TilePoint, to: TilePoint, rect: Rect): boolean => {
    if (from.x <= rect.left ? to.x <= rect.left : from.x >= rect.right && to.x >= rect.right) return false;
    if (from.y <= rect.top ? to.y <= rect.top : from.y >= rect.bottom && to.y >= rect.bottom) return false;
    return crosses(from, to, rect);
  };
  return (from, to, skipA, skipB) => {
    if (last < rects.length && last !== skipA && last !== skipB && blocks(from, to, rects[last])) return false;
    for (let i = 0; i < rects.length; i++) {
      if (i === last || i === skipA || i === skipB) continue;
      if (blocks(from, to, rects[i])) {
        last = i;
        return false;
      }
    }
    return true;
  };
}

export function crosses(from: TilePoint, to: TilePoint, rect: Rect): boolean {
  let enter = 0;
  let leave = 1;
  for (const [start, delta, low, high] of [
    [from.x, to.x - from.x, rect.left, rect.right],
    [from.y, to.y - from.y, rect.top, rect.bottom],
  ] as const) {
    if (delta === 0) {
      if (start <= low || start >= high) return false;
      continue;
    }
    const first = (low - start) / delta;
    const second = (high - start) / delta;
    enter = Math.max(enter, Math.min(first, second));
    leave = Math.min(leave, Math.max(first, second));
  }
  return enter < leave;
}

/** 曲がるたびに足す長さ。ほんの少し短いだけの、角の多い道を選ばない */
const BEND_COST = 24;

/** 伝う角の番号を順に返す。まっすぐしか無ければ空 */
function pathAround(
  start: TilePoint,
  goal: TilePoint,
  corners: readonly TilePoint[],
  cornersSee: (i: number, j: number) => boolean,
  sees: (from: TilePoint, to: TilePoint) => boolean,
  avoid?: ReadonlySet<number>
): number[] {
  const cost = new Array<number>(corners.length).fill(Infinity);
  const from = new Array<number>(corners.length).fill(-1);
  const done = new Array<boolean>(corners.length).fill(false);
  corners.forEach((corner, i) => {
    if (!avoid?.has(i) && sees(start, corner)) cost[i] = distance(start, corner);
  });
  for (;;) {
    let at = -1;
    let least = Infinity;
    for (let i = 0; i < corners.length; i++) {
      if (done[i] || cost[i] === Infinity) continue;
      const guess = cost[i] + distance(corners[i], goal);
      if (guess < least) {
        least = guess;
        at = i;
      }
    }
    if (at < 0) return [];
    if (sees(corners[at], goal)) {
      const path: number[] = [];
      for (let i = at; i >= 0; i = from[i]) path.unshift(i);
      return path;
    }
    done[at] = true;
    for (let i = 0; i < corners.length; i++) {
      if (done[i] || avoid?.has(i)) continue;
      const next = cost[at] + distance(corners[at], corners[i]) + BEND_COST;
      if (next < cost[i] && cornersSee(at, i)) {
        cost[i] = next;
        from[i] = at;
      }
    }
  }
}

function distance(a: TilePoint, b: TilePoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
