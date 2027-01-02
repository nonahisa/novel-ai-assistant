import { FINDING_LINE_SOURCE } from "../core/findingLineScript";
import { FINDING_TONES } from "../core/sceneMemoRows";

/**
 * 校正の波線を描く、線だけの重ねる層（設計書6.25.15）。原稿エディターの台本へ埋める。
 *
 * **打つ面・組んで書く面・右傍線の欄で、同じ描き方をする。** 字の箱の場所を読んで線を置くだけで、
 * 本文の DOM にも字の描き方にも触らない。下線（text-decoration・::highlight）を使わないのは、
 * 縦書きの組んで書く面で線が字の左に出て、面ごとに見え方が割れるため。
 *
 * 名前の頭は pl。原稿エディターの台本の中の write・compose・rline・rlOn などを使う。
 * この文字列の中に**バッククォートも、ドル記号と波かっこの並びも置かない**。
 */
const LAYER_BODY = `
  const plLayer = document.getElementById("prooflines");
  const plSurface = document.getElementById("surface");
  const plMarks = document.getElementById("marks");
  /** 届いた線と、その位置を数えた本文 */
  let plSent = { text: "", lines: [] };
  /** 線ごとの字の箱。本文か面が変わるまで使い回す（スクロールのたびに作り直さない） */
  let plPlaced = null;
  let plTimer = null;
  /** 色ごとに1本の path（中の線は d にまとめる） */
  const plPaths = new Map();

  function plTake(text, lines) {
    plSent = { text: text, lines: Array.isArray(lines) ? lines : [] };
    plChanged();
  }

  /** 本文・面・字の箱が変わった */
  function plChanged() {
    plPlaced = null;
    plSchedule();
  }

  /** 引き直しは1フレームに1回へまとめる（スクロール・大きさの変化からも来る） */
  function plSchedule() {
    if (plTimer !== null) return;
    if (plSent.lines.length === 0 && plPaths.size === 0) return;
    plTimer = requestAnimationFrame(function () {
      plTimer = null;
      plDraw();
      plWatchOnce();
    });
  }

  /**
   * 引いた次のこまで、面の広がりが変わっていたら引き直す。note の面の題の欄のように、ほかの部品が
   * あとから高さを合わせると、スクロールも大きさの知らせも来ないまま本文だけが動く
   */
  function plWatchOnce() {
    const face = plFace();
    if (face === null || plSent.lines.length === 0) return;
    const before = [face.scrollHeight, face.scrollWidth, face.scrollTop, face.scrollLeft].join(" ");
    requestAnimationFrame(function () {
      if (plTimer !== null) return;
      if ([face.scrollHeight, face.scrollWidth, face.scrollTop, face.scrollLeft].join(" ") !== before) plSchedule();
    });
  }

  function plFace() {
    if (document.body.classList.contains("notepv")) return null;
    if (rlOn) return rline;
    return composeOn ? compose : write;
  }

  /** 並び（start・end の昇順）から、start〜end に掛かるものの最初の番号 */
  function plFirst(count, endAt, start) {
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (endAt(middle) > start) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  function plTextRange(node, start, end) {
    const size = (node.nodeValue || "").length;
    const range = document.createRange();
    range.setStart(node, Math.min(start, size));
    range.setEnd(node, Math.min(end, size));
    return range;
  }

  /** 組んで書く面。ルビ・傍点は親文字に引く（読みの字には引かない） */
  function plPlaceCompose(line, atoms) {
    const found = [];
    let k = plFirst(atoms.length, function (i) { return atoms[i].end; }, line.start);
    for (; k < atoms.length && atoms[k].start < line.end; k++) {
      const atom = atoms[k];
      if (atom.kind === "text") {
        found.push({ box: plTextRange(atom.node, Math.max(0, line.start - atom.start), line.end - atom.start), chunk: null });
      } else if (atom.kind === "chunk") {
        const base = composeChunkBaseNode(atom);
        if (base) found.push({ box: plTextRange(base, 0, Infinity), chunk: atom.node });
      }
    }
    return found;
  }

  /** 右傍線の欄。字の箱（data-i）は本文の順に並んでいる */
  function plPlaceRline(line, spans) {
    const found = [];
    const endAt = function (i) { return Number(spans[i].dataset.i) + Number(spans[i].dataset.n || "1"); };
    let k = plFirst(spans.length, endAt, line.start);
    for (; k < spans.length && Number(spans[k].dataset.i) < line.end; k++) {
      const span = spans[k];
      if (span.textContent === "\\n") continue;
      const ruby = span.closest("ruby");
      found.push({ box: span, chunk: ruby || (span.classList.contains("rl-em") ? span : null) });
    }
    return found;
  }

  /** 打つ面。textarea の字の場所は読めないので、同じ字送りで重ねてある用語の色の層から読む */
  function plPlaceWrite(line, nodes) {
    const found = [];
    let k = plFirst(nodes.length, function (i) { return nodes[i].end; }, line.start);
    for (; k < nodes.length && nodes[k].start < line.end; k++) {
      found.push({
        box: plTextRange(nodes[k].node, Math.max(0, line.start - nodes[k].start), line.end - nodes[k].start),
        chunk: null,
      });
    }
    return found;
  }

  function plPlace(face) {
    if (plSent.lines.length === 0) return [];
    let now;
    let place;
    if (face === rline) {
      if (!rlSession) return [];
      now = rlSession.state().text;
      const spans = rline.querySelectorAll("[data-i]");
      place = function (line) { return plPlaceRline(line, spans); };
    } else if (face === compose) {
      const atoms = composeCurrentAtoms();
      now = composeDomToNotation(compose);
      /* 位置の控えが古い（組み直しの途中）。次の引き直しを待つ */
      if (now.length !== (atoms.length === 0 ? 0 : atoms[atoms.length - 1].end)) return null;
      place = function (line) { return plPlaceCompose(line, atoms); };
    } else {
      now = write.value;
      /* 打っている間は、重ねた層の字が古い。用語の色と同じく隠し、次の便で出す */
      if (!latestMarks || latestMarks.forText !== now || plMarks.classList.contains("stale")) return [];
      const nodes = [];
      let at = 0;
      const walker = document.createTreeWalker(plMarks, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        nodes.push({ node: node, start: at, end: at + node.nodeValue.length });
        at += node.nodeValue.length;
      }
      place = function (line) { return plPlaceWrite(line, nodes); };
    }
    return flShift(plSent.lines, plSent.text, now).map(function (line) {
      return { tone: line.tone, parts: place(line) };
    });
  }

  function plDraw() {
    const face = plFace();
    if (face === null) {
      plPaint(new Map());
      return;
    }
    if (plPlaced === null || plPlaced.face !== face) {
      try {
        plPlaced = { face: face, lines: plPlace(face) };
      } catch (error) {
        /* 線が出ないだけで、入力は動く。ここで止めない */
        plPlaced = { face: face, lines: [] };
      }
    }
    if (plPlaced.lines === null) {
      /* 覚えずに、組み終わったあとの合図（plChanged）で作り直す */
      plPlaced = null;
      plPaint(new Map());
      return;
    }
    /* 場所は先に全部読んでから描く（読む・書くを交互にすると、そのたびに組み直しが走る） */
    const pane = face.getBoundingClientRect();
    const outer = plSurface.getBoundingClientRect();
    const left = pane.left + face.clientLeft;
    const top = pane.top + face.clientTop;
    const width = face.clientWidth;
    const height = face.clientHeight;
    const upright = vertical !== false;
    const drawn = new Map();
    for (const line of plPlaced.lines) {
      const boxes = [];
      for (const part of line.parts) {
        for (const rect of part.box.getClientRects()) {
          const box = { left: rect.left - left, right: rect.right - left, top: rect.top - top, bottom: rect.bottom - top };
          if (box.right < -20 || box.left > width + 20 || box.bottom < -20 || box.top > height + 20) continue;
          /* 縦書きのルビと傍点は字の右に出る。線はその外へ */
          if (upright && part.chunk !== null) box.right = plOutside(part.chunk, box, left);
          boxes.push(box);
        }
      }
      if (boxes.length === 0) continue;
      let d = drawn.get(line.tone) || "";
      for (const run of flRuns(boxes, upright)) d += flWave(run, upright);
      drawn.set(line.tone, d);
    }
    plLayer.style.left = (left - outer.left) + "px";
    plLayer.style.top = (top - outer.top) + "px";
    plLayer.style.width = width + "px";
    plLayer.style.height = height + "px";
    plPaint(drawn);
  }

  /** 縦書きのルビの読み・傍点の右の端 */
  function plOutside(chunk, box, left) {
    const reading = chunk.querySelector("rt");
    if (reading) {
      let right = box.right;
      for (const rect of reading.getClientRects()) {
        const at = rect.right - left;
        /* 読みが次の列へ折り返していたら、その列の分だけを見る */
        if (at > box.right && at - box.right < (box.right - box.left) * 1.5) right = Math.max(right, at);
      }
      return right;
    }
    return box.right + (box.right - box.left) * 0.4;
  }

  function plPaint(drawn) {
    for (const tone of drawn.keys()) {
      if (plPaths.has(tone)) continue;
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("class", "pl-" + tone);
      plLayer.appendChild(path);
      plPaths.set(tone, path);
    }
    for (const [tone, path] of plPaths) {
      const d = drawn.get(tone) || "";
      if (path.getAttribute("d") !== d) path.setAttribute("d", d);
    }
  }

  /* scroll は泡立たないので、面の入れ物で捕まえる（どの面の分もここで受ける） */
  plSurface.addEventListener("scroll", plSchedule, true);
  plSurface.addEventListener("input", plChanged);
  plSurface.addEventListener("compositionend", plChanged);
  /* 画像（note の面）と書体は、読めた時に字の場所が動く */
  plSurface.addEventListener("load", plSchedule, true);
  if (document.fonts) document.fonts.addEventListener("loadingdone", plSchedule);
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(plSchedule).observe(plSurface);
`;

export const FINDING_LINE_LAYER_SCRIPT = FINDING_LINE_SOURCE + LAYER_BODY;

/** 層と線の見た目。色は校正・メモパネルと同じ表から組む（`FINDING_TONES`） */
export function findingLineLayerCss(): string {
  return `/* 校正の波線（設計書6.25.15）。押しても下の字に届く */
#prooflines {
  position: absolute;
  z-index: 3;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
}
#prooflines path {
  fill: none;
  stroke-width: 1.5px;
  stroke-linejoin: round;
}
${Object.entries(FINDING_TONES)
  .map(([key, color]) => `#prooflines .pl-finding-${key} { stroke: ${color}; }`)
  .join("\n")}`;
}
