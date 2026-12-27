/**
 * 原稿（note）の面の「見たまま編集」の決まり（作者の決定 2026-12-12。設計書6.69「書く面の見たまま編集」）。
 *
 * 行の種類（見出し・引用・箇条書き・番号つき・画像・区切り線・目次・コードの囲み）と、
 * 文の中の記法（太字 `**…**`・取り消し線 `~~…~~`）の見分け、どの字を隠すか、
 * Enter・Backspace・Delete で本文をどう変えるか。**DOM に触らない純関数**で、ここ1か所に置く。
 *
 * - 原稿エディターの画面は、この文字列を note の面の印があるときだけ埋める
 *   （`views/noteSurfaceScript.ts` の `NOTE_COMPOSE_SOURCE` の前）
 * - モバイル版も、`EDITOR_RULES_SOURCE` と並べて埋めれば同じ決まりを借りられる
 * - 行の種類を見分ける正規表現は `NOTE_LINE_PATTERNS` の1か所。貼り付けの整え
 *   （`noteMarkdown.ts` の `parseNoteBlocks`）も同じものから作る
 *
 * ## 正は文字列のほう（`editorRules.ts` と同じ置き方）
 *
 * 本番のビルドは縮めるので、TypeScript の関数を `.toString()` して埋めると名前が変わる。
 * 文字列を正にして、TypeScript からは `noteLineRules()` が同じ文字列で関数を作る。
 * **この文字列は `EDITOR_COMPOSE_RULES_SOURCE` の `composeParts` を呼ぶ**（ルビ・傍点の
 * かたまりを、太字の印で割らないため）。並べて埋めること。
 *
 * ## 文字列の決まり
 *
 * 埋め込む先がテンプレートリテラルなので、バッククォートも、ドル記号と波かっこの並びも
 * 置かない（コードの囲みの記号は JSON の符号 ``` で書く）。円記号は `String.raw` で書く。
 *
 * ## 隠すのは確かなときだけ
 *
 * 隠した字は作者に見えない。誤って隠すと、見えない字が原稿に残る。だから
 * - 太字・取り消し線は、同じ行で閉じた対で、中身があり、中身の両端が空白でなく、
 *   外側に同じ記号が続かない（`***` は隠さない）ときだけ
 * - ルビ・傍点のかたまりを途中で割る対は隠さない
 * - 交差する対（`**a~~b**c~~`）は、あとのほうを隠さない
 * - 画像の行は、画面の場所が届いたもの（作品フォルダーの中に在るもの）だけ
 * 迷う形は字のまま見せる（見た目が崩れるだけで、原稿は変わらない）。
 */
import { EDITOR_COMPOSE_RULES_SOURCE } from "./editorRules";
import { IMAGE_LINE_PATTERN } from "./imageLine";
import { NOTATION_RULES } from "./manuscriptRender";

/**
 * 行の種類を見分ける正規表現（`noteMarkdown.ts` が持っていたものを、そのまま移した）。
 * 目次の行は大文字小文字を区別しない（使う側が "i" を付ける）
 */
export const NOTE_LINE_PATTERNS = {
  /**
   * 空行（空白だけの行も。全角の空白も）。段落の切れ目。渡す側（`noteMarkdown.ts`）と
   * 書く面の広い空き（`noteMarkGaps`）が同じ見分けになるよう、ここの1か所から作る
   */
  blank: String.raw`^\s*$`,
  /** 表の行（`| 名前 | 役 |`） */
  tableRow: String.raw`^\s*\|.*\|\s*$`,
  /** 区切り線。3つ以上並んだときだけ（`--` は本文のダッシュのことがある） */
  rule: String.raw`^\s*(?:-{3,}|\*{3,}|_{3,})\s*$`,
  heading: String.raw`^(#{1,6})\s+(.*)$`,
  quote: String.raw`^\s*>\s?(.*)$`,
  bullet: String.raw`^\s*[-*+]\s+(.*)$`,
  numbered: String.raw`^\s*\d+[.)]\s+(.*)$`,
  /**
   * 項目の続き（箇条書き・番号つきの項目の中の改行。作者の決定 2026-12-20）。**項目か続きの行の
   * すぐ後ろでだけ**続きと読む（`noteLineInfos`・`noteMarkdown.ts` の `listAt`）。字下げした
   * 箇条書き・番号つき（`  - 子`）が先。空白だけの行も、2つ以上なら中身の無い続き
   */
  itemCont: String.raw`^( {2,})(.*)$`,
  /** コードの囲み。言語名は付いていなくてよい */
  fence: "^\\s*(" + "`" + "{3,}|~{3,})\\s*([^\\s" + "`" + "~]*)\\s*$",
  /** 画像だけの行（決まりは `imageLine.ts`。AI へ渡す本文から外す所と同じ） */
  imageLine: IMAGE_LINE_PATTERN,
  /** 目次の目印の行（`[目次]` か `[TOC]` だけの行） */
  tocLine: String.raw`^\s*\[(?:目次|toc)\]\s*$`,
  /** URL だけの行（埋め込みになる形） */
  urlLine: String.raw`^\s*(https?:\/\/\S+)\s*$`,
} as const;

const BLANK = new RegExp(NOTE_LINE_PATTERNS.blank);

/** 段落の切れ目になる行か（渡す側の口。書く面は同じ正規表現の `noteIsBlankLine`） */
export function isNoteBlankLine(line: string): boolean {
  return BLANK.test(line);
}

/* ── 箇条書きの段（D0123。設計書6.69「箇条書きの階層」） ── */

/** いちばん深い段（いちばん外が 0）。note は5段まで */
export const NOTE_LIST_DEPTH_MAX = 4;

/** 1段の字下げ（半角の空白の数）。取り込み（`noteHtmlToMarkdown.ts`）も同じ数で書く */
export const NOTE_LIST_STEP = 2;

/** 行の頭の字下げの幅。タブは4つごとの止まり、全角の空白は2つぶん */
export function noteIndentWidth(line: string): number {
  let width = 0;
  for (const char of /^\s*/.exec(line)?.[0] ?? "") {
    width += char === "\t" ? 4 - (width % 4) : char === "\u3000" ? 2 : 1;
  }
  return width;
}

/**
 * 次の項目の段を、前の項目との関係で決める。親より空白2つぶん以上深ければ1段下、前より浅ければ、
 * その深さの項目まで戻る。渡す側（`noteMarkdown.ts` の `listAt`）が使う。書く面は下の文字列の側の同じ関数を使い、
 * 2つの読みが同じことは `noteLines.test.ts` が見る（渡す側で文字列から関数を作らないため、写しを持つ）
 *
 * @param widths いまいる段までの字下げの幅（外から順。一覧が切れたら空にする。**書き換える**）
 */
export function noteListStep(widths: number[], width: number): number {
  while (widths.length > 0 && width < widths[widths.length - 1]) widths.pop();
  const deeper = widths.length === 0 || width >= widths[widths.length - 1] + NOTE_LIST_STEP;
  if (deeper && widths.length <= NOTE_LIST_DEPTH_MAX) widths.push(width);
  else widths[widths.length - 1] = width;
  return widths.length - 1;
}

