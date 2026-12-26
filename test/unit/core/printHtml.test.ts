import { describe, expect, test } from "vitest";
import {
  buildPrintHtml,
  describeHeaderFooter,
  emptyHeaderFooter,
  headerFooterUses,
  MARGIN_CONTENTS,
  PRINT_DIALOG_FIGURE,
  PRINT_GOTHIC_FONT_FAMILY,
  PRINT_PRESETS,
  printPreset,
  type HeaderFooter,
  type MarginContent,
  type PrintPreset,
} from "../../../src/core/printHtml";
import { timestampedFileNameCandidates } from "../../../src/core/timestampedFileName";
import type { NotationMode } from "../../../src/core/manuscriptRender";
import {
  SCRIPT_LAYOUT_CSS,
  SCRIPT_LINE_CSS,
  SCRIPT_ROLE_WIDTH,
} from "../../../src/core/scriptLines";
import { PRINT_PAGINATE_SCRIPT } from "../../../src/core/printPaginate";
import { pinHostPlatform } from "../support/osPath";

/**
 * 印刷用HTML（PDF出力のもと）。
 *
 * **PDFは直接作らない。** ブラウザの組版エンジンに縦書き・ルビ・傍点・
 * 禁則を任せ、作者が印刷（Ctrl+P）で「PDFに保存」を選ぶ形にしてある。
 * ここで見るのは、その入口になるHTMLの組み立てだけである
 * （実際の書き出しとブラウザ起動は VS Code API が要るので別）。
 */

function html(
  body: string,
  preset: PrintPreset = "bunko-vertical",
  workTitle = "銀の航路",
  notation: NotationMode = "curly"
): string {
  return buildPrintHtml({
    workTitle,
    episodes: [{ heading: "第1話　夜の駅", body, notation }],
    preset,
  });
}

describe("作者の本文を、そのまま文字として出す", () => {
  test("タグらしきものは、タグにならない", () => {
    // **作者の原稿には何が書かれていてもよい。** HTMLとして読まれると、
    // 本文が消える（表示されない）うえ、組版そのものが壊れる
    const out = html("彼は<b>強い</b>と言った。");

    expect(out).toContain("彼は&lt;b&gt;強い&lt;/b&gt;と言った。");
    expect(out).not.toContain("<b>強い</b>");
  });

  test("アンパサンドも逃がす", () => {
    const out = html("AT&Tの前で待つ。");

    expect(out).toContain("AT&amp;Tの前で待つ。");
  });

  test("ルビの中に書かれた記号も逃がす", () => {
    // 記法の中身だけ素通しになっていると、そこが抜け道になる
    const out = html("{<朝>|あさ}が来た。");

    expect(out).toContain("<ruby>&lt;朝&gt;<rt>あさ</rt></ruby>");
  });

  test("作品名も逃がす", () => {
    const out = html("本文", "bunko-vertical", "<script>alert(1)</script>");

    expect(out).not.toContain("<script>alert");
    expect(out).toContain("&lt;script&gt;");
    // 札としての <script> は、面に割るためにこちらが置いた1つだけ
    expect([...out.matchAll(/<script>/g)]).toHaveLength(1);
  });
});

describe("記法を組む", () => {
  test("ルビは <ruby> になる", () => {
    expect(html("{朝|あさ}の駅")).toContain(
      "<ruby>朝<rt>あさ</rt></ruby>の駅"
    );
  });

  test("傍点は圏点の印になる", () => {
    const out = html("それは{{大事}}だ");

    expect(out).toContain('<span class="emphasis">大事</span>');
    // 圏点はCSSで出す。ゴマ点が日本語の傍点にあたる
    expect(out).toContain("text-emphasis: filled sesame");
    // Chrome系はまだ接頭辞つきの指定を見るので、両方書く
    expect(out).toContain("-webkit-text-emphasis: filled sesame");
  });

  test("読み仮名の無いルビは、本文だけ残す", () => {
    // 書きかけの `{漢字|}` を消さない（原稿を減らさない）
    const out = html("{朝|}が来た");

    expect(out).toContain("朝が来た");
    expect(out).not.toContain("<ruby>");
  });
});

