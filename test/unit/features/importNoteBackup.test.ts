import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { disposeLog } from "../../../src/core/logger";
import { buildNoteHtml, noteImageCandidates } from "../../../src/core/noteEnvelope";
import { invalidateWorkFormat } from "../../../src/core/workFormatStore";
import { invalidateWorkKind } from "../../../src/core/workKindStore";
import type { WorkEntry } from "../../../src/models/types";
import { importNoteBackup, type NoteBackupImportDeps } from "../../../src/features/importNoteBackup";
import { beginPostingKitSession, endPostingKitSession } from "../../../src/features/postingKitSession";
import { commands, env, FileSystemError, FileType, TabInputTextDiff, Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { fsPathOf } from "../support/osPath";
import { noteBackupSample, noteBackupVariant } from "../support/noteBackupSamples";
import { ESSAYS, REPORTS } from "../support/noteArticleSamples";
import { NOTE_EXPORT_NAME, noteExportZip, samplePng, type SampleArticle } from "../support/noteExportSample";
import { importNoteExportFile, importNoteFromMenu } from "../../../src/features/importNoteExport";

/**
 * note の記事のバックアップの取り込み（`/import-note`・「note記事取込」。設計書6.121）。
 *
 * 封筒の見本は投稿ヘルパーのリポジトリから写したもの（`support/noteBackupSamples.ts` に写し元を書いた）。
 *
 * 確かめること：
 * - 作品が無ければ1度だけ訊いて作り、記事は1記事1ファイル、番号は投稿の記録、扉絵と公開日時は控えに入る
 * - **同じ封筒を2度受けても、ディスクが1バイトも変わらない**
 * - 手元と違えば上書きせず、違いを見せて選んでもらう。置き換えは先頭に置かず、前の文が控えに残る
 * - 読めないファイルを「無い」とみなさない
 */

const LIBRARY = fsPathOf("novels");
const NOVEL: WorkEntry = {
  id: "work_novel",
  title: "氷の街",
  folderPath: path.join(LIBRARY, "氷の街"),
  registeredAt: "2026-11-03T00:00:00.000Z",
};
const NOTE_FOLDER = path.join(LIBRARY, "note_sample_writer");
const ARTICLE = path.join(NOTE_FOLDER, "記事", "2026-11-28_第1話 春の雨.md");
const LEDGER = path.join(NOTE_FOLDER, "設定", "投稿状態.json");
const RECORDS = path.join(NOTE_FOLDER, "設定", "note記事一覧.json");
const MAGAZINE = path.join(NOTE_FOLDER, "マガジン", "短編集.json");
const ID = "n1a2b3c4d5e6f";

const disk = new Map<string, Uint8Array>();
const folders = new Set<string>();
/** 読もうとすると失敗するファイル（在るのに読めない） */
const locked = new Set<string>();
/** 書こうとすると失敗する道の一部 */
let refuseWrites: ((fsPath: string) => boolean) | undefined;

let works: WorkEntry[] = [];
const informed: string[] = [];
const warned: string[] = [];
const failed: string[] = [];
let opened: string[] = [];
let changes: Array<{ id: string; manuscripts: boolean }> = [];
let diffs: Array<{ left: string; right: string; title: string }> = [];
let picks: Array<{ items: Array<{ label: string; detail?: string }>; title: string; placeHolder: string }> = [];
/** 窓の答え（項目の字の一部）。無ければ閉じる */
let answers: string[] = [];
let whilePicking: (() => void | Promise<void>) | undefined;
/** 終わりの知らせで押すボタン */
let press: string | undefined;
/** 読みに行ったアドレス（順に）と、その答え。無ければ、アドレスごとに中身の違う小さな PNG */
let visited: string[] = [];
let answerOf: ((url: string) => Response | Promise<Response> | undefined) | undefined;

const enc = (text: string) => new TextEncoder().encode(text);
const dec = (fsPath: string): string => {
  const bytes = disk.get(fsPath);
  if (!bytes) throw new Error(`ありません：${fsPath}\n${[...disk.keys()].join("\n")}`);
  return new TextDecoder().decode(bytes);
};
const json = <T = Record<string, unknown>>(fsPath: string): T => JSON.parse(dec(fsPath)) as T;
/** 動作の記録（ログ）のほかの全部のファイル */
const snapshot = () =>
  new Map([...disk].filter(([key]) => !/\.(?:log|zip)$/u.test(key)).map(([key, bytes]) => [key, new TextDecoder().decode(bytes)]));
const manuscripts = () => [...disk.keys()].filter((key) => /\.(?:md|txt)$/u.test(key) && !key.includes("plot.md"));

const IMAGE_URL = "https://assets.st-note.com/production/uploads/images/1/sample_a.png?width=800";
const COVER_URL = "https://assets.st-note.com/production/uploads/images/9/cover_sample.png";
const COVER = path.join(NOTE_FOLDER, "設定", "note扉絵", "2026-11-28_第1話 春の雨.png");
const IMAGE = path.join(NOTE_FOLDER, "記事", "画像", "2026-11-28_第1話 春の雨-1.png");
const IMAGE_SRC = "画像/2026-11-28_第1話%20春の雨-1.png";
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const picture = (name: string, head: readonly number[] = PNG) => new Uint8Array([...head, ...enc(name)]);
const pictures = () => [...disk.keys()].filter((key) => key.includes(`${path.sep}画像${path.sep}`));

const deps: NoteBackupImportDeps = {
  listWorks: () => works,
  registerNewWork: async (folderPath, title) => {
    const work = { id: `work_${title}`, title, folderPath, registeredAt: "2026-12-24T00:00:00.000Z" };
    works = [...works, work];
    return work;
  },
  registerExistingWork: async (folderPath, title) => deps.registerNewWork(folderPath, title),
  afterChange: (work, change) => {
    changes.push({ id: work.id, ...change });
  },
  openArticle: async (filePath) => {
    opened.push(filePath);
  },
  // 本物の名前引きをしない
  resolveHost: async () => ["93.184.216.34"],
};

const originals = {
  showQuickPick: window.showQuickPick,
  info: window.showInformationMessage,
  warn: window.showWarningMessage,
  error: window.showErrorMessage,
  execute: commands.executeCommand,
  configuration: workspace.getConfiguration,
  fetch: globalThis.fetch,
};

beforeEach(() => {
  disk.clear();
  folders.clear();
  locked.clear();
  refuseWrites = undefined;
  works = [NOVEL];
  informed.length = 0;
  warned.length = 0;
  failed.length = 0;
  opened = [];
  changes = [];
  diffs = [];
  picks = [];
  answers = [];
  whilePicking = undefined;
  press = undefined;
  visited = [];
  answerOf = undefined;
  // **本物の note へは行かない**
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    visited.push(input);
    expect(init?.redirect, "転送を任せていないか").toBe("manual");
    expect(init?.credentials).toBe("omit");
    return (await answerOf?.(input)) ?? new Response(picture(input), { status: 200 });
  }) as typeof fetch;
  env.clipboard.text = "";
  workspace.textDocuments = [];
  invalidateWorkFormat();
  invalidateWorkKind();

  const memory = memoryFs(disk, {
    readDirectory: "nested",
    folderStat: { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 },
    fileStat: { type: FileType.File, ctime: 0, mtime: new Date(2026, 11, 1, 10, 20).getTime(), size: 0 },
  });
  // 空のフォルダーも在ると答える（作ったばかりの「記事」を見失わないように）
  workspace.fs = {
    ...memory,
    createDirectory: async (uri: { fsPath: string }) => {
      folders.add(uri.fsPath);
    },
    stat: async (uri: { fsPath: string }) => {
      if (folders.has(uri.fsPath)) return { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 };
      return memory.stat(uri as never);
    },
    readDirectory: async (uri: { fsPath: string }) => {
      try {
        return await memory.readDirectory(uri as never);
      } catch (error) {
        if (folders.has(uri.fsPath)) return [];
        throw error;
      }
    },
    readFile: async (uri: { fsPath: string }) => {
      if (locked.has(uri.fsPath)) throw new FileSystemError("locked", "Unavailable");
      return memory.readFile(uri as never);
    },
    writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
      if (refuseWrites?.(uri.fsPath)) throw new FileSystemError("disk full", "Unknown");
      return memory.writeFile(uri as never, bytes as never);
    },
  } as unknown as typeof workspace.fs;

  const notice = (into: string[]) =>
    (async (message: string, ...buttons: unknown[]) => {
      into.push(message);
      if (press === undefined || !buttons.includes(press)) return undefined;
      // 作者が押すのは、知らせが出たあと（取り込みはもう終わっている）
      await new Promise((resolve) => setTimeout(resolve, 0));
      return press;
    }) as unknown as typeof window.showInformationMessage;
  window.showInformationMessage = notice(informed);
  window.showWarningMessage = notice(warned) as unknown as typeof window.showWarningMessage;
  window.showErrorMessage = notice(failed) as unknown as typeof window.showErrorMessage;
  window.showQuickPick = (async (
    items: Array<{ label: string; detail?: string }>,
    options: { title?: string; placeHolder?: string }
  ) => {
    picks.push({ items, title: options.title ?? "", placeHolder: options.placeHolder ?? "" });
    await whilePicking?.();
    const answer = answers.shift();
    if (answer === undefined) return undefined;
    const found = items.find((item) => item.label.includes(answer));
    if (!found) throw new Error(`「${answer}」がありません：${items.map((item) => item.label).join("／")}`);
    return found;
  }) as unknown as typeof window.showQuickPick;

  let provide: (uri: unknown) => string = () => "";
  let tabs: Array<{ input: unknown }> = [];
  (window as unknown as Record<string, unknown>).tabGroups = {
    get all() {
      return [{ tabs }];
    },
    close: async (closing: Array<{ input: unknown }>) => {
      tabs = tabs.filter((tab) => !closing.includes(tab));
      return true;
    },
  };
  (workspace as unknown as Record<string, unknown>).registerTextDocumentContentProvider = (
    _scheme: string,
    provider: { provideTextDocumentContent(uri: unknown): string }
  ) => {
    provide = (uri) => provider.provideTextDocumentContent(uri);
    return { dispose: () => undefined };
  };
  commands.executeCommand = (async (command: string, ...args: unknown[]) => {
    if (command !== "vscode.diff") return undefined;
    tabs.push({ input: new TabInputTextDiff(args[0], args[1]) });
    diffs.push({ left: provide(args[0]), right: provide(args[1]), title: String(args[2]) });
    return undefined;
  }) as typeof commands.executeCommand;
});

afterEach(() => {
  globalThis.fetch = originals.fetch;
  for (const url of visited) expect(new URL(url).hostname, "note の画像の置き場のほかへ行きました").toBe("assets.st-note.com");
  window.showQuickPick = originals.showQuickPick;
  window.showInformationMessage = originals.info;
  window.showWarningMessage = originals.warn;
  window.showErrorMessage = originals.error;
  commands.executeCommand = originals.execute;
  workspace.getConfiguration = originals.configuration;
  delete (window as unknown as Record<string, unknown>).tabGroups;
  delete (workspace as unknown as Record<string, unknown>).registerTextDocumentContentProvider;
});

async function receive(text: string): Promise<void> {
  env.clipboard.text = text;
  await importNoteBackup(deps);
}

/** アカウントの作品を作り終えて、見本の記事が1つ入ったところから始める */
async function withArticle(): Promise<void> {
  answers = ["新規作成"];
  await receive(noteBackupSample("article"));
  picks = [];
  informed.length = 0;
  warned.length = 0;
  changes = [];
}

const longer = (html: string) => noteBackupVariant("article", { html, images: undefined, readAt: "2026-12-24T00:00:00.000Z" });
const LONG_HTML = `<p>${"書き足した長い段落。".repeat(80)}</p>`;

