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
  const fenced = fencedLines(lines);
  const start = lines.findIndex((line, index) => !fenced[index] && HEADING.exec(line)?.[1].replace(/\*/gu, "") === "目次");
  if (start < 0) return text;
  let end = start + 1;
  const items: string[] = [];
  for (; end < lines.length; end++) {
    if (lines[end].trim() === "") continue;
    const item = ITEM.exec(lines[end])?.[1];
    if (item === undefined) break;
    // note が作る目次の項目は字だけ。リンクが在れば、作者が書いた目次
    if (/\]\(|https?:/iu.test(item)) return text;
    items.push(plain(item));
  }
  const headings = new Set(lines.slice(end).flatMap((line) => (HEADING.test(line) ? [plain(line)] : [])));
  if (items.length === 0 || !items.every((item) => headings.has(item))) return text;
  return [...lines.slice(0, start), ...lines.slice(end)].join("\n");
}

/** URL だけの行（埋め込みはエクスポートで、この形になる） */
const LINK_LINE = /^\s*<?(https?:\/\/[^\s<>]+)>?\s*$/iu;
/** 画面から写した埋め込みカード（`[**題** 説明 サイト名](アドレス)` の1行） */
const CARD_LINE = /^\s*\[(\*\*(?:(?!\]\().)+\*\*(?:(?!\]\().)*)\]\((https?:\/\/[^\s()]+)\)\s*$/iu;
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
  const fenced = fencedLines(lines);
  let quote = -1;
  lines.forEach((line, index) => {
    if (fenced[index] || !line.startsWith(">")) quote = -1;
    else if (quote < 0) quote = index;
    if (fenced[index]) return;
    const card = CARD_LINE.exec(line);
    if (card && card[1].toLowerCase().includes(hostOf(card[2]))) found.push({ from: index, to: index, url: card[2] });
    const post = POST_LAST_LINE.exec(line)?.[1];
    if (!post) return;
    if (isPostQuote(lines.slice(quote, index))) found.push({ from: quote, to: index, url: post });
    quote = -1;
  });
  return found;
}

/**
 * 署名の前が、画面から写した X の投稿の形か：空の引用の行は署名のすぐ前に1つだけで、入れ子が無い。
 * 作者の引用に投稿の引用が続いた形は、これに合わない
 */
function isPostQuote(lines: readonly string[]): boolean {
  const blank = lines.flatMap((line, index) => (/^>\s*$/u.test(line) ? [index] : []));
  return lines.length >= 2 && blank.length === 1 && blank[0] === lines.length - 1 && !lines.some((line) => /^>\s*>/u.test(line));
}

/** コードの囲みの中（囲みの行も含む）か。開いたのと同じ記号で、同じ長さ以上の行だけが閉じる */
function fencedLines(lines: readonly string[]): boolean[] {
  let open = "";
  return lines.map((line) => {
    const mark = FENCE.exec(line)?.[1];
    if (open === "") {
      open = mark ?? "";
      return mark !== undefined;
    }
    if (mark && mark[0] === open[0] && mark.length >= open.length) open = "";
    return true;
  });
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

/**
 * 画面から写した本文の、字に化けた埋め込みのカードを、アドレスだけの行へ戻す。
 *
 * **照らす相手が無いので、字がサイト名で終わる、形のはっきりしたカードだけ。** X の投稿の引用は、作者が自分で
 * 引いたものと見分けられないので変えない（エクスポートと照らせる `noteLinkGaps` が直す）
 */
export function withEmbedLinks(text: string): string {
  const lines = text.split("\n");
  const cards = embedTexts(lines).filter(({ from, to, url }) => {
    const label = from === to ? CARD_LINE.exec(lines[from])?.[1] : undefined;
    return label !== undefined && label.toLowerCase().endsWith(` ${hostOf(url)}`);
  });
  return cards.length === 0 ? text : replaceTexts(lines, cards).join("\n");
}

export interface NoteLinkGaps {
  /** 直したあとの手元の本文。直す所が無ければ、もとのまま */
  readonly text: string;
  /** 手元のどこにも無く、足したアドレス（本文の順） */
  readonly added: readonly string[];
  /** 手元で字に化けていて、アドレスの行へ戻したもの */
  readonly restored: readonly string[];
  /** `restored` に替わって消える、カードや引用の字（同じ順。作者に見せる） */
  readonly replaced: readonly string[];
  /** 手元に無いが、どこに在ったかを決められず、足していないアドレス */
  readonly unplaced: readonly string[];
}

/**
 * エクスポートの本文に在る埋め込みリンクを、手元の本文へ戻す。**ほかの字は1字も変えない。**
 *
 * 1. 手元で字に化けた埋め込みは、同じ物を指すリンクの行が手元で足りないときだけ、その行に替える
 * 2. 手元のどこにも無いリンクは足す。場所は、エクスポートですぐ前の行（無ければすぐ後ろの行）と同じ字の行が、
 *    手元に1つだけ在るときに決まる。決められなければ足さない——離れた所へ入れると、作者が気づけない
 */
export function noteLinkGaps(local: string, arrived: string): NoteLinkGaps {
  const blocks = arrived.split("\n").filter((line) => line.trim() !== "");
  const links = new Map<number, string>();
  const arrivedFenced = fencedLines(blocks);
  blocks.forEach((line, index) => {
    const url = arrivedFenced[index] ? undefined : LINK_LINE.exec(line)?.[1];
    if (url) links.set(index, url);
  });
  const original = local.split("\n");
  // アドレスだけの行が、手元で足りない分だけを替える（足りているなら、手元のカードや引用は作者が別に書いたもの）
  const waiting = new Map<string, string[]>();
  for (const url of links.values()) waiting.set(linkKey(url), [...(waiting.get(linkKey(url)) ?? []), url]);
  for (const line of original) {
    const url = LINK_LINE.exec(line)?.[1];
    if (url) waiting.get(linkKey(url))?.shift();
  }
  const official = new Set(blocks.map(plain));
  const embeds = embedTexts(original).flatMap((one) => {
    // 同じ字の行がエクスポートにも在るなら、埋め込みではなく作者が書いた字
    const own = original.slice(one.from, one.to + 1).some((line) => plain(line) !== "" && official.has(plain(line)));
    const url = own ? undefined : waiting.get(linkKey(one.url))?.shift();
    return url === undefined ? [] : [{ ...one, url }];
  });
  const lines = replaceTexts(original, embeds);
  const restored = embeds.map((one) => one.url);
  const replaced = embeds.map((one) => original.slice(one.from, one.to + 1).map(plain).filter((line) => line !== "").join(" "));

  // 同じアドレスが2か所に在る記事もあるので、数で足りないかを見る
  const lack = countLinks(arrived);
  for (const [key, count] of countLinks(lines.join("\n"))) lack.set(key, (lack.get(key) ?? 0) - count);

  const fenced = fencedLines(lines);
  const places = new Map<string, number>();
  lines.forEach((line, index) => {
    const key = placeKey(line);
    if (key !== "") places.set(key, places.has(key) ? -1 : index);
  });
  const placeOf = (line: string | undefined): number | undefined => {
    const index = line === undefined ? undefined : places.get(placeKey(line));
    return index === undefined || index < 0 || fenced[index] ? undefined : index;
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
  if (inserts.length === 0 && embeds.length === 0) return { text: local, added, restored, replaced, unplaced };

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
  return { text: out.join("\n"), added, restored, replaced, unplaced };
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
