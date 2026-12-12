import {
  collectedEpisodeIndexAt,
  collectedEpisodeStarts,
  parseCollectedFile,
} from "./collectedFile";
import { episodePlotFileName } from "./resumeSheet";
import { parseEpisodeFileName } from "./episodeParser";
// `paths.ts` ではなく `pathText.ts` を使う。`paths.ts` は `vscode` を import して
// おり、モバイル版（ソースを直に借りる）の型検査とブランチの外で落ちる。
// 比べ方・名前の取り方は `paths.ts` が `export *` で流しているものと同じ
import * as pathText from "./pathText";
import type { EpisodeFile } from "../models/types";
import {
  TIMESTAMPED_NAME_TRIES,
  timestampedFileNameCandidates,
} from "./timestampedFileName";

/**
 * 単話プロットの並び（設計書6.36・6.4.8。作者の依頼、2026-09-23
 * 「プロットモードと単話プロットをうまくつないでくださいね」）。
 *
 * 3つを持つ。
 *
 * 1. **書いた話と予定の話を合わせた話数順**——単話プロットの「前の話・次の話」
 * 2. **予定の話の並べ替え・差し込みの計画**——動かすのは予定の話の単話
 *    プロットの話数（ファイル名）だけ。**本文のファイルには一切触れない。**
 *    本文のある話の話数を変えることになるなら、理由を返して止める
 * 3. **付け替えの実行**——一時名を通して衝突させず、途中で失敗したら元へ戻す
 *
 * VS Code APIに依存しない。ファイルを動かす口は呼ぶ側から渡す
 * （`applyRenumberPlan` と同じ作り。試験でファイルを作らずに順序と
 * 止まり方を確かめるため）。
 */

/** 本文のファイル1つの話数（合本は範囲） */
export interface EpisodeChapterSpan {
  chapterStart: number | null;
  chapterEnd?: number | null;
}

/** 並びの1つ */
export interface EpisodePlotOrderEntry {
  chapter: number;
  /** 本文が無く、単話プロットだけがある（予定の話） */
  planned: boolean;
}

/**
 * 本文のある話数。**合本は中の話を1つずつ数える**（第1〜10話の合本が
 * あるのに第5話を「空いている」と扱うと、同じ話が2つになる）。
 */
export function writtenChapterSet(
  episodes: readonly EpisodeChapterSpan[]
): Set<number> {
  const written = new Set<number>();
  for (const episode of episodes) {
    const start = episode.chapterStart;
    if (start === null) continue;
    const end = episode.chapterEnd ?? start;
    for (let chapter = start; chapter <= end; chapter++) written.add(chapter);
  }
  return written;
}

/**
 * 書いた話と予定の話を合わせた話数順（設計書6.36）。
 *
 * **話数の読めない話（「プロローグ.txt」）は並べない。** 単話プロットの
 * 置き場（`第N話.md`）を持てないので、前後へ移る先にならない。
 */
export function episodePlotOrder(
  episodes: readonly EpisodeChapterSpan[],
  plotChapters: Iterable<number>
): EpisodePlotOrderEntry[] {
  const written = writtenChapterSet(episodes);
  const all = new Set<number>([...written, ...plotChapters]);
  return [...all]
    .sort((left, right) => left - right)
    .map((chapter) => ({ chapter, planned: !written.has(chapter) }));
}

/**
 * 前・次の話数。端なら null。
 *
 * **いまの話数が並びに無くても答える**（飛んだ番号の単話プロットを開いて
 * いるときなど）——いちばん近い前後を返す。
 */
export function neighborEpisodeChapter(
  order: readonly EpisodePlotOrderEntry[],
  current: number,
  direction: "prev" | "next"
): number | null {
  if (direction === "next") {
    return order.find((entry) => entry.chapter > current)?.chapter ?? null;
  }
  for (let index = order.length - 1; index >= 0; index--) {
    if (order[index].chapter < current) return order[index].chapter;
  }
  return null;
}

/** 付け替え1件（話数で持つ。名前は `episodePlotFileName` が決める） */
export interface EpisodePlotRename {
  from: number;
  to: number;
}

export type PlannedEpisodeMovePlan =
  | { kind: "move"; renames: EpisodePlotRename[] }
  /** 動かせない。**理由を作者に見せる** */
  | { kind: "blocked"; reason: string }
  /** 動かしても何も変わらない（端・同じ話数） */
  | { kind: "noop"; reason: string };

