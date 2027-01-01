import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ログの書き先の作品は在るものとして扱う（作り物の道はディスクに無い）。無い作品へ書かない決まりは
// `core/logMissingWork.test.ts` が見る（2026-11-14）
vi.mock("../../../src/core/workFolderPresence", () => ({
  isWorkFolderPresent: async () => true,
  findMissingWorks: async () => [],
}));
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { zipSync } from "fflate";
import {
  commands,
  FileSystemError,
  window,
  workspace,
} from "../support/vscodeStub";
import * as paths from "../../../src/core/paths";
import { setFallbackLogRoot, useLogFile } from "../../../src/core/logger";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import type { PickedBackup } from "../../../src/features/importWorkFromZip";
import { fsPathOf } from "../support/osPath";

/**
 * 相談パネルへ持ち込まれたバックアップを捌く（作者の依頼、2026-09-23）。
 *
 * 見るのは次の4つ——**どれも「書かないこと」と「書くこと」を対で確かめる**
 * （止まるほうだけを試すと、何もしない実装が満点になる）。
 *
 * 1. 当たった作品には、確かめたあとで章といいねだけを足す
 * 2. **原稿は1バイトも変わらない**（本文の違いは記録へ書き出すだけ）
 * 3. 押さなければ何も書かない
 * 4. 当たらなければ、確かめてから新しい作品として取り込む道へ渡す
 *
 * ファイルは作らず、覚え書きの上で動かす（作者の原稿の近くで試験を走らせない）。
 */

const scanned: EpisodeFile[] = [];
const LIBRARY = fsPathOf("小説");
const WORK_FOLDER = paths.join(LIBRARY, "眠りから覚めたら");
const MANUSCRIPT = paths.join(WORK_FOLDER, "本文");
const SETTINGS = paths.join(WORK_FOLDER, "設定");
const CHAPTERS = paths.join(SETTINGS, "章立て.json");
const POSTING = paths.join(SETTINGS, "投稿状態.json");

/** 作品ごとの話（本文の一致率の試験用）。無い作品は `scanned` を返す */
const scannedByFolder = new Map<string, EpisodeFile[]>();
/** 走査された作品フォルダー（IDで当たったら本文を読まないことを見る） */
const scannedFolders: string[] = [];

/**
 * 走査が読んだバイトを添える作品（本物の `scanWork(work, { keepBytes: true })` と同じく、
 * 鍵は話の `filePath`）。本文の一致率がそれを使い回し、読み直さないことを見る
 */
const scanBytesFolders = new Set<string>();

vi.mock("../../../src/core/scanner", () => ({
  scanWork: async (work: { folderPath: string }, options?: { keepBytes?: boolean }) => ({
    ...(scannedFolders.push(work.folderPath) ? {} : {}),
    ...(options?.keepBytes && scanBytesFolders.has(work.folderPath)
      ? {
          bytes: new Map(
            (scannedByFolder.get(work.folderPath) ?? []).map((episode) => [
              episode.filePath,
              disk.get(episode.filePath) ?? new Uint8Array(),
            ])
          ),
        }
      : {}),
    episodes: scannedByFolder.get(work.folderPath) ?? scanned,
    stats: {},
    manuscriptDir: MANUSCRIPT,
    workInfoFiles: [],
    timing: {},
  }),
}));

const { receiveBackup } = await import("../../../src/features/backupDrop");

const SEP = (n: number) =>
  `------------------------- エピソード${n}開始 -------------------------`;

interface Spec {
  n: number;
  title: string;
  body: string;
  part?: [number, string];
  likes?: number;
}

function block(spec: Spec): string[] {
  return [
    SEP(spec.n),
    ...(spec.part ? [`【第${spec.part[0]}章】`, spec.part[1], ""] : []),
    "【エピソードタイトル】",
    `${spec.n}話　${spec.title}`,
    "",
    "【本文】",
    spec.body,
    "",
    ...(spec.likes === undefined ? [] : ["【リアクション】", `いいね: ${spec.likes}件`, ""]),
  ];
}

/** 作者のなろうの合本（N5078JI.txt）の形だけを写した材料 */
const SPECS: Spec[] = [
  { n: 1, title: "目覚め", part: [1, "主治医"], body: "　目が覚めた。", likes: 19 },
  { n: 2, title: "検査", body: "　検査が続く。", likes: 16 },
  { n: 3, title: "外へ", part: [2, "学園"], body: "　外は明るかった。", likes: 15 },
];

function narouZip(specs: Spec[] = SPECS, title = "眠りから覚めたら"): Uint8Array {
  const text = [
    "【Nコード】",
    "N5078JI",
    "",
    "【タイトル】",
    title,
    "",
    ...specs.flatMap(block),
  ].join("\n");
  return zipSync({ "N5078JI.txt": new TextEncoder().encode(text) });
}

const disk = new Map<string, Uint8Array>();
/** `workspace.fs.readFile` で読まれた道（読み直していないことを見る） */
const readPaths: string[] = [];

function put(file: string, text: string): void {
  disk.set(file, new TextEncoder().encode(text));
}

