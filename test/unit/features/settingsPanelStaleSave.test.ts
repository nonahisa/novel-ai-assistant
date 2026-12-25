import * as nodePath from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
  createWorldStore,
} from "../../../src/core/abilityStore";
import { CharacterStore } from "../../../src/core/characterStore";
import { SettingsPanel } from "../../../src/features/settingsPanel";
import { emptyAbility } from "../../../src/models/ability";
import { emptyCharacter } from "../../../src/models/character";
import { emptyCustomFieldSet } from "../../../src/models/customField";
import { emptyLocation } from "../../../src/models/location";
import { emptyOrganization } from "../../../src/models/organization";
import type { WorkEntry } from "../../../src/models/types";
import { emptyWorldItem } from "../../../src/models/world";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { Uri, window, workspace } from "../support/vscodeStub";

/**
 * 設定資料を開いたまま別のパソコンの直しを受け取り、そのあと［保存］したとき（設計書6.5）。
 * 画面には開いたときの値が残っているので、**作者が変えていない欄まで書くと、受け取った直しが
 * 古い内容に戻る**。変えた欄だけを書き、同じ欄が両方で変わっていたら作者に訊く。
 */

const work: WorkEntry = {
  id: "work_stale",
  title: "作品",
  folderPath: absPath("novels", "stale"),
  registeredAt: "2026-12-23T00:00:00.000Z",
};
const disk = new Map<string, Uint8Array>();

type Make = (id: string, name: string) => object;
const KINDS: Array<[kind: string, folder: string, prefix: string, make: Make]> = [
  ["character", "characters", "char", emptyCharacter],
  ["ability", "abilities", "abil", emptyAbility],
  ["organization", "organizations", "org", emptyOrganization],
  ["location", "locations", "loc", emptyLocation],
  ["world", "world", "world", emptyWorldItem],
];

interface Posted {
  type: string;
  message?: string;
  detail?: { id: string; name: string };
}

function openPanel() {
  const posted: Posted[] = [];
  const panel = Object.create(SettingsPanel.prototype) as SettingsPanel;
  Object.assign(panel as unknown as Record<string, unknown>, {
    work,
    characterStore: new CharacterStore(work),
    abilityStore: createAbilityStore(work),
    locationStore: createLocationStore(work),
    organizationStore: createOrganizationStore(work),
    worldStore: createWorldStore(work),
    systemStore: { load: async () => undefined },
    customFieldStore: { loadOrEmpty: async () => emptyCustomFieldSet() },
    loadWorkInfo: async () => ({ blurb: "", catchphrase: "", episodes: [] }),
    countPendingUpdates: async () => "",
    decideFirstPersonWork: async () => undefined,
    workInfoView: () => ({}),
    groups: () => ({}),
    mergeCandidateViews: () => [],
    mergeBlockedNotice: () => "",
    panel: { webview: { postMessage: async (message: Posted) => posted.push(message) } },
  });
  return {
    posted,
    stores: () => panel as unknown as Record<string, Record<string, () => Promise<unknown>>>,
    reload: () => panel.refreshFromDisk(),
    settled: (records: Parameters<SettingsPanel["followRenumbered"]>[0]) => panel.followRenumbered(records),
    send: (message: Record<string, unknown>) =>
      (panel as unknown as { handleMessage(message: unknown): Promise<void> }).handleMessage(message),
  };
}

/** 画面が［保存］で送る形。変えた欄だけに、開いたときの値を添える */
const changed = (base: string, value: string) => ({ base, value });

const asked: Array<{ message: string; detail: string }> = [];
/** 確かめの窓の答え。`during` は窓を出している間に起きること */
function answerWith(answer: string | undefined, during?: () => Promise<void>): void {
  window.showWarningMessage = (async (message: string, options?: { detail?: string }) => {
    asked.push({ message, detail: options?.detail ?? "" });
    const run = during;
    during = undefined;
    await run?.();
    return answer;
  }) as typeof window.showWarningMessage;
}
const OVERWRITE = "書いた内容で保存";

beforeEach(() => {
  disk.clear();
  asked.length = 0;
  answerWith(undefined);
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { readDirectory: "nested" });
});

