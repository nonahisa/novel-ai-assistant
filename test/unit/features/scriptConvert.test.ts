/**
 * 台本の書式への変換（設計書6.70.4）の画面の流れ：プレビュー → 選ぶ → 保存。
 *
 * 書く所の守りは `scriptConvertWrite.test.ts`。ここは、選ぶまで何も書かないこと・閉じたら
 * 「変換しない」になること・差分の左右が見せたい中身であること・台本の作品だけで動くことを見る。
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { join } from "../../../src/core/paths";
import { PREVIOUS_VERSIONS_DIR } from "../../../src/core/previousVersions";
import { invalidateWorkKind } from "../../../src/core/workKindStore";
import { convertEpisodeToScriptFormat } from "../../../src/features/scriptConvert";
import type { WorkEntry } from "../../../src/models/types";
import { installFakeDisk, openFakeDocument, type FakeDisk } from "../support/openDocumentFake";
import { absPath } from "../support/osPath";
import { commands, EventEmitter, TabInputTextDiff, window, workspace } from "../support/vscodeStub";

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
  statusBar: window.createStatusBarItem,
};

/** 差分のタブを閉じる（作者が × を押した） */
function closeDiff(): void {
  const gone = tabs.splice(0);
  tabChanges.fire({ opened: [], closed: gone, changed: [] });
}

let disk: FakeDisk;
let notices: string[];
/** 残し方を訊く知らせ（ボタンつき）。出た順 */
let asks: Array<{ message: string; buttons: string[]; press(label: string | undefined): void }>;
/** 知らせへの答え。`"待つ"` は答えずに残す（おやすみモード・作者が見ていない） */
let answers: Array<string | undefined>;
/** 「迷った行」の一覧（選ぶ窓）と、その答え */
let picks: Array<{ items: Pick[]; options: { title?: string; ignoreFocusOut?: boolean } }>;
let lineAnswers: Array<string | undefined>;
let tabs: Array<{ input: unknown }>;
let tabChanges: EventEmitter<{ opened: unknown[]; closed: unknown[]; changed: unknown[] }>;
let entrances: number;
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
  asks = [];
  picks = [];
  answers = [];
  lineAnswers = [];
  tabs = [];
  tabChanges = new EventEmitter();
  entrances = 0;
  (window as unknown as Record<string, unknown>).tabGroups = {
    get all() {
      return [{ tabs }];
    },
    onDidChangeTabs: tabChanges.event,
    close: async (closing: Array<{ input: unknown }>) => {
      tabs = tabs.filter((tab) => !closing.includes(tab));
      return true;
    },
  };
  window.createStatusBarItem = (() => ({
    text: "",
    command: "",
    show: () => {
      entrances++;
    },
    hide: () => undefined,
    dispose: () => {
      entrances--;
    },
  })) as unknown as typeof window.createStatusBarItem;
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
    if (tabs.length === 0) tabs.push({ input: new TabInputTextDiff(left, right) });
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
    const answer = lineAnswers.shift();
    return answer === undefined ? undefined : items.find((item) => item.label.includes(answer));
  }) as unknown as typeof window.showQuickPick;
  const note = ((message: string, ...buttons: string[]) => {
    if (buttons.length === 0) {
      notices.push(message);
      return Promise.resolve(undefined);
    }
    return new Promise<string | undefined>((resolve) => {
      asks.push({ message, buttons, press: resolve });
      whilePicking?.();
      const answer = answers.shift();
      if (answer !== "待つ") resolve(answer);
    });
  }) as unknown as typeof window.showInformationMessage;
  window.showInformationMessage = note;
  window.showWarningMessage = note as unknown as typeof window.showWarningMessage;
});

afterEach(() => {
  window.showQuickPick = originals.showQuickPick;
  window.showInformationMessage = originals.info;
  window.showWarningMessage = originals.warn;
  commands.executeCommand = originals.execute;
  window.createStatusBarItem = originals.statusBar;
  delete (window as unknown as Record<string, unknown>).tabGroups;
});

const run = (): Promise<boolean> =>
  convertEpisodeToScriptFormat({ work, filePath: FILE, characterNames: async () => ["太郎"] });
const copies = (): string[] =>
  [...disk.files.keys()].filter((key) => key.includes(PREVIOUS_VERSIONS_DIR));

