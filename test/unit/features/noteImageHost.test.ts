import { beforeEach, describe, expect, test, vi } from "vitest";
import * as nodePath from "node:path";
import { Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath, fsPathOf } from "../support/osPath";
import { bytesToBase64 } from "../../../src/core/noteEnvelope";
import { NOTE_IMAGE_LIMITS } from "../../../src/core/noteImage";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 原稿（note）へ作者の画像を入れる口の、拡張機能の側（設計書6.69「画像を入れる口」）。
 * どの用件にも必ず返事をすること・今ある絵を黙って上書きしないこと・届いた物を信用しないことを見る
 */

vi.mock("../../../src/core/workRegistry", async (original) => ({
  ...(await original<typeof import("../../../src/core/workRegistry")>()),
  readWorkConfig: async () => undefined,
}));

const { answerNoteImage, isNoteImageMessage, NoteImagesLeft, noteImageWritableIn } = await import(
  "../../../src/features/noteImageHost"
);
const { noteEnvelopeParts } = await import("../../../src/features/noteEnvelopeParts");

const work: WorkEntry = { id: "w", title: "作品", folderPath: absPath("作品"), registeredAt: "" };
const imageKey = (name: string) => fsPathOf("作品", "本文", "画像", name);
const coverKey = fsPathOf("作品", "設定", "note扉絵", "2026-12-13.png");
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];

function png(width = 3, height = 3, length = 33): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set(PNG);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}
const jpeg = () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const svg = () => Uint8Array.from(Buffer.from("<svg><script/></svg>"));

let disk: Map<string, Uint8Array>;
let replies: Array<Record<string, unknown>>;
let coverSaved = 0;
let left: InstanceType<typeof NoteImagesLeft>;
let told: string[][];

beforeEach(() => {
  disk = new Map();
  replies = [];
  coverSaved = 0;
  told = [];
  left = new NoteImagesLeft((relatives) => void told.push(relatives));
  const fs = memoryFs(disk, { readDirectory: "nested" }) as unknown as Record<string, (...args: never[]) => unknown>;
  workspace.fs = {
    ...fs,
    isWritableFileSystem: () => true,
    // 作ったばかりの空のフォルダーは、空の一覧を返す（本物と同じ）
    readDirectory: async (uri: { fsPath: string }) => {
      try {
        return await (fs.readDirectory as unknown as (uri: unknown) => Promise<unknown>)(uri);
      } catch {
        return [];
      }
    },
  } as never;
});

async function ask(message: Record<string, unknown>, more: Record<string, unknown> = {}) {
  await answerNoteImage(message as never, {
    documentUri: Uri.file(absPath("作品", "本文", "2026-12-13.md")) as never,
    work,
    editorMode: false,
    readOnly: false,
    text: () => "",
    writable: async () => undefined,
    left,
    toWebview: (uri: { fsPath: string }) => ({ toString: () => "w:" + uri.fsPath }),
    post: (reply: Record<string, unknown>) => replies.push(reply),
    log: () => undefined,
    onCoverSaved: () => void (coverSaved += 1),
    onImageSaved: () => undefined,
    ...more,
  } as never);
  if (!left.gone) expect(replies.length, "返事はちょうど1つ").toBe(1);
  return replies[0];
}

