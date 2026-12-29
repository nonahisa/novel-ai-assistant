import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  exportFileBaseName,
  exportFileNameCandidates,
  exportDirectoryFor,
  exportFormatChoices,
  readSnapshot,
  snapshotPath,
  updatesSnapshot,
  writeAudienceCsvExport,
  writeAudienceExport,
  writeSnapshotFile,
} from "../../../src/features/exportSettingsForAudience";
import { buildExportDocument } from "../../../src/core/settingsExportProfiles";
import { snapshotOf } from "../../../src/core/settingsExportDiff";
import {
  FIXTURE_OPTIONS,
  fixtureData,
} from "../support/settingsExportFixture";
import { FileSystemError, Uri, workspace } from "../support/vscodeStub";
import { absPath, SEP } from "../support/osPath";

/**
 * 提供先を選んだ設定資料の書き出し（設計書6.75）。
 *
 * **既存ファイルは上書きできない**（`atomicWrite.ts`）。同じ提供先へ
 * 2回書き出すと名前がぶつかるので、`timestampedFileName` の流儀で
 * 別名へ逃げる。ここで確かめるのは「名前の形」と「前のものを潰さない」
 * ことの2つで、どちらも実機まで行かないと気づけない種類の失敗である。
 */

/** 2026-09-05 14:30:05 */
const AT = new Date(2026, 8, 5, 14, 30, 5);

describe("書き出すファイルの名前", () => {
  test("提供先と時点が名前に入る", () => {
    expect(exportFileBaseName("illustration", 12)).toBe(
      "設定資料（イラスト発注用・第12話まで）"
    );
    expect(exportFileBaseName("editorial", null)).toBe(
      "設定資料（編集部用・全話）"
    );
    expect(exportFileBaseName("introduction", 3)).toBe(
      "設定資料（紹介用・第3話まで）"
    );
  });

  test("第M〜N話で絞ったときは、範囲が名前に入る", () => {
    expect(exportFileBaseName("illustration", { from: 3, to: 8 })).toBe(
      "設定資料（イラスト発注用・第3〜8話）"
    );
    expect(exportFileBaseName("editorial", { from: 5, to: 5 })).toBe(
      "設定資料（編集部用・第5話）"
    );
  });

  test("いちばん先に試すのは、時刻の付かない名前", () => {
    // 何度も書き出すものではないので、ふだんは読みやすい名前で置く
    expect(exportFileNameCandidates("illustration", 12, AT, 3)).toEqual([
      "設定資料（イラスト発注用・第12話まで）.md",
      "設定資料（イラスト発注用・第12話まで） 2026-09-05 1430.md",
      "設定資料（イラスト発注用・第12話まで） 2026-09-05 143005.md",
    ]);
  });
});

describe("形式の選択肢（F6）", () => {
  test("Markdown が先頭で、7つの形式が並ぶ", () => {
    expect(exportFormatChoices(true).map((choice) => choice.id)).toEqual([
      "markdown",
      "html",
      "csv",
      "pdf",
      "docx",
      "graph",
      "diff",
    ]);
  });

  test("手元の VS Code では、どれも使える", () => {
    for (const choice of exportFormatChoices(true)) {
      expect(choice.blockedReason, choice.id).toBeNull();
    }
  });

  test("ブラウザ版では、ブラウザで印刷する2つだけを、消さずに理由つきで押せなくする", () => {
    const choices = exportFormatChoices(false);
    expect(choices).toHaveLength(7);
    const blocked = choices.filter((choice) => choice.blockedReason !== null);
    expect(blocked.map((choice) => choice.id)).toEqual(["pdf", "graph"]);
    expect(blocked[0].blockedReason).toContain("ブラウザ版");
  });

  test("差分の控えは .aiwriter の下に、提供先ごとに1つ", () => {
    expect(snapshotPath(absPath("works", "灯の塔", ".aiwriter"), "illustration")).toBe(
      absPath("works", "灯の塔", ".aiwriter", "settings-exports", "illustration.json")
    );
  });
});

