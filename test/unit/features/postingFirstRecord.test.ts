import * as path from "path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AIRegistry } from "../../../src/ai/registry";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import { env, Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";

/**
 * 投稿先はあるのに投稿の記録が1件も無い作品（作者の実機 2026-12-24）。
 *
 * 公開済みの話を名指しして投稿を始めたら、訊かずに**新しい話のページ**が開いた。直した文を貼ると
 * 同じ話が2本公開される。「どの話まで投稿済みか」は投稿先が1つも無い初回にしか訊いておらず、
 * 「読者の反応」の作品IDの登録は投稿先だけを足すので、その問いを通らない（設計書6.68.3）。
 */

const work: WorkEntry = {
  id: "work_first_record",
  title: "灯台の下",
  folderPath: absPath("novels", "first"),
  registeredAt: "2026-09-05T00:00:00.000Z",
};
const file = (chapter: number): EpisodeFile => ({
  filePath: path.join(work.folderPath, "本文", `00${chapter}.txt`),
  fileName: `00${chapter}.txt`,
  ext: ".txt",
  chapterStart: chapter,
  chapterEnd: chapter,
  subtitle: "",
  kind: "本編",
  isInitialName: false,
  counts: { gross: 0, net: 0, lines: 0, paragraphs: 0, manuscriptLines: 0 },
  hasMetadata: false,
  metaTitle: null,
  declaredCharCount: null,
  metaUpdatedAt: null,
  hasConflictMarkers: false,
  collectedCount: null,
});
const episodes = [file(1), file(2), file(3)];

vi.mock("../../../src/core/scanner", async (original) => ({
  ...(await original<object>()),
  scanWork: async () => ({ episodes, manuscriptDir: "本文", unreadableFolders: [] }),
}));

const { configurePostingSites, drawPostedRange, postNewEpisode } = await import("../../../src/features/postingKit");
const { canDrawPostedRange, copiedEpisodeDoubt } = await import("../../../src/features/postingCopyRegistered");
const { isLineChecked, rememberLineChecked, usePostingLineMemory } = await import("../../../src/features/postingLineCheck");
const { planReaderStatsPostingSite } = await import("../../../src/core/readerStatsHelperLink");
const { emptyPostingLedger, saidNothingPosted, withNothingPosted, withSites } = await import("../../../src/models/posting");

const NEW_PAGE = "https://kakuyomu.jp/my/works/16816927859/episodes/new";
const MANAGE_PAGE = "https://kakuyomu.jp/my/works/16816927859";
const ledgerPath = Uri.file(path.join(work.folderPath, "設定", "投稿状態.json")).fsPath;
const disk = new Map<string, Uint8Array>();
const informed: string[] = [];
const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);

interface PickItem {
  label: string;
  detail?: string;
  [key: string]: unknown;
}
const picks: { items: PickItem[]; title: string; placeHolder: string }[] = [];
/** 「もう出していますか」への答え（undefined は閉じる） */
let answerOne: string | undefined;
/** 「出し方」で選ぶもの */
let chooseMode: string | undefined;
/** 投稿の案内で［投稿しました］を選ぶか（選ばなければ中止） */
let pressPosted = false;
/** 投稿の案内（1サイトずつ）の文 */
const guides = () => picks.filter((pick) => pick.items.some((item) => item.answer === "posted")).map((pick) => pick.placeHolder);
/** 「どの話まで」の一覧で選ぶ項目 */
let choose: (items: PickItem[]) => PickItem | undefined;

const postsOf = (): { episodePath: string; importedBaseline?: boolean }[] =>
  JSON.parse(new TextDecoder().decode(disk.get(ledgerPath))).posts;
const baselinePicks = () => picks.filter((pick) => pick.items.some((item) => "upto" in item));
const run = (episode?: EpisodeFile) =>
  postNewEpisode(work, {} as unknown as AIRegistry, episode);

