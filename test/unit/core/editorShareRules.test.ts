import { describe, expect, test } from "vitest";
import {
  editorLockedFiles,
  EDITOR_SHARE_MANIFEST_PATH,
  hasLockedUnder,
  isInsideRecoveryDirectory,
  isLockedFile,
  isRecoveryDirectoryName,
  manifestKey,
  nextShareManifest,
  parseShareManifest,
  shareManifestText,
  splitPreviousManifest,
} from "../../../src/core/editorShareRules";
import { acquireLockEvents, releaseLockEvents } from "../../../src/models/fileLock";
import { jsonlText } from "../../../src/core/jsonlAppend";
import { RECOVERY_DIRECTORY_NAME } from "../../../src/core/atomicWrite";

/**
 * 編集部へ渡す写しに何を入れるかの決まり（設計書5.7.5）を、vscode に触らない core へ移したもの。
 * モバイル版も同じ関数を通してパソコンと同じ写しを作るので、`features/shareWithEditor.ts` の
 * `copyForEditor` にあった判定と同じ答えになることを、今の形の例で押さえる。
 */
describe("鍵の台帳から、編集部が校閲中の話を取り出す", () => {
  const time = new Date("2026-12-08T00:00:00.000Z");
  const text = jsonlText([
    ...acquireLockEvents(["本文/Chapter03.txt", "本文/04.txt"], "kmizu", "editor", "", time),
    ...acquireLockEvents(["本文/05.txt"], "作者", "author", "", time),
    ...releaseLockEvents(["本文/04.txt"], "kmizu", "editor", "", new Map(), time.getTime() + 3_600_000),
  ]);

  test("編集部の鍵だけを、外したものを除いて、小文字・`/` の形で返す", () => {
    expect([...editorLockedFiles(text)]).toEqual(["本文/chapter03.txt"]);
  });

  test("突き合わせは綴りの大小と区切りを問わない", () => {
    const locked = editorLockedFiles(text);
    expect(isLockedFile(locked, "本文\\Chapter03.txt")).toBe(true);
    expect(isLockedFile(locked, "本文/CHAPTER03.TXT")).toBe(true);
    expect(isLockedFile(locked, "本文/05.txt")).toBe(false);
  });

  test("置き換えるフォルダーの中に校閲中の話があるか（名前の頭が同じ別フォルダーは数えない）", () => {
    const locked = editorLockedFiles(text);
    expect(hasLockedUnder(locked, "本文")).toBe(true);
    expect(hasLockedUnder(locked, "設定")).toBe(false);
    expect(hasLockedUnder(new Set(["本文2/01.txt"]), "本文")).toBe(false);
  });

  test("台帳が空・壊れていれば、校閲中の話は無い", () => {
    expect(editorLockedFiles("").size).toBe(0);
    expect(editorLockedFiles("{壊れた行\n").size).toBe(0);
  });
});

describe("写しの印（目録）", () => {
  test("置き場は `.aiwriter/editor-share-manifest.json`", () => {
    expect(EDITOR_SHARE_MANIFEST_PATH).toBe(".aiwriter/editor-share-manifest.json");
  });

  test("書く中身は今の形（2字下げの JSON と末尾の改行。道は `/` 区切り）と1字も違わない", () => {
    expect(shareManifestText(["01.txt", "第一章\\02.txt"])).toBe(
      '{\n  "files": [\n    "01.txt",\n    "第一章/02.txt"\n  ]\n}\n'
    );
    expect(shareManifestText([])).toBe('{\n  "files": []\n}\n');
  });

  test("読むと書いたものに戻る", () => {
    expect(parseShareManifest(shareManifestText(["01.txt", "第一章/02.txt"]))).toEqual([
      "01.txt",
      "第一章/02.txt",
    ]);
  });

  test("無い・読めない・形が違うときは空（何も消さない側へ倒す）", () => {
    expect(parseShareManifest("")).toEqual([]);
    expect(parseShareManifest("{壊れ")).toEqual([]);
    expect(parseShareManifest('{"files":"01.txt"}')).toEqual([]);
    expect(parseShareManifest("null")).toEqual([]);
  });

  test("写しの外を指しうる道は使わない", () => {
    expect(
      parseShareManifest(
        JSON.stringify({
          files: ["01.txt", "../外.txt", "/絶対.txt", "C:/外.txt", "a//b.txt", "", 3, "章/02.txt"],
        })
      )
    ).toEqual(["01.txt", "章/02.txt"]);
  });

  test("manifestKey は区切りだけを `/` に揃える（大小は変えない）", () => {
    expect(manifestKey("第一章\\Ep01.txt")).toBe("第一章/Ep01.txt");
  });
});

describe("前回の目録の扱いと、次の目録", () => {
  const locked = new Set(["03.txt", "章/05.txt"]);
  const previous = ["01.txt", "02.txt", "03.txt", "章/05.txt", "章/06.txt"];
  const rootCopies = ["01.txt", "章/06.txt", "07.txt"];

  test("今回も写すものは触らず、校閲中は残し、ほかは消す（前回の順のまま）", () => {
    expect(splitPreviousManifest(previous, rootCopies, locked)).toEqual({
      remove: ["02.txt"],
      lockedKept: ["03.txt", "章/05.txt"],
    });
  });

  test("区切りの違う綴りでも、今回写すものとして見分ける", () => {
    expect(splitPreviousManifest(["章/06.txt"], ["章\\06.txt"], new Set())).toEqual({
      remove: [],
      lockedKept: [],
    });
  });

  test("次の目録は、今回写したものの後に校閲中で残した前回の分", () => {
    expect(nextShareManifest(rootCopies, previous, locked)).toEqual([
      "01.txt",
      "章/06.txt",
      "07.txt",
      "03.txt",
      "章/05.txt",
    ]);
  });

  test("今の copyForEditor の式（filter で残す）と同じ答え", () => {
    const keep = new Set(rootCopies.map(manifestKey));
    const before = [
      ...rootCopies,
      ...previous.filter((entry) => isLockedFile(locked, entry) && !keep.has(manifestKey(entry))),
    ];
    expect(nextShareManifest(rootCopies, previous, locked)).toEqual(before);
  });
});

describe("回復先は写しに入れない", () => {
  test("名前は書く口（atomicWrite）と同じ", () => {
    expect(isRecoveryDirectoryName(RECOVERY_DIRECTORY_NAME)).toBe(true);
    expect(isRecoveryDirectoryName("本文")).toBe(false);
  });

  test("回復先の中のファイルか（ファイル名そのものは数えない）", () => {
    expect(isInsideRecoveryDirectory(`本文/${RECOVERY_DIRECTORY_NAME}/01.txt.1`)).toBe(true);
    expect(isInsideRecoveryDirectory(`本文\\${RECOVERY_DIRECTORY_NAME}\\01.txt.1`)).toBe(true);
    expect(isInsideRecoveryDirectory("本文/01.txt")).toBe(false);
    expect(isInsideRecoveryDirectory(RECOVERY_DIRECTORY_NAME)).toBe(false);
  });
});