/**
 * 本文のある話を動かすことになるときの断り。**なぜ止めるのかを言う**
 * ——言わないと「押しても効かない不具合」に見える。
 */
function writtenBlockReason(chapter: number): string {
  return (
    `第${chapter}話は本文があります。ここへ予定の話を入れるには、本文の話数の` +
    "振り直しになり、原稿のファイルに触れることになるため、ここでは動かしません" +
    "（本文の話数を変えるときは、話の差し込み・削除の操作を使ってください）。"
  );
}

/** 動かす話が予定の話か。違えば断りを返す */
function notPlannedReason(
  written: ReadonlySet<number>,
  plots: ReadonlySet<number>,
  chapter: number
): string | undefined {
  if (written.has(chapter)) {
    return `第${chapter}話は本文があります。並べ替えられるのは、本文のまだ無い予定の話だけです。`;
  }
  if (!plots.has(chapter)) {
    return `第${chapter}話の単話プロットが見つかりません。一覧を開き直してください。`;
  }
  return undefined;
}

/**
 * 予定の話を1つ上・下へ動かす（設計書6.4.8）。
 *
 * - 隣が予定の話 → **話数を入れ替える**（数の組は変わらない）
 * - 隣が本文のある話 → その向こう側に**空いた話数**があれば、そこへ移すだけ
 *   （本文は動かない）。空きが無ければ止める（本文の話数の振り直しになる）
 * - 端 → 何もしない
 */
export function planPlannedEpisodeStep(
  episodes: readonly EpisodeChapterSpan[],
  plotChapters: Iterable<number>,
  chapter: number,
  direction: "up" | "down"
): PlannedEpisodeMovePlan {
  const written = writtenChapterSet(episodes);
  const plots = new Set(plotChapters);
  const refused = notPlannedReason(written, plots, chapter);
  if (refused) return { kind: "blocked", reason: refused };

  const order = episodePlotOrder(episodes, plots);
  const at = order.findIndex((entry) => entry.chapter === chapter);
  const step = direction === "up" ? -1 : 1;
  const neighbor = order[at + step];
  if (!neighbor) {
    return {
      kind: "noop",
      reason:
        direction === "up"
          ? `第${chapter}話は、いちばん前にあります。`
          : `第${chapter}話は、いちばん後ろにあります。`,
    };
  }

  if (neighbor.planned) {
    return {
      kind: "move",
      renames: [
        { from: chapter, to: neighbor.chapter },
        { from: neighbor.chapter, to: chapter },
      ],
    };
  }

  // 隣は本文のある話。その向こうの空いた話数を探す（並びに無い番号＝空き）
  const beyond = order[at + step * 2]?.chapter;
  if (direction === "up") {
    const floor = beyond ?? 0;
    const free = neighbor.chapter - 1;
    if (free > floor && free >= 1) {
      return { kind: "move", renames: [{ from: chapter, to: free }] };
    }
  } else {
    const free = neighbor.chapter + 1;
    if (beyond === undefined || free < beyond) {
      return { kind: "move", renames: [{ from: chapter, to: free }] };
    }
  }
  return { kind: "blocked", reason: writtenBlockReason(neighbor.chapter) };
}

/**
 * 予定の話を、指定の話数へ差し込む（設計書6.4.8）。
 *
 * - 空いた話数 → 名前を変えるだけ
 * - 予定の話がいる話数 → その予定から先を1つずつずらし、**最初の空き**で止める
 *   （前へ動かすときは後ろへ、後ろへ動かすときは前へずらす）
 * - 本文のある話数、または**ずらす途中に本文のある話**が来る → 止める
 *   （本文のある話と話の間への差し込みは、本文の話数の振り直しになる）
 */
