/**
 * 台本の書式への変換（設計書6.70.4）の画面の流れ：プレビュー → 選ぶ → 保存。
 *
 * 書く所の守りは `scriptConvertWrite.test.ts`。ここは、選ぶまで何も書かないこと・閉じたら
 * 「変換しない」になること・差分の左右が見せたい中身であること・台本の作品だけで動くことを見る。
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { join } from "../../../src/core/paths";
import { PREVIOUS_VERSIONS_DIR } from "../../../src/core/previousVersions";
import { invalidateWorkKind } from "../../../src/core/workKindStore";
import { convertEpisodeToScriptFormat } from "../../../src/features/scriptConvert";
import type { WorkEntry } from "../../../src/models/types";
import { installFakeDisk, type FakeDisk } from "../support/openDocumentFake";
import { absPath } from "../support/osPath";
import { commands, window, workspace } from "../support/vscodeStub";

const ZS = "　";
const work: WorkEntry = {
  id: "script-convert",
  title: "台本",
  folderPath: absPath("novels", "台本"),
  registeredAt: "2026-12-10T00:00:00.000Z",
};
const FILE = join(work.folderPath, "本文", "第1話.txt");
const BEFORE = "◯駅前\n太郎：行こう\n「だれ」\n二人、歩く。\n";
const AFTER = `○駅前\n太郎「行こう」\n「だれ」\n${ZS}二人、歩く。\n`;

interface Pick {
  label: string;
  description?: string;
  detail?: string;
  kind?: number;
}

const originals = {
  showQuickPick: window.showQuickPick,
  info: window.showInformationMessage,
  warn: window.showWarningMessage,
  execute: commands.executeCommand,
};

let disk: FakeDisk;
let notices: string[];
let picks: Array<{ items: Pick[]; options: { title?: string; ignoreFocusOut?: boolean } }>;
let answers: Array<string | undefined>;
let diffs: Array<{ left: string; right: string; title: string; line: number }>;
let providers: number;
/** 選んでいる間に起きること（原稿を打つ・外で変わる） */
let whilePicking: (() => void) | undefined;

function configure(kind: string, extra: Record<string, unknown> = {}): void {
  disk.write(
    join(work.folderPath, ".aiwriter", "config.json"),
    JSON.stringify({
      schemaVersion: "1",
      workTitle: "台本",
      manuscriptDir: "本文",
      settingsDir: "設定",
      createdAt: "2026-12-10T00:00:00.000Z",
      kind,
      ...extra,
    })
  );
  invalidateWorkKind(work.id);
}

beforeEach(() => {
  workspace.textDocuments.length = 0;
  disk = installFakeDisk();
  configure("script");
  notices = [];
  picks = [];
  answers = [];
  diffs = [];
  providers = 0;
  whilePicking = undefined;
  let provide: ((uri: unknown) => string) | undefined;
  (workspace as unknown as Record<string, unknown>).registerTextDocumentContentProvider = (
    _scheme: string,
    provider: { provideTextDocumentContent(uri: unknown): string }
  ) => {
    providers++;
    provide = (uri) => provider.provideTextDocumentContent(uri);
    return {
      dispose: () => {
        providers--;
      },
    };
  };
  commands.executeCommand = (async (command: string, ...args: unknown[]) => {
    if (command !== "vscode.diff") return undefined;
    const [left, right, title, options] = args as [
      unknown,
      unknown,
      string,
      { selection: { start: { line: number } } },
    ];
    diffs.push({
      left: provide!(left),
      right: provide!(right),
      title,
      line: options.selection.start.line + 1,
    });
    return undefined;
  }) as typeof commands.executeCommand;
  window.showQuickPick = (async (items: Pick[], options: { title?: string; ignoreFocusOut?: boolean }) => {
    picks.push({ items, options });
    whilePicking?.();
    const answer = answers.shift();
    return answer === undefined ? undefined : items.find((item) => item.label.includes(answer));
  }) as unknown as typeof window.showQuickPick;
  const note = (async (message: string) => {
    notices.push(message);
    return undefined;
  }) as unknown as typeof window.showInformationMessage;
  window.showInformationMessage = note;
  window.showWarningMessage = note as unknown as typeof window.showWarningMessage;
});

afterEach(() => {
  window.showQuickPick = originals.showQuickPick;
  window.showInformationMessage = originals.info;
  window.showWarningMessage = originals.warn;
  commands.executeCommand = originals.execute;
});

const run = (): Promise<boolean> =>
  convertEpisodeToScriptFormat({ work, filePath: FILE, characterNames: async () => ["太郎"] });
const copies = (): string[] =>
  [...disk.files.keys()].filter((key) => key.includes(PREVIOUS_VERSIONS_DIR));

