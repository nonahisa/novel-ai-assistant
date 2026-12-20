import { describe, expect, it } from "vitest";
import { buildNoteHtml } from "../../../src/core/noteEnvelope";
import {
  NOTE_HTML_MAX,
  NOTE_HTML_SOURCE,
  noteHtmlLine,
  noteHtmlLostNotice,
  noteHtmlToMarkdown,
} from "../../../src/core/noteHtmlToMarkdown";

/**
 * 書式つきの貼り付けの直し（text/html → 原稿（note）の記法。設計書6.69「書式つきの貼り付け」）。
 *
 * 直した字を読むのは buildNoteHtml（ヘルパーへ渡す html）と［貼り付け後］なので、
 * html → 記法 → html が同じ形になることを見る。画面へ埋めるのと同じ文字列を動かす。
 */

const md = (html: string) => noteHtmlToMarkdown(html).text;
const lost = (html: string) => Object.fromEntries(noteHtmlToMarkdown(html).lost.map((one) => [one.kind, one.count]));
const FENCE = "`".repeat(3);

/** 作者が 2026-12-20 に本物の note の編集欄でコピーした中身 */
const REAL_NOTE =
  "<p>いち<br>に</p><p>さん<br>よん<br></p><ul><li><p>ご<br>ろく</p></li><li><p></p></li></ul>";

describe("本物の note の html", () => {
  it("段落の中の改行・段落替え・項目の中の改行が、原稿の書き方になる", () => {
    expect(noteHtmlToMarkdown(REAL_NOTE)).toEqual({ text: "いち\nに\n\nさん\nよん\n\n- ご\n  ろく", lost: [] });
  });

  it("note へ渡す html に戻すと同じ形（li の中の p と、尻の空の項目だけが無くなる）", () => {
    expect(buildNoteHtml(md(REAL_NOTE)).html).toBe("<p>いち<br>に</p><p>さん<br>よん</p><ul><li>ご<br>ろく</li></ul>");
  });

  it("空の段落は、空行をもう1つ", () => {
    expect(md("<p>あ</p><p></p><p>い</p>")).toBe("あ\n\n\nい");
    expect(md("<p>あ</p><p><br></p><p><br></p><p>い</p>")).toBe("あ\n\n\n\nい");
    expect(md("<p></p><p>あ</p><p></p>")).toBe("あ");
  });
});

