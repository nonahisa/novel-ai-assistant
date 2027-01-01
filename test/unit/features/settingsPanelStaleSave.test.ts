import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
  createWorldStore,
} from "../../../src/core/abilityStore";
import { CharacterStore } from "../../../src/core/characterStore";
import type { SettingsKind } from "../../../src/core/settingsSummary";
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
  let closed = false;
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
    registry: { resolve: () => undefined },
    panel: {
      webview: {
        postMessage: async (message: Posted) => {
          if (closed) throw new Error("Webview is disposed");
          posted.push(message);
        },
      },
    },
  });
  return {
    posted,
    /** 画面のタブを閉じる（本物では、閉じた画面へ送ると投げる） */
    close: () => {
      closed = true;
      (panel as unknown as { closed: boolean }).closed = true;
    },
    stores: () => panel as unknown as Record<string, Record<string, () => Promise<unknown>>>,
    reload: () => panel.refreshFromDisk(),
    showRecord: (...at: Parameters<SettingsPanel["showRecord"]>) => panel.showRecord(...at),
    settled: (records: Parameters<SettingsPanel["followRenumbered"]>[0]) => panel.followRenumbered(records),
    send: (message: Record<string, unknown>) =>
      (panel as unknown as { handleMessage(message: unknown): Promise<void> }).handleMessage(message),
  };
}

