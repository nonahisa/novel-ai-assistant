import * as path from "path";
import { describe, expect, test } from "vitest";
import {
  applyRenumberPlan,
  episodeNameStyleOf,
  episodeNumberMoves,
  insertedEpisodeFileName,
  planInsertion,
  planRemoval,
  renumberCharacter,
  renumberSettingsRecord,
  renumberChapterSet,
  renumberBookPositions,
  renameWithNumber,
  type RenumberEpisode,
} from "../../../src/core/episodeRenumber";
import { emptyCharacter } from "../../../src/models/character";
import type { Chapter } from "../../../src/models/chapter";
import { absPath } from "../support/osPath";

/**
 * 話数の付け替え（設計書6.67）。
 *
 * **本文には一切触れない。** ここで決めるのは「どのファイルを何という
 * 名前にするか」と「話数を指している台帳をどうずらすか」だけである。
 */

const DIR = absPath("novels", "work", "本文");

function ep(fileName: string): RenumberEpisode {
  return { filePath: path.join(DIR, fileName), fileName };
}

/** 001.txt 〜 005.txt */
const numbered = [1, 2, 3, 4, 5].map((n) =>
  ep(`${String(n).padStart(3, "0")}.txt`)
);

describe("ファイル名の話数だけを差し替える", () => {
  test("ゼロ埋めの桁を保つ", () => {
    expect(renameWithNumber("003.txt", 4)).toBe("004.txt");
    expect(renameWithNumber("0003.txt", 12)).toBe("0012.txt");
  });

  test("サブタイトルは1文字も変えない", () => {
    expect(renameWithNumber("007_湖畔の誓い.txt", 8)).toBe("008_湖畔の誓い.txt");
    expect(renameWithNumber("第12話 再会.md", 13)).toBe("第13話 再会.md");
    expect(renameWithNumber("episode_0001_はじまり.txt", 2)).toBe(
      "episode_0002_はじまり.txt"
    );
  });

  test("ゼロ埋めしていない名前には、ゼロを足さない", () => {
    // 「第10話」を9へ詰めるとき「第09話」にすると、作者の書き方が変わる
    expect(renameWithNumber("第10話 別離.txt", 9)).toBe("第9話 別離.txt");
  });

  test("全角の数字は全角のまま返す", () => {
    expect(renameWithNumber("００３_出立.txt", 4)).toBe("００４_出立.txt");
  });

  test("話数を持たない名前は付け替えられない（null）", () => {
    expect(renameWithNumber("プロローグ.txt", 2)).toBeNull();
    expect(renameWithNumber("2026-08-16_海辺の話.txt", 2)).toBeNull();
  });
});

