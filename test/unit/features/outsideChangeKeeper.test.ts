import * as nodeFs from "node:fs/promises";
import * as os from "node:os";
import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { watchOutsideChanges } from "../../../src/features/outsideChangeKeeper";
import { realDiskFs, type RealDiskHooks } from "../support/realDiskFs";
import { Uri, window, workspace } from "../support/vscodeStub";

/**
 * 保存していない文字がある間に外で書き換えられた原稿を、保存で消える前に控えて知らせる（受付 T0108。設計書6.25.7）。
 *
 * 保存は VS Code 1.141.0 の書く口と同じ決まりで真似る：時刻が新しく、かつ大きさが違うときだけ断る。
 */
const TEXT = "雨の降る駅。\n二の行。\n";
const OUTSIDE = TEXT.replace("雨", "雪");
const TYPED = TEXT.replace("二の行。", "二の行。打った字");

interface Doc {
  uri: unknown;
  text: string;
  isDirty: boolean;
  getText(): string;
}

const space = workspace as unknown as Record<string, unknown>;
const names = ["onWillSaveTextDocument", "onDidSaveTextDocument", "onDidOpenTextDocument", "onDidChangeTextDocument", "onDidCloseTextDocument", "textDocuments", "fs"];
const original = Object.fromEntries(names.map((name) => [name, space[name]]));
const warn = window.showWarningMessage;

let folder: string;
let file: string;
let hooks: RealDiskHooks;
let warnings: string[];
let on: Record<string, (event: unknown) => void>;
let document: Doc;
let known: { mtime: number; size: number };
let reads: number;
let clock: number;
let registered: boolean;

const settle = (ms = 60): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** 時刻を決めて書く。時刻の粒の細かさに左右されないように、1分ずつ進める */
async function write(text: string, at = (clock += 60)): Promise<void> {
  await nodeFs.writeFile(file, text, "utf8");
  await nodeFs.utimes(file, at, at);
}
const remember = async (): Promise<void> => {
  const info = await nodeFs.stat(file);
  known = { mtime: info.mtimeMs, size: info.size };
};
const type = (text: string): void => {
  document.text = text;
  document.isDirty = true;
  on.onDidChangeTextDocument({ document, contentChanges: [{}] });
};
/** VS Code がファイルを読み直した */
const reload = async (): Promise<void> => {
  document.text = (await nodeFs.readFile(file, "utf8")).replace(/\r\n/gu, "\n");
  document.isDirty = false;
  await remember();
  on.onDidChangeTextDocument({ document, contentChanges: [{}] });
  await settle();
};
/** 保存する。断られたら false */
async function save(options: { tellLate?: boolean; replaced?: string; overwrite?: boolean } = {}): Promise<boolean> {
  const waits: Promise<unknown>[] = [];
  on.onWillSaveTextDocument({ document, waitUntil: (one: Promise<unknown>) => void waits.push(one) });
  await Promise.all(waits);
  // 保存の直前の置き換え（Shift_JIS で書けない字を〓にする）
  if (options.replaced !== undefined) document.text = options.replaced;
  const now = await nodeFs.stat(file);
  if (!options.overwrite && now.mtimeMs > known.mtime && now.size !== known.size) return false;
  await write(document.text);
  await remember();
  document.isDirty = false;
  if (!options.tellLate) {
    on.onDidSaveTextDocument(document);
    await settle();
  }
  return true;
}
const copies = async (): Promise<string[]> => {
  const keep = nodePath.join(folder, ".novelai-recovery");
  const list = await nodeFs.readdir(keep).catch(() => []);
  return Promise.all(list.map((name) => nodeFs.readFile(nodePath.join(keep, name), "utf8")));
};

