import { describe, expect, test } from "vitest";
import {
  FILE_MOVED_REASON,
  fitsFileNameLength,
  isNoteTitleKept,
  isReservedFileName,
  keepNoteTitle,
  noteHeadTitle,
  noteTitleModeOf,
  oldNameNotice,
  parseNoteTitleKept,
  planNoteTitleRename,
  runNoteTitleSwap,
  twoFilesNotice,
  type NoteTitlePlan,
  type NoteTitleSwapSteps,
} from "../../../src/core/noteTitleFileName";
import { absPath, isWindowsHost, SEP } from "../support/osPath";

/**
 * 原稿（note）の記事の題を、ファイル名へ反映する決まりと順番（作者の頼み 2026-12-20。設計書6.69）。
 */

const DIR = absPath("小説", "note", "本文") + SEP;
const plan = (fileName: string, title: string): NoteTitlePlan =>
  planNoteTitleRename({ filePath: DIR + fileName, text: `# ${title}\n\n本文。\n` });
const nameOf = (fileName: string, title: string): string | undefined => {
  const made = plan(fileName, title);
  return made.kind === "rename" ? made.fileName : undefined;
};

describe("題 → 名前", () => {
  test.each([
    ["日付だけ", "2026-12-13.md", "『統合小説執筆環境』開発進捗報告6", "2026-12-13_『統合小説執筆環境』開発進捗報告6.md"],
    ["日付＋並び", "2026-12-13_2.md", "夜の部", "2026-12-13_2_夜の部.md"],
    ["日付＋古い題", "2026-12-13_古い題.md", "新しい題", "2026-12-13_新しい題.md"],
    ["日付＋並び＋古い題", "2026-12-13_2_古い題.md", "新しい題", "2026-12-13_2_新しい題.md"],
    ["話数の名前", "003.md", "星の夜", "003_星の夜.md"],
    ["話数の名前に、題にも話数", "第3話.md", "第3話　星の夜", "第3話_星の夜.md"],
    ["題だけの名前", "アイデア.md", "星の夜", "星の夜.md"],
    ["使えない字は全角へ", "2026-12-13.md", "A/B: どっち?", "2026-12-13_A／B： どっち？.md"],
    ["記法は落とす", "2026-12-13.md", "**太い** [道](https://example.com)", "2026-12-13_太い 道.md"],
  ])("%s", (_label, from, title, want) => {
    expect(nameOf(from, title)).toBe(want);
  });

  test("変えたあとの名前で、同じ題はもう変えない（保存のたびに名前が動かない）", () => {
    const titles = [
      "ふつうの題", "A/B: どっち?", "終わりの点.", "3つの話", "（かっこ）", "【お知らせ】題", "a_b_c",
      "2の話", "10月のまとめ", "題！？", "- 題", "・題", "  間　空き  ", "2027年の目標", "全角１２",
    ];
    for (const from of ["2026-12-13.md", "2026-12-13_2.md", "003.md", "アイデア.md"]) {
      for (const title of titles) {
        const once = nameOf(from, title);
        if (!once) continue; // 読みが変わるので断った題
        expect(plan(once, title), `${from} ← ${title} → ${once}`).toEqual({ kind: "none" });
        // 題を変えても、前の題が後ろに積み重ならない
        const second = plan(once, "次の題");
        const direct = nameOf(from, "次の題");
        expect(second.kind === "rename" ? second.fileName : second, `${once} ← 次の題`).toBe(direct);
      }
    }
  });

  test("種類・話数・日付の読みが変わる名前は断る（題と理由を返す）", () => {
    for (const [from, title] of [["アイデア.md", "第5話 はじまり"], ["アイデア.md", "2026-12-14 の日記"]]) {
      const made = plan(from, title);
      expect(made.kind, `${from} ← ${title}`).toBe("refused");
    }
  });

  test("長すぎる題は、切らずに断る", () => {
    const made = plan("2026-12-13.md", "あ".repeat(250));
    expect(made).toMatchObject({ kind: "refused" });
    expect(made.kind === "refused" && made.reason).toContain("長く");
    // Windows 以外は1つの名前が UTF-8 で255バイトまで
    expect(fitsFileNameLength("/home/a/b.md", "あ".repeat(85))).toBe(true);
    expect(fitsFileNameLength("/home/a/b.md", "あ".repeat(86))).toBe(false);
  });

  // Windows の道の長さそのものを見る。区切りの読み方が OS で違うので、Windows でだけ流す
  test.runIf(isWindowsHost)("Windows では、名前は255字まで、道ぜんたいは259字まで", () => {
    expect(fitsFileNameLength("C:\\b.md", "x".repeat(255))).toBe(true);
    expect(fitsFileNameLength("C:\\a\\b.md", "x".repeat(255))).toBe(false);
    expect(fitsFileNameLength("C:\\b.md", "x".repeat(256))).toBe(false);
  });
});

