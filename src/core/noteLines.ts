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
import { NOTATION_RULES } from "./manuscriptRender";

/**
 * 行の種類を見分ける正規表現（`noteMarkdown.ts` が持っていたものを、そのまま移した）。
 * 目次の行は大文字小文字を区別しない（使う側が "i" を付ける）
 */
export const NOTE_LINE_PATTERNS = {
  /** 表の行（`| 名前 | 役 |`） */
  tableRow: String.raw`^\s*\|.*\|\s*$`,
  /** 区切り線。3つ以上並んだときだけ（`--` は本文のダッシュのことがある） */
  rule: String.raw`^\s*(?:-{3,}|\*{3,}|_{3,})\s*$`,
  heading: String.raw`^(#{1,6})\s+(.*)$`,
  quote: String.raw`^\s*>\s?(.*)$`,
  bullet: String.raw`^\s*[-*+]\s+(.*)$`,
  numbered: String.raw`^\s*\d+[.)]\s+(.*)$`,
  /** コードの囲み。言語名は付いていなくてよい */
  fence: "^\\s*(" + "`" + "{3,}|~{3,})\\s*([^\\s" + "`" + "~]*)\\s*$",
  /** 画像だけの行（在り処に空白があっても読む） */
  imageLine: String.raw`^\s*!\[([^\]\n]*)\]\(([^)\n]*)\)\s*$`,
  /** 目次の目印の行（`[目次]` か `[TOC]` だけの行） */
  tocLine: String.raw`^\s*\[(?:目次|toc)\]\s*$`,
  /** URL だけの行（埋め込みになる形） */
  urlLine: String.raw`^\s*(https?:\/\/\S+)\s*$`,
} as const;