beforeEach(() => {
  disk.clear();
  picks.length = 0;
  pressPosted = false;
  answerOne = undefined;
  chooseMode = undefined;
  informed.length = 0;
  env.opened.length = 0;
  for (const episode of episodes) {
    disk.set(Uri.file(episode.filePath).fsPath, utf8(`${episode.fileName}の本文。\n`));
  }
  disk.set(
    ledgerPath,
    utf8(
      JSON.stringify({
        schemaVersion: "1",
        sites: [{ site: "kakuyomu", newEpisodeUrl: NEW_PAGE }],
        siteProfiles: [{ site: "kakuyomu", workId: "16816927859" }],
        posts: [],
        rankings: [],
      })
    )
  );
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk);
  choose = () => undefined;
  const notice = async (message: string) => {
    informed.push(message);
    return undefined;
  };
  Object.assign(window, {
    showInformationMessage: notice,
    showWarningMessage: notice,
    showErrorMessage: notice,
    showQuickPick: async (items: PickItem[], options?: { title?: string; placeHolder?: string; canPickMany?: boolean }) => {
      picks.push({ items, title: options?.title ?? "", placeHolder: options?.placeHolder ?? "" });
      if (pressPosted) {
        const posted = items.find((item) => item.answer === "posted");
        if (posted) return posted;
      }
      if (items.some((item) => "upto" in item)) return choose(items);
      if (items.some((item) => "mode" in item)) return items.find((item) => item.mode === chooseMode);
      if (items.some((item) => item.answer === "notYet")) return items.find((item) => item.answer === answerOne);
      // 出し直すサイトを選ぶ窓
      if (options?.canPickMany) return items.filter((item) => "site" in item);
      return undefined;
    },
  });
});

