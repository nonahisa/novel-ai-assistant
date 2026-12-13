import { describe, expect, it } from "vitest";
import { insertNoteTitle, noteTitleSlotOf, noteTitleText } from "../../../src/core/noteTitle";
import { noteLineRules } from "../../../src/core/noteLines";
import { toNoteMarkdown } from "../../../src/core/noteMarkdown";
import { extractEpisodeParts } from "../../../src/core/episodeCopy";
import { memoLineMask } from "../../../src/core/sceneMemo";

/**
 * 原稿（note）の書く面の題の欄（作者の頼みと答え 2026-12-13 案1。設計書6.69「書く面の題と扉絵の場所」）。
 *
 * - 画面が「題の行」と見る行（`noteTitleRowOf`）は、貼るときの題（`toNoteMarkdown` の title）と同じ
 * - 題の欄に打った字は、本文の頭の `# 題` の1行として足し、ほかの行の字は1字も変えない
 * - 題が空のときの代わりの題の知らせ（サブタイトル）
 */

const rules = noteLineRules();
const FENCE = "```";
const HEAD = ["【タイトル】", "雨の日", "【本文】"].join("\n");
const SEP = (n: number) => `------------------------- エピソード${n}開始 -------------------------`;

/** 画面と同じ道で題の行の番号を出す（メモの行は既定の印で見る） */
function titleRow(text: string): number {
  const lines = text.split("\n");
  const infos = rules.noteLineInfos(lines, memoLineMask(lines));
  return rules.noteTitleRowOf(lines, infos, noteTitleSlotOf(text, "1.md").from);
}

/** 貼るときの題（頭書きを除いた本文から。封筒と扉絵の題字が通る道） */
function pastedTitle(text: string): string | undefined {
  return toNoteMarkdown(extractEpisodeParts(text, null).body).title;
}

describe("題の行の見分けは、貼るときの題と同じ", () => {
  const SAMPLES: string[] = [
    "# 題\n本文",
    "\n\n# 題\n本文",
    "[目次]\n# 題",
    "// メモ\n# 題\n本文",
    `${FENCE}\n# 囲みの中\n${FENCE}`,
    "#題ではない\n本文",
    "## 大見出し\n# あとの題",
    "# \n本文",
    "本文\n# あとの見出し",
    "> 引用\n# 題",
    "",
    `${HEAD}\n# 題\n本文`,
    `${HEAD}\n\n# 題`,
    `${HEAD}\n本文\n# 題`,
  ];
  it.each(SAMPLES)("%j", (sample) => {
    const row = titleRow(sample);
    const title = pastedTitle(sample);
    if (title === undefined) {
      expect(row).toBe(-1);
    } else {
      expect(row).toBeGreaterThanOrEqual(0);
      expect(sample.split("\n")[row].replace(/^#\s+/, "")).toBe(title);
    }
  });

  it("合本では題の行を見分けない", () => {
    const collected = [SEP(1), "【タイトル】", "一", "【本文】", "# 題", SEP(2), "【タイトル】", "二", "【本文】", "本文"].join("\n");
    expect(noteTitleSlotOf(collected, "合本.md").from).toBe(-1);
    expect(titleRow(collected)).toBe(-1);
  });
});

describe("題の欄の手がかり", () => {
  it("頭書きの無い原稿は頭から。代わりの題はファイル名のサブタイトル", () => {
    expect(noteTitleSlotOf("本文", "001_雨の日の取材メモ.md")).toEqual({
      from: 0,
      hint: "題が空なら「サブタイトル：雨の日の取材メモ」を使います",
    });
  });

  it("頭書きがあれば【本文】の中身の頭から。代わりの題は【タイトル】", () => {
    expect(noteTitleSlotOf(`${HEAD}\n本文`, "001_別名.md")).toEqual({
      from: 3,
      hint: "題が空なら「サブタイトル：雨の日」を使います",
    });
  });

  it("CRLF でも同じ行を数える", () => {
    expect(noteTitleSlotOf(`${HEAD}\n本文`.replace(/\n/g, "\r\n"), "1.md").from).toBe(3);
  });

  it("サブタイトルが無ければ、字を約束せずに言葉で伝える", () => {
    expect(noteTitleSlotOf("本文", "2026-12-13.md").hint).toBe("題が空なら、話の見出しを使います");
  });
});

describe("題の行を足す", () => {
  it("本文の頭へ「# 題」の1行を足し、カーソルは題の字の終わり", () => {
    expect(insertNoteTitle("本文\n続き", "雨の日")).toEqual({ text: "# 雨の日\n本文\n続き", start: 5, end: 5 });
  });

  it("頭書きがあれば【本文】の中身の頭へ足す（頭書きは1字も変えない）", () => {
    const done = insertNoteTitle(`${HEAD}\n本文`, "雨の日");
    expect(done?.text).toBe(`${HEAD}\n# 雨の日\n本文`);
    expect(pastedTitle(done?.text ?? "")).toBe("雨の日");
  });

  it("足した行を除けば、元の本文と1字も違わない（ほかの行に触らない）", () => {
    const samples = [
      "本文\n\n続き\n",
      "",
      "\n\n",
      "  字下げ\n**太字**",
      `${HEAD}\n\n本文\n【後書き】\nあと`,
      // 見出しと同じ行に字がある形は頭書きと読まれない（全体が本文）。頭へ足し、貼るときの題もそれ
      "【タイトル】雨\n【本文】一行目\n二行目",
    ];
    for (const sample of samples) {
      const done = insertNoteTitle(sample, "題");
      expect(done, JSON.stringify(sample)).toBeDefined();
      const lines = (done?.text ?? "").split("\n");
      const at = lines.indexOf("# 題");
      lines.splice(at, 1);
      expect(lines.join("\n"), JSON.stringify(sample)).toBe(sample);
      // 足したあとは、画面も貼るときも、それを題と見る
      expect(titleRow(done?.text ?? "")).toBe(at);
      expect(pastedTitle(done?.text ?? "")).toBe("題");
    }
  });

  it("【本文】で終わる原稿は、尻に改行を挟んで足す", () => {
    const head = "【タイトル】\n雨\n【本文】";
    const done = insertNoteTitle(head, "題");
    expect(done?.text).toBe(`${head}\n# 題`);
    expect(done?.start).toBe(done?.text.length);
  });

  it("題が空・空白だけ・合本なら足さない", () => {
    expect(insertNoteTitle("本文", "")).toBeUndefined();
    expect(insertNoteTitle("本文", "　 ")).toBeUndefined();
    const collected = [SEP(1), "【本文】", "一", SEP(2), "【本文】", "二"].join("\n");
    expect(insertNoteTitle(collected, "題")).toBeUndefined();
  });

  it("改行・制御文字は空白へ、前後の空白は落とす（1行の題にする）", () => {
    expect(noteTitleText(" 雨の\n日" + String.fromCharCode(0) + "に ")).toBe("雨の 日 に");
  });
});
