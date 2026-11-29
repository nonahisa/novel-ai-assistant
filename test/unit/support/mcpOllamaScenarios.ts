import type {
  OllamaGenerateInput,
  OllamaGenerateResult,
} from "../../../src/mcp/tools/ollama";

/**
 * MCP の Ollama の道（`mcp/tools/ollama.ts` の `ollamaGenerate`）を、作り物の
 * `localFetch` で回す場面の一式。
 *
 * 1.4.1 の次で、送る体の組み立てと答えの後始末を `core/ollamaChat.ts` の部品へ
 * 揃えた。そのとき「揃える前（HEAD）と同じ体を送り、同じ結果を返すか」を
 * この場面で突き合わせた（揃える前の写しは比べたあと消した）。残る
 * `test/unit/mcp/mcpOllamaCoreSame.test.ts` は、そのとき揃える前の道で
 * 確かめた答えを書き込んで、動きが変わらないことを見張る。
 *
 * `localFetch` の差し替えはテストの側の `vi.mock` から `fakeLocalFetch` を渡す。
 */

/** 返す答え1回ぶん */
export interface FakeReply {
  readonly status?: number;
  /** 1行1件で流す（それぞれ JSON にして改行を付ける） */
  readonly lines?: readonly unknown[];
  /** 生の文字列をそのまま流す（`lines` より優先） */
  readonly raw?: string;
  /** このバイト数ごとに分けて流す（行や多バイト文字の途中で切れる届き方を作る） */
  readonly chunkBytes?: number;
}

export interface McpOllamaScenario {
  readonly name: string;
  readonly input: Partial<OllamaGenerateInput>;
  /** 道具の受けを渡すか（渡すと決まった返事を返す） */
  readonly withToolReply?: boolean;
  /** 呼ばれた順に返す。足りなければ最後のものを返し続ける */
  readonly replies: readonly FakeReply[];
}

/** 場面を回した結果。**時間（`elapsedMs`）は比べない**（時計で揺れる） */
export interface ScenarioOutcome {
  readonly bodies: unknown[];
  readonly result?: Omit<OllamaGenerateResult, "elapsedMs">;
  readonly error?: string;
}

const BASE: OllamaGenerateInput = {
  model: "same-model",
  systemPrompt: "指示",
  userPrompt: "本文",
  numCtx: 8192,
  temperature: 0,
};

const SCHEMA = {
  type: "object",
  properties: { issues: { type: "array", maxItems: 30 } },
  required: ["issues"],
};

const TOOLS = [
  {
    type: "function",
    function: {
      name: "joint_attention",
      description: "Joint attention.",
      parameters: { type: "object", properties: {} },
    },
  },
];

/** 中身を1行で流す答え（最後に done の行） */
function contentReply(
  content: string,
  doneReason: "stop" | "length" = "stop"
): FakeReply {
  return {
    lines: [
      { message: { content }, done: false },
      { done: true, done_reason: doneReason, eval_count: 7, prompt_eval_count: 11 },
    ],
  };
}

const FIRST = { line: 1, target: "いますい", suggestion: "います" };
const REPEATED = { line: 2, target: "癇癪", suggestion: "癇嘶" };

/** 同じ要素が続く答え。`chunkChars` 字ずつ1行にして流す（流す途中で繰り返しに気づく） */
function repeatingReply(count: number, chunkChars: number, doneReason: "stop" | "length"): FakeReply {
  const items = [JSON.stringify(FIRST)];
  for (let i = 0; i < count; i++) items.push(JSON.stringify(REPEATED));
  const text = `{"issues":[${items.join(",")},{"li`;
  const lines: unknown[] = [];
  for (let i = 0; i < text.length; i += chunkChars) {
    lines.push({ message: { content: text.slice(i, i + chunkChars) }, done: false });
  }
  lines.push({ done: true, done_reason: doneReason });
  return { lines };
}

function toolOnlyReply(): FakeReply {
  return {
    lines: [
      {
        message: {
          content: "",
          tool_calls: [{ function: { name: "joint_attention", arguments: { focus: "主人公" } } }],
        },
        done: true,
        done_reason: "stop",
      },
    ],
  };
}

