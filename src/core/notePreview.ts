import { escapeHtml } from "./manuscriptRender";
import {
  NOTE_UNSUPPORTED,
  convertInline,
  imageLabel,
  noteHeadingLevel,
  noteParagraphsOf,
  noteQuoteParts,
  noteStartAttribute,
  notePiecesOf,
  noteTocEntries,
  parseNoteBlocks,
  renderNoteList,
  type NotePiece,
  type NoteTocEntry,
} from "./noteMarkdown";
import type { MemoMarkers } from "./memoMarkers";
import type { NoteCardInfo } from "./noteCardInfo";
import { NOTE_CARD_MARKS, noteCardFace } from "./noteSurface";

/**
 * 「noteに貼ったときの見た目」を組む（設計書6.69）。
 *
 * ## 読み方は `noteMarkdown.ts` のものを使う
 *
 * どの行が見出しでどこがコードか、ルビと傍点をどう落とすか——**貼るときの
 * 整え（`toNoteMarkdown`）と同じ字句解析を通す。** ここが持つのはHTMLへの
 * 出力だけである。読み方を書き写すと、**プレビューで見た形と実際に貼った
 * 形が食い違う**日が必ず来る（EPUBの「見た目どおり」6.65.6と同じ原則）。
 *
 * ## noteに無いものには、必ず印を付ける
 *
 * 斜体・表・傍点はnoteに無く、画像は貼り付けでは入らない。
 * **黙って落とすのがいちばん困る**——貼ってから崩れていることに気づくと、
 * 直す場所を探すところからやり直しになる。行の脇に控えめな印を置き、
 * 理由はホバーで出す。
 *
 * ## 用語の色もシーンメモも出さない
 *
 * この面は「貼ったあとの姿」を見るためのもので、書く面ではない。
 * シーンメモの行は投稿用のコピーと同じく落とす（`parseNoteBlocks`）
 * ——作者の付箋が公開されては困る（設計書6.40.2）。
 *
 * ここは vscode に触らないので単体テストできる。
 */

/** 文言の定義は `noteMarkdown.ts` に置く（貼るときの知らせと同じ言葉を使う） */
export { NOTE_UNSUPPORTED } from "./noteMarkdown";

/**
 * 入口「原稿（note）」で開いたときだけ渡す、見せ方の足し（作者の決定 2026-12-06。設計書6.69）。
 *
 * **渡さなければ、今までどおりの組み方**（SNS記事の［貼り付け後］）。目次の箱・カード・
 * 本物の画像の見た目（CSS）は note の入口の画面にしか無いので、ほかの入口では作らない。
 */
export interface NotePreviewSurface {
  /** 本文の画像の道 → 画面で読める場所。作品フォルダーの外・見つからないものは undefined */
  imageUri(src: string): string | undefined;
  /** 取ってある題名と絵（取れるまでと、設定を切ったときは無い。URL の形だけで描く） */
  cardInfo(url: string): NoteCardInfo | undefined;
}

/** カード・画像・目次に添える一言（note でどうするか）。言葉の定義はここだけ */
export const NOTE_SURFACE_TIPS = {
  image: "画像は貼り付けでは入りません。note ではこの位置へアップロードします",
  toc: "note へ貼るときは、この位置で note の［＋］→［目次］を押してください",
  card: "note で URL を打って Enter を押すとカードになります",
} as const;

export function renderNotePreview(
  text: string,
  markers?: MemoMarkers,
  surface?: NotePreviewSurface
): string {
  const blocks = parseNoteBlocks(text, markers);
  // 目次は見出しから組む。目印の行が無ければ使わないので、あるときだけ組む
  const toc = surface && blocks.some((block) => block.kind === "toc") ? noteTocEntries(blocks) : [];
  return notePiecesOf(blocks)
    .map((piece) =>
      piece.kind === "paragraph" ? renderParagraph(piece.lines) : renderBlock(piece.block, surface, toc)
    )
    .join("");
}

/**
 * 1つの段落（続く行は `<br>`。まとめ方は貼るときと同じ `notePiecesOf`）。空の段落は間隔として残す。
 * 注意の印は、段落の頭にまとめず、**その行の頭**に置く（どの行のことかが分かるように）
 */
function renderParagraph(lines: readonly string[]): string {
  if (lines.length === 0) return '<p class="note-empty"></p>';
  const { html, flagged } = renderLines(lines);
  return `<p class="note-p${flagged}">${html}</p>`;
}

/** 段落の中身と、印の付いた行があるときに足す class */
function renderLines(lines: readonly string[]): { html: string; flagged: string } {
  let flagged = "";
  const inner = lines.map((line) => {
    const warn = new Set<string>();
    const html = renderInline(line, warn);
    if (warn.size === 0) return html;
    flagged = " note-flagged";
    return warnMark(warn) + html;
  });
  return { html: inner.join("<br>"), flagged };
}

