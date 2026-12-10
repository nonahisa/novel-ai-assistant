/**
 * 「千本ノック」の流れ（設計書6.110.6）：型 → 時間 → お題 → 修行の1本ができて開く。置き場の決め方も見る。
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { basename, isSamePath, join } from "../../../src/core/paths";
import { PRACTICE_DIR } from "../../../src/core/practiceFile";
import { PracticeRecordStore } from "../../../src/core/practiceRecordStore";
import { PRACTICE_FOLDER_KEY, runPracticeKnock } from "../../../src/features/practiceKnock";
import { practiceEntriesOf, withPracticeEntry } from "../../../src/models/practiceRecord";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { FileType, lastQuickPick, resetLastQuickPick, Uri, window, workspace } from "../support/vscodeStub";

const LIBRARY = absPath("novels");
const PRACTICE = join(LIBRARY, PRACTICE_DIR);
const AT = new Date(2026, 8, 23, 14, 30);

const work = (title: string, parent = LIBRARY): WorkEntry => ({
  id: title,
  title,
  folderPath: join(parent, title),
  registeredAt: "2026-09-01T00:00:00.000Z",
});
const TWO = [work("作品A"), work("作品B")];

interface Pick {
  title: string;
  details: Array<string | undefined>;
  labels: string[];
}

let disk: Map<string, Uint8Array>;
let state: Map<string, unknown>;
let picks: Pick[];
/** 選ぶ窓への答え（順に使う）。時間の窓（createQuickPick）の答えもここから取る */
let answers: string[];
let chosenFolder: string | undefined;
let folderDialogs: number;
let opened: string[];
let errors: string[];
let warnings: string[];
const saved = { ...window };

const put = (location: string, text = ""): void =>
  void disk.set(Uri.file(location).fsPath, new TextEncoder().encode(text));
const read = (location: string): string => new TextDecoder().decode(disk.get(Uri.file(location).fsPath));
const practiceFiles = (folder = PRACTICE): string[] =>
  [...disk.keys()]
    .filter((key) => key.startsWith(Uri.file(folder).fsPath) && key.endsWith(".md"))
    .map((key) => basename(key));

async function run(
  works: readonly WorkEntry[] = TWO,
  again?: { kind: "opening" | "short"; minutes: number }
): Promise<void> {
  const stores = new Map<string, PracticeRecordStore>();
  const store = (folder: string): PracticeRecordStore => {
    const known = stores.get(folder) ?? new PracticeRecordStore(folder);
    stores.set(folder, known);
    return known;
  };
  let seed = 3;
  const running = runPracticeKnock(
    {
      works,
      state: {
        get: <T>(key: string) => state.get(key) as T | undefined,
        update: async (key, value) => void state.set(key, value),
      },
      sessions: {
        load: (folder) => store(folder).load(),
        start: async (folder, entry) =>
          void (await store(folder).update((book) => withPracticeEntry(book, entry))),
      },
      openManuscript: async (filePath) => void opened.push(filePath),
      now: () => AT,
      random: () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647,
    },
    again
  );
  // 時間の窓は createQuickPick。出たら、選ばれている行を控えてから答える
  let done = false;
  const finished = running.finally(() => (done = true));
  for (let n = 0; n < 200 && !done; n += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const picker = lastQuickPick;
    if (!picker?.shown) continue;
    resetLastQuickPick();
    picks.push({
      title: picker.title,
      labels: picker.items.map((item) => item.label),
      details: picker.items.map((item) => item.detail as string | undefined),
    });
    const wanted = answers.shift();
    const row =
      wanted === undefined ? undefined : wanted === "既定" ? picker.activeItems[0] : picker.items.find((item) => item.label === wanted);
    if (row) picker.accept(row);
    else picker.hide();
  }
  await finished;
}

