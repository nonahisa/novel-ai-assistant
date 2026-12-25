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
    /* 空の行が消えた。前の行の終わりへ */
    if (place.to - place.from < place.oldTo - place.oldFrom) {
      const above = Math.min(place.to, place.from + place.nth);
      return above === 0 ? 0 : startOf(above) - 1;
    }
  }

  /* 行ごと消えた。元の所の前の行の終わりへ置く（次の行の頭に置くと、続きの字がその行に混ざる） */
  if (place.from === place.to) return place.from === 0 ? 0 : startOf(place.from) - 1;

  /* カーソルの行そのものが変わった。変わらない行に挟まれた中で行き先を選ぶ */
  const context = caretByContext(olds, news, place, row, col);
  const similar = caretByLine(line, news, place, col);
  /* 行の終わりなど、前後の字が短くしかそろわない所では、行の全体がずっとよくそろうほうを採る */
  const found = context !== null && context.own * 2 >= similar.own ? context : similar;
  return startOf(found.row) + caretOutOfNotation(line, col, news[found.row], found.col);
}

/** 前後の字を見比べる長さの上限（同じ文の並ぶ原稿で、見比べが長くなりすぎないように） */
const CARET_CONTEXT_MAX = 60;

/**
 * カーソルの前後の字が、いちばん長くそろう所。行が分かれた・つながった・行をまたいで削られたときは、
 * 行どうしを見比べても行き先が決まらない。同じだけそろう所が並ぶときは、元の場所に近い行。
 * 偶然の一致（「た。」など）しか無ければ null
 */
function caretByContext(olds, news, place, row, col) {
  const line = olds[row];
  const old = "\n" + olds.slice(place.oldFrom, place.oldTo).join("\n") + "\n";
  const now = "\n" + news.slice(place.from, place.to).join("\n") + "\n";
  let at = 1 + col;
  for (let i = place.oldFrom; i < row; i++) at += olds[i].length + 1;
  let best = null;
  let rowNow = place.from;
  let start = 1;
  /* 行の頭からカーソルまでがそのままの所 */
  const kept = [];
  for (let p = 1; p < now.length; p++) {
    let head = 0;
    while (head < CARET_CONTEXT_MAX && head < at && head < p && old[at - 1 - head] === now[p - 1 - head]) head++;
    let foot = 0;
    while (foot < CARET_CONTEXT_MAX && at + foot < old.length && p + foot < now.length && old[at + foot] === now[p + foot]) foot++;
    const own = Math.min(head, col) + Math.min(foot, line.length - col);
    if (own >= 2 || (own > 0 && own * 2 >= line.length)) {
      const far = Math.abs(rowNow - place.from - place.nth);
      const sum = head + foot;
      const here = { row: rowNow, col: p - start, own: own, sum: sum, far: far, foot: foot };
      if (best === null || sum > best.sum || (sum === best.sum && far < best.far)) best = here;
      if (col >= 3 && head >= Math.min(col, CARET_CONTEXT_MAX)) kept.push(here);
    }
    if (now[p] === "\n") { rowNow++; start = p + 1; }
  }
  if (best === null) return null;
  /*
    すぐ後ろに文が足されると、足された文の後ろのほうがよくそろう。行の頭からカーソルまでがそのままの所が、
    選んだ行の中か、そこから分かれた手前の行にあれば、そちら。ほかの行からは採らない（同じ書き出しの別の行へ飛ぶ）
  */
  const rest = Math.min(line.length - col, CARET_CONTEXT_MAX);
  let twin = false;
  for (let i = Math.max(place.oldFrom, row - 2); i < row; i++) {
    if (olds[i].slice(0, col) === line.slice(0, col)) twin = true;
  }
  let chosen = null;
  for (const here of kept) {
    const above = best.row - here.row;
    if (above !== 0 && (above < 0 || above > 2 || twin || best.foot < rest)) continue;
    if (chosen === null || here.row > chosen.row || (here.row === chosen.row && here.sum > chosen.sum)) chosen = here;
  }
  return chosen !== null ? chosen : best;
}