function renderBlock(
  block: Extract<NotePiece, { kind: "block" }>["block"],
  surface: NotePreviewSurface | undefined,
  toc: readonly NoteTocEntry[]
): string {
  const warn = new Set<string>();

  switch (block.kind) {
    case "toc":
      if (!surface) {
        // note の入口でないときは、今までどおり書いたままの字で見せる
        return wrap("p", "note-p", renderInline(block.raw.join(""), warn), warn);
      }
      return renderToc(toc);
    case "rule":
      return '<hr class="note-hr">';

    case "heading": {
      /*
        **noteの見出しは2段しかない**（大見出し＝`##`・小見出し＝`###`）。
        貼るときも同じ段へ丸めるので、ここでも丸めた姿で見せる
        ——`#` と `##` が違う大きさに見えると、貼ってから「同じになった」
        と驚くことになる。

        class は大きい順に `note-h1`／`note-h2`（見た目の定義は
        `views/manuscriptEditorHtml.ts`）。**noteの大見出しは、この面で
        いちばん大きい見出しである**ので、段の番号ではなく大きさの順で当てる。
      */
      const level = noteHeadingLevel(block.level);
      const inner = renderInline(block.text, warn);
      return wrap(`h${level}`, `note-h${level - 1}`, inner, warn);
    }

    case "table":
      warn.add(NOTE_UNSUPPORTED.table);
      return block.raw
        .map((line) => wrap("p", "note-p", renderInline(line, warn), warn))
        .join("");

    case "quote": {
      // **続く引用行は1つのかたまりにする。** noteの引用は縦線1本で
      // まとまるので、行ごとに区切ると線が何本も並ぶ。
      // 中のまとめ方は本文の段落と同じ（空行で段落が分かれる）。最後の段落は p で包まない
      // ——段落の下の余白のぶん、引用の線が字より長く伸びるため
      const parts = noteQuoteParts(block.lines);
      const paragraphs = noteParagraphsOf(parts.lines);
      const last = renderLines(paragraphs.pop() ?? []);
      const quote =
        `<blockquote class="note-quote${last.flagged}">` +
        `${paragraphs.map(renderParagraph).join("")}${last.html}</blockquote>`;
      if (parts.source === undefined) return quote;
      // 出典は note と同じく、引用の枠の右下へ小さく出す
      const source = renderLines([parts.source]);
      return (
        `<figure class="note-quote-figure">${quote}` +
        `<figcaption class="note-quote-source${source.flagged}">${source.html}</figcaption></figure>`
      );
    }

    case "list": {
      return renderNoteList(block.items, {
        list: (ordered, first, inner) =>
          ordered
            ? `<ol class="note-list"${noteStartAttribute(first)}>${inner}</ol>`
            : `<ul class="note-list">${inner}</ul>`,
        item: (lines, children) => {
          // 印は、その項目の字に付ける（前の項目や子の項目の分まで付けない）
          const flags = new Set<string>();
          const inner = lines.map((line) => renderInline(line, flags)).join("<br>");
          return wrap("li", "note-item", inner + children, flags);
        },
      });
    }

    case "code":
      // **中身は変換しない。** コードの中の記号は記法ではない
      return `<pre class="note-code"><code>${escapeHtml(
        block.lines.join("\n")
      )}</code></pre>`;

    case "image": {
      /*
        **note の入口では、作品フォルダーの中の画像をそのまま見せる**（作者の決定
        2026-12-06）。見せられない画像（外・http・見つからない）は、今までどおりの枠
      */
      const uri = surface?.imageUri(block.src);
      if (uri !== undefined) {
        const caption = block.alt ? `<figcaption>${escapeHtml(block.alt)}</figcaption>` : "";
        return (
          '<figure class="note-figure">' +
          `<img class="note-img" src="${escapeHtml(uri)}" alt="${escapeHtml(block.alt)}">` +
          caption +
          `<span class="note-tip">${escapeHtml(NOTE_SURFACE_TIPS.image)}</span>` +
          "</figure>"
        );
      }
      // **貼り付けでは入らない。** 入る場所だけを、ここに見せておく
      warn.add(NOTE_UNSUPPORTED.image);
      return wrap(
        "p",
        "note-p note-image",
        escapeHtml(imageLabel(block.alt, block.src)),
        warn
      );
    }

    case "embed":
      /*
        **これは「できない」の印ではない。** URLだけの行はnoteが
        埋め込みカードにしてくれる——そうなると分かっていないと、
        作者は自分で説明文を書き足してしまい、埋め込みが消える。
        **カードになるのは note で URL を打って Enter を押したとき**で、貼り込みでは
        ならない（2026-12-06、投稿ヘルパーが作者の Chrome で確かめた）
      */
      if (surface) return renderCard(block.url, surface.cardInfo(block.url));
      return (
        '<p class="note-p note-embed">' +
        `<span class="note-link">${escapeHtml(block.url)}</span>` +
        `<span class="note-embed-label">${escapeHtml(NOTE_SURFACE_TIPS.card)}</span>` +
        "</p>"
      );
  }
}

