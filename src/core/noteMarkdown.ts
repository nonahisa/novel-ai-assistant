// **`./paths` ではなく `./pathText`**（2026-10-16）。`paths` は `vscode` を読み込むので、
// MCP の読む口（novel.read kind: posting）がここを通れなくなる。使うのは basename だけで、
// `paths` が再輸出しているものと同じ関数である
import * as path from "./pathText";
import { hasPostingEmphasis, toPostingNotation } from "./ruby";
import { memoLineMask, type MemoMarkers } from "./sceneMemo";
// 行の種類の見分け方は見たまま編集（noteLines.ts）と1か所で持つ
import { isNoteBlankLine, NOTE_LINE_PATTERNS, noteIndentWidth, noteListStep } from "./noteLines";

/**
 * note へ貼るための整え（設計書6.84）。
 *
 * ## なぜ「変換」ではなく「整え」なのか
 *
 * noteのエディタは、**Markdownのプレーンテキストを貼るだけで解釈する**
 * ——見出し（`## `＝大見出し・`### `＝小見出し）・太字・取り消し線・
 * リンク・区切り線・箇条書き・コードブロック・引用。だから投稿サイトの
 * ような記法の置き換えはほとんど要らない。要るのは
 *
 * - noteが持たない段（`#` の見出し、`####` 以降）を、持っている段へ丸める
 * - noteが**貼り付けでは受け取らないもの**（題名・画像・表）を、
 *   黙って消さずに位置と件数で知らせる
 * - 埋め込み（URL1つだけの段落）になる形へ並べ直す
 *
 * の3つである。
 *
 * ## 消したものを、必ず数える
 *
 * 貼ってから「画像が入っていない」「題名が二重になった」と気づくと、
 * 直す場所を探すところからやり直しになる。**落としたものは
 * `images`・`title`・`warnings` で必ず返す**——呼び出し側は、それを
 * 作者への知らせに使う。
 *
 * ## 字句解析はここが持ち、プレビューはHTMLへの出力だけを持つ
 *
 * 「noteに貼ったときの見た目」（`notePreview.ts`）と**同じ入力を同じ形に
 * 読む**。読み方を2か所に置くと、プレビューでは正しく見えるのに貼ると
 * 崩れる、という食い違いが必ず起きる（6.69で一度書いた線と同じ）。
 *
 * VS Code APIには依存しない（純粋関数）。
 */

/**
 * noteに無い記法・貼り付けでは入らないものと、その伝え方。
 * **言葉の定義はここだけ**（画面は受け取った文字列をそのまま出す）。
 *
 * 「出ません」だけでは、記号が残るのか消えるのかが分からない。
 * **貼ったあとどうなるか**まで書く。
 */
export const NOTE_UNSUPPORTED = {
  italic: "斜体はnoteでは出ません（印は外れます）",
  table:
    "表はコピペでは入りません（スプレッドシートからコピーして貼ってください）",
  emphasis: "傍点はnoteでは出ません（印は外れます）",
  inlineUrl:
    "文の中のURLは埋め込みになりません（URLだけの行にして、noteでURLを打ってEnterを押すとカードになります）",
  /**
   * **これはプレビューの印のための文言である。**
   *
   * `toNoteMarkdown` の `warnings` には入れない——画像は件数と位置
   * （`images`）で返しており、コピーの知らせはそちらを使う。同じことを
   * 2つの言い方で出すと、作者は「別の話が2つある」と読む。
   */
  image: "画像は貼り付けでは入りません（この位置へアップロードしてください）",
} as const;