beforeEach(async () => {
  folder = await nodeFs.mkdtemp(nodePath.join(os.tmpdir(), "outside-"));
  file = nodePath.join(folder, "第1話.txt");
  clock = 1_700_000_000;
  hooks = {};
  warnings = [];
  on = {};
  reads = 0;
  registered = true;
  await write(TEXT);
  await remember();
  const disk = realDiskFs({
    readFile: async (one) => {
      if (nodePath.basename(one) === "第1話.txt") reads++;
      await hooks.readFile?.(one);
    },
    stat: (one) => hooks.stat?.(one),
    writeFile: (one, bytes) => hooks.writeFile?.(one, bytes),
    createDirectory: (one) => hooks.createDirectory?.(one),
  });
  space.fs = disk;
  for (const name of names.filter((one) => one.startsWith("on"))) {
    space[name] = (listener: (event: unknown) => void) => ((on[name] = listener), { dispose: () => undefined });
  }
  document = {
    uri: Uri.file(file),
    text: TEXT,
    isDirty: false,
    getText() {
      return this.text;
    },
  };
  space.textDocuments = [document];
  (window as { showWarningMessage: unknown }).showWarningMessage = async (text: string) => void warnings.push(text);
  watchOutsideChanges({ workOf: () => (registered ? ({ id: "w", title: "作品", folderPath: folder } as never) : undefined) });
  await settle();
});
afterEach(async () => {
  for (const name of names) space[name] = original[name];
  (window as { showWarningMessage: unknown }).showWarningMessage = warn;
  await nodeFs.rm(folder, { recursive: true, force: true });
});

describe("外の版が保存で消えるとき、控えて知らせる", () => {
  test("同じ大きさの書き換え", async () => {
    type(TYPED);
    await write(OUTSIDE);
    expect(await save()).toBe(true);
    expect(await nodeFs.readFile(file, "utf8")).toBe(TYPED);
    expect(await copies()).toEqual([OUTSIDE]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^ほかのソフトが書き換えた内容を、控えに残しました。「第1話\.txt」には、いま保存した内容が入っています。/u);
    expect(warnings[0]).toContain("［控えを開く］");
    expect(warnings[0]).toContain("タイムラインの「書き換える前の控え」");
    // 次の保存では、もう言わない
    type(`${TYPED}続き`);
    await save();
    expect(warnings).toHaveLength(1);
  });

  test("大きさの違う版が、前より古い時刻のまま置かれた（同期のソフト）", async () => {
    type(TYPED);
    await write(`${OUTSIDE}三の行。\n`, 1_600_000_000);
    expect(await save()).toBe(true);
    expect(await copies()).toEqual([`${OUTSIDE}三の行。\n`]);
    expect(warnings).toHaveLength(1);
  });

  test("打った字を取り消して未保存でなくなっても、外の版を読んだことにしない", async () => {
    type(TYPED);
    await write(OUTSIDE);
    document.text = TEXT;
    document.isDirty = false;
    on.onDidChangeTextDocument({ document, contentChanges: [{}] });
    await settle();
    type(TYPED);
    await save();
    expect(await copies()).toEqual([OUTSIDE]);
  });

  test("作品の一覧を読み終える前に開いた話（起動で戻ったタブ）", async () => {
    registered = false;
    watchOutsideChanges({ workOf: () => (registered ? ({ id: "w", title: "作品", folderPath: folder } as never) : undefined) });
    await settle();
    registered = true;
    type(TYPED);
    await write(OUTSIDE);
    await save();
    expect(await copies()).toEqual([OUTSIDE]);
    expect(warnings).toHaveLength(1);
  });

  test("控えを書けなくても保存は通り、残せなかったと言う", async () => {
    hooks.createDirectory = () => {
      throw new Error("書けない");
    };
    hooks.writeFile = () => {
      throw new Error("書けない");
    };
    type(TYPED);
    await write(OUTSIDE);
    expect(await save()).toBe(true);
    expect(await nodeFs.readFile(file, "utf8")).toBe(TYPED);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^ほかのソフトが書き換えた内容を、控えに残せませんでした。/u);
  });

  test("控えに時間がかかっても、保存は0.5秒ほどで進み、控えは残る", async () => {
    hooks.writeFile = () => settle(1_500);
    type(TYPED);
    await write(OUTSIDE);
    const from = Date.now();
    expect(await save({ tellLate: true })).toBe(true);
    expect(Date.now() - from).toBeLessThan(1_200);
    on.onDidSaveTextDocument(document);
    await settle(2_500);
    expect(await copies()).toEqual([OUTSIDE]);
    expect(warnings).toHaveLength(1);
  });
});

