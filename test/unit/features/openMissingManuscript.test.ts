import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { commands, window, workspace } from "../support/vscodeStub";
import { ManuscriptEditorProvider } from "../../../src/features/manuscriptEditor";
import { openManuscriptFile } from "../../../src/features/manuscriptTab";
import { noteManuscriptMoved, forgetMovedManuscript } from "../../../src/features/movedManuscripts";

/**
 * 一覧が古いまま押した行などから、もう無い名前の話を開いたとき（受付 T0107。設計書6.67.2）。
 *
 * 前は「ファイルが見つからないので開けませんでした」のタブだけが残った。製品が変えた名前なら新しい名前の話を開き、
 * 分からなければ知らせて一覧を読み直す。**無いと確かめられたときだけ**で、読めない・遅いときは今までどおり開きに行く。
 */
const VIEW = "novelai.manuscriptEditorHorizontal";
const DIR = "C:/作品/本文";
const at = (name: string): string => `${DIR}/${name}`;
const OLD = at("第2話_つづき.txt");
const NEW = at("第3話_つづき.txt");

let files: Set<string>;
let broken: "読めない" | "返事が来ない" | undefined;
const executed: Array<{ command: string; args: unknown[] }> = [];
const warnings: string[] = [];
const kept = { stat: workspace.fs.stat, warn: window.showWarningMessage, run: commands.executeCommand };
const pathOf = (uri: unknown): string => String((uri as { fsPath: string }).fsPath).replace(/\\/gu, "/").replace(/^c:/u, "C:");
const opened = (): string[] => executed.filter((one) => one.command === "vscode.openWith").map((one) => pathOf(one.args[0]));
const refreshed = (): number => executed.filter((one) => one.command === "novelai.refresh").length;

beforeEach(() => {
  files = new Set([DIR]);
  broken = undefined;
  executed.length = 0;
  warnings.length = 0;
  (workspace.fs as { stat: unknown }).stat = async (uri: unknown) => {
    if (broken === "返事が来ない") return new Promise(() => undefined);
    if (broken === "読めない") throw Object.assign(new Error("使用中"), { code: "Unavailable" });
    if (!files.has(pathOf(uri))) throw Object.assign(new Error("無い"), { code: "FileNotFound" });
    return { mtime: 1, size: 1, type: 1, ctime: 1 };
  };
  (window as { showWarningMessage: unknown }).showWarningMessage = async (text: string) => void warnings.push(text);
  (commands as { executeCommand: unknown }).executeCommand = async (command: string, ...args: unknown[]) =>
    void executed.push({ command, args });
});
afterEach(() => {
  vi.useRealTimers();
  for (const one of [OLD, NEW]) forgetMovedManuscript(one);
  (workspace.fs as { stat: unknown }).stat = kept.stat;
  (window as { showWarningMessage: unknown }).showWarningMessage = kept.warn;
  (commands as { executeCommand: unknown }).executeCommand = kept.run;
});

describe("もう無い名前の話を開く", () => {
  test("製品が変えた名前なら、新しい名前の話を開く", async () => {
    noteManuscriptMoved(OLD, NEW);
    files.add(NEW);
    await openManuscriptFile(OLD, VIEW);
    expect(opened()).toEqual([NEW]);
    expect(warnings).toEqual([]);
    expect(refreshed(), "一覧が古いので読み直す").toBe(1);
  });

  test.each([
    ["名前を変えた覚えが無い", () => undefined],
    ["新しい名前のファイルも無い", () => noteManuscriptMoved(OLD, NEW)],
  ])("%s：開かずに知らせて、一覧を読み直す", async (_name, arrange) => {
    arrange();
    await openManuscriptFile(OLD, VIEW);
    expect(opened()).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("第2話_つづき.txt");
    expect(refreshed()).toBe(1);
  });

  test.each([
    ["ファイルが在る", () => files.add(OLD)],
    ["読めない", () => (broken = "読めない")],
    ["置き場のフォルダーごと見えない（ドライブが外れている）", () => files.delete(DIR)],
  ])("%s：今までどおり開きに行く", async (_name, arrange) => {
    noteManuscriptMoved(OLD, NEW);
    arrange();
    await openManuscriptFile(OLD, VIEW);
    expect(opened()).toEqual([OLD]);
    expect(warnings).toEqual([]);
    expect(refreshed()).toBe(0);
  });

  test("返事が遅いときは、待ち続けずに開きに行く", async () => {
    vi.useFakeTimers();
    broken = "返事が来ない";
    const done = openManuscriptFile(OLD, VIEW);
    await vi.advanceTimersByTimeAsync(2_000);
    await done;
    expect(opened()).toEqual([OLD]);
  });
});

describe("検索・校正・メモなどの行から飛ぶ", () => {
  const provider = () =>
    new ManuscriptEditorProvider({ workOf: () => undefined } as never, "setting", VIEW);

  test("分からない名前なら、知らせて終わる（標準の画面で開き直さない）", async () => {
    expect(await provider().revealLine(OLD, 3)).toBe(true);
    expect(opened()).toEqual([]);
    expect(warnings).toHaveLength(1);
  });
});
