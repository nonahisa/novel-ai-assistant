import * as fs from "node:fs";
import * as nodePath from "node:path";
import { expect, test, vi } from "vitest";
import * as vscode from "vscode";
import { OllamaProvider } from "../../src/ai/ollamaProvider";
import { describeMonotonousRun, findMonotonousRuns } from "../../src/core/proofreadValidation";
import type { PlacedFinding } from "../../src/core/sceneMemoRows";
import { LIVE_MODEL, SKIP_REASON, liveWorkPath } from "./support/liveEnv";

/**
 * 語尾単調の［AIに相談］（P-47）を、**手元の Ollama で実際に回す。**
 *
 * 連続は製品と同じ数え方で作品から見つけ、材料も製品の `collectFindingMaterial` が集める。
 * 前の形（先頭の1文だけ）と続けて訊き、残った言い換えの語尾を見比べる。
 * **作品は読むだけで書き換えない。** 結果には本文が入るので、リポジトリへ入れない。
 *
 *   $env:NOVELAI_LIVE_WORK = "C:/path/to/作品"; $env:NOVELAI_MODEL = "gemma4:26b"
 *   $env:PROBE_OUT = "C:/path/to/結果.txt"
 *   npx vitest run --config vitest.live.config.mts test/live/findingAdviceMonotony.test.ts
 */

const logs: string[] = [];
vi.mock("../../src/core/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/core/logger")>()),
  logFailure: (...args: unknown[]) => logs.push(`（ログ・失敗）${JSON.stringify(args)}`),
  logStep: (text: string) => logs.push(`（ログ）${text}`),
  logLine: () => undefined,
  useLogFile: () => undefined,
}));
vi.mock("../../src/features/aiConnectivity", () => ({
  confirmProviderReachable: async () => true,
  confirmPaidUsage: async () => true,
}));
vi.mock("../../src/core/chunkCache", () => ({
  ChunkCache: class {
    async load() {}
    async save() {}
    get() {
      return undefined;
    }
    async set() {}
  },
}));

const { askFindingAdvice } = await import("../../src/features/findingAdvice");
const { adviceInputOf, collectFindingMaterial } = await import("../../src/features/findingConsult");

const work = liveWorkPath();
/** 見る語尾。作者の報告は「〜た。」の連続だった */
const ENDING = process.env.NOVELAI_ENDING ?? "た。";
/** この件数まで（1つの話に連続が2つ以上あれば全部見る。「〜た。」の4連続は、話の数ほど出ない） */
const CASES = Number(process.env.NOVELAI_CASES ?? "6");

function documentOf(filePath: string, lines: readonly string[]): vscode.TextDocument {
  return {
    uri: vscode.Uri.file(filePath),
    lineCount: lines.length,
    lineAt: (index: number) => ({ text: lines[index], range: { start: { line: index }, end: { line: index } } }),
  } as unknown as vscode.TextDocument;
}

/** 作品フォルダーの直下と1段下の話のファイル */
function episodeFiles(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".txt") && !name.includes(".aiwriter") && name.split(/[\\/]/).length <= 2)
    .sort()
    .map((name) => nodePath.join(root, name));
}

test.skipIf(!work)(
  `語尾単調の相談を ${LIVE_MODEL} で回す（${SKIP_REASON}）`,
  async () => {
    const entry = { id: "live", title: "確認用", folderPath: work as string, registeredAt: "2026-12-27T00:00:00.000Z" };
    const provider = new OllamaProvider();
    // 検証で捨てた言い換えも見えるように、生の答えを控える（捨てた訳が分からないと直せない）
    let raw = "";
    const generate = provider.generate.bind(provider);
    provider.generate = async (params) => {
      const response = await generate(params);
      raw = response.text;
      return response;
    };
    const registry = { resolve: () => ({ provider, model: LIVE_MODEL }) };
    const results: string[] = [];
    let asked = 0;
    for (const filePath of episodeFiles(work as string)) {
      if (asked >= CASES) break;
      const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
      // 後書きは「です・ます」が続くのが当たり前で、数えると物語の地の文の件が残らない
      const note = lines.findIndex((line) => /後書き|あとがき/.test(line));
      const story = note < 0 ? lines : lines.slice(0, note);
      for (const run of findMonotonousRuns(story.join("\n"), 1).filter((found) => found.ending === ENDING)) {
        if (asked >= CASES) break;
        asked += 1;
        const finding = {
          original: run.first,
          message: describeMonotonousRun(run),
          category: "proofread",
          filePath,
          line: run.startLine,
        } as unknown as PlacedFinding;
        const input = adviceInputOf(
          await collectFindingMaterial(entry, finding, {
            openDocument: async () => documentOf(filePath, lines),
            episodeLabelOf: async () => undefined,
          }),
        );
        for (const [name, material] of [
          ["続いた文をまとめて", input],
          ["前の形（先頭の1文）", { quote: input.quote, finding: input.finding, before: input.before, after: input.after }],
        ] as const) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const outcome = await askFindingAdvice({ work: entry, registry: registry as any, material });
          expect(outcome.kind).not.toBe("cancelled");
          results.push(
            `■ ${nodePath.basename(filePath)} ${finding.message}\n［${name}］${JSON.stringify(outcome, null, 1)}\n生の答え：${raw}`,
          );
        }
      }
    }
    expect(asked, "語尾の連続のある話が無い").toBeGreaterThan(0);
    const text = [...results, ...logs].join("\n\n");
    if (process.env.PROBE_OUT) fs.writeFileSync(process.env.PROBE_OUT, text, "utf8");
    else console.log(text);
  },
  1_200_000,
);
