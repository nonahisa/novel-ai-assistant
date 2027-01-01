import * as path from "path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { openWorksInfoFromHelper, openWorksInfoPanel, type WorksInfoPanelDeps } from "../../../src/features/worksInfoPanel";
import type { WorkEntry } from "../../../src/models/types";
import { commands, env, Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";

/** 作品情報一覧の受け口（設計書6.68.10）：台帳へ書く所と、書いてはいけない所 */
const NEW_URL = "https://kakuyomu.jp/my/works/111/episodes/new";
const disk = new Map<string, Uint8Array>();
let posted: Record<string, any>[] = [];
let send: (message: unknown) => Promise<void>;
let close: () => void;
let answer: string | undefined;
const opened: string[] = [];
const kept = new Map<string, unknown>();
const memento = { get: (key: string, fallback: unknown) => kept.get(key) ?? fallback, update: async (key: string, value: unknown) => void kept.set(key, value) };
const ran: unknown[][] = [];
const changed = vi.fn(async () => undefined);

const workAt = (id: string): WorkEntry => ({ id, title: id, folderPath: absPath("novels", id), registeredAt: "2026-12-31T00:00:00.000Z" });
const fileOf = (id: string, name = "投稿状態.json") => Uri.file(path.join(workAt(id).folderPath, "設定", name)).fsPath;
const put = (id: string, value: unknown) => disk.set(fileOf(id), new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)));
const read = (id: string) => JSON.parse(new TextDecoder().decode(disk.get(fileOf(id))));
const ledger = { schemaVersion: "1", sites: [{ site: "kakuyomu", newEpisodeUrl: NEW_URL }], siteProfiles: [{ site: "kakuyomu", workId: "111", note: "メモ", later: 1 }], posts: [] };
const rowOf = (id: string) => posted.filter((one) => one.type === "row" && one.row.workId === id).at(-1)?.row;

const framed: unknown[] = [];
async function open(ids: string[], order: string[] = [], start = openWorksInfoPanel): Promise<void> {
  const works = ids.map(workAt);
  const deps = { memento, isWeb: false, registry: { list: () => works, get: (id: string) => works.find((work) => work.id === id) }, shownOrder: () => order, onChanged: changed, addToFrame: async (items: unknown[]) => void framed.push(...items) } as unknown as WorksInfoPanelDeps;
  await start({ subscriptions: [] } as never, deps);
  await send({ type: "ready" });
}

beforeEach(() => {
  close?.();
  disk.clear();
  posted = [];
  opened.length = 0;
  kept.clear();
  ran.length = 0;
  framed.length = 0;
  env.clipboard.text = "";
  answer = undefined;
  changed.mockClear();
  workspace.fs = memoryFs(disk, { deleteRefusesMissing: true, fileStat: { mtime: 1, size: 1 }, folderStat: { mtime: 0, size: 0 }, readDirectory: "nested" });
  const listeners: ((message: unknown) => unknown)[] = [];
  send = async (message) => void (await Promise.all(listeners.map((listener) => listener(message))));
  Object.assign(window, {
    createWebviewPanel: () => ({
      visible: true,
      webview: {
        html: "", cspSource: "x:",
        postMessage: (message: Record<string, unknown>) => void posted.push(message),
        onDidReceiveMessage: (listener: (message: unknown) => unknown) => (listeners.push(listener), { dispose: () => undefined }),
      },
      reveal: () => undefined,
      onDidChangeViewState: () => ({ dispose: () => undefined }),
      onDidDispose: (listener: () => void) => ((close = listener), { dispose: () => undefined }),
      dispose: () => undefined,
    }),
    showInformationMessage: async () => answer,
    showErrorMessage: async () => undefined,
  });
  Object.assign(env, { openExternal: async (uri: { toString(): string }) => (opened.push(uri.toString()), true) });
  Object.assign(commands, { executeCommand: async (...args: unknown[]) => void ran.push(args) });
});

test("左の一覧の順に並べ、並びに無い作品は後ろへ置く", async () => {
  for (const id of ["a", "b", "c"]) put(id, ledger);
  await open(["a", "b", "c"], ["c", "a"]);
  expect(posted.find((one) => one.type === "works")?.works.map((one: { workId: string }) => one.workId)).toEqual(["c", "a", "b"]);
});

test("変えた欄だけを書き、メモと知らない欄を残す。書けたら一覧へ知らせる", async () => {
  put("a", ledger);
  await open(["a"]);
  await send({ type: "saveSite", workId: "a", site: "kakuyomu", patch: { tags: { from: "", to: "海 船" } } });
  expect(read("a").siteProfiles).toEqual([{ site: "kakuyomu", workId: "111", note: "メモ", tags: ["海", "船"], later: 1 }]);
  expect(posted.find((one) => one.type === "saved")).toMatchObject({ ok: true, part: "kakuyomu" });
  expect(changed).toHaveBeenCalledTimes(1);
});