describe("新しい話の名前は、隣の話の書き方に合わせる", () => {
  test("ファイル名の書き方を読み取る", () => {
    expect(episodeNameStyleOf("第3話 再会.md")).toEqual({
      numberPart: "第3話",
      separator: " ",
      ext: ".md",
    });
    expect(episodeNameStyleOf("007_湖畔の誓い.txt")).toEqual({
      numberPart: "007",
      separator: "_",
      ext: ".txt",
    });
    // サブタイトルの無い話では、区切りは分からない（null）
    expect(episodeNameStyleOf("003.txt")).toEqual({
      numberPart: "003",
      separator: null,
      ext: ".txt",
    });
    expect(episodeNameStyleOf("episode_0001_はじまり.txt")).toEqual({
      numberPart: "episode_0001",
      separator: "_",
      ext: ".txt",
    });
    // 話数を持たない名前からは、書き方を決められない
    expect(episodeNameStyleOf("プロローグ.txt")).toBeNull();
  });

  const fallback = { digits: 3, extension: ".txt" };

  test("「第◯話」の作品では「第◯話」で作る（拡張子も隣に合わせる）", () => {
    expect(
      insertedEpisodeFileName({
        neighborFileName: "第3話 再会.md",
        number: 3,
        subtitle: "出立",
        fallback,
      })
    ).toBe("第3話 出立.md");
  });

  test("区切りも隣に合わせる", () => {
    expect(
      insertedEpisodeFileName({
        neighborFileName: "003_出会い.txt",
        number: 3,
        subtitle: "出立",
        fallback,
      })
    ).toBe("003_出立.txt");
  });

  test("ゼロ埋めの桁を保つ。隣にサブタイトルが無ければ区切りは既定", () => {
    expect(
      insertedEpisodeFileName({
        neighborFileName: "0003.txt",
        number: 3,
        subtitle: "出立",
        fallback,
      })
    ).toBe("0003_出立.txt");
    // サブタイトルを書かなければ、番号だけ
    expect(
      insertedEpisodeFileName({
        neighborFileName: "0003.txt",
        number: 3,
        subtitle: "",
        fallback,
      })
    ).toBe("0003.txt");
  });

  test("英字プレフィックスの作品でも、その書き方のまま", () => {
    expect(
      insertedEpisodeFileName({
        neighborFileName: "ep03.txt",
        number: 3,
        subtitle: "出立",
        fallback,
      })
    ).toBe("ep03_出立.txt");
  });

  test("隣が無い（書き方を読めない）ときだけ、設定の既定から作る", () => {
    expect(
      insertedEpisodeFileName({
        neighborFileName: null,
        number: 4,
        subtitle: "",
        fallback,
      })
    ).toBe("004.txt");
    expect(
      insertedEpisodeFileName({
        neighborFileName: "プロローグ.txt",
        number: 4,
        subtitle: "出立",
        fallback,
      })
    ).toBe("004_出立.txt");
  });

  test("ファイル名に使えない記号は、全角へ落とす", () => {
    expect(
      insertedEpisodeFileName({
        neighborFileName: "003.txt",
        number: 3,
        subtitle: "再会/別離",
        fallback,
      })
    ).toBe("003_再会／別離.txt");
  });
});

describe("挿入の計画", () => {
  test("挿入位置より後ろだけが +1 され、実行は降順", () => {
    const plan = planInsertion(numbered, 3, DIR);
    expect(plan.delta).toBe(1);
    expect(plan.renames.map((r) => [r.fromFileName, r.toFileName])).toEqual([
      ["005.txt", "006.txt"],
      ["004.txt", "005.txt"],
      ["003.txt", "004.txt"],
    ]);
  });

  test("先頭に挿入すると全部が動く", () => {
    const plan = planInsertion(numbered, 1, DIR);
    expect(plan.renames).toHaveLength(5);
    expect(plan.renames[0].fromFileName).toBe("005.txt");
    expect(plan.renames[plan.renames.length - 1].fromFileName).toBe("001.txt");
  });

  test("末尾の次に挿入すると、動く話は無い", () => {
    expect(planInsertion(numbered, 6, DIR).renames).toHaveLength(0);
  });

  test("何話ぶんかをまとめて差し込む：後ろは足す話の数だけずれ、実行は降順（バックアップから。0.150.0）", () => {
    const plan = planInsertion(numbered, 3, DIR, 2);
    expect(plan.delta).toBe(2);
    expect(plan.renames.map((r) => [r.fromFileName, r.toFileName])).toEqual([
      ["005.txt", "007.txt"],
      ["004.txt", "006.txt"],
      ["003.txt", "005.txt"],
    ]);
    expect(plan.collisions).toEqual([]);
  });

  test("話が1つでも通る", () => {
    const plan = planInsertion([ep("001.txt")], 1, DIR);
    expect(plan.renames.map((r) => r.toFileName)).toEqual(["002.txt"]);
  });

  test("番号を持たない話は動かさず、動かさなかったものとして返す", () => {
    const episodes = [
      ep("プロローグ.txt"),
      ep("001.txt"),
      ep("002.txt"),
      ep("幕間1.txt"),
      ep("2026-08-16_余話.txt"),
    ];
    const plan = planInsertion(episodes, 1, DIR);
    expect(plan.renames.map((r) => r.fromFileName)).toEqual([
      "002.txt",
      "001.txt",
    ]);
    expect(plan.unnumbered).toEqual([
      "プロローグ.txt",
      "幕間1.txt",
      "2026-08-16_余話.txt",
    ]);
  });

  test("話数の範囲を持つ合本は動かさず、理由つきで返す", () => {
    const plan = planInsertion([ep("001.txt"), ep("003-005_合本.txt")], 2, DIR);
    expect(plan.renames).toHaveLength(0);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0]).toMatchObject({
      fileName: "003-005_合本.txt",
      reason: "range",
    });
  });

  test("名前に範囲が無くても、合本なら動かさない", () => {
    // なろうの一括ダウンロードは `001.txt` のような名前で全話を入れる。
    // 名前だけを見て動かすと、中の219話ぶんの話数と食い違う（A-3）
    const plan = planInsertion(
      [
        { filePath: path.join(DIR, "003.txt"), fileName: "003.txt", collectedCount: 219 },
        ep("004.txt"),
      ],
      3,
      DIR
    );
    expect(plan.renames.map((r) => r.fromFileName)).toEqual(["004.txt"]);
    expect(plan.skipped).toMatchObject([{ fileName: "003.txt", reason: "range" }]);
  });

  test("2つの話が同じ名前へ行き着くときは、始める前に知らせる", () => {
    // 「9.txt」と「09.txt」は、どちらも第9話。1つずらすと両方 10.txt になる。
    // 実行してしまってからでは片方が消えている
    const plan = planInsertion([ep("9.txt"), ep("09.txt")], 9, DIR);
    expect(plan.collisions.length).toBeGreaterThan(0);
    expect(plan.collisions.map((c) => c.toFileName)).toContain("10.txt");
  });

  test("別のフォルダの話は、そもそも対象にしない", () => {
    // 番外編・下書きは独自の番号で並んでいる。基準の話と同じフォルダーの
    // 話だけを動かす（A-4）
    const plan = planInsertion(
      [
        ep("003.txt"),
        ep("004.txt"),
        { filePath: path.join(DIR, "番外", "004.txt"), fileName: "004.txt" },
        { filePath: path.join(DIR, "番外", "序.txt"), fileName: "序.txt" },
      ],
      3,
      DIR
    );
    expect(plan.folder).toBe(DIR);
    expect(plan.renames.map((r) => r.fromPath)).toEqual([
      path.join(DIR, "004.txt"),
      path.join(DIR, "003.txt"),
    ]);
    expect(plan.collisions).toHaveLength(0);
    // 別フォルダの番号無しの話は、そのままの一覧にも出さない
    expect(plan.unnumbered).toEqual([]);
  });
});

