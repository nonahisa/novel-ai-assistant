import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { workspace } from "vscode";
import type { WorkEntry } from "../../../src/models/types";
import type { ActionSpotlight, SpotlightResult } from "../../../src/features/actionSpotlight";
import { SelectedWork } from "../../../src/core/selectedWork";
import { useMemoryTuningStore } from "../support/tuningStore";

/**
 * 答えが光らせた項目は、いま選んでいる作品で動く（設計書6.104・6.124.5）。
 *
 * 作品Bで相談に問い、答えを待つ間にメニューで作品Aへ選び直すと、答えが項目を光らせた
 * とたんに、選んだ作品が作品Bへ勝手に戻っていた。詳細メニューの項目では逆に「作品Bで
 * 実行します」と言いながら作品Aで動いた。**あとから選んだほうが正しい**ので、選んだ
 * 作品には触らず、答えと違う作品で動くことだけを、答えのあとに1行で伝える。
 */

const response = vi.hoisted(() => ({
  text: "",
  /** 答えを待つ間に起きること */
  whileWaiting: undefined as (() => void) | undefined,
}));

vi.mock("../../../src/core/chatLog", () => ({
  appendChatLog: () => undefined,
  summarizeMaterials: () => [],
}));

vi.mock("../../../src/core/logger", () => ({
  logFailure: () => undefined,
  logStep: () => undefined,
  logLine: () => undefined,
  useLogFile: () => undefined,
  workLog: () => ({
    line: () => undefined,
    step: () => undefined,
    failure: () => undefined,
  }),
}));

vi.mock("../../../src/features/aiConnectivity", () => ({
  confirmProviderReachable: async () => true,
  confirmPaidUsage: async () => true,
}));

const { WorkChatPanel } = await import("../../../src/features/workChatPanel");

const WORK: WorkEntry = {
  id: "w_textbook",
  title: "教科書チート",
  folderPath: "C:\\novels\\w_textbook",
  registeredAt: "2026-10-31T00:00:00.000Z",
};

const OTHER: WorkEntry = {
  id: "w_tayutau",
  title: "たゆたう鉛実験用",
  folderPath: "C:\\novels\\w_tayutau",
  registeredAt: "2026-10-31T00:00:00.000Z",
};

interface Posted {
  type: string;
  message?: string;
}

/** 呼ばれ方を溜める光らせ役 */
function fakeSpotlight(): ActionSpotlight & { calls: unknown[][]; result: SpotlightResult } {
  const calls: unknown[][] = [];
  return {
    calls,
    result: { shown: true },
    async show(...args): Promise<SpotlightResult> {
      calls.push(args);
      return this.result;
    },
    clear: () => undefined,
  };
}

function harness(): {
  panel: InstanceType<typeof WorkChatPanel>;
  posted: Posted[];
  spotlight: ReturnType<typeof fakeSpotlight>;
  selected: SelectedWork<WorkEntry>;
} {
  const posted: Posted[] = [];
  const ai = {
    onDidChangeSelection: () => ({ dispose: () => undefined }),
    resolve: () => ({
      provider: {
        id: "ollama",
        displayName: "Ollama",
        isPaid: false,
        generate: async () => {
          response.whileWaiting?.();
          return { text: response.text };
        },
      },
      model: "gemma4:26b",
    }),
  };
  const selected = new SelectedWork<WorkEntry>({
    works: () => [WORK, OTHER],
    workIdOfFile: () => undefined,
  });
  selected.select(WORK.id);
  const panel = new WorkChatPanel(
    { list: () => [WORK, OTHER] } as never,
    ai as never,
    { run: async () => undefined } as never,
    undefined,
    undefined,
    undefined,
    selected
  );
  panel.resolveWebviewView({
    visible: true,
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: (message: Posted) => {
        posted.push(message);
        return Promise.resolve(true);
      },
    },
    onDidDispose: () => ({ dispose: () => undefined }),
  } as never);
  const spotlight = fakeSpotlight();
  panel.setTourSpotlight(spotlight);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const inner = panel as any;
  inner.findRelated = async () => ({ reference: [], searchTerms: [], materials: [] });
  inner.resolveContext = async () => ({
    work: WORK,
    kind: "workOnly",
    filePath: WORK.folderPath,
    label: WORK.title,
    excerpt: "",
    truncated: false,
    fromSelection: false,
    reference: [],
  });
  return { panel, posted, spotlight, selected };
}

