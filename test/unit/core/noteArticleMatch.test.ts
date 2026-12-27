import { describe, expect, test } from "vitest";
import {
  matchNoteArticle,
  NOTE_NEAR_LINE,
  NOTE_NEAR_MIN_CHARS,
  noteBodyNearness,
  noteBodyPlain,
  sameAsSentToNote,
  sameNoteTitle,
} from "../../../src/core/noteArticleMatch";
import { noteBackupBody } from "../../../src/core/noteBackupHtml";
import { ESSAYS, REPORTS, returnedFromNote, THIN_REPORTS, type ReturnedChange } from "../support/noteArticleSamples";

/**
 * note から届いた記事が、手元で書いた記事と同じかの見当（設計書6.121。2026-12-24 の決め）。
 *
 * **見逃しと誤検出の両方を見る**：note へ出して戻ってきた同じ記事は当たり、同じ書き手の別の記事（書き出しの
 * 決まり文句が同じ）は当たらない。文はどれも架空（`support/noteArticleSamples.ts`）。
 */

const near = (a: string, b: string) => noteBodyNearness(noteBodyPlain(a), noteBodyPlain(b));
/** 題では当たらないようにして、中身だけで当たるかを見る */
const hit = (local: string, returned: string) =>
  matchNoteArticle({ title: "届いた題", plain: noteBodyPlain(returned) }, { text: `# 手元の題\n\n${local}`, fileName: "2026-11-28.md" })?.near ?? false;

const CHANGES: ReturnedChange[] = ["none", "symbols", "paragraphs", "images", "edited"];

describe("同じ記事を note へ出して戻した形は当たる", () => {
  for (const [name, local] of Object.entries(REPORTS)) {
    test.each(CHANGES)(`${name}：%s`, (change) => {
      const returned = returnedFromNote(local, change);
      // 戻ってきた字は、手元の字とは違う（ルビ・傍点・メモ・画像の行）
      expect(returned).not.toBe(local);
      expect(near(local, returned)).toBeGreaterThan(0.89);
      expect(hit(local, returned)).toBe(true);
    });
  }

  test("ルビ・傍点・メモの行・画像・改行・URL の違いは、1字も残らない", () => {
    const local = "{潮|しお}の匂いと、**濡れた**{{傘}}。\n// メモ\n\n![駅](画像/駅.png)\n\nhttps://example.com/a\n\n- 一つめ\n- 二つめ";
    expect(noteBodyPlain(local)).toBe("潮（しお）の匂いと、濡れた傘。一つめ二つめ");
    expect(noteBodyPlain(returnedFromNote(local))).toBe(noteBodyPlain(local));
  });
});

describe("同じ書き手の別の記事は当たらない", () => {
  const all = Object.entries({ ...REPORTS, ...ESSAYS });
  const pairs = all.flatMap(([a, left], i) => all.slice(i + 1).map(([b, right]) => [a, b, left, right] as const));
  test.each(pairs)("%s と %s", (_a, _b, left, right) => {
    expect(near(left, returnedFromNote(right))).toBeLessThan(0.6);
    expect(hit(left, returnedFromNote(right))).toBe(false);
  });

  test("決まり文句ばかりで中身が1、2行の回どうしは、いちばん近いが、それでも当てない", () => {
    const value = near(THIN_REPORTS.体調, returnedFromNote(THIN_REPORTS.旅行));
    expect(value).toBeGreaterThan(0.8);
    expect(value).toBeLessThan(NOTE_NEAR_LINE);
    expect(hit(THIN_REPORTS.体調, returnedFromNote(THIN_REPORTS.旅行))).toBe(false);
  });

  test("短い本文は、同じ字でも中身の近さでは当てない（ありふれた挨拶だけの記事）", () => {
    const short = "あけましておめでとうございます。今年もよろしくお願いします。";
    expect(short.length).toBeLessThan(NOTE_NEAR_MIN_CHARS);
    expect(hit(short, short)).toBe(false);
  });
});