describe("投稿先はあるのに、投稿の記録が1件も無い作品", () => {
  test("話を名指しして始めても、訊く前に新しい話のページを開かない", async () => {
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(1);
    expect(env.opened).toEqual([]);
    expect(postsOf()).toEqual([]);
    expect(informed.join()).toContain("投稿を始めていません");
  });

  test("名指しした話まで投稿済みと答えたら、出し直しへ進み、作品の管理画面を開く", async () => {
    choose = (items) => items.find((item) => item.upto === 2);
    await run(episodes[1]);
    expect(postsOf().map((post) => post.episodePath)).toEqual(["本文/001.txt", "本文/002.txt"]);
    expect(postsOf().every((post) => post.importedBaseline)).toBe(true);
    expect(env.opened).toEqual([MANAGE_PAGE]);
  });

  test("直しに来た第1話だけを「まで投稿済み」にしたあと、作品から始めても、第2話を訊かずに新しい話として出さない", async () => {
    choose = (items) => items.find((item) => item.upto === 1);
    await run(episodes[0]);
    expect(env.opened).toEqual([MANAGE_PAGE]);
    await run();
    expect(env.opened).toEqual([MANAGE_PAGE]);
    expect(picks.at(-1)?.title).toContain("もう出していますか");
  });

  test("直しに来た話より先まで「投稿済み」にしたら、次の話では訊かない", async () => {
    choose = (items) => items.find((item) => item.upto === 2);
    await run(episodes[0]);
    await run();
    expect(env.opened).toEqual([MANAGE_PAGE, NEW_PAGE]);
  });

  test("手前の話までと答えたら、名指しした話は新しい話として進む", async () => {
    choose = (items) => items.find((item) => item.upto === 1);
    await run(episodes[1]);
    expect(env.opened).toEqual([NEW_PAGE]);
  });

  test("まだ1話も出していないと答えたら、新しい話として進む", async () => {
    choose = (items) => items.find((item) => item.upto === 0);
    await run(episodes[1]);
    expect(env.opened).toEqual([NEW_PAGE]);
    expect(postsOf()).toEqual([]);
  });

  test("「まだ1話も出していない」は覚え、次からは訊かない。代わりに、案内の先頭に一言添える", async () => {
    choose = (items) => items.find((item) => item.upto === 0);
    await run(episodes[1]);
    expect(guides().at(-1)).not.toContain("投稿の記録は、まだありません");
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(1);
    expect(env.opened).toEqual([NEW_PAGE, NEW_PAGE]);
    expect(guides().at(-1)).toMatch(/^カクヨムへの投稿の記録は、まだありません/u);
  });

  test("投稿先から外したサイトの記録だけが残っていても、答えを覚える", async () => {
    const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
    saved.posts = [{ episodePath: "本文/001.txt", site: "narou", postedAt: "2026-10-01T00:00:00.000Z" }];
    disk.set(ledgerPath, utf8(JSON.stringify(saved)));
    choose = (items) => items.find((item) => item.upto === 0);
    await run(episodes[1]);
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(1);
  });

  test("覚えたあとで投稿先が増えたら、もう一度訊く", async () => {
    choose = (items) => items.find((item) => item.upto === 0);
    await run(episodes[1]);
    const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
    saved.sites.push({ site: "alphapolis", newEpisodeUrl: "https://www.alphapolis.co.jp/mypage/novel/save_episode/123456789" });
    disk.set(ledgerPath, utf8(JSON.stringify(saved)));
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(2);
  });

  test("覚えは、投稿の記録が入ったら台帳から消える。読めない覚えは、無いものとして訊く", async () => {
    choose = (items) => items.find((item) => item.upto === 0);
    pressPosted = true;
    await run(episodes[1]);
    const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
    expect(saved.posts).toHaveLength(1);
    expect(saved.nothingPostedYet).toBeUndefined();

    disk.set(ledgerPath, utf8(JSON.stringify({ ...saved, posts: [], nothingPostedYet: { sites: "kakuyomu" } })));
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(2);
  });

  const ALPHA = { site: "alphapolis", newEpisodeUrl: "https://www.alphapolis.co.jp/mypage/novel/save_episode/123456789" };
  const patch = (change: (ledger: Record<string, unknown[]>) => void): void => {
    const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
    change(saved);
    disk.set(ledgerPath, utf8(JSON.stringify(saved)));
  };
  const record = (chapter: number, site = "kakuyomu") => ({
    episodePath: `本文/00${chapter}.txt`,
    site,
    postedAt: "2026-10-01T00:00:00.000Z",
  });
  const onePicks = () => picks.filter((pick) => pick.items.some((item) => item.answer === "notYet"));

  test("片方のサイトだけ記録が無ければ、そのサイトのページを開く前に、そのサイトについて訊く", async () => {
    patch((ledger) => {
      ledger.sites.push(ALPHA);
      ledger.posts = [record(1)];
    });
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(1);
    expect(baselinePicks()[0].title).toContain("アルファポリスへどの話まで投稿済みですか");
    expect(env.opened).toEqual([]);
  });

  test("線は、訊いたサイトにだけ引く（出していないサイトに「投稿済み」を付けない）", async () => {
    patch((ledger) => void ledger.sites.push(ALPHA));
    choose = (items) => items.find((item) => item.upto === (baselinePicks().length === 1 ? 2 : 0));
    await run(episodes[1]);
    const sites = (postsOf() as unknown as { site: string }[]).map((post) => post.site);
    expect(new Set(sites).size).toBe(1);
  });

  describe("後ろの話だけ記録がある作品", () => {
    beforeEach(() => patch((ledger) => void (ledger.posts = [record(3)])));

    test("名指しした話を、訊く前に新しい話のページで開かない", async () => {
      await run(episodes[0]);
      expect(onePicks()).toHaveLength(1);
      expect(env.opened).toEqual([]);
      expect(postsOf()).toHaveLength(1);
    });

    test("もう出していると答えたら、その話だけを記録して出し直しへ進む", async () => {
      answerOne = "posted";
      await run(episodes[0]);
      expect(postsOf().map((post) => post.episodePath)).toEqual(["本文/003.txt", "本文/001.txt"]);
      expect(env.opened).toEqual([MANAGE_PAGE]);
    });

    test("「どの話まで」の一覧へ行ける。選んだ話までを記録して、出し直しへ進む", async () => {
      answerOne = "range";
      choose = (items) => items.find((item) => item.upto === 3);
      await run(episodes[1]);
      expect(onePicks()).toHaveLength(1);
      expect(baselinePicks()).toHaveLength(1);
      expect(postsOf().map((post) => post.episodePath).sort()).toEqual(["本文/001.txt", "本文/002.txt", "本文/003.txt"]);
      expect(env.opened).toEqual([MANAGE_PAGE]);
    });

    test("一覧を閉じたら、何も記録せず、投稿ページも開かない", async () => {
      answerOne = "range";
      await run(episodes[1]);
      expect(postsOf()).toHaveLength(1);
      expect(env.opened).toEqual([]);
    });

    test("まだと答えたら、新しい話として進む", async () => {
      answerOne = "notYet";
      await run(episodes[0]);
      expect(env.opened).toEqual([NEW_PAGE]);
    });

    test("作品から始めた回は、記録の無い手前の話をまとめて片づけられ、1話ずつ訊き続けない", async () => {
      answerOne = "allGaps";
      await run();
      expect(onePicks()).toHaveLength(1);
      expect(postsOf()).toHaveLength(3);
      expect(env.opened).toEqual([]);
      expect(informed.join()).toContain("未投稿の話はありません");
    });
  });

  test("サイトが3つあっても、「出し方」を2度訊かない", async () => {
    patch((ledger) => {
      ledger.sites.push(ALPHA, { site: "narou", newEpisodeUrl: "https://syosetu.com/usernovelmanage/isnoveluploadmenu/ncode/n1234ab/" });
      ledger.posts = [record(1)];
    });
    choose = (items) => items.find((item) => item.upto === (baselinePicks().length === 1 ? 1 : 0));
    chooseMode = "post";
    await run(episodes[0]);
    expect(baselinePicks()).toHaveLength(2);
    expect(picks.filter((pick) => pick.items.some((item) => "mode" in item))).toHaveLength(1);
    expect(env.opened).toEqual([ALPHA.newEpisodeUrl]);
  });

  test("直しに来た話が片方のサイトで公開済みと分かったら、出し方を訊く（黙って別のサイトの新しい話へ進まない）", async () => {
    patch((ledger) => void ledger.sites.push(ALPHA));
    choose = (items) => items.find((item) => item.upto === (baselinePicks().at(-1)!.title.includes("カクヨム") ? 2 : 0));
    await run(episodes[0]);
    expect(picks.filter((pick) => pick.items.some((item) => "mode" in item))).toHaveLength(1);
    expect(env.opened).toEqual([]);
  });

  test("「もう出している」と答えた話の次も、訊かずに開かない", async () => {
    patch((ledger) => void (ledger.posts = [{ ...record(1), episodePath: "本文/紹介.txt" }]));
    answerOne = "posted";
    await run(episodes[0]);
    env.opened.length = 0;
    answerOne = undefined;
    await run(episodes[1]);
    expect(env.opened).toEqual([]);
  });

  test("連載の次の話（記録済みの最後の話の次）では、何も訊かない", async () => {
    patch((ledger) => void (ledger.posts = [record(1)]));
    await run(episodes[1]);
    expect(onePicks()).toHaveLength(0);
    expect(baselinePicks()).toHaveLength(0);
    expect(env.opened).toEqual([NEW_PAGE]);
  });

  test("全話が1ファイルの原稿では、ファイルごとの線を引かず、この話だけを訊く", async () => {
    episodes[1].collectedCount = 4;
    try {
      await run(episodes[1]);
      expect(baselinePicks()).toHaveLength(0);
      expect(onePicks()).toHaveLength(1);
      expect(onePicks()[0].items.some((item) => item.answer === "range")).toBe(false);
    } finally {
      episodes[1].collectedCount = null;
    }
  });

  test("話の一覧に無い話でも、訊く前に開かない", async () => {
    await run({ ...file(2), filePath: path.join(work.folderPath, "本文", "001.txt"), fileName: "別.txt", collectedCount: null });
    expect(env.opened).toEqual([]);
    const lost = file(9);
    disk.set(Uri.file(lost.filePath).fsPath, utf8("本文。\n"));
    await run(lost);
    expect(onePicks()).toHaveLength(1);
    expect(env.opened).toEqual([]);
  });

  test("「まだ」の覚えは、読者の反応が届いたサイトと、外して入れ直したサイトでは信じない", () => {
    const base = withNothingPosted(withSites(emptyPostingLedger(), [ALPHA as never]), ["alphapolis"], "2026-12-24T00:00:00.000Z");
    expect(saidNothingPosted(base, "alphapolis")).toBe(true);
    expect(saidNothingPosted(withSites(withSites(base, []), [ALPHA as never]), "alphapolis")).toBe(false);
    expect(saidNothingPosted({ ...base, readerStats: [{ site: "alphapolis" } as never] }, "alphapolis")).toBe(false);
  });

  describe("記録は第1話だけで、読者の反応は第3話まである（作者の記録 2027-01-01）", () => {
    beforeEach(() => {
      const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
      saved.posts = [{ episodePath: "本文/001.txt", site: "kakuyomu", postedAt: "2026-12-27T00:00:00.000Z", importedBaseline: true }];
      saved.readerStats = [1, 2, 3].map((episode) => ({
        site: "kakuyomu", readAt: "2026-12-26T00:00:00.000Z", scope: "episode", episode, metrics: { pv: 1 }, source: "helper",
      }));
      disk.set(ledgerPath, utf8(JSON.stringify(saved)));
    });

    test("作品から始めても、訊く前に第2話を新しい話のページで開かない", async () => {
      await run();
      expect(env.opened).toEqual([]);
      expect(picks.at(-1)?.placeHolder).toContain("もう公開されているようです");
      expect(postsOf()).toHaveLength(1);
    });

    test("「まだ出していない」と答えれば、新しい話として進み、記録は変えない", async () => {
      answerOne = "notYet";
      await run();
      expect(env.opened).toEqual([NEW_PAGE]);
      expect(postsOf()).toHaveLength(1);
    });

    test("コピーのあとのボタンも、開く前に訊く", async () => {
      const copied = { sourcePath: episodes[1].filePath } as Parameters<typeof copiedEpisodeDoubt>[2];
      expect(await copiedEpisodeDoubt(work, "kakuyomu", copied)).toBe("unsure");
    });
  });

  test("「どの話まで」は、直しに来た話でなく、公開済みのいちばん最後の話を選ぶ欄だと言う", async () => {
    await run(episodes[1]);
    const [pick] = baselinePicks();
    expect(pick.placeHolder).toContain("公開済みの、いちばん最後の話");
    expect(pick.placeHolder).toContain("いま直す話ではありません");
    // 行ごとの行き先を出すと、直したい話を選ぶ欄に見える
    expect(pick.items.map((item) => item.detail).join()).not.toMatch(/として進みます/u);
  });

  describe("まとめて付けた「投稿済み」しか無い作品（1.37.2 までに、直しに来た話を選んで付けたかもしれない）", () => {
    beforeEach(() => {
      usePostingLineMemory();
      const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
      saved.posts = [{ episodePath: "本文/001.txt", site: "kakuyomu", postedAt: "2026-12-27T00:00:00.000Z", importedBaseline: true }];
      disk.set(ledgerPath, utf8(JSON.stringify(saved)));
    });

    test("新しい話のページを開く前に訊く。閉じたら、開かず、記録も変えず、次もまた訊く", async () => {
      await run();
      await run();
      expect(env.opened).toEqual([]);
      expect(picks.filter((pick) => pick.title.includes("もう出していますか"))).toHaveLength(2);
      expect(postsOf()).toHaveLength(1);
    });

    test("「まだ」と答えたら新しい話へ進み、次からは訊かない", async () => {
      answerOne = "notYet";
      await run();
      await run();
      expect(env.opened).toEqual([NEW_PAGE, NEW_PAGE]);
      expect(picks.filter((pick) => pick.title.includes("もう出していますか"))).toHaveLength(1);
      expect(postsOf()).toHaveLength(1);
    });

    test("「もう公開している」は、投稿ページを開かずに「どの話まで」へ進む。閉じたら、何も変えない", async () => {
      answerOne = "range";
      await run();
      expect(picks.at(-1)?.items.some((item) => "upto" in item)).toBe(true);
      expect(env.opened).toEqual([]);
      expect(postsOf()).toHaveLength(1);
      // 訊いた窓の先頭が、この道
      expect(picks.find((pick) => pick.title.includes("もう出していますか"))?.items[0]).toMatchObject({ answer: "range" });
    });

    test("選び直したら、その続きの話から始め、もう訊かない", async () => {
      answerOne = "range";
      // 引き直す前の先頭（第2話）より先まで公開済み
      choose = (items) => items.find((item) => item.upto === 3);
      await run();
      expect(postsOf().map((post) => post.episodePath)).toEqual(["本文/001.txt", "本文/002.txt", "本文/003.txt"]);
      expect(env.opened).toEqual([]);
    });

    test("選び直した線の次の話では、訊かない", async () => {
      answerOne = "range";
      choose = (items) => items.find((item) => item.upto === 2);
      await run(episodes[1]);
      expect(env.opened).toEqual([MANAGE_PAGE]);
      const asked = () => picks.filter((pick) => pick.title.includes("もう出していますか")).length;
      const before = asked();
      answerOne = "notYet";
      // 第2話は直しに来た話そのものなので、第3話ではもう一度だけ訊く
      await run();
      expect(asked()).toBe(before + 1);
      expect(env.opened).toEqual([MANAGE_PAGE, NEW_PAGE]);
    });

    test("離れた話への「まだ」は、線を確かめたことにしない", async () => {
      answerOne = "notYet";
      await run(episodes[2]);
      expect(env.opened).toEqual([NEW_PAGE]);
      answerOne = undefined;
      await run();
      expect(env.opened).toEqual([NEW_PAGE]);
    });

    test.each([0, 1])("「もう公開している」のあと、訊いた話より手前（%i話まで）を選んだら、何も開かず、記録も覚えも変えない", async (upto) => {
      answerOne = "range";
      choose = (items) => items.find((item) => item.upto === upto);
      await run();
      expect(env.opened).toEqual([]);
      expect(postsOf()).toHaveLength(1);
      expect(informed.join()).toContain("公開済みに入っていません");
      expect(isLineChecked(work.id, "kakuyomu")).toBe(false);
      // コピーのあとのボタンから来た回も同じ
      expect(await drawPostedRange(work, "kakuyomu", episodes[1].filePath)).toBe(false);
      expect(postsOf()).toHaveLength(1);
    });

    test("話数の無い話（登場人物紹介）では「どの話まで」へ進めない。最後に並ぶので、まだ出していない話まで入る", async () => {
      const intro: EpisodeFile = {
        ...file(1), filePath: path.join(work.folderPath, "本文", "登場人物紹介.txt"), fileName: "登場人物紹介.txt", chapterStart: null, chapterEnd: null,
      };
      disk.set(Uri.file(intro.filePath).fsPath, utf8("紹介の本文。\n"));
      episodes.push(intro);
      try {
        answerOne = "posted";
        await run(intro);
        const asked = picks.find((pick) => pick.title.includes("もう出していますか"));
        expect(asked?.items.map((item) => item.answer)).not.toContain("range");
        expect(asked?.items[0].label).toContain("もう公開している");
        expect(postsOf().map((post) => post.episodePath)).toEqual(["本文/001.txt", "本文/登場人物紹介.txt"]);
        expect(env.opened).toEqual([MANAGE_PAGE]);
        expect(await canDrawPostedRange(work, { sourcePath: intro.filePath })).toBe(false);
        expect(await canDrawPostedRange(work, { sourcePath: episodes[1].filePath })).toBe(true);
      } finally {
        episodes.pop();
      }
    });

    test("作品から始めた回の「どの話まで」では、直す話のことを言わない", async () => {
      answerOne = "range";
      await run();
      expect(picks.at(-1)?.placeHolder).toContain("公開済みの、いちばん最後の話");
      expect(picks.at(-1)?.placeHolder).not.toContain("いま直す話");
    });

    test("投稿サイト設定で線を引き直しても、記録の増えなかったサイトは、確かめたことにしない", async () => {
      const saved = JSON.parse(new TextDecoder().decode(disk.get(ledgerPath)));
      saved.sites.push({ site: "alphapolis", newEpisodeUrl: "https://www.alphapolis.co.jp/mypage/novel/save_episode/123456789" });
      disk.set(ledgerPath, utf8(JSON.stringify(saved)));
      choose = (items) => items.find((item) => item.upto === 1);
      const pick = window.showQuickPick;
      Object.assign(window, {
        showInputBox: async (options: { value?: string }) => options.value ?? "",
        showQuickPick: async (items: PickItem[], options?: { canPickMany?: boolean }) =>
          items.find((item) => item.redo === true) ??
          (options?.canPickMany ? items.filter((item) => item.site === "kakuyomu" || item.site === "alphapolis") : undefined) ??
          (pick as (a: PickItem[], b?: object) => Promise<unknown>)(items, options),
      });
      await configurePostingSites(work);
      expect(postsOf()).toHaveLength(2);
      expect(isLineChecked(work.id, "alphapolis")).toBe(true);
      expect(isLineChecked(work.id, "kakuyomu")).toBe(false);
    });

    test("コピーのあとのボタンも訊く。確かめたあとは訊かない", async () => {
      const copied = { sourcePath: episodes[1].filePath } as Parameters<typeof copiedEpisodeDoubt>[2];
      expect(await copiedEpisodeDoubt(work, "kakuyomu", copied)).toBe("oldLine");
      await rememberLineChecked(work.id, ["kakuyomu"]);
      expect(await copiedEpisodeDoubt(work, "kakuyomu", copied)).toBe("none");
      expect(await copiedEpisodeDoubt({ ...work, id: "別の作品" }, "kakuyomu", copied)).toBe("oldLine");
    });
  });

  test("作品から始めた回も、第1話を新しい話として出さずに、先に訊く", async () => {
    await run();
    expect(baselinePicks()).toHaveLength(1);
    expect(env.opened).toEqual([]);
  });

  test("「読者の反応」の登録で足された投稿先でも、先に訊く", async () => {
    const plan = planReaderStatsPostingSite(emptyPostingLedger(), "kakuyomu", "16816927859", { kind: "add" } as never);
    if (plan.kind !== "add") throw new Error("投稿先が足されなかった");
    disk.set(ledgerPath, utf8(JSON.stringify(withSites(emptyPostingLedger(), [plan.entry]))));
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(1);
    expect(env.opened).toEqual([]);
  });

  test("記録が1件でもあれば、今までどおり訊かない", async () => {
    choose = (items) => items.find((item) => item.upto === 1);
    await run(episodes[1]);
    picks.length = 0;
    await run(episodes[1]);
    expect(baselinePicks()).toHaveLength(0);
  });
});