/** 表の行（`| 名前 | 役 |`）。区切りの行（`| --- |`）もここに入る */
const TABLE_ROW = new RegExp(NOTE_LINE_PATTERNS.tableRow);
/** 区切り線。3つ以上並んだときだけ（`--` は本文のダッシュのことがある） */
const HORIZONTAL_RULE = new RegExp(NOTE_LINE_PATTERNS.rule);
const HEADING = new RegExp(NOTE_LINE_PATTERNS.heading);
const QUOTE = new RegExp(NOTE_LINE_PATTERNS.quote);
const BULLET = new RegExp(NOTE_LINE_PATTERNS.bullet);
const NUMBERED = new RegExp(NOTE_LINE_PATTERNS.numbered);
/** 項目の続き（頭が半角の空白2つ以上）。項目か続きのすぐ後ろでだけ見る（`listAt`） */
const ITEM_CONT = new RegExp(NOTE_LINE_PATTERNS.itemCont);
/** コードの囲み。言語名は付いていなくてよい */
const FENCE = new RegExp(NOTE_LINE_PATTERNS.fence);
/**
 * 画像だけの行。
 *
 * **在り処に空白があっても読む。** `画像 001.png` や `My Pictures/…` は
 * Windowsではふつうに起きる。`[^()\s]*` で見ていたころは画像だと気づけず、
 * `![猫](画像 001.png)` の行がそのまま本文へ出て、**どこに何を入れる
 * つもりだったかが控え（`images`）にも残らなかった**。
 */
const IMAGE_LINE = new RegExp(NOTE_LINE_PATTERNS.imageLine);
/**
 * 目次の目印の行（`[目次]` か `[TOC]` だけの行。作者の決定 2026-12-06。設計書6.69）。
 * noteの目次は編集画面の［＋］→［目次］で入れるもので、貼り付けでは入らない。
 * 原稿の中では「ここに目次を置く」という印として使う
 */
const TOC_LINE = new RegExp(NOTE_LINE_PATTERNS.tocLine, "i");
/** URLだけの行。**これが埋め込みになる唯一の形** */
const URL_LINE = new RegExp(NOTE_LINE_PATTERNS.urlLine);
const INLINE_IMAGE = /!\[([^\]\n]*)\]\(([^)\n]*)\)/g;
/** 行の中のリンク。**在り処の空白は画像と同じ扱い**（`IMAGE_LINE` の説明） */
const INLINE_LINK = /\[([^\]\n]*)\]\(([^)\n]*)\)/g;
const BARE_URL = /https?:\/\/\S+/;
/** 太字（`**`）を斜体と読み違えないための形 */
const ITALIC = /(^|[^*])\*([^*\n]+)\*(?!\*)/g;

/** 読み取ったかたまり1つ。プレビューと貼り付け用の両方がこれを読む */
export type NoteBlock =
  | { kind: "empty"; raw: string[] }
  | { kind: "heading"; level: number; text: string; raw: string[] }
  | { kind: "rule"; raw: string[] }
  | { kind: "quote"; lines: string[]; raw: string[] }
  /** ordered はいちばん外の段の種類（段の中では、項目ごとに違ってよい） */
  | { kind: "list"; ordered: boolean; items: NoteListItem[]; raw: string[] }
  | { kind: "code"; lang: string; lines: string[]; raw: string[] }
  | { kind: "image"; alt: string; src: string; raw: string[] }
  | { kind: "embed"; url: string; raw: string[] }
  | { kind: "toc"; raw: string[] }
  | { kind: "table"; raw: string[] }
  | { kind: "text"; text: string; raw: string[] };

/** 箇条書き・番号つきの項目1つ（書いてある順。入れ子は `renderNoteList` が組む） */
export interface NoteListItem {
  /** 段（いちばん外が 0。前の項目より2つ以上深くはならない） */
  depth: number;
  ordered: boolean;
  /** 書いてある番号（`noteListStart`）。番号つきでなければ 1 */
  number: number;
  /** 項目の行（2つ目からは項目の中の改行のあと） */
  lines: string[];
}

/** 本文に残した画像の目印1つ */
export interface NoteImageRef {
  /** `![ここ](…)` の説明。無いこともある */
  alt: string;
  /** 書いてあったままの在り処（相対パスのことが多い） */
  path: string;
  /** 整えたあとの本文で、目印が何行目にあるか（1始まり） */
  line: number;
}