describe("プレビューと選び方", () => {
  test("左に今の原稿・右に変換後を頭から見せ、残し方は右下の知らせのボタンで訊く（差分を隠さない）", async () => {
    disk.write(FILE, BEFORE);
    answers = ["そのまま上書き"];
    await run();
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toMatchObject({ left: BEFORE, right: AFTER, line: 1 });
    expect(diffs[0].title).toContain("直す行 3・迷った行 1");
    expect(asks[0].message).toBe("「第1話.txt」：直す行 3・迷った行 1（迷った行は変えません）。［残して上書き］は、変換前の原稿を「以前のバージョン」フォルダーに置きます。");
    expect(asks[0].buttons).toEqual([
      "残して上書き",
      "そのまま上書き",
      "やめる",
      "迷った行 1",
    ]);
    expect(picks).toEqual([]);
  });

  test("最初の直す行が頭に近ければ頭から、遠ければその行を見せる。迷った行が無ければボタンも出さない", async () => {
    disk.write(FILE, `${"○駅前\n".repeat(4)}二人、歩く。\n`);
    await run();
    disk.write(FILE, `${"○駅前\n".repeat(99)}二人、歩く。\n`);
    await run();
    expect(diffs.map((diff) => diff.line)).toEqual([1, 100]);
    expect(asks[0].buttons).not.toContain("迷った行 0");
    expect(asks[0].message).toBe("「第1話.txt」：直す行 1。［残して上書き］は、変換前の原稿を「以前のバージョン」フォルダーに置きます。");
  });

  test("本文の途中から後ろが対象外のときは、知らせにその行を出す（直す行が無いときも）", async () => {
    const header = "【タイトル】\nあ\n\n【本文】\n";
    disk.write(FILE, `${header}◯駅前\n【第2章】\n◯学校\n`);
    await run();
    expect(asks[0].message).toContain("6行目の「【第2章】」から後ろは対象外です。");
    disk.write(FILE, `${header}○駅前\n【第2章】\n◯学校\n`);
    await run();
    expect(notices.pop()).toContain("6行目の「【第2章】」から後ろは対象外です。");
  });

  test("［迷った行 m］は一覧（行番号・理由・字）を出し、選ぶとその行を見せて知らせに戻る（何も書かない）", async () => {
    disk.write(FILE, BEFORE);
    answers = ["迷った行 1", "迷った行 1", "やめる"];
    lineAnswers = ["3行目", undefined];
    expect(await run()).toBe(false);
    expect(picks[0].options).toMatchObject({ ignoreFocusOut: true });
    expect(picks[0].items.find((item) => item.label === "3行目")).toMatchObject({
      description: "役名の無い「」。誰の台詞か決められない",
      detail: "「だれ」",
    });
    // 一覧を閉じただけなら、差分は動かさずに知らせへ戻る
    expect(diffs.map((diff) => diff.line)).toEqual([1, 3]);
    expect(asks).toHaveLength(3);
    expect(disk.read(FILE)).toBe(BEFORE);
    expect(copies()).toEqual([]);
  });

  test("差分のタブを閉じたら「変換しない」。残った知らせのボタンをあとで押しても何も書かず、もう一度走らせられる", async () => {
    disk.write(FILE, BEFORE);
    answers = ["待つ", "そのまま上書き"];
    const first = run();
    await vi.waitFor(() => expect(asks).toHaveLength(1));
    expect(entrances, "選び終わるまで、下の帯に入口がある").toBe(1);
    closeDiff();
    expect(await first).toBe(false);
    expect([providers, entrances]).toEqual([0, 0]);

    asks[0].press("残して上書き");
    await vi.waitFor(() => expect(notices.join()).toContain("差分の画面を閉じたので"));
    expect(disk.read(FILE)).toBe(BEFORE);
    expect(copies()).toEqual([]);

    expect(await run()).toBe(true);
    expect(disk.read(FILE)).toBe(AFTER);
  });

  test("差分のタブがほかの列へ移っただけ（閉じた・開いたが分かれて届く）では、やめたことにしない", async () => {
    disk.write(FILE, BEFORE);
    answers = ["待つ"];
    const running = run();
    await vi.waitFor(() => expect(asks).toHaveLength(1));
    const moved = tabs[0];
    closeDiff();
    tabs.push(moved);
    await new Promise((resolve) => setTimeout(resolve, 300));
    asks[0].press("そのまま上書き");
    expect(await running).toBe(true);
    expect(disk.read(FILE)).toBe(AFTER);
  });

  for (const [name, answer] of [
    ["知らせを閉じた（✕・Esc）", undefined],
    ["［やめる］", "やめる"],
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
    expect(asks).toEqual([]);
    expect(notices).toEqual(["「第1話.txt」に直す行はありませんでした（迷った行 1）。"]);
  });
});

describe("保存", () => {
  test("「以前のバージョンを残して上書き」：原稿が変わり、写しは元のまま。編集履歴に残る", async () => {
    disk.write(FILE, BEFORE);
    answers = ["残して上書き"];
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

  test("Ctrl+Z の案内は、文書へ当てたときだけ出す（見せたあとに原稿を閉じたら、ディスクへ書く）", async () => {
    disk.write(FILE, BEFORE);
    openFakeDocument(disk, FILE, BEFORE);
    answers = ["そのまま上書き", "そのまま上書き"];
    expect(await run()).toBe(true);
    expect(notices.pop()).toMatch(/Z で元に戻せます/);

    workspace.textDocuments.length = 0;
    disk.write(FILE, BEFORE);
    openFakeDocument(disk, FILE, BEFORE);
    whilePicking = () => {
      workspace.textDocuments.length = 0;
    };
    expect(await run()).toBe(true);
    expect(notices.pop()).not.toContain("元に戻せます");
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

  test("複数の話が入った原稿（合本）は、話ごとの欄を書き換えうるので止める", async () => {
    const episode = (n: number): string => `------- エピソード${n}開始 -------\n【エピソードタイトル】\nシーン${n}\n\n【本文】\n◯駅前\n`;
    disk.write(FILE, episode(1) + episode(2));
    expect(await run()).toBe(false);
    expect(notices.join()).toContain("話ごとのファイル分割");
    expect(diffs).toEqual([]);
  });

  test("競合の印のある原稿は、差分を出さずに止める", async () => {
    disk.write(FILE, `<<<<<<< HEAD\n${BEFORE}=======\n>>>>>>> main\n`);
    expect(await run()).toBe(false);
    expect(notices.join()).toContain("競合");
    expect(diffs).toEqual([]);
  });
});
