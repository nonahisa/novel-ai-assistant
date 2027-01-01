import * as nodePath from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FileSystemError,
  Uri,
  env,
  statusBarMessages,
  window,
  workspace,
} from "../support/vscodeStub";

/** 作品の話の並び。コピーした話が、記録済みの話より前か後ろかを決める */
vi.mock("../../../src/core/scanner", () => ({
  scanWork: async (work: WorkEntry) => ({
    unreadableFolders: [],
    episodes: ["第1話.txt", "第2話.txt", "第3話.txt", "全話.txt"].map((name, index) => ({
      filePath: nodePath.join(work.folderPath, "本文", name),
      chapterStart: index < 3 ? index + 1 : null,
      chapterEnd: index < 3 ? index + 1 : null,
      collectedCount: index < 3 ? null : 4,
    })),
  }),
}));

import { showPostingCopyNotice } from "../../../src/features/postingCopyNotice";
import type { NoteMarkdownResult } from "../../../src/core/noteMarkdown";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { fsPathOf } from "../support/osPath";

/**
 * noteへコピーしたあとの知らせ（設計書6.84）。
 *
 * ここで見るのは**「画像のフォルダーを開く」を出してよいか**の判断である。
 * 押しても何も起きないボタンは、押した作者に「壊れている」としか見えない。
 */

const NOTE: NoteMarkdownResult = {
  body: "【画像：猫（cat.png）】",
  images: [{ alt: "猫", path: "画像/cat.png", line: 1 }],
  embeds: [],
  warnings: [],
};

/** 出た知らせのボタンを覗く。押さない（undefined を返す） */
function captureButtons(): { items: string[] } {
  const captured = { items: [] as string[] };
  window.showInformationMessage = async (
    _message: string,
    ...items: unknown[]
  ) => {
    captured.items = items.map(String);
    return undefined;
  };
  return captured;
}

/** その場所だけが「ある」ことにする */
function onlyExisting(existing: readonly string[]): void {
  workspace.fs.stat = ((uri: { fsPath: string }) => {
    const found = existing.some(
      (path) => path.toLowerCase() === uri.fsPath.toLowerCase()
    );
    if (found) return Promise.resolve({ type: 1 });
    return Promise.reject(new FileSystemError("ない", "FileNotFound"));
  }) as unknown as (...args: never[]) => unknown;
}

afterEach(() => {
  window.showInformationMessage = async () => undefined;
  workspace.fs = {} as Record<string, (...args: never[]) => unknown>;
});

describe("画像のフォルダーを開くボタン", () => {
  it("画像が実在するときだけ出す", async () => {
    const captured = captureButtons();
    onlyExisting([fsPathOf("works", "a", "画像", "cat.png")]);

    await showPostingCopyNotice({
      conversion: { text: "本文", note: NOTE },
      summary: "noteの知らせが出ていれば、この文は使われない",
      sourcePath: fsPathOf("works", "a", "第1話.md"),
    });

    expect(captured.items).toContain("画像のフォルダーを開く");
  });

  /**
   * **無いものへの入口は出さない。** 本文に書いたパスが間違っている・
   * まだ用意していないことはふつうにあり、そのとき開いても空振りする。
   */
  it("画像が見つからなければ出さない", async () => {
    const captured = captureButtons();
    onlyExisting([]);

    await showPostingCopyNotice({
      conversion: { text: "本文", note: NOTE },
      summary: "noteの知らせが出ていれば、この文は使われない",
      sourcePath: fsPathOf("works", "a", "第1話.md"),
    });

    expect(captured.items).not.toContain("画像のフォルダーを開く");
  });

  /**
   * **Windowsの絶対パスは、URLではない。** `C:\…` を「`C:` という仕組み
   * （scheme）」と読むと、手元にある画像を「外のURLだから開かない」と
   * 断ってしまう。
   */
  // ドライブ名で始まる道は Windows だけのもの
  it.runIf(process.platform === "win32")("Windowsの絶対パス（C:\\…）を、外のURLと読み違えない", async () => {
    const captured = captureButtons();
    onlyExisting(["c:\\画像\\cat.png"]);

    await showPostingCopyNotice({
      conversion: {
        text: "本文",
        note: {
          ...NOTE,
          images: [{ alt: "猫", path: "c:\\画像\\cat.png", line: 1 }],
        },
      },
      summary: "noteの知らせが出ていれば、この文は使われない",
      sourcePath: fsPathOf("works", "a", "第1話.md"),
    });

    expect(captured.items).toContain("画像のフォルダーを開く");
  });

  /** 外のURLは、手元にファイルが無いので開けない（これまでどおり） */
  it("http のURLでは出さない", async () => {
    const captured = captureButtons();
    onlyExisting([fsPathOf("works", "a", "画像", "cat.png")]);

    await showPostingCopyNotice({
      conversion: {
        text: "本文",
        note: {
          ...NOTE,
          images: [
            { alt: "猫", path: "https://example.com/cat.png", line: 1 },
          ],
        },
      },
      summary: "noteの知らせが出ていれば、この文は使われない",
      sourcePath: fsPathOf("works", "a", "第1話.md"),
    });

    expect(captured.items).not.toContain("画像のフォルダーを開く");
  });
});