function text(file: string): string | undefined {
  const bytes = disk.get(file);
  return bytes ? new TextDecoder().decode(bytes) : undefined;
}

/** 手元：分け済みの話ごとのファイル（CRLF。原稿が変わらないことを1バイト単位で見る） */
function putSplitManuscript(specs: Spec[] = SPECS): void {
  scanned.length = 0;
  for (const spec of specs) {
    const fileName = `${String(spec.n).padStart(4, "0")}.txt`;
    const filePath = paths.join(MANUSCRIPT, fileName);
    put(filePath, block(spec).join("\r\n"));
    scanned.push({
      filePath,
      fileName,
      ext: ".txt",
      chapterStart: spec.n,
      chapterEnd: spec.n,
      subtitle: null,
      kind: "本編",
      isInitialName: false,
      counts: { net: 0, gross: 0, lines: 0, paragraphs: 0, manuscriptLines: 0 },
      hasMetadata: false,
      metaTitle: null,
      declaredCharCount: null,
      metaUpdatedAt: null,
      hasConflictMarkers: false,
      collectedCount: null,
    } as EpisodeFile);
  }
}

function manuscriptSnapshot(): Map<string, string> {
  return new Map(
    [...disk.entries()]
      .filter(([name]) => name.startsWith(MANUSCRIPT))
      .map(([name, bytes]) => [name, Buffer.from(bytes).toString("hex")])
  );
}

const WORK: WorkEntry = {
  id: "w-sleep",
  title: "コールドスリープ",
  folderPath: WORK_FOLDER,
  registeredAt: "2026-09-23T00:00:00.000Z",
};
const OTHER: WorkEntry = {
  id: "w-other",
  title: "教科書チート",
  folderPath: paths.join(LIBRARY, "教科書チート"),
  registeredAt: "2026-09-23T00:00:00.000Z",
};

/** 台帳にNコードを書いておく（作品IDで当たる形） */
function putNcodeLedger(): void {
  put(
    POSTING,
    JSON.stringify({
      schemaVersion: "1",
      sites: [],
      siteProfiles: [{ site: "narou", workId: "n5078ji" }],
      posts: [],
      rankings: [],
      readerStats: [],
    })
  );
}

const modals: Array<{ message: string; detail: string; buttons: string[] }> = [];
let modalAnswer: (message: string, buttons: string[]) => string | undefined;
const executed: string[] = [];
let quickPickItems: Array<{ label: string; description?: string; work?: WorkEntry }> = [];
let quickPickAnswer: ((items: typeof quickPickItems) => unknown) | undefined;

const original = {
  showInformationMessage: window.showInformationMessage,
  showQuickPick: window.showQuickPick,
  executeCommand: commands.executeCommand,
  fs: workspace.fs,
};

beforeEach(() => {
  disk.clear();
  scanned.length = 0;
  scannedByFolder.clear();
  scannedFolders.length = 0;
  scanBytesFolders.clear();
  readPaths.length = 0;
  modals.length = 0;
  executed.length = 0;
  quickPickItems = [];
  quickPickAnswer = undefined;
  modalAnswer = (_message, buttons) => buttons[0];

  workspace.fs = {
    createDirectory: async () => undefined,
    readFile: async (uri: { fsPath: string }) => {
      readPaths.push(uri.fsPath);
      const bytes = disk.get(uri.fsPath);
      if (!bytes) throw new FileSystemError(uri.fsPath, "FileNotFound");
      return bytes;
    },
    writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
      disk.set(uri.fsPath, bytes);
    },
    rename: async (
      from: { fsPath: string },
      to: { fsPath: string },
      options?: { overwrite?: boolean }
    ) => {
      const bytes = disk.get(from.fsPath);
      if (!bytes) throw new FileSystemError(from.fsPath, "FileNotFound");
      if (!options?.overwrite && disk.has(to.fsPath)) {
        throw new FileSystemError(to.fsPath, "FileExists");
      }
      disk.set(to.fsPath, bytes);
      disk.delete(from.fsPath);
    },
    delete: async (uri: { fsPath: string }) => {
      disk.delete(uri.fsPath);
    },
    stat: async (uri: { fsPath: string }) => {
      if (!disk.has(uri.fsPath)) throw new FileSystemError(uri.fsPath, "FileNotFound");
      return { type: 1, ctime: 0, mtime: 0, size: 0 };
    },
  } as unknown as typeof workspace.fs;

  window.showInformationMessage = (async (
    message: string,
    options?: { modal?: boolean; detail?: string },
    ...items: string[]
  ) => {
    if (options && typeof options === "object" && options.modal) {
      modals.push({ message, detail: options.detail ?? "", buttons: items });
      return modalAnswer(message, items);
    }
    return undefined;
  }) as typeof window.showInformationMessage;
  window.showQuickPick = (async (items: unknown) => {
    quickPickItems = items as typeof quickPickItems;
    return quickPickAnswer ? quickPickAnswer(quickPickItems) : undefined;
  }) as typeof window.showQuickPick;
  commands.executeCommand = (async (command: string) => {
    executed.push(command);
    return undefined;
  }) as typeof commands.executeCommand;
});

