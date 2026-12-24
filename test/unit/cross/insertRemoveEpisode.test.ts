import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import { FileSystemError, FileType, Uri, window, workspace } from "../support/vscodeStub";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import { emptyCounts } from "../../../src/core/charCount";
import { insertEpisodeBefore } from "../../../src/features/insertEpisode";
import { removeEpisodeAndRenumber } from "../../../src/features/removeEpisode";
import { absPath } from "../support/osPath";

/**
 * 話の挿入と削除（設計書6.67.4）。
 *
 * **Git系の確認は範囲外。** `insertEpisodeBefore`／`removeEpisodeAndRenumber`
 * は名前だけの独立コミットを訊く前に `core/git.ts`（`node:child_process`）を
 * 実際に呼ぶ。ここで使う作品フォルダ（`C:\novels\work`）は実在しないので、
 * `git rev-parse` は失敗して「リポジトリではない」に落ち、コミットの確認
 * ダイアログは出ない——追加のモックを要らずに済ませられる。
 */

const work: WorkEntry = {
  id: "work_test",
  title: "氷の街",
  folderPath: absPath("novels", "work"),
  registeredAt: "2026-09-03T00:00:00.000Z",
};

function diskPath(...parts: string[]): string {
  return Uri.file(path.join(work.folderPath, ...parts)).fsPath;
}

function episode(
  fileName: string,
  overrides: Partial<EpisodeFile> = {}
): EpisodeFile {
  const numberMatch = /^(\d+)\.txt$/.exec(fileName);
  const chapter = numberMatch ? parseInt(numberMatch[1], 10) : null;
  return {
    filePath: diskPath("本文", fileName),
    fileName,
    ext: ".txt",
    chapterStart: chapter,
    chapterEnd: chapter,
    subtitle: null,
    kind: "本編",
    isInitialName: true,
    counts: emptyCounts(),
    hasMetadata: false,
    metaTitle: null,
    declaredCharCount: null,
    metaUpdatedAt: null,
    hasConflictMarkers: false,
    collectedCount: null,
    ...overrides,
  };
}

