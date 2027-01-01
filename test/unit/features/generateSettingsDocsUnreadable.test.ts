import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { window, workspace } from "../support/vscodeStub";
import { heldByOtherApp, realDiskFs, type RealDiskHooks } from "../support/realDiskFs";
import { emptyCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";
import { generateSettingsDocs, GENERATED_MARKER } from "../../../src/features/generateSettingsDocs";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * 設定資料集の作り直しが、**作者の書いた文書を、読めなかっただけで上書きしない**こと
 * （本物のディスク。設計書5.4、共通設計書2.8）。
 *
 * 生成物の印が無いファイルは作者のものとして残す決まりだったが、その確かめの読みが失敗すると
 * 「まだ無い」と同じに扱い、抽出のあとの自動の作り直しが、控えも残さずに書いていた。
 */

const AUTHOR_TEXT = "# 登場人物\n\n灯は、作者が自分の言葉で書いた人物。\n";

let folder = "";
let docFile = "";
let work: WorkEntry;
let hooks: RealDiskHooks;
let warnings: string[];
const original = { fs: workspace.fs, showWarningMessage: window.showWarningMessage };

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "settingsDocs_"));
  docFile = join(folder, "設定", "characters.md");
  await mkdir(join(folder, "設定", "characters"), { recursive: true });
  await writeFile(
    join(folder, "設定", "characters", "char_001_灯.json"),
    JSON.stringify(emptyCharacter("char_001", "灯"))
  );
  work = { id: `w-${basename(folder)}`, title: "鉛の海", folderPath: folder, registeredAt: "2026-12-24T00:00:00.000Z" };
  hooks = {};
  workspace.fs = realDiskFs(hooks);
  warnings = [];
  window.showWarningMessage = (async (message: string) => {
    warnings.push(message);
    return undefined;
  }) as unknown as typeof window.showWarningMessage;
});

afterEach(async () => {
  workspace.fs = original.fs;
  window.showWarningMessage = original.showWarningMessage;
  await removeTempFolderAsync(folder);
});

/** `characters.md` の読みだけを、指定の回数だけ断らせる */
function holdDoc(times: number): void {
  let left = times;
  hooks.readFile = (file) => {
    if (basename(file) === "characters.md" && left-- > 0) throw heldByOtherApp(file);
  };
}

describe("設定資料集の作り直しと、作者の書いた文書", () => {
  test("一瞬だけ読めなくても、読み直して作者のものと分かり、上書きしない", async () => {
    await writeFile(docFile, AUTHOR_TEXT);
    holdDoc(1);

    await generateSettingsDocs(work, { silent: true });

    expect(await readFile(docFile, "utf8")).toBe(AUTHOR_TEXT);
    expect(warnings.join("\n")).toContain("作者が書いたファイルの可能性があるため");
  });

  test("読めないままなら、上書きせずに、書いていないことを知らせる", async () => {
    await writeFile(docFile, AUTHOR_TEXT);
    holdDoc(Infinity);

    await generateSettingsDocs(work, { silent: true });

    expect(await readFile(docFile, "utf8")).toBe(AUTHOR_TEXT);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("設定/characters.md を読み込めない");
    expect(warnings[0]).toContain("元のまま");
  });

  test("自動の作り直しが続けて走っても、同じ知らせを繰り返さない。押したときは毎回知らせる", async () => {
    await writeFile(docFile, AUTHOR_TEXT);
    holdDoc(Infinity);

    await generateSettingsDocs(work, { silent: true });
    await generateSettingsDocs(work, { silent: true });
    expect(warnings).toHaveLength(1);
    await generateSettingsDocs(work);
    expect(warnings).toHaveLength(2);

    // 一度読めたら、次に読めなくなったときはまた知らせる
    holdDoc(0);
    await generateSettingsDocs(work, { silent: true });
    warnings.length = 0;
    holdDoc(Infinity);
    await generateSettingsDocs(work, { silent: true });
    expect(warnings).toHaveLength(1);
    expect(await readFile(docFile, "utf8")).toBe(AUTHOR_TEXT);
  });

  test("各話あらすじの書き出し先（synopsis.md）を読めないときも、書かずに、同じ知らせを繰り返さない", async () => {
    const synopsis = join(folder, "設定", "synopsis.md");
    const mine = "# 鉛の海\n\n## 作品紹介文\n\n作者が書いた紹介文。\n";
    await writeFile(synopsis, mine);
    await writeFile(
      join(folder, "設定", "chapter_synopses.json"),
      JSON.stringify({ schemaVersion: "0.1", episodes: [{ chapter: 1, fileName: "001.txt", synopsis: "灯が来る" }] })
    );
    hooks.readFile = (file) => {
      if (basename(file) === "synopsis.md") throw heldByOtherApp(file);
    };
    await generateSettingsDocs(work, { silent: true });
    await generateSettingsDocs(work, { silent: true });
    expect(await readFile(synopsis, "utf8")).toBe(mine);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("synopsis.md");
    // 押して作ったときは、毎回知らせる
    await generateSettingsDocs(work, { kinds: ["synopses"] });
    expect(warnings).toHaveLength(2);
  });

  test("まだ無ければ、今までどおり作る。生成したものは作り直す", async () => {
    await generateSettingsDocs(work, { silent: true });
    expect(await readFile(docFile, "utf8")).toContain(GENERATED_MARKER);

    await writeFile(docFile, `<!-- ${GENERATED_MARKER} -->\n古い中身\n`);
    await generateSettingsDocs(work, { silent: true });
    expect(await readFile(docFile, "utf8")).toContain("灯");
    expect(await readFile(docFile, "utf8")).not.toContain("古い中身");
    expect(warnings).toEqual([]);
  });
});