describe("題を反映しない原稿", () => {
  test.each([
    ["題が空", "# \n\n本文。\n"],
    ["題の行が無い", "本文だけ。\n"],
    ["大見出しで始まる", "## 見出し\n\n# あとの題\n"],
    ["頭書き（【タイトル】）がある", "【タイトル】\n頭の題\n\n【本文】\n# 中の題\n\n本文。\n"],
    [
      "合本",
      "------- エピソード1開始 -------\n【エピソードタイトル】\n第1話\n\n【本文】\n一。\n------- エピソード1終了 -------\n" +
        "------- エピソード2開始 -------\n【エピソードタイトル】\n第2話\n\n【本文】\n二。\n------- エピソード2終了 -------\n",
    ],
  ])("%s", (_label, text) => {
    expect(noteHeadTitle(text)).toBeUndefined();
    expect(planNoteTitleRename({ filePath: `${DIR}2026-12-13.md`, text })).toEqual({ kind: "none" });
  });

  test("空行・メモの行のあとの題は読む。CRLF でも BOM つきでも同じ", () => {
    expect(noteHeadTitle("\r\n// 覚え書き\r\n# 題です\r\n\r\n本文。\r\n")).toBe("題です");
    expect(noteHeadTitle(String.fromCharCode(0xfeff) + "# 題です\n")).toBe("題です");
  });
});

describe("訊く・訊かないの控え", () => {
  test("同じファイル・同じ題だけ、断ったと見る", () => {
    const kept = keepNoteTitle([], "a", "題1");
    expect(isNoteTitleKept(kept, "a", "題1")).toBe(true);
    expect(isNoteTitleKept(kept, "a", "題2")).toBe(false);
    expect(isNoteTitleKept(kept, "b", "題1")).toBe(false);
    // 1つのファイルに1件（最後に断った題）
    expect(keepNoteTitle(kept, "a", "題2")).toEqual([{ file: "a", title: "題2" }]);
  });
  test("増え続けない・壊れた控えは捨てる", () => {
    let kept = parseNoteTitleKept([{ file: 1 }, null, { file: "x", title: "y" }]);
    expect(kept).toEqual([{ file: "x", title: "y" }]);
    for (let i = 0; i < 300; i++) kept = keepNoteTitle(kept, `f${i}`, "題");
    expect(kept.length).toBe(200);
    expect(parseNoteTitleKept("壊れた")).toEqual([]);
  });
  test("設定の知らない値は「訊く」", () => {
    expect([noteTitleModeOf("auto"), noteTitleModeOf("off"), noteTitleModeOf("ask"), noteTitleModeOf(1)]).toEqual([
      "auto", "off", "ask", "ask",
    ]);
  });
});

/* ── 割り込みの総当たり ─────────────────────────── */

const FROM = "2026-12-13.md";

/**
 * 画面・文書・ディスクの偽物。手順の境目ごとに、割り込み（打つ・題を変える・別の字を直に入れる・
 * 同じ名前のファイルを置く・変換を始める）を1つ差し込める。
 */
