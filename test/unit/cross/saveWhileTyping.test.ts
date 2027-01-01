import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { writeTextFilePreferringOpenDocument } from "../../../src/core/openDocumentEdit";
import { describePresaveFailures } from "../../../src/core/syncPresave";
import { readTextFile } from "../../../src/core/textFile";
import { ManuscriptEditorProvider } from "../../../src/features/manuscriptEditor";
import { saveDirtyDocumentsOf } from "../../../src/features/presave";
import { createSyncPresave } from "../../../src/features/presaveBeforeSync";
import type { WorkEntry } from "../../../src/models/types";
import { installFakeDisk, openFakeDocument, type FakeDisk, type FakeOpenDocument } from "../support/openDocumentFake";
import { absPath } from "../support/osPath";
import { window, workspace } from "../support/vscodeStub";

/**
 * `document.save()` は「書けたか」ではなく「いま未保存でないか」を返す。書けていても、保存の間に
 * 次の字が打たれると false になる（2026-12-26 の総点検。`core/documentSave.ts`）。
 *
 * **「書けた」と誤って読むほうが害が大きい**ので、書けていない形も同じ場所で見る。
 */
const work: WorkEntry = {
  id: "work_typing",
  title: "氷の街",
  folderPath: absPath("novels", "work_typing"),
  registeredAt: "2026-12-26T00:00:00.000Z",
};
const file = nodePath.join(work.folderPath, "本文", "001.txt");

let disk: FakeDisk;
let warned: string[];

beforeEach(() => {
  disk = installFakeDisk();
  warned = [];
  workspace.textDocuments.length = 0;
  window.showWarningMessage = (async (message: string) => {
    warned.push(message);
    return undefined;
  }) as typeof window.showWarningMessage;
});
afterEach(() => {
  workspace.textDocuments.length = 0;
  workspace.applyEdit = async () => true;
});

/** 書けたが、書いている間に次の字が打たれた */
function typedWhileSaving(document: FakeOpenDocument): void {
  document.save = vi.fn(async () => {
    disk.write(file, document.text);
    document.text += "次の字";
    document.dirty = true;
    return false;
  });
}
/** 書けなかった（権限・外での変更との衝突） */
function refused(document: FakeOpenDocument): void {
  document.save = vi.fn(async () => false);
}
/** 走っていた前の保存だけが書き終わった。頼んだときの字は、まだファイルに無い */
function olderSaveOnly(document: FakeOpenDocument, older: string): void {
  document.save = vi.fn(async () => {
    disk.write(file, older);
    return false;
  });
}

describe("開いている文書へ当てて保存する（plot.md・単話プロット）", () => {
  async function write(setUp: (document: FakeOpenDocument) => void) {
    disk.write(file, "一行目\n");
    const document = openFakeDocument(disk, file, "一行目\n");
    setUp(document);
    return writeTextFilePreferringOpenDocument(file, await readTextFile(file), "一行目\n二行目\n");
  }

  test("書けていれば、打ち足しで false が返っても「保存できませんでした」と言わない", async () => {
    expect(await write(typedWhileSaving)).toMatchObject({ ok: true, via: "document", saved: true });
    expect(disk.read(file)).toBe("一行目\n二行目\n");
  });

  test("書けていなければ、書けたと言わない", async () => {
    expect(await write(refused)).toMatchObject({ ok: true, via: "document", saved: false });
    workspace.textDocuments.length = 0;
    expect(await write((document) => olderSaveOnly(document, "一行目\n途中"))).toMatchObject({ saved: false });
  });

  test("書いたあとのファイルを読めなければ、書けたと言わない", async () => {
    const read = workspace.fs.readFile;
    const result = await write((document) => {
      document.save = vi.fn(async () => {
        workspace.fs.readFile = (async () => {
          throw new Error("ほかのアプリが使用中です");
        }) as typeof read;
        return false;
      });
    });
    expect(result).toMatchObject({ saved: false });
  });
});

describe("タブの未保存の印（●）", () => {
  // 代役にはタブが無い（`documentDirty.ts` は、読めなければ文書の印だけで決める）
  const screen = window as unknown as { tabGroups?: unknown };
  afterEach(() => {
    delete screen.tabGroups;
  });
  const markUntil = (cleared: () => boolean): void => {
    const tab = { input: { uri: { fsPath: nodePath.resolve(file) } }, get isDirty() { return !cleared(); } };
    screen.tabGroups = { all: [{ tabs: [tab] }] };
  };
  const open = (): FakeOpenDocument => {
    disk.write(file, "前\n");
    return openFakeDocument(disk, file, "書きかけ\n", { dirty: true });
  };

  test("書き終わりより少し遅れて下りても、残りの字と読まない", async () => {
    const document = open();
    let saved = 0;
    const real = document.save;
    document.save = vi.fn(async () => {
      saved = Date.now();
      return real();
    });
    markUntil(() => saved > 0 && Date.now() - saved > 60);
    expect(await createSyncPresave().saveInside([work.folderPath])).toEqual({ saved: 1, failures: [] });
  });

  test("下りないままなら進めない。打った字は無いので、打ち足しがあるとは言わない", async () => {
    open();
    markUntil(() => false);
    expect(await createSyncPresave().saveInside([work.folderPath])).toMatchObject({ saved: 0, failures: [{ reason: "stillMarked" }] });
  });
});

