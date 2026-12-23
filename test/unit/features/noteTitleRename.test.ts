import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath, fsPathOf } from "../support/osPath";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import { parseEpisodeFileName } from "../../../src/core/episodeParser";

/**
 * 原稿（note）の題を、保存のあとに訊いてファイル名へ反映する（作者の頼み 2026-12-20。設計書6.69）。
 *
 * 面（manuscriptEditor）は偽物にし、訊く・訊かない・控え・設定・改名・扉絵・開き直しの頼みを見る。
 * 画面と文書の割り込みの総当たりは core/noteTitleFileName.test.ts。
 */

const face = vi.hoisted(() => ({
  calls: [] as string[],
  idle: Infinity,
  holdOk: true,
  onHold: undefined as (() => void) | undefined,
  onMoved: undefined as (() => void) | undefined,
  onClose: undefined as ((from: string) => void) | undefined,
}));

vi.mock("../../../src/features/manuscriptEditor", () => ({
  carryAppearanceToRenamed: () => undefined,
  // 本物と同じく、名前が変わったことを見張りへ伝える
  closeRenamedManuscript: (from: string) => {
    face.calls.push("close");
    face.onClose?.(from);
  },
  settleOpenManuscripts: async () => (face.calls.push("settle"), []),
  manuscriptRenameFaces: () => ({
    count: 1,
    idleMs: () => face.idle,
    saveIdleMs: () => Infinity,
    hold: async () => {
      face.calls.push("hold");
      face.onHold?.();
      return face.holdOk;
    },
    block: async () => (face.calls.push("block"), true),
    prepare: () => void face.calls.push("prepare"),
    moved: async (to: string) => {
      face.calls.push(`moved ${to.split(/[\\/]/).pop()}`);
      face.onMoved?.();
    },
    release: () => void face.calls.push("release"),
  }),
}));
vi.mock("../../../src/features/episodeLedgers", async (original) => ({
  ...(await original<typeof import("../../../src/features/episodeLedgers")>()),
  followEpisodeFileRenames: async () => ({
    chapters: 0, book: 0, timeline: 0, posting: 0, synopses: 0, readings: 0, failures: [],
  }),
  renameFollowNotice: (text: string) => ({ warn: false, text }),
}));
vi.mock("../../../src/core/actorContext", async (original) => ({
  ...(await original<typeof import("../../../src/core/actorContext")>()),
  recordEdit: async () => undefined,
  isEditorMode: () => editorMode,
}));
vi.mock("../../../src/core/workRegistry", async (original) => ({
  ...(await original<typeof import("../../../src/core/workRegistry")>()),
  readWorkConfig: async () => undefined,
}));
vi.mock("../../../src/core/fileLockStore", () => ({ editorLockOf: async () => lock }));
const done = vi.hoisted(() => [] as string[]);
vi.mock("../../../src/views/notify", async (original) => ({
  ...(await original<typeof import("../../../src/views/notify")>()),
  notifyDone: (text: string) => void done.push(text),
}));

const { NoteTitleRenamer } = await import("../../../src/features/noteTitleRename");
const { applyEpisodeRename } = await import("../../../src/features/episodeCopy");
face.onClose = (await import("../../../src/features/oldNameWatch")).stopOldNameWatch;
// 名前を変える途中で動的に読むので、偽の時計を回す前に読んでおく
await import("../../../src/features/presave");

const work: WorkEntry = { id: "w", title: "note", folderPath: absPath("note"), registeredAt: "" };
const OLD = "2026-12-13.md";
const NEW = "2026-12-13_進捗報告6.md";
const at = (name: string) => absPath("note", "本文", name);
const onDisk = (name: string) => fsPathOf("note", "本文", name);
const TEXT = "# 進捗報告6\n\n本文。\n";

let editorMode = false;
let lock: unknown;
let disk: Map<string, Uint8Array>;
let setting: string;
let updates: Array<[string, unknown]>;
let asked: string[];
let warned: string[];
let state: Map<string, unknown>;
/** 知らせの答え。関数を呼ぶと押したことになる */
let answer: (picked: string | undefined) => void;

interface FakeDocument {
  uri: unknown;
  isDirty: boolean;
  text: string;
  getText(): string;
  save(): Promise<boolean>;
}
let document: FakeDocument;
let episodeNames: string[];
let registered = true;