class World {
  doc = "# 題\n\n本文";
  disk = new Map<string, string>([[FROM, "# 題\n\n本文"]]);
  dirty = false;
  held = false;
  blocked = false;
  composing = false;
  renamedTo: string | undefined;
  /** 改名したあと、新しい名前の文書に入っている本文 */
  newDoc: string | undefined;
  queue: Array<(text: string) => string> = [];
  typed = 0;
  at = 0;
  oldNameDirtyAfter = false;
  /** 本体の保存（Ctrl+S）が走っている。未変更でも書き、ファイルが無ければ作り直す */
  private running: { text: string; joinable: boolean; left: number } | undefined;
  refuse = false;
  allow = true;
  /** Ctrl+S。joinable が false の間（保存の参加者の処理中）は、頼んだ保存が合流せずに返る */
  forceSave(joinable: boolean): void {
    if (this.held) return;
    this.running = { text: this.doc, joinable, left: 3 };
  }
  private finishRunning(): void {
    if (!this.running) return;
    this.disk.set(FROM, this.running.text);
    if (this.doc === this.running.text) this.dirty = false;
    this.running = undefined;
  }
  /** 走ったままの保存が、手順の外で書き終わる */
  settleDisk(): void {
    this.finishRunning();
  }
  constructor(private readonly when: number, private readonly what: (w: World) => void) {}

  /** 手順の境目。割り込みはここで起きる */
  async tick(): Promise<void> {
    if (this.at++ === this.when) this.what(this);
    if (this.running && this.running.left-- === 0) this.finishRunning();
    await Promise.resolve();
  }
  /** 画面で打つ。止めている間は面が受け取らない（打鍵を止める） */
  type(change: (text: string) => string, leak = false): void {
    if (this.held && !leak) return;
    this.typed += 1;
    if (this.blocked) this.queue.push(change);
    else this.apply(change);
  }
  apply(change: (text: string) => string): void {
    this.doc = change(this.doc);
    this.dirty = true;
  }
  steps(): NoteTitleSwapSteps {
    return {
      hold: async () => {
        await this.tick();
        if (this.composing) return false;
        this.held = true;
        return true;
      },
      settle: async () => (await this.tick(), true),
      hasUnsaved: () => this.dirty,
      save: async () => {
        const text = this.doc;
        if (this.running?.joinable) this.finishRunning();
        await this.tick();
        if (!this.disk.has(FROM)) return "gone";
        if (this.refuse) return "refused";
        if (this.running) return this.dirty ? "refused" : "saved";
        if (!this.dirty) return "saved";
        this.disk.set(FROM, text);
        if (this.doc === text) this.dirty = false;
        return this.dirty ? "refused" : "saved";
      },
      quiet: () => this.running === undefined,
      allowed: () => this.allow,
      present: async () => (await this.tick(), this.disk.has(FROM) ? "there" : "gone"),
      block: async () => {
        this.blocked = true;
        await this.tick();
        return true;
      },
      text: async () => {
        await this.tick();
        return this.doc;
      },
      plan: (text) => planNoteTitleRename({ filePath: DIR + FROM, text }),
      exists: async (name) => {
        const found = this.disk.has(name);
        await this.tick();
        return found;
      },
      rename: async (name) => {
        // 待ちを挟まずに改名を始める。始めたあとの割り込みは下の tick
        const body = this.disk.get(FROM);
        if (body === undefined) return false;
        this.oldNameDirtyAfter = this.dirty;
        if (this.disk.has(name)) return false;
        this.disk.delete(FROM);
        this.disk.set(name, body);
        await this.tick();
        this.renamedTo = name;
        this.newDoc = body;
        return true;
      },
      finish: (renamed) => {
        this.held = false;
        this.blocked = false;
        for (const change of this.queue.splice(0)) {
          if (renamed) this.newDoc = change(this.newDoc!);
          else this.apply(change);
        }
      },
    };
  }
}

