/**
 * 外から届いた本文（同期・別の窓・拡張機能の書き込み）で画面を入れ直すとき、カーソルを**同じ行の同じ所**へ
 * 移す決まり（設計書6.25.8）。3つの面（打つ面・組んで書く面・右の入力欄）が同じものを使う。
 *
 * 字数の位置をそのまま戻すと、上に行が足されただけで別の行にずれ、続けて打った字がそこへ入る。増減分だけ
 * ずらす形でも、カーソルの上と下が一度に変わると、下の増減までずれに入る。そのため行で見比べる。
 *
 * **正は文字列のほう**（本番のビルドは縮めるので、関数を文字列にすると名前が変わる。`noteImage.ts` と同じ
 * 置き方）。バッククォートも、ドル記号と波かっこの並びも置かない
 */
export const CARET_FOLLOW_SOURCE = String.raw`
/** 行の組を総当たりで見比べる大きさの上限（前の行数×後の行数）。越えたら、1つしか無い行を目印に縮める */
const CARET_LINES_MAX = 1000000;

/** 本文 before の中の位置 at が、本文 after のどこか */
function caretAcross(before, after, at) {
  if (before === after) return at;
  const olds = before.split("\n");
  const news = after.split("\n");
  let row = 0;
  let col = at;
  while (row < olds.length - 1 && col > olds[row].length) {
    col -= olds[row].length + 1;
    row++;
  }
  const startOf = function (line) {
    let sum = 0;
    for (let i = 0; i < line; i++) sum += news[i].length + 1;
    return sum;
  };

  /* 変わった行の範囲（頭と尻のそろう行を除く） */
  let from = 0;
  const shorter = Math.min(olds.length, news.length);
  while (from < shorter && olds[from] === news[from]) from++;
  let tail = 0;
  while (tail < shorter - from && olds[olds.length - 1 - tail] === news[news.length - 1 - tail]) tail++;
  if (row < from) return at;
  if (row >= olds.length - tail) return startOf(row + news.length - olds.length) + col;

  let range = { oldFrom: from, oldTo: olds.length - tail, newFrom: from, newTo: news.length - tail };
  /* 前と後に1つずつしか無い行なら、並びが入れ替わっていてもその行 */
  const only = function (lines, start, end) {
    let found = -1;
    for (let i = start; i < end; i++) {
      if (lines[i] !== olds[row]) continue;
      if (found >= 0) return -1;
      found = i;
    }
    return found;
  };
  if (olds[row].trim() !== "" && only(olds, from, range.oldTo) >= 0) {
    const found = only(news, from, range.newTo);
    if (found >= 0) return startOf(found) + col;
  }
  if ((range.oldTo - range.oldFrom) * (range.newTo - range.newFrom) > CARET_LINES_MAX) {
    range = caretNarrow(olds, news, range, row);
  }
  const place = caretMatchLine(olds, news, range, row);
  if (place.same) return startOf(place.row) + col;

  const line = olds[row];
  /* 空の行で打とうとしていたなら、すぐ近くの空の行へ。ほかの文の終わりに置くと、続きの字がその文に混ざる */
  if (line.trim() === "") {
    for (const step of [0, 1, -1, 2, -2]) {
      const near = place.from + step;
      if (near >= range.newFrom && near < range.newTo && news[near].trim() === "") {
        return startOf(near) + Math.min(col, news[near].length);
      }
    }
  }

  /* カーソルの行そのものが変わった。変わらない行に挟まれた中で、いちばん似た行を選ぶ */
  let best = null;
  for (let i = place.from; i < place.to; i++) {
    const now = news[i];
    const max = Math.min(line.length, now.length);
    let head = 0;
    while (head < max && line[head] === now[head]) head++;
    let foot = 0;
    while (foot < max - head && line[line.length - 1 - foot] === now[now.length - 1 - foot]) foot++;
    /* 句点やかぎ括弧だけがそろう行は、別の文とみなす */
    if ((head + foot) * 2 < max || head + foot === 0) continue;
    if (best === null || head + foot > best.head + best.foot) best = { row: i, head: head, foot: foot };
  }
  if (best !== null) {
    const now = news[best.row];
    if (col <= best.head) return startOf(best.row) + col;
    if (col >= line.length - best.foot) return startOf(best.row) + now.length - (line.length - col);
    return startOf(best.row) + now.length - best.foot;
  }
  /* 行ごと消えた・全部書き換わった。元の所の前の行の終わりへ置く（次の行の頭に置くと、続きの字がその行に混ざる） */
  if (place.from === place.to) return place.from === 0 ? 0 : startOf(place.from) - 1;
  const near = Math.min(place.to - 1, place.from + place.nth);
  return startOf(near) + Math.min(col, news[near].length);
}

/**
 * 選択の範囲を移す。**選んでいた字が外から書き換わっていたら、選択を外して終わりの所へ置く**
 * （選んだままだと、次に打った字が、作者の見ていない字を置き換える）
 */
function caretRangeAcross(before, after, start, end) {
  const to = caretAcross(before, after, end);
  if (start === end) return { start: to, end: to };
  const from = caretAcross(before, after, start);
  return after.slice(from, to) === before.slice(start, end) ? { start: from, end: to } : { start: to, end: to };
}

/** 前と後に1つずつしか無い行を目印に、row を挟む範囲へ縮める */
function caretNarrow(olds, news, range, row) {
  const count = function (lines, from, to) {
    const seen = new Map();
    for (let i = from; i < to; i++) seen.set(lines[i], seen.has(lines[i]) ? -1 : i);
    return seen;
  };
  const inOld = count(olds, range.oldFrom, range.oldTo);
  const inNew = count(news, range.newFrom, range.newTo);
  const pairOf = function (i) {
    if (olds[i].trim() === "" || inOld.get(olds[i]) !== i) return -1;
    const found = inNew.get(olds[i]);
    return found === undefined ? -1 : found;
  };
  const next = { oldFrom: range.oldFrom, oldTo: range.oldTo, newFrom: range.newFrom, newTo: range.newTo };
  for (let i = row - 1; i >= range.oldFrom; i--) {
    const found = pairOf(i);
    if (found >= 0) { next.oldFrom = i + 1; next.newFrom = found + 1; break; }
  }
  for (let i = row + 1; i < range.oldTo; i++) {
    const found = pairOf(i);
    if (found >= next.newFrom) { next.oldTo = i; next.newTo = found; break; }
  }
  return next;
}

/**
 * 行 row の相手。same なら同じ字の行 row。無ければ、変わらない行に挟まれた範囲 from〜to（to は含まない）と、
 * その範囲の何行目か nth
 */
function caretMatchLine(olds, news, range, row) {
  const height = range.oldTo - range.oldFrom;
  const width = range.newTo - range.newFrom;
  if (height * width > CARET_LINES_MAX) {
    return { same: false, from: range.newFrom, to: range.newTo, nth: row - range.oldFrom };
  }
  /* 残り（i 行目から・j 行目から）でそろう重みの最大。空の行は目印として弱いので軽くする */
  const across = width + 1;
  const best = new Uint32Array((height + 1) * across);
  const weigh = function (line) { return line.trim() === "" ? 1 : 1000; };
  for (let i = height - 1; i >= 0; i--) {
    const old = olds[range.oldFrom + i];
    for (let j = width - 1; j >= 0; j--) {
      const skip = Math.max(best[(i + 1) * across + j], best[i * across + j + 1]);
      best[i * across + j] =
        old === news[range.newFrom + j] ? Math.max(skip, best[(i + 1) * across + j + 1] + weigh(old)) : skip;
    }
  }
  let i = 0;
  let j = 0;
  let lastOld = -1;
  let lastNew = -1;
  const target = row - range.oldFrom;
  while (i < height && j < width) {
    const here = best[i * across + j];
    const old = olds[range.oldFrom + i];
    if (old === news[range.newFrom + j] && here === best[(i + 1) * across + j + 1] + weigh(old)) {
      if (i === target) return { same: true, row: range.newFrom + j };
      if (i > target) break;
      lastOld = i;
      lastNew = j;
      i++;
      j++;
    } else if (best[(i + 1) * across + j] === here) i++;
    else j++;
  }
  const to = i > target && i < height && j < width ? j : width;
  return { same: false, from: range.newFrom + lastNew + 1, to: range.newFrom + to, nth: target - lastOld - 1 };
}
`;

export interface CaretFollowRules {
  caretAcross(before: string, after: string, at: number): number;
  caretRangeAcross(before: string, after: string, start: number, end: number): { start: number; end: number };
}

/** 試験用。画面と同じ文字列から作る */
export function caretFollowRules(): CaretFollowRules {
  return new Function(CARET_FOLLOW_SOURCE + "\nreturn { caretAcross, caretRangeAcross };")() as CaretFollowRules;
}
