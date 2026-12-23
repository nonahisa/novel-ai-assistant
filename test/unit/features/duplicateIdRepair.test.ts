import * as nodePath from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  canRepairDuplicateIds,
  DUPLICATE_ID_REPAIR_LABEL,
  repairDuplicateIds,
  setDuplicateIdRepairHost,
  showLoadErrorNotice,
} from "../../../src/features/duplicateIdRepair";
import { openForeshadows } from "../../../src/features/foreshadows";
import { emptyAbility } from "../../../src/models/ability";
import { emptyCharacter } from "../../../src/models/character";
import { emptyForeshadow } from "../../../src/models/foreshadow";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { Uri, window, workspace } from "../support/vscodeStub";

const work: WorkEntry = {
  id: "work_dup",
  title: "作品",
  folderPath: absPath("novels", "dup"),
  registeredAt: "2026-12-23T00:00:00.000Z",
};

const disk = new Map<string, Uint8Array>();
const at = (...parts: string[]): string => Uri.file(nodePath.join(work.folderPath, ...parts)).fsPath;
const put = (file: string, value: unknown): void => {
  disk.set(file, new TextEncoder().encode(JSON.stringify(value, null, 2)));
};
const read = (file: string) => JSON.parse(new TextDecoder().decode(disk.get(file)));
/** ログを除いた、作品のファイル */
const works = (): Map<string, Uint8Array> =>
  new Map([...disk].filter(([file]) => !file.includes(`${nodePath.sep}logs${nodePath.sep}`)));

const character = (name: string): string => at("設定", "characters", `char_013_${name}.json`);

interface Item {
  label: string;
  __cancel?: boolean;
}
let titles: string[];
let asked: string[][];
let warnings: unknown[][];
let infos: string[];
let errors: string[];

/** 選ぶ窓に、並んだ順に答える。`undefined` は Esc */
function answers(...labels: Array<string | undefined>): void {
  const queue = [...labels];
  window.showQuickPick = (async (items: Item[], options?: { title?: string }) => {
    titles.push(options?.title ?? "");
    asked.push(items.map((item) => item.label));
    if (queue.length === 0) throw new Error(`答えの用意が無い窓：${options?.title}`);
    const label = queue.shift();
    if (label === undefined) return undefined;
    const hit = items.find((item) => item.label.includes(label));
    if (!hit) throw new Error(`「${label}」が窓に無い：${items.map((item) => item.label).join("／")}`);
    return hit;
  }) as never;
}

beforeEach(() => {
  disk.clear();
  titles = [];
  asked = [];
  warnings = [];
  infos = [];
  errors = [];
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { readDirectory: "nested" });
  window.showWarningMessage = (async (...args: unknown[]) => void warnings.push(args)) as never;
  window.showInformationMessage = (async (text: string) => void infos.push(text)) as never;
  window.showErrorMessage = (async (text: string) => void errors.push(text)) as never;
  setDuplicateIdRepairHost(undefined);
  put(character("甲"), { ...emptyCharacter("char_013", "甲"), appearedChapters: [3] });
  put(character("乙"), emptyCharacter("char_013", "乙"));
});

