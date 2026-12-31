import { describe, expect, test } from "vitest";
import {
  IME_TSV_HEADER,
  IME_TSV_KINDS,
  buildCurrentWorkNotice,
  buildImeTsv,
  buildWorksList,
  createdAtOf,
  decideImeFront,
  deriveWorkUid,
  planWorkUids,
  type WorkUidCandidate,
  imeNoticeKey,
  imeOldStateDir,
  imeStateDir,
  imeTsvPath,
  isValidWorkUid,
  noticeWindowOf,
  serializeImeJson,
  shouldWriteImeNotice,
  withoutExcluded,
  workUidStateOf,
  type ImeFront,
} from "../../../src/core/imeCurrentWork";
import {
  buildDictionary,
  type DictionaryEntry,
  type DictionaryKind,
} from "../../../src/core/imeDictionary";
import { parseWorkConfig } from "../../../src/core/workRegistry";
import type { Character } from "../../../src/models/character";

/**
 * オリジナルIME へ渡す知らせ・一覧・核向けの辞書の形（設計書6.13.7）。
 *
 * 形の正は IME のリポジトリの計画書（novel-ime の docs/作品ごとの辞書の切り替え_計画.md、
 * bf35962 の 3.1〜3.5）。**欄の名前と並びは計画書の例と同じにする**——IME の核が
 * その名前で読むので、1字違えば作品の語が出ない。
 */

const ref = {
  workUid: "0f8c2a54-1b9e-4c1d-9a7e-3d2f6b8e1c40",
  title: "いじめられっ子",
  workDir: "C:\\Users\\a\\novel\\いじめられっ子",
  dictionary: "C:\\Users\\a\\novel\\いじめられっ子\\.aiwriter\\exports\\ime\\novel-ime.tsv",
};
const now = new Date(2026, 10, 15, 1, 23, 45, 0);

describe("いまの作品の知らせ（integration-current-work.json）", () => {
  test("欄の名前と並びが計画書の例と同じ", () => {
    const notice = buildCurrentWorkNotice({
      work: ref,
      dictionaryHash: "sha256:abc",
      vertical: true,
      window: 12345,
      now,
    });
    expect(Object.keys(notice)).toEqual([
      "v",
      "sender",
      "workUid",
      "title",
      "workDir",
      "dictionary",
      "dictionaryHash",
      "window",
      "vertical",
      "at",
    ]);
    expect(notice.v).toBe(1);
    expect(notice.sender).toBe("novel-ai-assistant");
    expect(notice.workUid).toBe(ref.workUid);
    expect(notice.title).toBe("いじめられっ子");
    // 道は `/` 区切り（計画書の例 `C:/Users/…`）
    expect(notice.workDir).toBe("C:/Users/a/novel/いじめられっ子");
    expect(notice.dictionary).toBe(
      "C:/Users/a/novel/いじめられっ子/.aiwriter/exports/ime/novel-ime.tsv"
    );
    expect(notice.dictionaryHash).toBe("sha256:abc");
    expect(notice.window).toBe(12345);
    // 時差つき（`toISOString` の Z ではない）
    expect(notice.at).toMatch(/^2026-11-15T01:23:45\.000[+-]\d{2}:\d{2}$/);
  });

  test("vertical は true・false・null の3つ", () => {
    const of = (vertical: boolean | null) =>
      buildCurrentWorkNotice({ work: ref, dictionaryHash: null, vertical, window: 1, now })
        .vertical;
    expect(of(true)).toBe(true);
    expect(of(false)).toBe(false);
    expect(of(null)).toBeNull();
  });

  test("作品の外・閉じたときは workUid も向きも null", () => {
    const notice = buildCurrentWorkNotice({
      work: null,
      dictionaryHash: "sha256:古い",
      vertical: true,
      window: 7,
      now,
    });
    expect(notice.workUid).toBeNull();
    expect(notice.title).toBeNull();
    expect(notice.workDir).toBeNull();
    expect(notice.dictionary).toBeNull();
    expect(notice.dictionaryHash).toBeNull();
    expect(notice.vertical).toBeNull();
    expect(notice.window).toBe(7);
  });

  test("ファイルの中身は JSON で LF・末尾に改行。窓の番号を読み返せる", () => {
    const text = serializeImeJson(
      buildCurrentWorkNotice({ work: ref, dictionaryHash: null, vertical: false, window: 42, now })
    );
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.includes("\r")).toBe(false);
    expect(JSON.parse(text).vertical).toBe(false);
    expect(noticeWindowOf(text)).toBe(42);
    expect(noticeWindowOf("{壊れた")).toBeUndefined();
  });

  test("同じ中身かを比べる鍵は時刻を見ない", () => {
    const a = buildCurrentWorkNotice({ work: ref, dictionaryHash: null, vertical: true, window: 1, now });
    const b = buildCurrentWorkNotice({
      work: ref,
      dictionaryHash: null,
      vertical: true,
      window: 1,
      now: new Date(now.getTime() + 60_000),
    });
    const c = buildCurrentWorkNotice({ work: ref, dictionaryHash: null, vertical: false, window: 1, now });
    expect(imeNoticeKey(a)).toBe(imeNoticeKey(b));
    expect(imeNoticeKey(a)).not.toBe(imeNoticeKey(c));
  });
});

