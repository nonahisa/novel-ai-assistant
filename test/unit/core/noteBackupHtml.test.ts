import { describe, expect, test } from "vitest";
import { parseNoteBackupClipboard } from "../../../src/core/noteBackupEnvelope";
import { noteBackupBody, rebuildNoteBackupHtml } from "../../../src/core/noteBackupHtml";
import { buildNoteHtml } from "../../../src/core/noteEnvelope";
import { noteBackupSample } from "../support/noteBackupSamples";

/**
 * note のバックアップの本文を原稿の記法へ直す（設計書6.121）。見本は投稿ヘルパーのリポジトリから写したもの。
 *
 * - 約束の一覧のタグだけに組み直してから変換する（封筒は誰でも作れる）
 * - 画像の札（`data-ref`）は、変換の前に `images` のアドレスへ戻す。戻さないと画像が落ちる
 * - 落としたものは必ず言う
 */

const A = { ref: "1", url: "https://assets.st-note.com/a.png?width=800&copy=1" };

describe("見本", () => {
  test("article：見出し・太字・取り消し線・箇条書き・引用・コード・リンク・画像が記法になり、何も落ちない", () => {
    const result = parseNoteBackupClipboard(noteBackupSample("article"));
    if (!result.ok || result.envelope.kind !== "article") throw new Error("見本が読めません");
    const body = noteBackupBody(result.envelope.html, result.envelope.images);
    expect(body.problems).toEqual([]);
    expect(body.images).toBe(1);
    expect(body.text).toBe(
      [
        "## 雨の朝",
        "",
        "傘を**忘れた**、~~置いてきた~~。",
        "段落の中の改行。",
        "",
        "潮（しお）の匂い & <記号>",
        "",
        "### 小見出し",
        "",
        "- 一つめ",
        "  続き",
        "",
        "1. 番号つき",
        "",
        "> 引用の文",
        "",
        "出典",
        "",
        "```",
        "コードの1行目",
        "2行目",
        "```",
        "",
        "---",
        "",
        "[リンク](https://example.com/page)",
        "",
        "![](https://assets.st-note.com/production/uploads/images/1/sample_a.png?width=800)",
        "",
        "絵の説明",
      ].join("\n")
    );
  });

  test("article-minimal", () => {
    expect(noteBackupBody("<p>本文だけ</p>", [])).toEqual({ text: "本文だけ", problems: [], images: 0, broken: false });
  });

  test("途中の番号から始まる番号つきは、その番号から始まる（画像で分かれた続きなど）", () => {
    const html = '<ol><li>一</li><li>二</li></ol><img data-ref="1"><ol class="x" start="3"><li>三</li><li>四</li></ol>';
    const once = noteBackupBody(html, [A]).text;
    expect(once).toBe(`1. 一\n2. 二\n\n![](${A.url})\n\n3. 三\n4. 四`);
    // 手元から note へ出した形と、同じ読み方になる
    expect(noteBackupBody(buildNoteHtml("3. 三\n4. 四").html, []).text).toBe("3. 三\n4. 四");
  });

  test.each(["-2", "3.5", "3x", "9999999999", "&#51;", ""])("始まりの番号が整数でなければ（%s）、1から", (start) => {
    const rebuilt = rebuildNoteBackupHtml(`<ol start="${start}"><li>い</li></ol><ul start="3"><li>ろ</li></ul>`, []);
    expect(rebuilt.html).toBe("<ol><li>い</li></ol><ul><li>ろ</li></ul>");
  });

  test("記法にした本文を note 用の HTML へ戻しても、画像のほかは同じ中身になる（2度目の取り込みで差にならない）", () => {
    const html = "<h2>一</h2><p>朝。<br>改行。</p><p><strong>太字</strong></p><ul><li>い</li><li>ろ</li></ul><hr><blockquote><p>引用</p></blockquote>";
    const once = noteBackupBody(html, []).text;
    const twice = noteBackupBody(buildNoteHtml(once).html, []).text;
    expect(twice).toBe(once);
  });
});