beforeEach(() => {
  disk = new Map();
  state = new Map();
  picks = [];
  answers = [];
  chosenFolder = undefined;
  folderDialogs = 0;
  opened = [];
  errors = [];
  warnings = [];
  resetLastQuickPick();
  workspace.fs = memoryFs(disk, {
    readDirectory: "nested",
    fileStat: { type: FileType.File },
    folderStat: { type: FileType.Directory },
  });
  workspace.getConfiguration = () => ({
    get: <T>(_key: string, defaultValue: T): T => defaultValue,
  });
  Object.assign(window, {
    showQuickPick: async (
      items: Array<{ label: string; detail?: string }>,
      options: { title: string }
    ) => {
      picks.push({
        title: options.title,
        details: items.map((item) => item.detail),
        labels: items.map((item) => item.label),
      });
      const wanted = answers.shift();
      return items.find((item) => item.label === wanted);
    },
    showOpenDialog: async () => {
      folderDialogs += 1;
      return chosenFolder === undefined ? undefined : [Uri.file(chosenFolder)];
    },
    showErrorMessage: async (text: string) => void errors.push(text),
    showWarningMessage: async (text: string) => void warnings.push(text),
    showInformationMessage: async () => undefined,
  });
  put(join(LIBRARY, "作品A", "本文", "第1話.md"), "本文");
  put(join(LIBRARY, "作品B", "本文", "第1話.md"), "本文");
});

afterEach(() => {
  Object.assign(window, saved);
});

describe("型 → 時間 → お題", () => {
  test("書庫の「修行」に1本でき、記録が入り、そのファイルが開く", async () => {
    answers = ["書き出し", "既定", "このお題で始める"];
    await run();
    expect(picks[0]).toMatchObject({ title: "千本ノック", labels: ["書き出し", "短編", "$(close) 取りやめる"] });
    expect(picks[1]).toMatchObject({ title: "千本ノック：書き出し", labels: ["5分", "10分", "15分", "$(close) 取りやめる"] });
    const theme = picks[2].title.replace("お題：", "");
    expect(picks[2].labels).toEqual(["このお題で始める", "引き直す", "$(close) 取りやめる"]);

    const file = join(PRACTICE, `2026-09-23_1430_書き出し_${theme}.md`);
    expect(opened).toEqual([file]);
    const constraints = (picks[2].details[0] ?? "").split("／");
    expect(read(file)).toBe([`【お題】${theme}`, "書き出し・10分", ...constraints, "", "【本文】", ""].join("\n"));
    const entries = practiceEntriesOf(await new PracticeRecordStore(PRACTICE).load());
    expect(entries).toEqual([
      {
        fileName: basename(file),
        kind: "opening",
        theme,
        constraints,
        startedAt: AT.toISOString(),
        limitMinutes: 10,
        inTimeChars: null,
        finishedAt: null,
        totalChars: null,
      },
    ]);
    expect(folderDialogs).toBe(0);
    expect(errors).toEqual([]);
  });

  test("短編の時間の既定は30分", async () => {
    answers = ["短編", "既定", "このお題で始める"];
    await run();
    expect(picks[1].labels).toEqual(["15分", "30分", "45分", "60分", "$(close) 取りやめる"]);
    expect(read(opened[0])).toContain("短編・30分");
  });

  test("［引き直す］たびに題材が変わり、見送ったものはもう出ない", async () => {
    answers = ["書き出し", "5分", ...Array.from({ length: 15 }, () => "引き直す"), "このお題で始める"];
    await run();
    const themes = picks.filter((pick) => pick.title.startsWith("お題：")).map((pick) => pick.title);
    expect(themes).toHaveLength(16);
    expect(new Set(themes).size).toBe(16);
    expect(practiceFiles()).toHaveLength(1);
  });

  test.each([
    [["$(close) 取りやめる"]],
    [["書き出し"]],
    [["書き出し", "5分", "$(close) 取りやめる"]],
    [["書き出し", "5分", "引き直す"]],
  ])("途中で閉じたら（%j）、何も作らない", async (given) => {
    answers = given;
    const before = disk.size;
    await run();
    expect(disk.size).toBe(before);
    expect(opened).toEqual([]);
    expect(state.size).toBe(0);
  });

  test("［もう1本］は、お題の窓から始まる", async () => {
    answers = ["このお題で始める"];
    await run(TWO, { kind: "short", minutes: 45 });
    expect(picks).toHaveLength(1);
    expect(read(opened[0])).toContain("短編・45分");
  });

  test("同じ名前のファイルがあれば、書き換えずに番号を足す", async () => {
    answers = ["このお題で始める"];
    await run(TWO, { kind: "short", minutes: 45 });
    const first = opened[0];
    // 記録だけを消すと、同じ乱数で同じお題になる
    disk.delete(Uri.file(join(PRACTICE, "記録.json")).fsPath);
    put(first, "もう書いた文");
    answers = ["このお題で始める"];
    await run(TWO, { kind: "short", minutes: 45 });
    expect(opened[1]).toBe(first.replace(/\.md$/, "_2.md"));
    expect(read(first)).toBe("もう書いた文");
  });

  test("記録が壊れていたら、お題を出す前に止め、書き換えない", async () => {
    put(join(PRACTICE, "記録.json"), "{ 壊れた");
    answers = ["書き出し", "5分", "このお題で始める"];
    await run();
    expect(picks).toHaveLength(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^千本ノックを始めていません。/);
    expect(practiceFiles()).toEqual([]);
    expect(read(join(PRACTICE, "記録.json"))).toBe("{ 壊れた");
  });
});

