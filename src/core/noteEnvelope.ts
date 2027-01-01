// `./paths` ではなく `./pathText`（vscode を持ち込まない。noteMarkdown.ts と同じ理由）
import * as path from "./pathText";
import { escapeHtml } from "./htmlEscape";
import {
  convertInline,
  imageLabel,
  noteHeadingLevel,
  noteParagraphsOf,
  noteQuoteParts,
  noteStartAttribute,
  notePiecesOf,
  parseNoteBlocks,
  renderNoteList,
  titleBlockIndex,
} from "./noteMarkdown";
import {
  POSTING_ENVELOPE_IMAGE_LIMITS,
  noteImageBytesOf,
  type PostingEnvelopeImage,
  type PostingEnvelopeImageMime,
} from "./postingEnvelope";
import type { MemoMarkers } from "./sceneMemo";

/**
 * ヘルパーへ渡す note 用の封筒の中身（`html`・`images`）を組む（設計書6.79.3・6.84。1.18.0）。
 *
 * ## 何を組むか
 *
 * 投稿ヘルパー 1.2.0 は、封筒の `html` を決めたタグだけで組み直し、note の本文欄へ
 * 貼り付けの出来事で渡す。画像は `<img data-ref="札">` の位置へ、`images` の中身を1枚ずつ貼る。
 * ここはその `html` と、載せる画像の選び分けを持つ。
 *
 * ## 読み方は `noteMarkdown.ts` のものを使う
 *
 * どこが見出しでどこがコードか、ルビをどう落とすか、メモの行と目次の目印をどう扱うか——
 * **字のコピー（`toNoteMarkdown`）と原稿（note）の［貼り付け後］（`notePreview.ts`）と同じ
 * 字句解析を通す**。読み方を写すと、プレビューで見た形・字で貼った形・ヘルパーで貼った形が
 * 食い違う日が来る。プレビューの HTML（`renderNotePreview`）を使い回さないのは、class・
 * 注意の印・目次の箱・カードの枠が入り、ヘルパーがそれを外すと字だけが残るため。
 *
 * ## タグはヘルパーが残すものだけ
 *
 * h2・h3・p・br・strong・blockquote・hr・ul・ol・li・pre・code・a（https の href だけ）・
 * figure・figcaption（引用の出典だけ）と
 * `<img data-ref>`（ヘルパーの `common/richText.js` の `KEEP`）。属性は a の href・img の
 * data-ref と、1から始まらない ol の start だけ（start はヘルパー 1.5.0 までは落ちる）。**img は段落の外に置く**——段落の中に置くと、ヘルパーが段落を閉じて
 * 開き直し、空の殻が残る。
 *
 * VS Code API には依存しない（純粋関数。画像のファイルを読む道は呼ぶ側から渡す）。
 */

/** ヘルパーへ渡すときだけ出る注意（字のコピーでは note が Markdown として読むので起きない） */
export const NOTE_ENVELOPE_NOTICES = {
  strike:
    "取り消し線はヘルパー経由では入りません（印を削除して文字だけにしました。必要なときは note で文字を選んで取り消し線を付けてください）",
  link: "https:// で始まらないリンクは、文字だけにしました（リンクにはなりません）",
  // 本物の note がヘルパーから入れ子を受けるかは、まだ確かめていない
  nestedList: "字下げした箇条書きがあります。note で段が崩れることがあるため、note の画面で段を確認してください",
  // 投稿ヘルパーは 1.5.0 まで、番号の始まり（`start`）を落とす
  numberStart:
    "番号つきの箇条書きに、1以外の番号から始まる箇所があります。note に入れると1に戻ることがあるため、note の画面で番号を確認してください",
} as const;

/** 本文に置いた画像（画像だけの行）1つ。出てきた順に並ぶ */
export interface NoteImageCandidate {
  alt: string;
  src: string;
}

/** 封筒に載せなかった画像の理由 */
export type NoteImageSkipReason =
  | "inline"
  | "outside"
  | "missing"
  | "format"
  | "tooLarge"
  | "tooMany"
  | "totalTooLarge";

export interface NoteImageSkip {
  alt: string;
  src: string;
  reason: NoteImageSkipReason;
}

/** 理由の言い方（言葉の定義はここだけ） */
const SKIP_REASON_TEXT: Record<NoteImageSkipReason, string> = {
  inline: "文の途中にあります（画像だけの行にすると含められます）",
  outside: "作品フォルダーの中のファイルではありません",
  missing: "ファイルが見つからないか、読み込めません",
  format: "JPEG・PNG・GIF ではありません",
  tooLarge: "1枚10MBを超えています",
  tooMany: "20枚を超えた分です",
  totalTooLarge: "合計25MBを超える分です",
};