describe("削除の計画", () => {
  test("削除した話より後ろだけが −1 され、実行は昇順", () => {
    const plan = planRemoval(numbered, path.join(DIR, "003.txt"));
    expect(plan.delta).toBe(-1);
    expect(plan.renames.map((r) => [r.fromFileName, r.toFileName])).toEqual([
      ["004.txt", "003.txt"],
      ["005.txt", "004.txt"],
    ]);
  });

  test("末尾を削除すると、動く話は無い", () => {
    const plan = planRemoval(numbered, path.join(DIR, "005.txt"));
    expect(plan.renames).toHaveLength(0);
  });

  test("削除する話そのものは、ぶつかりに数えない", () => {
    const plan = planRemoval(numbered, path.join(DIR, "003.txt"));
    expect(plan.collisions).toHaveLength(0);
  });

  test("話数を持たない話を指すと、計画を作れない", () => {
    expect(() =>
      planRemoval([ep("プロローグ.txt")], path.join(DIR, "プロローグ.txt"))
    ).toThrow();
  });

  test("合本を指すと、計画を作れない（中の話数を詰められない）", () => {
    const collected = {
      filePath: path.join(DIR, "001.txt"),
      fileName: "001.txt",
      collectedCount: 219,
    };
    expect(() =>
      planRemoval([collected, ep("002.txt")], collected.filePath)
    ).toThrow();
  });

  test("対象は、消す話と同じフォルダーの話だけ", () => {
    const plan = planRemoval(
      [
        ...numbered,
        { filePath: path.join(DIR, "番外", "004.txt"), fileName: "004.txt" },
      ],
      path.join(DIR, "003.txt")
    );
    expect(plan.folder).toBe(DIR);
    expect(plan.renames.map((r) => r.fromPath)).toEqual([
      path.join(DIR, "004.txt"),
      path.join(DIR, "005.txt"),
    ]);
  });
});

