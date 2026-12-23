import type { NotationEpisodeText } from "../../../src/core/notationSources";
import type { WorkFormatKey } from "../../../src/core/workFormat";
import { buildNotationSources } from "../../../src/core/notationSources";
import { detectNotationVariants } from "../../../src/core/notationVariants";
import {
  createNotationShiftFinder,
  describeNotationShifts,
} from "../../../src/core/notationShift";

/**
 * 「何話あたりから書き方が変わったか」を試す、作り物の作品（設計書6.8.9）。
 *
 * **ファイルの文面から作る。** 数えたあとの形を直に渡すと、合本の分け方・
 * 話の並び・台詞の見分けを試したことにならない。
 */

export const KANJI = "沢山";
export const KANA = "たくさん";

/** 1話ぶんの出現。K＝漢字・H＝ひらがな */
export interface EpisodeSpec {
  narration?: string;
  dialogue?: string;
  /** 合本のときだけ使う題。無ければ「N話」 */
  title?: string;
}

function wordOf(mark: string): string {
  return mark === "K" ? KANJI : KANA;
}

export function bodyOf(spec: EpisodeSpec): string {
  return [
    "朝から風が強かった。",
    ...[...(spec.narration ?? "")].map((mark) => `荷物が${wordOf(mark)}届いた。`),
    ...[...(spec.dialogue ?? "")].map((mark) => `「${wordOf(mark)}あるね」と妹は言った。`),
    "そして夜になった。",
  ].join("\n");
}

/** 1話1ファイルの作品 */
export function separateFiles(specs: readonly EpisodeSpec[]): NotationEpisodeText[] {
  return specs.map((spec, index) => ({
    episode: {
      filePath: `C:\\work\\${String(index + 1).padStart(3, "0")}.txt`,
      kind: "本編" as const,
      chapterStart: index + 1,
      chapterEnd: index + 1,
      date: null,
      dateSeq: null,
    },
    text: bodyOf(spec),
  }));
}

/** 全話が1ファイルの作品（投稿サイトからのダウンロードの形） */
export function collectedFile(specs: readonly EpisodeSpec[]): NotationEpisodeText[] {
  const text = specs
    .map((spec, index) =>
      [
        `------------------------- エピソード${index + 1}開始 -------------------------`,
        "【エピソードタイトル】",
        spec.title ?? `${index + 1}話　題`,
        "",
        "【本文】",
        bodyOf(spec),
        "",
      ].join("\n")
    )
    .join("\n");
  return [
    {
      episode: {
        filePath: "C:\\work\\全話.txt",
        kind: "本編",
        chapterStart: 1,
        chapterEnd: specs.length,
        date: null,
        dateSeq: null,
      },
      text,
    },
  ];
}

/** 製品と同じ道（集める → 組を探す → 境を探す → 1行にする）を通した、その語の1行 */
export function shiftLineOf(
  files: readonly NotationEpisodeText[],
  format?: WorkFormatKey
): string {
  const groups = detectNotationVariants(buildNotationSources(files, format), {
    properNouns: [],
  });
  const group = groups.find((candidate) =>
    candidate.forms.some((form) => form.surface === KANA)
  );
  if (!group) return "";
  return describeNotationShifts(group, createNotationShiftFinder()(group));
}

/** 同じ話を n 回 */
export function times(n: number, spec: EpisodeSpec): EpisodeSpec[] {
  return Array.from({ length: n }, () => spec);
}

/** 毎回同じ並びになる乱数（落ちたときに同じ作品で確かめ直せるように） */
export function seeded(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
