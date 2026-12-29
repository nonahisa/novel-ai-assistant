import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { STORY_FACT_EXTRACT_SYSTEM_PROMPT } from "../../../src/prompts/storyFactExtract";
import {
  chaptersOfSide,
  loadContradictionPairs,
  targetsOfSide,
  writePairWork,
} from "../../../scripts/contradictionPairs.mjs";
import { factsOfPairSide, type PairFact } from "../support/contradictionPairFacts";
import { removeTempFolder } from "../support/tempFolder";

/**
 * 「対」の台の40対（設定・時系列・状態・知識）を、MCP の口（測りと同じ道）に通す。
 * AIは作り物で、事実は本文から組んだもの（`contradictionPairFacts.ts`）、確かめの答えは
 * テストが決める。**見逃しと誤検知の両方を見張る**（CLAUDE.md「繰り返し起きた失敗」2）。
 */

const state = vi.hoisted(() => ({
  facts: [] as unknown[],
  /** 確かめの答え。`"失敗"` なら通信の失敗 */
  verdict: {} as object | "失敗",
  /** 確かめへ送った文 */
  verifyPrompts: [] as string[],
}));

vi.mock("../../../src/mcp/tools/ollama", () => ({
  ollamaGenerate: vi.fn(async (input: { systemPrompt: string; userPrompt: string }) => {
    if (input.systemPrompt !== STORY_FACT_EXTRACT_SYSTEM_PROMPT) {
      state.verifyPrompts.push(input.userPrompt);
      if (state.verdict === "失敗") throw new Error("つながりません");
      return { text: JSON.stringify(state.verdict), model: "fake" };
    }
    const lines = input.userPrompt.split("\n");
    const facts = (state.facts as PairFact[]).flatMap((fact) => {
      const found = lines.find((line) => /^\d+: /u.test(line) && line.includes(fact.needle));
      if (!found) return [];
      const line = parseInt(found, 10);
      return [
        {
          line_start: line,
          line_end: line,
          subject: fact.subject,
          predicate: fact.predicate,
          value: fact.value,
          kind: fact.kind,
          story_time: null,
          modality: fact.modality ?? "narration",
          pov: null,
          speaker: fact.speaker ?? null,
          topic: fact.topic ?? null,
        },
      ];
    });
    return { text: JSON.stringify({ facts }), model: "fake" };
  }),
}));

import { factContradictionRun } from "../../../src/mcp/tools/factContradiction";

const TYPES = ["設定", "時系列", "状態", "知識"];
const pairs = loadContradictionPairs().filter((pair) => TYPES.includes(pair.type));
let root = "";

beforeAll(() => {
  root = fs.mkdtempSync(nodePath.join(os.tmpdir(), "nai-pairs-"));
});
afterAll(() => {
  removeTempFolder(root);
});

const KEEP = { verdict: "採用", explanation: "作り物の判定", confidence: "high" };
/** 26b が jikei-10 の仕込み側で返した取り下げ（2026-12-23 の記録②のまま） */
const TIME_PASSED = {
  verdict: "却下",
  reason: "作中の変化",
  explanation:
    "第1話から40年が経過しており、セツの年齢が上がっているのは時間の経過による自然な変化であるため。",
  confidence: "high",
};

type Side = "seeded" | "clean";

async function run(id: string, side: Side, verdict: object | "失敗") {
  const pair = pairs.find((item) => item.id === id);
  if (!pair) throw new Error(`対がありません: ${id}`);
  const folder = nodePath.join(root, `${id}-${side}`);
  if (!fs.existsSync(folder)) writePairWork(pair, side, folder);
  state.facts = factsOfPairSide(
    id,
    side,
    chaptersOfSide(pair, "seeded").map((chapter) => chapter.lines),
    pair.seeded.lines
  );
  state.verdict = verdict;
  state.verifyPrompts = [];
  const outcome = await factContradictionRun({
    folder,
    runner: "ollama",
    model: "fake",
    numCtx: 16384,
  });
  if (outcome.runner === "claude") throw new Error("検算まで通る道のはず");
  expect(outcome.failures).toEqual([]);
  const accepted = outcome.results.flatMap((result) => result.accepted);
  const targets = targetsOfSide(pair, side);
  const hit = accepted.some((issue) =>
    targets.some(
      (target) =>
        target.file === issue.filePath.split(nodePath.sep).join("/") &&
        target.lines.start === issue.line
    )
  );
  return { accepted, hit, stages: outcome.stages };
}

