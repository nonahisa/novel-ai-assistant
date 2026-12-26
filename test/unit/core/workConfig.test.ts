import * as path from "path";
import * as os from "os";
import {
  mkdir,
  mkdtemp,
  readFile as readHostFile,
  rm,
  writeFile as writeHostFile,
} from "node:fs/promises";
import { describe, expect, test, vi } from "vitest";
import * as workRegistry from "../../../src/core/workRegistry";
import type { WorkConfig, WorkEntry } from "../../../src/models/types";
import {
  FileSystemError,
  FileType,
  Uri,
  window,
  workspace,
} from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath, isWindowsHost } from "../support/osPath";
import { removeTempFolderAsync } from "../support/tempFolder";

const parseWorkConfig = (
  workRegistry as unknown as {
    parseWorkConfig: (raw: unknown) => WorkConfig;
  }
).parseWorkConfig;

const work: WorkEntry = {
  id: "work_test",
  title: "テスト作品",
  folderPath: absPath("novels", "test-work"),
  registeredAt: "2026-08-06T00:00:00.000Z",
};

const validConfig = {
  schemaVersion: "0.1",
  workTitle: "テスト作品",
  manuscriptDir: "本文",
  settingsDir: "設定",
  createdAt: "2026-08-06T00:00:00.000Z",
};

/**
 * 新規作成が書いたファイルを集めるスタブ。
 * 何を書いたかだけを見たいので、ディスクには触れない。
 */
function scaffoldStub(): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  workspace.fs = {
    stat: async () => {
      throw new FileSystemError("missing", "FileNotFound");
    },
    createDirectory: async () => undefined,
    writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
      files.set(uri.fsPath, bytes);
    },
  };
  return files;
}