describe("作品の一覧（integration-works.json）", () => {
  test("欄の名前が計画書と同じ（書いた窓は window）", () => {
    const list = buildWorksList({ works: [ref], window: 99, now });
    expect(Object.keys(list)).toEqual(["v", "sender", "window", "works", "at"]);
    expect(list.sender).toBe("novel-ai-assistant");
    expect(list.works).toEqual([
      {
        workUid: ref.workUid,
        title: "いじめられっ子",
        workDir: "C:/Users/a/novel/いじめられっ子",
        dictionary: "C:/Users/a/novel/いじめられっ子/.aiwriter/exports/ime/novel-ime.tsv",
      },
    ]);
  });

  test("同じ番号の作品は1つだけ載せる（写しを登録したとき）", () => {
    const list = buildWorksList({
      works: [ref, { ...ref, title: "写し", workDir: "D:\\写し" }],
      window: 1,
      now,
    });
    expect(list.works.map((work) => work.title)).toEqual(["いじめられっ子"]);
  });
});

describe("核向けの辞書（novel-ime.tsv）", () => {
  const entry = (
    surface: string,
    reading: string,
    kind: DictionaryKind,
    baseName?: string
  ): DictionaryEntry => ({
    surface,
    reading,
    kind,
    partOfSpeech: "名詞",
    ...(baseName ? { baseName } : {}),
  });

  test("1行目・4列・BOM 無し・LF", () => {
    const text = buildImeTsv([
      entry("月島灯", "つきしまあかり", "character"),
      entry("アカリ", "あかり", "character", "月島灯"),
    ]);
    const bytes = new TextEncoder().encode(text);
    // BOM（EF BB BF）が無い
    expect([...bytes.slice(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);
    expect(text.includes("\r")).toBe(false);
    expect(text.endsWith("\n")).toBe(true);
    const lines = text.split("\n");
    expect(lines[0]).toBe(IME_TSV_HEADER);
    expect(lines[0]).toBe("#novel-ime-dictionary v1");
    expect(lines[1].split("\t")).toEqual(["月島灯", "つきしまあかり", "character", ""]);
    expect(lines[2].split("\t")).toEqual(["アカリ", "あかり", "character", "月島灯"]);
  });

  test("設定資料の説明があれば6列目に置く（5列目は空）。無い行は4列のまま（IME の後継と取り決め 2026-12-06）", () => {
    const text = buildImeTsv([
      { ...entry("エルナ", "えるな", "character"), note: "主人公の妹・14歳" },
      { ...entry("エル", "える", "character", "エルナ"), note: "主人公の妹・14歳" },
      entry("月島灯", "つきしまあかり", "character"),
      // タブや改行が混ざっても行は壊さない（空白へ）
      { ...entry("霧の港", "きりのみなと", "location"), note: "北の\t港町\n冬は霧" },
    ]);
    const rows = text.split("\n").slice(1).filter(Boolean).map((line) => line.split("\t"));
    expect(rows[0]).toEqual(["エルナ", "えるな", "character", "", "", "主人公の妹・14歳"]);
    expect(rows[1]).toEqual(["エル", "える", "character", "エルナ", "", "主人公の妹・14歳"]);
    expect(rows[2]).toEqual(["月島灯", "つきしまあかり", "character", ""]);
    expect(rows[3]).toEqual(["霧の港", "きりのみなと", "location", "", "", "北の 港町 冬は霧"]);
  });

  test("説明は40字で切る（IME の候補の注は1行）", () => {
    const long = "あ".repeat(50);
    const text = buildImeTsv([{ ...entry("長い", "ながい", "term"), note: long }]);
    const row = text.split("\n")[1].split("\t");
    expect([...row[5]].length).toBeLessThanOrEqual(40);
  });

  test("表記の決めごとは notation の行で、設定資料の語のあと・よく使う語の前（設計書6.8.9）", () => {
    const text = buildImeTsv(
      [entry("月島灯", "つきしまあかり", "character")],
      [{ surface: "頑張る", reading: "がんばる", count: 9 }],
      [
        { surface: "出来る", reading: "できる" },
        { surface: "すべて", reading: "すべて" },
        { surface: "頑張る", reading: "がんばる" },
      ]
    );
    expect(text.split("\n").filter(Boolean)).toEqual([
      IME_TSV_HEADER,
      "月島灯\tつきしまあかり\tcharacter\t",
      "出来る\tできる\tnotation\t",
      "すべて\tすべて\tnotation\t",
      // よく使う語の行とは重ねない（決めた表記を2番目止まりで並べない）
      "頑張る\tがんばる\tnotation\t",
    ]);
  });

  test("決めごとの行：1字の表記・かなでない読み・設定資料と同じ表記は出さない", () => {
    const text = buildImeTsv(
      [entry("素敵", "すてき", "term")],
      [],
      [
        { surface: "尚", reading: "なお" },
        { surface: "綺麗", reading: "キレイ" },
        { surface: "素敵", reading: "すてき" },
        { surface: "な\tお", reading: "なお" },
      ]
    );
    expect(text.split("\n").filter(Boolean)).toEqual([IME_TSV_HEADER, "素敵\tすてき\tterm\t"]);
  });

  test("種類は計画書の5つ", () => {
    expect(IME_TSV_KINDS).toEqual(["character", "location", "organization", "ability", "term"]);
  });

  test("タブ・改行を含む語と、64字を超える語は書かない", () => {
    const text = buildImeTsv([
      entry("割れ\tた", "われた", "term"),
      entry("長い", "な".repeat(65), "term"),
      entry("聖言", "せいげん", "term"),
    ]);
    expect(text.split("\n").filter(Boolean)).toEqual([IME_TSV_HEADER, "聖言\tせいげん\tterm\t"]);
  });

  test("語の選び方は IME 辞書出力と同じ（別名に本体の名前・モブを外す）", () => {
    const character = (name: string, extra: Partial<Character>): Character =>
      ({
        id: name,
        name,
        reading: null,
        aliases: [],
        isMob: false,
        ...extra,
      }) as unknown as Character;
    const built = buildDictionary({
      characters: [
        character("月島灯", { reading: "つきしまあかり", aliases: ["アカリ"] }),
        character("通行人", { reading: "つうこうにん", isMob: true }),
      ],
      abilities: [],
      locations: [],
    });
    const rows = buildImeTsv(built.entries).split("\n").slice(1).filter(Boolean);
    expect(rows).toEqual([
      "アカリ\tあかり\tcharacter\t月島灯",
      "月島灯\tつきしまあかり\tcharacter\t",
    ]);
  });

  test("作者が外した語を外す", () => {
    const entries = [entry("月島灯", "つきしまあかり", "character"), entry("聖言", "せいげん", "term")];
    expect(withoutExcluded(entries, ["聖言"]).map((one) => one.surface)).toEqual(["月島灯"]);
  });

  test("置き場は作品の .aiwriter/exports/ime/novel-ime.tsv", () => {
    expect(imeTsvPath("C:\\novel\\作品")).toBe("C:\\novel\\作品\\.aiwriter\\exports\\ime\\novel-ime.tsv");
    expect(imeTsvPath("/Users/a/novel/作品/")).toBe("/Users/a/novel/作品/.aiwriter/exports/ime/novel-ime.tsv");
  });
});

describe("書かない4つの条件", () => {
  const all = {
    canRunProcesses: true,
    remoteName: undefined,
    enabled: true,
    stateDirExists: true,
  };

  test("4つそろえば書く", () => {
    expect(shouldWriteImeNotice(all)).toBe(true);
  });

  test("ブラウザ版では書かない", () => {
    expect(shouldWriteImeNotice({ ...all, canRunProcesses: false })).toBe(false);
  });

  test("リモート（WSL・SSH）では書かない", () => {
    expect(shouldWriteImeNotice({ ...all, remoteName: "wsl" })).toBe(false);
  });

  test("設定が off なら書かない", () => {
    expect(shouldWriteImeNotice({ ...all, enabled: false })).toBe(false);
  });

  test("置き場のフォルダーが無ければ書かない（IME の無い機械）", () => {
    expect(shouldWriteImeNotice({ ...all, stateDirExists: false })).toBe(false);
  });

  test("置き場は Windows が LOCALAPPDATA、Mac が Application Support。ほかは無し", () => {
    expect(
      imeStateDir({ platform: "win32", localAppData: "C:\\Users\\a\\AppData\\Local\\" })
    ).toBe("C:\\Users\\a\\AppData\\Local\\rittoku-ime");
    expect(imeStateDir({ platform: "darwin", home: "/Users/a" })).toBe(
      "/Users/a/Library/Application Support/rittoku-ime"
    );
    expect(imeStateDir({ platform: "win32" })).toBeUndefined();
    expect(imeStateDir({ platform: "linux", home: "/home/a" })).toBeUndefined();
    expect(imeStateDir({ platform: undefined })).toBeUndefined();
  });

  test("改名前の置き場（novel-ime）も同じ決め方で返す", () => {
    expect(
      imeOldStateDir({ platform: "win32", localAppData: "C:\\Users\\a\\AppData\\Local\\" })
    ).toBe("C:\\Users\\a\\AppData\\Local\\novel-ime");
    expect(imeOldStateDir({ platform: "darwin", home: "/Users/a/" })).toBe(
      "/Users/a/Library/Application Support/novel-ime"
    );
    expect(imeOldStateDir({ platform: "linux", home: "/home/a" })).toBeUndefined();
    expect(imeOldStateDir({ platform: "win32" })).toBeUndefined();
  });
});

describe("作品の番号（workUid）", () => {
  test("ある番号は present、無ければ absent、形が悪ければ invalid", () => {
    expect(workUidStateOf({ workUid: ref.workUid })).toEqual({
      kind: "present",
      workUid: ref.workUid,
    });
    expect(workUidStateOf({ workTitle: "x" })).toEqual({ kind: "absent" });
    // IME はファイル名に使うので、区切り文字の混じった値は使わない
    expect(workUidStateOf({ workUid: "..\\学習" })).toEqual({ kind: "invalid" });
    expect(workUidStateOf({ workUid: 12 })).toEqual({ kind: "invalid" });
    expect(workUidStateOf([])).toEqual({ kind: "invalid" });
    expect(isValidWorkUid("short")).toBe(false);
  });

  test("作品設定を読み直しても番号が残る（ほかの欄を書くたびに消えない）", () => {
    const config = parseWorkConfig({
      schemaVersion: "1.0",
      workTitle: "作品",
      manuscriptDir: "本文",
      settingsDir: "設定",
      createdAt: "2026-11-16T00:00:00.000Z",
      workUid: ref.workUid,
    });
    expect(config.workUid).toBe(ref.workUid);
  });
});

describe("番号の作り方（作者の決定 2026-11-17「A：createdAt から作る」。計画書 3.6 は 9b4e445）", () => {
  const createdAt = createdAtOf({ createdAt: "2026-11-16T00:00:00.000Z" }) as string;
  const candidate = (
    key: string,
    extra: Partial<WorkUidCandidate> = {}
  ): WorkUidCandidate => ({
    key,
    createdAt,
    title: `作品${key}`,
    folderName: `作品${key}`,
    ...extra,
  });
  const noRandom = () => {
    throw new Error("乱数は使わないはず");
  };

  test("同じ createdAt なら、どの機械でも同じ番号", () => {
    const a = planWorkUids([candidate("1")], noRandom).get("1");
    const b = planWorkUids([candidate("1")], noRandom).get("1");
    expect(a).toBe(b);
    expect(a).toBe(deriveWorkUid(createdAt));
    expect(a).toMatch(/^c-[0-9a-f]{32}$/);
  });

  test("時間帯の書き方が違っても同じ（UTC にそろえてからハッシュにかける）", () => {
    expect(createdAtOf({ createdAt: "2026-11-16T09:00:00+09:00" })).toBe(
      createdAtOf({ createdAt: "2026-11-16T00:00:00.000Z" })
    );
    expect(createdAtOf({ createdAt: "2026-11-16T09:00:00+09:00" })).toBe(
      "2026-11-16T00:00:00.000Z"
    );
  });

  test("createdAt が無い・日時として読めないときは乱数", () => {
    expect(createdAtOf({})).toBeUndefined();
    expect(createdAtOf({ createdAt: "きのう" })).toBeUndefined();
    expect(createdAtOf({ createdAt: 20261116 })).toBeUndefined();
    const uid = planWorkUids(
      [candidate("1", { createdAt: undefined })],
      () => "0f8c2a54-1b9e-4c1d-9a7e-3d2f6b8e1c40"
    ).get("1");
    expect(uid).toBe("c-0f8c2a54-1b9e-4c1d-9a7e-3d2f6b8e1c40");
  });

  test("番号の字は英数字と - だけ。: / \\ * ? \" < > | と _ が入らない。空でなく100字未満", () => {
    const uids = [
      ...planWorkUids(
        [
          candidate("1"),
          candidate("2"),
          candidate("3", { title: "作品1", folderName: "test-写し" }),
          // 乱数が使えない字を含んでも、英数字と - だけに落としてから使う
          candidate("4", { createdAt: undefined }),
        ],
        () => "a_b:c/d\\e*f?g\"h<i>j|k-1234-5678"
      ).values(),
    ];
    for (const uid of uids) {
      expect(uid.length).toBeGreaterThan(0);
      expect(uid.length).toBeLessThan(100);
      expect(uid).toMatch(/^[A-Za-z0-9-]+$/);
      expect(/[:/\\*?"<>|_]/.test(uid)).toBe(false);
      expect(isValidWorkUid(uid)).toBe(true);
    }
    expect(isValidWorkUid("abc_defgh")).toBe(false);
    expect(isValidWorkUid("a".repeat(100))).toBe(false);
    expect(isValidWorkUid("a".repeat(99))).toBe(true);
  });

  test("作品の題やフォルダーの名前と同じ字にしない", () => {
    const derived = deriveWorkUid(createdAt);
    // 題が（ありえないが）作った番号と同じなら、次の作り方へ移る
    const uid = planWorkUids([candidate("1", { title: derived, folderName: derived })], noRandom).get("1");
    expect(uid).not.toBe(derived);
    expect(uid).toBe(deriveWorkUid(JSON.stringify([createdAt, derived])));
  });

  test("試しの作品（フォルダーが test- で始まる）は番号も test- で始まる。乱数のときも", () => {
    const derived = planWorkUids([candidate("1", { folderName: "test-作品" })], noRandom).get("1");
    expect(derived).toMatch(/^test-[0-9a-f]{32}$/);
    const drawn = planWorkUids(
      [candidate("1", { folderName: "test-作品", createdAt: undefined })],
      () => "0f8c2a54-1b9e-4c1d-9a7e-3d2f6b8e1c40"
    ).get("1");
    expect(drawn).toBe("test-0f8c2a54-1b9e-4c1d-9a7e-3d2f6b8e1c40");
  });

  test("写して createdAt が重なったら、2つ目は createdAt と題から。順は渡し方に依らない", () => {
    const original = candidate("x", { title: "あ" });
    const copy = candidate("y", { title: "い" });
    const forward = planWorkUids([original, copy], noRandom);
    const backward = planWorkUids([copy, original], noRandom);
    expect(forward.get("x")).toBe(deriveWorkUid(createdAt));
    expect(forward.get("y")).toBe(deriveWorkUid(JSON.stringify([createdAt, "い"])));
    expect(backward).toEqual(forward);
  });

  test("2つの作り方がどちらも重なったとき（createdAt も題も同じ3つ目）だけ乱数", () => {
    const uids = planWorkUids(
      [
        candidate("x", { title: "同じ" }),
        candidate("y", { title: "同じ" }),
        candidate("z", { title: "同じ" }),
      ],
      () => "0f8c2a54-1b9e-4c1d-9a7e-3d2f6b8e1c40"
    );
    expect(uids.get("x")).toBe(deriveWorkUid(createdAt));
    expect(uids.get("y")).toBe(deriveWorkUid(JSON.stringify([createdAt, "同じ"])));
    expect(uids.get("z")).toBe("c-0f8c2a54-1b9e-4c1d-9a7e-3d2f6b8e1c40");
  });

  test("既にある番号は変えず、新しい番号はそれと重ならない", () => {
    const uids = planWorkUids(
      [candidate("old", { existing: deriveWorkUid(createdAt) }), candidate("new", { title: "新" })],
      noRandom
    );
    expect(uids.get("old")).toBe(deriveWorkUid(createdAt));
    expect(uids.get("new")).toBe(deriveWorkUid(JSON.stringify([createdAt, "新"])));
  });
});

describe("いまの作品と向きを決める（計画書 3.4）", () => {
  type W = { id: string };
  const a: W = { id: "a" };
  const b: W = { id: "b" };
  const find = (filePath: string): W | undefined =>
    filePath.startsWith("/a/") ? a : filePath.startsWith("/b/") ? b : undefined;

  test("原稿エディターが前に来たらその作品と向き", () => {
    expect(
      decideImeFront<W>(undefined, {
        kind: "front",
        front: { source: "manuscript", filePath: "/a/001.txt", vertical: true },
      }, find)
    ).toEqual({ work: a, vertical: true });
    expect(
      decideImeFront<W>(undefined, {
        kind: "front",
        front: { source: "manuscript", filePath: "/a/001.txt", vertical: false },
      }, find)
    ).toEqual({ work: a, vertical: false });
  });

  test("ふつうのエディターでは向きが分からない（null）", () => {
    const previous: ImeFront<W> = { work: a, vertical: true };
    expect(
      decideImeFront<W>(previous, { kind: "front", front: { source: "text", filePath: "/b/x.md" } }, find)
    ).toEqual({ work: b, vertical: null });
  });

  test("作品の外のファイル・パネルでは替えない", () => {
    const previous: ImeFront<W> = { work: a, vertical: true };
    expect(
      decideImeFront<W>(previous, { kind: "front", front: { source: "text", filePath: "/外/x.md" } }, find)
    ).toBe(previous);
    expect(decideImeFront<W>(previous, { kind: "front", front: { source: "none" } }, find)).toBe(previous);
  });

  test("起動で前に何も無ければ、開いている作品が1つのときだけそれ", () => {
    expect(
      decideImeFront<W>(undefined, { kind: "startup", front: { source: "none" }, openWorks: [a] }, find)
    ).toEqual({ work: a, vertical: null });
    expect(
      decideImeFront<W>(undefined, { kind: "startup", front: { source: "none" }, openWorks: [a, b] }, find)
    ).toBeUndefined();
  });

  test("焦点が来たら、その窓の最後の前面の作品", () => {
    const previous: ImeFront<W> = { work: a, vertical: null };
    expect(
      decideImeFront<W>(previous, {
        kind: "focus",
        front: { source: "manuscript", filePath: "/b/002.txt", vertical: true },
      }, find)
    ).toEqual({ work: b, vertical: true });
  });
});

describe("buildImeTsv：よく使う語（frequent）", () => {
  const base: DictionaryEntry[] = [
    { surface: "月島灯", reading: "つきしまあかり", kind: "character", partOfSpeech: "名詞" },
  ];

  test("frequent が無ければ今と完全に同じ出力", () => {
    expect(buildImeTsv(base, [])).toBe(buildImeTsv(base));
    expect(buildImeTsv(base)).toBe(`${IME_TSV_HEADER}\n月島灯\tつきしまあかり\tcharacter\t\n`);
  });

  test("末尾に5列で出る・4列目は空・設定資料の行は変わらない", () => {
    const text = buildImeTsv(base, [
      { surface: "ゲーム", reading: "げーむ", count: 3 },
      { surface: "ドラゴン", reading: "どらごん", count: 7 },
    ]);
    const lines = text.split("\n").filter(Boolean);
    expect(lines[0]).toBe(IME_TSV_HEADER);
    expect(lines[1]).toBe("月島灯\tつきしまあかり\tcharacter\t");
    expect(lines[2].split("\t")).toEqual(["ドラゴン", "どらごん", "frequent", "", "7"]);
    expect(lines[3].split("\t")).toEqual(["ゲーム", "げーむ", "frequent", "", "3"]);
    expect(text.endsWith("\n")).toBe(true);
  });

  test("64字を超える語・タブを含む語は落とす", () => {
    const text = buildImeTsv([], [
      { surface: "ア".repeat(65), reading: "あ", count: 3 },
      { surface: "割れ\tた", reading: "われた", count: 3 },
    ]);
    expect(text).toBe(`${IME_TSV_HEADER}\n`);
  });

  test("読みの無い語は #noreading の行で最後に出す。印・表記・種類・本体の名前・回数の5列", () => {
    const text = buildImeTsv(
      base,
      [{ surface: "ゲーム", reading: "げーむ", count: 3 }],
      [{ surface: "霧笛", reading: "むてき" }],
      [
        { surface: "白樺", kind: "character", count: 12 },
        { surface: "灯台守", kind: "term", baseName: "番人", count: 0 },
        { surface: "身分の制度", kind: "world", count: 4 },
        // 読みの分かっている語・決めごとの語と同じ表記、壊れる語、長すぎる語、1字は出さない
        { surface: "月島灯", kind: "location", count: 9 },
        { surface: "霧笛", kind: "term", count: 9 },
        { surface: "割れ\tた", kind: "term", count: 9 },
        { surface: "別名", kind: "term", baseName: "本\n体", count: 9 },
        { surface: "長".repeat(65), kind: "term", count: 9 },
        { surface: "姫", kind: "character", count: 9 },
      ]
    );
    expect(text.split("\n").slice(4)).toEqual([
      "#noreading\t白樺\tcharacter\t\t12",
      "#noreading\t灯台守\tterm\t番人\t0",
      "#noreading\t身分の制度\tworld\t\t4",
      "",
    ]);
    // 前のエンジンが読む行（# で始まらない行）は、足す前と1字も変わらない
    const plain = (value: string) => value.split("\n").filter((line) => !line.startsWith("#noreading"));
    expect(plain(text)).toEqual(
      plain(buildImeTsv(base, [{ surface: "ゲーム", reading: "げーむ", count: 3 }], [{ surface: "霧笛", reading: "むてき" }]))
    );
  });

  test("種類の一覧に frequent は入らない", () => {
    expect(IME_TSV_KINDS).not.toContain("frequent" as never);
  });
});