afterEach(() => {
  window.showInformationMessage = original.showInformationMessage;
  window.showQuickPick = original.showQuickPick;
  commands.executeCommand = original.executeCommand;
  workspace.fs = original.fs;
});

describe("既にある作品に当たったとき", () => {
  it("当たった作品と、足すものの一覧を見せてから確かめる", async () => {
    putSplitManuscript();
    putNcodeLedger();

    await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [OTHER, WORK] }
    );

    expect(modals).toHaveLength(1);
    expect(modals[0].message).toBe(
      "「コールドスリープ」と一致しました（Nコード（N5078JI）が一致）。取り込みますか？"
    );
    expect(modals[0].detail).toContain("章：2個立てます");
    expect(modals[0].detail).toContain("いいね3話分");
    expect(modals[0].detail).toContain("本文の違い：ありません");
    expect(modals[0].buttons).toEqual(["取り込む"]);
  });

  it("押すと章といいねだけが台帳に入り、**原稿は1バイトも変わらない**", async () => {
    putSplitManuscript();
    putNcodeLedger();
    const before = manuscriptSnapshot();

    const result = await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [OTHER, WORK] }
    );

    expect(result?.message).toBe("「コールドスリープ」へ取り込みました：章2・いいね3話分");
    expect(JSON.parse(text(CHAPTERS) ?? "{}").chapters).toEqual([
      { name: "主治医", startEpisodePath: "本文/0001.txt" },
      { name: "学園", startEpisodePath: "本文/0003.txt" },
    ]);
    const ledger = JSON.parse(text(POSTING) ?? "{}");
    expect(
      ledger.readerStats.map((row: { episode?: number; metrics: unknown; source: string }) => [
        row.episode,
        row.metrics,
        row.source,
      ])
    ).toEqual([
      [1, { likes: 19 }, "backup"],
      [2, { likes: 16 }, "backup"],
      [3, { likes: 15 }, "backup"],
    ]);
    expect(manuscriptSnapshot()).toEqual(before);
  });

  it("**本文が違う話は、記録へ書き出すだけで原稿は書き換えない**", async () => {
    // 手元で2話を直してある（まだ投稿していない）
    putSplitManuscript(
      SPECS.map((spec) => (spec.n === 2 ? { ...spec, body: "　手元で直した場面。" } : spec))
    );
    putNcodeLedger();
    const before = manuscriptSnapshot();

    const result = await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [WORK] }
    );

    expect(modals[0].detail).toContain("本文の違い：1話（2話　検査）");
    expect(modals[0].detail).toContain("原稿は書き換えません");
    expect(result?.message).toContain("本文の違い1話");
    expect(result?.recordPath).toBeDefined();
    const record = text(result?.recordPath ?? "") ?? "";
    expect(record).toContain("- 　手元で直した場面。");
    expect(record).toContain("+ 　検査が続く。");
    expect(manuscriptSnapshot()).toEqual(before);
  });

  it("**提案パネルへの口があれば、違い1か所ずつを並べる（原稿はまだ書き換えない）**", async () => {
    putSplitManuscript(
      SPECS.map((spec) => (spec.n === 2 ? { ...spec, body: "　手元で直した場面。" } : spec))
    );
    putNcodeLedger();
    const before = manuscriptSnapshot();
    const shown: Array<{ work: WorkEntry; proposals: unknown[] }> = [];

    const result = await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      {
        works: [WORK],
        showProposals: (work, proposals) => shown.push({ work, proposals: [...proposals] }),
      }
    );

    expect(modals[0].detail).toContain("・本文の違い：1話（1か所）。提案パネルに並べます");
    expect(shown).toHaveLength(1);
    expect(shown[0].work).toBe(WORK);
    expect(shown[0].proposals).toEqual([
      expect.objectContaining({
        filePath: paths.join(MANUSCRIPT, "0002.txt"),
        episodeLabel: "2話　検査",
        // 区切り行・【エピソードタイトル】・題・空行・【本文】の次（6行目）
        startLine: 6,
        local: ["　手元で直した場面。"],
        backup: ["　検査が続く。"],
      }),
    ]);
    expect(result?.message).toContain("1か所を提案パネルに並べました");
    // 「違いを見る」の記録も残す
    expect(result?.recordPath).toBeDefined();
    expect(manuscriptSnapshot()).toEqual(before);
  });

  it("押さなければ、台帳も記録も書かない", async () => {
    putSplitManuscript();
    putNcodeLedger();
    const ledgerBefore = text(POSTING);
    modalAnswer = () => undefined;

    const result = await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [WORK] }
    );

    expect(result).toBeUndefined();
    expect(text(CHAPTERS)).toBeUndefined();
    expect(text(POSTING)).toBe(ledgerBefore);
  });

  it("**台帳に章があれば、章は立てずにいいねだけ足す**", async () => {
    putSplitManuscript();
    putNcodeLedger();
    const authored = JSON.stringify({
      schemaVersion: "1",
      chapters: [{ name: "作者の章", startEpisodePath: "本文/0002.txt" }],
    });
    put(CHAPTERS, authored);

    const result = await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [WORK] }
    );

    expect(modals[0].detail).toContain("既に1個あるため、立てません");
    expect(text(CHAPTERS)).toBe(authored);
    expect(result?.message).toBe("「コールドスリープ」へ取り込みました：いいね3話分");
  });

  it("**手元に無い話は、題を並べて確かめてから、新しい話のファイルとして足す**（作者の裁定、2026-09-23）", async () => {
    // 手元は2話まで。バックアップには3話（章「学園」の始まり）まである
    putSplitManuscript(SPECS.slice(0, 2));
    putNcodeLedger();
    const before = manuscriptSnapshot();

    const result = await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [WORK] }
    );

    expect(modals[0].detail).toContain(
      "・手元にない話：1話。新しい話のファイルとして追加します（既存の話は変更しません）\n　・3話　外へ"
    );
    expect(modals[0].detail).toContain("追加するファイル：0003.txt");
    expect(modals[0].buttons).toEqual(["取り込む", "話は足さずに取り込む"]);

    // 手元の話の名前の流儀（0001.txt）に合わせた名前で、区切り行ごと足す
    const added = text(paths.join(MANUSCRIPT, "0003.txt")) ?? "";
    expect(added.startsWith(SEP(3))).toBe(true);
    expect(added).toContain("　外は明るかった。");
    expect(added).toContain("いいね: 15件");
    // **既にあった話は1バイトも変わらない**
    for (const [name, hex] of before) {
      expect(manuscriptSnapshot().get(name)).toBe(hex);
    }
    expect(result?.message).toContain("新しい話1話");
  });

  it("**手元の話を読めないときは、始める前に止める**（読めない第2話を「手元に無い」と数えて二重に足さない）", async () => {
    putSplitManuscript();
    putNcodeLedger();
    // 第2話は在るのに読めない（ほかのアプリがつかんでいる）。作者が題を付けた名前なので、足す名前とぶつからない
    const held = paths.join(MANUSCRIPT, "0002_検査.txt");
    disk.set(held, disk.get(scanned[1].filePath) ?? new Uint8Array());
    disk.delete(scanned[1].filePath);
    scanned[1] = { ...scanned[1], filePath: held, fileName: "0002_検査.txt" };
    const real = workspace.fs.readFile;
    workspace.fs.readFile = (async (uri: { fsPath: string }) => {
      if (uri.fsPath === held) throw new FileSystemError("つかまれています", "Unavailable");
      return real(uri as never);
    }) as typeof workspace.fs.readFile;
    const before = manuscriptSnapshot();

    const result = await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [WORK] }
    );

    expect(manuscriptSnapshot()).toEqual(before);
    expect(modals).toEqual([]);
    expect(result?.message).toContain("取り込んでいません");
    expect(result?.message).toContain("0002_検査.txt");
  });

  it("「話は足さずに取り込む」なら、話のファイルは作らない（ほかは足す）", async () => {
    putSplitManuscript(SPECS.slice(0, 2));
    putNcodeLedger();
    const before = manuscriptSnapshot();
    modalAnswer = (_message, buttons) => buttons.find((button) => button.startsWith("話は足さず"));

    const result = await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [WORK] }
    );

    expect(manuscriptSnapshot()).toEqual(before);
    expect(result?.message).not.toContain("新しい話");
    expect(result?.message).toContain("いいね3話分");
  });

  it("**同じ名前のファイルが既にあれば上書きせず、足せなかったと言う**", async () => {
    putSplitManuscript(SPECS.slice(0, 2));
    putNcodeLedger();
    // 一覧には出ていない（走査に載っていない）が、同じ名前のファイルがある
    const occupied = paths.join(MANUSCRIPT, "0003.txt");
    put(occupied, "作者の下書き");

    const result = await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [WORK] }
    );

    expect(text(occupied)).toBe("作者の下書き");
    expect(result?.message).toContain("追加できなかった話1話");
  });

  it("章のある作品では、足した話から始まる章を台帳の末尾へ足す（作者の章は変えない）", async () => {
    putSplitManuscript(SPECS.slice(0, 2));
    putNcodeLedger();
    put(
      CHAPTERS,
      JSON.stringify({
        schemaVersion: "1",
        chapters: [{ name: "作者の章", startEpisodePath: "本文/0001.txt" }],
      })
    );

    await receiveBackup({ fileName: "N5078JI.zip", bytes: narouZip() }, { works: [WORK] });

    expect(JSON.parse(text(CHAPTERS) ?? "{}").chapters).toEqual([
      { name: "作者の章", startEpisodePath: "本文/0001.txt" },
      { name: "学園", startEpisodePath: "本文/0003.txt" },
    ]);
  });

  it("話を足したら、作品一覧と執筆量の基準を直す口を呼ぶ", async () => {
    putSplitManuscript(SPECS.slice(0, 2));
    putNcodeLedger();
    const refreshed: string[] = [];

    await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [WORK], afterEpisodesAdded: async (work) => void refreshed.push(work.id) }
    );

    expect(refreshed).toEqual([WORK.id]);
  });

  it("題で当たったときも、決めつけずに確かめる", async () => {
    putSplitManuscript();
    const titled: WorkEntry = { ...WORK, title: "眠りから覚めたら" };

    await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [titled] }
    );

    expect(modals[0].message).toBe("「眠りから覚めたら」と一致しました（題が一致）。取り込みますか？");
  });

  it("候補が曖昧なら、作品を選ばせる（候補を先頭に、新しい作品も選べる）", async () => {
    putSplitManuscript();
    // フォルダー名も別にする（同じなら、フォルダー名で題が一致して当たりになる）
    const variant: WorkEntry = {
      ...WORK,
      title: "眠りから覚めたら　～別視点～",
      folderPath: paths.join(LIBRARY, "眠りから覚めたら　～別視点～"),
    };
    quickPickAnswer = (items) => items.find((item) => item.work?.id === WORK.id);

    await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [OTHER, variant] }
    );

    // 候補には何で当たったかを添える（本文の一致率と並べるため。本文はここでは短すぎて測らない）
    expect(quickPickItems[0]).toMatchObject({
      label: variant.title,
      description: "候補・題の一部が一致",
    });
    expect(quickPickItems.map((item) => item.label)).toContain("$(add) 新しい作品として取り込む");
    // 選んだあとも、足すものの一覧で確かめる
    expect(modals[0].message).toBe(`「${variant.title}」へ取り込みますか？（題の一部が一致）`);
  });
});

