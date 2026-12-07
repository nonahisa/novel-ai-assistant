import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  findIjiDokunCandidates,
  mixedIjiDokunGroups,
  narrowIjiDokunCandidates,
  type IjiDokunCandidate,
} from "../../../src/core/ijiDokunScan";

/**
 * 異字同訓の A（作品の中でいつも同じ字で書いている組は訊かない。設計書6.9.4）で、
 * 2段目へ送る文がどれだけ減るか。**作者の作品は読まない**——作り物の本文で測る。
 *
 * 見逃しと誤検出の両方を数える（CLAUDE.md の失敗2）：
 * - 見逃しの台（`test/fixtures/seeded/ijiDokun/`）で、罠（使い分け例どおりの所）が
 *   どれだけ減り、仕込み（使い分け例と違う所）がどれだけ落ちるか
 * - 作り物の短い作品（下の `NOVEL`）で、ふつうの文がどれだけ減るか
 *
 * 落ちる仕込みは、**その作品でその字しか使っていない組**の取り違えである（たとえば
 * 作品の中で「探す」しか書いていないなら、「行方の知れない弟を探して」も訊かない）。
 * これは作者の答え（A）がそう決めたもので、A の代わりに失うものとして数えて残す。
 */

const ROOT = path.join(__dirname, "..", "..", "fixtures", "seeded", "ijiDokun");

interface Answers {
  episodes: Array<{
    file: string;
    seeded: Array<{ kind: string; wrong: string }>;
    mustNotFlag: Array<{ kind: string; word: string }>;
  }>;
}

const answers = JSON.parse(fs.readFileSync(path.join(ROOT, "answers.json"), "utf8")) as Answers;

function candidatesOf(text: string, ignoreQuiet = false): IjiDokunCandidate[] {
  return findIjiDokunCandidates(text, undefined, { ignoreQuiet });
}

describe("A で減る数：見逃しの台（3話・仕込み11件・罠18件）", () => {
  const texts = answers.episodes.map((episode) => ({
    episode,
    text: fs.readFileSync(path.join(ROOT, episode.file), "utf8"),
  }));
  const mixed = mixedIjiDokunGroups(texts.flatMap(({ text }) => candidatesOf(text, true)));
  const rows = texts.map(({ episode, text }) => {
    const all = candidatesOf(text);
    const kept = narrowIjiDokunCandidates(all, (c) => c, mixed, []).kept;
    const seedKept = episode.seeded.filter((seed) =>
      kept.some((candidate) => candidate.original.includes(seed.wrong))
    );
    const trapKept = episode.mustNotFlag.filter((trap) =>
      kept.some((candidate) => candidate.original.includes(trap.word))
    );
    return {
      file: episode.file,
      before: all.length,
      after: kept.length,
      seeded: episode.seeded.length,
      seededDropped: episode.seeded
        .filter((seed) => !seedKept.includes(seed))
        .map((seed) => seed.kind),
      traps: episode.mustNotFlag.length,
      trapsDropped: episode.mustNotFlag
        .filter((trap) => !trapKept.includes(trap))
        .map((trap) => trap.kind),
    };
  });

  it("話ごとの内訳（送る文・落ちた仕込み・減った罠）", () => {
    // 数を固定して、拾い方や絞り方を変えたときに気づけるようにする
    expect(
      rows.map((row) => [row.before, row.after, row.seededDropped, row.trapsDropped])
    ).toEqual(EXPECTED_ROWS);
  });

  it("A を切ると（設定 novelai.ijiDokun.onlyMixed）、送る文は 29 に戻り、仕込み11件が全部届く", () => {
    let before = 0;
    let after = 0;
    let seededKept = 0;
    let seededAll = 0;
    for (const { episode, text } of texts) {
      const all = candidatesOf(text);
      // mixed に null を渡すと A をかけない（B は残る。下の作り物の作品で見る）
      const kept = narrowIjiDokunCandidates(all, (c) => c, null, []).kept;
      before += all.length;
      after += kept.length;
      seededAll += episode.seeded.length;
      seededKept += episode.seeded.filter((seed) =>
        kept.some((candidate) => candidate.original.includes(seed.wrong))
      ).length;
    }
    expect([before, after, seededKept, seededAll]).toEqual([29, 29, 11, 11]);
  });

  it("全体で、送る文は減り、罠の減りが仕込みの落ちより多い", () => {
    const before = rows.reduce((sum, row) => sum + row.before, 0);
    const after = rows.reduce((sum, row) => sum + row.after, 0);
    const seededDropped = rows.reduce((sum, row) => sum + row.seededDropped.length, 0);
    const trapsDropped = rows.reduce((sum, row) => sum + row.trapsDropped.length, 0);
    expect([before, after, seededDropped, trapsDropped]).toEqual(EXPECTED_TOTALS);
    expect(after).toBeLessThan(before);
    expect(trapsDropped).toBeGreaterThan(seededDropped);
  });
});