describe.each(KINDS)("%s", (kind, folder, prefix, make) => {
  const id = `${prefix}_013`;
  const file = Uri.file(nodePath.join(work.folderPath, "設定", folder, `${id}_乙.json`)).fsPath;
  const put = (extra: object): void => {
    disk.set(file, new TextEncoder().encode(`${JSON.stringify({ ...make(id, "乙"), ...extra }, null, 2)}\n`));
  };
  const saved = () => JSON.parse(new TextDecoder().decode(disk.get(file)!)) as Record<string, unknown>;

  async function opened(extra: object) {
    put(extra);
    const panel = openPanel();
    await panel.reload();
    await panel.send({ type: "select", kind, id });
    return {
      ...panel,
      /** ほかのパソコンの直しが届く（画面の欄は描き直されない） */
      receive: async (next: object) => {
        put(next);
        await panel.reload();
        panel.posted.length = 0;
      },
      save: (edits: Record<string, { base: string; value: string }>) =>
        panel.send({
          type: "save",
          kind,
          id,
          openedName: "乙",
          edits: Object.fromEntries(Object.entries(edits).map(([key, entry]) => [key, entry.value])),
          bases: Object.fromEntries(Object.entries(edits).map(([key, entry]) => [key, entry.base])),
        }),
    };
  }

  test("開いたときの値を画面に渡し、変えた欄だけを書く。受け取った直しは残る", async () => {
    const panel = await opened({ authorNotes: "左利き", reading: "おつ" });
    await panel.receive({ authorNotes: "左利き", reading: "きのと" });
    await panel.save({ authorNotes: changed("左利き", "左利き。港育ち") });
    expect(panel.posted.at(-1)?.type).toBe("saved");
    expect(saved()).toMatchObject({ authorNotes: "左利き。港育ち", reading: "きのと", autoGenerated: false });
    expect(asked).toEqual([]);
  });

  test("同じ欄が両方で変わっていたら、両方の内容を見せて訊く。やめれば何も書かず、書きかけも消さない", async () => {
    const panel = await opened({ authorNotes: "左利き" });
    await panel.receive({ authorNotes: "右利き" });
    const before = new Map(disk);
    await panel.save({ authorNotes: changed("左利き", "左利き。港育ち") });
    expect(asked).toHaveLength(1);
    expect(asked[0].detail).toContain("右利き");
    expect(asked[0].detail).toContain("左利き。港育ち");
    expect(disk).toEqual(before);
    expect(panel.posted.map((message) => message.type)).toEqual(["refused"]);
  });

  test("書いた内容を選べば、その欄だけを書く", async () => {
    const panel = await opened({ authorNotes: "左利き", reading: "おつ" });
    await panel.receive({ authorNotes: "右利き", reading: "きのと" });
    answerWith(OVERWRITE);
    await panel.save({ authorNotes: changed("左利き", "左利き。港育ち") });
    expect(asked).toHaveLength(1);
    expect(saved()).toMatchObject({ authorNotes: "左利き。港育ち", reading: "きのと" });
  });

  test("両方で同じ内容に直していたら、訊かずに保存する", async () => {
    const panel = await opened({ authorNotes: "左利き" });
    await panel.receive({ authorNotes: "右利き" });
    await panel.save({ authorNotes: changed("左利き", "右利き") });
    expect(asked).toEqual([]);
    expect(panel.posted.at(-1)?.type).toBe("saved");
    expect(saved()).toMatchObject({ authorNotes: "右利き" });
  });

  test("訊いている間にさらに変わったら、見せていない内容を消さずにもう一度訊く", async () => {
    const panel = await opened({ authorNotes: "左利き" });
    await panel.receive({ authorNotes: "右利き" });
    answerWith(OVERWRITE, () => panel.receive({ authorNotes: "両利き" }));
    await panel.save({ authorNotes: changed("左利き", "左利き。港育ち") });
    expect(asked).toHaveLength(2);
    expect(asked[1].detail).toContain("両利き");
    expect(saved()).toMatchObject({ authorNotes: "左利き。港育ち" });
  });

  test("訊いている間に番号が別の資料のものになったら、保存しない", async () => {
    const panel = await opened({ authorNotes: "左利き" });
    await panel.receive({ authorNotes: "右利き" });
    answerWith(OVERWRITE, async () => {
      const bytes = disk.get(file)!;
      disk.delete(file);
      const at = (name: string) => file.replace(`${id}_乙`, name);
      const moved = new TextDecoder().decode(bytes).replace(id, `${prefix}_014`);
      disk.set(at(`${prefix}_014_乙`), new TextEncoder().encode(moved));
      disk.set(at(`${id}_甲`), new TextEncoder().encode(JSON.stringify({ ...make(id, "甲"), authorNotes: "北の出身" })));
      await panel.reload();
    });
    await panel.save({ authorNotes: changed("左利き", "左利き。港育ち") });
    expect(panel.posted.at(-1)?.type).toBe("refused");
    expect([...disk.values()].map((bytes) => new TextDecoder().decode(bytes)).join("")).not.toContain("港育ち");
  });

  test("何も変えずに保存しても、作者が確定した資料になる（値は変わらない）", async () => {
    const panel = await opened({ authorNotes: "左利き", autoGenerated: true });
    await panel.receive({ authorNotes: "右利き", autoGenerated: true });
    await panel.save({});
    expect(saved()).toMatchObject({ authorNotes: "右利き", autoGenerated: false });
  });

  test("読み直しの途中で保存しても、届いた直しを古い内容に戻さない", async () => {
    const panel = await opened({ authorNotes: "左利き", reading: "おつ" });
    put({ authorNotes: "左利き", reading: "きのと" });
    // その種類は読み終え、ほかの種類をまだ読んでいる所で［保存］が押される
    const stores = panel.stores();
    const last = kind === "world" ? "systemStore" : "worldStore";
    const method = last === "systemStore" ? "load" : "loadAll";
    const real = stores[last][method].bind(stores[last]);
    let pressed: Promise<void> | undefined;
    stores[last][method] = async () => {
      if (!pressed) {
        pressed = panel.save({ authorNotes: changed("左利き", "左利き。港育ち") });
        await pressed;
      }
      return real();
    };
    await panel.reload();
    expect(saved()).toMatchObject({ authorNotes: "左利き。港育ち", reading: "きのと" });
  });

  test("保存で形が整う欄を書いて2回押しても、外で変わったとは言わない", async () => {
    const panel = await opened({ aliases: ["甲"] });
    const edits = { aliases: changed("甲", "きの,おと") };
    await panel.save(edits);
    // 画面はまだ、開いたときの値を持ったまま
    await panel.save(edits);
    expect(asked).toEqual([]);
    expect(panel.posted.at(-1)?.type).toBe("saved");
    expect(saved()).toMatchObject({ aliases: ["きの", "おと"] });
  });

  test("改行の形だけが違うのは、外で変わったことに数えない", async () => {
    const panel = await opened({ authorNotes: "一行目\r\n二行目" });
    await panel.save({ authorNotes: changed("一行目\n二行目", "三行目") });
    expect(asked).toEqual([]);
    expect(saved()).toMatchObject({ authorNotes: "三行目" });
  });

  test("書けない形（空の名前）で止めるときも、欄を描き直さない知らせで返す", async () => {
    const panel = await opened({});
    panel.posted.length = 0;
    await panel.save({ name: changed("乙", " "), authorNotes: changed("", "書きかけ") });
    expect(panel.posted.map((message) => message.type)).toEqual(["refused"]);
    expect(panel.posted[0].message).toContain("名前は空にできません");
  });

  /** ［AIで再読込］の案を出している間に届いた直し。案は作ったときの値（`bases`）を持っている */
  const apply = (base: string, value: string) => ({
    type: "applyProposal", kind, id, openedName: "乙", values: { reading: value }, bases: { reading: base },
  });

  test("再読込の案：作ったあとに同じ項目が外で変わっていたら、両方を見せて訊く。やめれば何も書かない", async () => {
    const panel = await opened({ reading: "おつ" });
    await panel.receive({ reading: "きのと" });
    const before = new Map(disk);
    await panel.send(apply("おつ", "いつ"));
    expect(asked).toHaveLength(1);
    expect(asked[0].detail).toContain("きのと");
    expect(asked[0].detail).toContain("いつ");
    expect(disk).toEqual(before);
    expect(panel.posted.map((message) => message.type)).toEqual(["refused"]);
  });

  test("再読込の案：反映すると答えれば書く。ほかの項目に届いた直しは残し、作者が確定した資料にはしない", async () => {
    const panel = await opened({ reading: "おつ", authorNotes: "左利き", autoGenerated: true });
    await panel.receive({ reading: "きのと", authorNotes: "右利き", autoGenerated: true });
    answerWith("提案の内容を反映");
    await panel.send(apply("おつ", "いつ"));
    expect(saved()).toMatchObject({ reading: "いつ", authorNotes: "右利き", autoGenerated: true });
  });

  test("再読込の案：その項目が変わっていなければ、訊かずに反映する", async () => {
    const panel = await opened({ reading: "おつ", authorNotes: "左利き" });
    await panel.receive({ reading: "おつ", authorNotes: "右利き" });
    await panel.send(apply("おつ", "いつ"));
    expect(asked).toEqual([]);
    expect(saved()).toMatchObject({ reading: "いつ", authorNotes: "右利き" });
  });
});