describe("はじめての記事", () => {
  test("1度訊いて note_<アカウント名> を作り、記事・番号・扉絵・公開日時が入る", async () => {
    answers = ["新規作成"];
    await receive(noteBackupSample("article"));

    expect(picks).toHaveLength(1);
    expect(picks[0].placeHolder).toContain("sample_writer");
    expect(picks[0].items[0].detail).toBe(NOTE_FOLDER);

    // 記事：頭の # 題、公開日と題のファイル名
    const text = dec(ARTICLE);
    expect(text.startsWith("# 第1話 春の雨\n\n## 雨の朝\n\n傘を**忘れた**、~~置いてきた~~。\n段落の中の改行。\n")).toBe(true);
    expect(text).toContain(`![](${IMAGE_SRC})`);
    expect(text.endsWith("絵の説明\n")).toBe(true);

    // 作品：種類はエッセイ・記事、本文のフォルダーは「記事」、形式はSNS記事
    expect(json(path.join(NOTE_FOLDER, ".aiwriter", "config.json"))).toMatchObject({
      kind: "essay",
      manuscriptDir: "記事",
      settingsDir: "設定",
      workTitle: "note_sample_writer",
    });
    expect(dec(path.join(NOTE_FOLDER, "設定", "plot.md"))).toContain("SNS記事");

    // 投稿の記録：番号と公開日時だけ。知らない欄を足さない（古いバージョンも読める形）
    expect(json<{ posts: unknown[]; sites: unknown[] }>(LEDGER)).toMatchObject({
      sites: [],
      posts: [
        {
          episodePath: "記事/2026-11-28_第1話 春の雨.md",
          site: "note",
          postedAt: "2026-11-28T07:16:35.000Z",
          siteEpisodeId: ID,
        },
      ],
    });
    expect(Object.keys((json<{ posts: object[] }>(LEDGER).posts)[0]).sort()).toEqual([
      "episodePath",
      "postedAt",
      "site",
      "siteEpisodeId",
    ]);

    // 控え：アカウント名・公開日時の字・扉絵のアドレス
    expect(json(RECORDS)).toMatchObject({
      account: "sample_writer",
      articles: [
        {
          id: ID,
          publishedAt: "2026-11-28T16:16:35.000+09:00",
          cover: "https://assets.st-note.com/production/uploads/images/9/cover_sample.png",
        },
      ],
    });
    expect(warned).toEqual([]);
    expect(informed).toEqual([
      "「第1話 春の雨」を「note_sample_writer」へ取り込みました（2026-11-28_第1話 春の雨.md）。" +
        "画像1枚と扉絵を作品フォルダーに保存しました。",
    ]);
    // 執筆量の基準を置き直してもらう（取り込んだ字を「今日書いた字」にしない）
    expect(changes).toEqual([{ id: "work_note_sample_writer", manuscripts: true }]);
    // 小説の作品には1つも書いていない
    expect([...disk.keys()].filter((key) => key.startsWith(NOVEL.folderPath + path.sep))).toEqual([]);
  });

  test("同じ封筒を2度受けても、1バイトも変わらず、訊かれもしない", async () => {
    await withArticle();
    const before = snapshot();
    await receive(noteBackupSample("article"));
    await receive(noteBackupSample("article"));
    expect(snapshot()).toEqual(before);
    expect(picks).toEqual([]);
    expect(informed[0]).toBe("「第1話 春の雨」は取り込み済みで、内容も同じでした。");
  });

  test("［開く］を押すと、置いた記事を開く", async () => {
    press = "開く";
    answers = ["新規作成"];
    await receive(noteBackupSample("article"));
    await settled(() => opened.length > 0);
    expect(opened).toEqual([ARTICLE]);
  });

  test("書庫が2つ以上あれば、作る場所を同じ1つの窓で選べる（作品の多い順）", async () => {
    const other = { ...NOVEL, id: "work_other", title: "別の話", folderPath: path.join(fsPathOf("second"), "別の話") };
    works = [other, NOVEL, { ...NOVEL, id: "work_novel2", title: "火の街", folderPath: path.join(LIBRARY, "火の街") }];
    answers = ["新規作成"];
    await receive(noteBackupSample("article"));
    expect(picks).toHaveLength(1);
    expect(picks[0].items.map((item) => item.detail)).toEqual([
      NOTE_FOLDER,
      path.join(fsPathOf("second"), "note_sample_writer"),
      undefined,
      undefined,
    ]);
    expect(manuscripts()).toEqual([ARTICLE]);
  });

  test("置き場を決めなければ、何も書かない", async () => {
    await receive(noteBackupSample("article"));
    expect([...disk.keys()]).toEqual([]);
    expect(works).toEqual([NOVEL]);
  });

  test("ほかの作品へ入れることもでき、次からは訊かない", async () => {
    answers = ["ほかの作品", "氷の街"];
    await receive(noteBackupSample("article"));
    const placed = path.join(NOVEL.folderPath, "2026-11-28_第1話 春の雨.md");
    expect(manuscripts()).toEqual([placed]);
    picks = [];
    await receive(noteBackupVariant("article", { id: "n2b3c4d5e6f7a", title: "晴れ間" }));
    expect(picks).toEqual([]);
    expect(manuscripts()).toEqual([placed, path.join(NOVEL.folderPath, "2026-11-28_2_晴れ間.md")]);
  });

  test("別の機械から届いた、まだ登録していないフォルダーは、作らずに登録する", async () => {
    disk.set(
      path.join(NOTE_FOLDER, ".aiwriter", "config.json"),
      enc(JSON.stringify({ schemaVersion: "0.1", workTitle: "私のnote", manuscriptDir: "記事", settingsDir: "設定", createdAt: "2026-12-01T00:00:00.000Z", kind: "essay" }))
    );
    const config = dec(path.join(NOTE_FOLDER, ".aiwriter", "config.json"));
    answers = ["登録"];
    await receive(noteBackupSample("article"));
    expect(picks[0].items[0].label).toContain("「note_sample_writer」の登録");
    // git は空のフォルダーを運ばないので「記事」は無い。それでも作品の直下でなく「記事」へ置く
    expect(dec(ARTICLE)).toContain("第1話 春の雨");
    expect(dec(path.join(NOTE_FOLDER, ".aiwriter", "config.json"))).toBe(config);
  });

  test("アカウント名も公開日時も題も読めない記事：作品を選んでもらい、日時を知らない記録として足す", async () => {
    answers = ["氷の街"];
    await receive(noteBackupSample("article-minimal"));
    expect(picks[0].placeHolder).toContain("アカウント名を読み込めませんでした");
    expect(dec(path.join(NOVEL.folderPath, `${ID}.md`))).toBe("本文だけ\n");
    expect(json<{ posts: unknown[] }>(path.join(NOVEL.folderPath, "設定", "投稿状態.json")).posts).toEqual([
      { episodePath: `${ID}.md`, site: "note", postedAt: "2026-12-23T14:30:00.000Z", importedBaseline: true, siteEpisodeId: ID },
    ]);
    // 選んでもらっただけの作品を、どのアカウントのものとも決めない
    expect("account" in json(path.join(NOVEL.folderPath, "設定", "note記事一覧.json"))).toBe(false);
    expect(warned[0]).toContain("題を読み込めなかったため、題の行は入れていません。");
  });
});

describe("手元に同じ番号の記事があって、中身が違う", () => {
  test("手元で書き直してあれば、違いを見せて選んでもらう。閉じたら手元のまま", async () => {
    await withArticle();
    disk.set(ARTICLE, enc(`${dec(ARTICLE)}\n手元で書き足した一文。\n`));
    const before = snapshot();
    await receive(noteBackupSample("article"));
    expect(diffs).toHaveLength(1);
    expect(diffs[0].left).toContain("手元で書き足した一文。");
    expect(diffs[0].right).not.toContain("手元で書き足した一文。");
    expect(picks[0].items.map((item) => item.label.replace(/^\$\([^)]+\) /u, ""))).toEqual([
      "手元のまま",
      "別のファイルで追加",
      "届いた本文へ置換",
    ]);
    expect(snapshot()).toEqual(before);
    expect(informed).toEqual(["「第1話 春の雨」は手元のままにしました。"]);
  });

  test("届いたほうが短ければ、そのことと有料の記事のことを言う（置き換えは先頭に置かない）", async () => {
    await withArticle();
    disk.set(ARTICLE, enc(`${dec(ARTICLE)}\n${"有料の部分。".repeat(200)}\n`));
    await receive(noteBackupSample("article"));
    const replace = picks[0].items[2];
    expect(replace.detail).toContain("短い");
    expect(replace.detail).toContain("有料");
    expect(picks[0].placeHolder).toMatch(/左が手元（[\d,]+字）、右が届いた本文（[\d,]+字）/u);
  });

  test("別のファイルで追加：手元は変えず、同じ封筒をもう一度受けても増えない", async () => {
    await withArticle();
    const local = dec(ARTICLE);
    answers = ["別のファイル"];
    await receive(longer(LONG_HTML));
    const sides = () => [...disk.keys()].filter((key) => key.includes(".conflict-"));
    expect(sides()).toHaveLength(1);
    expect(path.dirname(sides()[0])).toBe(path.dirname(ARTICLE));
    expect(dec(sides()[0])).toContain("書き足した長い段落。");
    expect(dec(ARTICLE)).toBe(local);

    const before = snapshot();
    answers = ["別のファイル"];
    await receive(longer(LONG_HTML));
    expect(snapshot()).toEqual(before);
    expect(informed.at(-1)).toContain("すでに");
    // 番号は手元の記事のもののまま
    expect(json<{ posts: unknown[] }>(LEDGER).posts).toHaveLength(1);
  });

  test("置換：届いた本文になり、前の文が控えに残る", async () => {
    await withArticle();
    const local = dec(ARTICLE);
    answers = ["届いた本文へ置換"];
    await receive(longer(LONG_HTML));
    expect(dec(ARTICLE)).toBe(`# 第1話 春の雨\n\n${"書き足した長い段落。".repeat(80)}\n`);
    const kept = [...disk.keys()].filter((key) => key.includes(".novelai-recovery") && key.startsWith(path.dirname(ARTICLE)));
    expect(kept.map(dec)).toEqual([local]);
    expect(changes.at(-1)).toEqual({ id: "work_note_sample_writer", manuscripts: true });
    expect(informed.at(-1)).toContain("前の文はバックアップに残っています");
  });

  test("題が空の封筒では、手元の題を消さない", async () => {
    await withArticle();
    const before = snapshot();
    await receive(noteBackupVariant("article", { title: "" }));
    expect(picks).toEqual([]);
    expect(snapshot()).toEqual(before);

    answers = ["届いた本文へ置換"];
    await receive(noteBackupVariant("article", { title: "", html: LONG_HTML, images: undefined }));
    expect(dec(ARTICLE).startsWith("# 第1話 春の雨\n\n書き足した長い段落。")).toBe(true);
    expect(json<{ articles: Array<{ title: string }> }>(RECORDS).articles[0].title).toBe("第1話 春の雨");
  });

  test("違いを見ている間に手元が変わったら、置き換えない", async () => {
    await withArticle();
    const typed = enc("# 第1話 春の雨\n\n見ている間に保存した文。\n");
    whilePicking = () => void disk.set(ARTICLE, typed);
    answers = ["届いた本文へ置換"];
    await receive(longer(LONG_HTML));
    expect(disk.get(ARTICLE)).toEqual(typed);
    expect(warned[0]).toContain("置き換えていません");
    expect(warned[0]).toContain("手元の記事が変わりました");
  });

  test("手元に保存していない変更があれば、置き換えない", async () => {
    await withArticle();
    const local = dec(ARTICLE);
    workspace.textDocuments = [
      { uri: Uri.file(ARTICLE), isDirty: true, getText: () => `${local}打ちかけ` },
    ] as unknown as typeof workspace.textDocuments;
    answers = ["届いた本文へ置換"];
    await receive(longer(LONG_HTML));
    expect(diffs[0].left).toContain("打ちかけ");
    expect(dec(ARTICLE)).toBe(local);
    expect(warned[0]).toContain("保存していない変更");
  });

  test("合本の1話・.txt の話に付いた番号なら、丸ごとの置換を出さない。小説の作品をアカウントのものにもしない", async () => {
    const novelLedger = path.join(NOVEL.folderPath, "設定", "投稿状態.json");
    const episode = path.join(NOVEL.folderPath, "本文", "第1話.txt");
    disk.set(episode, enc("　潮の匂いがした。\r\n"));
    disk.set(
      novelLedger,
      enc(JSON.stringify({ schemaVersion: "1", sites: [], posts: [{ episodePath: "本文/第1話.txt", site: "note", postedAt: "2026-12-01T00:00:00.000Z", siteEpisodeId: ID }] }))
    );
    const local = dec(episode);
    await receive(noteBackupSample("article"));
    expect(picks[0].items.map((item) => item.label).join()).not.toContain("置換");
    expect(dec(episode)).toBe(local);
    expect("account" in json(path.join(NOVEL.folderPath, "設定", "note記事一覧.json"))).toBe(false);
  });

  test("競合の印が残っている記事には触らない", async () => {
    await withArticle();
    const conflicted = "<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> x\n";
    disk.set(ARTICLE, enc(conflicted));
    await receive(noteBackupSample("article"));
    expect(dec(ARTICLE)).toBe(conflicted);
    expect(warned[0]).toContain("食い違いの印");
  });

  test("在るのに読めない記事を、「無い」とみなして作り直さない", async () => {
    await withArticle();
    const before = snapshot();
    locked.add(ARTICLE);
    await receive(noteBackupSample("article"));
    expect(warned[0]).toContain("読み込めないため");
    expect(snapshot()).toEqual(before);
  });

  test("ファイルが無くなっていたら、入れ直すかを訊く。入れ直しても記録は1件", async () => {
    await withArticle();
    disk.delete(ARTICLE);
    await receive(noteBackupSample("article"));
    expect(manuscripts()).toEqual([]);
    answers = ["新しいファイル"];
    await receive(noteBackupSample("article"));
    expect(manuscripts()).toEqual([ARTICLE]);
    expect(json<{ posts: unknown[] }>(LEDGER).posts).toHaveLength(1);
  });
});