describe("かたまり", () => {
  it("見出しは2段へ丸め、段落とのあいだに空行を置く", () => {
    expect(md("<h1>一</h1><p>本文</p><h2>二</h2><h3>三</h3><h4>四</h4><h6>六</h6>")).toBe(
      "## 一\n\n本文\n\n## 二\n\n### 三\n\n### 四\n\n### 六"
    );
    expect(md("<h2>第一章<br>旅立ち</h2><h2></h2>")).toBe("## 第一章 旅立ち");
  });

  it("引用は行ごとに印を付け、中の段落の間も引用のまま", () => {
    const html = "<blockquote><p>あ<br>い</p><p>う</p></blockquote><p>外</p>";
    expect(md(html)).toBe("> あ\n> い\n> \n> う\n\n外");
    expect(buildNoteHtml(md(html)).html).toBe(html);
  });

  it("番号つきは数え、箇条書きの入れ子は字下げする", () => {
    expect(md("<ol><li>一</li><li>二<br>続き</li><li>三</li></ol>")).toBe("1. 一\n2. 二\n  続き\n3. 三");
    expect(md('<ol start="3"><li>三</li><li value="7">七</li></ol>')).toBe("3. 三\n7. 七");
    expect(md("<ul><li>親<ul><li>子<br>子の続き</li></ul></li><li>次</li></ul>")).toBe(
      "- 親\n  - 子\n    子の続き\n- 次"
    );
    expect(md("<ul><li><p>あ</p><p>い</p></li><li>う<br><br>え</li></ul>")).toBe("- あ\n  い\n- う\n  \n  え");
  });

  it("閉じていない li と p も読む", () => {
    expect(md("<ul><li>あ<li>い</ul><p>う<p>え")).toBe("- あ\n- い\n\nう\n\nえ");
  });

  it("区切り線・画像・コード", () => {
    expect(md("<p>あ</p><hr><p>い</p>")).toBe("あ\n\n---\n\nい");
    expect(md('<p>前<img src="https://a.example/x y(1).png" alt="猫[1]">後</p>')).toBe(
      "前\n\n![猫[1](https://a.example/x%20y%281%29.png)\n\n後"
    );
    expect(md('<figure><img src="https://a.example/a.png" alt=""><figcaption>説明</figcaption></figure>')).toBe(
      "![](https://a.example/a.png)\n\n説明"
    );
    expect(md("<pre><code>  if (a &lt; b) {\n    <span>x</span>\n\n  }\n</code></pre>")).toBe(
      `${FENCE}\n  if (a < b) {\n    x\n\n  }\n${FENCE}`
    );
    // 中身に囲みと同じ並びがあれば、1つ長くする
    expect(md(`<pre>${FENCE}\nx\n${FENCE}</pre>`)).toBe(`${FENCE}\`\n${FENCE}\nx\n${FENCE}\n${FENCE}\``);
  });

  it("表は行ごとの字にし、数える", () => {
    const html = "<table><tr><th>名前</th><th>役</th></tr><tr><td><p>太郎</p></td><td>主<br>役</td></tr></table><p>後</p>";
    expect(md(html)).toBe("名前 役\n太郎 主 役\n\n後");
    expect(lost(html)).toEqual({ table: 1 });
  });

  it("引用・項目の中に書けないものは字だけにし、数える", () => {
    expect(md("<blockquote><h2>題</h2><ul><li>あ</li><li>い</li></ul></blockquote>")).toBe("> 題\n> \n> あ\n> い");
    expect(lost("<blockquote><h2>題</h2><ul><li>あ</li><li>い</li></ul></blockquote>")).toEqual({ heading: 1, list: 1 });
    expect(md("<ul><li><blockquote>あ</blockquote></li></ul>")).toBe("- あ");
    expect(lost("<ul><li><blockquote>あ</blockquote></li></ul>")).toEqual({ quote: 1 });
  });
});

describe("文の中の書式", () => {
  it("太字・取り消し線", () => {
    expect(md("<p>前<strong>太</strong>と<b>字</b>、<s>消</s><del>す</del><strike>線</strike></p>")).toBe(
      "前**太**と**字**、~~消す線~~"
    );
    expect(md("<p><b>太<s>消</s></b><s>す</s></p>")).toBe("**太~~消~~**~~す~~");
  });

  it("両端の空白は記号の外へ出し、中身の無い太字には記号を付けない", () => {
    expect(md("<p>前<b> 太字　</b>後<b></b><b> </b>尻</p>")).toBe("前 **太字**　後 尻");
  });

  it("太字の中の改行は、行ごとに閉じて開き直す", () => {
    expect(md("<p><b>一<br>二</b></p>")).toBe("**一**\n**二**");
    expect(md("<b><p>一</p><p>二</p></b>")).toBe("**一**\n\n**二**");
  });

  it("隣り合う太字は1つにし、中に * がある太字は記号を付けない（記号が字として出るため）", () => {
    expect(md("<p><b>太</b><strong>字</strong></p>")).toBe("**太字**");
    expect(md("<p><b>2*3</b> *<b>あ</b></p>")).toBe("2*3 *あ");
    expect(lost("<p><b>2*3</b></p>")).toEqual({ bold: 1 });
  });

  it("重なりの食い違ったタグでも、字を落とさない", () => {
    expect(md("<p><b>あ<s>い</b>う</s>え</p>")).toBe("**あ~~い~~**~~う~~え");
    expect(md("<b><p>あ</b>い</p>")).toBe("**あ**い");
  });

  it("リンクは http と https だけ。字と行き先が同じなら行き先だけ", () => {
    expect(md('<p>前<a href="https://note.com/a?x=1&amp;y=2">記事</a>後</p>')).toBe("前[記事](https://note.com/a?x=1&y=2)後");
    expect(md('<p><a href="https://note.com/a">https://note.com/a</a></p>')).toBe("https://note.com/a");
    expect(md('<p><a href="https://a.example/(1)*_ _">あ</a></p>')).toBe("[あ](https://a.example/%281%29%2A_%20_)");
    expect(md('<p><a href="javascript:alert(1)">あ</a><a href="mailto:a@example.com">い</a><a name="x">う</a></p>')).toBe("あいう");
    expect(lost('<p><a href="javascript:alert(1)">あ</a><a href="mailto:a@example.com">い</a><a name="x">う</a></p>')).toEqual({ link: 2 });
    expect(md('<p><a href="https://a.example/"><b>太</b>い[1]</a></p>')).toBe("**太**い[1]");
  });

  it("太字とリンクの重なり", () => {
    expect(md('<p><b>前<a href="https://a.example/">リ</a>後</b></p>')).toBe("**前[リ](https://a.example/)後**");
    expect(md('<p><a href="https://a.example/">前<b>太</b>後</a></p>')).toBe("[前**太**後](https://a.example/)");
  });

  it("ルビは原稿の記法へ", () => {
    expect(md("<p>その<ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>を</p>")).toBe("その{漢字|かんじ}を");
    expect(md("<p><ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby></p>")).toBe("{漢|かん}{字|じ}");
    expect(md("<p><ruby><rb>漢字</rb><rt>かんじ</ruby>と<b><ruby>太<rt>ふと</rt></ruby>い</b></p>")).toBe("{漢字|かんじ}と**{太|ふと}い**");
  });

  it("実体参照を戻し、nbsp は半角の空白", () => {
    expect(md("<p>A&amp;B &lt;b&gt; &quot;x&quot; &#x2014;&#8230;&hellip; 一&nbsp;二 &unknown; &amp;lt;</p>")).toBe(
      'A&B <b> "x" —…… 一 二 &unknown; &lt;'
    );
    expect(md("<p>&#0;&#xD800;&#99999999;あ</p>")).not.toContain(String.fromCharCode(0));
  });

  it("斜体と下線は字だけにし、数える（字の無い飾りのタグは数えない）", () => {
    expect(noteHtmlToMarkdown('<p><em>斜</em><u>線</u><i class="icon"></i></p>')).toEqual({
      text: "斜線",
      lost: [
        { kind: "italic", name: "斜体", count: 1 },
        { kind: "underline", name: "下線", count: 1 },
      ],
    });
  });
});