const INTERRUPTS: Array<[string, (w: World) => void]> = [
  ["1字打つ（画面が受け取れば）", (w) => w.type((t) => t + "字")],
  ["止める前に送られていた便が、遅れて届く", (w) => w.type((t) => t + "字", true)],
  ["題を打ち替える", (w) => w.type((t) => t.replace("# 題", "# 新しい題"), true)],
  ["題を空にする", (w) => w.type((t) => t.replace("# 題", "# "), true)],
  ["本体の側で本文が変わる（提案の採用など）", (w) => w.apply((t) => t + "直")],
  ["同じ名前のファイルができる", (w) => { if (!w.disk.has("2026-12-13_題.md")) w.disk.set("2026-12-13_題.md", "別の話"); }],
  ["変換を始める", (w) => { w.composing = true; }],
  ["Ctrl+S（合流できる）", (w) => w.forceSave(true)],
  ["Ctrl+S（参加者の処理中で合流できない）", (w) => w.forceSave(false)],
  ["保存が断られるようになる", (w) => { w.refuse = true; }],
  ["外で名前が変わる", (w) => { const text = w.disk.get(FROM); if (text !== undefined) { w.disk.delete(FROM); w.disk.set("外.md", text); } }],
  ["設定や登録が変わる", (w) => { w.allow = false; }],
];

describe("名前を変える順番：どの間合いで割り込んでも割れない", () => {
  test("全部の境目 × 全部の割り込み × はじめから未保存か", async () => {
    let oldDirty = 0;
    let lost = 0;
    let overwritten = 0;
    let split = 0;
    let runs = 0;
    const kinds: Record<string, number> = {};
    for (const startDirty of [false, true]) {
      for (const [label, what] of INTERRUPTS) {
        for (let when = 0; when < 12; when++) {
          runs += 1;
          const w = new World(when, what);
          if (startDirty) w.apply((t) => t + "続き");
          const other = "別の話";
          const before = noteHeadTitle(w.doc)!;
          const result = await runNoteTitleSwap(w.steps(), before);
          w.settleDisk();
          kinds[result.kind] = (kinds[result.kind] ?? 0) + 1;
          const renamed = result.kind === "renamed";
          expect(w.held || w.blocked, `${label}@${when}：止めたままにしない`).toBe(false);
          if (label === "外で名前が変わる" && w.disk.has("外.md") && w.disk.has(FROM)) split += 1;
          if (renamed && w.oldNameDirtyAfter) oldDirty += 1;
          if (renamed && w.disk.has(FROM)) split += 1;
          const now = renamed ? w.newDoc! : w.doc;
          if (startDirty && !now.includes("続き")) lost += 1;
          if (w.typed > 0 && label.includes("便") && !now.includes("字")) lost += 1;
          if (w.disk.get("2026-12-13_題.md") !== undefined && label.startsWith("同じ名前") && renamed) {
            if (w.disk.get("2026-12-13_題.md") !== other && when < 5) overwritten += 1;
          }
          // 名前は、変えたときの本文の題から作ったものと同じ
          if (renamed) {
            const title = noteHeadTitle(w.disk.get(result.fileName)!);
            expect(result.fileName, `${label}@${when}`).toBe(`2026-12-13_${title}.md`);
          }
        }
      }
    }
    expect({ oldDirty, lost, overwritten, split }).toEqual({ oldDirty: 0, lost: 0, overwritten: 0, split: 0 });
    expect(runs).toBe(288);
    // 断りすぎていないか（割り込みの多くは、変えられる間合いで起きる）
    expect(kinds.renamed).toBeGreaterThan(runs / 2);
  });

  test("自動のとき、待つ間に題が変わっていたら変えない（打ちかけの題で変えない）", async () => {
    const w = new World(1, (one) => one.type((t) => t.replace("# 題", "# 途中"), true));
    expect(await runNoteTitleSwap(w.steps(), "題")).toEqual({ kind: "none" });
    expect([...w.disk.keys()]).toEqual([FROM]);
  });

  test("同じ名前があれば、改名を頼まずに理由を返す", async () => {
    const w = new World(99, () => undefined);
    w.disk.set("2026-12-13_題.md", "別の話");
    const result = await runNoteTitleSwap(w.steps(), "題");
    expect(result).toMatchObject({ kind: "refused", title: "題" });
    expect(w.disk.get("2026-12-13_題.md")).toBe("別の話");
    expect(w.disk.has(FROM)).toBe(true);
  });
});

