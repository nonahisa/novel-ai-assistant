import { beforeEach, describe, expect, test, vi } from "vitest";
import { Uri, window, workspace } from "../support/vscodeStub";

const { convertOne, alreadyMarkdown } = vi.hoisted(() => ({
  convertOne: vi.fn<(filePath: string) => Promise<string | undefined>>(),
  alreadyMarkdown: vi.fn<(filePath: string) => Promise<string | undefined>>(),
}));
vi.mock("../../../src/features/markdownConvert", async (original) => ({
  ...(await original<typeof import("../../../src/features/markdownConvert")>()),
  convertOne,
  alreadyMarkdown,
}));
const { fileHolds } = vi.hoisted(() => ({ fileHolds: vi.fn<(filePath: string, text: string) => Promise<boolean>>() }));
vi.mock("../../../src/core/documentSave", async (original) => ({
  ...(await original<typeof import("../../../src/core/documentSave")>()),
  fileHolds,
}));
const { addEmphasis, importRuby } = await import("../../../src/features/ruby");

/**
 * .txt で選んで傍点を押すと、.md に替えてから付ける。替えた .md の中身が .txt と違う
 * （別の機械で直した .md だけが届いている・替えるときにルビの書き方を直して字がずれた）と、
 * 前の範囲のまま、選んでいない字に傍点が付いていた（2026-12-27 のレビュー）
 */
interface Spot { line: number; character: number }
const TXT = "/works/a/本文/001.txt";
const MD = "/works/a/本文/001.md";

function editorOf(filePath: string, text: string, start: Spot, end: Spot, isDirty = false) {
  const lines = text.split("\n");
  const offset = (at: Spot): number => lines.slice(0, at.line).join("\n").length + (at.line > 0 ? 1 : 0) + at.character;
  const edits: string[] = [];
  const document = {
    uri: Uri.file(filePath),
    isDirty,
    lineCount: lines.length,
    lineAt: (line: number) => ({ text: lines[line] }),
    getText: (part?: { start: Spot; end: Spot }) => (part ? text.slice(offset(part.start), offset(part.end)) : text),
    offsetAt: offset,
    positionAt: (at: number) => {
      const before = text.slice(0, at).split("\n");
      return { line: before.length - 1, character: before[before.length - 1].length };
    },
    save: vi.fn(async () => {
      document.isDirty = false;
      return true;
    }),
  };
  return {
    edits,
    document,
    selection: { start, end, active: end, anchor: start, isEmpty: start.line === end.line && start.character === end.character },
    edit: async (build: (builder: { replace(range: unknown, to: string): void }) => void) => {
      build({ replace: (_range, to) => void edits.push(to) });
      return true;
    },
  };
}

let informed: string[] = [];
let warned: string[] = [];
let md: ReturnType<typeof editorOf>;
/** .md のタブに前から残っている選択（選ぶ所を渡さずに開くと、VS Code はこれを戻す） */
let mdKeeps: { start: Spot; end: Spot } | undefined;

function setUp(txt: string, mdText: string, start: Spot, end: Spot, isDirty = false) {
  const front = editorOf(TXT, txt, start, end, isDirty);
  Object.assign(window, { activeTextEditor: front });
  Object.assign(workspace, { openTextDocument: vi.fn(async () => ({ uri: Uri.file(MD), isDirty: false, getText: () => mdText })) });
  Object.assign(window, {
    showTextDocument: vi.fn(async (_document: unknown, options?: { selection?: { start: Spot; end: Spot } }) => {
      const at = options?.selection ?? mdKeeps;
      md = editorOf(MD, mdText, at?.start ?? { line: 0, character: 0 }, at?.end ?? { line: 0, character: 0 });
      return md;
    }),
  });
  return front;
}

beforeEach(() => {
  informed = [];
  warned = [];
  convertOne.mockReset();
  convertOne.mockResolvedValue(MD);
  alreadyMarkdown.mockReset();
  alreadyMarkdown.mockResolvedValue(undefined);
  mdKeeps = undefined;
  fileHolds.mockReset();
  fileHolds.mockResolvedValue(true);
  Object.assign(window, {
    showInformationMessage: vi.fn(async (text: string) => void informed.push(text)),
    showWarningMessage: vi.fn(async (text: string) => {
      warned.push(text);
      return text.startsWith("この操作は") ? "このファイルを .md にする" : "直す";
    }),
  });
});

