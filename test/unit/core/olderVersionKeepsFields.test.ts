import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import { CustomFieldStore } from "../../../src/core/customFieldStore";
import { PostingStore } from "../../../src/core/postingStore";
import { addStep, moveStep, updateSchedule, updateStep } from "../../../src/core/scheduleEdit";
import { ScheduleStore } from "../../../src/core/scheduleStore";
import { SynopsisStore } from "../../../src/core/synopsisStore";
import {
  fieldsFor,
  withFieldRemoved,
  withFieldRestored,
  withFieldsFor,
} from "../../../src/models/customField";
import {
  isKnownPostingSite,
  repeatsReaderStats,
  siteProfile,
  withNothingPosted,
  withPost,
  withRevision,
  withSiteFacts,
  withSiteProfile,
  withSites,
  withSiteWorkNumber,
  withWorkCompletion,
} from "../../../src/models/posting";
import { upsertSynopsis, type ChapterSynopsis } from "../../../src/models/synopsis";
import type { WorkEntry } from "../../../src/models/types";
import { Uri, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";

/**
 * 新しいバージョンが足した欄を、このバージョンの保存で消さない（設計書5.5.18）。
 *
 * 2台で違うバージョンを使うと、古いほうが1か所直して保存しただけで、新しいほうが足した欄が
 * ファイル全体から消える。**ストア越しに、置いてあるファイルの字で確かめる**（読み手だけ直して
 * 書き手が落とす形・`unknownFields` という欄をそのまま書いてしまう形を、どちらも見逃さない）。
 */

const work: WorkEntry = {
  id: "work_test",
  title: "氷の街",
  folderPath: absPath("novels", "work"),
  registeredAt: "2026-09-04T00:00:00.000Z",
};

const T1 = "2026-11-01T00:00:00.000Z";
const T2 = "2026-11-02T00:00:00.000Z";
const T3 = "2026-11-03T00:00:00.000Z";

type Json = Record<string, unknown>;

const disk = new Map<string, Uint8Array>();
const placeOf = (name: string): string => Uri.file(path.join(work.folderPath, "設定", name)).fsPath;

/** 欄の名前が `__proto__` でも自前の欄になるよう、字から作る */
function put(name: string, body: unknown): void {
  const text = JSON.stringify(body, null, 2).split('"PROTO"').join('"__proto__"');
  disk.set(placeOf(name), new TextEncoder().encode(`${text}\n`));
}

function textOf(name: string): string {
  return new TextDecoder().decode(disk.get(placeOf(name)));
}

function read(name: string): Json {
  const text = textOf(name);
  // 持ち越しの入れ物の名前を、作者のファイルへ書かない
  expect(text).not.toMatch(/unknownFields|unknownMetrics|unreadEmotion|unreadSiteProfiles/);
  return JSON.parse(text.split('"__proto__"').join('"PROTO"')) as Json;
}

beforeEach(() => {
  disk.clear();
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk);
});

describe("追加項目の定義", () => {
  const FILE = "custom_fields.json";
  const file = {
    schemaVersion: "0.2",
    fields: [
      { key: "field_001", label: "誕生日", hint: "", multiline: false, color: "赤", PROTO: { a: 1 } },
      { key: "field_002", label: "家紋", hint: "", multiline: false, color: "青" },
    ],
    byKind: { location: [{ key: "field_001", label: "気候", hint: "", multiline: true, unit: "度" }] },
    retiredKeys: { character: ["field_009"] },
    layout: { columns: 2 },
    PROTO: "一番上",
  };

  test("読んでそのまま書いても、どの高さの欄も残る", async () => {
    put(FILE, file);
    const store = new CustomFieldStore(work);
    await store.save(await store.load());
    expect(read(FILE)).toEqual(file);
  });

  test("足す・外す・戻すをしても、ほかの項目の欄は残る", async () => {
    put(FILE, file);
    const store = new CustomFieldStore(work);
    let set = await store.load();
    const added = { key: "field_010", label: "身長", hint: "", multiline: false };
    set = withFieldsFor(set, "character", [...fieldsFor(set, "character"), added]);
    set = withFieldRemoved(set, "character", "field_002");
    set = withFieldRestored(set, "character", { key: "field_009", label: "旧", hint: "", multiline: false });
    await store.save(set);
    expect(read(FILE)).toEqual({
      ...file,
      fields: [file.fields[0], added, { key: "field_009", label: "旧", hint: "", multiline: false }],
      retiredKeys: { character: ["field_002"] },
    });
  });
});