const BODY = String.raw`
  /* ── 原稿（note）の見たまま編集の決まり（定義は core/noteLines.ts。設計書6.69「書く面の見たまま編集」） ── */

  const NOTE_RE = {
    blank: new RegExp(NOTE_LINE_PATTERNS.blank),
    tableRow: new RegExp(NOTE_LINE_PATTERNS.tableRow),
    rule: new RegExp(NOTE_LINE_PATTERNS.rule),
    heading: new RegExp(NOTE_LINE_PATTERNS.heading),
    quote: new RegExp(NOTE_LINE_PATTERNS.quote),
    bullet: new RegExp(NOTE_LINE_PATTERNS.bullet),
    numbered: new RegExp(NOTE_LINE_PATTERNS.numbered),
    itemCont: new RegExp(NOTE_LINE_PATTERNS.itemCont),
    fence: new RegExp(NOTE_LINE_PATTERNS.fence),
    imageLine: new RegExp(NOTE_LINE_PATTERNS.imageLine),
    tocLine: new RegExp(NOTE_LINE_PATTERNS.tocLine, "i"),
    urlLine: new RegExp(NOTE_LINE_PATTERNS.urlLine),
  };

  /** 頭の記号を隠して、記号の無い行のように見せる種類（Backspace で記号ごと外れる） */
  const NOTE_HEAD_KINDS = { h2: true, h3: true, quote: true, bullet: true, num: true };
  /** 項目の行と、その続き（cont）。すぐ後ろの字下げした行が「項目の続き」になる種類 */
  const NOTE_ITEM_KINDS = { bullet: true, num: true, cont: true };
  /** 飾りの無い種類（ふつうの行・メモの行）。行の class に見たままの印を足さない */
  function noteIsPlainKind(kind) {
    return kind === "text" || kind === "memo";
  }

  /** 文の中の太字・取り消し線を見る種類（コード・画像・区切り線・目次・メモの行は見ない） */
  const NOTE_INLINE_KINDS = { text: true, h2: true, h3: true, quote: true, bullet: true, num: true, cont: true };

  /**
   * 行ごとの種類。**全行から一度に決める**（コードの囲みは前の行で決まるため）。
   *
   * 見分ける順は貼り付けの読み方（noteMarkdown.ts の parseNoteBlocks）と同じ：
   * 囲み → メモ → 空行 → 区切り線 → 見出し → 表 → 画像 → 目次 → URL → 引用 → 番号つき・箇条書き。
   * 見出しの段は note の2段へ丸めて見せる（# と ## は大見出し、### から下は小見出し。
   * ファイルの字はそのまま）。
   *
   * **項目の続き（cont）は、すぐ前の行が項目か続きのときだけ**：頭が半角の空白2つ以上の行。囲み・
   * メモ・字下げした箇条書きと番号つきを先に見る（ほかの記法より続きが先。項目の中の字なので、
   * 区切り線や引用として段落を切らない）。空白の無い空行では項目が終わる
   *
   * @param lines 本文の行（LF で割ったもの）
   * @param memo 行ごとのメモの印（真ならメモの行。見たままの飾りを付けない）。省略可
   * @param images 在り処を受けて、画面の場所が届いているかを返す関数。**届いていない画像の
   *   行は字を隠さない**（ふつうの行として見せる）。隠すと空白だけの行になり、隣の行からの
   *   Backspace・Delete 1回で見えないまま消える。省けば、どの画像も届いていない扱い
   * @returns 行ごとに { kind, head, num, src }。head は隠す頭の記号の字数。URL だけの行は url も持つ（カードになる行）
   */
  function noteLineInfos(lines, memo, images) {
    const out = [];
    let fence = null;
    // いまいる段までの字下げ（noteListStep）。項目でも続きでもない行で切れる
    let widths = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (fence !== null) {
        const close = NOTE_RE.fence.exec(line);
        if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
          fence = null;
          out.push(noteInfo("fence", 0));
        } else {
          out.push(noteInfo("code", 0));
        }
        widths = [];
        continue;
      }
      const open = NOTE_RE.fence.exec(line);
      if (open) {
        fence = open[1];
        out.push(noteInfo("fence", 0));
        widths = [];
        continue;
      }
      // メモの行は飾らない（太字の記号も字のまま。メモは作者の付箋で、note へは出ない）
      if (memo && memo[i]) {
        out.push(noteInfo("memo", 0));
        widths = [];
        continue;
      }
      const info = noteLineInfoOf(line, images);
      const cont = i > 0 && NOTE_ITEM_KINDS[out[i - 1].kind] === true && NOTE_ITEM_KINDS[info.kind] !== true
        ? NOTE_RE.itemCont.exec(line)
        : null;
      const row = cont ? noteInfo("cont", cont[1].length) : info;
      if (NOTE_ITEM_KINDS[row.kind] !== true) widths = [];
      else {
        // 続きの行の段は、持ち主の項目と同じ
        const depth = cont ? widths.length - 1 : noteListStep(widths, noteIndentWidth(line));
        if (depth > 0) row.depth = depth;
      }
      out.push(row);
    }
    return out;
  }

  /** 行の頭の字下げの幅（TypeScript の noteIndentWidth と同じ） */
  function noteIndentWidth(line) {
    let width = 0;
    for (const char of /^\s*/.exec(line)[0]) width += char === "\t" ? 4 - (width % 4) : char === "\u3000" ? 2 : 1;
    return width;
  }

  /** 次の項目の段（TypeScript の noteListStep と同じ。widths を書き換える） */
  function noteListStep(widths, width) {
    while (widths.length > 0 && width < widths[widths.length - 1]) widths.pop();
    const deeper = widths.length === 0 || width >= widths[widths.length - 1] + NOTE_LIST_STEP;
    if (deeper && widths.length <= NOTE_LIST_DEPTH_MAX) widths.push(width);
    else widths[widths.length - 1] = width;
    return widths.length - 1;
  }

  /**
   * 題の行（原稿（note）の書く面で大きな題の欄として見せる行。設計書6.69「書く面の題と扉絵の場所」）。
   *
   * 貼るときの題（noteMarkdown.ts の toNoteMarkdown の title・titleBlockIndex）と同じ決まり：
   * from の行から下で、空行・目次の目印・メモの行を飛ばした最初の行が「# 」の見出し（段1）なら題。
   * ほかの行（「## 」・字の行・コードの囲みなど）が先に来たら題は無い。
   *
   * @param lines 本文の行
   * @param infos noteLineInfos の答え
   * @param from 探し始める行（頭書きの後ろ。core/noteTitle.ts の noteTitleSlotOf）。負なら題を見分けない（合本）
   * @returns 題の行の番号。無ければ -1
   */
  function noteTitleRowOf(lines, infos, from) {
    if (typeof from !== "number" || from < 0) return -1;
    for (let i = from; i < lines.length; i++) {
      const info = infos[i];
      if (!info) return -1;
      if (info.kind === "memo" || info.kind === "toc" || !lines[i].trim()) continue;
      return info.kind === "h2" && /^#\s/.test(lines[i]) ? i : -1;
    }
    return -1;
  }

  /** 段落の切れ目になる行か（TypeScript の isNoteBlankLine と同じ正規表現） */
  function noteIsBlankLine(line) {
    return NOTE_RE.blank.test(line);
  }

  /** 段落の字の行か。表の行と、字のまま見せている画像の行も種類は text だが、渡す側では段落を切る */
  function noteIsParagraphLine(line, info) {
    return info.kind === "text" && !info.url && !noteIsBlankLine(line) &&
      !NOTE_RE.tableRow.test(line) && !NOTE_RE.imageLine.test(line);
  }

  /**
   * 段落の間として広く見せる空行に gap の印を付ける（作者の決定 2026-12-26「段落の間だけ、広く空ける」。設計書6.69）。
   *
   * - 印は、段落の字のすぐ後ろで始まる空行の並びの**1行目だけ**。2行目からは、渡した先でも空の段落
   *   1つずつなので、今までの1行ぶんのまま
   * - 次も段落の字のときに付ける。本文の終わりだけは、空行が2つ以上なら付ける。改行を2回押した時点で
   *   広く見せて、打ち始めたときに行が動かないようにするため。1回だけの時点では付けない（次に打つ字は続きの行）
   * - 見出し・引用・箇条書き・画像・区切り線などの前後には、空行がいくつ続いても付けない
   *   （そちらの余白と重なって空きすぎる）
   * - メモの行は note へ出ないので、無いものとして前後を見る。コードの囲みの中は空行と読まない
   */
  function noteMarkGaps(lines, infos) {
    let after = false;
    let first = -1;
    let count = 0;
    for (let i = 0; i <= lines.length; i++) {
      const info = infos[i];
      if (info && info.kind === "memo") continue;
      if (info && info.kind === "text" && noteIsBlankLine(lines[i])) {
        if (count === 0) first = i;
        count += 1;
        continue;
      }
      const next = info ? noteIsParagraphLine(lines[i], info) : count > 1;
      if (after && count > 0 && next) infos[first].gap = true;
      after = next;
      count = 0;
    }
  }

  function noteInfo(kind, head) {
    return { kind: kind, head: head, num: "", src: "" };
  }

  /** 囲みの外の1行の種類 */
  function noteLineInfoOf(line, images) {
    if (noteIsBlankLine(line)) return noteInfo("text", 0);
    if (NOTE_RE.rule.test(line)) return noteInfo("rule", 0);
    const heading = NOTE_RE.heading.exec(line);
    if (heading) {
      return noteInfo(heading[1].length <= 2 ? "h2" : "h3", line.length - heading[2].length);
    }
    if (NOTE_RE.tableRow.test(line)) return noteInfo("text", 0);
    const image = NOTE_RE.imageLine.exec(line);
    if (image) {
      // 画面の場所が届いていない画像（http・作品フォルダーの外・まだ無いファイル）は、字のまま見せる
      if (typeof images !== "function" || images(image[2]) !== true) return noteInfo("text", 0);
      // 画像の行は、行の字をまるごと隠して画像そのものを見せる
      const info = noteInfo("image", line.length);
      info.src = image[2];
      return info;
    }
    if (NOTE_RE.tocLine.test(line)) return noteInfo("toc", 0);
    const url = NOTE_RE.urlLine.exec(line);
    if (url) {
      // 種類はふつうの行のまま（字は隠さず、Enter や1字消しもブラウザに任せる）。カードを添える印だけ持たせる
      const info = noteInfo("text", 0);
      info.url = url[1];
      return info;
    }
    const quote = NOTE_RE.quote.exec(line);
    if (quote) return noteInfo("quote", line.length - quote[1].length);
    const numbered = NOTE_RE.numbered.exec(line);
    if (numbered) {
      const head = line.length - numbered[1].length;
      const info = noteInfo("num", head);
      // 見せる番号は書いてある字のまま（1. や 3) のまま。数え直さない）
      info.num = line.slice(0, head).trim();
      return info;
    }
    const bullet = NOTE_RE.bullet.exec(line);
    if (bullet) return noteInfo("bullet", line.length - bullet[1].length);
    return noteInfo("text", 0);
  }

  /**
   * 文の中の太字・取り消し線の範囲（body の中の位置）。
   * @param avoid ルビ・傍点のかたまりの範囲。これを途中で割る対は隠さない
   * @returns [{ start, end, open, close, kind }]（kind は "nb" 太字・"ns" 取り消し線）
   */
  function noteInlineRanges(body, avoid) {
    const found = [];
    noteScanPairs(body, /\*\*([^*\n]+)\*\*/g, "*", "nb", avoid, found);
    noteScanPairs(body, /~~([^~\n]+)~~/g, "~", "ns", avoid, found);
    found.sort(function (a, b) { return a.start - b.start || b.end - a.end; });
    // 交差する対（入れ子でも離れてもいないもの）は、あとのほうを隠さない
    const kept = [];
    for (const range of found) {
      let crosses = false;
      for (const other of kept) {
        const nested = range.start >= other.start + other.open && range.end <= other.end - other.close;
        const apart = range.start >= other.end || range.end <= other.start;
        if (!nested && !apart) crosses = true;
      }
      if (!crosses) kept.push(range);
    }
    return kept;
  }

  function noteScanPairs(body, pattern, mark, kind, avoid, found) {
    pattern.lastIndex = 0;
    for (;;) {
      const match = pattern.exec(body);
      if (match === null) break;
      const start = match.index;
      const end = start + match[0].length;
      const inner = match[1];
      // 中身の両端が空白・外側に同じ記号が続く（*** など）なら、確かでないので隠さない
      if (/^\s|\s$/.test(inner)) continue;
      if (start > 0 && body[start - 1] === mark) continue;
      if (end < body.length && body[end] === mark) continue;
      let cut = false;
      for (const chunk of avoid) {
        const overlaps = chunk.start < end && chunk.end > start;
        const inside = chunk.start >= start + 2 && chunk.end <= end - 2;
        if (overlaps && !inside) cut = true;
      }
      if (cut) continue;
      found.push({ start: start, end: end, open: 2, close: 2, kind: kind });
    }
  }

  /** ルビ・傍点のかたまりの範囲（composeParts で割った位置。行の中の位置） */
  function noteChunkRanges(body, mode) {
    const ranges = [];
    let at = 0;
    for (const part of composeParts(body, mode)) {
      if (part.kind !== "text") ranges.push({ start: at, end: at + part.src.length });
      at += part.src.length;
    }
    return ranges;
  }

  /**
   * 1行の見せ方：頭の記号の字数（head）と、文の中の対（行の中の位置）。
   * @param mode 記法（"curly" か "site"）
   */
  function noteLineLayout(line, info, mode) {
    const head = info ? info.head : 0;
    const kind = info ? info.kind : "text";
    // URL だけの行は、中に ~~ などがあっても隠さない（URL の字が欠けて見える）
    if (NOTE_INLINE_KINDS[kind] !== true || (info && info.url)) return { head: head, ranges: [] };
    const body = line.slice(head);
    const ranges = noteInlineRanges(body, noteChunkRanges(body, mode)).map(function (range) {
      return { start: range.start + head, end: range.end + head, open: range.open, close: range.close, kind: range.kind };
    });
    return { head: head, ranges: ranges };
  }

  /** 隠す字の範囲（行の中の位置。前から順に） */
  function noteHiddenSpans(layout) {
    const spans = [];
    if (layout.head > 0) spans.push({ start: 0, end: layout.head, head: true });
    for (const range of layout.ranges) {
      spans.push({ start: range.start, end: range.start + range.open, head: false });
      spans.push({ start: range.end - range.close, end: range.end, head: false });
    }
    spans.sort(function (a, b) { return a.start - b.start; });
    return spans;
  }

  /**
   * 行の見せ方の印。画面は組んだときの印を行に控え、打ったあとに本文から作り直した印と
   * 比べて、違えば行を組み直す。飾りの無い行は空文字
   */
  function noteLineSig(line, info, mode) {
    const layout = noteLineLayout(line, info, mode);
    const kind = info ? info.kind : "text";
    if (noteIsPlainKind(kind) && layout.ranges.length === 0) return "";
    return JSON.stringify([
      kind,
      layout.head,
      info ? info.num : "",
      info ? info.src : "",
      layout.ranges.map(function (range) { return [range.start, range.end, range.kind]; }),
    ]);
  }

  /** 隠す字（前から順に）。画面は、隠した入れ物の中身がこれと同じかで、字が紛れ込んでいないかを見る */
  function noteHiddenTexts(line, info, mode) {
    return noteHiddenSpans(noteLineLayout(line, info, mode)).map(function (span) {
      return line.slice(span.start, span.end);
    });
  }

  /* ── Enter・Backspace・Delete（本文と選択から、新しい本文と選択を作る） ── */

  /**
   * 打鍵の振り分け。"Enter"・"Backspace"・"Delete"・"Break" は noteKeyEdit へ回し、null は
   * ブラウザに任せる。
   *
   * Shift+Enter・Ctrl+Enter・Cmd+Enter は "Break"＝段落の中の改行（作者の決定 2026-12-20。
   * 設計書6.69「改行の形」）。**どの行でもブラウザに任せない**——任せると行の中に br が入り、
   * 見えている行の数と本文の行の数が合わなくなる。Ctrl+Enter は VS Code の割り当てへも渡さない
   *
   * @param mods { shift, ctrl, alt, meta }
   */
  function noteKeyRoute(key, mods) {
    if (key !== "Enter" && key !== "Backspace" && key !== "Delete") return null;
    if (mods.alt) return null;
    if (key === "Enter" && !!mods.shift !== !!(mods.ctrl || mods.meta)) return "Break";
    if (mods.shift || mods.ctrl || mods.meta) return null;
    return key;
  }

  /**
   * キーを押したときの本文の変え方。**変えないとき（ブラウザに任せてよいとき）は null。**
   *
   * 隠した字のそばでブラウザに任せると、見えない字ごと消える・行を割ると記号が
   * 前の行に残る、が起きる（見えている字と原稿の字が食い違う）。だから、隠した字が
   * 関わるときだけ、ここで本文を作り、打った字と同じ道で送る。
   *
   * 選んだ範囲があるとき：Backspace・Delete は範囲を消し（noteRangeEdit）、Enter は消した所で
   * ふつうの Enter と同じに割る。Enter は、端の行に隠した字があるときはいつも自前で作る
   * （ブラウザが行を割ると、太字の記号が前後の行に分かれて残る）。
   *
   * 段落の中の改行（"Break"）だけは、いつも本文を返す（noteBreakEdit）。
   *
   * @param key "Enter"・"Backspace"・"Delete"・"Break"
   * @param start 選択の頭（本文の中の位置。LF 区切り）
   * @param memo 行ごとのメモの印（noteLineInfos と同じ）か、行の並びからそれを返す関数。範囲を消すと
   *   行がずれるので、囲みのメモ（前後の行で決まる）まで正しく見るには関数を渡す
   * @param images 画像の場所が届いているか（noteLineInfos と同じ。組んだ画面と同じものを渡す）
   * @returns { text, start, end } か null。text が元と同じなら「何もしない（打鍵を止めるだけ）」。
   *   "Break" で入れられなかったときは refused が真（本文も選択も元のまま）
   */
  function noteKeyEdit(key, text, start, end, memo, mode, images) {
    if (start < 0 || end < start || end > text.length) return null;
    if (key === "Break") return noteBreakEdit(text, start, end, memo, mode, images);
    if (start !== end) {
      if (key !== "Enter") return noteRangeEdit(text, start, end, null, memo, mode, images);
      const doc = noteDocOf(text, memo, mode, images);
      const marked = [noteRowOf(doc, start), noteRowOf(doc, end)].some(function (index) {
        return noteHiddenSpans(noteLineLayout(doc.lines[index], doc.infos[index], mode)).length > 0;
      });
      if (!marked) return null;
      const cut = noteCut(doc, start, end, null, start);
      const left = noteMemoAfterCut(memo, text, start, end);
      const split = noteKeyEdit("Enter", cut.text, cut.start, cut.end, left, mode, images);
      return split !== null ? split : noteEdit(cut.text, cut.start, cut.end, "\n", cut.start + 1);
    }
    const at = noteKeyAt(text, start, memo, mode, images);
    if (key === "Enter") return noteEnterEdit(at);
    if (key === "Backspace") return noteBackspaceEdit(at);
    if (key === "Delete") return noteDeleteEdit(at);
    return null;
  }

  /**
   * 段落の中の改行（Shift+Enter・Ctrl+Enter・Cmd+Enter。作者の決定 2026-12-20。設計書6.69「改行の形」）。
   *
   * 原稿では、ただの改行が段落の中の改行なので、ふつうの行・見出しなどでは Enter と同じ（行を1つ足す）。
   * 違うのは、次の行にも印が要る所だけ：
   * - 箇条書き・番号つき・その続き → 次の行を、項目の字下げより半角の空白2つ下げる（同じ項目の続き）
   * - 引用 → 次の行にも引用の印
   *
   * 割った後ろの字が「- 」などで始まっていて、次の行が続きと読めない形になるときは入れない
   * （打った人に見えないまま、字が別の項目の印になる）
   */
  function noteBreakEdit(text, start, end, memo, mode, images) {
    if (start !== end) {
      const cut = noteCut(noteDocOf(text, memo, mode, images), start, end, null, start);
      const edit = noteBreakEdit(cut.text, cut.start, cut.end, noteMemoAfterCut(memo, text, start, end), mode, images);
      return edit.refused ? { text: text, start: start, end: end, refused: true } : edit;
    }
    const at = noteKeyAt(text, start, memo, mode, images);
    const kind = at.info.kind;
    if (NOTE_ITEM_KINDS[kind] !== true && kind !== "quote") {
      const edit = noteEnterEdit(at);
      return edit !== null ? edit : noteEdit(text, start, start, "\n", start + 1);
    }
    const edit = noteSplitLine(at, noteOuterEdge(at.layout, Math.max(at.caret, at.layout.head)), kind === "quote" ? "> " : noteContHead(at));
    const lines = edit.text.split("\n");
    let after = noteMemoOf(memo, lines);
    // 並びで渡されたメモの印は、足した行の分をずらす（足した行そのものはメモでない）
    if (memo && typeof memo !== "function") after = memo.slice(0, at.index + 1).concat([""], memo.slice(at.index + 1));
    const next = noteLineInfos(lines, after, images)[at.index + 1].kind;
    return next === (kind === "quote" ? "quote" : "cont") ? edit : { text: text, start: start, end: end, refused: true };
  }

  /**
   * 行の k の所で割り、次の行の頭に nextHead を置く。太字・取り消し線の途中なら、前で閉じて後ろで
   * 開き直す（太字のまま次の行へ続く）
   */
  function noteSplitLine(at, k, nextHead) {
    const inside = at.layout.ranges.filter(function (range) { return range.start < k && k < range.end; });
    inside.sort(function (a, b) { return a.start - b.start || b.end - a.end; });
    const openers = inside.map(function (range) { return at.line.slice(range.start, range.start + range.open); }).join("");
    const closers = inside.slice().reverse().map(function (range) { return at.line.slice(range.end - range.close, range.end); }).join("");
    const insert = closers + "\n" + nextHead + openers;
    const offset = at.lineStart + k;
    return noteEdit(at.text, offset, offset, insert, offset + insert.length);
  }

  /**
   * 位置を、隠した文の中の記号の外の境目へ寄せる。中身の頭（開きの記号の直後）なら記号の手前へ、
   * 中身の尻（閉じの記号の直前）なら記号の後ろへ。そこで割れば、対を割らずに済む
   */
  function noteOuterEdge(layout, offset) {
    let k = offset;
    for (let moved = true; moved; ) {
      moved = false;
      for (const range of layout.ranges) {
        if (k === range.start + range.open && k > range.start) { k = range.start; moved = true; }
        if (k === range.end - range.close && k < range.end) { k = range.end; moved = true; }
      }
    }
    return k;
  }

  /** 行ごとのメモの印（関数で渡されたら、いまの行の並びから作る） */
  function noteMemoOf(memo, lines) {
    return typeof memo === "function" ? memo(lines) : memo;
  }

  /** 範囲を消したあとのメモの印（並びで渡されたときは、つながった行の分を詰める） */
  function noteMemoAfterCut(memo, text, start, end) {
    if (!memo || typeof memo === "function") return memo;
    const first = text.slice(0, start).split("\n").length - 1;
    const last = text.slice(0, end).split("\n").length - 1;
    return memo.slice(0, first + 1).concat(memo.slice(last + 1));
  }

  /** 本文を行に割り、行ごとの種類と頭の位置を添える */
  function noteDocOf(text, memo, mode, images) {
    const lines = text.split("\n");
    const starts = [];
    let at = 0;
    for (const line of lines) {
      starts.push(at);
      at += line.length + 1;
    }
    const infos = noteLineInfos(lines, noteMemoOf(memo, lines), images);
    return { text: text, lines: lines, infos: infos, starts: starts, memo: memo, mode: mode, images: images };
  }

  /** 本文の位置がある行の番号 */
  function noteRowOf(doc, offset) {
    let index = 0;
    while (index + 1 < doc.lines.length && doc.starts[index + 1] <= offset) index++;
    return index;
  }

  /** 押した位置のまわり（行・種類・隠す字） */
  function noteKeyAt(text, start, memo, mode, images) {
    const doc = noteDocOf(text, memo, mode, images);
    const index = noteRowOf(doc, start);
    return {
      doc: doc,
      text: text,
      lines: doc.lines,
      infos: doc.infos,
      index: index,
      lineStart: doc.starts[index],
      line: doc.lines[index],
      info: doc.infos[index],
      layout: noteLineLayout(doc.lines[index], doc.infos[index], mode),
      caret: start - doc.starts[index],
      mode: mode,
    };
  }

  function noteEdit(text, from, to, insert, caret) {
    return { text: text.slice(0, from) + insert + text.slice(to), start: caret, end: caret };
  }

  /** 頭の記号を外す（Backspace・中身の無い行の Enter） */
  function noteDropHead(at) {
    const edit = noteEdit(at.text, at.lineStart, at.lineStart + at.layout.head, "", at.lineStart);
    return noteFreeConts(at.doc, edit, at.index + 1, at.index + 1);
  }

  /**
   * 書き換えで前の項目を失った「続き」の行の、頭の空白を外す。続きは項目のすぐ後ろでだけ続きと
   * 読むので、残すと隠していた空白が字として出てくる
   * @param from 書き換える前の本文で、調べ始める行
   * @param row 書き換えたあとの本文で、それに当たる行
   */
  function noteFreeConts(doc, edit, from, row) {
    if (from >= doc.lines.length || doc.infos[from].kind !== "cont") return edit;
    const lines = edit.text.split("\n");
    let memo = doc.memo;
    if (memo && typeof memo !== "function") memo = memo.slice(0, row).concat(memo.slice(from));
    if (noteLineInfos(lines, noteMemoOf(memo, lines), doc.images)[row].kind === "cont") return edit;
    let at = lines.slice(0, row).join("\n").length + (row > 0 ? 1 : 0);
    let caret = edit.start;
    for (let i = from; i < doc.lines.length && doc.infos[i].kind === "cont"; i++) {
      const head = doc.infos[i].head;
      lines[row + i - from] = doc.lines[i].slice(head);
      if (caret > at) caret = Math.max(at, caret - head);
      at += doc.lines[i].length - head + 1;
    }
    return { text: lines.join("\n"), start: caret, end: caret };
  }

  /** 見えている字が無いか（隠した字のほかに、空白でない字が無い） */
  function noteVisiblyEmpty(at) {
    const hidden = noteHiddenSpans(at.layout);
    let shown = "";
    let from = 0;
    for (const span of hidden) {
      shown += at.line.slice(from, span.start);
      from = span.end;
    }
    shown += at.line.slice(from);
    return shown.trim() === "";
  }

  /** 位置が隠した字の中（端を含まない）なら、その字の範囲 */
  function noteHiddenAround(at, offset) {
    for (const span of noteHiddenSpans(at.layout)) {
      if (!span.head && span.start < offset && offset < span.end) return span;
    }
    return null;
  }

  function noteEnterEdit(at) {
    const layout = at.layout;
    // 隠した字の無い行は、今までどおりブラウザに任せる
    if (layout.head === 0 && layout.ranges.length === 0) return null;
    const kind = at.info.kind;
    const lineEnd = at.lineStart + at.line.length;
    // 画像の行（絵が選ばれている）：上に空の行を足し、そこへ移る（画像の字を割らない）。最後の行なら、続きを書けるように下へ
    if (kind === "image") {
      const last = at.index + 1 >= at.lines.length;
      const to = last ? lineEnd : at.lineStart;
      return noteEdit(at.text, to, to, "\n", last ? lineEnd + 1 : at.lineStart);
    }
    // 中身の無い見出し・引用・箇条書き・番号つき：記号を外す（note と同じ。箇条書きから抜ける）
    if ((NOTE_HEAD_KINDS[kind] === true || kind === "cont") && noteVisiblyEmpty(at)) return noteDropHead(at);
    const k = noteOuterEdge(layout, Math.max(at.caret, layout.head));
    const nextHead = noteNextItemHead(at);
    if (k <= layout.head) {
      // 続きの見えている頭で押した：この行から次の項目にする（空の行を足すと、項目がそこで切れる）
      if (kind === "cont") {
        return noteEdit(at.text, at.lineStart, at.lineStart + layout.head, nextHead, at.lineStart + nextHead.length);
      }
      // 見えている頭で押した：上に空の行を足す（見出しや箇条書きの印は、この行に残る）
      return noteEdit(at.text, at.lineStart, at.lineStart, "\n", at.lineStart + 1 + layout.head);
    }
    return noteSplitLine(at, k, nextHead);
  }

  /** カーソルのある項目の、続きの行の頭（持ち主の項目の字下げ＋空白2つ） */
  function noteContHead(at) {
    let index = at.index;
    while (index > 0 && at.infos[index].kind === "cont") index--;
    return " ".repeat(noteIndentWidth(at.lines[index]) + NOTE_LIST_STEP);
  }

  /** 次の項目の印（箇条書きは同じ印、番号つきは次の番号）。続きの行では持ち主の項目まで遡る。項目でなければ空 */
  function noteNextItemHead(at) {
    let index = at.index;
    while (index > 0 && at.infos[index].kind === "cont") index--;
    const info = at.infos[index];
    const mark = at.lines[index].slice(0, info.head);
    if (info.kind === "bullet") return mark;
    return info.kind === "num" ? noteNextNumber(mark) : "";
  }

  /** 番号つきの次の印（1. → 2. 。区切りの字と前後の空白は書いてあるまま） */
  function noteNextNumber(mark) {
    return mark.replace(/\d+/, function (digits) { return String(Number(digits) + 1); });
  }

  function noteBackspaceEdit(at) {
    const layout = at.layout;
    const kind = at.info.kind;
    // 画像の行：選ばれて見えている絵を消す
    if (kind === "image") return noteDropHead(at);
    let p = at.caret;
    const around = noteHiddenAround(at, p);
    if (around) p = around.end;
    // 見えている頭（頭の記号の直後。開きの記号だけを挟んでもよい）で押した
    const from = p;
    p = noteSkipHidden(at, p, -1);
    if (p <= layout.head) {
      if (NOTE_HEAD_KINDS[kind] === true) return noteDropHead(at);
      // 前の行とつなぐ（前が画像の行なら画像を消す。空の行はブラウザに任せる）
      if (at.index === 0) return p === from ? null : { text: at.text, start: at.lineStart, end: at.lineStart };
      if (at.infos[at.index - 1].kind === "image") {
        return p === from && at.line === "" ? null : noteDropLine(at, at.index - 1);
      }
      if (p === from && !noteTouchesHidden(at.doc, at.lineStart - 1, at.lineStart)) return null;
      return noteCut(at.doc, at.lineStart - 1, at.lineStart, null, at.lineStart - 1);
    }
    const q = at.lineStart + noteCharBefore(at, p);
    if (p === from && !noteTouchesHidden(at.doc, q, at.lineStart + p)) return null;
    return noteCut(at.doc, q, at.lineStart + p, null, q);
  }

  function noteDeleteEdit(at) {
    const layout = at.layout;
    const kind = at.info.kind;
    if (kind === "image") return noteDropHead(at);
    let p = Math.max(at.caret, layout.head);
    const around = noteHiddenAround(at, p);
    if (around) p = around.start;
    const from = p;
    p = noteSkipHidden(at, p, 1);
    const shown = p === from && at.caret >= layout.head;
    if (p >= at.line.length) return noteJoinNext(at, shown);
    const q = at.lineStart + noteCharAfter(at, p);
    if (shown && !noteTouchesHidden(at.doc, at.lineStart + p, q)) return null;
    return noteCut(at.doc, at.lineStart + p, q, null, at.lineStart + from);
  }

  /** 行の尻で Delete：次の行とつなぐ。次の行の頭の記号は外し、次が画像の行なら画像を消す */
  function noteJoinNext(at, browserMay) {
    const lineEnd = at.lineStart + at.line.length;
    if (at.index + 1 >= at.lines.length) {
      return browserMay ? null : { text: at.text, start: lineEnd, end: lineEnd };
    }
    const caret = at.lineStart + at.caret;
    if (at.infos[at.index + 1].kind === "image") {
      if (at.line === "" && browserMay) return null;
      return noteDropLine(at, at.index + 1, caret);
    }
    if (browserMay && !noteTouchesHidden(at.doc, lineEnd, lineEnd + 1)) return null;
    return noteCut(at.doc, lineEnd, lineEnd + 1, null, caret);
  }

  /**
   * その行をまるごと消す（行の切れ目ごと）。
   * @param keep 消す行より前にあるカーソル（Delete のとき）。省けば消した所
   */
  function noteDropLine(at, which, keep) {
    let start = 0;
    for (let i = 0; i < which; i++) start += at.lines[i].length + 1;
    const end = start + at.lines[which].length;
    if (which + 1 < at.lines.length) {
      return noteEdit(at.text, start, end + 1, "", typeof keep === "number" ? keep : start);
    }
    // 最後の行なら、前の切れ目ごと消す
    const from = start > 0 ? start - 1 : start;
    return noteEdit(at.text, from, end, "", typeof keep === "number" ? Math.min(keep, from) : from);
  }

  /** 隠した文の中の記号を飛ばす（-1 は手前へ、1 は後ろへ） */
  function noteSkipHidden(at, offset, step) {
    let p = offset;
    for (let moved = true; moved; ) {
      moved = false;
      for (const span of noteHiddenSpans(at.layout)) {
        if (span.head) continue;
        if (step < 0 && span.end === p) { p = span.start; moved = true; }
        if (step > 0 && span.start === p) { p = span.end; moved = true; }
      }
    }
    return p;
  }

  /** p の手前の1字の頭（サロゲートの対・ルビ・傍点のかたまりはまとめて） */
  function noteCharBefore(at, p) {
    let q = p - 1;
    const code = at.line.charCodeAt(q);
    if (q > 0 && code >= 0xdc00 && code <= 0xdfff) {
      const lead = at.line.charCodeAt(q - 1);
      if (lead >= 0xd800 && lead <= 0xdbff) q -= 1;
    }
    for (const chunk of noteChunkRanges(at.line, at.mode)) {
      if (chunk.start <= q && q < chunk.end) q = chunk.start;
    }
    return q;
  }

  /** p から始まる1字の尻 */
  function noteCharAfter(at, p) {
    let q = p + 1;
    const code = at.line.charCodeAt(p);
    if (code >= 0xd800 && code <= 0xdbff && q < at.line.length) {
      const trail = at.line.charCodeAt(q);
      if (trail >= 0xdc00 && trail <= 0xdfff) q += 1;
    }
    for (const chunk of noteChunkRanges(at.line, at.mode)) {
      if (chunk.start <= p && p < chunk.end) q = Math.max(q, chunk.end);
    }
    return q;
  }

  /* ── 見えている字だけを消す（1字消し・選んだ範囲。作者の決定 2026-12-20。設計書6.69「書く面の見たまま編集」） ── */

  /**
   * 範囲が隠した字に掛かるか、隣るか（本文の中の位置）。
   *
   * **掛からなくても、隣るだけで自前で消す。** Chromium は、隠した入れ物（display: none）の隣の字を
   * 消すとき、見えない入れ物まで一緒に消す（「前**太字**後」の「字」を消すと「前**太後」になり、
   * 記号が字として出てくる。2026-12-20 に画面を出さない Edge で確かめた）
   */
  function noteTouchesHidden(doc, start, end) {
    const last = noteRowOf(doc, end);
    for (let i = noteRowOf(doc, start); i <= last; i++) {
      for (const span of noteHiddenSpans(noteLineLayout(doc.lines[i], doc.infos[i], doc.mode))) {
        if (doc.starts[i] + span.start <= end && doc.starts[i] + span.end >= start) return true;
      }
    }
    return false;
  }

  /**
   * 選んだ範囲を消した本文（打つ・貼る・変換の前なら insert に置き換えた本文）。
   * **範囲が隠した字に掛かるか隣るときだけ作る**。ほかは null（今までどおりブラウザに任せる）。
   * @param insert 消すだけなら null。打つ字。変換や貼り付けを続けるなら空文字
   * @param composing 変換の前に消すときは真。**行をまたぐ範囲なら、隠した字が無くても作る**——
   *   ブラウザに任せると、変換の途中の字が後ろの行に残る（「大‹›」の行の尻から次の行までを選んで
   *   「か→変」と変換すると「大変」の次の行の頭に「か」が残る。2026-12-20 に画面を出さない Edge で確かめた）
   */
  function noteRangeEdit(text, start, end, insert, memo, mode, images, composing) {
    if (start < 0 || start >= end || end > text.length) return null;
    const doc = noteDocOf(text, memo, mode, images);
    const own = (composing === true && noteRowOf(doc, start) !== noteRowOf(doc, end)) || noteTouchesHidden(doc, start, end);
    return own ? noteCut(doc, start, end, insert, start) : null;
  }

  /**
   * 1行を、消す・残すを決める1つずつに割る：隠した記号・見えている1字・ルビや傍点のかたまり・画像の行。
   * at・to は行の中の位置。mark は対の番号（頭の記号は -1）
   */
  function noteTokensOf(doc, index) {
    const line = doc.lines[index];
    const info = doc.infos[index];
    if (info.kind === "image") return [{ src: line, at: 0, to: line.length, hidden: false, image: true }];
    const layout = noteLineLayout(line, info, doc.mode);
    const whole = noteChunkRanges(line, doc.mode).filter(function (chunk) { return chunk.start >= layout.head; });
    const spans = layout.head > 0 ? [{ start: 0, end: layout.head, mark: -1 }] : [];
    layout.ranges.forEach(function (range, n) {
      const mark = index + ":" + n;
      spans.push({ start: range.start, end: range.start + range.open, mark: mark, open: true, kind: range.kind });
      spans.push({ start: range.end - range.close, end: range.end, mark: mark, open: false, kind: range.kind });
    });
    const out = [];
    for (let i = 0; i < line.length; ) {
      const here = function (span) { return span.start <= i && i < span.end; };
      const span = spans.find(here);
      const chunk = span ? undefined : whole.find(here);
      const to = span ? span.end : chunk ? chunk.end : i + 1;
      out.push({
        src: line.slice(i, to), at: i, to: to, hidden: !!span, image: false,
        mark: span ? span.mark : undefined, open: !!span && span.open === true, kind: span ? span.kind : "",
      });
      i = to;
    }
    return out;
  }

  /**
   * 範囲の、**見えている字だけ**を消した本文。
   *
   * - 残る側の記号は残す。中身がすべて消えた対は記号ごと消す
   * - 行の頭の記号は、行をまたいで前の行とつながるときだけ消える。前の行をまるごと選んで次の行の
   *   頭で終わる範囲は、前の行を行ごと消す（次の行の印は残る。ブラウザの動きと同じ）。その上に
   *   打つ・変換するときは、行の切れ目を残す（次の行に続けて入れない）
   * - 画像の行とは字をつながない（画像の記法が字として出るため、行の切れ目を残す）
   * - 残った記号が字として出る形になるなら、出ない形へ直す（noteTidyMarks）
   *
   * @param insert 消すだけなら null
   * @param caret 消すだけのときのカーソル（消す前の本文の位置。start より前でもよい）
   */
  function noteCut(doc, start, end, insert, caret) {
    const i = noteRowOf(doc, start);
    let j = noteRowOf(doc, end);
    const from = start - doc.starts[i];
    let to = end - doc.starts[j];
    const first = noteTokensOf(doc, i);
    const headOf = function (index) { return doc.infos[index].kind === "image" ? 0 : doc.infos[index].head; };
    if (j > i && from <= headOf(i) && to <= headOf(j)) {
      const some = first.some(function (token) { return !token.hidden; });
      if (insert !== null) {
        j -= 1;
        to = doc.lines[j].length;
      } else if (some || headOf(i) === 0 || j > i + 1) {
        const edit = noteEdit(doc.text, doc.starts[i], doc.starts[j], "", doc.starts[i] + headOf(j));
        return noteFreeConts(doc, edit, j, i);
      }
    }
    // 隠した記号は残し、見えている字は範囲に掛かるものを落とす
    const left = first.filter(function (token) { return token.hidden || token.to <= from || (i === j && token.at >= to); });
    let right = [];
    let apart = false;
    if (j > i) {
      right = noteTokensOf(doc, j).filter(function (token) { return token.hidden || token.at >= to; });
      const seen = function (token) { return !token.hidden; };
      const image = function (token) { return token.image; };
      apart = (left.some(image) && (insert !== null || right.some(seen))) || (right.some(image) && left.length > 0);
      if (!apart) right = right.filter(function (token) { return token.mark !== -1; });
    }
    // 画像のすぐ後ろへは打たない（次の行へ入れる）
    const below = apart && insert !== null && left.some(function (token) { return token.image; });
    const edge = insert === null ? caret - doc.starts[i] : from;
    const upper = noteTidyMarks(doc, i, j, apart || below ? left : left.concat(right), function (token, n) {
      return n < left.length && (token.mark === -1 || token.at < edge);
    }, apart ? right : null);
    const upperText = upper.text;
    const lower = apart ? right.map(function (token) { return token.src; }).join("") : "";
    const before = doc.text.slice(0, doc.starts[i]);
    const after = doc.text.slice(doc.starts[j] + doc.lines[j].length);
    const typed = insert === null ? "" : insert;
    if (below) {
      const head = right.length > 0 && right[0].mark === -1 ? right[0].src.length : 0;
      const at = before.length + upperText.length + 1 + head + typed.length;
      const next = lower.slice(0, head) + typed + lower.slice(head);
      return noteFreeConts(doc, { text: before + upperText + "\n" + next + after, start: at, end: at }, j + 1, i + 2);
    }
    const at = before.length + upper.caret + typed.length;
    const text = before + upperText.slice(0, upper.caret) + typed + upperText.slice(upper.caret) + (apart ? "\n" + lower : "") + after;
    return noteFreeConts(doc, { text: text, start: at, end: at }, j + 1, i + (apart ? 2 : 1));
  }

  /**
   * 残した並びから行の字を作る。**対でなくなった記号を字として見せない**：
   *
   * - 中身の無くなった対は、記号を両方外す
   * - 同じ飾りの閉じと開きが隣り合ったら外してつなぐ（「**太**」と「**字**」をつなぐと「**太字**」。
   *   残すと「****」が対として読めず、両方の記号が字として出る。太字の途中で割った行を戻すと元の字になる）
   * - 中身の端が空白になった対（「**太 字**」の「字」を消した）は、空白を対の外へ出す（「**太** 」）。
   *   見えている字は同じで、残りの字の飾りが外れない
   * - それでも対として読めないものは、記号を両方外す。字は消さない
   *
   * 読めるかは、消したあとの本文の行として読み直して確かめる（消したあとで行の種類が変わることがある）
   * @param isBefore カーソルより前の字か（token, 並びの番号）
   * @param lower 行の切れ目を残すときの、次の行の並び（無ければ null）
   */
  function noteTidyMarks(doc, i, j, kept, isBefore, lower) {
    let list = kept.map(function (token, n) { return { token: token, before: isBefore(token, n) }; });
    const without = function (mark) { list = list.filter(function (item) { return item.token.mark !== mark; }); };
    const join = function () { return list.map(function (item) { return item.token.src; }).join(""); };
    const pairs = function () {
      const found = [];
      list.forEach(function (item, n) {
        if (!item.token.hidden || item.token.mark === -1 || !item.token.open) return;
        const close = list.findIndex(function (other) { return other.token.mark === item.token.mark && !other.token.open; });
        found.push({ mark: item.token.mark, open: n, close: close });
      });
      return found;
    };
    // 対の中身の端の空白を1つ、対の外へ出す。出したら真。記号は、空白がカーソルの前にあるときだけカーソルの前に置く
    const letBlankOut = function (pair) {
      const isBlank = function (item) { return !item.token.hidden && /^\s$/.test(item.token.src); };
      const swap = function (blankAt, markAt) {
        const blank = list[blankAt];
        list[blankAt] = { token: list[markAt].token, before: blank.before };
        list[markAt] = blank;
        return true;
      };
      if (isBlank(list[pair.close - 1])) return swap(pair.close - 1, pair.close);
      if (isBlank(list[pair.open + 1])) return swap(pair.open + 1, pair.open);
      return false;
    };
    for (let again = true; again; ) {
      again = false;
      for (const pair of pairs()) {
        if (list.slice(pair.open + 1, pair.close).some(function (item) { return !item.token.hidden; })) continue;
        without(pair.mark);
        again = true;
        break;
      }
      if (again) continue;
      for (let n = 0; n + 1 < list.length; n++) {
        const a = list[n].token;
        const b = list[n + 1].token;
        if (!a.hidden || !b.hidden || a.mark === -1 || a.open || !b.open || a.kind !== b.kind) continue;
        // 後ろの対の閉じを、前の対の閉じにする
        const merged = a.mark;
        const gone = b.mark;
        list.splice(n, 2);
        list = list.map(function (item) {
          return item.token.mark === gone ? { token: Object.assign({}, item.token, { mark: merged }), before: item.before } : item;
        });
        again = true;
        break;
      }
      if (again) continue;
      const line = join();
      const lines = doc.lines.slice(0, i).concat([line], lower === null ? [] : [lower.map(function (token) { return token.src; }).join("")], doc.lines.slice(j + 1));
      let memo = doc.memo;
      if (memo && typeof memo !== "function") memo = memo.slice(0, i + 1).concat(memo.slice(lower === null ? j + 1 : j));
      const info = noteLineInfos(lines, noteMemoOf(memo, lines), doc.images)[i];
      if (NOTE_INLINE_KINDS[info.kind] !== true) break;
      const ranges = noteLineLayout(line, info, doc.mode).ranges;
      for (const pair of pairs()) {
        const start = list.slice(0, pair.open).reduce(function (sum, item) { return sum + item.token.src.length; }, 0);
        const end = list.slice(0, pair.close + 1).reduce(function (sum, item) { return sum + item.token.src.length; }, 0);
        if (ranges.some(function (range) { return range.start === start && range.end === end; })) continue;
        if (!letBlankOut(pair)) without(pair.mark);
        again = true;
        break;
      }
    }
    let caret = 0;
    for (const item of list) if (item.before) caret += item.token.src.length;
    return { text: join(), caret: caret };
  }

  /**
   * 変換が終わったあとの直し。変換の間に、ブラウザが隣の隠した記号まで消していたら、正しい本文を返す。
   *
   * 正しい本文は「始まる前の本文の、その位置に、確定した字が入っただけ」。**いまの本文が、そこから
   * 隠す記号だけを抜いた形のときだけ**返す。見えている字が1字でも違う・記号が減っていないときは
   * null（触らない。入った所が記号の内か外かだけの違いも、そのままにする）
   * @param before 始まる前の本文（選んだ範囲は消したあと）
   * @param at 入れる位置
   * @param value 確定した字（取りやめたら空文字）
   * @param now いまの本文
   */
  function noteComposedFix(before, at, value, now, memo, mode, images) {
    const want = before.slice(0, at) + value + before.slice(at);
    if (now.length >= want.length) return null;
    const doc = noteDocOf(want, memo, mode, images);
    let k = 0;
    const walk = function (src, hidden) {
      if (now.slice(k, k + src.length) !== src) return hidden;
      k += src.length;
      return true;
    };
    for (let i = 0; i < doc.lines.length; i++) {
      for (const token of noteTokensOf(doc, i)) if (!walk(token.src, token.hidden)) return null;
      if (i + 1 < doc.lines.length && !walk("\n", false)) return null;
    }
    if (k !== now.length) return null;
    return { text: want, start: at + value.length, end: at + value.length };
  }

  /** 行の頭にある、画像の記法の長さ（絵が届いていて、画像の行として読めるときだけ。ほかは 0） */
  function noteImageHeadOf(line, images) {
    for (let end = line.indexOf(")"); end >= 0; end = line.indexOf(")", end + 1)) {
      const image = NOTE_RE.imageLine.exec(line.slice(0, end + 1));
      if (image) return typeof images === "function" && images(image[2]) === true ? end + 1 : 0;
    }
    return 0;
  }

  /**
   * 画像の行での変換が終わったあとの本文：確定した字は画像の上の行、画像の行は始まる前のまま。直さないなら null。
   *
   * 空のまま取りやめると、ブラウザは隠した画像の記法まで消す。**いまの本文が、始まる前の本文の画像の行だけ、
   * 確定した字と記法の残りに変わった形のときだけ**返す（ほかも変わっていれば触らない）
   * @param before 始まる前の本文
   * @param at 入れる位置（画像の行の中）
   * @param value 確定した字（取りやめたら空文字）
   * @param now いまの本文
   * @param caret いまのカーソル（now の位置）。ほかの行へ移っていれば、そこに保つ
   */
  function noteImageRowComposed(before, at, value, now, caret, images) {
    const from = before.lastIndexOf("\n", at - 1) + 1;
    const to = before.indexOf("\n", at) < 0 ? before.length : before.indexOf("\n", at);
    const line = before.slice(from, to);
    const size = noteImageHeadOf(line, images);
    if (size === 0) return null;
    const head = before.slice(0, from);
    const tail = before.slice(to);
    const text = head + (value === "" ? "" : value + "\n") + line + tail;
    if (now === text) return null;
    const inside = from + (value === "" ? line.length : value.length);
    // 取りやめて、行ごと無くなった形
    if (value === "" && (now === head + tail.slice(1) || (from > 0 && now === head.slice(0, -1) + tail))) {
      return { text: text, start: inside, end: inside };
    }
    if (now.length < head.length + tail.length || now.slice(0, from) !== head || now.slice(now.length - tail.length) !== tail) return null;
    const row = now.slice(from, now.length - tail.length);
    const k = at - from;
    if (![line, line.slice(size), ""].some(function (rest) {
      return row === rest + value || row === value + rest || row === rest.slice(0, k) + value + rest.slice(k);
    })) return null;
    const spot = caret < 0 ? inside : caret < from ? caret : caret > now.length - tail.length ? caret + text.length - now.length : inside;
    return { text: text, start: spot, end: spot };
  }

  /**
   * 画像の行で打った字を、画像の上の行にした本文。**画像の行に字が付くと行が画像でなくなり、空白だけなら
   * 画面に出ないまま溜まる**（2026-12-26）。上に入れるのは、Enter で足す行と同じ所にするため。
   * 打つ前に画像の行だったかは、呼ぶ側が見る
   * @param at いまのカーソル（打った字の後ろ）
   */
  function noteImageRowSplit(text, at, images) {
    const from = text.lastIndexOf("\n", at - 1) + 1;
    const to = text.indexOf("\n", at) < 0 ? text.length : text.indexOf("\n", at);
    const size = noteImageHeadOf(text.slice(from, to), images);
    const cut = from + size;
    if (size > 0 && at > cut) {
      const caret = from + at - cut;
      return { text: text.slice(0, from) + text.slice(cut, to) + "\n" + text.slice(from, cut) + text.slice(to), start: caret, end: caret };
    }
    return null;
  }

  /* ── 書式つきの貼り付け：記法へ直した行を、本文のどこへ入れるか（設計書6.69「書式つきの貼り付け」） ── */

  /**
   * 貼る所（選んだ範囲は消したあとで見る）。
   * @param titleFrom 題の行を探し始める行（noteTitleRowOf と同じ）
   * @returns "title" 題の行・"code" コードの囲みの中・"body" ほか
   */
  function notePasteSpot(text, start, end, memo, mode, images, titleFrom) {
    const cut = notePasteCut(text, start, end, memo, mode, images);
    const at = noteKeyAt(cut.text, cut.start, cut.memo, mode, images);
    if (at.info.kind === "code" || at.info.kind === "fence") return "code";
    return noteTitleRowOf(at.lines, at.infos, titleFrom) === at.index ? "title" : "body";
  }

  /** 選んだ範囲を消した本文（範囲が無ければそのまま） */
  function notePasteCut(text, start, end, memo, mode, images) {
    if (start === end) return { text: text, start: start, memo: memo };
    const cut = noteCut(noteDocOf(text, memo, mode, images), start, end, "", start);
    return { text: cut.text, start: cut.start, memo: noteMemoAfterCut(memo, text, start, end) };
  }

  /**
   * 記法の行（insert）を入れた本文。選んだ範囲は、見えている字だけを消してから入れる。
   *
   * - 最初の段落は今の行に続き、残りは最後の段落の後ろに続く。段落でないもの（見出し・箇条書き・
   *   引用・画像・区切り線・コード）は行を改めて入れる（字とつなぐと、記号が字として出る）
   * - 項目・引用の途中では、最初の段落の続く行にも印を付ける（同じ項目・引用の続き）。残りが行を改める
   *   ときは、次の項目・同じ引用にする
   * - 印のある行（見出し・項目など）の見えている頭へ2つ以上のかたまりを貼るときは、その行を割らずに
   *   上へ入れる。中身の無い印だけの行は、段落でないものに置き換える
   * - 太字・取り消し線の途中なら、前で閉じて後ろで開き直す。同じ飾りが隣り合ったらつなぐ
   *
   * @param asText 真なら、記法に見える字でも1行の字として入れる（題の行）
   * @returns { text, start, end }（カーソルは貼った字の尻）
   */
  function notePasteEdit(text, start, end, insert, asText, memo, mode, images) {
    const cut = notePasteCut(text, start, end, memo, mode, images);
    const at = noteKeyAt(cut.text, cut.start, cut.memo, mode, images);
    const kind = at.info.kind;
    const head = at.layout.head;
    const add = insert.split("\n");
    const kinds = noteLineInfos(add, null, function () { return true; });
    const isParagraph = function (i) { return asText || (kinds[i].kind === "text" && add[i].trim() !== ""); };
    const above = function () {
      const edit = noteEdit(at.text, at.lineStart, at.lineStart, insert + "\n", at.lineStart + insert.length);
      return noteFreeConts(at.doc, edit, at.index, at.index + add.length);
    };
    const whole = kind === "rule" || kind === "toc";
    if (kind === "image" || whole) {
      // 字をつなげない行
      if (whole && at.caret === 0) return above();
      const lineEnd = at.lineStart + at.line.length;
      return noteEdit(at.text, lineEnd, lineEnd, "\n" + insert, lineEnd + 1 + insert.length);
    }
    let first = 0;
    while (first < add.length && isParagraph(first)) first++;
    let k = noteOuterEdge(at.layout, Math.max(at.caret, head));
    const around = noteHiddenAround(at, k);
    // 隠した記号の中なら、開きの記号は手前へ、閉じの記号は後ろへ
    if (around) {
      const opens = at.layout.ranges.some(function (range) { return range.start === around.start; });
      k = noteOuterEdge(at.layout, opens ? around.start : around.end);
    }
    const empty = noteVisiblyEmpty(at);
    if (head > 0 && first < add.length && at.line.slice(head, k).trim() === "" && !(empty && first > 0)) {
      if (!empty) return above();
      const edit = noteEdit(at.text, at.lineStart, at.lineStart + at.line.length, insert, at.lineStart + insert.length);
      return noteFreeConts(at.doc, edit, at.index + 1, at.index + add.length);
    }
    const inItem = NOTE_ITEM_KINDS[kind] === true;
    const split = notePasteSplit(at, k);
    const lines = add.slice();
    const nextHead = inItem ? noteContHead(at) : kind === "quote" ? "> " : "";
    for (let i = 1; i < first; i++) lines[i] = nextHead + lines[i];
    let right = split.right;
    if (right.trim() === "") {
      // 残りが空白だけなら、前の字に付けておく（空白だけの行を作らない）
      if (!isParagraph(add.length - 1)) {
        split.left += right;
        right = "";
      }
    }
    if (first > 0) lines[0] = notePasteJoin(split.left, lines[0], mode).text;
    else if (split.left !== "") lines.unshift(split.left);
    const last = lines.length - 1;
    let rest = 0;
    if (isParagraph(add.length - 1)) {
      const joined = notePasteJoin(lines[last], right, mode);
      lines[last] = joined.text;
      rest = joined.rest;
    } else if (right !== "") {
      lines.push((inItem ? noteNextItemHead(at) : nextHead) + right);
      rest = lines[last + 1].length + 1;
    }
    const before = at.text.slice(0, at.lineStart);
    const body = lines.join("\n");
    const caret = before.length + body.length - rest;
    const edit = { text: before + body + at.text.slice(at.lineStart + at.line.length), start: caret, end: caret };
    return noteFreeConts(at.doc, edit, at.index + 1, at.index + lines.length);
  }

  /**
   * 行の k の所で、太字・取り消し線を閉じて割る。**割り口の空白は記号の外へ出す**
   * （中身の端が空白の対は読めず、記号が字として出る）
   */
  function notePasteSplit(at, k) {
    const inside = at.layout.ranges.filter(function (range) { return range.start < k && k < range.end; });
    let left = at.line.slice(0, k);
    let right = at.line.slice(k);
    if (inside.length === 0) return { left: left, right: right };
    inside.sort(function (a, b) { return a.start - b.start || b.end - a.end; });
    const openers = inside.map(function (range) { return at.line.slice(range.start, range.start + range.open); }).join("");
    const closers = inside.slice().reverse().map(function (range) { return at.line.slice(range.end - range.close, range.end); }).join("");
    const leftEnd = left.trimEnd().length;
    left = left.slice(0, leftEnd) + closers + left.slice(leftEnd);
    const lead = right.length - right.trimStart().length;
    right = right.slice(0, lead) + openers + right.slice(lead);
    return { left: left, right: right };
  }

  /**
   * 1行どうしをつなぐ。**つなぎ目で同じ飾りが閉じて開くなら、記号を外して1つにする**（残すと
   * **** になり、どちらの対も読めない）。隣の生の記号と並んで読めなくなるなら、その対の記号を外す
   * @returns { text, rest }。rest はつなぎ目から後ろの字数
   */
  function notePasteJoin(before, after, mode) {
    let left = before;
    let right = after;
    const pairs = function (line) { return noteInlineRanges(line, noteChunkRanges(line, mode)); };
    for (let again = left !== "" && right !== ""; again; ) {
      again = false;
      const close = pairs(left).filter(function (range) { return range.end === left.length; });
      const open = pairs(right).filter(function (range) { return range.start === 0; });
      for (const one of close) {
        if (!open.some(function (other) { return other.kind === one.kind; })) continue;
        left = left.slice(0, -2);
        right = right.slice(2);
        again = true;
        break;
      }
      if (again) continue;
      for (const one of open) {
        if (left[left.length - 1] !== right[0]) break;
        right = right.slice(2, one.end - 2) + right.slice(one.end);
        again = true;
        break;
      }
      if (again) continue;
      for (const one of close) {
        if (left[left.length - 1] !== right[0]) break;
        left = left.slice(0, one.start) + left.slice(one.start + 2, -2);
        again = true;
        break;
      }
    }
    return { text: left + right, rest: right.length };
  }

  /* ── 箇条書きの段を下げる・上げる（D0123。設計書6.69「箇条書きの階層」） ── */

  /**
   * カーソルのある項目（選んでいれば、選んだ項目ぜんぶ）を1段下げる・上げた本文。
   *
   * - 子の項目と続きの行は一緒に動く。選んだ項目のうち1つでも動かせなければ、どれも動かさない
   *   （いちばん外を上げる・前の項目より2段以上深くなる・5段を越える）
   * - 足し引きするのは空白2つ。それで狙いの段と読めない所（空白4つやタブで書いた一覧）だけ、親や
   *   同じ段の項目の字下げにそろえる
   * - 番号は、動かした項目と、元の所・移った先でその後ろに並ぶ項目だけを、段ごとに続けて振る。
   *   子の番号と、区切りの字（. と )）は書いてあるまま
   *
   * @param step 下げるなら 1、上げるなら -1
   * @returns 項目が無ければ null（打鍵をほかへ任せる）。動かせなければ、元と同じ本文
   */
  function noteIndentEdit(text, start, end, step, memo, images) {
    if (start < 0 || end < start || end > text.length) return null;
    const doc = noteDocOf(text, memo, undefined, images);
    const from = noteRowOf(doc, start);
    let to = noteRowOf(doc, end);
    // 次の行の頭（隠した印の後ろまで）で終わる範囲は、その行を含めない
    if (to > from && end <= doc.starts[to] + doc.infos[to].head) to -= 1;
    const isItem = function (row) { return NOTE_ITEM_KINDS[doc.infos[row].kind] === true; };
    const picked = {};
    let any = false;
    for (let row = from; row <= to; row++) {
      if (!isItem(row)) continue;
      let owner = row;
      while (doc.infos[owner].kind === "cont") owner--;
      picked[owner] = true;
      any = true;
    }
    if (!any) return null;
    const stay = { text: text, start: start, end: end };
    const lines = doc.lines.slice();
    const heads = doc.infos.map(function (info) { return info.head; });
    const depths = {};
    for (let row = 0; row < lines.length; row++) {
      if (!isItem(row)) continue;
      const items = [];
      for (; row < lines.length && isItem(row); row++) {
        if (doc.infos[row].kind === "cont") items[items.length - 1].conts.push(row);
        else items.push({ row: row, depth: doc.infos[row].depth || 0, num: doc.infos[row].kind === "num", conts: [] });
      }
      if (!items.some(function (item) { return picked[item.row]; })) continue;
      if (!noteIndentPlan(items, picked, step)) return stay;
      noteIndentNumbers(items, lines);
      noteIndentWrite(items, lines, heads, step);
      for (const item of items) depths[item.row] = item.next;
    }
    // 書いたあとを読み直して確かめる。狙いどおりに読めなければ何もしない
    const after = noteLineInfos(lines, noteMemoOf(memo, lines), images);
    for (let row = 0; row < lines.length; row++) {
      if (after[row].kind !== doc.infos[row].kind) return stay;
      if (depths[row] !== undefined && (after[row].depth || 0) !== depths[row]) return stay;
    }
    const starts = [];
    let at = 0;
    for (const line of lines) {
      starts.push(at);
      at += line.length + 1;
    }
    const move = function (offset) {
      const row = noteRowOf(doc, offset);
      const inLine = offset - doc.starts[row];
      const head = doc.infos[row].head;
      return starts[row] + (inLine >= head ? inLine - head + heads[row] : Math.min(inLine, heads[row]));
    };
    return { text: lines.join("\n"), start: move(start), end: move(end) };
  }

  /** 動かす項目（moved）・その先頭（root）と、動かしたあとの段（next）を決める。動かせなければ false */
  function noteIndentPlan(items, picked, step) {
    let cover = -1;
    let before = -1;
    for (const item of items) {
      const inside = cover >= 0 && item.depth > cover;
      item.root = !inside && picked[item.row] === true;
      item.moved = inside || item.root;
      if (!inside) cover = item.root ? item.depth : -1;
      item.next = item.depth + (item.moved ? step : 0);
      if (item.next < 0 || item.next > NOTE_LIST_DEPTH_MAX || item.next > before + 1) return false;
      before = item.next;
    }
    return true;
  }

  /** 新しい番号（digits）を決める。直さない項目には付けない */
  function noteIndentNumbers(items, lines) {
    // 動かした項目が抜けた段（浅い項目が来たら消える）
    let left = [];
    const lists = [];
    for (const item of items) {
      if (!item.moved) left = left.filter(function (depth) { return depth <= item.depth; });
      const next = !item.moved && left.indexOf(item.depth) >= 0;
      if (item.root) left.push(item.depth);
      lists.length = Math.min(lists.length, item.next + 1);
      let list = lists[item.next];
      if (!list || list.num !== item.num) list = lists[item.next] = { num: item.num, last: 0, renumber: false };
      if (item.root || next) list.renumber = true;
      if (!item.num) continue;
      const written = /\d+/.exec(lines[item.row])[0];
      // 数として足せない長さの数字は、書いてあるまま
      const number = list.renumber && Number.isSafeInteger(list.last + 1) ? list.last + 1 : Number(written);
      if (number !== Number(written) && Number.isSafeInteger(number)) item.digits = String(number);
      list.last = number;
    }
  }

  /** 字下げと番号を書く（lines と heads を書き換える）。動かす項目より前の行は触らない */
  function noteIndentWrite(items, lines, heads, step) {
    let widths = [];
    let begun = false;
    for (const item of items) {
      const line = lines[item.row];
      const indent = /^\s*/.exec(line)[0];
      begun = begun || item.moved;
      const reads = function (candidate) {
        const trial = widths.slice();
        if (candidate === null || noteListStep(trial, noteIndentWidth(candidate)) !== item.next) return false;
        widths = trial;
        return true;
      };
      const unit = " ".repeat(NOTE_LIST_STEP);
      let want = indent;
      if (item.moved && step > 0) want = indent + unit;
      if (item.moved && step < 0) want = indent.slice(-NOTE_LIST_STEP) === unit ? indent.slice(0, -NOTE_LIST_STEP) : null;
      if (!reads(want) && begun) {
        want = " ".repeat(item.next < widths.length ? widths[item.next] : widths[widths.length - 1] + NOTE_LIST_STEP);
        reads(want);
      }
      let mark = line.slice(indent.length, heads[item.row]);
      if (item.digits !== undefined) mark = mark.replace(/\d+/, item.digits);
      const shift = noteIndentWidth(want) - noteIndentWidth(indent);
      lines[item.row] = want + mark + line.slice(heads[item.row]);
      heads[item.row] = want.length + mark.length;
      if (shift === 0) continue;
      for (const row of item.conts) {
        // 続きと読めるように、空白2つは残す
        const head = Math.max(2, heads[row] + shift);
        lines[row] = " ".repeat(head) + lines[row].slice(heads[row]);
        heads[row] = head;
      }
    }
  }

  /* ── 選ばずに太字・取り消し線を押す（作者の頼み 2026-12-20。設計書6.69「書式のキー」） ── */

  /**
   * カーソルのある行の、隠している対（本文の中の位置）。選ばずに太字・取り消し線を押したときに、
   * 抜けるか・入るかを決めるのに使う（core/noteSurface.ts の toggleAtCaret）
   */
  function notePairsAt(text, start, memo, mode, images) {
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const index = text.slice(0, lineStart).split("\n").length - 1;
    const lines = text.split("\n");
    const info = noteLineInfos(lines, memo, images)[index];
    return noteLineLayout(lines[index], info, mode).ranges.map(function (range) {
      return {
        start: range.start + lineStart,
        end: range.end + lineStart,
        open: range.open,
        close: range.close,
        kind: range.kind,
      };
    });
  }

  /**
   * 太字・取り消し線から抜けたあとに入った字を、閉じの記号の後ろへ移した本文。
   *
   * 閉じの記号は隠してあるので、後ろへ置いたカーソルでも、Chromium は打った字を記号の手前
   * （太字の中）へ入れる。**抜けたときの本文に、記号の手前から後ろまでのどこかへ字が足された
   * だけ**と確かめられたときだけ移す。もう後ろに入っている・ほかの所も変わった・行が割れた
   * ときは null（何もしない）
   * @param before 抜けたときの本文
   * @param from 抜ける前の位置（閉じの記号の手前）
   * @param to 抜けたあとの位置（閉じの記号の後ろ）
   * @param now いまの本文
   */
  function noteLeftFix(before, from, to, now) {
    const added = now.length - before.length;
    if (added <= 0) return null;
    for (let k = to; k >= from; k--) {
      const value = now.slice(k, k + added);
      if (before.slice(0, k) + value + before.slice(k) !== now) continue;
      if (k === to || value.indexOf("\n") >= 0) return null;
      const text = before.slice(0, to) + value + before.slice(to);
      return { text: text, start: to + added, end: to + added };
    }
    return null;
  }
`;