describe("空白", () => {
  it("タグの間の字下げと改行は読まない。行の中の改行は、和文どうしなら詰める", () => {
    expect(md("<div>\n  <p>\n    吾輩は\n    猫である。 Word\n    file\n  </p>\n\n  <ul>\n    <li>\n      項\n    </li>\n  </ul>\n</div>\n")).toBe(
      "吾輩は猫である。 Word file\n\n- 項"
    );
  });

  it("行の頭の全角の空白は残す", () => {
    expect(md("<p>　字下げ</p>")).toBe("　字下げ");
  });
});

describe("ほかのアプリから写した html", () => {
  it("VS Code のエディター：1行が1つの div。色の指定は字にならず、行も空行もそのまま", () => {
    const html =
      "<meta charset='utf-8'><div style=\"color: #cccccc;background-color: #1f1f1f;font-family: Consolas, 'Courier New', monospace;font-weight: normal;font-size: 14px;line-height: 19px;white-space: pre;\">" +
      '<div><span style="color: #569cd6;font-weight: bold;">## 見出し</span></div><br>' +
      '<div><span style="color: #cccccc;">本文 </span><span style="color: #569cd6;font-weight: bold;">**太字**</span></div>' +
      '<div><span style="color: #6796e6;">-</span><span style="color: #cccccc;"> 項</span></div>' +
      '<div><span style="color: #cccccc;"> &#160;続き</span></div></div>';
    expect(noteHtmlToMarkdown(html)).toEqual({ text: "## 見出し\n\n本文 **太字**\n- 項\n  続き", lost: [] });
  });

  it("Word：条件つきコメント・o:p・行の途中の改行・箇条書きの印", () => {
    const html = [
      '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns="http://www.w3.org/TR/REC-html40">',
      "<head><meta name=Generator content=\"Microsoft Word 15\">",
      "<!--[if gte mso 9]><xml><o:p>余計な字</o:p></xml><![endif]-->",
      "<style><!-- p.MsoNormal {margin:0mm;} --></style></head>",
      "<body lang=JA style='tab-interval:42.0pt'><!--StartFragment-->",
      "<p class=MsoNormal><b style='mso-bidi-font-weight:normal'>太字</b>の行で、途中で改",
      "行する<span lang=EN-US><o:p></o:p></span></p>",
      "<p class=MsoNormal><span lang=EN-US><o:p>&nbsp;</o:p></span></p>",
      "<p class=MsoListParagraph style='margin-left:22.0pt;text-indent:-22.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span",
      "lang=EN-US style='font-family:Wingdings;mso-list:Ignore'>l<span style='font:7.0pt \"Times New Roman\"'>&nbsp;&nbsp;</span></span><![endif]>項目一</p>",
      "<p class=MsoListParagraph style='mso-list:l0 level2 lfo1'><!--[if !supportLists]--><span style='mso-list:Ignore'>l</span><!--[endif]-->子の項目</p>",
      "<p class=MsoListParagraph style='mso-list:l1 level1 lfo2'><![if !supportLists]><span style='mso-list:Ignore'>1.<span>&nbsp; </span></span><![endif]>番号の項目</p>",
      "<!--EndFragment--></body></html>",
    ].join("\r\n");
    expect(noteHtmlToMarkdown(html)).toEqual({
      text: "**太字**の行で、途中で改行する\n\n\n- 項目一\n  - 子の項目\n\n1. 番号の項目",
      lost: [],
    });
  });

  it("Google ドキュメント：全体を包む b は太字にせず、太字の span だけを太字にする", () => {
    const html =
      '<meta charset=\'utf-8\'><meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-0000">' +
      '<h2 dir="ltr"><span style="font-size:16pt;font-weight:400;white-space:pre;white-space:pre-wrap;">見出し</span></h2>' +
      '<p dir="ltr" style="line-height:1.38;"><span style="font-weight:400;white-space:pre-wrap;">ふつうと</span>' +
      '<span style="font-weight:700;text-decoration:none;white-space:pre-wrap;">太字</span>' +
      '<span style="font-weight:400;text-decoration:line-through;white-space:pre-wrap;">線</span></p><br />' +
      '<ul style="margin-top:0;"><li dir="ltr" aria-level="1"><p dir="ltr" role="presentation"><span style="font-weight:400;">項</span></p></li></ul></b>';
    expect(noteHtmlToMarkdown(html)).toEqual({ text: "## 見出し\n\nふつうと**太字**~~線~~\n\n\n- 項", lost: [] });
  });

  it("ブラウザのページ：script・style・隠した字・ボタンは捨てる", () => {
    const html =
      "<html><body>\n<!--StartFragment--><script>var a = '<p>x</p>';</script><style>p{}</style>" +
      '<p>あ<span style="display:none">隠</span></p><button>コピー</button><svg><text>絵</text></svg><p>い</p><!--EndFragment-->\n</body>\n</html>';
    expect(noteHtmlToMarkdown(html)).toEqual({ text: "あ\n\nい", lost: [] });
  });

  it("文の中の字だけの html は、1行の字", () => {
    expect(md("<html><body>\n<!--StartFragment--><span>ただの<b>字</b></span><!--EndFragment-->\n</body>\n</html>")).toBe("ただの**字**");
  });
});

