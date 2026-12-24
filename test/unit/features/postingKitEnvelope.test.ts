import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import { postNewEpisode } from "../../../src/features/postingKit";
import { usePostingHelperMemory } from "../../../src/features/postingHelperPreference";
import { parsePostingEnvelope } from "../../../src/core/postingEnvelope";
import type { AIRegistry } from "../../../src/ai/registry";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import { env, Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { answerNotPostedYet } from "../support/postingDoubtAnswer";

/**
 * 「貼り込み係へ渡す形でコピー」（設計書6.79.3）の配線。
 *
 * 封筒の組み立てそのものは `postingEnvelope.test.ts` が見ている。ここで
 * 確かめるのは、**投稿キットの案内から実際にその封筒がクリップボードへ
 * 入るか**と、**対応していないサイトでは選択肢が出ないか**である。
 *
 * **サイトへは何も送らない。** この機能が外へ出るのはクリップボードと
 * 「ブラウザで開く」の2つだけで、送信ボタンを押すのは作者である。
 */

const work: WorkEntry = {
  id: "work_envelope",
  title: "氷の街",
  folderPath: absPath("novels", "envelope"),
  registeredAt: "2026-09-05T00:00:00.000Z",
};

const ledgerPath = Uri.file(
  path.join(work.folderPath, "設定", "投稿状態.json")
).fsPath;

const episodePath = path.join(work.folderPath, "本文", "013_邂逅.txt");

const narouUrl =
  "https://syosetu.com/usernovelmanage/isnoveluploadmenu/ncode/n1234ab/";
const kakuyomuUrl = "https://kakuyomu.jp/my/works/16816927859/episodes/new";
const noteUrl = "https://note.com/notes/new";

const body = ['「引くな」と彼は言った。', "", "そして——歩き出した。"].join("\n");

const episode: EpisodeFile = {
  filePath: episodePath,
  fileName: "013_邂逅.txt",
  ext: ".txt",
  chapterStart: 13,
  chapterEnd: 13,
  subtitle: "邂逅",
  kind: "本編",
  isInitialName: false,
  // 字数は貼り込み係の検査対象ではないので、項目どうしが食い違わないよう
  // 全部 0 で揃える（lines が欠けていた）。
  counts: { gross: 0, net: 0, lines: 0, paragraphs: 0, manuscriptLines: 0 },
  hasMetadata: false,
  metaTitle: null,
  declaredCharCount: null,
  metaUpdatedAt: null,
  hasConflictMarkers: false,
  // 1話ぶんのファイルなので合本ではない
  collectedCount: null,
};

interface PickItem {
  label: string;
  [key: string]: unknown;
}

const disk = new Map<string, Uint8Array>();
const informed: string[] = [];

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

/**
 * 投稿サイトを登録済みの台帳。カクヨムには作品IDも入れてある。
 *
 * **3サイト並べてある**——貼り込み係へ渡せるのはカクヨムと note（1.18.0 から）で、
 * なろうでは選択肢が出ないことを1度に確かめるため（6.79.1）。
 * サイトを回る順は `POSTING_SITES` の並び（なろう→カクヨム→note）。
 */
function writeLedger(): void {
  disk.set(
    ledgerPath,
    utf8(
      JSON.stringify({
        schemaVersion: "1",
        sites: [
          { site: "narou", newEpisodeUrl: narouUrl },
          { site: "kakuyomu", newEpisodeUrl: kakuyomuUrl },
          { site: "note", newEpisodeUrl: noteUrl },
        ],
        siteProfiles: [{ site: "kakuyomu", workId: "16816927859" }],
        // 前の話は出してある（記録が1件も無いと、先に「どの話まで」を訊く。`postingFirstRecord.test.ts`）
        posts: [{ episodePath: "本文/前の話.txt", site: "kakuyomu", postedAt: "2026-10-01T00:00:00.000Z", importedBaseline: true }],
        rankings: [],
      })
    )
  );
}

function readLedger(): { posts: Array<Record<string, unknown>> } {
  const bytes = disk.get(ledgerPath);
  if (!bytes) throw new Error("台帳が書かれていません");
  return JSON.parse(new TextDecoder().decode(bytes));
}

/** 選択画面の答え方。渡された項目と案内文を覚えてから、1つ返す */
function stubQuickPick(
  answers: Array<(items: PickItem[]) => unknown>
): Array<{ items: PickItem[]; placeHolder: string }> {
  const captured: Array<{ items: PickItem[]; placeHolder: string }> = [];
  let index = 0;
  Object.assign(window, {
    showQuickPick: async (
      items: PickItem[],
      options?: { placeHolder?: string }
    ) => {
      const notYet = answerNotPostedYet(items);
      if (notYet) return notYet;
      captured.push({ items, placeHolder: options?.placeHolder ?? "" });
      const answer = answers[index++];
      return answer ? answer(items) : undefined;
    },
  });
  return captured;
}

/** 選択肢を答えの印（`answer`）で探す */
function byAnswer(items: PickItem[], answer: string): PickItem | undefined {
  return items.find((item) => item.answer === answer);
}

describe("貼り込み係へ渡す形でコピー", () => {
  beforeEach(() => {
    // 覚えは件をまたがない（設計書6.68.3）
    usePostingHelperMemory();
    disk.clear();
    informed.length = 0;
    env.clipboard.text = "";
    env.opened.length = 0;
    workspace.textDocuments = [];
    workspace.fs = memoryFs(disk);

    Object.assign(window, {
      showInformationMessage: async (message: string) => {
        informed.push(message);
        return undefined;
      },
      showWarningMessage: async (message: string) => undefined,
      showErrorMessage: async (message: string) => undefined,
    });

    writeLedger();
    disk.set(Uri.file(episodePath).fsPath, utf8(body));
  });

  test("カクヨム・noteでは封筒が出て、なろうでは選択肢に出ない", async () => {
    const picks = stubQuickPick([
      // なろう：貼り込み係が受け取らないので飛ばす
      (items) => byAnswer(items, "skip"),
      // カクヨム：封筒でコピー → もう一度出る画面で「投稿しました」
      (items) => byAnswer(items, "envelope"),
      (items) => byAnswer(items, "posted"),
      // note：封筒は出るが、ここでは飛ばす（中身は下の「note の封筒」で見る）
      (items) => byAnswer(items, "skip"),
      // 更新告知は作らない
      () => undefined,
    ]);

    const result = await postNewEpisode(
      work,
      {} as unknown as AIRegistry,
      episode
    );

    expect(result.changed).toBe(true);

    // カクヨムの画面には貼り込み係の項目がある
    expect(byAnswer(picks[1].items, "envelope")?.label).toContain("ヘルパー");
    /*
      **なろうには出さない**（6.79.1）。規約の判断が済んでおらず、貼り込み係の側も
      受け取らない——押せる形で置くと、投稿画面で待っても何も起きない理由が作者に分からない。
      **note には 1.18.0 から出す**（作者が規約の原文を確かめた 2026-12-07。ヘルパー 1.2.0）
    */
    expect(byAnswer(picks[0].items, "envelope")).toBeUndefined();
    expect(byAnswer(picks[3].items, "envelope")?.label).toContain("ヘルパー");
    /*
      コピーしたあとの案内で、**次に何をするか**と**送信は作者が押す**ことを
      言う（6.79.2の2）。ここを落とすと、貼り込み係が勝手に投稿すると
      読まれかねない
    */
    expect(picks[2].placeHolder).toContain("統合小説執筆環境ヘルパー");
    expect(picks[2].placeHolder).toContain("送信はご自身で");

    // 記録は残る（貼り込み係へ渡しても、投稿したのは作者である）
    expect(readLedger().posts.filter((post) => !post.importedBaseline)).toHaveLength(1);
  });

  test("封筒には、変換済みの本文・題名・台帳の作品IDが入る", async () => {
    let copied = "";
    stubQuickPick([
      // なろうは飛ばして、カクヨムで封筒を選ぶ
      (items) => byAnswer(items, "skip"),
      (items) => byAnswer(items, "envelope"),
      () => {
        // 封筒を選んだ直後のクリップボードを覗く（次の画面が出た時点）
        copied = env.clipboard.text;
        return undefined;
      },
    ]);

    await postNewEpisode(work, {} as unknown as AIRegistry, episode);

    const envelope = parsePostingEnvelope(copied);
    expect(envelope).not.toBeNull();
    expect(envelope?.site).toBe("kakuyomu");
    // 題名の欄へ入るのはサブタイトル（「サブタイトルをコピー」と同じ値）
    expect(envelope?.title).toBe("邂逅");
    // 取り違え照合に使う作品ID（6.79.6の2）
    expect(envelope?.workId).toBe("16816927859");
    // 本文はサイト向けに変換したもの。改行も引用符もそのまま通る
    expect(envelope?.body).toBe(body);
  });

  test("作品IDを入れていない作品では、作品IDの欄を作らない", async () => {
    disk.set(
      ledgerPath,
      utf8(
        JSON.stringify({
          schemaVersion: "1",
          sites: [{ site: "kakuyomu", newEpisodeUrl: kakuyomuUrl }],
          // 前の話は出してある（記録が1件も無いと、先に「どの話まで」を訊く。`postingFirstRecord.test.ts`）
        posts: [{ episodePath: "本文/前の話.txt", site: "kakuyomu", postedAt: "2026-10-01T00:00:00.000Z", importedBaseline: true }],
          rankings: [],
        })
      )
    );

    let copied = "";
    stubQuickPick([
      (items) => byAnswer(items, "envelope"),
      () => {
        copied = env.clipboard.text;
        return undefined;
      },
    ]);

    await postNewEpisode(work, {} as unknown as AIRegistry, episode);

    expect("workId" in (JSON.parse(copied) as Record<string, unknown>)).toBe(
      false
    );
  });
});

/**
 * 封筒の章の題（作者の頼み 2026-11-01「章も入るようにしてください」）。
 *
 * アルファポリスの投稿画面には章を選ぶ欄があり、ヘルパーが封筒の `chapter` の字で
 * 選ぶ。章の題は**作品一覧が章として見せているもの**——`設定/章立て.json` を
 * 話の並びで束ねたもの——から引く。章の切れ目は話の並びで決まるので、
 * 章立てがある作品では走査を通す（ファイルの一覧を返す作り物が要る）。
 */
describe("封筒の章の題", () => {
  const alphapolisUrl =
    "https://www.alphapolis.co.jp/novel/episode/create/123456789";
  const chapterLedgerPath = Uri.file(
    path.join(work.folderPath, "設定", "章立て.json")
  ).fsPath;

  function put(fileName: string): void {
    disk.set(
      Uri.file(path.join(work.folderPath, "本文", fileName)).fsPath,
      utf8(body)
    );
  }

  function writeChapters(
    chapters: Array<{ name: string; startEpisodePath: string }>
  ): void {
    disk.set(
      chapterLedgerPath,
      utf8(JSON.stringify({ schemaVersion: "1", chapters }))
    );
  }

  /** アルファポリスで封筒を選び、クリップボードに入った封筒を返す */
  async function copiedEnvelope(): Promise<Record<string, unknown>> {
    let copied = "";
    stubQuickPick([
      (items) => byAnswer(items, "envelope"),
      () => {
        copied = env.clipboard.text;
        return undefined;
      },
    ]);
    await postNewEpisode(work, {} as unknown as AIRegistry, episode);
    return JSON.parse(copied) as Record<string, unknown>;
  }

  beforeEach(() => {
    // 覚えは件をまたがない（設計書6.68.3）
    usePostingHelperMemory();
    disk.clear();
    env.clipboard.text = "";
    workspace.textDocuments = [];
    // 走査が本文フォルダーの中を一覧できるようにする（`epubChapterToc.test.ts` と同じ形）
    workspace.fs = memoryFs(disk, {
      fileStat: { mtime: Date.UTC(2026, 10, 1, 0, 0, 0), size: 1 },
      folderStat: { mtime: 0, size: 0 },
      readDirectory: "nested",
    });
    Object.assign(window, {
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
      showErrorMessage: async () => undefined,
    });
    disk.set(
      ledgerPath,
      utf8(
        JSON.stringify({
          schemaVersion: "1",
          sites: [{ site: "alphapolis", newEpisodeUrl: alphapolisUrl }],
          // 前の話は出してある（記録が1件も無いと、先に「どの話まで」を訊く。`postingFirstRecord.test.ts`）
        posts: [{ episodePath: "本文/前の話.txt", site: "alphapolis", postedAt: "2026-10-01T00:00:00.000Z", importedBaseline: true }],
          rankings: [],
        })
      )
    );
    // 第12話〜第14話。貼り込むのは第13話（`episode`）
    put("012_出立.txt");
    put("013_邂逅.txt");
    put("014_別離.txt");
  });

  test("章のある作品の話では、その話が属する章の題が字のまま入る", async () => {
    writeChapters([
      { name: "第一章『死の谷』", startEpisodePath: "本文/012_出立.txt" },
      { name: "第二章『氷の街』", startEpisodePath: "本文/014_別離.txt" },
    ]);

    const envelope = await copiedEnvelope();

    // 第13話は第一章に入る（第二章は第14話から）。字は台帳のまま——ヘルパーが
    // 投稿画面の選択肢と照らすので、こちらで整えない
    expect(envelope.chapter).toBe("第一章『死の谷』");
    expect(envelope.title).toBe("邂逅");
  });

  test("章の無い作品では、章の欄を作らない", async () => {
    const envelope = await copiedEnvelope();
    expect("chapter" in envelope).toBe(false);
  });

  test("章の前に置かれた話（どの章にも入らない話）では、章の欄を作らない", async () => {
    writeChapters([
      { name: "第一章『死の谷』", startEpisodePath: "本文/014_別離.txt" },
    ]);

    const envelope = await copiedEnvelope();
    expect("chapter" in envelope).toBe(false);
  });
});

/**
 * note の封筒（1.18.0。ヘルパー 1.2.0 との取り決め）。書式つきの本文（html）と、作品フォルダーの中に
 * 在る画像（images）を載せ、載せなかった画像はどれを・なぜを知らせに出す。作品IDは載せない。
 */
describe("note の封筒", () => {
  const noteEpisodePath = path.join(work.folderPath, "本文", "014_春.md");
  const noteEpisode: EpisodeFile = {
    ...episode,
    filePath: noteEpisodePath,
    fileName: "014_春.md",
    ext: ".md",
    chapterStart: 14,
    chapterEnd: 14,
    subtitle: "春",
  };
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  const warned: string[] = [];

  beforeEach(() => {
    // 覚えは件をまたがない（設計書6.68.3）
    usePostingHelperMemory();
    disk.clear();
    warned.length = 0;
    env.clipboard.text = "";
    workspace.textDocuments = [];
    workspace.fs = memoryFs(disk);
    Object.assign(window, {
      showInformationMessage: async () => undefined,
      showWarningMessage: async (message: string) => {
        warned.push(message);
        return undefined;
      },
      showErrorMessage: async () => undefined,
    });
    disk.set(
      ledgerPath,
      utf8(
        JSON.stringify({
          schemaVersion: "1",
          sites: [{ site: "note", newEpisodeUrl: noteUrl }],
          // note に作品IDを入れていても、封筒には載せない
          siteProfiles: [{ site: "note", workId: "n0123456789ab" }],
          // 前の話は出してある（記録が1件も無いと、先に「どの話まで」を訊く。`postingFirstRecord.test.ts`）
        posts: [{ episodePath: "本文/前の話.txt", site: "note", postedAt: "2026-10-01T00:00:00.000Z", importedBaseline: true }],
          rankings: [],
        })
      )
    );
    disk.set(
      Uri.file(noteEpisodePath).fsPath,
      utf8(
        [
          "## 見出し",
          "**太字**の{雪|ゆき}。",
          "// 作者のメモ",
          "![猫](絵/cat.png)",
          "![犬](絵/dog.webp)",
          "![外](../../outside.png)",
          "![無い](絵/none.png)",
          "おしまい。",
        ].join("\n")
      )
    );
    disk.set(Uri.file(path.join(work.folderPath, "本文", "絵", "cat.png")).fsPath, PNG);
    disk.set(Uri.file(path.join(work.folderPath, "本文", "絵", "dog.webp")).fsPath, WEBP);
    disk.set(Uri.file(path.join(work.folderPath, "..", "outside.png")).fsPath, PNG);
  });

  async function copiedNoteEnvelope(): Promise<{ raw: Record<string, unknown>; hint: string }> {
    let copied = "";
    const picks = stubQuickPick([
      (items) => byAnswer(items, "envelope"),
      () => {
        copied = env.clipboard.text;
        return undefined;
      },
    ]);
    await postNewEpisode(work, {} as unknown as AIRegistry, noteEpisode);
    return { raw: JSON.parse(copied) as Record<string, unknown>, hint: picks[1]?.placeHolder ?? "" };
  }

  test("書式つきの本文と、作品フォルダーの中に在る画像だけが載る", async () => {
    const { raw, hint } = await copiedNoteEnvelope();
    expect(raw.site).toBe("note");
    expect("workId" in raw).toBe(false);
    expect(raw.html).toBe(
      "<h2>見出し</h2>" +
        "<p><strong>太字</strong>の雪（ゆき）。</p>" +
        '<img data-ref="1">' +
        "<p>【画像：犬（dog.webp）】</p>" +
        "<p>【画像：外（outside.png）】</p>" +
        "<p>【画像：無い（none.png）】</p>" +
        "<p>おしまい。</p>"
    );
    expect(raw.images).toEqual([{ ref: "1", mime: "image/png", data: "iVBORw0KGgoAAAAN" }]);
    // 字だけの本文も今までどおり付く（ヘルパーが字数を確かめる）
    expect(typeof raw.body).toBe("string");
    expect(parsePostingEnvelope(JSON.stringify(raw))).not.toBeNull();
    expect(hint).toContain("画像1枚を載せました");
    expect(hint).toContain("送信はご自身で");
    // 載せなかった画像があることを、案内の書き出しで先に言う
    expect(hint).toMatch(/^画像3枚は載せていません/);
  });

  test("本文が `# 題名` で始まる記事は、その字を題の欄へ入れる（本文からは外れる）", async () => {
    disk.set(Uri.file(noteEpisodePath).fsPath, utf8(["# 春の記事", "", "本文。"].join("\n")));
    const { raw, hint } = await copiedNoteEnvelope();
    expect(raw.title).toBe("春の記事");
    expect(raw.html).toBe("<p>本文。</p>");
    expect(raw.body).toBe("本文。");
    // 画像が無ければ images の欄も知らせも無い
    expect("images" in raw).toBe(false);
    expect(warned).toEqual([]);
    expect(hint).toMatch(/^ヘルパーへ渡す形でコピーしました。note の記事の編集画面を開いて/);
  });

  test("載せなかった画像は、どれを・なぜを知らせに出す", async () => {
    await copiedNoteEnvelope();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/^画像3枚はヘルパーへ渡す形に載せませんでした。/);
    expect(warned[0]).toContain("犬（dog.webp）：JPEG・PNG・GIF ではありません");
    expect(warned[0]).toContain("外（outside.png）：作品フォルダーの中のファイルではありません");
    expect(warned[0]).toContain("無い（none.png）：ファイルが見つからないか、読めません");
  });
});
