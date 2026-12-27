import { describe, expect, test } from "vitest";
import * as vscode from "vscode";
import type { PlacedFinding } from "../../../src/core/sceneMemoRows";
import { parseFindingAdvice } from "../../../src/core/findingAdviceValidation";
import { describeMonotonousRun, findMonotonousRuns } from "../../../src/core/proofreadValidation";
import { adviceInputOf, collectFindingMaterial } from "../../../src/features/findingConsult";
import { buildFindingAdvicePrompt, FINDING_ADVICE_RUN_MAX_CHARS } from "../../../src/prompts/findingAdvice";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 語尾単調の［AIに相談］に、続いた文をまとめて渡す（P-47）。
 *
 * 指摘の原文は連続の先頭の1文だけなので、AI には何が続いているのかが見えず、
 * 言い換え例の語尾も「た」のままだった（2026-12-19、gemma4:26b で6例中4例）。
 */

const WORK: WorkEntry = {
  id: "w",
  title: "氷の街",
  folderPath: "C:\\novels\\w",
  registeredAt: "2026-12-27T00:00:00.000Z",
};
const FILE = "C:\\novels\\w\\001.txt";

const RUN = ["彼は歩いた。", "空は青かった。", "風が止んだ。", "犬が鳴いた。", "鐘が遠くで響いた。", "彼は足を止めた。", "雪が降った。"];
/** 「止んだ。」は語尾が違うので、続いているのは後ろの4文 */
const LINES = [
  "　朝が来る。",
  `　${RUN[0]}${RUN[1]}`,
  `　${RUN[2]}`,
  `　${RUN[3]}`,
  "「寒いな」",
  "// TODO ここは直した。後で見た。",
  `　${RUN[4]}${RUN[5]}`,
  `　${RUN[6]}`,
  "　誰もいない。",
];

function documentOf(lines: readonly string[]): vscode.TextDocument {
  return {
    uri: vscode.Uri.file(FILE),
    lineCount: lines.length,
    lineAt: (index: number) => ({ text: lines[index], range: { start: { line: index }, end: { line: index } } }),
    getText: () => lines.join("\n"),
  } as unknown as vscode.TextDocument;
}

function findingOf(line: number, original: string, message: string): PlacedFinding {
  return { original, message, category: "proofread", label: "推敲", filePath: FILE, line, hintLine: line } as unknown as PlacedFinding;
}

const MESSAGE = "「た。」で終わる地の文が4文続いています（4〜8行目）：犬が鳴いた。 ／ 鐘が遠くで響いた。 ／ …";

async function inputFor(lines: readonly string[], finding: PlacedFinding) {
  return adviceInputOf(
    await collectFindingMaterial(WORK, finding, {
      openDocument: async () => documentOf(lines),
      episodeLabelOf: async () => undefined,
    })
  );
}