describe("作品設定", () => {
  test("必須項目を持つ設定だけを受理する", () => {
    expect(parseWorkConfig(validConfig)).toEqual(validConfig);
    expect(() => parseWorkConfig({ ...validConfig, workTitle: "" })).toThrow(
      "workTitle"
    );
    expect(() => parseWorkConfig({ ...validConfig, manuscriptDir: 123 })).toThrow(
      "manuscriptDir"
    );
  });

  /*
    モバイル版の［題の変更］が、設定ファイルの無い作品に2欄だけのファイルを作る（2026-12-23）。
    置き場が書かれていないのは、設定ファイルが無いのと同じ「既定のまま」と読める
  */
  test("置き場と作成日時の欄が無ければ、既定で補って読む", () => {
    expect(parseWorkConfig({ schemaVersion: "0.1", workTitle: "題だけ" })).toEqual({
      schemaVersion: "0.1",
      workTitle: "題だけ",
      manuscriptDir: "本文",
      settingsDir: "設定",
      createdAt: "",
    });
    expect(parseWorkConfig({ ...validConfig, settingsDir: undefined }).settingsDir).toBe("設定");
  });

  test("欄があって値がおかしいときは、補わずに止める", () => {
    for (const key of ["manuscriptDir", "settingsDir", "createdAt"]) {
      for (const bad of ["", "  ", null, 3, [], {}]) {
        expect(() => parseWorkConfig({ ...validConfig, [key]: bad })).toThrow(key);
      }
    }
    for (const key of ["schemaVersion", "workTitle"]) {
      expect(() => parseWorkConfig({ ...validConfig, [key]: undefined })).toThrow(key);
    }
  });

  test("補って読んだだけでは書き直さず、次に設定を保存したときに5欄がそろう", async () => {
    const disk = new Map<string, Uint8Array>();
    const file = Uri.file(path.join(work.folderPath, ".aiwriter", "config.json")).fsPath;
    const before = new TextEncoder().encode(JSON.stringify({ schemaVersion: "0.1", workTitle: "題だけ" }));
    disk.set(file, before);
    workspace.fs = memoryFs(disk);
    expect(await workRegistry.readWorkConfig(work)).toBeDefined();
    expect([...disk]).toEqual([[file, before]]);
    await workRegistry.updateWorkConfig(work, { workTitle: "新しい題" });
    const saved = JSON.parse(new TextDecoder().decode(disk.get(file)));
    expect(saved).toMatchObject({ schemaVersion: "0.1", workTitle: "新しい題", manuscriptDir: "本文", settingsDir: "設定" });
    expect(Number.isNaN(Date.parse(saved.createdAt))).toBe(false);
  });

  test("告知の設定が無ければ、欄ごと持たない", () => {
    // 既にある config.json は announce を持たない。必須にすると全部読めなくなる
    expect(parseWorkConfig(validConfig).announce).toBeUndefined();
  });

  test("ハッシュタグの形を揃える", () => {
    const config = parseWorkConfig({
      ...validConfig,
      announce: {
        // 「#」の有無、途中の空白、空文字が混ざるのが実際の書かれ方
        hashtags: ["創作", "#カクヨム", "# 小説 更新", "", "   "],
        workUrl: " https://example.com/works/1 ",
      },
    });

    expect(config.announce).toEqual({
      hashtags: ["#創作", "#カクヨム", "#小説更新"],
      workUrl: "https://example.com/works/1",
    });
  });

  test("全角の「＃」も半角ひとつに揃える", () => {
    // 日本語入力では「＃」がそのまま出る。揃えないと「#＃創作」になり、
    // 投稿サイトではタグとして扱われない
    expect(
      parseWorkConfig({
        ...validConfig,
        announce: { hashtags: ["＃創作", "##二重", "＃＃混在"], workUrl: "" },
      }).announce?.hashtags
    ).toEqual(["#創作", "#二重", "#混在"]);
  });

  test("同じタグは1つにまとめる（先に書いたほうを残す）", () => {
    // 「創作」と「#創作」は揃えたあとでは同じもの。並べると投稿が読みにくい
    expect(
      parseWorkConfig({
        ...validConfig,
        announce: {
          hashtags: ["創作", "#創作", "＃創作", "#カクヨム"],
          workUrl: "",
        },
      }).announce?.hashtags
    ).toEqual(["#創作", "#カクヨム"]);
  });

  test("URLは空でもよい", () => {
    // 未入力でも告知文は作れる（目印を残す）
    expect(
      parseWorkConfig({
        ...validConfig,
        announce: { hashtags: ["#創作"], workUrl: "" },
      }).announce
    ).toEqual({ hashtags: ["#創作"], workUrl: "" });
  });

  test.each([
    { announce: "壊れた文字列" },
    { announce: { hashtags: "創作 カクヨム", workUrl: "" } },
    { announce: { hashtags: ["#創作"], workUrl: 123 } },
  ])("告知の設定が壊れていても、他の欄は読む（%o）", (broken) => {
    // 手で書き間違えたせいで作品そのものが開けなくなるほうが困る
    const config = parseWorkConfig({ ...validConfig, ...broken });

    expect(config.announce).toBeUndefined();
    expect(config.workTitle).toBe("テスト作品");
  });

  // 円記号で上へ出る形は、Windows の道でだけ区切りとして読まれる（Mac では名前の一部）
  test.each([
    "../outside",
    absPath("outside"),
    "本文/../../outside",
    ...(isWindowsHost ? ["..\\outside", "本文\\..\\..\\outside"] : []),
  ])(
    "作品ルート外へ出る本文パス %s を拒否する",
    (manuscriptDir) => {
      expect(() =>
        workRegistry.workPaths(work, { ...validConfig, manuscriptDir })
      ).toThrow("作品フォルダ内");
    }
  );

  test("正しい相対パスを作品ルート内の絶対パスへ解決する", () => {
    const paths = workRegistry.workPaths(work, validConfig);
    expect(paths.manuscript).toBe(absPath("novels", "test-work", "本文"));
    expect(paths.settings).toBe(absPath("novels", "test-work", "設定"));
  });

  test("不正な設定を持つ既存フォルダは登録状態を変更しない", async () => {
    const updates: unknown[] = [];
    const context = {
      globalState: {
        get: <T>(_key: string, defaultValue: T): T => defaultValue,
        update: async (_key: string, value: unknown) => updates.push(value),
      },
    };
    workspace.fs = {
      readFile: async () => new TextEncoder().encode('{"workTitle": 123}'),
    };
    const registry = new workRegistry.WorkRegistry(context as never);

    await expect(
      registry.addExisting(absPath("novels", "broken"), "壊れた作品")
    ).rejects.toThrow("作品設定");
    expect(updates).toEqual([]);
  });

  test("新規作品のgitignoreへ管理回復ディレクトリを追加する", async () => {
    const root = absPath("novels", "new-work");
    const files = new Map<string, Uint8Array>();
    workspace.fs = {
      stat: async () => {
        throw new FileSystemError("missing", "FileNotFound");
      },
      createDirectory: async () => undefined,
      writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
        files.set(uri.fsPath, bytes);
      },
    };

    await workRegistry.scaffoldWorkFolder(root, "新作");

    const gitignore = new TextDecoder().decode(
      files.get(Uri.file(path.join(root, ".gitignore")).fsPath)
    );
    expect(gitignore.split("\n")).toContain(".novelai-recovery/");
  });

  test("プロットから始めるなら、テンプレートを置く", async () => {
    const root = absPath("novels", "with-plot");
    const files = scaffoldStub();

    await workRegistry.scaffoldWorkFolder(root, "新作", { withPlot: true });

    const plot = files.get(
      Uri.file(path.join(root, "設定", "plot.md")).fsPath
    );
    expect(plot).toBeDefined();
    expect(new TextDecoder().decode(plot)).toContain("## ログライン");
  });

  test("本文から始めるなら、プロットは置かない", async () => {
    // 使わないテンプレートが設定資料に混ざると、紹介文を作るときの材料にも
    // 空のプロットとして渡ってしまう。あとから「プロットを作る」で足せる
    const root = absPath("novels", "without-plot");
    const files = scaffoldStub();

    await workRegistry.scaffoldWorkFolder(root, "新作", { withPlot: false });

    expect(
      files.has(Uri.file(path.join(root, "設定", "plot.md")).fsPath)
    ).toBe(false);
    // 作品として成立させるものは、選び方に関わらず作る
    expect(
      files.has(Uri.file(path.join(root, ".aiwriter", "config.json")).fsPath)
    ).toBe(true);
  });

  test("指定しなければ、これまでどおりプロットを置く", async () => {
    const root = absPath("novels", "default-plot");
    const files = scaffoldStub();

    await workRegistry.scaffoldWorkFolder(root, "新作");

    expect(
      files.has(Uri.file(path.join(root, "設定", "plot.md")).fsPath)
    ).toBe(true);
  });

  test("本文のフォルダーの名前を渡せる。渡さなければ、設定も作るフォルダーもこれまでと同じ（設計書6.121）", async () => {
    const config = (files: Map<string, Uint8Array>, root: string) =>
      JSON.parse(new TextDecoder().decode(files.get(Uri.file(path.join(root, ".aiwriter", "config.json")).fsPath)));
    for (const [given, expected] of [[undefined, "本文"], ["記事", "記事"]] as const) {
      const root = absPath("novels", `manuscript-dir-${expected}`);
      const files = scaffoldStub();
      const folders: string[] = [];
      workspace.fs = { ...workspace.fs, createDirectory: async (uri: { fsPath: string }) => void folders.push(path.basename(uri.fsPath)) };
      await workRegistry.scaffoldWorkFolder(root, "新作", { withPlot: false, ...(given ? { manuscriptDir: given } : {}) });
      expect(config(files, root)).toMatchObject({ manuscriptDir: expected, settingsDir: "設定" });
      expect(folders).toEqual([path.basename(root), expected, "設定", "icons", ".aiwriter"]);
    }
  });

  test("既存作品のgitignoreへ作者記述を保ったまま回復ルールを一度だけ追加する", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "novelai-existing-work-"));
    try {
      const configPath = path.join(root, ".aiwriter", "config.json");
      const gitignorePath = path.join(root, ".gitignore");
      const authorBytes = new TextEncoder().encode(
        "# 作者の設定\r\nprivate-notes/\r\n"
      );
      await mkdir(path.dirname(configPath));
      await writeHostFile(configPath, JSON.stringify(validConfig));
      await writeHostFile(gitignorePath, authorBytes);
      workspace.fs = {
        readFile: async (uri: { fsPath: string }) =>
          new Uint8Array(await readHostFile(uri.fsPath)),
      };
      // 書いた値は覚える（0.97.3 から、登録簿は書いたあと読み返して確かめる。
      // 何も覚えない作り物だと「書いても残らなかった」として失敗になる）
      const makeContext = () => {
        let stored: unknown;
        return {
          globalState: {
            get: <T>(_key: string, defaultValue: T): T =>
              (stored as T | undefined) ?? defaultValue,
            update: vi.fn(async (_key: string, value: unknown) => {
              stored = value;
            }),
          },
        };
      };

      await new workRegistry.WorkRegistry(makeContext() as never)
        .addExisting(root, "既存作");
      await new workRegistry.WorkRegistry(makeContext() as never)
        .addExisting(root, "既存作");

      const migrated = new Uint8Array(await readHostFile(gitignorePath));
      expect(migrated.slice(0, authorBytes.length)).toEqual(authorBytes);
      const gitignore = new TextDecoder().decode(migrated);
      expect(gitignore.match(/^\.novelai-recovery\/$/gm)).toHaveLength(1);
    } finally {
      await removeTempFolderAsync(root);
    }
  });

  test("登録済み作品を再登録せず起動ごとに冪等migrationする", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "novelai-registry-migration-"));
    try {
      const gitignorePath = path.join(root, ".gitignore");
      const authorBytes = new TextEncoder().encode(
        "# 作者が管理する除外\r\nprivate-draft/\r\n"
      );
      await writeHostFile(gitignorePath, authorBytes);
      workspace.fs = {
        // 起動時の整備は**フォルダーがあることを確かめてから**動く
        stat: async () => ({ type: FileType.Directory }),
        readFile: async (uri: { fsPath: string }) =>
          new Uint8Array(await readHostFile(uri.fsPath)),
      };
      const registered = {
        id: "work_existing",
        title: "登録済み作品",
        folderPath: root,
        registeredAt: "2026-08-06T00:00:00.000Z",
      };
      const update = vi.fn(async () => undefined);
      const context = {
        globalState: {
          get: <T>(_key: string, defaultValue: T): T =>
            [registered] as T,
          update,
        },
      };

      // **登録簿は、整備を待たずに読める**（設計書6.107）。作品一覧を
      // 描くのに要るのはこちらだけなので、起動の道からは整備を外した
      const registry = new workRegistry.WorkRegistry(context as never);
      expect(registry.list().map((w) => w.title)).toEqual(["登録済み作品"]);

      const first = await registry.maintainWorks();
      await new workRegistry.WorkRegistry(context as never).maintainWorks();

      const migrated = new Uint8Array(await readHostFile(gitignorePath));
      expect(migrated.slice(0, authorBytes.length)).toEqual(authorBytes);
      const text = new TextDecoder().decode(migrated);
      expect(text.match(/^\.novelai-recovery\/$/gm)).toHaveLength(1);
      expect(update).not.toHaveBeenCalled();

      /*
        **何に費やしたかの内訳**（設計書6.107）。`stat` が重いのか
        `.gitignore` が重いのかで、次に疑う先が変わる。どちらも
        測り漏らしていないこと（合計が最長の1件を下回らないこと）を見る
      */
      expect(first.statMs).toBeGreaterThanOrEqual(0);
      expect(first.ignoreMs).toBeGreaterThanOrEqual(0);
      // 最長の1件には stat と .gitignore の外の手間（登録簿の走査など）も入る。
      // 遅い機械ではその分が1msを超えて揺れた（CIで 8.19 対 8.38）ため、
      // 「ほぼ全部を内訳が説明している」＝最長の半分以上、で見る。
      // 測り漏らし（内訳が0近く）なら、これでも落ちる
      expect(first.statMs + first.ignoreMs).toBeGreaterThanOrEqual(
        first.slowestMs * 0.5
      );

      /*
        **作品ごとの内訳も、回った順に持つ**（設計書6.107）。3回の計測で
        遅い作品が毎回入れ替わったので、最長の1件だけでは「1件目だから
        遅い」のかが分からない。順番と題を全部残す
      */
      expect(first.works).toHaveLength(1);
      expect(first.works[0].order).toBe(1);
      expect(first.works[0].title).toBe("登録済み作品");
      expect(first.slowestOrder).toBe(1);
    } finally {
      await removeTempFolderAsync(root);
    }
  });

  test("整備の内訳は、登録簿の順に全作品ぶん並ぶ", async () => {
    /*
      **1回の計測で見分けたい**（設計書6.107）。ノートPCで3回測ると
      遅い作品が毎回入れ替わり、どれか1件が必ず8.7秒前後だった
      （2026-09-21）。番号・題・`stat`・`.gitignore` を全作品ぶん並べれば、
      次の起動と突き合わせるだけで「1件目だから遅い」のかが決まる。
    */
    const registered = ["う作品", "あ作品", "い作品"].map((title, index) => ({
      id: `work_${index}`,
      title,
      folderPath: absPath("novels", String(index)),
      registeredAt: "2026-09-01T00:00:00.000Z",
    }));
    const previousFs = workspace.fs;
    const previousWarn = window.showWarningMessage;
    try {
      workspace.fs = {
        stat: async () => ({ type: FileType.Directory }),
        // `.gitignore` は既に整っている扱い（追記の経路には入らない）
        readFile: async () =>
          new TextEncoder().encode(
            `${workRegistry
              .missingIgnoreRules(new Uint8Array())
              .join("\n")}\n`
          ),
      };
      window.showWarningMessage = (async () =>
        undefined) as typeof window.showWarningMessage;

      const report = await new workRegistry.WorkRegistry({
        globalState: {
          get: <T>(_key: string, _defaultValue: T): T => registered as T,
          update: vi.fn(async () => undefined),
        },
      } as never).maintainWorks();

      // **並びは `list()` と同じ**（題の順）。番号は1始まりで飛ばない
      expect(report.works.map((w) => [w.order, w.title])).toEqual([
        [1, "あ作品"],
        [2, "い作品"],
        [3, "う作品"],
      ]);
      expect(report.count).toBe(3);
      for (const item of report.works) {
        expect(item.statMs).toBeGreaterThanOrEqual(0);
        expect(item.ignoreMs).toBeGreaterThanOrEqual(0);
        expect(item.yieldMs).toBeGreaterThanOrEqual(0);
      }

      /*
        **順番待ちは I/O と分けて数える**（設計書6.107。0.74.9）。

        0.74.7 のあと、整備は「4番目 8.8秒、6番目 2.1秒」とバラバラの
        位置で詰まり、速い作品は4〜33msで終わった。**遅いのはファイル
        ではなく、`await` が再開できないこと**の疑いがある。`stat` の
        直前でいったん列の後ろへ回り、戻るまでの時間をここへ積む。
        **`statMs`・`ignoreMs` には混ぜない**（混ぜると、待たされただけ
        なのに I/O が遅いと読めてしまう）。
      */
      expect(report.yieldMs).toBeGreaterThanOrEqual(0);
      expect(report.yieldMs).toBeCloseTo(
        report.works.reduce((sum, item) => sum + item.yieldMs, 0),
        5
      );
    } finally {
      workspace.fs = previousFs;
      window.showWarningMessage = previousWarn;
    }
  });

  test("作品フォルダーが無くなっていたら、作り直さずに知らせる", async () => {
    /*
      **2026-09-19の実害。** OneDrive が作者の `Documents` を丸ごと別の場所へ
      移した直後に VS Code を起動したところ、起動7秒後に**登録済み全作品ぶんの
      空フォルダーと `.gitignore` が、空になった元の場所に作られた**。

      作者から見ると「作品を開いたら全部空になっていた」という形で出る。
      **データが消えた場合と見分けがつかない。**

      起動時の整備は「あるものを整える」仕事であって、**無いものを作る仕事では
      ない**。フォルダーが見つからないなら、黙って作らずに知らせる。
    */
    const parent = await mkdtemp(path.join(os.tmpdir(), "novelai-missing-work-"));
    const missing = path.join(parent, "消えた作品");
    const warnings: string[] = [];
    try {
      workspace.fs = {
        stat: async (uri: { fsPath: string }) => {
          const { stat } = await import("node:fs/promises");
          return await stat(uri.fsPath);
        },
        /*
          **無いファイルには `FileSystemError`（FileNotFound）を投げる。**
          素の `node:fs` の ENOENT のままだと、製品側は「知らない種類の失敗」と
          見なして投げ直すので、**作り直しの経路に入らない**。
        */
        readFile: async (uri: { fsPath: string }) => {
          try {
            return new Uint8Array(await readHostFile(uri.fsPath));
          } catch {
            throw new FileSystemError(uri.fsPath, "FileNotFound");
          }
        },
        createDirectory: async (uri: { fsPath: string }) => {
          await mkdir(uri.fsPath, { recursive: true });
        },
        /*
          **VS Code の `workspace.fs.writeFile` は、親フォルダーが無ければ作る。**
          素の `node:fs` は作らずに ENOENT を投げるので、素のまま書くと
          「エラーになって何も起きなかった」という**本物と違う落ち方**になり、
          作り直しの再現にならない。
        */
        writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
          await mkdir(path.dirname(uri.fsPath), { recursive: true });
          await writeHostFile(uri.fsPath, bytes);
        },
        rename: async (from: { fsPath: string }, to: { fsPath: string }) => {
          const { rename: renameHost } = await import("node:fs/promises");
          await renameHost(from.fsPath, to.fsPath);
        },
      };
      const previousWarn = window.showWarningMessage;
      window.showWarningMessage = (async (message: string) => {
        warnings.push(message);
        return undefined;
      }) as typeof window.showWarningMessage;

      const context = {
        globalState: {
          get: <T>(_key: string, _defaultValue: T): T =>
            [
              {
                id: "work_missing",
                title: "消えた作品",
                folderPath: missing,
                registeredAt: "2026-09-01T00:00:00.000Z",
              },
            ] as T,
          update: vi.fn(async () => undefined),
        },
      };

      let report;
      try {
        const registry = new workRegistry.WorkRegistry(context as never);
        /*
          **知らせを出すのは整備のほう**（設計書6.107）。登録簿を作った
          だけでは何も言わない——起動の道から外したので、作品一覧は
          この知らせより先に出る
        */
        expect(registry.list()).toHaveLength(1);
        expect(warnings).toHaveLength(0);

        report = await registry.maintainWorks();
      } finally {
        window.showWarningMessage = previousWarn;
      }

      /*
        **起動の数字に添える控え**（設計書6.107）。飛ばした作品も
        数と時間に入れる——繋がっていないドライブでは `stat` ひとつが
        何秒も返らないことがあり、「無かったから速い」とは限らない。
      */
      expect(report.count).toBe(1);
      expect(report.slowestTitle).toBe("消えた作品");
      expect(report.slowestMs).toBeGreaterThanOrEqual(0);

      // **作り直していないこと。** ここが本題である
      const { access } = await import("node:fs/promises");
      await expect(access(missing)).rejects.toThrow();

      // **黙っていないこと。** 見つからない作品の題を出す
      expect(warnings.join("\n")).toContain("消えた作品");
      expect(warnings.join("\n")).toContain("見つかりません");
    } finally {
      await removeTempFolderAsync(parent);
    }
  });
});

