import { collectedEpisodeIndexAt, type CollectedEpisodeStart } from "./collectedFile";
import type { MemoMarkers } from "./memoMarkers";
import { plainTextWithOffsets } from "./ruby";
import { blankMemoLines } from "./sceneMemo";
import { castLookup, castSpeakersFromText, type CastDialogue, type CastEntry, type CastPerson } from "./voiceCast";
import { authorHeldDialogues } from "./voiceCastSpeakers";

/**
 * 台詞の話者の画面に並べる行（設計書6.42.6。作者の答え D0270「A：本文の順だけ」）。純粋な計算だけを持つ
 */

/** 行の話者を、誰がどう決めたか。`unasked` はまだ推定していない台詞 */
export type SpeakerRowState = "author" | "text" | "ai" | "unknown" | "unasked";

export interface SpeakerRow {
  /** 1始まりの行番号 */
  line: number;
  /** 前の台詞とのあいだの地の文。長ければ、台詞に近い所だけ */
  gap: string;
  /** 台詞（ルビの書き方を外した字） */
  quote: string;
  speakerId: string | null;
  speakerName: string | null;
  state: SpeakerRowState;
}

/** 見せる地の文の長さ。全部を出すと、200話の作品で画面に本文がまるごと載る */
const GAP_CHARS = 70;

/** まだ決まっていない台詞か。作者が「不明」と決めた台詞は入れない（もう確かめなくてよい） */
export const isOpenSpeaker = (row: Pick<SpeakerRow, "state">): boolean => row.state === "unknown" || row.state === "unasked";

/** 1つのファイルの台詞を、本文の順に並べる（`dialogues` と同じ添字） */
export function speakerRows(
  text: string,
  dialogues: readonly CastDialogue[],
  entries: readonly CastEntry[],
  people: readonly CastPerson[],
  markers?: MemoMarkers
): SpeakerRow[] {
  const held = authorHeldDialogues(entries, dialogues);
  const ai = castLookup(entries.filter((entry) => entry.source === "ai"), dialogues);
  const written = castSpeakersFromText(text, people, markers);
  const nameOf = new Map(people.map((person) => [person.id, person.name]));
  const body = blankMemoLines(text, markers);
  let line = 1;
  let counted = 0;
  let from = 0;
  return dialogues.map((dialogue) => {
    for (; counted < dialogue.start; counted++) if (text[counted] === "\n") line++;
    const gap = nearestText(body.slice(from, dialogue.start));
    from = dialogue.end;
    const author = held.get(dialogue.index);
    const entry = author ?? ai.get(dialogue.index);
    const speakerId = entry?.speakerId ?? null;
    return {
      line,
      gap,
      quote: plainTextWithOffsets(dialogue.quote).plain,
      speakerId,
      // 名前は今の設定資料のもの。資料から消えた人物は、記録に残した名前で出す
      speakerName: speakerId === null ? null : (nameOf.get(speakerId) ?? entry?.speakerName ?? null),
      state: author
        ? "author"
        : !entry
          ? "unasked"
          : speakerId === null
            ? "unknown"
            : written.get(dialogue.index) === speakerId
              ? "text"
              : "ai",
    };
  });
}

/** 台詞のすぐ前の地の文。段落を1つの空白でつなぎ、長ければ前を省く */
function nearestText(raw: string): string {
  const plain = plainTextWithOffsets(raw).plain
    .split("\n")
    .map((one) => one.replace(/^#+\s*/u, "").trim())
    .filter(Boolean)
    .join("　");
  const chars = [...plain];
  return chars.length > GAP_CHARS ? `…${chars.slice(-GAP_CHARS).join("")}` : plain;
}

/** 1つのファイルに何話も入った作品で、行を話ごとに分ける。返すのは話の番号と、その話の行の添字 */
export function speakerSections(rows: readonly SpeakerRow[], starts: readonly CollectedEpisodeStart[]): Array<{ episode: number; rows: number[] }> {
  const sections: Array<{ episode: number; rows: number[] }> = [];
  for (const [index, row] of rows.entries()) {
    const episode = starts.length > 0 ? collectedEpisodeIndexAt(starts, row.line) : 0;
    const last = sections.at(-1);
    if (last?.episode === episode) last.rows.push(index);
    else sections.push({ episode, rows: [index] });
  }
  return sections;
}

export type SpeakerListMessage =
  | { type: "ready" }
  | { type: "run" }
  | { type: "open"; section: number; row: number }
  /** 候補のボタン。`speakerId` はその行の近くで話している人物 */
  | { type: "set"; section: number; row: number; speakerId: string }
  /** 人物を選ぶ窓を開く */
  | { type: "pick"; section: number; row: number };

export function parseSpeakerListMessage(raw: unknown): SpeakerListMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { type, section, row, speakerId } = raw as Record<string, unknown>;
  if (type === "ready" || type === "run") return { type };
  if (!isIndex(section) || !isIndex(row)) return null;
  if (type === "open" || type === "pick") return { type, section, row };
  return type === "set" && typeof speakerId === "string" ? { type, section, row, speakerId } : null;
}

const isIndex = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
