import { beforeEach, describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import type { Character } from "../../../src/models/character";
import { emptyCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 相関図の並びは、画面が知らせた欄の大きさに合わせて決まる。狭い欄の一覧は、中心を選ぶ前でも
 * 誰かの関係を出す（作者の答え 2026-12-29、D0171・D0174。設計書6.38.2〜6.38.4）。
 */
const state = vi.hoisted(() => ({ characters: [] as Character[] }));
vi.mock("../../../src/core/characterStore", () => ({
  CharacterStore: class {
    async loadAll() {
      return { characters: state.characters, errors: [] };
    }
  },
}));

import { openRelationGraph } from "../../../src/features/relationGraphPanel";

let sent = 0;
async function open() {
  const posted: any[] = [];
  const handlers: Array<(message: unknown) => void> = [];
  Object.assign(vscode.window, {
    createWebviewPanel: () => ({
      webview: {
        html: "",
        cspSource: "x:",
        onDidReceiveMessage: (handler: (message: unknown) => void) => {
          handlers.push(handler);
          return { dispose: () => undefined };
        },
        postMessage: (message: any) => {
          if (message.type === "graph") posted.push(message.data);
          return Promise.resolve(true);
        },
      },
      reveal: () => undefined,
      onDidDispose: () => ({ dispose: () => undefined }),
      dispose: () => undefined,
    }),
  });
  const work = { id: `work_scene_${++sent}`, title: "作品", folderPath: "C:/作品", registeredAt: "" } as unknown as WorkEntry;
  await openRelationGraph({ subscriptions: [] } as any, work, { openSettingsRecord: async () => undefined, print: async () => undefined });
  const send = async (message: unknown) => {
    for (const handler of handlers) handler(message);
    await Promise.resolve();
  };
  return { posted, send, last: () => posted[posted.length - 1] };
}

function person(id: string, name: string, extra: Partial<Character> = {}): Character {
  return { ...emptyCharacter(id, name), ...extra };
}

beforeEach(() => {
  state.characters = [
    person("char_001", "甲", { relations: [{ name: "乙", relation: "師匠" }] }),
    person("char_002", "乙", { relations: [{ name: "丙", relation: "父" }] }),
    person("char_003", "丙"),
    person("char_004", "丁", { relations: [{ name: "丙", relation: "友人" }], isProtagonist: true }),
  ];
});

describe("相関図の並び", () => {
  test("欄の大きさが届くと、その幅で並べ直す。同じ大きさ・背面のタブの0・壊れた値では並べ直さない", async () => {
    const panel = await open();
    await panel.send({ type: "size", width: 1202, height: 700 });
    expect(panel.last().scene.width).toBe(1200);
    const count = panel.posted.length;
    await panel.send({ type: "size", width: 1201, height: 701 });
    await panel.send({ type: "size", width: 0, height: 0 });
    await panel.send({ type: "size", width: Number.NaN, height: 700 });
    expect(panel.posted).toHaveLength(count);
  });

  test("人を押すと中心の図になり、つながりの無い人も退いた列に残る", async () => {
    const panel = await open();
    expect(panel.last().scene.mode).toBe("all");
    await panel.send({ type: "center", id: "char_001" });
    const roles = Object.fromEntries(panel.last().scene.cards.map((card: any) => [card.id, card.role]));
    expect(roles).toEqual({ char_001: "center", char_002: "near", char_003: "far", char_004: "far" });
  });

  test("中心の人が絞り込みで消えたら、図も一覧も出さずに案内を出す", async () => {
    state.characters[0].appearedChapters = [5];
    state.characters[1].appearedChapters = [1];
    const panel = await open();
    await panel.send({ type: "center", id: "char_001" });
    await panel.send({ type: "filter", filter: { ...panel.last().filter, upToChapter: 2 } });
    expect(panel.last().graph.nodes).toEqual([]);
    expect(panel.last().wheel).toBeNull();
    expect(panel.last().emptyMessage).toContain("いまの絞り込みでは図に居ません");
  });
});

describe("狭い欄の一覧", () => {
  test("中心を選ぶ前は、主人公の印のある人が中心", async () => {
    const { wheel } = (await open()).last();
    expect(wheel.centerId).toBe("char_004");
    expect(wheel.items).toEqual([{ id: "char_003", word: "友人", kind: "fellow" }]);
  });

  test("印が無ければ、つながりのいちばん多い人が中心。前後の人もその順", async () => {
    delete state.characters[3].isProtagonist;
    const { wheel } = (await open()).last();
    expect(wheel.centerId).toBe("char_002");
    expect(wheel.order).toEqual(["char_002", "char_003", "char_001", "char_004"]);
  });

  test("相手から見た関係しか無ければ「←」を付ける", async () => {
    const panel = await open();
    await panel.send({ type: "center", id: "char_003" });
    expect(panel.last().wheel.items.map((item: any) => item.word)).toEqual(["←父", "←友人"]);
  });
});