export interface NoteMarkdownResult {
  /** noteの本文欄へ貼るもの */
  body: string;
  /** 題名欄へ手で入れるもの。先頭が `# ` のときだけ */
  title?: string;
  /** 貼り付けでは入らない画像と、その位置 */
  images: NoteImageRef[];
  /** 埋め込みになるURL（1行に1つだけ置いたもの） */
  embeds: string[];
  /** noteでは思ったとおりにならないもの。`NOTE_UNSUPPORTED` の文言 */
  warnings: string[];
  /**
   * 目次の目印の行（`[目次]`・`[TOC]`）があった所。目印の行は本文から落とす
   * （貼るとそのまま字で出る）。`before` はその位置のすぐ後ろの行（無ければ本文の末尾）。
   * 目印が2つ以上あっても、noteの目次は1つなので最初の1つだけを返す
   */
  toc?: { before?: string };
}

/** 目次の1行（見出しの段は note の2段に丸めてある） */
export interface NoteTocEntry {
  level: 2 | 3;
  text: string;
}

export interface NoteMarkdownOptions {
  /**
   * 先頭の `# 見出し` を題名として本文から外すか（既定は外す）。
   *
   * **noteの題名はコピペでは入らない**ので、本文に残すと題名が二重に出る。
   * 記事の途中だけを選んでコピーするときのために、切れるようにしてある。
   */
  extractTitle?: boolean;
  /** その作品のメモの印（設計書6.40.8）。省くと既定（`//` と `／／`） */
  memoMarkers?: MemoMarkers;
}

/**
 * noteの見出しの段（大見出し＝`##`・小見出し＝`###`）へ丸める。
 *
 * **noteの見出しは2段しかない。** `#` を貼ると見出しにならず、`####` は
 * ただの文字として出る。丸め方をここ1つに置いて、プレビューと貼り付けで
 * 同じ段になるようにする。
 */
export function noteHeadingLevel(level: number): 2 | 3 {
  return level <= 2 ? 2 : 3;
}

/**
 * 本文を、noteが読める形へ整える。
 *
 * @param text 作者のMarkdown風の本文（SNS記事タイプの `.md`）
 */