export function planPlannedEpisodeInsert(
  episodes: readonly EpisodeChapterSpan[],
  plotChapters: Iterable<number>,
  chapter: number,
  target: number
): PlannedEpisodeMovePlan {
  if (!Number.isSafeInteger(target) || target < 1) {
    return { kind: "blocked", reason: "話数は1以上の数字で入れてください。" };
  }
  const written = writtenChapterSet(episodes);
  const plots = new Set(plotChapters);
  const refused = notPlannedReason(written, plots, chapter);
  if (refused) return { kind: "blocked", reason: refused };
  if (target === chapter) {
    return { kind: "noop", reason: `第${chapter}話は、もうその話数にあります。` };
  }
  if (written.has(target)) {
    return { kind: "blocked", reason: writtenBlockReason(target) };
  }

  // 動かす話そのものは、もう空いたものとして見る（そこが最初の空きになりうる）
  const occupied = (value: number) =>
    value !== chapter && (plots.has(value) || written.has(value));
  if (!occupied(target)) {
    return { kind: "move", renames: [{ from: chapter, to: target }] };
  }

  const renames: EpisodePlotRename[] = [{ from: chapter, to: target }];
  const step = target < chapter ? 1 : -1;
  for (let value = target; occupied(value); value += step) {
    if (written.has(value)) {
      return { kind: "blocked", reason: writtenBlockReason(value) };
    }
    if (value + step < 1) {
      return { kind: "blocked", reason: "前へずらす話数がありません。" };
    }
    renames.push({ from: value, to: value + step });
  }
  return { kind: "move", renames };
}

/** 付け替えの途中で使う一時名の頭。`第N話.md` の形から外して一覧に出さない */
export const EPISODE_PLOT_MOVING_PREFIX = "並べ替え中_";

function movingName(chapter: number): string {
  return `${EPISODE_PLOT_MOVING_PREFIX}${episodePlotFileName(chapter)}`;
}

/** 置き場の中で名前を変える口。**上書きはしないこと**（既にあれば失敗させる） */
export interface EpisodePlotRenameOps {
  rename(fromName: string, toName: string): Promise<void>;
}

export type EpisodePlotRenameOutcome =
  | { ok: true; renames: EpisodePlotRename[] }
  | {
      ok: false;
      /** 失敗した一歩（作者に見せる） */
      failedStep: string;
      detail: string;
      /** 元の名前へすべて戻せたか */
      rolledBack: boolean;
      /** 戻せなかったもの。**いまどの名前で残っているか**を言う */
      stranded: Array<{ now: string; original: string }>;
    };

/**
 * 付け替えを実行する（設計書6.4.8）。
 *
 * **2段で動かす。** まず動かすものを全部一時名へ退け、それから新しい名前へ
 * 置く。入れ替え（3→4、4→3）を1段でやると、先に動かしたほうが相手の名前に
 * 乗り上げる。上書きは許さない（口の側で `overwrite: false`）。
 *
 * **途中で失敗したら、済んだ手を逆順に戻す。** 戻すのにも失敗したものは
 * 「いまの名前 → 元の名前」を返して、作者が手で直せるようにする
 * （黙って半端なまま終えない）。中身には一切触らない——名前だけである。
 */
export async function applyEpisodePlotRenames(
  renames: readonly EpisodePlotRename[],
  ops: EpisodePlotRenameOps
): Promise<EpisodePlotRenameOutcome> {
  const done: Array<{ from: string; to: string; original: string }> = [];
  const steps = [
    ...renames.map((entry) => ({
      from: episodePlotFileName(entry.from),
      to: movingName(entry.from),
      original: episodePlotFileName(entry.from),
    })),
    ...renames.map((entry) => ({
      from: movingName(entry.from),
      to: episodePlotFileName(entry.to),
      original: episodePlotFileName(entry.from),
    })),
  ];

  for (const step of steps) {
    try {
      await ops.rename(step.from, step.to);
      done.push(step);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const stranded: Array<{ now: string; original: string }> = [];
      // 逆順に戻す。**1つ戻せなくても残りは試す**（戻せる分は戻す）
      for (const undo of [...done].reverse()) {
        try {
          await ops.rename(undo.to, undo.from);
        } catch {
          stranded.push({ now: undo.to, original: undo.original });
        }
      }
      return {
        ok: false,
        failedStep: `${step.from} → ${step.to}`,
        detail,
        rolledBack: stranded.length === 0,
        stranded,
      };
    }
  }
  return { ok: true, renames: [...renames] };
}