describe("手元で書いてから note に出した記事", () => {
  const TITLE = "進みぐあいの報告（3）";
  /** 前から note の記事を書いている作品（同じ書庫） */
  const MINE: WorkEntry = { ...NOVEL, id: "work_mine", title: "noteの下書き", folderPath: path.join(LIBRARY, "noteの下書き") };
  const DRAFT = path.join(MINE.folderPath, "本文", "2026-11-28.md");
  const MINE_LEDGER = path.join(MINE.folderPath, "設定", "投稿状態.json");
  const local = `# ${TITLE}\n\n${REPORTS.縦書き}\n`;

  /** その原稿を note へ出し、ヘルパーで写した封筒 */
  function sentToNote(markdown: string, change: Record<string, unknown> = {}): string {
    const refs = noteImageCandidates(markdown).map((_image, index) => String(index + 1));
    return noteBackupVariant("article", {
      title: TITLE,
      html: buildNoteHtml(markdown, { refs }).html,
      images: refs.map((ref) => ({ ref, url: `https://assets.st-note.com/${ref}.png` })),
      ...change,
    });
  }

  function placeWork(work: WorkEntry, config: Record<string, unknown> = { kind: "essay" }): void {
    works = [...works, work];
    disk.set(
      path.join(work.folderPath, ".aiwriter", "config.json"),
      enc(JSON.stringify({ schemaVersion: "0.1", workTitle: work.title, manuscriptDir: "本文", settingsDir: "設定", createdAt: "2026-10-01T00:00:00.000Z", ...config }))
    );
  }
  const labels = (at: number) => picks[at].items.map((item) => item.label.replace(/^\$\([^)]+\) /u, ""));

  test("題が同じなら訊き、名前・更新の日時・字数を見せる。結んでも本文は1字も変わらず、置き場も訊かない", async () => {
    placeWork(MINE);
    disk.set(DRAFT, enc(local));
    answers = ["この記事と結ぶ"];
    await receive(sentToNote(local));
    expect(picks).toHaveLength(1);
    expect(picks[0].title).toBe("同じ題の記事が手元にあります。この記事ですか？");
    expect(labels(0)).toEqual(["この記事と結ぶ", "別の記事として追加", "取り込まずに終わる"]);
    expect(picks[0].items[0].detail).toMatch(/^2026-11-28\.md・「noteの下書き」・更新 2026-12-01 10:20・\d+字$/u);
    expect(picks[0].placeHolder).toMatch(/^届いた記事：進みぐあいの報告（3）・2026-11-28 公開・\d+字$/u);
    // ルビ・メモ・画像の置き場が違うだけなので、違いの窓は出さない
    expect(diffs).toEqual([]);
    expect(dec(DRAFT)).toBe(local);
    expect(manuscripts()).toEqual([DRAFT]);
    expect(json<{ posts: unknown[] }>(MINE_LEDGER).posts).toMatchObject([
      { episodePath: "本文/2026-11-28.md", site: "note", siteEpisodeId: ID, postedAt: "2026-11-28T07:16:35.000Z" },
    ]);
    // 公開日時と扉絵は控えるが、どのアカウントの作品とも決めない。空の作品も作らない
    const records = json<{ articles: unknown[] }>(path.join(MINE.folderPath, "設定", "note記事一覧.json"));
    expect(records.articles).toMatchObject([{ id: ID, cover: expect.stringContaining("https://"), publishedAt: "2026-11-28T16:16:35.000+09:00" }]);
    expect("account" in records).toBe(false);
    expect(works).toEqual([NOVEL, MINE]);
    expect(informed[0]).toContain("手元の「2026-11-28.md」と関連付けました（記事の番号だけを記録しました）。本文は変えていません。");

    // 2度目からは番号で決まる。訊かれず、1バイトも変わらない
    const before = snapshot();
    await receive(sentToNote(local));
    expect(picks).toHaveLength(1);
    expect(snapshot()).toEqual(before);
  });

  /** 作品一覧の字数と違うと、どちらの記事か見分けられない（`core/episodeCharCount.ts`。設計書6.4） */
  test("手元の記事の字数は、作品一覧と同じ数え方（その作品の付箋の印で数える）", async () => {
    placeWork(MINE, { kind: "essay", memoMarkers: ["slash", "comment"] });
    const text = `# ${TITLE}\n\n<!-- 直しの覚え書き -->\n{漢字|かんじ}の本文。\n`;
    disk.set(DRAFT, enc(text));
    answers = [];
    await receive(sentToNote(local));
    const { countEpisodeChars } = await import("../../../src/core/episodeCharCount");
    const { resolveMemoMarkers } = await import("../../../src/core/memoMarkers");
    const memoMarkers = resolveMemoMarkers(["slash", "comment"]);
    const listed = countEpisodeChars(text, { ext: ".md", excludeRuby: true, memoMarkers }).net;
    expect(picks[0].items[0].detail).toMatch(new RegExp(`・${listed}字$`, "u"));
  });

  test("届いた記事の字数も、手元と同じく題を含めて数える（字の数が同じ記事なら、2つの字数が同じになる）", async () => {
    placeWork(MINE);
    const text = `# ${TITLE}\n\n雨の駅で、始発を待っていた。\n`;
    disk.set(DRAFT, enc(text));
    answers = [];
    // まったく同じ中身なら訊かずに結ぶので、字の数を変えずに2字だけ替える
    await receive(sentToNote(text.replace("始発", "終電")));
    const shown = (line: string | undefined) => /・([\d,]+字)$/u.exec(line ?? "")?.[1];
    expect(shown(picks[0].placeHolder)).toBeTruthy();
    expect(shown(picks[0].placeHolder)).toBe(shown(picks[0].items[0].detail));
  });

  test("結んだ記事の中身が違えば、続けて違いの窓。閉じても、結んだことは残り、本文は手元のまま", async () => {
    placeWork(MINE);
    const rewritten = `# ${TITLE}\n\n${ESSAYS.雨の駅}\n`;
    disk.set(DRAFT, enc(rewritten));
    answers = ["この記事と結ぶ"];
    await receive(sentToNote(local));
    expect(labels(1)).toEqual(["手元のまま", "別のファイルで追加", "届いた本文へ置換"]);
    expect(diffs[0].left).toContain("雨の日の駅");
    expect(dec(DRAFT)).toBe(rewritten);
    expect(json<{ posts: unknown[] }>(MINE_LEDGER).posts).toHaveLength(1);
    expect(informed.at(-1)).toContain("と関連付けました。本文は手元のままです。");
  });

  test("題を変えて出した記事は、中身がほぼ同じなら訊く", async () => {
    placeWork(MINE);
    disk.set(DRAFT, enc(`# 下書き\n\n${REPORTS.縦書き}\n`));
    await receive(sentToNote(local));
    expect(picks[0].title).toBe("ほぼ同じ中身の記事が手元にあります。この記事ですか？");
  });

  test("同じ書き手の別の記事（書き出しの決まり文句が同じ）だけなら、訊かずに今までどおり置き場を訊く", async () => {
    placeWork(MINE);
    disk.set(DRAFT, enc(`# 進みぐあいの報告（4）\n\n${REPORTS.辞書}\n`));
    await receive(sentToNote(local));
    expect(picks.map((pick) => pick.title)).toEqual(["note の記事の保存先"]);
  });

  test("別の記事として追加：置き場を訊いて足し、次からは訊かない", async () => {
    placeWork(MINE);
    disk.set(DRAFT, enc(local));
    answers = ["別の記事", "新規作成"];
    await receive(sentToNote(local));
    expect(manuscripts()).toEqual([DRAFT, path.join(NOTE_FOLDER, "記事", `2026-11-28_${TITLE}.md`)]);
    expect(disk.has(MINE_LEDGER)).toBe(false);
    picks = [];
    await receive(sentToNote(local));
    expect(picks).toEqual([]);
  });

  test("取り込まずに終わる（窓を閉じても同じ）なら、何も書かない", async () => {
    placeWork(MINE);
    disk.set(DRAFT, enc(local));
    const before = snapshot();
    answers = ["取り込まずに終わる"];
    await receive(sentToNote(local));
    await receive(sentToNote(local));
    expect(snapshot()).toEqual(before);
    expect(picks.map((pick) => pick.title)).toEqual(Array(2).fill("同じ題の記事が手元にあります。この記事ですか？"));
  });

  test("2つ以上当たれば、近いものから並べて選んでもらう", async () => {
    placeWork(MINE);
    const other = path.join(MINE.folderPath, "本文", "2026-11-20.md");
    disk.set(other, enc(`# ${TITLE}\n\n${ESSAYS.冬の駅}\n`));
    disk.set(DRAFT, enc(local));
    answers = ["2026-11-20.md"];
    await receive(sentToNote(local));
    expect(picks[0].title).toBe("同じ題の記事が手元に2つあります。どの記事ですか？");
    expect(labels(0)).toEqual(["「2026-11-28.md」と結ぶ", "「2026-11-20.md」と結ぶ", "別の記事として追加", "取り込まずに終わる"]);
    expect(json<{ posts: unknown[] }>(MINE_LEDGER).posts).toMatchObject([{ episodePath: "本文/2026-11-20.md" }]);
  });

  test("種類の書かれていない SNS記事 の作品も探す。小説の作品の同じ題の話は見ない", async () => {
    disk.set(path.join(NOVEL.folderPath, "本文", "第1話.txt"), enc(`【タイトル】\n${TITLE}\n\n【本文】\n潮の匂い。\n`));
    await receive(sentToNote(local));
    expect(picks.map((pick) => pick.title)).toEqual(["note の記事の保存先"]);

    placeWork(MINE, {});
    disk.set(path.join(MINE.folderPath, "設定", "plot.md"), enc("# プロット\n\n## 形式\n\nSNS記事\n"));
    disk.set(DRAFT, enc(local));
    picks = [];
    await receive(sentToNote(local));
    expect(picks[0].title).toContain("同じ題の記事が手元にあります");
    expect(picks[0].items[0].detail).toContain("noteの下書き");
  });

  test("入れる作品が決まっていれば、その作品と同じ書庫だけを探す", async () => {
    await withArticle();
    const far = { ...MINE, id: "work_far", folderPath: path.join(fsPathOf("second"), "noteの下書き") };
    placeWork(far);
    disk.set(path.join(far.folderPath, "本文", "2026-11-28.md"), enc(local));
    await receive(sentToNote(local, { id: "n2b3c4d5e6f7a" }));
    expect(picks).toEqual([]);
    expect(manuscripts().some((key) => key.endsWith(`2026-11-28_2_${TITLE}.md`))).toBe(true);

    // アカウントの作品の中で書いた、まだ番号の無い記事には当たる（番号の付いた記事には当たらない）
    disk.set(path.join(NOTE_FOLDER, "記事", "2026-12-05.md"), enc(local));
    await receive(sentToNote(local, { id: "n3c4d5e6f7a8b" }));
    expect(picks).toHaveLength(1);
    expect(picks[0].items[0].detail).toContain("2026-12-05.md");
  });

  test("入れる作品を選んでもらったあとも、その作品の中を探す（小説の作品を選んだとき）", async () => {
    const episode = path.join(NOVEL.folderPath, "本文", "お知らせ.md");
    disk.set(episode, enc(local));
    answers = ["氷の街", "この記事と結ぶ"];
    await receive(sentToNote(local, { account: undefined }));
    expect(picks.map((pick) => pick.title)).toEqual(["note の記事を入れる作品", "同じ題の記事が手元にあります。この記事ですか？"]);
    expect(manuscripts()).toEqual([episode]);
  });

  test("投稿キットの案内が開いている・番号を書けないときは、結ばずにわけを言う", async () => {
    placeWork(MINE);
    disk.set(DRAFT, enc(local));
    const before = snapshot();
    beginPostingKitSession(MINE.id);
    try {
      answers = ["この記事と結ぶ"];
      await receive(sentToNote(local));
    } finally {
      endPostingKitSession(MINE.id);
    }
    expect(warned[0]).toContain("投稿キットの案内");
    refuseWrites = (fsPath) => fsPath.includes("投稿状態.json");
    answers = ["この記事と結ぶ"];
    await receive(sentToNote(local));
    expect(warned[1]).toContain("関連付けられませんでした");
    expect(snapshot()).toEqual(before);
  });

  test("在るのに読めない原稿があるうちは、「同じ記事は無い」とみなして足さない", async () => {
    placeWork(MINE);
    disk.set(DRAFT, enc(local));
    const before = snapshot();
    locked.add(DRAFT);
    await receive(sentToNote(local));
    expect(snapshot()).toEqual(before);
    expect(picks).toEqual([]);
    expect(warned[0]).toContain("読み込めないため");
  });
});

