/** 修行の1本のファイル名・先頭の見出し・見分け（設計書6.110.3） */
import { describe, expect, test } from "vitest";
import { countEpisodeChars } from "../../../src/core/episodeCharCount";
import {
  isPracticeFilePath,
  practiceFileNames,
  practiceHeader,
  PRACTICE_MINUTES,
} from "../../../src/core/practiceFile";
import { PRACTICE_THEMES } from "../../../src/core/practicePrompts";

const AT = new Date(2026, 8, 23, 14, 5);

describe("ファイル名", () => {
  test("地方時の日付・時刻・型・題材。2つめからは番号を足す", () => {
    const names = practiceFileNames("opening", "落とし物", AT);
    expect(names.slice(0, 3)).toEqual([
      "2026-09-23_1405_書き出し_落とし物.md",
      "2026-09-23_1405_書き出し_落とし物_2.md",
      "2026-09-23_1405_書き出し_落とし物_3.md",
    ]);
    expect(practiceFileNames("short", "灯台", AT)[0]).toBe("2026-09-23_1405_短編_灯台.md");
  });

  test("使えない字は落とす。何も残らなければ「お題」", () => {
    const tab = String.fromCharCode(9);
    expect(practiceFileNames("opening", `a/b\\c:d*e?f"g<h>i|j${tab}k. `, AT)[0]).toBe(
      "2026-09-23_1405_書き出し_abcdefghijk.md"
    );
    expect(practiceFileNames("opening", "???", AT)[0]).toBe("2026-09-23_1405_書き出し_お題.md");
  });
});

describe("修行の1本の見分け", () => {
  const NAME = practiceFileNames("opening", "落とし物", AT)[0];

  test("作った名前は、どの題材・番号でも見分けられる（絶対・相対・Mac の分けた字）", () => {
    for (const theme of PRACTICE_THEMES) {
      for (const name of practiceFileNames("short", theme, AT).slice(0, 2)) {
        expect(isPracticeFilePath(`修行/${name}`)).toBe(true);
      }
    }
    expect(isPracticeFilePath(`C:\\小説\\修行\\${NAME}`)).toBe(true);
    expect(isPracticeFilePath(`/home/a/小説/修行/${NAME}`.normalize("NFD"))).toBe(true);
  });

  test("「修行」という名前の章や作品の話、ほかの場所の同じ名前は、修行の1本ではない", () => {
    expect(isPracticeFilePath("修行/第1話 弟子入り.md")).toBe(false);
    expect(isPracticeFilePath("修行/2026-09-23_近況.md")).toBe(false);
    expect(isPracticeFilePath(`本文/${NAME}`)).toBe(false);
    expect(isPracticeFilePath("修行/記録.json")).toBe(false);
    expect(isPracticeFilePath(NAME)).toBe(false);
  });
});

describe("先頭の見出し", () => {
  const header = practiceHeader({
    kind: "opening",
    theme: "落とし物",
    constraints: ["一人称で書く", "「空」という字を使わない"],
    minutes: 10,
  });

  test("お題・型・時間・縛りが読め、本文の欄で終わる", () => {
    expect(header).toBe(
      ["【お題】落とし物", "書き出し・10分", "一人称で書く", "「空」という字を使わない", "", "【本文】", ""].join("\n")
    );
  });

  test("字数に数えない（どの画面も通る数え方で。改行が CRLF でも）", () => {
    const count = (text: string): number => countEpisodeChars(text, { ext: ".md", excludeRuby: true }).net;
    expect(count(header)).toBe(0);
    expect(count(`${header}鍵を拾った。\n「だれの」`)).toBe(count("鍵を拾った。\n「だれの」"));
    expect(count(`${header}鍵を拾った。`.replace(/\n/g, "\r\n"))).toBe(6);
  });
});

test("選べる時間の既定は、選べる時間の中にある", () => {
  for (const { choices, initial } of Object.values(PRACTICE_MINUTES)) expect(choices).toContain(initial);
  expect(PRACTICE_MINUTES.opening).toEqual({ choices: [5, 10, 15], initial: 10 });
  expect(PRACTICE_MINUTES.short).toEqual({ choices: [15, 30, 45, 60], initial: 30 });
});