describe("直せない物の知らせ", () => {
  it("字だけにした物と、入れなかった物を分けて1行で言う", () => {
    const read = noteHtmlToMarkdown(
      '<table><tr><td>あ</td></tr></table><p><em>い</em><img src="file:///C:/a.png"><iframe src="https://www.youtube.com/embed/x">中</iframe></p>'
    );
    expect(read.text).toBe("あ\n\nい");
    expect(noteHtmlLostNotice(read.lost)).toBe("表・斜体は字だけにしました。画像・埋め込みは入れていません");
    expect(noteHtmlLostNotice([])).toBe("");
  });
});

describe("題の行へ貼る1行の字", () => {
  it("記法と行の印を外し、改行は空白1つ", () => {
    expect(noteHtmlLine('<h2>第<b>一</b>章</h2><ul><li>あ</li></ul><p><a href="https://a.example/">い</a><br>う</p><hr><pre>え\nお</pre>')).toBe(
      "第一章 あ い う え お"
    );
  });
});

describe("往復（html → 記法 → html）", () => {
  const same = [
    "<p>いち<br>に</p><p>さん</p>",
    "<p>あ</p><p></p><p></p><p>い</p>",
    "<h2>大</h2><p>本文</p><h3>小</h3><p>本文</p>",
    "<h2><strong>太</strong>い見出し</h2>",
    "<ul><li>ご<br>ろく</li><li>なな</li></ul><p>後</p><ul><li>別の箇条書き</li></ul>",
    "<ul><li>あ<br><br>い</li><li></li><li>う</li></ul>",
    "<ol><li>一</li><li>二<br>続き</li></ol>",
    "<blockquote><p>引<br>用</p><p></p><p>二つ目</p></blockquote><p>後</p>",
    "<p>あ</p><hr><p>い</p>",
    "<pre><code>a\n  b &lt; c\n\nd</code></pre><p>後</p>",
    '<p>前<strong>太</strong>と<a href="https://a.example/?a=1&amp;b=2">リ<strong>ン</strong>ク</a></p>',
    '<p><strong>前<a href="https://a.example/">リンク</a>後</strong></p>',
    "<p>https://note.com/a/n/b</p><p>後</p>",
    "<p>A &amp; B &lt;p&gt;</p>",
  ];
  for (const html of same) {
    it(`同じ：${html.slice(0, 50)}`, () => {
      expect(buildNoteHtml(md(html)).html).toBe(html);
    });
  }

  it("作り物の組み合わせ400個でも、同じ形に戻る", () => {
    // 並びを変えて当てる（種は固定。落ちたら同じものが作れる）
    let seed = 20261220;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const inline = () => {
      const parts = ["字", "あいう", "A b", "、", "&amp;"];
      let out = "";
      let boldBefore = false;
      for (let i = 0, n = 1 + next(4); i < n; i++) {
        const part = parts[next(parts.length)];
        const kind = next(4);
        if (kind === 0 && !boldBefore) out += `<strong>${part}</strong>`;
        else if (kind === 1) out += `<a href="https://a.example/${i}">${part}</a>`;
        else out += part;
        boldBefore = kind === 0;
      }
      return out;
    };
    const lines = () => Array.from({ length: 1 + next(3) }, inline).join("<br>");
    const paragraph = () => (next(6) === 0 ? "<p></p>" : `<p>${lines()}</p>`);
    for (let round = 0; round < 400; round++) {
      let html = `<p>${lines()}</p>`;
      let before = "p";
      for (let i = 0, n = 1 + next(6); i < n; i++) {
        const kinds = ["p", "h2", "h3", "ul", "ol", "blockquote", "hr", "pre"].filter(
          // 隣り合う引用は1つにつながる（同じに戻らない形。下の試験）
          (kind) => !(kind === "blockquote" && before !== "h2")
        );
        const kind = kinds[next(kinds.length)];
        if (kind === "p") html += paragraph();
        else if (kind === "h2" || kind === "h3") html += `<${kind}>${inline()}</${kind}>`;
        else if (kind === "hr") html += "<hr>";
        else if (kind === "pre") html += "<pre><code>a\n b</code></pre>";
        else if (kind === "blockquote") html += `<blockquote><p>${lines()}</p>${paragraph()}<p>${lines()}</p></blockquote>`;
        else html += `<${kind}>${Array.from({ length: 1 + next(3) }, () => `<li>${lines()}</li>`).join("")}</${kind}>`;
        before = kind;
      }
      html += `<p>${lines()}</p>`;
      expect(buildNoteHtml(md(html)).html, html).toBe(html);
    }
  });

  it("同じに戻らない形（記法か note へ渡す html に、その形が無い）", () => {
    const back = (html: string) => buildNoteHtml(md(html)).html;
    // 隣り合う引用は1つになる
    expect(back("<blockquote><p>あ</p></blockquote><blockquote><p>い</p></blockquote>")).toBe(
      "<blockquote><p>あ</p><p>い</p></blockquote>"
    );
    // 段落の中の空の行は、段落の切れ目になる
    expect(back("<p>あ<br><br>い</p>")).toBe("<p>あ</p><p>い</p>");
    // 取り消し線・http のリンク・入れ子・ルビは、渡す html の側に無い（原稿には残る）
    expect(back("<p><s>あ</s></p>")).toBe("<p>あ</p>");
    expect(back('<p><a href="http://a.example/">あ</a></p>')).toBe("<p>あ</p>");
    expect(back("<ul><li>親<ul><li>子</li></ul></li></ul>")).toBe("<ul><li>親</li><li>子</li></ul>");
    expect(back("<p><ruby>漢<rt>かん</rt></ruby></p>")).toBe("<p>漢（かん）</p>");
    expect(back("<h1>あ</h1><h4>い</h4>")).toBe("<h2>あ</h2><h3>い</h3>");
  });
});

