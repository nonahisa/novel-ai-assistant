import { readFileSync } from "node:fs";
import path from "node:path";
import { zipSync, type Zippable } from "fflate";
import iconv from "iconv-lite";
import { describe, expect, it } from "vitest";
import { readWorkFolderZip, workFolderRootOf } from "../../../src/core/workFolderZip";
import { inspectWorkBackup, WorkZipError } from "../../../src/core/workZip";

/** モバイル版の本物の `zipWork` で作った、作り物の作品（2026-12-30 の書き出し） */
const MOBILE = new Uint8Array(readFileSync(path.join(__dirname, "../../fixtures/mobile-work.zip")));
const IGNORED = [".aiwriter/cache/", ".aiwriter/external-access.json", ".novelai-recovery/"];
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const CONFIG = utf8('{"schemaVersion":"0.1","workTitle":"港の灯"}');
const read = (files: Zippable) => readWorkFolderZip(zipSync(files), IGNORED);
const paths = (files: Zippable) => read(files)?.files.map((file) => file.path);

describe("作品をまるごと固めた ZIP（T0137）", () => {
  it("モバイル版の書き出しを、置いてあった場所のまま、1バイトも変えずに読む", () => {
    const zip = readWorkFolderZip(MOBILE, IGNORED);
    expect(zip?.files.map((file) => file.path).sort()).toEqual(
      [
        ".aiwriter/chapters.json",
        ".aiwriter/config.json",
        ".gitignore",
        "本文/001.txt",
        "本文/002_がけの道.txt",
        "設定/characters/char_001_ソラ.json",
        "設定/icons/char_001.png",
        "設定/synopsis.md",
      ].sort()
    );
    const of = (name: string) => zip?.files.find((file) => file.path === name)?.bytes;
    expect(new TextDecoder().decode(of("本文/001.txt"))).toBe("　灯台の明かりがともった。\r\n");
    expect([...(of("設定/icons/char_001.png") ?? [])]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 255, 13, 10]);
    expect(zip?.configText).toContain("港の灯：第一部");
    expect(zip?.skipped).toEqual([]);
  });

  it("投稿サイトのバックアップとして読む入口では、設定や絵を黙って落とさずに止める", () => {
    expect(() => inspectWorkBackup(MOBILE, "港の灯_20261230-142005.zip")).toThrow(WorkZipError);
    expect(() => inspectWorkBackup(MOBILE, "港の灯_20261230-142005.zip")).toThrow(/まるごと/);
  });

  it("投稿サイトのバックアップは、作品をまるごと固めた物とみなさない", () => {
    expect(read({ "about.txt": utf8("【タイトル】\n港の灯\n"), "episode_0001.txt": utf8("本文") })).toBeNull();
    expect(read({ "港の灯/episode_0001.txt": utf8("本文") })).toBeNull();
    expect(readWorkFolderZip(utf8("ZIP ではない"), IGNORED)).toBeNull();
  });

  it("見分け：外のフォルダーが1つで、直下の .aiwriter の中にファイルがある", () => {
    expect(workFolderRootOf(["灯/.aiwriter/config.json", "灯/本文/1.txt"])).toBe("灯/");
    // 中身だけを固めた物、Mac が足す物が混ざった物も読む
    expect(workFolderRootOf([".aiwriter/config.json", "本文/1.txt"])).toBe("");
    expect(workFolderRootOf(["灯/.aiwriter/config.json", "__MACOSX/灯/._本文", ".DS_Store"])).toBe("灯/");
    // 空のフォルダーだけ・外が2つ・もっと深い所は違う
    expect(workFolderRootOf(["灯/.aiwriter/", "灯/本文/1.txt"])).toBeNull();
    expect(workFolderRootOf(["灯/.aiwriter/config.json", "波/本文/1.txt"])).toBeNull();
    expect(workFolderRootOf(["書庫/灯/.aiwriter/config.json"])).toBeNull();
  });

  it("この機械の許可・履歴・一時ファイル・動く形式は入れず、名前を返す", () => {
    const zip = read({
      "灯/.aiwriter/config.json": CONFIG,
      "灯/.aiwriter/external-access.json": utf8("{}"),
      "灯/.aiwriter/cache/a.json": utf8("{}"),
      "灯/.git/config": utf8("x"),
      "灯/.vscode/settings.json": utf8("{}"),
      "灯/.vscode/tasks.json": utf8("{}"),
      "灯/本文/.tmp-1": utf8("x"),
      "灯/本文/1.txt": utf8("本文"),
      "灯/start.bat": utf8("x"),
    });
    expect(zip?.files.map((file) => file.path).sort()).toEqual(
      [".aiwriter/config.json", ".vscode/settings.json", "本文/1.txt"].sort()
    );
    expect([...(zip?.skipped ?? [])].sort()).toEqual(
      [
        ".aiwriter/cache/a.json",
        ".aiwriter/external-access.json",
        ".git/config",
        ".vscode/tasks.json",
        "start.bat",
        "本文/.tmp-1",
      ].sort()
    );
  });

  it.each([["shift_jis"], ["utf-8"]])("固め直して名前が化けた ZIP（%s）も、元の名前で読む", (encoding) => {
    const byteName = (name: string): string => iconv.decode(iconv.encode(name, encoding), "latin1");
    expect(
      paths({
        [byteName("灯/.aiwriter/config.json")]: CONFIG,
        // 「表」は Shift_JIS の2バイト目が「\」
        [byteName("灯/本文/表.txt")]: utf8("本文"),
      })
    ).toEqual([".aiwriter/config.json", "本文/表.txt"]);
  });

  it.each([
    ["外を指す名前", "灯/../外.txt", /外を指す/],
    ["大文字と小文字だけが違う名前", "灯/本文/A.txt", /同じ名前/],
    ["濁点の書き方だけが違う名前", "灯/本文/か\u3099.txt", /同じ名前/],
    ["使えない字", "灯/本文/なぜ?.txt", /使えないファイル名/],
    ["装置の名前", "灯/本文/CON.txt", /使えないファイル名/],
  ])("%s が1つでもあれば、1件も渡さない", (_label, name, message) => {
    expect(() =>
      read({
        "灯/.aiwriter/config.json": CONFIG,
        "灯/本文/a.txt": utf8("1"),
        "灯/本文/が.txt": utf8("2"),
        [name]: utf8("3"),
      })
    ).toThrow(message);
  });

  it("大きすぎる物があれば、1件も渡さない", () => {
    const bytes = zipSync({ "灯/.aiwriter/config.json": CONFIG, "灯/本文/a.txt": new Uint8Array(500) });
    expect(() => readWorkFolderZip(bytes, IGNORED, { perEntry: 100, total: 1000 })).toThrow(/大きすぎる/);
    expect(() => readWorkFolderZip(bytes, IGNORED, { perEntry: 1000, total: 300 })).toThrow(/大きすぎる/);
  });
});