/**
 * 投稿ページを開くボタン（作者の依頼、2026-09-23）。
 *
 * コピーの次にするのは、そのサイトの投稿欄を開いて貼ることなので、
 * 知らせから開けるようにする。**押したときだけ開く**（勝手に開かない）。
 * URLの決め方そのものは `postingSiteUrls.test.ts` で見る。ここで見るのは
 * 「台帳から引いて、ボタンを出し、押すと既定のブラウザへ渡す」の配線。
 */
describe("投稿ページを開くボタン", () => {
  const work: WorkEntry = {
    id: "work_test",
    title: "氷の街",
    folderPath: absPath("novels", "work"),
    registeredAt: "2026-09-04T00:00:00.000Z",
  };
  const ledgerPath = Uri.file(
    nodePath.join(work.folderPath, "設定", "投稿状態.json")
  ).fsPath;
  const KAKUYOMU_POST =
    "https://kakuyomu.jp/my/works/1177354054934574437/episodes/new";
  const NOTE_POST = "https://editor.note.com/new";
  const disk = new Map<string, Uint8Array>();

  function ledger(value: unknown): void {
    disk.set(ledgerPath, new TextEncoder().encode(JSON.stringify(value)));
  }

  /** 押すボタンを決めて、出たボタンを覗く */
  function pressing(label: string | undefined): {
    items: string[];
    calls: number;
  } {
    const captured = { items: [] as string[], calls: 0 };
    window.showInformationMessage = async (
      _message: string,
      ...items: unknown[]
    ) => {
      captured.calls += 1;
      captured.items = items.map(String);
      return label && captured.items.includes(label) ? label : undefined;
    };
    return captured;
  }

  /** 押されたあとの処理は待たずに走るので、終わるまで回す */
  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  /** 「もう出していますか」への答え。undefined は閉じた。訊かれた回数も数える */
  let posted: boolean | undefined;
  let asked = 0;
  const originalPick = window.showQuickPick;
  afterEach(() => {
    window.showQuickPick = originalPick;
  });

  beforeEach(() => {
    posted = undefined;
    asked = 0;
    window.showQuickPick = (async (items: { posted?: boolean }[]) => {
      asked += 1;
      return posted === undefined ? undefined : items.find((item) => item.posted === posted);
    }) as never;
    disk.clear();
    env.opened.length = 0;
    statusBarMessages.length = 0;
    workspace.textDocuments = [];
    workspace.fs = memoryFs(disk, { methods: ["createDirectory", "readFile", "stat"] });
  });

  it("台帳に投稿ページがあれば、ボタンを出し、押すとそのURLを開く", async () => {
    posted = false;
    ledger({
      sites: [{ site: "kakuyomu", newEpisodeUrl: KAKUYOMU_POST }],
      posts: [],
    });
    const captured = pressing("カクヨムの投稿ページを開く");

    await showPostingCopyNotice({
      conversion: { text: "本文" },
      summary: "本文全体をカクヨムの書き方に変換して…",
      site: "kakuyomu",
      work,
    });
    await settle();

    expect(captured.items).toEqual(["カクヨムの投稿ページを開く"]);
    expect(env.opened).toEqual([KAKUYOMU_POST]);
  });

  describe("もう出した話に、新しい話のページを開かない（作者の実機 2026-12-24）", () => {
    const MANAGE = "https://kakuyomu.jp/my/works/1177354054934574437";
    const post = (episodePath: string, more: object = {}) => ({
      episodePath,
      site: "kakuyomu",
      postedAt: "2026-10-01T00:00:00.000Z",
      ...more,
    });
    const seed = (posts: object[]) =>
      ledger({
        sites: [{ site: "kakuyomu", newEpisodeUrl: KAKUYOMU_POST }],
        siteProfiles: [{ site: "kakuyomu", workId: "1177354054934574437" }],
        posts,
      });
    const copy = async (press: string, more: object = {}) => {
      const captured = pressing(press);
      await showPostingCopyNotice({
        conversion: { text: "本文" },
        summary: "コピーしました",
        site: "kakuyomu",
        work,
        sourcePath: nodePath.join(work.folderPath, "本文", "第2話.txt"),
        ...more,
      });
      await settle();
      return captured;
    };

    it("投稿済みの話は、管理画面を開く", async () => {
      seed([post("本文/第2話.txt")]);
      const captured = await copy("カクヨムの管理画面を開く");
      expect(captured.items).toEqual(["カクヨムの管理画面を開く"]);
      expect(env.opened).toEqual([MANAGE]);
      expect(asked).toBe(0);
    });

    it("話の番号が分かっていれば、編集画面を開く", async () => {
      seed([post("本文/第2話.txt", { siteEpisodeId: "16816927860", siteEpisodeIdChecked: "16816927860" })]);
      const captured = await copy("カクヨムの編集画面を開く");
      expect(captured.items).toEqual(["カクヨムの編集画面を開く"]);
      expect(env.opened[0]).toContain("16816927860");
    });

    it("note の記事の番号が分かっていれば、その記事の編集ページを開く。番号が無ければボタンを出さない", async () => {
      const seedNote = (more: object) =>
        ledger({ sites: [{ site: "note", newEpisodeUrl: NOTE_POST }], posts: [post("本文/第2話.txt", { site: "note", ...more })] });
      seedNote({ siteEpisodeId: "n1fc4142b07db" });
      const captured = await copy("noteの編集画面を開く", { site: "note" });
      expect(captured.items).toEqual(["noteの編集画面を開く"]);
      expect(env.opened).toEqual(["https://editor.note.com/notes/n1fc4142b07db/edit/"]);

      env.opened.length = 0;
      seedNote({});
      expect((await copy("noteの編集画面を開く", { site: "note" })).items).toEqual([]);
      expect(env.opened).toEqual([]);
    });

    it("ほかの話の記録があり、この話には無ければ、訊かずに新しい話のページを開く", async () => {
      seed([post("本文/第1話.txt")]);
      await copy("カクヨムの投稿ページを開く");
      expect(asked).toBe(0);
      expect(env.opened).toEqual([KAKUYOMU_POST]);
    });

    it.each([
      ["閉じたら何も開かない", undefined, []],
      ["もう出していれば管理画面", true, [MANAGE]],
      ["まだなら新しい話のページ", false, [KAKUYOMU_POST]],
    ] as const)("記録が1件も無ければ、開く前に訊く：%s", async (_label, answer, opened) => {
      seed([]);
      posted = answer;
      await copy("カクヨムの投稿ページを開く");
      expect(asked).toBe(1);
      expect(env.opened).toEqual(opened);
    });

    it("「どの話まで」の一覧で選ぶと、選んだ話までを記録して、その話の画面を開く", async () => {
      seed([post("本文/第3話.txt")]);
      disk.set(Uri.file(nodePath.join(work.folderPath, "本文", "第2話.txt")).fsPath, new TextEncoder().encode("本文\n"));
      workspace.fs = memoryFs(disk);
      window.showQuickPick = (async (items: Record<string, unknown>[]) => {
        asked += 1;
        return items.find((item) => item.range === true) ?? items.find((item) => item.upto === 2);
      }) as never;
      await copy("カクヨムの投稿ページを開く");
      // 一覧の部品は、押したときに初めて読む。混んでいると1秒では足りない
      await vi.waitFor(() => expect(env.opened).toEqual([MANAGE]), { timeout: 20_000 });
      expect(asked).toBe(2);
      expect(new TextDecoder().decode(disk.get(ledgerPath))).toContain("本文/第2話.txt");
    }, 30_000);

    it.each([
      ["1ファイルに全話が入った原稿の範囲", "全話.txt"],
      ["話の並びに無い話", "番外.txt"],
    ])("%sを写したときは、「どの話まで」を出さない。選べたとしても、何も開かない", async (_name, file) => {
      seed([post("本文/第3話.txt")]);
      const shown: Record<string, unknown>[][] = [];
      window.showQuickPick = (async (items: Record<string, unknown>[]) => {
        shown.push(items);
        return undefined;
      }) as never;
      await copy("カクヨムの投稿ページを開く", { sourcePath: nodePath.join(work.folderPath, "本文", file) });
      await vi.waitFor(() => expect(shown).toHaveLength(1), { timeout: 20_000 });
      expect(shown[0].some((item) => item.range === true)).toBe(false);
      expect(env.opened).toEqual([]);
      const { drawPostedRange } = await import("../../../src/features/postingKit");
      expect(await drawPostedRange(work, "kakuyomu", nodePath.join(work.folderPath, "本文", file))).toBe(false);
      expect(shown).toHaveLength(1);
    }, 30_000);

    it("後ろの話だけ記録があり、この話に無ければ、開く前に訊く", async () => {
      seed([post("本文/第3話.txt")]);
      await copy("カクヨムの投稿ページを開く");
      expect(asked).toBe(1);
      expect(env.opened).toEqual([]);
    });

    it("「まだ1話も出していない」と答えてある作品では、訊かずに新しい話のページを開く", async () => {
      ledger({
        sites: [{ site: "kakuyomu", newEpisodeUrl: KAKUYOMU_POST }],
        posts: [],
        nothingPostedYet: { answeredAt: "2026-12-24T00:00:00.000Z", sites: ["kakuyomu"] },
      });
      await copy("カクヨムの投稿ページを開く");
      expect(asked).toBe(0);
      expect(env.opened).toEqual([KAKUYOMU_POST]);
    });

    it("合本は話ごとに見る。範囲を選んで写したときは、どの話か分からないので訊く", async () => {
      const sourcePath = nodePath.join(work.folderPath, "本文", "全話.txt");
      seed([post("本文/全話.txt", { chapter: 1, order: 1 })]);
      await copy("カクヨムの管理画面を開く", { sourcePath, collected: { chapter: 1, order: 1 } });
      await copy("カクヨムの投稿ページを開く", { sourcePath, collected: { chapter: 2, order: 2 } });
      expect(env.opened).toEqual([MANAGE, KAKUYOMU_POST]);
      expect(asked).toBe(0);
      await copy("カクヨムの投稿ページを開く", { sourcePath });
      expect(asked).toBe(1);
      expect(env.opened).toHaveLength(2);
    });

    it("知らせを出したあとで投稿済みになった話も、押した時点の記録で決める", async () => {
      seed([post("本文/第1話.txt")]);
      let press: (label: string) => void = () => undefined;
      window.showInformationMessage = (() => new Promise((resolve) => (press = resolve))) as never;
      await showPostingCopyNotice({
        conversion: { text: "本文" },
        summary: "コピーしました",
        site: "kakuyomu",
        work,
        sourcePath: nodePath.join(work.folderPath, "本文", "第2話.txt"),
      });
      seed([post("本文/第1話.txt"), post("本文/第2話.txt")]);
      press("カクヨムの投稿ページを開く");
      await settle();
      expect(env.opened).toEqual([MANAGE]);
    });
  });

  it("押さなければ開かない（勝手に開かない）", async () => {
    ledger({
      sites: [{ site: "kakuyomu", newEpisodeUrl: KAKUYOMU_POST }],
      posts: [],
    });
    const captured = pressing(undefined);

    await showPostingCopyNotice({
      conversion: { text: "本文" },
      summary: "コピーしました",
      site: "kakuyomu",
      work,
    });
    await settle();

    expect(captured.items).toContain("カクヨムの投稿ページを開く");
    expect(env.opened).toEqual([]);
  });

  it("カクヨムは、投稿ページが無くても作品IDから開ける", async () => {
    posted = false;
    // 投稿先から外しても、作品情報（siteProfiles）は残る
    ledger({
      sites: [],
      siteProfiles: [{ site: "kakuyomu", workId: "1177354054934574437" }],
      posts: [],
    });
    pressing("カクヨムの投稿ページを開く");

    await showPostingCopyNotice({
      conversion: { text: "本文" },
      summary: "コピーしました",
      site: "kakuyomu",
      work,
    });
    await settle();

    expect(env.opened).toEqual([KAKUYOMU_POST]);
  });

  /**
   * **開けないときは、これまでどおりの知らせ。** 文言も出し方も変えない
   * ——ボタンが無いのに通知で出すと、読み捨ててよい報告が積み上がる。
   */
  it("開ける先が無ければ、ボタンを出さずステータスバーで知らせる", async () => {
    ledger({
      sites: [],
      siteProfiles: [{ site: "narou", workId: "n1234ab" }],
      posts: [],
    });
    const captured = pressing(undefined);

    await showPostingCopyNotice({
      conversion: { text: "本文" },
      summary: "本文全体を小説家になろうの書き方に変換して…",
      site: "narou",
      work,
    });

    expect(captured.calls).toBe(0);
    expect(statusBarMessages.map((entry) => entry.text).join("\n")).toContain(
      "本文全体を小説家になろうの書き方に変換して…"
    );
  });

  it("作品一覧の右クリックは、ボタンが無くても通知で出す（以前のまま）", async () => {
    const captured = pressing(undefined);

    await showPostingCopyNotice({
      conversion: { text: "本文" },
      summary: "本文をコピーしました",
      withoutButtons: "popup",
      site: "kakuyomu",
      work,
    });

    expect(captured.calls).toBe(1);
    expect(captured.items).toEqual([]);
  });

  it("記法だけの書き出し先（HTMLなど）では、台帳にURLがあっても出さない", async () => {
    ledger({
      sites: [{ site: "kakuyomu", newEpisodeUrl: KAKUYOMU_POST }],
      posts: [],
    });
    const captured = pressing(undefined);

    await showPostingCopyNotice({
      conversion: { text: "本文" },
      summary: "コピーしました",
      work,
    });

    expect(captured.calls).toBe(0);
  });

  it("作品が引けなければ出さない（コピーの知らせは出る）", async () => {
    const captured = pressing(undefined);

    await showPostingCopyNotice({
      conversion: { text: "本文" },
      summary: "コピーしました",
      site: "kakuyomu",
    });

    expect(captured.calls).toBe(0);
    expect(statusBarMessages.map((entry) => entry.text).join("\n")).toContain(
      "コピーしました"
    );
  });

  it("台帳が壊れていても、知らせは出る（ボタンが無いだけ）", async () => {
    disk.set(ledgerPath, new TextEncoder().encode("{ sites: 壊れている"));
    const captured = pressing(undefined);

    await showPostingCopyNotice({
      conversion: { text: "本文" },
      summary: "コピーしました",
      site: "kakuyomu",
      work,
    });

    expect(captured.calls).toBe(0);
    expect(statusBarMessages.map((entry) => entry.text).join("\n")).toContain(
      "コピーしました"
    );
  });

  it("noteでは、題名・画像のボタンを残したまま、投稿ページのボタンを並べる", async () => {
    posted = false;
    ledger({
      sites: [{ site: "note", newEpisodeUrl: NOTE_POST }],
      posts: [],
    });
    const imagePath = nodePath.join(work.folderPath, "画像", "cat.png");
    disk.set(Uri.file(imagePath).fsPath, new Uint8Array());
    const captured = pressing("noteの投稿ページを開く");

    await showPostingCopyNotice({
      conversion: { text: "本文", note: { ...NOTE, title: "氷の街" } },
      summary: "noteの知らせが出ていれば、この文は使われない",
      sourcePath: nodePath.join(work.folderPath, "第1話.md"),
      site: "note",
      work,
    });
    await settle();

    expect(captured.items).toEqual([
      "題名をコピー",
      "画像のフォルダーを開く",
      "noteの投稿ページを開く",
    ]);
    expect(env.opened).toEqual([NOTE_POST]);
  });

  it("noteで題名を押したときは、開かずに題名をコピーする（これまでどおり）", async () => {
    ledger({
      sites: [{ site: "note", newEpisodeUrl: NOTE_POST }],
      posts: [],
    });
    pressing("題名をコピー");

    await showPostingCopyNotice({
      conversion: { text: "本文", note: { ...NOTE, title: "氷の街" } },
      summary: "使われない",
      site: "note",
      work,
    });
    await settle();

    expect(env.clipboard.text).toBe("氷の街");
    expect(env.opened).toEqual([]);
  });
});