describe("材料", () => {
  test("続いている文を全部渡し、前後の段落は連続の外から取る", async () => {
    const input = await inputFor(LINES, findingOf(4, RUN[3], MESSAGE));
    expect(input.monotony).toEqual({ ending: "た。", sentences: RUN.slice(3) });
    expect(input.before).toBe(LINES[2]);
    expect(input.after).toBe(LINES[8]);

    const prompt = buildFindingAdvicePrompt(input);
    for (const sentence of RUN.slice(3)) expect(prompt).toContain(`- ${sentence}`);
    expect(prompt).not.toContain("TODO");
    expect(prompt).not.toContain("【本文の一文】");
  });

  test("検知のあとで上に行が増えても、いまの本文の連続を渡す", async () => {
    const moved = ["　一行。", "　二行。", ...LINES];
    const input = await inputFor(moved, findingOf(6, RUN[3], MESSAGE));
    expect(input.monotony?.sentences).toEqual(RUN.slice(3));
  });

  test("同じ文で始まる連続が2つあれば、指摘の行に近いほうを渡す", async () => {
    const twice = [...LINES, "　犬が鳴いた。月が出た。星が落ちた。夜が明けた。"];
    const input = await inputFor(twice, findingOf(10, RUN[3], MESSAGE));
    expect(input.monotony?.sentences).toEqual(["犬が鳴いた。", "月が出た。", "星が落ちた。", "夜が明けた。"]);
  });

  test("もう続いていなければ、今までどおり一文と前後だけを渡す", async () => {
    const fixed = LINES.map((line) => line.replace("鐘が遠くで響いた。", "鐘が遠くで響く。"));
    const input = await inputFor(fixed, findingOf(4, RUN[3], MESSAGE));
    expect(input.monotony).toBeUndefined();
    expect(buildFindingAdvicePrompt(input)).toContain("【本文の一文】");
  });

  test("ほかの指摘では、連続の中の文でも渡すものを変えない", async () => {
    const input = await inputFor(LINES, findingOf(4, RUN[3], "冗長：言い回しが重い"));
    expect(input).toEqual({ quote: RUN[3], finding: "冗長：言い回しが重い", before: LINES[2], after: LINES[4] });
  });

  test("長い連続は、文の途中で切らずに上限まで渡す", async () => {
    const long = Array.from({ length: 40 }, (_, at) => `${at}番めの人は${"とても".repeat(8)}静かに歩いた。`);
    const input = await inputFor(long, findingOf(1, long[0], MESSAGE));
    const sent = input.monotony!.sentences;
    expect(sent).toEqual(long.slice(0, sent.length));
    expect(sent.length).toBeGreaterThan(4);
    expect(sent.join("").length).toBeLessThanOrEqual(FINDING_ADVICE_RUN_MAX_CHARS);
  });

  test("検知が実際に組む説明の文で、語尾単調だと分かる", async () => {
    const run = findMonotonousRuns(LINES.map((line) => (line.startsWith("//") ? "" : line)).join("\n"), 1)[0];
    const input = await inputFor(LINES, findingOf(run.startLine, run.first, describeMonotonousRun(run)));
    expect(input.monotony?.sentences).toHaveLength(run.count);
  });
});

describe("言い換えの検査", () => {
  const material = { quote: RUN[3], monotony: { ending: "た。", sentences: RUN.slice(3) } };
  const examplesOf = (examples: Array<{ from: string; to: string }>, over: object = material) =>
    parseFindingAdvice(JSON.stringify({ point: "「た」で終わる文が続いています。", examples }), over as typeof material);

  test("先頭でない文の言い換えも受け取る", () => {
    const advice = examplesOf([{ from: "鐘が遠くで響いた。", to: "遠くで鐘が響く。" }]);
    expect(advice?.examples).toEqual([{ from: "鐘が遠くで響いた。", to: "遠くで鐘が響く。" }]);
  });

  test("句点を写さなくても、文末の言い換えとして受け取る", () => {
    expect(examplesOf([{ from: "響いた", to: "響く" }])?.examples).toHaveLength(1);
  });

  test("語尾が同じままの言い換えは捨てる", () => {
    const advice = examplesOf([
      { from: "犬が鳴いた。", to: "犬の声がした。" },
      { from: "彼は足を止めた", to: "彼は立ち止まった" },
    ]);
    expect(advice?.examples).toEqual([]);
    expect(advice?.dropped).toBe(2);
  });

  test("文の途中だけの言い換えは、語尾が変わらないので捨てる", () => {
    expect(examplesOf([{ from: "鐘が遠くで", to: "遠い鐘が" }])?.examples).toEqual([]);
  });

  test("語尾単調でない指摘では、「た」で終わる言い換えも今までどおり受け取る", () => {
    expect(examplesOf([{ from: "犬が鳴いた。", to: "犬が吠えた。" }], { quote: RUN[3] })?.examples).toHaveLength(1);
  });
});