describe("スケジュール", () => {
  const FILE = "スケジュール.json";
  const step = (id: string, more: Json = {}): Json => ({
    id,
    key: "custom",
    label: id,
    days: 3,
    due: null,
    status: "todo",
    doneAt: null,
    note: "",
    parallelWith: null,
    actor: "self",
    ...more,
  });
  const file = {
    schemaVersion: "1",
    schedules: [
      {
        id: "sch_1",
        kind: "webSerial",
        name: "連載",
        followsGoals: false,
        milestone: "2027-03-01",
        targetChars: null,
        steps: [step("a", { reminder: "前日", PROTO: { a: 1 } }), step("b", { reminder: "当日" })],
        serial: {
          weekdays: [1, 4],
          time: null,
          bufferEpisodes: 5,
          firstEpisode: 1,
          endEpisode: null,
          endDate: null,
          charsPerEpisode: null,
          site: null,
          skipHolidays: true,
        },
        note: "",
        createdAt: T1,
        updatedAt: T1,
        color: "緑",
      },
    ],
    calendar: "cal_1",
  };

  test("読んでそのまま書いても、どの高さの欄も残る", async () => {
    put(FILE, file);
    const store = new ScheduleStore(work);
    await store.save(await store.load());
    expect(read(FILE)).toEqual(file);
  });

  test("段と連載の決まりを直しても、欄は残る", async () => {
    put(FILE, file);
    const store = new ScheduleStore(work);
    let now = await store.load();
    now = updateStep(now, "sch_1", "a", { status: "done" }, "2027-01-01", T2);
    now = updateSchedule(now, "sch_1", { serial: { bufferEpisodes: 9 } }, T2);
    now = addStep(now, "sch_1", { label: "足した段", days: 1, afterStepId: "b" }, () => "c", T2);
    now = moveStep(now, "sch_1", "a", 1, T2);
    await store.save(now);
    const [schedule] = file.schedules;
    expect(read(FILE)).toEqual({
      ...file,
      schedules: [
        {
          ...schedule,
          updatedAt: T2,
          serial: { ...schedule.serial, bufferEpisodes: 9 },
          steps: [schedule.steps[1], { ...schedule.steps[0], status: "done", doneAt: "2027-01-01" }, step("c", { label: "足した段", days: 1 })],
        },
      ],
    });
  });
});