export function toNoteMarkdown(
  text: string,
  options: NoteMarkdownOptions = {}
): NoteMarkdownResult {
  const blocks = parseNoteBlocks(text, options.memoMarkers);
  const warn = new Set<string>();
  const images: NoteImageRef[] = [];
  const embeds: string[] = [];
  const out: string[] = [];

  let title: string | undefined;
  let titleTaken = options.extractTitle === false;
  /** 直前が埋め込みだったか。**次のかたまりとの間に空行が要る** */
  let afterEmbed = false;

  /** 1行を積む。その行で見つかった画像に、行番号を付けて覚える */
  const push = (line: string, found: Array<{ alt: string; src: string }>) => {
    out.push(line);
    for (const image of found) {
      images.push({ alt: image.alt, path: image.src, line: out.length });
    }
  };
  const inline = (raw: string): { text: string; images: Array<{ alt: string; src: string }> } =>
    convertInline(raw, warn);

  /** 目次の目印があった所（落としたときの out の長さ）。最初の1つだけ */
  let tocAt: number | undefined;

  for (const block of blocks) {
    /*
      **目次の目印の行は落とし、位置だけを覚える。** 題名の見分け（先頭の `# `）にも
      埋め込みの前後の空行にも数えない——貼る本文には無い行なので
    */
    if (block.kind === "toc") {
      if (tocAt === undefined) tocAt = out.length;
      continue;
    }
    // 埋め込みは前後を空行で挟まないと、noteがカードにしてくれない
    if (afterEmbed && block.kind !== "empty" && out.length > 0) out.push("");
    afterEmbed = false;

    switch (block.kind) {
      case "empty":
        out.push("");
        break;

      case "heading": {
        if (!titleTaken) {
          titleTaken = true;
          if (block.level === 1) {
            title = plainInline(block.text);
            break;
          }
        }
        const converted = inline(block.text);
        push(
          `${"#".repeat(noteHeadingLevel(block.level))} ${converted.text}`,
          converted.images
        );
        break;
      }

      case "rule":
        titleTaken = true;
        out.push("---");
        break;

      case "quote":
        titleTaken = true;
        for (const line of block.lines) {
          // **引用の中に空行は置けない**（そこで引用が切れる）。
          // 全角スペースの行で間隔だけを残す
          if (!line.trim()) {
            out.push("> 　");
            continue;
          }
          const converted = inline(line);
          push(`> ${converted.text}`, converted.images);
        }
        break;

      case "code":
        titleTaken = true;
        // **中身には触らない。** コードの `{a|b}` はルビではないし、
        // 行頭の `//` はシーンメモでもない
        out.push(`${fenceFor(block.lines)}${block.lang}`);
        for (const line of block.lines) out.push(line);
        out.push(fenceFor(block.lines));
        break;

      case "image": {
        titleTaken = true;
        // **画像は貼り付けでは入らない。** 消すと位置が分からなくなるので、
        // 目印の行を置いて、あとでそこへアップロードしてもらう
        push(imageLabel(block.alt, block.src), [
          { alt: block.alt, src: block.src },
        ]);
        break;
      }

      case "embed":
        titleTaken = true;
        if (out.length > 0 && out[out.length - 1] !== "") out.push("");
        out.push(block.url);
        embeds.push(block.url);
        afterEmbed = true;
        break;

      case "table":
        titleTaken = true;
        warn.add(NOTE_UNSUPPORTED.table);
        for (const line of block.raw) {
          const converted = inline(line);
          push(converted.text, converted.images);
        }
        break;

      case "list":
        titleTaken = true;
        // **字下げはそのまま。** noteは入れ子の箇条書きを読む。項目の続きの行も、頭の空白ごと残す
        for (const line of block.raw) {
          const converted = inline(line);
          push(converted.text, converted.images);
        }
        break;

      case "text": {
        titleTaken = true;
        const converted = inline(block.text);
        // 文の中のURLは埋め込みにならない（1行に1つだけ置いたときだけ）
        if (BARE_URL.test(converted.text.replace(INLINE_LINK, "$1"))) {
          warn.add(NOTE_UNSUPPORTED.inlineUrl);
        }
        push(converted.text, converted.images);
        break;
      }
    }
  }

  const before =
    tocAt === undefined ? undefined : out.slice(tocAt).find((line) => line.trim() !== "");
  return {
    // 題名を外したぶんの空行が先頭に残る。貼る先は本文欄なので落とす
    body: out.join("\n").replace(/^\n+/, "").replace(/\n+$/, ""),
    title,
    images,
    embeds,
    warnings: [...warn],
    ...(tocAt === undefined ? {} : { toc: before === undefined ? {} : { before } }),
  };
}

/**
 * 題名として本文から外す見出しの位置（無ければ -1）。
 *
 * **貼るときの決まり（`toNoteMarkdown`）と同じ**：空行と目次の目印を飛ばした最初の
 * かたまりが `# ` の見出しなら、それが題名。目次（`noteTocEntries`）もここで外す
 * ——貼った本文に無い題名を目次に並べると、noteの目次と食い違う。
 * ヘルパーへ渡す書式つきの本文（`noteEnvelope.ts`）も同じ決まりで題名を外す
 * ——外し方が違うと、封筒の `body` と `html` で本文の始まりが食い違う
 */
export function titleBlockIndex(blocks: readonly NoteBlock[]): number {
  const first = blocks.findIndex((block) => block.kind !== "empty" && block.kind !== "toc");
  if (first < 0) return -1;
  const block = blocks[first];
  return block.kind === "heading" && block.level === 1 ? first : -1;
}

/**
 * 見出しから組んだ目次（作者の決定 2026-12-06。設計書6.69）。
 *
 * noteの目次は大見出し・小見出しを並べるので、段は `noteHeadingLevel` で丸め、
 * 字は題名欄と同じく記法の記号を落とす。先頭の `# ` の題名は入れない
 */
