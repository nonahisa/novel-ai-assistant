import { describe, expect, test, vi } from "vitest";
import { HELP_FAQ_HEADING } from "../../../src/core/helpMaterials";

/**
 * 相談パネルの送る道に、よくある質問・新しくできることが届くか（P-21 v3.41。設計書6.27.9）。
 *
 * 選び方は core と MCP の試験で見ている。ここで見るのは**パネルの配線**——写しを動的 import で
 * 読み（`loadHelpData`）、本文の末尾・システムの使い方の節・送った量の内訳まで届くこと。
 * 読み込みに失敗するとパネルは黙って今までの材料に落ちるので、試験が無いと MCP だけに材料が入り、
 * 外からの測りが製品に無い答えを見ることになる（CLAUDE.md の失敗5）。
 */

vi.mock("../../../src/core/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/core/logger")>()),
  logFailure: () => undefined,
  logStep: () => undefined,
  logLine: () => undefined,
  useLogFile: () => undefined,
}));

// 接続の確かめと料金の確認の窓は、ここでは通すだけ（窓を出さない）
vi.mock("../../../src/features/aiConnectivity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/aiConnectivity")>()),
  confirmProviderReachable: async () => true,
  confirmPaidUsage: async () => true,
}));

const { WorkChatPanel } = await import("../../../src/features/workChatPanel");

interface Sent {
  userPrompt: string;
  systemPrompt: string;
  meta?: { parts?: Record<string, number> };
}

function harness() {
  const sent: Sent[] = [];
  const ai = {
    onDidChangeSelection: () => ({ dispose: () => undefined }),
    resolve: () => ({
      provider: {
        id: "ollama",
        displayName: "Ollama",
        isPaid: false,
        generate: async (params: Sent) => {
          sent.push(params);
          return { text: JSON.stringify({ reply: "答えです", options: [], needFiles: [] }) };
        },
      },
      model: "gemma4:e4b",
    }),
  };
  const panel = new WorkChatPanel(
    { list: () => [] } as never,
    ai as never,
    { run: async () => undefined } as never
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const inner = panel as any;
  panel.resolveWebviewView({
    visible: true,
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: () => Promise.resolve(true),
    },
    onDidDispose: () => ({ dispose: () => undefined }),
  } as never);
  return { sent, ask: (text: string): Promise<void> => inner.ask(text) };
}

describe("相談パネルの送る道", () => {
  test("使い方の問いには、よくある質問を本文の末尾へ置き、内訳に字数を載せる", async () => {
    const { sent, ask } = harness();
    await ask("VS Code を開いた直後、下の帯に同期がどうこうという字がしばらく出ています。放っておいて大丈夫ですか");
    expect(sent.length).toBeGreaterThan(0);
    const first = sent[0];
    expect(first.userPrompt).toContain(HELP_FAQ_HEADING);
    expect(first.userPrompt).toContain("同期を確かめています");
    expect(first.systemPrompt).toContain("目次に名前が無いことだけを理由に");
    expect(first.meta?.parts?.["よくある質問"]).toBeGreaterThan(0);
  });

  test("創作の相談には足さない", async () => {
    const { sent, ask } = harness();
    await ask("主人公と親友がどちらも「僕」なので、読者が地の文の語り手を見失わないか心配です。書き方の工夫はありますか");
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0].userPrompt).not.toContain(HELP_FAQ_HEADING);
    expect(sent[0].systemPrompt).not.toContain("目次に名前が無いことだけを理由に");
    expect(sent[0].meta?.parts?.["よくある質問"] ?? 0).toBe(0);
  });
});