describe("どの作品にも当たらないとき", () => {
  it("確かめてから、新しい作品として取り込む道へ中身ごと渡す", async () => {
    const received: PickedBackup[] = [];

    await receiveBackup(
      { fileName: "N9999ZZ.zip", bytes: narouZip(SPECS, "まったく新しい話") },
      {
        works: [OTHER],
        importAsNew: async (picked) => {
          received.push(picked);
        },
      }
    );

    expect(modals[0].message).toBe(
      "「まったく新しい話」は、登録済みの作品には見当たりませんでした。新しい作品として取り込みますか？"
    );
    expect(received).toHaveLength(1);
    expect(received[0].fileName).toBe("N9999ZZ.zip");
    expect(received[0].inspection.episodeCount).toBe(3);
  });

  it("**確かめで押さなければ、取り込まない**", async () => {
    const received: PickedBackup[] = [];
    modalAnswer = () => undefined;

    const result = await receiveBackup(
      { fileName: "N9999ZZ.zip", bytes: narouZip(SPECS, "まったく新しい話") },
      { works: [OTHER], importAsNew: async (picked) => void received.push(picked) }
    );

    expect(result).toBeUndefined();
    expect(received).toEqual([]);
  });

  it("取り込みの道が繋がっていなければ、メニューの取り込みを開いて選び直してもらう", async () => {
    const result = await receiveBackup(
      { fileName: "N9999ZZ.zip", bytes: narouZip(SPECS, "まったく新しい話") },
      { works: [OTHER] }
    );

    expect(executed).toEqual(["novelai.importWorkFromZip"]);
    expect(result?.message).toContain("もう一度同じファイルを選んでください");
  });
});

