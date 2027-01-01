import { execSync } from "node:child_process";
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
  dir = template.copy();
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

  /*
    git は置き場の根を、ディスクの本当の道で返す。登録の道が短い名前（8.3）やリンク越しだと
    文字が合わず、ほかの作品の名前を出さないまま送っていた（2026-12-30、CI の RUNNER~1 で見つかった）
  */
  describe("登録の道の書き方が、git の返す道と違う", () => {
    /** 書庫をリンク越しに見た、その作品 */
    const linked = (work: WorkEntry): WorkEntry => {
      const link = nodePath.join(dir, "入口");
      if (!fs.existsSync(link)) fs.symlinkSync(nodePath.join(dir, "書庫"), link, "junction");
      return { ...work, folderPath: nodePath.join(link, work.title) };
    };
    /** 短い名前（8.3）の道で見た、その作品。短い名前を作らないドライブなら undefined */
    const shortened = (work: WorkEntry): WorkEntry | undefined => {
      const long = fs.realpathSync.native(dir);
      const short = execSync(`for %I in ("${long}") do @echo %~sI`, { encoding: "utf8" }).trim();
      if (short.toLowerCase() === long.toLowerCase() || !fs.existsSync(short)) return undefined;
      return { ...work, folderPath: nodePath.join(short, "書庫", work.title) };
    };
    const upper = (work: WorkEntry): WorkEntry => ({ ...work, folderPath: work.folderPath.toUpperCase() });

    test.each([
      ["両方がリンク越し", true, true],
      ["押した作品だけがリンク越し", true, false],
      ["ほかの作品だけがリンク越し", false, true],
    ])("%s：ほかの作品の名前も確認の窓に出る", async (_name, first, second) => {
      if (first) works.asa = linked(works.asa);
      if (second) works.yoru = linked(works.yoru);
      write(works.asa, "朝の続き\n");
      write(works.yoru, "夜の続き\n");
      await press(works.asa);
      expect(shown[0]).toContain("朝の作品");
      expect(shown[0]).toContain("夜の作品");
      expect(shown[0]).not.toContain("昼の作品");
      expect(onRemote("書庫", works.yoru)).toBe("夜の続き\n");
      expect(presaved).toEqual([[works.asa.folderPath, works.yoru.folderPath]]);
    });

    test.each([true, false])("リンク越しの作品のフォルダーが無ければ、送らずに止める（1作品に絞る：%s）", async (only) => {
      works.asa = linked(works.asa);
      works.yoru = linked(works.yoru);
      write(works.asa, "朝の続き\n");
      fs.rmSync(works.yoru.folderPath, { recursive: true });
      const before = head("書庫");
      await press(only ? works.asa : undefined);
      expect(head("書庫")).toBe(before);
      expect([...shown, ...warned].join("\n")).toContain("作品のフォルダーが見つからない");
      expect([...shown, ...warned].join("\n")).toContain("夜の作品");
      expect([...shown, ...warned].join("\n")).not.toContain("原稿が1話");
    });

    // 本文が無い作品は「原稿が無くなっています」の確かめに当たらず、設定資料の削除が黙って送られていた
    test.for([
      ["リンク越し", true],
      ["リンク越し", false],
      ["短い名前", true],
      ["短い名前", false],
    ] as const)("%sの、設定資料だけの作品が無くても、削除を送らない（1作品に絞る：%s）", async ([how, only], context) => {
      if (how === "短い名前" && process.platform !== "win32") return context.skip();
      const seen = how === "リンク越し" ? linked : shortened;
      const [asa, yoru] = [seen(works.asa), seen(works.yoru)];
      if (!asa || !yoru) return context.skip();
      const root = nodePath.join(dir, "書庫");
      const sheet = nodePath.join(root, "夜の作品", "設定", "characters.json");
      fs.mkdirSync(nodePath.dirname(sheet), { recursive: true });
      fs.writeFileSync(sheet, "[]\n");
      fs.rmSync(nodePath.join(root, "夜の作品", "本文"), { recursive: true });
      git(root, "add", "-A");
      git(root, "commit", "--quiet", "-m", "設定だけ");
      git(root, "push", "--quiet");
      works.asa = asa;
      works.yoru = yoru;
      write(works.asa, "朝の続き\n");
      fs.rmSync(works.yoru.folderPath, { recursive: true });
      const before = head("書庫");
      await press(only ? works.asa : undefined);
      expect(head("書庫")).toBe(before);
      expect(git(nodePath.join(dir, "書庫.git"), "show", "main:夜の作品/設定/characters.json")).toBe("[]\n");
      expect([...shown, ...warned].join("\n")).toContain("作品のフォルダーが見つからない");
    });

    test("作品だけがリンクのとき、となりの無関係な作品は置き場の中と数えない", async () => {
      const shelf = nodePath.join(dir, "棚");
      fs.mkdirSync(nodePath.join(shelf, "夜の作品", "本文"), { recursive: true });
      fs.symlinkSync(works.asa.folderPath, nodePath.join(shelf, "朝の作品"), "junction");
      works.asa = { ...works.asa, folderPath: nodePath.join(shelf, "朝の作品") };
      works.yoru = { ...works.yoru, folderPath: nodePath.join(shelf, "夜の作品") };
      write(works.asa, "朝の続き\n");
      await press(works.asa);
      expect(shown[0]).toContain("1か所を同期します");
      expect(shown[0]).not.toContain("夜の作品");
      expect(presaved).toEqual([[works.asa.folderPath]]);
      expect(onRemote("書庫", works.asa)).toBe("朝の続き\n");
    });

    test.runIf(process.platform === "win32")("大文字と小文字だけが違う", async () => {
      works.asa = upper(works.asa);
      works.yoru = upper(works.yoru);
      write(works.asa, "朝の続き\n");
      write(works.yoru, "夜の続き\n");
      await press(works.asa);
      expect(shown[0]).toContain("夜の作品");
    });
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
    expect(warned.join("\n")).toContain("「雲の作品」は Google ドライブと同期していません");
    expect(warned.join("\n")).not.toContain("記録を中止しました");
  });
});
