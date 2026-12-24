import iconv from "iconv-lite";
import { beforeEach, describe, expect, test, vi, type Mock } from "vitest";
import {
  currentFileHash,
  decodeBytes,
  encodeForNewFile,
  getOpenDocumentText,
  hashText,
  readTextFile,
  settleConflictedText,
  writeTextFilePreservingFormat,
} from "../../../src/core/textFile";
import { FileSystemError, Uri, workspace } from "../support/vscodeStub";

const path = "C:\\novels\\001.txt";
const fileKey = (filePath: string): string => filePath.toLowerCase();
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const bom = (bytes: Uint8Array): Uint8Array => {
  const result = new Uint8Array(3 + bytes.length);
  result.set([0xef, 0xbb, 0xbf]);
  result.set(bytes, 3);
  return result;
};
const shiftJis = (text: string): Uint8Array => iconv.encode(text, "shift_jis");

describe("本文形式を保持した保存", () => {
  const files = new Map<string, Uint8Array>();
  const directories = new Set<string>();
  let savedBytes: Uint8Array | undefined;
  // 何を渡して呼ばれたかを見るので、引数の形まで名乗っておく
  // （`ReturnType<typeof vi.fn>` だと引数が決まらず、`workspace.fs` へ入らない）
  let rename: Mock<
    (
      from: { fsPath: string },
      to: { fsPath: string },
      options?: { overwrite?: boolean }
    ) => Promise<void>
  >;
  /**
   * 書き込みの代役を、**引数の型を持ったまま控えておく**控え。
   * `workspace.fs` は形を決めない受け皿（引数が `never`）なので、そこから
   * 取り出した関数は呼び戻せない。差し替える試験が「元の動き」を呼ぶときに使う。
   */
  let writeFileBase: Mock<
    (uri: { fsPath: string }, bytes: Uint8Array) => Promise<void>
  >;

  beforeEach(() => {
    files.clear();
    directories.clear();
    directories.add("c:\\novels");
    savedBytes = undefined;
    workspace.textDocuments = [];
    rename = vi.fn(
      async (
        from: { fsPath: string },
        to: { fsPath: string },
        options?: { overwrite?: boolean }
      ) => {
        const bytes = files.get(fileKey(from.fsPath));
        if (!bytes) throw new FileSystemError("missing", "FileNotFound");
        if (!options?.overwrite && files.has(fileKey(to.fsPath))) {
          throw new FileSystemError("exists", "FileExists");
        }
        savedBytes = bytes;
        files.set(fileKey(to.fsPath), bytes);
        files.delete(fileKey(from.fsPath));
      }
    );
    writeFileBase = vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
      files.set(fileKey(uri.fsPath), bytes);
    });
    workspace.fs = {
      createDirectory: vi.fn(async (uri: { fsPath: string }) => {
        directories.add(fileKey(uri.fsPath));
      }),
      readDirectory: vi.fn(async (uri: { fsPath: string }) => {
        const directory = fileKey(uri.fsPath);
        if (!directories.has(directory)) {
          throw new FileSystemError("missing", "FileNotFound");
        }
        // 控えの置き場への区切りは、流す機械の OS で変わる（Mac では `/`）。両方で切る
        const cut = (filePath: string): number => Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
        return [...files.keys()]
          .filter((filePath) => filePath.slice(0, cut(filePath)) === directory)
          .map((filePath) => [filePath.slice(cut(filePath) + 1), 1]);
      }),
      readFile: vi.fn(async (uri: { fsPath: string }) => {
        const bytes = files.get(fileKey(uri.fsPath));
        if (!bytes) throw new FileSystemError("missing", "FileNotFound");
        return bytes;
      }),
      writeFile: writeFileBase,
      rename,
      delete: vi.fn(async (uri: { fsPath: string }) => {
        files.delete(fileKey(uri.fsPath));
      }),
    };
  });

  test.each([
    ["UTF-8 LF", utf8("灯\n澪\n"), "utf8", "\n", true],
    ["UTF-8 BOM CRLF", bom(utf8("灯\r\n澪")), "utf8-bom", "\r\n", false],
    ["Shift_JIS CR", shiftJis("灯\r澪\r"), "shift_jis", "\r", true],
  ])("%sを往復しても同じバイト列のまま保存する", async (_label, bytes, encoding, eol, hasTrailingNewline) => {
    const original = decodeBytes(bytes);
    files.set(fileKey(path), bytes);

    const result = await writeTextFilePreservingFormat(
      path,
      original.text,
      original,
      original.hash
    );

    expect(original.encoding).toBe(encoding);
    expect(original.eol).toBe(eol);
    expect(original.hasTrailingNewline).toBe(hasTrailingNewline);
    expectSaved(result);
    expect(files.get(fileKey(path))).toEqual(bytes);
    expect(savedBytes).toEqual(bytes);
  });

  test("退避はrenameではなくコピー＋削除で行う（開いているタブが回復先へ追従する事故を防ぐ）", async () => {
    // rename で退避すると、そのファイルがエディターで開いている場合に
    // VS Codeがタブをリネーム先（回復フォルダの中の.bakファイル）へ
    // 追従させてしまい、開いていたタブが本文と無関係な回復ファイルを
    // 指したまま取り残される（実機で発覚）。rename の「from」に
    // 元の原稿のパスが渡らないことを固定する
    const originalBytes = utf8("灯\n澪\n");
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);

    const result = await writeTextFilePreservingFormat(
      path,
      "灯\n翠\n",
      original,
      original.hash
    );

    expectSaved(result);
    const deleteMock = workspace.fs.delete as ReturnType<typeof vi.fn>;
    expect(
      deleteMock.mock.calls.some((call) => fileKey(call[0].fsPath) === fileKey(path))
    ).toBe(true);
    expect(
      rename.mock.calls.some((call) => fileKey(call[0].fsPath) === fileKey(path))
    ).toBe(false);
  });

  test("VS Codeのファイルシステムから本文と形式情報を読み込む", async () => {
    const bytes = bom(utf8("灯\r\n澪"));
    files.set(fileKey(path), bytes);

    const result = await readTextFile(path);

    expect(result).toMatchObject({
      text: "灯\n澪",
      encoding: "utf8-bom",
      eol: "\r\n",
      hasTrailingNewline: false,
    });
  });

  test("元に末尾改行がある場合は修正文にも末尾改行を復元する", async () => {
    const originalBytes = utf8("灯\n澪\n");
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);

    const result = await writeTextFilePreservingFormat(
      path,
      "灯\n翠",
      original,
      original.hash
    );

    expectSaved(result);
    expect(new TextDecoder().decode(files.get(fileKey(path)))).toBe("灯\n翠\n");
    expect(new TextDecoder().decode(savedBytes)).toBe("灯\n翠\n");
  });

  test("混在したCRLF・LF・CRを無変更箇所では元のバイト列のまま残す", async () => {
    const originalBytes = utf8("甲\r\n乙\n丙\r丁");
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);

    const result = await writeTextFilePreservingFormat(
      path,
      "甲\n乙改\n丙\n丁",
      original,
      original.hash
    );

    expectSaved(result);
    expect(files.get(fileKey(path))).toEqual(utf8("甲\r\n乙改\n丙\r丁"));
    expect(savedBytes).toEqual(utf8("甲\r\n乙改\n丙\r丁"));
  });

  /**
   * 改行コードを揃える（設計書5.4.2、`features/eolUnify.ts`）。
   *
   * **既定では、`eol` に別の値を渡しても改行は変わらない。** 変わらなかった
   * ところは元のバイトをそのまま置く決まりで、改行のバイトもそこに含まれる。
   * 「揃える」操作だけが `rewriteEol` を立てて通る。
   */
  describe("改行コードだけを揃える", () => {
    test("既定では、渡したeolでは改行が変わらない", async () => {
      // **この決まりを当てにして「揃える」を書くと、黙って何も起きない。**
      // 実際にそう書きかけたので、振る舞いをここで固定する
      const originalBytes = utf8("灯\r\n澪\r\n");
      const original = decodeBytes(originalBytes);
      files.set(fileKey(path), originalBytes);

      const result = await writeTextFilePreservingFormat(
        path,
        original.text,
        { ...original, eol: "\n" },
        original.hash
      );

      expectSaved(result);
      expect(files.get(fileKey(path))).toEqual(originalBytes);
    });

    test("rewriteEolを立てると、本文はそのままで改行だけが変わる", async () => {
      const originalBytes = utf8("灯\r\n澪\r\n");
      const original = decodeBytes(originalBytes);
      files.set(fileKey(path), originalBytes);

      const result = await writeTextFilePreservingFormat(
        path,
        original.text,
        { ...original, eol: "\n" },
        original.hash,
        { rewriteEol: true }
      );

      expectSaved(result);
      expect(files.get(fileKey(path))).toEqual(utf8("灯\n澪\n"));
      // **本文は1文字も変わらない**（読み直した本文が元と同じ）
      expect(decodeBytes(files.get(fileKey(path))!).text).toBe(original.text);
    });

    test("Shift_JISのまま、改行だけを揃える", async () => {
      // iconv は Buffer を返す。比較のためにUint8Arrayへ揃える
      const originalBytes = new Uint8Array(shiftJis("灯\r\n澪\r\n"));
      const original = decodeBytes(originalBytes);
      files.set(fileKey(path), originalBytes);

      const result = await writeTextFilePreservingFormat(
        path,
        original.text,
        { ...original, eol: "\n" },
        original.hash,
        { rewriteEol: true }
      );

      expectSaved(result);
      expect(files.get(fileKey(path))).toEqual(
        new Uint8Array(shiftJis("灯\n澪\n"))
      );
    });

    test("非正規のCP932バイトも、そのまま残る", async () => {
      // 全文を変換し直すと、同じ文字へ復号される別の符号へ正規化されて
      // しまう。**改行以外のバイトには触らない**ことを固定する
      const special = new Uint8Array([0xee, 0xe0]);
      const originalBytes = new Uint8Array([
        ...special,
        0x0d,
        0x0a,
        ...shiftJis("末尾"),
        0x0d,
        0x0a,
      ]);
      const original = decodeBytes(originalBytes);
      files.set(fileKey(path), originalBytes);

      const result = await writeTextFilePreservingFormat(
        path,
        original.text,
        { ...original, eol: "\n" },
        original.hash,
        { rewriteEol: true }
      );

      expectSaved(result);
      expect(files.get(fileKey(path))).toEqual(
        new Uint8Array([...special, 0x0a, ...shiftJis("末尾"), 0x0a])
      );
    });

    test("BOMは残り、末尾改行の無さも保たれる", async () => {
      const originalBytes = bom(utf8("灯\r\n澪"));
      const original = decodeBytes(originalBytes);
      files.set(fileKey(path), originalBytes);

      const result = await writeTextFilePreservingFormat(
        path,
        original.text,
        { ...original, eol: "\n" },
        original.hash,
        { rewriteEol: true }
      );

      expectSaved(result);
      expect(files.get(fileKey(path))).toEqual(bom(utf8("灯\n澪")));
    });

    test("混ざった改行も、まとめて揃う", async () => {
      const originalBytes = utf8("甲\r\n乙\n丙\r丁");
      const original = decodeBytes(originalBytes);
      files.set(fileKey(path), originalBytes);

      const result = await writeTextFilePreservingFormat(
        path,
        original.text,
        { ...original, eol: "\r\n" },
        original.hash,
        { rewriteEol: true }
      );

      expectSaved(result);
      expect(files.get(fileKey(path))).toEqual(utf8("甲\r\n乙\r\n丙\r\n丁"));
    });
  });

  test.each([
    ["NEC選定IBM拡張文字", [0xee, 0xe0]],
    ["NEC特殊文字", [0x87, 0x90]],
    ["IBM拡張文字", [0xed, 0x40]],
  ])("無変更のCP932 %s (%s) を元のバイト列のまま保存する", async (_label, raw) => {
    const special = new Uint8Array(raw);
    const suffix = shiftJis("\r\n末尾");
    const originalBytes = new Uint8Array(special.length + suffix.length);
    originalBytes.set(special);
    originalBytes.set(suffix, special.length);
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);

    const result = await writeTextFilePreservingFormat(
      path,
      original.text,
      original,
      original.hash
    );

    expectSaved(result);
    expect(files.get(fileKey(path))).toEqual(originalBytes);
    expect(savedBytes).toEqual(originalBytes);
  });

  test("CP932の小さな編集は変更文字のバイトだけを差し替える", async () => {
    const prefix = new Uint8Array([0xee, 0xe0, 0x0d, 0x0a]);
    const editable = shiftJis("旧");
    const suffix = new Uint8Array([0x0a, 0x87, 0x90, 0x0d, 0xed, 0x40]);
    const originalBytes = new Uint8Array(prefix.length + editable.length + suffix.length);
    originalBytes.set(prefix);
    originalBytes.set(editable, prefix.length);
    originalBytes.set(suffix, prefix.length + editable.length);
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);

    const result = await writeTextFilePreservingFormat(
      path,
      original.text.replace("旧", "新"),
      original,
      original.hash
    );
    const changed = shiftJis("新");
    const expected = new Uint8Array(prefix.length + changed.length + suffix.length);
    expected.set(prefix);
    expected.set(changed, prefix.length);
    expected.set(suffix, prefix.length + changed.length);

    expectSaved(result);
    expect(files.get(fileKey(path))).toEqual(expected);
    expect(savedBytes).toEqual(expected);
  });

  test("大きな本文の一点編集でも周囲の非正規CP932バイトを保持する", async () => {
    const repeated = Array.from({ length: 20_000 }, () => [0xee, 0xe0, 0x0a]).flat();
    const originalBytes = new Uint8Array([...repeated, ...shiftJis("旧"), ...repeated]);
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);

    const result = await writeTextFilePreservingFormat(
      path,
      original.text.replace("旧", "新"),
      original,
      original.hash
    );

    expectSaved(result);
    expect(savedBytes?.slice(0, repeated.length)).toEqual(originalBytes.slice(0, repeated.length));
    expect(savedBytes?.slice(-repeated.length)).toEqual(originalBytes.slice(-repeated.length));
  });

  test.each([
    ["ハッシュ不一致", "modified_externally"],
    ["未保存バッファ", "unsaved_changes"],
    ["現在の競合マーカー", "conflict_markers"],
    ["出力の競合マーカー", "conflict_markers"],
    ["Shift_JIS不能文字", "encoding_error"],
  ])("%sでは元ファイルへ書かない", async (label, reason) => {
    expect(await runGuardCase(label)).toMatchObject({ ok: false, reason });
    expect(rename).not.toHaveBeenCalled();
  });

  test("Shift_JIS の原稿へ「〜」（Mac の日本語入力）を書き戻せる。～（81 60）で書き、ほかのバイトは元のまま", async () => {
    const originalBytes = shiftJis("灯\r\n澪\r\n");
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);

    const result = await writeTextFilePreservingFormat(path, "灯〜\n澪\n", original, original.hash);

    expectSaved(result);
    expect(Array.from(savedBytes ?? [])).toEqual(Array.from(shiftJis("灯～\r\n澪\r\n")));
  });

  test("Shift_JIS で書けない字（絵文字）で止めるときは、行と前後を detail に入れる", async () => {
    const original = decodeBytes(shiftJis("灯\n澪\n"));
    files.set(fileKey(path), shiftJis("灯\n澪\n"));

    const result = await writeTextFilePreservingFormat(path, "灯\n澪と\u{1f600}\n", original, original.hash);

    expect(result).toMatchObject({ ok: false, reason: "encoding_error" });
    expect(result.ok ? "" : result.detail).toContain("2行目「澪と\u{1f600}」");
    expect(rename).not.toHaveBeenCalled();
  });

  test("新しく作る Shift_JIS のファイルも、同じ表で置き換える", () => {
    const bytes = encodeForNewFile("灯〜—", { encoding: "shift_jis", eol: "\r\n", hasTrailingNewline: true });
    expect(Array.from(bytes ?? [])).toEqual(Array.from(shiftJis("灯～―\r\n")));
  });

  test("ハッシュなしの保存要求では元ファイルへ書かない", async () => {
    const original = decodeBytes(shiftJis("灯\n澪\n"));
    files.set(fileKey(path), shiftJis("灯\n澪\n"));

    const result = await writeTextFilePreservingFormat(
      path,
      original.text,
      original,
      undefined as never
    );

    expect(result).toEqual({ ok: false, reason: "modified_externally" });
    expect(rename).not.toHaveBeenCalled();
  });

  test("ドライブ文字の大文字小文字が違う未保存バッファでは元ファイルへ書かない", async () => {
    const original = decodeBytes(shiftJis("灯\n澪\n"));
    files.set(fileKey(path), shiftJis("灯\n澪\n"));
    workspace.textDocuments = [{
      uri: Uri.file(path),
      isDirty: true,
      getText: () => "灯\n澪\n",
    }];

    const result = await writeTextFilePreservingFormat(
      path,
      original.text,
      original,
      original.hash
    );

    expect(result).toEqual({ ok: false, reason: "unsaved_changes" });
    expect(rename).not.toHaveBeenCalled();
  });

  test("退避後に何者かが同じ場所へ書き込んでいたら、外部の内容を上書きも削除もしない", async () => {
    // 控えを写して元を消したあと、新しい内容を配置する直前に
    // 何者かが同じパスへ直接書き込んだ状況を再現する（控えを写している間の
    // 書き込みは、消す直前の照らし直しが先に止める。下の「控えを写している間」）
    const originalBytes = utf8("灯\n澪\n");
    const changedByAuthor = utf8("灯\n碧\n");
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);
    workspace.fs.writeFile = vi.fn(
      async (uri: { fsPath: string }, bytes: Uint8Array) => {
        files.set(fileKey(uri.fsPath), bytes);
        if (uri.fsPath.includes(".novelai-recovery")) return;
        files.set(fileKey(path), changedByAuthor);
      }
    );

    const result = await writeTextFilePreservingFormat(
      path,
      "灯\n翠\n",
      original,
      original.hash
    );

    expect(result).toMatchObject({
      ok: false,
      reason: "path_conflict",
      recoveryPaths: expect.arrayContaining([expect.stringContaining(".bak")]),
    });
    // 何者かが直接書き込んだ内容は上書きされない
    expect(files.get(fileKey(path))).toEqual(changedByAuthor);
    // 退避しておいた元の原稿も、回復先でそのまま読める
    const recoveryPath = result.ok ? undefined : result.recoveryPaths?.[0];
    expect(recoveryPath).toBeDefined();
    expect(files.get(fileKey(recoveryPath as string))).toEqual(originalBytes);
  });

  test("消したあとに新しい中身を作れなければ、前の原稿を元の場所へ戻す", async () => {
    // 1手の入れ替えが使えない場所（ブラウザ版など）で、作るほうだけが失敗した形
    const originalBytes = utf8("灯\n澪\n");
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);
    let failed = false;
    workspace.fs.writeFile = vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
      if (!files.has(fileKey(path)) && !failed && !uri.fsPath.includes(".novelai-recovery")) {
        failed = true;
        throw new Error("空きがありません");
      }
      files.set(fileKey(uri.fsPath), bytes);
    });

    const result = await writeTextFilePreservingFormat(path, "灯\n翠\n", original, original.hash);

    expect(failed).toBe(true);
    expect(result).toMatchObject({ ok: false, reason: "path_conflict", detail: expect.stringContaining("原稿は元のままです") });
    expect(files.get(fileKey(path))).toEqual(originalBytes);
  });

  test("回復先ディレクトリを準備できなければ、原稿へは触れずに理由を返す", async () => {
    const originalBytes = utf8("灯\n澪\n");
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);
    workspace.fs.createDirectory = vi.fn(async () => {
      throw new FileSystemError("denied", "NoPermissions");
    });

    const result = await writeTextFilePreservingFormat(
      path,
      "灯\n翠\n",
      original,
      original.hash
    );

    expect(result).toMatchObject({
      ok: false,
      reason: "path_conflict",
      detail: expect.stringContaining("回復先"),
    });
    // 回復先すら準備できない場合、原稿には一切触れていない
    expect(rename).not.toHaveBeenCalled();
    expect(files.get(fileKey(path))).toEqual(originalBytes);
  });

  test("保存対象が消えている場合は外部変更として扱う", async () => {
    const original = decodeBytes(utf8("灯\n澪\n"));

    const result = await writeTextFilePreservingFormat(
      path,
      original.text,
      original,
      original.hash
    );

    expect(result).toEqual({ ok: false, reason: "modified_externally" });
    expect(rename).not.toHaveBeenCalled();
  });

  /*
    控えを写しているあいだ（退避の直前の照合のあと、元を消すまで）に外で書かれた字は、
    控えにも新しい中身にも無い。消す直前にもう一度照らさないと、どこにも残らない（設計書5.4）
  */
  test("控えを写している間に外で書き換わったら、消さずに止める", async () => {
    const original = decodeBytes(utf8("灯\n澪\n"));
    files.set(fileKey(path), utf8("灯\n澪\n"));
    const outside = utf8("灯\n澪\n外で足した一行\n");
    workspace.fs.writeFile = vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
      await writeFileBase(uri, bytes);
      if (uri.fsPath.includes(".novelai-recovery")) files.set(fileKey(path), outside);
    });

    const result = await writeTextFilePreservingFormat(path, "灯\n翠\n", original, original.hash);

    expect(result).toEqual({ ok: false, reason: "modified_externally" });
    expect(files.get(fileKey(path))).toEqual(outside);
  });

  test("控えを写している間に作者が打ち始めたら、消さずに止める", async () => {
    const bytes = utf8("灯\n澪\n");
    const original = decodeBytes(bytes);
    files.set(fileKey(path), bytes);
    workspace.fs.writeFile = vi.fn(async (uri: { fsPath: string }, written: Uint8Array) => {
      await writeFileBase(uri, written);
      if (uri.fsPath.includes(".novelai-recovery")) {
        workspace.textDocuments = [{ uri: Uri.file(path), isDirty: true, getText: () => "灯\n澪\nあ" }] as never;
      }
    });

    const result = await writeTextFilePreservingFormat(path, "灯\n翠\n", original, original.hash);

    expect(result).toEqual({ ok: false, reason: "unsaved_changes" });
    expect(files.get(fileKey(path))).toEqual(bytes);
  });

  test("控えを写している間に元が読めなくなったら、作り直さずに止める", async () => {
    const original = decodeBytes(utf8("灯\n澪\n"));
    files.set(fileKey(path), utf8("灯\n澪\n"));
    workspace.fs.writeFile = vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
      await writeFileBase(uri, bytes);
      if (uri.fsPath.includes(".novelai-recovery")) files.delete(fileKey(path));
    });

    const result = await writeTextFilePreservingFormat(path, "灯\n翠\n", original, original.hash);

    expect(result).toEqual({ ok: false, reason: "modified_externally" });
    // 外で消された・動かされた原稿を、元の場所に作り直さない
    expect(files.has(fileKey(path))).toBe(false);
  });

  test("新しい内容の配置で想定外のエラーが起きても、原稿は回復先で失われない", async () => {
    const originalBytes = utf8("灯\n澪\n");
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);
    // 回復先へのコピーは通し、元のパスへの書き戻し（配置）だけを失敗させる
    const baseWriteFile = writeFileBase;
    workspace.fs.writeFile = vi.fn(
      async (uri: { fsPath: string }, bytes: Uint8Array) => {
        if (uri.fsPath.includes(".novelai-recovery")) {
          return baseWriteFile(uri, bytes);
        }
        throw new Error("write failed");
      }
    );

    const result = await writeTextFilePreservingFormat(
      path,
      original.text,
      original,
      original.hash
    );

    expect(result).toMatchObject({
      ok: false,
      reason: "path_conflict",
      detail: expect.stringContaining("write failed"),
      recoveryPaths: expect.arrayContaining([expect.stringContaining(".bak")]),
    });
    const recoveryPath = result.ok ? undefined : result.recoveryPaths?.[0];
    expect(recoveryPath).toBeDefined();
    expect(files.get(fileKey(recoveryPath as string))).toEqual(originalBytes);
  });

  test("文字列ハッシュは既知のSHA-256値を返す", () => {
    expect(hashText("灯")).toBe(
      "28656d470286ce04758c3e218418bfa33ccbe2c5d24fb6bbfbc981044ec2c3cc"
    );
  });

  test("現在ファイルのハッシュを返し読めない場合は未取得にする", async () => {
    files.set(fileKey(path), utf8("灯"));

    await expect(currentFileHash(path)).resolves.toBe(
      "28656d470286ce04758c3e218418bfa33ccbe2c5d24fb6bbfbc981044ec2c3cc"
    );
    await expect(currentFileHash("C:\\novels\\missing.txt")).resolves.toBeUndefined();
  });

  test("開いている文書の未保存本文を返し閉じた文書は未取得にする", () => {
    workspace.textDocuments = [{
      uri: Uri.file(path),
      isDirty: true,
      getText: () => "執筆中の本文",
    }];

    expect(getOpenDocumentText(path)).toBe("執筆中の本文");
    expect(getOpenDocumentText("C:\\novels\\missing.txt")).toBeUndefined();
  });

  async function runGuardCase(label: string) {
    const original = decodeBytes(shiftJis("灯\n澪\n"));
    files.set(fileKey(path), shiftJis("灯\n澪\n"));

    switch (label) {
      case "ハッシュ不一致":
        files.set(fileKey(path), shiftJis("灯\n碧\n"));
        return writeTextFilePreservingFormat(path, original.text, original, original.hash);
      case "未保存バッファ":
        workspace.textDocuments = [{
          uri: { fsPath: path },
          isDirty: true,
          getText: () => "灯\n澪\n",
        }];
        return writeTextFilePreservingFormat(path, original.text, original, original.hash);
      case "現在の競合マーカー":
        files.set(fileKey(path), utf8("<<<<<<< HEAD\n灯\n=======\n澪\n>>>>>>> origin/main\n"));
        return writeTextFilePreservingFormat(path, original.text, original, original.hash);
      case "出力の競合マーカー":
        return writeTextFilePreservingFormat(
          path,
          "<<<<<<< HEAD\n灯\n=======\n澪\n>>>>>>> origin/main\n",
          original,
          original.hash
        );
      case "Shift_JIS不能文字":
        return writeTextFilePreservingFormat(path, "灯😀\n澪\n", original, original.hash);
      default:
        throw new Error(`未対応のテストケースです: ${label}`);
    }
  }

  /**
   * 退避先を成功時にも返す（設計書6.12.5）。
   *
   * この関数は「削除→作り直し」で書くので、VS Codeの取り消し履歴に載らず
   * Ctrl+Z では戻せない。呼び出し側が「元に戻す」を出せるように、
   * 書き換える前の本文を置いた場所を返す。
   */
  test("書けたら、書き換える前の本文の退避先を返す", async () => {
    const originalBytes = utf8("灯\n澪\n");
    const original = decodeBytes(originalBytes);
    files.set(fileKey(path), originalBytes);

    const result = await writeTextFilePreservingFormat(
      path,
      "灯\n翠\n",
      original,
      original.hash
    );

    expect(result.ok).toBe(true);
    const recoveryPath = result.ok ? result.recoveryPath : undefined;
    expect(recoveryPath).toBeDefined();
    // 退避先が実在し、中身が書き換える前の本文と一致すること
    expect(files.get(fileKey(recoveryPath!))).toEqual(originalBytes);
    // 正規の場所には新しい本文が入っている
    expect(new TextDecoder().decode(files.get(fileKey(path))!)).toBe("灯\n翠\n");
  });

  /**
   * 競合の印の入った本文を、残すと決めた文へ置き換える（残す文を選ぶ画面。設計書5.5.4）。
   * 守りは本文の書き戻しと同じ。違うのは「今の中身に印があっても止めない」ことだけ。
   */
  /**
   * 控えは1つの原稿につき5世代。同じ中身の控えが増えると、そこにしか無い前の文が枠から押し出される（2026-12-24）
   */
  describe("いちばん新しい控えと中身が同じなら、もう1つは写さない", () => {
    const at = (time: number, text: string): string => {
      const key = [...files.keys()].find((one) => one.includes(".novelai-recovery"));
      if (!key) throw new Error("控えの名前の形が分からない");
      const name = key.replace(/-\d{13}-/, `-${String(time).padStart(13, "0")}-`);
      files.set(name, utf8(text));
      return name;
    };
    const kept = (): string[] =>
      [...files].filter(([name]) => name.includes(".novelai-recovery")).map(([, bytes]) => new TextDecoder().decode(bytes));
    const write = (text: string) => {
      const now = decodeBytes(files.get(fileKey(path))!);
      return writeTextFilePreservingFormat(path, text, now, now.hash);
    };
    const TOLD = "そこにしか無い文\n";

    test("書き換えて元へ戻すのを何度くり返しても、前からあった控えを押し出さない", async () => {
      files.set(fileKey(path), utf8(TOLD));
      await write("いまの文\n");
      for (let index = 0; index < 6; index += 1) {
        const result = await write(`提案 ${index}\n`);
        // 写さなかった回も、書き換える前の本文がある控えの場所を返す（「元に戻す」が使う）
        expect(result.ok && files.get(fileKey(result.recoveryPath!))).toEqual(utf8("いまの文\n"));
        files.set(fileKey(path), utf8("いまの文\n"));
      }
      expect(kept().sort()).toEqual([TOLD, "いまの文\n"].sort());
    });

    test("同じ中身の控えがあっても、それより新しい別の中身の控えがあれば写す", async () => {
      files.set(fileKey(path), utf8("一\n"));
      await write("二\n");
      await write("一\n");
      await write("三\n");
      expect(kept().sort()).toEqual(["一\n", "一\n", "二\n"].sort());
    });

    test("いちばん新しい控えを読めなければ、今までどおり写す", async () => {
      files.set(fileKey(path), utf8("いまの文\n"));
      await write("提案\n");
      const [before] = [...files.keys()].filter((name) => name.includes(".novelai-recovery"));
      files.set(fileKey(path), utf8("いまの文\n"));
      const read = workspace.fs.readFile as unknown as (uri: { fsPath: string }) => Promise<Uint8Array>;
      workspace.fs.readFile = vi.fn(async (uri: { fsPath: string }) => {
        if (fileKey(uri.fsPath) === before) throw new Error("使用中です");
        return read(uri);
      });
      const result = await write("提案\n");
      expect(result.ok && fileKey(result.recoveryPath!)).not.toBe(before);
      expect(kept()).toEqual(["いまの文\n", "いまの文\n"]);
    });

    test("写さなかった回に書けずに止まっても、前からあった控えを片づけない", async () => {
      files.set(fileKey(path), utf8("いまの文\n"));
      await write("提案\n");
      files.set(fileKey(path), utf8("いまの文\n"));
      // 控えを確かめたあと、置き換える直前に作者が打ち始める
      const read = workspace.fs.readFile as unknown as (uri: { fsPath: string }) => Promise<Uint8Array>;
      workspace.fs.readFile = vi.fn(async (uri: { fsPath: string }) => {
        if (uri.fsPath.includes(".novelai-recovery")) {
          workspace.textDocuments = [{ isDirty: true, uri: { scheme: "file", fsPath: path }, getText: () => "打ちかけ" }] as never;
        }
        return read(uri);
      });
      expect(await write("提案\n")).toMatchObject({ ok: false, reason: "unsaved_changes" });
      expect(kept()).toEqual(["いまの文\n"]);
    });

    test("パソコンの時計が戻っていても、いま写した控えを、世代の整理で消さない", async () => {
      files.set(fileKey(path), utf8("古い文\n"));
      await write("いまの文\n");
      for (let index = 0; index < 5; index += 1) at(Date.now() + 86_400_000 + index, `時計が進んでいたころの控え ${index}\n`);
      await write("提案\n");
      expect(kept()).toContain("いまの文\n");
    });
  });

  describe("残すと決めた文へ置き換える", () => {
    const marked = "一行目\r\n<<<<<<< HEAD\r\n手元。\r\n=======\r\nもう1台。\r\n>>>>>>> origin/main\r\n三行目";
    const chosen = shiftJis("一行目\r\n手元。\r\n三行目");

    test("渡したバイトのまま置き、2台の文が両方入った前の中身は控えに残す", async () => {
      const before = shiftJis(marked);
      files.set(fileKey(path), before);

      const result = await settleConflictedText(path, chosen, currentHashOf(before));

      expectSaved(result);
      expect(files.get(fileKey(path))).toEqual(chosen);
      const recoveryPath = result.ok ? result.recoveryPath : undefined;
      expect(files.get(fileKey(recoveryPath!))).toEqual(before);
    });

    test.each(["<<<<<<< HEAD", ">>>>>>> origin/main"])("残す文に印の行（%s）が残っていたら書かない", async (line) => {
      const before = utf8(marked);
      files.set(fileKey(path), before);

      const result = await settleConflictedText(path, utf8(`一行目\n${line}\n三行目`), currentHashOf(before));

      expect(result).toEqual({ ok: false, reason: "conflict_markers" });
      expect(files.get(fileKey(path))).toEqual(before);
    });

    test("「=======」だけの行は作者の飾りのことがあるので、残っていても書く", async () => {
      const before = utf8(marked);
      files.set(fileKey(path), before);
      const text = utf8("第二章\n=======\n本文。\n");

      expectSaved(await settleConflictedText(path, text, currentHashOf(before)));
      expect(files.get(fileKey(path))).toEqual(text);
    });

    test("並べたあとに外で書き換わっていたら書かない。無くなっていても書かない", async () => {
      const shown = currentHashOf(utf8(marked));
      const now = utf8(`${marked}\r\n選んでいる間に書いた。`);
      files.set(fileKey(path), now);
      expect(await settleConflictedText(path, chosen, shown)).toEqual({ ok: false, reason: "modified_externally" });
      expect(files.get(fileKey(path))).toEqual(now);

      files.delete(fileKey(path));
      expect(await settleConflictedText(path, chosen, shown)).toEqual({ ok: false, reason: "modified_externally" });
      expect(files.has(fileKey(path))).toBe(false);
    });

    test("エディターに保存していない書き換えがあれば書かない", async () => {
      const before = utf8(marked);
      files.set(fileKey(path), before);
      workspace.textDocuments = [{ uri: Uri.file(path), isDirty: true, getText: () => "書きかけ" }];

      expect(await settleConflictedText(path, chosen, currentHashOf(before))).toEqual({ ok: false, reason: "unsaved_changes" });
      expect(files.get(fileKey(path))).toEqual(before);
    });

    test("控えを写せなければ、原稿に触らない", async () => {
      const before = utf8(marked);
      files.set(fileKey(path), before);
      writeFileBase.mockRejectedValue(new Error("ディスクがいっぱい"));

      expect(await settleConflictedText(path, chosen, currentHashOf(before))).toMatchObject({ ok: false, reason: "path_conflict" });
      expect(files.get(fileKey(path))).toEqual(before);
    });

    function currentHashOf(bytes: Uint8Array): string {
      return decodeBytes(bytes).hash;
    }
  });

  function expectSaved(
    result: Awaited<ReturnType<typeof writeTextFilePreservingFormat>>
  ): void {
    // recoveryPath は毎回変わるので、成功したことだけを見る
    expect(result).toMatchObject({ ok: true });
    // 退避（原稿→回復先）と配置（一時ファイル→原稿のパス）の2回、renameが呼ばれる
    expect(rename).toHaveBeenCalledTimes(2);
  }
});

