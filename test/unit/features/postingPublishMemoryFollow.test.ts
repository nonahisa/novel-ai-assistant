import { beforeEach, describe, expect, test } from "vitest";
import {
  followPublishMemory,
  handedPublishAt,
  readNarouNotes,
  rememberHandedPublishAt,
  usePostingPublishMemory,
  writeNarouNotes,
} from "../../../src/features/postingPublishMemory";
import { formatPublishAt, parsePublishAt } from "../../../src/core/postingPublishAt";

/** 話を差し込む・消す・名前を変えたとき、前書き・後書きの下書きと渡した公開日時が、別の話に付かない（設計書6.79.10） */
const file = (n: number): string => `本文/第${n}話.txt`;
const at = (n: number) => ({ episodePath: file(n) });
const notes = (name: string) => ({ preface: `${name}の前書き`, postscript: "" });
const prefaces = () => [1, 2, 3, 4].map((n) => readNarouNotes("w", at(n)).preface);

beforeEach(async () => {
  usePostingPublishMemory();
  await writeNarouNotes("w", at(2), notes("乙"));
  await writeNarouNotes("w", at(3), notes("丙"));
});

describe("前書き・後書きの下書きの付け替え", () => {
  test("前に1話差し込むと、下書きも1つずつ後ろへ動く。差し込んだ話は空", async () => {
    await followPublishMemory("w", new Map([[file(3), file(4)], [file(2), file(3)]]));
    expect(prefaces()).toEqual(["", "", "乙の前書き", "丙の前書き"]);
  });

  test("話を消して詰めると、消えた話の下書きは残らない", async () => {
    await followPublishMemory("w", new Map([[file(3), file(2)]]), file(2));
    expect(prefaces()).toEqual(["", "丙の前書き", "", ""]);
  });

  test("詰めずに消しただけでも残らない。入れ替えは入れ替わる", async () => {
    await followPublishMemory("w", new Map([[file(2), file(3)], [file(3), file(2)]]));
    expect(prefaces()).toEqual(["", "丙の前書き", "乙の前書き", ""]);
    await followPublishMemory("w", new Map(), file(3));
    expect(prefaces()).toEqual(["", "丙の前書き", "", ""]);
  });

  test("渡した公開日時も、話と一緒に動く", async () => {
    const moment = parsePublishAt("2099-01-02T18:00+09:00")!;
    await rememberHandedPublishAt("w", "narou", at(3), moment, new Date("2027-01-01T00:00:00Z"));
    await followPublishMemory("w", new Map([[file(3), file(4)]]));
    // 自分の分は数えない口なので、第4話から見れば無く、第3話から見れば在る
    expect(handedPublishAt("w", "narou", at(4))).toEqual([]);
    expect(handedPublishAt("w", "narou", at(3)).map(formatPublishAt)).toEqual([formatPublishAt(moment)]);
  });
});
