import {
  isInsideDialogue,
  type NotationEpisode,
  type NotationVariantGroup,
} from "./notationVariants";
import { quotedSpans, type QuotedSpan } from "./quotedSpans";

/**
 * 揺れている語の書き方が、**何話あたりから替わったか**（設計書6.8.9）。
 * 主な書き方が替わった形と、混ざっていた片方がほとんど出なくなった形を見る。
 *
 * **言えないときは何も言わない。** 1話に出る語は1、2回のことが多く、
 * たまたまの偏りはいくらでも境に見える。間違った境を1つ見せると、作者は
 * 無い変化を探して読み返すことになるので、見逃すほうを選ぶ。
 *
 * AIは使わない。VS Code APIにも依存しない。
 */

/** 境の前と後ろに、その語の出る話がそれぞれ何話要るか */
export const SHIFT_MIN_EPISODES = 5;
/** 境の前と後ろに、その語の出現がそれぞれ何回要るか */
export const SHIFT_MIN_OCCURRENCES = 8;
/** 出現の数で見て、主な書き方が占める割合の下限 */
export const SHIFT_MIN_SHARE = 0.8;
/** 話の数で見た割合の下限。片側が6話以下なら、外れの話を1つも許さない */
export const SHIFT_MIN_EPISODE_SHARE = 0.85;
/** 逆の書き方の話がこれだけ続いたら、行ったり来たりとみなす */
export const SHIFT_BACK_RUN = 3;
/** 境の片側の両端（作品の最初・最後）では、これだけ続けば行ったり来たりとみなす */
export const SHIFT_BACK_RUN_AT_EDGE = 2;
/** 境の手前で、その語の出ない話がこれより続いたら、境の場所を言わない */
export const SHIFT_MAX_GAP = 5;

/** 消えた書き方を言うのに、境の前と後ろに、その語の出る話がそれぞれ何話要るか */
export const FADE_MIN_EPISODES = 10;
/** 境の前で、消えた書き方の出る話が何話要るか */
export const FADE_MIN_HEAD_HITS = 5;
/** 境の前で、消えた書き方の出る話の割合の下限 */
export const FADE_MIN_HEAD_EPISODE_SHARE = 0.2;
/** 境の前で、消えた書き方もほかの書き方も、これだけは占めること（出現で） */
export const FADE_MIN_HEAD_SHARE = 0.1;
/** 境の前を3つに分けたどこでも、占める割合が、前ぜんたいのこの倍は要る */
export const FADE_MIN_THIRD_RATIO = 1 / 3;
/** 境の後ろで、主な書き方のほかが占めてよい割合（出現で） */
export const FADE_MAX_TAIL_SHARE = 0.03;
/** 同じ混ざり方のまま、出る話がたまたまここまで前に寄る確率の上限 */
export const FADE_MAX_CHANCE_OF_SPLIT = 1e-4;
/** 前の割合のまま続いて、後ろの話にたまたまこれだけしか出ない確率の上限 */
export const FADE_MAX_CHANCE_OF_ABSENCE = 1e-3;

/** 1話ぶんの、書き方ごとの回数 */
export interface NotationEpisodeCount {
  episode: NotationEpisode;
  counts: ReadonlyMap<string, number>;
}

export interface NotationShift {
  /** 替わったあとの書き方が主になった最初の話 */
  episode: NotationEpisode;
  from: string;
  to: string;
}

/**
 * 主な書き方が替わった境を1つ探す。言い切れなければ `undefined`。
 *
 * 1. 「前は A、後ろは B」と見たときに外れる出現がいちばん少ない所を境にする
 *    （同じ数なら早いほう）
 * 2. その境が下限をすべて満たすかを見る。満たさなければ何も言わない
 *    ——満たす別の境を探し直さない。いちばん良い境が弱いなら、境は無い
 *
 * @param series 話の並びの順。**語の出ない話は入れない**
 */
