/**
 * 台本の書式への変換（設計書6.70.4）の、原稿を読む所と書き換える所。
 *
 * 見張るのは「原稿を壊さない」こと：見せた原稿と違っていたら書かない・写しが書けなければ原稿も
 * 書かない・写しは決して上書きしない・変わった行だけを1回の編集で当てる・文字コードと改行を保つ。
 */
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { join } from "../../../src/core/paths";
import { PREVIOUS_VERSIONS_DIR } from "../../../src/core/previousVersions";
import { convertScriptText } from "../../../src/core/scriptConvert";
import { setBodyWriteGuard } from "../../../src/core/textFile";
import {
  readScriptManuscript,
  writeScriptConversion,
  type ScriptConvertWriteResult,
  type ScriptManuscript,
} from "../../../src/features/scriptConvertWrite";
import type { WorkEntry } from "../../../src/models/types";
import { installFakeDisk, openFakeDocument, type FakeDisk } from "../support/openDocumentFake";
import { absPath } from "../support/osPath";
import { Uri, workspace } from "../support/vscodeStub";

const ZS = "　";
// 目に見えない字・読めなかった字の印は、生で置かずに番号から作る（スキル shell-safety）
const BOM = String.fromCharCode(0xfeff);
const BROKEN = String.fromCharCode(0xfffd).repeat(2);
const work: WorkEntry = {
  id: "w",
  title: "台本",
  folderPath: absPath("novels", "台本"),
  registeredAt: "2026-12-10T00:00:00.000Z",
};
const FILE = join(work.folderPath, "本文", "第1話.txt");
const AT = new Date(2026, 11, 10, 8, 12);
const copyPath = (name: string): string => join(work.folderPath, PREVIOUS_VERSIONS_DIR, name);
const COPY = copyPath("第1話（変換前 2026-12-10 0812）.txt");

const BEFORE = "◯駅前\r\n太郎「やあ」\r\n二人、歩く。\r\n「だれ」\r\n";
const AFTER = `○駅前\r\n太郎「やあ」\r\n${ZS}二人、歩く。\r\n「だれ」\r\n`;

let disk: FakeDisk;

beforeEach(() => {
  workspace.textDocuments.length = 0;
  disk = installFakeDisk();
  setBodyWriteGuard(undefined);
});
afterEach(() => {
  workspace.textDocuments.length = 0;
  setBodyWriteGuard(undefined);
});

const rawOf = (filePath: string): Uint8Array | undefined => disk.files.get(Uri.file(filePath).fsPath);
const filesNow = (): string[] => [...disk.files.keys()].filter((key) => !key.endsWith(".bak")).sort();

async function shownNow(): Promise<ScriptManuscript> {
  const read = await readScriptManuscript(FILE);
  if (!read.ok) throw new Error(read.message);
  return read.manuscript;
}

async function convert(
  shown: ScriptManuscript,
  keep: boolean
): Promise<ScriptConvertWriteResult> {
  return writeScriptConversion({
    work,
    shown,
    conversion: convertScriptText(shown.text),
    keep,
    at: AT,
  });
}

