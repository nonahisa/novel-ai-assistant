/**
 * 校正の波線（設計書6.25.15）の、画面の側の計算。WebView へ埋める JavaScript の文字列
 * （`rightImeLineScript.ts` と同じ置き方。試験は同じ文字列を `new Function` で動かす）。
 * DOM には触らない。**バッククォートも、ドル記号と波かっこの並びも置かない。**
 */
export const FINDING_LINE_SOURCE = `
/**
 * 届いた線を、いま画面にある本文へ写す。
 *
 * 打った直後と変換中は、画面の字が先へ進んでいる。変わった所に掛かる線は捨て、うしろの線は
 * 増減した字数だけずらす。**字を探して置き直さない**——「よい。よい。」のように同じ語が並ぶ所で、
 * 隣の語に線が乗るため。
 *
 * 同じ字が続く所では、どこに入れたのかが1つに決まらない（「ああ」に「あ」を足した）。ありうる所の
 * どれかに掛かる線は、全部捨てる。
 */
function flShift(lines, sent, now) {
  if (lines.length === 0) return lines;
  if (sent === now) return lines;
  const short = Math.min(sent.length, now.length);
  let head = 0;
  while (head < short && sent.charCodeAt(head) === now.charCodeAt(head)) head++;
  let tail = 0;
  while (tail < short && sent.charCodeAt(sent.length - 1 - tail) === now.charCodeAt(now.length - 1 - tail)) tail++;
  const grown = now.length - sent.length;
  /* 変わった所の、いちばん手前の始まりと、いちばんうしろの終わり（sent の位置） */
  const first = Math.min(head, sent.length - tail, now.length - tail);
  const last = Math.max(head, sent.length - tail, head - grown);
  const kept = [];
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k];
    if (line.to <= first) kept.push(line);
    else if (line.from >= last) {
      kept.push({ start: line.start + grown, end: line.end + grown, from: line.from + grown, to: line.to + grown, tone: line.tone });
    }
  }
  return kept;
}

/**
 * 字の箱（left・top・right・bottom）を、同じ列（横書きは同じ行）で続くものどうしつなぐ。
 * side は線を引く側の辺（縦書きは右、横書きは下）。返すのは { at, from, to }：辺の場所と、線の始まりと終わり
 */
function flRuns(boxes, vertical) {
  const runs = [];
  let last = null;
  for (let k = 0; k < boxes.length; k++) {
    const box = boxes[k];
    const at = vertical ? box.right : box.bottom;
    const from = vertical ? box.top : box.left;
    const to = vertical ? box.bottom : box.right;
    if (!(to > from)) continue;
    /* 縦中横は字の箱が少し細いので、字の太さの3割までの段差はつないで外側に揃える（ルビの外へ出た線は分ける） */
    const loose = (vertical ? box.right - box.left : box.bottom - box.top) * 0.3;
    /* 1px は字の箱の端数。離れていれば別の列か、あいだに線を引かない字がある */
    if (last !== null && Math.abs(last.at - at) < loose && from <= last.to + 1 && from >= last.from) {
      last.to = Math.max(last.to, to);
      last.at = Math.max(last.at, at);
    } else {
      last = { at: at, from: from, to: to };
      runs.push(last);
    }
  }
  return runs;
}

/** 波線1本の path の d。山の幅は4px、高さは2px（太さ1.5pxで、変換中の細い線と見分けがつく） */
function flWave(run, vertical) {
  const step = 2;
  const high = 2;
  const base = run.at + 1;
  let d = '';
  let up = false;
  for (let p = run.from; ; p += step) {
    const along = Math.min(p, run.to);
    const across = base + (up ? high : 0);
    d += (d === '' ? 'M' : 'L') + (vertical ? across.toFixed(1) + ' ' + along.toFixed(1) : along.toFixed(1) + ' ' + across.toFixed(1));
    up = !up;
    if (p >= run.to) break;
  }
  return d;
}
`;
