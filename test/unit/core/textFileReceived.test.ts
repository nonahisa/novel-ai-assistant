import iconv from "iconv-lite";
import { beforeEach, describe, expect, test } from "vitest";
import {
  bodyWriteRefusal,
  decodeBytes,
  replaceFileWithReceivedBytes,
  setBodyWriteGuard,
} from "../../../src/core/textFile";
import { Uri, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";

/**
 * Google ドライブで受け取った中身での置き換え（設計書5.10.9。実装ルール1）。
 *
 * 同期の試験（features）は通しの流れで見ている。ここでは関所（校閲中・未保存・競合の印・
 * ハッシュの照合）と、受け取ったバイトをそのまま書くことを、1つずつ直に見る。
 */
const FILE = Uri.file("C:\\novels\\作品\\001.txt").fsPath;
const sjis = (text: string): Uint8Array => iconv.encode(text, "shift_jis");
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("受け取った中身での置き換え", () => {
  const disk = new Map<string, Uint8Array>();
  const before = utf8("灯は言った。\n");

  beforeEach(() => {
    disk.clear();
    disk.set(FILE, before);
    workspace.textDocuments = [];
    workspace.fs = memoryFs(disk, { readDirectory: "nested" });
    setBodyWriteGuard(undefined);
  });

  const replace = (bytes: Uint8Array, hash = decodeBytes(before).hash) =>
    replaceFileWithReceivedBytes(FILE, bytes, hash);

  function expectUntouched(): void {
    expect([...disk.entries()]).toEqual([[FILE, before]]);
  }

  test("受け取ったバイトをそのまま書き（文字コード・改行を手元の形へ直さない）、前の中身は控えに残る", async () => {
    const received = sjis("灯と澪は言った。\r\n");
    const result = await replace(received);

    expect(result.ok).toBe(true);
    expect(disk.get(FILE)).toEqual(received);
    const copies = [...disk.entries()].filter(([key]) => key.includes(".novelai-recovery"));
    expect(copies.map(([, bytes]) => bytes)).toEqual([before]);
  });

  test("編集部が校閲中の話には書かず、関所の理由を返す", async () => {
    setBodyWriteGuard(async () => "校閲中です");
    expect(await bodyWriteRefusal(FILE)).toBe("校閲中です");
    expect(await replace(utf8("灯\n"))).toEqual({
      ok: false,
      reason: "editor_locked",
      detail: "校閲中です",
    });
    expectUntouched();
  });

  test("関所が無ければ、書けない理由も無い", async () => {
    expect(await bodyWriteRefusal(FILE)).toBeUndefined();
  });

  test("保存していない字がある間は書かない", async () => {
    workspace.textDocuments = [{ uri: Uri.file(FILE), isDirty: true, getText: () => "灯\n" }];
    expect(await replace(utf8("灯\n"))).toEqual({ ok: false, reason: "unsaved_changes" });
    expectUntouched();
  });

  test("受け取った中身に競合の印があれば書かない", async () => {
    const marked = utf8("<<<<<<< HEAD\n灯\n=======\n澪\n>>>>>>> other\n");
    expect(await replace(marked)).toEqual({ ok: false, reason: "conflict_markers" });
    expectUntouched();
  });

  test("照らしたあとに手元が変わっていたら書かない", async () => {
    expect(await replace(utf8("灯\n"), "別のハッシュ")).toEqual({
      ok: false,
      reason: "modified_externally",
    });
    expectUntouched();
  });
});