describe("受け取れないもの", () => {
  it("バックアップでない種類のファイルは、中を見ずに断る", async () => {
    const result = await receiveBackup(
      { fileName: "表紙.png", bytes: new Uint8Array([1, 2, 3]) },
      { works: [WORK] }
    );

    expect(result?.message).toContain("バックアップとして読み込めません");
    expect(modals).toEqual([]);
  });

  it("ZIPとして読めなければ、理由を返して何も書かない", async () => {
    const result = await receiveBackup(
      { fileName: "壊れた.zip", bytes: new Uint8Array([1, 2, 3]) },
      { works: [WORK] }
    );

    expect(result?.message).toContain("ZIPファイルとして読み込めませんでした");
    expect(disk.size).toBe(0);
  });
});

/*
  実機（2026-09-23、0.75.13）：確認用の作品へ取り込んだ回の照合の1行が、
  **関係の無い作品（教科書チート）の記録**へ入り、取り込んだ先の作品には
  何も残っていなかった。照合の `logStep` が、書き先を切り替える
  `useLogFile(work)` より前にあり、直前に触った作品の記録へ落ちていた。
*/
describe("記録（ログ）の書き先", () => {
  const FALLBACK = fsPathOf("保管庫");
  const logOf = (folder: string) =>
    text(paths.join(folder, ".aiwriter", "logs", "actions.log"));
  /** 記録は順番待ちの列で書かれるので、書き終わるまで待つ */
  const settle = async () => {
    for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
  };

  beforeEach(() => {
    setFallbackLogRoot(FALLBACK);
    // 直前に、関係の無い作品を触っていた（書き先がそこに残っている）
    useLogFile(OTHER.folderPath);
  });

  it("取り込んだときは、取り込んだ先の作品の記録に照合と足したものが残る", async () => {
    putSplitManuscript();
    putNcodeLedger();

    await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [OTHER, WORK] }
    );
    await settle();

    expect(logOf(OTHER.folderPath)).toBeUndefined();
    const log = logOf(WORK_FOLDER) ?? "";
    expect(log).toContain("N5078JI.zip");
    expect(log).toContain("Nコード（N5078JI）が一致");
    expect(log).toContain("章2");
    expect(log).toContain("いいね3話");
    expect(log).toContain("本文の違い0話");
  });

  it("確かめで取りやめたときも、取り込み先の記録に取りやめたことが残る", async () => {
    putSplitManuscript();
    putNcodeLedger();
    modalAnswer = () => undefined;

    await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip() },
      { works: [OTHER, WORK] }
    );
    await settle();

    expect(logOf(OTHER.folderPath)).toBeUndefined();
    expect(logOf(WORK_FOLDER) ?? "").toContain("取りやめ");
  });

  it("当たらずに新しい作品へ回したときは、関係の無い作品の記録へ書かない", async () => {
    await receiveBackup(
      { fileName: "N9999ZZ.zip", bytes: narouZip(SPECS, "まったく新しい話") },
      { works: [OTHER], importAsNew: async () => undefined }
    );
    await settle();

    expect(logOf(OTHER.folderPath)).toBeUndefined();
    // 作品が決まっていない段の照合は、拡張機能の保管庫の記録へ
    expect(logOf(FALLBACK) ?? "").toContain("照合");
  });

  it("当たらずに取りやめたときも、関係の無い作品の記録へ書かない", async () => {
    modalAnswer = () => undefined;

    await receiveBackup(
      { fileName: "N9999ZZ.zip", bytes: narouZip(SPECS, "まったく新しい話") },
      { works: [OTHER] }
    );
    await settle();

    expect(logOf(OTHER.folderPath)).toBeUndefined();
  });
});

