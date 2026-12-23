import { describe, expect, it } from "vitest";
import {
  CONTRADICTION_FEATURES,
  PAIR_TYPES,
  PAIR_UNSUPPORTED,
  formatPairLines,
  pairUnsupportedReason,
  scoreContradictionPairs,
  topicCountsOf,
} from "../../../scripts/measureScoring.mjs";
import { ALLOW_SCOPE_OF_MATCHER } from "../../../src/core/contradictionMatch";

/**
 * 矛盾検知の「対」の数え方（`test/fixtures/seeded/contradiction-pairs/README.md`）。
 *
 * **数え方が間違っていると、測定そのものが嘘になる。** とくに見たいのは、
 * 何でも指摘する実装・何も指摘しない実装・落ちてばかりの実装が、良い点に見えないこと。
 */

const SEEDED_SPOT = { file: "本文/001_朝.txt", where: "王が亡くなったのだから", lines: { start: 3, end: 3 } };
const CLEAN_SPOT = { file: "本文/001_朝.txt", where: "祭りの時期だから", lines: { start: 3, end: 3 } };
const AGAINST = { file: "本文/002_昼.txt", where: "このとき初めて知った", lines: { start: 2, end: 2 } };

interface Flag {
  file: string;
  line: number;
  excerpt?: string;
}

function side(flags: Flag[], failures: Array<{ reason: string }> = []) {
  return {
    results: flags.map((flag) => ({
      chunkId: flag.file,
      accepted: [{ line: flag.line, excerpt: flag.excerpt ?? "", category: "知識" }],
    })),
    failures,
  };
}

function entry(
  id: string,
  seeded: ReturnType<typeof side>,
  clean: ReturnType<typeof side>,
  extra: { type?: string; trap?: string } = {}
) {
  return {
    id,
    type: extra.type ?? "知識",
    trap: extra.trap ?? null,
    targets: { seeded: [SEEDED_SPOT, AGAINST], clean: [CLEAN_SPOT, AGAINST] },
    seeded,
    clean,
  };
}

const HIT: Flag = { file: SEEDED_SPOT.file, line: 3 };
const HIT_AGAINST: Flag = { file: AGAINST.file, line: 2 };
const ELSEWHERE: Flag = { file: AGAINST.file, line: 9 };
const FACT = { feature: "factContradiction" };

describe("対の答え合わせ", () => {
  it("検出率・誤検知率・差を、型ごとに出す", () => {
    const scored = scoreContradictionPairs(
      [
        entry("a", side([HIT]), side([])),
        entry("b", side([HIT]), side([])),
        entry("c", side([HIT]), side([HIT])),
        entry("d", side([]), side([])),
      ],
      FACT
    );
    expect(scored.byType["知識"]).toMatchObject({
      pairs: 4,
      measured: 4,
      found: 3,
      flaggedClean: 1,
      foundBothSides: 1,
      detectionRate: 0.75,
      falsePositiveRate: 0.25,
      difference: 0.5,
    });
    expect(scored.missed).toEqual([{ id: "d", type: "知識" }]);
  });

  it("食い違う相手の行に付いた指摘も検出に数える（事実の照合は「知った」行に付ける）", () => {
    const scored = scoreContradictionPairs([entry("a", side([HIT_AGAINST]), side([]))], FACT);
    expect(scored.byType["知識"].found).toBe(1);
  });

  it("行番号が同じでも、別の話の指摘は検出に数えない", () => {
    const otherFile = side([{ file: AGAINST.file, line: 3 }]);
    const scored = scoreContradictionPairs([entry("a", otherFile, side([]))], FACT);
    expect(scored.byType["知識"]).toMatchObject({ found: 0, elsewhere: 1 });
  });

  it("引用が重なれば、行番号がずれていても検出に数える", () => {
    const quoted = side([{ file: SEEDED_SPOT.file, line: 99, excerpt: "「王が亡くなったのだから、都は騒がしい」" }]);
    const scored = scoreContradictionPairs([entry("a", quoted, side([]))], FACT);
    expect(scored.byType["知識"].found).toBe(1);
  });

  it("仕込み無しの側は、どこに出た指摘でも誤検知", () => {
    const scored = scoreContradictionPairs([entry("a", side([]), side([ELSEWHERE]))], FACT);
    expect(scored.byType["知識"]).toMatchObject({ flaggedClean: 1, flaggedCleanSameSpot: 0 });
  });

  it("1つの対に何件出ても1と数え、割合が1を超えない", () => {
    const many = side([HIT, HIT, HIT_AGAINST, ELSEWHERE]);
    const scored = scoreContradictionPairs([entry("a", many, many)], FACT);
    expect(scored.byType["知識"]).toMatchObject({
      found: 1,
      flaggedClean: 1,
      detectionRate: 1,
      falsePositiveRate: 1,
    });
  });

  it("何でも指摘する実装も、何も指摘しない実装も、差は0", () => {
    const always = scoreContradictionPairs([entry("a", side([HIT]), side([HIT]))], FACT);
    const never = scoreContradictionPairs([entry("a", side([]), side([]))], FACT);
    expect(always.total.difference).toBe(0);
    expect(never.total.difference).toBe(0);
  });

  it("片側でも失敗した対は分母から外す（誤検知0の良い点にしない）", () => {
    const failed = side([], [{ reason: "時間切れ" }]);
    const scored = scoreContradictionPairs(
      [entry("a", side([HIT]), failed), entry("b", failed, side([]))],
      FACT
    );
    expect(scored.byType["知識"]).toMatchObject({
      pairs: 2,
      measured: 0,
      detectionRate: null,
      falsePositiveRate: null,
      difference: null,
    });
    expect(scored.unmeasured.map((item) => item.reason)).toEqual([
      "仕込み無し：時間切れ",
      "仕込み有り：時間切れ",
    ]);
  });

  it("罠への誤検知を、素直な対と分けて数える", () => {
    const scored = scoreContradictionPairs(
      [
        entry("a", side([HIT]), side([HIT]), { trap: "嘘" }),
        entry("b", side([HIT]), side([]), { trap: "かまかけ" }),
        entry("c", side([HIT]), side([HIT])),
      ],
      FACT
    );
    expect(scored.byType["知識"]).toMatchObject({ traps: 2, flaggedTraps: 1, flaggedClean: 2 });
  });
});