export const MCP_OLLAMA_SCENARIOS: readonly McpOllamaScenario[] = [
  { name: "素の答え（スキーマなし）", input: {}, replies: [contentReply('{"issues":[]}')] },
  { name: "素の答え（スキーマあり）", input: { schema: SCHEMA }, replies: [contentReply('{"issues":[]}')] },
  { name: "スキーマが null", input: { schema: null }, replies: [contentReply("{}")] },
  { name: "スキーマが false", input: { schema: false }, replies: [contentReply("{}")] },
  {
    name: "出力の上限と道具の定義つき（受けなし）",
    input: { schema: SCHEMA, numPredict: 2048, tools: TOOLS, temperature: 0.3 },
    replies: [contentReply('{"issues":[]}')],
  },
  { name: "道具の定義が空の配列", input: { tools: [] }, replies: [contentReply("{}")] },
  {
    name: "上限で切れた（繰り返しなし）",
    input: { schema: SCHEMA },
    replies: [contentReply('{"issues":[{"line":1},{"li', "length")],
  },
  {
    name: "上限で切れた（同じ要素が続いていた。まとめて届く）",
    input: { schema: SCHEMA },
    replies: [repeatingReply(8, 100_000, "length")],
  },
  {
    name: "流す途中で同じ要素の繰り返しに気づいて止める",
    input: { schema: SCHEMA, numPredict: 11264 },
    replies: [repeatingReply(150, 1, "length")],
  },
  {
    name: "要素の途中で上限に切れた繰り返しを閉じる",
    input: {},
    replies: [contentReply('{"issues":[' + Array(8).fill('{"a":1}').join(",") + ',{"a', "length")],
  },
  {
    name: "バイト表記を戻す",
    input: {},
    replies: [contentReply('{"t":"<0xE3><0x80><0x80><0xE5><0x9B><0xAE>"}')],
  },
  {
    name: "思考の欄が流れてくる（本文に混ぜない）",
    input: {},
    replies: [
      {
        lines: [
          { message: { content: "", thinking: "考え中" }, done: false },
          { message: { content: '{"ok":true}' }, done: false },
          { done: true, done_reason: "stop" },
        ],
      },
    ],
  },
  {
    name: "末尾が空白で埋まる（MCP は切れたとしない）",
    input: {},
    replies: [contentReply('{"a":1}' + "\n".repeat(300), "stop")],
  },
  { name: "空白だけの本文（空とみなさない）", input: {}, replies: [contentReply("   ")] },
  { name: "本文が空", input: {}, replies: [contentReply("")] },
  {
    name: "流れの中のエラー文",
    input: {},
    replies: [{ lines: [{ error: "model 'x' not found" }] }],
  },
  { name: "HTTP 500", input: {}, replies: [{ status: 500, raw: "boom" }] },
  {
    name: "道具の往復（2回目に本文）",
    input: { tools: TOOLS, schema: SCHEMA },
    withToolReply: true,
    replies: [toolOnlyReply(), contentReply('{"issues":[]}')],
  },
  {
    name: "道具の往復（2回目も本文なし）",
    input: { tools: TOOLS },
    withToolReply: true,
    replies: [toolOnlyReply(), contentReply("")],
  },
  {
    name: "道具だけが返ったが受けが無い",
    input: { tools: TOOLS },
    replies: [toolOnlyReply()],
  },
  {
    name: "改行の無い JSON 1つ（流さない形の答え）",
    input: {},
    replies: [{ raw: JSON.stringify({ message: { content: "{}" }, done: true, done_reason: "stop" }) }],
  },
  {
    name: "多バイト文字の途中で切れて届く",
    input: {},
    replies: [{ ...contentReply('{"t":"日本語の本文です"}'), chunkBytes: 3 }],
  },
  {
    name: "読めない行が混ざる（捨てて続ける）",
    input: {},
    replies: [{ raw: 'garbage\n{"message":{"content":"{}"},"done":true}\n' }],
  },
];

/* ── 作り物の localFetch ─────────────────────────── */

let current: { replies: readonly FakeReply[]; bodies: unknown[] } = {
  replies: [],
  bodies: [],
};

function replyText(reply: FakeReply): string {
  if (reply.raw !== undefined) return reply.raw;
  return (reply.lines ?? []).map((line) => `${JSON.stringify(line)}\n`).join("");
}

/**
 * テストの `vi.mock` から `localFetch` の代わりに渡す。送った体を集め、
 * 場面の答えを順に返す。
 */
export async function fakeLocalFetch(
  _url: string,
  init?: RequestInit
): Promise<Response> {
  current.bodies.push(JSON.parse(String(init?.body)) as unknown);
  const index = Math.min(current.bodies.length - 1, current.replies.length - 1);
  const reply = current.replies[index];
  const text = replyText(reply);
  const status = reply.status ?? 200;
  if (status !== 200 || reply.chunkBytes === undefined) {
    // 行ごとに分けて流す（1行＝1断片。流す道の普段の届き方）
    if (status === 200 && reply.lines) {
      const encoder = new TextEncoder();
      const lines = reply.lines.map((line) => `${JSON.stringify(line)}\n`);
      let i = 0;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (i >= lines.length) {
              controller.close();
              return;
            }
            controller.enqueue(encoder.encode(lines[i]));
            i += 1;
          },
        }),
        { status }
      );
    }
    return new Response(text, { status });
  }
  // バイト列を決まった長さで切る（多バイト文字の途中でも切る）
  const bytes = new TextEncoder().encode(text);
  const size = reply.chunkBytes;
  let offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(offset, offset + size));
        offset += size;
      },
    }),
    { status }
  );
}

/** 場面を1つ回す。`generate` は比べたい `ollamaGenerate` */
export async function runScenario(
  generate: (input: OllamaGenerateInput) => Promise<OllamaGenerateResult>,
  scenario: McpOllamaScenario
): Promise<ScenarioOutcome> {
  current = { replies: scenario.replies, bodies: [] };
  const input: OllamaGenerateInput = {
    ...BASE,
    ...scenario.input,
    ...(scenario.withToolReply ? { toolReply: () => "主人公を見ています" } : {}),
  };
  try {
    const { elapsedMs: _elapsed, ...result } = await generate(input);
    return { bodies: current.bodies, result };
  } catch (error) {
    return {
      bodies: current.bodies,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
