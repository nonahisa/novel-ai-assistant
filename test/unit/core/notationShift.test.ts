import { describe, expect, test } from "vitest";
import {
  bodyOf,
  collectedFile,
  seeded,
  separateFiles,
  shiftLineOf,
  times,
  type EpisodeSpec,
} from "../support/notationShiftWorks";
import { buildNotationSources } from "../../../src/core/notationSources";
import { detectNotationVariants } from "../../../src/core/notationVariants";

/**
 * 揺れている語の書き方が、何話あたりから替わったか（設計書6.8.9）。
 *
 * **見逃しと、余計に言った数の両方を見る。** 片方だけでは、何も言わない実装が
 * 満点になる。
 */
const K2: EpisodeSpec = { narration: "KK" };
const H2: EpisodeSpec = { narration: "HH" };

describe("替わったと言う", () => {
  test("途中の話から替わった", () => {
    expect(shiftLineOf(separateFiles([...times(11, K2), ...times(9, H2)]))).toBe(
      "第12話あたりから「たくさん」"
    );
  });

  test("境の話に両方が混ざっていても、少しの戻りがあっても言う", () => {
    const specs = [
      ...times(8, K2),
      { narration: "KHH" },
      ...times(4, H2),
      { narration: "KH" },
      ...times(6, H2),
    ];
    expect(shiftLineOf(separateFiles(specs))).toBe("第9話あたりから「たくさん」");
  });

  test("合本は、中の話ごとに数える", () => {
    const specs = [...times(6, K2), ...times(6, H2)];
    expect(shiftLineOf(collectedFile(specs))).toBe("第7話あたりから「たくさん」");
  });

  test("地の文だけ・台詞だけの変化は、そう書く", () => {
    const narrationOnly = [
      ...times(6, { narration: "KK", dialogue: "HH" }),
      ...times(6, { narration: "HH", dialogue: "HH" }),
    ];
    expect(shiftLineOf(separateFiles(narrationOnly))).toBe(
      "地の文は第7話あたりから「たくさん」"
    );
    const dialogueOnly = [
      ...times(6, { narration: "KK", dialogue: "KK" }),
      ...times(6, { narration: "KK", dialogue: "HH" }),
    ];
    expect(shiftLineOf(separateFiles(dialogueOnly))).toBe(
      "台詞は第7話あたりから「たくさん」"
    );
  });

  test("地の文と台詞で境が違えば両方、同じなら1つにする", () => {
    const different = [
      ...times(5, { narration: "KK", dialogue: "KK" }),
      ...times(5, { narration: "HH", dialogue: "KK" }),
      ...times(5, { narration: "HH", dialogue: "HH" }),
    ];
    expect(shiftLineOf(separateFiles(different))).toBe(
      "地の文は第6話あたりから「たくさん」、台詞は第11話あたりから「たくさん」"
    );
    const same = [
      ...times(5, { narration: "KK", dialogue: "KK" }),
      ...times(5, { narration: "HH", dialogue: "HH" }),
    ];
    expect(shiftLineOf(separateFiles(same))).toBe("第6話あたりから「たくさん」");
  });

  test("SNS の投稿は「話」と呼ばない", () => {
    expect(shiftLineOf(separateFiles([...times(5, K2), ...times(5, H2)]), "sns")).toBe(
      "投稿6あたりから「たくさん」"
    );
  });
});

