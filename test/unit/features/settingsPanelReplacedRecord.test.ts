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
import { Uri, workspace } from "../support/vscodeStub";

/**
 * 設定資料パネルで開いたままの1件の番号が、いつの間にか別の資料のものになっていたとき
 * （設計書5.5.5.1）。番号の重なりの直しが途中で止まるか、ほかのパソコンで直した結果が
 * 同期で届くと起きる。**乙の欄の字を甲へ書かない。** ふつうの保存・改名は今までどおり通す。
 */

const work: WorkEntry = {
  id: "work_dup",
  title: "作品",
  folderPath: absPath("novels", "dup"),
  registeredAt: "2026-12-23T00:00:00.000Z",
};
const disk = new Map<string, Uint8Array>();
const NOTES = "書きかけのメモ";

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
    reload: () => panel.refreshFromDisk(),
    settled: (records: Parameters<SettingsPanel["followRenumbered"]>[0]) => panel.followRenumbered(records),
    send: (message: Record<string, unknown>) =>
      (panel as unknown as { handleMessage(message: unknown): Promise<void> }).handleMessage(message),
  };
}

beforeEach(() => {
  disk.clear();
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { readDirectory: "nested" });
});

describe.each(KINDS)("%s", (kind, folder, prefix, make) => {
  const id = `${prefix}_013`;
  const at = (name: string): string =>
    Uri.file(nodePath.join(work.folderPath, "設定", folder, `${name}.json`)).fsPath;
  const put = (name: string, value: object): void => {
    disk.set(at(name), new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`));
  };
  const records = (): Array<{ id: string; name: string; authorNotes: string }> =>
    [...disk]
      .filter(([file]) => nodePath.dirname(file) === nodePath.dirname(at("x")) && file.endsWith(".json"))
      .map(([, bytes]) => JSON.parse(new TextDecoder().decode(bytes)));
  const save = (name: string, edits: Record<string, string> = {}) => ({
    type: "save",
    kind,
    id,
    openedName: name,
    edits: { name, authorNotes: NOTES, ...edits },
  });

  /** 乙（013）を開いたパネル */
  async function opened(extra: object = {}) {
    put(`${id}_乙`, { ...make(id, "乙"), ...extra });
    const panel = openPanel();
    await panel.reload();
    await panel.send({ type: "select", kind, id });
    expect(panel.posted.at(-1)?.detail).toMatchObject({ id, name: "乙" });
    panel.posted.length = 0;
    return panel;
  }

  test("番号が別の資料のものになっていたら、保存せずに知らせる。欄は描き直さない", async () => {
    const panel = await opened();
    disk.delete(at(`${id}_乙`));
    put(`${prefix}_014_乙`, make(`${prefix}_014`, "乙"));
    put(`${id}_甲`, make(id, "甲"));
    await panel.reload();
    panel.posted.length = 0;
    const before = new Map(disk);
    await panel.send(save("乙"));
    expect(disk).toEqual(before);
    // "error"・"saved"・"detail" は画面を描き直し、書きかけを消す
    expect(panel.posted.map((message) => message.type)).toEqual(["refused"]);
    expect(panel.posted[0].message).toContain("「甲」");
  });

  test("乙がほかの名前で残っていて手がかりが無くても、番号が重なっていたのを見ていれば止める", async () => {
    const panel = await opened();
    put(`${id}_甲`, make(id, "甲"));
    await panel.reload();
    disk.delete(at(`${id}_乙`));
    put(`${prefix}_014_丁`, make(`${prefix}_014`, "丁"));
    await panel.reload();
    const before = new Map(disk);
    await panel.send(save("乙"));
    expect(disk).toEqual(before);
    expect(panel.posted.at(-1)?.type).toBe("refused");
  });

  test("ふつうの保存と、画面で名前を変える保存は、今までどおり通る", async () => {
    const panel = await opened();
    await panel.send(save("乙"));
    expect(panel.posted.at(-1)?.type).toBe("saved");
    expect(records()).toMatchObject([{ id, name: "乙", authorNotes: NOTES }]);
    await panel.send(save("乙", { name: "丙" }));
    expect(panel.posted.at(-1)).toMatchObject({ type: "saved", detail: { id, name: "丙" } });
    expect(records()).toMatchObject([{ id, name: "丙", authorNotes: NOTES }]);
    // 改名のあと、そのまま続けて保存できる
    await panel.send(save("丙", { authorNotes: "二度目" }));
    expect(records()).toMatchObject([{ id, name: "丙", authorNotes: "二度目" }]);
  });

  test("ほかの機械で改名されただけなら、今までどおり通る", async () => {
    const panel = await opened();
    disk.delete(at(`${id}_乙`));
    put(`${id}_丙`, { ...make(id, "丙"), updatedAt: "2026-12-24T00:00:00.000Z" });
    await panel.reload();
    await panel.send(save("乙"));
    expect(panel.posted.at(-1)?.type).toBe("saved");
    expect(records()).toMatchObject([{ id, authorNotes: NOTES }]);
  });

  test("改名と一緒にメモが少し増えていても、同じ資料だと分かれば通る", async () => {
    const memo = "港町の灯台守の娘。幼いころに父を海で亡くし、それからは夜ごとに灯をともしている。";
    const panel = await opened({ authorNotes: memo });
    disk.delete(at(`${id}_乙`));
    put(`${id}_丙`, { ...make(id, "丙"), authorNotes: `${memo}左利き。` });
    await panel.reload();
    await panel.send(save("乙"));
    expect(panel.posted.at(-1)?.type).toBe("saved");
  });

  test("重なりを直し終えたあとに、ほかの機械で改名されただけなら通る", async () => {
    const panel = await opened();
    put(`${id}_甲`, make(id, "甲"));
    await panel.reload();
    // 甲のほうが別の番号になり、乙が番号を保った
    disk.delete(at(`${id}_甲`));
    put(`${prefix}_014_甲`, make(`${prefix}_014`, "甲"));
    panel.settled([
      { directory: folder, name: "乙", oldId: id, newId: id },
      { directory: folder, name: "甲", oldId: id, newId: `${prefix}_014` },
    ]);
    await panel.reload();
    disk.delete(at(`${id}_乙`));
    put(`${id}_丙`, make(id, "丙"));
    await panel.reload();
    await panel.send(save("乙"));
    expect(panel.posted.at(-1)?.type).toBe("saved");
  });

  test("読み直す前で、元のファイルがもう無いときも、保存せず、書きかけを消さない", async () => {
    const panel = await opened();
    disk.delete(at(`${id}_乙`));
    put(`${id}_甲`, make(id, "甲"));
    put(`${prefix}_014_乙`, make(`${prefix}_014`, "乙"));
    const before = new Map(disk);
    await panel.send(save("乙"));
    expect(disk).toEqual(before);
    expect(panel.posted.at(-1)?.type).toBe("refused");
  });

  test("取り下げなど、開いている1件に効くほかの操作も、別の資料へは当てない", async () => {
    const panel = await opened();
    disk.delete(at(`${id}_乙`));
    put(`${prefix}_014_乙`, make(`${prefix}_014`, "乙"));
    put(`${id}_甲`, make(id, "甲"));
    await panel.reload();
    const before = new Map(disk);
    await panel.send({ type: "retire", kind, id, openedName: "乙" });
    expect(disk).toEqual(before);
    expect(panel.posted.at(-1)?.type).toBe("refused");
  });
});
