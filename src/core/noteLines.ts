/**
 * 原稿（note）の面の「見たまま編集」の決まり（作者の決定 2026-12-12。設計書6.69「書く面の見たまま編集」）。
 *
 * 行の種類（見出し・引用・箇条書き・番号つき・画像・区切り線・目次・コードの囲み）と、
 * 文の中の記法（太字 `**…**`・取り消し線 `~~…~~`・段落の中の改行 `<br>`）の見分け、どの字を
 * 隠すか、Enter・Backspace・Delete・段落の中の改行のキーで本文をどう変えるか。
 * **DOM に触らない純関数**で、ここ1か所に置く。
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
import { NOTE_BREAK, NOTE_BREAK_PATTERN } from "./noteBreak";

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

  /**
   * 段落の中の改行（<br>）の範囲（行の中の位置。前から順に）。組み立て・印・キーの3か所で
   * 同じものを使う。コードの囲みの中・メモの行・ルビや傍点の記法の中は字のまま（範囲に入れない）
   */
  function noteBreakRanges(line, info, mode) {
    const kind = info ? info.kind : "text";
    if (NOTE_INLINE_KINDS[kind] !== true || line.indexOf("<") < 0) return [];
    const head = info ? info.head : 0;
    const pattern = new RegExp(NOTE_BREAK_PATTERN, "gi");
    pattern.lastIndex = head;
    const found = [];
    for (let match = pattern.exec(line); match !== null; match = pattern.exec(line)) {
      found.push({ start: match.index, end: match.index + match[0].length });
    }
    if (found.length === 0) return found;
    const chunks = noteChunkRanges(line.slice(head), mode);
    return found.filter(function (range) {
      for (const chunk of chunks) {
        if (chunk.start + head < range.end && chunk.end + head > range.start) return false;
      }
      return true;
    });
  }

  /**
   * 行の見える尻が、段落の中の改行か（後ろに見える字が無い）。画面はその後ろに詰め物の br を置く
   * ——無いと、改行したあとの空の行が見えず、カーソルも置けない
   */
  function noteBreakAtTail(line, info, mode) {
    const breaks = noteBreakRanges(line, info, mode);
    if (breaks.length === 0) return false;
    let at = breaks[breaks.length - 1].end;
    for (const span of noteHiddenSpans(noteLineLayout(line, info, mode))) {
      if (span.start === at) at = span.end;
    }
    return at === line.length;
  }

  /**
   * 段落の中の改行のすぐ後ろ（隠した記号を挟んでもよい）にあるルビ・傍点のかたまりの頭の位置。
   * 画面はこのかたまりを入れ物（nl-lead）で包む——改行の要素と編集できないかたまりが隣り合うと、
   * Chromium はそのあいだにカーソルを置けず、打った字が前の行の尻に入る（2026-12-20 に
   * 画面を出さない Edge で確かめた）
   */
  function noteBreakLeads(line, info, mode) {
    const breaks = noteBreakRanges(line, info, mode);
    if (breaks.length === 0) return [];
    const hidden = noteHiddenSpans(noteLineLayout(line, info, mode));
    const head = info ? info.head : 0;
    const leads = [];
    for (const chunk of noteChunkRanges(line.slice(head), mode)) {
      let k = chunk.start + head;
      for (let h = hidden.length - 1; h >= 0; h--) if (hidden[h].end === k) k = hidden[h].start;
      if (breaks.some(function (span) { return span.end === k; })) leads.push(chunk.start + head);
    }
    return leads;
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
   * 比べて、違えば行を組み直す。飾りの無い行は空文字。
   *
   * 段落の中の改行があれば、その数と、行の尻が改行か（詰め物の br が要るか）と、
   * 改行のすぐ後ろのかたまりの数（入れ物が要るか）を足す。
   * **位置は入れない**——入れると、改行より前で1字打つたびに行を組み直すことになる。
   * 画面の改行の要素の数が合っているかは、組み直しの側（noteRefreshRows）が別に見る
   */
  function noteLineSig(line, info, mode) {
    const layout = noteLineLayout(line, info, mode);
    const breaks = noteBreakRanges(line, info, mode);
    const kind = info ? info.kind : "text";
    if (noteIsPlainKind(kind) && layout.ranges.length === 0 && breaks.length === 0) return "";
    const sig = [
      kind,
      layout.head,
      info ? info.num : "",
      info ? info.src : "",
      layout.ranges.map(function (range) { return [range.start, range.end, range.kind]; }),
    ];
    if (breaks.length > 0) {
      sig.push([breaks.length, noteBreakAtTail(line, info, mode), noteBreakLeads(line, info, mode).length]);
    }
    return JSON.stringify(sig);
  }

  /** 隠す字（前から順に）。画面は、隠した入れ物の中身がこれと同じかで、字が紛れ込んでいないかを見る */
  function noteHiddenTexts(line, info, mode) {
    return noteHiddenSpans(noteLineLayout(line, info, mode)).map(function (span) {
      return line.slice(span.start, span.end);
    });
  }

  /* ── Enter・Backspace・Delete（本文と選択から、新しい本文と選択を作る） ── */

  /**
   * 打鍵の振り分け。"Enter"・"Backspace"・"Delete"・"Break" は noteKeyEdit へ回し、
   * null はブラウザに任せる。
   *
   * **Shift+Enter・Ctrl+Enter・Cmd+Enter は "Break"（段落の中の改行）**（作者の頼み 2026-12-20。
   * それまで Shift+Enter は、行の中の改行が原稿の形に無いとして止めていた）。本文には行の中の
   * <br> の字で入れ、行は増やさない（1行＝1段落のまま）。ブラウザには任せない——任せると
   * 行の中に素の br が入り、見えている行の数と本文の行の数が合わなくなる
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
   * 関わるとき（段落の中の改行に隣るときも）だけ、ここで本文を作り、打った字と同じ道で送る。
   * 選んだ範囲は、段落の中の改行のそばでブラウザに任せられないときだけ扱う（noteRangeEdit）。ほかは null。
   * "Break" はどの範囲も扱い、null を返さない。
   *
   * @param key "Enter"・"Backspace"・"Delete"・"Break"（段落の中の改行。noteBreakEdit）
   * @param start 選択の頭（本文の中の位置。LF 区切り）
   * @param memo 行ごとのメモの印（noteLineInfos と同じ）
   * @param images 画像の場所が届いているか（noteLineInfos と同じ。組んだ画面と同じものを渡す）
   * @returns { text, start, end } か null。text が元と同じなら「何もしない（打鍵を止めるだけ）」。
   *   "Break" で入れられなかったときは、元の本文と選択に refused（理由の印）が付く
   */
  function noteKeyEdit(key, text, start, end, memo, mode, images) {
    if (key === "Break") return noteBreakEdit(text, start, end, memo, mode, images);
    // 範囲の上の Enter は、消したあとのメモの印が要るので noteRangeEnterEdit で作る
    if (start !== end) return key === "Enter" ? null : noteRangeEdit(text, start, end, "", memo, mode, images);
    const at = noteKeyAt(text, start, memo, mode, images);
    if (at === null) return null;
    if (key === "Enter") return noteEnterEdit(at);
    if (key === "Backspace") return noteBackspaceEdit(at);
    if (key === "Delete") return noteDeleteEdit(at);
    return null;
  }

  /** 行の [q, p) を消すと、段落の中の改行のすぐ後ろのかたまりが増えるか */
  function noteLeadsGrow(line, info, mode, q, p) {
    const next = line.slice(0, q) + line.slice(p);
    return noteBreakLeads(next, info, mode).length > noteBreakLeads(line, info, mode).length;
  }

  /**
   * 選んだ範囲を消して insert に置き換える本文。**段落の中の改行のそばで、ブラウザに任せると
   * ずれる範囲だけ**作る（ほかは null。2026-12-20 に画面を出さない Edge で確かめた）：
   *
   * - 改行のある行を、行をまたいで選んだとき：2つの行をつなぐとき、後ろの行の残りが改行で
   *   始まると、ブラウザはその改行を詰め物とみなして消し、行を割ったまま残す
   * - 1行の中で、消すと改行のすぐ後ろがルビ・傍点になるとき：カーソルが改行の手前へ移り、
   *   打った字が前の行の尻に入る
   *
   * 消すのは範囲の字そのまま（ブラウザが DOM を消したのと同じ字。隠した記号も範囲に入っていれば消える）
   */
  function noteRangeEdit(text, start, end, insert, memo, mode, images) {
    if (start < 0 || start >= end || end > text.length || text.indexOf("<") < 0) return null;
    const lines = text.split("\n");
    const infos = noteLineInfos(lines, memo, images);
    if (text.slice(start, end).indexOf("\n") < 0) {
      const at = noteKeyAt(text, start, memo, mode, images);
      const q = at.caret;
      return noteLeadsGrow(at.line, at.info, mode, q, q + end - start)
        ? noteEdit(text, start, end, insert, start + insert.length)
        : null;
    }
    let from = 0;
    let found = false;
    for (let i = 0; i < lines.length && from <= end; i++) {
      const tail = from + lines[i].length;
      if (tail >= start && noteBreakRanges(lines[i], infos[i], mode).length > 0) found = true;
      from = tail + 1;
    }
    return found ? noteEdit(text, start, end, insert, start + insert.length) : null;
  }

  /**
   * 選んだ範囲の上の Enter（noteRangeEdit が扱う範囲だけ。ほかは null）：範囲を消し、その所で
   * ふつうに Enter を押したのと同じに割る。**メモの印は消したあとの本文で取り直す**
   * ——消す前の印のままだと行がずれ、囲みのメモの中の「## 」を見出しと読んで記号を外してしまう
   * @param memoOf 本文の行の並びから、行ごとのメモの印を返す関数
   */
  function noteRangeEnterEdit(text, start, end, memoOf, mode, images) {
    const cut = noteRangeEdit(text, start, end, "", memoOf(text.split("\n")), mode, images);
    if (cut === null) return null;
    const split = noteKeyEdit("Enter", cut.text, cut.start, cut.end, memoOf(cut.text.split("\n")), mode, images);
    return split !== null ? split : noteEdit(cut.text, cut.start, cut.end, "\n", cut.start + 1);
  }

  /** 押した位置のまわり（行・種類・隠す字・改行）。本文の外なら null */
  function noteKeyAt(text, start, memo, mode, images) {
    if (start < 0 || start > text.length) return null;
    const lines = text.split("\n");
    let lineStart = 0;
    let index = 0;
    for (; index < lines.length; index++) {
      if (start <= lineStart + lines[index].length) break;
      lineStart += lines[index].length + 1;
    }
    if (index >= lines.length) return null;
    const infos = noteLineInfos(lines, memo, images);
    return {
      text: text,
      lines: lines,
      infos: infos,
      index: index,
      lineStart: lineStart,
      line: lines[index],
      info: infos[index],
      layout: noteLineLayout(lines[index], infos[index], mode),
      breaks: noteBreakRanges(lines[index], infos[index], mode),
      caret: start - lineStart,
      mode: mode,
    };
  }

  /**
   * 段落の中の改行を入れる（Shift+Enter・Ctrl+Enter・Cmd+Enter）。本文の行は増やさず、
   * カーソルの所に <br> の字を入れる。
   *
   * - 隠した記号・ルビのかたまり・すでにある改行の中には割り込まない（外の境目へ寄せる）。
   *   太字の途中なら太字の中、中身の頭と尻なら記号の外（段落を割る Enter と同じ寄せ方）
   * - 選んだ範囲は消して置き換える。**消すのは見えている字だけ**で、対の片側だけが範囲に
   *   掛かるときは、残る側の記号を残す。中身がすべて消える対は記号ごと消す
   * - 断る（本文も選択も変えない）のは3つ："line" 改行を置けない行（画像・区切り線・目次・
   *   コードの囲みと中・メモ・表）／"lines" 行をまたぐ範囲／"marks" 消すと残った記号が
   *   太字として読めなくなる範囲（字として出てくるので、入れずに断る）
   */
  function noteBreakEdit(text, start, end, memo, mode, images) {
    const refuse = function (why) {
      return { text: text, start: start, end: end, refused: why };
    };
    const at = noteKeyAt(text, start, memo, mode, images);
    if (at === null || end < start || end > at.lineStart + at.line.length) return refuse("lines");
    const line = at.line;
    const layout = at.layout;
    if (NOTE_INLINE_KINDS[at.info.kind] !== true) return refuse("line");
    // 表と、場所の届いていない画像の行は種類の上ではふつうの行なので、字の形で見る
    if (at.info.kind === "text" && (NOTE_RE.tableRow.test(line) || NOTE_RE.imageLine.test(line))) {
      return refuse("line");
    }
    const whole = noteChunkRanges(line, mode).concat(at.breaks);
    // 範囲の中へ食い込んだ位置を、端へ寄せる（toEnd なら尻、でなければ頭）
    const snap = function (offset, spans, toEnd) {
      for (const span of spans) {
        if (span.start < offset && offset < span.end) return toEnd ? span.end : span.start;
      }
      return offset;
    };
    const hidden = noteHiddenSpans(layout);
    const picked = start < end;
    let from = snap(snap(Math.max(start - at.lineStart, layout.head), whole, !picked), hidden, true);
    let to = snap(snap(Math.max(end - at.lineStart, layout.head), whole, true), hidden, false);
    let closers = "";
    let openers = "";
    let rest = layout.ranges.length;
    if (picked && from < to) {
      const grown = noteGrowDelete(at, from, to);
      from = grown.from;
      to = grown.to;
      const inner = [];
      const outer = [];
      for (const range of layout.ranges) {
        if (range.start >= from && range.end <= to) { rest -= 1; continue; }
        // 閉じの記号だけが範囲に入る対：前の側に残るので、改行の前で閉じる
        if (range.end - range.close >= from && range.end <= to) inner.push(range);
        // 開きの記号だけが範囲に入る対：後ろの側に残るので、改行の後ろで開く
        if (range.start >= from && range.start + range.open <= to) outer.push(range);
      }
      inner.sort(function (a, b) { return a.end - b.end; });
      outer.sort(function (a, b) { return a.start - b.start; });
      closers = inner.map(function (range) { return line.slice(range.end - range.close, range.end); }).join("");
      openers = outer.map(function (range) { return line.slice(range.start, range.start + range.open); }).join("");
    } else {
      from = noteOuterEdge(layout, from);
      to = from;
    }
    const insert = closers + NOTE_BREAK + openers;
    const next = line.slice(0, from) + insert + line.slice(to);
    if (noteLineLayout(next, at.info, mode).ranges.length !== rest) return refuse("marks");
    const caret = at.lineStart + from + closers.length + NOTE_BREAK.length;
    return noteEdit(text, at.lineStart + from, at.lineStart + to, insert, caret);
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
    // 隠した字も段落の中の改行も無い行は、今までどおりブラウザに任せる。改行のある行は、決まりは
    // 同じまま自前で割る（ブラウザに割らせると、改行の要素を写したり詰め物と取り違えたりしうる）
    if (layout.head === 0 && layout.ranges.length === 0 && at.breaks.length === 0) return null;
    const kind = at.info.kind;
    const lineEnd = at.lineStart + at.line.length;
    // 画像の行：下に空の行を足す（画像の字を割らない）
    if (kind === "image") return noteEdit(at.text, lineEnd, lineEnd, "\n", lineEnd + 1);
    // 中身の無い見出し・引用・箇条書き・番号つき：記号を外す（note と同じ。箇条書きから抜ける）
    if (NOTE_HEAD_KINDS[kind] === true && noteVisiblyEmpty(at)) return noteDropHead(at);
    // 押した位置を、隠した字の外の境目へ寄せる（改行の字の途中なら、その後ろへ）
    const k = noteOuterEdge(layout, noteOutOfBreak(at, Math.max(at.caret, layout.head), 1));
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

  /** 段落の中の改行の字の途中なら、外へ出す（step が 1 なら後ろ、-1 なら手前）。半端に割らない・消さない */
  function noteOutOfBreak(at, offset, step) {
    for (const span of at.breaks) {
      if (span.start < offset && offset < span.end) return step > 0 ? span.end : span.start;
    }
    return offset;
  }

  /**
   * 消す1字 [q, p) を自前で消すか（段落の中の改行が関わるときだけ）。
   *
   * - 改行そのもの：まるごと消す（ブラウザは詰め物の br のほうを消すことがある）
   * - 改行のある行の、ルビ・傍点のかたまり：改行のすぐ後ろのかたまりをブラウザに消させると、
   *   改行まで一緒に消えるか、何も消えない（2026-12-20 に画面を出さない Edge で確かめた）
   * - 消すと、改行のすぐ後ろがかたまりになる字：ブラウザはカーソルを改行の手前へ移してしまう
   */
  function noteDeletesByHand(at, q, p) {
    if (at.breaks.length === 0) return false;
    if (noteLeadsGrow(at.line, at.info, at.mode, q, p)) return true;
    return noteChunkRanges(at.line, at.mode).concat(at.breaks).some(function (span) {
      return span.start === q && span.end === p;
    });
  }

  function noteBackspaceEdit(at) {
    const layout = at.layout;
    const kind = at.info.kind;
    // 画像の行：画像を消す（行の字を消し、空の行を残す）
    if (kind === "image") return noteDropHead(at);
    let p = noteOutOfBreak(at, at.caret, 1);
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
        const q = noteCharBefore(at, p);
        const last = noteDeleteIfEmptied(at, q, p);
        if (last) return last;
        if (noteDeletesByHand(at, q, p)) return noteDeleteVisible(at, q, p);
      }
      // 隠した字が関わらない。行の頭で、前が画像の行なら画像を消す（空の行はブラウザに任せる）
      if (p === 0 && at.line !== "" && at.index > 0 && at.infos[at.index - 1].kind === "image") {
        return noteDropLine(at, at.index - 1);
      }
      // 行の頭で、この行か前の行に段落の中の改行がある：自前でつなぐ（詰め物と一緒に改行が消えないように）
      if (p === 0 && at.index > 0 && (at.breaks.length > 0 || noteRowHasBreak(at, at.index - 1))) {
        return noteEdit(at.text, at.lineStart - 1, at.lineStart, "", at.lineStart - 1);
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
    let p = noteOutOfBreak(at, Math.max(at.caret, layout.head), -1);
    const around = noteHiddenAround(at, p);
    if (around) p = around.start;
    const from = p;
    p = noteSkipHidden(at, p, 1);
    if (p === from && at.caret >= layout.head) {
      if (p === at.line.length) return noteJoinNext(at, true);
      // 中身の頭（開きの記号の直後）で、消す1字が対の見える中身の最後なら、記号ごと消す（Backspace と同じ）
      const q = noteCharAfter(at, p);
      const last = noteDeleteIfEmptied(at, p, q);
      if (last) return last;
      return noteDeletesByHand(at, p, q) ? noteDeleteVisible(at, p, q) : null;
    }
    if (p >= at.line.length) return noteJoinNext(at, false);
    return noteDeleteVisible(at, p, noteCharAfter(at, p));
  }

  /** 行の尻で Delete：次の行とつなぐ。次の行の頭の記号は外し、次が画像の行なら画像を消す */
  function noteJoinNext(at, browserMay) {
    const lineEnd = at.lineStart + at.line.length;
    if (at.index + 1 >= at.lines.length) {
      return browserMay && at.breaks.length === 0 ? null : { text: at.text, start: lineEnd, end: lineEnd };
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
    if (browserMay && at.breaks.length === 0 && !noteRowHasBreak(at, at.index + 1)) return null;
    return noteEdit(at.text, lineEnd, lineEnd + 1, "", caret);
  }

  /** その行に段落の中の改行があるか */
  function noteRowHasBreak(at, which) {
    return noteBreakRanges(at.lines[which], at.infos[which], at.mode).length > 0;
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

  /** p の手前の1字の頭（サロゲートの対・ルビ・傍点のかたまり・段落の中の改行はまとめて） */
  function noteCharBefore(at, p) {
    let q = p - 1;
    const code = at.line.charCodeAt(q);
    if (q > 0 && code >= 0xdc00 && code <= 0xdfff) {
      const lead = at.line.charCodeAt(q - 1);
      if (lead >= 0xd800 && lead <= 0xdbff) q -= 1;
    }
    for (const chunk of noteChunkRanges(at.line, at.mode).concat(at.breaks)) {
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
    for (const chunk of noteChunkRanges(at.line, at.mode).concat(at.breaks)) {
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
  ";\n  const NOTE_BREAK = " +
  JSON.stringify(NOTE_BREAK) +
  ";\n  const NOTE_BREAK_PATTERN = " +
  JSON.stringify(NOTE_BREAK_PATTERN) +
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

/** 段落の中の改行を断った理由（"line" 置けない行・"lines" 行をまたぐ範囲・"marks" 記号が対でなくなる範囲） */
export type NoteBreakRefusal = "line" | "lines" | "marks";

export interface NoteKeyEdit {
  text: string;
  start: number;
  end: number;
  /** "Break" を断ったときだけ付く（text・start・end は元のまま） */
  refused?: NoteBreakRefusal;
}

/** 画像の在り処を受けて、画面の場所が届いているかを返す（届いていない画像の行は字を隠さない） */
export type NoteImageShown = (src: string) => boolean;

export interface NoteLineRules {
  noteLineInfos(lines: readonly string[], memo?: readonly unknown[], images?: NoteImageShown): NoteLineInfo[];
  noteInlineRanges(body: string, avoid: ReadonlyArray<{ start: number; end: number }>): NoteInlineRange[];
  noteLineLayout(line: string, info: NoteLineInfo | undefined, mode?: string): NoteLineLayout;
  noteLineSig(line: string, info: NoteLineInfo | undefined, mode?: string): string;
  noteHiddenTexts(line: string, info: NoteLineInfo | undefined, mode?: string): string[];
  /** 段落の中の改行（`<br>`）の範囲。囲みの中・メモの行・ルビの中は入らない */
  noteBreakRanges(
    line: string,
    info: NoteLineInfo | undefined,
    mode?: string
  ): Array<{ start: number; end: number }>;
  /** 行の見える尻が段落の中の改行か（画面はその後ろに詰め物の br を置く） */
  noteBreakAtTail(line: string, info: NoteLineInfo | undefined, mode?: string): boolean;
  /** 段落の中の改行のすぐ後ろにあるルビ・傍点の頭の位置（画面は入れ物 nl-lead で包む） */
  noteBreakLeads(line: string, info: NoteLineInfo | undefined, mode?: string): number[];
  /** 段落の中の改行のそばの範囲を、消して置き換える本文。ブラウザに任せてよいなら null */
  noteRangeEdit(
    text: string,
    start: number,
    end: number,
    insert: string,
    memo?: readonly unknown[],
    mode?: string,
    images?: NoteImageShown
  ): NoteKeyEdit | null;
  /** 上の範囲の上で Enter を押したときの本文（消してから割る）。ブラウザに任せてよいなら null */
  noteRangeEnterEdit(
    text: string,
    start: number,
    end: number,
    memoOf: (lines: readonly string[]) => readonly unknown[],
    mode?: string,
    images?: NoteImageShown
  ): NoteKeyEdit | null;
  noteKeyRoute(
    key: string,
    mods: { shift: boolean; ctrl: boolean; alt: boolean; meta: boolean }
  ): "Enter" | "Backspace" | "Delete" | "Break" | null;
  noteKeyEdit(
    key: "Enter" | "Backspace" | "Delete" | "Break",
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
  "noteBreakRanges",
  "noteBreakAtTail",
  "noteBreakLeads",
  "noteRangeEdit",
  "noteRangeEnterEdit",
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
