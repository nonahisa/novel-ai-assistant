import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import type { WorkEntry } from "../../../src/models/types";
import { Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";

/**
 * ［ネオページ一括インポート用出力］（設計書6.68.9）を、作り物のファイルシステムで
 * そのまま動かす。見るのは、書き出したファイルの形と、**原稿が1バイトも変わらないこと**。
 */

const { exportNeopageImport, refusingFolder } = await import(
  "../../../src/features/exportNeopageImport"
);

const work: WorkEntry = {
  id: "work_neopage",
  title: "王女の話",
  folderPath: absPath("novels", "work"),
  registeredAt: "2026-12-06T00:00:00.000Z",
};
const outside = absPath("novels", "outbox", "ネオページ.txt");

const disk = new Map<string, Uint8Array>();
const shown: string[] = [];
let saveTo: string | undefined;

function diskPath(filePath: string): string {
  return Uri.file(filePath).fsPath;
}

function put(relativePath: string, text: string): void {
  disk.set(diskPath(path.join(work.folderPath, relativePath)), new TextEncoder().encode(text));
}

function exported(): string {
  const bytes = disk.get(diskPath(saveTo ?? ""));
  if (!bytes) throw new Error("書き出されていません");
  return new TextDecoder().decode(bytes);
}

/** 原稿（作品フォルダーの中の .md/.txt）の写し。前後で比べる */
function manuscriptSnapshot(): Map<string, string> {
  const root = diskPath(work.folderPath);
  return new Map(
    [...disk.entries()]
      .filter(([name]) => name.startsWith(root) && /\.(md|txt)$/.test(name))
      .map(([name, bytes]) => [name, Buffer.from(bytes).toString("hex")])
  );
}

beforeEach(() => {
  disk.clear();
  shown.length = 0;
  saveTo = outside;
  workspace.fs = memoryFs(disk, {
    fileStat: { mtime: Date.UTC(2026, 11, 6), size: 1 },
    folderStat: { mtime: 0, size: 0 },
    readDirectory: "nested",
  });
  const record = async (message: string) => {
    shown.push(message);
    return undefined;
  };
  window.showInformationMessage = record;
  window.showWarningMessage = record;
  window.showErrorMessage = record;
  (window as unknown as Record<string, unknown>).showSaveDialog = async () =>
    saveTo === undefined ? undefined : Uri.file(saveTo);

  put("本文/第1話_出会い.md", "【タイトル】\n出会い\n\n【本文】\n{王女|おうじょ}は花子（ヒロイン）。\n// メモ　あとで\n《《本当に》》ツンデレだ。\n");
  put("本文/第2話_再会.txt", "\r\n　｜王女《おうじょ》が笑った（20）。\r\n\r\n　二段落。\r\n");
});

describe("書き出し", () => {
  test("全話を1つのファイルへ。印・題・本文、CRLF、BOM なし", async () => {
    const before = manuscriptSnapshot();
    await exportNeopageImport(work, [work.folderPath]);

    const text = exported();
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
    expect(text).not.toMatch(/(?<!\r)\n/);
    const lines = text.split("\r\n");
    expect(lines[0]).toBe("【エピソードタイトル】");
    // 題はファイル名・【タイトル】から読む（話数の「第1話」は重ねない）。題の次の行から本文
    expect(lines[1]).toBe("出会い");
    expect(lines[2]).toBe("｜王女《おうじょ》は花子|（ヒロイン）。");
    expect(lines).toContain("再会");
    expect(text.match(/【エピソードタイトル】/g)?.length).toBe(2);
    expect(text).toContain("｜王女《おうじょ》は花子|（ヒロイン）。");
    expect(text).toContain("《《本当に》》ツンデレだ。");
    expect(text).not.toContain("メモ　あとで");
    expect(text).toContain("笑った（20）");
    expect(text).toContain("　二段落。");
    // 原稿は1バイトも変わらない
    expect(manuscriptSnapshot()).toEqual(before);
  });

  test("同じ場所へ2回目も書ける（上書きの経路）", async () => {
    await exportNeopageImport(work, [work.folderPath]);
    put("本文/第3話_別れ.md", "三話目。\n");
    await exportNeopageImport(work, [work.folderPath]);
    expect(exported().match(/【エピソードタイトル】/g)?.length).toBe(3);
  });

  test("作品フォルダーの .aiwriter の下へは書ける", async () => {
    saveTo = path.join(work.folderPath, ".aiwriter", "exports", "王女の話_ネオページ取込用.txt");
    await exportNeopageImport(work, [work.folderPath]);
    expect(exported()).toContain("【エピソードタイトル】");
  });
});

describe("題と話の数", () => {
  test("単話は【タイトル】をそのまま（投稿キットと同じ。話数ごと）", async () => {
    disk.clear();
    put("本文/第1話.txt", "【タイトル】\n第1話　転生\n\n【本文】\n朝が来た。\n");
    await exportNeopageImport(work, [work.folderPath]);
    expect(exported().split("\r\n").slice(0, 3)).toEqual(["【エピソードタイトル】", "第1話　転生", "朝が来た。"]);
  });

  test("合本は話ごとに割り、頭書き・後書きは入れない", async () => {
    disk.clear();
    put(
      "本文/全話.txt",
      [
        "------- エピソード1開始 -------",
        "【エピソードタイトル】",
        "１話　転生",
        "",
        "【本文】",
        "　朝が来た。",
        "",
        "【後書き】",
        "　お読みいただきありがとうございます。",
        "",
        "------- エピソード2開始 -------",
        "【エピソードタイトル】",
        "２話　再会",
        "",
        "【本文】",
        "　昼が来た。",
      ].join("\n")
    );
    await exportNeopageImport(work, [work.folderPath]);
    const text = exported();
    expect(text).toBe(
      ["【エピソードタイトル】", "転生", "　朝が来た。", "", "【エピソードタイトル】", "再会", "　昼が来た。", ""].join(
        "\r\n"
      )
    );
  });

  test("本文の無い話は入れず、知らせの頭で名指しする", async () => {
    put("本文/第3話_メモだけ.md", "// メモ　まだ書いていない\n");
    await exportNeopageImport(work, [work.folderPath]);
    expect(exported().match(/【エピソードタイトル】/g)?.length).toBe(2);
    const done = shown.find((message) => message.includes("1つのファイルにしました")) ?? "";
    expect(done.startsWith("本文が無いため入れなかった話が1件あります（第3話_メモだけ.md）")).toBe(true);
  });
});

describe("止める", () => {
  test("原稿と同じ場所を選んだら、書かずに断る", async () => {
    const before = manuscriptSnapshot();
    saveTo = path.join(work.folderPath, "本文", "第1話_出会い.md");
    await exportNeopageImport(work, [work.folderPath]);
    expect(manuscriptSnapshot()).toEqual(before);
    expect(shown.join("\n")).toContain("作品フォルダーの中には保存しません");
  });

  test("10万字を超える話があれば、話と字数を出して止める", async () => {
    put("本文/第3話_長い.md", "あ".repeat(100_001));
    await exportNeopageImport(work, [work.folderPath]);
    expect(disk.has(diskPath(outside))).toBe(false);
    expect(shown.join("\n")).toContain("第3話_長い.md");
    expect(shown.join("\n")).toContain("100,001字");
  });

  test("競合の印がある話があれば、書かずに名指しする", async () => {
    put("本文/第3話_競合.md", "<<<<<<< HEAD\nあ\n=======\nい\n>>>>>>> other\n");
    await exportNeopageImport(work, [work.folderPath]);
    expect(disk.has(diskPath(outside))).toBe(false);
    expect(shown.join("\n")).toContain("第3話_競合.md");
  });
});

describe("refusingFolder", () => {
  const folder = work.folderPath;
  test.each([
    [path.join(folder, "本文", "a.txt"), true],
    [path.join(folder, "a.txt"), true],
    [path.join(folder, ".aiwriter", "exports", "a.txt"), false],
    [outside, false],
  ])("%s → 断る=%s", (target, refused) => {
    expect(refusingFolder(target, [folder]) !== undefined).toBe(refused);
  });
});