export function findNotationShift(
  series: readonly NotationEpisodeCount[]
): NotationShift | undefined {
  if (series.length < SHIFT_MIN_EPISODES * 2) return undefined;

  const after = new Map<string, number>();
  let total = 0;
  for (const { counts } of series) {
    for (const [surface, count] of counts) {
      after.set(surface, (after.get(surface) ?? 0) + count);
      total += count;
    }
  }

  const before = new Map<string, number>();
  let best: { at: number; from: string; to: string; misses: number } | undefined;
  for (let at = 1; at < series.length; at++) {
    for (const [surface, count] of series[at - 1].counts) {
      before.set(surface, (before.get(surface) ?? 0) + count);
      after.set(surface, (after.get(surface) ?? 0) - count);
    }
    const from = mainForm(before);
    const to = mainForm(after);
    if (from === undefined || to === undefined || from === to) continue;
    const misses = total - (before.get(from) ?? 0) - (after.get(to) ?? 0);
    if (!best || misses < best.misses) best = { at, from, to, misses };
  }
  if (!best) return undefined;

  const head = series.slice(0, best.at);
  const tail = series.slice(best.at);
  if (!isSteady(head, best.from) || !isSteady(tail, best.to)) return undefined;

  const gap = tail[0].episode.order - head[head.length - 1].episode.order - 1;
  if (gap > SHIFT_MAX_GAP) return undefined;

  return { episode: tail[0].episode, from: best.from, to: best.to };
}

/** いちばん多い書き方。**同数なら決めない**（どちらが主とも言えない） */
function mainForm(counts: ReadonlyMap<string, number>): string | undefined {
  let main: string | undefined;
  let most = 0;
  for (const [surface, count] of counts) {
    if (count > most) {
      main = surface;
      most = count;
    } else if (count === most) {
      main = undefined;
    }
  }
  return main;
}

/** 境の片側で、その書き方が続けて主になっているか */
function isSteady(
  side: readonly NotationEpisodeCount[],
  surface: string
): boolean {
  if (side.length < SHIFT_MIN_EPISODES) return false;

  let total = 0;
  let hits = 0;
  for (const { counts } of side) {
    for (const count of counts.values()) total += count;
    hits += counts.get(surface) ?? 0;
  }
  if (total < SHIFT_MIN_OCCURRENCES || hits / total < SHIFT_MIN_SHARE) {
    return false;
  }

  // **話の数でも見る。** 1話に30回出る話があると、出現の割合はその1話で決まる
  const agrees = side.map(({ counts }) => mainForm(counts) === surface);
  if (agrees.filter(Boolean).length / side.length < SHIFT_MIN_EPISODE_SHARE) {
    return false;
  }

  let run = 0;
  for (let index = 0; index < agrees.length; index++) {
    run = agrees[index] ? 0 : run + 1;
    const atEdge = run === index + 1 || index === agrees.length - 1;
    if (run >= (atEdge ? SHIFT_BACK_RUN_AT_EDGE : SHIFT_BACK_RUN)) return false;
  }
  return true;
}

/** 混ざっていた書き方の片方が、ほとんど出なくなった所 */
export interface NotationFade {
  /** ほとんど出なくなってからの、最初の話 */
  episode: NotationEpisode;
  /** 出なくなった書き方 */
  gone: string;
}

/**
 * 混ざっていた書き方の片方が、ほとんど出なくなった境を1つ探す。
 * 言い切れなければ `undefined`。主な書き方は前も後ろも同じでよい。
 *
 * `findNotationShift` と同じく、いちばん境らしい所を1つ選んでから下限を見る。
 * 満たさなくても、別の境は探し直さない。
 *
 * @param series 話の並びの順。**語の出ない話は入れない**
 */
