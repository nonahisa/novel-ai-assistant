/**
 * 書式つきの貼り付け：html を原稿（note）の記法へ直す（作者の決定 2026-12-20。設計書6.69
 * 「書式つきの貼り付け」）。**DOM を使わず、文字列を頭から1回だけ読む純関数。**
 *
 * 直した字を読むのは `noteMarkdown.ts` の `parseNoteBlocks` と `noteEnvelope.ts` の `buildNoteHtml`。
 * 段落の中の改行はただの改行、段落の間は空行1つ、項目の中の改行は半角の空白2つの続き
 * （「改行の形」）。html → 記法 → html が同じ形に戻ることを試験で見張る。
 *
 * ## 正は文字列のほう（`noteLines.ts` と同じ置き方）
 *
 * 原稿エディターの画面は note の面の印があるときだけこの文字列を埋め、TypeScript からは
 * `noteHtmlToMarkdown()` が同じ文字列で関数を作る。モバイル版は `NOTE_HTML_RULE_NAMES` の並びで
 * 普通のモジュールへ書き出せる。埋める先がテンプレートリテラルなので、バッククォートも、
 * ドル記号と波かっこの並びも置かない。
 *
 * ## 読み方
 *
 * - 字は「太字・取り消し線・リンクの旗の付いた並び」で持ち、行ごとに最後に記号へ直す。隣り合う太字・
 *   中身の無い太字・両端の空白・食い違ったタグ（`<b><s></b></s>`）を、記号の組み替えで追わずに済む
 * - 壊れた html・とても深い入れ子でも止まらない：再帰しない。閉じは名前ごとの控えから引く。
 *   先に相手（`>`・引用符・`-->`）が無いと分かったら覚えて、同じ所を何度も読み直さない
 * - 記法として読まれてしまう本文（段落の頭の `- ` など）は直さない（逃がす書き方が原稿に無い）
 */