export function noteTocEntries(blocks: readonly NoteBlock[]): NoteTocEntry[] {
  const title = titleBlockIndex(blocks);
  const entries: NoteTocEntry[] = [];
  blocks.forEach((block, index) => {
    if (block.kind !== "heading" || index === title) return;
    entries.push({ level: noteHeadingLevel(block.level), text: plainInline(block.text) });
  });
  return entries;
}

/** 本文から目次を組む（`noteTocEntries` の読み分けまで含めた形） */
export function noteTocEntriesOf(text: string, markers?: MemoMarkers): NoteTocEntry[] {
  return noteTocEntries(parseNoteBlocks(text, markers));
}

/**
 * 本文をかたまりへ読み分ける。**プレビューと貼り付けの共通の読み方。**
 *
 * シーンメモの行はここで落とす（設計書6.40.2）。**コードの中は落とさない**
 * ——`// 説明` はコードであって作者の付箋ではない。
 */
/** コードの囲み（開きと閉じの行を含む）を空の行にした写し。囲みの見分け方は `parseNoteBlocks` と同じ */
function maskCodeFences(lines: readonly string[]): string[] {
  const out = [...lines];
  let at = 0;
  while (at < lines.length) {
    const fence = FENCE.exec(lines[at]);
    if (!fence) {
      at += 1;
      continue;
    }
    const marker = fence[1];
    out[at] = "";
    let cursor = at + 1;
    while (cursor < lines.length) {
      const close = FENCE.exec(lines[cursor]);
      out[cursor] = "";
      cursor += 1;
      if (close && close[1][0] === marker[0] && close[1].length >= marker.length) break;
    }
    at = cursor;
  }
  return out;
}

/**
 * メモとして読まれる行の数（コードの囲みの中は数えない。`parseNoteBlocks` が落とす行と同じ）。
 *
 * note の記事を取り込むとき、「// 」で始まる段落は手元ではメモの行になる。本文のまま残す書き方が
 * 原稿に無いので、呼ぶ側が作者に言う
 */
export function countNoteMemoLines(text: string, markers?: MemoMarkers): number {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return memoLineMask(maskCodeFences(lines), markers).filter(Boolean).length;
}

export function parseNoteBlocks(text: string, markers?: MemoMarkers): NoteBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: NoteBlock[] = [];
  /*
    **メモの行は本文全体で先に決める**（囲み `<!-- ～ -->` は前後の行で決まるため）。
    コードの囲みの中の行は空にしてから見る——中の `//` も `<!--` も付箋ではなく、
    コードの外の囲みを閉じることもない
  */
  const memo = memoLineMask(maskCodeFences(lines), markers);

  let at = 0;
  while (at < lines.length) {
    const line = lines[at];

    // コードの囲みを先に見る。中の `#` や `>` を記法として読まないため
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const body: string[] = [];
      let cursor = at + 1;
      while (cursor < lines.length) {
        const close = FENCE.exec(lines[cursor]);
        // 同じ記号で、開いたときと同じ長さ以上なら閉じ
        if (close && close[1][0] === marker[0] && close[1].length >= marker.length) {
          cursor += 1;
          break;
        }
        body.push(lines[cursor]);
        cursor += 1;
      }
      blocks.push({
        kind: "code",
        lang: fence[2],
        lines: body,
        raw: lines.slice(at, cursor),
      });
      at = cursor;
      continue;
    }

    if (memo[at]) {
      at += 1;
      continue;
    }

    if (isNoteBlankLine(line)) {
      blocks.push({ kind: "empty", raw: [line] });
      at += 1;
      continue;
    }

    if (HORIZONTAL_RULE.test(line)) {
      blocks.push({ kind: "rule", raw: [line] });
      at += 1;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        kind: "heading",
        level: heading[1].length,
        text: heading[2],
        raw: [line],
      });
      at += 1;
      continue;
    }

    if (TABLE_ROW.test(line)) {
      const raw: string[] = [];
      while (at < lines.length && TABLE_ROW.test(lines[at])) {
        raw.push(lines[at]);
        at += 1;
      }
      blocks.push({ kind: "table", raw });
      continue;
    }

    const image = IMAGE_LINE.exec(line);
    if (image) {
      blocks.push({ kind: "image", alt: image[1], src: image[2], raw: [line] });
      at += 1;
      continue;
    }

    if (TOC_LINE.test(line)) {
      blocks.push({ kind: "toc", raw: [line] });
      at += 1;
      continue;
    }

    const url = URL_LINE.exec(line);
    if (url) {
      blocks.push({ kind: "embed", url: url[1], raw: [line] });
      at += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const collected = quoteAt(lines, at);
      blocks.push(collected.block);
      at = collected.next;
      continue;
    }

    const list = listAt(lines, at, memo);
    if (list) {
      blocks.push(list.block);
      at = list.next;
      continue;
    }

    blocks.push({ kind: "text", text: line, raw: [line] });
    at += 1;
  }

  return blocks;
}