/** 全部の対を片側ずつ通し、指摘の残った対の id を返す */
async function idsKept(side: Side, verdict: object | "失敗"): Promise<string[]> {
  const kept: string[] = [];
  for (const pair of pairs) {
    const result = await run(pair.id, side, verdict);
    if (side === "seeded" ? result.hit : result.accepted.length > 0) kept.push(pair.id);
  }
  return kept;
}

describe("対の台：候補と、確かめのあとに残る指摘", () => {
  it("仕込み有り：候補の出る対（確かめが全部を採用した場合）", async () => {
    expect(await idsKept("seeded", KEEP)).toEqual([
      "settei-01",
      "settei-03",
      "settei-08",
      "settei-09",
      "jikei-04",
      "jikei-10",
      "joutai-01",
      "joutai-03",
      "joutai-08",
      "joutai-09",
      "joutai-10",
      "chishiki-01",
      "chishiki-08",
      "chishiki-10",
    ]);
  });

  it("仕込み無し：候補の出る対（どれも確かめが要る。年齢の合う jikei-04 は出ない）", async () => {
    expect(await idsKept("clean", KEEP)).toEqual([
      "settei-08",
      "settei-09",
      "jikei-08",
      "joutai-01",
      "joutai-08",
      "joutai-09",
      "joutai-10",
      // 占いの chishiki-09 は、見立ての台詞なので候補にしない（`spokenForecast.ts`）
      "chishiki-08",
    ]);
  });

  it("確かめが「時間の経過」で全部を取り下げても、引き算で合わない2対だけは残る", async () => {
    expect(await idsKept("seeded", TIME_PASSED)).toEqual(["jikei-04", "jikei-10"]);
    expect(await idsKept("clean", TIME_PASSED)).toEqual([]);
  });

  it("jikei-04：合うソウタ（15→17）は候補から外れ、モモカ（10→15）だけが残る", async () => {
    const { accepted, stages } = await run("jikei-04", "seeded", TIME_PASSED);
    expect(stages.candidates).toBe(1);
    expect(accepted).toHaveLength(1);
    expect(accepted[0].fact).toMatchObject({ subject: "モモカ", before: "十歳", after: "十五歳" });
    expect(accepted[0].note).toContain("二年");
    // 取り下げの説明（「自然な変化」）を、残した指摘の補足に出さない
    expect(accepted[0].note).not.toContain("自然な変化");
  });

  it("嘘・引用違いなど、時間の経過でない取り下げはそのまま受け取る", async () => {
    const lie = {
      verdict: "却下",
      reason: "発言者の誤り",
      explanation: "本人が偽っている。",
      confidence: "high",
    };
    expect((await run("jikei-10", "seeded", lie)).accepted).toEqual([]);
  });

  it("topic を寄せて出た候補は、確かめられなければ出さない。同じ語の候補は今までどおり残す", async () => {
    for (const id of ["chishiki-01", "chishiki-08", "chishiki-10"]) {
      const { accepted, stages } = await run(id, "seeded", "失敗");
      expect(stages.candidates, id).toBe(1);
      expect(accepted, id).toEqual([]);
      expect(stages.verifyNote, id).toContain("1件は検証できず、出していません");
    }
    expect((await run("settei-01", "seeded", "失敗")).accepted).toHaveLength(1);
  });

  it("知識の候補の確かめには、口にした人物の名前と、口にした所の前後を渡す", async () => {
    // 罠（かまかけ）の断りは、口にした第1話にだけ書かれている
    const { stages } = await run("chishiki-08", "clean", KEEP);
    expect(stages.candidates).toBe(1);
    expect(state.verifyPrompts).toHaveLength(1);
    const [prompt] = state.verifyPrompts;
    expect(prompt).toContain("【口にした人物】\nロウガ");
    expect(prompt).toContain("相手の顔色を見るための、当てずっぽうだった");
    // 人物の id は、AI にも作者（候補の理由）にも出さない
    expect(prompt).not.toContain("char_0001");

    // ほかの候補には、知識の欄を足さない
    await run("settei-01", "seeded", KEEP);
    expect(state.verifyPrompts[0]).not.toContain("【口にした人物】");
  });

  it("topic を寄せて出た候補の確信度は low", async () => {
    const { accepted } = await run("chishiki-01", "seeded", KEEP);
    expect(accepted.map((issue) => issue.confidence)).toEqual(["low"]);
  });
});
