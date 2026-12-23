/**
 * note の扉絵（見出し画像）の窓（案1。作者の答え 2026-12-12〜13。設計書6.122）の画面の部品。
 * 原稿（note）の上の列の［扉絵］で、原稿エディターの中に窓を開く。
 *
 * **ここは `noteSurfaceScript.ts` の部品へ足すだけ**（note の面の印があるときだけ埋まる。
 * ほかの入口の HTML は1バイトも変わらない。`test/unit/views/noteSurfaceScript.test.ts` が見張る）。
 *
 * - 絵は canvas で 1280×670 に描く（実寸に固定。画面では CSS で縮めて見せる）
 * - 図案・置き場・既定の配色は `core/noteCover.ts` の一覧を JSON で埋める（写しを作らない）
 * - ［AI 配色］は拡張機能へ頼むだけ（題は拡張機能の側が原稿から決める。画面からは送らない）
 * - ［別の配色］は製品の既定の配色を順に出す（AI 無しでも作れる）
 * - ［保存］は canvas の PNG を拡張機能へ送る（保存先・上書きの確かめは拡張機能の側）
 *
 * - 題は、同じ字・同じ幅の見えない要素に組ませて行の変わり目を読む（言葉の切れ目の折り返しは CSS だけで、
 *   canvas には効かない）。効かない環境では1字ずつ測る折り返しへ戻す
 * - 形（題だけ／連載名と題）と連載名は窓の状態。配色（AI の答え）には混ぜない
 *
 * ## 文字列の決まり
 *
 * 呼び側のテンプレートリテラルへ埋めるので、バッククォートも、ドル記号と波かっこの
 * 並びも置かない（`String.raw` で書いてあるので、`\n` はそのまま JavaScript の書き方）。
 */

import {
  NOTE_COVER_BOXES,
  NOTE_COVER_FORMS,
  NOTE_COVER_LOOSEN_GAIN,
  NOTE_COVER_MOOD_MAX,
  NOTE_COVER_NO_HEAD,
  NOTE_COVER_PATTERN_ALPHA,
  NOTE_COVER_PRESETS,
  NOTE_COVER_SERIES_MAX,
  NOTE_COVER_SERIES_STYLE,
  NOTE_COVER_SIZE,
  NOTE_COVER_TITLE_BREAK,
  NOTE_COVER_TITLE_KEEP,
  NOTE_COVER_TITLE_KEEP_QUOTE,
} from "../core/noteCover";

/**
 * 題字の書体。日本語が欠けないように、各 OS のゴシックを並べる
 * （Mac：ヒラギノ角ゴ／Windows：游ゴシック・メイリオ／Linux：Noto Sans CJK）
 */
export const NOTE_COVER_FONT =
  '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Yu Gothic", "Meiryo", "Noto Sans JP", "Noto Sans CJK JP", sans-serif';

/** 窓の見た目 */
export const NOTE_COVER_CSS = [
  "",
  "/* ── 扉絵の窓（設計書6.122。定義は views/noteCoverScript.ts） ── */",
  "#noteCover {",
  "  position: fixed;",
  "  inset: 0;",
  "  z-index: 50;",
  "  display: flex;",
  "  align-items: center;",
  "  justify-content: center;",
  "  background: rgba(0, 0, 0, 0.45);",
  "}",
  "#noteCover[hidden] { display: none; }",
  "#noteCover .nc-box {",
  "  width: min(92vw, 960px);",
  "  max-height: 92vh;",
  "  overflow: auto;",
  "  background: var(--vscode-editor-background);",
  "  color: var(--vscode-editor-foreground);",
  "  border: 1px solid var(--vscode-panel-border);",
  "  border-radius: 6px;",
  "  padding: 12px;",
  "}",
  "#noteCoverCanvas { display: block; width: 100%; height: auto; border-radius: 4px; }",
  "#noteCover .nc-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 10px; }",
  "#noteCoverSeries { flex: 1 1 12em; min-width: 8em; }",
  "#noteCoverSeries[hidden] { display: none; }",
  "#noteCoverMood { flex: 1 1 12em; min-width: 8em; }",
  "#noteCoverStatus { margin-top: 6px; min-height: 1.4em; font-size: 0.9em; }",
].join("\n");