function open(name: string, text: string): FakeDocument {
  const uri = Uri.file(at(name));
  const made: FakeDocument = {
    uri,
    isDirty: false,
    text,
    getText: () => made.text,
    save: async () => {
      disk.set(uri.fsPath, new TextEncoder().encode(made.text));
      made.isDirty = false;
      return true;
    },
  };
  (workspace as unknown as { textDocuments: unknown[] }).textDocuments = [made];
  return made;
}

function renamer(): InstanceType<typeof NoteTitleRenamer> {
  return new NoteTitleRenamer({
    workOf: (filePath) => (filePath.includes("ほか") || !registered ? undefined : work),
    episodesOf: async () =>
      episodeNames.map((name) => {
        const fileName = name.split("/").pop()!;
        return { ...parseEpisodeFileName(fileName), fileName, filePath: absPath("note", "本文", ...name.split("/")) };
      }) as unknown as EpisodeFile[],
    state: { get: (key) => state.get(key), update: async (key, value) => void state.set(key, value) },
    refresh: () => void face.calls.push("refresh"),
  });
}

const save = (target: InstanceType<typeof NoteTitleRenamer>): void =>
  target.savedByAuthor(document as unknown as Parameters<typeof target.savedByAuthor>[0]);
/** 保存のあとの静かな間（2秒）と、手が止まるのを待つ間を越えるまで進める */
const rest = (ms = 3000) => vi.advanceTimersByTimeAsync(ms);
const names = () => [...disk.keys()].map((key) => key.split(/[\\/]/).pop());

afterEach(() => void vi.useRealTimers());
beforeEach(() => {
  vi.useFakeTimers();
  editorMode = false;
  registered = true;
  lock = undefined;
  setting = "ask";
  updates = [];
  asked = [];
  warned = [];
  done.length = 0;
  state = new Map();
  face.calls.length = 0;
  face.idle = Infinity;
  face.holdOk = true;
  face.onHold = undefined;
  face.onMoved = undefined;
  episodeNames = [OLD, NEW];
  disk = new Map([[onDisk(OLD), new TextEncoder().encode(TEXT)]]);
  workspace.fs = memoryFs(disk, { readDirectory: "nested", folderStat: { type: 2, ctime: 0, mtime: 0, size: 0 } });
  (workspace.fs as unknown as { copy: unknown }).copy = async (from: { fsPath: string }, to: { fsPath: string }) => {
    if (disk.has(to.fsPath)) throw new Error("exists");
    disk.set(to.fsPath, disk.get(from.fsPath)!);
  };
  (workspace as unknown as { getConfiguration: unknown }).getConfiguration = () => ({
    get: (key: string, fallback?: unknown) => (key === "noteEditor.titleToFileName" ? setting : fallback),
    update: async (key: string, value: unknown) => void updates.push([key, value]),
  });
  window.showInformationMessage = ((text: string) => {
    asked.push(text);
    return new Promise((resolve) => (answer = resolve as typeof answer));
  }) as typeof window.showInformationMessage;
  window.showWarningMessage = (async (text: string) => void warned.push(text)) as typeof window.showWarningMessage;
  document = open(OLD, TEXT);
});