describe("文中の画像の保存", () => {
  test("記事と同じフォルダーの 画像/ へ、記事の名前と番号で置き、本文に書く道を返す", async () => {
    const reply = await ask({
      type: "noteImageSave",
      seq: 7,
      images: [
        { name: "夕焼け.png", bytes: png() },
        { name: "名前だけ.png", bytes: jpeg() },
      ],
    });
    expect(reply).toMatchObject({
      type: "noteImageSaved",
      seq: 7,
      message: "",
      images: [
        { src: "画像/2026-12-13-1.png", alt: "夕焼け", relative: "本文/画像/2026-12-13-1.png" },
        // 拡張子は名乗りでなく中身から
        { src: "画像/2026-12-13-2.jpg", alt: "名前だけ" },
      ],
    });
    expect(disk.get(imageKey("2026-12-13-1.png"))).toEqual(png());
    expect(disk.get(imageKey("2026-12-13-2.jpg"))).toEqual(jpeg());
  });

  test("同じ名前があれば別の名前にし、前の画像は1バイトも変えない", async () => {
    const before = Uint8Array.from([1, 2, 3]);
    disk.set(imageKey("2026-12-13-1.png"), before);
    const reply = await ask({ type: "noteImageSave", seq: 1, images: [{ name: "a.png", bytes: png() }] });
    expect(reply).toMatchObject({ images: [{ src: "画像/2026-12-13-2.png" }] });
    expect(disk.get(imageKey("2026-12-13-1.png"))).toBe(before);
  });

  test("一覧を見たあとに同じ名前を置かれても、上書きせずに次の番号へ進む", async () => {
    const fs = workspace.fs as unknown as Record<string, unknown>;
    fs.readDirectory = async () => {
      disk.set(imageKey("2026-12-13-1.png"), Uint8Array.of(9));
      return [];
    };
    const reply = await ask({ type: "noteImageSave", seq: 1, images: [{ name: "a.png", bytes: png() }] });
    expect(reply).toMatchObject({ images: [{ src: "画像/2026-12-13-2.png" }] });
    expect(disk.get(imageKey("2026-12-13-1.png"))).toEqual(Uint8Array.of(9));
  });

  test.each([
    ["SVG", [{ name: "絵.png", bytes: svg() }]],
    ["1枚だけ SVG（ほかも書かない）", [{ name: "a.png", bytes: png() }, { name: "絵.svg", bytes: svg() }]],
    ["大きすぎる", [{ name: "a.png", bytes: png(3, 3, NOTE_IMAGE_LIMITS.bodyBytes + 1) }]],
    ["バイト列でない", [{ name: "a.png", bytes: "PNG" }]],
    ["枚数が多すぎる", Array.from({ length: 21 }, () => ({ name: "a.png", bytes: png() }))],
    ["空", []],
    ["形が違う", null],
  ])("%s は断り、1つも書かない", async (_name, images) => {
    const reply = await ask({ type: "noteImageSave", seq: 1, images });
    expect(reply.type).toBe("noteImageFailed");
    expect(reply.message).toBeTruthy();
    expect(disk.size).toBe(0);
  });

  test("編集者モード・作品の外の原稿では、理由を返して書かない", async () => {
    const message = { type: "noteImageSave", seq: 1, images: [{ name: "a.png", bytes: png() }] };
    expect((await ask(message, { editorMode: true })).message).toContain("編集者モード");
    replies = [];
    expect((await ask(message, { work: undefined })).message).toContain("作品フォルダーの外");
    expect(disk.size).toBe(0);
  });
});

describe("番号", () => {
  test("フォルダーから消した画像でも、本文に行が残っていれば番号を使い回さない", async () => {
    const reply = await ask(
      { type: "noteImageSave", seq: 1, images: [{ name: "a.png", bytes: png() }] },
      { text: () => "前\n![海](画像/2026-12-13-4.jpg)\n後" }
    );
    expect(reply).toMatchObject({ images: [{ src: "画像/2026-12-13-5.png" }] });
  });
});