/**
 * 窓に答えるまでの間に、手元が変わる（2026-12-24 のレビュー）。読み直しはしていたのに、読み直したあとの
 * 食い違いを見ていなかった
 */
describe("窓を見ている間に、手元が変わったとき", () => {
  const OTHER_ID = "n0f0f0f0f0f0f";
  const DRAFT = path.join(NOTE_FOLDER, "記事", "下書き.md");
  const MOVED = path.join(NOTE_FOLDER, "記事", "改名した下書き.md");
  const SYNCED = path.join(NOTE_FOLDER, "記事", "2026-11-28_別の機械で置いた記事.md");
  const local = `# 冬の支度\n\n${ESSAYS.雨の駅}\n`;
  const arrived = (): string =>
    noteBackupVariant("article", { id: OTHER_ID, title: "冬の支度", html: buildNoteHtml(local).html, images: undefined });
  const postOf = (id: string) =>
    json<{ posts: Array<{ episodePath: string; siteEpisodeId?: string }> }>(LEDGER).posts.filter((post) => post.siteEpisodeId === id);
  /** ほかの機械で取り込んだ同じ記事が、同期で届く */
  const sync = (): void => {
    const ledger = json<{ posts: unknown[] }>(LEDGER);
    ledger.posts.push({
      episodePath: "記事/2026-11-28_別の機械で置いた記事.md",
      site: "note",
      siteEpisodeId: OTHER_ID,
      postedAt: "2026-11-28T07:16:35.000Z",
    });
    disk.set(LEDGER, enc(JSON.stringify(ledger)));
    disk.set(SYNCED, enc("# 冬の支度\n\n別の機械で直した本文。\n"));
  };

  beforeEach(async () => {
    await withArticle();
    disk.set(DRAFT, enc(`${local}\n手元で書き足した行。\n`));
  });

  test("結ぶ相手の名前が変わっていたら、番号を書かずにわけを言う。もう一度押せば結べる", async () => {
    whilePicking = () => {
      const bytes = disk.get(DRAFT);
      if (!bytes) return;
      disk.delete(DRAFT);
      disk.set(MOVED, bytes);
    };
    const ledger = dec(LEDGER);
    answers = ["この記事と結ぶ", "新しいファイル"];
    await receive(arrived());
    expect(dec(LEDGER)).toBe(ledger);
    expect(manuscripts().sort()).toEqual([ARTICLE, MOVED].sort());
    expect(picks).toHaveLength(1);
    expect(warned[0]).toContain("「下書き.md」が見つからなくなったため、関連付けていません");

    whilePicking = undefined;
    answers = ["この記事と結ぶ"];
    await receive(arrived());
    expect(postOf(OTHER_ID)).toMatchObject([{ episodePath: "記事/改名した下書き.md" }]);
  });

  test("番号を書いた直後にファイルが無くなり、「新しいファイルで追加」を選んだら、そのとおりに置く", async () => {
    refuseWrites = (fsPath) => {
      if (fsPath.includes("投稿状態.json")) disk.delete(DRAFT);
      return false;
    };
    answers = ["この記事と結ぶ", "新しいファイル"];
    await receive(arrived());
    expect(picks.at(-1)?.placeHolder).toContain("見つかりません");
    // 同じ日の記事がもうあるので、名前は _2 になる
    const placed = path.join(NOTE_FOLDER, "記事", "2026-11-28_2_冬の支度.md");
    expect(manuscripts().sort()).toEqual([ARTICLE, placed].sort());
    expect(postOf(OTHER_ID)).toMatchObject([{ episodePath: "記事/2026-11-28_2_冬の支度.md" }]);
    expect(informed.at(-1)).toContain("取り込みました");
  });

  test.each(["この記事と結ぶ", "別の記事として追加"])(
    "同じ番号の記事が同期で届いていたら、2つ目を作らず、番号も移さない：%s",
    async (answer) => {
      let after = new Map<string, string>();
      whilePicking = () => {
        sync();
        after = snapshot();
      };
      answers = [answer];
      await receive(arrived());
      expect(snapshot()).toEqual(after);
      expect(postOf(OTHER_ID)).toMatchObject([{ episodePath: "記事/2026-11-28_別の機械で置いた記事.md" }]);
      expect(warned[0]).toContain("「2026-11-28_別の機械で置いた記事.md」");
      expect(warned[0]).toContain("もう一度アイコンを押す");

      // 言われたとおりにすると、届いた記事と比べる
      whilePicking = undefined;
      await receive(arrived());
      expect(diffs).toHaveLength(1);
      expect(diffs[0].left).toContain("別の機械で直した本文。");
    }
  );

  test("届いた記録のファイルを読めないときも、「無い」とみなして足さない", async () => {
    let after = new Map<string, string>();
    whilePicking = () => {
      sync();
      locked.add(SYNCED);
      after = snapshot();
    };
    answers = ["別の記事として追加"];
    await receive(arrived());
    expect(snapshot()).toEqual(after);
    expect(warned[0]).toContain("読み込めないため、取り込んでいません");
  });
});

describe("入らなかったものを言う", () => {
  test("メモの印で始まる段落は、手元ではメモになり、note へ出すと抜けることを言う（コードの中は数えない）", async () => {
    const html = "<p>朝。</p><p>// 続きは明日</p><p>／／ ここまで</p><pre><code>// 説明\nrun()</code></pre>";
    answers = ["新規作成"];
    await receive(noteBackupVariant("article", { images: undefined, html }));
    expect(dec(ARTICLE)).toContain("// 続きは明日");
    expect(warned[0].startsWith("メモの印（// と ／／）で始まる行が2行あります。")).toBe(true);
    expect(warned[0]).toContain("取り込みました");

    // 書いてあるとおりにすれば、次からは言わない
    warned.length = 0;
    await receive(noteBackupVariant("article", { images: undefined, html }));
    expect(warned).toEqual([]);
  });

  test("コードの中の印だけなら、何も言わない。置換で入れたときは言う", async () => {
    await withArticle();
    answers = ["届いた本文へ置換"];
    await receive(noteBackupVariant("article", { images: undefined, html: "<p>朝。</p><pre><code>// 説明</code></pre>" }));
    expect(warned).toEqual([]);
    answers = ["届いた本文へ置換"];
    await receive(noteBackupVariant("article", { images: undefined, html: "<p>朝。</p><p>// 続きは明日</p>" }));
    expect(warned[0]).toContain("メモの印（// と ／／）で始まる行が1行あります。");
  });

  test("画像のアドレスが足りないときは、先にそのことを言う", async () => {
    answers = ["新規作成"];
    await receive(noteBackupVariant("article", { images: [] }));
    expect(warned[0].startsWith("画像が1枚足りません（アドレスを受信していません）。")).toBe(true);
    expect(warned[0]).toContain("取り込みました");
  });

  test("スクリプトや javascript: のリンクは入らず、落としたことを言う", async () => {
    answers = ["新規作成"];
    await receive(
      noteBackupVariant("article", {
        images: undefined,
        html: '<p onclick="x()">朝<a href="javascript:alert(1)">ここ</a></p><script>alert("悪い字")</script><table><tr><td>表</td></tr></table>',
      })
    );
    const text = dec(ARTICLE);
    expect(text).not.toMatch(/javascript|alert|onclick|悪い字/u);
    expect(text).toContain("朝ここ");
    expect(warned[0]).toContain("リンクは文字だけにしました。");
    expect(warned[0]).toContain("対応していない書式（table・tr・td）は文字だけにしました。");
    expect(warned[0]).toContain("本文でないもの（script）は入れていません。");
  });

  test.each([
    ["区切りの記号の行", "<p>前</p><p>=======</p><p>後</p>"],
    ["コードの例", "<pre><code>&lt;&lt;&lt;&lt;&lt;&lt;&lt; HEAD\nA\n=======\nB\n&gt;&gt;&gt;&gt;&gt;&gt;&gt; x</code></pre>"],
  ])("同期の食い違いの印と同じ行のある本文は、1度目から取り込まずにわけを言う：%s", async (_name, html) => {
    // 入れてしまうと、その記事が「食い違いの残ったファイル」と読まれ、次の取り込みも同期も止まる
    const text = noteBackupVariant("article", { images: undefined, html });
    answers = ["新規作成"];
    await receive(text);
    expect([...disk.keys()]).toEqual([]);
    expect(warned[0]).toContain("=======");

    // 手元に同じ番号の記事があっても同じ（置き換えを選んでから断らない）
    warned.length = 0;
    await withArticle();
    const before = snapshot();
    await receive(text);
    expect(snapshot()).toEqual(before);
    expect(picks).toEqual([]);
    expect(warned[0]).toContain("=======");
  });

  test("字も画像も残らない本文は、取り込まない", async () => {
    await receive(noteBackupVariant("article", { images: undefined, html: "<p></p><script>x</script>" }));
    expect([...disk.keys()]).toEqual([]);
    expect(warned[0]).toContain("取り込んでいません");
  });
});