/** 引用の出典の行の頭。引用の最後の行に書く（設計書6.69「引用の出典」） */
export const NOTE_QUOTE_SOURCE_MARK = "出典：";
const QUOTE_SOURCE = /^\s*出典[：:]\s*(\S.*?)\s*$/;

/**
 * 引用の行を、引用の文と出典に分ける。
 *
 * **出典と読むのは、引用の最後の行が「出典：…」のときだけ**。引用の文が1行も無い
 * （「出典：…」だけの）引用は、分けると中身の無い引用になるので、ふつうの引用のまま返す
 */
export function noteQuoteParts(lines: readonly string[]): { lines: string[]; source?: string } {
  let end = lines.length;
  while (end > 0 && lines[end - 1].trim() === "") end -= 1;
  const source = end > 0 ? QUOTE_SOURCE.exec(lines[end - 1])?.[1] : undefined;
  let bodyEnd = end - 1;
  while (bodyEnd > 0 && lines[bodyEnd - 1].trim() === "") bodyEnd -= 1;
  if (source === undefined || bodyEnd <= 0) return { lines: [...lines] };
  return { lines: lines.slice(0, bodyEnd), source };
}

/**
 * 続く引用行を1つのかたまりへ。
 *
 * **あいだの空行も引用の中として繋ぐ。** 作者は1つの引用のつもりで
 * 空けているのに、noteでは縦線が2本に割れる——繋いでおいて、
 * 貼るときに全角スペースの行へ置き換える。
 */
function quoteAt(
  lines: readonly string[],
  from: number
): { block: NoteBlock; next: number } {
  const collected: string[] = [];
  const raw: string[] = [];
  let at = from;

  while (at < lines.length) {
    const quote = QUOTE.exec(lines[at]);
    if (quote) {
      collected.push(quote[1]);
      raw.push(lines[at]);
      at += 1;
      continue;
    }
    // 空行の先に引用が続いていれば、引用の中の空行として繋ぐ
    // （出典の行で終わった引用は、そこで1つ。繋ぐと、出典が引用の途中の行になる）
    if (isNoteBlankLine(lines[at]) && noteQuoteParts(collected).source === undefined) {
      let ahead = at;
      while (ahead < lines.length && isNoteBlankLine(lines[ahead])) ahead += 1;
      if (ahead < lines.length && QUOTE.test(lines[ahead])) {
        for (let i = at; i < ahead; i += 1) {
          collected.push("");
          raw.push(lines[i]);
        }
        at = ahead;
        continue;
      }
    }
    break;
  }

  return { block: { kind: "quote", lines: collected, raw }, next: at };
}

/**
 * 続く箇条書き（番号リスト）を1つのかたまりへ。無ければ undefined。
 *
 * 項目の続き（作者の決定 2026-12-20）は、その項目の2行目からになる。見分ける順は書く面
 * （`noteLines.ts` の `noteLineInfos`）と同じ：囲み・メモ・字下げした項目が先
 */
