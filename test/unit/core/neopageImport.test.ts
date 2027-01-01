import { describe, expect, test } from "vitest";
import {
  buildNeopageImportText,
  countNeopageChars,
  NEOPAGE_EPISODE_CHAR_LIMIT,
  NEOPAGE_EPISODE_MARKER,
  neopageEpisodeTitle,
  overLimitEpisodes,
  toNeopageEpisode,
  type NeopageSourceEpisode,
} from "../../../src/core/neopageImport";
import { escapeNeopageParenRuby } from "../../../src/core/neopageParenRuby";

/**
 * ネオページの一括インポート用 txt（設計書6.68.9）。
 *
 * 丸括弧の逃がしは**見逃し（逃がすべきを逃がさない）と誤検出（逃がさなくてよいものに
 * `|` を置く）の両方**を表で見る。片方だけだと、何もしない実装か、全部に置く実装が満点になる。
 */
describe("escapeNeopageParenRuby：逃がすもの（見逃しを見る）", () => {
  test.each([
    ["花子（はなこ）", "花子|（はなこ）"],
    ["花子(はなこ)", "花子|(はなこ)"],
    ["花子（ヒロイン）", "花子|（ヒロイン）"],
    ["花子（ハナコ・ヤマダ）", "花子|（ハナコ・ヤマダ）"],
    ["王女（プリンセス）", "王女|（プリンセス）"],
    ["佐々木（ささき）", "佐々木|（ささき）"],
    ["東京（とうきょう）タワー", "東京|（とうきょう）タワー"],
    ["彼は花子（はなこ）と太郎（たろう）を呼んだ。", "彼は花子|（はなこ）と太郎|（たろう）を呼んだ。"],
    ["花子（ﾊﾅｺ）", "花子|（ﾊﾅｺ）"],
    ["名前（ルー）", "名前|（ルー）"],
  ])("%s → %s", (input, expected) => {
    expect(escapeNeopageParenRuby(input)).toBe(expected);
  });
});

describe("escapeNeopageParenRuby：逃がさないもの（誤検出を見る）", () => {
  test.each([
    ["花子（20）", "中が数字"],
    ["（笑）", "行の頭"],
    ["すごい（笑）", "直前がひらがな"],
    ["終わり。（ここは小声で）", "直前が句点"],
    ["カタカナ（かな）", "直前がカタカナ"],
    ["Alice（ありす）", "直前が英字"],
    ["花子（はなこ、二十歳）", "中に読点と漢字"],
    ["花子（花の子）", "中に漢字"],
    ["花子（）", "空の括弧"],
    ["花子（はなこ)", "全角と半角が混ざった組"],
    ["花子（はなこ", "閉じていない"],
    ["花子|（はなこ）", "すでに半角の縦線"],
    ["花子｜（はなこ）", "すでに全角の縦線"],
    ["｜花子（はなこ）", "作者が縦線で書いた丸括弧のルビ"],
    ["|花子(はなこ)", "作者が半角の縦線で書いた丸括弧のルビ"],
    ["｜あの人《花子（はなこ）》", "ルビの読みの中"],
    ["《《花子（はなこ）》》", "傍点の中"],
    ["｜花子《はなこ》（ひろいん）", "直前がルビの閉じ"],
    ["花子《はなこ》", "丸括弧が無い"],
  ])("%s（%s）は変えない", (input) => {
    expect(escapeNeopageParenRuby(input)).toBe(input);
  });

  test("閉じ忘れの《は次の行まで逃がしを止めない", () => {
    expect(escapeNeopageParenRuby("《閉じない\n花子（はなこ）")).toBe("《閉じない\n花子|（はなこ）");
  });

  test("二度通しても縦線は二重にならない", () => {
    const once = escapeNeopageParenRuby("花子（はなこ）");
    expect(escapeNeopageParenRuby(once)).toBe(once);
  });
});

describe("neopageEpisodeTitle：題の行を空にしない", () => {
  test("題があれば題", () => {
    expect(neopageEpisodeTitle({ title: "出会い", numberLabel: "第1話", heading: "第1話　出会い" })).toBe("出会い");
  });
  test("題が無ければ話数", () => {
    expect(neopageEpisodeTitle({ title: null, numberLabel: "第3話", heading: "第3話" })).toBe("第3話");
  });
  test("話数も無ければ見出し", () => {
    expect(neopageEpisodeTitle({ title: "  ", numberLabel: "", heading: "全話.txtの2番目" })).toBe("全話.txtの2番目");
  });
  test("改行は1行にまとめる", () => {
    expect(neopageEpisodeTitle({ title: "上\n下", numberLabel: "", heading: "" })).toBe("上 下");
  });
});