export function findNotationFade(
  series: readonly NotationEpisodeCount[]
): NotationFade | undefined {
  if (series.length < FADE_MIN_EPISODES * 2) return undefined;

  const totals = series.map(({ counts }) => sum([...counts.values()]));
  const surfaces = new Set(series.flatMap(({ counts }) => [...counts.keys()]));
  let best: { at: number; gone: string; fit: number } | undefined;
  for (const surface of surfaces) {
    const hits = series.map(({ counts }) => counts.get(surface) ?? 0);
    const allHits = sum(hits);
    const allTotal = sum(totals);
    let headHits = 0;
    let headTotal = 0;
    for (let at = 1; at < series.length; at++) {
      headHits += hits[at - 1];
      headTotal += totals[at - 1];
      // 「ここから出ない」と言う話に、その書き方が出ていてはいけない
      if (hits[at - 1] === 0 || hits[at] > 0) continue;
      const tailHits = allHits - headHits;
      const tailTotal = allTotal - headTotal;
      if (headHits / headTotal <= tailHits / tailTotal) continue;
      // 前と後ろを別々の割合と見たときの当てはまり。確率のいちばん低い所を選ぶと、
      // あとに散った戻りまで前に含めて、境が後ろへ寄る
      const fit =
        logLikelihood(headHits, headTotal) + logLikelihood(tailHits, tailTotal);
      if (!best || fit > best.fit) best = { at, gone: surface, fit };
    }
  }
  if (!best) return undefined;

  const { at, gone } = best;
  const head = series.slice(0, at);
  const tail = series.slice(at);
  const gap = tail[0].episode.order - head[head.length - 1].episode.order - 1;
  if (gap > SHIFT_MAX_GAP) return undefined;
  if (!isMixedThroughout(head, gone) || !isAlmostGone(tail, gone)) {
    return undefined;
  }

  // **たまたま出なかっただけでないか。** 回数でなく話で数える——1話の中では
  // 書き方がまとまりやすく、10回出ても、選んだのは1度きりのことがある
  const headEpisodes = episodesWith(head, gone);
  const tailEpisodes = episodesWith(tail, gone);
  if (
    chanceOfSplit(
      series.length,
      headEpisodes + tailEpisodes,
      tail.length,
      tailEpisodes
    ) > FADE_MAX_CHANCE_OF_SPLIT
  ) {
    return undefined;
  }
  // 上の見方は、語の出る回数が後ろで減った作品に甘い（1話に何回も出れば両方の
  // 書き方が出やすく、1回なら片方しか出ない）。1話に1度だけ選ぶとみて、もう一度見る
  if (
    chanceOfAbsence(tail.length, shareOf(head, gone), tailEpisodes) >
    FADE_MAX_CHANCE_OF_ABSENCE
  ) {
    return undefined;
  }

  return { episode: tail[0].episode, gone };
}

/** 境の前で、その書き方が一部の話に固まらず、広く出ているか */
function isMixedThroughout(
  head: readonly NotationEpisodeCount[],
  surface: string
): boolean {
  if (head.length < FADE_MIN_EPISODES) return false;
  const hits = episodesWith(head, surface);
  if (
    hits < FADE_MIN_HEAD_HITS ||
    hits / head.length < FADE_MIN_HEAD_EPISODE_SHARE
  ) {
    return false;
  }
  // 前がほとんどその書き方だけなら、混ざっていたのではなく「替わった」の話で、
  // それを言うかは `findNotationShift` の下限が決めている
  const share = shareOf(head, surface);
  if (share < FADE_MIN_HEAD_SHARE || 1 - share < FADE_MIN_HEAD_SHARE) {
    return false;
  }

  // 途中の数話だけ書き方が違ったのを「それまで混ざっていた」と言わない。
  // 出る話の数で見ると、打ち間違い1つの話も1話に数えて、通ってしまう
  return [0, 1, 2].every((third) => {
    const part = head.slice(
      Math.floor((head.length * third) / 3),
      Math.floor((head.length * (third + 1)) / 3)
    );
    return shareOf(part, surface) >= share * FADE_MIN_THIRD_RATIO;
  });
}