describe("付け替えの実行", () => {
  test("全部済めば、済んだ一覧だけが返る", async () => {
    const plan = planInsertion(numbered, 3, DIR);
    const done: string[] = [];
    const outcome = await applyRenumberPlan(plan, async (from, to) => {
      done.push(`${path.basename(from)}→${path.basename(to)}`);
    });
    expect(outcome.stoppedAt).toBeUndefined();
    expect(outcome.done).toHaveLength(3);
    expect(done).toEqual([
      "005.txt→006.txt",
      "004.txt→005.txt",
      "003.txt→004.txt",
    ]);
  });

  test("1件でも失敗したらそこで止まり、どこまで進んだかが分かる", async () => {
    const plan = planInsertion(numbered, 3, DIR);
    const outcome = await applyRenumberPlan(plan, async (from) => {
      if (path.basename(from) === "004.txt") throw new Error("使用中です");
    });
    expect(outcome.done.map((r) => r.fromFileName)).toEqual(["005.txt"]);
    expect(outcome.stoppedAt?.rename.fromFileName).toBe("004.txt");
    expect(outcome.stoppedAt?.detail).toContain("使用中です");
  });
});

describe("パスで指している台帳の追従", () => {
  const moves = new Map([["本文/003.txt", "本文/004.txt"]]);

  test("章立ての開始の話が付いてくる", () => {
    const chapters: Chapter[] = [
      { name: "第一章", startEpisodePath: "本文/001.txt" },
      { name: "第二章", startEpisodePath: "本文/003.txt" },
    ];
    const result = renumberChapterSet(chapters, moves);
    expect(result.changed).toBe(1);
    expect(result.chapters[1].startEpisodePath).toBe("本文/004.txt");
    expect(result.chapters[0].startEpisodePath).toBe("本文/001.txt");
  });

  test("挿絵とページ分割の指し先が付いてくる", () => {
    const result = renumberBookPositions(
      {
        illustrations: [
          { episodePath: "本文/003.txt", afterParagraph: 2, imagePath: "a.png", caption: "" },
          { episodePath: "本文/001.txt", afterParagraph: 1, imagePath: "b.png", caption: "" },
        ],
        pageBreaks: [{ episodePath: "本文/003.txt", afterParagraph: 5 }],
      },
      moves
    );
    // 挿絵1件とページ分割1件が動く（001.txt の挿絵は動かない）
    expect(result.changed).toBe(2);
    expect(result.illustrations[0].episodePath).toBe("本文/004.txt");
    expect(result.illustrations[1].episodePath).toBe("本文/001.txt");
    expect(result.pageBreaks[0].episodePath).toBe("本文/004.txt");
  });

  test("指し先が消えたものは黙って消さず、数えて返す", () => {
    const result = renumberBookPositions(
      {
        illustrations: [
          { episodePath: "本文/009.txt", afterParagraph: 2, imagePath: "a.png", caption: "" },
        ],
        pageBreaks: [],
      },
      moves,
      "本文/009.txt"
    );
    expect(result.illustrations).toHaveLength(1);
    expect(result.orphaned).toBe(1);
  });
});

