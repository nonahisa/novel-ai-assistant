import * as path from "path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { convertOne, convertOneFromMenu } from "../../../src/features/markdownConvert";
import { absPath } from "../support/osPath";

/**
 * 「読み仮名が入っています」の知らせは、押すまで右下に残る。知らせを出したままほかの操作
 * （「note の画面で書く」・右クリックの .md 化）で .md に替えたあと［.mdにする］を押すと、
 * 「同じ名前の .md が既にあります。上書きすると、そちらの本文が消えます」と、起きないことで
 * 驚かせていた（2026-12-27、Mac の画面の試験の写真で見つけた）
 */
const folder = absPath("novels", "already");
const at = (name: string): string => Uri.file(path.join(folder, name)).fsPath;

const originalFs = workspace.fs;
const originalError = window.showErrorMessage;
let errors: string[] = [];

beforeEach(() => {
  errors = [];
  window.showErrorMessage = (async (text: string) => {
    errors.push(text);
    return undefined;
  }) as never;
});
afterEach(() => {
  workspace.fs = originalFs;
  window.showErrorMessage = originalError;
});

function disk(files: Record<string, string>): Map<string, Uint8Array> {
  const map = new Map(Object.entries(files).map(([name, text]) => [at(name), new TextEncoder().encode(text)]));
  workspace.fs = memoryFs(map, {
    methods: ["createDirectory", "readFile", "writeFile", "rename", "delete", "stat", "readDirectory"],
    readDirectory: "filesOnly",
  }) as never;
  return map;
}

describe("もう .md に替わっている話の .md 化", () => {
  test(".txt が無く .md だけなら、断らずにその .md を返す（中身も触らない）", async () => {
    const files = disk({ "001.md": "｜珈琲《コーヒー》" });
    expect(await convertOne(at("001.txt"))).toBe(at("001.md"));
    expect(errors).toEqual([]);
    expect(new TextDecoder().decode(files.get(at("001.md")))).toBe("｜珈琲《コーヒー》");
  });

  test("一覧やメニューから押したときは、もう替わっていることを言う", async () => {
    disk({ "001.md": "本文" });
    const said: string[] = [];
    const original = window.showInformationMessage;
    window.showInformationMessage = (async (text: string) => void said.push(text)) as never;
    try {
      expect(await convertOneFromMenu(at("001.txt"))).toBe(at("001.md"));
    } finally {
      window.showInformationMessage = original;
    }
    expect(said).toEqual(["001.txt は、もう 001.md に替わっています。"]);
  });

  test("両方在るなら、今までどおり断る（.md の本文を上書きしない）", async () => {
    const files = disk({ "001.txt": "古い", "001.md": "新しい" });
    expect(await convertOne(at("001.txt"))).toBeUndefined();
    expect(errors.join()).toContain("同じ名前の .md が既にあります");
    expect(new TextDecoder().decode(files.get(at("001.md")))).toBe("新しい");
  });
});