/*
  実機（2026-09-23、0.75.13）：題が「照合試験_無関係」のバックアップで、
  「『教科書チート』『教科書チート_確認用』は題が同じですが、…」と出た。
*/
describe("見当たらないときの一言", () => {
  const ledgerWith = (folder: string, ncode: string) =>
    put(
      paths.join(folder, "設定", "投稿状態.json"),
      JSON.stringify({
        schemaVersion: "1",
        sites: [],
        siteProfiles: [{ site: "narou", workId: ncode }],
        posts: [],
        rankings: [],
        readerStats: [],
      })
    );

  it("題の違う作品については、IDが違っても何も言わない", async () => {
    ledgerWith(OTHER.folderPath, "n2600go");
    modalAnswer = () => undefined;

    await receiveBackup(
      { fileName: "N0000ZY.zip", bytes: narouZip(SPECS, "照合試験_無関係") },
      { works: [OTHER] }
    );

    expect(modals[0].detail).not.toContain("教科書チート");
    expect(modals[0].detail).not.toContain("題が同じ");
  });

  it("題が同じでIDが違う作品は「題が同じ」、一部だけなら「題の一部が同じ」と言い分ける", async () => {
    const partner: WorkEntry = {
      ...OTHER,
      id: "w-variant",
      title: "教科書チート〜別視点バージョン〜",
      folderPath: paths.join(LIBRARY, "教科書チート〜別視点バージョン〜"),
    };
    ledgerWith(OTHER.folderPath, "n2600go");
    ledgerWith(partner.folderPath, "n2600gp");
    modalAnswer = () => undefined;

    await receiveBackup(
      { fileName: "N0000ZY.zip", bytes: narouZip(SPECS, "教科書チート") },
      { works: [OTHER, partner] }
    );

    expect(modals[0].detail).toContain("「教科書チート」は題が同じですが");
    expect(modals[0].detail).toContain(
      "「教科書チート〜別視点バージョン〜」は題の一部が同じですが"
    );
  });
});

/* ── 本文の一致率で候補を出す（設計書6.100） ───────────────────── */

const SEEDED = join(__dirname, "../../fixtures/seeded");

/** 作り物の作品の本文（話ごと）。作者の原稿は読まない */
function seededEpisodes(name: string): string[] {
  const dir = join(SEEDED, name, "本文");
  return readdirSync(dir)
    .sort()
    .map((file) => readFileSync(join(dir, file), "utf8"));
}

/** 手元の作品を話ごとのファイルで置く（走査の作り物にも載せる） */
function putWorkEpisodes(work: WorkEntry, bodies: readonly string[]): void {
  const dir = paths.join(work.folderPath, "本文");
  const files: EpisodeFile[] = bodies.map((body, index) => {
    const fileName = `${String(index + 1).padStart(3, "0")}.txt`;
    const filePath = paths.join(dir, fileName);
    put(filePath, body);
    return {
      filePath,
      fileName,
      ext: ".txt",
      chapterStart: index + 1,
      chapterEnd: index + 1,
      subtitle: null,
      kind: "本編",
      isInitialName: false,
      counts: { net: 0, gross: 0, lines: 0, paragraphs: 0, manuscriptLines: 0 },
      hasMetadata: false,
      metaTitle: null,
      declaredCharCount: null,
      metaUpdatedAt: null,
      hasConflictMarkers: false,
      collectedCount: null,
    } as EpisodeFile;
  });
  scannedByFolder.set(work.folderPath, files);
}