describe("封筒でないもの・壊れた封筒", () => {
  test("クリップボードの中身は、動作の記録にも残さない（封筒でないもの・約束に外れた封筒とも）", async () => {
    const logged: string[] = [];
    const original = window.createOutputChannel;
    disposeLog();
    Object.assign(window, {
      createOutputChannel: () => ({ appendLine: (line: string) => logged.push(line), show() {}, dispose() {} }),
    });
    try {
      await receive("ひみつの覚え書き");
      await receive(noteBackupVariant("article", { account: "ひみつの名前", title: "ひみつの題" }));
      expect(logged.length).toBeGreaterThan(0);
      expect(logged.join("\n")).not.toContain("ひみつ");
      expect([...informed, ...warned].join("\n")).not.toContain("ひみつ");
    } finally {
      disposeLog();
      window.createOutputChannel = original;
    }
  });

  test.each([
    ["ふつうの文", "昨日の夕飯は鍋だった。", "ありませんでした"],
    ["空", "", "ありませんでした"],
  ])("%s：何も書かず、短く言う", async (_name, text, word) => {
    await receive(text);
    expect([...disk.keys()]).toEqual([]);
    expect(informed[0]).toContain(word);
    expect(informed[0]).not.toContain("鍋");
  });

  test("1つでも約束に外れていれば、取り込まずに理由を言う", async () => {
    await receive(noteBackupVariant("article", { cover: "http://example.com/x.png" }));
    expect([...disk.keys()]).toEqual([]);
    expect(picks).toEqual([]);
    expect(warned[0]).toContain("扉絵");
  });

  test("作品が1つも無ければ、次にすることを言う", async () => {
    works = [];
    await receive(noteBackupSample("article"));
    expect(warned[0]).toContain("登録");
    expect([...disk.keys()]).toEqual([]);
  });

  test("編集者モードでは取り込まない", async () => {
    workspace.getConfiguration = (() => ({
      get: <T,>(key: string, defaultValue: T): T => (key === "mode" ? ("editor" as T) : defaultValue),
    })) as typeof workspace.getConfiguration;
    await receive(noteBackupSample("article"));
    expect([...disk.keys()]).toEqual([]);
    expect(warned[0]).toContain("編集者モード");
  });
});

describe("無くなった記事と同じ名前のファイルができるとき", () => {
  const put = (more: Record<string, unknown>): void => {
    const ledger = json<{ posts: Array<Record<string, unknown>> }>(LEDGER);
    Object.assign(ledger.posts[0], more);
    disk.set(LEDGER, enc(JSON.stringify(ledger)));
    disk.delete(ARTICLE);
  };

  test("別の記事の記録なら、このバージョンが知らない欄も引き継がない", async () => {
    await withArticle();
    put({ siteEpisodeId: "n0f0f0f0f0f0f", siteEpisodeIdChecked: "n0f0f0f0f0f0f", visibility: "限定" });
    await receive(noteBackupSample("article"));
    expect(manuscripts()).toEqual([ARTICLE]);
    const posts = json<{ posts: Array<Record<string, unknown>> }>(LEDGER).posts;
    expect(posts).toMatchObject([{ siteEpisodeId: ID }]);
    expect(Object.keys(posts[0]).sort()).toEqual(["episodePath", "postedAt", "site", "siteEpisodeId"]);
  });

  test("同じ記事を入れ直したのなら、知らない欄は残る", async () => {
    await withArticle();
    put({ visibility: "限定" });
    answers = ["新しいファイル"];
    await receive(noteBackupSample("article"));
    expect(manuscripts()).toEqual([ARTICLE]);
    expect(json<{ posts: unknown[] }>(LEDGER).posts).toMatchObject([{ siteEpisodeId: ID, visibility: "限定" }]);
  });
});

test.each([
  ["先の記録のファイルが無い", ["書いていない記事/無い.md", undefined]],
  ["あとの記録のファイルが無い", [undefined, "書いていない記事/無い.md"]],
])("同じ番号の記録が2件あれば、ファイルの在るほうと照らす（%s）", async (_name, paths) => {
  await withArticle();
  const ledger = json<{ posts: Array<Record<string, unknown>> }>(LEDGER);
  const [post] = ledger.posts;
  ledger.posts = paths.map((episodePath) => ({ ...post, ...(episodePath ? { episodePath } : {}) }));
  disk.set(LEDGER, enc(JSON.stringify(ledger)));
  picks.length = 0;
  await receive(noteBackupSample("article"));
  expect(picks).toHaveLength(0);
  expect(manuscripts()).toEqual([ARTICLE]);
  expect(informed.at(-1)).toContain("取り込み済み");
});

describe("途中で書けない・読めない", () => {
  test("番号を記録できなくても、もう一度受ければ、2つ目を作らずに番号だけが入る", async () => {
    refuseWrites = (fsPath) => fsPath.includes("投稿状態.json");
    answers = ["新規作成"];
    await receive(noteBackupSample("article"));
    expect(manuscripts()).toEqual([ARTICLE]);
    expect(warned[0]).toContain("番号を、投稿の記録に保存できませんでした");

    refuseWrites = undefined;
    await receive(noteBackupSample("article"));
    expect(manuscripts()).toEqual([ARTICLE]);
    expect(json<{ posts: unknown[] }>(LEDGER).posts).toMatchObject([{ siteEpisodeId: ID }]);
    expect(informed.at(-1)).toContain("番号だけを記録しました");
  });

  test("投稿キットで出した記録がある同じ中身の記事には、番号だけを足す（日時を塗り替えない）", async () => {
    await withArticle();
    const ledger = json<{ posts: Array<Record<string, unknown>> }>(LEDGER);
    delete ledger.posts[0].siteEpisodeId;
    ledger.posts[0].postedAt = "2026-11-28T08:00:00.000Z";
    disk.set(LEDGER, enc(JSON.stringify(ledger)));
    await receive(noteBackupSample("article"));
    expect(manuscripts()).toEqual([ARTICLE]);
    expect(json<{ posts: unknown[] }>(LEDGER).posts).toEqual([
      { episodePath: "記事/2026-11-28_第1話 春の雨.md", site: "note", postedAt: "2026-11-28T08:00:00.000Z", siteEpisodeId: ID },
    ]);
  });

  test("扉絵の控えだけ書けなかったら、記事は入れて、書けなかったことを先に言う", async () => {
    refuseWrites = (fsPath) => fsPath.includes("note記事一覧.json");
    answers = ["新規作成"];
    await receive(noteBackupSample("article"));
    expect(manuscripts()).toEqual([ARTICLE]);
    expect(warned[0].startsWith("公開日時と扉絵のアドレスを記録できませんでした")).toBe(true);
  });

  test("入れる先の投稿の記録が壊れていたら、直さずに止める", async () => {
    await withArticle();
    disk.set(LEDGER, enc("{ 壊れた"));
    const before = snapshot();
    await receive(noteBackupVariant("article", { id: "n2b3c4d5e6f7a", title: "晴れ間" }));
    expect(snapshot()).toEqual(before);
    expect(warned[0]).toContain("取り込んでいません");
  });

  test("ほかの作品の投稿の記録が読めないだけなら入れて、確かめていないことを言う", async () => {
    await withArticle();
    disk.set(path.join(NOVEL.folderPath, "設定", "投稿状態.json"), enc("{ 壊れた"));
    await receive(noteBackupVariant("article", { id: "n2b3c4d5e6f7a", title: "晴れ間" }));
    expect(manuscripts()).toHaveLength(2);
    expect(warned[0]).toContain("「氷の街」の投稿の記録を読み込めなかった");
  });

  test("控えを読めない作品があるうちは、「まだ無い」と言って作品を作らない", async () => {
    await withArticle();
    disk.set(RECORDS, enc("{ 壊れた"));
    const before = snapshot();
    // 別のアカウントの記事。どの作品がそのアカウントかを決められない
    await receive(noteBackupVariant("article", { id: "n2b3c4d5e6f7a", account: "other_writer" }));
    expect(snapshot()).toEqual(before);
    expect(picks).toEqual([]);
    expect(warned[0]).toContain("決められませんでした");
  });

  test("投稿キットの案内が開いている作品には入れない（案内の保存を止めない）", async () => {
    await withArticle();
    const before = snapshot();
    beginPostingKitSession("work_note_sample_writer");
    try {
      await receive(noteBackupVariant("article", { id: "n2b3c4d5e6f7a", title: "晴れ間" }));
    } finally {
      endPostingKitSession("work_note_sample_writer");
    }
    expect(snapshot()).toEqual(before);
    expect(warned[0]).toContain("投稿キット");
  });

  test("窓に答える前に次の封筒が届いたら断り、記事を2つ作らない", async () => {
    answers = ["新規作成"];
    whilePicking = async () => {
      whilePicking = undefined;
      await importNoteBackup(deps);
    };
    await receive(noteBackupSample("article"));
    expect(manuscripts()).toEqual([ARTICLE]);
    expect(informed[0]).toContain("終わっていません");
  });
});

describe("一覧とマガジン", () => {
  test("一覧：控えに入れ、まだ手元に無い記事の数と取り込み方を言う。2度目は1バイトも変わらない", async () => {
    await withArticle();
    await receive(noteBackupSample("list"));
    expect(json<{ articles: Array<{ id: string; listDate?: string }> }>(RECORDS).articles.map((one) => [one.id, one.listDate])).toEqual([
      [ID, "2026年11月28日 16:16"],
      ["n2b3c4d5e6f7a", undefined],
    ]);
    expect(informed[0]).toBe(
      "note の記事の一覧（2件）を「note_sample_writer」に記録しました。" +
        "まだ手元にない記事が1件あります。その記事の画面でアイコンを押すと取り込めます。"
    );
    const before = snapshot();
    await receive(noteBackupSample("list"));
    expect(snapshot()).toEqual(before);
    expect(informed[1]).toContain("前に記録したものと同じでした");
  });

  test("マガジンの並び：途中までなら途中と言い、よその記事は番号と題だけ・数にも入れない", async () => {
    await withArticle();
    await receive(noteBackupSample("magazine-partial"));
    expect(json(MAGAZINE)).toEqual({
      schemaVersion: "1",
      id: "m0a1b2c3d4e5f",
      title: "短編集",
      total: 3,
      readAt: "2026-12-23T14:30:00.000Z",
      items: [
        { kind: "note", id: ID, title: "第1話 春の雨", own: true },
        { kind: "note", id: "n9f8e7d6c5b4a", title: "よその記事", own: false },
      ],
    });
    expect(informed[0].startsWith("マガジン「短編集」は、3件のうち2件まで届きました。")).toBe(true);
    expect(informed[0]).toContain("本人の記事は、どれも手元にあります。");
    const before = snapshot();
    await receive(noteBackupSample("magazine-partial"));
    expect(snapshot()).toEqual(before);
  });

  test("並びに無くなった記事を外さず、知らない項目（小説の話）も残す。前の並びは控えに残る", async () => {
    await withArticle();
    await receive(noteBackupSample("magazine-partial"));
    const edited = json<{ items: unknown[] }>(MAGAZINE);
    edited.items.push({ kind: "episode", work: "氷の街", path: "本文/第1話.txt" });
    disk.set(MAGAZINE, enc(JSON.stringify(edited)));
    await receive(
      noteBackupVariant("magazine-partial", {
        title: "短編集（改）",
        readAt: "2026-12-25T00:00:00.000Z",
        articles: [{ id: "n2b3c4d5e6f7a", title: "晴れ間", own: true }],
      })
    );
    // 名前は初めの題のまま（番号で照らす）
    const value = json<{ title: string; items: Array<{ id?: string; kind: string }> }>(MAGAZINE);
    expect(value.title).toBe("短編集（改）");
    expect(value.items.map((item) => item.id ?? item.kind)).toEqual([ID, "n9f8e7d6c5b4a", "episode", "n2b3c4d5e6f7a"]);
    expect([...disk.keys()].some((key) => key.includes(".novelai-recovery") && key.startsWith(path.dirname(MAGAZINE)))).toBe(true);
  });

  test("マガジンの一覧：マガジンごとに題と件数を控える。並びはまだ無い", async () => {
    answers = ["新規作成"];
    await receive(noteBackupSample("magazines"));
    expect(json(MAGAZINE)).toMatchObject({ id: "m0a1b2c3d4e5f", title: "短編集", total: 3, items: [] });
    expect(json(path.join(NOTE_FOLDER, "マガジン", "日記.json"))).toMatchObject({ id: "m1b2c3d4e5f6a", title: "日記", items: [] });
    expect(informed[0]).toContain("マガジン2つの題");
    // アカウント名を控えたので、次の記事は訊かずに入る
    picks = [];
    await receive(noteBackupSample("article"));
    expect(picks).toEqual([]);
    expect(manuscripts()).toEqual([ARTICLE]);
  });

  test("読めないマガジンのファイルがあるうちは、新しいマガジンのファイルを作らない（同じマガジンが2つになる）", async () => {
    await withArticle();
    const broken = path.join(NOTE_FOLDER, "マガジン", "たんぺん.json");
    disk.set(broken, enc("{ 壊れた"));
    const before = snapshot();
    await receive(noteBackupSample("magazine-partial"));
    expect(snapshot()).toEqual(before);
    expect(failed[0]).toContain("たんぺん.json");

    // 壊れてはいないが読めない（つかまれている）ときも同じ
    disk.set(broken, enc("{}"));
    locked.add(broken);
    failed.length = 0;
    await receive(noteBackupSample("magazine-partial"));
    expect(disk.has(MAGAZINE)).toBe(false);
  });
});

