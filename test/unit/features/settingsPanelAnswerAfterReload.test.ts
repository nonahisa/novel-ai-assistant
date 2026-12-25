import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SettingsPanel } from "../../../src/features/settingsPanel";
import { emptyCharacter, type Character } from "../../../src/models/character";
import { window } from "../support/vscodeStub";

/**
 * 設定資料パネルで窓（確かめ・選ぶ・打つ）を出している間に、同期などで資料が読み直されたとき。
 * 窓を出す前に読んだ記録を丸ごと書くと、**その間に届いた直しが古い内容に戻る**。番号の持ち主が
 * 替わっていれば、別の人物を取り下げたり書き換えたりする。答えのあとに、いまの記録をもう一度見る。
 */
vi.mock("../../../src/features/generateSettingsDocs", () => ({
  generateSettingsDocs: () => Promise.resolve(),
}));

interface Innards {
  characters: Character[];
  handleMarkSpeechStyleChange(id: string): Promise<void>;
  handleMarkPersonalityChange(id: string): Promise<void>;
  handleRestorePersonalityFacet(id: string): Promise<void>;
  handleDropChanges(id: string, field: string): Promise<void>;
  handleRetire(kind: string, id: string): Promise<void>;
  handleSeparate(kind: string, id: string, alias: string): Promise<void>;
}

const change = (value: string, chapters: number[]) => ({ field: "gender", value, chapters, evidence: null });
function person(name: string, extra: object = {}): Character {
  return {
    ...emptyCharacter("char_013", name),
    aliases: ["きの"],
    speechStyle: "敬語",
    personality: "臆病／陽気",
    personalityFacets: [
      { value: "臆病", chapters: [1], evidence: null },
      { value: "陽気", chapters: [2], evidence: null },
      { value: "短気", chapters: [1], evidence: null, supersededBy: "陽気" },
    ],
    changes: [change("男性", [1]), change("女性", [3])],
    appearedChapters: [1, 8],
    ...extra,
  } as unknown as Character;
}

function open() {
  const written: Character[] = [];
  const created: Character[] = [];
  const retired: string[] = [];
  const posted: Array<{ type: string; message?: string }> = [];
  const panel = Object.create(SettingsPanel.prototype) as unknown as Innards;
  Object.assign(panel, {
    work: { id: "w-1", title: "試し", folderPath: "C:" },
    characters: [person("乙")],
    abilities: [],
    organizations: [],
    locations: [],
    worldItems: [],
    characterStore: {
      saveOrUpdate: async (record: Character) => void written.push(record),
      save: async (record: Character) => void created.push(record),
      retire: async (id: string) => {
        retired.push(id);
        return `${id}.json.bak`;
      },
    },
    reloadAfterSave: async () => undefined,
    loadAll: async () => undefined,
    groups: () => ({}),
    workInfoView: () => ({}),
    separateAddressNotice: async () => "",
    discardPendingFor: async () => [],
    post: (message: { type: string }) => posted.push(message),
  });
  return { panel, written, created, retired, posted };
}

const saved = { input: window.showInputBox, pick: window.showQuickPick, warn: window.showWarningMessage };
/** 窓が出るたびに `during` を1度だけ起こす。選ぶ窓は1つ目（複数選べる窓は1つ目だけ）を選ぶ */
function whileAsking(during: () => void): void {
  let left: (() => void) | undefined = during;
  const run = () => {
    left?.();
    left = undefined;
  };
  window.showInputBox = (async (options: { title?: string }) => {
    run();
    return options.title?.includes("1/2") ? "8" : "くだけた口調";
  }) as typeof window.showInputBox;
  window.showQuickPick = (async (items: unknown[], options?: { canPickMany?: boolean }) => {
    run();
    return options?.canPickMany ? [items[0]] : items[0];
  }) as unknown as typeof window.showQuickPick;
  window.showWarningMessage = (async (_message: string, _options: unknown, ...buttons: string[]) => {
    run();
    return buttons.at(-1);
  }) as unknown as typeof window.showWarningMessage;
}
beforeEach(() => whileAsking(() => undefined));
afterEach(() => {
  window.showInputBox = saved.input;
  window.showQuickPick = saved.pick;
  window.showWarningMessage = saved.warn;
});

const WRITES: Array<[string, (panel: Innards) => Promise<void>]> = [
  ["口調の変化の記録", (panel) => panel.handleMarkSpeechStyleChange("char_013")],
  ["性格の面の変化", (panel) => panel.handleMarkPersonalityChange("char_013")],
  ["過去の性格の面を戻す", (panel) => panel.handleRestorePersonalityFacet("char_013")],
  ["変化の誤りを落とす", (panel) => panel.handleDropChanges("char_013", "gender")],
];

describe.each(WRITES)("%s", (_, act) => {
  test("窓の間に届いた直しを残す", async () => {
    const { panel, written } = open();
    whileAsking(() => (panel.characters = [person("乙", { authorNotes: "届いたメモ" })]));
    await act(panel);
    expect(written).toMatchObject([{ id: "char_013", name: "乙", authorNotes: "届いたメモ" }]);
    // 押した操作も効いている
    expect(written[0]).not.toEqual(person("乙", { authorNotes: "届いたメモ" }));
  });

  test("窓の間に番号が別の人物のものになったら、書かずに知らせる", async () => {
    const { panel, written, posted } = open();
    whileAsking(() => (panel.characters = [person("甲")]));
    await act(panel);
    expect(written).toEqual([]);
    expect(posted.map((message) => message.type)).toEqual(["refused"]);
  });
});

describe.each<[string, (panel: Innards) => Promise<void>]>([
  ["取り下げ", (panel) => panel.handleRetire("character", "char_013")],
  ["別人に分ける", (panel) => panel.handleSeparate("character", "char_013", "きの")],
])("%s", (_, act) => {
  test("何も変わっていなければ、今までどおり進む", async () => {
    const { panel, written, retired } = open();
    // 読み直しで物が作り直されても、中身が同じなら止めない
    whileAsking(() => (panel.characters = [person("乙")]));
    await act(panel);
    expect(written.length + retired.length).toBeGreaterThan(0);
  });

  test.each([
    ["番号が別の人物のものになったら", () => [person("甲")]],
    ["見せた内容が変わったら", () => [person("乙", { authorNotes: "届いたメモ" })]],
    ["資料が無くなったら", () => []],
  ])("窓の間に%s、何もせずに知らせる", async (_case, next) => {
    const { panel, written, retired, posted } = open();
    whileAsking(() => (panel.characters = next()));
    await act(panel);
    expect(written).toEqual([]);
    expect(retired).toEqual([]);
    expect(posted.map((message) => message.type)).toEqual(["refused"]);
  });
});

test("別人に分ける：窓の間に届いた新しい人物の番号を使わない", async () => {
  const { panel, written, created } = open();
  const arrived = { ...emptyCharacter("char_014", "丙") };
  whileAsking(() => (panel.characters = [person("乙"), arrived]));
  await panel.handleSeparate("character", "char_013", "きの");
  expect(created.map((record) => [record.id, record.name])).toEqual([["char_015", "きの"]]);
  // 新しい人物は「新しく作る」口で書く（既存と取り違えて上書きしない）
  expect(written.map((record) => record.id)).toEqual(["char_013"]);
});