describe("題", () => {
  test.each([
    ["春の雨", "　春の雨 ", true],
    ["第1話 春の雨！", "第１話　春の雨!", true],
    ["AI と書く", "ＡＩ と書く", true],
    ["春の雨", "春の雨（後編）", false],
    ["春の雨", "春 の雨", false],
    ["", "", false],
    ["　", "", false],
  ])("「%s」と「%s」は同じか：%s", (a, b, expected) => {
    expect(sameNoteTitle(a, b)).toBe(expected);
  });

  const arrived = { title: "進みぐあい（3）", plain: noteBodyPlain(REPORTS.縦書き) };

  test("題が同じなら、中身がまるで違っても当たる（出してから書き直した・無料の部分だけが届いた）", () => {
    expect(matchNoteArticle(arrived, { text: `# 進みぐあい（３）\n\n${ESSAYS.雨の駅}`, fileName: "2026-11-28.md" })).toMatchObject({
      sameTitle: true,
      near: false,
    });
  });

  test("本文に題の行が無ければ、頭書き、その次にファイル名から読む。ファイル名で全角にした記号も同じとみなす", () => {
    const wanted = { title: "どうする?", plain: "" };
    expect(matchNoteArticle(wanted, { text: ESSAYS.雨の駅, fileName: "2026-11-28_どうする？.md" })?.sameTitle).toBe(true);
    expect(matchNoteArticle(wanted, { text: "【タイトル】\nどうする？\n\n【本文】\n傘を忘れた。\n", fileName: "001.txt" })?.sameTitle).toBe(true);
  });

  test("題も中身も違えば当たらない", () => {
    expect(matchNoteArticle(arrived, { text: `# 進みぐあい（4）\n\n${REPORTS.辞書}`, fileName: "2026-12-05.md" })).toBeUndefined();
  });
});

describe("note へ出した形にして比べる（sameAsSentToNote）", () => {
  const same = (text: string, html: string, images: { ref: string; url: string }[] = []) =>
    sameAsSentToNote({ text, fileName: "a.md" }, { title: "", body: noteBackupBody(html, images as never).text });

  test("番号つきの途中に画像がある記事：番号が1に戻って届いても、同じ記事のまま", () => {
    const local = "1. 一\n2. 二\n\n![猫](画像/a.png)\n\n3. 三";
    const image = [{ ref: "1", url: "https://assets.example.com/a.png" }];
    expect(same(local, '<ol><li><p>一</p></li><li><p>二</p></li></ol><img data-ref="1"><ol><li><p>三</p></li></ol>', image)).toBe(true);
    expect(same(local, '<ol><li><p>一</p></li><li><p>二</p></li></ol><img data-ref="1"><ol start="3"><li><p>三</p></li></ol>', image)).toBe(true);
    expect(same(local, '<ol><li><p>一</p></li><li><p>二</p></li></ol><img data-ref="1"><ol><li><p>四</p></li></ol>', image)).toBe(false);
  });

  test("入れ子の箇条書き：段のまま届いても、note が平らにして届いても同じ記事。段だけを直した記事は違う", () => {
    const local = "- 親\n  - 子\n    続き\n- 次";
    expect(same(local, "<ul><li><p>親</p><ul><li><p>子<br>続き</p></li></ul></li><li><p>次</p></li></ul>")).toBe(true);
    expect(same(local, "<ul><li><p>親</p></li><li><p>子<br>続き</p></li><li><p>次</p></li></ul>")).toBe(true);
    expect(same(local, "<ul><li><p>親</p><ul><li><p>子<br>続き</p></li><li><p>次</p></li></ul></li></ul>")).toBe(false);
    expect(same(local, "<ul><li><p>親</p></li><li><p>子</p></li><li><p>次</p></li></ul>")).toBe(false);
  });
});