/** 作者の決定 2026-12-28「扉絵も本文の画像も保存」 */
describe("画像と扉絵の保存", () => {
  const html = (...refs: string[]) => `<p>朝。</p>${refs.map((ref) => `<img data-ref="${ref}">`).join("")}<p>夜。</p>`;
  const url = (ref: string) => `https://assets.st-note.com/production/${ref}.png`;
  const withImages = (refs: string[], change: Record<string, unknown> = {}) =>
    noteBackupVariant("article", { html: html(...refs), images: refs.map((ref) => ({ ref, url: url(ref) })), ...change });
  const images = () => json<{ articles: Array<{ images?: unknown }> }>(RECORDS).articles[0].images;
  const src = (n: number, extension = "png") => `画像/2026-11-28_第1話%20春の雨-${n}.${extension}`;
  const file = (n: number, extension = "png") => path.join(path.dirname(IMAGE), `2026-11-28_第1話 春の雨-${n}.${extension}`);
  /** 画像を保存しないバージョンで取り込んだところ（本文はアドレスのまま・控えに組が無い・扉絵が無い） */
  async function withOldArticle(refs: string[]): Promise<string> {
    answers = ["新規作成"];
    await receive(withImages(refs));
    const old = `# 第1話 春の雨\n\n朝。\n\n${refs.map((ref) => `![](${url(ref)})\n\n`).join("")}夜。\n`;
    disk.set(ARTICLE, enc(old));
    for (const key of [...pictures(), COVER]) disk.delete(key);
    const records = json<{ articles: Array<Record<string, unknown>> }>(RECORDS);
    delete records.articles[0].images;
    disk.set(RECORDS, enc(`${JSON.stringify(records, null, 2)}\n`));
    picks = [];
    informed.length = 0;
    warned.length = 0;
    changes = [];
    visited = [];
    return old;
  }

  test("本文の画像は「画像」フォルダーへ、扉絵は扉絵の枠の場所へ入り、アドレスと道の組を控える", async () => {
    await withArticle();
    expect(disk.get(IMAGE)).toEqual(picture(IMAGE_URL));
    expect(disk.get(COVER)).toEqual(picture(COVER_URL));
    expect(images()).toEqual([{ url: IMAGE_URL, src: IMAGE_SRC }]);
    expect([...visited].sort()).toEqual([COVER_URL, IMAGE_URL].sort());
  });

  test("もう一度取り込んでも、読みに行かず、何も増えない", async () => {
    await withArticle();
    const before = snapshot();
    visited = [];
    await receive(noteBackupSample("article"));
    expect(visited).toEqual([]);
    expect(snapshot()).toEqual(before);
    expect(informed).toEqual(["「第1話 春の雨」は取り込み済みで、内容も同じでした。"]);
  });

  test("メモの行と画像のある記事も、もう一度取り込んで「中身が違う」と言わない（控えの組でそろえる）", async () => {
    // note へ出した形ではメモの行が抜けるので、組でそろえないと「違う」になる
    const text = withImages(["1"], { html: `<p>// 続きは明日</p>${html("1")}` });
    answers = ["新規作成"];
    await receive(text);
    picks = [];
    await receive(text);
    expect(picks).toEqual([]);
    expect(informed.at(-1)).toContain("内容も同じでした");
  });

  test("1枚だけ読めなければ、その画像はアドレスのまま。記事とほかの画像は入り、枚数を先に言う", async () => {
    answerOf = (asked) => (asked === url("b") ? new Response("", { status: 503 }) : undefined);
    answers = ["新規作成"];
    await receive(withImages(["a", "b", "c"]));
    expect(dec(ARTICLE)).toBe(`# 第1話 春の雨\n\n朝。\n\n![](${src(1)})\n\n![](${url("b")})\n\n![](${src(2)})\n\n夜。\n`);
    expect(disk.get(file(2))).toEqual(picture(url("c")));
    expect(warned[0]).toBe(
      "画像1枚を手元に保存できませんでした（本文の画像は note のアドレスのままです）。もう一度アイコンを押し、知らせの［画像の保存］を押すと保存し直せます。" +
        "「第1話 春の雨」を「note_sample_writer」へ取り込みました（2026-11-28_第1話 春の雨.md）。画像2枚と扉絵を作品フォルダーに保存しました。"
    );

    // 書いてあるとおりにもう一度押すと、残りの1枚を保存するボタンが出る
    answerOf = undefined;
    press = "画像の保存";
    await receive(withImages(["a", "b", "c"]));
    await settled(() => informed.some((message) => message.includes("保存した画像に置き換えました")));
    expect(dec(ARTICLE)).toContain(`![](${src(3)})`);
    expect(dec(ARTICLE)).not.toContain("https://");
    expect(images()).toHaveLength(3);
  });

  test("全部読めなくても（通信が無い・ブラウザ版で断られた）、記事は入る", async () => {
    answerOf = () => Promise.reject(new TypeError("fetch failed"));
    answers = ["新規作成"];
    await receive(withImages(["a", "b"]));
    expect(dec(ARTICLE)).toContain(`![](${url("a")})\n\n![](${url("b")})`);
    expect(json<{ posts: unknown[] }>(LEDGER).posts).toHaveLength(1);
    expect(pictures()).toEqual([]);
    expect(disk.has(COVER)).toBe(false);
    expect(warned[0].startsWith("画像2枚と扉絵を手元に保存できませんでした")).toBe(true);
    // 英語の生の文は画面に出さない
    expect(warned[0]).not.toContain("fetch");

    // 扉絵は、もう一度押せば訊かれずに入る
    answerOf = undefined;
    await receive(withImages(["a", "b"]));
    expect(disk.get(COVER)).toEqual(picture(COVER_URL));
    expect(picks.map((pick) => pick.title)).toEqual(["note の記事の保存先"]);
  });

  test.each([
    ["別のサイト", "https://example.com/a.png"],
    ["名前の似たサイト", "https://assets.st-note.com.example.com/a.png"],
    ["note の別の場所", "https://note.com/a.png"],
    ["ポートつき", "https://assets.st-note.com:8443/a.png"],
    ["名前とパスワードつき", "https://user:pass@assets.st-note.com/a.png"],
  ])("note の画像の置き場でなければ、1度も読みに行かない：%s", async (_name, elsewhere) => {
    answers = ["新規作成"];
    await receive(withImages(["1"], { images: [{ ref: "1", url: elsewhere }], cover: elsewhere }));
    expect(visited).toEqual([]);
    expect(dec(ARTICLE)).toContain(`![](${elsewhere})`);
    // やり直しても変わらないので、勧めない
    expect(warned[0]).toContain("画像1枚と扉絵を手元に保存できませんでした（本文の画像は note のアドレスのままです）。「");
  });

  test("転送で外へ出されたら追わない。同じ置き場の中の転送は追う", async () => {
    answerOf = (asked) =>
      asked === url("a")
        ? new Response(null, { status: 302, headers: { location: "https://example.com/x.png" } })
        : asked === url("b")
          ? new Response(null, { status: 302, headers: { location: "/moved.png" } })
          : undefined;
    answers = ["新規作成"];
    await receive(withImages(["a", "b"]));
    expect(visited.filter((asked) => asked !== COVER_URL).sort()).toEqual([url("a"), url("b"), "https://assets.st-note.com/moved.png"].sort());
    expect(dec(ARTICLE)).toContain(`![](${url("a")})\n\n![](${src(1)})`);
  });

  test.each<[string, Uint8Array]>([
    ["大きすぎる", new Uint8Array([...PNG, ...new Uint8Array(5 * 1000 * 1000)])],
    ["画像でない", enc("<html>PNG と名乗るページ</html>")],
    ["本文に置けない形（WebP）", new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])],
  ])("%s ものは、PNG と名乗っても置かない", async (_name, bytes) => {
    answerOf = (asked) =>
      asked === url("a") ? new Response(bytes as never, { status: 200, headers: { "content-type": "image/png" } }) : undefined;
    answers = ["新規作成"];
    await receive(withImages(["a"]));
    expect(pictures()).toEqual([]);
    expect(dec(ARTICLE)).toContain(`![](${url("a")})`);
    expect(warned[0]).toContain("画像1枚を手元に保存できませんでした");
  });

  test("拡張子は中身で決める。扉絵の中身が JPEG でも、投稿ヘルパーへは JPEG として渡る", async () => {
    answerOf = (asked) => new Response(picture(asked, JPEG), { status: 200, headers: { "content-type": "image/png" } });
    answers = ["新規作成"];
    await receive(withImages(["a"]));
    expect(disk.get(file(1, "jpg"))).toEqual(picture(url("a"), JPEG));
    expect(dec(ARTICLE)).toContain(`![](${src(1, "jpg")})`);
    const { noteCoverForEnvelope } = await import("../../../src/features/noteCoverHost");
    const work = works.find((one) => one.folderPath === NOTE_FOLDER);
    const { cover } = await noteCoverForEnvelope({ workFolder: NOTE_FOLDER, episodePath: ARTICLE, images: [], work });
    expect(cover?.mime).toBe("image/jpeg");
  });

  test("在る扉絵と画像は上書きしない。画像は次の番号になる", async () => {
    const mine = picture("作者の扉絵");
    const other = picture("前からある画像");
    disk.set(COVER, mine);
    disk.set(IMAGE, other);
    // もうフォルダーが在るので、作らずに登録する
    answers = ["登録"];
    await receive(withImages(["a"]));
    expect(disk.get(COVER)).toBe(mine);
    expect(disk.get(IMAGE)).toBe(other);
    expect(disk.get(file(2))).toEqual(picture(url("a")));
    expect(informed[0]).toContain("画像1枚を作品フォルダーに保存しました。");

    visited = [];
    await receive(withImages(["a"]));
    expect(visited).toEqual([]);
    expect(disk.get(COVER)).toBe(mine);
  });

  test("記事を書けなかったら、置いた画像も消える", async () => {
    refuseWrites = (fsPath) => fsPath.includes(`記事${path.sep}2026-11-28`);
    answers = ["新規作成"];
    await receive(withImages(["a", "b"]));
    expect(warned[0]).toContain("取り込んでいません");
    expect(manuscripts()).toEqual([]);
    expect(pictures()).toEqual([]);
    expect(disk.has(COVER)).toBe(false);
  });

  test("note で本文だけを直したら、違いの窓には画像の書き方の違いを並べない。置換では、前の画像を使い回す", async () => {
    answers = ["新規作成"];
    await receive(withImages(["a"]));
    visited = [];
    answers = ["届いた本文へ置換"];
    await receive(withImages(["a", "b"], { html: `<p>直した朝。</p>${html("a", "b")}` }));
    expect(diffs[0].left).toContain(src(1));
    expect(diffs[0].right).toContain(src(1));
    expect(visited).toEqual([url("b")]);
    expect(dec(ARTICLE)).toBe(`# 第1話 春の雨\n\n直した朝。\n\n朝。\n\n![](${src(1)})\n\n![](${src(2)})\n\n夜。\n`);
    expect(pictures()).toHaveLength(2);
    expect(images()).toHaveLength(2);
    expect(informed.at(-1)).toContain("画像1枚を作品フォルダーに保存しました。");
  });

  test("手元のままを選べば、画像も読みに行かない", async () => {
    answers = ["新規作成"];
    await receive(withImages(["a"]));
    const before = snapshot();
    visited = [];
    await receive(withImages(["a", "b"], { html: `<p>直した朝。</p>${html("a", "b")}` }));
    expect(visited).toEqual([]);
    expect(snapshot()).toEqual(before);
  });

  test.each(["手元のまま", "別のファイル"])("手元で直した記事でも、扉絵の枠が空なら扉絵を保存する（%s）", async (answer) => {
    answers = ["新規作成"];
    await receive(withImages(["a"]));
    // 扉絵を保存しなかった頃に取り込んだ記事の形
    disk.delete(COVER);
    const kept = dec(ARTICLE);
    answers = [answer];
    await receive(withImages(["a"], { html: `<p>直した朝。</p>${html("a")}` }));
    expect(disk.has(COVER)).toBe(true);
    expect(dec(ARTICLE)).toBe(kept);
    expect(informed.at(-1)).toContain("扉絵を作品フォルダーに保存しました。");
    // 在る扉絵は替えない
    disk.set(COVER, enc("作者の扉絵"));
    answers = [answer];
    await receive(withImages(["a"], { html: `<p>また直した朝。</p>${html("a")}` }));
    expect(dec(COVER)).toBe("作者の扉絵");
  });

  test("別のファイルで追加：届いた本文の画像も保存し、同じものをもう一度受けても増えない", async () => {
    answers = ["新規作成"];
    await receive(withImages(["a"]));
    const changed = withImages(["a", "b"], { html: `<p>直した朝。</p>${html("a", "b")}` });
    answers = ["別のファイル"];
    await receive(changed);
    const side = [...disk.keys()].find((key) => key.includes(".conflict-"));
    expect(dec(side ?? "")).toContain(`![](${src(1)})\n\n![](${src(2)})`);
    const before = snapshot();
    answers = ["別のファイル"];
    await receive(changed);
    expect(snapshot()).toEqual(before);
  });

  test("置換を書けなかったら、置いた画像も消える", async () => {
    answers = ["新規作成"];
    await receive(withImages(["a"]));
    const before = pictures();
    // 画像を読んでいる間に、手元の記事が変わる
    answerOf = () => {
      disk.set(ARTICLE, enc(`${dec(ARTICLE)}\n外で足した一文。\n`));
      return undefined;
    };
    answers = ["届いた本文へ置換"];
    await receive(withImages(["b"], { html: `<p>直した朝。</p>${html("b")}` }));
    expect(warned.at(-1)).toContain("置き換えていません");
    expect(dec(ARTICLE)).toContain("外で足した一文。");
    expect(pictures()).toEqual(before);
    expect(images()).toHaveLength(1);
  });

  describe("画像を保存しないバージョンで取り込んだ記事", () => {
    test("扉絵は訊かずに保存する。本文は書き換えず、ボタンを置く", async () => {
      const old = await withOldArticle(["a", "b"]);
      await receive(withImages(["a", "b"]));
      expect(picks).toEqual([]);
      expect(dec(ARTICLE)).toBe(old);
      expect(disk.get(COVER)).toEqual(picture(COVER_URL));
      expect(visited).toEqual([COVER_URL]);
      expect(pictures()).toEqual([]);
      expect(informed).toEqual([
        "「第1話 春の雨」は取り込み済みで、内容も同じでした。扉絵を作品フォルダーに保存しました。" +
          "本文の画像2枚は note のアドレスのままです。",
      ]);
      // 何度受けても同じ（扉絵は1度だけ）
      const before = snapshot();
      await receive(withImages(["a", "b"]));
      expect(snapshot()).toEqual(before);
    });

    test("ボタンを押すと保存して道に替え、前の文が控えに残る。次からは何も言わない", async () => {
      const old = await withOldArticle(["a", "b"]);
      press = "画像の保存";
      await receive(withImages(["a", "b"]));
      await settled(() => informed.length === 2);
      expect(dec(ARTICLE)).toBe(`# 第1話 春の雨\n\n朝。\n\n![](${src(1)})\n\n![](${src(2)})\n\n夜。\n`);
      expect(informed[1]).toBe("「2026-11-28_第1話 春の雨.md」の画像2枚を保存し、本文の画像を、保存した画像に置き換えました。");
      expect([...disk].some(([key, bytes]) => key.includes(".novelai-recovery") && new TextDecoder().decode(bytes) === old)).toBe(true);
      // 今日書いた字を消さない
      expect(changes.every((change) => !change.manuscripts)).toBe(true);

      press = undefined;
      visited = [];
      const before = snapshot();
      await receive(withImages(["a", "b"]));
      expect(snapshot()).toEqual(before);
      expect(visited).toEqual([]);
      expect(informed[2]).toBe("「第1話 春の雨」は取り込み済みで、内容も同じでした。");
    });

    test("読んでいる間に手元で書き足した字を、戻さない", async () => {
      await withOldArticle(["a"]);
      answerOf = (asked) => {
        if (asked === url("a")) disk.set(ARTICLE, enc(`${dec(ARTICLE)}\n待つ間に書いた一文。\n`));
        return undefined;
      };
      press = "画像の保存";
      await receive(withImages(["a"]));
      await settled(() => informed.length === 2);
      expect(dec(ARTICLE)).toContain(`![](${src(1)})`);
      expect(dec(ARTICLE)).toContain("待つ間に書いた一文。");
    });

    test("1枚も読めなければ、本文はそのまま", async () => {
      const old = await withOldArticle(["a"]);
      answerOf = () => new Response("", { status: 500 });
      press = "画像の保存";
      await receive(withImages(["a"]));
      await settled(() => warned.length >= 2);
      expect(dec(ARTICLE)).toBe(old);
      expect(pictures()).toEqual([]);
      expect(warned.at(-1)).toContain("画像1枚を手元に保存できませんでした");
    });

    test.each<[string, () => void, string]>([
      [
        "保存していない変更がある",
        () => {
          workspace.textDocuments = [{ uri: Uri.file(ARTICLE), isDirty: true, getText: () => "打ちかけ", version: 1 }] as never;
        },
        "保存していない変更",
      ],
      ["投稿キットの案内が開いている", () => beginPostingKitSession("work_note_sample_writer"), "投稿キット"],
      ["競合の印がある", () => disk.set(ARTICLE, enc(`<<<<<<< HEAD\n${dec(ARTICLE)}=======\n>>>>>>> x\n`)), "食い違いの印"],
      ["名前が変わった", () => disk.delete(ARTICLE), "見つからない"],
      ["前の文を控えられない", () => (refuseWrites = (fsPath) => fsPath.includes(".novelai-recovery")), "書き換えていません"],
    ])("%s ときは、書き換えずに断り、画像も残さない", async (_name, prepare, word) => {
      await withOldArticle(["a"]);
      let release: (value: string) => void = () => undefined;
      const pressed = new Promise<string>((resolve) => {
        release = resolve;
      });
      const inform = window.showInformationMessage;
      window.showInformationMessage = (async (message: string, ...buttons: unknown[]) => {
        informed.push(message);
        return buttons.includes("画像の保存") ? pressed : undefined;
      }) as unknown as typeof window.showInformationMessage;
      await receive(withImages(["a"]));
      prepare();
      const before = disk.get(ARTICLE);
      try {
        release("画像の保存");
        await settled(() => warned.length + failed.length > 0);
      } finally {
        endPostingKitSession("work_note_sample_writer");
        window.showInformationMessage = inform;
      }
      expect([...warned, ...failed].join("\n")).toContain(word);
      expect(disk.get(ARTICLE)).toEqual(before);
      expect(pictures()).toEqual([]);
    });

    test("ボタンを押さずに置いても、次の取り込みは断られない", async () => {
      await withOldArticle(["a"]);
      window.showInformationMessage = ((message: string) => {
        informed.push(message);
        return new Promise(() => undefined);
      }) as unknown as typeof window.showInformationMessage;
      await receive(withImages(["a"]));
      await receive(withImages(["a"]));
      expect(informed).toHaveLength(2);
      expect(informed[1]).not.toContain("終わっていません");
    });
  });
});

