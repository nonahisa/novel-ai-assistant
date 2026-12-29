import { beforeEach, describe, expect, test, vi } from "vitest";
import { runGit, type GitCommandRunner } from "../../../src/core/git";
import { KeepWordStore } from "../../../src/core/keepWordStore";
import { applyMappingToRecord, buildRenameMapping } from "../../../src/core/nameRename";
import { applyCharacterEdits, type RecordEdits } from "../../../src/core/settingsEdit";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { characterFileName, parseCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";
import {
  PLACE_SHAPES,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type Machine,
  type TwoMachines,
} from "../support/twoMachines";

// ログは書かない（作品の `.aiwriter/logs/` に書くと、git の状態が試験の見たい形からずれる）
vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * 1ファイルに一覧を持つ作者の設定（指摘対象外の語など）を2台で別々に直したあとの［保存・同期］を、
 * **本物の git で**終わりの状態まで見る（設計書5.5.18）。
 *
 * 決まりそのものは `core/settingsConflictRuleKeyedLists.test.ts` が見る。ここで見るのは、git が
 * ぶつかったと言ってから、訊かずに合わせて GitHub へ届くまで——と、2台で何度やり取りしても
 * 書き換えが行き来しないことである。
 */

const screen = useRealFilesAndScreen();
const KEEP = "設定/keep_words.json";
const NOTATION = "設定/notation_choices.json";
const IJI = "設定/iji_dokun_choices.json";

type Item = Record<string, unknown>;
/**
 * 1語。**足した日を語ごとに変えて、件のどの行も語ごとに違う形にする**——同じ行が残ると、git が行だけで
 * 合わせてしまい、確かめたい決まりまで来ない
 */
const DAYS: Record<string, string> = { はよ: "2026-12-01", あかん: "2026-12-02", せや: "2026-12-03", ほな: "2026-12-04" };
const word = (text: string, extra: Item = {}): Item => ({ word: text, note: "", addedAt: DAYS[text], ...extra });
const words = (...items: Item[]): string => `${JSON.stringify({ schemaVersion: 1, words: items }, null, 2)}\n`;
/** 表記の決めごと・異字同訓の1件。決めた日も件ごとに変える（上と同じわけ） */
const notation = (surface: string, reading: string, day: number): Item => ({ surface, reading, decidedAt: `2026-12-0${day}` });
const iji = (group: string, kanji: string, day: number): Item => ({ group, kanji, reading: group, decidedAt: `2026-12-0${day}` });
const choices = (...items: Item[]): string => `${JSON.stringify({ schemaVersion: 1, choices: items }, null, 2)}\n`;

/** 3往復は git を何十回も起こす。1件だけなら9秒ほどで済むが、ほかの試験と重なると60秒を越えた（2026-12-26） */
const LONG = 180_000;

describe.each(PLACE_SHAPES)("一覧の形の設定を2台で別々に直したとき（%s・本物の git）", { timeout: 60_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 60_000);

  const sync = (works: readonly WorkEntry[] = two.works, run: GitCommandRunner = runGit): Promise<void> =>
    syncAllWorks({
      registry: { list: () => works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run,
    });

  /** 2台に同じ一覧がある状態から始める */
  const startFrom = (file: string, text: string): void => {
    two.sendFromThere({ [file]: text }, "一覧のはじめ");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
  };
  const listOf = (text: string, field: "words" | "choices" = "words"): unknown[] =>
    (JSON.parse(text) as Record<typeof field, unknown[]>)[field];
  /** 訊かれず、送り終えて、手元と GitHub が同じ */
  const expectSettled = (file: string): void => {
    expect(screen.quickPicks, "選ぶ窓が出ました").toEqual([]);
    expect(two.here.git("ls-files", "-u").trim()).toBe("");
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
    expect(two.remoteText(file)).toBe(two.here.read(file));
  };

  test("両方で足した語が、訊かれずにどちらも残って送られる", async () => {
    startFrom(KEEP, words(word("はよ")));
    two.sendFromThere({ [KEEP]: words(word("はよ"), word("せや")) });
    two.here.write(KEEP, words(word("はよ"), word("ほな")));
    await sync();
    expect(listOf(two.here.read(KEEP))).toEqual([word("はよ"), word("ほな"), word("せや")]);
    expectSettled(KEEP);
  });

  test("片方のパソコンで外した語は、もう片方で別の語を足していても戻らない", async () => {
    startFrom(KEEP, words(word("はよ"), word("あかん")));
    two.sendFromThere({ [KEEP]: words(word("はよ"), word("せや")) });
    two.here.write(KEEP, words(word("はよ"), word("あかん"), word("ほな")));
    await sync();
    expect(listOf(two.here.read(KEEP))).toEqual([word("はよ"), word("ほな"), word("せや")]);
    expectSettled(KEEP);
  });

  test("一覧の無い作品へ2台で別々に初めて足しても、両方の語が残る", async () => {
    two.sendFromThere({ [KEEP]: words(word("せや")) });
    two.here.write(KEEP, words(word("ほな")));
    await sync();
    expect(listOf(two.here.read(KEEP))).toEqual([word("ほな"), word("せや")]);
    expectSettled(KEEP);
  });

  test("片方で外した語を、もう片方で書き換えていたら、決めずに訊く", async () => {
    startFrom(KEEP, words(word("はよ"), word("あかん")));
    two.sendFromThere({ [KEEP]: words(word("はよ"), word("あかん", { note: "姉の口癖" })) });
    two.here.write(KEEP, words(word("はよ")));
    screen.answers.unshift("1件ずつ選ぶ");
    screen.picks.push("右の文を残す");
    await sync();
    expect(screen.quickPicks.map((one) => one.title)).toEqual(["keep_words.json：どちらの文を残しますか"]);
    expect(two.remoteText(KEEP)).toBe(words(word("はよ"), word("あかん", { note: "姉の口癖" })));
  });

  test("分かれる前の版を取り出せなかったら（時間切れなど）、外した語を戻さずに訊く", async () => {
    startFrom(KEEP, words(word("はよ"), word("あかん")));
    two.sendFromThere({ [KEEP]: words(word("はよ"), word("あかん"), word("せや")) });
    two.here.write(KEEP, words(word("はよ"), word("ほな")));
    screen.answers.unshift("1件ずつ選ぶ");
    screen.picks.push("左の文を残す");
    await sync(two.works, async (args, cwd, timeout, options) =>
      args[0] === "show" && args[1]?.startsWith(":1:")
        ? { code: -1, stdout: "", stderr: "" }
        : runGit(args, cwd, timeout, options)
    );
    expect(screen.quickPicks.map((one) => one.title)).toEqual(["keep_words.json：どちらの文を残しますか"]);
    expect(listOf(two.here.read(KEEP))).toEqual([word("はよ"), word("ほな")]);
  });

  test("表記の決めごと・異字同訓の通す字も、1回の同期で両方の足しが残り、外した件は戻らない", async () => {
    startFrom(NOTATION, choices(notation("出来る", "できる", 1), notation("事", "こと", 2)));
    startFrom(IJI, choices(iji("kiku", "聞", 1)));
    two.sendFromThere({
      [NOTATION]: choices(notation("出来る", "できる", 1), notation("綺麗", "きれい", 3)),
      [IJI]: choices(iji("kiku", "聞", 1), iji("au", "逢", 3)),
    });
    two.here.write(
      NOTATION,
      choices(notation("出来る", "できる", 1), notation("事", "こと", 2), notation("分かる", "わかる", 4))
    );
    two.here.write(IJI, choices(iji("kiku", "聞", 1), iji("kiku", "聴", 4)));
    await sync();
    expect(listOf(two.here.read(NOTATION), "choices")).toEqual([
      notation("出来る", "できる", 1),
      notation("分かる", "わかる", 4),
      notation("綺麗", "きれい", 3),
    ]);
    expect(listOf(two.here.read(IJI), "choices")).toEqual([iji("kiku", "聞", 1), iji("kiku", "聴", 4), iji("au", "逢", 3)]);
    expectSettled(NOTATION);
    expectSettled(IJI);
  });

  test("同じ読みを2台で違う表記に決めていたら、決めずに訊き、選んだほうが送られる", async () => {
    startFrom(NOTATION, choices(notation("出来る", "できる", 1)));
    two.sendFromThere({ [NOTATION]: choices(notation("出来る", "できる", 1), notation("解る", "わかる", 3)) });
    const mine = choices(notation("出来る", "できる", 1), notation("分かる", "わかる", 4));
    two.here.write(NOTATION, mine);
    screen.answers.unshift("1件ずつ選ぶ");
    screen.picks.push("左の文を残す");
    await sync();
    expect(screen.quickPicks.map((one) => one.title)).toEqual(["notation_choices.json：どちらの文を残しますか"]);
    expect(two.remoteText(NOTATION)).toBe(mine);
  });

  test("合わせて残した知らない欄は、そのあと1語足しても消えない", async () => {
    startFrom(KEEP, words(word("はよ")));
    two.sendFromThere({ [KEEP]: words(word("はよ"), word("せや", { 色: "赤" })) });
    two.here.write(KEEP, words(word("はよ"), word("ほな")));
    await sync();
    await new KeepWordStore(two.work).add("あかん");
    await sync();
    expect(listOf(two.here.read(KEEP))).toContainEqual(word("せや", { 色: "赤" }));
    expect(listOf(two.here.read(KEEP))).toHaveLength(4);
    expectSettled(KEEP);
  });

  describe("人物の資料（1件1ファイル）", () => {
    const PERSON = "設定/characters/char_001.json";
    const person = (over: Item = {}): Item => ({
      schemaVersion: "0.1",
      id: "char_001",
      name: "太志",
      summary: "もとの紹介",
      addressTerms: [],
      appearedChapters: [1],
      authorNotes: "",
      exportNote: "",
      aiNotes: [],
      autoGenerated: true,
      updatedAt: "2026-12-01T00:00:00.000Z",
      ...over,
    });
    const text = (value: Item): string => `${JSON.stringify(value, null, 2)}\n`;
    const term = (targetName: string): Item => ({
      targetName,
      targetId: null,
      forms: [{ term: `${targetName}さん`, category: null, context: null, firstChapter: 1, lastChapter: 1, status: "current", evidence: null }],
      authorLocked: false,
    });

    /** 設定資料パネルで直して保存した形 */
    const panel = (from: Item, edits: RecordEdits, updatedAt: string): Item => ({
      ...applyCharacterEdits(parseCharacter(from), edits),
      updatedAt,
    });

    // 「すべての話」の印は中身の無い `{}` で書く。欄が無いのと同じと読むと、付けても外しても知らせなく元へ戻る
    test.each<[string, RecordEdits, RecordEdits, unknown]>([
      ["付けた「すべての話」の語り手の印は、もう片方でメモを直しても消えない", {}, { narrates: "1", narratesChapters: "" }, {}],
      ["外した「すべての話」の語り手の印は、もう片方でメモを直しても戻らない", { narrates: "1", narratesChapters: "" }, { narrates: "" }, undefined],
    ])("片方で%s", async (_name, first, decided, narrates) => {
      const from = panel(person(), first, "2026-12-01T00:00:00.000Z");
      startFrom(PERSON, text(from));
      // メモを直したほうを後にする。前は、合わせた結果が後の側と同じに見えて、印の無い側がそのまま残った
      two.sendFromThere({ [PERSON]: text(panel(from, decided, "2026-12-04T00:00:00.000Z")) });
      two.here.write(PERSON, text(panel(from, { authorNotes: "第3話で明かす" }, "2026-12-05T00:00:00.000Z")));
      await sync();
      const merged = parseCharacter(JSON.parse(two.here.read(PERSON)));
      expect(merged.narrates).toEqual(narrates);
      expect(merged.authorNotes).toBe("第3話で明かす");
      expectSettled(PERSON);
    });

    test("片方で一括で付け替えた名前は、もう片方でメモを書いていても、ファイルの名前と中の名前の両方に残る", async () => {
      const from = parseCharacter(person());
      const [before, after] = [from, { ...from, name: "蒼太" }].map((one) => `設定/characters/${characterFileName(one)}`);
      startFrom(before, text({ ...from }));
      const memo = text(panel(person(), { authorNotes: "第3話で明かす" }, "2026-12-05T00:00:00.000Z"));
      two.sendFromThere({ [before]: memo });
      const renamed = applyMappingToRecord(from, buildRenameMapping(from, "蒼太"), { newName: "蒼太", dropAliases: [from.name], applyCharacterLinks: true });
      two.here.remove(before);
      two.here.write(after, text({ ...renamed, updatedAt: "2026-12-04T00:00:00.000Z" }));
      await sync();
      expect(two.here.exists(before)).toBe(false);
      const merged = parseCharacter(JSON.parse(two.here.read(after)));
      expect([merged.name, merged.authorNotes]).toEqual(["蒼太", "第3話で明かす"]);
      expectSettled(after);
    });

    test("片方で承認した掘り下げメモは、もう片方で紹介を手直ししても消えない", async () => {
      startFrom(PERSON, text(person()));
      const note = { id: "note_001", createdAt: "2026-12-02T00:00:00.000Z", topic: "弟", text: "兄を待っている", model: "m", source: "deep_dive" };
      two.sendFromThere({
        [PERSON]: text(person({ summary: "手で直した紹介", autoGenerated: false, updatedAt: "2026-12-05T00:00:00.000Z" })),
      });
      two.here.write(PERSON, text(person({ aiNotes: [note], updatedAt: "2026-12-04T00:00:00.000Z" })));
      await sync();
      expect(JSON.parse(two.here.read(PERSON))).toMatchObject({ aiNotes: [note], summary: "手で直した紹介" });
      expectSettled(PERSON);
    });

    test("2台で別々に承認した掘り下げメモは、訊かれずにどちらも残り、番号も重ならない", async () => {
      startFrom(PERSON, text(person()));
      const note = (body: string, createdAt: string): Item => ({ id: "note_001", createdAt, topic: "弟", text: body, model: "m", source: "deep_dive" });
      two.sendFromThere({
        [PERSON]: text(person({ aiNotes: [note("海を怖がっている", "2026-12-05T00:00:00.000Z")], updatedAt: "2026-12-05T00:00:00.000Z" })),
      });
      two.here.write(PERSON, text(person({ aiNotes: [note("兄を待っている", "2026-12-04T00:00:00.000Z")], updatedAt: "2026-12-04T00:00:00.000Z" })));
      await sync();
      const merged = JSON.parse(two.here.read(PERSON)) as { aiNotes: Item[] };
      expect(merged.aiNotes.map((one) => [one.id, one.text])).toEqual([
        ["note_001", "兄を待っている"],
        ["note_002", "海を怖がっている"],
      ]);
      expectSettled(PERSON);
    });

    test("2台が別々の話から拾った呼び名は、3往復してもどちらも残り、書き直しが行き来しない", { timeout: LONG }, async () => {
      startFrom(PERSON, text(person()));
      const entryOf = (one: Machine): WorkEntry[] => [{ ...two.work, id: "w-one", folderPath: one.work }];
      const [here, there] = [entryOf(two.here), entryOf(two.there)];
      const add = (one: Machine, name: string, updatedAt: string): void => {
        const now = JSON.parse(one.read(PERSON)) as { addressTerms: Item[] };
        one.write(PERSON, text({ ...now, addressTerms: [...now.addressTerms, term(name)], updatedAt }));
      };
      for (const round of [1, 2, 3]) {
        add(two.here, `手元の相手${round}`, `2026-12-1${round}T01:00:00.000Z`);
        add(two.there, `もう1台の相手${round}`, `2026-12-1${round}T02:00:00.000Z`);
        const [first, second] = round % 2 === 1 ? [here, there] : [there, here];
        for (const works of [first, second, first]) await sync(works);
      }
      const heads = (): string[] => [two.here, two.there].map((one) => one.git("rev-parse", "HEAD").trim());
      const settled = heads();
      expect(new Set(settled).size, "2台の記録がそろっていません").toBe(1);
      for (const works of [there, here]) await sync(works);
      expect(heads(), "何も足していないのに記録が増えました").toEqual(settled);
      const names = (JSON.parse(two.there.read(PERSON)) as { addressTerms: Item[] }).addressTerms.map((one) => one.targetName);
      expect(names.sort()).toEqual([1, 2, 3].flatMap((round) => [`手元の相手${round}`, `もう1台の相手${round}`]).sort());
      expect(screen.quickPicks).toEqual([]);
    });
  });

  test("2台で3往復しても書き換えが行き来せず、足し終えたら記録が増えない", { timeout: LONG }, async () => {
    const entryOf = (one: Machine): WorkEntry[] => [{ ...two.work, id: "w-one", folderPath: one.work }];
    const here = entryOf(two.here);
    const there = entryOf(two.there);
    for (const round of [1, 2, 3]) {
      await new KeepWordStore(here[0]).add(`手元の語${round}`);
      await new KeepWordStore(there[0]).add(`もう1台の語${round}`);
      // 先に送る側を入れ替える。合わせる役は後から送る側なので、どちらの機械も合わせる
      const [first, second] = round % 2 === 1 ? [here, there] : [there, here];
      await sync(first);
      await sync(second);
      await sync(first);
    }
    const heads = (): string[] => [two.here, two.there].map((one) => one.git("rev-parse", "HEAD").trim());
    const settled = heads();
    expect(new Set(settled).size, "2台の記録がそろっていません").toBe(1);
    for (const works of [there, here, there, here]) await sync(works);
    expect(heads(), "何も足していないのに記録が増えました").toEqual(settled);

    expect(two.there.read(KEEP)).toBe(two.here.read(KEEP));
    expect(listOf(two.here.read(KEEP)).map((one) => (one as Item).word).sort()).toEqual(
      [1, 2, 3].flatMap((round) => [`手元の語${round}`, `もう1台の語${round}`]).sort()
    );
    expect(screen.quickPicks).toEqual([]);
  });
});