describe("待つ間に画面が閉じた", () => {
  const save = { type: "noteImageSave", seq: 8, images: [{ name: "a.png", bytes: png() }] };
  const where = ["本文/画像/2026-12-13-1.png"];
  const closed = () => {
    throw new Error("Webview is disposed");
  };

  test("保存の途中で閉じたら、投げずに置き場所を知らせる", async () => {
    left.close();
    await answerNoteImage(save as never, {
      documentUri: Uri.file(absPath("作品", "本文", "2026-12-13.md")),
      work,
      editorMode: false,
      readOnly: false,
      text: () => "",
      writable: async () => undefined,
      left,
      toWebview: closed,
      post: closed,
      log: () => undefined,
      onCoverSaved: () => undefined,
      onImageSaved: () => undefined,
    } as never);
    expect(disk.has(imageKey("2026-12-13-1.png"))).toBe(true);
    expect(told).toEqual([where]);
  });

  test("返事のあと、行を足したと画面が言う前に閉じても知らせる。言ったあとなら知らせない", async () => {
    await ask(save);
    left.close();
    expect(told).toEqual([where]);

    told = [];
    left = new NoteImagesLeft((relatives) => void told.push(relatives));
    replies = [];
    await ask({ ...save, seq: 9 });
    await answerNoteImage({ type: "noteImagePlaced", seq: 9 }, { left } as never);
    left.close();
    expect(told).toEqual([]);
  });

  test("画面が読み込み直されても知らせる（頼みを覚えていた画面はもう無い）", async () => {
    await ask(save);
    left.restarted();
    expect(told).toEqual([where]);
    left.close();
    expect(told, "2度は出さない").toEqual([where]);
  });
});

describe("画面へ渡す画像の中身", () => {
  /*
    VS Code は、画面へ送る値の種類を **名前**（constructor.name）で見分ける。Node の Buffer は一覧に
    無いので、そのまま渡すと { type: "Buffer", data: […] } に化け、画面が「読めない」と断る。
    手元のファイルを `workspace.fs.readFile` で読むと Buffer が返る（2026-12-23、E2E `noteImageEntry` で分かった）
  */
  test.each([
    ["noteImagePick", { purpose: "body" }],
    ["noteImagePick", { purpose: "cover" }],
    ["noteImageUris", { purpose: "body", uris: [Uri.file(nodePath.resolve("/絵", "海.png")).toString()] }],
  ])("%s：Buffer で読めても、Uint8Array で渡す（%o）", async (type, more) => {
    const picked = Uri.file(nodePath.resolve("/絵", "海.png"));
    disk.set(picked.fsPath, png());
    (window as { showOpenDialog?: unknown }).showOpenDialog = async () => [picked];
    const real = workspace.fs.readFile as unknown as (uri: unknown) => Promise<Uint8Array>;
    workspace.fs = { ...workspace.fs, readFile: async (uri: unknown) => Buffer.from(await real(uri)) } as never;
    const reply = (await ask({ type, seq: 3, ...more })) as { images: Array<{ bytes: Uint8Array }> };
    expect(reply.images).toHaveLength(1);
    expect(reply.images[0].bytes.constructor.name).toBe("Uint8Array");
    expect(Array.from(reply.images[0].bytes)).toEqual(Array.from(png()));
  });
});