/** 画像のファイルを読む道（呼ぶ側が `vscode.workspace.fs` で渡す。ブラウザ版でも同じ道） */
export interface NoteImageFileAccess {
  /** 本文の道を、作品フォルダーの中のファイルの場所へ解く。外・http などは undefined */
  resolve(src: string): string | undefined;
  /** ファイルの大きさ（バイト）。無ければ undefined */
  size(location: string): Promise<number | undefined>;
  /** ファイルの中身。読めなければ undefined */
  read(location: string): Promise<Uint8Array | undefined>;
}

export interface NoteImageSelection {
  /** 候補ごとの札（載せたものだけ。`noteImageCandidates` と同じ並び） */
  refs: Array<string | undefined>;
  images: PostingEnvelopeImage[];
  skipped: NoteImageSkip[];
}

/**
 * 本文の画像だけの行（`![説明](道)`）を、出てきた順に返す。
 * メモの行・コードの中・題名の見出しは見ない（`parseNoteBlocks` と同じ読み方）
 */
export function noteImageCandidates(text: string, markers?: MemoMarkers): NoteImageCandidate[] {
  return parseNoteBlocks(text, markers).flatMap((block) =>
    block.kind === "image" ? [{ alt: block.alt, src: block.src }] : []
  );
}

/**
 * 中身の先頭のバイトで形を決める（拡張子では決めない）。
 * `.png` と名の付いた WebP をヘルパーへ PNG として渡すと、note の側で崩れる
 */