describe("保存が断られたとき", () => {
  test("本文が同じまま断られたら、出直さずに理由を返す", async () => {
    const w = new World(99, () => undefined);
    w.apply((text) => text + "続き");
    w.refuse = true;
    expect(await runNoteTitleSwap(w.steps(), "題")).toEqual({ kind: "failed", reason: "保存できなかったため" });
    expect([...w.disk.keys()]).toEqual([FROM]);
  });
  test("待つ間の打ち足しで断られたように見えるだけなら、出直す", async () => {
    const w = new World(3, (one) => one.type((text) => text + "字", true));
    w.apply((text) => text + "続き");
    expect(await runNoteTitleSwap(w.steps(), "題")).toEqual({ kind: "busy" });
  });
});

describe("Windows の予約名", () => {
  const plain = (title: string) =>
    planNoteTitleRename({ filePath: DIR + "アイデア.md", text: `# ${title}\n\n本文。\n` });
  test.each(["CON", "nul", "aux.txt"])("%s は断る", (title) => {
    expect(plain(title)).toMatchObject({ kind: "refused", reason: expect.stringContaining("Windows") });
  });
  test.each(["CONTENTS", "COM", "コン"])("%s は変えられる", (title) => {
    expect(plain(title)).toMatchObject({ kind: "rename" });
  });
  test("番号つきの装置の名前も予約名。日付の後ろなら、予約名にならない", () => {
    expect(["Com1.md", "LPT9.md", "COM\u00b2.md"].every(isReservedFileName)).toBe(true);
    expect(isReservedFileName("COM10.md")).toBe(false);
    expect(isReservedFileName("2026-12-13_CON.md")).toBe(false);
  });
});

describe("ファイル名にならない題", () => {
  const titled = (fileName: string, title: string) =>
    planNoteTitleRename({ filePath: DIR + fileName, text: `# ${title}\n\n本文。\n` });
  test.each(["！？", "…", "――", "☆★☆", "。", "-", "_", "・・・"])("記号だけの題「%s」は断る", (title) => {
    for (const name of ["2026-12-13.md", "アイデア.md", "第3話_旧題.md"]) {
      expect(titled(name, title), name).toMatchObject({ kind: "refused" });
    }
  });
  test("変えたあとの名前でもう一度計画したら、変えなくてよいになる（保存のたびに伸びない）", () => {
    const titles = ["題", "全角１２", "-題-", "_題", "題_", "・題", "題.", "題 ", "第3話 題", "3", "12月13日の話", "2026-12-14", "ＡＢ", "a.b", "『題』"];
    for (const name of ["2026-12-13.md", "2026-12-13_旧.md", "アイデア.md", "第3話.md", "第3話_旧題.md", "閑話_星の夜.txt"]) {
      for (const title of titles) {
        const first = titled(name, title);
        if (first.kind !== "rename") continue;
        expect(titled(first.fileName, title), `${name}：${title} → ${first.fileName}`).toEqual({ kind: "none" });
      }
    }
  });
});

test("名前を変える直前にファイルが動いていたら、変えずに理由を返す", async () => {
  const w = new World(99, () => undefined);
  w.disk.delete(FROM);
  expect(await runNoteTitleSwap(w.steps(), "題")).toEqual({ kind: "failed", reason: FILE_MOVED_REASON });
  expect(w.disk.size, "作り直さない").toBe(0);
});

describe("古い名前の知らせ", () => {
  const names = { oldName: "古.md", newName: "新.md" };
  test("2つあるときは、名前と更新の時刻を出し、残すほうを作者に決めてもらう。消すようには言わない", () => {
    const text = twoFilesNotice({ ...names, oldTime: "13:01", newTime: "13:00", unsaved: false });
    expect(text).toContain("同じ話が2つのファイルにあります：「新.md」（更新 13:00）と「古.md」（更新 13:01）");
    expect(text).toContain("残すほうを決めてください");
    expect(text).not.toContain("保存していない字");
    expect(twoFilesNotice({ ...names, oldTime: "", newTime: "", unsaved: true })).toContain("保存していない字");
  });
  test("どの文にも「削除」と書かない", () => {
    for (const unsaved of [true, false]) {
      expect(twoFilesNotice({ ...names, oldTime: "", newTime: "", unsaved })).not.toContain("削除");
    }
    expect(oldNameNotice(names)).not.toContain("削除");
  });
});