/** 境の後ろで、ほかの1つの書き方だけに近く、その書き方が続けて戻らないか */
function isAlmostGone(
  tail: readonly NotationEpisodeCount[],
  surface: string
): boolean {
  if (tail.length < FADE_MIN_EPISODES) return false;

  const counts = new Map<string, number>();
  for (const one of tail) {
    for (const [form, count] of one.counts) {
      counts.set(form, (counts.get(form) ?? 0) + count);
    }
  }
  const main = mainForm(counts);
  if (main === undefined || main === surface) return false;
  // 戻りは回数でなく割合で許す。長い作品では、ほぼ消えていても散って何度か出る
  if (1 - shareOf(tail, main) > FADE_MAX_TAIL_SHARE) return false;

  let run = 0;
  for (let index = 0; index < tail.length; index++) {
    run = tail[index].counts.has(surface) ? run + 1 : 0;
    const atEnd = index === tail.length - 1;
    if (run >= (atEnd ? SHIFT_BACK_RUN_AT_EDGE : SHIFT_BACK_RUN)) return false;
  }
  return true;
}

function episodesWith(
  side: readonly NotationEpisodeCount[],
  surface: string
): number {
  return side.filter(({ counts }) => counts.has(surface)).length;
}

function shareOf(
  side: readonly NotationEpisodeCount[],
  surface: string
): number {
  const total = sum(side.map(({ counts }) => sum([...counts.values()])));
  return sum(side.map(({ counts }) => counts.get(surface) ?? 0)) / total;
}

function sum(values: readonly number[]): number {
  return values.reduce((left, right) => left + right, 0);
}

function logLikelihood(hits: number, total: number): number {
  if (hits === 0 || hits === total) return 0;
  const share = hits / total;
  return hits * Math.log(share) + (total - hits) * Math.log(1 - share);
}

/**
 * `all` 話のうち `hits` 話にその書き方が出る作品で、話の順がでたらめだったとき、
 * 後ろの `tail` 話に `seen` 話以下しか出ない確率（超幾何分布）
 */
function chanceOfSplit(
  all: number,
  hits: number,
  tail: number,
  seen: number
): number {
  const choose = logChoose(all);
  let chance = 0;
  for (let count = Math.max(0, tail - (all - hits)); count <= seen; count++) {
    chance += Math.exp(
      choose(hits, count) + choose(all - hits, tail - count) - choose(all, tail)
    );
  }
  return chance;
}

/** 1話ごとに `share` の割合で出るとき、`tail` 話のうち `seen` 話以下にしか出ない確率 */
function chanceOfAbsence(tail: number, share: number, seen: number): number {
  if (share >= 1) return seen >= tail ? 1 : 0;
  const choose = logChoose(tail);
  let chance = 0;
  for (let count = 0; count <= seen; count++) {
    chance += Math.exp(
      choose(tail, count) +
        count * Math.log(share) +
        (tail - count) * Math.log(1 - share)
    );
  }
  return chance;
}

/** 組み合わせの数の対数。**対数で持つ**（219話の組み合わせは数の上限を超えうる） */
function logChoose(max: number): (from: number, pick: number) => number {
  const factorial = [0];
  for (let n = 1; n <= max; n++) factorial.push(factorial[n - 1] + Math.log(n));
  return (from, pick) => factorial[from] - factorial[pick] - factorial[from - pick];
}

/** 地の文と台詞、それぞれの境 */
export interface NotationShifts {
  narration?: NotationShift | NotationFade;
  dialogue?: NotationShift | NotationFade;
  /** その語が、地の文と台詞の両方に出ているか */
  inBoth: boolean;
}

/**
 * 組ごとに境を探す関数を作る。
 *
 * **地の文と台詞は分けて数える。** 台詞の書き方は人物で決まることがあり、
 * 混ぜると「台詞の多い話」が書き方の境に見える。
 *
 * 同じ行に別の組の語が並ぶことは多いので、行ごとの台詞の範囲は使い回す。
 */