describe("選ぶ窓・確かめの窓を出している間に画面が閉じた", () => {
  const picked = Uri.file(nodePath.resolve("/絵", "海.png"));

  test.each(["body", "cover"])("画像を選んだあとで閉じていたら、入れていないと知らせる（%s）", async (purpose) => {
    disk.set(picked.fsPath, png());
    const warn = vi.spyOn(window, "showWarningMessage").mockResolvedValue(undefined as never);
    (window as { showOpenDialog?: unknown }).showOpenDialog = async () => {
      left.close();
      return [picked];
    };
    await ask({ type: "noteImagePick", seq: 3, purpose });
    expect(warn.mock.calls.map(([text]) => text)).toEqual([expect.stringContaining("選んだ画像は入れていません")]);
    warn.mockRestore();
  });

  test("選ばずに閉じたときは、何も知らせない", async () => {
    const warn = vi.spyOn(window, "showWarningMessage").mockResolvedValue(undefined as never);
    (window as { showOpenDialog?: unknown }).showOpenDialog = async () => {
      left.close();
      return undefined;
    };
    await ask({ type: "noteImagePick", seq: 3, purpose: "body" });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test("扉絵の上書きを確かめている間に閉じたら、置いた場所を知らせる", async () => {
    disk.set(coverKey, Uint8Array.of(1));
    const said: string[] = [];
    const warn = vi.spyOn(window, "showWarningMessage").mockImplementation((async (text: string) => {
      said.push(text);
      left.close();
      return "上書き";
    }) as never);
    const dataUrl = `data:image/png;base64,${bytesToBase64(png(1280, 670))}`;
    await ask({ type: "noteImageCover", seq: 1, dataUrl });
    expect(said).toHaveLength(2);
    expect(said[1]).toContain("設定/note扉絵/2026-12-13.png");
    warn.mockRestore();
  });
});

describe("原稿の文字コード", () => {
  const document = (encoding?: string) => ({ uri: Uri.file(absPath("作品", "本文", "雨♡.md")), encoding }) as never;

  test("Shift_JIS の原稿では、書けない字を %XX にした道を返し、封筒の側もその画像を読める", async () => {
    const writable = await noteImageWritableIn(document("shiftjis"));
    const episodePath = absPath("作品", "本文", "雨♡.md");
    const reply = await ask(
      { type: "noteImageSave", seq: 1, images: [{ name: "海♡.png", bytes: png() }] },
      { documentUri: Uri.file(episodePath), writable: async () => writable }
    );
    const [image] = reply.images as Array<{ src: string; alt: string }>;
    expect(image).toMatchObject({ src: "画像/雨%E2%99%A1-1.png", alt: "海" });
    expect(disk.has(imageKey("雨♡-1.png"))).toBe(true);
    const parts = await noteEnvelopeParts({
      body: `前\n![${image.alt}](${image.src})\n後`,
      memoMarkers: { prefixes: [], comment: false } as never,
      episodePath,
      workFolder: work.folderPath,
    });
    expect(parts).toMatchObject({ skippedImages: 0, images: [{ mime: "image/png" }] });
  });

  test("文字コードの欄が無い VS Code では、ファイルの中身と設定で決める", async () => {
    const key = fsPathOf("作品", "本文", "雨♡.md");
    // 「雨」の Shift_JIS と UTF-8
    disk.set(key, Uint8Array.from([0x89, 0x4a]));
    expect((await noteImageWritableIn(document()))?.("♡")).toBe(false);
    disk.set(key, Uint8Array.from([0xe9, 0x9b, 0xa8]));
    expect(await noteImageWritableIn(document())).toBeUndefined();
    expect(await noteImageWritableIn(document("utf8bom"))).toBeUndefined();
    expect((await noteImageWritableIn(document("eucjp")))?.("雨")).toBe(false);
  });
});

describe("読み取り専用の原稿", () => {
  const save = { type: "noteImageSave", seq: 1, images: [{ name: "a.png", bytes: png() }] };

  test("ファイルが読み取り専用・この画面で字が断られていたら、画像を書く前に断る", async () => {
    (workspace.fs as unknown as Record<string, unknown>).stat = async () => ({ type: 1, size: 1, permissions: 1 });
    expect((await ask(save)).message).toContain("読み取り専用");
    replies = [];
    (workspace.fs as unknown as Record<string, unknown>).stat = async () => ({ type: 1, size: 1 });
    expect((await ask(save, { readOnly: true })).message).toContain("読み取り専用");
    expect(disk.size).toBe(0);
  });

  test("扉絵は本文を書き換えないので入れてよい", async () => {
    const dataUrl = `data:image/png;base64,${bytesToBase64(png(1280, 670))}`;
    expect(await ask({ type: "noteImageCover", seq: 1, dataUrl }, { readOnly: true })).toMatchObject({ kind: "saved" });
  });
});

describe("扉絵", () => {
  const dataUrl = `data:image/png;base64,${bytesToBase64(png(1280, 670))}`;

  test("無ければ確かめずに 設定/note扉絵/<記事の名前>.png へ置く", async () => {
    expect(await ask({ type: "noteImageCover", seq: 1, dataUrl })).toMatchObject({
      type: "noteImageCoverSaved",
      kind: "saved",
      relative: "設定/note扉絵/2026-12-13.png",
    });
    expect(disk.get(coverKey)).toEqual(png(1280, 670));
    expect(coverSaved).toBe(1);
  });

  test("今ある扉絵は確かめ、断られたら1バイトも変えない", async () => {
    const before = Uint8Array.of(1);
    disk.set(coverKey, before);
    const warn = vi.spyOn(window, "showWarningMessage").mockResolvedValue(undefined as never);
    expect(await ask({ type: "noteImageCover", seq: 1, dataUrl })).toMatchObject({ kind: "cancelled" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(disk.get(coverKey)).toBe(before);
    expect(coverSaved).toBe(0);
    warn.mockRestore();
  });

  test("大きさの違う絵は断る（画面を信用しない）", async () => {
    const reply = await ask({
      type: "noteImageCover",
      seq: 1,
      dataUrl: `data:image/png;base64,${bytesToBase64(png(640, 335))}`,
    });
    expect(reply).toMatchObject({ kind: "failed" });
    // 扉絵の窓の［保存］の案内は出さない（この口から頼んだ作者は窓を開いていない）
    expect(reply.message).not.toContain("［保存］");
    expect(disk.size).toBe(0);
  });
});

describe("画像を読んで画面へ渡す", () => {
  const outside = nodePath.resolve("/絵", "海.png");
  const outsideKey = Uri.file(outside).fsPath;

  test("選んだ画像の中身を渡す。元の画像は動かさない", async () => {
    disk.set(outsideKey, png());
    (window as { showOpenDialog?: unknown }).showOpenDialog = async () => [Uri.file(outside)];
    expect(await ask({ type: "noteImagePick", seq: 3, purpose: "cover" })).toEqual({
      type: "noteImageRead",
      seq: 3,
      images: [{ name: "海.png", bytes: png() }],
      message: "",
    });
    expect([...disk.keys()]).toEqual([outsideKey]);
  });

  test("選ばずに閉じたら、何も言わずに空を返す", async () => {
    (window as { showOpenDialog?: unknown }).showOpenDialog = async () => undefined;
    expect(await ask({ type: "noteImagePick", seq: 3, purpose: "body" })).toMatchObject({ images: [], message: "" });
  });

  test("大きすぎる画像は、読む前に断る", async () => {
    disk.set(outsideKey, png());
    const readFile = vi.fn();
    workspace.fs = {
      ...memoryFs(disk, { fileStat: { type: 1, size: NOTE_IMAGE_LIMITS.bodySourceBytes + 1 } }),
      readFile,
    } as never;
    (window as { showOpenDialog?: unknown }).showOpenDialog = async () => [Uri.file(outside)];
    const reply = await ask({ type: "noteImagePick", seq: 3, purpose: "body" });
    expect(reply).toMatchObject({ images: [] });
    expect(reply.message).toContain("10MBを超えている");
    expect(readFile).not.toHaveBeenCalled();
  });

  test("画像でない中身は、画面へ渡さない", async () => {
    disk.set(outsideKey, svg());
    const reply = await ask({ type: "noteImageUris", seq: 3, purpose: "body", uris: [Uri.file(outside).toString()] });
    expect(reply).toMatchObject({ type: "noteImageRead", images: [] });
    expect(reply.message).toContain("画像として読み込めない");
  });

  test("落とされた場所が http・よその機械・形の違う物なら読みに行かない", async () => {
    const readFile = vi.fn();
    const stat = vi.fn();
    workspace.fs = { ...memoryFs(disk), readFile, stat } as never;
    const reply = await ask({
      type: "noteImageUris",
      seq: 4,
      purpose: "body",
      uris: ["https://example.com/a.png", "file://evil/share/a.png", 5],
    });
    expect(reply.type).toBe("noteImageFailed");
    expect(readFile).not.toHaveBeenCalled();
    expect(stat).not.toHaveBeenCalled();
  });
});

test("自分の用件だけを見分ける", () => {
  for (const type of ["noteImagePick", "noteImageUris", "noteImageCover", "noteImageSave", "noteImagePlaced"]) {
    expect(isNoteImageMessage({ type })).toBe(true);
  }
  expect(isNoteImageMessage({ type: "noteCoverSave" })).toBe(false);
  expect(isNoteImageMessage(null)).toBe(false);
});