describe("未対応の型", () => {
  it("数は出すが、合計には入れず、表に未対応と書く", () => {
    const scored = scoreContradictionPairs(
      [
        entry("a", side([HIT]), side([])),
        entry("b", side([]), side([]), { type: "視点" }),
      ],
      FACT
    );
    expect(scored.byType["視点"].unsupported).toBe("照合器なし");
    expect(scored.total).toMatchObject({ pairs: 1, detectionRate: 1 });
    const lines = formatPairLines(scored);
    expect(lines.find((line) => line.startsWith("視点"))).toContain("未対応");
    expect(lines.find((line) => line.startsWith("知識"))).not.toContain("未対応");
  });

  it("知識・忘却・規則は、P-12 で全観点を頼んだときだけ対応", () => {
    for (const type of ["知識", "忘却", "規則"]) {
      expect(pairUnsupportedReason("contradiction", type, "light")).not.toBeNull();
      expect(pairUnsupportedReason("contradiction", type, "all")).toBeNull();
    }
    expect(pairUnsupportedReason("contradiction", "社会のきまり", "all")).not.toBeNull();
    expect(pairUnsupportedReason("contradiction", "視点", "all")).toBe("観点なし");
    expect(pairUnsupportedReason("factContradiction", "規則", "all")).toBe("照合器なし");
  });

  it("どの道の表にも、8つの型が全部ある", () => {
    for (const feature of CONTRADICTION_FEATURES) {
      expect(
        Object.keys(PAIR_UNSUPPORTED[feature as keyof typeof PAIR_UNSUPPORTED])
      ).toEqual(PAIR_TYPES);
    }
  });

  it("照合器の顔ぶれが変わったら、未対応の表を見直す", () => {
    // 忘却・社会のきまり・視点・規則の照合器を足したら、ここが落ちる。
    // `PAIR_UNSUPPORTED` を直してから、この並びも直す
    expect(Object.keys(ALLOW_SCOPE_OF_MATCHER).sort()).toEqual([
      "death",
      "event",
      "identity",
      "interval",
      "knowledge",
      "travel",
    ]);
  });
});

describe("知識の鍵（topic）の数え方", () => {
  it("台詞の topic は、knowledge として返ったものを分けて数える", () => {
    expect(
      topicCountsOf([
        { kind: "event", modality: "dialogue", topic: "王の死" },
        { kind: "knowledge", modality: "dialogue", topic: "王の死" },
        { kind: "state", modality: "dialogue", topic: null },
        { kind: "knowledge", modality: "narration", topic: "王の死" },
        { kind: "static", modality: "narration", topic: null },
      ])
    ).toEqual({
      facts: 5,
      dialogue: 3,
      dialogueWithTopic: 2,
      dialogueKnowledgeWithTopic: 1,
      knowledge: 2,
      knowledgeWithTopic: 2,
    });
  });
});