describe("削除された話から始まる章の追従", () => {
  test("開始が消えた章は、次の話へ移る", () => {
    // 第3話を消して 004.txt→003.txt が済んだ状態。第二章は第3話から
    // 始まっていた
    const chapters: Chapter[] = [
      { name: "第一章", startEpisodePath: "本文/001.txt" },
      { name: "第二章", startEpisodePath: "本文/003.txt" },
    ];
    const result = renumberChapterSet(
      chapters,
      new Map([
        ["本文/004.txt", "本文/003.txt"],
        ["本文/005.txt", "本文/004.txt"],
      ]),
      { path: "本文/003.txt", nextPath: "本文/003.txt" }
    );

    expect(result.chapters.map((c) => c.startEpisodePath)).toEqual([
      "本文/001.txt",
      "本文/003.txt",
    ]);
    expect(result.movedStarts).toEqual([
      { name: "第二章", toPath: "本文/003.txt" },
    ]);
    expect(result.dropped).toEqual([]);
  });

  test("移した先が次の章の開始と重なるなら、その章を外す（中身が空）", () => {
    // 第二章は第3話1話だけの章。第3話を消すと、次の第4話（→003.txt）は
    // もう第三章の開始である。**保存ごと落ちて黙る**のを避けるため、
    // 重複を作らずに空の章を外す
    const chapters: Chapter[] = [
      { name: "第二章", startEpisodePath: "本文/003.txt" },
      { name: "第三章", startEpisodePath: "本文/004.txt" },
    ];
    const result = renumberChapterSet(
      chapters,
      new Map([["本文/004.txt", "本文/003.txt"]]),
      { path: "本文/003.txt", nextPath: "本文/003.txt" }
    );

    expect(result.chapters).toEqual([
      { name: "第三章", startEpisodePath: "本文/003.txt" },
    ]);
    expect(result.dropped).toEqual(["第二章"]);
    expect(result.movedStarts).toEqual([]);
  });

  test("後ろに話が無ければ、その章は外す", () => {
    const chapters: Chapter[] = [
      { name: "終章", startEpisodePath: "本文/005.txt" },
    ];
    const result = renumberChapterSet(chapters, new Map(), {
      path: "本文/005.txt",
    });

    expect(result.chapters).toEqual([]);
    expect(result.dropped).toEqual(["終章"]);
  });

  test("削除でないときは、これまでどおり付け替えるだけ", () => {
    const chapters: Chapter[] = [
      { name: "第二章", startEpisodePath: "本文/003.txt" },
    ];
    const result = renumberChapterSet(
      chapters,
      new Map([["本文/003.txt", "本文/004.txt"]])
    );
    expect(result.changed).toBe(1);
    expect(result.chapters[0].startEpisodePath).toBe("本文/004.txt");
    expect(result.dropped).toEqual([]);
  });
});