/** 欄ごとの「見ていた値」の番号。欄が違えば違い、見せ直すと変わる */
const seenOf = (keys: string[], shown = 1): Record<string, number> =>
  Object.fromEntries(keys.map((key) => [key, shown * 100_000 + [...key].reduce((sum, one) => sum * 3 + one.charCodeAt(0), 0) % 99_991]));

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
      /** `shown` は、欄に別の値を見せ直した回数（画面は、欄ごとに番号を替える） */
      save: (edits: Record<string, { base: string; value: string }>, shown = 1) =>
        panel.send({
          type: "save",
          kind,
          id,
          openedName: "乙",
          seen: seenOf(Object.keys(edits), shown),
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
      pressed ??= panel.save({ authorNotes: changed("左利き", "左利き。港育ち") });
      return real();
    };
    await panel.reload();
    await pressed;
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

  /**
   * 前の保存が済む前に次の［保存］が届いたとき（2026-12-26）。以前は2回目が「外で変更されています」と
   * 断られた。前のが終わるのを待って書く。答えは1つずつ返す（描き直しても、画面は打ちかけの字を引き継ぐ）
   */
  describe("続けて押した［保存］", () => {
    const types = (posted: Posted[]): string[] =>
      posted.map((message) => message.type).filter((type) => type !== "init" && type !== "written");

    test("2回目も書く。自分の1回目を「別の所で変わった」と言わない", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      panel.posted.length = 0;
      await Promise.all([
        panel.save({ authorNotes: changed("左利き", "左利き。港") }),
        panel.save({ authorNotes: changed("左利き", "左利き。港育ち"), reading: changed("", "きのと") }),
      ]);
      expect(asked).toEqual([]);
      expect(types(panel.posted)).toEqual(["saved", "saved"]);
      expect(saved()).toMatchObject({ authorNotes: "左利き。港育ち", reading: "きのと" });
    });

    test("1回目で書いた欄を元へ戻して押したら、元の値を書く", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      await Promise.all([
        panel.save({ authorNotes: changed("左利き", "右利き") }),
        panel.save({ authorNotes: changed("左利き", "左利き") }),
      ]);
      expect(asked).toEqual([]);
      expect(saved()).toMatchObject({ authorNotes: "左利き" });
    });

    test("1回目が書けなくても、2回目は書く", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      panel.posted.length = 0;
      const real = workspace.fs.createDirectory;
      workspace.fs.createDirectory = (async () => {
        workspace.fs.createDirectory = real;
        throw new Error("ディスクがいっぱいです");
      }) as typeof real;
      await Promise.all([
        panel.save({ authorNotes: changed("左利き", "左利き。港") }),
        panel.save({ authorNotes: changed("左利き", "左利き。港育ち") }),
      ]);
      expect(types(panel.posted)).toEqual(["refused", "saved"]);
      expect(saved()).toMatchObject({ authorNotes: "左利き。港育ち" });
    });

    test("2回目を書く前に外の直しが届いたら訊く。やめれば書かない", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      panel.posted.length = 0;
      const stores = panel.stores();
      const real = stores.worldStore.loadAll.bind(stores.worldStore);
      let arrived = false;
      // 1回目を書いたあとの読み直しの途中で、ほかのパソコンの直しが届く
      let reloaded: Promise<void> | undefined;
      stores.systemStore.load = async () => {
        if (!arrived) {
          arrived = true;
          put({ authorNotes: "両利き" });
          reloaded = panel.reload();
        }
        return undefined;
      };
      stores.worldStore.loadAll = real;
      await Promise.all([
        panel.save({ authorNotes: changed("左利き", "左利き。港") }),
        panel.save({ authorNotes: changed("左利き", "左利き。港育ち") }),
      ]);
      await reloaded;
      expect(asked).toHaveLength(1);
      expect(asked[0].detail).toContain("両利き");
      expect(types(panel.posted)).toEqual(["saved", "refused"]);
      expect(saved()).toMatchObject({ authorNotes: "両利き" });
    });

    test("待っている間に番号が別の資料のものになったら、2回目は書かない", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      const stores = panel.stores();
      let moved = false;
      let reloaded: Promise<void> | undefined;
      stores.systemStore.load = async () => {
        if (!moved) {
          moved = true;
          const mine = new TextDecoder().decode(disk.get(file)!);
          const at = (name: string) => file.replace(`${id}_乙`, name);
          disk.delete(file);
          disk.set(at(`${prefix}_014_乙`), new TextEncoder().encode(mine.replace(id, `${prefix}_014`)));
          disk.set(at(`${id}_甲`), new TextEncoder().encode(JSON.stringify({ ...make(id, "甲"), authorNotes: "北の出身" })));
          reloaded = panel.reload();
        }
        return undefined;
      };
      await Promise.all([
        panel.save({ authorNotes: changed("左利き", "左利き。港") }),
        panel.save({ authorNotes: changed("左利き", "左利き。港育ち") }),
      ]);
      await reloaded;
      expect(panel.posted.at(-1)?.type).toBe("refused");
      const all = [...disk.values()].map((bytes) => new TextDecoder().decode(bytes)).join("");
      expect(all).toContain("北の出身");
      expect(all).not.toContain("港育ち");
    });

    test("待っている間に別の資料へ移って保存したら、それぞれの資料へ書く", async () => {
      const other = file.replace(`${id}_乙`, `${prefix}_020_丙`);
      disk.set(other, new TextEncoder().encode(JSON.stringify({ ...make(`${prefix}_020`, "丙"), authorNotes: "" })));
      const panel = await opened({ authorNotes: "左利き" });
      await panel.send({ type: "select", kind, id: `${prefix}_020` });
      panel.posted.length = 0;
      await Promise.all([
        panel.save({ authorNotes: changed("左利き", "左利き。港") }),
        panel.send({
          type: "save", kind, id: `${prefix}_020`, openedName: "丙", edits: { authorNotes: "西の人" }, bases: { authorNotes: "" },
        }),
      ]);
      expect(saved()).toMatchObject({ authorNotes: "左利き。港" });
      expect(JSON.parse(new TextDecoder().decode(disk.get(other)!))).toMatchObject({ authorNotes: "西の人" });
      const shown = panel.posted.filter((message) => message.type === "saved");
      expect(shown.map((message) => message.detail?.name)).toEqual(["乙", "丙"]);
    });

    test("画面を閉じても、頼まれた2回とも書く", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      const first = panel.save({ authorNotes: changed("左利き", "左利き。港") });
      const second = panel.save({ authorNotes: changed("左利き", "左利き。港育ち") });
      panel.close();
      await Promise.allSettled([first, second]);
      expect(saved()).toMatchObject({ authorNotes: "左利き。港育ち" });
      expect(asked).toEqual([]);
    });

    test("画面を閉じたあとに書けなかったら、閉じた画面でなく窓の外の知らせで伝える", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      put({ authorNotes: "両利き" });
      const only = panel.save({ authorNotes: changed("左利き", "左利き。港") });
      panel.close();
      await Promise.allSettled([only]);
      expect(saved()).toMatchObject({ authorNotes: "両利き" });
      expect(asked.map((entry) => entry.message).join("")).toContain("保存できませんでした");
    });

    test("保存の後の読み直しの途中で掘り下げを追記しても、保存した欄を前の内容に戻さない", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      const stores = panel.stores();
      const mine = {
        character: "characterStore", ability: "abilityStore", organization: "organizationStore",
        location: "locationStore", world: "worldStore",
      }[kind]!;
      const real = stores[mine].loadAll.bind(stores[mine]);
      let noted: Promise<void> | undefined;
      stores[mine].loadAll = async () => {
        if (!noted) {
          noted = panel.send({
            type: "approveNote", kind, id, openedName: "乙", topic: "過去", text: "港の話", source: "chat",
          });
        }
        return real();
      };
      await panel.save({ authorNotes: changed("左利き", "左利き。港") });
      await noted;
      expect(saved()).toMatchObject({ authorNotes: "左利き。港", aiNotes: [{ text: "港の話" }] });
    });
  });

  describe("画面が古い値を持ったままの［保存］", () => {
    test("続けて押した2回目が断られても、1回目で書けた値と、済んだ知らせは画面へ届ける", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      panel.posted.length = 0;
      await Promise.all([
        panel.save({ authorNotes: changed("左利き", "左利き。港") }),
        panel.save({ authorNotes: changed("左利き", "左利き。港"), name: changed("乙", "") }),
      ]);
      const told = panel.posted.filter((message) => message.type !== "init");
      expect(told).toMatchObject([
        {
          type: "written", kind, id, name: "乙",
          values: { authorNotes: { seen: seenOf(["authorNotes"]).authorNotes, sent: "左利き。港", now: "左利き。港" } },
        },
        { type: "saved" },
        { type: "refused" },
      ]);
    });

    test("届ける値は、この画面が書いたものだけ。外で変わった欄は入れない（見ていない内容を、訊かずに消さない）", async () => {
      const panel = await opened({ authorNotes: "左利き", reading: "おつ" });
      await panel.receive({ authorNotes: "左利き", reading: "きのと" });
      await panel.save({ authorNotes: changed("左利き", "左利き。港") });
      const written = panel.posted.find((message) => message.type === "written") as unknown as { values: object };
      expect(Object.keys(written.values)).toEqual(["authorNotes"]);
    });

    test("欄が描き直されたあとの［保存］は、前の［保存］の字を消す前に訊く", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      await Promise.all([
        panel.save({ authorNotes: changed("左利き", "左利き。港の長い話") }),
        panel.save({ authorNotes: changed("左利き", "左利き。港の長い話"), name: changed("乙", "") }),
      ]);
      await panel.save({ authorNotes: changed("左利き", "左利き。短い") }, 2);
      expect(asked).toHaveLength(1);
      expect(asked[0].detail).toContain("港の長い話");
      expect(saved()).toMatchObject({ authorNotes: "左利き。港の長い話" });
    });

    test("届いた値を持った画面から、続けて押しても訊かない（値を受け取る前に押した分も）", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      await panel.save({ authorNotes: changed("左利き", "左利き。港") });
      await panel.save({ authorNotes: changed("左利き。港", "左利き。港育ち") });
      await panel.save({ authorNotes: changed("左利き", "右利き") });
      await panel.save({ authorNotes: changed("左利き。港", "両利き") });
      expect(asked).toEqual([]);
      expect(saved()).toMatchObject({ authorNotes: "両利き" });
    });

    test("保存したあと外で元へ戻り、用語から開き直し、外でまた変わったら、保存の前に訊く", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      await panel.save({ authorNotes: changed("左利き", "両利き") });
      await panel.receive({ authorNotes: "左利き" });
      Object.assign(panel.stores(), { ready: true });
      await panel.showRecord(kind as SettingsKind, id);
      expect(panel.posted.at(-1)?.type).toBe("focus");
      await panel.receive({ authorNotes: "両利き" });
      await panel.save({ authorNotes: changed("左利き", "左利き。短い") }, 2);
      expect(asked).toHaveLength(1);
      expect(saved()).toMatchObject({ authorNotes: "両利き" });
    });

    test("元の字のまま送られた欄は書かない。外の直しを古い字へ戻さず、訊きもしない", async () => {
      const panel = await opened({ authorNotes: "左利き" });
      await panel.receive({ authorNotes: "両利き" });
      await panel.save({ authorNotes: changed("左利き", "左利き。港") });
      expect(asked).toHaveLength(1);
      answerWith(OVERWRITE);
      asked.length = 0;
      // 断られた欄を元へ戻し、別の欄だけを変えて押した形（画面は、前に送った欄も送る）
      await panel.save({ authorNotes: changed("左利き", "左利き"), reading: changed("", "きのと") });
      expect(asked).toEqual([]);
      expect(saved()).toMatchObject({ authorNotes: "両利き", reading: "きのと" });
    });
  });

  test("画面を閉じたあとに提案の反映が書けなかったら、窓の外の知らせで伝える", async () => {
    const panel = await opened({ reading: "" });
    const real = workspace.fs.createDirectory;
    workspace.fs.createDirectory = (async () => {
      throw new Error("ディスクがいっぱいです");
    }) as typeof real;
    const only = panel.send({
      type: "applyProposal", kind, id, openedName: "乙", values: { reading: "きのと" }, bases: { reading: "" },
    });
    panel.close();
    await Promise.allSettled([only]);
    workspace.fs.createDirectory = real;
    expect(asked.map((entry) => entry.message).join("")).toContain("保存できませんでした");
  });

  test("画面を閉じたあとの相談の失敗を、「保存できませんでした」とは言わない", async () => {
    const panel = await opened({});
    panel.close();
    await panel.send({ type: "chat", kind, id: `${prefix}_999`, question: "どんな人？" });
    expect(asked).toEqual([]);
  });

  const ticks = async (count: number): Promise<void> => {
    for (let i = 0; i < count; i++) await Promise.resolve();
  };

  test("保存のどの途中でメモの追記が来ても、両方とも残る", async () => {
    for (let at = 0; at < 180; at += 3) {
      disk.clear();
      const panel = await opened({ authorNotes: "左利き" });
      const save = panel.save({ authorNotes: changed("左利き", "左利き。港") });
      await ticks(at);
      await Promise.all([
        save,
        panel.send({ type: "approveNote", kind, id, openedName: "乙", topic: "過去", text: "港の話", source: "chat" }),
      ]);
      expect([at, saved()]).toMatchObject([at, { authorNotes: "左利き。港", aiNotes: [{ text: "港の話" }] }]);
    }
  });

  test("続けて押した［保存］のどの途中で読み直しが来ても、断らずに2回とも書く", async () => {
    for (let at = 0; at < 330; at += 4) {
      disk.clear();
      const panel = await opened({ authorNotes: "左利き" });
      panel.posted.length = 0;
      const saves = [
        panel.save({ authorNotes: changed("左利き", "左利き。港") }),
        panel.save({ authorNotes: changed("左利き", "左利き。港育ち") }),
      ];
      await ticks(at);
      await Promise.all([...saves, panel.reload()]);
      expect([at, panel.posted.filter((message) => message.type === "refused")]).toEqual([at, []]);
      expect(saved()).toMatchObject({ authorNotes: "左利き。港育ち" });
    }
    expect(asked).toEqual([]);
  });

  test("訊く窓を出している間のメモの追記は待たせない。済んだことも、断ったことも伝える", async () => {
    const panel = await opened({ authorNotes: "左利き" });
    await panel.receive({ authorNotes: "右利き" });
    answerWith(undefined, () =>
      panel.send({ type: "approveNote", kind, id, openedName: "乙", topic: "過去", text: "港の話", source: "chat" })
    );
    await panel.save({ authorNotes: changed("左利き", "左利き。港") });
    expect(saved()).toMatchObject({ authorNotes: "右利き", aiNotes: [{ text: "港の話" }] });
    const told = panel.posted.filter((message) => message.type !== "init");
    expect(told.map((message) => message.type)).toEqual(["saved", "refused"]);
    expect(told[0]).toMatchObject({ notice: expect.stringContaining("掘り下げを追記しました"), closes: "draft" });
    expect(told[1].message).toContain("保存していません");
  });

  test("メモの追記が番を待つ間に、番号が別の資料のものになったら、書かずに断る", async () => {
    const panel = await opened({ authorNotes: "左利き" });
    // 押したときは、まだ乙。並んでいた読み直しで、番号の持ち主が甲に替わる
    disk.delete(file);
    disk.set(file.replace(`${id}_乙`, `${prefix}_014_乙`), new TextEncoder().encode(JSON.stringify(make(`${prefix}_014`, "乙"))));
    disk.set(file.replace(`${id}_乙`, `${id}_甲`), new TextEncoder().encode(JSON.stringify(make(id, "甲"))));
    const before = new Map(disk);
    const reloading = panel.reload();
    await panel.send({ type: "approveNote", kind, id, openedName: "乙", topic: "過去", text: "港の話", source: "chat" });
    await reloading;
    expect(panel.posted.at(-1)?.type).toBe("refused");
    expect(disk).toEqual(before);
  });

  test("番号の重なった資料の名前を変えて保存しても、3つ目のファイルを作らずに断る", async () => {
    const panel = await opened({ authorNotes: "乙のメモ" });
    const other = file.replace(`${id}_乙`, `${id}_甲`);
    disk.set(other, new TextEncoder().encode(JSON.stringify(make(id, "甲"))));
    await panel.reload();
    const before = new Map(disk);
    // 重なっているときは、一覧の順しだいで先に読めたほうが出ている
    for (const openedName of ["乙", "甲"]) {
      await panel.send({
        type: "save", kind, id, openedName, edits: { name: "丙" }, bases: { name: openedName },
      });
    }
    expect(disk).toEqual(before);
    expect(panel.posted.map((message) => message.message ?? "").join("")).toContain(`「${id}」の保存先はすでに存在します。`);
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

/**
 * 人物だけの操作も、［保存］と同じ列で書く。保存の途中で来ると、保存した欄を前の字へ戻すか、断られていた
 */
describe("人物の操作が［保存］の途中で来たとき", () => {
  const record = {
    ...emptyCharacter("char_013", "乙"),
    aliases: ["きの"],
    authorNotes: "左利き",
    speechStyle: "丁寧な口調",
    aiNotes: [{ id: "note_1", topic: "過去", text: "港の話", model: "", source: "chat", createdAt: "2026-12-01T00:00:00.000Z" }],
    conflicts: [{ field: "gender", values: ["男性", "女性"], chapters: [1, 2] }],
    changes: [
      { field: "affiliation", value: "北の組", chapters: [1] },
      { field: "affiliation", value: "南の組", chapters: [5] },
    ],
    rejectedValues: [{ field: "role", value: "先生", rejectedAt: "2026-12-01T00:00:00.000Z" }],
    rejectedRelations: [{ target: "丙", relation: "姉", rejectedAt: "2026-12-01T00:00:00.000Z" }],
    personalityFacets: [
      { value: "臆病", chapters: [1] },
      { value: "勇敢", chapters: [5] },
      { value: "無口", chapters: [2], supersededBy: "臆病" },
    ],
  };
  const file = Uri.file(nodePath.join(work.folderPath, "設定", "characters", "char_013_乙.json")).fsPath;
  const read = () => {
    // 書いた時刻は回ごとに違う
    const text = new TextDecoder().decode(disk.get(file)!).replace(/"rejectedAt": "[^"]*"/g, '"rejectedAt": ""');
    const { updatedAt: _, autoGenerated: __, ...rest } = JSON.parse(text) as Record<string, unknown>;
    return rest;
  };
  const start = async () => {
    disk.clear();
    disk.set(file, new TextEncoder().encode(JSON.stringify(record)));
    const panel = openPanel();
    Object.assign(panel.stores(), { separateAddressNotice: async () => "", discardPendingFor: async () => [] });
    await panel.reload();
    await panel.send({ type: "select", kind: "character", id: "char_013" });
    return panel;
  };
  const about = { kind: "character", id: "char_013", openedName: "乙" };

  const kept = { pick: window.showQuickPick, input: window.showInputBox };
  beforeEach(() => {
    window.showInputBox = (async (options: { title?: string }) =>
      options.title?.includes("1/2") ? "8" : "くだけた口調") as unknown as typeof window.showInputBox;
    window.showQuickPick = (async (items: unknown[], options?: { canPickMany?: boolean }) =>
      options?.canPickMany ? [items[0]] : items[0]) as unknown as typeof window.showQuickPick;
  });
  afterEach(() => {
    window.showInputBox = kept.input;
    window.showQuickPick = kept.pick;
  });

  test.each<[string, Record<string, unknown>]>([
    ["掘り下げの削除", { type: "deleteNote", noteId: "note_1" }],
    ["退けた関係の記録を外す", { type: "forgetRejectedRelation", target: "丙", relation: "姉" }],
    ["食い違いを変化として記録", { type: "promoteConflict", field: "gender" }],
    ["食い違いの値を落とす", { type: "dropConflictValue", field: "gender", value: "男性" }],
    ["誤りの印を外す", { type: "undoRejectedValue", field: "role", value: "先生" }],
    ["変化の誤りを落とす", { type: "dropChanges", field: "affiliation" }],
    ["性格の面の変化", { type: "markPersonalityChange", field: "personality" }],
    ["過去の性格の面を戻す", { type: "restorePersonalityFacet", field: "personality" }],
    ["口調の変化の記録", { type: "markSpeechStyleChange", field: "speechStyle" }],
  ])("%s：保存した字も、押した操作も残る", async (_, message) => {
    // 押した操作だけのときの結果。これに保存した欄を足したものになるはず
    const alone = await start();
    await alone.send({ ...about, ...message });
    const wanted = { ...read(), authorNotes: "左利き。港" };
    // 押した操作だけでも、書いた物が変わっている（変わらない操作では、残ったかを見たことにならない）
    const untouched = await start();
    await untouched.send({ ...about, type: "save", edits: {}, bases: {} });
    expect(wanted).not.toEqual({ ...read(), authorNotes: "左利き。港" });

    for (let at = 0; at < 180; at += 5) {
      const panel = await start();
      const save = panel.send({
        ...about, type: "save", edits: { authorNotes: "左利き。港" }, bases: { authorNotes: "左利き" },
      });
      for (let i = 0; i < at; i++) await Promise.resolve();
      await Promise.all([save, panel.send({ ...about, ...message })]);
      expect([at, read()]).toEqual([at, wanted]);
    }
  });

  test("別人に分ける窓の間に保存が書けたら、見せた内容と違うので、分けずに知らせる", async () => {
    const panel = await start();
    window.showWarningMessage = (async (_message: string, _options: unknown, ...buttons: string[]) => {
      await panel.send({
        ...about, type: "save", edits: { authorNotes: "左利き。港" }, bases: { authorNotes: "左利き" },
      });
      return buttons.at(-1);
    }) as unknown as typeof window.showWarningMessage;
    await panel.send({ ...about, type: "separate", alias: "きの" });
    expect(panel.posted.at(-1)?.type).toBe("refused");
    expect(read()).toMatchObject({ authorNotes: "左利き。港", aliases: ["きの"] });
    expect([...disk.keys()].filter((path) => !path.includes(".novelai-recovery"))).toEqual([file]);
  });
});

describe("種類ごとの欄", () => {
  test.each([
    ["語り手の範囲を変えた［保存］に添えて届いた印は、外で外れていたら訊く", "第3話〜第10話", 1],
    ["範囲も元のままなら、訊かずにどちらも書かない", "", 0],
  ])("%s", async (_, range, times) => {
    const person = { ...emptyCharacter("char_001", "心"), narrates: {} };
    const { panel, put, read } = await start("characters", "char_001_心.json", person);
    put(emptyCharacter("char_001", "心"));
    // 一人称の作品では、印の無い人物にも欄が出る
    Object.assign(panel.stores(), { firstPersonWork: true });
    await panel.reload();
    await panel.send({
      type: "save", kind: "character", id: "char_001", openedName: "心",
      edits: { narrates: "1", narratesChapters: range }, bases: { narrates: "1", narratesChapters: "" },
    });
    expect(asked).toHaveLength(times);
    expect(read().narrates).toBeUndefined();
  });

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