test("フォルダーの無い作品：読めないと出し、保存しても台帳を作らない", async () => {
  await open(["gone"]);
  expect(rowOf("gone")).toMatchObject({ state: "error", message: "作品のフォルダーが見つかりません。" });
  await send({ type: "saveSite", workId: "gone", site: "kakuyomu", patch: { genre: { from: "", to: "SF" } } });
  await send({ type: "saveCompletion", workId: "gone", from: null, to: "ongoing" });
  expect(disk.size).toBe(0);
});

test("読めない台帳は書き換えず、［保存］へ断りを返す", async () => {
  put("a", "{こわれた");
  await open(["a"]);
  expect(rowOf("a").state).toBe("error");
  await send({ type: "saveSite", workId: "a", site: "kakuyomu", patch: { genre: { from: "", to: "SF" } } });
  expect(new TextDecoder().decode(disk.get(fileOf("a")))).toBe("{こわれた");
  expect(posted.find((one) => one.type === "saved")).toMatchObject({ ok: false });
});

test.each([["合わせる", "https://kakuyomu.jp/my/works/222/episodes/new"], [undefined, NEW_URL]])("番号を替えたら、投稿ページのURLを合わせるか訊く（答え：%s）", async (said, url) => {
  put("a", ledger);
  answer = said;
  await open(["a"]);
  await send({ type: "saveSite", workId: "a", site: "kakuyomu", patch: { workId: { from: "111", to: "222" } } });
  expect(read("a")).toMatchObject({ sites: [{ newEpisodeUrl: url }], siteProfiles: [{ workId: "222" }] });
});

test("続けて頼んだ保存は、どちらも入る", async () => {
  put("a", ledger);
  await open(["a"]);
  await Promise.all([
    send({ type: "saveSite", workId: "a", site: "kakuyomu", patch: { genre: { from: "", to: "SF" } } }),
    send({ type: "saveCompletion", workId: "a", from: null, to: "ongoing" }),
  ]);
  expect(read("a")).toMatchObject({ siteProfiles: [{ genre: "SF" }], completion: { value: "ongoing" } });
});

test("外で開くのは台帳から引いたURL。投稿先の追加は投稿サイト設定へ、あらすじは有る無しで分ける", async () => {
  put("a", ledger);
  await open(["a"]);
  await send({ type: "openPage", workId: "a", site: "kakuyomu", url: "https://example.com/" });
  await send({ type: "openPage", workId: "a", site: "note" });
  expect(opened).toEqual(["https://kakuyomu.jp/works/111"]);
  await send({ type: "configureSites", workId: "a" });
  await send({ type: "openBlurb", workId: "a" });
  disk.set(fileOf("a", "synopsis.md"), new TextEncoder().encode("# a\n\n紹介文。\n"));
  await send({ type: "openBlurb", workId: "a" });
  expect(ran.map((args) => args[0])).toEqual(["novelai.configurePostingSites", "novelai.generateWorkBlurb", "novelai.openSynopsisDocs"]);
  expect(ran[0][1]).toMatchObject({ type: "work", work: { id: "a" } });
});