const BODY = String.raw`
  /* ── 原稿（note）の見たまま編集の決まり（定義は core/noteLines.ts。設計書6.69「書く面の見たまま編集」） ── */

  const NOTE_RE = {
    tableRow: new RegExp(NOTE_LINE_PATTERNS.tableRow),
    rule: new RegExp(NOTE_LINE_PATTERNS.rule),
    heading: new RegExp(NOTE_LINE_PATTERNS.heading),
    quote: new RegExp(NOTE_LINE_PATTERNS.quote),
    bullet: new RegExp(NOTE_LINE_PATTERNS.bullet),
    numbered: new RegExp(NOTE_LINE_PATTERNS.numbered),
    fence: new RegExp(NOTE_LINE_PATTERNS.fence),
    imageLine: new RegExp(NOTE_LINE_PATTERNS.imageLine),
    tocLine: new RegExp(NOTE_LINE_PATTERNS.tocLine, "i"),
    urlLine: new RegExp(NOTE_LINE_PATTERNS.urlLine),
  };

  /** 頭の記号を隠して、記号の無い行のように見せる種類（Backspace で記号ごと外れる） */
  const NOTE_HEAD_KINDS = { h2: true, h3: true, quote: true, bullet: true, num: true };
  /** 飾りの無い種類（ふつうの行・メモの行）。行の class に見たままの印を足さない */
  function noteIsPlainKind(kind) {
    return kind === "text" || kind === "memo";
  }

  /** 文の中の太字・取り消し線を見る種類（コード・画像・区切り線・目次・メモの行は見ない） */
  const NOTE_INLINE_KINDS = { text: true, h2: true, h3: true, quote: true, bullet: true, num: true };

  /**
   * 行ごとの種類。**全行から一度に決める**（コードの囲みは前の行で決まるため）。
   *
   * 見分ける順は貼り付けの読み方（noteMarkdown.ts の parseNoteBlocks）と同じ：
   * 囲み → メモ → 空行 → 区切り線 → 見出し → 表 → 画像 → 目次 → URL → 引用 → 番号つき・箇条書き。
   * 見出しの段は note の2段へ丸めて見せる（# と ## は大見出し、### から下は小見出し。
   * ファイルの字はそのまま）。
   *
   * @param lines 本文の行（LF で割ったもの）
   * @param memo 行ごとのメモの印（真ならメモの行。見たままの飾りを付けない）。省略可
   * @param images 在り処を受けて、画面の場所が届いているかを返す関数。**届いていない画像の
   *   行は字を隠さない**（ふつうの行として見せる）。隠すと空白だけの行になり、隣の行からの
   *   Backspace・Delete 1回で見えないまま消える。省けば、どの画像も届いていない扱い
   * @returns 行ごとに { kind, head, num, src }。head は隠す頭の記号の字数
   */
  function noteLineInfos(lines, memo, images) {
    const out = [];
    let fence = null;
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
        continue;
      }
      const open = NOTE_RE.fence.exec(line);
      if (open) {
        fence = open[1];
        out.push(noteInfo("fence", 0));
        continue;
      }
      // メモの行は飾らない（太字の記号も字のまま。メモは作者の付箋で、note へは出ない）
      out.push(memo && memo[i] ? noteInfo("memo", 0) : noteLineInfoOf(line, images));
    }
    return out;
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

  function noteInfo(kind, head) {
    return { kind: kind, head: head, num: "", src: "" };
  }

  /** 囲みの外の1行の種類 */
  function noteLineInfoOf(line, images) {
    if (!line.trim()) return noteInfo("text", 0);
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
    if (NOTE_RE.urlLine.test(line)) return noteInfo("text", 0);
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
    if (NOTE_INLINE_KINDS[kind] !== true) return { head: head, ranges: [] };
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
   * 打鍵の振り分け。"Enter"・"Backspace"・"Delete" は noteKeyEdit へ回し、"stop" は打鍵を止めて
   * 何もしない、null はブラウザに任せる。
   *
   * **Shift+Enter は、どの行でも止める。** ブラウザに任せると行の中に br が入り、見えている
   * 行の数と本文の行の数が合わなくなる（全文の組み直しになる）。隠した字のある行だけ段落の
   * Enter にすると、行によって動きが変わる。原稿の形（1行＝1段落）に行の中の改行は無いので、
   * 扱わない形にそろえる
   *
   * @param mods { shift, ctrl, alt, meta }
   */
  function noteKeyRoute(key, mods) {
    if (key !== "Enter" && key !== "Backspace" && key !== "Delete") return null;
    if (mods.ctrl || mods.alt || mods.meta) return null;
    if (mods.shift) return key === "Enter" ? "stop" : null;
    return key;
  }

  /**
   * キーを押したときの本文の変え方。**変えないとき（ブラウザに任せてよいとき）は null。**
   *
   * 隠した字のそばでブラウザに任せると、見えない字ごと消える・行を割ると記号が
   * 前の行に残る、が起きる（見えている字と原稿の字が食い違う）。だから、隠した字が
   * 関わるときだけ、ここで本文を作り、打った字と同じ道で送る。選んだ範囲があるときは
   * 扱わない（null）。
   *
   * @param key "Enter"・"Backspace"・"Delete"
   * @param start 選択の頭（本文の中の位置。LF 区切り）
   * @param memo 行ごとのメモの印（noteLineInfos と同じ）
   * @param images 画像の場所が届いているか（noteLineInfos と同じ。組んだ画面と同じものを渡す）
   * @returns { text, start, end } か null。text が元と同じなら「何もしない（打鍵を止めるだけ）」
   */
  function noteKeyEdit(key, text, start, end, memo, mode, images) {
    if (start !== end || start < 0 || start > text.length) return null;
    const lines = text.split("\n");
    let lineStart = 0;
    let index = 0;
    for (; index < lines.length; index++) {
      if (start <= lineStart + lines[index].length) break;
      lineStart += lines[index].length + 1;
    }
    if (index >= lines.length) return null;
    const infos = noteLineInfos(lines, memo, images);
    const at = {
      text: text,
      lines: lines,
      infos: infos,
      index: index,
      lineStart: lineStart,
      line: lines[index],
      info: infos[index],
      layout: noteLineLayout(lines[index], infos[index], mode),
      caret: start - lineStart,
      mode: mode,
    };
    if (key === "Enter") return noteEnterEdit(at);
    if (key === "Backspace") return noteBackspaceEdit(at);
    if (key === "Delete") return noteDeleteEdit(at);
    return null;
  }

  function noteEdit(text, from, to, insert, caret) {
    return { text: text.slice(0, from) + insert + text.slice(to), start: caret, end: caret };
  }

  /** 頭の記号を外す（Backspace・中身の無い行の Enter） */
  function noteDropHead(at) {
    return noteEdit(at.text, at.lineStart, at.lineStart + at.layout.head, "", at.lineStart);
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
    // 画像の行：下に空の行を足す（画像の字を割らない）
    if (kind === "image") return noteEdit(at.text, lineEnd, lineEnd, "\n", lineEnd + 1);
    // 中身の無い見出し・引用・箇条書き・番号つき：記号を外す（note と同じ。箇条書きから抜ける）
    if (NOTE_HEAD_KINDS[kind] === true && noteVisiblyEmpty(at)) return noteDropHead(at);
    /*
      押した位置を、隠した字の外の境目へ寄せる。中身の頭（開きの記号の直後）なら記号の手前へ、
      中身の尻（閉じの記号の直前）なら記号の後ろへ。そこで割れば、対を割らずに済む
    */
    let k = Math.max(at.caret, layout.head);
    for (let moved = true; moved; ) {
      moved = false;
      for (const range of layout.ranges) {
        if (k === range.start + range.open && k > range.start) { k = range.start; moved = true; }
        if (k === range.end - range.close && k < range.end) { k = range.end; moved = true; }
      }
    }
    // 見えている頭で押した：上に空の行を足す（見出しや箇条書きの印は、この行に残る）
    if (k <= layout.head) {
      return noteEdit(at.text, at.lineStart, at.lineStart, "\n", at.lineStart + 1 + layout.head);
    }
    // 対の途中で割るときは、前で閉じて後ろで開き直す（太字のまま次の行へ続く）
    const inside = layout.ranges.filter(function (range) { return range.start < k && k < range.end; });
    inside.sort(function (a, b) { return a.start - b.start || b.end - a.end; });
    const openers = inside.map(function (range) { return at.line.slice(range.start, range.start + range.open); }).join("");
    const closers = inside.slice().reverse().map(function (range) { return at.line.slice(range.end - range.close, range.end); }).join("");
    let nextHead = "";
    if (kind === "bullet") nextHead = at.line.slice(0, layout.head);
    if (kind === "num") nextHead = noteNextNumber(at.line.slice(0, layout.head));
    const insert = closers + "\n" + nextHead + openers;
    const offset = at.lineStart + k;
    return noteEdit(at.text, offset, offset, insert, offset + insert.length);
  }

  /** 番号つきの次の印（1. → 2. 。区切りの字と前後の空白は書いてあるまま） */
  function noteNextNumber(mark) {
    return mark.replace(/\d+/, function (digits) { return String(Number(digits) + 1); });
  }

  function noteBackspaceEdit(at) {
    const layout = at.layout;
    const kind = at.info.kind;
    // 画像の行：画像を消す（行の字を消し、空の行を残す）
    if (kind === "image") return noteDropHead(at);
    let p = at.caret;
    const around = noteHiddenAround(at, p);
    if (around) p = around.end;
    // 見えている頭（頭の記号の直後。開きの記号だけを挟んでもよい）で押した
    if (NOTE_HEAD_KINDS[kind] === true && p <= layout.head) return noteDropHead(at);
    const from = p;
    p = noteSkipHidden(at, p, -1);
    if (p === from) {
      /*
        中身の尻（閉じの記号の直前）で、消す1字が対の見える中身の最後なら、記号ごと消す。
        ブラウザに任せると、中身だけが消えて「****」が原稿に残る（隠せない記号が字として出る）
      */
      if (p > layout.head) {
        const last = noteDeleteIfEmptied(at, noteCharBefore(at, p), p);
        if (last) return last;
      }
      // 隠した字が関わらない。行の頭で、前が画像の行なら画像を消す（空の行はブラウザに任せる）
      if (p === 0 && at.line !== "" && at.index > 0 && at.infos[at.index - 1].kind === "image") {
        return noteDropLine(at, at.index - 1);
      }
      return null;
    }
    if (p <= layout.head) {
      if (NOTE_HEAD_KINDS[kind] === true && layout.head > 0) return noteDropHead(at);
      // 前の行とつなぐ（前が画像の行なら画像を消す）
      if (at.index === 0) return { text: at.text, start: at.lineStart, end: at.lineStart };
      if (at.infos[at.index - 1].kind === "image") return noteDropLine(at, at.index - 1);
      return noteEdit(at.text, at.lineStart - 1, at.lineStart, "", at.lineStart - 1);
    }
    return noteDeleteVisible(at, noteCharBefore(at, p), p);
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
    if (p === from && at.caret >= layout.head) {
      if (p === at.line.length) return noteJoinNext(at, true);
      // 中身の頭（開きの記号の直後）で、消す1字が対の見える中身の最後なら、記号ごと消す（Backspace と同じ）
      return noteDeleteIfEmptied(at, p, noteCharAfter(at, p));
    }
    if (p >= at.line.length) return noteJoinNext(at, false);
    return noteDeleteVisible(at, p, noteCharAfter(at, p));
  }

  /** 行の尻で Delete：次の行とつなぐ。次の行の頭の記号は外し、次が画像の行なら画像を消す */
  function noteJoinNext(at, browserMay) {
    const lineEnd = at.lineStart + at.line.length;
    if (at.index + 1 >= at.lines.length) {
      return browserMay ? null : { text: at.text, start: lineEnd, end: lineEnd };
    }
    const next = at.infos[at.index + 1];
    if (next.kind === "image") {
      if (at.line === "" && browserMay) return null;
      return noteDropLine(at, at.index + 1, at.lineStart + at.caret);
    }
    const caret = at.lineStart + at.caret;
    if (NOTE_HEAD_KINDS[next.kind] === true && next.head > 0) {
      return noteEdit(at.text, lineEnd, lineEnd + 1 + next.head, "", caret);
    }
    if (browserMay) return null;
    return noteEdit(at.text, lineEnd, lineEnd + 1, "", caret);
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

  /**
   * 見えている字 [q, p) を消す。**対の中身がすべて消えるなら、対の記号ごと消す**
   * （記号だけが残ると、隠せなくなった記号が字として出てくる）
   */
  function noteDeleteVisible(at, q, p) {
    const span = noteGrowDelete(at, q, p);
    const caret = Math.min(at.caret, span.from);
    return noteEdit(at.text, at.lineStart + span.from, at.lineStart + span.to, "", at.lineStart + caret);
  }

  /**
   * 見えている字 [q, p) を消すと対の中身が空になるときだけ、記号ごと消す本文。
   * 空にならないなら null（ブラウザの1字消しのままでよい。打ち心地と取り消しを変えない）
   */
  function noteDeleteIfEmptied(at, q, p) {
    const span = noteGrowDelete(at, q, p);
    if (span.from === q && span.to === p) return null;
    return noteDeleteVisible(at, q, p);
  }

  /** 見えている字 [q, p) を消すとき、中身がすべて消える対の記号まで広げた範囲 */
  function noteGrowDelete(at, q, p) {
    let from = q;
    let to = p;
    const hidden = noteHiddenSpans(at.layout);
    const isHidden = function (i) {
      for (const span of hidden) if (span.start <= i && i < span.end) return true;
      return false;
    };
    for (let grew = true; grew; ) {
      grew = false;
      for (const range of at.layout.ranges) {
        if (range.start >= from && range.end <= to) continue;
        let all = true;
        let any = false;
        for (let i = range.start + range.open; i < range.end - range.close; i++) {
          if (isHidden(i)) continue;
          any = true;
          if (i < from || i >= to) { all = false; break; }
        }
        if (any && all) {
          from = Math.min(from, range.start);
          to = Math.max(to, range.end);
          grew = true;
        }
      }
    }
    return { from: from, to: to };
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
  /** 画像の行の在り処（書いてあるまま） */
  src: string;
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
}

/** 画像の在り処を受けて、画面の場所が届いているかを返す（届いていない画像の行は字を隠さない） */
export type NoteImageShown = (src: string) => boolean;

export interface NoteLineRules {
  noteLineInfos(lines: readonly string[], memo?: readonly unknown[], images?: NoteImageShown): NoteLineInfo[];
  noteInlineRanges(body: string, avoid: ReadonlyArray<{ start: number; end: number }>): NoteInlineRange[];
  noteLineLayout(line: string, info: NoteLineInfo | undefined, mode?: string): NoteLineLayout;
  noteLineSig(line: string, info: NoteLineInfo | undefined, mode?: string): string;
  noteHiddenTexts(line: string, info: NoteLineInfo | undefined, mode?: string): string[];
  noteKeyRoute(
    key: string,
    mods: { shift: boolean; ctrl: boolean; alt: boolean; meta: boolean }
  ): "Enter" | "Backspace" | "Delete" | "stop" | null;
  noteKeyEdit(
    key: "Enter" | "Backspace" | "Delete",
    text: string,
    start: number,
    end: number,
    memo?: readonly unknown[],
    mode?: string,
    images?: NoteImageShown
  ): NoteKeyEdit | null;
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
  "noteInlineRanges",
  "noteLineLayout",
  "noteLineSig",
  "noteHiddenTexts",
  "noteKeyRoute",
  "noteKeyEdit",
  "noteTitleRowOf",
  "notePairsAt",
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