/** 待たずに動く後の処理（知らせのボタン）が済むまで */
async function settled(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !done(); tries++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done(), JSON.stringify({ informed, warned, failed })).toBe(true);
}

describe("ヘルパーから届いた記事の、目次と埋め込み", () => {
  test("note の目次は入らず、字に化けたカードはアドレスの行になる。同じ封筒の2度目は変わらない", async () => {
    const html =
      '<h2>目次</h2><ol><li>朝</li></ol><h2>朝</h2><p>駅の朝。</p>' +
      '<p><a href="https://rawi.example/a"><strong>春の駅</strong> 雨の日の話です。 rawi.example</a></p>';
    answers = ["新規作成"];
    await receive(longer(html));
    expect(dec(ARTICLE)).toBe("# 第1話 春の雨\n\n## 朝\n\n駅の朝。\n\nhttps://rawi.example/a\n");
    const before = snapshot();
    await receive(longer(html));
    expect(snapshot()).toEqual(before);
  });
});

describe("note のエクスポート（ZIP）", () => {
  const ZIP = fsPathOf(`downloads/${NOTE_EXPORT_NAME}`);
  const NOTE_LINK = "https://note.com/sample_writer/n/n9f8e7d6c5b4a";
  const NEW: SampleArticle = {
    id: "n2b3c4d5e6f7a",
    title: "夏の駅",
    date: "2026-07-01 21:00:00",
    html: `<p>駅の<b>朝</b>。</p><figure name="f"><img src="/assets/n2b3c4d5e6f7a_a.png" alt="" width="1" height="1"></figure><p><a href="${NOTE_LINK}">${NOTE_LINK}</a></p>`,
  };
  const NEXT: SampleArticle = { id: "n3c4d5e6f7a8b", title: "秋の駅", html: "<p>秋の話。</p>" };
  const DRAFT: SampleArticle = { id: "n4d5e6f7a8b9c", title: "", html: "<p>書きかけの話。</p>", draft: true };
  type Row = { label: string; description?: string; detail?: string; picked?: boolean; kind?: number };
  let lists: Row[][] = [];
  /** 一覧で印を付ける物。省けば、初めから付いている物のまま */
  let choose: ((row: Row) => boolean) | undefined;

  beforeEach(() => {
    lists = [];
    choose = undefined;
    const single = window.showQuickPick as unknown as (items: Row[], options: object) => Promise<unknown>;
    window.showQuickPick = (async (items: Row[], options: { canPickMany?: boolean }) => {
      if (!options.canPickMany) return single(items, options);
      lists.push(items);
      return items.filter((row) => row.kind === undefined && (choose ? choose(row) : row.picked === true));
    }) as unknown as typeof window.showQuickPick;
  });

  const bring = async (articles: readonly SampleArticle[], images: readonly string[] = ["n2b3c4d5e6f7a_a.png"]) => {
    const zip = noteExportZip(articles, images);
    disk.set(ZIP, zip);
    await importNoteExportFile(ZIP, deps);
    expect(disk.get(ZIP), "ZIP が変わった").toBe(zip);
    expect(visited, "note へ読みに行った").toEqual([]);
  };
  const article = (name: string) => path.join(NOTE_FOLDER, "記事", name);
  const labels = () => lists.at(-1)!.map((row) => row.label);

  test("手元に無い公開の記事をまとめて入れる。置き場は1度だけ訊き、下書きは初めは選ばれていない", async () => {
    answers = ["新規作成"];
    await bring([NEW, NEXT, DRAFT]);

    expect(picks).toHaveLength(1);
    expect(labels()).toEqual(["まだ手元に無い記事（2本）", "秋の駅", "夏の駅", "下書き（1本）", "（題なし）書きかけの話。"]);
    expect(dec(article("2026-07-01_夏の駅.md"))).toBe(`# 夏の駅\n\n駅の**朝**。\n\n![](画像/2026-07-01_夏の駅-1.png)\n\n${NOTE_LINK}\n`);
    expect(disk.get(article(path.join("画像", "2026-07-01_夏の駅-1.png")))).toEqual(samplePng("n2b3c4d5e6f7a_a.png"));
    expect(dec(article("2026-11-28_秋の駅.md"))).toBe("# 秋の駅\n\n秋の話。\n");
    expect(json<{ posts: Array<{ siteEpisodeId: string; postedAt: string }> }>(LEDGER).posts.map((post) => [post.siteEpisodeId, post.postedAt]).sort()).toEqual([
      ["n2b3c4d5e6f7a", "2026-07-01T12:00:00.000Z"],
      ["n3c4d5e6f7a8b", "2026-11-27T22:16:35.000Z"],
    ]);
    expect(manuscripts()).toHaveLength(2);
    expect([...snapshot().values()].filter((text) => text.includes("note-export.invalid")), "仮のアドレスが残った").toEqual([]);
    expect(warned).toEqual([]);
    expect(informed).toEqual(["記事2本を取り込みました。"]);
    // 執筆量の基準の置き直しは、作品ごとに1回
    expect(changes).toEqual([{ id: "work_note_sample_writer", manuscripts: true }]);
  });

  test("2度目は、同じ記事を出さず、1バイトも変わらない", async () => {
    answers = ["新規作成"];
    choose = () => true;
    await bring([NEW, NEXT, DRAFT]);
    const before = snapshot();
    informed.length = 0;
    await bring([NEW, NEXT, DRAFT]);
    expect(snapshot()).toEqual(before);
    expect(lists).toHaveLength(1);
    expect(informed).toEqual(["note のエクスポートの記事は、どれも手元にあり、内容も同じでした（3本）。"]);
  });

  test("下書きは「記事／下書き」へ入り、投稿の記録には書かない", async () => {
    answers = ["新規作成"];
    choose = (row) => row.label.startsWith("（題なし）");
    await bring([NEW, DRAFT]);
    const [placed] = manuscripts();
    expect(path.dirname(placed)).toBe(path.join(NOTE_FOLDER, "記事", "下書き"));
    expect(dec(placed)).toContain("書きかけの話。");
    expect(disk.has(LEDGER) ? json<{ posts: unknown[] }>(LEDGER).posts : []).toEqual([]);
    expect(json<{ drafts: unknown[] }>(RECORDS).drafts).toEqual([
      { id: "n4d5e6f7a8b9c", path: `記事/下書き/${path.basename(placed)}`, readAt: expect.any(String) },
    ]);
  });

  test("手元と1字も違わない下書きは、もう1つ作らず、次の一覧にも出ない", async () => {
    answers = ["新規作成"];
    await bring([NEXT]);
    const mine = article("書きかけ.md");
    disk.set(mine, enc("# 冬の駅\n\n書きかけの話。\n"));
    choose = () => true;
    informed.length = 0;
    await bring([{ ...DRAFT, title: "冬の駅" }]);
    expect(manuscripts().sort()).toEqual([article("2026-11-28_秋の駅.md"), mine].sort());
    expect(informed).toEqual(["下書き1本は、同じものが手元にありました。"]);
    await bring([{ ...DRAFT, title: "冬の駅" }]);
    expect(lists).toHaveLength(2);
  });

  test("note で書き足した下書きは「同じ」に数えず、選べば別のファイルで足す", async () => {
    answers = ["新規作成"];
    choose = () => true;
    await bring([DRAFT]);
    const [first] = manuscripts();
    const before = dec(first);
    const more = { ...DRAFT, html: "<p>書きかけの話。</p><p>note で書き足した。</p>" };
    await bring([more]);
    expect(lists.at(-1)![1].description).toContain("中身が違う");
    expect(manuscripts()).toHaveLength(2);
    expect(dec(first)).toBe(before);
    await bring([more]);
    expect(lists).toHaveLength(2);
  });

  test("入れた下書きが note で公開されても、記事は2本にならない。番号はその原稿に付く", async () => {
    answers = ["新規作成"];
    choose = () => true;
    await bring([DRAFT]);
    const [placed] = manuscripts();
    await bring([{ ...DRAFT, draft: false }]);
    expect(manuscripts()).toEqual([placed]);
    expect(json<{ posts: unknown[] }>(LEDGER).posts).toEqual([
      expect.objectContaining({ siteEpisodeId: DRAFT.id, episodePath: `記事/下書き/${path.basename(placed)}` }),
    ]);
  });

  describe("手元に在る記事", () => {
    const name = "2026-11-28_秋の駅.md";
    const place = async (text: string) => {
      answers = ["新規作成"];
      await bring([NEXT]);
      disk.set(article(name), enc(text));
      informed.length = 0;
      changes = [];
      picks = [];
    };
    const linked = { ...NEXT, html: `<p>秋の話。</p><p><a href="${NOTE_LINK}">${NOTE_LINK}</a></p>` };

    test("抜けたリンクだけを足し、手元で直した文は残る。前の文は控えに残る", async () => {
      const mine = "# 秋の駅\r\n\r\n秋の話。\r\n\r\n手元で足した文。\r\n";
      await place(mine);
      choose = () => true;
      answers = ["直す"];
      await bring([linked]);
      expect(lists.at(-1)![1]).toMatchObject({ label: "秋の駅", description: "抜けたリンク1件を追加" });
      expect(lists.at(-1)![1].picked, "原稿を直す行には、初めから印を付けない").toBeUndefined();
      expect(dec(article(name))).toBe(`# 秋の駅\r\n\r\n秋の話。\r\n\r\n${NOTE_LINK}\r\n\r\n手元で足した文。\r\n`);
      expect([...disk].filter(([key]) => key.includes(".novelai-recovery")).map(([, bytes]) => new TextDecoder().decode(bytes))).toContain(mine);
      expect(informed).toEqual(["1本の埋め込みリンク1件を直しました。"]);
      expect(changes).toEqual([{ id: "work_note_sample_writer", manuscripts: true }]);
    });

    test("場所を決められないリンクは「同じ」に数えず、印の無い行で知らせる。選んでも原稿は変えずにアドレスを言う", async () => {
      await place("# 秋の駅\n\n秋の話。\n\n秋の話。\n");
      const before = snapshot();
      await bring([linked]);
      expect(lists.at(-1)![1]).toMatchObject({ description: "場所の分からないリンク1件（足さない）" });
      choose = () => true;
      await bring([linked]);
      expect(snapshot()).toEqual(before);
      expect(warned.join("")).toContain(`手動で追加するリンク：${NOTE_LINK}`);
    });

    test("小説の話に付いた note の番号では、小説の原稿へリンクを足さない", async () => {
      await place("# 秋の駅\n\n秋の話。\n");
      const story = path.join(NOVEL.folderPath, "第1話.md");
      disk.set(story, enc("# 秋の駅\n\n秋の話。\n"));
      const ledger = json<{ posts: Array<Record<string, unknown>> }>(LEDGER);
      disk.set(path.join(NOVEL.folderPath, "設定", "投稿状態.json"), enc(JSON.stringify({ ...ledger, posts: [{ ...ledger.posts[0], episodePath: "第1話.md" }] })));
      disk.set(LEDGER, enc(JSON.stringify({ ...ledger, posts: [] })));
      disk.delete(article(name));
      const before = snapshot();
      choose = () => true;
      await bring([linked]);
      expect(lists.at(-1)?.some((row) => row.description?.includes("リンク")) ?? false).toBe(false);
      expect(dec(story)).toBe(before.get(story));
      expect(manuscripts()).toEqual([story]);
    });

    test("違いを見て「手元のまま」なら変わらない。見ている間に手元が変わったら、書かずに知らせる", async () => {
      await place("# 秋の駅\n\n秋の話。\n");
      const before = snapshot();
      choose = () => true;
      answers = ["手元のまま"];
      await bring([linked]);
      expect(snapshot()).toEqual(before);
      answers = ["直す"];
      const newer = "# 秋の駅\n\n秋の話。書き足した。\n";
      whilePicking = () => void disk.set(article(name), enc(newer));
      await bring([linked]);
      expect(dec(article(name))).toBe(newer);
      expect(warned.join("")).toContain("違いを見ている間に");
    });

    test("印を付けなければ、手元は変わらない", async () => {
      await place("# 秋の駅\n\n秋の話。\n");
      const before = snapshot();
      await bring([linked]);
      expect(snapshot()).toEqual(before);
    });

    test("中身の違う記事は、初めは選ばれていない。選べば違いを見せ、「手元のまま」なら変わらない", async () => {
      await place("# 秋の駅\n\n手元で書き直した話。\n");
      const before = snapshot();
      await bring([NEXT]);
      expect(labels()).toEqual(["手元と中身が違う記事（1本ずつ見比べる）（1本）", "秋の駅"]);
      expect(snapshot()).toEqual(before);
      choose = () => true;
      answers = ["手元のまま"];
      await bring([NEXT]);
      expect(diffs).toHaveLength(1);
      // 控えの読んだ時刻は進む（前からの動き）。原稿と投稿の記録は変わらない
      expect(dec(article(name))).toBe(before.get(article(name)));
      expect(dec(LEDGER)).toBe(before.get(LEDGER));
      expect(manuscripts()).toHaveLength(1);
    });

    test("エクスポートの側にリンクが無い記事は、手元のリンクを残す（D0189）", async () => {
      await place(`# 秋の駅\n\n秋の話。\n\n${NOTE_LINK}\n`);
      const before = snapshot();
      await bring([NEXT]);
      expect(snapshot()).toEqual(before);
    });

    test("同期の食い違いの印がある記事には、リンクを足さない", async () => {
      await place("# 秋の駅\n\n秋の話。\n<<<<<<< HEAD\nあ\n=======\nい\n>>>>>>> x\n");
      const before = snapshot();
      await bring([linked]);
      expect(snapshot()).toEqual(before);
    });

    test("途中で投稿の記録が壊れても、済んだ分の知らせと更新は出る", async () => {
      await place("# 秋の駅\n\n秋の話。\n");
      choose = (row) => {
        if (row.label === "夏の駅") disk.set(LEDGER, enc("{ 壊れた"));
        return true;
      };
      await bring([NEW, linked]);
      expect(dec(LEDGER)).toBe("{ 壊れた");
      expect(warned.join("")).not.toBe("");
    });
  });

  test("画像が ZIP に無ければ、仮のアドレスを原稿に残さず、その記事だけを入れない", async () => {
    answers = ["新規作成"];
    await bring([NEW, NEXT], []);
    expect(manuscripts()).toEqual([article("2026-11-28_秋の駅.md")]);
    expect(warned.join("")).toContain("画像を「画像」フォルダーに保存できなかった");
    expect(warned.join("")).toContain("記事1本を取り込みました。");
  });

  test("投稿の記録が読めないときは、「無い」とみなさず止まる", async () => {
    answers = ["新規作成"];
    await bring([NEXT]);
    locked.add(LEDGER);
    const before = snapshot();
    await bring([NEW, NEXT]);
    expect(snapshot()).toEqual(before);
    expect(lists).toHaveLength(1);
    expect(warned.join("")).toContain("取り込んでいません");
  });

  test("メニューからは、ダウンロードフォルダーの note の ZIP だけを新しい順に出す", async () => {
    disk.set(ZIP, noteExportZip([NEXT]));
    answers = ["のエクスポート", "新規作成"];
    await importNoteFromMenu(deps, {
      list: async () => [
        { filePath: fsPathOf("downloads/ほか.zip"), size: 1, mtime: 9 },
        { filePath: ZIP.replace("_1.zip", "_2.zip"), size: 1, mtime: 1 },
        { filePath: ZIP, size: 28_500_000, mtime: 5 },
      ],
    });
    expect(picks[0].items.map((item) => item.detail).filter(Boolean)).toEqual([ZIP, ZIP.replace("_1.zip", "_2.zip")]);
    expect(manuscripts()).toEqual([article("2026-11-28_秋の駅.md")]);
  });
});
