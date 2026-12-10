/**
 * 書いている途中の修行の1本（設計書6.110.3・6.110.4）：時間が来たときの字数の控え・開き直し・書き終え。
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Uri as VsCodeUri } from "vscode";
import { join } from "../../../src/core/paths";
import { practiceFileNames, practiceHeader, practiceRecordPath } from "../../../src/core/practiceFile";
import {
  PRACTICE_COMMAND,
  practiceAgainOf,
  practiceDoneMessage,
  PracticeSessions,
} from "../../../src/features/practiceSession";
import type { PracticeEntry } from "../../../src/models/practiceRecord";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { commands, FileSystemError, Uri, window, workspace } from "../support/vscodeStub";

const FOLDER = absPath("novels", "修行");
const START = new Date(2026, 8, 23, 14, 30);
const NAME = practiceFileNames("opening", "落とし物", START)[0];
const FILE = join(FOLDER, NAME);
const RECORD = Uri.file(practiceRecordPath(FOLDER)).fsPath;
const HEADER = practiceHeader({ kind: "opening", theme: "落とし物", constraints: [], minutes: 10 });
const MINUTE = 60_000;

const ENTRY: PracticeEntry = {
  fileName: NAME,
  kind: "opening",
  theme: "落とし物",
  constraints: [],
  startedAt: START.toISOString(),
  limitMinutes: 10,
  inTimeChars: null,
  finishedAt: null,
  totalChars: null,
};

let disk: Map<string, Uint8Array>;
let modifiedAt: number;
let notices: Array<{ kind: string; text: string; buttons: string[] }>;
let answer: string | undefined;
let ran: unknown[][];
let sessions: PracticeSessions;
const saved = { ...window };
const savedCommands = { ...commands };

const vsUri = (location: string): VsCodeUri => Uri.file(location) as unknown as VsCodeUri;

/** 開いている文書（中身は body で変えられる） */
const document = { body: "", uri: vsUri(FILE), getText: () => HEADER + document.body };

const recorded = (): PracticeEntry =>
  (JSON.parse(new TextDecoder().decode(disk.get(RECORD))) as { entries: PracticeEntry[] }).entries[0];

/** 時計を進め、仕掛けと書き込みが落ち着くまで待つ */
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  disk = new Map();
  modifiedAt = START.getTime();
  notices = [];
  answer = undefined;
  ran = [];
  document.body = "";
  workspace.fs = {
    ...memoryFs(disk, { readDirectory: "nested" }),
    stat: async (uri: { fsPath: string }) => {
      if (!disk.has(uri.fsPath)) throw new FileSystemError("missing", "FileNotFound");
      return { type: 1, ctime: 0, mtime: modifiedAt, size: 0 };
    },
  } as typeof workspace.fs;
  workspace.getConfiguration = () => ({
    get: <T>(_key: string, defaultValue: T): T => defaultValue,
  });
  workspace.textDocuments = [document] as unknown as typeof workspace.textDocuments;
  const show =
    (kind: string) =>
    async (text: string, ...buttons: unknown[]): Promise<string | undefined> => {
      notices.push({ kind, text, buttons: buttons as string[] });
      return answer;
    };
  Object.assign(window, {
    showInformationMessage: show("info"),
    showWarningMessage: show("warning"),
    showErrorMessage: show("error"),
  });
  Object.assign(commands, {
    executeCommand: async (...args: unknown[]) => void ran.push(args),
  });
  disk.set(Uri.file(FILE).fsPath, new TextEncoder().encode(HEADER));
  sessions = new PracticeSessions();
});

afterEach(() => {
  sessions.dispose();
  Object.assign(window, saved);
  Object.assign(commands, savedCommands);
  workspace.textDocuments = [];
  vi.useRealTimers();
});

describe("時間が来たとき", () => {
  test("その瞬間の字数（保存していない字も・見出しは数えない）を記録し、何も知らせない", async () => {
    await sessions.start(FOLDER, ENTRY);
    document.body = "鍵を拾った。";
    await pass(10 * MINUTE - 1);
    expect(recorded().inTimeChars).toBeNull();
    await pass(10);
    expect(recorded()).toMatchObject({ inTimeChars: 6, finishedAt: null });
    document.body = "鍵を拾った。持ち主は";
    await pass(5 * MINUTE);
    expect(recorded().inTimeChars).toBe(6);
    expect(notices).toEqual([]);
  });

  test("開いていなければ、ファイルの字を数える", async () => {
    workspace.textDocuments = [];
    disk.set(Uri.file(FILE).fsPath, new TextEncoder().encode(`${HEADER}四文字だ`));
    await sessions.start(FOLDER, ENTRY);
    await pass(10 * MINUTE + 10);
    expect(recorded().inTimeChars).toBe(4);
  });
});