describe("閉じている原稿", () => {
  test("改行を保って書き換え、写しは元のバイトのまま残る", async () => {
    disk.write(FILE, BEFORE);
    const original = rawOf(FILE)!.slice();
    const result = await convert(await shownNow(), true);
    expect(result).toEqual({ ok: true, saved: true, via: "disk", keptPath: COPY });
    expect(disk.read(FILE)).toBe(AFTER);
    expect(rawOf(COPY)).toEqual(original);
  });

  test("改行が混ざっていても、行ごとの改行が変わらない（写しも元のまま）", async () => {
    const mixed = "◯駅前\r\n二人、歩く。\n太郎「やあ」\r\n◎公園\n\r\n";
    disk.write(FILE, mixed);
    await convert(await shownNow(), true);
    expect(disk.read(FILE)).toBe(`○駅前\r\n${ZS}二人、歩く。\n太郎「やあ」\r\n○公園\n\r\n`);
    expect(disk.read(COPY)).toBe(mixed);
  });

  test("Shift_JIS・BOM つき・末尾の改行なしの形を保つ", async () => {
    disk.files.set(Uri.file(FILE).fsPath, new Uint8Array(iconv.encode("◯駅前\n二人、歩く。", "shift_jis")));
    await convert(await shownNow(), true);
    expect(iconv.decode(Buffer.from(rawOf(FILE)!), "shift_jis")).toBe(`○駅前\n${ZS}二人、歩く。`);
    expect(iconv.decode(Buffer.from(rawOf(COPY)!), "shift_jis")).toBe("◯駅前\n二人、歩く。");

    disk.write(FILE, `${BOM}◯駅前\n`);
    await convert(await shownNow(), false);
    expect(disk.read(FILE)).toBe("○駅前\n"); // TextDecoder は BOM を外して読む
    expect([...rawOf(FILE)!.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  test("「そのまま上書き」では写しを作らない", async () => {
    disk.write(FILE, BEFORE);
    const result = await convert(await shownNow(), false);
    expect(result).toEqual({ ok: true, saved: true, via: "disk" });
    expect(filesNow()).toEqual([Uri.file(FILE).fsPath]);
  });

  test("見せたあとに外で変わっていたら、原稿も写しも書かない", async () => {
    disk.write(FILE, BEFORE);
    const shown = await shownNow();
    disk.write(FILE, `${BEFORE}外で足した行。\r\n`);
    const result = await convert(shown, true);
    expect(result.ok).toBe(false);
    expect(disk.read(FILE)).toBe(`${BEFORE}外で足した行。\r\n`);
    expect(rawOf(COPY)).toBeUndefined();
  });
});

describe("以前のバージョンの写し", () => {
  test("同じ名前があれば番号を足し、前の写しには触らない", async () => {
    disk.write(COPY, "前の写し");
    disk.write(FILE, BEFORE);
    const result = await convert(await shownNow(), true);
    const second = copyPath("第1話（変換前 2026-12-10 0812 2）.txt");
    expect(result).toMatchObject({ ok: true, keptPath: second });
    expect(disk.read(COPY)).toBe("前の写し");
    expect(disk.read(second)).toBe(BEFORE);
  });

  test("写しが書けなければ、原稿を書き換えずに理由を返す", async () => {
    disk.write(FILE, BEFORE);
    const shown = await shownNow();
    const writeFile = workspace.fs.writeFile;
    workspace.fs = {
      ...workspace.fs,
      writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
        if (uri.fsPath.includes(PREVIOUS_VERSIONS_DIR)) throw new Error("空きがありません");
        return (writeFile as (u: unknown, b: Uint8Array) => Promise<void>)(uri, bytes);
      },
    } as unknown as typeof workspace.fs;
    const result = await convert(shown, true);
    expect(result).toMatchObject({ ok: false });
    expect((result as { message: string }).message).toContain("空きがありません");
    expect(disk.read(FILE)).toBe(BEFORE);
  });

  test("書いた写しが元と違っていたら、原稿を書き換えない", async () => {
    disk.write(FILE, BEFORE);
    const shown = await shownNow();
    const rename = workspace.fs.rename;
    workspace.fs = {
      ...workspace.fs,
      // 置いた瞬間に中身が欠ける（容量不足・同期ソフトの割り込みの代わり）
      rename: async (from: { fsPath: string }, to: { fsPath: string }) => {
        await (rename as (a: unknown, b: unknown) => Promise<void>)(from, to);
        if (to.fsPath.includes(PREVIOUS_VERSIONS_DIR)) disk.files.set(to.fsPath, new Uint8Array([0x31]));
      },
    } as unknown as typeof workspace.fs;
    const result = await convert(shown, true);
    expect(result.ok).toBe(false);
    expect(disk.read(FILE)).toBe(BEFORE);
    // 番号を進めて書き直さない（進めると、壊れた写しを番号の数だけ作り続ける）
    expect(filesNow().filter((key) => key.includes(PREVIOUS_VERSIONS_DIR))).toHaveLength(1);
  });
});

describe("開いている原稿", () => {
  test("変わった行だけを文書へ当てて保存する（ディスクを消して作り直さない）", async () => {
    disk.write(FILE, BEFORE);
    const open = openFakeDocument(disk, FILE, BEFORE);
    const result = await convert(await shownNow(), true);
    expect(result).toEqual({ ok: true, saved: true, via: "document", keptPath: COPY });
    expect(open.applied).toEqual(["○駅前", `${ZS}二人、歩く。`]);
    expect(open.save).toHaveBeenCalledTimes(1);
    expect(disk.read(FILE)).toBe(AFTER);
    expect(disk.read(COPY)).toBe(BEFORE);
    expect(disk.deleted).not.toContain(Uri.file(FILE).fsPath);
  });

  test("1回の編集で当てる（Ctrl+Z 1回で戻る）", async () => {
    disk.write(FILE, BEFORE);
    openFakeDocument(disk, FILE, BEFORE);
    const apply = workspace.applyEdit;
    let calls = 0;
    workspace.applyEdit = async (edit: unknown) => {
      calls++;
      return (apply as (e: unknown) => Promise<boolean>)(edit);
    };
    await convert(await shownNow(), false);
    expect(calls).toBe(1);
  });

  test("未保存の字も含めて変換し、写しには見せた中身（未保存の字も）が残る", async () => {
    disk.write(FILE, BEFORE);
    const typed = `${BEFORE}打ちかけ。\r\n`;
    openFakeDocument(disk, FILE, typed, { dirty: true });
    const result = await convert(await shownNow(), true);
    expect(result).toMatchObject({ ok: true, saved: true });
    expect(disk.read(COPY)).toBe(typed);
    expect(disk.read(FILE)).toBe(`${AFTER}${ZS}打ちかけ。\r\n`);
  });

  test("改行の混ざった原稿に未保存の字があっても、写しの打っていない行の改行は元のまま", async () => {
    disk.write(FILE, "◯駅前\r\n太郎「やあ」\n");
    // VS Code は開くときに改行を1種類へ揃える
    openFakeDocument(disk, FILE, "◯駅前\r\n太郎「やあ」\r\n打ちかけ。", { dirty: true });
    expect(await convert(await shownNow(), true)).toMatchObject({ ok: true, saved: true });
    expect(disk.read(COPY)).toBe("◯駅前\r\n太郎「やあ」\n打ちかけ。");
    expect(disk.read(FILE)).toBe(`○駅前\r\n太郎「やあ」\r\n${ZS}打ちかけ。`);
  });

  test("未保存の字を、元の文字コード（Shift_JIS）の写しに残す", async () => {
    disk.files.set(Uri.file(FILE).fsPath, new Uint8Array(iconv.encode("◯駅前\n", "shift_jis")));
    openFakeDocument(disk, FILE, "◯駅前\n二人、歩く。\n", { dirty: true });
    await convert(await shownNow(), true);
    expect(iconv.decode(Buffer.from(rawOf(COPY)!), "shift_jis")).toBe("◯駅前\n二人、歩く。\n");
  });

  test("Shift_JIS で書けない字が未保存にあれば、写せないので原稿も書き換えない", async () => {
    disk.files.set(Uri.file(FILE).fsPath, new Uint8Array(iconv.encode("◯駅前\n", "shift_jis")));
    const open = openFakeDocument(disk, FILE, "◯駅前\n♡\n", { dirty: true });
    const result = await convert(await shownNow(), true);
    expect(result.ok).toBe(false);
    expect((result as { message: string }).message).toContain("♡");
    expect(open.applied).toEqual([]);
    expect(open.save).not.toHaveBeenCalled();
  });

  test("見せたあとに打っていたら、書かずに作り直しを勧める", async () => {
    disk.write(FILE, BEFORE);
    const open = openFakeDocument(disk, FILE, BEFORE);
    const shown = await shownNow();
    open.text = `${BEFORE}あとから。\r\n`;
    open.dirty = true;
    const result = await convert(shown, true);
    expect(result.ok).toBe(false);
    expect((result as { message: string }).message).toContain("もう一度");
    expect(open.applied).toEqual([]);
    expect(rawOf(COPY)).toBeUndefined();
  });

  test("見せたあとに保存しただけなら、そのまま進む（中身が同じ）", async () => {
    disk.write(FILE, "◯駅前\r\n");
    const open = openFakeDocument(disk, FILE, BEFORE, { dirty: true });
    const shown = await shownNow();
    await open.save();
    expect(await convert(shown, true)).toMatchObject({ ok: true, saved: true });
    expect(disk.read(FILE)).toBe(AFTER);
    expect(disk.read(COPY)).toBe(BEFORE);
  });

  test("未保存の字があるあいだにファイルの側が変わったら、書かずに作り直しを勧める", async () => {
    disk.write(FILE, BEFORE);
    const open = openFakeDocument(disk, FILE, `${BEFORE}打ちかけ。\r\n`, { dirty: true });
    const shown = await shownNow();
    const synced = `${BEFORE}別の機械で足した大事な行。\r\n`;
    disk.write(FILE, synced);
    const result = await convert(shown, true);
    expect(result.ok).toBe(false);
    expect((result as { message: string }).message).toContain("もう一度");
    expect(disk.read(FILE)).toBe(synced);
    expect(open.applied).toEqual([]);
    expect(rawOf(COPY)).toBeUndefined();
  });

  test("自動保存で見せた中身がファイルに入っただけなら止めない（そのあと未保存の印が付いていても）", async () => {
    disk.write(FILE, "◯駅前\r\n");
    const open = openFakeDocument(disk, FILE, BEFORE, { dirty: true });
    const shown = await shownNow();
    await open.save();
    open.dirty = true;
    expect(await convert(shown, true)).toMatchObject({ ok: true, saved: true });
    expect(disk.read(FILE)).toBe(AFTER);
  });

  test("見せたあとに原稿を閉じたら、ディスクへ書いたと返す（Ctrl+Z では戻らない）", async () => {
    disk.write(FILE, BEFORE);
    openFakeDocument(disk, FILE, BEFORE);
    const shown = await shownNow();
    workspace.textDocuments.length = 0;
    expect(await convert(shown, false)).toMatchObject({ ok: true, via: "disk" });
  });

  test("保存できなければ、書けたが保存できていないと返す", async () => {
    disk.write(FILE, BEFORE);
    const open = openFakeDocument(disk, FILE, BEFORE);
    open.save.mockResolvedValue(false);
    expect(await convert(await shownNow(), false)).toEqual({ ok: true, saved: false, via: "document" });
    expect(open.text).toBe(AFTER);
  });

  test("書けていれば、保存の間に打ち足した字があっても、保存できなかったことにしない", async () => {
    disk.write(FILE, BEFORE);
    const open = openFakeDocument(disk, FILE, BEFORE);
    open.save.mockImplementation(async () => {
      disk.write(FILE, open.text);
      open.text += "次の字";
      open.dirty = true;
      return false;
    });
    expect(await convert(await shownNow(), false)).toEqual({ ok: true, saved: true, via: "document" });
    expect(disk.read(FILE)).toBe(AFTER);
  });

  test("改行の混ざった原稿は、文書へ当てずにディスクへ書く（触っていない行の改行を変えない）", async () => {
    const mixed = "◯駅前\r\n太郎「やあ」\n";
    disk.write(FILE, mixed);
    // VS Code は開くときに改行を1種類へ揃える
    const open = openFakeDocument(disk, FILE, "◯駅前\r\n太郎「やあ」\r\n");
    expect(await convert(await shownNow(), false)).toMatchObject({ ok: true, saved: true });
    expect(open.applied).toEqual([]);
    expect(disk.read(FILE)).toBe("○駅前\r\n太郎「やあ」\n");
  });
});

describe("始めに止める", () => {
  test("競合の印のある原稿（ファイルにも、未保存の中身にも）", async () => {
    disk.write(FILE, "<<<<<<< HEAD\n◯駅前\n=======\n○駅前\n>>>>>>> main\n");
    expect(await readScriptManuscript(FILE)).toMatchObject({ ok: false });
    disk.write(FILE, "◯駅前\n");
    openFakeDocument(disk, FILE, "<<<<<<< HEAD\n◯駅前\n", { dirty: true });
    expect(await readScriptManuscript(FILE)).toMatchObject({ ok: false });
  });

  test("校閲中の話。選んでいる間に鍵が掛かったときも、写しも原稿も書かない", async () => {
    disk.write(FILE, BEFORE);
    const open = openFakeDocument(disk, FILE, BEFORE);
    const shown = await shownNow();
    setBodyWriteGuard(async () => "校閲中のため、書き込めません");
    expect(await readScriptManuscript(FILE)).toEqual({ ok: false, message: "校閲中のため、書き込めません" });
    expect(await convert(shown, true)).toEqual({ ok: false, message: "校閲中のため、書き込めません" });
    expect(open.applied).toEqual([]);
    expect(rawOf(COPY)).toBeUndefined();
  });

  test("文字コードを読み違えて開いている原稿（保存すると化ける）", async () => {
    disk.files.set(Uri.file(FILE).fsPath, new Uint8Array(iconv.encode("◯駅前\n", "shift_jis")));
    openFakeDocument(disk, FILE, `${BROKEN}\n`, { dirty: false });
    expect(await readScriptManuscript(FILE)).toMatchObject({ ok: false });
    workspace.textDocuments.length = 0;
    openFakeDocument(disk, FILE, `${BROKEN}\n二人、歩く。\n`, { dirty: true });
    expect(await readScriptManuscript(FILE)).toMatchObject({ ok: false });
  });
});
