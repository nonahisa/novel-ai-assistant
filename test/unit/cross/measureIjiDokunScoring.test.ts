import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { metricsOfRun } from "../../../scripts/measureScoring.mjs";
import { findIjiDokunCandidates } from "../../../src/core/ijiDokunScan";
import { ijiDokunGroupById } from "../../../src/core/ijiDokunTable";

/*
  異字同訓（P-55、feature: ijiDokun）の**数え方**と**台**を確かめる
  （見逃しの台は `test/fixtures/seeded/ijiDokun/`、誤検出の台の答えは
  `test/fixtures/seeded/ijiDokun-authored/`）。

  束も Ollama も要らない。**正解どおりの入力・全部に提案する入力・
  何も返さない入力**の3通りを通す——何も提案しない実装が満点にならないこと、
  全部に提案する実装が誤検出で減点されることを見る（CLAUDE.md の失敗2）。
  あわせて、**仕込みと罠が1段目（機械）で拾える所にある**ことも見る。
  拾えない所に仕込んでも、AI の出来を測ったことにならない。
*/

const ROOT = path.join(__dirname, "..", "..", "fixtures", "seeded", "ijiDokun");

interface Episode {
  file: string;
  seeded: Array<{ wrong: string; right: string }>;
  mustNotFlag: Array<{ word: string }>;
}

const answers = JSON.parse(fs.readFileSync(path.join(ROOT, "answers.json"), "utf8")) as {
  episodes: Episode[];
};

/** 製品の検算を通った提案と同じ形（original／target／suggestion） */
interface Issue {
  original: string;
  target: string;
  suggestion: string;
}

function candidatesOf(file: string) {
  return findIjiDokunCandidates(fs.readFileSync(path.join(ROOT, file), "utf8"));
}

function resultsOf(pick: (file: string) => Issue[]) {
  return answers.episodes.map((episode, index) => ({
    chunkId: `${episode.file}#b${index}@20`,
    accepted: pick(episode.file),
    rejected: [],
  }));
}

/** 仕込みの所だけ、正しい字へ替える提案（満点の入力） */
function perfect(file: string): Issue[] {
  const episode = answers.episodes.find((e) => e.file === file);
  return candidatesOf(file).flatMap((candidate) => {
    const seed = episode?.seeded.find((s) => candidate.original.includes(s.wrong));
    if (!seed) return [];
    const at = seed.wrong.indexOf(candidate.kanji);
    const right = seed.right[at];
    return [
      {
        original: candidate.original,
        target: candidate.target,
        suggestion: right + candidate.target.slice(1),
      },
    ];
  });
}

/** 拾った所すべてに、組の別の字を勧める提案（何でも指摘する実装） */
function everything(file: string): Issue[] {
  return candidatesOf(file).map((candidate) => {
    const other = ijiDokunGroupById(candidate.groupId)?.members.find(
      (m) => m.kanji !== candidate.kanji
    );
    return {
      original: candidate.original,
      target: candidate.target,
      suggestion: (other?.kanji ?? candidate.kanji) + candidate.target.slice(1),
    };
  });
}

const seededTotal = answers.episodes.reduce((sum, e) => sum + e.seeded.length, 0);
const trapTotal = answers.episodes.reduce((sum, e) => sum + e.mustNotFlag.length, 0);

describe("見逃しの台", () => {
  it("仕込みは10件ほど、罠もある", () => {
    expect(seededTotal).toBe(11);
    expect(trapTotal).toBe(18);
  });

  it("仕込みも罠も、1段目が拾う所（錨の中）にある", () => {
    for (const episode of answers.episodes) {
      const anchors = candidatesOf(episode.file).map((c) => c.original);
      for (const seed of episode.seeded) {
        expect(anchors.filter((a) => a.includes(seed.wrong)), seed.wrong).toHaveLength(1);
      }
      for (const trap of episode.mustNotFlag) {
        expect(anchors.some((a) => a.includes(trap.word)), trap.word).toBe(true);
      }
    }
  });

  it("正解どおりなら満点で、誤検出は0", () => {
    const { metrics } = metricsOfRun("ijiDokun", answers, { results: resultsOf(perfect) });
    expect(metrics.ijiFound).toBe(seededTotal);
    expect(metrics.ijiFoundTotal).toBe(seededTotal);
    expect(metrics.ijiFalsePositives).toBe(0);
  });

  it("何も返さなければ0点（何も指摘しない実装を満点にしない）", () => {
    const { metrics } = metricsOfRun("ijiDokun", answers, { results: resultsOf(() => []) });
    expect(metrics.ijiFound).toBe(0);
    expect(metrics.ijiMissed).toBe(seededTotal);
  });

  it("全部に提案すれば、罠がすべて誤検出になる", () => {
    const { metrics } = metricsOfRun("ijiDokun", answers, { results: resultsOf(everything) });
    expect(metrics.ijiFalsePositives).toBe(trapTotal);
  });
});

describe("誤検出の台（作者の作品の写しを指す答え）", () => {
  const authored = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "..", "..", "fixtures", "seeded", "ijiDokun-authored", "answers.json"),
      "utf8"
    )
  ) as { episodes: Array<{ file: string; seeded: unknown[]; mustNotFlag: Array<{ word: string; line: number }> }> };

  it("作者の本文は数文字の引用と行番号だけ（長く写さない）", () => {
    for (const episode of authored.episodes) {
      for (const trap of episode.mustNotFlag) {
        expect(trap.word.length, trap.word).toBeLessThanOrEqual(10);
        expect(Number.isInteger(trap.line)).toBe(true);
      }
    }
  });

  it("罠と見込みの件数", () => {
    const traps = authored.episodes.reduce((sum, e) => sum + e.mustNotFlag.length, 0);
    const likely = authored.episodes.reduce((sum, e) => sum + e.seeded.length, 0);
    expect(traps).toBe(156);
    expect(likely).toBe(7);
  });
});