describe(".md に替えたあとの傍点・ルビの取り込み", () => {
  test("選んだ所まで同じ中身なら、そのまま付ける", async () => {
    setUp("一行目\n彼は走った", "一行目\n彼は走った\n続き", { line: 1, character: 2 }, { line: 1, character: 4 });
    await addEmphasis();
    expect(md.edits).toEqual(["{{走っ}}"]);
  });

  test.each([
    ["別の機械で直した .md", "一行目\n彼は走った", "一行目を直した\n昨日、彼は走った"],
    ["前のルビの書き方が変わってずれた", "漢字《かんじ》\n彼は走った", "{漢字|かんじ}\n彼は走った"],
    ["同じ字数で別の字", "一行目\n彼は走った", "一行目\n彼が歩いた"],
  ])("中身が違う（%s）なら、どこにも付けずに開いて、選び直してもらう", async (_name, txt, mdText) => {
    setUp(txt, mdText, { line: 1, character: 2 }, { line: 1, character: 4 });
    await addEmphasis();
    expect(md.edits).toEqual([]);
    expect(informed.join()).toContain("選び直して");
  });

  test("ルビの取り込みも、選んだ範囲がずれていたら当てない", async () => {
    setUp("一行目\n｜漢字《かんじ》", "直した一行目\n｜漢字《かんじ》", { line: 1, character: 0 }, { line: 1, character: 8 });
    await importRuby({ workOf: () => undefined } as never);
    expect(md.edits).toEqual([]);
    expect(informed.join()).toContain("選び直して");
  });

  test("未保存の字は、名前を替える前に保存する（古いタブに取り残さない）", async () => {
    const front = setUp("彼は走った", "彼は走った", { line: 0, character: 2 }, { line: 0, character: 4 }, true);
    convertOne.mockImplementation(async () => {
      expect(front.document.isDirty).toBe(false);
      return MD;
    });
    await addEmphasis();
    expect(front.document.save).toHaveBeenCalledTimes(1);
    expect(md.edits).toEqual(["{{走っ}}"]);
  });

  test("何も選んでいなければ、.md に前から残っている選択へは付けない", async () => {
    mdKeeps = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
    setUp("彼は走った", "朝、彼は走った", { line: 0, character: 2 }, { line: 0, character: 2 });
    await addEmphasis();
    expect(md.edits).toEqual([]);
    expect(informed.join()).toContain("傍点を付ける文字を選んでから");
  });

  test("もう .md に替わっていて、古い .txt のタブに未保存の字があれば、保存せずに知らせる（.txt を復活させない）", async () => {
    alreadyMarkdown.mockResolvedValue(MD);
    const front = setUp("彼は走った", "彼は走った", { line: 0, character: 2 }, { line: 0, character: 4 }, true);
    await addEmphasis();
    expect(front.document.save).not.toHaveBeenCalled();
    expect(convertOne).not.toHaveBeenCalled();
    expect(warned.join()).toContain("001.md");
  });

  test("替えている間に打った字が .txt に残ったら、傍点を付けずに知らせる", async () => {
    const front = setUp("彼は走った", "彼は走った", { line: 0, character: 2 }, { line: 0, character: 4 });
    convertOne.mockImplementation(async () => {
      front.document.isDirty = true;
      return MD;
    });
    await addEmphasis();
    expect(md?.edits ?? []).toEqual([]);
    expect(warned.join()).toContain("元の .txt のタブ");
  });

  test("名前を替えた直後の画面がまだ古い本文なら、ファイルに追いつくのを待ってから付ける", async () => {
    fileHolds.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    setUp("彼は走った", "彼は走った", { line: 0, character: 2 }, { line: 0, character: 4 });
    await addEmphasis();
    expect(fileHolds).toHaveBeenCalledTimes(3);
    expect(md.edits).toEqual(["{{走っ}}"]);
  });

  test("開いている .md に保存していない字があれば、待たずにその話を見せて、保存を頼む", async () => {
    setUp("彼は走った", "彼は走った続き", { line: 0, character: 2 }, { line: 0, character: 4 });
    Object.assign(workspace, {
      openTextDocument: vi.fn(async () => ({ uri: Uri.file(MD), isDirty: true, getText: () => "彼は走った続き" })),
    });
    await addEmphasis();
    expect(fileHolds).not.toHaveBeenCalled();
    expect(md.edits).toEqual([]);
    expect(warned.join()).toContain("保存してから、選び直して");
  });

  test("保存できなければ、名前を替えずに止める", async () => {
    const front = setUp("彼は走った", "彼は走った", { line: 0, character: 2 }, { line: 0, character: 4 }, true);
    front.document.save.mockResolvedValue(false);
    await addEmphasis();
    expect(convertOne).not.toHaveBeenCalled();
    expect(warned.join()).toContain("まだ保存していない文字がある");
  });
});
