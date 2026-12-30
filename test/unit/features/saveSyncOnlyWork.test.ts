import * as fs from "node:fs";
import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkEntry } from "../../../src/models/types";
import { window, workspace } from "../support/vscodeStub";
import { configureTestRepo, git, gitTemplate } from "../support/gitTemplate";
import { realDiskFs } from "../support/realDiskFs";

/**
 * 原稿エディターの［保存・同期］は、開いている作品の置き場だけをそろえる
 * （作者の決定 2026-12-28、D0143「開いている作品だけ」。設計書6.124.4）。
 *
 * **本物の git と本物のディスク**で、製品の入口（`saveAndSyncAll`）を回す。置き場は3つ：
 * 作品2つの入った「書庫」・作品1つの「別」・送り先がドライブの「雲」。書庫と別には
 * 裸の置き場（GitHub 役）を付け、どこへ届いたかはその中の記録で見る。
 */
const mode = vi.hoisted(() => ({ editor: false }));
vi.mock("../../../src/core/actorContext", async (load) => ({
  ...(await load<typeof import("../../../src/core/actorContext")>()),
  isEditorMode: () => mode.editor,
}));
const { saveAndSyncAll } = await import("../../../src/features/handoffSync");

const template = gitTemplate("saveSyncOnly-", (dir) => {
  for (const [repo, works] of [
    ["書庫", ["朝の作品", "夜の作品"]],
    ["別", ["昼の作品"]],
  ] as const) {
    const root = nodePath.join(dir, repo);
    for (const work of works) {
      fs.mkdirSync(nodePath.join(root, work, "本文"), { recursive: true });
      fs.writeFileSync(nodePath.join(root, work, "本文", "001.txt"), "はじめ\n");
    }
    fs.writeFileSync(nodePath.join(root, ".gitignore"), ".aiwriter/\n");
    git(root, "init", "--quiet", "--initial-branch=main");
    configureTestRepo(root);
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "はじめ");
    git(dir, "init", "--quiet", "--bare", "--initial-branch=main", `${repo}.git`);
    git(root, "remote", "add", "origin", `../${repo}.git`);
    git(root, "push", "--quiet", "-u", "origin", "main");
  }
  fs.mkdirSync(nodePath.join(dir, "雲"), { recursive: true });
});

let dir: string;
let works: Record<"asa" | "yoru" | "hiru" | "kumo", WorkEntry>;
let shown: string[];
let warned: string[];
let saveAllCalls: number;
let presaved: string[][];
let driveCalls: number;
let presaveFailure: string | undefined;
const originalWindow = { ...window };
const originalWorkspace = { fs: workspace.fs, saveAll: (workspace as { saveAll?: unknown }).saveAll };

beforeEach(() => {
  mode.editor = false;
  // 一時フォルダーの短い名前（8.3。CI の RUNNER~1）と、git の返す長い名前の食い違いを避ける（`twoMachines.ts` と同じ）
  dir = fs.realpathSync.native(template.copy());
  const at = (repo: string, work: string, id: string) =>
    ({ id, title: work, folderPath: nodePath.join(dir, repo, work) }) as WorkEntry;
  works = {
    asa: at("書庫", "朝の作品", "asa"),
    yoru: at("書庫", "夜の作品", "yoru"),
    hiru: at("別", "昼の作品", "hiru"),
    kumo: { id: "kumo", title: "雲の作品", folderPath: nodePath.join(dir, "雲") } as WorkEntry,
  };
  shown = [];
  warned = [];
  saveAllCalls = 0;
  presaved = [];
  driveCalls = 0;
  presaveFailure = undefined;
  const say = (into: string[]) => async (message: string, ...rest: unknown[]) => {
    const detail = rest.find((one): one is { detail?: string } => typeof one === "object" && one !== null)?.detail;
    into.push(detail ? `${message}\n${detail}` : message);
    return rest.includes("同期する") ? "同期する" : undefined;
  };
  Object.assign(window, {
    withProgress: (_options: unknown, task: (progress: unknown, token: unknown) => unknown) =>
      Promise.resolve(task({ report: () => undefined }, { isCancellationRequested: false })),
    showInformationMessage: say(shown),
    showWarningMessage: say(warned),
  });
  Object.assign(workspace, {
    fs: realDiskFs({}),
    saveAll: async () => {
      saveAllCalls += 1;
      return true;
    },
  });
});
afterEach(() => {
  Object.assign(window, originalWindow);
  Object.assign(workspace, originalWorkspace);
});

const write = (work: WorkEntry, text: string) =>
  fs.writeFileSync(nodePath.join(work.folderPath, "本文", "001.txt"), text);
const head = (repo: string) => git(nodePath.join(dir, repo), "rev-parse", "main").trim();
/** GitHub 役に届いている、その作品の本文 */
const onRemote = (repo: string, work: WorkEntry) => {
  const folder = nodePath.join(dir, `${repo}.git`);
  return git(folder, "show", `main:${work.title}/本文/001.txt`);
};

async function press(onlyWork?: WorkEntry): Promise<void> {
  const table = new Map<string, unknown>();
  await saveAndSyncAll({
    registry: { list: () => [works.asa, works.yoru, works.hiru, works.kumo] } as never,
    monitor: { refreshAll: async () => undefined, statusFor: () => undefined } as never,
    storage: {
      get: (key: string) => table.get(key),
      update: async (key: string, value: unknown) => void table.set(key, value),
    } as never,
    skipWork: (work) => work.id === "kumo",
    presave: {
      countUnsaved: () => 0,
      saveInside: async (folders) => {
        presaved.push([...folders]);
        return presaveFailure === undefined
          ? { saved: 0, failures: [] }
          : { saved: 0, failures: [{ filePath: presaveFailure, reason: "saveFailed" }] };
      },
    },
    driveSync: async () => void (driveCalls += 1),
    ...(onlyWork ? { onlyWork } : {}),
  });
}