describe("訊く（既定）", () => {
  test("新しい名前を見せ、［変える］で1つだけ新しい名前になり、書いていた所を開き直す", async () => {
    save(renamer());
    await rest();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`「${OLD}」→「${NEW}」`);
    expect(names(), "押すまで変えない").toEqual([OLD]);
    answer("変える");
    await rest();
    expect(names()).toEqual([NEW]);
    expect(face.calls).toEqual(["hold", "settle", "block", "prepare", "close", `moved ${NEW}`, "refresh"]);
    expect(done).toEqual([`「${OLD}」を「${NEW}」に変えました。`]);
    expect(updates).toEqual([]);
  });

  test("［次回からは自動で変える］は、いま変えて、設定を auto にする", async () => {
    save(renamer());
    await rest();
    answer("次回からは自動で変える");
    await rest();
    expect(names()).toEqual([NEW]);
    expect(updates).toEqual([["noteEditor.titleToFileName", "auto"]]);
  });

  test("［今の名前のまま］は、同じ題の間は起動し直しても訊かない。題を変えたらまた訊く", async () => {
    save(renamer());
    await rest();
    answer("今の名前のまま");
    await rest();
    save(renamer());
    await rest();
    expect(asked).toHaveLength(1);
    document.text = "# 進捗報告7\n";
    save(renamer());
    await rest();
    expect(asked).toHaveLength(2);
    expect(names()).toEqual([OLD]);
  });

  test("出ている間は重ねて訊かない。閉じただけなら、次の保存でまた訊く", async () => {
    const target = renamer();
    save(target);
    save(target);
    await rest();
    save(target);
    await rest();
    expect(asked).toHaveLength(1);
    answer(undefined);
    await rest();
    save(target);
    await rest();
    expect(asked).toHaveLength(2);
  });

  test("訊いている間に本文だけが変わっていたら、打った字は保存してから移す", async () => {
    save(renamer());
    await rest();
    document.text = "# 進捗報告6\n\n本文と続き。\n";
    document.isDirty = true;
    answer("変える");
    await rest();
    expect(names()).toEqual([NEW]);
    expect(new TextDecoder().decode([...disk.values()][0])).toContain("続き");
  });

  test.each(["変える", "次回からは自動で変える"])(
    "見せた題と、いまの題が違うときの［%s］は、変えずに、いまの題で訊き直す",
    async (button) => {
      save(renamer());
      await rest();
      document.text = "# 新しい題\n\n本文。\n";
      document.isDirty = true;
      answer(button);
      await rest();
      expect(names(), "見せていない名前には変えない").toEqual([OLD]);
      expect(asked).toHaveLength(2);
      expect(asked[1]).toContain("2026-12-13_新しい題.md");
      // 自動の設定は、押したとおり入れる
      expect(updates).toEqual(button === "変える" ? [] : [["noteEditor.titleToFileName", "auto"]]);
      answer("変える");
      await rest();
      expect(names()).toEqual(["2026-12-13_新しい題.md"]);
    }
  );

  test("［今の名前のまま］が控えるのは、見せた題（いまの題ではない）", async () => {
    const target = renamer();
    save(target);
    await rest();
    document.text = "# 新しい題\n";
    answer("今の名前のまま");
    await rest();
    save(target);
    await rest();
    expect(asked, "見せていない題は、断られていない").toHaveLength(2);
    expect(asked[1]).toContain("新しい題");
  });

  test("知らせを放っておいて題を変えたら、次の保存で訊き直す。古い知らせのボタンでは何も変えない", async () => {
    const target = renamer();
    save(target);
    await rest();
    const old = answer;
    document.text = "# 新しい題\n";
    save(target);
    await rest();
    expect(asked).toHaveLength(2);
    old("変える");
    await rest();
    expect(names()).toEqual([OLD]);
    expect(done.at(-1)).toContain("新しい知らせで選んでください");
    old(undefined);
    answer("変える");
    await rest();
    expect(names()).toEqual(["2026-12-13_新しい題.md"]);
  });

  test("知らせを放っておいて設定を自動にしたら、次の保存で変わる", async () => {
    const target = renamer();
    save(target);
    await rest();
    setting = "auto";
    save(target);
    await rest(4000);
    expect(names()).toEqual([NEW]);
    answer("変える");
    await rest();
    expect(names(), "古い知らせを押しても、何も起きない").toEqual([NEW]);
  });

  test("訊いている間に別のタブへ替えても・原稿を閉じても、変えるのは訊いた原稿だけ", async () => {
    save(renamer());
    await rest();
    disk.set(onDisk("2026-12-14.md"), new TextEncoder().encode("# 別の題\n"));
    open("2026-12-14.md", "# 別の題\n");
    answer("変える");
    await rest();
    expect(names().sort()).toEqual([NEW, "2026-12-14.md"].sort());
  });

  test("訊いている間に同じ名前のファイルができたら、変えずに理由を1回だけ出す", async () => {
    const target = renamer();
    save(target);
    await rest();
    disk.set(onDisk(NEW), new TextEncoder().encode("別の話"));
    answer("変える");
    await rest();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("同じ名前のファイル");
    expect(new TextDecoder().decode(disk.get(onDisk(NEW)))).toBe("別の話");
    expect(names()).toContain(OLD);
    expect(face.calls.at(-1), "打てるように戻す").toBe("release");
    save(target);
    await rest();
    expect(warned).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  test("止める直前に字が入ったら、手が止まるのを待ち直してから変える（黙って捨てない）", async () => {
    let first = true;
    face.onHold = () => {
      // 1回目は変換中で止められない
      face.holdOk = !first;
      first = false;
    };
    save(renamer());
    await rest();
    answer("変える");
    await rest(3000);
    expect(face.calls.filter((one) => one === "hold")).toHaveLength(2);
    expect(names()).toEqual([NEW]);
  });
});

describe("自動", () => {
  test("訊かずに変え、元の名前も知らせる", async () => {
    setting = "auto";
    save(renamer());
    await rest(300);
    expect(names(), "保存が走り終わるのを待つ").toEqual([OLD]);
    await rest(3000);
    expect(asked).toEqual([]);
    expect(names()).toEqual([NEW]);
    expect(done[0]).toContain(OLD);
  });

  test("待つ間に題を打ちかけていたら、変えない", async () => {
    setting = "auto";
    save(renamer());
    await rest(100);
    document.text = "# 進捗報告6の打ちか\n";
    document.isDirty = true;
    await rest(3000);
    expect(names()).toEqual([OLD]);
    expect(document.isDirty, "変えないのに、頼まれていない保存をしない").toBe(true);
    expect(face.calls, "打つのも止めない").toEqual([]);
  });

  test("待つ間に題を変えて保存し直したら、あとの題で変わる（捨てない）", async () => {
    setting = "auto";
    const target = renamer();
    save(target);
    await rest(500);
    document.text = "# 新しい題\n";
    save(target);
    await rest(8000);
    expect(names()).toEqual(["2026-12-13_新しい題.md"]);
  });
});

describe("文字コード", () => {
  const opened: Array<[string, unknown]> = [];
  beforeEach(() => {
    opened.length = 0;
    (workspace as unknown as { openTextDocument: unknown }).openTextDocument = async (
      uri: { fsPath: string },
      options: { encoding?: string }
    ) => {
      opened.push([uri.fsPath.split(/[\\/]/).pop()!, options.encoding]);
      face.calls.push("open");
      return { encoding: options.encoding };
    };
  });

  test("「エンコード付きで再度開く」で開いていた原稿は、面を開き直す前に、同じ文字コードで開いておく", async () => {
    (document as unknown as { encoding: string }).encoding = "shiftjis";
    save(renamer());
    await rest();
    answer("変える");
    await rest();
    expect(opened).toEqual([[NEW, "shiftjis"]]);
    expect(face.calls.indexOf("open")).toBeLessThan(face.calls.indexOf(`moved ${NEW}`));
    expect(warned).toEqual([]);
  });

  test("文字コードを教えない古い VS Code では、Shift_JIS の原稿の名前を変えない", async () => {
    // 「題」と本文（Shift_JIS のバイト。UTF-8 としては読めない）
    disk.set(onDisk(OLD), Uint8Array.from([0x23, 0x20, 0x91, 0xe8, 0x0a, 0x82, 0xa0, 0x82, 0xa2, 0x82, 0xa4, 0x0a]));
    document.save = async () => true;
    const target = renamer();
    save(target);
    await rest();
    save(target);
    await rest();
    expect(names()).toEqual([OLD]);
    expect(asked, "変えられないものを訊かない").toEqual([]);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("Shift_JIS");
  });
});

describe("待つ間に、変えてよい条件が変わる", () => {
  const closed = (target: InstanceType<typeof NoteTitleRenamer>): void =>
    (target as unknown as { documentClosed?(document: unknown): void }).documentClosed?.(document);

  test("自動の設定を切ったら、待っていた変更もやめる", async () => {
    setting = "auto";
    save(renamer());
    await rest(500);
    setting = "off";
    await rest(8000);
    expect(names()).toEqual([OLD]);
  });

  test("作品の登録を外したら、待っていた変更もやめる", async () => {
    setting = "auto";
    save(renamer());
    await rest(500);
    registered = false;
    await rest(8000);
    expect(names()).toEqual([OLD]);
  });

  test("訊いている間に、ほかの道で名前が変わっていたら、そう言って何もしない", async () => {
    save(renamer());
    await rest();
    disk.set(onDisk("ほかの道.md"), disk.get(onDisk(OLD))!);
    disk.delete(onDisk(OLD));
    document.isDirty = true;
    answer("変える");
    await rest(8000);
    expect(names()).toEqual(["ほかの道.md"]);
    expect(document.isDirty, "未保存の字は文書に残す").toBe(true);
    expect(done.at(-1)).toContain("もう名前が変わっています");
  });

  test("自動で待つ間にファイルが動いたら、保存せずにやめて、理由を出す", async () => {
    setting = "auto";
    save(renamer());
    document.text += "続き";
    document.isDirty = true;
    await rest(500);
    disk.set(onDisk("ほかの道.md"), disk.get(onDisk(OLD))!);
    disk.delete(onDisk(OLD));
    await rest(8000);
    expect(names()).toEqual(["ほかの道.md"]);
    expect(document.isDirty).toBe(true);
    expect(warned.join()).toContain("ファイルの場所が変わったため");
  });

  test("終わりの知らせが来なかった保存の印は、文書を閉じたら捨てる", async () => {
    const target = renamer();
    target.saveStarted(document as never);
    closed(target);
    save(target);
    await rest(20_000);
    expect(asked).toHaveLength(1);
    answer("変える");
    await rest();
    expect(names()).toEqual([NEW]);
  });

  test("改名が返ってこなくても、その原稿がずっと「変えている最中」にならない", async () => {
    const real = workspace.fs.rename;
    (workspace.fs as unknown as { rename: unknown }).rename = () => new Promise(() => undefined);
    const target = renamer();
    save(target);
    await rest();
    answer("変える");
    await rest(60_000);
    expect(face.calls.at(-1), "打てるように戻す").toBe("release");
    (workspace.fs as unknown as { rename: unknown }).rename = real;
    save(target);
    await rest();
    expect(asked).toHaveLength(2);
    answer("変える");
    await rest();
    expect(names().filter((name) => name?.endsWith(".md"))).toEqual([NEW]);
  });

  test("ほかの道（F2 など）の改名は、こちらの保存が書いている途中なら、書き終わりを待ってから始める", async () => {
    let written = (): void => undefined;
    document.text += "続き";
    document.isDirty = true;
    document.save = () =>
      new Promise((resolve) => {
        written = () => {
          disk.set(onDisk(OLD), new TextEncoder().encode(document.text));
          document.isDirty = false;
          resolve(true);
        };
      });
    setting = "auto";
    save(renamer());
    await rest();
    const episode = { ...parseEpisodeFileName(OLD), fileName: OLD, filePath: at(OLD) } as unknown as EpisodeFile;
    const renaming = applyEpisodeRename(work, episode, "2026-12-13_F2.md", "付け直した", "");
    await rest(500);
    expect(names(), "書いている途中で名前を変えない").toEqual([OLD]);
    written();
    await rest(8000);
    expect(await renaming).toBe(true);
    expect(names().filter((name) => name?.endsWith(".md"))).toEqual(["2026-12-13_F2.md"]);
    expect(new TextDecoder().decode(disk.get(onDisk("2026-12-13_F2.md")))).toContain("続き");
  });
});

describe("ファイルを見られない・ほかの道の改名", () => {
  /** 一時的に見られない（ネットワークの先・ほかの道具がつかんでいる など） */
  const blindUntil = (until: number): void => {
    const real = workspace.fs.stat;
    const from = Date.now();
    (workspace.fs as unknown as { stat: unknown }).stat = async (uri: { fsPath: string }) => {
      if (Date.now() - from < until && uri.fsPath === onDisk(OLD)) throw new Error("EBUSY");
      return real(uri as never);
    };
  };

  test("一時的に見られないだけなら、待ち直して変える", async () => {
    setting = "auto";
    save(renamer());
    blindUntil(6000);
    await rest(5000);
    expect(warned).toEqual([]);
    await rest(5000);
    expect(names()).toEqual([NEW]);
  });

  test("ずっと見られなければ、上限で断り、「場所が変わった」とは言わない", async () => {
    setting = "auto";
    document.isDirty = true;
    save(renamer());
    blindUntil(Infinity);
    await rest(30_000);
    expect(document.isDirty, "見られないまま保存を頼まない").toBe(true);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("ファイルを確かめられないため");
  });

  test("待つ間に作者が F2 で名前を変えたら、何も出さずにやめる", async () => {
    setting = "auto";
    save(renamer());
    await rest(500);
    const episode = { ...parseEpisodeFileName(OLD), fileName: OLD, filePath: at(OLD) } as unknown as EpisodeFile;
    await applyEpisodeRename(work, episode, "2026-12-13_F2.md", "付け直した", "");
    await rest(8000);
    expect(names()).toEqual(["2026-12-13_F2.md"]);
    expect(warned).toEqual([]);
  });

  test("上限を過ぎてから改名が済んだら、作品一覧を読み直す", async () => {
    const real = workspace.fs.rename;
    (workspace.fs as unknown as { rename: unknown }).rename = async (...args: Parameters<typeof real>) => {
      await new Promise((resolve) => setTimeout(resolve, 40_000));
      return real(...args);
    };
    save(renamer());
    await rest();
    answer("変える");
    await rest(35_000);
    expect(face.calls).not.toContain("refresh");
    await rest(20_000);
    expect(names()).toContain(NEW);
    expect(face.calls).toContain("refresh");
  });
});

test("こちらの保存が返ってこなくても、F2 の改名をずっと待たせない", async () => {
  document.isDirty = true;
  let giveUp = (_saved: boolean): void => undefined;
  document.save = () => new Promise((resolve) => (giveUp = resolve));
  setting = "auto";
  save(renamer());
  await rest();
  const episode = { ...parseEpisodeFileName(OLD), fileName: OLD, filePath: at(OLD) } as unknown as EpisodeFile;
  const renaming = applyEpisodeRename(work, episode, "2026-12-13_F2.md", "付け直した", "");
  await rest(20_000);
  expect(names()).toContain("2026-12-13_F2.md");
  expect(await renaming).toBe(true);
  // 書いている途中の覚えは起動中ずっと残るので、次の試験へ持ち越さない
  giveUp(false);
  await rest(100);
});

describe("改名のあと", () => {
  test("古い名前のファイルが戻っていたら、消さずに、どちらが新しいかと片づけ方を知らせる", async () => {
    face.onMoved = () =>
      void setTimeout(() => disk.set(onDisk(OLD), new TextEncoder().encode("# 進捗報告6\n\n古い本文。\n")), 700);
    save(renamer());
    await rest();
    answer("変える");
    await rest(8000);
    expect(names()).toEqual(expect.arrayContaining([OLD, NEW]));
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("同じ話が2つのファイルにあります");
    expect(warned[0]).toContain(OLD);
    expect(warned[0]).toContain(NEW);
    expect(warned[0]).not.toContain("削除");
  });

  test("古い名前の画面に未保存の字が残っていたら、古い名前のファイルができたときの案内も書く", async () => {
    // 標準のエディターなど、閉じる口の無い画面が古い名前のまま残った
    face.onMoved = () => void (document.isDirty = true);
    save(renamer());
    await rest();
    answer("変える");
    await rest(8000);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("保存していない字");
    expect(warned[0]).toContain("古い名前のファイルができていたら");
  });

  test.runIf(process.platform === "win32")(
    "英字の大小だけの改名は、面を閉じず、古い名前の警告も出さない",
    async () => {
      const lower = "2026-12-13_report.md";
      const upper = "2026-12-13_Report.md";
      episodeNames = [lower];
      disk.clear();
      disk.set(onDisk(lower), new TextEncoder().encode("# Report\n"));
      document = open(lower, "# Report\n");
      // Windows のファイルの場所は大小を分けない
      const stat = workspace.fs.stat;
      (workspace.fs as unknown as { stat: unknown }).stat = async (uri: { fsPath: string }) => {
        const found = [...disk.keys()].find((key) => key.toLowerCase() === uri.fsPath.toLowerCase());
        return stat({ fsPath: found ?? uri.fsPath } as never);
      };
      const target = renamer();
      save(target);
      await rest();
      answer("変える");
      await rest(200);
      document.isDirty = true;
      await rest(8000);
      expect(names()).toEqual([upper]);
      expect(face.calls, "打っていた面を閉じない").not.toContain("close");
      expect(face.calls.at(-2), "打てるように戻す").toBe("release");
      expect(warned).toEqual([]);
      // 開いたままの文書は、古い字の並びの名前のまま。保存のたびに訊き直さない
      document.isDirty = false;
      save(target);
      await rest();
      expect(asked).toHaveLength(1);
      expect(done).toHaveLength(1);
    }
  );
});

describe("訊かない・変えない", () => {
  test.each([
    ["切", () => { setting = "off"; }],
    ["編集者モード", () => { editorMode = true; }],
    ["校閲中", () => { lock = { holderKind: "editor" }; }],
    ["題が空", () => { document.text = "# \n本文\n"; }],
    ["頭書きのある原稿", () => { document.text = "【タイトル】\n題\n\n【本文】\n# 別\n"; }],
    ["ファイル名と同じ題", () => { document = open(NEW, TEXT); }],
    ["作品の外", () => { document.uri = Uri.file(absPath("ほか", OLD)); }],
  ])("%s", async (_label, arrange) => {
    arrange();
    save(renamer());
    await rest();
    expect(asked).toEqual([]);
    expect(warned).toEqual([]);
    expect(face.calls).toEqual([]);
  });

  test("変えられない題は、理由を1回だけ出す（同じ題の間は繰り返さない）", async () => {
    document.text = `# ${"長".repeat(260)}\n`;
    const target = renamer();
    for (let i = 0; i < 3; i++) {
      save(target);
      await rest();
    }
    expect(asked).toEqual([]);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("題が長く");
  });
});

describe("扉絵", () => {
  const cover = (name: string) => fsPathOf("note", "設定", "note扉絵", name);
  test("記事と一緒に名前が変わる", async () => {
    disk.set(cover("2026-12-13.png"), Uint8Array.from([1]));
    save(renamer());
    await rest();
    answer("変える");
    await rest();
    expect(disk.get(cover("2026-12-13_進捗報告6.png"))).toEqual(Uint8Array.from([1]));
    expect(disk.has(cover("2026-12-13.png"))).toBe(false);
    expect(warned).toEqual([]);
  });
  test("新しい名前の絵が既にあれば、どちらにも触らずに知らせる", async () => {
    disk.set(cover("2026-12-13.png"), Uint8Array.from([1]));
    disk.set(cover("2026-12-13_進捗報告6.png"), Uint8Array.from([2]));
    save(renamer());
    await rest();
    answer("変える");
    await rest();
    expect(disk.get(cover("2026-12-13.png"))).toEqual(Uint8Array.from([1]));
    expect(disk.get(cover("2026-12-13_進捗報告6.png"))).toEqual(Uint8Array.from([2]));
    expect(warned[0]).toContain("扉絵");
  });

  test("同じ幹の名前の話がほかにあれば、動かさずに写す（どちらの記事でも見えたまま）", async () => {
    disk.set(cover("2026-12-13.png"), Uint8Array.from([1]));
    episodeNames = [OLD, `二章/${OLD}`];
    save(renamer());
    await rest();
    answer("変える");
    await rest();
    expect(disk.get(cover("2026-12-13.png"))).toEqual(Uint8Array.from([1]));
    expect(disk.get(cover("2026-12-13_進捗報告6.png"))).toEqual(Uint8Array.from([1]));
    expect(warned).toEqual([]);
  });

  test("ほかの改名の道（F2・右クリック）でも付いてくる。扉絵で失敗しても改名は済み、知らせは1枚", async () => {
    const episode = { ...parseEpisodeFileName(OLD), fileName: OLD, filePath: at(OLD) } as unknown as EpisodeFile;
    disk.set(cover("2026-12-13.png"), Uint8Array.from([1]));
    disk.set(cover("2026-12-13_進捗報告6.png"), Uint8Array.from([2]));
    expect(await applyEpisodeRename(work, episode, NEW, "付け直した", "")).toBe(true);
    expect(names()).toContain(NEW);
    expect(warned).toHaveLength(1);
    expect(warned[0], "済まなかったことを先に書く").toMatch(/^扉絵の名前を.*に変えました。$/);
    expect(done, "変えた知らせと2枚にしない").toEqual([]);

    // 話の一覧を渡さない道では、作品を走査して、同じ名前の話が無いことを見る
    const again = { ...parseEpisodeFileName(NEW), fileName: NEW, filePath: at(NEW) } as unknown as EpisodeFile;
    expect(await applyEpisodeRename(work, again, "2026-12-13_進捗報告7.md", "付け直した", "")).toBe(true);
    expect(disk.get(cover("2026-12-13_進捗報告7.png"))).toEqual(Uint8Array.from([2]));
    expect(disk.has(cover("2026-12-13_進捗報告6.png"))).toBe(false);

    const last = "2026-12-13_進捗報告7.md";
    disk.set(fsPathOf("note", "本文", "二章", last), new TextEncoder().encode("# 別の話\n"));
    const third = { ...parseEpisodeFileName(last), fileName: last, filePath: at(last) } as unknown as EpisodeFile;
    expect(await applyEpisodeRename(work, third, "2026-12-13_進捗報告8.md", "付け直した", "")).toBe(true);
    expect(disk.has(cover("2026-12-13_進捗報告7.png")), "ほかの話も使う絵は残す").toBe(true);
    expect(disk.has(cover("2026-12-13_進捗報告8.png"))).toBe(true);
  });
});