/** カクヨムのバックアップ（作品IDが入っていない） */
function kakuyomuZip(title: string, bodies: readonly string[]): Uint8Array {
  const entries: Record<string, Uint8Array> = {
    // 作品情報と見分けられる形（【タイトル】だけだと1話に数えられ、題も採られない）
    "作品/about.txt": new TextEncoder().encode(`【タイトル】\n${title}\n\n【紹介文】\n試しの作品。\n`),
  };
  bodies.forEach((body, index) => {
    entries[`作品/episode_${String(index + 1).padStart(4, "0")}.txt`] =
      new TextEncoder().encode(
        `【タイトル】\n${index + 1}話\n\n【本文（${body.split("\n").length}行）】\n${body}\n`
      );
  });
  return zipSync(entries);
}

/** 推敲程度に直した写し（言い回しの差し替え・行の削除） */
function reviseLightly(bodies: readonly string[]): string[] {
  return bodies.map((body) =>
    body
      .split("\n")
      .filter((_, index) => index % 12 !== 5)
      .map((line, index) => (index % 4 === 1 ? line.replace(/た。/g, "たのだった。") : line))
      .join("\n")
  );
}

function manuscriptSnapshotOf(folder: string): Map<string, string> {
  return new Map(
    [...disk.entries()]
      .filter(([name]) => name.startsWith(folder))
      .map(([name, bytes]) => [name, Buffer.from(bytes).toString("hex")])
  );
}