describe("言えないときは何も言わない", () => {
  const silent: Array<[string, EpisodeSpec[]]> = [
    ["話が1つ", [{ narration: "KKKKKKKKHHHHHHHH" }]],
    ["ずっと混ざっている", times(20, { narration: "KH" })],
    ["1話だけ違う", [...times(9, K2), { narration: "HHHHHHHHHHHH" }, ...times(9, K2)]],
    ["最後の1話だけ違う", [...times(15, K2), { narration: "HHHHHHHHHHHH" }]],
    ["台詞だけ違う（ずっと）", times(20, { narration: "KK", dialogue: "HH" })],
    [
      "台詞の多い話が後ろに寄っただけ",
      [...times(10, K2), ...times(10, { narration: "K", dialogue: "HHH" })],
    ],
    ["行って戻った", [...times(10, K2), ...times(6, H2), ...times(10, K2)]],
    ["長く替わったあと、最後に戻った", [...times(20, K2), ...times(30, H2), ...times(2, K2)]],
    ["長く替わったあいだに、3話続けて戻った", [...times(10, K2), ...times(15, H2), ...times(3, K2), ...times(15, H2)]],
    ["前の話の数が足りない", [...times(4, { narration: "KKKK" }), ...times(10, H2)]],
    ["後ろの話の数が足りない", [...times(10, K2), ...times(4, { narration: "HHHH" })]],
    ["1話に1回しか出ず、件数が足りない", [...times(7, { narration: "K" }), ...times(7, { narration: "H" })]],
    [
      "境の手前で、語の出ない話が長く続く",
      [...times(8, K2), ...times(6, {}), ...times(8, H2)],
    ],
  ];
  test.each(silent)("%s", (_name, specs) => {
    expect(shiftLineOf(separateFiles(specs))).toBe("");
    expect(shiftLineOf(collectedFile(specs))).toBe("");
  });

  test("下限ちょうどなら言う（上の「足りない」が、別の理由で黙っていない証拠）", () => {
    expect(shiftLineOf(separateFiles([...times(5, K2), ...times(5, H2)]))).toBe(
      "第6話あたりから「たくさん」"
    );
    expect(
      shiftLineOf(separateFiles([...times(8, K2), ...times(5, {}), ...times(8, H2)]))
    ).toBe("第14話あたりから「たくさん」");
  });
});

/**
 * 主な書き方は同じまま、混ざっていた片方が途中から出なくなった形。
 * 「替わった」とは言えないときだけ見る
 */