/** 上の列の［扉絵］と窓（`NOTE_SURFACE_BAR_HTML` の末尾へ足す） */
export const NOTE_COVER_BUTTON_HTML = '  <button id="noteCoverOpen">扉絵</button>';

export const NOTE_COVER_PANEL_HTML = [
  '<div id="noteCover" hidden role="dialog" aria-label="扉絵">',
  '  <div class="nc-box">',
  `    <canvas id="noteCoverCanvas" width="${NOTE_COVER_SIZE.width}" height="${NOTE_COVER_SIZE.height}"></canvas>`,
  '    <div class="nc-row">',
  '      <select id="noteCoverForm" aria-label="扉絵の形">',
  ...NOTE_COVER_FORMS.map((form) => `        <option value="${form.key}">${form.label}</option>`),
  "      </select>",
  `      <input id="noteCoverSeries" type="text" maxlength="${NOTE_COVER_SERIES_MAX}" placeholder="連載名・マガジン名" aria-label="連載名・マガジン名" hidden />`,
  "    </div>",
  '    <div class="nc-row">',
  `      <input id="noteCoverMood" type="text" maxlength="${NOTE_COVER_MOOD_MAX}" placeholder="雰囲気（例：夜・静か）" />`,
  '      <button id="noteCoverAi">AI 配色</button>',
  '      <button id="noteCoverNext">別の配色</button>',
  '      <button id="noteCoverSave">保存</button>',
  '      <button id="noteCoverFile">画像の選択</button>',
  '      <button id="noteCoverClose">閉じる</button>',
  "    </div>",
  '    <div id="noteCoverStatus" aria-live="polite"></div>',
  "  </div>",
  "</div>",
].join("\n");