export function createNotationShiftFinder(): (
  group: NotationVariantGroup
) => NotationShifts {
  const spansOfLine = new Map<string, readonly QuotedSpan[]>();
  const spansOf = (lineText: string): readonly QuotedSpan[] => {
    let spans = spansOfLine.get(lineText);
    if (!spans) {
      spans = quotedSpans(lineText);
      spansOfLine.set(lineText, spans);
    }
    return spans;
  };

  return (group) => {
    // 数字の組は語ではなく幅の組で、台詞の手がかり（`dialogueOnlySurfaces`）も見ない
    if (group.kind === "digit_width") return { inBoth: false };

    const narration = new Map<number, EpisodeTally>();
    const dialogue = new Map<number, EpisodeTally>();
    for (const form of group.forms) {
      for (const occurrence of form.occurrences) {
        const episode = occurrence.episode;
        if (!episode) continue;
        const inside = isInsideDialogue(
          occurrence,
          form.surface.length,
          spansOf(occurrence.lineText)
        );
        const tallies = inside ? dialogue : narration;
        let tally = tallies.get(episode.order);
        if (!tally) {
          tally = { episode, counts: new Map() };
          tallies.set(episode.order, tally);
        }
        tally.counts.set(
          form.surface,
          (tally.counts.get(form.surface) ?? 0) + 1
        );
      }
    }

    return {
      narration: findTurn(inOrder(narration)),
      dialogue: findTurn(inOrder(dialogue)),
      inBoth: narration.size > 0 && dialogue.size > 0,
    };
  };
}

/** 替わったと言えるときはそちらを言い、言えないときだけ、消えた書き方を見る */
function findTurn(
  series: readonly NotationEpisodeCount[]
): NotationShift | NotationFade | undefined {
  return findNotationShift(series) ?? findNotationFade(series);
}

interface EpisodeTally {
  episode: NotationEpisode;
  counts: Map<string, number>;
}

/** 出現は書き方ごとに並んでいるので、話の並びへ直す */
function inOrder(tallies: ReadonlyMap<number, EpisodeTally>): EpisodeTally[] {
  return [...tallies.values()].sort(
    (left, right) => left.episode.order - right.episode.order
  );
}

/**
 * 一覧に出す1行。「第12話あたりから「よい」」「第60話あたりから「事」がほとんど
 * 出ない」。言えることが無ければ空文字。
 *
 * 地の文だけ・台詞だけの話なら、そう書く。片方のことを作品全体のことのように
 * 言うと、作者が確かめに行ったときに食い違う。
 */
export function describeNotationShifts(
  group: Pick<NotationVariantGroup, "forms">,
  shifts: NotationShifts
): string {
  const narration = shiftText(group, shifts.narration);
  const dialogue = shiftText(group, shifts.dialogue);
  // 起きたことが同じなら1つにまとめる。2つ並べると、狭い窓で後ろの例が見えなくなる
  if (narration && dialogue && narration.what === dialogue.what) {
    const aside =
      narration.label === dialogue.label ? "" : `（台詞は${dialogue.label}）`;
    return `${narration.label}${aside}あたりから${narration.what}`;
  }
  return [
    narration && `${shifts.inBoth ? "地の文は" : ""}${narration.label}あたりから${narration.what}`,
    dialogue && `${shifts.inBoth ? "台詞は" : ""}${dialogue.label}あたりから${dialogue.what}`,
  ]
    .filter(Boolean)
    .join("、");
}

function shiftText(
  group: Pick<NotationVariantGroup, "forms">,
  shift: NotationShift | NotationFade | undefined
): { label: string; what: string } | undefined {
  // 見出しが1つに決まらない話には、番号を想像で振らない
  if (!shift || shift.episode.label === null) return undefined;
  const faded = "gone" in shift;
  const surface = faded ? shift.gone : shift.to;
  const form = group.forms.find((candidate) => candidate.surface === surface);
  const name = `「${form?.display ?? surface}」`;
  return {
    label: shift.episode.label,
    what: faded ? `${name}がほとんど出ない` : name,
  };
}