/**
 * 本文の話の差し込み・削除に、単話プロットの話数を付いて行かせる計画
 * （設計書6.36・6.67.3。作者の裁定、2026-09-23）。
 *
 * 本文の話を差し込む・消すと、後ろの話の話数が1つずれる。単話プロットが
 * 元の話数のまま残ると、**別の話のプロットを開く**ことになる。
 *
 * 話数の決め方は2通りに分ける。
 *
 * - **本文のある話**：本文の付け替えで**実際に動いた話**（`moved`）だけを
 *   追う。台帳の追従（`EpisodeShift.moved`）と同じ考え方で、途中で止まった
 *   付け替えや、動かせなかった話（合本・名前の読めない話）の単話プロットは
 *   動かさない——本文が動いていないのに、プロットだけ別の話数へ行く
 * - **予定の話**（本文の無い話数の単話プロット）：付け替えが**最後まで
 *   済んだときだけ**、差し込み（+1）なら基準の話数以降を、削除（−1）なら
 *   基準より後ろを1つずらす。途中で止まったときは、どこまでを「後ろ」と
 *   見るかが決まらないので動かさない（本文が半端な状態で、プロットまで
 *   推測で動かさない）
 *
 * **削除した話の単話プロットは消さない**（`retire` で返す）。呼ぶ側が
 * 別の名前へ退け、どうするかを作者に訊く。
 *
 * **ぶつかるなら1件も動かさない**（`collisions`）。動かない単話プロットの
 * 話数、または付け替え後に本文のある話数へ予定の話が乗り上げる場合で、
 * 一部だけ動かすと、どれがどの話か分からない状態を作る。
 */
export interface EpisodePlotShiftPlan {
  /** 話数の付け替え（`applyEpisodePlotRenames` へそのまま渡す） */
  renames: EpisodePlotRename[];
  /** 削除した話の話数。その単話プロットがあれば「削除した話」として退ける */
  retire?: number;
  /** ぶつかる付け替え。1件でもあれば `renames` は実行しない */
  collisions: EpisodePlotRename[];
}

export function planEpisodePlotShift(input: {
  /** 付け替え**前**の、作品の本文の話（すべてのフォルダー。削除する話も含める） */
  episodes: readonly EpisodeChapterSpan[];
  /** 置き場にある単話プロットの話数 */
  plotChapters: Iterable<number>;
  /** 本文で実際に動いた話数（旧 → 新） */
  moved: ReadonlyMap<number, number>;
  /** 正の数が差し込み（足す話の数。何話ぶんかは「バックアップから」。0.150.0）、−1 が削除 */
  delta: number;
  /** 差し込む位置の話数／削除した話の話数 */
  pivot: number;
  /** 本文の付け替えが最後まで済んだか */
  completed: boolean;
}): EpisodePlotShiftPlan {
  const written = writtenChapterSet(input.episodes);
  const removed = input.delta < 0 ? input.pivot : undefined;
  const affects = (chapter: number) =>
    input.delta > 0 ? chapter >= input.pivot : chapter > input.pivot;

  const plots = [...new Set(input.plotChapters)].sort((a, b) => a - b);
  const renames: EpisodePlotRename[] = [];
  let retire: number | undefined;
  for (const chapter of plots) {
    if (chapter === removed) {
      retire = chapter;
      continue;
    }
    if (written.has(chapter)) {
      const to = input.moved.get(chapter);
      if (to !== undefined && to !== chapter) renames.push({ from: chapter, to });
      continue;
    }
    if (input.completed && affects(chapter)) {
      renames.push({ from: chapter, to: chapter + input.delta });
    }
  }

  // 付け替え後に本文のある話数。予定の話がここへ乗ると「書いた話の
  // プロット」に化けるので、ぶつかりとして止める
  const writtenAfter = new Set<number>();
  for (const chapter of written) {
    if (chapter === removed) continue;
    writtenAfter.add(input.moved.get(chapter) ?? chapter);
  }

  const movingFrom = new Set(renames.map((entry) => entry.from));
  const stationary = new Set(
    plots.filter((chapter) => chapter !== retire && !movingFrom.has(chapter))
  );
  const targetCount = new Map<number, number>();
  for (const entry of renames) {
    targetCount.set(entry.to, (targetCount.get(entry.to) ?? 0) + 1);
  }
  const collisions = renames.filter(
    (entry) =>
      entry.to < 1 ||
      stationary.has(entry.to) ||
      (targetCount.get(entry.to) ?? 0) > 1 ||
      (!written.has(entry.from) && writtenAfter.has(entry.to))
  );

  return {
    renames,
    ...(retire === undefined ? {} : { retire }),
    collisions,
  };
}