describe("検知・改名の前の保存（残りの字があると、画面と違う本文を読む・話が割れる）", () => {
  function openDirty(): FakeOpenDocument {
    disk.write(file, "前\n");
    return openFakeDocument(disk, file, "書きかけ\n", { dirty: true });
  }

  test("書けていても、残りの字があるので進まない。保存できない文書があるとは言わない", async () => {
    typedWhileSaving(openDirty());
    expect(await saveDirtyDocumentsOf(work, "推敲")).toBe(false);
    expect(warned).toEqual(["保存後も未保存の文書が残っているため、推敲を中止しました。"]);
  });

  test("書けていなければ、保存できない文書があると言って止まる", async () => {
    refused(openDirty());
    expect(await saveDirtyDocumentsOf(work, "推敲")).toBe(false);
    expect(warned).toEqual(["保存できない文書があるため、推敲を中止しました。"]);
  });

  test("ふつうに書けたら進む", async () => {
    openDirty();
    expect(await saveDirtyDocumentsOf(work, "推敲")).toBe(true);
    expect(disk.read(file)).toBe("書きかけ\n");
  });
});

describe("名前を変えている間に頼まれた保存（原稿エディター）", () => {
  type SaveRenamed = (this: unknown, to: string) => Promise<unknown>;
  const { saveRenamed } = ManuscriptEditorProvider.prototype as unknown as { saveRenamed: SaveRenamed };
  const save = async (setUp: (document: FakeOpenDocument) => void): Promise<unknown> => {
    disk.write(file, "前\n");
    const document = openFakeDocument(disk, file, "書きかけ\n", { dirty: true });
    setUp(document);
    Object.assign(workspace, { openTextDocument: async () => workspace.textDocuments[0] });
    return saveRenamed.call({}, file);
  };

  test("書けていれば、打ち足しがあっても「保存できていません」と言わない", async () => {
    expect(await save(typedWhileSaving)).toBeDefined();
    expect(warned).toEqual([]);
  });

  test("書けていなければ、保存できていないと言う", async () => {
    expect(await save(refused)).toBeUndefined();
    expect(warned.join()).toContain("保存できていません");
  });
});

describe("同期の記録の前の保存", () => {
  function openDirty(): FakeOpenDocument {
    disk.write(file, "前\n");
    return openFakeDocument(disk, file, "書きかけ\n", { dirty: true });
  }

  test("書けていても、残りの字は記録に入らないので保存できたことにしない。わけは打ち足しと言う", async () => {
    typedWhileSaving(openDirty());
    expect(await createSyncPresave().saveInside([work.folderPath])).toEqual({
      saved: 0,
      failures: [{ filePath: expect.stringContaining("001.txt"), reason: "typing" }],
    });
  });

  test("書けていなければ、保存できなかったと言う", async () => {
    refused(openDirty());
    expect(await createSyncPresave().saveInside([work.folderPath])).toMatchObject({ saved: 0, failures: [{ reason: "saveFailed" }] });
  });

  test("外の変更との衝突で保存を断られ、中身がたまたまファイルと同じなら、打ち足しがあるとは言わない", async () => {
    const document = openDirty();
    disk.write(file, document.text);
    document.save = vi.fn(async () => false);
    const { saved, failures } = await createSyncPresave().saveInside([work.folderPath]);
    expect({ saved, reasons: failures.map((one) => one.reason) }).toEqual({ saved: 0, reasons: ["stillMarked"] });
    // 書けているので「保存できませんでした」とは言わない。止めることは言う
    expect(describePresaveFailures(failures)).not.toContain("保存できな");
    expect(describePresaveFailures(failures)).toContain("記録を中止しました");
  });

  test("選んでから自動保存が先に済ませていたら、断られても失敗ではない（今までどおり）", async () => {
    const document = openDirty();
    document.save = vi.fn(async () => {
      disk.write(file, `${document.text}末尾の加工`);
      document.dirty = false;
      return false;
    });
    expect(await createSyncPresave().saveInside([work.folderPath])).toEqual({ saved: 1, failures: [] });
  });
});