const COVER_BODY = String.raw`
  const noteCoverOpenButton = document.getElementById("noteCoverOpen");
  const noteCoverPanel = document.getElementById("noteCover");
  const noteCoverCanvas = document.getElementById("noteCoverCanvas");
  const noteCoverMoodInput = document.getElementById("noteCoverMood");
  const noteCoverStatus = document.getElementById("noteCoverStatus");
  const noteCoverAiButton = document.getElementById("noteCoverAi");
  const noteCoverNextButton = document.getElementById("noteCoverNext");
  const noteCoverSaveButton = document.getElementById("noteCoverSave");
  const noteCoverCloseButton = document.getElementById("noteCoverClose");
  const noteCoverFormSelect = document.getElementById("noteCoverForm");
  const noteCoverSeriesInput = document.getElementById("noteCoverSeries");
  /** 作者が形・連載名を直したか（保存して覚えるまでは、窓を開き直しても届いた値で上書きしない） */
  var noteCoverFormTouched = false;
  var noteCoverSeriesTouched = false;
  /** 保存に出した絵の形と連載名（待つあいだに直した分を、覚えた扱いにしないために比べる） */
  var noteCoverSent = { form: "", series: "" };
  /** 題字（拡張機能が原稿から決めて送る） */
  var noteCoverTitle = "";
  /** いま出している既定の配色の番号（［別の配色］で進める） */
  var noteCoverIndex = 0;
  var noteCoverDesign = noteCoverPresets[0];
  /** 拡張機能の返事を待っている用件（同じボタンの2度押しを止める） */
  var noteCoverWaiting = "";

  function noteCoverSay(text) {
    noteCoverStatus.textContent = text;
  }

  function noteCoverSetBusy(kind) {
    noteCoverWaiting = kind;
    noteCoverAiButton.disabled = kind !== "";
    noteCoverSaveButton.disabled = kind !== "";
  }

  /** 図案を描く（差し色を薄く。濃さは core/noteCover.ts の NOTE_COVER_PATTERN_ALPHA） */
  function noteCoverPaintPattern(ctx, design) {
    const w = noteCoverW;
    const h = noteCoverH;
    if (design.pattern === "gradient") {
      const gradient = ctx.createLinearGradient(0, 0, w, h);
      gradient.addColorStop(0, design.background);
      gradient.addColorStop(1, design.accent);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, w, h);
      return;
    }
    ctx.fillStyle = design.background;
    ctx.fillRect(0, 0, w, h);
    if (design.pattern === "plain") return;
    ctx.save();
    ctx.globalAlpha = noteCoverPatternAlpha;
    ctx.strokeStyle = design.accent;
    ctx.fillStyle = design.accent;
    if (design.pattern === "stripes") {
      ctx.lineWidth = 6;
      ctx.beginPath();
      for (let x = -h; x < w; x += 36) {
        ctx.moveTo(x, h);
        ctx.lineTo(x + h, 0);
      }
      ctx.stroke();
    } else if (design.pattern === "dots") {
      let row = 0;
      for (let y = 24; y < h; y += 40) {
        for (let x = row % 2 === 0 ? 24 : 44; x < w; x += 40) {
          ctx.beginPath();
          ctx.arc(x, y, 5, 0, Math.PI * 2);
          ctx.fill();
        }
        row += 1;
      }
    } else if (design.pattern === "waves") {
      ctx.lineWidth = 4;
      let row = 0;
      for (let y = 40; y < h + 20; y += 56) {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 8) {
          const yy = y + 14 * Math.sin(x / 60 + row * 1.3);
          if (x === 0) ctx.moveTo(x, yy);
          else ctx.lineTo(x, yy);
        }
        ctx.stroke();
        row += 1;
      }
    }
    ctx.restore();
  }

  /** 題を幅に収まる行に割る（1字ずつ測る。言葉の切れ目で組めないときの戻り先） */
  function noteCoverWrap(ctx, text, maxWidth) {
    const lines = [];
    let line = "";
    for (const ch of Array.from(text)) {
      if (line !== "" && ctx.measureText(line + ch).width > maxWidth && noteCoverNoHead.indexOf(ch) < 0) {
        lines.push(line);
        line = ch === " " ? "" : ch;
      } else {
        line += ch;
      }
    }
    if (line !== "") lines.push(line);
    return lines;
  }

  /** 折り返しに使う正規表現（core/noteCover.ts の source から作る）。作れない・効かない環境では null */
  function noteCoverMakePhraseRules() {
    try {
      if (!CSS.supports("word-break", "auto-phrase")) return null;
      return {
        breakAt: new RegExp(noteCoverTitleBreak, "gu"),
        keep: new RegExp(noteCoverTitleKeep, "gu"),
        keepQuote: new RegExp(noteCoverTitleKeepQuote, "gu"),
      };
    } catch (error) {
      return null;
    }
  }

  /**
   * 題を、同じ字・同じ幅の見えない要素に組ませて、行の変わり目を読む。
   * way 0：読点・かぎで先に分け、「…」と言われた も離さない／way 1：先に分けるが、「…」と言われた は離してよい／
   * way 2：どちらもやめて詰める。どれも言葉の途中では切らない。
   * 言葉が1つでも幅に収まらない大きさ（はみ出し）と、読み取れないときは null
   */
  function noteCoverPhraseLines(ctx, rules, text, size, maxWidth, way) {
    // 幅の無い「つなぐ印」（U+2060）。ここに入れた所では折り返さない
    const joiner = String.fromCharCode(0x2060);
    const probe = document.createElement("div");
    probe.lang = "ja";
    probe.setAttribute("aria-hidden", "true");
    // 本文の書体の設定（字の間・縦書きなど）を受け継がない。約物の詰めは canvas に無いので切る。
    // all: initial は lang の指定も消すので、-webkit-locale で日本語に戻す（無いと auto-phrase が効かない）
    probe.style.cssText =
      "all: initial; -webkit-locale: 'ja'; position: fixed; left: 0; top: 0; visibility: hidden; pointer-events: none;" +
      "display: block; white-space: normal; line-break: strict; word-break: auto-phrase; text-wrap: balance;" +
      "text-spacing-trim: space-all; text-autospace: no-autospace;";
    probe.style.width = maxWidth + "px";
    probe.style.font = "bold " + size + "px/1.35 " + noteCoverFont;
    const parts = way < 2 ? text.split(rules.breakAt) : [text];
    for (const part of parts) {
      const box = document.createElement("span");
      // かたまりは、1つで幅に収まらないときだけ中で折り返す。言葉が収まらなければ箱がはみ出すので分かる
      box.style.display = "inline-block";
      let glued = part.replace(rules.keep, joiner);
      if (way === 0) glued = glued.replace(rules.keepQuote, joiner);
      box.textContent = glued;
      probe.appendChild(box);
    }
    document.body.appendChild(probe);
    try {
      if (probe.scrollWidth > maxWidth) return null;
      const starts = [0];
      let top = null;
      let at = 0;
      const range = document.createRange();
      for (const box of probe.children) {
        const node = box.firstChild;
        let offset = 0;
        for (const ch of Array.from(node.data)) {
          if (ch !== joiner) {
            range.setStart(node, offset);
            range.setEnd(node, offset + ch.length);
            // 折り返しで畳まれた空白は場所を持たない。今の行のものとして進める
            const rect = range.getClientRects()[0];
            if (rect) {
              if (top !== null && rect.top > top + size / 2) starts.push(at);
              top = rect.top;
            }
            at += ch.length;
          }
          offset += ch.length;
        }
      }
      if (top === null || at !== text.length) return null;
      const lines = starts.map(function (from, i) {
        return text.slice(from, i + 1 < starts.length ? starts[i + 1] : text.length).trim();
      });
      // canvas の字の幅が見えない要素とずれたときの歯止め
      ctx.font = "bold " + size + "px " + noteCoverFont;
      return lines.every((line) => ctx.measureText(line).width <= maxWidth + 1) ? lines : null;
    } finally {
      probe.remove();
    }
  }

  /** 3行目までを残し、末を「…」で切る */
  function noteCoverCut(ctx, lines, maxWidth) {
    const kept = lines.slice(0, 3);
    let last = kept[kept.length - 1] || "";
    while (last !== "" && ctx.measureText(last + "…").width > maxWidth) {
      last = Array.from(last).slice(0, -1).join("");
    }
    kept[kept.length - 1] = last + "…";
    return kept;
  }

  /**
   * 組み方（きれいな順）から1つ選ぶ。次の組み方へ移るのは、いま選んでいるものより字が gain 以上大きいときだけ。
   * ways の1つは「この大きさ以上で収まる、いちばん大きい組み」を返す関数（無ければ null）
   */
  function noteCoverPickFit(ways, smallest, gain) {
    let best = null;
    for (const fitFrom of ways) {
      best = fitFrom(best ? best.size + gain : smallest) || best;
    }
    return best;
  }

  /**
   * 題字の大きさと行を決める。組み方ごとに、3行以内で枠に収まるいちばん大きい字を出し、noteCoverPickFit で選ぶ。
   * 言葉の切れ目では組めないときだけ1字ずつの折り返しにし、
   * いちばん小さい字でも収まらなければ、3行目の末を「…」で切る
   */
  function noteCoverLayout(ctx, text, maxWidth, maxHeight) {
    const rules = noteCoverMakePhraseRules();
    const fitBy = (wrap) => (smallest) => {
      for (let size = 88; size >= smallest; size -= 4) {
        ctx.font = "bold " + size + "px " + noteCoverFont;
        const lines = wrap(size);
        if (lines && lines.length <= 3 && lines.length * size * 1.35 <= maxHeight) {
          return { size: size, lines: lines };
        }
      }
      return null;
    };
    const phrase = (way) => fitBy((size) => noteCoverPhraseLines(ctx, rules, text, size, maxWidth, way));
    const fit =
      (rules && noteCoverPickFit([phrase(0), phrase(1), phrase(2)], 40, noteCoverLoosenGain)) ||
      fitBy(() => noteCoverWrap(ctx, text, maxWidth))(40);
    if (fit) return fit;
    ctx.font = "bold 40px " + noteCoverFont;
    const lines =
      (rules && noteCoverPhraseLines(ctx, rules, text, 40, maxWidth, 2)) || noteCoverWrap(ctx, text, maxWidth);
    return { size: 40, lines: noteCoverCut(ctx, lines, maxWidth) };
  }

  /** 左の帯と連載名を描く。連載名の色は題字と同じ（コントラストを確かめてあるのは題字の色だけ） */
  function noteCoverPaintSeries(ctx, design, box) {
    ctx.fillStyle = design.accent;
    ctx.fillRect(0, 0, noteCoverSeriesStyle.band, noteCoverH);
    const name = noteCoverSeriesInput.value.trim();
    if (name === "") return;
    ctx.font = "bold " + noteCoverSeriesStyle.size + "px " + noteCoverFont;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = design.text;
    const line = ctx.measureText(name).width <= box.width ? name : noteCoverCut(ctx, [name], box.width)[0];
    ctx.fillText(line, box.x, noteCoverSeriesStyle.top);
  }

  /** いまの配色で描き直す */
  function noteCoverDraw() {
    const ctx = noteCoverCanvas.getContext("2d");
    if (!ctx) return;
    const design = noteCoverDesign;
    const w = noteCoverW;
    const h = noteCoverH;
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    noteCoverPaintPattern(ctx, design);
    const withSeries = noteCoverFormSelect.value === "series";
    const box = noteCoverBoxes[withSeries ? "series" : design.placement] || noteCoverBoxes.center;
    if (withSeries) noteCoverPaintSeries(ctx, design, box);
    const layout = noteCoverLayout(ctx, noteCoverTitle || "（題なし）", box.width, box.bottom - box.top);
    const lineHeight = layout.size * 1.35;
    const spare = box.bottom - box.top - layout.lines.length * lineHeight;
    const top = box.top + (box.anchor === "top" ? 0 : box.anchor === "bottom" ? spare : spare / 2);
    ctx.textAlign = box.align;
    ctx.textBaseline = "top";
    ctx.fillStyle = design.text;
    ctx.font = "bold " + layout.size + "px " + noteCoverFont;
    for (let i = 0; i < layout.lines.length; i++) {
      ctx.fillText(layout.lines[i], box.x, top + i * lineHeight + (lineHeight - layout.size) / 2);
    }
    ctx.restore();
  }

  /** 拡張機能から届いた配色を、形だけ確かめて受ける（中身は拡張機能が検算済み） */
  function noteCoverTakeDesign(value) {
    if (!value || typeof value !== "object") return false;
    const keys = ["background", "accent", "text", "pattern", "placement"];
    for (let i = 0; i < keys.length; i++) {
      if (typeof value[keys[i]] !== "string") return false;
    }
    noteCoverDesign = {
      background: value.background,
      accent: value.accent,
      text: value.text,
      pattern: value.pattern,
      placement: value.placement,
    };
    return true;
  }

  noteCoverOpenButton.addEventListener("click", function () {
    noteCoverPanel.hidden = false;
    noteCoverSay("");
    noteCoverDraw();
    vscode.postMessage({ type: "noteCoverOpen" });
  });

  noteCoverCloseButton.addEventListener("click", function () {
    noteCoverPanel.hidden = true;
  });

  noteCoverPanel.addEventListener("keydown", function (event) {
    if (event.key === "Escape") {
      noteCoverPanel.hidden = true;
      event.stopPropagation();
    }
  });

  noteCoverFormSelect.addEventListener("change", function () {
    noteCoverFormTouched = true;
    noteCoverSeriesInput.hidden = noteCoverFormSelect.value !== "series";
    noteCoverDraw();
  });

  noteCoverSeriesInput.addEventListener("input", function () {
    noteCoverSeriesTouched = true;
    noteCoverDraw();
  });

  noteCoverNextButton.addEventListener("click", function () {
    noteCoverIndex = (noteCoverIndex + 1) % noteCoverPresets.length;
    noteCoverDesign = noteCoverPresets[noteCoverIndex];
    noteCoverDraw();
    noteCoverSay("既定の配色 " + (noteCoverIndex + 1) + "/" + noteCoverPresets.length);
  });

  noteCoverAiButton.addEventListener("click", function () {
    if (noteCoverWaiting !== "") return;
    noteCoverSetBusy("ask");
    noteCoverSay("AI に配色を頼んでいます");
    vscode.postMessage({
      type: "noteCoverAsk",
      mood: noteCoverMoodInput.value,
      fallbackIndex: (noteCoverIndex + 1) % noteCoverPresets.length,
    });
  });

  noteCoverSaveButton.addEventListener("click", function () {
    if (noteCoverWaiting !== "") return;
    let dataUrl = "";
    try {
      noteCoverDraw();
      dataUrl = noteCoverCanvas.toDataURL("image/png");
    } catch (error) {
      noteCoverSay("扉絵の画像を作れませんでした。窓を閉じて開き直してください");
      return;
    }
    noteCoverSetBusy("save");
    noteCoverSay("保存しています");
    noteCoverSent = { form: noteCoverFormSelect.value, series: noteCoverSeriesInput.value };
    vscode.postMessage({
      type: "noteCoverSave",
      dataUrl: dataUrl,
      form: noteCoverSent.form,
      series: noteCoverSent.series,
    });
  });

  window.addEventListener("message", function (event) {
    const message = event.data;
    if (!message || typeof message.type !== "string") return;
    if (message.type === "update" && typeof message.editorMode === "boolean") {
      // 編集者モードでは扉絵を作らない（設定フォルダーへ書くため。設計書5.6）
      noteCoverOpenButton.hidden = message.editorMode;
      if (message.editorMode) noteCoverPanel.hidden = true;
      return;
    }
    if (message.type === "noteCoverInit") {
      if (typeof message.title === "string") noteCoverTitle = message.title;
      if (!noteCoverFormTouched && typeof message.form === "string") {
        noteCoverFormSelect.value = message.form;
        noteCoverSeriesInput.hidden = message.form !== "series";
      }
      if (!noteCoverSeriesTouched && typeof message.series === "string") noteCoverSeriesInput.value = message.series;
      noteCoverDraw();
      return;
    }
    if (message.type === "noteCoverDesign") {
      noteCoverSetBusy("");
      if (typeof message.title === "string") noteCoverTitle = message.title;
      if (!noteCoverTakeDesign(message.design)) return;
      noteCoverDraw();
      noteCoverSay(
        message.source === "ai"
          ? "AI の配色にしました"
          : "AI の答えが使えなかったので、既定の配色にしました"
      );
      return;
    }
    if (message.type === "noteCoverAiEnded") {
      noteCoverSetBusy("");
      noteCoverSay(
        message.kind === "failed"
          ? "AI に頼めませんでした。［別の配色］で既定の配色を試せます"
          : typeof message.reason === "string"
            ? message.reason
            : "取りやめました"
      );
      return;
    }
    if (message.type === "noteCoverSaved") {
      noteCoverSetBusy("");
      if (message.remembered === true) {
        // 作品の覚えになったので、次に窓を開いたときは覚えの値で始めてよい
        if (noteCoverFormSelect.value === noteCoverSent.form) noteCoverFormTouched = false;
        if (noteCoverSeriesInput.value === noteCoverSent.series) noteCoverSeriesTouched = false;
      }
      if (message.kind === "saved" && typeof message.relative === "string") {
        noteCoverSay(message.relative + " に保存しました");
      } else if (message.kind === "failed" && typeof message.message === "string") {
        noteCoverSay(message.message);
      } else {
        noteCoverSay("保存を取りやめました");
      }
    }
  });
`;