/**
 * 作り物の短い作品（4話）。「聞く」「取る」「見る」をいつも同じ字で書き、
 * 「早い／速い」「上る／登る」は使い分けている。
 */
const NOVEL = [
  [
    "　朝、窓を開けると鳥の声を聞いた。",
    "　母の話を聞きながら、茶碗を手に取る。",
    "　空を見ると、雲の動きが速い。",
    "　坂を上ると、駅が見えた。",
  ].join("\n"),
  [
    "　駅で友人の噂を聞いた。",
    "　切符を取り出して、時刻表を見た。",
    "　今日は早く帰ろうと決めた。",
    "　山に登ると、町が小さく見えた。",
  ].join("\n"),
  [
    "　夜、ラジオの音楽を聞いた。",
    "　手紙を取って、封を開けた。",
    "　足の速い犬が庭を走る。",
  ].join("\n"),
  [
    "　祖父の昔話を聞いた。",
    "　写真を撮る約束をした。",
    "　朝早い電車に乗った。",
  ].join("\n"),
];

describe("A で減る数：作り物の作品（4話）", () => {
  const mixed = mixedIjiDokunGroups(NOVEL.flatMap((text) => candidatesOf(text, true)));
  const all = NOVEL.flatMap((text) => candidatesOf(text));
  const kept = narrowIjiDokunCandidates(all, (c) => c, mixed, []).kept;

  it("いつも同じ字の組（きく・あく）は訊かず、混ざっている組（はやい・のぼる・とる）は訊く", () => {
    expect([...mixed].sort()).toEqual(["hayai", "noboru", "toru"]);
    expect([all.length, kept.length]).toEqual([18, 9]);
    expect(kept.some((candidate) => candidate.groupId === "kiku")).toBe(false);
  });

  it("B：通す字を決めれば、その字はさらに減る（同じ組の別の字は残る）", () => {
    const narrowed = narrowIjiDokunCandidates(all, (c) => c, mixed, [
      { group: "toru", kanji: "取" },
    ]);
    expect(narrowed.fixed).toBe(3);
    expect(narrowed.kept.some((candidate) => candidate.kanji === "撮")).toBe(true);
    expect(narrowed.kept.some((candidate) => candidate.kanji === "取")).toBe(false);
  });

  it("A を切っても B は効く（混ざっていない組も訊くが、通す字は訊かない）", () => {
    const narrowed = narrowIjiDokunCandidates(all, (c) => c, null, [
      { group: "toru", kanji: "取" },
    ]);
    expect([narrowed.unmixed, narrowed.fixed, narrowed.kept.length]).toEqual([0, 3, 15]);
    expect(narrowed.kept.some((candidate) => candidate.groupId === "kiku")).toBe(true);
    expect(narrowed.kept.some((candidate) => candidate.kanji === "取")).toBe(false);
  });
});

describe("A の切り替えの設定（作者の答え 2026-12-07：既定は入）", () => {
  it("package.json の既定は true", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(__dirname, "..", "..", "..", "package.json"), "utf8")
    ) as {
      contributes: { configuration: { properties: Record<string, { default?: unknown }> } };
    };
    expect(
      manifest.contributes.configuration.properties["novelai.ijiDokun.onlyMixed"]?.default
    ).toBe(true);
  });
});

/**
 * 2026-12-07 に測った値。仕込みの落ちは、その作品でその字しか使っていない組の取り違え
 * （1話：あつい〈暑を一度も書いていない〉、2話：さがす・まじる、3話：みる・きく）
 */
const EXPECTED_ROWS: unknown = [
  [10, 6, ["あつい"], ["あつい", "まじる", "かえる"]],
  [9, 5, ["さがす", "まじる"], ["さがす", "きく"]],
  [10, 6, ["みる", "きく"], ["みる", "まじる"]],
];
/** 送る文 29→17（41%減）・仕込み11件のうち5件が落ちる・罠18件のうち7件が減る */
const EXPECTED_TOTALS: unknown = [29, 17, 5, 7];