/**
 * 目次の箱（目印の行の位置）。見出しが1つも無くても箱と案内は出す
 * ——目印を置いたのに何も出ないと、読み落としたのか壊れたのか分からない
 */
function renderToc(entries: readonly NoteTocEntry[]): string {
  const items = entries
    .map((entry) => `<li class="note-toc-h${entry.level}">${escapeHtml(entry.text)}</li>`)
    .join("");
  const list = items
    ? `<ul class="note-toc-list">${items}</ul>`
    : '<p class="note-toc-empty">見出しがまだありません</p>';
  return (
    '<div class="note-toc">' +
    '<div class="note-toc-title">目次</div>' +
    list +
    `<span class="note-tip">${escapeHtml(NOTE_SURFACE_TIPS.toc)}</span>` +
    "</div>"
  );
}

/**
 * 埋め込みカード（URL の形で X・YouTube・note の記事・そのほかを分ける）。
 *
 * **字はすべて escapeHtml を通す。** 取ってきた題名は外のサイトの字で、
 * HTML として読ませると画面に何でも差し込めてしまう。
 */
function renderCard(url: string, info: NoteCardInfo | undefined): string {
  const face = noteCardFace(url, info);
  const thumb = info?.image
    ? `<img class="note-card-img" src="${escapeHtml(info.image)}" alt="">`
    : `<span class="note-card-mark">${escapeHtml(NOTE_CARD_MARKS[face.kind])}</span>`;
  return (
    `<div class="note-card note-card-${face.kind}">` +
    `<div class="note-card-thumb">${thumb}</div>` +
    '<div class="note-card-meta">' +
    `<div class="note-card-site">${escapeHtml(face.site)}</div>` +
    `<div class="note-card-title">${escapeHtml(face.title)}</div>` +
    `<div class="note-card-url">${escapeHtml(url)}</div>` +
    "</div></div>" +
    `<span class="note-tip">${escapeHtml(NOTE_SURFACE_TIPS.card)}</span>`
  );
}

/**
 * かたまり1つを組む。注意があれば、行の脇の印を先頭に置く。
 *
 * **印は行の中に入れる**（ガターへ絶対配置するのはCSS側の仕事）。
 * 別の要素として外へ出すと、リストの項目や引用の中では行がずれる。
 */
function wrap(
  tag: string,
  className: string,
  inner: string,
  warn: ReadonlySet<string>
): string {
  if (warn.size === 0) {
    return `<${tag} class="${className}">${inner}</${tag}>`;
  }
  return `<${tag} class="${className} note-flagged">${warnMark(warn)}${inner}</${tag}>`;
}

/** noteに無い記法の印（理由はホバーで出す） */
function warnMark(warn: ReadonlySet<string>): string {
  return `<span class="note-warn" title="${escapeHtml([...warn].join("／"))}">※</span>`;
}

/**
 * 行の中の記法を、noteで出る形へ。
 *
 * **順序に意味がある。**
 *
 * 1. ルビ・傍点・画像・斜体を落とす（`convertInline`。貼るときと同じ規則）
 * 2. HTMLとして無害にする（**この後でしかタグを足さない**）
 * 3. 太字 → リンクの順に組む。太字を先に片づけないと、
 *    `**太字**` の `*` が斜体として拾われる（`convertInline` の中も同じ順）
 */
function renderInline(raw: string, warn: Set<string>): string {
  const converted = convertInline(raw, warn);
  // 文の中の画像も、貼り付けでは入らない
  if (converted.images.length > 0) warn.add(NOTE_UNSUPPORTED.image);
  if (/https?:\/\/\S+/.test(converted.text.replace(LINK, "$1"))) {
    warn.add(NOTE_UNSUPPORTED.inlineUrl);
  }

  let html = escapeHtml(converted.text);
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  /*
    **飛び先は持たせない。** ここは貼ったあとの姿を見る面で、開く場所では
    ない（押して外のページが開くと、書いている手が止まる）。`<a>` で
    出すのは、noteでリンクとして出ることを字面で分からせるためである。
  */
  html = html.replace(
    LINK,
    (_, label: string) => `<a class="note-link">${label}</a>`
  );

  return html;
}

/** リンク（`[文字](飛び先)`）。飛び先は捨てるが、字は残す */
const LINK = /\[([^\]\n]*)\]\(([^()\s]*)\)/g;