function source(body: string, title: string | null = "題"): NeopageSourceEpisode {
  return { title, numberLabel: "第1話", heading: "第1話　題", body, fileName: "001.md" };
}

describe("toNeopageEpisode：カクヨム向けと同じ変換＋丸括弧の逃がし", () => {
  test(".md の波かっこの記法をネオページの書き方へ", () => {
    const episode = toNeopageEpisode(source("{王女|おうじょ}は{{本当に}}ツンデレだ。"));
    expect(episode?.body).toBe("｜王女《おうじょ》は《《本当に》》ツンデレだ。");
  });

  test(".txt のサイト記法はそのまま", () => {
    const episode = toNeopageEpisode(source("｜王女《おうじょ》は《《本当に》》ツンデレだ。"));
    expect(episode?.body).toBe("｜王女《おうじょ》は《《本当に》》ツンデレだ。");
  });

  test("シーンメモの行は落とす", () => {
    const episode = toNeopageEpisode(source("一行目\n// メモ　あとで直す\n二行目"));
    expect(episode?.body).toBe("一行目\n二行目");
  });

  test("記法を直したあとの丸括弧を逃がす", () => {
    const episode = toNeopageEpisode(source("{花子|はなこ}は花子（ヒロイン）。"));
    expect(episode?.body).toBe("｜花子《はなこ》は花子|（ヒロイン）。");
  });

  test("前後の空行は落とし、中の空行と字下げは残す", () => {
    const episode = toNeopageEpisode(source("\r\n\r\n　一段落。\r\n\r\n　二段落。\r\n\r\n"));
    expect(episode?.body).toBe("　一段落。\n\n　二段落。");
  });

  test("メモだけの話は null", () => {
    expect(toNeopageEpisode(source("// メモ\n\n"))).toBeNull();
  });
});

describe("countNeopageChars・overLimitEpisodes", () => {
  test("改行は数えず、サロゲートペアは1字", () => {
    expect(countNeopageChars("あい\r\nう\n𠮟")).toBe(4);
  });

  test("上限ちょうどは通し、1字超えたら名指しする", () => {
    const at = toNeopageEpisode(source("あ".repeat(NEOPAGE_EPISODE_CHAR_LIMIT)));
    const over = toNeopageEpisode({ ...source("あ".repeat(NEOPAGE_EPISODE_CHAR_LIMIT + 1)), fileName: "002.md" });
    expect(at && over).toBeTruthy();
    if (!at || !over) return;
    expect(overLimitEpisodes([at, over]).map((episode) => [episode.fileName, episode.chars])).toEqual([
      ["002.md", NEOPAGE_EPISODE_CHAR_LIMIT + 1],
    ]);
  });
});

describe("buildNeopageImportText：1つのファイルの形", () => {
  test("話ごとに印・題・本文、話の間は空行1つ、改行は CRLF", () => {
    const first = toNeopageEpisode(source("一話の本文。\n二行目。", "出会い"));
    const second = toNeopageEpisode(source("二話の本文。", null));
    if (!first || !second) throw new Error("作り物の本文が空");
    const text = buildNeopageImportText([first, second]);
    expect(text).toBe(
      [
        NEOPAGE_EPISODE_MARKER,
        "出会い",
        "一話の本文。",
        "二行目。",
        "",
        NEOPAGE_EPISODE_MARKER,
        "第1話",
        "二話の本文。",
        "",
      ].join("\r\n")
    );
  });

  test("CRLF の原稿から作っても \\r\\r\\n にならない・BOM が無い", () => {
    const episode = toNeopageEpisode(source("一行目\r\n二行目\r\n"));
    if (!episode) throw new Error("作り物の本文が空");
    const text = buildNeopageImportText([episode]);
    expect(text).not.toContain("\r\r");
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
    expect(text.startsWith(NEOPAGE_EPISODE_MARKER)).toBe(true);
  });
});
