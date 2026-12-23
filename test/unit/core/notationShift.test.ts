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
      const missed: Record<string, number> = {};
      lines.forEach(({ line, length, rate }, index) => {
        if (!line) {
          const key = `${length}話・1話平均${rate}回`;
          missed[key] = (missed[key] ?? 0) + 1;
          return;
        }
        const chapter = Number(/^第(\d+)話あたりから「たくさん」$/.exec(line)?.[1]);
        if (Math.abs(chapter - (boundaries[index] + 1)) <= 3) near++;
        else far++;
      });
      expect(far).toBeLessThanOrEqual(1);
      // 19話以上で1話に平均2回以上出る語なら、ほぼ見つける（6通り×12作品のうち）。
      // 短い作品と、たまにしか出ない語は、下限に届かないので見逃す（わざと）
      const missedLong = Object.entries(missed)
        .filter(([key]) => /^(19|40|100)話/.test(key) && !key.endsWith("平均1回"))
        .reduce((sum, [, count]) => sum + count, 0);
      expect(missedLong).toBeLessThanOrEqual(3);
    }
  });
});