const BODY = String.raw`
  /* ── 書式つきの貼り付け：html を記法へ（定義は core/noteHtmlToMarkdown.ts。設計書6.69） ── */

  /** これより長い html は読まない（呼ぶ側が字だけを貼る） */
  const NOTE_HTML_MAX = 2000000;
  /** 入れ子の箇条書きの、いちばん深い段（いちばん外が 0。原稿の側で読むのは5段まで。core/noteLines.ts の NOTE_LIST_DEPTH_MAX） */
  const NOTE_HTML_DEPTH_MAX = 4;

  const NOTE_HTML_ENTITIES = {
    amp: 38, lt: 60, gt: 62, quot: 34, apos: 39, nbsp: 160, iexcl: 161, cent: 162, pound: 163, yen: 165,
    sect: 167, copy: 169, laquo: 171, reg: 174, deg: 176, plusmn: 177, para: 182, middot: 183, raquo: 187,
    frac12: 189, times: 215, divide: 247, ensp: 8194, emsp: 8195, thinsp: 8201, ndash: 8211, mdash: 8212,
    lsquo: 8216, rsquo: 8217, ldquo: 8220, rdquo: 8221, dagger: 8224, bull: 8226, hellip: 8230, permil: 8240,
    prime: 8242, euro: 8364, trade: 8482, larr: 8592, uarr: 8593, rarr: 8594, darr: 8595, hearts: 9829,
  };

  /** 実体参照を戻す。1度しかほどかない。知らない名前・字にならない番号はそのまま */
  function noteHtmlDecode(text) {
    if (text.indexOf("&") < 0) return text;
    return text.replace(/&(?:#[xX]([0-9a-fA-F]{1,6})|#(\d{1,7})|([a-zA-Z][a-zA-Z0-9]{1,30}));/g, function (whole, hex, dec, name) {
      const known = name !== undefined && Object.prototype.hasOwnProperty.call(NOTE_HTML_ENTITIES, name);
      if (name !== undefined) return known ? String.fromCharCode(NOTE_HTML_ENTITIES[name]) : whole;
      const code = hex !== undefined ? parseInt(hex, 16) : parseInt(dec, 10);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole;
      return String.fromCodePoint(code);
    });
  }

  /** 原稿へ入れない字（タブと改行のほかの制御文字）。番号から作る（生の制御文字を置かない） */
  const NOTE_HTML_CONTROL = new RegExp(
    "[" + [[0, 8], [11, 12], [14, 31], [127, 127]].map(function (pair) {
      return String.fromCharCode(pair[0]) + "-" + String.fromCharCode(pair[1]);
    }).join("") + "]",
    "g"
  );

  /** 中身ごと捨てる、中をタグとして読まない物 */
  const NOTE_HTML_RAW = { script: 1, style: 1, title: 1, textarea: 1, iframe: 1, noembed: 1, noframes: 1, xmp: 1 };
  /** 中身ごと捨てる物（中はタグとして読む） */
  const NOTE_HTML_DROP = {
    svg: 1, math: 1, object: 1, video: 1, audio: 1, canvas: 1, select: 1, button: 1, datalist: 1, template: 1,
    noscript: 1, map: 1, xml: 1, rp: 1, rtc: 1,
  };
  /** 入れられない物（埋め込み） */
  const NOTE_HTML_EMBED = { iframe: 1, embed: 1, object: 1, video: 1, audio: 1 };
  const NOTE_HTML_VOID = {
    area: 1, base: 1, br: 1, col: 1, embed: 1, hr: 1, img: 1, input: 1, link: 1, meta: 1, param: 1, source: 1,
    track: 1, wbr: 1,
  };
  /** 段落として読む物（前後に空行）。ほかのかたまり（div など）は、1つが1行 */
  const NOTE_HTML_PARA = { p: 1, figcaption: 1, dt: 1, dd: 1, address: 1 };
  const NOTE_HTML_BLOCK = {
    p: 1, figcaption: 1, dt: 1, dd: 1, address: 1, article: 1, aside: 1, blockquote: 1, body: 1, center: 1,
    details: 1, dialog: 1, dir: 1, div: 1, dl: 1, fieldset: 1, figure: 1, footer: 1, form: 1, h1: 1, h2: 1, h3: 1,
    h4: 1, h5: 1, h6: 1, header: 1, hgroup: 1, html: 1, legend: 1, li: 1, main: 1, menu: 1, nav: 1, ol: 1, pre: 1,
    section: 1, summary: 1, table: 1, tbody: 1, tfoot: 1, thead: 1, tr: 1, td: 1, th: 1, caption: 1, ul: 1,
  };

  /** 直せない物の名前。gone は字も残らない物 */
  const NOTE_HTML_LOST = {
    table: { name: "表" }, heading: { name: "見出し" }, list: { name: "箇条書き" }, quote: { name: "引用" },
    bold: { name: "太字" }, strike: { name: "取り消し線" }, italic: { name: "斜体" }, underline: { name: "下線" },
    link: { name: "リンク" }, ruby: { name: "ルビ" },
    image: { name: "画像", gone: true }, embed: { name: "埋め込み", gone: true },
  };

  /** 記法に直せなかった物の知らせ（無ければ空文字） */
  function noteHtmlLostNotice(lost) {
    const names = function (gone) {
      return lost.filter(function (one) { return (NOTE_HTML_LOST[one.kind].gone === true) === gone; })
        .map(function (one) { return one.name; }).join("・");
    };
    const kept = names(false);
    const gone = names(true);
    return [kept ? kept + "は文字だけにしました" : "", gone ? gone + "は入れていません" : ""]
      .filter(function (text) { return text !== ""; }).join("。");
  }

  /** 和文の字か（行の途中の改行は、両側が和文なら空白にしない。Word は文の途中で折り返して書き出す） */
  function noteHtmlIsWide(char) {
    return /[\u2014\u2025\u2026\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(char);
  }

  /** タグの属性（名前は小文字。値は実体参照を戻す前） */
  function noteHtmlAttrs(raw) {
    const out = {};
    if (raw.indexOf("=") < 0) return out;
    const pattern = /([^\s=\/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    for (let match = pattern.exec(raw); match !== null; match = pattern.exec(raw)) {
      const name = match[1].toLowerCase();
      const value = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4];
      if (value !== undefined && !Object.prototype.hasOwnProperty.call(out, name)) out[name] = value;
    }
    return out;
  }

  /** 飾りの指定に取り消し線があるか（指定ごとに切ってから見る。長い指定を何度も読み直さない） */
  function noteHtmlIsStruck(style) {
    return style.split(";").some(function (one) {
      return /^\s*text-decoration/i.test(one) && /line-through/i.test(one);
    });
  }

  /**
   * html を頭から1回だけ読み、字・開き・閉じ・コメントを順に渡す。sink.comment が true を返したら止める
   */
  function noteHtmlScan(html, sink) {
    const size = html.length;
    // 先に相手が無いと分かった物（何度も末尾まで探し直さない）
    let noQuotes = false;
    let noCommentEnd = false;
    const tagEnd = function (from) {
      if (!noQuotes) {
        let quote = 0;
        let afterEqual = false;
        for (let i = from; i < size; i++) {
          const code = html.charCodeAt(i);
          if (quote !== 0) {
            if (code === quote) quote = 0;
            continue;
          }
          if (code === 62) return i;
          if (afterEqual && (code === 34 || code === 39)) quote = code;
          if (code === 61) afterEqual = true;
          else if (code > 32) afterEqual = false;
        }
        noQuotes = true;
      }
      return html.indexOf(">", from);
    };
    let at = 0;
    while (at < size) {
      let lt = html.indexOf("<", at);
      // タグの頭でない < は字として読む
      while (lt >= 0 && !/^(?:[a-zA-Z!?]|\/[a-zA-Z>])/.test(html.substr(lt + 1, 2))) lt = html.indexOf("<", lt + 1);
      if (lt < 0) {
        sink.text(html.slice(at));
        return;
      }
      if (lt > at) sink.text(html.slice(at, lt));
      if (html.substr(lt, 4) === "<!--" && !noCommentEnd) {
        const end = html.indexOf("-->", lt + 4);
        if (end >= 0) {
          if (sink.comment(html.slice(lt + 4, end)) === true) return;
          at = end + 3;
          continue;
        }
        noCommentEnd = true;
      }
      // 閉じの無いコメントは、頭の印だけを飛ばす（後ろの字を落とさない）
      if (html.substr(lt, 4) === "<!--") {
        at = lt + 4;
        continue;
      }
      const mark = html[lt + 1];
      if (mark === "!" || mark === "?") {
        const end = html.indexOf(">", lt);
        at = end < 0 ? size : end + 1;
        continue;
      }
      const closing = mark === "/";
      const head = /^[a-zA-Z][a-zA-Z0-9:_-]{0,40}/.exec(html.substr(lt + (closing ? 2 : 1), 41));
      const name = head ? head[0].toLowerCase() : "";
      const end = tagEnd(lt + 1);
      // 尻が切れたタグ：字にせず捨てる
      if (end < 0) return;
      at = end + 1;
      if (name === "") continue;
      if (closing) {
        sink.close(name);
        continue;
      }
      const raw = html.slice(lt + 1 + name.length, end);
      const selfClosed = raw[raw.length - 1] === "/" && (raw.length === 1 || /[\s"']/.test(raw[raw.length - 2]));
      sink.open(name, noteHtmlAttrs(raw), selfClosed);
      if (NOTE_HTML_RAW[name] === 1 && !selfClosed) {
        const close = new RegExp("</" + name + "(?=[\\s/>])", "gi");
        close.lastIndex = at;
        const found = close.exec(html);
        at = found ? found.index : size;
      }
    }
  }

  /**
   * html を、記法の行へ直す。
   * @param plain 真なら記法も行の印も付けず、1行の字にする（題の行へ貼るとき）
   * @returns { text, lost }。lost は { kind, name, count } の並び
   */
  function noteHtmlRead(html, plain) {
    if (typeof html !== "string" || html.length > NOTE_HTML_MAX) return { text: "", lost: [] };
    const lostCount = {};
    const lose = function (kind) { lostCount[kind] = (lostCount[kind] || 0) + 1; };

    /* ── いまいる所 ── */

    /** 写した範囲の印があれば、その中の字だけを読む（外のタグは、どの中にいるかを知るのに使う） */
    let on = html.indexOf("<!--StartFragment") < 0;
    const stack = [];
    const byName = Object.create(null);
    let drop = 0;
    let bold = 0;
    let strike = 0;
    let googleDocs = 0;
    let paras = 0;
    let table = 0;
    let tableBlock = null;
    /** 引用の番号（外なら 0） */
    let quote = 0;
    let seq = 0;
    let markerDrop = 0;
    let pre = null;
    let ruby = null;
    const links = [];
    const spaces = [];
    const lists = [];
    const items = [];
    const heads = [];
    // 引用の入った figure と、その下の説明（出典）の中
    const figures = [];
    const sources = [];
    /** 字が入ったら「字だけにした」と数える物 */
    let weak = [];
    /** 出したかたまりの数（中身の無い段落を見分ける） */
    let made = 0;
    const blocks = [];

    const live = function (list) {
      while (list.length > 0 && list[list.length - 1].dead === true) list.pop();
      return list.length > 0 ? list[list.length - 1] : null;
    };

    /* ── 字の並び ── */

    const newRuns = function () { return { lines: [[]], space: null, last: "", used: false }; };
    let cur = newRuns();

    const pushRun = function (text, style, atom) {
      const line = cur.lines[cur.lines.length - 1];
      const before = line.length > 0 ? line[line.length - 1] : null;
      cur.used = true;
      if (before && !before.atom && !atom && before.b === style.b && before.s === style.s && before.link === style.link) {
        before.t += text;
      } else {
        line.push({ t: text, b: style.b, s: style.s, link: style.link, atom: atom === true });
      }
    };
    const styleNow = function () { return { b: bold > 0, s: strike > 0, link: live(links) }; };
    const lineEmpty = function () { return cur.lines[cur.lines.length - 1].length === 0; };

    const put = function (text, atom) {
      if (cur.space !== null && !lineEmpty()) {
        const joined = cur.space.wrapped && noteHtmlIsWide(cur.last) && noteHtmlIsWide(atom ? "\u3042" : text[0]);
        if (!joined) pushRun(" ", cur.space.style, false);
      }
      cur.space = null;
      const style = styleNow();
      if (style.link !== null && style.link.href === "" && !style.link.counted) {
        style.link.counted = true;
        lose("link");
      }
      if (weak.length > 0) {
        for (const one of weak) if (one.dead !== true) lose(one.kind);
        weak = [];
      }
      pushRun(text, style, atom);
      cur.last = atom ? "\u3042" : text[text.length - 1];
    };
    const space = function (wrapped) {
      if (lineEmpty()) return;
      if (cur.space === null) cur.space = { wrapped: wrapped, style: styleNow() };
      else if (!wrapped) cur.space.wrapped = false;
    };
    const newline = function () {
      if (table > 0) {
        space(false);
        return;
      }
      cur.lines.push([]);
      cur.space = null;
      cur.used = true;
    };

    const addText = function (text) {
      const keep = live(spaces);
      if (keep !== null && keep.on) {
        // タグの間の字下げ（改行を含む空白だけの字）は読まない
        if (lineEmpty() && text.indexOf("\n") >= 0 && text.trim() === "") return;
        text.split("\n").forEach(function (row, i) {
          if (i > 0) newline();
          if (row !== "") put(row, false);
        });
        return;
      }
      const pattern = /[ \t\n]+/g;
      let from = 0;
      for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        if (match.index > from) put(text.slice(from, match.index), false);
        space(match[0].indexOf("\n") >= 0);
        from = match.index + match[0].length;
      }
      if (from < text.length) put(text.slice(from), false);
    };

    /* ── 行を記法の字へ ── */

    const wrap = function (text, before, after, mark, kind) {
      const lead = text.length - text.trimStart().length;
      if (lead === text.length) return text;
      const tail = text.trimEnd().length;
      const core = text.slice(lead, tail);
      // 中や隣に同じ記号があると対として読めず、記号が字として出る
      if (core.indexOf(mark[0]) >= 0 || (lead === 0 && before === mark[0]) || (tail === text.length && after === mark[0])) {
        lose(kind);
        return text;
      }
      return text.slice(0, lead) + mark + core + mark + text.slice(tail);
    };
    const marked = function (parts, key, mark, kind, inner) {
      const out = [];
      let last = "";
      for (let i = 0; i < parts.length; ) {
        let j = i + 1;
        while (j < parts.length && parts[j][key] === parts[i][key]) j++;
        let text = inner(parts.slice(i, j));
        if (parts[i][key]) text = wrap(text, last, j < parts.length ? parts[j].t[0] : "", mark, kind);
        out.push(text);
        if (text !== "") last = text[text.length - 1];
        i = j;
      }
      return out.join("");
    };
    const joined = function (parts) { return parts.map(function (part) { return part.t; }).join(""); };
    const styled = function (parts) {
      if (plain) return joined(parts);
      return marked(parts, "b", "**", "bold", function (some) {
        return marked(some, "s", "~~", "strike", joined);
      });
    };
    /** リンクの行き先。括弧・空白や、記法の記号として読まれる字を % の形へ */
    const encodeHref = function (href) {
      return href.replace(/[\s()*<>"{}|\\^\[\]\u0060《》｜]|__|~~/g, function (chars) {
        return Array.from(chars).map(function (char) {
          return char.charCodeAt(0) < 128
            ? "%" + ("0" + char.charCodeAt(0).toString(16).toUpperCase()).slice(-2)
            : encodeURIComponent(char);
        }).join("");
      });
    };
    const linkPart = function (runs) {
      const href = runs[0].link.href;
      const every = function (key) { return runs.every(function (run) { return run[key]; }); };
      const allBold = every("b");
      const allStrike = every("s");
      const raw = joined(runs).replace(/\u00a0/g, " ");
      const name = raw.trim();
      if (name === "" || plain) return { t: raw, b: allBold, s: allStrike };
      const lead = raw.slice(0, raw.length - raw.trimStart().length);
      const tail = raw.slice(raw.trimEnd().length);
      // 字と行き先が同じなら、行き先だけ（1行に1つなら、note で埋め込みになる形）
      if (name === href) return { t: raw, b: false, s: false };
      if (name.indexOf("]") >= 0) {
        lose("link");
        return null;
      }
      const label = styled(runs.map(function (run) {
        return { t: run.t, b: run.b && !allBold, s: run.s && !allStrike };
      })).trim();
      return { t: lead + "[" + label + "](" + encodeHref(href) + ")" + tail, b: allBold, s: allStrike };
    };
    const lineText = function (runs) {
      const parts = [];
      for (let i = 0; i < runs.length; ) {
        const link = runs[i].link;
        let j = i + 1;
        while (j < runs.length && runs[j].link === link) j++;
        const some = runs.slice(i, j);
        const part = link !== null && link.href !== "" ? linkPart(some) : null;
        if (part !== null) parts.push(part);
        else for (const run of some) parts.push(run);
        i = j;
      }
      const text = styled(parts).replace(/\u00a0/g, " ");
      if (text.trim() === "") return "";
      let end = text.length;
      while (text[end - 1] === " ") end--;
      return text.slice(0, end);
    };

    /* ── かたまり ── */

    const emit = function (block) {
      made += 1;
      blocks.push(block);
    };
    /** いまの行の並びを、いる所に合わせて出す */
    const flushRuns = function () {
      if (ruby !== null) rubyEnd();
      const done = cur;
      cur = newRuns();
      if (!done.used) return;
      // 尻の <br> は、後ろに字が無ければ行を作らない
      if (done.lines.length > 1 && done.lines[done.lines.length - 1].length === 0) done.lines.pop();
      const lines = done.lines.map(lineText);
      if (table > 0) {
        const row = lines.join(" ").trim();
        if (row === "") return;
        if (tableBlock !== null && blocks[blocks.length - 1] === tableBlock) tableBlock.lines.push(row);
        else emit((tableBlock = { kind: "table", quote: quote, lines: [row] }));
        return;
      }
      const item = live(items);
      if (item !== null) {
        const last = blocks[blocks.length - 1];
        if (last && last.kind === "item" && last.root === item.root) {
          made += 1;
          for (const line of lines) last.lines.push(line);
          return;
        }
        // 項目の途中に画像などが挟まった後ろの字は、段落にする
        emit({ kind: "para", quote: 0, lines: lines });
        return;
      }
      const head = live(heads);
      if (head !== null) {
        const title = lines.filter(function (line) { return line !== ""; }).join(" ");
        if (title !== "") emit({ kind: "head", quote: 0, mark: head.level <= 2 ? "## " : "### ", lines: [title] });
        return;
      }
      if (live(sources) !== null) {
        const source = lines.filter(function (line) { return line !== ""; }).join(" ");
        if (source !== "") emit({ kind: "source", quote: quote, lines: [(/^出典[：:]/.test(source) ? "" : "出典：") + source] });
        return;
      }
      emit({ kind: paras > 0 ? "para" : "line", quote: quote, lines: lines });
    };
    /** かたまりの切れ目 */
    const boundary = function () {
      if (pre !== null) {
        if (pre.last !== "" && pre.last !== "\n") preText("\n");
        return;
      }
      if (table > 0) {
        space(false);
        return;
      }
      flushRuns();
    };
    const preText = function (text) {
      if (text === "") return;
      pre.parts.push(text);
      pre.last = text[text.length - 1];
    };
    const preEnd = function () {
      const text = pre.parts.join("").replace(/\u00a0/g, " ").replace(/^\n/, "").replace(/\n$/, "");
      pre = null;
      if (text.trim() === "") return;
      const lines = text.split("\n");
      let longest = 2;
      for (const line of lines) {
        const found = /^\s*(\u0060{3,})/.exec(line);
        if (found) longest = Math.max(longest, found[1].length);
      }
      const fence = "\u0060".repeat(longest + 1);
      emit({ kind: "code", quote: 0, lines: [fence].concat(lines, [fence]), inner: lines });
    };

    /* ── ルビ ── */

    const rubyPair = function () {
      const base = ruby.base.replace(/[ \t\n]+/g, "").replace(/\u00a0/g, " ").trim();
      const reading = ruby.reading.replace(/[ \t\n]+/g, "").replace(/\u00a0/g, " ").trim();
      ruby.base = "";
      ruby.reading = "";
      ruby.inReading = false;
      if (base === "" || reading === "") {
        if (base + reading !== "") put(base + reading, false);
        return;
      }
      if (plain || /[{}|]/.test(base + reading)) {
        if (!plain) lose("ruby");
        put(base + "（" + reading + "）", false);
        return;
      }
      put("{" + base + "|" + reading + "}", true);
    };
    const rubyEnd = function () {
      rubyPair();
      ruby = null;
    };

    /* ── タグ ── */

    const open = function (name, attrs, selfClosed) {
      if (name === "br") {
        if (!on || drop > 0 || ruby !== null) return;
        if (pre !== null) preText("\n");
        else newline();
        return;
      }
      if (NOTE_HTML_EMBED[name] === 1 && on && drop === 0) lose("embed");
      if (name === "hr" || name === "img") {
        if (!on || drop > 0 || pre !== null) return;
        if (name === "img") image(attrs);
        else if (table === 0) {
          flushRuns();
          emit({ kind: "rule", quote: 0, lines: ["---"] });
        }
        return;
      }
      if (NOTE_HTML_VOID[name] === 1 || NOTE_HTML_RAW[name] === 1) return;
      const block = NOTE_HTML_BLOCK[name] === 1;
      if (block) boundary();
      const el = { name: name, block: block, dead: false, undo: [] };
      stack.push(el);
      if (!byName[name]) byName[name] = [];
      byName[name].push(el);
      enter(el, attrs);
      if (selfClosed) close(name);
    };

    const image = function (attrs) {
      let src = noteHtmlDecode(attrs.src || "").trim();
      if (src.slice(0, 2) === "//") src = "https:" + src;
      if (!/^https?:\/\//i.test(src)) {
        lose("image");
        return;
      }
      const alt = noteHtmlDecode(attrs.alt || "").replace(NOTE_HTML_CONTROL, "").replace(/\]/g, "").replace(/[\s\u00a0]+/g, " ").trim();
      // 文の途中の画像も、画像だけの行にする（文の途中では note へ渡せない）
      if (table === 0) flushRuns();
      emit({ kind: "image", quote: 0, lines: ["![" + alt + "](" + encodeHref(src) + ")"] });
    };

    /** タグの中に入る。出るときの戻し方を el.undo へ積む */
    const enter = function (el, attrs) {
      const name = el.name;
      const style = attrs.style ? noteHtmlDecode(attrs.style) : "";
      if (NOTE_HTML_DROP[name] === 1 || /(?:^|;)\s*(?:display\s*:\s*none|mso-hide\s*:\s*all)/i.test(style)) {
        if (name === "rp" && ruby !== null && ruby.inReading) rubyPair();
        drop += 1;
        el.undo.push(function () { drop -= 1; });
        return;
      }
      // Word の箇条書きの印（・や番号と、その後ろの空き）。種類を見るだけで、字にしない
      if (/mso-list\s*:\s*ignore/i.test(style)) {
        markerDrop += 1;
        el.undo.push(function () { markerDrop -= 1; });
      }
      if (pre !== null) return;
      if (attrs.id && attrs.id.indexOf("docs-internal-guid") === 0) {
        googleDocs += 1;
        el.undo.push(function () { googleDocs -= 1; });
      }
      const white = /(?:^|;)\s*white-space(?:-collapse)?\s*:\s*([a-z-]+)/i.exec(style);
      if (white) pushState(el, spaces, { on: /^(?:pre|break)/i.test(white[1]) });
      enterInline(el, attrs, style);
      if (el.block) enterBlock(el, attrs, style);
    };
    const pushState = function (el, list, state) {
      list.push(state);
      el.undo.push(function () { state.dead = true; });
      return state;
    };
    /** 記法に直せない飾り。中に字が入ったときだけ数える */
    const weaken = function (el, kind) { pushState(el, weak, { kind: kind }); };

    const enterInline = function (el, attrs, style) {
      const name = el.name;
      const found = /(?:^|;)\s*font-weight\s*:\s*([a-z]+|\d+)/i.exec(style);
      const weight = !found ? 0 : /^bold/i.test(found[1]) ? 700 : /^\d/.test(found[1]) ? Number(found[1]) : 400;
      /*
        太字は b・strong だけ。Google ドキュメントは、全体を font-weight:normal の b で包み、
        本当の太字は span の font-weight で書くので、その中だけ飾りの指定も見る（ほかのアプリの
        span の太さは、色分けのことがある）
      */
      const inDocs = googleDocs > 0 && name === "span";
      if (((name === "b" || name === "strong") && (weight === 0 || weight >= 600)) || (inDocs && weight >= 600 && live(heads) === null)) {
        bold += 1;
        el.undo.push(function () { bold -= 1; });
      }
      if (name === "s" || name === "del" || name === "strike" || (inDocs && noteHtmlIsStruck(style))) {
        strike += 1;
        el.undo.push(function () { strike -= 1; });
      }
      if (name === "em" || name === "i") weaken(el, "italic");
      if (name === "u" || name === "ins") weaken(el, "underline");
      if (name === "a" && attrs.href !== undefined) {
        const href = noteHtmlDecode(attrs.href).trim();
        pushState(el, links, { href: /^https?:\/\//i.test(href) ? href : "", counted: false });
      }
      if (name === "ruby" && ruby === null) {
        ruby = { base: "", reading: "", inReading: false };
        el.undo.push(function () { if (ruby !== null) rubyEnd(); });
      }
      if (ruby !== null && (name === "rt" || name === "rb")) {
        if (ruby.inReading) rubyPair();
        if (name === "rt") {
          ruby.inReading = true;
          el.undo.push(function () { if (ruby !== null && ruby.inReading) rubyPair(); });
        }
      }
    };

    const enterBlock = function (el, attrs, style) {
      const name = el.name;
      if (name === "table") {
        if (table === 0) {
          flushRuns();
          lose("table");
          tableBlock = null;
        }
        rowEdge(el);
        table += 1;
        el.undo.push(function () { table -= 1; });
        return;
      }
      if (table > 0) {
        if (name === "tr" || name === "caption") rowEdge(el);
        return;
      }
      if (name === "pre") {
        pre = { parts: [], last: "" };
        el.undo.push(preEnd);
        return;
      }
      const inItem = live(items) !== null;
      const inQuote = quote !== 0;
      if (name === "blockquote") {
        if (inItem) weaken(el, "quote");
        else if (!inQuote) {
          seq += 1;
          quote = seq;
          const figure = live(figures);
          if (figure !== null) figure.quote = seq;
          el.undo.push(function () { quote = 0; });
        }
        return;
      }
      if (name === "ul" || name === "ol" || name === "menu" || name === "dir") {
        if (inQuote) {
          if (live(lists) === null) weaken(el, "list");
        }
        const parent = live(lists);
        if (parent === null) seq += 1;
        const start = /^\d{1,9}$/.test(attrs.start || "") ? Number(attrs.start) : 1;
        pushState(el, lists, {
          ordered: name === "ol", next: start, root: parent === null ? "list" + seq : parent.root,
          depth: parent === null ? 0 : parent.depth + 1,
        });
        return;
      }
      if (name === "li") {
        if (inQuote) return;
        const list = live(lists) || { ordered: false, next: 1, root: "loose", depth: 0 };
        if (/^\d{1,9}$/.test(attrs.value || "")) list.next = Number(attrs.value);
        const item = {
          kind: "item", root: list.root, depth: Math.min(list.depth, NOTE_HTML_DEPTH_MAX),
          mark: list.ordered ? String(list.next) + ". " : "- ", lines: [],
        };
        list.next += 1;
        emit(item);
        pushState(el, items, { root: list.root });
        return;
      }
      if (name === "figure") {
        pushState(el, figures, { quote: 0 });
        return;
      }
      // 引用の下の説明は出典。引用の最後の行「出典：…」にする（noteMarkdown.ts の noteQuoteParts と対）
      if (name === "figcaption" && !inItem && !inQuote) {
        const figure = live(figures);
        if (figure !== null && figure.quote !== 0) {
          quote = figure.quote;
          pushState(el, sources, {});
          el.undo.push(function () { quote = 0; });
          return;
        }
      }
      const head = /^h([1-6])$/.exec(name);
      if (head && !inItem && !inQuote) {
        pushState(el, heads, { level: Number(head[1]) });
        return;
      }
      if (head) weaken(el, "heading");
      // Word の箇条書き：p の飾りの指定にだけ書いてある
      const word = /mso-list\s*:\s*(l\d+)\s+level(\d)/i.exec(style);
      if (word && !inItem && !inQuote) {
        const item = { kind: "item", root: "mso" + word[1], depth: Number(word[2]) - 1, mark: "- ", marker: "", lines: [] };
        emit(item);
        pushState(el, items, { root: item.root, word: item });
      }
      if (NOTE_HTML_PARA[name] === 1 || head) {
        paras += 1;
        const before = made;
        const begun = on;
        el.undo.push(function () {
          flushRuns();
          // 中身の無い段落：空の行をもう1つ（項目の中なら空の続き）
          if (name === "p" && made === before && begun && on && drop === 0) {
            cur.used = true;
            flushRuns();
          }
          paras -= 1;
        });
      }
    };
    /** 表の行の切れ目（前の行を出してから入り、出るときにこの行を出す） */
    const rowEdge = function (el) {
      flushRuns();
      el.undo.push(flushRuns);
    };

    const kill = function (el) {
      if (el.dead) return;
      el.dead = true;
      byName[el.name].pop();
      for (let i = el.undo.length - 1; i >= 0; i--) el.undo[i]();
    };
    const close = function (name) {
      if (name === "br") {
        open(name, {}, false);
        return;
      }
      const list = byName[name];
      if (!list || list.length === 0) return;
      const el = list[list.length - 1];
      if (el.block) {
        boundary();
        for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
          kill(top);
          if (top === el) break;
        }
        return;
      }
      // 文の中のタグは、間にかたまりが挟まっていても、その飾りだけを終える
      kill(el);
      while (stack.length > 0 && stack[stack.length - 1].dead) stack.pop();
    };

    noteHtmlScan(html, {
      open: open,
      close: close,
      comment: function (body) {
        if (body.indexOf("StartFragment") === 0) on = true;
        return body.indexOf("EndFragment") === 0;
      },
      text: function (raw) {
        if (!on || drop > 0) return;
        const text = noteHtmlDecode(raw.replace(/\r\n?/g, "\n")).replace(/\r/g, "\n").replace(NOTE_HTML_CONTROL, "");
        if (text === "") return;
        if (markerDrop > 0) {
          const item = live(items);
          if (item !== null && item.word) item.word.marker += text;
          return;
        }
        if (pre !== null) preText(text);
        else if (ruby !== null) {
          if (ruby.inReading) ruby.reading += text;
          else ruby.base += text;
        } else addText(text);
      },
    });
    if (pre === null) flushRuns();
    for (let top = stack.pop(); top !== undefined; top = stack.pop()) kill(top);
    flushRuns();

    const text = plain ? noteHtmlOneLine(blocks) : noteHtmlAssemble(blocks);
    const lost = Object.keys(NOTE_HTML_LOST).filter(function (kind) { return lostCount[kind] > 0; })
      .map(function (kind) { return { kind: kind, name: NOTE_HTML_LOST[kind].name, count: lostCount[kind] }; });
    return { text: text, lost: text === "" ? [] : lost };
  }

  /** 字だけを1行に（画像・区切り線は字が無い） */
  function noteHtmlOneLine(blocks) {
    const out = [];
    for (const block of blocks) {
      if (block.kind === "rule" || block.kind === "image") continue;
      for (const line of block.inner || block.lines) if (line.trim() !== "") out.push(line.trim());
    }
    return out.join(" ");
  }

  /**
   * かたまりを並べて本文にする。かたまりの間は空行1つ、中身の無い段落1つにつき空行をもう1つ。
   * 同じ引用の中の空行は引用の印だけの行にする（印の無い空行にすると、書く面で引用が割れて見える）
   */
  function noteHtmlAssemble(blocks) {
    const out = [];
    let extra = 0;
    let lastQuote = 0;
    const add = function (lines, quote, mark) {
      if (out.length > 0) {
        const blank = quote !== 0 && quote === lastQuote ? "> " : "";
        for (let i = 0; i <= extra; i++) out.push(blank);
      }
      extra = 0;
      lastQuote = quote;
      for (const line of lines) out.push((quote !== 0 ? "> " : "") + (mark || "") + line);
    };
    const isBlank = function (line) { return line.trim() === ""; };
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      if (block.kind === "item") {
        const group = [block];
        while (i + 1 < blocks.length && blocks[i + 1].kind === "item" && blocks[i + 1].root === block.root) group.push(blocks[++i]);
        const lines = noteHtmlItemLines(group);
        if (lines.length > 0) add(lines, 0);
        continue;
      }
      let lines = block.lines;
      // 行（div など）の続きは、1つの並びにつなぐ
      if (block.kind === "line") {
        lines = lines.slice();
        while (i + 1 < blocks.length && blocks[i + 1].kind === "line" && blocks[i + 1].quote === block.quote) {
          for (const line of blocks[++i].lines) lines.push(line);
        }
      }
      // 出典は、引用の文のすぐ下の行（あいだを空けない）
      if (block.kind === "source" && lastQuote === block.quote) {
        extra = 0;
        out.push("> " + lines[0]);
        continue;
      }
      if (block.kind !== "line" && block.kind !== "para") {
        add(lines, block.quote, block.mark);
        continue;
      }
      let from = 0;
      let to = lines.length;
      while (from < to && isBlank(lines[from])) from++;
      while (to > from && isBlank(lines[to - 1])) to--;
      if (from === to) {
        extra += block.kind === "para" ? 1 : lines.length;
        continue;
      }
      extra += from;
      add(lines.slice(from, to), block.quote);
      // 段落の尻の改行は落とす。行の並びの尻の空きは、次とのあいだの空きになる
      if (block.kind === "line") extra += lines.length - to;
    }
    return out.join("\n");
  }

  /** 1つの箇条書きの行。項目の2行目からは、半角の空白2つ下げた続き */
  function noteHtmlItemLines(group) {
    const rows = group.map(function (item, i) {
      let from = 0;
      let to = item.lines.length;
      while (from < to && item.lines[from].trim() === "") from++;
      while (to > from && item.lines[to - 1].trim() === "") to--;
      const lines = item.lines.slice(from, to);
      const number = item.marker ? /\d+/.exec(item.marker) : null;
      return {
        depth: item.depth, mark: number ? number[0] + ". " : item.mark, lines: lines,
        // 字が無く、子の項目だけを持つ項目は書かない
        skip: lines.length === 0 && i + 1 < group.length && group[i + 1].depth > item.depth,
      };
    }).filter(function (row) { return !row.skip; });
    // 尻の中身の無い項目は落とす（note で Enter を押しただけの項目）
    while (rows.length > 0 && rows[rows.length - 1].lines.length === 0) rows.pop();
    const out = [];
    // 親を書かなかった子は、親のいた段へ上げる（読み直したときの段と字下げをそろえる）
    const depths = [];
    for (const row of rows) {
      while (depths.length > 0 && row.depth < depths[depths.length - 1]) depths.pop();
      if (depths.length === 0 || (row.depth > depths[depths.length - 1] && depths.length <= NOTE_HTML_DEPTH_MAX)) depths.push(row.depth);
      const indent = "  ".repeat(depths.length - 1);
      out.push(indent + row.mark + (row.lines[0] || ""));
      for (const line of row.lines.slice(1)) out.push(indent + "  " + line);
    }
    return out;
  }
`;

