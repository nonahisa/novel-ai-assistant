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
 * ## 文字列の決まり
 *
 * 呼び側のテンプレートリテラルへ埋めるので、バッククォートも、ドル記号と波かっこの
 * 並びも置かない（`String.raw` で書いてあるので、`\n` はそのまま JavaScript の書き方）。
 */

import {
  NOTE_COVER_MOOD_MAX,
  NOTE_COVER_PATTERN_ALPHA,
  NOTE_COVER_PRESETS,
  NOTE_COVER_SIZE,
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

  /** 行の頭に置かない字（句読点・閉じ括弧・長音）。前の行の末へぶら下げる */
  const noteCoverNoHead = "、。，．,.・：；？！?!ー」』）)】〉》〕…‥";

  /** 題を幅に収まる行に割る（日本語は空白で切れないので1字ずつ測る） */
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

  /**
   * 題字の大きさと行を決める。大きい字から順に試し、3行以内で枠に収まる最初の大きさにする。
   * いちばん小さい字でも収まらなければ、3行目の末を「…」で切る
   */
  function noteCoverLayout(ctx, text, maxWidth, maxHeight) {
    let lines = [];
    let size = 88;
    for (; size >= 40; size -= 4) {
      ctx.font = "bold " + size + "px " + noteCoverFont;
      lines = noteCoverWrap(ctx, text, maxWidth);
      if (lines.length <= 3 && lines.length * size * 1.35 <= maxHeight) {
        return { size: size, lines: lines };
      }
    }
    size = 40;
    ctx.font = "bold " + size + "px " + noteCoverFont;
    lines = noteCoverWrap(ctx, text, maxWidth).slice(0, 3);
    let last = lines[lines.length - 1] || "";
    while (last !== "" && ctx.measureText(last + "…").width > maxWidth) {
      last = Array.from(last).slice(0, -1).join("");
    }
    lines[lines.length - 1] = last + "…";
    return { size: size, lines: lines };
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
    const margin = 96;
    const centered = design.placement === "center";
    const maxWidth = centered ? w - margin * 2 : Math.round(w * 0.68) - margin;
    const layout = noteCoverLayout(ctx, noteCoverTitle || "（題なし）", maxWidth, h - margin * 2);
    const lineHeight = layout.size * 1.35;
    const blockHeight = layout.lines.length * lineHeight;
    let x = margin;
    let top = margin;
    if (centered) {
      ctx.textAlign = "center";
      x = w / 2;
      top = (h - blockHeight) / 2;
    } else {
      ctx.textAlign = design.placement === "bottomRight" ? "right" : "left";
      x = design.placement === "bottomRight" ? w - margin : margin;
      top = design.placement === "topLeft" ? margin : h - margin - blockHeight;
    }
    ctx.textBaseline = "top";
    ctx.fillStyle = design.text;
    ctx.font = "bold " + layout.size + "px " + noteCoverFont;
    for (let i = 0; i < layout.lines.length; i++) {
      ctx.fillText(layout.lines[i], x, top + i * lineHeight + (lineHeight - layout.size) / 2);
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
    vscode.postMessage({ type: "noteCoverSave", dataUrl: dataUrl });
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
  `  var noteCoverFont = ${JSON.stringify(NOTE_COVER_FONT)};\n` +
  COVER_BODY;