describe("壊れた html・大きな html", () => {
  it("閉じていない物・先の無い物でも止まらず、読めた字を返す", () => {
    expect(md('<p class="x>あ</p>')).toBe("あ");
    expect(md("<p>あ<b>い")).toBe("あ**い**");
    expect(md("</div></p>あ</b></ul>い")).toBe("あい");
    expect(md("<p>1 < 2 で <3</p>")).toBe("1 < 2 で <3");
    // 閉じの無いコメントは、字を落とすより残す
    expect(md("<!-- 閉じない <p>あ</p>")).toBe("閉じない\n\nあ");
    expect(md("<p>あ</p><span sty")).toBe("あ");
    expect(md("")).toBe("");
    expect(md("<table><tr><td><ul><li>あ")).toBe("あ");
  });

  it("上限を超えたら読まない（呼ぶ側が字だけを貼る）", () => {
    expect(noteHtmlToMarkdown(`<p>${"あ".repeat(NOTE_HTML_MAX)}</p>`)).toEqual({ text: "", lost: [] });
  });

  const heavy: Array<[string, string, number?]> = [
    ["ふつうの段落10万字", "<p>あいう<b>えお</b><br>かき</p>".repeat(4_000)],
    ["とても深い入れ子", `${"<div>".repeat(10_000)}あ${"</div>".repeat(10_000)}`],
    ["深い箇条書き", "<ul><li>あ".repeat(10_000)],
    ["閉じない引用符", '<a b="'.repeat(17_000)],
    ["閉じない < の並び", "<".repeat(100_000)],
    ["閉じない <a の並び", "<a ".repeat(34_000)],
    ["閉じないコメント", "<!--".repeat(25_000)],
    ["相手の無い閉じ", "<b>".repeat(12_000) + "</i>".repeat(12_000) + "あ"],
    ["食い違った閉じ", "<b>".repeat(8_000) + "<p>".repeat(8_000) + "あ" + "</b>".repeat(8_000)],
    ["空白の並び", `<p>あ${" ".repeat(100_000)}い${"&nbsp;".repeat(16_000)}</p>`],
    ["長い属性", `<p style="${"a ".repeat(50_000)}">あ</p>`],
    ["属性の無い = の並び", `<p ${"a = ".repeat(25_000)}>あ</p>`],
    ["1行に太字1万個", `<p>${"<b>あ</b>い".repeat(10_000)}</p>`],
    // 10万字では差が出にくいので、長くして見る
    ["; の無い飾りの指定", `<b id="docs-internal-guid-x"><span style="${"text-decoration-".repeat(60_000)}">あ</span></b>`],
    /*
      この1件だけ上限を5秒にする。CI（カバレッジつき）では遅くない今の形でも 1.1〜1.3秒かかり、文書だけの
      コミットで2回落ちた（2026-12-20）。見張っている遅い形は、手元の速い機械でも12秒かかる
      （20万個に減らすと1.1秒で、遅い機械の今の形と区別が付かない）ので、個数は減らさない
    */
    ["項目の頭の改行の並び", `<ul><li>${"<br>".repeat(400_000)}あ`, 5],
    ["& の並び", `<p>${"&".repeat(100_000)}</p>`],
  ];
  for (const [name, html, seconds = 1] of heavy) {
    it(`${seconds}秒以内：${name}`, () => {
      const from = performance.now();
      noteHtmlToMarkdown(html);
      expect(performance.now() - from).toBeLessThan(seconds * 1_000);
    });
  }
});

describe("画面へ埋める文字列", () => {
  it("埋める先（テンプレートリテラル）を壊す字を含まない", () => {
    expect(NOTE_HTML_SOURCE).not.toContain("`");
    expect(NOTE_HTML_SOURCE).not.toContain("${");
  });
});