describe("話数の数字で指している台帳の追従", () => {
  function personWithChapters() {
    const person = emptyCharacter("char_001", "月島灯");
    person.appearedChapters = [1, 3, 5];
    person.firstPerson.variants = [
      { form: "俺", context: null, chapters: [2, 4], evidence: null },
    ];
    person.changes = [
      {
        field: "hair",
        value: "銀髪",
        chapters: [1, 4],
        timepointId: null,
        note: null,
        evidence: null,
        source: "extracted",
      },
    ];
    person.conflicts = [
      {
        field: "eyes",
        values: ["青", "碧"],
        chapters: [2, 5],
        note: null,
        observations: [
          { value: "青", chapters: [2] },
          { value: "碧", chapters: [5] },
        ],
      },
    ];
    return person;
  }

  /** 「第3話の前に挿入」で3〜5話が動いた、の対応表 */
  const inserted = new Map([
    [3, 4],
    [4, 5],
    [5, 6],
  ]);

  test("実際に動いた話数だけが付け替わる", () => {
    const result = renumberCharacter(personWithChapters(), {
      moved: inserted,
    });
    expect(result.character.appearedChapters).toEqual([1, 4, 6]);
    expect(result.character.firstPerson.variants[0].chapters).toEqual([2, 5]);
    expect(result.character.changes[0].chapters).toEqual([1, 5]);
    expect(result.character.conflicts[0].chapters).toEqual([2, 6]);
    expect(result.character.conflicts[0].observations?.[1].chapters).toEqual([6]);
    // 1・3・5 のうち2つ、2・4 のうち1つ、1・4 のうち1つ、2・5 のうち1つ、
    // 観測の 5 が1つ = 6件
    expect(result.changed).toBe(6);
  });

  test("作者の付けた範囲・関係の始まり・まとめた文が見た話も動く。消えた端は内側へ縮める", () => {
    const made = { text: "文", materialKey: "", sourceKeys: [], model: "", promptVersion: "" };
    const person = {
      ...personWithChapters(),
      narrates: { fromChapter: 3, untilChapter: 5 },
      dwellings: [{ body: "太志", fromChapter: 4 }, { body: "文佳", fromChapter: 3, untilChapter: 3 }],
      relations: [{ name: "律平", relation: "弟", firstChapter: 3 }, { name: "澄江", relation: "母" }],
      introduction: { ...made, throughChapter: 5 },
      personalitySummary: { ...made, throughChapter: 3 },
    };
    const after = renumberCharacter(person, { moved: inserted }).character;
    expect(after.narrates).toEqual({ fromChapter: 4, untilChapter: 6 });
    expect(after.dwellings).toEqual([{ body: "太志", fromChapter: 5 }, { body: "文佳", fromChapter: 4, untilChapter: 4 }]);
    expect(after.relations).toEqual([{ name: "律平", relation: "弟", firstChapter: 4 }, { name: "澄江", relation: "母" }]);
    expect([after.introduction?.throughChapter, after.personalitySummary?.throughChapter]).toEqual([6, 4]);

    // 第3話を消して詰めた
    const cut = renumberCharacter(person, { moved: new Map([[4, 3], [5, 4]]), removed: 3 }).character;
    expect(cut.narrates).toEqual({ fromChapter: 3, untilChapter: 4 });
    expect(cut.dwellings, "消えた話だけの範囲は、すべての話に広げず外す").toEqual([{ body: "太志", fromChapter: 3 }]);
    expect(cut.relations[0]).toEqual({ name: "律平", relation: "弟" });
    const end = renumberCharacter({ ...person, narrates: { untilChapter: 3 } }, { moved: new Map([[4, 3]]), removed: 3 }).character;
    expect(end.narrates).toEqual({ untilChapter: 2 });
    const only = renumberCharacter({ ...person, narrates: { fromChapter: 3, untilChapter: 3 } }, { moved: new Map(), removed: 3 }).character;
    expect("narrates" in only).toBe(false);
    const first = renumberCharacter({ ...person, narrates: { untilChapter: 1 } }, { moved: new Map([[2, 1]]), removed: 1 }).character;
    expect("narrates" in first).toBe(false);
  });

  test("場所どうしの関係の、分かった話も動く", () => {
    const relation = { kind: "within" as const, target: "港", targetId: null, value: null, chapters: [2, 3], evidence: null, authorLocked: false };
    const place = { appearedChapters: [3], conflicts: [], relations: [relation] };
    expect(renumberSettingsRecord(place, { moved: inserted }).record.relations[0].chapters).toEqual([2, 4]);
  });

  test("対応表が空なら、1つも動かない", () => {
    const result = renumberCharacter(personWithChapters(), {
      moved: new Map(),
    });
    expect(result.changed).toBe(0);
    expect(result.character.appearedChapters).toEqual([1, 3, 5]);
  });

  test("途中で止まった付け替えでは、動いた話だけが付け替わる", () => {
    // 「第3話の前に挿入」が 005→006 まで済んで、004→005 で止まった。
    // **台帳だけ最後まで進めると、原稿と食い違う**（A-1の再現）
    const result = renumberCharacter(personWithChapters(), {
      moved: new Map([[5, 6]]),
    });
    expect(result.character.appearedChapters).toEqual([1, 3, 6]);
  });

  test("動かせなかった話（合本・判定不能）の話数は、そのまま残る", () => {
    // 第4話が合本で動かせず skipped になった場合、対応表にも入らない
    const result = renumberCharacter(personWithChapters(), {
      moved: new Map([
        [3, 4],
        [5, 6],
      ]),
    });
    // 4 は動かない（4 のままの原稿がそこに残っている）
    expect(result.character.firstPerson.variants[0].chapters).toEqual([2, 4]);
  });

  test("削除では、動いた話が詰まり、消えた話の番号だけが落ちる", () => {
    const result = renumberCharacter(personWithChapters(), {
      moved: new Map([
        [4, 3],
        [5, 4],
      ]),
      removed: 3,
    });
    // 3 は消え、5 は 4 へ詰まる
    expect(result.character.appearedChapters).toEqual([1, 4]);
    // 値そのもの（銀髪・青・碧）は1つも消えない
    expect(result.character.changes[0].value).toBe("銀髪");
    expect(result.character.conflicts[0].values).toEqual(["青", "碧"]);
  });

  test("元の人物は書き換えない（保存に失敗しても画面が食い違わない）", () => {
    const person = personWithChapters();
    renumberCharacter(person, { moved: new Map([[1, 2]]) });
    expect(person.appearedChapters).toEqual([1, 3, 5]);
  });

  test("済んだ付け替えから、話数の対応表を作る", () => {
    const plan = planInsertion(numbered, 3, DIR);
    expect([...episodeNumberMoves(plan.renames).entries()].sort()).toEqual([
      [3, 4],
      [4, 5],
      [5, 6],
    ]);
  });
});
