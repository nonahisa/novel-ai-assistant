import { describe, expect, test, vi } from "vitest";

vi.mock("../../../src/ai/fetchTimeouts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/ai/fetchTimeouts")>();
  const fake = await import("../support/mcpOllamaScenarios");
  return { ...actual, localFetch: fake.fakeLocalFetch };
});

import { ollamaGenerate, type OllamaGenerateInput } from "../../../src/mcp/tools/ollama";
import {
  MCP_OLLAMA_SCENARIOS,
  runScenario,
  type McpOllamaScenario,
} from "../support/mcpOllamaScenarios";

/**
 * MCP の Ollama の道（`ollama.generate`・`novel.run` の runner ollama）を、
 * 送る体の組み立てと答えの後始末で `core/ollamaChat.ts` の部品へ揃えた
 * （1.4.1 の次）。**揃える前と同じ体を送り、同じ結果を返すこと**を見張る。
 *
 * 期待値は、揃える前の `mcp/tools/ollama.ts`（v1.4.1）を同じ場面で回して
 * 突き合わせたもの（全場面で一致。写しは比べたあと消した）。
 * 鍵の並びだけは変わった（core の並び：model・stream・messages・options・
 * format・tools・think）。Ollama は並びを見ないので、ここではパースした形で比べる。
 */

const SYSTEM = { role: "system", content: "指示" };
const USER = { role: "user", content: "本文" };

/**
 * 揃える前の MCP が組んでいた体（v1.4.1 の `postChatWithin` を写した）。
 * **`schema` は `undefined` 以外なら `format` に入る**（`null` も送る）。
 */
function headBody(
  input: Partial<OllamaGenerateInput>,
  messages: readonly unknown[],
  withTools = true
): Record<string, unknown> {
  return {
    model: "same-model",
    stream: true,
    think: false,
    ...(input.schema === undefined ? {} : { format: input.schema }),
    ...(withTools && input.tools && input.tools.length > 0 ? { tools: input.tools } : {}),
    options: {
      num_ctx: 8192,
      temperature: input.temperature ?? 0,
      ...(input.numPredict === undefined ? {} : { num_predict: input.numPredict }),
    },
    messages,
  };
}

/** 道具の往復の2回目（道具を外し、返事を足す） */
function followUpBody(input: Partial<OllamaGenerateInput>): Record<string, unknown> {
  return headBody(
    input,
    [
      SYSTEM,
      USER,
      {
        role: "assistant",
        content: "",
        tool_calls: [{ function: { name: "joint_attention", arguments: { focus: "主人公" } } }],
      },
      { role: "tool", tool_name: "joint_attention", content: "主人公を見ています" },
    ],
    false
  );
}

const ENDPOINT = "http://localhost:11434";
const SALVAGED_ISSUES =
  '{"issues":[{"line":1,"target":"いますい","suggestion":"います"},' +
  '{"line":2,"target":"癇癪","suggestion":"癇嘶"}]}';

type Expected =
  | { text: string; truncated: boolean; stoppedEarly?: { reason: "repetition"; stoppedAt: number; kept: number } }
  | { error: string };

/** 場面の名前ごとの、揃える前の MCP が返した結果 */
const EXPECTED: Record<string, Expected> = {
  "素の答え（スキーマなし）": { text: '{"issues":[]}', truncated: false },
  "素の答え（スキーマあり）": { text: '{"issues":[]}', truncated: false },
  "スキーマが null": { text: "{}", truncated: false },
  "スキーマが false": { text: "{}", truncated: false },
  "出力の上限と道具の定義つき（受けなし）": { text: '{"issues":[]}', truncated: false },
  "道具の定義が空の配列": { text: "{}", truncated: false },
  "上限で切れた（繰り返しなし）": { text: '{"issues":[{"line":1},{"li', truncated: true },
  "上限で切れた（同じ要素が続いていた。まとめて届く）": {
    text: SALVAGED_ISSUES,
    truncated: false,
    stoppedEarly: { reason: "repetition", stoppedAt: 6, kept: 2 },
  },
  "流す途中で同じ要素の繰り返しに気づいて止める": {
    text: SALVAGED_ISSUES,
    truncated: false,
    stoppedEarly: { reason: "repetition", stoppedAt: 6, kept: 2 },
  },
  "要素の途中で上限に切れた繰り返しを閉じる": {
    text: '{"issues":[{"a":1}]}',
    truncated: false,
    stoppedEarly: { reason: "repetition", stoppedAt: 5, kept: 1 },
  },
  "バイト表記を戻す": { text: '{"t":"　囮"}', truncated: false },
  "思考の欄が流れてくる（本文に混ぜない）": { text: '{"ok":true}', truncated: false },
  "末尾が空白で埋まる（MCP は切れたとしない）": {
    text: '{"a":1}' + "\n".repeat(300),
    truncated: false,
  },
  "空白だけの本文（空とみなさない）": { text: "   ", truncated: false },
  "本文が空": { error: "Ollama の応答に本文がありません。" },
  "流れの中のエラー文": { error: "Ollama がエラーを返しました: model 'x' not found" },
  "HTTP 500": { error: "Ollama がエラーを返しました（HTTP 500）: boom" },
  "道具の往復（2回目に本文）": { text: '{"issues":[]}', truncated: false },
  "道具の往復（2回目も本文なし）": {
    error: "AIが答えの代わりに機能の呼び出しを返したので、もう一度頼みましたが、本文が返りませんでした。",
  },
  "道具だけが返ったが受けが無い": { error: "Ollama の応答に本文がありません。" },
  "改行の無い JSON 1つ（流さない形の答え）": { text: "{}", truncated: false },
  "多バイト文字の途中で切れて届く": { text: '{"t":"日本語の本文です"}', truncated: false },
  "読めない行が混ざる（捨てて続ける）": { text: "{}", truncated: false },
};

function expectedBodies(scenario: McpOllamaScenario): unknown[] {
  const first = headBody(scenario.input, [SYSTEM, USER]);
  // 往復するのは受けを渡し、1回目が道具だけだった場面
  return scenario.withToolReply ? [first, followUpBody(scenario.input)] : [first];
}

describe("MCP の Ollama の道は、core の部品へ揃えても送る体と結果が変わらない", () => {
  test("場面と期待値が対になっている（片方だけ足して空振りしない）", () => {
    expect(MCP_OLLAMA_SCENARIOS.map((s) => s.name).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  for (const scenario of MCP_OLLAMA_SCENARIOS) {
    test(scenario.name, async () => {
      const outcome = await runScenario(ollamaGenerate, scenario);
      expect(outcome.bodies).toStrictEqual(expectedBodies(scenario));
      const expected = EXPECTED[scenario.name];
      if ("error" in expected) {
        expect(outcome.result).toBeUndefined();
        expect(outcome.error).toBe(expected.error);
      } else {
        expect(outcome.error).toBeUndefined();
        expect(outcome.result).toStrictEqual({
          text: expected.text,
          model: "same-model",
          endpoint: ENDPOINT,
          truncated: expected.truncated,
          ...(expected.stoppedEarly ? { stoppedEarly: expected.stoppedEarly } : {}),
        });
      }
    });
  }
});
