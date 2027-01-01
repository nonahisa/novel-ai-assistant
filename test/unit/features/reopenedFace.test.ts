import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TabInputCustom, TabInputText, Uri, window, workspace } from "../support/vscodeStub";
import {
  MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE as HORIZONTAL,
  MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE as NOTE,
  MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE as SCRIPT,
  MANUSCRIPT_EDITOR_VIEW_TYPE as VERTICAL,
} from "../../../src/core/manuscriptViewTypes";
import { manuscriptLedgerKey, markOwnOpening } from "../../../src/features/manuscriptTab";
import { renumberEpisodeFile } from "../../../src/features/episodeRenumberShared";
import { faceArrived, watchReplacedFaces } from "../../../src/features/reopenedFace";

/**
 * 作者が「エディターを再度開く」で原稿の画面を選んだかの見分け
 * （作者の声 2027-01-01「noteの記事、何回エディター直しても縦書きで出ます」。設計書6.25.5）。
 */
const uri = Uri.file("C:/作品/本文/001.md");
const key = manuscriptLedgerKey(uri as never);
const text = () => ({ input: new TabInputText(uri), isActive: false });
const custom = (viewType: string, isActive = false) => ({ input: new TabInputCustom(uri, viewType), isActive });

let onTabs: (event: { closed: unknown[] }) => void;
let groups: Array<{ tabs: unknown[] }>;
const holder = window as unknown as { tabGroups: unknown };
const before = holder.tabGroups;
/** 起動した（そのときに在ったタブを控える） */
const start = (): void => void watchReplacedFaces();
const comes = (viewType: string): boolean => faceArrived(key, viewType).chosen();

beforeEach(() => {
  vi.useFakeTimers();
  groups = [];
  holder.tabGroups = {
    get all() {
      return groups;
    },
    onDidChangeTabs: (listener: typeof onTabs) => {
      onTabs = listener;
      return { dispose: () => undefined };
    },
  };
  start();
});
afterEach(() => {
  faceArrived(key, "");
  holder.tabGroups = before;
  vi.useRealTimers();
});

describe("選んだと読む", () => {
  test.each([
    ["縦書 → 横書", VERTICAL, HORIZONTAL],
    ["横書 → 縦書", HORIZONTAL, VERTICAL],
    ["note → 縦書", NOTE, VERTICAL],
    ["縦書 → 脚本", VERTICAL, SCRIPT],
    ["ほかの拡張機能の画面 → note", "vscode.markdown.preview.editor", NOTE],
  ])("%s：元の画面が閉じてすぐ来た。1回だけ", (_name, from, to) => {
    onTabs({ closed: [custom(from)] });
    expect(comes(to)).toBe(true);
    expect(comes(to)).toBe(false);
  });

  test("元のタブがまだ閉じていなくても、同じ列に並んでいれば分かる（文字だけの画面から）", () => {
    groups = [{ tabs: [text(), custom(HORIZONTAL, true)] }];
    expect(comes(HORIZONTAL)).toBe(true);
  });

  test("元のタブの閉じた知らせが、新しい画面の立ち上がりの途中で届いても分かる", () => {
    const arrival = faceArrived(key, HORIZONTAL);
    vi.advanceTimersByTime(4_000);
    onTabs({ closed: [custom(VERTICAL)] });
    expect(arrival.chosen()).toBe(true);
  });
});

describe("選んだと読まない", () => {
  test("ふつうに開いた・別の列に別の画面がある・同じ画面を閉じて開き直した", () => {
    expect(comes(HORIZONTAL)).toBe(false);
    groups = [{ tabs: [custom(VERTICAL, true)] }, { tabs: [custom(HORIZONTAL, true)] }];
    expect(comes(HORIZONTAL)).toBe(false);
    groups = [];
    onTabs({ closed: [custom(HORIZONTAL)] });
    expect(comes(HORIZONTAL)).toBe(false);
  });

  test("閉じてから時間がたっている（閉じていた話をエクスプローラーから開いた）", () => {
    onTabs({ closed: [custom(VERTICAL)] });
    vi.advanceTimersByTime(5_000);
    expect(comes(HORIZONTAL)).toBe(false);
  });

  test("ウィンドウの復元：同じ列に2つの画面が並んでいた。裏のタブが後から立ち上がっても数えない", () => {
    groups = [{ tabs: [text(), custom(VERTICAL), custom(HORIZONTAL, true)] }];
    start();
    expect(comes(HORIZONTAL)).toBe(false);
    groups = [{ tabs: [text(), custom(VERTICAL, true), custom(HORIZONTAL)] }];
    expect(comes(VERTICAL)).toBe(false);
  });

  test("復元した画面を閉じて、あとから選び直したなら数える", () => {
    groups = [{ tabs: [custom(HORIZONTAL, true)] }];
    start();
    expect(comes(HORIZONTAL)).toBe(false);
    onTabs({ closed: [custom(HORIZONTAL)] });
    expect(comes(VERTICAL)).toBe(true);
    onTabs({ closed: [custom(VERTICAL)] });
    expect(comes(HORIZONTAL)).toBe(true);
  });

  test("製品が開いた画面。製品が縦書で開いた直後に作者が横書へ替えたのは、選んだもの", () => {
    onTabs({ closed: [custom(VERTICAL)] });
    markOwnOpening(uri as never, HORIZONTAL);
    expect(comes(HORIZONTAL)).toBe(false);

    markOwnOpening(uri as never, VERTICAL);
    onTabs({ closed: [custom(VERTICAL)] });
    expect(comes(HORIZONTAL)).toBe(true);
    onTabs({ closed: [custom(HORIZONTAL)] });
    expect(comes(VERTICAL)).toBe(true);
  });
});

/*
  題の無い名前（`002.txt`）の話数を付け替えると、003 が 004 へ移って空いた名前へ、すぐ 002 が移ってくる。同じ名前で
  「縦書が閉じて、横書が来た」ように見えるが、作者は何も選んでいない
*/
test("話数の付け替えで、別の話がその名前へ移ってきた画面は、選んだと読まない", async () => {
  const files = workspace.fs as unknown as { rename?: unknown };
  files.rename = async () => undefined;
  onTabs({ closed: [custom(VERTICAL)] });
  await renumberEpisodeFile("C:/作品/本文/000.md", "C:/作品/本文/001.md");
  delete files.rename;
  expect(comes(HORIZONTAL)).toBe(false);
  // 移ってきたあとで作者が選べば、選んだもの
  onTabs({ closed: [custom(HORIZONTAL)] });
  expect(comes(VERTICAL)).toBe(true);
});

test.each(["insertEpisode", "removeEpisode"])("%s.ts は、話数の付け替えの改名を共通の口に通す", (name) => {
  const source = readFileSync(`src/features/${name}.ts`, "utf8");
  expect(source).toContain("renumberEpisodeFile(from, to)");
  expect(source).not.toContain("fs.rename(");
});

/** 印を忘れた開き方が1つでもあると、製品が開いただけで作品の開く画面が替わる */
test.each(["manuscriptTab", "manuscriptEditor", "noteFaceSwitch"])(
  "%s.ts の vscode.openWith は、どれも直前に「製品が開いた」印を付ける",
  (name) => {
    const source = readFileSync(`src/features/${name}.ts`, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const calls = source.split(/await vscode\.commands\.executeCommand\(\s*"vscode\.openWith"/u);
    expect(calls.length).toBeGreaterThan(1);
    for (const head of calls.slice(0, -1)) expect(head.trimEnd()).toMatch(/markOwnOpening\([^;]*\);$/u);
    expect(source.split('"vscode.openWith"').length).toBe(calls.length);
  }
);