describe("話の挿入・削除", () => {
  const disk = new Map<string, Uint8Array>();

  beforeEach(() => {
    disk.clear();
    workspace.textDocuments = [];
    workspace.fs = {
      createDirectory: async () => undefined,
      readFile: async (uri: { fsPath: string }) => {
        const bytes = disk.get(uri.fsPath);
        if (!bytes) throw new FileSystemError("missing", "FileNotFound");
        return bytes;
      },
      readDirectory: async (uri: { fsPath: string }) => {
        return [...disk.keys()]
          .filter((filePath) => path.dirname(filePath) === uri.fsPath)
          .map(
            (filePath) =>
              [path.basename(filePath), FileType.File] as [string, FileType]
          );
      },
      writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
        disk.set(uri.fsPath, bytes);
      },
      rename: async (
        from: { fsPath: string },
        to: { fsPath: string },
        options?: { overwrite?: boolean }
      ) => {
        const bytes = disk.get(from.fsPath);
        if (!bytes) throw new FileSystemError("missing", "FileNotFound");
        if (!options?.overwrite && disk.has(to.fsPath)) {
          throw new FileSystemError("exists", "FileExists");
        }
        disk.set(to.fsPath, bytes);
        disk.delete(from.fsPath);
      },
      delete: async (uri: { fsPath: string }) => {
        disk.delete(uri.fsPath);
      },
      stat: async (uri: { fsPath: string }) => {
        if (!disk.has(uri.fsPath)) {
          throw new FileSystemError("missing", "FileNotFound");
        }
        return { type: 1, ctime: 0, mtime: 0, size: 0 };
      },
    } as unknown as typeof workspace.fs;

    for (const name of ["001.txt", "002.txt", "003.txt", "004.txt", "005.txt"]) {
      disk.set(diskPath("本文", name), new TextEncoder().encode(""));
    }

    // 既定は「確認ダイアログでは何も押さなかった」。各テストで上書きする
    window.showWarningMessage = async () => undefined;
    window.showErrorMessage = async () => undefined;
    window.showInformationMessage = async () => undefined;
    window.showInputBox = async (options?: { value?: string }) => options?.value;
  });

  test("挿入：確認の文言に、動かす件数が入る", async () => {
    let seenMessage = "";
    window.showWarningMessage = async (message: string) => {
      seenMessage = message;
      return "付け替える";
    };
    const episodes = [1, 2, 3, 4, 5].map((n) =>
      episode(`${String(n).padStart(3, "0")}.txt`)
    );

    await insertEpisodeBefore(work, episode("003.txt"), episodes);

    // 第3話の前に挿すと、3〜5話目（3件）が後ろへずれる
    expect(seenMessage).toContain("第3話以降");
    expect(seenMessage).toContain("3件");
  });

  test("挿入：付け替えたあと、挿入位置の番号で空のファイルができる", async () => {
    window.showWarningMessage = async () => "付け替える";
    // サブタイトルは空のまま確定した（番号だけのファイル名になる）
    window.showInputBox = async () => "";
    const episodes = [1, 2, 3, 4, 5].map((n) =>
      episode(`${String(n).padStart(3, "0")}.txt`)
    );

    const result = await insertEpisodeBefore(work, episode("003.txt"), episodes);

    expect(result.changed).toBe(true);
    expect(disk.has(diskPath("本文", "003.txt"))).toBe(true); // 新規の空ファイル
    expect(disk.has(diskPath("本文", "006.txt"))).toBe(true); // 元の005が繰り上がった
    expect(disk.has(diskPath("本文", "004.txt"))).toBe(true); // 元の003が繰り下がった
  });

  test("削除：確認の文言に、詰める件数が入る", async () => {
    let seenMessage = "";
    window.showWarningMessage = async (message: string) => {
      seenMessage = message;
      return "削除する";
    };
    const episodes = [1, 2, 3, 4, 5].map((n) =>
      episode(`${String(n).padStart(3, "0")}.txt`)
    );

    await removeEpisodeAndRenumber(work, episode("003.txt"), episodes);

    expect(seenMessage).toContain("第3話以降");
    expect(seenMessage).toContain("2件");
  });

  test("削除：本文はゴミ箱経由で消え、後ろが詰まる", async () => {
    window.showWarningMessage = async () => "削除する";
    const deleted: Array<{ path: string; useTrash?: boolean }> = [];
    const originalDelete = workspace.fs.delete;
    workspace.fs.delete = async (
      uri: { fsPath: string },
      options?: { useTrash?: boolean }
    ) => {
      deleted.push({ path: uri.fsPath, useTrash: options?.useTrash });
      return originalDelete(uri as never);
    };
    const episodes = [1, 2, 3, 4, 5].map((n) =>
      episode(`${String(n).padStart(3, "0")}.txt`)
    );

    const result = await removeEpisodeAndRenumber(
      work,
      episode("003.txt"),
      episodes
    );

    expect(result.changed).toBe(true);
    expect(deleted).toHaveLength(1);
    expect(deleted[0].path).toBe(diskPath("本文", "003.txt"));
    expect(deleted[0].useTrash).toBe(true);
    // 004→003, 005→004 と詰まる
    expect(disk.has(diskPath("本文", "003.txt"))).toBe(true);
    expect(disk.has(diskPath("本文", "004.txt"))).toBe(true);
    expect(disk.has(diskPath("本文", "005.txt"))).toBe(false);
  });

  /**
   * 話数や場所で話を指す資料を読めないまま付け替えると、**そこだけ古い話数で残り、あとから見分けられない**
   * （2026-12-24 の点検）。直す前は、読めない人物・設定資料を黙って飛ばし「付け替えました」と言った
   */
  describe("読めない資料があれば、始める前に止める", () => {
    const episodes = [1, 2, 3, 4, 5].map((n) => episode(`${String(n).padStart(3, "0")}.txt`));
    const put = (text: string, ...parts: string[]) => disk.set(diskPath(...parts), new TextEncoder().encode(text));
    let shown: string[];
    let asked: number;
    beforeEach(() => {
      shown = [];
      asked = 0;
      window.showErrorMessage = async (message: string) => {
        shown.push(message);
        return undefined;
      };
      window.showWarningMessage = async (message: string) => {
        asked += 1;
        return message.includes("削除し") ? "削除する" : "付け替える";
      };
    });

    /** 在るのに読めない（ほかのアプリがつかんでいる） */
    function hold(isHeld: (name: string) => boolean): void {
      const readFile = workspace.fs.readFile;
      workspace.fs.readFile = (async (uri: { fsPath: string }) => {
        if (isHeld(path.basename(uri.fsPath))) throw new FileSystemError("つかまれています", "Unavailable");
        return readFile(uri as never);
      }) as typeof workspace.fs.readFile;
      const readDirectory = workspace.fs.readDirectory;
      workspace.fs.readDirectory = (async (uri: { fsPath: string }) => {
        if (isHeld(path.basename(uri.fsPath))) throw new FileSystemError("つかまれています", "Unavailable");
        return readDirectory(uri as never);
      }) as typeof workspace.fs.readDirectory;
    }

    test.each([
      ["人物の1件", "char_001_真田.json", "人物「char_001_真田.json」"],
      ["人物のフォルダー", "characters", "人物"],
      ["能力の1件", "abil_001_守り.json", "能力「abil_001_守り.json」"],
      ["場所のフォルダー", "locations", "場所"],
      ["伏線の1件", "foreshadow_1_銭.json", "伏線「foreshadow_1_銭.json」"],
      ["各話あらすじ", "chapter_synopses.json", "各話あらすじ"],
      ["年表", "timeline.json", "年表"],
      ["章立て", "章立て.json", "章立て"],
      ["投稿状態", "投稿状態.json", "投稿の記録"],
      ["単話プロットの置き場", "episode-plots", "単話プロット"],
    ])("%s：挿入も削除も始めない", async (_name, held, label) => {
      put("{}", "設定", "characters", "char_001_真田.json");
      put("{}", "設定", "abilities", "abil_001_守り.json");
      put("{}", "設定", "locations", "loc_001_城.json");
      put("{}", "設定", "foreshadows", "foreshadow_1_銭.json");
      // 確かめたい1つだけを読めなくする。ほかの壊れた見本は消しておく
      for (const name of [...disk.keys()]) {
        const own = path.basename(name) === held || path.basename(path.dirname(name)) === held;
        if (name.endsWith(".json") && !own) disk.delete(name);
      }
      hold((name) => name === held);
      const before = [...disk.keys()].sort();

      expect(await insertEpisodeBefore(work, episode("003.txt"), episodes)).toEqual({ changed: false });
      expect(await removeEpisodeAndRenumber(work, episode("003.txt"), episodes)).toEqual({ changed: false });

      expect([...disk.keys()].sort()).toEqual(before);
      expect(asked).toBe(0);
      expect(shown).toHaveLength(2);
      expect(shown[0]).toMatch(/^話を挿入していません。/);
      expect(shown[1]).toMatch(/^話を削除していません。/);
      for (const message of shown) expect(message).toContain(label);
    });
  });

  test("挿入：競合マーカーが範囲に含まれると、確認すら出さずに断る", async () => {
    let asked = false;
    window.showWarningMessage = async () => {
      asked = true;
      return "付け替える";
    };
    let errorMessage = "";
    window.showErrorMessage = async (message: string) => {
      errorMessage = message;
      return undefined;
    };
    const episodes = [
      episode("001.txt"),
      episode("002.txt"),
      episode("003.txt"),
      episode("004.txt", { hasConflictMarkers: true }),
      episode("005.txt"),
    ];

    const result = await insertEpisodeBefore(work, episode("003.txt"), episodes);

    expect(result.changed).toBe(false);
    expect(asked).toBe(false);
    expect(errorMessage).toContain("競合");
    expect(errorMessage).toContain("004.txt");
    // 何も動いていない
    expect(disk.has(diskPath("本文", "005.txt"))).toBe(true);
    expect(disk.has(diskPath("本文", "006.txt"))).toBe(false);
  });

  test("挿入：訊くのはサブタイトルだけで、番号は挿入位置から決まる（A-6）", async () => {
    window.showWarningMessage = async () => "付け替える";
    let seenPrompt = "";
    // スタブの署名（任意の項目を持つ入れ物）に合わせる。prompt は
    // unknown で届くので、文字列のときだけ受け取る
    window.showInputBox = async (options?: {
      [key: string]: unknown;
      value?: string;
    }) => {
      seenPrompt = typeof options?.prompt === "string" ? options.prompt : "";
      return "湖畔の誓い";
    };
    const episodes = [1, 2, 3, 4, 5].map((n) =>
      episode(`${String(n).padStart(3, "0")}.txt`)
    );

    const result = await insertEpisodeBefore(work, episode("003.txt"), episodes);

    expect(seenPrompt).toContain("サブタイトル");
    expect(disk.has(diskPath("本文", "003_湖畔の誓い.txt"))).toBe(true);
    expect(result.newFilePath).toBe(diskPath("本文", "003_湖畔の誓い.txt"));
  });

  test("挿入：新しい話の名前は、隣の話の書き方に合わせる", async () => {
    // 「第◯話 サブタイトル.md」で書いている作品。設定の既定（3桁・.txt）
    // ではなく、**この作品の流儀**で作る
    window.showWarningMessage = async () => "付け替える";
    window.showInputBox = async () => "出立";
    disk.clear();
    const names = ["第1話 目覚め.md", "第2話 旅立ち.md", "第3話 再会.md"];
    for (const name of names) {
      disk.set(diskPath("本文", name), new TextEncoder().encode(""));
    }
    const episodes = names.map((name, index) =>
      episode(name, {
        ext: ".md",
        chapterStart: index + 1,
        chapterEnd: index + 1,
      })
    );

    const result = await insertEpisodeBefore(work, episodes[2], episodes);

    expect(disk.has(diskPath("本文", "第3話 出立.md"))).toBe(true);
    expect(result.newFilePath).toBe(diskPath("本文", "第3話 出立.md"));
    // 元の第3話は第4話へ繰り下がっている
    expect(disk.has(diskPath("本文", "第4話 再会.md"))).toBe(true);
  });

  test("挿入：ゼロ埋めの桁も隣に合わせる（設定は3桁でも4桁のまま）", async () => {
    window.showWarningMessage = async () => "付け替える";
    window.showInputBox = async () => "出立";
    disk.clear();
    const names = ["0001.txt", "0002.txt", "0003.txt"];
    for (const name of names) {
      disk.set(diskPath("本文", name), new TextEncoder().encode(""));
    }
    const episodes = names.map((name, index) =>
      episode(name, { chapterStart: index + 1, chapterEnd: index + 1 })
    );

    await insertEpisodeBefore(work, episodes[2], episodes);

    expect(disk.has(diskPath("本文", "0003_出立.txt"))).toBe(true);
    expect(disk.has(diskPath("本文", "0004.txt"))).toBe(true);
  });

  test("挿入：名前がぶつかったら、既存のファイルは開かない（A-5）", async () => {
    window.showWarningMessage = async () => "付け替える";
    window.showInputBox = async () => "既存";
    let errorMessage = "";
    window.showErrorMessage = async (message: string) => {
      errorMessage = message;
      return undefined;
    };
    // 走査に載っていない（番号を持たない名前の）ファイルが、既にその名前で居る
    disk.set(diskPath("本文", "003_既存.txt"), new TextEncoder().encode("原稿"));
    const episodes = [1, 2, 3, 4, 5].map((n) =>
      episode(`${String(n).padStart(3, "0")}.txt`)
    );

    const result = await insertEpisodeBefore(work, episode("003.txt"), episodes);

    expect(errorMessage).toContain("同じ名前");
    // **既存の原稿を開かない。** 開くと、作者は自分が今作った話だと思って書く
    expect(result.newFilePath).toBeUndefined();
    expect(
      new TextDecoder().decode(disk.get(diskPath("本文", "003_既存.txt"))!)
    ).toBe("原稿");
  });

  test("挿入：確認の説明に、対象のフォルダーと内訳が出る（A-4・B-5）", async () => {
    let seenDetail = "";
    window.showWarningMessage = async (
      _message: string,
      options?: unknown
    ) => {
      seenDetail = (options as { detail?: string })?.detail ?? "";
      return undefined;
    };
    const episodes = [
      ...[1, 2, 3].map((n) => episode(`${String(n).padStart(3, "0")}.txt`)),
      episode("プロローグ.txt"),
    ];

    await insertEpisodeBefore(work, episode("003.txt"), episodes);

    expect(seenDetail).toContain("本文");
    expect(seenDetail).toContain("プロローグ");
  });

  test("挿入：付け替える話に未保存の変更があれば、始めない（A-2）", async () => {
    let asked = false;
    window.showWarningMessage = async () => {
      asked = true;
      return "付け替える";
    };
    let errorMessage = "";
    window.showErrorMessage = async (message: string) => {
      errorMessage = message;
      return undefined;
    };
    workspace.textDocuments = [
      {
        uri: { fsPath: diskPath("本文", "004.txt") },
        isDirty: true,
        getText: () => "",
      },
    ];
    const episodes = [1, 2, 3, 4, 5].map((n) =>
      episode(`${String(n).padStart(3, "0")}.txt`)
    );

    const result = await insertEpisodeBefore(work, episode("003.txt"), episodes);

    expect(result.changed).toBe(false);
    expect(asked).toBe(false);
    expect(errorMessage).toContain("保存");
    expect(errorMessage).toContain("004.txt");
    expect(disk.has(diskPath("本文", "006.txt"))).toBe(false);
  });

  test("削除：消す話に未保存の変更があれば、始めない（A-2）", async () => {
    window.showWarningMessage = async () => "削除する";
    let errorMessage = "";
    window.showErrorMessage = async (message: string) => {
      errorMessage = message;
      return undefined;
    };
    workspace.textDocuments = [
      {
        uri: { fsPath: diskPath("本文", "003.txt") },
        isDirty: true,
        getText: () => "",
      },
    ];
    const episodes = [1, 2, 3, 4, 5].map((n) =>
      episode(`${String(n).padStart(3, "0")}.txt`)
    );

    const result = await removeEpisodeAndRenumber(
      work,
      episode("003.txt"),
      episodes
    );

    expect(result.changed).toBe(false);
    expect(errorMessage).toContain("保存");
    // 消えていない
    expect(disk.has(diskPath("本文", "003.txt"))).toBe(true);
  });

  test("削除：末尾の話でも、消したことを伝える（E）", async () => {
    window.showWarningMessage = async () => "削除する";
    let info = "";
    window.showInformationMessage = async (message: string) => {
      info = message;
      return undefined;
    };
    const episodes = [1, 2, 3, 4, 5].map((n) =>
      episode(`${String(n).padStart(3, "0")}.txt`)
    );

    await removeEpisodeAndRenumber(work, episode("005.txt"), episodes);

    expect(info).toContain("第5話を削除しました");
    expect(info).not.toContain("付け替える話はありませんでした");
  });

  test("削除：削除する話自身の競合マーカーでも断る", async () => {
    let asked = false;
    window.showWarningMessage = async () => {
      asked = true;
      return "削除する";
    };
    const episodes = [1, 2, 3].map((n) =>
      episode(`${String(n).padStart(3, "0")}.txt`)
    );
    const target = episode("002.txt", { hasConflictMarkers: true });

    const result = await removeEpisodeAndRenumber(work, target, [
      episodes[0],
      target,
      episodes[2],
    ]);

    expect(result.changed).toBe(false);
    expect(asked).toBe(false);
    expect(disk.has(diskPath("本文", "002.txt"))).toBe(true); // 消えていない
  });

  /*
    単話プロットも話数をずらす（作者の裁定、2026-09-23）。
    本文の話を差し込む・消すと後ろの話数が1つずれる。単話プロット
    （`設定/episode-plots/第N話.md`。本文の無い予定の話を含む）が
    元の話数のまま残ると、別の話のプロットを開くことになる。
  */
  describe("単話プロットの追従", () => {
    const plotPath = (name: string) =>
      diskPath("設定", "episode-plots", name);
    const plotText = (chapter: number, title = "") =>
      new TextEncoder().encode(
        (title
          ? `# 第${chapter}話「${title}」の単話プロット`
          : `# 第${chapter}話の単話プロット`) + "\n\n## この話の目標\n目標" + chapter + "\n"
      );
    const readPlot = (name: string) =>
      new TextDecoder().decode(disk.get(plotPath(name)));
    const plotNames = () =>
      [...disk.keys()]
        .filter((filePath) => path.dirname(filePath) === path.dirname(plotPath("x.md")))
        .map((filePath) => path.basename(filePath))
        .sort();

    beforeEach(() => {
      // 名前の変更（WorkspaceEdit.renameFile）をディスクへ当てる
      workspace.applyEdit = async (edit: unknown) => {
        const renames =
          (edit as {
            renames?: Array<{
              from: { fsPath: string };
              to: { fsPath: string };
              options?: { overwrite?: boolean };
            }>;
          }).renames ?? [];
        for (const entry of renames) {
          const bytes = disk.get(entry.from.fsPath);
          if (!bytes) return false;
          if (!entry.options?.overwrite && disk.has(entry.to.fsPath)) return false;
          disk.set(entry.to.fsPath, bytes);
          disk.delete(entry.from.fsPath);
        }
        return true;
      };
      // 書いた話（第3〜4話）と、本文の無い予定の話（第7話）
      disk.set(plotPath("第3話.md"), plotText(3));
      disk.set(plotPath("第4話.md"), plotText(4));
      disk.set(plotPath("第7話.md"), plotText(7, "決戦"));
    });

    test("挿入：単話プロットも後ろへずれる（予定の話も、見出しも）", async () => {
      window.showWarningMessage = async () => "付け替える";
      window.showInputBox = async () => "";
      const episodes = [1, 2, 3, 4, 5].map((n) =>
        episode(`${String(n).padStart(3, "0")}.txt`)
      );

      await insertEpisodeBefore(work, episode("003.txt"), episodes);

      expect(plotNames()).toEqual(["第4話.md", "第5話.md", "第8話.md"]);
      // 中身は元の第3話のもの。見出しの話数だけが新しい話数になる
      expect(readPlot("第4話.md")).toContain("# 第4話の単話プロット");
      expect(readPlot("第4話.md")).toContain("目標3");
      expect(readPlot("第8話.md")).toContain("# 第8話「決戦」の単話プロット");
    });

    test("挿入：確認の文に、単話プロットもずらすことが出る", async () => {
      let detail = "";
      window.showWarningMessage = async (_message: string, options?: unknown) => {
        detail = (options as { detail?: string })?.detail ?? "";
        return undefined;
      };
      const episodes = [1, 2, 3, 4, 5].map((n) =>
        episode(`${String(n).padStart(3, "0")}.txt`)
      );

      await insertEpisodeBefore(work, episode("003.txt"), episodes);

      expect(detail).toContain("単話プロット 3 件も話数をずらします");
      // 取りやめたら何も動かない
      expect(plotNames()).toEqual(["第3話.md", "第4話.md", "第7話.md"]);
    });

    test("削除：消した話の単話プロットは消さずに「削除した話」として残し、後ろが詰まる", async () => {
      window.showWarningMessage = async () => "削除する";
      const notices: Array<{ message: string; items: unknown[] }> = [];
      window.showInformationMessage = async (message: string, ...items: unknown[]) => {
        notices.push({ message, items });
        return undefined;
      };
      const episodes = [1, 2, 3, 4, 5].map((n) =>
        episode(`${String(n).padStart(3, "0")}.txt`)
      );

      await removeEpisodeAndRenumber(work, episode("003.txt"), episodes);

      const names = plotNames();
      const retired = names.filter((name) => name.startsWith("削除した話_第3話_"));
      expect(retired).toHaveLength(1);
      // 残したものは元の第3話の中身のまま（1文字も変えない）
      expect(readPlot(retired[0])).toContain("# 第3話の単話プロット");
      expect(readPlot(retired[0])).toContain("目標3");
      // 元の第4話が第3話へ、予定の第7話が第6話へ
      expect(names.filter((name) => !name.startsWith("削除した話_"))).toEqual([
        "第3話.md",
        "第6話.md",
      ]);
      expect(readPlot("第3話.md")).toContain("目標4");
      expect(readPlot("第6話.md")).toContain("# 第6話「決戦」の単話プロット");
      // どうするかを訊く（消す選択肢は出さない）
      const notice = notices.find((entry) => entry.message.includes(retired[0]));
      expect(notice?.items).toEqual(["残す", "開いて確かめる"]);
    });

    test("削除：確認の文に、単話プロットを残すことと、ずらす件数が出る", async () => {
      let detail = "";
      window.showWarningMessage = async (_message: string, options?: unknown) => {
        detail = (options as { detail?: string })?.detail ?? "";
        return undefined;
      };
      const episodes = [1, 2, 3, 4, 5].map((n) =>
        episode(`${String(n).padStart(3, "0")}.txt`)
      );

      await removeEpisodeAndRenumber(work, episode("003.txt"), episodes);

      expect(detail).toContain("単話プロット 2 件も話数をずらします");
      expect(detail).toContain("削除した話");
    });

    test("削除：単話プロットを保存せずに開いていれば、始めない", async () => {
      let asked = false;
      window.showWarningMessage = async () => {
        asked = true;
        return "削除する";
      };
      let errorMessage = "";
      window.showErrorMessage = async (message: string) => {
        errorMessage = message;
        return undefined;
      };
      workspace.textDocuments = [
        {
          uri: { fsPath: plotPath("第4話.md") },
          isDirty: true,
          getText: () => "",
        },
      ];
      const episodes = [1, 2, 3, 4, 5].map((n) =>
        episode(`${String(n).padStart(3, "0")}.txt`)
      );

      const result = await removeEpisodeAndRenumber(
        work,
        episode("003.txt"),
        episodes
      );

      expect(result.changed).toBe(false);
      expect(asked).toBe(false);
      expect(errorMessage).toContain("第4話.md");
      expect(disk.has(diskPath("本文", "003.txt"))).toBe(true);
    });
  });
});
