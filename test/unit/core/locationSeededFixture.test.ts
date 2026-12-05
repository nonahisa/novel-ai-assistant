import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findLocationInconsistencies } from "../../../src/core/locationConsistency";
import {
  buildContradictionTermIndex,
  createContradictionMaterial,
} from "../../../src/core/contradictionMaterial";
import {
  LOCATION_RELATION_KINDS,
  parseLocation,
  type Location,
} from "../../../src/models/location";
import { scoreContradiction } from "../../../scripts/measureScoring.mjs";

/**
 * 場所の位置関係の測定台（`test/fixtures/seeded/location/`。設計書6.93.8、順4）が、
 * 測る前から崩れていないかを見張る。AIは呼ばない。
 *
 * - 仕込み・罠の引用が、書いた行に本当にある（行がずれると採点が黙って外れる）
 * - 台帳の位置関係どうしは食い違っていない（機械照合 6.93.4 が0件）。仕込みは
 *   **本文の移動・描写と関係の食い違いだけ**で、機械照合の持ち場と重ならない（6.93.5）
 * - 関係の根拠は、その話の本文にそのまま在る。答えの一覧と台帳が同じ
 * - P-12 の材料に「位置関係」の行が載る（順3 が台に効く）
 */

const FIXTURE = path.resolve(__dirname, "../../fixtures/seeded/location");

interface Span {
  start: number;
  end: number;
}
interface Seed {
  kind: string;
  where: string;
  lines: Span;
}
interface Trap {
  kind?: string;
  file: string;
  where?: string;
  lines?: Span;
}
interface AnswerRelation {
  location: string;
  kind: string;
  target: string;
  value: string | null;
  chapter: number;
  evidence: string;
}
interface Answers {
  relations: AnswerRelation[];
  mustNotFlag: Trap[];
  episodes: Array<{ file: string; chapter: number; seeded: Seed[] }>;
}

const answers = JSON.parse(
  fs.readFileSync(path.join(FIXTURE, "answers.json"), "utf8")
) as Answers;

function linesOf(file: string): string[] {
  return fs.readFileSync(path.join(FIXTURE, file), "utf8").split("\n");
}

function textOfChapter(chapter: number): string {
  const episode = answers.episodes.find((item) => item.chapter === chapter);
  if (!episode) throw new Error(`第${chapter}話が答えに無い`);
  return fs.readFileSync(path.join(FIXTURE, episode.file), "utf8");
}

function expectWithin(file: string, where: string, lines: Span): void {
  const all = linesOf(file);
  const span = all.slice(lines.start - 1, lines.end).join("");
  expect(span, `${file} の ${lines.start}〜${lines.end}行に「${where}」`).toContain(
    where
  );
}

const locations: Location[] = fs
  .readdirSync(path.join(FIXTURE, "設定", "locations"))
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) =>
    parseLocation(
      JSON.parse(
        fs.readFileSync(path.join(FIXTURE, "設定", "locations", name), "utf8")
      )
    )
  );

describe("場所の位置関係の測定台", () => {
  it("仕込みと罠の引用が、書いた行にある", () => {
    for (const episode of answers.episodes) {
      for (const seed of episode.seeded) {
        expect(seed.kind).toBe("場所");
        expectWithin(episode.file, seed.where, seed.lines);
      }
    }
    for (const trap of answers.mustNotFlag) {
      if (!trap.where || !trap.lines) continue;
      expect(trap.kind).toBe("場所");
      expectWithin(trap.file, trap.where, trap.lines);
    }
  });

  it("あらすじが全話ぶんある（無い話は経緯が1行も渡らない）", () => {
    const synopses = JSON.parse(
      fs.readFileSync(path.join(FIXTURE, "設定", "chapter_synopses.json"), "utf8")
    ) as { episodes: Array<{ chapter: number; fileName: string }> };
    expect(synopses.episodes.map((item) => item.chapter)).toEqual(
      answers.episodes.map((item) => item.chapter)
    );
    for (const item of synopses.episodes) {
      expect(fs.existsSync(path.join(FIXTURE, "本文", item.fileName))).toBe(true);
    }
  });

  it("台帳の位置関係どうしは食い違わない（機械照合の持ち場と重ねない）", () => {
    expect(findLocationInconsistencies(locations)).toEqual([]);
  });

  it("4種の関係がそれぞれ2件以上あり、根拠はその話の本文にそのまま在る", () => {
    const fromLedger = locations.flatMap((location) =>
      (location.relations ?? []).map((relation) => ({
        location: location.name,
        kind: relation.kind,
        target: relation.target,
        value: relation.value,
        chapter: relation.chapters[0],
        evidence: relation.evidence,
      }))
    );
    // 答えの一覧（抽出の正解）と台帳が同じ。片方だけ直すと採点がずれる
    expect(fromLedger).toEqual(answers.relations);

    for (const kind of LOCATION_RELATION_KINDS) {
      expect(
        answers.relations.filter((relation) => relation.kind === kind).length,
        kind
      ).toBeGreaterThanOrEqual(2);
    }
    for (const relation of answers.relations) {
      expect(textOfChapter(relation.chapter)).toContain(relation.evidence);
      expect(relation.evidence).toContain(relation.target);
      if (relation.value) expect(relation.evidence).toContain(relation.value);
    }
  });

  it("P-12 の材料に、仕込みの話で位置関係の行が載る", () => {
    const material = createContradictionMaterial({
      people: [],
      places: locations,
      worldItems: [],
      index: buildContradictionTermIndex({ people: [], places: locations }),
      worldviewMax: 30000,
    });
    const third = material.relevantFor(textOfChapter(3), 3);
    expect(third.locations).toContain(
      "位置関係: 潮見港の北／潮見港から徒歩三十分／潮見に隣接／魚市場から徒歩四十分"
    );
    const fifth = material.relevantFor(textOfChapter(5), 5);
    expect(fifth.locations).toContain("位置関係: 潮見の中");
    expect(fifth.locations).toContain("位置関係: 潮見の中／潮見港に隣接／潮見港の西");
  });

  it("仕込みの行に当てた指摘だけなら、満点・誤検出0と採点される", () => {
    const results = answers.episodes.map((episode) => ({
      chunkId: `${episode.file}#${episode.chapter}-0@8027`,
      accepted: episode.seeded.map((seed) => ({
        line: seed.lines.start,
        excerpt: seed.where,
        category: seed.kind,
        settingSays: "設定ではこうなっている",
        textSays: "本文ではこうなっている",
        note: "",
        severity: "medium",
        confidence: "high",
      })),
      rejected: [],
    }));
    const scored = scoreContradiction(answers, results);
    expect(scored.seeds).toMatchObject({ found: 4, total: 4 });
    expect(scored.falsePositives.count).toBe(0);
  });
});
