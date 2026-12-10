import { plainTextWithOffsets } from "./ruby";
import { blankMemoLines } from "./sceneMemo";
import type { MemoMarkers } from "./memoMarkers";
import {
  WORD_MEANING_ENTRIES,
  type WordMeaningEntry,
} from "./wordMeaningTable";

/**
 * 意味を取り違えやすい言葉を、本文からコードで拾う（設計書6.9.5）。
 *
 * **AI は呼ばない。** 作者の作品（約237万字）で数えると28語のうち当たったのは
 * 7語・10か所ほどで、AI に絞らせるほどの数にならない。
 *
 * **台詞も見る**（作者の答え 2026-12-06）。推敲のほかの札は台詞を外すが、
 * こちらは言葉の意味の話で、口調の話ではない。
 *
 * VS Code API に依存しない純粋関数。
 */

export interface WordMeaningHit {
  entry: WordMeaningEntry;
  /** 1始まりの行 */
  line: number;
  /** 本文に書かれているままの形（ルビの記法も含む）。「直さない語」との照合に使う */
  target: string;
  /** その言葉を含む1文（本文のまま） */
  original: string;
}

/** 文の切れ目。台詞の途中の「。」でも切る（長い台詞を丸ごと出さないため） */
const SENTENCE_END = /[。！？!?]/u;

const MATCHERS = WORD_MEANING_ENTRIES.map((entry) => ({
  entry,
  pattern: new RegExp(entry.pattern, "gu"),
  unless: entry.unless ? new RegExp(entry.unless, "u") : undefined,
}));

export function findWordMeanings(text: string, memoMarkers?: MemoMarkers): WordMeaningHit[] {
  const hits: WordMeaningHit[] = [];
  const lines = blankMemoLines(text, memoMarkers).split(/\r\n|\r|\n/);
  lines.forEach((raw, index) => {
    if (!raw) return;
    // **ルビを外して照らす。** 「檄《げき》を飛ばす」は、記法のままでは当たらない
    const { plain, offsets } = plainTextWithOffsets(raw);
    const found: Array<{ at: number; hit: WordMeaningHit }> = [];
    for (const { entry, pattern, unless } of MATCHERS) {
      for (const match of plain.matchAll(pattern)) {
        const at = match.index ?? 0;
        const end = at + match[0].length;
        const [from, to] = sentenceRange(plain, at, end);
        if (unless?.test(plain.slice(from, to))) continue;
        found.push({
          at,
          hit: {
            entry,
            line: index + 1,
            target: raw.slice(offsets[at].start, offsets[end - 1].end),
            original: raw.slice(offsets[from].start, offsets[to - 1].end),
          },
        });
      }
    }
    found.sort((a, b) => a.at - b.at);
    hits.push(...found.map((item) => item.hit));
  });
  return hits;
}

function sentenceRange(line: string, at: number, end: number): [number, number] {
  let from = at;
  while (from > 0 && !SENTENCE_END.test(line[from - 1])) from--;
  // 字下げと、前の文を閉じた括弧は、見せても役に立たない
  while (from < at && /[\s　」』）]/u.test(line[from])) from++;
  let to = end;
  while (to < line.length && !SENTENCE_END.test(line[to])) to++;
  return [from, Math.min(to + 1, line.length)];
}
