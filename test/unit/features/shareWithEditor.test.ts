import * as fsp from "node:fs/promises";
import * as nodePath from "node:path";
import * as os from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileSystemError, FileType, workspace } from "../support/vscodeStub";
import { copyForEditor } from "../../../src/features/shareWithEditor";
import { isNestedLocation, isSameLocation } from "../../../src/core/locationCompare";
import { RECOVERY_DIRECTORY_NAME } from "../../../src/core/atomicWrite";
import { workPaths } from "../../../src/core/workRegistry";
import { resolveManuscriptDir } from "../../../src/core/manuscriptFolder";
import type { WorkConfig, WorkEntry } from "../../../src/models/types";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * 編集部へ渡す（設計書5.6.11）。
 *
 * 確かめるのは2つ。
 *
 * - **渡す中身**：回復用の退避やキャッシュが編集部の手元へ行かないこと。
 *   直す前の版が5世代ぶん一緒に行くと、どれが今の原稿か分からなくなる
 * - **置き場の判定**：作品フォルダーの中を選ばれたら断ること。すり抜けると
 *   入れ子のリポジトリができ、書庫の側へ巻き込まれる
 */

describe("編集用フォルダーの置き場の判定", () => {
  const work = "C:\\Novels\\氷の街";

  test("作品フォルダーの中は入れ子", () => {
    expect(isNestedLocation("C:\\Novels\\氷の街\\編集用", work)).toBe(true);
  });

  test("作品フォルダーそのものも断る", () => {
    // そこへ置けば、作品フォルダー自身が編集用リポジトリになる
    expect(isNestedLocation(work, work)).toBe(true);
  });

  test("区切りが円記号でも斜線でも同じに見る", () => {
    expect(isNestedLocation("C:/Novels/氷の街/編集用", work)).toBe(true);
  });

  test("名前の前半が同じだけなら入れ子ではない", () => {
    // 区切りを足さずに前方一致で見ると、「いじめ」の中に
    // 「いじめられっ子」が入っていることになる
    expect(isNestedLocation("C:\\Novels\\いじめられっ子", "C:\\Novels\\いじめ")).toBe(
      false
    );
  });

  test("隣に置くのは入れ子ではない", () => {
    expect(isNestedLocation("C:\\Novels\\氷の街-編集用", work)).toBe(false);
  });

  test.skipIf(process.platform !== "win32")(
    "大文字小文字が違うだけの道も断る（Windows）",
    () => {
      // 置き場は作者がダイアログで選ぶので、登録時の `folderPath` と
      // 綴りだけが違う道になりうる。Windowsでは同じフォルダーである
      expect(isNestedLocation("c:\\novels\\氷の街\\編集用", work)).toBe(true);
      expect(isSameLocation("c:\\NOVELS\\氷の街", work)).toBe(true);
    }
  );
});