/**
 * 削除した話の単話プロットを退ける名前の頭（作者の裁定、2026-09-23）。
 *
 * `第N話.md` の形から外すので、`episodePlotChapterFromFileName` は話数として
 * 拾わない——**予定の話として一覧に出てこない**（`並べ替え中_` と同じ作り）。
 */
export const EPISODE_PLOT_RETIRED_PREFIX = "削除した話_";

/**
 * 削除した話の単話プロットの退け先の名前（試す順）。
 *
 * **上書きしない**ので、同じ分に同じ話数を2度消しても名前がぶつからない
 * よう、時刻の付いた別名を並べる（`timestampedFileNameCandidates`。
 * 区切りは `_`——名前の頭で機械が種類を見分けられるように）。
 * 例：`削除した話_第3話_2026-09-23_1430.md`
 */
export function retiredEpisodePlotNameCandidates(
  chapter: number,
  at: Date
): string[] {
  return timestampedFileNameCandidates(
    `${EPISODE_PLOT_RETIRED_PREFIX}第${chapter}話`,
    at,
    ".md",
    TIMESTAMPED_NAME_TRIES,
    "_"
  );
}

/**
 * 原稿のその行が何話か（原稿エディタから単話プロットを開くとき。設計書6.25）。
 *
 * **合本のときだけ答える**（それ以外は undefined——ファイルの話数で決める）。
 * いま居る話の決め方は `collectedEpisodeIndexAt` の1か所を通す（「次の話」や
 * 投稿用コピーと同じ。写しを作ると、見えている話と開く単話プロットがずれる）。
 * 話数の読めない話なら null。
 */
export function chapterAtManuscriptLine(
  rawText: string,
  line: number
): number | null | undefined {
  const starts = collectedEpisodeStarts(rawText);
  if (starts.length < 2) return undefined;
  const episodes = parseCollectedFile(rawText);
  if (!episodes) return undefined;
  const order = starts[collectedEpisodeIndexAt(starts, line)].order;
  return episodes.find((episode) => episode.order === order)?.chapter ?? null;
}

/**
 * その話の単話プロットが置かれる話数（設計書6.36.2）。
 *
 * **`createEpisodePlot` と同じ取り方**（合本なら最後の話数）。ずれると、
 * 画面が「無い」と言っている話のプロットが実は在ることになる。
 * 話数が読めない話（「プロローグ.txt」）は置き場の名前を作れないので null。
 *
 * `plotMode.ts` から移した（1.19.2）。あちらは作品の台帳まで引き込むので、
 * モバイル版が借りられなかった。`plotMode.ts` からも再 export している。
 */
export function episodePlotChapterOf(
  episode: Pick<EpisodeFile, "chapterStart" | "chapterEnd">
): number | null {
  return episode.chapterEnd ?? episode.chapterStart ?? null;
}

/**
 * 原稿の、いまの話の話数（単話プロットの置き場を決める話数）。
 *
 * - **合本はカーソルの行の話**（`chapterAtManuscriptLine`。「次の話」と同じ決め方）
 * - そうでなければ**走査の結果**から（`episodePlotChapterOf`。プロットモードの
 *   一覧と同じ取り方——ずれると一覧の「プロット」と開く先が違う話になる）
 * - 走査に無い原稿は、ファイル名から読む
 *
 * 読めなければ null（**推測で埋めない**）。
 *
 * `features/episodePlotNav.ts` から移した（1.19.2）。モバイル版が同じ決め方を
 * 借りるため（写しを持つと、統合とモバイル版で開く単話プロットがずれる）。
 * `vscode` に頼らないよう、必要な値は全部引数で受ける。
 */
export function manuscriptEpisodePlotChapter(
  manuscriptPath: string,
  rawText: string,
  line: number,
  episodes: readonly Pick<EpisodeFile, "filePath" | "chapterStart" | "chapterEnd">[]
): number | null {
  const inCollected = chapterAtManuscriptLine(rawText, line);
  if (inCollected !== undefined) return inCollected;
  const key = pathText.pathKeyForComparison(manuscriptPath);
  const episode = episodes.find(
    (entry) => pathText.pathKeyForComparison(entry.filePath) === key
  );
  if (episode) return episodePlotChapterOf(episode);
  const parsed = parseEpisodeFileName(pathText.basename(manuscriptPath));
  return parsed.chapterEnd ?? parsed.chapterStart ?? null;
}