describe("混ざっていた書き方が、ほとんど出なくなったと言う", () => {
  const MIXED: EpisodeSpec = { narration: "KHH" };
  const GONE = "あたりから「沢山」がほとんど出ない";

  test("主な書き方が前も後ろも同じでも言う", () => {
    const specs = [...times(20, MIXED), ...times(20, H2)];
    expect(shiftLineOf(separateFiles(specs))).toBe(`第21話${GONE}`);
    expect(shiftLineOf(collectedFile(specs))).toBe(`第21話${GONE}`);
  });

  test("前の話ごとに書き方がまとまっていても言う", () => {
    const specs = Array.from({ length: 24 }, (_, index) => (index % 2 ? K2 : H2));
    expect(shiftLineOf(separateFiles([...specs, ...times(24, H2)]))).toBe(`第25話${GONE}`);
  });

  test("散った戻りが少しあっても言う", () => {
    const specs = [...times(20, MIXED), ...times(60, H2)];
    for (const back of [34, 35, 60]) specs[back] = { narration: "KH" };
    expect(shiftLineOf(separateFiles(specs))).toBe(`第21話${GONE}`);
  });

  test("地の文だけ・台詞だけなら、そう書く", () => {
    const narrationOnly = [
      ...times(20, { narration: "KHH", dialogue: "KH" }),
      ...times(20, { narration: "HH", dialogue: "KH" }),
    ];
    expect(shiftLineOf(separateFiles(narrationOnly))).toBe(`地の文は第21話${GONE}`);
    const both = [
      ...times(20, { narration: "KHH", dialogue: "KH" }),
      ...times(20, { narration: "HH", dialogue: "HH" }),
    ];
    expect(shiftLineOf(separateFiles(both))).toBe(`第21話${GONE}`);
  });

  test("替わったと言えるほうは、これまでの言い方のまま並べる", () => {
    const specs = [
      ...times(20, { narration: "KHH", dialogue: "KK" }),
      ...times(20, { narration: "HH", dialogue: "HH" }),
    ];
    expect(shiftLineOf(separateFiles(specs))).toBe(
      `地の文は第21話${GONE}、台詞は第21話あたりから「たくさん」`
    );
  });

  test("境の話に番号が無ければ、想像で振らない", () => {
    const specs = [...times(20, MIXED), ...times(20, H2)].map((spec, index) =>
      index === 20 ? { ...spec, title: "幕間　夜の庭" } : spec
    );
    expect(shiftLineOf(collectedFile(specs))).toBe("");
  });

  const withBacks = (backs: number[], back: string): EpisodeSpec[] => {
    const specs = [...times(20, MIXED), ...times(60, H2)];
    for (const index of backs) specs[index] = { narration: back };
    return specs;
  };
  const silent: Array<[string, EpisodeSpec[]]> = [
    ["後ろの話が足りない（作品の終わり近く）", [...times(40, MIXED), ...times(9, H2)]],
    ["前の話が足りない", [...times(9, MIXED), ...times(40, H2)]],
    ["前の数話に固まっている", [...times(14, H2), ...times(6, { narration: "KKHH" }), ...times(30, H2)]],
    ["3話続けて戻った", withBacks([40, 41, 42], "KHHHHHHH")],
    ["作品の最後で2話続けて戻った", withBacks([78, 79], "KHHHHHHH")],
    ["後ろにも少しずつ出続ける", withBacks([24, 29, 34, 39, 44, 49, 54, 59, 64, 69], "KH")],
    [
      "もともと少なく、後ろの長さでは偶然と見分けられない",
      [...times(30, H2).map((spec, index) => (index % 4 === 3 ? { narration: "KHH" } : spec)), ...times(12, H2)],
    ],
    [
      "語の出る回数が後ろで減っただけでも、起こりうる",
      [...times(30, { narration: "KHHHHHHHH" }), ...times(30, { narration: "H" })],
    ],
    ["境の手前で、語の出ない話が長く続く", [...times(20, MIXED), ...times(6, {}), ...times(20, H2)]],
    ["逆の形（途中から混ざり始めた）", [...times(20, H2), ...times(20, MIXED)]],
  ];
  test.each(silent)("言わない：%s", (_name, specs) => {
    expect(shiftLineOf(separateFiles(specs))).toBe("");
  });

  test("前後10話ちょうどなら言う（上の「足りない」が、別の理由で黙っていない証拠）", () => {
    expect(
      shiftLineOf(separateFiles([...times(10, { narration: "KH" }), ...times(10, H2)]))
    ).toBe(`第11話${GONE}`);
    expect(shiftLineOf(separateFiles(withBacks([40, 41], "KHHHHHHH")))).toBe(`第21話${GONE}`);
  });
});

describe("話の並びと見出し", () => {
  const shifted = [...times(6, K2), ...times(6, H2)];

  test("話数の分からないファイルは、並びの後ろにあっても変化に数えない", () => {
    const files = separateFiles(shifted);
    const unknown = files.map((file, index) =>
      index < 6
        ? file
        : {
            ...file,
            episode: { ...file.episode, kind: "不明" as const, chapterStart: null, chapterEnd: null },
          }
    );
    expect(shiftLineOf(unknown)).toBe("");
  });

  test("章ごとに話数が1へ戻る合本では、どの話か決められないので言わない", () => {
    const specs = shifted.map((spec, index) => ({ ...spec, title: `${(index % 6) + 1}話　題` }));
    expect(shiftLineOf(collectedFile(specs))).toBe("");
  });

  test("番号の無い話が境なら、番号を想像で振らない", () => {
    const specs = shifted.map((spec, index) =>
      index === 6 ? { ...spec, title: "幕間　夜の庭" } : spec
    );
    expect(shiftLineOf(collectedFile(specs))).toBe("");
  });

  test("1話を2ファイルに分けた作品は、2つで1話と数える", () => {
    // 3話ぶんを6ファイルにしても、話の数は3のまま（下限に届かない）
    const files = separateFiles(shifted).map((file, index) => ({
      ...file,
      episode: {
        ...file.episode,
        chapterStart: Math.floor(index / 2) + 1,
        chapterEnd: Math.floor(index / 2) + 1,
      },
    }));
    expect(shiftLineOf(files)).toBe("");
  });
});