export function sniffNoteImageMime(bytes: Uint8Array): PostingEnvelopeImageMime | undefined {
  const starts = (sig: readonly number[]) => sig.every((value, i) => bytes[i] === value);
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  // "GIF87a" / "GIF89a"
  if (starts([0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return "image/gif";
  }
  return undefined;
}

/**
 * バイト列を base64 へ。**`Buffer` を使わない**（ブラウザ版の束にも入る。設計書5.8）。
 * 大きな配列を1度に `String.fromCharCode` へ渡すと引数の上限で落ちるので刻む
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/** 実際のバイト数から、ヘルパーが base64 から見積もる大きさ（`noteImageBytesOf`）を出す */
function helperBytesFor(size: number): number {
  return noteImageBytesOf(4 * Math.ceil(size / 3));
}

/**
 * 載せる画像を選び、札を "1" から順に付ける。
 *
 * - **上限はヘルパーに合わせる**（20枚・1枚10MB・合計25MB。大きさはヘルパーと同じ式）
 * - 読む前に大きさを見る——上限を超えるファイルは読まない（100MB の写真を読み込んで捨てない）
 * - 合計を超える1枚は飛ばし、あとの小さい画像は載せる（前から詰める）
 * - 載せなかったものは理由つきで返す（**黙って落とさない**。呼ぶ側が知らせに出す）
 */
export async function selectNoteImages(
  candidates: readonly NoteImageCandidate[],
  access: NoteImageFileAccess
): Promise<NoteImageSelection> {
  const limits = POSTING_ENVELOPE_IMAGE_LIMITS;
  const refs: Array<string | undefined> = [];
  const images: PostingEnvelopeImage[] = [];
  const skipped: NoteImageSkip[] = [];
  let total = 0;

  for (const candidate of candidates) {
    const skip = (reason: NoteImageSkipReason) => {
      refs.push(undefined);
      skipped.push({ alt: candidate.alt, src: candidate.src, reason });
    };
    const location = access.resolve(candidate.src);
    if (!location) {
      skip("outside");
      continue;
    }
    if (images.length >= limits.count) {
      skip("tooMany");
      continue;
    }
    const size = await access.size(location);
    if (size === undefined) {
      skip("missing");
      continue;
    }
    if (helperBytesFor(size) > limits.bytesEach) {
      skip("tooLarge");
      continue;
    }
    if (total + helperBytesFor(size) > limits.bytesTotal) {
      skip("totalTooLarge");
      continue;
    }
    const bytes = await access.read(location);
    if (!bytes) {
      skip("missing");
      continue;
    }
    const mime = sniffNoteImageMime(bytes);
    if (!mime) {
      skip("format");
      continue;
    }
    // 大きさの見積もりは読んだ中身で数え直す（大きさを見てから読むまでに書き換わることがある）
    const data = bytesToBase64(bytes);
    const helperBytes = noteImageBytesOf(data.length);
    if (helperBytes > limits.bytesEach) {
      skip("tooLarge");
      continue;
    }
    if (total + helperBytes > limits.bytesTotal) {
      skip("totalTooLarge");
      continue;
    }
    total += helperBytes;
    const ref = String(images.length + 1);
    refs.push(ref);
    images.push({ ref, mime, data });
  }
  return { refs, images, skipped };
}

export interface NoteHtmlResult {
  html: string;
  /** 文の途中に置かれた画像（載せず、字の目印のまま残した） */
  inlineImages: NoteImageCandidate[];
  /** ヘルパー経由でだけ起きる注意（`NOTE_ENVELOPE_NOTICES`） */
  notices: string[];
}

/** リンク（`[文字](飛び先)`）。プレビュー（`notePreview.ts`）と同じ形。字は HTML に逃がしたあとで当てる */
const LINK = /\[([^\]\n]*)\]\(([^()\s]*)\)/g;
/** 取り消し線。ヘルパーが残すタグに無い */
const STRIKE = /~~([^~\n]+)~~/g;
/** 取り消し線があるか（`g` の付いた形で test すると lastIndex が残るので別に持つ） */
const HAS_STRIKE = /~~[^~\n]+~~/;
/** ヘルパーがリンクとして残す飛び先の形（`richText.js` と同じ） */
const HTTPS_HREF = /^https:\/\/[^\s"<>]+$/i;

/** `escapeHtml` で逃がした字を戻す（飛び先の判定は元の字で行うため） */
function unescapeHtml(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

/**
 * 本文を、ヘルパーへ渡す書式つきの本文（HTML）にする。
 *
 * @param refs `noteImageCandidates` と同じ並びの札。札の無い画像は字の目印（`【画像：…】`）の段落で残す
 */
export function buildNoteHtml(
  text: string,
  options: { memoMarkers?: MemoMarkers; refs?: ReadonlyArray<string | undefined> } = {}
): NoteHtmlResult {
  const blocks = parseNoteBlocks(text, options.memoMarkers);
  const title = titleBlockIndex(blocks);
  const notices = new Set<string>();
  const inlineImages: NoteImageCandidate[] = [];
  // 字のコピーの注意（斜体・傍点など）はここでは使わない。字のコピーの知らせと同じものを二重に言わない
  const ignored = new Set<string>();

  const inline = (raw: string): string => {
    const converted = convertInline(raw, ignored);
    inlineImages.push(...converted.images);
    let plain = converted.text;
    if (HAS_STRIKE.test(plain)) {
      notices.add(NOTE_ENVELOPE_NOTICES.strike);
      plain = plain.replace(STRIKE, "$1");
    }
    let html = escapeHtml(plain);
    // 太字 → リンクの順（プレビューと同じ。太字を先に片づけないと `*` が残る）
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    /*
      `__太字__` も太字にする（字のコピーでは note が太字と読む。設計書6.84）。
      字のまま残すと、ヘルパー経由の記事にだけ `__` が出る
    */
    html = html.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
    html = html.replace(LINK, (_whole, label: string, href: string) => {
      if (HTTPS_HREF.test(unescapeHtml(href))) return `<a href="${href}">${label}</a>`;
      notices.add(NOTE_ENVELOPE_NOTICES.link);
      return label;
    });
    return html;
  };

  let imageIndex = 0;
  /** かたまりごとの HTML。前後の空の段落を落とすため、空かどうかも持つ */
  const parts: Array<{ html: string; empty: boolean }> = [];
  const push = (html: string, empty = false) => parts.push({ html, empty });
  /** 1つの段落。続く行は <br> でつなぐ（行が無ければ空の段落） */
  const paragraph = (lines: readonly string[]) => `<p>${lines.map(inline).join("<br>")}</p>`;

  notePiecesOf(blocks).forEach((piece) => {
    if (piece.kind === "paragraph") {
      push(paragraph(piece.lines), piece.lines.length === 0);
      return;
    }
    const { block, index } = piece;
    switch (block.kind) {
      case "toc":
        // 目次の目印の行は落とす（字のコピーと同じ。note の目次は［＋］→［目次］で入れる）
        return;
      case "heading": {
        // 先頭の `# 題名` は本文から外す（字のコピーと同じ決まり。題名は題の欄へ）
        if (index === title) return;
        const level = noteHeadingLevel(block.level);
        push(`<h${level}>${inline(block.text)}</h${level}>`);
        return;
      }
      case "rule":
        push("<hr>");
        return;
      case "quote": {
        // 引用の中も、本文と同じまとめ方（続く行は1つの段落、空行で段落が分かれる）
        const { lines, source } = noteQuoteParts(block.lines);
        const quote = `<blockquote>${noteParagraphsOf(lines).map(paragraph).join("") || "<p></p>"}</blockquote>`;
        // 出典は note の出典の欄へ入る形（ヘルパーが 2026-12-06 に本物の note で確かめた形）
        push(source === undefined ? quote : `<figure>${quote}<figcaption>${inline(source)}</figcaption></figure>`);
        return;
      }
      case "list": {
        if (block.items.some((item) => item.depth > 0)) notices.add(NOTE_ENVELOPE_NOTICES.nestedList);
        // 項目の中の改行は <br>。尻の中身の無い続き（Shift+Enter を押しただけの行）は落とす
        push(
          renderNoteList(block.items, {
            list: (ordered, first, inner) => {
              if (!ordered) return `<ul>${inner}</ul>`;
              const start = noteStartAttribute(first);
              if (start !== "") notices.add(NOTE_ENVELOPE_NOTICES.numberStart);
              return `<ol${start}>${inner}</ol>`;
            },
            item: (lines, children) => `<li>${lines.map(inline).join("<br>")}${children}</li>`,
          })
        );
        return;
      }
      case "code":
        // 中身は変換しない（コードの `{a|b}` はルビではない）
        push(`<pre><code>${escapeHtml(block.lines.join("\n"))}</code></pre>`);
        return;
      case "image": {
        const ref = options.refs?.[imageIndex];
        imageIndex += 1;
        // 段落の外に置く（段落の中だと、ヘルパーが段落を割って空の殻が残る）
        push(
          ref !== undefined
            ? `<img data-ref="${escapeHtml(ref)}">`
            : `<p>${escapeHtml(imageLabel(block.alt, block.src))}</p>`
        );
        return;
      }
      case "embed":
        // URL の字だけの段落（note では貼り付けでカードにならない。ヘルパーとの取り決め）
        push(`<p>${escapeHtml(block.url)}</p>`);
        return;
      case "table":
        // 表は note に貼れないので、字のコピーと同じく行を字のまま残す
        block.raw.forEach((line) => push(`<p>${inline(line)}</p>`));
        return;
    }
  });

  // 前後の空行は落とす（字のコピーの本文と同じ。本文欄の先頭に空の段落を作らない）
  let start = 0;
  let end = parts.length;
  while (start < end && parts[start].empty) start += 1;
  while (end > start && parts[end - 1].empty) end -= 1;

  return {
    html: parts
      .slice(start, end)
      .map((part) => part.html)
      .join(""),
    inlineImages,
    notices: [...notices],
  };
}

/**
 * 封筒に載せなかった画像と、ヘルパー経由でだけ起きる注意の知らせ（無ければ undefined）。
 *
 * **載せなかったことを先に言う**（届いていないことを先に。実装ルール「失敗を含む知らせ」）。
 * 画像ごとに、どれか（説明とファイル名）と、なぜかを1つずつ。
 */
export function noteEnvelopeNotice(input: {
  skipped: readonly NoteImageSkip[];
  notices: readonly string[];
}): string | undefined {
  const parts: string[] = [];
  if (input.skipped.length > 0) {
    const list = input.skipped
      .map((skip) => {
        const file = path.basename(skip.src) || skip.src;
        const name = skip.alt ? `${skip.alt}（${file}）` : file;
        return `${name}：${SKIP_REASON_TEXT[skip.reason]}`;
      })
      .join("／");
    parts.push(
      `画像${input.skipped.length}枚はヘルパーへ渡す形に含めませんでした。` +
        `本文の【画像：…】の行の位置へ、note の画面でアップロードしてください（${list}）。`
    );
  }
  parts.push(...input.notices.map((notice) => (/[。]$/.test(notice) ? notice : `${notice}。`)));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/**
 * 文の途中の画像を、載せなかった画像として並べる（`selectNoteImages` の結果に足す形）
 */
export function inlineImageSkips(inlineImages: readonly NoteImageCandidate[]): NoteImageSkip[] {
  return inlineImages.map((image) => ({ ...image, reason: "inline" as const }));
}