describe("置き場", () => {
  const start = { kind: "opening", minutes: 5 } as const;

  test("新しく作った「修行」には、同期に入れないための .gitignore を置く。前からあるフォルダーには置かない", async () => {
    answers = ["このお題で始める"];
    await run(TWO, start);
    expect(read(join(PRACTICE, ".gitignore"))).toBe("*\n");
    disk.delete(Uri.file(join(PRACTICE, ".gitignore")).fsPath);
    answers = ["このお題で始める"];
    await run(TWO, start);
    expect(disk.has(Uri.file(join(PRACTICE, ".gitignore")).fsPath)).toBe(false);
  });

  test("作品が1つでも、書庫が git の置き場なら訊かない", async () => {
    put(join(LIBRARY, ".git", "HEAD"), "ref");
    answers = ["このお題で始める"];
    await run([TWO[0]], start);
    expect(folderDialogs).toBe(0);
    expect(practiceFiles()).toHaveLength(1);
  });

  test("書庫を使わない作者（作品が無い・1つだけ）は場所を選び、次からは訊かない", async () => {
    const place = absPath("docs");
    for (const works of [[], [TWO[0]]]) {
      disk.delete(Uri.file(join(place, PRACTICE_DIR, "記録.json")).fsPath);
      state.clear();
      folderDialogs = 0;
      chosenFolder = place;
      answers = ["このお題で始める"];
      await run(works, start);
      expect(folderDialogs).toBe(1);
      expect(isSamePath(String(state.get(PRACTICE_FOLDER_KEY)), join(place, PRACTICE_DIR))).toBe(true);
      answers = ["このお題で始める"];
      await run(works, start);
      expect(folderDialogs).toBe(1);
    }
    expect(practiceFiles()).toEqual([]);
    expect(practiceFiles(join(place, PRACTICE_DIR))).toHaveLength(4);
  });

  test("選ぶ窓を閉じたら何も作らない", async () => {
    await run([], start);
    expect(folderDialogs).toBe(1);
    expect(opened).toEqual([]);
  });

  test("書庫が分かれていれば、どれにするかを選ぶ", async () => {
    const other = absPath("文庫");
    const works = [...TWO, work("作品C", other), work("作品D", other)];
    answers = ["$(library) 文庫", "このお題で始める"];
    await run(works, start);
    expect(picks[0].labels).toEqual(["$(library) novels", "$(library) 文庫", "$(folder) ほかの場所", "$(close) 取りやめる"]);
    expect(practiceFiles(join(other, PRACTICE_DIR))).toHaveLength(1);
  });

  test("覚えた場所が無くなっていたら、決め直す", async () => {
    state.set(PRACTICE_FOLDER_KEY, absPath("消した", PRACTICE_DIR));
    answers = ["このお題で始める"];
    await run(TWO, start);
    expect(state.get(PRACTICE_FOLDER_KEY)).toBe(PRACTICE);
  });

  test("「修行」という名前の作品があれば、その中には置かず、場所を選んでもらう", async () => {
    put(join(PRACTICE, "本文", "第1話 弟子入り.md"), "本文");
    chosenFolder = absPath("docs");
    answers = ["このお題で始める"];
    await run(TWO, start);
    expect(folderDialogs).toBe(1);
    expect(practiceFiles(join(absPath("docs"), PRACTICE_DIR))).toHaveLength(1);
  });

  test("作品の中を選んだら断る", async () => {
    chosenFolder = join(LIBRARY, "作品A");
    await run([], start);
    expect(warnings).toHaveLength(1);
    expect(opened).toEqual([]);
  });
});