test("なろうAPI：同意するまで通信せず、同意したら押した作品の1つだけを取る", async () => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    const body = url.includes("rankin") ? [] : [{ allcount: 1 }, { ncode: "N1234AB", global_point: 10, fav_novel_cnt: 3, keyword: "海 船", end: 1, novel_type: 1, general_all_no: 3 }];
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  });
  try {
    for (const id of ["a", "b"]) put(id, { ...ledger, sites: [], siteProfiles: [{ site: "narou", workId: "n1234ab" }] });
    await open(["a", "b"]);
    await send({ type: "narouFetch", workId: "a" });
    expect(urls).toEqual([]);
    expect(posted.find((one) => one.type === "narouDone")).toMatchObject({ ok: false });

    await send({ type: "narouAgree", checked: true });
    expect(posted.filter((one) => one.type === "narou").at(-1)?.state).toMatchObject({ opened: false, agreed: false });
    await send({ type: "narouGuideline" });
    await send({ type: "narouAgree", checked: true });
    expect(posted.filter((one) => one.type === "narou").at(-1)?.state).toMatchObject({ opened: true, agreed: true });
    await send({ type: "narouFetch", workId: "a" });
    expect(urls).toHaveLength(2);
    expect(urls.every((url) => url.toLowerCase().includes("n1234ab"))).toBe(true);
    expect(rowOf("a").sites[0].siteTags).toBe("海 船");
    // 届いた値は、作者が打つ欄には入れない
    expect(read("a").siteProfiles).toEqual([{ site: "narou", workId: "n1234ab" }]);
    // 60分に1回
    await send({ type: "narouFetch", workId: "a" });
    expect(urls).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("ヘルパーからまとめて登録", () => {
  const list = (works: object[], more: object = {}) =>
    JSON.stringify({ "novelai-own-works": 1, site: "kakuyomu", source: "list", readAt: "2026-12-31T05:00:00Z", works, ...more });
  const shown = () => posted.filter((one) => one.type === "import").at(-1);
  const done = () => posted.filter((one) => one.type === "importDone").at(-1);

  test("合図で開くと、届いた一覧の面を出す。閉じるまでは台帳も枠も変えない", async () => {
    put("a", ledger);
    const before = read("a");
    env.clipboard.text = list([{ workId: "111", title: "あ", tags: ["海"] }, { workId: "222", title: "い" }]);
    await open(["a"], [], openWorksInfoFromHelper);
    expect(shown()).toMatchObject({ show: true, rows: [{ state: "registered", workId: "a" }, { state: "choose" }] });
    expect(read("a")).toEqual(before);
    expect(framed).toEqual([]);
  });

  test("一覧の無いクリップボードでは画面を開かない", async () => {
    env.clipboard.text = "作者の控え";
    await expect(open(["a"], [], openWorksInfoFromHelper)).resolves.toBeUndefined();
    expect(posted).toEqual([]);
  });

  test("選んだとおりに登録し、同じ番号の作品は空いている欄だけを埋める", async () => {
    put("a", ledger);
    put("b", { schemaVersion: "1", sites: [], siteProfiles: [], posts: [] });
    env.clipboard.text = list([{ workId: "111", title: "あ", tags: ["海"] }, { workId: "222", title: "い" }, { workId: "333", title: "ううう" }]);
    await open(["a", "b"], [], openWorksInfoFromHelper);
    await send({ type: "importApply", choices: [{ key: "kakuyomu:222", to: "b" }, { key: "kakuyomu:333", to: "#frame" }] });
    expect(read("a")).toMatchObject({ siteProfiles: ledger.siteProfiles, siteFacts: [{ tags: ["海"] }] });
    expect(read("b")).toMatchObject({ siteProfiles: [{ site: "kakuyomu", workId: "222" }], sites: [{ site: "kakuyomu" }] });
    expect(framed).toMatchObject([{ workId: "333" }]);
    expect(done()).toMatchObject({ ok: true });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  test("同じ作品を2行で選んだら、2つ目は入れずに言う", async () => {
    put("b", { schemaVersion: "1", sites: [], siteProfiles: [], posts: [] });
    env.clipboard.text = list([{ workId: "222", title: "い" }, { workId: "333", title: "う" }]);
    await open(["b"], [], openWorksInfoFromHelper);
    await send({ type: "importApply", choices: [{ key: "kakuyomu:222", to: "b" }, { key: "kakuyomu:333", to: "b" }] });
    expect(read("b").siteProfiles).toMatchObject([{ workId: "222" }]);
    expect(done()).toMatchObject({ ok: false, message: expect.stringContaining("「う」") });
  });

  test("画面から来た番号・枠の頼みは信用しない。読めない作品があれば枠にも入れない", async () => {
    put("a", ledger);
    env.clipboard.text = list([{ workId: "222", title: "い" }], { source: "registered" });
    await open(["a"], [], openWorksInfoFromHelper);
    await send({ type: "importApply", choices: [{ key: "kakuyomu:222", to: "#frame" }, { key: "kakuyomu:999", to: "a" }] });
    expect(framed).toEqual([]);
    expect(read("a")).toEqual(ledger);
    await send({ type: "importApply", choices: [{ key: "kakuyomu:222", to: "a" }] });
    expect(read("a")).toEqual(ledger);
    expect(done()).toMatchObject({ ok: false, message: expect.stringContaining("別の番号") });
  });
});

describe("ネオページの作品の登録用にコピー", () => {
  const tagged = (tags: string[]) => ({ schemaVersion: "1", sites: [], siteProfiles: [{ site: "kakuyomu", workId: "111", tags }], posts: [], siteFacts: [{ site: "narou", tags: ["届いた"], tagsAt: "2026-12-01T00:00:00Z" }] });

  test("作品名・あらすじ・ほかのサイトのタグをコピーし、登録画面を開く。台帳は変えない", async () => {
    put("a", tagged(["海", "船"]));
    disk.set(fileOf("a", "synopsis.md"), new TextEncoder().encode("# a\n\n紹介文。\n"));
    const before = read("a");
    await open(["a"]);
    // 開く前に、ヘルパーのアイコンを押す案内の窓が出る（受付 T0105）
    Object.assign(window, { showQuickPick: async (items: { label: string }[]) => items.find((item) => item.label.includes("開く")) });
    await send({ type: "copyNewWork", workId: "a" });
    expect(JSON.parse(env.clipboard.text)).toEqual({ "novelai-work": 1, site: "neopage", title: "a", synopsis: "紹介文。", tags: ["届いた", "海", "船"] });
    expect(opened).toEqual(["https://www.neopage.com/author/author-new-book"]);
    expect(read("a")).toEqual(before);
  });

  test("タグが8つを超えたら選んでもらい、取りやめたら何もコピーしない", async () => {
    put("a", tagged([..."12345678"]));
    await open(["a"]);
    let shown: { label: string; picked: boolean }[] = [];
    Object.assign(window, { showQuickPick: async (items: typeof shown) => void (shown = items) });
    await send({ type: "copyNewWork", workId: "a" });
    expect(shown.filter((item) => item.picked)).toHaveLength(8);
    expect(shown).toHaveLength(9);
    expect(env.clipboard.text).toBe("");
    expect(opened).toEqual([]);
  });
});