/** 窓の台本（`NOTE_SURFACE_SOURCE` の末尾へ足す） */
export const NOTE_COVER_SOURCE =
  "\n  /* ══ 扉絵（案1。設計書6.122。部品は views/noteCoverScript.ts） ══ */\n" +
  `  var noteCoverPresets = ${JSON.stringify(NOTE_COVER_PRESETS)};\n` +
  `  var noteCoverPatternAlpha = ${NOTE_COVER_PATTERN_ALPHA};\n` +
  `  var noteCoverW = ${NOTE_COVER_SIZE.width};\n` +
  `  var noteCoverH = ${NOTE_COVER_SIZE.height};\n` +
  `  var noteCoverBoxes = ${JSON.stringify(NOTE_COVER_BOXES)};\n` +
  `  var noteCoverSeriesStyle = ${JSON.stringify(NOTE_COVER_SERIES_STYLE)};\n` +
  `  var noteCoverNoHead = ${JSON.stringify(NOTE_COVER_NO_HEAD)};\n` +
  `  var noteCoverTitleBreak = ${JSON.stringify(NOTE_COVER_TITLE_BREAK)};\n` +
  `  var noteCoverTitleKeep = ${JSON.stringify(NOTE_COVER_TITLE_KEEP)};\n` +
  `  var noteCoverTitleKeepQuote = ${JSON.stringify(NOTE_COVER_TITLE_KEEP_QUOTE)};\n` +
  `  var noteCoverLoosenGain = ${NOTE_COVER_LOOSEN_GAIN};\n` +
  `  var noteCoverFont = ${JSON.stringify(NOTE_COVER_FONT)};\n` +
  COVER_BODY;
