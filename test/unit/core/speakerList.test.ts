import { describe, expect, test } from "vitest";
import { collectedEpisodeStarts } from "../../../src/core/collectedFile";
import { isOpenSpeaker, parseSpeakerListMessage, speakerRows, speakerSections } from "../../../src/core/speakerList";
import { castDialogues, type CastEntry, type CastPerson } from "../../../src/core/voiceCast";

/** 台詞の話者の画面に並べる行（設計書6.42.6。D0270） */

const PEOPLE: CastPerson[] = [
  { id: "a", name: "透子", aliases: [], speechStyle: null },
  { id: "b", name: "律", aliases: [], speechStyle: null },
];
const entry = (quote: string, speakerId: string | null, source: "ai" | "author" = "ai", nth = 0): CastEntry => ({
  quote, nth, speakerId, speakerName: speakerId === null ? null : "前の名前", emotion: "平静", intensity: "中", source,
});
const rowsOf = (text: string, entries: CastEntry[] = []) => speakerRows(text, castDialogues(text), entries, PEOPLE);

describe("台詞の話者の行", () => {
  test("本文の順に、行番号・前の地の文・話者と決まり方を並べる。名前は今の設定資料のもの", () => {
    const text = [
      "　戸が開いた。", "「直ります」と透子は言った。", "「代金は？」", "　時計の音だけが残った。",
      "「｜受《う》け取って」", "「考えておく」", "「さあ」",
    ].join("\n");
    const rows = rowsOf(text, [
      entry("「直ります」", "a"), entry("「代金は？」", "b"), entry("「｜受《う》け取って」", null), entry("「考えておく」", null, "author"),
    ]);
    expect(rows.map((row) => [row.line, row.quote, row.speakerName, row.state])).toEqual([
      [2, "「直ります」", "透子", "text"],
      [3, "「代金は？」", "律", "ai"],
      [5, "「受け取って」", null, "unknown"],
      [6, "「考えておく」", null, "author"],
      [7, "「さあ」", null, "unasked"],
    ]);
    expect(rows.map((row) => row.gap)).toEqual(["戸が開いた。", "と透子は言った。", "時計の音だけが残った。", "", ""]);
    expect(rows.map(isOpenSpeaker), "自分で「不明」と決めた台詞は、もう確かめない").toEqual([false, false, true, false, true]);
  });

  test("資料から消えた人物は、記録に残した名前で出す", () => {
    expect(rowsOf("「やあ」", [entry("「やあ」", "gone")])[0]).toMatchObject({ speakerId: "gone", speakerName: "前の名前" });
  });

  test("長い地の文は、台詞に近い所だけを出す", () => {
    const [row] = rowsOf(`　${"あ".repeat(300)}港へ着いた。\n「やあ」`);
    expect(row.gap.startsWith("…")).toBe(true);
    expect(row.gap.endsWith("港へ着いた。")).toBe(true);
    expect([...row.gap].length).toBeLessThanOrEqual(71);
  });

  test("話が1つのファイルなら、見出しは1つ", () => {
    const text = "「一」\n「二」";
    expect(speakerSections(rowsOf(text), collectedEpisodeStarts(text))).toEqual([{ episode: 0, rows: [0, 1] }]);
    expect(speakerSections([], [])).toEqual([]);
  });

  test("画面から届く物は、形の合うものだけを受ける", () => {
    expect(parseSpeakerListMessage({ type: "set", section: 0, row: 2, speakerId: "a" })).toEqual({ type: "set", section: 0, row: 2, speakerId: "a" });
    for (const bad of [null, "run", { type: "set", section: 0, row: 2 }, { type: "pick", section: -1, row: 0 }, { type: "open", section: 0, row: 1.5 }, { type: "x", section: 0, row: 0 }]) {
      expect(parseSpeakerListMessage(bad)).toBeNull();
    }
  });
});