describe("投稿の記録", () => {
  const FILE = "投稿状態.json";
  const file = {
    schemaVersion: "1",
    sites: [
      { site: "narou", newEpisodeUrl: "https://syosetu.com/usernoveldatamanage/top/ncode/1/", queue: "朝", PROTO: { a: 1 } },
      { site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/my/works/1/episodes/new", queue: "夜" },
    ],
    siteProfiles: [
      { site: "narou", workId: "n1234ab", series: "三部作" },
      { site: "kakuyomu", genre: "異世界ファンタジー", series: "四部作" },
    ],
    posts: [
      { episodePath: "本文/001.txt", site: "narou", postedAt: T1, siteEpisodeId: "1", visibility: "限定" },
      { episodePath: "本文/002.txt", site: "narou", postedAt: T1, visibility: "公開" },
    ],
    nothingPostedYet: { answeredAt: T1, sites: ["kakuyomu"], askedBy: "画面" },
    revisions: [{ episodePath: "本文/001.txt", site: "narou", revisedAt: T2, why: "誤字" }],
    rankings: [{ site: "narou", recordedAt: T1, board: "日間", rank: 3, total: 100 }],
    readerStats: [
      {
        site: "narou",
        readAt: T1,
        scope: "work",
        metrics: { pv: 10, narou_futureCount: 4 },
        source: "manual",
        device: "スマホ",
      },
    ],
    siteFacts: [{ site: "narou", tags: ["幽霊"], tagsAt: T1, ageLimit: "R15" }],
    tagChanges: [{ site: "narou", changedAt: T1, before: ["冬"], after: ["幽霊"], by: "作者" }],
    completion: { value: "ongoing", setAt: T1, reason: "再開" },
    pinned: ["narou"],
    PROTO: "一番上",
  };

  test("読んでそのまま書いても、どの高さの欄も残る", async () => {
    put(FILE, file);
    const store = new PostingStore(work);
    await store.save(await store.load());
    expect(read(FILE)).toEqual(file);
  });

  test("順位の、読めない出どころ・期間・添え物も、元のまま残る（読めた物は作者の画面に出る形で読む）", async () => {
    const rankings = [
      { site: "narou", recordedAt: T1, board: "daily", rank: 3, source: "other-api", span: "hourly", genre: 7 },
      { site: "narou", recordedAt: T2, board: "daily", rank: 2, source: "helper", span: "daily", boardLabel: "日間" },
    ];
    put(FILE, { ...file, rankings });
    const store = new PostingStore(work);
    const ledger = await store.load();
    expect(ledger.rankings[0]).toMatchObject({ rank: 3 });
    expect(ledger.rankings[0].source).toBeUndefined();
    expect(ledger.rankings[1]).toEqual(rankings[1]);
    await store.save(ledger);
    expect(read(FILE).rankings).toEqual(rankings);
  });

  test("件を組み直す操作（投稿・投稿先・作品情報・状態の切り替え）をしても残る", async () => {
    put(FILE, file);
    const store = new PostingStore(work);
    let ledger = await store.load();
    ledger = withPost(ledger, "本文/001.txt", "narou", T3);
    ledger = withRevision(ledger, "本文/002.txt", "narou", T3);
    ledger = withSites(
      ledger,
      ledger.sites.map(({ site, newEpisodeUrl }) => ({ site, newEpisodeUrl }))
    );
    ledger = withSiteProfile(ledger, "narou", { ...siteProfile(ledger, "narou"), note: "メモ" });
    ledger = withNothingPosted(ledger, ["kakuyomu"], T3);
    ledger = withSiteFacts(ledger, { site: "narou", readAt: T3, tags: ["幽霊", "冬"] }).ledger;
    ledger = withSiteWorkNumber(ledger, "narou", "999", T3)!;
    ledger = withWorkCompletion(ledger, "completed", T3);
    await store.save(ledger);
    expect(read(FILE)).toEqual({
      ...file,
      siteProfiles: [{ ...file.siteProfiles[0], note: "メモ" }, file.siteProfiles[1]],
      posts: [file.posts[1], { ...file.posts[0], postedAt: T3 }],
      nothingPostedYet: { ...file.nothingPostedYet, answeredAt: T3 },
      revisions: [...file.revisions, { episodePath: "本文/002.txt", site: "narou", revisedAt: T3 }],
      siteFacts: [
        { ...file.siteFacts[0], tags: ["幽霊", "冬"], tagsAt: T3, siteWorkNumber: "999", siteWorkNumberAt: T3 },
      ],
      tagChanges: [...file.tagChanges, { site: "narou", changedAt: T3, before: ["幽霊"], after: ["幽霊", "冬"] }],
      completion: { value: "completed", setAt: T3, reason: "再開" },
    });
  });

  test("知っている欄が1つも無い作品情報も消さない。登録済みのサイトとは数えない", async () => {
    put(FILE, { sites: [], siteProfiles: [{ site: "note", series: "五部作" }], posts: [] });
    const store = new PostingStore(work);
    let ledger = await store.load();
    expect(isKnownPostingSite(ledger, "note")).toBe(false);
    expect(siteProfile(ledger, "note")).toBeUndefined();
    await store.save(ledger);
    expect(read(FILE).siteProfiles).toEqual([{ site: "note", series: "五部作" }]);

    // 中身を入れたら1件に合わさり、全部空にしても知らない欄は残る
    ledger = withSiteProfile(ledger, "note", { genre: "日記" });
    await store.save(ledger);
    expect(read(FILE).siteProfiles).toEqual([{ site: "note", genre: "日記", series: "五部作" }]);
    ledger = withSiteProfile(ledger, "note", undefined);
    expect(isKnownPostingSite(ledger, "note")).toBe(false);
    await store.save(ledger);
    expect(read(FILE).siteProfiles).toEqual([{ site: "note", series: "五部作" }]);
  });

  test("旧形式の作品情報の知らない欄も、持ち上げた先へ付いていく（旧形式では書かない）", async () => {
    put(FILE, {
      sites: [{ ...file.sites[1], profile: { genre: "現代", series: "六部作" } }],
      posts: [],
    });
    const store = new PostingStore(work);
    await store.save(await store.load());
    expect(read(FILE).sites).toEqual([file.sites[1]]);
    expect(read(FILE).siteProfiles).toEqual([{ site: "kakuyomu", genre: "現代", series: "六部作" }]);
  });

  test("新旧の作品情報が両方あり、新しいほうに知らない欄しか無いなら、旧いほうの中身と合わせる", async () => {
    put(FILE, {
      sites: [{ ...file.sites[0], profile: { workId: "n1", note: "メモ", series: "旧" } }],
      siteProfiles: [{ site: "narou", series: "三部作" }],
      posts: [],
    });
    const store = new PostingStore(work);
    await store.save(await store.load());
    expect(read(FILE).siteProfiles).toEqual([{ site: "narou", workId: "n1", note: "メモ", series: "三部作" }]);
  });

  test("知らない指標は、数の並びにも、同じ数かの見分けにも出さない", async () => {
    put(FILE, file);
    const ledger = await new PostingStore(work).load();
    expect(ledger.readerStats[0].metrics).toEqual({ pv: 10 });
    expect(
      repeatsReaderStats(ledger, { site: "narou", readAt: T1, scope: "work", metrics: { pv: 10 }, source: "manual" })
    ).toBe(true);
  });
});

describe("各話あらすじの感情の値", () => {
  const FILE = "chapter_synopses.json";
  const entry = (chapter: number, emotion: unknown, more: Json = {}): Json => ({
    chapter,
    fileName: `00${chapter}.txt`,
    title: null,
    synopsis: "あらすじ",
    sourceHash: "hash",
    model: "test",
    promptVersion: "1.0",
    autoGenerated: true,
    authorNotes: "",
    emotion,
    updatedAt: null,
    ...more,
  });
  /** この版が読めない・丸める形。右は、画面と計算が使う値（今までと同じ） */
  const FORMS: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ["valence が無い", { intensity: 7, tone: "静か" }, null],
    ["並び", [7, 3], null],
    ["字", "高まり", null],
    ["知らない dominant", { intensity: 7, valence: 1, dominant: "驚", reason: "" }, { intensity: 7, valence: 1, dominant: null, reason: "" }],
    ["範囲の外", { intensity: 70, valence: -40, dominant: "哀", reason: "" }, { intensity: 10, valence: -5, dominant: "哀", reason: "" }],
    ["字でない理由", { intensity: 7, valence: 1, dominant: null, reason: ["長い"] }, { intensity: 7, valence: 1, dominant: null, reason: "" }],
  ];
  const incoming = (chapter: number, emotion: ChapterSynopsis["emotion"]): ChapterSynopsis =>
    entry(chapter, emotion, { synopsis: "作り直し" }) as unknown as ChapterSynopsis;
  const written = (): unknown[] => (read(FILE).episodes as Json[]).map((one) => one.emotion);

  test.each(FORMS)("%s：別の話を直しても元のまま。読む値は今までと同じ", async (_name, raw, seen) => {
    put(FILE, { schemaVersion: "0.1", episodes: [entry(1, raw), entry(2, null)] });
    const store = new SynopsisStore(work);
    const set = await store.load();
    expect(set.episodes[0].emotion).toEqual(seen);
    await store.save(upsertSynopsis(set, incoming(2, null)).set);
    expect(written()).toEqual([raw, null]);
  });

  test.each(FORMS)("%s：作者が書き直した話は、測り直せたときだけ入れ替わる", async (_name, raw, seen) => {
    put(FILE, { schemaVersion: "0.1", episodes: [entry(1, raw, { autoGenerated: false })] });
    const store = new SynopsisStore(work);
    let { set } = upsertSynopsis(await store.load(), incoming(1, null));
    await store.save(set);
    expect(written()).toEqual([raw]);
    // 丸めた値と同じ数で測り直しても、測り直した値を書く
    const measured = (seen ?? { intensity: 1, valence: 1, dominant: null, reason: "" }) as ChapterSynopsis["emotion"];
    ({ set } = upsertSynopsis(set, incoming(1, { ...measured! })));
    await store.save(set);
    expect(written()).toEqual([measured]);
  });

  test("AI が作り直した話は、新しい測りに入れ替わる", async () => {
    put(FILE, { schemaVersion: "0.1", episodes: [entry(1, { intensity: 70, valence: 0 })] });
    const store = new SynopsisStore(work);
    const measured = { intensity: 3, valence: 2, dominant: "喜" as const, reason: "" };
    await store.save(upsertSynopsis(await store.load(), incoming(1, measured)).set);
    expect(written()).toEqual([measured]);
  });

  test("`__proto__` という名前の欄も、作り直しで落とさない", async () => {
    put(FILE, { schemaVersion: "0.1", episodes: [entry(1, null, { PROTO: { a: 1 } })] });
    const store = new SynopsisStore(work);
    await store.save(upsertSynopsis(await store.load(), incoming(1, null)).set);
    expect((read(FILE).episodes as Json[])[0].PROTO).toEqual({ a: 1 });
  });
});
