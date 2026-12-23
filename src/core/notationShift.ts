import {
  isInsideDialogue,
  type NotationEpisode,
  type NotationVariantGroup,
} from "./notationVariants";
import { quotedSpans, type QuotedSpan } from "./quotedSpans";

/**
 * 揺れている語の主な書き方が、**何話あたりから替わったか**（設計書6.8.9）。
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

/** 地の文と台詞、それぞれの境 */
export interface NotationShifts {
  narration?: NotationShift;
  dialogue?: NotationShift;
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
      narration: findNotationShift(inOrder(narration)),
      dialogue: findNotationShift(inOrder(dialogue)),
      inBoth: narration.size > 0 && dialogue.size > 0,
    };
  };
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
 * 一覧に出す1行。「第12話あたりから「よい」」。言えることが無ければ空文字。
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
  if (narration && narration === dialogue) return narration;
  return [
    narration && (shifts.inBoth ? `地の文は${narration}` : narration),
    dialogue && (shifts.inBoth ? `台詞は${dialogue}` : dialogue),
  ]
    .filter(Boolean)
    .join("、");
}

function shiftText(
  group: Pick<NotationVariantGroup, "forms">,
  shift: NotationShift | undefined
): string {
  // 見出しが1つに決まらない話には、番号を想像で振らない
  if (!shift || shift.episode.label === null) return "";
  const form = group.forms.find((candidate) => candidate.surface === shift.to);
  return `${shift.episode.label}あたりから「${form?.display ?? shift.to}」`;
}