describe("番号の重なりの修正", () => {
  test("指す記録が無ければ、先に作ったほうだけを訊いて直す", async () => {
    const afterRepair = vi.fn(async () => undefined);
    setDuplicateIdRepairHost({ pendingRenameCharacterId: () => undefined, afterRepair });
    answers("甲");
    await repairDuplicateIds(work);
    expect(titles).toEqual(["先に作った人物はどれですか"]);
    expect(read(at("設定", "characters", "char_014_乙.json")).name).toBe("乙");
    expect(disk.has(character("乙"))).toBe(false);
    expect(infos.join()).toContain("「乙」は char_014");
    expect(afterRepair).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });

  test("伏線は作った時刻で決まるので、何も訊かない", async () => {
    disk.clear();
    const foreshadow = (name: string, createdAt: string): void =>
      put(at("設定", "foreshadows", `foreshadow_002_${name}.json`), {
        ...emptyForeshadow("foreshadow_002", name),
        createdAt,
      });
    foreshadow("鍵", "2026-12-02T00:00:00Z");
    foreshadow("時計", "2026-12-01T00:00:00Z");
    answers();
    await repairDuplicateIds(work);
    expect(titles).toEqual([]);
    expect(disk.has(at("設定", "foreshadows", "foreshadow_003_鍵.json"))).toBe(true);
    expect(disk.has(at("設定", "foreshadows", "foreshadow_002_時計.json"))).toBe(true);
  });

  describe("指す記録があるとき", () => {
    beforeEach(() => {
      put(at("設定", "abilities", "abil_001_火.json"), { ...emptyAbility("abil_001", "火"), userIds: ["char_013"] });
      put(at(".aiwriter", "voiceCast", "a.json"), {
        version: 1,
        episode: "001.md",
        entries: [
          { quote: "あ", nth: 0, speakerId: "char_013", speakerName: "甲" },
          { quote: "い", nth: 0, speakerId: "char_013", speakerName: "乙" },
          { quote: "う", nth: 0, speakerId: "char_013", speakerName: "乙" },
        ],
      });
    });

    test("記録ごとに訊き、最後に確かめてから書く。名前の合うほうは上に並べるだけ", async () => {
      //        先に作った  使い手  話者（甲）  話者（乙）2件 → 1件ずつ          確かめ
      answers("甲", "乙", "甲", "1件ずつ", "乙", "甲", "修正");
      await repairDuplicateIds(work);
      expect(errors).toEqual([]);
      expect(asked[3].slice(0, 3)).toEqual(["乙", "甲", "1件ずつ選ぶ"]);
      expect(read(at("設定", "abilities", "abil_001_火.json")).userIds).toEqual(["char_014"]);
      expect(
        read(at(".aiwriter", "voiceCast", "a.json")).entries.map((entry: { speakerId: string }) => entry.speakerId)
      ).toEqual(["char_013", "char_014", "char_013"]);
    });

    test("名前がそろっていれば、名前のとおりに分けることも選べる", async () => {
      disk.delete(at("設定", "abilities", "abil_001_火.json"));
      answers("甲", "名前のとおり", "修正");
      await repairDuplicateIds(work);
      expect(
        read(at(".aiwriter", "voiceCast", "a.json")).entries.map((entry: { speakerId: string }) => entry.speakerId)
      ).toEqual(["char_013", "char_014", "char_014"]);
    });

    test("どの窓でやめても、何も書かれていない", async () => {
      const all = ["甲", "乙", "甲", "1件ずつ", "乙", "甲", "修正"];
      const before = works();
      for (let step = 0; step < all.length; step++) {
        for (const leave of [undefined, "取りやめる"]) {
          answers(...all.slice(0, step), leave);
          await repairDuplicateIds(work);
          expect(titles.length, `${step}つ目でやめた`).toBeGreaterThan(step);
          expect(works(), `${step}つ目でやめた`).toEqual(before);
          titles = [];
        }
      }
    });
  });

  test("名前の変更の途中の人物は、直さずに止める", async () => {
    setDuplicateIdRepairHost({
      pendingRenameCharacterId: () => "char_013",
      afterRepair: async () => undefined,
    });
    const before = works();
    answers();
    await repairDuplicateIds(work);
    expect(String(warnings[0]?.[0])).toContain("名前の変更の途中");
    expect(works()).toEqual(before);
  });

  test("編集者モードでは直さず、ボタンも出さない", async () => {
    const mark = [{ duplicate: { directory: "characters", id: "char_013", files: [] } }];
    expect(canRepairDuplicateIds(mark)).toBe(true);
    const original = workspace.getConfiguration;
    workspace.getConfiguration = (() => ({
      get: (key: string, fallback?: unknown) => (key === "mode" ? "editor" : fallback),
    })) as never;
    try {
      expect(canRepairDuplicateIds(mark)).toBe(false);
      const before = works();
      answers();
      await repairDuplicateIds(work);
      expect(works()).toEqual(before);
    } finally {
      workspace.getConfiguration = original;
    }
  });
});

describe("知らせのボタン", () => {
  test("番号の重なりのときだけボタンを添える。答えを待たずに戻る", () => {
    window.showWarningMessage = ((...args: unknown[]) => {
      warnings.push(args);
      return new Promise(() => undefined);
    }) as never;
    showLoadErrorNotice(work, "warning", "壊れています", [{}]);
    showLoadErrorNotice(work, "warning", "重なっています", [
      { duplicate: { directory: "characters", id: "char_013", files: [] } },
    ]);
    expect(warnings).toEqual([["壊れています"], ["重なっています", DUPLICATE_ID_REPAIR_LABEL]]);
  });

  test("伏線の一覧の知らせから、押すだけで直る", async () => {
    const put2 = (name: string, day: string): void =>
      put(at("設定", "foreshadows", `foreshadow_001_${name}.json`), {
        ...emptyForeshadow("foreshadow_001", name),
        createdAt: `2026-12-${day}T00:00:00Z`,
      });
    put2("鍵", "01");
    put2("時計", "02");
    disk.delete(character("乙"));
    window.showWarningMessage = (async (...args: unknown[]) => {
      warnings.push(args);
      return args.includes(DUPLICATE_ID_REPAIR_LABEL) ? DUPLICATE_ID_REPAIR_LABEL : undefined;
    }) as never;
    answers();
    await openForeshadows(work).catch(() => undefined);
    await vi.waitFor(() =>
      expect(disk.has(at("設定", "foreshadows", "foreshadow_002_時計.json"))).toBe(true)
    );
    expect(warnings[0]).toContain(DUPLICATE_ID_REPAIR_LABEL);
  });
});