function listAt(
  lines: readonly string[],
  from: number,
  memo: readonly boolean[]
): { block: NoteBlock; next: number } | undefined {
  const ordered = NUMBERED.test(lines[from]);
  if (!ordered && !BULLET.test(lines[from])) return undefined;

  const items: NoteListItem[] = [];
  const raw: string[] = [];
  /** いまいる段までの字下げ（`noteListStep`） */
  const widths: number[] = [];
  let at = from;
  while (at < lines.length) {
    const line = lines[at];
    if (memo[at] || FENCE.test(line)) break;
    const numbered = NUMBERED.exec(line);
    const matched = numbered ?? BULLET.exec(line);
    if (matched) {
      const depth = noteListStep(widths, noteIndentWidth(line));
      // いちばん外の段で種類が替わったら、別のかたまり
      if (depth === 0 && (numbered !== null) !== ordered) break;
      items.push({ depth, ordered: numbered !== null, number: noteListStart(line), lines: [matched[1]] });
    } else {
      const cont = ITEM_CONT.exec(line);
      if (!cont) break;
      items[items.length - 1].lines.push(cont[2]);
    }
    raw.push(line);
    at += 1;
  }
  return { block: { kind: "list", ordered, items, raw }, next: at };
}

/**
 * 項目の並びを、入れ子の一覧に組む（子の一覧は、親の項目の中の、字の後ろ）。段の中で種類が替わったら、
 * 同じ段に一覧を並べる。**ヘルパーへ渡す html と［貼り付け後］が同じものを使う**（段の付き方が食い違わないように）
 */
export function renderNoteList(
  items: readonly NoteListItem[],
  render: {
    list(ordered: boolean, start: number, inner: string): string;
    /** lines は尻の中身の無い続きを落とした行、children は子の一覧（無ければ空文字） */
    item(lines: readonly string[], children: string): string;
  }
): string {
  let at = 0;
  const level = (depth: number): string => {
    let out = "";
    while (at < items.length && items[at].depth >= depth) {
      const first = items[at];
      let inner = "";
      do {
        const lines = noteItemLines(items[at].lines);
        at += 1;
        inner += render.item(lines, level(depth + 1));
      } while (at < items.length && items[at].depth === depth && items[at].ordered === first.ordered);
      out += render.list(first.ordered, first.number, inner);
    }
    return out;
  };
  return level(0);
}

/** 番号つきの行に書いてある番号。番号が無いか、html の数に収まらない長さなら 1 */
export function noteListStart(line: string): number {
  const digits = /^\s*(\d{1,9})[.)]/.exec(line);
  return digits ? Number(digits[1]) : 1;
}

/**
 * 番号つきの一覧の開きのタグに付ける属性。**1から始まらないときだけ付ける**（途中に画像などがあると一覧が
 * 分かれ、付けないと2つ目が1に戻る。Issue #6）。ヘルパーへ渡す html と［貼り付け後］が同じものを使う
 */
export function noteStartAttribute(start: number): string {
  return start === 1 ? "" : ` start="${start}"`;
}

/** note に貼った形の並びの1つ。paragraph は1つの段落（行の並び。空なら空の段落） */
export type NotePiece =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "block"; block: Exclude<NoteBlock, { kind: "text" | "empty" }>; index: number };

/**
 * 行を、本物の note と同じ段落へまとめる（作者の決定 2026-12-20。設計書6.69「改行の形」）。
 *
 * 続く行は1つの段落（中の改行は `<br>` になる）、空行1つで段落が分かれる。空行が2つ以上続いたら、
 * 2つ目から1つにつき空の段落を1つ置く（作者が空けた間を残す）
 */
export function noteParagraphsOf(lines: readonly string[]): string[][] {
  const out: string[][] = [];
  let open: string[] | undefined;
  let blanks = 0;
  for (const line of lines) {
    if (isNoteBlankLine(line)) {
      open = undefined;
      blanks += 1;
      if (blanks > 1) out.push([]);
      continue;
    }
    blanks = 0;
    if (open) open.push(line);
    else out.push((open = [line]));
  }
  return out;
}

