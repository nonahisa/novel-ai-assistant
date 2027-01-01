import * as path from "path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Character } from "../../../src/models/character";
import { emptyCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { Uri, window, workspace } from "../support/vscodeStub";

/** 台詞の話者の画面の受け口（設計書6.42.6）：書く所・書いてはいけない所。推定そのものは voiceCastSpeakers.test.ts */

const state = vi.hoisted(() => ({ people: [] as unknown[], assign: vi.fn() }));
vi.mock("../../../src/features/voiceReading", async (original) => ({ ...(await original<object>()), loadPeople: async () => state.people }));
vi.mock("../../../src/features/voiceCastSpeakers", () => ({ assignSpeakersToEpisodes: state.assign }));
const { openSpeakerListPanel } = await import("../../../src/features/speakerListPanel");

const disk = new Map<string, Uint8Array>();
const work: WorkEntry = { id: "a", title: "港の話", folderPath: absPath("novels", "a"), registeredAt: "2027-01-01T00:00:00.000Z" };
const at = (name: string) => Uri.file(path.join(work.folderPath, ...name.split("/"))).fsPath;
const put = (name: string, text: string) => disk.set(at(name), new TextEncoder().encode(text));
const person = (id: string, name: string): Character => ({ ...emptyCharacter(id, name) });
const EPISODE = "本文/第1話.txt";
const TEXT = "　戸が開いた。\r\n「直ります」\r\n「やあ」\r\n「やあ」\r\n";

let posted: Record<string, any>[] = [];
let warned: string[] = [];
let send: (message: unknown) => Promise<void>;
let close: (() => void) | undefined;
const list = () => posted.filter((one) => one.type === "list").at(-1) as Record<string, any>;
const cast = (): Record<string, any>[] => {
  const file = [...disk.keys()].find((key) => key.includes("voiceCast"));
  return file ? JSON.parse(new TextDecoder().decode(disk.get(file)!)).entries : [];
};
const open = async () => {
  await openSpeakerListPanel({ subscriptions: [] } as never, work, { registry: {} as never });
  await send({ type: "ready" });
};

beforeEach(() => {
  close?.();
  disk.clear();
  posted = [];
  warned = [];
  state.people = [person("char_001", "透子"), person("char_002", "律")];
  state.assign.mockReset();
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { deleteRefusesMissing: true, fileStat: { mtime: 1, size: 1 }, folderStat: { mtime: 0, size: 0 }, readDirectory: "nested" });
  const listeners: ((message: unknown) => unknown)[] = [];
  send = async (message) => void (await Promise.all(listeners.map((listener) => listener(message))));
  Object.assign(window, {
    createWebviewPanel: () => ({
      visible: true,
      webview: {
        html: "", cspSource: "x:",
        postMessage: (message: Record<string, unknown>) => void posted.push(JSON.parse(JSON.stringify(message))),
        onDidReceiveMessage: (listener: (message: unknown) => unknown) => (listeners.push(listener), { dispose: () => undefined }),
      },
      reveal: () => undefined,
      onDidChangeViewState: () => ({ dispose: () => undefined }),
      onDidDispose: (listener: () => void) => ((close = listener), { dispose: () => undefined }),
      dispose: () => undefined,
    }),
    showWarningMessage: async (message: string) => void warned.push(message),
    showQuickPick: async () => undefined,
  });
  put(EPISODE, TEXT);
});

describe("台詞の話者の画面", () => {
  test("候補を押すと、その台詞だけに自分の印で書く。原稿は変わらない", async () => {
    await open();
    expect(list().sections).toHaveLength(1);
    expect(list().sections[0].rows.map((row: { state: string }) => row.state)).toEqual(["unasked", "unasked", "unasked"]);
    await send({ type: "set", section: 0, row: 2, speakerId: "char_002" });
    expect(cast()).toEqual([expect.objectContaining({ quote: "「やあ」", nth: 1, speakerId: "char_002", speakerName: "律", source: "author" })]);
    expect(posted.at(-1)).toMatchObject({ type: "row", section: 0, row: 2, value: { speakerName: "律", state: "author" } });
    expect(new TextDecoder().decode(disk.get(at(EPISODE)))).toBe(TEXT);
  });

  test("窓で人物を選べる。「不明」も自分の答えとして残る。閉じたら書かない", async () => {
    await open();
    await send({ type: "pick", section: 0, row: 0 });
    expect(cast()).toEqual([]);
    window.showQuickPick = (async (items: { label: string }[]) => items.find((one) => one.label.includes("不明"))) as never;
    await send({ type: "pick", section: 0, row: 0 });
    expect(cast()).toEqual([expect.objectContaining({ quote: "「直ります」", speakerId: null, source: "author" })]);
  });

  test("同じ字の台詞が増えていたら、別の台詞に付けずに読み直して知らせる", async () => {
    await open();
    put(EPISODE, "「やあ」\r\n" + TEXT);
    await send({ type: "set", section: 0, row: 2, speakerId: "char_002" });
    expect(cast()).toEqual([]);
    expect(list().note).toContain("もう一度選んでください");
    expect(list().sections[0].rows).toHaveLength(4);
  });

  test("続けて押しても、どちらも残る。一覧にいない人物は書かない", async () => {
    await open();
    await Promise.all([
      send({ type: "set", section: 0, row: 0, speakerId: "char_001" }),
      send({ type: "set", section: 0, row: 1, speakerId: "char_002" }),
      send({ type: "set", section: 0, row: 2, speakerId: "char_999" }),
      send({ type: "set", section: 5, row: 0, speakerId: "char_001" }),
    ]);
    expect(cast().map((one) => [one.quote, one.nth, one.speakerId])).toEqual([["「直ります」", 0, "char_001"], ["「やあ」", 0, "char_002"]]);
  });

  test("壊れた記録・競合の印のある話は、直さず一覧から外して名前を出す。ほかの話は並ぶ", async () => {
    put("本文/第2話.txt", "「こんばんは」\n");
    await open();
    await send({ type: "set", section: 0, row: 0, speakerId: "char_001" });
    const file = [...disk.keys()].find((key) => key.includes("voiceCast"))!;
    disk.set(file, new TextEncoder().encode("{こわれ"));
    await send({ type: "ready" });
    expect(list().sections).toHaveLength(1);
    expect(list().note).toContain("第1話.txt");
    expect(new TextDecoder().decode(disk.get(file))).toBe("{こわれ");
  });

  test("推定は1つずつ。動いている間も選び直せて、終わったら読み直す。落ちても、もう一度押せる", async () => {
    let finish = (): void => undefined;
    state.assign.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    await open();
    const running = send({ type: "run" });
    await send({ type: "run" });
    expect(state.assign).toHaveBeenCalledTimes(1);
    await send({ type: "set", section: 0, row: 0, speakerId: "char_001" });
    expect(cast()).toHaveLength(1);
    const before = posted.filter((one) => one.type === "list").length;
    finish();
    await running;
    expect(posted.filter((one) => one.type === "list").length).toBe(before + 1);

    state.assign.mockRejectedValueOnce(new Error("書けません"));
    await send({ type: "run" });
    expect(warned.join()).toContain("書けません");
    expect(posted.filter((one) => one.type === "running").at(-1)).toMatchObject({ on: false });
  });
});
