import { describe, expect, test } from "vitest";
import { readInsertAtInput, suggestInsertAt } from "../../../src/core/postingInsertAt";
import { compareEpisodes } from "../../../src/core/episodeOrder";
import { parseEpisodeFileName } from "../../../src/core/episodeParser";
import type { PostingEpisodeTarget, PostingLedger } from "../../../src/models/posting";
import { absPath } from "../support/osPath";
import * as path from "path";

/**
 * なろうの割り込みの番号の案（設計書6.79.10）。並びは製品の並べ方（`compareEpisodes`）を通して作る
 * ——手で並べると、一覧では末尾へ来る話（登場人物紹介など）の誤った案に気づけない。
 */
const work = absPath("novels", "insert");

interface Sample {
  name: string;
  collected?: string;
  conflict?: boolean;
}

function episodesOf(samples: readonly (string | Sample)[]) {
  return samples
    .map((sample) => (typeof sample === "string" ? { name: sample } : sample) as Sample)
    .map(({ name, collected, conflict }) => {
      const parsed = parseEpisodeFileName(name);
      const count = collected ? (collected.match(/エピソード\d+開始/g) ?? []).length : null;
      return {
        ...parsed,
        ...(collected ? { chapterStart: 1, chapterEnd: count, kind: "本編" as const } : {}),
        fileName: name,
        filePath: path.join(work, "本文", name),
        collectedCount: count,
        hasConflictMarkers: conflict === true,
        text: collected,
      };
    })
    .sort(compareEpisodes);
}

function ledgerOf(posted: readonly (string | PostingEpisodeTarget)[], site = "narou"): PostingLedger {
  return {
    schemaVersion: "1",
    sites: [{ site, newEpisodeUrl: "" }],
    siteProfiles: [],
    rankings: [],
    posts: posted.map((entry) => ({
      ...(typeof entry === "string" ? { episodePath: `本文/${entry}` } : entry),
      site,
      postedAt: "2026-10-01T00:00:00.000Z",
    })),
  } as unknown as PostingLedger;
}

function suggest(
  samples: readonly (string | Sample)[],
  target: string | PostingEpisodeTarget,
  posted: readonly (string | PostingEpisodeTarget)[],
  site?: string
) {
  return suggestInsertAt({
    ledger: ledgerOf(posted, site),
    site: "narou",
    target: typeof target === "string" ? { episodePath: `本文/${target}` } : target,
    episodes: episodesOf(samples),
    workFolder: work,
    readText: async (episode) => {
      const { text } = episode as { text?: string };
      if (text === undefined) throw new Error("読めない");
      return text;
    },
  });
}

/** 合本の見本（題の頭の話数で数える。話数の無い題も混ぜられる） */
function collected(titles: readonly string[]): string {
  return titles
    .map(
      (title, index) =>
        `------------------------- エピソード${index + 1}開始 -------------------------\n【エピソードタイトル】\n${title}\n\n【本文】\n${title}の本文。\n`
    )
    .join("\n");
}

