import { describe, expect, test, vi } from "vitest";
import { SettingsPanel } from "../../../src/features/settingsPanel";
import { emptyCharacter, type Character } from "../../../src/models/character";

/**
 * AI に頼んで待つ間に、番号の持ち主が別の資料へ替わったとき（同期・番号の重なりの直し）。
 * 番号だけを添えて返すと、前の持ち主への答えが、いまの持ち主の欄に出る（設計書5.5.5.1）。
 * 相談の続きも番号で覚えているので、前の資料との会話が、次の資料の相談で AI に渡っていた。
 */
vi.mock("../../../src/ai/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/ai/registry")>();
  return { ...actual, ensureConfigured: async () => ({ model: "m", provider: { displayName: "代役", isPaid: false } }) };
});
vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/core/logger")>();
  return { ...actual, useLogFile: () => undefined, logFailure: () => undefined };
});
vi.mock("../../../src/core/chatLog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/core/chatLog")>();
  return { ...actual, appendChatLog: () => undefined };
});

const person = (name: string, exportNote: string, id = "char_013"): Character => ({ ...emptyCharacter(id, name), exportNote });
const OTSU = person("乙", "港町で育った長い背景の文章がここにある");
const KOU = person("甲", "山の砦を守る兵士。無口で酒に弱い");

interface Innards {
  characters: Character[];
  generate(purpose: string, prompt: unknown): Promise<string | undefined>;
  handleChat(kind: string, id: string, question: string): Promise<void>;
  handleEnrich(kind: string, id: string): Promise<void>;
}

function open(answer: string) {
  const posted: Array<{ type: string; id?: string; name?: string }> = [];
  const prompts: string[] = [];
  const panel = Object.create(SettingsPanel.prototype) as unknown as Innards;
  /** AI を待つ間に起こすこと */
  const waiting: { run?: () => void } = {};
  Object.assign(panel, {
    work: { id: "w-1", title: "試し", folderPath: "C:" },
    characters: [OTSU],
    customFields: [],
    chatHistory: new Map(),
    excerptsFor: async () => [{ label: "第1話", text: "乙は港にいた。" }],
    describe: () => "",
    knownChapters: async () => new Set([1]),
    sourcesForCheck: async () => undefined,
    narrationOf: async () => null,
    generate: async (_purpose: string, prompt: unknown) => {
      prompts.push(JSON.stringify(prompt));
      waiting.run?.();
      return answer;
    },
    post: (message: { type: string }) => posted.push(message),
  });
  return { panel, posted, prompts, waiting };
}

describe.each<[string, string, (panel: Innards) => Promise<void>, string]>([
  ["相談", "chatAnswer", (panel) => panel.handleChat("character", "char_013", "どんな人？"), "港の人です"],
  ["AIで再読込", "proposal", (panel) => panel.handleEnrich("character", "char_013"), JSON.stringify({ role: "船乗り", misattributed: [] })],
])("%s", (_, type, ask, answer) => {
  test("待つ間に番号の持ち主が替わったら、どの資料の物か決めずに渡す（いまの持ち主の番号を付けない）", async () => {
    const { panel, posted, waiting } = open(answer);
    waiting.run = () => (panel.characters = [KOU]);
    await ask(panel);
    expect(posted.at(-1)).toMatchObject({ type, id: "", name: "乙" });
  });

  test.each([
    ["何も変わらない", OTSU],
    ["ほかのパソコンで名前だけ変わった", { ...OTSU, name: "丁" }],
  ])("%sなら、今までどおり番号を付けて渡す", async (_case, now) => {
    const { panel, posted, waiting } = open(answer);
    waiting.run = () => (panel.characters = [now]);
    await ask(panel);
    expect(posted.at(-1)).toMatchObject({ type, id: "char_013", name: "乙" });
  });
});

describe("相談の続き", () => {
  test("同じ資料なら、前のやり取りを渡す", async () => {
    const { panel, prompts } = open("港の人です");
    await panel.handleChat("character", "char_013", "どんな人？");
    await panel.handleChat("character", "char_013", "年は？");
    expect(prompts[1]).toContain("港の人です");
  });

  test("名前が変わっただけなら、前のやり取りを渡す", async () => {
    const { panel, prompts } = open("港の人です");
    await panel.handleChat("character", "char_013", "どんな人？");
    panel.characters = [{ ...OTSU, name: "丁" }];
    await panel.handleChat("character", "char_013", "年は？");
    expect(prompts[1]).toContain("港の人です");
  });

  test.each([
    ["答えのあと", false],
    ["答えを待つ間", true],
  ])("%sに番号の持ち主が替わったら、前の資料とのやり取りを渡さない", async (_, during) => {
    const { panel, prompts, waiting } = open("港の人です");
    if (during) waiting.run = () => (panel.characters = [KOU]);
    await panel.handleChat("character", "char_013", "どんな人？");
    panel.characters = [KOU];
    await panel.handleChat("character", "char_013", "年は？");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).not.toContain("港の人です");
  });
});