describe("種類ごとの欄", () => {
  const start = async (folder: string, file: string, value: object) => {
    const at = Uri.file(nodePath.join(work.folderPath, "設定", folder, file)).fsPath;
    const put = (next: object) => disk.set(at, new TextEncoder().encode(JSON.stringify(next)));
    put(value);
    const panel = openPanel();
    await panel.reload();
    return { panel, put, read: () => JSON.parse(new TextDecoder().decode(disk.get(at)!)) as Record<string, unknown> };
  };

  test("世界観の分類が両方で変わっていたら、画面と同じ呼び名で見せる", async () => {
    const item = { ...emptyWorldItem("world_001", "暦"), category: "rule" };
    const { panel, put } = await start("world", "world_001_暦.json", item);
    put({ ...item, category: "era" });
    await panel.reload();
    await panel.send({ type: "save", kind: "world", id: "world_001", openedName: "暦", edits: { category: "genre" }, bases: { category: "rule" } });
    expect(asked[0].detail).not.toMatch(/[a-z]/);
  });

  test("名前を、宿りの相手の名前へ変えるのは止める（自分の体に宿る記録になる）", async () => {
    const person = { ...emptyCharacter("char_001", "心"), dwellings: [{ body: "太志", fromChapter: 4 }] };
    const { panel, read } = await start("characters", "char_001_心.json", person);
    await panel.send({ type: "save", kind: "character", id: "char_001", openedName: "心", edits: { name: "太志" }, bases: { name: "心" } });
    expect(panel.posted.at(-1)?.type).toBe("refused");
    expect(read().name).toBe("心");
  });
});