const originalConfig = workspace.getConfiguration;
beforeEach(async () => {
  await useMemoryTuningStore({});
  workspace.getConfiguration = (() => ({
    get: <T>(_key: string, defaultValue: T): T => defaultValue,
    update: async () => undefined,
  })) as unknown as typeof workspace.getConfiguration;
});
afterEach(() => {
  workspace.getConfiguration = originalConfig;
  response.whileWaiting = undefined;
});

function answerNaming(label: string): string {
  return JSON.stringify({
    reply: `メニューの「${label}」を押してください。`,
    options: [],
    needFiles: [],
    run: null,
  });
}

async function ask(h: ReturnType<typeof harness>): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (h.panel as any).ask("どこから始めればいいですか？");
}

const notesOf = (h: ReturnType<typeof harness>): string[] =>
  h.posted.flatMap((m) => (m.type === "note" && m.message ? [m.message] : []));

const OTHER_WORK_NOTE =
  "この回答は「教科書チート」についてのものです。光らせた操作は、いま選んでいる「たゆたう鉛実験用」で動きます。";

/* 用意が間に合っていないだけなら、このあと光る。札を落とすと、光ったのに押し直す札が無い */
test("メニューの用意が間に合わなくても、札は残し、見当たらないとは言わない", async () => {
  const cardsWhen = async (result: SpotlightResult): Promise<string> => {
    const h = harness();
    h.spotlight.result = result;
    response.text = answerNaming("矛盾検知");
    await ask(h);
    expect(h.spotlight.calls.length).toBe(1);
    return JSON.stringify(h.posted.filter((m) => m.type !== "note").map((m) => (m as unknown as { spotlight?: unknown }).spotlight ?? null));
  };
  const shown = await cardsWhen({ shown: true });
  expect(await cardsWhen({ shown: false, preparing: true })).toBe(shown);
  expect(await cardsWhen({ shown: false })).not.toBe(shown);
});

describe("答えが光らせた項目は、いま選んでいる作品で動く", () => {
  test.each(["矛盾検知", "人物相関図"])(
    "待つ間に選び直した作品は、答えが「%s」を光らせても戻らない。答えと違う作品で動くと1行で伝える",
    async (label) => {
      const h = harness();
      response.text = answerNaming(label);
      response.whileWaiting = () => h.selected.select(OTHER.id);

      await ask(h);

      expect(h.spotlight.calls.length, "光らせていない").toBe(1);
      expect(h.selected.id(), "選び直した作品が戻された").toBe(OTHER.id);
      expect(notesOf(h)).toContain(OTHER_WORK_NOTE);
      const at = (type: string, message?: string): number =>
        h.posted.findIndex((m) => m.type === type && (!message || m.message === message));
      expect(at("note", OTHER_WORK_NOTE)).toBeGreaterThan(at("answer"));
    }
  );

  test("選び直していなければ、何も言わない", async () => {
    const h = harness();
    response.text = answerNaming("矛盾検知");
    await ask(h);
    expect(h.spotlight.calls.length).toBe(1);
    expect(notesOf(h)).not.toContain(OTHER_WORK_NOTE);
    expect(h.selected.id()).toBe(WORK.id);
  });

  test("作品を使わない操作では、選び直していても言わない", async () => {
    const h = harness();
    response.text = answerNaming("設定管理");
    response.whileWaiting = () => h.selected.select(OTHER.id);
    await ask(h);
    expect(h.spotlight.calls.length, "光らせていない").toBe(1);
    expect(notesOf(h)).not.toContain(OTHER_WORK_NOTE);
  });

  test("「▶ 光らせる」の札を押しても、選んだ作品は替わらない", async () => {
    const h = harness();
    h.selected.select(OTHER.id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (h.panel as any).spotlightCommand("novelai.checkContradictions");
    expect(h.spotlight.calls).toEqual([["novelai.checkContradictions"]]);
    expect(h.selected.id()).toBe(OTHER.id);
  });
});
