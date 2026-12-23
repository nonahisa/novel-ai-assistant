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
import { commands, Uri, window, workspace } from "../support/vscodeStub";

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
    answers("別の人物", "甲");
    await repairDuplicateIds(work);
    expect(titles).toEqual(["この2件は、同じ人物ですか", "先に作った人物はどれですか"]);
    expect(read(at("設定", "characters", "char_014_乙.json")).name).toBe("乙");
    expect(disk.has(character("乙"))).toBe(false);
    expect(infos.join()).toContain("「乙」は char_014");
    // 2台で別々に直すと、また重なる
    expect(infos.join()).toContain("ほかのパソコンでも使っている作品なら");
    expect(afterRepair).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });

  test("伏線は作った時刻で決まるので、先に作ったほうは訊かない", async () => {
    disk.clear();
    const foreshadow = (name: string, createdAt: string): void =>
      put(at("設定", "foreshadows", `foreshadow_002_${name}.json`), {
        ...emptyForeshadow("foreshadow_002", name),
        createdAt,
      });
    foreshadow("鍵", "2026-12-02T00:00:00Z");
    foreshadow("時計", "2026-12-01T00:00:00Z");
    answers("別の伏線");
    await repairDuplicateIds(work);
    expect(titles).toEqual(["この2件は、同じ伏線ですか"]);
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
      //       同じか別か  先に作った  使い手  話者（甲）  話者（乙）2件 → 1件ずつ  確かめ
      answers("別の人物", "甲", "乙", "甲", "1件ずつ", "乙", "甲", "修正");
      await repairDuplicateIds(work);
      expect(errors).toEqual([]);
      expect(asked[4].slice(0, 3)).toEqual(["乙", "甲", "1件ずつ選ぶ"]);
      expect(read(at("設定", "abilities", "abil_001_火.json")).userIds).toEqual(["char_014"]);
      expect(
        read(at(".aiwriter", "voiceCast", "a.json")).entries.map((entry: { speakerId: string }) => entry.speakerId)
      ).toEqual(["char_013", "char_014", "char_013"]);
    });

    test("名前がそろっていれば、名前のとおりに分けることも選べる", async () => {
      disk.delete(at("設定", "abilities", "abil_001_火.json"));
      answers("別の人物", "甲", "名前のとおり", "修正");
      await repairDuplicateIds(work);
      expect(
        read(at(".aiwriter", "voiceCast", "a.json")).entries.map((entry: { speakerId: string }) => entry.speakerId)
      ).toEqual(["char_013", "char_014", "char_014"]);
    });

    test("どの窓でやめても、何も書かれていない", async () => {
      const all = ["別の人物", "甲", "乙", "甲", "1件ずつ", "乙", "甲", "修正"];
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

  /**
   * 1人を2台で別々に改名しても、同じ番号のファイルが2つできる。番号を分けると1人が2人に
   * なるので、作者が「同じ」と答えたら、どのファイルにも触らない。
   */
  describe("同じ資料と答えたとき", () => {
    let commandsRun: unknown[][];
    let notices: unknown[][];

    beforeEach(() => {
      commandsRun = [];
      notices = [];
      commands.executeCommand = (async (...args: unknown[]) => void commandsRun.push(args)) as never;
      window.showInformationMessage = (async (...args: unknown[]) => {
        notices.push(args);
        return args.includes("並べて表示") ? "並べて表示" : undefined;
      }) as never;
      put(at("設定", "abilities", "abil_001_火.json"), { ...emptyAbility("abil_001", "火"), userIds: ["char_013"] });
    });

    test("全部のファイルが1バイトも変わらず、名前と更新の時刻を見せて、並べて開ける", async () => {
      const afterRepair = vi.fn(async () => undefined);
      setDuplicateIdRepairHost({ pendingRenameCharacterId: () => undefined, afterRepair });
      const when = new Date(2026, 11, 23, 18, 10);
      put(character("甲"), { ...emptyCharacter("char_013", "甲"), updatedAt: when.toISOString() });
      // 更新の時刻の欄が空なら、ファイルの時刻を見る
      workspace.fs = memoryFs(disk, {
        readDirectory: "nested",
        fileStat: { type: 1, ctime: 0, mtime: new Date(2026, 11, 22, 9, 5).getTime(), size: 0 },
      });
      const before = works();
      answers("同じ人物");
      await repairDuplicateIds(work);

      expect(titles).toEqual(["この2件は、同じ人物ですか"]);
      expect(works()).toEqual(before);
      expect(errors).toEqual([]);
      expect(afterRepair).not.toHaveBeenCalled();
      expect(notices).toHaveLength(1);
      const [text] = notices[0];
      expect(text).toContain("char_013_甲.json（2026-12-23 18:10 更新）");
      expect(text).toContain("char_013_乙.json（2026-12-22 09:05 更新）");
      expect(text).not.toContain("削除");
      await vi.waitFor(() => expect(commandsRun).toHaveLength(1));
      const [command, left, right] = commandsRun[0] as [string, { fsPath: string }, { fsPath: string }];
      expect(command).toBe("vscode.diff");
      expect([left.fsPath, right.fsPath].sort()).toEqual([character("甲"), character("乙")].sort());
      expect(works()).toEqual(before);
    });

    test("似ているかで変わるのは答えの順だけ。決めるのは作者", async () => {
      answers(undefined);
      await repairDuplicateIds(work);
      expect(asked[0].slice(0, 2)).toEqual(["別の人物", "同じ人物"]);

      put(character("乙"), { ...emptyCharacter("char_013", "乙"), aliases: ["甲"] });
      answers(undefined);
      await repairDuplicateIds(work);
      expect(asked[1].slice(0, 2)).toEqual(["同じ人物", "別の人物"]);

      // 似ていても、別と答えれば分ける
      answers("別の人物", "甲", "甲", "修正");
      await repairDuplicateIds(work);
      expect(read(at("設定", "characters", "char_014_乙.json")).id).toBe("char_014");
    });

    test("3件のうち同じものが入っていれば、3件とも変えず、1つ目とほかを順に並べる", async () => {
      put(character("丙"), emptyCharacter("char_013", "丙"));
      const before = works();
      answers("同じ人物が入っている");
      await repairDuplicateIds(work);
      expect(titles).toEqual(["この3件は、どれも別の人物ですか"]);
      expect(works()).toEqual(before);
      await vi.waitFor(() => expect(commandsRun).toHaveLength(2));
    });

    test("3件とも別なら、2件に空いた番号を付ける", async () => {
      put(character("丙"), emptyCharacter("char_013", "丙"));
      answers("どれも別の人物", "甲", "丙", "修正");
      await repairDuplicateIds(work);
      expect(errors).toEqual([]);
      const names = [...works().keys()].map((file) => nodePath.basename(file));
      expect(names.filter((name) => /^char_01[45]_[乙丙]\.json$/.test(name))).toHaveLength(2);
    });

    const twoFires = (second: object): void => {
      put(at("設定", "abilities", "abil_001_火.json"), emptyAbility("abil_001", "火"));
      put(at("設定", "abilities", "abil_001_氷.json"), { ...emptyAbility("abil_001", "氷"), ...second });
    };

    test("ほかの重なりは直し、同じと答えた組だけを残す。残した組で催促しない", async () => {
      twoFires({});
      const before = works();
      // 能力の組が先に並ぶ
      answers("別の能力", "火", "同じ人物");
      await repairDuplicateIds(work);
      expect(errors).toEqual([]);
      expect(disk.has(at("設定", "abilities", "abil_002_氷.json"))).toBe(true);
      for (const name of ["甲", "乙"]) {
        expect(disk.get(character(name))).toEqual(before.get(character(name)));
      }
      expect(warnings).toEqual([]);
      expect(notices.map(([text]) => String(text).slice(0, 12))).toEqual([
        "番号の重なりを直しました",
        "同じ人物の2つのファイル",
      ]);
    });

    test("ほかの重なりを直すと同じと答えたファイルまで書き換わるなら、何も書かない", async () => {
      twoFires({});
      put(character("甲"), { ...emptyCharacter("char_013", "甲"), abilities: [{ name: "火", abilityId: "abil_001", proficiency: null, note: null }] });
      const before = works();
      answers("別の能力", "火", "氷", "同じ人物");
      await repairDuplicateIds(work);
      expect(works()).toEqual(before);
      expect(String(warnings[0]?.[0])).toContain("まだ直していません");
    });

    test("前の直しが途中で止まっていれば、同じか別かを訊き直さずに続きをする", async () => {
      put(at("設定", "characters", "char_014_乙.json"), emptyCharacter("char_014", "乙"));
      put(at("設定", "abilities", "abil_001_火.json"), emptyAbility("abil_001", "火"));
      answers();
      await repairDuplicateIds(work);
      expect(titles).toEqual([]);
      expect(disk.has(character("乙"))).toBe(false);
      expect(disk.has(character("甲"))).toBe(true);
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

  test("伏線の一覧の知らせから直せる", async () => {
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
    answers("別の伏線");
    await openForeshadows(work).catch(() => undefined);
    await vi.waitFor(() =>
      expect(disk.has(at("設定", "foreshadows", "foreshadow_002_時計.json"))).toBe(true)
    );
    expect(warnings[0]).toContain(DUPLICATE_ID_REPAIR_LABEL);
  });
});