/**
 * かたまりの並びを、note に貼った形の並びへ。続くふつうの行と空行だけを段落へまとめ、ほかの
 * かたまり（見出し・画像・区切り線・箇条書き・引用・コード・表・URL だけの行・目次の目印）は
 * 段落を切る。**ヘルパーへ渡す html（noteEnvelope.ts）と［貼り付け後］（notePreview.ts）が同じ
 * ものを使う**——写しを持つと、見せた形と貼った形が食い違う
 */
export function notePiecesOf(blocks: readonly NoteBlock[]): NotePiece[] {
  const out: NotePiece[] = [];
  let run: string[] = [];
  const flush = () => {
    out.push(...noteParagraphsOf(run).map((lines) => ({ kind: "paragraph" as const, lines })));
    run = [];
  };
  blocks.forEach((block, index) => {
    if (block.kind === "text") run.push(block.text);
    else if (block.kind === "empty") run.push("");
    else {
      flush();
      out.push({ kind: "block", block, index });
    }
  });
  flush();
  return out;
}

/** 項目の行から、尻の中身の無い続きを落としたもの（項目そのものの1行目は残す） */
export function noteItemLines(item: readonly string[]): string[] {
  let end = item.length;
  while (end > 1 && !item[end - 1].trim()) end -= 1;
  return item.slice(0, end);
}

/**
 * 画像の目印。**ファイル名まで出す。** 説明だけでは、どの画像を
 * アップロードすればよいのかが分からない
 */
export function imageLabel(alt: string, src: string): string {
  const file = path.basename(src) || src;
  return alt ? `【画像：${alt}（${file}）】` : `【画像：${file}】`;
}

/**
 * コードの囲み。**noteが読むバッククォートに揃える**（`~~~` は読まない）。
 *
 * 中身に囲みと同じ並びがあるときは、1つ長くする——短いままだと
 * そこでコードが終わったことになる。
 */
function fenceFor(lines: readonly string[]): string {
  let longest = 0;
  for (const line of lines) {
    const found = /^\s*(`{3,})/.exec(line);
    if (found) longest = Math.max(longest, found[1].length);
  }
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * 行の中の記法を、noteへ貼る形へ。
 *
 * **順序に意味がある。**
 *
 * 1. 傍点があるかを、記法のまま見る（落としたあとでは分からない）
 * 2. ルビ・傍点を投稿キットと同じ規則で落とす（`ruby.ts` の `paren`）
 * 3. 画像を目印へ（リンクより先。`![…](…)` の `[` をリンクとして拾わせない）
 * 4. 斜体の印を外す（noteに無い）
 */
export function convertInline(
  raw: string,
  warn: Set<string>
): { text: string; images: Array<{ alt: string; src: string }> } {
  if (hasPostingEmphasis(raw)) warn.add(NOTE_UNSUPPORTED.emphasis);

  // ルビは括弧書き、傍点は印だけが外れる（規則の出どころは core/ruby.ts）
  let text = toPostingNotation(raw, "paren");

  const images: Array<{ alt: string; src: string }> = [];
  text = text.replace(INLINE_IMAGE, (_, alt: string, src: string) => {
    images.push({ alt, src });
    return imageLabel(alt, src);
  });

  text = text.replace(ITALIC, (_, before: string, inner: string) => {
    warn.add(NOTE_UNSUPPORTED.italic);
    return before + inner;
  });

  return { text, images };
}

/**
 * 題名欄へそのまま入れられる形（記法の記号を落とす）。
 *
 * **題名欄はプレーンテキストである。** `**` を残すと、記号がそのまま
 * 記事の題として出る。
 */
function plainInline(raw: string): string {
  return toPostingNotation(raw, "paren")
    .replace(INLINE_IMAGE, (_, alt: string) => alt)
    .replace(INLINE_LINK, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(ITALIC, "$1$2")
    .trim();
}