describe("まだ決めていない丸括弧の知らせ（設計書6.12.9）", () => {
  const work: WorkEntry = { id: "p", title: "港の話", folderPath: absPath("works", "p"), registeredAt: "2026-12-31T00:00:00.000Z" };
  const show = async (site: "kakuyomu" | "narou", source: string | undefined, files: Record<string, string> = {}, text = "x") => {
    const disk = new Map(Object.entries(files).map(([name, text]) => [Uri.file(nodePath.join(work.folderPath, name)).fsPath, new TextEncoder().encode(text)]));
    workspace.fs = memoryFs(disk);
    const said: string[][] = [];
    window.showInformationMessage = async (message: string, ...items: unknown[]) => (said.push([message, ...items.map(String)]), undefined);
    await showPostingCopyNotice({ conversion: { text }, summary: "コピーしました。", withoutButtons: text === "x" ? "popup" : undefined, source, site, work });
    return said[0];
  };

  it("数と一覧へのボタンを出し、選んだ所だけのコピー・「そのまま」と決めた物では出さない", async () => {
    expect(await show("kakuyomu", "港（みなと）と灯（ひ）")).toEqual(["コピーしました。漢字のあとの丸括弧が2か所あり、カクヨムではルビになりません。", "丸括弧ルビ一覧"]);
    expect(await show("narou", "港（みなと）")).toEqual(["コピーしました。漢字のあとの丸括弧が1か所あり、小説家になろうではルビになります。", "丸括弧ルビ一覧"]);
    expect(await show("kakuyomu", undefined)).toEqual(["コピーしました。"]);
    const kept = JSON.stringify({ schemaVersion: 1, kept: [{ word: "港（みなと）", line: "" }] });
    expect(await show("kakuyomu", "港（みなと）", { "設定/paren_ruby_kept.json": kept })).toEqual(["コピーしました。"]);
  });

  it("なろうでルビにならない長いルビは、ボタンが無くても消えない知らせに出す", async () => {
    expect((await show("narou", undefined, {}, "｜漢字《あいうえおかきくけこさ》"))?.[0]).toContain("ルビにならない可能性のあるルビが1か所あります（「漢字」");
    expect(await show("narou", undefined, {}, "｜漢字《かんじ》")).toBeUndefined();
  });
});
