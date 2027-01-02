/**
 * 話数の範囲を選ぶ、両端につまみのある1本のスライダー（受付 T0135、作者の依頼 2027-01-02
 * 「話数に関しては、レンジスライダーにしてください」。設計書6.38.2）。人物相関図と年表が使う。
 *
 * ブラウザにこの形の部品は無いので、つまみ1つの `range` を2本、同じ所に重ねる。矢印キーでの操作と読み上げは、
 * ふつうの `range` のまま効く。2つのつまみは追い越してよい（小さいほうを「から」と読む。送る前に
 * 各画面の `orderRangeSliders` が入れ替える）ので、同じ話に重なっても、どちらかが動かせなくなることは無い。
 */

/** つまみの直径 */
const THUMB = 14;

export function chapterRangeSliderHtml(fromId: string, toId: string): string {
  return `<span class="range2"><input type="range" id="${fromId}" min="1" max="1" value="1" aria-label="何話から"><input type="range" id="${toId}" min="1" max="1" value="1" aria-label="何話まで"></span>`;
}

export const CHAPTER_RANGE_SLIDER_CSS = `
.range2 { position: relative; display: block; height: 20px; cursor: pointer; --low: 0; --high: 1; }
.range2::before, .range2::after { content: ""; position: absolute; top: 8px; height: 4px; border-radius: 2px; }
.range2::before { left: 0; right: 0; background: var(--vscode-scrollbarSlider-background, var(--vscode-panel-border)); }
/* 選んだ範囲。つまみの真ん中から真ん中まで */
.range2::after {
  left: calc(${THUMB / 2}px + (100% - ${THUMB}px) * var(--low));
  right: calc(${THUMB / 2}px + (100% - ${THUMB}px) * (1 - var(--high)));
  background: var(--vscode-button-background);
}
/* 溝はどちらの欄も押せなくし、つまみだけを押せるようにする（上に重なったほうが、下のつまみを塞がないように） */
.range2 input[type="range"] {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  margin: 0;
  appearance: none;
  background: none;
  pointer-events: none;
}
.range2 input[type="range"]::-webkit-slider-runnable-track { background: none; }
.range2 input[type="range"]::-webkit-slider-thumb {
  appearance: none;
  width: ${THUMB}px;
  height: ${THUMB}px;
  border: 2px solid var(--vscode-editor-background);
  border-radius: 50%;
  background: var(--vscode-button-background);
  pointer-events: auto;
  cursor: grab;
}
.range2 input[type="range"]:focus { outline: none; }
.range2 input[type="range"]:focus-visible::-webkit-slider-thumb { outline: 2px solid var(--vscode-focusBorder); }
.range2.off { opacity: 0.45; pointer-events: none; }
.range2.off input[type="range"]::-webkit-slider-thumb { pointer-events: none; }
`;

/** 2つの画面の台本へ埋める。`paintRange` は値を変えるたびに呼ぶ */
export const CHAPTER_RANGE_SLIDER_SCRIPT = `
/** 選んだ範囲の色を、2つのつまみの間に置く */
function paintRange(from, to) {
  const box = from.parentElement;
  const least = Number(from.min);
  const span = Number(from.max) - least;
  function share(value) { return span > 0 ? (Number(value) - least) / span : 0; }
  const ends = [share(from.value), share(to.value)];
  // 1話しか無ければ、全部を選んでいる
  box.style.setProperty("--low", String(Math.min(ends[0], ends[1])));
  box.style.setProperty("--high", String(span > 0 ? Math.max(ends[0], ends[1]) : 1));
  box.classList.toggle("off", from.disabled);
}
/** 溝を押したら、近いほうのつまみをそこへ動かす */
function watchRange(from, to) {
  from.parentElement.addEventListener("pointerdown", function (event) {
    if (event.target === from || event.target === to || from.disabled || event.button !== 0) return;
    const rect = from.getBoundingClientRect();
    const share = (event.clientX - rect.left - ${THUMB / 2}) / Math.max(1, rect.width - ${THUMB});
    const least = Number(from.min);
    const value = Math.round(least + Math.min(1, Math.max(0, share)) * (Number(from.max) - least));
    const gapFrom = Math.abs(Number(from.value) - value);
    const gapTo = Math.abs(Number(to.value) - value);
    // 2つが重なっているときは、押した側へ動くほうを選ぶ
    const near = gapFrom < gapTo || (gapFrom === gapTo && value < Number(from.value)) ? from : to;
    event.preventDefault();
    near.focus();
    if (Number(near.value) === value) return;
    near.value = String(value);
    near.dispatchEvent(new Event("input"));
    near.dispatchEvent(new Event("change"));
  });
}
`;
