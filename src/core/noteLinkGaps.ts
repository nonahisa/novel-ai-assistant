import { NOTE_LINE_PATTERNS } from "./noteLines";

/**
 * note の本文を2つ照らして直す部品（作者の決定 D0189。設計書6.121）。
 *
 * - `withoutNoteToc`：note の画面が作る目次（「目次」の見出しと番号の並び）を外す
 * - `withEmbedLinks`：画面から写した本文で字に化けた埋め込み（カード・X の投稿）を、アドレスの行へ戻す
 * - `noteLinkGaps`：エクスポートに在る埋め込みリンクを、手元の本文へ戻した形にする
 *
 * VS Code に依存しない（純粋関数）。
 */

const HEADING = /^#{1,3}[ \t]+(\S.*?)[ \t]*$/u;
const ITEM = /^\s*(?:\d{1,3}\.|-)[ \t]+(\S.*?)[ \t]*$/u;
const FENCE = new RegExp(NOTE_LINE_PATTERNS.fence, "u");

/** 記法と空白を外した字（見出しと目次、手元と届いた本文の行を照らす） */
function plain(line: string): string {
  return line
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/^\s*(?:#{1,3}[ \t]+|>[ \t]?|(?:\d{1,3}\.|-)[ \t]+)/u, "")
    .replace(/[*`~|｜]|《[^》]*》|\s/gu, "");
}

/**
 * note の目次を外す。**項目がどれも、後ろに在る見出しと同じ字のときだけ**——作者が自分で書いた目次や、
 * 「目次」という題の節は残す。
 */
export function withoutNoteToc(text: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => HEADING.exec(line)?.[1].replace(/\*/gu, "") === "目次");
  if (start < 0) return text;
  let end = start + 1;
  const items: string[] = [];
  for (; end < lines.length; end++) {
    if (lines[end].trim() === "") continue;
    const item = ITEM.exec(lines[end])?.[1];
    if (item === undefined) break;
    items.push(plain(item));
  }
  const headings = new Set(lines.slice(end).flatMap((line) => (HEADING.test(line) ? [plain(line)] : [])));
  if (items.length === 0 || !items.every((item) => headings.has(item))) return text;
  return [...lines.slice(0, start), ...lines.slice(end)].join("\n");
}

/** URL だけの行（埋め込みはエクスポートで、この形になる） */
const LINK_LINE = /^\s*<?(https?:\/\/[^\s<>]+)>?\s*$/iu;
/** 画面から写した埋め込みカード（`[**題** 説明 サイト名](アドレス)` の1行） */
const CARD_LINE = /^\s*\[(\*\*.+\*\*.*)\]\((https?:\/\/[^\s()]+)\)\s*$/iu;
/** 画面から写した X の投稿の、引用の終わりの行（`> — 名前 (@…) [日付](投稿のアドレス)`） */
const POST_LAST_LINE = /^>\s*—\s.*\(@[A-Za-z0-9_]+\)\s*\[[^\]]*\]\((https?:\/\/(?:www\.)?(?:twitter|x)\.com\/[^\s()]+\/status\/\d+[^\s()]*)\)\s*$/iu;
const ADDRESS = /https?:\/\/[^\s<>()"]+/giu;

/**
 * 同じ物を指すアドレスの、同じ字。X の投稿は番号、Amazon の商品は商品の番号で見る——画面から写したものと
 * エクスポートとで、後ろに付く字が違うため。ほかは末尾の「/」だけを見ない
 */
function linkKey(url: string): string {
  const post = /^https?:\/\/(?:www\.|mobile\.)?(?:twitter|x)\.com\/[^/?#]+\/status\/(\d+)/iu.exec(url)?.[1];
  if (post) return `post:${post}`;
  const goods = /^https?:\/\/(?:www\.)?amazon\.co\.jp\/(?:[^?#]*\/)?(?:dp|gp\/product)\/([A-Z0-9]{10})(?![A-Z0-9])/iu.exec(url)?.[1];
  if (goods) return `goods:${goods.toUpperCase()}`;
  return url.replace(/\/$/u, "");
}

/** 埋め込みが字に化けた所。`from` から `to`（含む）の行 */
interface EmbedText {
  readonly from: number;
  readonly to: number;
  readonly url: string;
}

function embedTexts(lines: readonly string[]): EmbedText[] {
  const found: EmbedText[] = [];
  let fence = false;
  let quote = -1;
  lines.forEach((line, index) => {
    if (FENCE.test(line)) fence = !fence;
    if (fence) return;
    if (!line.startsWith(">")) quote = -1;
    else if (quote < 0) quote = index;
    const card = CARD_LINE.exec(line);
    if (card && card[1].toLowerCase().includes(hostOf(card[2]))) found.push({ from: index, to: index, url: card[2] });
    const post = POST_LAST_LINE.exec(line)?.[1];
    if (post) {
      found.push({ from: quote, to: index, url: post });
      quote = -1;
    }
  });
  return found;
}

/** カードに出るサイト名は、アドレスのホストと同じ字。作者が書いた太字のリンクとは、これで見分ける */
function hostOf(url: string): string {
  return (/^https?:\/\/([^/?#:]+)/iu.exec(url)?.[1] ?? "").toLowerCase();
}

function replaceTexts(lines: readonly string[], embeds: readonly EmbedText[]): string[] {
  const out: string[] = [];
  let at = 0;
  for (const { from, to, url } of embeds) {
    out.push(...lines.slice(at, from));
    // 前後に字が続くなら1行空ける（リンクと段落がつながって、カードにならない）
    if ((out[out.length - 1] ?? "").trim() !== "") out.push("");
    out.push(url);
    at = to + 1;
    if ((lines[at] ?? "").trim() !== "") out.push("");
  }
  return [...out, ...lines.slice(at)];
}

/** 画面から写した本文の、字に化けた埋め込みを、アドレスだけの行へ戻す */
export function withEmbedLinks(text: string): string {
  const lines = text.split("\n");
  const embeds = embedTexts(lines);
  return embeds.length === 0 ? text : replaceTexts(lines, embeds).join("\n");
}

export interface NoteLinkGaps {
  /** 直したあとの手元の本文。直す所が無ければ、もとのまま */
  readonly text: string;
  /** 手元のどこにも無く、足したアドレス（本文の順） */
  readonly added: readonly string[];
  /** 手元で字に化けていて、アドレスの行へ戻したもの */
  readonly restored: readonly string[];
  /** 手元に無いが、どこに在ったかを決められず、足していないアドレス */
  readonly unplaced: readonly string[];
}

/**
 * エクスポートの本文に在る埋め込みリンクを、手元の本文へ戻す。**ほかの字は1字も変えない。**
 *
 * 1. 手元で字に化けた埋め込みは、同じ物を指すリンクがエクスポートに在るときだけ、その行に替える
 * 2. 手元のどこにも無いリンクは足す。場所は、エクスポートですぐ前の行（無ければすぐ後ろの行）と同じ字の行が、
 *    手元に1つだけ在るときに決まる。決められなければ足さない——離れた所へ入れると、作者が気づけない
 */
export function noteLinkGaps(local: string, arrived: string): NoteLinkGaps {
  const blocks = arrived.split("\n").filter((line) => line.trim() !== "");
  const links = new Map<number, string>();
  let fence = false;
  blocks.forEach((line, index) => {
    if (FENCE.test(line)) fence = !fence;
    const url = fence ? undefined : LINK_LINE.exec(line)?.[1];
    if (url) links.set(index, url);
  });
  const official = new Map([...links.values()].map((url) => [linkKey(url), url]));
  const original = local.split("\n");
  const embeds = embedTexts(original).flatMap((one) => {
    const url = official.get(linkKey(one.url));
    return url === undefined ? [] : [{ ...one, url }];
  });
  const lines = replaceTexts(original, embeds);
  const restored = embeds.map((one) => one.url);

  // 同じアドレスが2か所に在る記事もあるので、数で足りないかを見る
  const lack = countLinks(arrived);
  for (const [key, count] of countLinks(lines.join("\n"))) lack.set(key, (lack.get(key) ?? 0) - count);

  const places = new Map<string, number>();
  lines.forEach((line, index) => {
    const key = placeKey(line);
    if (key !== "") places.set(key, places.has(key) ? -1 : index);
  });
  const placeOf = (line: string | undefined): number | undefined => {
    const index = line === undefined ? undefined : places.get(placeKey(line));
    return index === undefined || index < 0 || insideFence(lines, index) ? undefined : index;
  };
  const added: string[] = [];
  const unplaced: string[] = [];
  const inserts: Array<{ at: number; urls: string[]; before: boolean }> = [];
  for (let i = 0; i < blocks.length; i++) {
    const after = placeOf(blocks[i - 1]);
    // 続いて並ぶリンクは、まとめて同じ所へ
    const urls: string[] = [];
    let end = i;
    for (let next = links.get(end); next !== undefined; next = links.get(end)) {
      const key = linkKey(next);
      if ((lack.get(key) ?? 0) <= 0 || (after !== undefined && nextKey(lines, after) === key)) break;
      lack.set(key, lack.get(key)! - 1);
      urls.push(next);
      end += 1;
    }
    if (urls.length === 0) continue;
    const at = after ?? placeOf(blocks[end]);
    if (at === undefined) unplaced.push(...urls);
    else {
      inserts.push({ at, urls, before: after === undefined });
      added.push(...urls);
    }
    i = end - 1;
  }
  if (inserts.length === 0 && embeds.length === 0) return { text: local, added, restored, unplaced };

  const out: string[] = [];
  lines.forEach((line, index) => {
    for (const one of inserts) {
      if (one.at !== index || !one.before) continue;
      if ((out[out.length - 1] ?? "").trim() !== "") out.push("");
      out.push(...one.urls.flatMap((url) => [url, ""]));
    }
    out.push(line);
    for (const one of inserts) {
      if (one.at !== index || one.before) continue;
      out.push(...one.urls.flatMap((url) => ["", url]));
      if ((lines[index + 1] ?? "").trim() !== "") out.push("");
    }
  });
  return { text: out.join("\n"), added, restored, unplaced };
}

function countLinks(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [url] of text.matchAll(ADDRESS)) counts.set(linkKey(url), (counts.get(linkKey(url)) ?? 0) + 1);
  return counts;
}

function placeKey(line: string): string {
  const url = LINK_LINE.exec(line)?.[1];
  return url === undefined ? plain(line) : `link ${linkKey(url)}`;
}

/** その行のすぐ後ろの、字のある行がリンクなら、その字 */
function nextKey(lines: readonly string[], at: number): string | undefined {
  const next = lines.slice(at + 1).find((line) => line.trim() !== "");
  const url = next === undefined ? undefined : LINK_LINE.exec(next)?.[1];
  return url === undefined ? undefined : linkKey(url);
}

function insideFence(lines: readonly string[], at: number): boolean {
  return lines.slice(0, at + 1).filter((line) => FENCE.test(line)).length % 2 === 1;
}
