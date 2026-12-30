import { describe, expect, test } from "vitest";
import { noteHtmlToMarkdown } from "../../../src/core/noteHtmlToMarkdown";
import { buildNoteHtml } from "../../../src/core/noteEnvelope";
import { noteQuoteParts, toNoteMarkdown } from "../../../src/core/noteMarkdown";
import { renderNotePreview } from "../../../src/core/notePreview";
import { noteBackupBody } from "../../../src/core/noteBackupHtml";

/**
 * 引用の出典（設計書6.69「引用の出典」。作者の答え 2026-12-30 D0202）。
 *
 * 原稿では引用の最後の行に「出典：…」と書く。［貼り付け後］・ヘルパーへ渡す形・
 * note からの取り込みの4つで、同じ物が同じ所に出ることを見る。
 */
const md = (html: string) => noteHtmlToMarkdown(html).text;
const FIGURE = "<figure><blockquote><p>一<br>二</p></blockquote><figcaption>ある本</figcaption></figure>";
const TEXT = "> 一\n> 二\n> 出典：ある本";

describe("引用の出典", () => {
  test("引用の最後の行だけを出典と読む", () => {
    expect(noteQuoteParts(["一", "出典：ある本"])).toEqual({ lines: ["一"], source: "ある本" });
    expect(noteQuoteParts(["一", "", "出典: ある本 ", ""])).toEqual({ lines: ["一"], source: "ある本" });
    // 途中の行・文の途中・中身の無い出典・引用の文が無いものは、書いたまま
    for (const lines of [["出典：ある本", "一"], ["一", "本の出典：ある本"], ["一", "出典："], ["出典：ある本"], []]) {
      expect(noteQuoteParts(lines)).toEqual({ lines });
    }
  });

  test("［貼り付け後］では、引用の枠の外に小さく出す（「出典：」は付けない）", () => {
    expect(renderNotePreview(TEXT)).toBe(
      '<figure class="note-quote-figure"><blockquote class="note-quote">一<br>二</blockquote>' +
        '<figcaption class="note-quote-source">ある本</figcaption></figure>'
    );
    expect(renderNotePreview("> 一\n> 出典：<b>&")).toContain('note-quote-source">&lt;b&gt;&amp;<');
  });

  test("ヘルパーへ渡す形では、note の出典の欄へ入る形になる", () => {
    expect(buildNoteHtml(TEXT).html).toBe(FIGURE);
    expect(buildNoteHtml("> 一\n> 出典：[本](https://example.com/)").html).toContain(
      '<figcaption><a href="https://example.com/">本</a></figcaption>'
    );
  });

  test("字のコピーでは、引用の中の行のまま残す（字を落とさない）", () => {
    expect(toNoteMarkdown(TEXT).body).toBe(TEXT);
  });

  test("note から取り込むと、引用の最後の行になる", () => {
    expect(md(`<p>前</p>${FIGURE}<p>後</p>`)).toBe(`前\n\n${TEXT}\n\n後`);
    expect(noteBackupBody(FIGURE, []).text.trim()).toBe(TEXT);
    // 書き手が「出典：」と書いていれば重ねない。改行は1行にまとめる
    expect(md("<figure><blockquote><p>一</p></blockquote><figcaption>出典：本<br>2章</figcaption></figure>")).toBe("> 一\n> 出典：本 2章");
    // 空の出典の欄は、何も足さない
    expect(md("<figure><blockquote><p>一</p></blockquote><figcaption></figcaption></figure><p>後</p>")).toBe("> 一\n\n後");
  });

  test("画像の下の説明は、今までどおり次の段落", () => {
    expect(md('<figure><img src="https://example.com/a.png"><figcaption>絵の説明</figcaption></figure>')).toBe(
      "![](https://example.com/a.png)\n\n絵の説明"
    );
    expect(md('<figure><blockquote><p>一</p></blockquote><figcaption>本</figcaption></figure><figure><img src="https://example.com/a.png"><figcaption>絵</figcaption></figure>')).toBe(
      "> 一\n> 出典：本\n\n![](https://example.com/a.png)\n\n絵"
    );
  });

  test("取り込んで渡し直しても形が変わらない。続く2つの引用の出典も混ざらない", () => {
    const other = FIGURE.replace("ある本", "別の本");
    for (const html of [FIGURE, FIGURE + other, `${FIGURE}<blockquote><p>三</p></blockquote>`, `${FIGURE}<p>後</p>${other}`,
      "<figure><blockquote><p>一</p><p>二</p></blockquote><figcaption><strong>本</strong></figcaption></figure>"]) {
      expect(buildNoteHtml(md(html)).html).toBe(html);
    }
  });
});
