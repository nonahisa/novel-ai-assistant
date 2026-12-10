/** 修行の記録の形と、時間・字数の計算（設計書6.110.4） */
import { describe, expect, test } from "vitest";
import {
  canCountInTimeLate,
  emptyPracticeBook,
  findPracticeEntry,
  finishedPracticeCount,
  finishPracticePatch,
  parsePracticeBook,
  patchPracticeEntry,
  practiceBookBody,
  practiceDeadline,
  practiceEntriesOf,
  withPracticeEntry,
  type PracticeEntry,
} from "../../../src/models/practiceRecord";

const START = Date.parse("2026-09-23T05:30:00.000Z");
const MINUTE = 60_000;

const entry = (patch: Partial<PracticeEntry> = {}): PracticeEntry => ({
  fileName: "2026-09-23_1430_書き出し_落とし物.md",
  kind: "opening",
  theme: "落とし物",
  constraints: ["一人称で書く"],
  startedAt: new Date(START).toISOString(),
  limitMinutes: 10,
  inTimeChars: null,
  finishedAt: null,
  totalChars: null,
  ...patch,
});

describe("時間と字数", () => {
  test("締切は、始めた時刻と決めた時間から出す", () => {
    expect(practiceDeadline(entry())).toBe(START + 10 * MINUTE);
  });

  test("時間の中で書き終えたら、時間内の字数＝全部の字数（ちょうどの時刻も中）", () => {
    expect(finishPracticePatch(entry(), 512, START + 8 * MINUTE)).toEqual({
      inTimeChars: 512,
      totalChars: 512,
      finishedAt: new Date(START + 8 * MINUTE).toISOString(),
    });
    expect(finishPracticePatch(entry(), 600, START + 10 * MINUTE).inTimeChars).toBe(600);
  });

  test("時間のあとなら、時間が来たときに控えた字数を使う", () => {
    const now = START + 12 * MINUTE;
    expect(finishPracticePatch(entry({ inTimeChars: 500 }), 730, now)).toMatchObject({
      inTimeChars: 500,
      totalChars: 730,
    });
    // 記録へは書けなかったが、数えてはあった
    expect(finishPracticePatch(entry(), 730, now, 480).inTimeChars).toBe(480);
  });

  test("時間が来たときの字数が分からなければ、今の字数で埋めない", () => {
    expect(finishPracticePatch(entry(), 730, START + 12 * MINUTE).inTimeChars).toBeNull();
  });

  test("開き直し：時間の前から変わっていないファイルなら、いまの字数が時間内の字数", () => {
    const now = START + 60 * MINUTE;
    expect(canCountInTimeLate(entry(), START + 5 * MINUTE, now)).toBe(true);
    // 時間のあとに書き足されている
    expect(canCountInTimeLate(entry(), START + 11 * MINUTE, now)).toBe(false);
    // まだ時間の中・もう控えてある・書き終えている
    expect(canCountInTimeLate(entry(), START, START + 5 * MINUTE)).toBe(false);
    expect(canCountInTimeLate(entry({ inTimeChars: 3 }), START, now)).toBe(false);
    expect(canCountInTimeLate(entry({ finishedAt: new Date(now).toISOString() }), START, now)).toBe(false);
  });
});

describe("記録の中身", () => {
  test("足して、書き換えて、書き終えた本数を数える", () => {
    const second = entry({ fileName: "2026-09-23_1500_書き出し_灯台.md" });
    const started = withPracticeEntry(withPracticeEntry(emptyPracticeBook(), entry()), second);
    expect(finishedPracticeCount(started)).toBe(0);
    const finished = patchPracticeEntry(started, entry().fileName, {
      inTimeChars: 10,
      totalChars: 10,
      finishedAt: "2026-09-23T05:38:00.000Z",
    });
    expect(finished && finishedPracticeCount(finished)).toBe(1);
    expect(finished && findPracticeEntry(finished, second.fileName)?.finishedAt).toBeNull();
    expect(practiceBookBody(started).schemaVersion).toBe(1);
  });

  test("無い1本は書き換えない", () => {
    expect(patchPracticeEntry(emptyPracticeBook(), "無い.md", { inTimeChars: 1 })).toBeUndefined();
  });

  test("Mac の分けた字（NFD）の名前でも、同じ1本を見つける", () => {
    const book = withPracticeEntry(emptyPracticeBook(), entry({ fileName: "2026-09-23_1430_短編_ガラス.md" }));
    expect(findPracticeEntry(book, "2026-09-23_1430_短編_ガラス.md".normalize("NFD"))).toBeDefined();
  });

  test("形の違う件と知らない欄は、読み飛ばしても消さない", () => {
    const raw = {
      schemaVersion: 1,
      memo: "作者のメモ",
      entries: ["手書き", { ...entry(), feeling: "楽しかった" }, { fileName: "", kind: "opening" }],
    };
    const book = parsePracticeBook(raw);
    expect(practiceEntriesOf(book)).toHaveLength(1);
    const next = patchPracticeEntry(book, entry().fileName, { inTimeChars: 5 });
    expect(next && practiceBookBody(next)).toEqual({
      ...raw,
      entries: [raw.entries[0], { ...entry(), feeling: "楽しかった", inTimeChars: 5 }, raw.entries[2]],
    });
  });

  test("形が違えば例外（空として扱わない）", () => {
    expect(() => parsePracticeBook([])).toThrow();
    expect(() => parsePracticeBook({})).toThrow(/entries/);
    expect(() => parsePracticeBook({ schemaVersion: 2, entries: [] })).toThrow(/更新/);
  });
});