describe("IDの無いバックアップを、本文の一致率でも照らす", () => {
  const near: WorkEntry = {
    id: "w-near",
    title: "霧の町の手紙",
    folderPath: paths.join(LIBRARY, "霧の町の手紙"),
    registeredAt: "2026-12-08T00:00:00.000Z",
  };
  const far: WorkEntry = {
    id: "w-far",
    title: "灯台の冬",
    folderPath: paths.join(LIBRARY, "灯台の冬"),
    registeredAt: "2026-12-08T00:00:00.000Z",
  };

  it("題が違っても本文が近い作品を候補に出し、一致率を添える（題も本文も遠い作品は候補にしない）", async () => {
    const typo = seededEpisodes("typo");
    putWorkEpisodes(near, reviseLightly(typo));
    putWorkEpisodes(far, seededEpisodes("deviation"));
    let modalsBeforePick = -1;
    quickPickAnswer = () => {
      modalsBeforePick = modals.length;
      return undefined;
    };

    const result = await receiveBackup(
      { fileName: "kakuyomu.zip", bytes: kakuyomuZip("星待ちの夜まで", typo) },
      { works: [far, near] }
    );

    // **自動では当てない**：確かめの画面より先に、選ぶ画面が出る
    expect(modalsBeforePick).toBe(0);
    expect(result).toBeUndefined();
    const nearItem = quickPickItems.find((item) => item.work?.id === near.id);
    const farItem = quickPickItems.find((item) => item.work?.id === far.id);
    expect(quickPickItems[0]).toBe(nearItem);
    expect(nearItem?.description).toMatch(/^候補・本文の一致 \d+%$/);
    expect(farItem?.description).toBeUndefined();
    // 「新しい作品として取り込む」が候補と同じ並びにある
    expect(quickPickItems.map((item) => item.label)).toContain("$(add) 新しい作品として取り込む");
    // 走査がバイトを添えないときだけ、原稿を読む（下の件の対照）
    expect(readPaths.some((read) => read.startsWith(paths.join(near.folderPath, "本文")))).toBe(true);
  });

  it("走査が読んだバイトを使い回し、比べるために原稿を読み直さない", async () => {
    const typo = seededEpisodes("typo");
    putWorkEpisodes(near, reviseLightly(typo));
    scanBytesFolders.add(near.folderPath);

    await receiveBackup(
      { fileName: "kakuyomu.zip", bytes: kakuyomuZip("星待ちの夜まで", typo) },
      { works: [near] }
    );

    expect(quickPickItems[0]?.work?.id).toBe(near.id);
    expect(quickPickItems[0]?.description).toMatch(/^候補・本文の一致 \d+%$/);
    const nearManuscript = paths.join(near.folderPath, "本文");
    expect(readPaths.some((read) => read.startsWith(nearManuscript))).toBe(false);
  });

  it("候補を選んだら、足すものの確かめに一致率を添える（そこでも押すまで書かない）", async () => {
    const typo = seededEpisodes("typo");
    putWorkEpisodes(near, reviseLightly(typo));
    putWorkEpisodes(far, seededEpisodes("deviation"));
    quickPickAnswer = (items) => items.find((item) => item.work?.id === near.id);
    modalAnswer = () => undefined;
    // 原稿だけを比べる（取り込み先の作品フォルダーには操作の記録が書かれる）
    const nearManuscript = paths.join(near.folderPath, "本文");
    const before = manuscriptSnapshotOf(nearManuscript);

    await receiveBackup(
      { fileName: "kakuyomu.zip", bytes: kakuyomuZip("星待ちの夜まで", typo) },
      { works: [far, near] }
    );

    expect(modals[0].message).toMatch(/^「霧の町の手紙」へ取り込みますか？（本文の一致 \d+%）$/);
    expect(manuscriptSnapshotOf(nearManuscript)).toEqual(before);
    expect(before.size).toBe(3);
  });

  it("選んだ作品に足すものが無ければ、一致率を添えて知らせるだけにする（語順を崩さない）", async () => {
    const bodies = seededEpisodes("typo");
    // 作品情報（about.txt）を入れない形。【タイトル】だけの about.txt は作品情報と見分けられず、「手元に無い話」に数えられる
    const zip = zipSync(
      Object.fromEntries(
        bodies.map((body, index) => [
          `作品/episode_${String(index + 1).padStart(4, "0")}.txt`,
          new TextEncoder().encode(`【タイトル】\n${index + 1}話\n\n${body}\n`),
        ])
      )
    );
    // 手元は同じ名前・同じ中身の話ごとのファイル（足すものが何も無い形）
    scanned.length = 0;
    bodies.forEach((body, index) => {
      const fileName = `episode_${String(index + 1).padStart(4, "0")}.txt`;
      const filePath = paths.join(MANUSCRIPT, fileName);
      put(filePath, `【タイトル】\n${index + 1}話\n\n${body}\n`);
      scanned.push({
        filePath,
        fileName,
        ext: ".txt",
        chapterStart: index + 1,
        chapterEnd: index + 1,
        subtitle: null,
        kind: "本編",
        isInitialName: false,
        counts: { net: 0, gross: 0, lines: 0, paragraphs: 0, manuscriptLines: 0 },
        hasMetadata: true,
        metaTitle: null,
        declaredCharCount: null,
        metaUpdatedAt: null,
        hasConflictMarkers: false,
        collectedCount: null,
      } as EpisodeFile);
    });
    quickPickAnswer = (items) => items.find((item) => item.work?.id === WORK.id);

    const result = await receiveBackup({ fileName: "kakuyomu.zip", bytes: zip }, { works: [WORK] });

    expect(result?.message).toBe("「コールドスリープ」に追加するものはありませんでした。");
    expect(modals[0].message).toBe("「コールドスリープ」（本文の一致 100%）");
  });

  it("題も本文も遠ければ、今までどおり「見当たりませんでした」と確かめる", async () => {
    putWorkEpisodes(far, seededEpisodes("deviation"));
    modalAnswer = () => undefined;

    await receiveBackup(
      { fileName: "kakuyomu.zip", bytes: kakuyomuZip("星待ちの夜まで", seededEpisodes("typo")) },
      { works: [far] }
    );

    expect(modals[0].message).toContain("登録済みの作品には見当たりませんでした");
  });

  it("台帳に別のNコードがある作品は、題が違って本文が近くても読まず、候補にもしない", async () => {
    const bodies = seededEpisodes("typo");
    putWorkEpisodes(near, reviseLightly(bodies));
    put(
      paths.join(near.folderPath, "設定", "投稿状態.json"),
      JSON.stringify({
        schemaVersion: "1",
        sites: [],
        siteProfiles: [{ site: "narou", workId: "n7777zz" }],
        posts: [],
        rankings: [],
        readerStats: [],
      })
    );
    const unrecorded: WorkEntry = {
      ...far,
      id: "w-unrecorded",
      title: "記録の無い写し",
      folderPath: paths.join(LIBRARY, "記録の無い写し"),
    };
    putWorkEpisodes(unrecorded, reviseLightly(bodies));
    const narouBodies = bodies.map((body, index) => ({
      n: index + 1,
      title: `第${index + 1}話`,
      body,
    }));

    await receiveBackup(
      { fileName: "N5078JI.zip", bytes: narouZip(narouBodies, "星待ちの夜まで") },
      { works: [near, unrecorded] }
    );

    expect(scannedFolders).not.toContain(near.folderPath);
    expect(quickPickItems.find((item) => item.work?.id === near.id)?.description).toBeUndefined();
    expect(quickPickItems[0]?.work?.id).toBe(unrecorded.id);
    expect(quickPickItems[0]?.description).toMatch(/^候補・本文の一致 \d+%$/);
  });

  it("IDで当たったときは、ほかの作品の本文を読まない", async () => {
    putSplitManuscript();
    putNcodeLedger();
    putWorkEpisodes(far, seededEpisodes("deviation"));
    modalAnswer = () => undefined;

    await receiveBackup({ fileName: "N5078JI.zip", bytes: narouZip() }, { works: [far, WORK] });

    expect(scannedFolders).not.toContain(far.folderPath);
  });
});
