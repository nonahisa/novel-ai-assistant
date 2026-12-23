import * as nodePath from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { repairDuplicateIds, setDuplicateIdRepairHost } from "../../../src/features/duplicateIdRepair";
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
  const notice = async (text: string): Promise<void> => void notices.push(text);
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

  test.each(["{", "[]", '{"version": 99, "groups": []}', '{"version": 1, "groups": [{"id": 1}]}'])(
    "控えが読めなければ、何も書かずに止める（%s）",
    async (broken) => {
      await dieRightAfter(person("char_014_乙"));
      disk.set(NOTE, new TextEncoder().encode(broken));
      await expectStopped("控えが読めない");
    }
  );

  test("元のファイルが閉じたあとに変わっていれば止める", async () => {
    await dieRightAfter(person("char_014_乙"));
    put(person("char_013_乙"), { ...read(person("char_013_乙")), authorNotes: "あとから書いた" });
    await expectStopped("char_013_乙.json");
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

describe("知らせの文", () => {
  test("書き終えたあとの読み直しで失敗しても、直ったことを先に言う", async () => {
    setDuplicateIdRepairHost({
      pendingRenameCharacterId: () => undefined,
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