/** 画面・モバイル版へ埋める文字列 */
export const NOTE_HTML_SOURCE = BODY;

/** これより長い html は読まない（文字列の中の同じ名前の数と揃える。試験が見る） */
export const NOTE_HTML_MAX = 2_000_000;

/** 記法に直せず、字だけにした（か、入れなかった）物 */
export interface NoteHtmlLost {
  kind:
    | "table"
    | "heading"
    | "list"
    | "quote"
    | "bold"
    | "strike"
    | "italic"
    | "underline"
    | "link"
    | "ruby"
    | "image"
    | "embed";
  /** 画面に出す名前 */
  name: string;
  count: number;
}

export interface NoteHtmlRead {
  /** 原稿の記法（LF 区切り）。読めた字が無い・長すぎるときは空文字（呼ぶ側は字だけを貼る） */
  text: string;
  lost: NoteHtmlLost[];
}

interface NoteHtmlRules {
  noteHtmlRead(html: string, plain: boolean): NoteHtmlRead;
  noteHtmlLostNotice(lost: readonly NoteHtmlLost[]): string;
}

/** 文字列から作る関数の名前の並び（モバイル版が借りるときの揃え。`noteLines.ts` の NOTE_RULE_NAMES と同じ） */
export const NOTE_HTML_RULE_NAMES = ["noteHtmlRead", "noteHtmlLostNotice"] as const satisfies readonly (keyof NoteHtmlRules)[];

let built: NoteHtmlRules | null = null;

/** 文字列から作った関数の一式（最初に呼ばれたときに1回だけ作る） */
function noteHtmlRules(): NoteHtmlRules {
  if (built !== null) return built;
  const make = new Function(`${NOTE_HTML_SOURCE}\n  return { ${NOTE_HTML_RULE_NAMES.join(", ")} };\n`) as () => unknown;
  built = make() as NoteHtmlRules;
  return built;
}

/** html を原稿（note）の記法へ直す */
export function noteHtmlToMarkdown(html: string): NoteHtmlRead {
  return noteHtmlRules().noteHtmlRead(html, false);
}

/** html の字だけを1行にする（題の行へ貼るとき。記法も行の印も付けず、改行は空白1つ） */
export function noteHtmlLine(html: string): string {
  return noteHtmlRules().noteHtmlRead(html, true).text;
}

/** 直せなかった物の知らせ（無ければ空文字） */
export function noteHtmlLostNotice(lost: readonly NoteHtmlLost[]): string {
  return noteHtmlRules().noteHtmlLostNotice(lost);
}