/**
 * `.txt` の話（設計書6.12）。
 *
 * **1つの作品に `.md` と `.txt` が混ざる。** 投稿サイトからDLした話と、
 * こちらで書き足した話が並ぶためで、作品でひとまとめに決めると
 * 片方の記法が生のまま紙に出る。**話ごとに記法を渡す。**
 */
describe("投稿サイトの記法の話も組む", () => {
  function site(body: string): string {
    return html(body, "bunko-vertical", "銀の航路", "site");
  }

  test("縦線ありのルビは <ruby> になる", () => {
    expect(site("｜朝《あさ》の駅")).toContain("<ruby>朝<rt>あさ</rt></ruby>の駅");
  });

  test("縦線なしのルビも組む", () => {
    expect(site("朝《あさ》の駅")).toContain("<ruby>朝<rt>あさ</rt></ruby>の駅");
  });

  test("カクヨムの傍点は圏点の印になる", () => {
    expect(site("それは《《大事》》だ")).toContain(
      '<span class="emphasis">大事</span>'
    );
  });

  test("話ごとに記法が違っても、それぞれの形で組む", () => {
    // **ここを取り違えると、片方の記法が生のまま紙に出る**
    const out = buildPrintHtml({
      workTitle: "銀の航路",
      episodes: [
        { heading: "第1話", body: "｜朝《あさ》。", notation: "site" },
        { heading: "第2話", body: "{夜|よる}。", notation: "curly" },
      ],
      preset: "a5-vertical",
    });

    expect(out).toContain("<ruby>朝<rt>あさ</rt></ruby>");
    expect(out).toContain("<ruby>夜<rt>よる</rt></ruby>");
    // 相手の記法は、そのまま文字として出る（勝手に組まない）
    expect(out).not.toContain("｜朝");
    expect(out).not.toContain("{夜|よる}");
  });

  test("記法を取り違えない", () => {
    // .txt の中の波括弧は平文、.md の中の《》は平文
    expect(site("{朝|あさ}の駅")).toContain("{朝|あさ}の駅");
    expect(html("｜朝《あさ》の駅")).toContain("｜朝《あさ》の駅");
  });
});

describe("紙の形", () => {
  test("扉に作品名が入り、そこで改ページする", () => {
    const out = html("本文");

    expect(out).toContain('<h1 class="cover-title">銀の航路</h1>');
    expect(out).toContain("break-after: page");
  });

  test("話ごとに改ページする", () => {
    const out = buildPrintHtml({
      workTitle: "銀の航路",
      episodes: [
        { heading: "第1話", body: "一。", notation: "curly" },
        { heading: "第2話", body: "二。", notation: "curly" },
      ],
      preset: "a5-vertical",
    });

    expect(out).toContain("break-before: page");
    expect([...out.matchAll(/<section class="episode">/g)]).toHaveLength(2);
    // 縦書きの紙なので、見出しの数字は縦中横で立つ（作者の裁定、2026-10-09）
    expect(out).toContain('<h2 class="episode-heading">第<span class="tcy">1</span>話</h2>');
    expect(out).toContain('<h2 class="episode-heading">第<span class="tcy">2</span>話</h2>');
  });

  test("行が段落になり、空行は段落の空きになる", () => {
    // 日本語の小説は段落のあいだを空けない（字下げで見分ける）。
    // **空行を捨てると場面の切り替わりが消える**ので、空きとして残す
    const out = html("　一行目。\n　二行目。\n\n　場面が変わる。");

    expect(out).toContain("<p>　一行目。</p>");
    expect(out).toContain("<p>　二行目。</p>");
    expect(out).toContain('<p class="gap">　場面が変わる。</p>');
  });

  test("縦書きの版だけ、縦組みになる", () => {
    expect(html("本文", "bunko-vertical")).toContain(
      "writing-mode: vertical-rl"
    );
    expect(html("本文", "a5-vertical")).toContain("writing-mode: vertical-rl");
    expect(html("本文", "a4-horizontal")).not.toContain("writing-mode");
  });

  test("版ごとに紙の大きさが変わる", () => {
    expect(html("本文", "bunko-vertical")).toContain(
      "@page { size: 105mm 148mm;"
    );
    expect(html("本文", "a5-vertical")).toContain("@page { size: 148mm 210mm;");
    expect(html("本文", "a4-horizontal")).toContain(
      "@page { size: 210mm 297mm;"
    );
  });

  test("外のものを一切読み込まない", () => {
    // 書き出したファイルを別のPCへ写しても、同じ組み上がりで開けること。
    // 面に割るスクリプト（0.84.0〜）はファイルの中に埋め込む
    const out = html("本文");

    expect(out).not.toMatch(/<script[^>]*\ssrc=/);
    expect(out).not.toContain("http://");
    expect(out).not.toContain("https://");
    expect(out).not.toContain("<link");
  });

  test("日本語の文書として開く", () => {
    const out = html("本文");

    expect(out).toContain('<html lang="ja">');
    expect(out).toContain('<meta charset="utf-8">');
    expect(out).toContain("<title>銀の航路</title>");
  });
});