describe("copyForEditor", () => {
  let root = "";
  let destination = "";

  const work = (): WorkEntry => ({
    id: "work_test",
    title: "氷の街",
    folderPath: root,
    registeredAt: "2026-09-11T00:00:00.000Z",
  });

  /** 作品フォルダーの中にファイルを1つ作る */
  const put = async (relative: string, text: string): Promise<void> => {
    const target = nodePath.join(root, relative);
    await fsp.mkdir(nodePath.dirname(target), { recursive: true });
    await fsp.writeFile(target, text, "utf8");
  };

  /** 編集用フォルダーの中に在るか */
  const copied = async (relative: string): Promise<boolean> => {
    try {
      await fsp.stat(nodePath.join(destination, relative));
      return true;
    } catch {
      return false;
    }
  };

  const readCopied = (relative: string): Promise<string> =>
    fsp.readFile(nodePath.join(destination, relative), "utf8");

  const share = () =>
    copyForEditor(workPaths(work()), destination, undefined, undefined);

  beforeEach(async () => {
    // **本物のファイルシステムで走らせる。** 写しはフォルダーごと
    // （`copy` の recursive）なので、作り物の記憶上の円盤では
    // 本番と違う写り方をしてしまう
    const base = await fsp.mkdtemp(nodePath.join(os.tmpdir(), "novelai-share-"));
    root = nodePath.join(base, "氷の街");
    destination = nodePath.join(base, "氷の街-編集用");
    await fsp.mkdir(root, { recursive: true });

    workspace.fs = {
      createDirectory: async (uri: { fsPath: string }) => {
        await fsp.mkdir(uri.fsPath, { recursive: true });
      },
      stat: async (uri: { fsPath: string }) => {
        const stat = await fsp.stat(uri.fsPath);
        return {
          type: stat.isDirectory() ? FileType.Directory : FileType.File,
          size: stat.size,
        };
      },
      readFile: async (uri: { fsPath: string }) =>
        new Uint8Array(await fsp.readFile(uri.fsPath)),
      writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
        await fsp.mkdir(nodePath.dirname(uri.fsPath), { recursive: true });
        await fsp.writeFile(uri.fsPath, bytes);
      },
      readDirectory: async (uri: { fsPath: string }) => {
        const entries = await fsp.readdir(uri.fsPath, { withFileTypes: true });
        return entries.map((entry) => [
          entry.name,
          entry.isDirectory() ? FileType.Directory : FileType.File,
        ]);
      },
      delete: async (
        uri: { fsPath: string },
        options?: { recursive?: boolean }
      ) => {
        await fsp.rm(uri.fsPath, {
          recursive: options?.recursive ?? false,
          force: true,
        });
      },
      copy: async (source: { fsPath: string }, target: { fsPath: string }) => {
        await fsp.cp(source.fsPath, target.fsPath, {
          recursive: true,
          force: true,
        });
      },
    } as unknown as typeof workspace.fs;
  });

  afterEach(async () => {
    workspace.fs = {} as typeof workspace.fs;
    try {
      await removeTempFolderAsync(nodePath.dirname(root));
    } catch {
      // 消せなくてもテストの結果には関わらない（一時フォルダーである）
    }
  });

  test("回復用の退避は、写したあとに消えている", async () => {
    await put(nodePath.join("本文", "001.txt"), "ゆき");
    await put(nodePath.join("設定", "characters", "chr_001.json"), "{}");
    // 退避は元のファイルと同じ階層にできる。本文の下にも設定の下にもできる
    await put(
      nodePath.join("設定", RECOVERY_DIRECTORY_NAME, "old.json"),
      "{}"
    );
    await put(
      nodePath.join("設定", "characters", RECOVERY_DIRECTORY_NAME, "old.json"),
      "{}"
    );
    await put(
      nodePath.join("本文", RECOVERY_DIRECTORY_NAME, "001.txt.bak"),
      "まえの版"
    );

    await share();

    expect(await copied(nodePath.join("本文", "001.txt"))).toBe(true);
    expect(await copied(nodePath.join("設定", "characters", "chr_001.json"))).toBe(
      true
    );
    expect(await copied(nodePath.join("設定", RECOVERY_DIRECTORY_NAME))).toBe(
      false
    );
    expect(
      await copied(
        nodePath.join("設定", "characters", RECOVERY_DIRECTORY_NAME)
      )
    ).toBe(false);
    expect(await copied(nodePath.join("本文", RECOVERY_DIRECTORY_NAME))).toBe(
      false
    );
  });

  test("キャッシュとログは写らない。設定ファイルは写る", async () => {
    await put(nodePath.join("本文", "001.txt"), "ゆき");
    await put(nodePath.join(".aiwriter", "config.json"), '{"manuscriptDir":"本文"}');
    await put(nodePath.join(".aiwriter", "cache", "chunks.json"), "[]");
    await put(nodePath.join(".aiwriter", "logs", "failure.log"), "だめ");

    await share();

    expect(await copied(nodePath.join(".aiwriter", "config.json"))).toBe(true);
    expect(await copied(nodePath.join(".aiwriter", "cache"))).toBe(false);
    expect(await copied(nodePath.join(".aiwriter", "logs"))).toBe(false);
  });

  test("作品側で消した話は、送り直すと編集用からも消える", async () => {
    await put(nodePath.join("本文", "001.txt"), "いち");
    await put(nodePath.join("本文", "002.txt"), "に");
    await share();
    expect(await copied(nodePath.join("本文", "002.txt"))).toBe(true);

    await fsp.rm(nodePath.join(root, "本文", "002.txt"));
    await share();

    expect(await copied(nodePath.join("本文", "001.txt"))).toBe(true);
    // 無い話が残り続けると、編集部は消えた話を校閲することになる
    expect(await copied(nodePath.join("本文", "002.txt"))).toBe(false);
  });

  test("編集部の提案は、送り直しても消えない", async () => {
    const proposals = nodePath.join(".aiwriter", "proposals", "proposals.jsonl");
    await put(nodePath.join("本文", "001.txt"), "いち");
    await put(proposals, `${JSON.stringify({ kind: "proposal", id: "a" })}\n`);
    await share();

    // 編集部が1件足した状態を作る
    await fsp.appendFile(
      nodePath.join(destination, proposals),
      `${JSON.stringify({ kind: "proposal", id: "b" })}\n`,
      "utf8"
    );

    await share();

    const merged = await readCopied(proposals);
    expect(merged).toContain('"id":"a"');
    expect(merged).toContain('"id":"b"');
  });

  /**
   * フォルダーの中身を「道 → バイト列」の控えにする。
   *
   * **バイトで見る。** 文字として読み直すと、文字コードや改行の違いが
   * 消えてしまい、「そのまま写った」を確かめたことにならない。
   */
  const snapshot = async (dir: string): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    const walk = async (current: string, prefix: string): Promise<void> => {
      const entries = await fsp.readdir(current, { withFileTypes: true });
      for (const entry of entries) {
        const relative = prefix ? nodePath.join(prefix, entry.name) : entry.name;
        const full = nodePath.join(current, entry.name);
        if (entry.isDirectory()) await walk(full, relative);
        else out.set(relative, (await fsp.readFile(full)).toString("base64"));
      }
    };
    await walk(dir, "");
    return out;
  };

  /**
   * **読めないものがあれば、写しを消す前に止める**（2026-12-24）。前は先に消してから写していたので、作品の側の
   * 一覧や有無の調べだけが失敗すると、写しから話が消えたまま編集者へ送られた。
   */
  describe("作品の側に読めないものがあるとき", () => {
    /** 道が `tail` で終わるときだけ、`method` を権限の失敗にする。`when` で始める時を選べる */
    const failOn = (method: "readDirectory" | "stat" | "readFile", tail: string, when = () => true): void => {
      const original = workspace.fs[method] as unknown as (uri: { fsPath: string }) => Promise<unknown>;
      Object.assign(workspace.fs, {
        [method]: async (uri: { fsPath: string }) => {
          if (uri.fsPath.endsWith(tail) && when()) throw new FileSystemError("権限がありません", "NoPermissions");
          return original(uri);
        },
      });
    };
    const chapter = nodePath.join("本文", "第二章");
    const ledger = nodePath.join(".aiwriter", "locks", "locks.jsonl");
    let before: Map<string, string>;

    beforeEach(async () => {
      await put(nodePath.join("本文", "001.txt"), "いち");
      await put(nodePath.join(chapter, "002.txt"), "に");
      await put(nodePath.join("設定", "plot.md"), "すじ");
      await share();
      await put(nodePath.join("本文", "001.txt"), "いち（直した）");
      await put(ledger, '{"kind":"new"}\n');
      before = await snapshot(destination);
    });

    test.each([
      ["章のフォルダーの一覧", "readDirectory", nodePath.join("氷の街", chapter)],
      ["本文フォルダーの一覧", "readDirectory", nodePath.join("氷の街", "本文")],
      ["本文フォルダーの有無", "stat", nodePath.join("氷の街", "本文")],
      ["設定フォルダーの有無", "stat", nodePath.join("氷の街", "設定")],
      ["鍵の台帳", "readFile", nodePath.join("氷の街", ledger)],
    ] as const)("%sを読めなければ、写しは1バイトも変えずに止める", async (_name, method, tail) => {
      failOn(method, tail);
      await expect(share()).rejects.toThrow(/読め|読み込めなかった/);
      expect(await snapshot(destination)).toEqual(before);
    });

    test("写しの側の鍵の台帳を読めなければ、校閲中かが分からないので止める", async () => {
      await share();
      const now = await snapshot(destination);
      failOn("readFile", nodePath.join("氷の街-編集用", ledger));
      await expect(share()).rejects.toThrow(/読め|読み込めなかった/);
      expect(await snapshot(destination)).toEqual(now);
    });

    test("消したあとで有無の調べだけが失敗しても、話を写さずに済ませない", async () => {
      let deleted = false;
      const remove = workspace.fs.delete as unknown as (uri: { fsPath: string }, options?: unknown) => Promise<void>;
      Object.assign(workspace.fs, {
        delete: async (uri: { fsPath: string }, options?: unknown) => {
          deleted = true;
          await remove(uri, options);
        },
      });
      failOn("stat", nodePath.join("氷の街", "本文"), () => deleted);
      await share();
      expect(await copied(nodePath.join(chapter, "002.txt"))).toBe(true);
      expect(await readCopied(nodePath.join("本文", "001.txt"))).toBe("いち（直した）");
    });

    test("写したはずの話が写しに無ければ、できたと言わない", async () => {
      const copy = workspace.fs.copy as unknown as (from: { fsPath: string }, to: { fsPath: string }) => Promise<void>;
      Object.assign(workspace.fs, {
        copy: async (from: { fsPath: string }, to: { fsPath: string }) => {
          await copy(from, to);
          await fsp.rm(nodePath.join(destination, chapter), { recursive: true, force: true });
        },
      });
      await expect(share()).rejects.toThrow(/一致していません/);
    });

    test("本文が1話も無ければ、写しを消さずに止める", async () => {
      await fsp.rm(nodePath.join(root, "本文"), { recursive: true });
      await expect(share()).rejects.toThrow(/本文が1話も/);
      expect(await snapshot(destination)).toEqual(before);
    });
  });

  test("**元の作品フォルダーは、写したあとも1バイトも変わらない**", async () => {
    // 写す側であって、書かれる側ではない。ここが崩れると、
    // 編集部へ渡しただけで手元の原稿が変わることになる
    await put(nodePath.join("本文", "001.txt"), "　雪が降っていた。\r\n");
    await put(nodePath.join("設定", "characters", "chr_001.json"), '{"name":"氷"}');
    await put(nodePath.join("設定", "plot.md"), "# プロット\n");
    // 退避とキャッシュも置く。**写しからは消えるが、元からは消えない**
    await put(
      nodePath.join("本文", RECOVERY_DIRECTORY_NAME, "001.txt.1"),
      "ふるい"
    );
    await put(nodePath.join(".aiwriter", "cache", "chunks.json"), "{}");

    const before = await snapshot(root);
    await share();
    const after = await snapshot(root);

    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [relative, bytes] of before) {
      expect(after.get(relative), relative).toBe(bytes);
    }
    // 控えが空だと、何も比べずに通ってしまう
    expect(before.size).toBeGreaterThan(3);
  });

  test("**本文と設定は、改行コードごとそのまま写る**", async () => {
    // CRLF の作品を渡して、編集部の手元で LF に化けると、
    // 差分が全行になって「どこを直したのか」が読めなくなる
    const crlf = "　一行目。\r\n　二行目。\r\n";
    const lf = "# プロット\n- 第1話\n";
    await put(nodePath.join("本文", "001.txt"), crlf);
    await put(nodePath.join("設定", "plot.md"), lf);

    await share();

    expect(await readCopied(nodePath.join("本文", "001.txt"))).toBe(crlf);
    expect(await readCopied(nodePath.join("設定", "plot.md"))).toBe(lf);
  });

  /**
   * 原稿が作品の直下にある作品（「現代ダンジョンのインフラ担当」の形）。
   *
   * `config.json` は `manuscriptDir: 本文` なのに、原稿は直下に置いてあり、
   * 登録した機械にだけ空の `本文/` が残っている。**本文フォルダーしか
   * 写さないと、編集部には本文が1つも渡らない**（空のフォルダーを写すだけ）。
   */
  describe("原稿が作品の直下にある作品", () => {
    const putRootStyleWork = async (): Promise<void> => {
      await put(nodePath.join(".aiwriter", "config.json"), '{"manuscriptDir":"本文"}');
      await fsp.mkdir(nodePath.join(root, "本文"), { recursive: true });
      await put("001.txt", "　第一話。\r\n");
      await put("002.txt", "　第二話。\n");
      await put(nodePath.join("第2章", "003.txt"), "　第三話。\n");
      // 原稿として拾わないもの。走査と同じ外し方で、写さない
      await put("README.md", "# 作品の説明\n");
      await put("LICENSE.txt", "ライセンス\n");
      await put("AGENTS.md", "AIへの指示\n");
      await put(nodePath.join("設定", "plot.md"), "# プロット\n");
    };

    test("直下の原稿が、同じ相対位置へ写る", async () => {
      await putRootStyleWork();

      await share();

      expect(await readCopied("001.txt")).toBe("　第一話。\r\n");
      expect(await readCopied("002.txt")).toBe("　第二話。\n");
      expect(await readCopied(nodePath.join("第2章", "003.txt"))).toBe(
        "　第三話。\n"
      );
      // 設定資料はこれまでどおり
      expect(await copied(nodePath.join("設定", "plot.md"))).toBe(true);
    });

    test("README・LICENSE・AIへの指示書は写さない", async () => {
      await putRootStyleWork();

      await share();

      expect(await copied("README.md")).toBe(false);
      expect(await copied("LICENSE.txt")).toBe(false);
      expect(await copied("AGENTS.md")).toBe(false);
    });

    test("編集部の側で作品として開くと、同じ決め方で同じ話が見える", async () => {
      await putRootStyleWork();

      await share();

      // 編集部の手元の config.json も `manuscriptDir: 本文`。
      // 写した先で同じ決め方を通すと、直下を歩くことになる
      // （`workPaths` の既定の本文フォルダーも「本文」）
      const editorPaths = workPaths({ ...work(), folderPath: destination });
      const resolved = await resolveManuscriptDir(editorPaths);
      expect(resolved).toBe(editorPaths.root);
      expect(await readCopied(nodePath.join(".aiwriter", "config.json"))).toContain(
        '"manuscriptDir":"本文"'
      );
    });

    test("作品側で消した話は、送り直すと編集用からも消える", async () => {
      await putRootStyleWork();
      await share();
      expect(await copied("002.txt")).toBe(true);

      await fsp.rm(nodePath.join(root, "002.txt"));
      await share();

      expect(await copied("001.txt")).toBe(true);
      expect(await copied("002.txt")).toBe(false);
    });

    test("前に本文フォルダーで渡していた話は、直下へ移したあと編集用から消える", async () => {
      // 古い写しが `本文/` に残ると、編集部の側では本文フォルダーに原稿が
      // あることになり、直下の今の原稿が見えなくなる
      await put(nodePath.join("本文", "001.txt"), "ふるい");
      await share();
      expect(await copied(nodePath.join("本文", "001.txt"))).toBe(true);

      await fsp.rm(nodePath.join(root, "本文", "001.txt"));
      await putRootStyleWork();
      await share();

      expect(await copied(nodePath.join("本文", "001.txt"))).toBe(false);
      expect(await readCopied("001.txt")).toBe("　第一話。\r\n");
    });

    test("渡し先に元からあった無関係の memo.txt は、送り直しても消えない", async () => {
      // 作者が既存のフォルダーを渡し先に選んだ場合。原稿に見える名前でも、
      // この機能が写したものでなければ触らない
      await fsp.mkdir(destination, { recursive: true });
      await fsp.writeFile(nodePath.join(destination, "memo.txt"), "作者のメモ", "utf8");
      await putRootStyleWork();

      await share();
      await fsp.rm(nodePath.join(root, "002.txt"));
      await share();

      expect(await readCopied("memo.txt")).toBe("作者のメモ");
      expect(await copied("002.txt")).toBe(false);
    });

    test("控えが無い初回は、渡し先の直下から何も消さない", async () => {
      await fsp.mkdir(destination, { recursive: true });
      await fsp.writeFile(nodePath.join(destination, "009.txt"), "まえから", "utf8");
      await fsp.mkdir(nodePath.join(destination, "下書き"), { recursive: true });
      await fsp.writeFile(
        nodePath.join(destination, "下書き", "a.md"),
        "まえから",
        "utf8"
      );
      await putRootStyleWork();

      await share();

      expect(await readCopied("009.txt")).toBe("まえから");
      expect(await readCopied(nodePath.join("下書き", "a.md"))).toBe("まえから");
      expect(await copied("001.txt")).toBe(true);
    });

    test("**元の作品フォルダーは1バイトも変わらない**", async () => {
      await putRootStyleWork();

      const before = await snapshot(root);
      await share();
      const after = await snapshot(root);

      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [relative, bytes] of before) {
        expect(after.get(relative), relative).toBe(bytes);
      }
    });
  });

  test("`manuscriptDir: \".\"` の作品でも、編集用フォルダーごと消さずに原稿だけを写す", async () => {
    // 置き換えるフォルダーの名前が「.」になる。以前は編集用フォルダーを
    // `.git` ごと消し、作品の根をまるごと（キャッシュまで）写していた
    await put(nodePath.join(".aiwriter", "config.json"), '{"manuscriptDir":"."}');
    await put(nodePath.join(".aiwriter", "cache", "chunks.json"), "[]");
    await put("001.txt", "いち");
    await put("README.md", "# 説明\n");
    await put(nodePath.join("設定", "plot.md"), "# プロット\n");
    await fsp.mkdir(nodePath.join(destination, ".git"), { recursive: true });
    await fsp.writeFile(nodePath.join(destination, ".git", "HEAD"), "ref", "utf8");

    const config: WorkConfig = {
      schemaVersion: "1",
      workTitle: "氷の街",
      manuscriptDir: ".",
      settingsDir: "設定",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    await copyForEditor(workPaths(work(), config), destination, ".", "設定");

    expect(await readCopied(nodePath.join(".git", "HEAD"))).toBe("ref");
    expect(await readCopied("001.txt")).toBe("いち");
    expect(await copied("README.md")).toBe(false);
    expect(await copied(nodePath.join(".aiwriter", "cache"))).toBe(false);
    expect(await copied(nodePath.join("設定", "plot.md"))).toBe(true);
  });

  test("本文フォルダーで書く作品へ戻したら、編集用の直下に残った古い話は消える", async () => {
    // 逆向き。直下の古い写しが残ると、git に載って編集部の目に入る
    await put("001.txt", "ふるい");
    await share();
    expect(await copied("001.txt")).toBe(true);

    await fsp.rm(nodePath.join(root, "001.txt"));
    await put(nodePath.join("本文", "001.txt"), "あたらしい");
    await share();

    expect(await copied("001.txt")).toBe(false);
    expect(await readCopied(nodePath.join("本文", "001.txt"))).toBe("あたらしい");
  });
});