test("組・件数・並び・行の位置は、話の印の有る無しで変わらない", () => {
  const specs = [...times(6, { narration: "KK", dialogue: "KH" }), ...times(6, H2)];
  for (const files of [separateFiles(specs), collectedFile(specs)]) {
    const sources = buildNotationSources(files);
    const bare = sources.map(({ filePath, body, startLine }) => ({ filePath, body, startLine }));
    const groups = detectNotationVariants(sources, { properNouns: [] });
    const withoutEpisode = groups.map((group) => ({
      ...group,
      forms: group.forms.map((form) => ({
        ...form,
        occurrences: form.occurrences.map(({ filePath, line, lineText, column }) => ({
          filePath,
          line,
          lineText,
          column,
        })),
      })),
    }));
    expect(withoutEpisode).toEqual(detectNotationVariants(bare, { properNouns: [] }));
    // 行の番号は元のファイルの行を指している
    const lines = files.map((file) => file.text.split("\n"));
    for (const form of groups[0].forms) {
      for (const occurrence of form.occurrences) {
        const index = files.findIndex((file) => file.episode.filePath === occurrence.filePath);
        expect(lines[index][occurrence.line - 1]).toBe(occurrence.lineText);
      }
    }
  }
  expect(bodyOf(H2)).toContain("たくさん");
});

/**
 * 総当たり。作り方から正解が決まる作品をたくさん作り、余計と見逃しを数える。
 * 数は設計書6.8.9の表に写してある
 */