/**
 * 別ファイルへ書き出すときの符号化。
 *
 * 競合を「両方を残す」で解決したとき、捨てる側の版をこれで書く。
 * **元のファイルと同じ文字コード・改行コードで書く**のが要点で、
 * 片方だけUTF-8/LFになると、あとで見比べるときに全行が変更扱いになる。
 */
describe("別ファイルへ書き出すときの符号化", () => {
  const original = (
    overrides: Partial<{
      encoding: "utf8" | "utf8-bom" | "shift_jis";
      eol: "\n" | "\r\n";
      hasTrailingNewline: boolean;
    }> = {}
  ) => ({
    encoding: "utf8" as const,
    eol: "\n" as const,
    hasTrailingNewline: true,
    ...overrides,
  });

  test("元がShift_JISならShift_JISで書く", () => {
    const bytes = encodeForNewFile("灯は歩いた。\n", original({ encoding: "shift_jis" }));

    expect(bytes).toBeDefined();
    expect(iconv.decode(Buffer.from(bytes!), "shift_jis")).toBe("灯は歩いた。\n");
    // UTF-8で書いていないこと（同じ文字列でもバイト列が違う）
    expect(bytes).not.toEqual(utf8("灯は歩いた。\n"));
  });

  test("元がCRLFならCRLFで書く", () => {
    const bytes = encodeForNewFile("一行目\n二行目\n", original({ eol: "\r\n" }));

    expect(new TextDecoder().decode(bytes!)).toBe("一行目\r\n二行目\r\n");
  });

  test("元にBOMがあればBOMを付ける", () => {
    const bytes = encodeForNewFile("灯\n", original({ encoding: "utf8-bom" }));

    expect(Array.from(bytes!.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes!.slice(3))).toBe("灯\n");
  });

  test("元に末尾改行が無ければ付けない", () => {
    const bytes = encodeForNewFile(
      "灯は歩いた。\n\n",
      original({ hasTrailingNewline: false })
    );

    expect(new TextDecoder().decode(bytes!)).toBe("灯は歩いた。");
  });

  test("元に末尾改行があれば補う", () => {
    const bytes = encodeForNewFile("灯は歩いた。", original());

    expect(new TextDecoder().decode(bytes!)).toBe("灯は歩いた。\n");
  });

  test("入力の改行がCRLFでも、元の改行コードに揃える", () => {
    const bytes = encodeForNewFile("一行目\r\n二行目\r\n", original({ eol: "\n" }));

    expect(new TextDecoder().decode(bytes!)).toBe("一行目\n二行目\n");
  });

  test("Shift_JISで表せない文字があれば書き出さない", () => {
    // 代替文字に置き換えて「保存できた」ことにすると本文が壊れる。
    // 𩸽（サロゲートペア）はShift_JISに無く、似た字の表（sjisFallback.ts）にも無い
    // （𠮟は 0.148.0 から叱へ置き換えて書く）
    const bytes = encodeForNewFile("\u{29e3d}る\n", original({ encoding: "shift_jis" }));

    expect(bytes).toBeUndefined();
  });
});

/**
 * 1ファイルの中で改行コードが混ざっているか（設計書5.4.2）。
 *
 * **`eol` だけでは分からない。** あちらは「最初に見つかった改行」なので、
 * 途中から別の改行になっていても CRLF のファイルに見える。
 */
describe("改行の混在の検出", () => {
  test("CRLFだけなら混在ではない", () => {
    expect(decodeBytes(utf8("灯\r\n澪\r\n")).hasMixedEol).toBe(false);
  });

  test("LFだけなら混在ではない", () => {
    expect(decodeBytes(utf8("灯\n澪\n")).hasMixedEol).toBe(false);
  });

  test("CRLFと裸のLFが両方あれば混在", () => {
    const content = decodeBytes(utf8("灯\r\n澪\n"));

    expect(content.hasMixedEol).toBe(true);
    // **eol の決め方は変えていない**（最初に見つかったもの）
    expect(content.eol).toBe("\r\n");
  });
});