describe("ふつうの話", () => {
  const files = ["001_あ.txt", "002_い.txt", "003_う.txt", "004_え.txt"];

  test("後ろに出した話があれば、手前の出した話の数＋1", async () => {
    expect(await suggest(files, "003_う.txt", ["001_あ.txt", "002_い.txt", "004_え.txt"])).toEqual({
      kind: "suggested",
      number: 3,
      uncounted: 0,
    });
    // 出していない話は数えない
    expect(await suggest(files, "003_う.txt", ["001_あ.txt", "004_え.txt"])).toMatchObject({ number: 2 });
    expect(await suggest(files, "001_あ.txt", ["002_い.txt"])).toMatchObject({ number: 1 });
  });

  test("後ろに出した話が無ければ、案なし", async () => {
    expect(await suggest(files, "004_え.txt", ["001_あ.txt", "002_い.txt"])).toEqual({ kind: "none" });
    expect(await suggest(files, "001_あ.txt", [])).toEqual({ kind: "none" });
  });

  test("ほかのサイトの記録は数えない", async () => {
    expect(await suggest(files, "001_あ.txt", ["002_い.txt"], "kakuyomu")).toEqual({ kind: "none" });
  });

  test("プロローグは手前、エピローグは後ろ", async () => {
    const all = ["プロローグ.txt", ...files, "エピローグ.txt"];
    expect(await suggest(all, "002_い.txt", ["プロローグ.txt", "001_あ.txt", "エピローグ.txt"])).toMatchObject({
      kind: "suggested",
      number: 3,
    });
  });

  test("登場人物紹介を出してある作品でも、ふつうの新しい話では案を出さない", async () => {
    const all = [...files, "登場人物紹介.txt"];
    expect(await suggest(all, "003_う.txt", ["登場人物紹介.txt", "001_あ.txt", "002_い.txt"])).toEqual({ kind: "none" });
    // 案を出す回は、数に入れていない話があることを言える
    expect(await suggest(all, "002_い.txt", ["登場人物紹介.txt", "001_あ.txt", "003_う.txt"])).toEqual({
      kind: "suggested",
      number: 2,
      uncounted: 1,
    });
    expect(await suggest(all, "登場人物紹介.txt", ["001_あ.txt"])).toMatchObject({ kind: "unknown" });
  });

  test("題だけの短編集では、名前の並びから案を出さない", async () => {
    expect(await suggest(["あめ.txt", "かに.txt"], "あめ.txt", ["かに.txt"])).toMatchObject({ kind: "unknown" });
  });

  test("日付の作品は、日付の並びで数える", async () => {
    const dated = ["2026-08-01.txt", "2026-08-02.txt", "2026-08-03.txt"];
    expect(await suggest(dated, "2026-08-02.txt", ["2026-08-01.txt", "2026-08-03.txt"])).toMatchObject({ number: 2 });
  });

  test("話数の重なる作品では数えない", async () => {
    const overlapped = [...files, "第2話_別の章.txt"];
    expect(await suggest(overlapped, "003_う.txt", ["001_あ.txt", "004_え.txt"])).toMatchObject({
      kind: "unknown",
      reason: expect.stringContaining("話数の重なる"),
    });
  });

  test("一覧に無い話では数えない", async () => {
    expect(await suggest(files, "009_無い.txt", ["001_あ.txt"])).toMatchObject({ kind: "unknown" });
  });
});

describe("合本", () => {
  const file = "全話.txt";
  const at = (chapter: number, order = chapter): PostingEpisodeTarget => ({ episodePath: `本文/${file}`, chapter, order });
  const text = collected(["第1話 一", "第2話 二", "第3話 三", "第4話 四"]);

  test("中の話ごとに数える", async () => {
    expect(await suggest([{ name: file, collected: text }], at(3), [at(1), at(2), at(4)])).toMatchObject({ number: 3 });
    expect(await suggest([{ name: file, collected: text }], at(4), [at(1), at(2)])).toEqual({ kind: "none" });
  });

  test("別のファイルの合本を基準線（ファイルごとの記録）で出していれば、中の話の数だけ数える", async () => {
    const files = [{ name: file, collected: text }, "005_ご.txt", "006_ろく.txt"];
    expect(await suggest(files, "005_ご.txt", [file, "006_ろく.txt"])).toMatchObject({ number: 5 });
  });

  test("読めない・文の選びが済んでいない・話数の同じ話があるときは、理由を返す", async () => {
    const files = (extra: Partial<Sample>) => [{ name: file, collected: text, ...extra }, "005_ご.txt", "006_ろく.txt"];
    const posted = [file, "006_ろく.txt"];
    const unreadable = suggestInsertAt({
      ledger: ledgerOf(posted),
      site: "narou",
      target: { episodePath: "本文/005_ご.txt" },
      episodes: episodesOf(files({})),
      workFolder: work,
      readText: async () => {
        throw new Error("読めない");
      },
    });
    expect(await unreadable).toMatchObject({ kind: "unknown", reason: expect.stringContaining("読み込めません") });
    expect(await suggest(files({ conflict: true }), "005_ご.txt", posted)).toMatchObject({ kind: "unknown" });
    const twice = collected(["第1話 一", "第1話 また一", "第2話 二", "第3話 三"]);
    expect(await suggest(files({ collected: twice }), "005_ご.txt", posted)).toMatchObject({
      reason: expect.stringContaining("話数の同じ"),
    });
  });
});

test("打った番号を読む", () => {
  expect(readInsertAtInput("３")).toEqual({ kind: "number", value: 3 });
  expect(readInsertAtInput(" ")).toEqual({ kind: "empty" });
  for (const text of ["0", "-1", "1.5", "三", "99999999999999999999"]) {
    expect(readInsertAtInput(text).kind, text).toBe("problem");
  }
});