describe("総当たり", () => {
  const LENGTHS = [8, 12, 19, 40, 100];
  const RATES = [1, 2, 5];
  const SEEDS = 12;

  /** 1話の出現数は0〜rate×2回でばらつく。kana は、その話でひらがなになる割合 */
  function marks(random: () => number, rate: number, kana: number): string {
    const count = Math.floor(random() * (rate * 2 + 1));
    return Array.from({ length: count }, () => (random() < kana ? "H" : "K")).join("");
  }

  type Make = (index: number, length: number, random: () => number, rate: number) => EpisodeSpec;

  function sweep(makeWork: (random: () => number, length: number) => Make, collected = false) {
    const lines: Array<{ line: string; length: number; seed: number; rate: number }> = [];
    for (const length of LENGTHS) {
      for (const rate of RATES) {
        for (let seed = 1; seed <= SEEDS; seed++) {
          const random = seeded(seed * 7919 + length * 31 + rate);
          const make = makeWork(random, length);
          const specs = Array.from({ length }, (_, index) => make(index, length, random, rate));
          const files = collected ? collectedFile(specs) : separateFiles(specs);
          lines.push({ line: shiftLineOf(files), length, seed, rate });
        }
      }
    }
    return lines;
  }

  const said = (lines: Array<{ line: string }>) => lines.filter(({ line }) => line !== "").length;

  test("替わっていない作品で、余計に言わない", { timeout: 60_000 }, () => {
    const counts = {
      ずっと混ざっている: said(
        sweep((random) => {
          const kana = 0.2 + random() * 0.6;
          return (_i, _n, r, rate) => ({ narration: marks(r, rate, kana) });
        })
      ),
      話ごとにばらばら: said(
        sweep(() => (_i, _n, r, rate) => ({ narration: marks(r, rate, r() < 0.5 ? 1 : 0) }))
      ),
      "1話だけ違う": said(
        sweep((random, length) => {
          const odd = Math.floor(random() * length);
          return (i, _n, r, rate) => ({ narration: marks(r, i === odd ? 12 : rate, i === odd ? 1 : 0.03) });
        })
      ),
      台詞だけ違う: said(
        sweep(() => (i, n, r, rate) => ({
          narration: marks(r, rate, 0.03),
          dialogue: marks(r, (rate * 2 * i) / n, 0.97),
        }))
      ),
      行って戻った: said(
        sweep(() => (i, n, r, rate) => ({
          narration: marks(r, rate, i >= n / 3 && i < (n * 2) / 3 ? 0.97 : 0.03),
        }))
      ),
    };
    expect(counts).toEqual({
      ずっと混ざっている: 0,
      話ごとにばらばら: 0,
      "1話だけ違う": 0,
      台詞だけ違う: 0,
      行って戻った: 0,
    });
  });

  test("替わった作品を見つける", { timeout: 60_000 }, () => {
    for (const collected of [false, true]) {
      const boundaries: number[] = [];
      const lines = sweep((random, length) => {
        const at = Math.min(length - 4, Math.max(4, Math.round(length * (0.25 + random() * 0.5))));
        boundaries.push(at);
        return (i, _n, r, rate) => ({ narration: marks(r, rate, i < at ? 0.05 : 0.95) });
      }, collected);
      let near = 0;
      let far = 0;
      let faded = 0;
      const missed: Record<string, number> = {};
      lines.forEach(({ line, length, rate }, index) => {
        if (!line) {
          const key = `${length}話・1話平均${rate}回`;
          missed[key] = (missed[key] ?? 0) + 1;
          return;
        }
        // 「替わった」の下限に届かず、「ほとんど出ない」のほうで言えたもの
        if (line.endsWith("がほとんど出ない")) {
          faded++;
          return;
        }
        const chapter = Number(/^第(\d+)話あたりから「たくさん」$/.exec(line)?.[1]);
        if (Math.abs(chapter - (boundaries[index] + 1)) <= 3) near++;
        else far++;
      });
      // 「ほとんど出ない」を足す前の数（設計書6.8.9）のまま。1件も変えない
      expect({ near, far }).toEqual({ near: 96, far: 1 });
      expect(faded).toBeLessThanOrEqual(2);
      // 19話以上で1話に平均2回以上出る語なら、ほぼ見つける（6通り×12作品のうち）。
      // 短い作品と、たまにしか出ない語は、下限に届かないので見逃す（わざと）
      const missedLong = Object.entries(missed)
        .filter(([key]) => /^(19|40|100)話/.test(key) && !key.endsWith("平均1回"))
        .reduce((sum, [, count]) => sum + count, 0);
      expect(missedLong).toBeLessThanOrEqual(3);
    }
  });

  /** 混ざりの割合10〜50%を、最初から最後まで同じにした作品。言えば余計 */
  test("混ざり方が最後まで同じなら、消えたと言わない", { timeout: 60_000 }, () => {
    let faded = 0;
    for (const share of [0.2, 0.5]) {
      for (const clumped of [false, true]) {
        const lines = sweep(() => (_i, _n, r, rate) => ({
          narration: marks(r, rate, clumped ? (r() < share ? 0 : 1) : 1 - share),
        }));
        faded += lines.filter(({ line }) => line.endsWith("がほとんど出ない")).length;
      }
    }
    expect(faded).toBe(0);
  });

  test("途中で片方が消えた作品を見つける", { timeout: 60_000 }, () => {
    const boundaries: number[] = [];
    const lines = sweep((random, length) => {
      const at = Math.round(length * (0.25 + random() * 0.5));
      boundaries.push(at);
      return (i, _n, r, rate) => ({ narration: marks(r, rate, i < at ? 0.6 : 1) });
    });
    let near = 0;
    let far = 0;
    let long = 0;
    lines.forEach(({ line, length, rate }, index) => {
      if (length === 100 && rate >= 2) long++;
      const chapter = Number(/^第(\d+)話あたりから「沢山」がほとんど出ない$/.exec(line)?.[1]);
      if (Number.isNaN(chapter)) return;
      if (Math.abs(chapter - (boundaries[index] + 1)) <= 5) near++;
      else far++;
    });
    expect(far).toBe(0);
    // 100話で1話に平均2回以上出る語なら、ほぼ見つける。短い作品は見逃す（わざと）
    expect(near).toBeGreaterThanOrEqual(long * 0.9);
  });
});
