import * as nodePath from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  hasStoppedRepair,
  repairDuplicateIds,
  setDuplicateIdRepairHost,
  showLoadErrorNotice,
} from "../../../src/features/duplicateIdRepair";
import { openForeshadows } from "../../../src/features/foreshadows";
import { SettingsPanel } from "../../../src/features/settingsPanel";
import { emptyAbility } from "../../../src/models/ability";
import { emptyCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { commands, Uri, window, workspace } from "../support/vscodeStub";

/**
 * 番号の重なりの直しが途中で止まったとき・直している間に同期が届いたとき（設計書5.5.5.1）。
 *
 * **いちばん見張りたいのは、資料が増えも減りもしないこと。** 直しを何度押しても、甲・乙・火・氷は
 * 1件ずつのまま。作者に見える場所（回復先でない所）で数える。
 */

const work: WorkEntry = {
  id: "work_dup",
  title: "作品",
  folderPath: absPath("novels", "dup"),
  registeredAt: "2026-12-23T00:00:00.000Z",
};

const disk = new Map<string, Uint8Array>();
const at = (...parts: string[]): string => Uri.file(nodePath.join(work.folderPath, ...parts)).fsPath;
const person = (file: string): string => at("設定", "characters", `${file}.json`);
const ability = (file: string): string => at("設定", "abilities", `${file}.json`);
const NOTE = at(".aiwriter", "cache", "duplicate-id-repair.json");
const put = (file: string, value: unknown): void => {
  disk.set(file, new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`));
};
const read = (file: string) => JSON.parse(new TextDecoder().decode(disk.get(file)));

/** 作者に見える設定資料（回復先・一時ファイルを除く）。`名前:番号` で並べる */
function records(folder: string): string[] {
  return [...disk.keys()]
    .filter((file) => nodePath.dirname(file) === at("設定", folder) && file.endsWith(".json"))
    .map((file) => `${read(file).name}:${read(file).id}`)
    .sort();
}
const settings = (): Map<string, Uint8Array> =>
  new Map([...disk].filter(([file]) => file.startsWith(at("設定"))));

interface Item {
  label: string;
  detail?: string;
}
let titles: string[];
let details: string[];
let notices: string[];
let ran: unknown[][];
/** 知らせに出たら押すボタン */
let press: string | undefined;
let answer: (title: string) => string | undefined;

/** 甲と火を先に作ったほう、能力は氷のこととして答える */
const standard = (title: string): string | undefined =>
  title.startsWith("この2件は") ? "別の"
  : title.includes("先に作った人物") ? "甲"
  : title.includes("先に作った能力") ? "火"
  : title.includes("どちらのことですか") ? "氷"
  : "修正";

function healthyFs(): void {
  workspace.fs = memoryFs(disk, { readDirectory: "nested", deleteRefusesMissing: true });
}

/** 書く操作の `from` 回目から先を全部失敗させる（VS Code が閉じた代わり。戻しもできない） */
function dieFrom(from: number): void {
  let count = 0;
  const target = workspace.fs as unknown as Record<string, (...args: unknown[]) => Promise<void>>;
  for (const name of ["writeFile", "rename", "delete"]) {
    const real = target[name].bind(target);
    target[name] = async (...args) => {
      // ログの書き込みは数えない
      if (String((args[0] as { fsPath: string }).fsPath).includes(`${nodePath.sep}logs${nodePath.sep}`)) {
        return real(...args);
      }
      if (count++ >= from) throw new Error("閉じた");
      return real(...args);
    };
  }
}

/** `file` が置かれた直後に閉じる */
async function dieRightAfter(file: string): Promise<void> {
  const before = new Map(disk);
  for (let step = 0; step < 60; step++) {
    disk.clear();
    before.forEach((bytes, key) => disk.set(key, bytes));
    healthyFs();
    dieFrom(step);
    await repairDuplicateIds(work);
    if (disk.has(file)) {
      healthyFs();
      titles = [];
      notices = [];
      return;
    }
  }
  throw new Error(`${file} が置かれない`);
}

beforeEach(() => {
  disk.clear();
  titles = [];
  details = [];
  notices = [];
  ran = [];
  press = undefined;
  answer = standard;
  workspace.textDocuments = [];
  healthyFs();
  setDuplicateIdRepairHost(undefined);
  commands.executeCommand = (async (...args: unknown[]) => void ran.push(args)) as never;
  window.showQuickPick = (async (items: Item[], options?: { title?: string }) => {
    const title = options?.title ?? "";
    titles.push(title);
    details.push(...items.map((item) => item.detail ?? ""));
    const wanted = answer(title);
    if (wanted === undefined) return undefined;
    const hit = items.find((item) => item.label.includes(wanted));
    if (!hit) throw new Error(`「${wanted}」が窓に無い：${title}`);
    return hit;
  }) as never;
  const notice = async (text: string, ...buttons: string[]): Promise<string | undefined> => {
    notices.push(text);
    return buttons.find((button) => button === press);
  };
  window.showInformationMessage = notice as never;
  window.showWarningMessage = notice as never;
  window.showErrorMessage = notice as never;

  put(person("char_013_甲"), emptyCharacter("char_013", "甲"));
  put(person("char_013_乙"), {
    ...emptyCharacter("char_013", "乙"),
    authorNotes: "乙のメモ",
    abilities: [{ name: "氷", abilityId: "abil_001" }],
  });
  put(ability("abil_001_火"), emptyAbility("abil_001", "火"));
  put(ability("abil_001_氷"), emptyAbility("abil_001", "氷"));
});

const REPAIRED_PEOPLE = ["甲:char_013", "乙:char_014"].sort();
const REPAIRED_ABILITIES = ["火:abil_001", "氷:abil_002"].sort();

describe("途中で閉じたあとに、もう一度押す", () => {
  test("人物と能力が同時に重なっていて、どこで閉じても、続きで1件ずつに直る", async () => {
    const before = new Map(disk);
    for (let step = 0; step < 40; step++) {
      disk.clear();
      before.forEach((bytes, file) => disk.set(file, bytes));
      healthyFs();
      dieFrom(step);
      await repairDuplicateIds(work);
      healthyFs();
      await repairDuplicateIds(work);
      expect(records("characters"), `${step}段目`).toEqual(REPAIRED_PEOPLE);
      expect(records("abilities"), `${step}段目`).toEqual(REPAIRED_ABILITIES);
      expect(read(person("char_014_乙")).abilities[0].abilityId, `${step}段目`).toBe("abil_002");
    }
  });

  test("続きでは「同じか」「先に作ったのは」を訊き直さず、済んだら控えを消す", async () => {
    await dieRightAfter(person("char_014_乙"));
    expect(disk.has(NOTE)).toBe(true);
    await repairDuplicateIds(work);
    expect(titles.filter((title) => /この2件|先に作った/.test(title))).toEqual([]);
    expect(records("characters")).toEqual(REPAIRED_PEOPLE);
    expect(disk.has(NOTE)).toBe(false);
  });

  test("閉じたあとに作者が写しを1字直していても、その字を残して、もう1人作らない", async () => {
    await dieRightAfter(person("char_014_乙"));
    put(person("char_014_乙"), { ...read(person("char_014_乙")), authorNotes: "乙のメモ。" });
    await repairDuplicateIds(work);
    expect(records("characters")).toEqual(REPAIRED_PEOPLE);
    expect(read(person("char_014_乙")).authorNotes).toBe("乙のメモ。");
  });

  test("続きで写しの中の番号も付け替わるとき、止まらずに直る", async () => {
    // 1回目は「火のこと」と答え、写しの中に元の番号が残る
    answer = (title) => (title.includes("どちらのことですか") ? "火" : standard(title));
    await dieRightAfter(person("char_014_乙"));
    expect(read(person("char_014_乙")).abilities[0].abilityId).toBe("abil_001");
    answer = standard;
    await repairDuplicateIds(work);
    expect(records("characters")).toEqual(REPAIRED_PEOPLE);
    expect(read(person("char_014_乙")).abilities[0].abilityId).toBe("abil_002");
  });
});

describe("控えが当てにならないとき", () => {
  const expectStopped = async (reason: string): Promise<void> => {
    const before = settings();
    await repairDuplicateIds(work);
    expect(settings()).toEqual(before);
    expect(notices.join()).toContain(reason);
    expect(titles).toEqual([]);
  };

  test.each(["{", "[]", '{"version": 99, "device": "a", "groups": []}', '{"version": 1, "device": "a", "groups": [{"id": 1}]}', '{"version": 1, "groups": []}'])(
    "控えが読めなければ、何も書かずに止める（%s）",
    async (broken) => {
      await dieRightAfter(person("char_014_乙"));
      disk.set(NOTE, new TextEncoder().encode(broken));
      await expectStopped("控えが読めない");
    }
  );

  test("元のファイルが閉じたあとに変わっていれば止め、元と写しを並べて開ける", async () => {
    await dieRightAfter(person("char_014_乙"));
    put(person("char_013_乙"), { ...read(person("char_013_乙")), authorNotes: "あとから書いた" });
    press = "並べて表示";
    await expectStopped("char_013_乙.json");
    await vi.waitFor(() => expect(ran).toHaveLength(1));
    const [command, left, right] = ran[0] as [string, { fsPath: string }, { fsPath: string }];
    expect(command).toBe("vscode.diff");
    expect([left.fsPath, right.fsPath]).toEqual([person("char_013_乙"), person("char_014_乙")]);
  });

  test("写しがまだ1つも無ければ、元のファイルが変わっていても、初めから訊き直して直す", async () => {
    await dieRightAfter(NOTE);
    expect(records("characters")).toEqual(["甲:char_013", "乙:char_013"].sort());
    put(person("char_013_乙"), { ...read(person("char_013_乙")), authorNotes: "あとから書いた" });
    await repairDuplicateIds(work);
    expect(titles).toContain("先に作った人物はどれですか（2／2）");
    expect(records("characters")).toEqual(REPAIRED_PEOPLE);
    expect(read(person("char_014_乙")).authorNotes).toBe("あとから書いた");
    expect(disk.has(NOTE)).toBe(false);
  });

  test("写しは無くても、付けるはずの番号を指す記録があれば、初めからにしない", async () => {
    await dieRightAfter(person("char_014_乙"));
    disk.delete(person("char_014_乙"));
    put(ability("abil_009_風"), { ...emptyAbility("abil_009", "風"), userIds: ["char_014"] });
    await repairDuplicateIds(work);
    expect(titles.filter((title) => title.includes("先に作った人物"))).toEqual([]);
    expect(records("characters")).toEqual(REPAIRED_PEOPLE);
  });

  test("ほかのパソコンの控えが同期で届いても、自分の続きと取り違えない", async () => {
    const host = (id: string): void =>
      setDuplicateIdRepairHost({
        pendingRenameCharacterId: () => undefined,
        afterRepair: async () => undefined,
        deviceId: async () => id,
      });
    host("desktop-aaaa");
    await dieRightAfter(person("char_014_乙"));
    host("laptop-bbbb");
    await expectStopped("ほかのパソコンで直している途中");
    host("desktop-aaaa");
    await repairDuplicateIds(work);
    expect(records("characters")).toEqual(REPAIRED_PEOPLE);
  });

  test("付けるはずの番号を、別の名前のファイルが使っていれば止める", async () => {
    await dieRightAfter(person("char_014_乙"));
    put(person("char_014_丁"), { ...read(person("char_014_乙")), name: "丁" });
    disk.delete(person("char_014_乙"));
    await expectStopped("char_014_丁.json");
  });

  test("元のファイルが別の名前に替わっていれば止める", async () => {
    await dieRightAfter(person("char_014_乙"));
    put(person("char_013_丁"), { ...read(person("char_013_乙")), name: "丁" });
    disk.delete(person("char_013_乙"));
    await expectStopped("char_013_丁.json");
  });
});

describe("控えが無いのに、番号の後ろの名前が同じファイルがある", () => {
  beforeEach(() => {
    put(person("char_014_乙"), { ...emptyCharacter("char_014", "乙"), authorNotes: "乙のメモ" });
  });

  test("同じ人物かを訊き、同じなら何も変えずに見比べてもらう", async () => {
    const before = settings();
    answer = (title) => (title.includes("別の番号") ? "同じ人物" : standard(title));
    window.showInformationMessage = (async (text: string, ...buttons: string[]) => {
      notices.push(text);
      return buttons[0];
    }) as never;
    // 能力の組は、乙が能力を持つと「同じ」のファイルまで書き換わるので外しておく
    disk.delete(ability("abil_001_氷"));
    before.delete(ability("abil_001_氷"));
    await repairDuplicateIds(work);
    expect(settings()).toEqual(before);
    expect(notices.join()).toContain("char_013_乙.json");
    expect(notices.join()).toContain("char_014_乙.json");
    await vi.waitFor(() => expect(ran).toHaveLength(1));
  });

  test("別の人物なら、空いた番号を付ける", async () => {
    answer = (title) => (title.includes("別の番号") ? "別の人物" : standard(title));
    await repairDuplicateIds(work);
    expect(titles.some((title) => title.includes("別の番号"))).toBe(true);
    expect(records("characters")).toEqual(["甲:char_013", "乙:char_014", "乙:char_015"].sort());
  });

  test("その窓でやめれば、何も変わらない", async () => {
    const before = settings();
    answer = (title) => (title.includes("別の番号") ? undefined : standard(title));
    await repairDuplicateIds(work);
    expect(titles.some((title) => title.includes("別の番号"))).toBe(true);
    expect(settings()).toEqual(before);
  });
});

describe("直している間に、同じ直しが同期で届く", () => {
  test.each(["新しいファイルを確かめる前", "一時ファイルを書いたあと"])(
    "%sに届いても、届いた乙を消さない",
    async (when) => {
      disk.delete(ability("abil_001_氷"));
      const target = workspace.fs as unknown as Record<string, (...args: unknown[]) => Promise<void>>;
      const real = target.writeFile.bind(target);
      let arrived = false;
      target.writeFile = async (...args) => {
        await real(...args);
        const file = (args[0] as { fsPath: string }).fsPath;
        const now = when.startsWith("新しい")
          ? file.includes("duplicate-id-repair")
          : file.includes("char_014_乙");
        if (!now || arrived) return;
        arrived = true;
        const text = new TextDecoder().decode(disk.get(person("char_013_乙")) as Uint8Array);
        disk.set(
          person("char_014_乙"),
          new TextEncoder().encode(text.replace('"char_013"', '"char_014"'))
        );
        disk.delete(person("char_013_乙"));
      };
      await repairDuplicateIds(work);
      expect(arrived).toBe(true);
      expect(records("characters")).toEqual(REPAIRED_PEOPLE);
      // もう一度押しても増えない
      healthyFs();
      await repairDuplicateIds(work);
      expect(records("characters")).toEqual(REPAIRED_PEOPLE);
    }
  );
});

describe("直している間に、元のファイルだけが同期で消える", () => {
  beforeEach(() => {
    disk.delete(ability("abil_001_氷"));
    put(ability("abil_001_火"), { ...emptyAbility("abil_001", "火"), userIds: ["char_013"] });
    put(ability("abil_002_水"), { ...emptyAbility("abil_002", "水"), userIds: ["char_013"] });
    answer = (title) => (title.includes("どちらのことですか") ? "乙" : standard(title));
  });

  /** `when` に当たる書き込みの直後に1回だけ、同期が届く */
  function syncArrives(when: (file: string) => boolean, arrive: () => void): void {
    const target = workspace.fs as unknown as Record<string, (...args: unknown[]) => Promise<void>>;
    let arrived = false;
    for (const name of ["writeFile", "rename"]) {
      const real = target[name].bind(target);
      target[name] = async (...args) => {
        await real(...args);
        const file = (args[name === "rename" ? 1 : 0] as { fsPath: string }).fsPath;
        if (arrived || !when(file)) return;
        arrived = true;
        arrive();
      };
    }
  }
  const users = (): string[] =>
    ["abil_001_火", "abil_002_水"].flatMap((file) => read(ability(file)).userIds as string[]);
  const moved = (): void => {
    const text = new TextDecoder().decode(disk.get(person("char_013_乙")) as Uint8Array);
    disk.set(person("char_014_乙"), new TextEncoder().encode(text.replace('"char_013"', '"char_014"')));
    disk.delete(person("char_013_乙"));
  };

  test.each<[string, (file: string) => boolean]>([
    ["控えを置いたあと", (file) => file === NOTE],
    ["新しいファイルの一時の写しを書いたあと", (file) => file.includes("char_014_乙") && file.endsWith(".tmp")],
    ["新しいファイルを置いたあと", (file) => file === person("char_014_乙")],
    ["1つ目の記録を書き換えたあと", (file) => file === ability("abil_001_火")],
    ["最後の記録を書き換えたあと", (file) => file === ability("abil_002_水")],
  ])("%sでも、乙のことと答えた記録が甲を指したまま残らない", async (_, when) => {
    syncArrives(when, moved);
    await repairDuplicateIds(work);
    expect(disk.has(person("char_013_乙"))).toBe(false);
    expect(records("characters")).toEqual(REPAIRED_PEOPLE);
    expect(users()).toEqual(["char_014", "char_014"]);
    expect(notices[0]).toMatch(/^番号の重なりを直しました。/);
    expect(disk.has(NOTE)).toBe(false);
  });

  test("届いたほかの記録がもう新しい番号になっていても、そのまま先へ進む", async () => {
    syncArrives((file) => file === ability("abil_001_火"), () => {
      moved();
      const text = new TextDecoder().decode(disk.get(ability("abil_002_水")) as Uint8Array);
      disk.set(ability("abil_002_水"), new TextEncoder().encode(text.replace('"char_013"', '"char_014"')));
    });
    await repairDuplicateIds(work);
    expect(users()).toEqual(["char_014", "char_014"]);
    expect(notices[0]).toMatch(/^番号の重なりを直しました。/);
  });

  test("先へ進めなければ、済んだ分を戻さずに止まり、知らせのボタンから残りを選んで終えられる", async () => {
    syncArrives((file) => file === ability("abil_001_火"), () => {
      moved();
      put(ability("abil_002_水"), { ...read(ability("abil_002_水")), authorNotes: "ほかで書いた" });
    });
    await repairDuplicateIds(work);
    expect(users()).toEqual(["char_014", "char_013"]);
    expect(records("characters")).toEqual(REPAIRED_PEOPLE);
    expect(disk.has(NOTE)).toBe(true);
    // わざと戻さなかったので「戻せませんでした」とは言わない。ファイル名も並べない
    expect(notices).toEqual([
      "番号の重なりの修正が、途中で止まりました。もう一度［番号の重なりの修正］を押すと、続きができます。",
    ]);

    healthyFs();
    titles = [];
    await repairDuplicateIds(work);
    expect(titles[0]).toContain("どちらのことですか");
    expect(users()).toEqual(["char_014", "char_014"]);
    expect(read(ability("abil_002_水")).authorNotes).toBe("ほかで書いた");
    expect(disk.has(NOTE)).toBe(false);
  });

  test("止まった知らせに、続きのボタンが付く", async () => {
    syncArrives((file) => file === ability("abil_001_火"), () => {
      moved();
      put(ability("abil_002_水"), { ...read(ability("abil_002_水")), authorNotes: "ほかで書いた" });
    });
    press = "番号の重なりの修正";
    await repairDuplicateIds(work);
    await vi.waitFor(() => expect(users()).toEqual(["char_014", "char_014"]));
  });

  test("新しいファイルだけが先に届き、止まったあとに元が消えても、知らせのボタンから記録を直せる", async () => {
    const original = disk.get(person("char_013_乙")) as Uint8Array;
    syncArrives((file) => file === NOTE, () => {
      moved();
      disk.set(person("char_013_乙"), original);
    });
    // 止まった知らせを読んでいる間に、元のファイルの削除も届く
    window.showErrorMessage = (async (text: string, ...buttons: string[]) => {
      notices.push(text);
      disk.delete(person("char_013_乙"));
      return buttons[0];
    }) as never;
    await repairDuplicateIds(work);
    await vi.waitFor(() => expect(users()).toEqual(["char_014", "char_014"]));
    expect(records("characters")).toEqual(REPAIRED_PEOPLE);
  });

  test("控えが残っていても、指す記録がもう無ければ、訊かずに片づける", async () => {
    await dieRightAfter(person("char_014_乙"));
    disk.delete(person("char_013_乙"));
    disk.delete(ability("abil_001_火"));
    disk.delete(ability("abil_002_水"));
    await repairDuplicateIds(work);
    expect(titles).toEqual([]);
    expect(disk.has(NOTE)).toBe(false);
  });
});

describe("止まった知らせを閉じて、VS Code を起こし直したあと", () => {
  const LABEL = "番号の重なりの修正";
  const STOPPED = "番号の重なりの修正が、途中で止まっています。";
  const useDevice = (id: string): void =>
    setDuplicateIdRepairHost({
      pendingRenameCharacterId: () => undefined,
      deviceId: async () => id,
      afterRepair: async () => undefined,
    });
  const waterUsers = (): string[] => read(ability("abil_002_水")).userIds;

  /** 重なりはもう無く、乙のことと答えるはずの記録が1件、甲を指したまま止まった形 */
  beforeEach(async () => {
    useDevice("desktop-aaaa");
    disk.delete(ability("abil_001_氷"));
    put(ability("abil_002_水"), { ...emptyAbility("abil_002", "水"), userIds: ["char_013"] });
    answer = (title) => (title.includes("どちらのことですか") ? "乙" : standard(title));
    await dieRightAfter(person("char_014_乙"));
    disk.delete(person("char_013_乙"));
    expect(disk.has(NOTE)).toBe(true);
    expect(waterUsers()).toEqual(["char_013"]);
  });

  test("伏線の一覧を開くと知らせが出て、ボタンから続きができる。済んだら出ない", async () => {
    press = LABEL;
    await openForeshadows(work).catch(() => undefined);
    await vi.waitFor(() => expect(waterUsers()).toEqual(["char_014"]));
    expect(notices[0]).toBe(STOPPED);
    await vi.waitFor(() => expect(disk.has(NOTE)).toBe(false));

    press = undefined;
    notices = [];
    await openForeshadows(work).catch(() => undefined);
    expect(notices).not.toContain(STOPPED);
    expect(await hasStoppedRepair(work)).toBe(false);
  });

  test("読めない資料の知らせのときも出す。番号の重なりの知らせには、もうボタンがあるので重ねない", async () => {
    showLoadErrorNotice(work, "warning", "壊れています", [{}]);
    await vi.waitFor(() => expect(notices).toEqual(["壊れています", STOPPED]));

    notices = [];
    showLoadErrorNotice(work, "warning", "重なっています", [
      { duplicate: { directory: "characters", id: "char_013", files: [] } },
    ]);
    await hasStoppedRepair(work);
    await Promise.resolve();
    expect(notices).toEqual(["重なっています"]);
  });

  test("ほかのパソコンの控え・読めない控え・編集者モードでは出さない", async () => {
    expect(await hasStoppedRepair(work)).toBe(true);
    useDevice("laptop-bbbb");
    expect(await hasStoppedRepair(work)).toBe(false);
    useDevice("desktop-aaaa");

    const original = workspace.getConfiguration;
    workspace.getConfiguration = (() => ({
      get: (key: string, fallback?: unknown) => (key === "mode" ? "editor" : fallback),
    })) as never;
    try {
      expect(await hasStoppedRepair(work)).toBe(false);
    } finally {
      workspace.getConfiguration = original;
    }

    disk.set(NOTE, new TextEncoder().encode("{"));
    expect(await hasStoppedRepair(work)).toBe(false);
  });

  test("設定資料パネルは、読み込むたびに控えを1回だけ読み、画面へ伝える", async () => {
    const posted: Array<Record<string, unknown>> = [];
    const empty = { loadAll: async () => ({ records: [], characters: [], errors: [] }) };
    const panel = Object.create(SettingsPanel.prototype) as SettingsPanel;
    Object.assign(panel as unknown as Record<string, unknown>, {
      work,
      characterStore: empty,
      abilityStore: empty,
      locationStore: empty,
      organizationStore: empty,
      worldStore: empty,
      systemStore: { load: async () => undefined },
      customFieldStore: { loadOrEmpty: async () => ({ fields: [] }) },
      loadWorkInfo: async () => ({ blurb: "", catchphrase: "", episodes: [] }),
      countPendingUpdates: async () => "",
      decideFirstPersonWork: async () => undefined,
      groups: () => ({}),
      workInfoView: () => ({}),
      notice: () => "",
      mergeCandidateViews: () => [],
      mergeBlockedNotice: () => "",
      panel: { webview: { postMessage: async (message: Record<string, unknown>) => posted.push(message) } },
    });
    let reads = 0;
    const target = workspace.fs as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const real = target.readFile.bind(target);
    target.readFile = async (...args) => {
      if ((args[0] as { fsPath: string }).fsPath === NOTE) reads++;
      return real(...args);
    };
    await panel.refreshFromDisk();
    expect(posted.find((message) => message.type === "init")).toMatchObject({
      duplicateIds: false,
      repairStopped: true,
    });
    expect(reads).toBe(1);

    await repairDuplicateIds(work);
    expect(waterUsers()).toEqual(["char_014"]);
    posted.length = 0;
    await panel.refreshFromDisk();
    expect(posted.find((message) => message.type === "init")).toMatchObject({ repairStopped: false });
  });
});

describe("知らせの文", () => {
  test("書き終えたあとの読み直しで失敗しても、直ったことを先に言う", async () => {
    setDuplicateIdRepairHost({
      pendingRenameCharacterId: () => undefined,
      deviceId: async () => "desktop-aaaa",
      afterRepair: async () => {
        throw new Error("読めない");
      },
    });
    await repairDuplicateIds(work);
    expect(records("characters")).toEqual(REPAIRED_PEOPLE);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/^番号の重なりを直しました。/);
    expect(notices[0]).toContain("読み直せませんでした");
    expect(notices[0]).not.toContain("何も変えていません");
  });

  test("分ける前に、ほかのパソコンの保存・同期を済ませるよう書く。直したあとは、2件になると書く", async () => {
    await repairDuplicateIds(work);
    expect(details.join()).toContain("先に、ほかのパソコンでも保存・同期を済ませて");
    expect(notices.join()).toContain("同じ資料が2件になります");
  });
});