/**
 * 画面・モバイル版へ埋める文字列。`NOTE_LINE_PATTERNS` の定義まで入っている。
 * `composeParts`（`EDITOR_COMPOSE_RULES_SOURCE`）と並べて埋めること。
 *
 * JSON の中のバッククォートは ``` に置き換える（埋める先がテンプレートリテラルのため）。
 */
export const NOTE_LINES_SOURCE =
  "\n  const NOTE_LINE_PATTERNS = " +
  JSON.stringify(NOTE_LINE_PATTERNS).replace(/`/g, "\\u0060") +
  ";\n  const NOTE_LIST_DEPTH_MAX = " +
  NOTE_LIST_DEPTH_MAX +
  ";\n  const NOTE_LIST_STEP = " +
  NOTE_LIST_STEP +
  ";\n" +
  BODY;

/* ── TypeScript から呼ぶ形 ───────────────────────────── */

export type NoteLineKind =
  | "text"
  | "memo"
  | "h2"
  | "h3"
  | "quote"
  | "bullet"
  | "num"
  /** 項目の続き（箇条書き・番号つきの中の改行。頭の空白を隠す） */
  | "cont"
  | "image"
  | "rule"
  | "toc"
  | "fence"
  | "code";

export interface NoteLineInfo {
  kind: NoteLineKind;
  /** 隠す頭の記号の字数 */
  head: number;
  /** 番号つきの見せる番号（`1.` など。書いてあるまま） */
  num: string;
  /** 箇条書き・番号つき・その続きの段（いちばん外の段では付けない） */
  depth?: number;
  /** 画像の行の在り処（書いてあるまま） */
  src: string;
  /** URL だけの行の URL（埋め込みカードになる行。`parseNoteBlocks` の embed と同じ行）。ほかの行には無い */
  url?: string;
  /** 段落の間として広く見せる空行（`noteMarkGaps` が付ける。ほかの行には無い） */
  gap?: boolean;
}

export interface NoteInlineRange {
  start: number;
  end: number;
  open: number;
  close: number;
  kind: "nb" | "ns";
}

export interface NoteLineLayout {
  head: number;
  ranges: NoteInlineRange[];
}

export interface NoteKeyEdit {
  text: string;
  start: number;
  end: number;
  /** 段落の中の改行を入れられなかった（本文も選択も元のまま）。画面は理由を1行出す */
  refused?: boolean;
}

/** 画像の在り処を受けて、画面の場所が届いているかを返す（届いていない画像の行は字を隠さない） */
export type NoteImageShown = (src: string) => boolean;

/** 行ごとのメモの印か、行の並びからそれを返す関数（行がずれる直しで、囲みのメモまで正しく見るため） */
export type NoteMemo = readonly unknown[] | ((lines: readonly string[]) => readonly unknown[]);

export interface NoteLineRules {
  noteLineInfos(lines: readonly string[], memo?: readonly unknown[], images?: NoteImageShown): NoteLineInfo[];
  /** 段落の間として広く見せる空行の info に gap を付ける（設計書6.69） */
  noteMarkGaps(lines: readonly string[], infos: NoteLineInfo[]): void;
  noteInlineRanges(body: string, avoid: ReadonlyArray<{ start: number; end: number }>): NoteInlineRange[];
  noteLineLayout(line: string, info: NoteLineInfo | undefined, mode?: string): NoteLineLayout;
  noteLineSig(line: string, info: NoteLineInfo | undefined, mode?: string): string;
  noteHiddenTexts(line: string, info: NoteLineInfo | undefined, mode?: string): string[];
  noteKeyRoute(
    key: string,
    mods: { shift: boolean; ctrl: boolean; alt: boolean; meta: boolean }
  ): "Enter" | "Backspace" | "Delete" | "Break" | null;
  noteKeyEdit(
    key: "Enter" | "Backspace" | "Delete" | "Break",
    text: string,
    start: number,
    end: number,
    memo?: NoteMemo,
    mode?: string,
    images?: NoteImageShown
  ): NoteKeyEdit | null;
  /**
   * 選んだ範囲を消した（insert に置き換えた）本文。範囲が隠した字に掛かりも隣りもしなければ null
   * （ブラウザに任せる）。insert は、消すだけなら null、変換や貼り付けを続けるなら空文字。
   * composing が真（変換の前）なら、行をまたぐ範囲はいつも作る
   */
  noteRangeEdit(
    text: string,
    start: number,
    end: number,
    insert: string | null,
    memo?: NoteMemo,
    mode?: string,
    images?: NoteImageShown,
    composing?: boolean
  ): NoteKeyEdit | null;
  /** 変換の間に隠した記号まで消えていたときの、正しい本文。直さないなら null */
  noteComposedFix(
    before: string,
    at: number,
    value: string,
    now: string,
    memo?: NoteMemo,
    mode?: string,
    images?: NoteImageShown
  ): NoteKeyEdit | null;
  /** 画像の行での変換が終わったあとの本文（字は画像の上の行、画像は元のまま）。直さないなら null */
  noteImageRowComposed(
    before: string,
    at: number,
    value: string,
    now: string,
    caret: number,
    images?: NoteImageShown
  ): NoteKeyEdit | null;
  /** 画像の行で打った字を、画像の上の行にした本文。移さないなら null */
  noteImageRowSplit(text: string, at: number, images?: NoteImageShown): NoteKeyEdit | null;
  /** 貼る所の見分け（選んだ範囲は消したあとで見る）。titleFrom は noteTitleRowOf の from */
  notePasteSpot(
    text: string,
    start: number,
    end: number,
    memo: NoteMemo | undefined,
    mode: string | undefined,
    images: NoteImageShown | undefined,
    titleFrom: number
  ): "title" | "code" | "body";
  /**
   * 記法へ直した行（insert）を入れた本文。選んだ範囲は消してから入れる。asText が真なら1行の字として
   * 入れる（題の行）。コードの囲みの中では呼ばない（字のまま貼る）
   */
  notePasteEdit(
    text: string,
    start: number,
    end: number,
    insert: string,
    asText: boolean,
    memo?: NoteMemo,
    mode?: string,
    images?: NoteImageShown
  ): NoteKeyEdit;
  /** 題の行の番号（無ければ -1。設計書6.69「書く面の題と扉絵の場所」） */
  noteTitleRowOf(lines: readonly string[], infos: readonly NoteLineInfo[], from: number): number;
  /** カーソルのある行の、隠している対（本文の中の位置）。選ばずに太字を押したときに使う */
  notePairsAt(
    text: string,
    start: number,
    memo?: readonly unknown[],
    mode?: string,
    images?: NoteImageShown
  ): NoteInlineRange[];
  /**
   * 項目を1段下げる（step が 1）・上げる（-1）本文。範囲に項目が無ければ null、動かせなければ元と同じ本文
   */
  noteIndentEdit(
    text: string,
    start: number,
    end: number,
    step: 1 | -1,
    memo?: NoteMemo,
    images?: NoteImageShown
  ): NoteKeyEdit | null;
  /** 太字から抜けたあとに入った字を、閉じの記号の後ろへ移した本文。移さないなら null */
  noteLeftFix(before: string, from: number, to: number, now: string): NoteKeyEdit | null;
}

/**
 * `noteLineRules()` が返す関数の名前の並び。モバイル版は CSP で `new Function` が使えないため、
 * 組み立ての段で `NOTE_LINES_SOURCE` を普通のモジュールへ書き出し、この並びで返す名前を揃える
 * （`editorRules.ts` の `RULE_NAMES` と同じ扱い。2026-12-12 モバイル版の頼み）。
 */
export const NOTE_RULE_NAMES = [
  "noteLineInfos",
  "noteMarkGaps",
  "noteInlineRanges",
  "noteLineLayout",
  "noteLineSig",
  "noteHiddenTexts",
  "noteKeyRoute",
  "noteKeyEdit",
  "noteRangeEdit",
  "noteComposedFix",
  "noteImageRowComposed",
  "noteImageRowSplit",
  "notePasteSpot",
  "notePasteEdit",
  "noteTitleRowOf",
  "notePairsAt",
  "noteIndentEdit",
  "noteLeftFix",
] as const satisfies readonly (keyof NoteLineRules)[];

let built: NoteLineRules | null = null;

/**
 * 文字列から作った関数の一式（最初に呼ばれたときに1回だけ作る。理由は `editorRules.ts`）。
 * 画面に埋めるのと同じ文字列を動かすので、テストは出荷するものを試すことになる。
 */
export function noteLineRules(): NoteLineRules {
  if (built !== null) return built;
  const make = new Function(
    "\n  const COMPOSE_NOTATION_RULES = " +
      JSON.stringify(NOTATION_RULES) +
      ";\n" +
      EDITOR_COMPOSE_RULES_SOURCE +
      NOTE_LINES_SOURCE +
      "\n  return { " +
      NOTE_RULE_NAMES.join(", ") +
      " };\n"
  ) as () => unknown;
  built = make() as NoteLineRules;
  return built;
}