describe("VS Code が断る書き換え（時刻が新しく、大きさも違う）", () => {
  const outside = `${OUTSIDE}三の行。\n`;

  test("断られた保存では何も言わない。作者が［上書き］を選んだら、控えて知らせる", async () => {
    type(TYPED);
    await write(outside);
    expect(await save()).toBe(false);
    expect(await nodeFs.readFile(file, "utf8")).toBe(outside);
    expect(warnings).toEqual([]);
    expect(await save({ overwrite: true })).toBe(true);
    expect(await copies()).toEqual([outside]);
    expect(warnings).toHaveLength(1);
  });

  test("断られたあとに読み直したら、次の保存でも何も言わない", async () => {
    type(TYPED);
    await write(outside);
    await save();
    await reload();
    type(`${outside}続き`);
    expect(await save()).toBe(true);
    expect(warnings).toEqual([]);
  });
});

describe("外で書き換えられたが、中身を確かめられない", () => {
  afterEach(async () => {
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^ほかのソフトが書き換えた可能性がありますが、内容を確認できず、控えに残せませんでした。/u);
    expect(await copies()).toEqual([]);
    expect((await nodeFs.readFile(file, "utf8")).includes("〓")).toBe(true);
  });

  test("読めない", async () => {
    type(TEXT.replace("二", "三"));
    await write(OUTSIDE);
    hooks.readFile = () => {
      throw new Error("使用中");
    };
    await save({ replaced: TEXT.replace("二", "〓") });
  });

  test("読むのが遅く、保存が先に進んだ。自分の書いた中身を、外の版として控えない", async () => {
    type(TEXT.replace("二", "三"));
    await write(OUTSIDE);
    hooks.readFile = () => settle(900);
    await save({ tellLate: true, replaced: TEXT.replace("二", "〓") });
    on.onDidSaveTextDocument(document);
    await settle(1_500);
  });
});

describe("何も言わない・控えない", () => {
  afterEach(async () => {
    expect(warnings).toEqual([]);
    expect(await copies()).toEqual([]);
  });

  test("ふつうの保存。続けて保存しても、保存の前に中身を読まない", async () => {
    for (let i = 0; i < 3; i++) {
      type(`${TEXT}${i}`);
      const before = reads;
      hooks.readFile = () => {
        if (document.isDirty) throw new Error("保存の前に読んだ");
      };
      await save();
      // 読むのは、保存のあとに覚え直す1回だけ
      expect(reads).toBe(before + 1);
    }
  });

  test("同期・製品が書いて、VS Code が読み直したあと", async () => {
    await write(OUTSIDE);
    await reload();
    type(OUTSIDE.replace("二", "三"));
    await save();
  });

  test("書き終わりの知らせが遅れて、次の保存が先に来た", async () => {
    type(TEXT.replace("二", "三"));
    await save({ tellLate: true });
    type(TEXT.replace("二", "四"));
    await save();
  });

  test("時刻だけが新しい・改行の種類だけが違う・書こうとした中身と同じ", async () => {
    type(TYPED);
    await write(TEXT);
    await save();
    type(OUTSIDE);
    await write(OUTSIDE, 1_600_000_000);
    await save();
    type(TYPED);
    await write(OUTSIDE.replace(/\n/gu, "\r\n"), 1_600_000_000);
    await save();
  });

});

test("長い原稿（300万字）でも、ふつうの保存を待たせない", async () => {
  const long = "あいうえおかきくけこ\n".repeat(280_000);
  await write(long);
  await reload();
  await settle(500);
  document.text = `${long}終`;
  document.isDirty = true;
  const waits: Promise<unknown>[] = [];
  const from = performance.now();
  on.onWillSaveTextDocument({ document, waitUntil: (one: Promise<unknown>) => void waits.push(one) });
  await Promise.all(waits);
  const waited = performance.now() - from;
  await write(document.text);
  const lookFrom = performance.now();
  on.onDidSaveTextDocument(document);
  await settle(0);
  console.log(`300万字の保存：前に待たせた時間 ${waited.toFixed(1)}ms／後の覚え直しの始まり ${(performance.now() - lookFrom).toFixed(1)}ms`);
  expect(waited).toBeLessThan(200);
  await settle(500);
});