describe("使った作品にだけ足す除外の行（作者の裁定、2026-10-25 夜）", () => {
  /*
    0.111.16 で IME の語の読みの控え（`.aiwriter/imeWordReadings.json`）を
    起動時の一括の追記へ入れたところ、**起動のたびに全作品の .gitignore へ
    1行が足され**、作品一覧が全作品「記録待ち1」になった。
    裁定は「使った作品だけに足す」——控えを初めて書くときに足す。
    名前の読みの控え（`.aiwriter/imeReadings.json`）も同じ形に揃えた
    （作者の裁定、2026-10-26）。
  */
  const RULE = ".aiwriter/imeWordReadings.json";
  const NAME_RULE = ".aiwriter/imeReadings.json";

  /** 本物の置き場に読み書きする作り物（無いファイルは FileNotFound） */
  function hostFs(): void {
    workspace.fs = {
      stat: async () => ({ type: FileType.Directory }),
      readFile: async (uri: { fsPath: string }) => {
        try {
          return new Uint8Array(await readHostFile(uri.fsPath));
        } catch {
          throw new FileSystemError(uri.fsPath, "FileNotFound");
        }
      },
      writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
        await writeHostFile(uri.fsPath, bytes);
      },
      rename: async (from: { fsPath: string }, to: { fsPath: string }) => {
        const { rename: renameHost } = await import("node:fs/promises");
        await renameHost(from.fsPath, to.fsPath);
      },
      delete: async (uri: { fsPath: string }) => {
        await rm(uri.fsPath, { force: true });
      },
    };
  }

  test("起動の整備では足さない", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "novelai-on-use-startup-"));
    try {
      const gitignorePath = path.join(root, ".gitignore");
      await writeHostFile(gitignorePath, "# 作者のメモ\n");
      hostFs();
      const registered = {
        id: "work_on_use",
        title: "使っていない作品",
        folderPath: root,
        registeredAt: "2026-10-25T00:00:00.000Z",
      };
      const context = {
        globalState: {
          get: <T>(_key: string, _defaultValue: T): T => [registered] as T,
          update: vi.fn(async () => undefined),
        },
      };
      await new workRegistry.WorkRegistry(context as never).maintainWorks();

      const text = await readHostFile(gitignorePath, "utf8");
      expect(text).toContain(".novelai-recovery/");
      expect(text).not.toContain(RULE);
      expect(text).not.toContain(NAME_RULE);
    } finally {
      await removeTempFolderAsync(root);
    }
  });

  test("既に名前の控えの行がある作品からは、起動の整備でも消さない", async () => {
    // 足すのをやめるだけ。これまでの版で足された行は残す（.gitignore は追記しかしない）
    const root = await mkdtemp(path.join(os.tmpdir(), "novelai-on-use-keep-"));
    try {
      const gitignorePath = path.join(root, ".gitignore");
      const original = `# 作者のメモ\n${NAME_RULE}\n`;
      await writeHostFile(gitignorePath, original);
      hostFs();
      const registered = {
        id: "work_on_use_keep",
        title: "前の版で行が足された作品",
        folderPath: root,
        registeredAt: "2026-10-26T00:00:00.000Z",
      };
      const context = {
        globalState: {
          get: <T>(_key: string, _defaultValue: T): T => [registered] as T,
          update: vi.fn(async () => undefined),
        },
      };
      await new workRegistry.WorkRegistry(context as never).maintainWorks();

      const text = await readHostFile(gitignorePath, "utf8");
      expect(text.startsWith(original)).toBe(true);
      expect(text).toContain(".novelai-recovery/");
    } finally {
      await removeTempFolderAsync(root);
    }
  });

  test("名前の控えの行も、使った作品にだけ足す一覧から足せる", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "novelai-on-use-name-"));
    try {
      hostFs();

      await workRegistry.ensureOnUseIgnoreRule(root, NAME_RULE);

      expect(await readHostFile(path.join(root, ".gitignore"), "utf8")).toBe(
        `${NAME_RULE}\n`
      );
    } finally {
      await removeTempFolderAsync(root);
    }
  });

  test("無ければ、作者の記述と改行の形を保ったまま末尾へ1行足す（2度呼んでも1行）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "novelai-on-use-append-"));
    try {
      const gitignorePath = path.join(root, ".gitignore");
      // 末尾に改行が無い・CRLF の作者のファイル
      const authorBytes = new TextEncoder().encode("# 作者の設定\r\nprivate-notes/");
      await writeHostFile(gitignorePath, authorBytes);
      hostFs();

      await workRegistry.ensureOnUseIgnoreRule(root, RULE);
      await workRegistry.ensureOnUseIgnoreRule(root, RULE);

      const after = new Uint8Array(await readHostFile(gitignorePath));
      expect(after.slice(0, authorBytes.length)).toEqual(authorBytes);
      expect(new TextDecoder().decode(after)).toBe(
        `# 作者の設定\r\nprivate-notes/\r\n${RULE}\r\n`
      );
    } finally {
      await removeTempFolderAsync(root);
    }
  });

  test("既にあれば何もしない（前後の空白があっても）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "novelai-on-use-present-"));
    try {
      const gitignorePath = path.join(root, ".gitignore");
      const original = `# メモ\n  ${RULE}  \nprivate/\n`;
      await writeHostFile(gitignorePath, original);
      hostFs();

      await workRegistry.ensureOnUseIgnoreRule(root, RULE);

      expect(await readHostFile(gitignorePath, "utf8")).toBe(original);
    } finally {
      await removeTempFolderAsync(root);
    }
  });

  test(".gitignore が無ければ、その1行だけで作る", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "novelai-on-use-create-"));
    try {
      hostFs();

      await workRegistry.ensureOnUseIgnoreRule(root, RULE);

      expect(await readHostFile(path.join(root, ".gitignore"), "utf8")).toBe(
        `${RULE}\n`
      );
    } finally {
      await removeTempFolderAsync(root);
    }
  });

  test("一括の行の一覧には無い行しか受け付けない", async () => {
    // 一括の行をここから足すと、起動の整備と二重の道になる
    await expect(
      workRegistry.ensureOnUseIgnoreRule("/nowhere", ".aiwriter/cache/")
    ).rejects.toThrow();
  });
});

describe("note の記事の印（設計書6.69）", () => {
  test("はい・いいえは残し、決めていない・形の違う値は欄ごと無かったことにする", () => {
    expect(parseWorkConfig({ ...validConfig, noteArticles: true }).noteArticles).toBe(true);
    expect(parseWorkConfig({ ...validConfig, noteArticles: false }).noteArticles).toBe(false);
    for (const value of [undefined, "true", 1, null]) {
      expect(parseWorkConfig({ ...validConfig, noteArticles: value })).not.toHaveProperty("noteArticles");
    }
  });
});