describe("開いている作品だけの［保存・同期］", () => {
  test("絞らなければ、今までどおり全部の置き場が送られ、先に全部の文書を保存する（比べる相手）", async () => {
    write(works.asa, "朝の続き\n");
    write(works.hiru, "昼の続き\n");
    await press();
    expect(onRemote("書庫", works.asa)).toBe("朝の続き\n");
    expect(onRemote("別", works.hiru)).toBe("昼の続き\n");
    expect(saveAllCalls).toBe(1);
    expect(driveCalls).toBe(1);
  });

  test("その作品の置き場だけを送り、ほかの置き場は記録もせず、名前も出さない", async () => {
    write(works.asa, "朝の続き\n");
    write(works.hiru, "昼の続き\n");
    const before = head("別");
    await press(works.asa);
    expect(onRemote("書庫", works.asa)).toBe("朝の続き\n");
    expect(onRemote("別", works.hiru)).toBe("はじめ\n");
    expect(head("別")).toBe(before);
    expect(fs.readFileSync(nodePath.join(works.hiru.folderPath, "本文", "001.txt"), "utf8")).toBe("昼の続き\n");
    const said = [...shown, ...warned].join("\n");
    expect(said).toContain("1か所を同期します");
    expect(said).not.toMatch(/昼の作品|雲の作品|飛ば/);
    // 全部の文書は保存しない（ほかの作品の書きかけを確定しない）。ドライブの分も回さない
    expect(saveAllCalls).toBe(0);
    expect(driveCalls).toBe(0);
  });

  test("同じ置き場のほかの作品も送られるので、確認の窓にその名前が出る", async () => {
    write(works.asa, "朝の続き\n");
    write(works.yoru, "夜の続き\n");
    await press(works.asa);
    expect(shown[0]).toContain("朝の作品");
    expect(shown[0]).toContain("夜の作品");
    expect(onRemote("書庫", works.yoru)).toBe("夜の続き\n");
    // 記録の前の保存は、置き場の作品の中だけ
    expect(presaved).toEqual([[works.asa.folderPath, works.yoru.folderPath]]);
  });

  test("同じ置き場のほかの作品のフォルダーが無ければ、削除ごと送らずに止める", async () => {
    write(works.asa, "朝の続き\n");
    fs.rmSync(works.yoru.folderPath, { recursive: true });
    const before = head("書庫");
    await press(works.asa);
    expect(head("書庫")).toBe(before);
    expect(onRemote("書庫", works.yoru)).toBe("はじめ\n");
    expect(shown.join("\n")).toContain("作品のフォルダーが見つからない");
    expect(shown.join("\n")).toContain("夜の作品");
  });

  test("ほかの置き場の作品のフォルダーが無くても、そのことは言わずに同期する", async () => {
    write(works.asa, "朝の続き\n");
    fs.rmSync(works.hiru.folderPath, { recursive: true });
    await press(works.asa);
    expect(onRemote("書庫", works.asa)).toBe("朝の続き\n");
    expect([...shown, ...warned].join("\n")).not.toContain("昼の作品");
  });

  test("続けて2回押しても、2回目は送るものが無いだけ", async () => {
    write(works.asa, "朝の続き\n");
    await press(works.asa);
    const after = head("書庫");
    shown = [];
    Object.assign(window, { showInformationMessage: async (message: string) => void shown.push(message) });
    await press(works.asa);
    expect(head("書庫")).toBe(after);
    expect(shown.join("\n")).toContain("同期するものはありませんでした");
  });

  test("編集者モードでは受け取るだけ。受け取る前に、置き場の未保存を保存する", async () => {
    mode.editor = true;
    const other = nodePath.join(dir, "もう1台");
    git(dir, "clone", "--quiet", "-c", "core.autocrlf=false", nodePath.join(dir, "書庫.git"), other);
    configureTestRepo(other);
    fs.writeFileSync(nodePath.join(other, "朝の作品", "本文", "002.txt"), "作者の二話\n");
    git(other, "add", "-A");
    git(other, "commit", "--quiet", "-m", "二話");
    git(other, "push", "--quiet");
    write(works.asa, "編集者の手元の字\n");
    Object.assign(window, {
      showInformationMessage: async (message: string, ...rest: unknown[]) => {
        shown.push(message);
        return rest.find((one) => typeof one === "string");
      },
    });
    await press(works.asa);
    expect(fs.readFileSync(nodePath.join(works.asa.folderPath, "本文", "002.txt"), "utf8")).toBe("作者の二話\n");
    expect(onRemote("書庫", works.asa)).toBe("はじめ\n");
    expect(presaved).toHaveLength(1);
  });

  test("ドライブの作品なら、作品の中だけを保存してからドライブの分だけを回す。git の置き場は開かない", async () => {
    write(works.asa, "朝の続き\n");
    await press(works.kumo);
    expect(presaved).toEqual([[works.kumo.folderPath]]);
    expect(driveCalls).toBe(1);
    expect(onRemote("書庫", works.asa)).toBe("はじめ\n");
    expect(shown).toEqual([]);
    expect(saveAllCalls).toBe(0);
  });

  test("ドライブの作品で保存できない話があれば、送らずに名前を出す", async () => {
    presaveFailure = nodePath.join(works.kumo.folderPath, "本文", "003.txt");
    await press(works.kumo);
    expect(driveCalls).toBe(0);
    expect(warned.join("\n")).toContain("003.txt");
    expect(warned.join("\n")).toContain("「雲の作品」は Google ドライブとそろえていません");
    expect(warned.join("\n")).not.toContain("記録を止めました");
  });
});
