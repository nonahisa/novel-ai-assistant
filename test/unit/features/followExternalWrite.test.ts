import { beforeEach, expect, test, vi } from "vitest";

/**
 * 同期で書き換わったファイルに、開いたままの原稿を追い付かせる（2026-12-30）。
 * 起動の直後に受け取ると、VS Code の見張りが動き出す前に書かれ、原稿が古いまま残った。
 * 本物の VS Code での確かめは `test/e2e/googleDriveSync.test.ts`
 */
type Doc = { uri: { scheme: string; fsPath: string; path: string }; isDirty: boolean; isClosed: boolean; text: string; getText(): string };

const state = vi.hoisted(() => ({ docs: [] as unknown[], files: new Map<string, string>(), warned: [] as string[] }));

vi.mock("vscode", () => {
  const uri = (fsPath: string) => ({ scheme: "file", fsPath, path: `/${fsPath.replace(/\\/g, "/")}` });
  return {
    Uri: { file: uri, parse: uri },
    window: { tabGroups: { all: [] }, showWarningMessage: (text: string) => (state.warned.push(text), Promise.resolve(undefined)) },
    workspace: {
      get textDocuments() {
        return state.docs;
      },
      fs: {
        readFile: async (target: { fsPath: string }) => {
          const text = state.files.get(target.fsPath);
          if (text === undefined) throw new Error("ENOENT");
          return new TextEncoder().encode(text);
        },
      },
    },
  };
});
vi.mock("../../../src/core/logger", () => ({ logStep: () => undefined, useLogFile: () => undefined }));

const { followExternalWrites } = await import("../../../src/features/followExternalWrite");

const FOLDER = "C:\\作品";
const FILE = "C:\\作品\\本文\\001.txt";

function open(text: string, options: Partial<Pick<Doc, "isDirty">> & { file?: string; scheme?: string } = {}): Doc {
  const file = options.file ?? FILE;
  const doc: Doc = {
    uri: { scheme: options.scheme ?? "file", fsPath: file, path: `/${file.replace(/\\/g, "/")}` },
    isDirty: options.isDirty ?? false,
    isClosed: false,
    text,
    getText: () => doc.text,
  };
  state.docs.push(doc);
  return doc;
}

const sleep = async (): Promise<void> => undefined;

beforeEach(() => {
  state.docs.length = 0;
  state.files.clear();
  state.warned.length = 0;
});

test("古いまま残った原稿は、更新の時刻を進めると追い付き、何も知らせない", async () => {
  const doc = open("朝。\n");
  state.files.set(FILE, "朝。\r\n昼。\r\n");
  let touched = 0;
  await followExternalWrites(FOLDER, {
    sleep,
    // 見張りが動き出すのが遅く、3回目でようやく拾われる
    touch: async () => {
      if (++touched === 3) doc.text = "朝。\n昼。\n";
    },
  });
  expect(touched).toBe(3);
  expect(state.warned).toEqual([]);
});

test("VS Code が自分で読み直したなら、時刻に触らない", async () => {
  const doc = open("朝。\n");
  state.files.set(FILE, "昼。\n");
  const touch = vi.fn(async () => undefined);
  await followExternalWrites(FOLDER, { sleep: async () => void (doc.text = "昼。\n"), touch });
  expect(touch).not.toHaveBeenCalled();
});

test("未保存の原稿・改行だけの違い・ほかの作品・差分の片側・文字化けして開いた原稿には触らない", async () => {
  open("打ちかけ", { isDirty: true });
  open("朝。\n", { file: "C:\\作品\\本文\\002.txt" });
  open("古い", { file: "C:\\ほか\\001.txt" });
  open("過去の版", { scheme: "git" });
  open("\uFFFD\uFFFD", { file: "C:\\作品\\本文\\003.txt" });
  state.files.set(FILE, "昼。\n");
  state.files.set("C:\\作品\\本文\\002.txt", "朝。\r\n");
  state.files.set("C:\\作品\\本文\\003.txt", "朝。\n");
  state.files.set("C:\\ほか\\001.txt", "昼。\n");
  const touch = vi.fn(async () => undefined);
  await followExternalWrites(FOLDER, { sleep, touch });
  expect(touch).not.toHaveBeenCalled();
  expect(state.warned).toEqual([]);
});

test("待っている間に打ち始めたら、そこで手を引く", async () => {
  const doc = open("朝。\n");
  state.files.set(FILE, "昼。\n");
  const touch = vi.fn(async () => undefined);
  await followExternalWrites(FOLDER, { sleep: async () => void (doc.isDirty = true), touch });
  expect(touch).not.toHaveBeenCalled();
  expect(state.warned).toEqual([]);
});

test("どうしても追い付かなければ、書き足す前に開き直すよう知らせる", async () => {
  open("朝。\n");
  state.files.set(FILE, "昼。\n");
  await followExternalWrites(FOLDER, { sleep, touch: async () => undefined });
  expect(state.warned).toHaveLength(1);
  expect(state.warned[0]).toContain("「001.txt」は、同期で届く前の中身のままです。");
});
