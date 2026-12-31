import * as nodePath from "node:path";
import { beforeEach, expect, test } from "vitest";
import { CharacterStore } from "../../../src/core/characterStore";
import { SettingsPanel } from "../../../src/features/settingsPanel";
import { emptyCharacter, type Character } from "../../../src/models/character";
import { emptyCustomFieldSet } from "../../../src/models/customField";
import type { WorkEntry } from "../../../src/models/types";
import { buildSettingsPanelHtml } from "../../../src/views/settingsPanelHtml";
import { memoryPendingStore } from "../support/memoryCharacterStore";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { runScriptOnPage, type TypingElement } from "../support/typingDom";
import { Uri, workspace } from "../support/vscodeStub";

/** 「この4人は同じ人ですか」を、画面と書く側をつないで押す（D0166。設計書6.5.4） */

const work: WorkEntry = {
  id: "work_group",
  title: "作品",
  folderPath: absPath("novels", "group"),
  registeredAt: "2026-12-29T00:00:00.000Z",
};
const folder = Uri.file(nodePath.join(work.folderPath, "設定", "characters")).fsPath;
const disk = new Map<string, Uint8Array>();

beforeEach(() => {
  disk.clear();
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { readDirectory: "nested" });
});

const father = (name: string) => ({ name, relation: "父" });
const cast = (): Character[] => [
  {
    ...emptyCharacter("char_001", "イント"),
    appearedChapters: [1],
    relations: ["ヴォイド・コンストラクタ", "父上", "ヴォイド", "館の主"].map(father),
  },
  { ...emptyCharacter("char_002", "ヴォイド・コンストラクタ"), appearedChapters: [2] },
  { ...emptyCharacter("char_003", "父上"), appearedChapters: [1, 2, 3] },
  { ...emptyCharacter("char_004", "ヴォイド"), appearedChapters: [4] },
  { ...emptyCharacter("char_005", "館の主"), appearedChapters: [5] },
];

async function open() {
  for (const one of cast()) {
    disk.set(
      nodePath.join(folder, `${one.id}_${one.name}.json`),
      new TextEncoder().encode(`${JSON.stringify(one, null, 2)}\n`)
    );
  }
  const running: Array<Promise<unknown>> = [];
  const panel = Object.create(SettingsPanel.prototype) as SettingsPanel;
  const inner = panel as unknown as Record<string, unknown> & { handleMessage(message: unknown): Promise<void> };
  const view = runScriptOnPage(buildSettingsPanelHtml("test-nonce", "vscode-resource:"), "test-nonce", (message) => {
    if (message.type !== "ready") running.push(inner.handleMessage(message));
  });
  const empty = { loadAll: async () => ({ records: [], items: [], errors: [] }) };
  Object.assign(inner, {
    work,
    characterStore: new CharacterStore(work),
    abilityStore: empty,
    locationStore: empty,
    organizationStore: empty,
    worldStore: empty,
    systemStore: { load: async () => undefined },
    customFieldStore: { loadOrEmpty: async () => emptyCustomFieldSet() },
    loadWorkInfo: async () => ({ blurb: "", catchphrase: "", episodes: [] }),
    countPendingUpdates: async () => "",
    pendingCharacterStore: () => memoryPendingStore(),
    decideFirstPersonWork: async () => undefined,
    workInfoView: () => ({}),
    ready: true,
    readyWaiters: [],
    showAllAddresses: true,
    manuscriptChapter: null,
    customFields: [],
    customFieldSet: emptyCustomFieldSet(),
    registry: { resolve: () => undefined },
    panel: { webview: { postMessage: async (message: { type: string }) => view.deliver(message) } },
  });
  await panel.refreshFromDisk();
  view.page.getElementById("tidy-open").fire("click");
  const list = () => view.page.getElementById("list").all();
  const button = (label: string): TypingElement => {
    const found = list().find((one) => one.tag === "button" && one.textContent === label);
    if (!found) throw new Error(`ボタンがありません：${label}（${list().filter((one) => one.tag === "button").map((one) => one.textContent).join("／")}）`);
    return found;
  };
  return {
    button,
    text: (className: string) => list().filter((one) => one.className === className).map((one) => one.textContent),
    boxes: () => list().filter((one) => one.tag === "input"),
    press: async (label: string) => {
      button(label).fire("click");
      while (running.length > 0) await Promise.all(running.splice(0));
    },
    /** 回復用の場所を除いた、いまのファイル。書いた時刻は比べない（別人の取り消しは書き直すので進む） */
    files: () =>
      Object.fromEntries(
        [...disk]
          .filter(([path]) => !path.includes(".novelai-recovery"))
          .map(([path, body]) => [nodePath.basename(path), { ...(JSON.parse(new TextDecoder().decode(body)) as Character), updatedAt: "" }])
      ),
  };
}

test("違う人の印を外して1回押すと、残りが1人にまとまる。［戻す］の1回で元の5人に戻る", async () => {
  const panel = await open();
  const before = panel.files();
  expect(panel.text("merge-ask")).toEqual(["この4人は同じ人ですか。違う人は印を外してください。"]);
  expect(panel.text("merge-reason").join("\n")).toContain("どれもイントの父");
  expect(panel.text("merge-chapters")).toEqual(["第2話", "第1話から 3話", "第4話", "第5話"]);

  const box = panel.boxes()[3];
  box.checked = false;
  box.fire("change");
  expect(panel.boxes().map((one) => one.checked)).toEqual([true, true, true, false]);
  await panel.press("3人をまとめる");

  const after = panel.files();
  expect(Object.keys(after).sort()).toEqual([
    "char_001_イント.json",
    "char_002_ヴォイド・コンストラクタ.json",
    "char_005_館の主.json",
  ]);
  const kept = after["char_002_ヴォイド・コンストラクタ.json"];
  expect(kept.aliases).toEqual(["父上", "ヴォイド"]);
  expect(kept.appearedChapters).toEqual([1, 2, 3, 4]);
  expect(kept.distinctFrom).toEqual([{ id: "char_005", name: "館の主" }]);
  // 別人と覚えたので、もう訊かない
  expect(panel.text("merge-ask")).toEqual([]);

  await panel.press("戻す");
  expect(panel.files()).toEqual(before);
  // 戻したあとは、印が全員に付いた初めの形で出る
  expect(panel.boxes().map((one) => one.checked)).toEqual([true, true, true, true]);
});

test("［全員別人］を押すと、どの2人も候補に出なくなる。［戻す］で元に戻る", async () => {
  const panel = await open();
  const before = panel.files();
  await panel.press("全員別人");
  expect(panel.text("merge-ask")).toEqual([]);
  expect(panel.text("merge-card")).toEqual([]);
  expect(panel.files()["char_003_父上.json"].distinctFrom.map((one) => one.id).sort()).toEqual([
    "char_002",
    "char_004",
    "char_005",
  ]);
  await panel.press("戻す");
  expect(panel.files()).toEqual(before);
});

test("1人しか残らなければ押せない。残す名前の人を外したら、残っている人から選び直す", async () => {
  const panel = await open();
  for (const index of [0, 1, 2]) {
    const box = panel.boxes()[index];
    box.checked = false;
    box.fire("change");
  }
  expect(panel.button("1人をまとめる").disabled).toBe(true);
  const back = panel.boxes()[1];
  back.checked = true;
  back.fire("change");
  expect(panel.button("2人をまとめる").disabled).toBe(false);
});