describe("画像の札", () => {
  test("アドレスへ戻して、画像だけの行にする。アドレスの記号は化けない", () => {
    const body = noteBackupBody('<p>前</p><img data-ref="1"><p>後</p>', [A]);
    expect(body.text).toBe(`前\n\n![](${A.url})\n\n後`);
    expect(body.problems).toEqual([]);
  });

  test("合うアドレスが届いていない札は、枚数を言う（変換の側の「画像」とは二重に言わない）", () => {
    const body = noteBackupBody('<p>前</p><img data-ref="1"><img data-ref="2"><p>後</p>', [A]);
    expect(body.text).toBe(`前\n\n![](${A.url})\n\n後`);
    expect(body.problems).toEqual(["画像が1枚足りません（アドレスが届いていません）。"]);
  });

  test("札の無い img は、書いてあるアドレスを使わない（約束に無い属性は読まない）", () => {
    const body = noteBackupBody('<p>前</p><img src="https://evil.example/x.png" onerror="alert(1)">', [A]);
    expect(body.text).toBe("前");
    expect(body.problems).toEqual([
      "画像が1枚足りません（アドレスが届いていません）。",
      "画像1枚は、本文のどこに置くかが分からないため入れていません。",
    ]);
  });
});

describe("約束に無いもの・危ないもの", () => {
  test("知らないタグは外し、中の字は残して、名前を言う", () => {
    const body = noteBackupBody("<div><p>朝の<u>駅</u></p><table><tr><td>表の字</td></tr></table></div>", []);
    expect(body.text).toContain("朝の駅");
    expect(body.text).toContain("表の字");
    expect(body.problems).toEqual(["読めない書式（div・u・table・tr・td）は字だけにしました。"]);
  });

  test("スクリプト・飾り・埋め込みの枠は、中身ごと捨てて言う", () => {
    const body = noteBackupBody(
      '<p>朝</p><script>alert("x")</script><style>p{color:red}</style><iframe src="https://example.com">中</iframe><svg><text>絵</text></svg><p>夜</p>',
      []
    );
    expect(body.text).toBe("朝\n\n夜");
    expect(body.problems).toEqual(["本文でないもの（script・style・iframe・svg）は入れていません。"]);
  });

  test("閉じの無いスクリプトのあとは、本文として読まない", () => {
    expect(noteBackupBody("<p>朝</p><script>alert(1)<p>夜</p>", []).text).toBe("朝");
  });

  test.each([
    ["javascript:", "javascript:alert(1)"],
    ["実体参照で隠した javascript:", "&#106;avascript:alert(1)"],
    ["data:", "data:text/html,<b>x"],
    ["http:", "http://example.com/"],
    ["相対の道", "/n/abc"],
    ["飛び先なし", ""],
  ])("リンクの飛び先が %s なら、字だけにして言う", (_name, href) => {
    const body = noteBackupBody(`<p>続きは<a href="${href.replace(/</gu, "&lt;")}">ここ</a>から</p>`, []);
    expect(body.text).toBe("続きはここから");
    expect(body.problems).toEqual(["リンクは字だけにしました。"]);
  });

  test("出来事の属性や飾りの指定は、残すタグからも落とす", () => {
    const rebuilt = rebuildNoteBackupHtml(
      '<p onclick="alert(1)" style="display:none">朝<a href="https://example.com/" onmouseover="x" target="_blank">先</a></p>',
      []
    );
    expect(rebuilt.html).toBe('<p>朝<a href="https://example.com/">先</a></p>');
  });

  test("字として書いた記号は、タグにならない", () => {
    expect(noteBackupBody("<p>&lt;script&gt; と 1 < 2 と a<b</p>", []).text).toContain("<script> と 1 < 2");
  });

  test("コメントは飛ばす", () => {
    expect(noteBackupBody("<!-- ひみつ --><p>朝</p>", []).text).toBe("朝");
  });

  test("タグの途中で切れている本文は、壊れていると返す", () => {
    expect(noteBackupBody('<p>朝</p><a href="https://exa', []).broken).toBe(true);
    expect(noteBackupBody("<p>朝</p><!-- 途中", []).broken).toBe(true);
  });

  test("壊れた長い本文でも、待たせない", () => {
    const started = Date.now();
    noteBackupBody(`<p>${"<a ".repeat(300_000)}`, []);
    noteBackupBody(`<p>${"<script>".repeat(100_000)}`, []);
    noteBackupBody(`${"<p>あ".repeat(100_000)}`, []);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