describe("［書き終える］", () => {
  test("時間の中：本数・時間内・全部の字数を記録し、知らせは1つ。時間が来てももう数えない", async () => {
    await sessions.start(FOLDER, ENTRY);
    document.body = "鍵を拾った。";
    await pass(8 * MINUTE);
    expect(await sessions.finish(document)).toBe(true);
    expect(recorded()).toMatchObject({
      inTimeChars: 6,
      totalChars: 6,
      finishedAt: new Date(START.getTime() + 8 * MINUTE).toISOString(),
    });
    expect(notices).toEqual([
      { kind: "info", text: "1本目を書き終えました（時間内 6字・全部で 6字）。", buttons: ["もう1本"] },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("時間のあと：時間内の字数は、時間が来たときのもの", async () => {
    await sessions.start(FOLDER, ENTRY);
    document.body = "鍵を拾った。";
    await pass(10 * MINUTE + 10);
    document.body = "鍵を拾った。持ち主は";
    await sessions.finish(document);
    expect(notices[0].text).toBe("1本目を書き終えました（時間内 6字・全部で 10字）。");
  });

  test("［もう1本］は、同じ型と時間でもう一度始める", async () => {
    answer = "もう1本";
    await sessions.start(FOLDER, ENTRY);
    await sessions.finish(document);
    await pass(0);
    expect(ran).toEqual([[PRACTICE_COMMAND, { kind: "opening", minutes: 10 }]]);
  });

  test("続けて2回押しても、記録も知らせも1回", async () => {
    await sessions.start(FOLDER, ENTRY);
    const results = await Promise.all([sessions.finish(document), sessions.finish(document)]);
    expect(results).toEqual([true, false]);
    expect(notices).toHaveLength(1);
  });

  test("時間が来たときに記録へ書けなかった字数も、書き終えで使う", async () => {
    await sessions.start(FOLDER, ENTRY);
    const good = disk.get(RECORD) as Uint8Array;
    disk.set(RECORD, new TextEncoder().encode("{ 壊れた"));
    document.body = "鍵を拾った。";
    await pass(10 * MINUTE + 10);
    expect(notices).toEqual([]);
    disk.set(RECORD, good);
    document.body = "鍵を拾った。持ち主は";
    await sessions.finish(document);
    expect(recorded()).toMatchObject({ inTimeChars: 6, totalChars: 10 });
  });

  test("記録が壊れていたら、記録していないことを先に言い、ファイルには触らない", async () => {
    await sessions.start(FOLDER, ENTRY);
    disk.set(RECORD, new TextEncoder().encode("{ 壊れた"));
    expect(await sessions.finish(document)).toBe(false);
    expect(notices).toHaveLength(1);
    expect(notices[0].kind).toBe("error");
    expect(notices[0].text).toMatch(/^「.*」の書き終えは記録していません。書いた文はファイルにあります。/);
    expect(new TextDecoder().decode(disk.get(RECORD))).toBe("{ 壊れた");
  });

  test("記録からこの1本が消えていたら、記録していないと言う", async () => {
    disk.set(RECORD, new TextEncoder().encode('{"schemaVersion":1,"entries":[]}'));
    expect(await sessions.finish(document)).toBe(false);
    expect(notices[0].kind).toBe("warning");
  });
});

describe("開き直し（VS Code の再読み込み・閉じて開いた）", () => {
  const reopen = (): PracticeSessions => {
    sessions.dispose();
    sessions = new PracticeSessions();
    return sessions;
  };

  test("時間の中なら、始めた時刻からの続き。時間が来たら控える", async () => {
    await sessions.start(FOLDER, ENTRY);
    await pass(4 * MINUTE);
    document.body = "鍵を拾った。";
    expect(await reopen().open(document)).toEqual({ elapsedMs: 4 * MINUTE, limitMs: 10 * MINUTE });
    await pass(6 * MINUTE + 10);
    expect(recorded().inTimeChars).toBe(6);
  });

  test("閉じている間に時間が過ぎ、ファイルが時間の前のままなら、その字数が時間内", async () => {
    await sessions.start(FOLDER, ENTRY);
    document.body = "鍵を拾った。";
    modifiedAt = START.getTime() + 5 * MINUTE;
    const again = reopen();
    await pass(60 * MINUTE);
    expect(await again.open(document)).toEqual({ elapsedMs: 60 * MINUTE, limitMs: 10 * MINUTE });
    expect(recorded().inTimeChars).toBe(6);
  });

  test("時間のあとに書き足されていれば、時間内の字数は分からないまま。書き終えの知らせにも出さない", async () => {
    await sessions.start(FOLDER, ENTRY);
    document.body = "鍵を拾った。";
    modifiedAt = START.getTime() + 30 * MINUTE;
    const again = reopen();
    await pass(60 * MINUTE);
    await again.open(document);
    expect(recorded()).toMatchObject({ inTimeChars: null, finishedAt: null });
    await again.finish(document);
    expect(recorded()).toMatchObject({ inTimeChars: null, totalChars: 6 });
    expect(notices[0].text).toBe("1本目を書き終えました（全部で 6字）。");
  });

  test("書き終えた1本・記録に無い1本・壊れた記録・ふつうの原稿では、残り時間を出さない", async () => {
    await sessions.start(FOLDER, ENTRY);
    await sessions.finish(document);
    notices = [];
    expect(await reopen().open(document)).toBeUndefined();
    disk.set(RECORD, new TextEncoder().encode('{"entries":[]}'));
    expect(await sessions.open(document)).toBeUndefined();
    disk.set(RECORD, new TextEncoder().encode("{ 壊れた"));
    expect(await sessions.open(document)).toBeUndefined();
    const episode = { uri: vsUri(absPath("novels", "作品", "第1話.md")), getText: () => "本文" };
    expect(await sessions.open(episode)).toBeUndefined();
    expect(notices).toEqual([]);
  });
});

test("コマンドの引数は、形が合うときだけ使う", () => {
  expect(practiceAgainOf({ kind: "short", minutes: 30 })).toEqual({ kind: "short", minutes: 30 });
  for (const value of [undefined, null, "short", { kind: "x", minutes: 1 }, { kind: "short", minutes: 0 }]) {
    expect(practiceAgainOf(value)).toBeUndefined();
  }
});

test("知らせの字数は3桁ごとに区切る", () => {
  expect(practiceDoneMessage({ ...ENTRY, inTimeChars: 1200, totalChars: 3456 }, 12)).toBe(
    "12本目を書き終えました（時間内 1,200字・全部で 3,456字）。"
  );
});