/**
 * 印刷に近いプレビュー（設計書6.33.5 の1、0.84.0）。
 *
 * 作者の報告：「ブラウザが開いたときに不安になります」。流し込みの1枚の
 * 紙では、どこで切れるのかも余白も見えなかった。**紙と同じ寸法の面を
 * 並べ、面1つを紙1枚に刷る。**
 */
describe("印刷に近いプレビュー", () => {
  test("面は紙と同じ寸法で、余白の内側に本文を置く", () => {
    const out = html("本文", "bunko-vertical");

    expect(out).toContain("width: 105mm; height: 148mm;");
    expect(out).toMatch(/\.page-body \{[^}]*top: 15mm; right: 15mm; bottom: 15mm; left: 15mm;/);
  });

  test("用紙ごとに面の寸法が変わる", () => {
    expect(html("本文", "a5-vertical")).toContain("width: 148mm; height: 210mm;");
    expect(html("本文", "a4-horizontal")).toContain("width: 210mm; height: 297mm;");
  });

  test("面1つが紙1枚になる（面ごとに改ページ）", () => {
    const out = html("本文");

    expect(out).toMatch(/\.page \{[^}]*break-after: page; page-break-after: always;/);
    // 最後の面のあとに白紙を出さない
    expect(out).toContain(".page:last-child { break-after: auto; page-break-after: auto; }");
  });

  test("面を並べる場所と、面に割るスクリプトがある", () => {
    const out = html("本文");

    expect(out).toContain('<div id="print-pages"></div>');
    expect(out).toContain('<div class="sheet" id="print-source">');
    expect(out).toContain(PRINT_PAGINATE_SCRIPT);
    // スクリプトは本文のあと（先に置くと、割る相手がまだ無い）
    expect(out.indexOf("<script>")).toBeGreaterThan(out.indexOf('id="print-source"'));
  });

  test("縦書きかどうかをスクリプトへ伝える", () => {
    expect(html("本文", "bunko-vertical")).toContain('<body data-vertical="1" ');
    expect(html("本文", "a4-horizontal")).toContain('<body data-vertical="0" ');
  });

  test("縦書きでも、面そのものは上から下へ並ぶ（縦に組むのは面の中だけ）", () => {
    const out = html("本文", "bunko-vertical");

    expect(out).not.toContain("html, body { writing-mode: vertical-rl; }");
    expect(out).toContain(".page-body { writing-mode: vertical-rl; }");
  });

  test("面に割れたら、流し込みの本文は隠す", () => {
    expect(html("本文")).toContain(
      ".paginating #print-source, .paginated #print-source { display: none; }"
    );
  });

  test("画面の上に、印刷のしかたの案内帯を出す", () => {
    // キーの書き方は動いている OS で変わる。ここは Windows の書き方（Ctrl+P）で見る
    const restore = pinHostPlatform("win32");
    let out: string;
    try {
      out = html("本文");
    } finally {
      restore();
    }

    expect(out).toContain('<div class="print-guide">');
    expect(out).toContain("Ctrl+P");
    expect(out).toContain("「PDF に保存」");
    // ブラウザが刷る URL と日付が「不安」の一因。外させる
    expect(out).toContain("「ヘッダーとフッター」のチェックを外してください");
    expect(out).toContain('<span id="print-page-count">');
  });

  test("案内帯は紙に刷らない", () => {
    expect(html("本文")).toMatch(/@media print \{[^@]*\.print-guide \{ display: none; \}/);
  });

  /**
   * 印刷の画面のどこを触るかの図（作者の声 2026-10-17「メニューが独特でわかりにくい。
   * ビジュアルでわかりやすくして」）。帯の中に、印刷の画面を模した図を描く。
   */
  describe("印刷の画面の図", () => {
    /** 案内帯（`<div class="print-guide">` から閉じるまで）だけを切り出す */
    function guideOf(out: string): string {
      const start = out.indexOf('<div class="print-guide">');
      const end = out.indexOf('<div class="sheet"', start);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      return out.slice(start, end);
    }

    test("帯の中に図があり、既定で開いている", () => {
      const guide = guideOf(html("本文"));

      expect(guide).toContain(PRINT_DIALOG_FIGURE);
      expect(PRINT_DIALOG_FIGURE).toMatch(/<details class="print-figure" open>/);
      expect(PRINT_DIALOG_FIGURE).toContain("<summary>");
    });

    test("右の設定の列は、送信先 → ページ → 詳細設定 → オプションの順に並ぶ", () => {
      const order = ["送信先", "ページ", "詳細設定", "オプション", "ヘッダーとフッター", "背景のグラフィック"].map(
        (label) => PRINT_DIALOG_FIGURE.indexOf(label)
      );

      order.forEach((index) => expect(index).toBeGreaterThanOrEqual(0));
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    test("触る所に番号の印が付く（送信先・詳細設定・ヘッダーとフッター・保存）", () => {
      for (const mark of ["①", "②", "③", "④"]) {
        expect(PRINT_DIALOG_FIGURE).toContain(`<span class="pf-mark">${mark}</span>`);
      }
      expect(PRINT_DIALOG_FIGURE).toContain("PDF に保存");
      // ヘッダーとフッターはチェックを外した姿で描く
      expect(PRINT_DIALOG_FIGURE).toMatch(/pf-check[^"]*"[^>]*>☐<\/span>\s*ヘッダーとフッター/);
    });

    test("画面の並びや名前がブラウザと版で違いうることを、帯の文に添える", () => {
      expect(guideOf(html("本文"))).toContain("ブラウザの種類やバージョンによって");
    });

    test("図も紙には刷らない（帯ごと隠す）", () => {
      const out = html("本文");

      expect(out.indexOf('<details class="print-figure"')).toBeGreaterThan(out.indexOf('<div class="print-guide">'));
      expect(out).toMatch(/@media print \{[^@]*\.print-guide \{ display: none; \}/);
    });

    test("図は外のものを読み込まない（画像も書体も、ファイル1枚で完結）", () => {
      const out = html("本文");

      expect(PRINT_DIALOG_FIGURE).not.toContain("<img");
      expect(PRINT_DIALOG_FIGURE).not.toContain("<svg");
      expect(out).not.toMatch(/url\(/);
      expect(out).not.toContain("@import");
      expect(out).not.toContain("http://");
      expect(out).not.toContain("https://");
    });
  });

  test("案内帯に紙の大きさを出す（印刷の画面と突き合わせられるように）", () => {
    expect(html("本文", "bunko-vertical")).toContain("文庫サイズ・縦書き（105mm × 148mm）");
  });

  test("流し込みの扉と話の改ページは、面に割れなかったときのためだけに残す", () => {
    // 面の中へ写した札に改ページの指定が付いていると、面の途中で紙が切れる
    const out = html("本文");

    expect(out).toContain("#print-source .cover { break-after: page;");
    expect(out).toContain("#print-source .episode { break-before: page;");
  });
});

/**
 * ヘッダーとフッター（設計書6.33.5 の2、0.84.1）。
 *
 * 上下の余白に何を刷るかを、題名・話の見出し・作者名・ページ番号・なし
 * から選ぶ。既定は紙ごとに持つ。中身を入れるのは面に割るスクリプトで、
 * ここは「どれを選んだか」と材料（題名・作者名）を渡すところまで。
 */
describe("ヘッダーとフッター", () => {
  function withMargins(
    headerFooter?: HeaderFooter,
    author?: string,
    preset: PrintPreset = "bunko-vertical"
  ): string {
    return buildPrintHtml({
      workTitle: "銀の航路",
      episodes: [{ heading: "第1話", body: "本文", notation: "curly" }],
      preset,
      headerFooter,
      author,
    });
  }

  /** 全ページ同じ置き方で、ヘッダーとフッターの中央に1つずつ */
  function centered(top: MarginContent, bottom: MarginContent): HeaderFooter {
    const margins = emptyHeaderFooter();
    for (const side of [margins.odd, margins.even]) {
      side.top.center = top;
      side.bottom.center = bottom;
    }
    return margins;
  }

  /** body の data-margins を読み戻す（スクリプトが getAttribute で読むのと同じ形） */
  function marginsOf(out: string): unknown {
    const raw = /data-margins="([^"]*)"/.exec(out)?.[1] ?? "";
    return JSON.parse(raw.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  }

  test("選べる中身は5つ", () => {
    expect(MARGIN_CONTENTS.map((item) => item.label)).toEqual([
      "題名",
      "話の見出し",
      "作者名",
      "ページ番号",
      "なし",
    ]);
  });

  /**
   * 読む紙の既定（作者の裁定、2026-10-17）：奇数ページはページ番号をヘッダーの右、
   * 偶数ページはヘッダーの左。章（話）の題はヘッダーの中央。それ以外は刷らない
   */
  test("既定は3つの紙とも、奇数はヘッダー右・偶数はヘッダー左にページ番号、中央に話の見出し", () => {
    const none = { left: "none", center: "none", right: "none" };
    for (const preset of PRINT_PRESETS) {
      expect(printPreset(preset.id).headerFooter).toEqual({
        odd: { top: { left: "none", center: "episode", right: "page" }, bottom: none },
        even: { top: { left: "page", center: "episode", right: "none" }, bottom: none },
      });
    }
  });

  test("選ばなければ、紙の既定をスクリプトへ伝える", () => {
    expect(marginsOf(withMargins())).toEqual(printPreset("bunko-vertical").headerFooter);
    expect(marginsOf(withMargins(undefined, undefined, "a4-horizontal"))).toEqual(
      printPreset("a4-horizontal").headerFooter
    );
    // 前の形（data-head・data-foot）は出さない
    expect(withMargins()).not.toContain("data-head=");
  });

  test("選んだものを、奇数・偶数の枠ごとに伝える", () => {
    const margins = emptyHeaderFooter();
    margins.odd.bottom.right = "author";
    margins.even.bottom.left = "title";
    expect(marginsOf(withMargins(margins, "山田"))).toEqual(margins);
  });

  test("題名と作者名は、逃がしてから渡す", () => {
    const out = withMargins(centered("author", "title"), '"><script>');

    expect(out).toContain('data-title="銀の航路"');
    expect(out).toContain('data-author="&quot;&gt;&lt;script&gt;"');
    expect([...out.matchAll(/<script>/g)]).toHaveLength(1);
  });

  test("作者名が無ければ空で渡す（上下に何も出ない）", () => {
    expect(withMargins(centered("author", "page"))).toContain('data-author=""');
  });

  test("案内帯に、上下の余白に何が刷られるかを出す", () => {
    expect(withMargins()).toContain(
      "上下の余白：奇数ページ：ヘッダー中央に話の見出し・ヘッダー右にページ番号／偶数ページ：ヘッダー左にページ番号・ヘッダー中央に話の見出し"
    );
    expect(withMargins(centered("none", "none"))).toContain("上下の余白：奇数・偶数ページとも：なし");
  });

  test("置き方を文にする：奇数と偶数が同じなら1つにまとめる", () => {
    expect(describeHeaderFooter(centered("title", "page"))).toBe(
      "奇数・偶数ページとも：ヘッダー中央に題名・フッター中央にページ番号"
    );
  });

  test("ヘッダーとフッターは、左・中央・右の3つの枠を格子で並べる（中央が紙の真ん中からずれない）", () => {
    const out = withMargins();
    expect(out).toContain("grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);");
    expect(out).toContain(".margin-right { text-align: right; }");
  });

  test("作者名を置いたかを、12の枠すべてから探す", () => {
    const margins = emptyHeaderFooter();
    expect(headerFooterUses(margins, "author")).toBe(false);
    margins.even.bottom.right = "author";
    expect(headerFooterUses(margins, "author")).toBe(true);
  });
});

describe("選べる版", () => {
  test("3つあり、名前で選べる", () => {
    expect(PRINT_PRESETS.map((preset) => preset.label)).toEqual([
      "文庫サイズ・縦書き",
      "A5・縦書き",
      "A4・横書き",
    ]);
  });

  test("知らない版を渡されたら、黙って別の紙を作らない", () => {
    expect(() => printPreset("a3-vertical" as PrintPreset)).toThrow();
  });
});

describe("書き出し先の名前", () => {
  const AT = new Date(2026, 7, 28, 2, 49, 17);

  test("はじめの候補は、分までの名前", () => {
    expect(timestampedFileNameCandidates("印刷用", AT, ".html")[0]).toBe(
      "印刷用 2026-08-28 0249.html"
    );
  });

  test("ぶつかったときの候補は、秒つき・連番の順", () => {
    // **既存ファイルは上書きできない**（`atomicWrite.ts` の設計）。
    // 同じ分に2回書き出しても、どちらも残る
    expect(timestampedFileNameCandidates("印刷用", AT, ".html", 4)).toEqual([
      "印刷用 2026-08-28 0249.html",
      "印刷用 2026-08-28 024917.html",
      "印刷用 2026-08-28 024917-2.html",
      "印刷用 2026-08-28 024917-3.html",
    ]);
  });

  test("候補どうしが重ならない", () => {
    const names = timestampedFileNameCandidates("印刷用", AT, ".html", 20);

    expect(new Set(names).size).toBe(names.length);
  });
});

/**
 * 脚本の組版（設計書6.70）。
 *
 * **紙と画面で組み方を分けない。** 印を付ける規則（`core/scriptLines.ts`）も
 * 組み方の指定（`SCRIPT_LINE_CSS`）も1か所にあり、原稿エディタと
 * ここが同じものを埋め込む。
 */
describe("脚本の組版", () => {
  /** 柱・ト書き・セリフが1つずつ並んだ、雛形そのままの本文 */
  const SCRIPT_BODY = ["○駅前・夜", "", "　太郎、ドアを開ける。", "", "太郎「行こう」"].join(
    "\n"
  );

  function scriptHtml(body = SCRIPT_BODY): string {
    return buildPrintHtml({
      workTitle: "夜の駅",
      episodes: [{ heading: "第1話", body, notation: "curly" }],
      preset: "bunko-vertical",
      kind: "script",
    });
  }

  test("行の種別が class として付く", () => {
    const out = scriptHtml();

    expect(out).toContain('<p class="script-hashira">○駅前・夜</p>');
    expect(out).toContain('class="gap script-togaki"');
    expect(out).toContain('class="gap script-serifu script-named"');
  });

  /**
   * 人物名の欄（作者の裁定、2026-10-17。公募の納品用と同じ幅 5字）。人物名を span で包み、
   * 行の頭の空き（欄5字＋下げ幅1字）へ浮かせて欄の幅に固定する。「「」はどの台詞でも
   * 欄の次（1行目だけ1字戻す）、台詞の続きは1字目の下
   */
  test("台詞は人物名を決まった幅の欄に入れ、「「」を欄の次にそろえる", () => {
    const out = scriptHtml("太郎「行こう」");

    expect(out).toContain(
      '<p class="script-serifu script-named"><span class="script-role">太郎</span>「行こう」</p>'
    );
    expect(out).toContain(
      ".script-serifu.script-named { display: flow-root; padding-inline-start: 6em; text-indent: -1em; }"
    );
    expect(out).toContain(
      `.script-named .script-role { float: inline-start; inline-size: ${SCRIPT_ROLE_WIDTH}em; margin-inline-start: -6em; text-indent: 0; overflow-wrap: anywhere; }`
    );
  });

  test("欄より長い人物名も同じ欄に入れる（欄の中で折り返す。「「」の位置は変わらない）", () => {
    const out = scriptHtml("密倉家の会長「来たか」");

    expect(out).toContain(
      '<p class="script-serifu script-named"><span class="script-role">密倉家の会長</span>「来たか」</p>'
    );
  });

  test("面をまたいだ台詞の続きは1字戻さない（続きの指定が後に来る）", () => {
    const css = SCRIPT_LAYOUT_CSS;
    expect(css.indexOf(".script-serifu.cont { text-indent: 0; }")).toBeGreaterThan(
      css.indexOf(".script-serifu.script-named {")
    );
  });

  test("書体：ト書きと柱はゴシック、台詞は明朝のまま。面をまたいだ台詞の続きはぶら下げの位置から", () => {
    const out = scriptHtml();

    expect(out).toContain(`.script-hashira, .script-togaki { font-family: ${PRINT_GOTHIC_FONT_FAMILY}; }`);
    expect(out).toContain(".script-serifu.cont { text-indent: 0; }");
    expect(out).toContain(SCRIPT_LAYOUT_CSS);
  });

  /**
   * 漫画の原作にも台本と同じ組み方を当てる（作者の裁定、2026-10-17）。台詞は人物名の欄、
   * 絵の説明（ト書き）はゴシック。ページ（■）・コマ（□）の行は台本の柱と同じゴシックで、
   * 「「」を含んでいても台詞の欄は作らない
   */
  test("漫画の原作も、台詞を人物名の欄に入れ、ページ・コマ・絵の説明をゴシックにする", () => {
    const out = buildPrintHtml({
      workTitle: "夜の駅",
      episodes: [
        {
          heading: "第1話",
          // コマに数字を書かない（縦書きの紙では半角数字が縦中横の span に包まれる）
          body: ["■一ページ", "□一コマ「看板の文字」", "　教室の全景。", "太郎「行こう」"].join("\n"),
          notation: "curly",
        },
      ],
      preset: "bunko-vertical",
      kind: "manga",
    });

    expect(out).toContain(
      '<p class="script-serifu script-named"><span class="script-role">太郎</span>「行こう」</p>'
    );
    expect(out).toContain('<p class="manga-panel">□一コマ「看板の文字」</p>');
    expect(out).toContain('<p class="script-togaki">　教室の全景。</p>');
    expect(out).toContain(SCRIPT_LAYOUT_CSS);
    expect(out).toContain(`.manga-page, .manga-panel { font-family: ${PRINT_GOTHIC_FONT_FAMILY}; }`);
  });

  test("ページ・コマのゴシックは、台本の紙には入らない", () => {
    expect(scriptHtml()).not.toContain(".manga-page, .manga-panel { font-family");
  });

  test("どれにも当たらない行には、印を付けない", () => {
    const out = scriptHtml("太郎は駅へ向かった。");

    expect(out).toContain("<p>太郎は駅へ向かった。</p>");
    // 本文の側に印が無いこと（組み方の指定は head にあるので、そちらは見ない）
    expect(out.slice(out.indexOf("<body"))).not.toContain("script-");
  });

  test("組み方の指定は、写しではなく core/scriptLines.ts のものが入る", () => {
    expect(scriptHtml()).toContain(SCRIPT_LINE_CSS);
  });

  test("ルビは脚本でも今までどおり組まれる", () => {
    const out = scriptHtml("{太郎|たろう}「行こう」");

    expect(out).toContain('<p class="script-serifu script-named">');
    expect(out).toContain("<ruby>太郎<rt>たろう</rt></ruby>");
  });

  /** **脚本以外の紙は1バイトも変わらない**（タイプを渡さないときと同じ） */
  test("脚本でなければ、これまでと同じHTML", () => {
    const plain = buildPrintHtml({
      workTitle: "夜の駅",
      episodes: [{ heading: "第1話", body: SCRIPT_BODY, notation: "curly" }],
      preset: "bunko-vertical",
    });
    const asLong = buildPrintHtml({
      workTitle: "夜の駅",
      episodes: [{ heading: "第1話", body: SCRIPT_BODY, notation: "curly" }],
      preset: "bunko-vertical",
      kind: "novel",
    });

    expect(asLong).toBe(plain);
    expect(plain).not.toContain("script-");
    expect(plain).not.toContain(SCRIPT_LINE_CSS);
  });
});

/**
 * 読む紙の禁則（作者の裁定、2026-10-09）。面の中の折り返しはブラウザに
 * 任せているので、小さい仮名・長音を行頭に置かない厳しい決まりを指定する
 * （面の切れ目は `printPaginate.ts` が同じ決まりで割る）。
 */
describe("読む紙の禁則", () => {
  test("どの版でも、ブラウザの折り返しを厳しい禁則にする", () => {
    for (const preset of PRINT_PRESETS) {
      expect(html("本文", preset.id)).toContain("line-break: strict;");
    }
  });
});

/**
 * 読む紙の縦中横（作者の裁定、2026-10-09）。規則は原稿エディター・公募の升目と
 * 同じ `tateChuYoko.ts` の `tcyRuns`。縦書きの紙だけで、横書きでは何もしない。
 */
describe("読む紙の縦中横", () => {
  /** 本文の側だけ（題の属性や head の指定を除く） */
  function sourceOf(out: string): string {
    return out.slice(out.indexOf('<div class="sheet" id="print-source">'));
  }

  test("縦書きでは、半角数字1〜2字を立てる", () => {
    const out = sourceOf(html("3月5日の12時"));
    expect(out).toContain(
      '<span class="tcy">3</span>月<span class="tcy">5</span>日の<span class="tcy">12</span>時'
    );
  });

  test("3字以上は寝たまま", () => {
    expect(sourceOf(html("2026年"))).toContain("<p>2026年</p>");
  });

  test("横書きの紙では何もしない（見出しも）", () => {
    const out = html("3月5日", "a4-horizontal");
    expect(out).toContain("<p>3月5日</p>");
    expect(out).toContain('<h2 class="episode-heading">第1話　夜の駅</h2>');
    expect(out).not.toContain('class="tcy"');
    expect(out).not.toContain('class="emphasis tcy"');
  });

  test("縦書きの紙だけ、縦中横の指定が入る", () => {
    expect(html("本文", "bunko-vertical")).toContain("text-combine-upright: all");
    expect(html("本文", "a4-horizontal")).not.toContain("text-combine-upright");
  });

  test("逃がした記号（&amp; &lt;）の中を割らない", () => {
    const out = sourceOf(html("A&B と <12> と &12"));
    expect(out).toContain("&amp;");
    expect(out).toContain("&lt;");
    expect(out).not.toMatch(/&(?:amp|lt|gt);?<span/);
    // 半角の記号に挟まれた数字は、規則どおり寝たまま
    expect(out).not.toContain('<span class="tcy">12</span>');
  });

  test("ルビの中は割らない", () => {
    const out = sourceOf(html("{12|じゅうに}時"));
    // 読みのほうが長いので、数字の後ろに空きが付く（設計書6.33.7）
    expect(out).toContain(
      '<ruby><span style="margin-inline-end:1em">12</span><rt>じゅうに</rt></ruby>時'
    );
  });

  test("傍点の中の数字も立てる（傍点は付いたまま）", () => {
    const out = sourceOf(html("{{第3}}話"));
    expect(out).toContain(
      '<span class="emphasis">第</span><span class="emphasis tcy">3</span>話'
    );
  });

  test("話の見出しの数字も立てる（題名の属性には入れない）", () => {
    const out = buildPrintHtml({
      workTitle: "第2部",
      episodes: [{ heading: "第1話　夜の駅", body: "本文", notation: "curly" }],
      preset: "bunko-vertical",
    });
    expect(out).toContain('<h2 class="episode-heading">第<span class="tcy">1</span>話　夜の駅</h2>');
    expect(out).toContain('<h1 class="cover-title">第<span class="tcy">2</span>部</h1>');
    expect(out).toContain('data-title="第2部"');
    expect(out).toContain("<title>第2部</title>");
  });
});