describe("書き出し", () => {
  const DIRECTORY = absPath("works", "灯の塔", "設定");
  const files = new Map<string, Uint8Array>();
  const directories = new Set<string>();

  const key = (fullPath: string) => Uri.file(fullPath).fsPath;

  function names(): string[] {
    return [...files.keys()]
      .map((full) => full.slice(full.lastIndexOf(SEP) + 1))
      .sort();
  }

  beforeEach(() => {
    files.clear();
    directories.clear();
    workspace.fs = {
      createDirectory: vi.fn(async (uri: { fsPath: string }) => {
        directories.add(uri.fsPath);
      }),
      stat: vi.fn(async (uri: { fsPath: string }) => {
        const found = files.get(uri.fsPath);
        if (!found) throw new FileSystemError("missing", "FileNotFound");
        return { type: 1, ctime: 0, mtime: 0, size: found.length };
      }),
      writeFile: vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
        files.set(uri.fsPath, bytes);
      }),
      readFile: vi.fn(async (uri: { fsPath: string }) => {
        const found = files.get(uri.fsPath);
        if (!found) throw new FileSystemError("missing", "FileNotFound");
        return found;
      }),
      rename: vi.fn(
        async (
          from: { fsPath: string },
          to: { fsPath: string },
          options?: { overwrite?: boolean }
        ) => {
          const found = files.get(from.fsPath);
          if (!found) throw new Error("一時ファイルがありません");
          if (!options?.overwrite && files.has(to.fsPath)) {
            throw new FileSystemError("exists", "FileExists");
          }
          files.set(to.fsPath, found);
          files.delete(from.fsPath);
        }
      ),
      delete: vi.fn(async (uri: { fsPath: string }) => {
        files.delete(uri.fsPath);
      }),
    } as never;
  });

  test("置き場を作ってから、提供先の名前で書く", async () => {
    const target = await writeAudienceExport(
      DIRECTORY,
      "illustration",
      12,
      "本文",
      AT
    );

    expect(directories.has(key(DIRECTORY))).toBe(true);
    expect(target.endsWith("設定資料（イラスト発注用・第12話まで）.md")).toBe(
      true
    );
    expect(new TextDecoder().decode(files.get(key(target)))).toBe("本文");
  });

  test("同じ提供先へ2度書いても、前のものを潰さない", async () => {
    await writeAudienceExport(DIRECTORY, "illustration", 12, "1回目", AT);
    await writeAudienceExport(DIRECTORY, "illustration", 12, "2回目", AT);

    expect(names()).toEqual([
      "設定資料（イラスト発注用・第12話まで） 2026-09-05 1430.md",
      "設定資料（イラスト発注用・第12話まで）.md",
    ]);
    // 1回目の中身がそのまま残っている＝上書きされていない
    expect(
      new TextDecoder().decode(
        files.get(key(`${DIRECTORY}${SEP}設定資料（イラスト発注用・第12話まで）.md`))
      )
    ).toBe("1回目");
  });

  test("HTML・Word は拡張子だけ変えて、同じ名前の決まりで置く", async () => {
    const html = await writeAudienceExport(DIRECTORY, "illustration", 12, "<p>", AT, {
      extension: ".html",
    });
    const word = await writeAudienceExport(
      DIRECTORY,
      "illustration",
      12,
      new Uint8Array([0x50, 0x4b]),
      AT,
      { extension: ".docx" }
    );
    expect(html.endsWith("設定資料（イラスト発注用・第12話まで）.html")).toBe(true);
    expect(word.endsWith("設定資料（イラスト発注用・第12話まで）.docx")).toBe(true);
    // バイト列はそのまま書く（文字列に直さない）
    expect([...files.get(key(word))!]).toEqual([0x50, 0x4b]);
  });

  test("差分は添え書きの付いた名前で、資料本体の名前とぶつからない", async () => {
    await writeAudienceExport(DIRECTORY, "editorial", null, "本体", AT);
    await writeAudienceExport(DIRECTORY, "editorial", null, "差分", AT, {
      suffix: "・前回との差分",
    });
    expect(names()).toEqual([
      "設定資料（編集部用・全話）.md",
      "設定資料（編集部用・全話）・前回との差分.md",
    ]);
  });

  test("CSV は新しいフォルダーに、種別ごとのファイルと頭書きを置く", async () => {
    const folder = await writeAudienceCsvExport(
      DIRECTORY,
      "editorial",
      null,
      [
        { kind: "characters", label: "登場人物", content: "名前\r\n" },
        { kind: "locations", label: "場所", content: "名前\r\n" },
      ],
      "# 頭書き",
      AT
    );
    expect(folder.endsWith("設定資料（編集部用・全話）（CSV）")).toBe(true);
    expect(names()).toEqual(["この資料について.md", "場所.csv", "登場人物.csv"]);
  });

  test("CSV のフォルダーが既にあれば、別名のフォルダーにする（中へ書き足さない）", async () => {
    // 前回の書き出しで作ったフォルダーが残っている
    files.set(
      key(`${DIRECTORY}${SEP}設定資料（編集部用・全話）（CSV）`),
      new Uint8Array()
    );
    const folder = await writeAudienceCsvExport(
      DIRECTORY,
      "editorial",
      null,
      [{ kind: "characters", label: "登場人物", content: "名前\r\n" }],
      "# 頭書き",
      AT
    );
    expect(folder.endsWith("設定資料（編集部用・全話）（CSV） 2026-09-05 1430")).toBe(true);
  });

  test("差分の控えは、2回目以降も同じ名前へ置き直せる（上書きの経路）", async () => {
    /*
      **2回目で失敗すると、差分を選ぶたびに「控えが無い」になる。**
      既存ファイルへの書き込みが必ず失敗する経路（`replaceGuarded`）を
      取り違えていないことを、実際に2度書いて読み戻して確かめる。
    */
    const file = snapshotPath(`${DIRECTORY}${SEP}..${SEP}.aiwriter`, "editorial");
    expect(await readSnapshot(file)).toEqual({ snapshot: null, reason: "none" });

    const first = snapshotOf(
      buildExportDocument("editorial", fixtureData(), {
        ...FIXTURE_OPTIONS,
        chapter: 3,
      }),
      AT
    );
    await writeSnapshotFile(file, first);
    expect((await readSnapshot(file)).snapshot).toEqual(first);

    const second = snapshotOf(
      buildExportDocument("editorial", fixtureData(), {
        ...FIXTURE_OPTIONS,
        chapter: null,
      }),
      AT
    );
    await writeSnapshotFile(file, second);
    expect((await readSnapshot(file)).snapshot).toEqual(second);
  });

  test("壊れた控えは直さずに「読めない」と返す", async () => {
    const file = snapshotPath(`${DIRECTORY}${SEP}..${SEP}.aiwriter`, "editorial");
    files.set(key(file), new TextEncoder().encode("{ 壊れている"));
    expect(await readSnapshot(file)).toEqual({ snapshot: null, reason: "broken" });
    // 読んだだけで、中身は変えていない
    expect(new TextDecoder().decode(files.get(key(file)))).toBe("{ 壊れている");
  });

  test("作者が置いた同名のファイルも潰さない", async () => {
    // 「設定資料（紹介用・全話）.md」を作者が手で作っていることがある
    const byAuthor = `${DIRECTORY}${SEP}設定資料（紹介用・全話）.md`;
    files.set(key(byAuthor), new TextEncoder().encode("作者が書いたもの"));

    const target = await writeAudienceExport(
      DIRECTORY,
      "introduction",
      null,
      "書き出し",
      AT
    );

    expect(target).not.toBe(byAuthor);
    expect(new TextDecoder().decode(files.get(key(byAuthor)))).toBe(
      "作者が書いたもの"
    );
  });
});

describe("置き場と控えの更新（2026-10-09 の裁定）", () => {
  const SETTINGS = absPath("works", "灯の塔", "設定");
  const AIWRITER = absPath("works", "灯の塔", ".aiwriter");

  test("Markdown と差分は設定フォルダー、HTML・Word・CSV は git の外", () => {
    const dir = (format: Parameters<typeof exportDirectoryFor>[0]) =>
      exportDirectoryFor(format, SETTINGS, AIWRITER);
    expect(dir("markdown")).toBe(SETTINGS);
    expect(dir("diff")).toBe(SETTINGS);
    for (const format of ["html", "docx", "csv"] as const) {
      expect(dir(format)).toMatch(/\.aiwriter[\\/]exports[\\/]settings$/);
    }
    expect(dir("pdf")).toMatch(/\.aiwriter[\\/]exports$/);
  });

  test("控えを更新するのは資料そのものを書き出したときだけ（差分は更新しない）", () => {
    expect(updatesSnapshot("diff")).toBe(false);
    for (const format of ["markdown", "html", "csv", "pdf", "docx"] as const) {
      expect(updatesSnapshot(format)).toBe(true);
    }
  });
});
