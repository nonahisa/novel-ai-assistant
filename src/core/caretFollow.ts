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
const CARET_LINES_MAX = 9000000;

/** 本文 before の中の位置 at が、本文 after のどこか */
function caretAcross(before, after, at) {
  if (before === after) return at;
  /* 話を開いたとき、画面は空で、そこへ本文が届く。本文の頭のままにする（終わりへ移すと、開いた話が途中から見え、読み上げも途中から始まる） */
  if (before === "") return 0;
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
    /* 行を見比べられなかった所では、範囲の頭ではなく、同じ順番の行から探す */
    const start = place.wide ? place.from + place.nth : place.from;
    for (const step of [0, 1, -1, 2, -2]) {
      const near = start + step;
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
  const similar = caretByLine(line, news, place, col);
  const aligned = caretByAlign(olds, news, place, row, col, similar.row);
  /* 字の突き合わせが短い切れ端しかそろえられない所では、行の全体がずっとよくそろうほうを採る */
  const found = aligned !== null && aligned.own * 2 >= similar.own ? aligned : similar;
  return startOf(found.row) + caretOutOfNotation(line, col, news[found.row], found.col);
}

/** 1字ずつ突き合わせる大きさの上限（前の字数×後の字数）。越えたら、カーソルの行のまわりだけで突き合わせる */
const CARET_CELLS_MAX = 1500000;
/** 突き合わせを途切れさせる重さ。小さいと、離れた所の「は」「。」を拾い集めてそろったことにする */
const CARET_GAP = 6;

/**
 * 変わらない行に挟まれた範囲を、頭から順に1字ずつ突き合わせて、カーソルの前後の字がどこへ行ったかを見る。
 * 順を守るので、似た書き出しの別の行へは飛ばない。行が分かれた・つながった・ルビや文が足されたのも、同じ1つの
 * 決まりで決まる。カーソルのすぐ前の字と続けてそろう字が短すぎれば null
 */
function caretByAlign(olds, news, place, row, col, likely) {
  let oldFrom = place.oldFrom, oldTo = place.oldTo, from = place.from, to = place.to;
  const size = function (lines, start, end) {
    let sum = 1;
    for (let i = start; i < end; i++) sum += lines[i].length + 1;
    return sum;
  };
  /* 大きすぎれば、前はカーソルの行、後はそれにいちばん似た行のまわりだけにする */
  for (let near = 256; size(olds, oldFrom, oldTo) * size(news, from, to) > CARET_CELLS_MAX; near = near >> 1) {
    if (near === 0) return null;
    oldFrom = Math.max(place.oldFrom, row - near);
    oldTo = Math.min(place.oldTo, row + near + 1);
    from = Math.max(place.from, likely - near);
    to = Math.min(place.to, likely + near + 1);
  }
  const old = "\n" + olds.slice(oldFrom, oldTo).join("\n") + "\n";
  const now = "\n" + news.slice(from, to).join("\n") + "\n";
  let at = 1 + col;
  for (let i = oldFrom; i < row; i++) at += olds[i].length + 1;

  const h = old.length, w = now.length, across = w + 1;
  /* run＝直前の字までそろっている形の最大、gap＝途切れている形の最大。trail に来た道を残す。同点なら切れ目を後ろへ寄せる（打っていた所のすぐ後ろに文が足された形と読む） */
  let run = new Int32Array(across).fill(-1000000000), gap = new Int32Array(across).fill(-CARET_GAP);
  const trail = new Uint8Array((h + 1) * across);
  run[0] = 0;
  for (let j = 1; j <= w; j++) trail[j] = 8;
  for (let i = 1; i <= h; i++) {
    const nextRun = new Int32Array(across).fill(-1000000000), nextGap = new Int32Array(across).fill(-CARET_GAP);
    trail[i * across] = 4;
    for (let j = 1; j <= w; j++) {
      let mark = 0;
      if (old[i - 1] === now[j - 1]) {
        const on = run[j - 1], off = gap[j - 1];
        if (on > off) { nextRun[j] = on + 2; mark = 1; } else nextRun[j] = off + 2;
      }
      const up = gap[j], left = nextGap[j - 1], close = nextRun[j] - CARET_GAP;
      if (close >= up && close >= left) nextGap[j] = close;
      else if (up >= left) { nextGap[j] = up; mark |= 4; }
      else { nextGap[j] = left; mark |= 8; }
      trail[i * across + j] = mark;
    }
    run = nextRun;
    gap = nextGap;
  }
  const pair = new Int32Array(h).fill(-1);
  let i = h, j = w, on = run[w] >= gap[w];
  while (i > 0 && j > 0) {
    const mark = trail[i * across + j];
    if (on) { pair[i - 1] = j - 1; on = (mark & 1) === 1; i--; j--; }
    else if (mark & 4) i--;
    else if (mark & 8) j--;
    else on = true;
  }

  const line = olds[row];
  const start = at - col;
  /* カーソルの行の中で、place の字から続けてそろっている字数 */
  const streak = function (place, step) {
    let n = 0;
    for (let k = place; k >= start && k < start + line.length && pair[k] >= 0 && pair[k] === pair[place] + (k - place); k += step) n++;
    return n;
  };
  const head = col > 0 ? streak(at - 1, -1) : 0;
  const foot = col < line.length ? streak(at, 1) : 0;
  let own = head + foot;
  let p = head > 0 ? pair[at - 1] + 1 : foot > 0 ? pair[at] : -1;
  if (own < 2 && own * 2 <= line.length) {
    /* すぐ隣の字だけが変わった（「た。」→「て。」）。行の字の半分以上がそろっていれば、いちばん近いそろった字の隣 */
    let kept = 0;
    let near = -1;
    for (let k = start; k < start + line.length; k++) {
      if (pair[k] < 0) continue;
      kept++;
      if (k < at || near < 0) near = k;
    }
    if (kept === 0 || kept * 2 < line.length) return null;
    own = kept;
    if (foot === 0) p = near < at ? pair[near] + 1 : pair[near];
    /* 行の終わりにいたなら、行の終わり */
    if (col === line.length) while (now[p] !== "\n") p++;
  }
  /* 前の字は離れた切れ端で、後ろのほうがずっと長く続くなら、後ろの字の前 */
  if (head > 0 && foot > 0 && head < 2 && foot > 3) p = pair[at];
  let rowNow = from;
  let begin = 1;
  for (let k = 1; k < p; k++) if (now[k] === "\n") { rowNow++; begin = k + 1; }
  return { row: rowNow, col: p - begin, own: own };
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
 * その範囲の何行目か nth、向かい合う前の本文の範囲 oldFrom〜oldTo。wide なら、大きすぎて行を見比べていない
 */
function caretMatchLine(olds, news, range, row) {
  const height = range.oldTo - range.oldFrom;
  const width = range.newTo - range.newFrom;
  if (height * width > CARET_LINES_MAX) {
    return {
      same: false, wide: true, from: range.newFrom, to: range.newTo, nth: row - range.oldFrom,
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
  /* 文の行を探すとき、空の行は目印にしない（段落を空の行ではさむ原稿では、どの空の行とも組める） */
  const weak = function (line) { return line.trim() === "" && olds[row].trim() !== ""; };
  while (i < height && j < width) {
    const here = best[i * across + j];
    const old = olds[range.oldFrom + i];
    if (old === news[range.newFrom + j] && here === best[(i + 1) * across + j + 1] + weigh(old)) {
      if (i === target) return { same: true, row: range.newFrom + j };
      if (!weak(old)) {
        if (i > target) break;
        lastOld = i;
        lastNew = j;
      }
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