describe("プレビューと選び方", () => {
  test("左に今の原稿・右に変換後。件数を題に出し、選ぶ窓は外を押しても閉じない", async () => {
    disk.write(FILE, BEFORE);
    answers = ["そのまま上書き"];
    await run();
    expect(diffs[0]).toMatchObject({ left: BEFORE, right: AFTER, line: 1 });
    expect(diffs[0].title).toContain("直す行 3・迷った行 1");
    expect(picks[0].options).toMatchObject({ ignoreFocusOut: true });
    expect(picks[0].options.title).toContain("直す行 3・迷った行 1");
    expect(picks[0].items.slice(0, 3).map((item) => item.label.replace(/^\$\([a-z-]+\) /, ""))).toEqual([
      "以前のバージョンを残して上書き",
      "そのまま上書き",
      "変換しない",
    ]);
  });

  test("迷った行は行番号・理由・その行の字が並び、選ぶとその行を見せて一覧に戻る（何も書かない）", async () => {
    disk.write(FILE, BEFORE);
    answers = ["3行目", "変換しない"];
    expect(await run()).toBe(false);
    expect(picks[0].items.find((item) => item.label === "3行目")).toMatchObject({
      description: "役名の無い「」。誰の台詞か決められない",
      detail: "「だれ」",
    });
    expect(diffs.map((diff) => diff.line)).toEqual([1, 3]);
    expect(picks).toHaveLength(2);
    expect(disk.read(FILE)).toBe(BEFORE);
    expect(copies()).toEqual([]);
  });

  for (const [name, answer] of [
    ["閉じた・Esc", undefined],
    ["［変換しない］", "変換しない"],
  ] as const) {
    test(`${name}は、原稿も写しも書かない`, async () => {
      disk.write(FILE, BEFORE);
      answers = [answer];
      expect(await run()).toBe(false);
      expect(disk.read(FILE)).toBe(BEFORE);
      expect(copies()).toEqual([]);
      // 仮の文書の置き場を残さない
      expect(providers).toBe(0);
    });
  }

  test("直す行が無ければ、差分を出さずに知らせる", async () => {
    disk.write(FILE, AFTER);
    expect(await run()).toBe(false);
    expect(diffs).toEqual([]);
    expect(picks).toEqual([]);
    expect(notices).toEqual(["「第1話.txt」に直す行はありませんでした（迷った行 1）。"]);
  });
});

describe("保存", () => {
  test("「以前のバージョンを残して上書き」：原稿が変わり、写しは元のまま。編集履歴に残る", async () => {
    disk.write(FILE, BEFORE);
    answers = ["以前のバージョンを残して上書き"];
    expect(await run()).toBe(true);
    expect(disk.read(FILE)).toBe(AFTER);
    expect(copies()).toHaveLength(1);
    expect(new TextDecoder().decode(disk.files.get(copies()[0]))).toBe(BEFORE);
    const history = disk.read(join(work.folderPath, ".aiwriter", "history", "edits.jsonl")) ?? "";
    expect(JSON.parse(history.trim())).toMatchObject({
      action: "台本の書式へ変換した",
      file: "本文/第1話.txt",
    });
    expect(notices.join()).toContain(PREVIOUS_VERSIONS_DIR);
  });

  test("選んでいる間に原稿が変わったら、書かずに作り直しを勧める", async () => {
    disk.write(FILE, BEFORE);
    answers = ["そのまま上書き"];
    whilePicking = () => disk.write(FILE, `${BEFORE}外で足した。\n`);
    expect(await run()).toBe(false);
    expect(disk.read(FILE)).toBe(`${BEFORE}外で足した。\n`);
    expect(notices.join()).toContain("もう一度");
  });
});

describe("始めに止める", () => {
  test("台本でない作品では、理由を出して何もしない", async () => {
    configure("novel");
    disk.write(FILE, BEFORE);
    expect(await run()).toBe(false);
    expect(notices.join()).toContain("台本（脚本・シナリオ）");
    expect(diffs).toEqual([]);
  });

  test("作品の付箋の印が読めなければ、付箋を書き換えうるので始めない", async () => {
    configure("script", { memoMarkers: "壊れた欄" });
    disk.write(FILE, BEFORE);
    const original = window.showErrorMessage;
    window.showErrorMessage = (async (message: string) => {
      notices.push(message);
      return undefined;
    }) as unknown as typeof window.showErrorMessage;
    try {
      expect(await run()).toBe(false);
    } finally {
      window.showErrorMessage = original;
    }
    expect(notices.join()).toContain("memoMarkers");
    expect(diffs).toEqual([]);
  });

  test("競合の印のある原稿は、差分を出さずに止める", async () => {
    disk.write(FILE, `<<<<<<< HEAD\n${BEFORE}=======\n>>>>>>> main\n`);
    expect(await run()).toBe(false);
    expect(notices.join()).toContain("競合");
    expect(diffs).toEqual([]);
  });
});