/**
 * 頭と尻のそろう字がいちばん多い行の、同じ所。似た行が無ければ、元の場所に当たる行。
 * own は、カーソルがそろった字の側にあるときの、そろった字数（無ければ 0）
 */
function caretByLine(line, news, place, col) {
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
    const far = Math.abs(i - place.from - place.nth);
    if (best === null || head + foot > best.head + best.foot || (head + foot === best.head + best.foot && far < best.far)) {
      best = { row: i, head: head, foot: foot, far: far };
    }
  }
  const row = best !== null ? best.row : Math.min(place.to - 1, place.from + place.nth);
  const now = news[row];
  /* 字下げだけがそろうのは、そろったうちに入れない */
  const covered = best !== null && ((col <= best.head && line.slice(0, best.head).trim() !== "") || (best.foot > 0 && col >= line.length - best.foot));
  const own = covered ? best.head + best.foot : 0;
  /* 行の終わりで打っていたなら、行の終わり（文の途中に置くと、続きの字がその文に混ざる） */
  if (col >= line.length) return { row: row, col: now.length, own: own };
  if (best === null || col <= best.head) return { row: row, col: Math.min(col, now.length), own: own };
  return { row: row, col: now.length - Math.min(best.foot, line.length - col), own: own };
}

/**
 * 外から付いたルビ・傍点の記法の中や、絵文字の片割れの間へは置かない（打った字で記法や絵文字が壊れる）。
 * もともと記法の中で打っていたなら、そのまま
 */
function caretOutOfNotation(line, col, now, at) {
  const around = function (text, place) {
    const marks =
      /\{\{[^{}]+\}\}|\{[^{}|]+\|[^{}]+\}|《《[^《》]+》》|[|｜][^|｜《》]+《[^《》]+》|[一-龠々〆ヶ]{1,20}《[^《》]+》/g;
    for (let hit = marks.exec(text); hit !== null; hit = marks.exec(text)) {
      const end = hit.index + hit[0].length;
      if (hit.index < place && place < end) return { start: hit.index, end: end };
    }
    return null;
  };
  const mark = around(now, at);
  if (mark !== null && around(line, col) === null) {
    /* 記法の頭の括弧のすぐ後ろ＝付いた字の前にいた */
    return /^[{《|｜]+$/.test(now.slice(mark.start, at)) ? mark.start : mark.end;
  }
  const code = now.charCodeAt(at);
  const prev = at > 0 ? now.charCodeAt(at - 1) : 0;
  return code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff ? at + 1 : at;
}

/**
 * 選択の範囲を移す。**選んでいた字が外から書き換わっていたら、選択を外して終わりの所へ置く**
 * （選んだままだと、次に打った字が、作者の見ていない字を置き換える）
 */
function caretRangeAcross(before, after, start, end) {
  const to = caretAcross(before, after, end);
  if (start === end) return { start: to, end: to };
  /* 終わりが次の行の頭にあると、間に行が足されただけで離れる。選んだ字の長さで見る */
  const from = caretAcross(before, after, start);
  const last = from + end - start;
  return after.slice(from, last) === before.slice(start, end) ? { start: from, end: last } : { start: to, end: to };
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
 * その範囲の何行目か nth、向かい合う前の本文の範囲 oldFrom〜oldTo
 */
function caretMatchLine(olds, news, range, row) {
  const height = range.oldTo - range.oldFrom;
  const width = range.newTo - range.newFrom;
  if (height * width > CARET_LINES_MAX) {
    return {
      same: false, from: range.newFrom, to: range.newTo, nth: row - range.oldFrom,
      oldFrom: range.oldFrom, oldTo: range.oldTo,
    };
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
  const closed = i > target && i < height && j < width;
  return {
    same: false,
    from: range.newFrom + lastNew + 1,
    to: range.newFrom + (closed ? j : width),
    nth: target - lastOld - 1,
    oldFrom: range.oldFrom + lastOld + 1,
    oldTo: range.oldFrom + (closed ? i : height),
  };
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
