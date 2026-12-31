import type { Character } from "../models/character";
import { deriveReading, toDictionaryReading } from "./reading";

/**
 * 読みの空いている人物の、読みの案（P-16。設計書6.126）。
 *
 * 本文のルビで決まる分はコードで決め、残りだけを AI に訊く。**AI の読みは推定なので、作者が選ぶまで入れない**
 */

const KANJI = /[\p{Script=Han}々]/u;

/** 読みの案が要る人物か。かなだけの名前は `deriveReading` が作る */
export function needsReading(character: Pick<Character, "name" | "reading">): boolean {
  return !character.reading?.trim() && KANJI.test(character.name);
}

/** 本文のルビから、名前全体の読みを組む。読みが2通りあるもの・一部しか分からないものは決めない */
export function readingFromRuby(name: string, rubies: ReadonlyArray<{ base: string; reading: string }>): string | undefined {
  const known = new Map<string, Set<string>>();
  for (const { base, reading } of rubies) {
    const kana = toDictionaryReading(reading);
    const key = base.replace(/[\s　]/gu, "");
    if (kana && key) known.set(key, (known.get(key) ?? new Set<string>()).add(kana));
  }
  const chars = [...name.replace(/[\s　・]/gu, "")];
  // 後ろから、そこより先の読みを1つに決められるか。長い語から当てる
  const rest: Array<string | undefined> = [...chars.map(() => undefined), ""];
  for (let from = chars.length - 1; from >= 0; from--) {
    for (let to = chars.length; to > from && rest[from] === undefined; to--) {
      if (rest[to] === undefined) continue;
      const part = chars.slice(from, to).join("");
      const readings = known.get(part);
      const head = readings ? (readings.size === 1 ? [...readings][0] : undefined) : deriveReading(part);
      if (head) rest[from] = head + rest[to];
    }
  }
  return rest[0] || undefined;
}

/** AI の答えた読みを確かめる。ひらがなにでき、名前の中のかなが同じ順で入っているものだけ */
export function checkReading(name: string, answer: unknown): string | undefined {
  if (typeof answer !== "string") return undefined;
  const reading = toDictionaryReading(answer);
  if (!reading) return undefined;
  const pattern = (name.match(/[\p{Script=Han}々〆ヶ]+|[^\p{Script=Han}々〆ヶ]+/gu) ?? [])
    .map((part) => (KANJI.test(part) ? `.{${[...part].length > 1 ? 2 : 1},${[...part].length * 6}}` : (toDictionaryReading(part) ?? "")))
    .join("");
  return new RegExp(`^${pattern}$`, "u").test(reading) ? reading : undefined;
}
