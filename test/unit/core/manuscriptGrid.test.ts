import { describe, expect, test } from "vitest";
import {
  breakIntoLines,
  gridGeometry,
  layoutGrid,
  lineWidth,
  unitsOfLine,
  type GridLine,
  type GridOptions,
  type GridUnit,
} from "../../../src/core/manuscriptGrid";
import { SCRIPT_ROLE_WIDTH, SCRIPT_SPEECH_HANG } from "../../../src/core/scriptLines";

/**
 * 公募の納品用の組版（設計書6.33.5 の3）。
 *
 * **1ページの行数と1行の字数を、指定どおりに収める。** CSS だけでは
 * 揃わない（約物・ルビ・縦中横で字の幅が変わる）ので、行はコードで割る。
 * ここで見るのは、その行割り・禁則・ページ割り・寸法である。
 */

const V40: GridOptions = { columns: 40, rows: 40, hanging: true, vertical: true };

function opts(columns: number, hanging = true, vertical = true): GridOptions {
  return { columns, rows: 20, hanging, vertical };
}

/** 1行を部品にして、指定の字数で割る */
function lines(text: string, options: GridOptions): GridLine[] {
  return breakIntoLines(unitsOfLine(text, "curly", options.vertical), options);
}

/** 行の中身を文字列で（ルビは親文字、ぶら下げは「|」のあと） */
function show(line: GridLine): string {
  const body = line.units.map((unit) => unit.text).join("");
  return line.hang ? `${body}|${line.hang.text}` : body;
}

function allText(result: GridLine[]): string {
  return result.map((line) => line.units.map((u) => u.text).join("") + (line.hang?.text ?? "")).join("");
}

describe("字数どおりに行を割る", () => {
  test("20字ずつに割れる", () => {
    const text = "あ".repeat(45);
    const result = lines(text, opts(20));

    expect(result.map((line) => lineWidth(line))).toEqual([20, 20, 5]);
  });

  test("字を落とさない・足さない", () => {
    const text = "　朝の駅は、まだ眠っているようだった。「待って」と言いかけて、僕は口を閉じた。".repeat(7);
    const result = lines(text, opts(20));

    expect(allText(result)).toBe(text);
  });

  test("どの行も指定の字数を超えない（ぶら下げは枠の外に出る1字だけ）", () => {
    const text = "「ねえ、覚えてる？」。「うん」、と彼女は言った。……そっと傘を開く。".repeat(30);
    for (const columns of [20, 40]) {
      for (const hanging of [true, false]) {
        for (const line of lines(text, opts(columns, hanging))) {
          expect(lineWidth(line)).toBeLessThanOrEqual(columns);
          if (!hanging) expect(line.hang).toBeUndefined();
        }
      }
    }
  });

  test("空の段落は、空の1行になる", () => {
    expect(lines("", opts(20))).toEqual([{ units: [] }]);
  });
});

/** 受付 T0101：「え゙」の濁点（U+3099）が別のマスになり、字数と行がずれていた */
describe("前の字に重なる字", () => {
  const E = "え\u3099";

  test.each([true, false])("濁点は前の字と同じマスに入り、字数に数えない（縦書き=%s）", (vertical) => {
    const result = lines(E.repeat(25), opts(20, true, vertical));
    expect(result.map(lineWidth)).toEqual([20, 5]);
    expect(result[0].units.every((unit) => unit.text === E)).toBe(true);
    expect(allText(result)).toBe(E.repeat(25));
  });

  test("異体字の印・半角の字・縦中横に付いた物も、前の字と同じマス", () => {
    const kudzu = "葛\u{E0100}";
    expect(unitsOfLine(`${kudzu}城`, "curly", true).map((unit) => unit.text)).toEqual([kudzu, "城"]);
    expect(unitsOfLine("12\u0301月", "curly", true).map((unit) => [unit.kind, unit.text])).toEqual([["tcy", "12\u0301"], ["char", "月"]]);
    expect(unitsOfLine("e\u0301ab", "curly", false).map((unit) => [unit.kind, unit.text])).toEqual([["half", "e\u0301a"], ["half", "b"]]);
  });

  test("ルビの親文字と傍点でも、マスの数は重なる字を数えない", () => {
    const [ruby] = unitsOfLine(`{あ${E}|よみ}`, "curly", true);
    expect(ruby.width).toBe(2);
    const wide = lines(`{${E.repeat(6)}|${E.repeat(6)}}`, opts(5));
    expect(wide.map(lineWidth)).toEqual([5, 1]);
    expect(wide.map((line) => line.units[0].reading)).toEqual([E.repeat(5), E]);
    expect(unitsOfLine(`{{${E}い}}`, "curly", true)).toEqual([
      { kind: "char", text: E, width: 1, emphasis: true },
      { kind: "char", text: "い", width: 1, emphasis: true },
    ]);
  });

  test("行頭の禁則と句読点のぶら下げは、今までどおり", () => {
    expect(lines(`${E.repeat(5)}。い`, opts(5)).map(show)).toEqual([`${E.repeat(5)}|。`, "い"]);
  });
});

describe("禁則", () => {
  const nineteen = "あ".repeat(19);

  test("行頭に句読点が来るとき、ぶら下げありなら行末の外へ出す", () => {
    const result = lines(`${nineteen}い。う`, opts(20, true));

    expect(show(result[0])).toBe(`${nineteen}い|。`);
    expect(show(result[1])).toBe("う");
  });

  test("ぶら下げなしなら、前の字ごと次の行へ送る（追い出し）", () => {
    const result = lines(`${nineteen}い。う`, opts(20, false));

    expect(show(result[0])).toBe(nineteen);
    expect(show(result[1])).toBe("い。う");
  });

  test("閉じ括弧はぶら下げず、前の字ごと送る", () => {
    const result = lines(`${nineteen}い」う`, opts(20, true));

    expect(show(result[0])).toBe(nineteen);
    expect(show(result[1])).toBe("い」う");
  });

  test("「。」」のように句読点の後ろに閉じ括弧が続くときは、ぶら下げずに送る", () => {
    // 「。」をぶら下げると、次の行が「」」から始まってしまう
    const result = lines(`${nineteen}い。」う`, opts(20, true));

    expect(show(result[0])).toBe(nineteen);
    expect(show(result[1])).toBe("い。」う");
  });

  test("閉じ括弧の連続は、続くぶんだけさかのぼる", () => {
    const result = lines(`${"あ".repeat(18)}いう」』え`, opts(20, false));

    // 「」」も「』」も行頭に置けないので、その前の「う」ごと次の行へ送る
    expect(show(result[0])).toBe(`${"あ".repeat(18)}い`);
    expect(show(result[1])).toBe("う」』え");
  });

  test("行末に開き括弧が来るときは、括弧を次の行へ送る", () => {
    const result = lines(`${nineteen}「いう」`, opts(20, true));

    expect(show(result[0])).toBe(nineteen);
    expect(show(result[1])).toBe("「いう」");
  });

  test("小さい仮名と長音は行頭に来てよい（原稿用紙の書き方）", () => {
    const result = lines(`${"あ".repeat(20)}っー`, opts(20, true));

    expect(show(result[0])).toBe("あ".repeat(20));
    expect(show(result[1])).toBe("っー");
  });

  test("直しきれない並びは、禁則を破っても先へ進む（止まらない）", () => {
    const text = "」".repeat(50);
    const result = lines(text, opts(20, false));

    expect(allText(result)).toBe(text);
    for (const line of result) expect(lineWidth(line)).toBeLessThanOrEqual(20);
  });
});

describe("ルビのかたまり", () => {
  test("ルビは親文字の数だけマスを取り、途中で割らない", () => {
    // 19字のあとに3字のルビ → 丸ごと次の行へ
    const result = lines(`${"あ".repeat(19)}{改札口|かいさつぐち}です`, opts(20));

    expect(show(result[0])).toBe("あ".repeat(19));
    expect(result[1].units[0]).toMatchObject({ kind: "ruby", text: "改札口", reading: "かいさつぐち", width: 3 });
  });

  test("ルビの後ろの句読点も、ぶら下げの禁則が効く", () => {
    const result = lines(`${"あ".repeat(17)}{改札|かいさつ}い。`, opts(20, false));

    expect(lineWidth(result[0])).toBe(19);
    expect(show(result[1])).toBe("い。");
  });

  test("1行より長いルビは、行の長さで割り、読みも割り振る", () => {
    const result = lines("{寿限無寿限無五劫|じゅげむじゅげむごこう}", opts(4));

    expect(result.map((line) => lineWidth(line))).toEqual([4, 4]);
    const readings = result.map((line) => (line.units[0] as GridUnit).reading ?? "");
    expect(readings.join("")).toBe("じゅげむじゅげむごこう");
    expect(allText(result)).toBe("寿限無寿限無五劫");
  });

  test("傍点の字は1字ずつマスを取り、印が付く", () => {
    const units = unitsOfLine("それは{{大事}}だ", "curly", true);

    expect(units.filter((unit) => unit.emphasis).map((unit) => unit.text)).toEqual(["大", "事"]);
  });
});

describe("半角の字", () => {
  test("縦書き：1〜2字の半角英数字は縦中横で1マス", () => {
    const units = unitsOfLine("3月12日", "curly", true);

    expect(units.map((unit) => [unit.kind, unit.text])).toEqual([
      ["tcy", "3"],
      ["char", "月"],
      ["tcy", "12"],
      ["char", "日"],
    ]);
  });

  test("縦書き：3字以上の半角は1字1マスで立てる", () => {
    const units = unitsOfLine("2026年", "curly", true);

    expect(units.map((unit) => [unit.kind, unit.text])).toEqual([
      ["half", "2"],
      ["half", "0"],
      ["half", "2"],
      ["half", "6"],
      ["char", "年"],
    ]);
  });

  test("横書き：半角は2字で1マス", () => {
    const units = unitsOfLine("ABCは", "curly", false);

    expect(units.map((unit) => [unit.kind, unit.text])).toEqual([
      ["half", "AB"],
      ["half", "C"],
      ["char", "は"],
    ]);
  });

  test("サロゲートペアの字は1字1マス", () => {
    const units = unitsOfLine("𠮷野家", "curly", true);

    expect(units.map((unit) => unit.text)).toEqual(["𠮷", "野", "家"]);
  });
});

describe("ページに割る", () => {
  const body = "　あいうえおかきくけこさしすせそたちつてとなにぬねの。".repeat(80);

  test.each([
    [40, 40],
    [40, 30],
    [20, 20],
  ])("%d字×%d行：どのページも行数と字数が指定に収まる", (columns, rows) => {
    const options: GridOptions = { columns, rows, hanging: true, vertical: true };
    const pages = layoutGrid([{ heading: "第1話", body, notation: "curly" }], options);

    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page.lines.length).toBeLessThanOrEqual(rows);
      for (const line of page.lines) expect(lineWidth(line)).toBeLessThanOrEqual(columns);
    }
    // 最後のページ以外は、行で埋まっている
    for (const page of pages.slice(0, -1)) expect(page.lines.length).toBe(rows);
  });

  test("話の頭は新しいページから。見出しの1行と空き1行のあとに本文", () => {
    const pages = layoutGrid(
      [
        { heading: "第1話　駅", body: "　一。", notation: "curly" },
        { heading: "第2話　雨", body: "　二。", notation: "curly" },
      ],
      V40
    );

    expect(pages).toHaveLength(2);
    expect(pages.map((page) => page.heading)).toEqual(["第1話　駅", "第2話　雨"]);
    expect(pages[0].lines.map(show)).toEqual(["第1話　駅", "", "　一。"]);
  });

  test("本文の頭と終わりの空行は詰める。途中の空行は1行ずつ残す（場面の切れ目）", () => {
    const pages = layoutGrid(
      [{ heading: "", body: "\n\n　一。\n\n　二。\n\n", notation: "curly" }],
      V40
    );

    expect(pages[0].lines.map(show)).toEqual(["　一。", "", "　二。"]);
  });

  test("シーンメモは紙に出さない", () => {
    const pages = layoutGrid(
      [{ heading: "", body: "　一。\n// メモ：あとで直す\n　二。", notation: "curly" }],
      V40
    );
    const text = pages.flatMap((page) => page.lines.map(show)).join("\n");

    expect(text).not.toContain("メモ");
    expect(text).toContain("　二。");
  });
});

describe("寸法", () => {
  test.each([
    ["A4横置き・縦書き 40×40", 297, 210, { columns: 40, rows: 40, hanging: true, vertical: true }],
    ["A4横置き・縦書き 40×30", 297, 210, { columns: 40, rows: 30, hanging: true, vertical: true }],
    ["A4縦置き・縦書き 20×20", 210, 297, { columns: 20, rows: 20, hanging: true, vertical: true }],
    ["A4縦置き・横書き 40×40", 210, 297, { columns: 40, rows: 40, hanging: false, vertical: false }],
  ] as const)("%s：字数×マス・行数×行送りが本文の範囲に収まる", (_name, width, height, options) => {
    const margin = 20;
    const geometry = gridGeometry(width, height, margin, options);
    const inline = options.vertical ? height - margin * 2 : width - margin * 2;
    const block = options.vertical ? width - margin * 2 : height - margin * 2;

    expect(options.columns * geometry.cell).toBeLessThanOrEqual(inline + 0.001);
    expect(options.rows * geometry.pitch).toBeLessThanOrEqual(block + 0.001);
    // ルビが隣の行にかぶらない程度に行間を空ける
    expect(geometry.pitch).toBeGreaterThanOrEqual(geometry.cell * 1.5 - 0.01);
    // 行の長さのあまりは、両端に半分ずつ
    expect(geometry.inlineOffset * 2 + options.columns * geometry.cell).toBeCloseTo(inline, 1);
  });

  test("行が少なければ、字は行の長さいっぱいに大きくなる", () => {
    const geometry = gridGeometry(297, 210, 20, { columns: 20, rows: 20, hanging: true, vertical: true });

    expect(geometry.cell).toBeCloseTo(170 / 20, 1);
  });
});

/**
 * 台本の字下げ（作者の裁定、2026-10-09。写真 6463）：柱 0字・ト書き 3字下げ・台詞 0字。
 * ト書きが折り返したときも3字下げを続ける。見分け方は `scriptLines.ts`
 * （原稿エディター・読む紙と同じ）。漫画の原作など、ほかの種類はいまのまま。
 */
describe("台本の字下げ", () => {
  const SCRIPT = [
    "○駅前・夜",
    "　太郎、ドアを開けて、雨の降る駅前の広場へ一歩ずつ出ていく。",
    "太郎「行こう、もう終電は出てしまったけれど、歩けば朝には着くはずだ」",
  ].join("\n");
  const options: GridOptions = { columns: 20, rows: 40, hanging: true, vertical: true };

  function scriptLines(kind?: "script" | "manga" | "novel"): GridLine[] {
    return layoutGrid([{ heading: "", body: SCRIPT, notation: "curly" }], options, kind)[0].lines;
  }

  test("柱は0字・ト書きは3字下げ（折り返しても）・台詞の1行目は0字", () => {
    const result = scriptLines("script");

    // 柱
    expect(result[0].indent ?? 0).toBe(0);
    expect(show(result[0])).toBe("○駅前・夜");
    // ト書き：本文の頭の全角空白は字下げに含める（3字ちょうど）
    const togaki = result.filter((line) => line.indent === 3);
    expect(togaki.length).toBeGreaterThanOrEqual(2);
    expect(show(togaki[0]).startsWith("太郎、")).toBe(true);
    // 台詞（2行以上に折り返す）：1行目は人物名から（0字）。続きは「「」の下へ
    const serifu = result.slice(1 + togaki.length);
    expect(serifu.length).toBeGreaterThanOrEqual(2);
    expect(serifu[0].indent ?? 0).toBe(0);
    expect(show(serifu[0]).startsWith("太郎")).toBe(true);
  });

  /**
   * 人物名の欄（作者の裁定、2026-10-17）。台詞の頭（「「」）を欄の次のマスにそろえ、
   * 折り返した行も「「」の下へそろえる。欄より長い名前は切らずに後ろへずらす。
   */
  /** 台詞の行（柱1行とト書きのあと） */
  function serifuLines(): GridLine[] {
    const result = scriptLines("script");
    return result.slice(1 + result.filter((line) => line.indent === 3).length);
  }

  test(`人物名を${SCRIPT_ROLE_WIDTH}字の欄に入れ、「「」を欄の次のマスにそろえる`, () => {
    const serifu = serifuLines();
    // 1行目：太郎（2字）＋空き3マス＋「…
    const first = serifu[0].units.map((unit) => unit.text || "□").join("");
    expect(first.startsWith("太郎□□□「行こう")).toBe(true);
    expect(serifu[0].units[SCRIPT_ROLE_WIDTH].text).toBe("「");
    // 2行目以降：「「」の次の字（台詞の1字目）の下＝6マス下げ（作者の裁定、2026-10-17
    // 「「」と同じ高さだと上すぎる」）。字下げを足しても字数は20のまま
    const hang = SCRIPT_ROLE_WIDTH + SCRIPT_SPEECH_HANG;
    expect(hang).toBe(6);
    expect(serifu.length).toBeGreaterThanOrEqual(2);
    for (const line of serifu.slice(1)) {
      expect(line.indent).toBe(hang);
      expect(hang + lineWidth(line)).toBeLessThanOrEqual(options.columns);
    }
    // 1行目は欄＋台詞で字数いっぱいまで入る（2行目以降より1字多い）
    expect(lineWidth(serifu[0])).toBe(options.columns);
    expect(lineWidth(serifu[1])).toBe(options.columns - hang);
  });

  test("台詞は1字も落ちず、空きマスは字を持たない", () => {
    const serifu = serifuLines();
    expect(allText(serifu)).toBe("太郎「行こう、もう終電は出てしまったけれど、歩けば朝には着くはずだ」");
  });

  /** 行の中身を、空きマスを「□」にして（字下げも「□」で頭に足す） */
  function cells(line: GridLine): string {
    return "□".repeat(line.indent ?? 0) + line.units.map((unit) => unit.text || "□").join("");
  }

  /**
   * 「「の高さをそろえる（作者の裁定、2026-10-17）：欄の幅は5字のまま、欄に収まらない
   * 名前は欄の中で折り返す（続きを次の行の欄へ）。「「」はどの台詞でも欄の次
   */
  test("欄より長い人物名は欄の中で折り返し、「「」は欄の次のまま。台詞の続きは1字目の下", () => {
    const body = "密倉家の会長「お前が三門の息子か。話は聞いている。学校でのことも全部だ」";
    const result = layoutGrid([{ heading: "", body, notation: "curly" }], options, "script")[0].lines;

    expect(cells(result[0]).startsWith("密倉家の会「お前が")).toBe(true);
    expect(result[0].units[SCRIPT_ROLE_WIDTH].text).toBe("「");
    // 2行目：欄に名前の続き「長」＋空き4マス＋下げ幅1マス＋台詞の続き
    expect(cells(result[1]).startsWith("長□□□□□")).toBe(true);
    expect(cells(result[1]).charAt(6)).not.toBe("□");
    for (const line of result.slice(2)) expect(line.indent).toBe(6);
    for (const line of result) expect((line.indent ?? 0) + lineWidth(line)).toBeLessThanOrEqual(options.columns);
    // 名前の続きが次の行の欄に入るので、読む順は行の順と違う。字は1つも落ちない
    expect([...allText(result)].sort()).toEqual([...body].sort());
  });

  test("台詞が先に終わっても、名前は切らずに次の行の欄へ続ける", () => {
    const body = "お手伝いさん（年配の女）「はい」";
    const result = layoutGrid([{ heading: "", body, notation: "curly" }], options, "script")[0].lines;

    expect(result).toHaveLength(3);
    expect(cells(result[0])).toBe("お手伝いさ「はい」");
    expect(cells(result[1]).startsWith("ん（年配の")).toBe(true);
    expect(cells(result[2]).startsWith("女）")).toBe(true);
    expect([...allText(result)].sort()).toEqual([...body].sort());
  });

  test("字数の少ない升目（欄と下げ幅で半分を超える）だけは、ふつうの行に戻す", () => {
    const narrow: GridOptions = { columns: 11, rows: 40, hanging: true, vertical: true };
    const body = "太郎「はい、ただいま参ります」";
    const result = layoutGrid([{ heading: "", body, notation: "curly" }], narrow, "script")[0].lines;
    for (const line of result) expect(line.indent ?? 0).toBe(0);
    expect(show(result[0]).startsWith("太郎「")).toBe(true);
    // 12字なら欄とぶら下げで組む
    const twelve = layoutGrid([{ heading: "", body, notation: "curly" }], { ...narrow, columns: 12 }, "script")[0].lines;
    expect(twelve[0].units[SCRIPT_ROLE_WIDTH].text).toBe("「");
  });

  test("ト書きと柱はゴシック、台詞は明朝", () => {
    const result = scriptLines("script");
    expect(result[0].gothic).toBe(true);
    for (const line of result.filter((item) => item.indent === 3)) expect(line.gothic).toBe(true);
    for (const line of serifuLines()) expect(line.gothic).toBeUndefined();
  });

  test("字下げを足しても、1行の字数は指定を超えない", () => {
    for (const line of scriptLines("script")) {
      expect((line.indent ?? 0) + lineWidth(line)).toBeLessThanOrEqual(options.columns);
    }
  });

  test("ト書きの本文は1字も落ちない（頭の全角空白だけが字下げに替わる）", () => {
    const togaki = scriptLines("script").filter((line) => line.indent === 3);
    expect(allText(togaki)).toBe("太郎、ドアを開けて、雨の降る駅前の広場へ一歩ずつ出ていく。");
  });

  test.each([undefined, "novel"] as const)("台本・漫画の原作でなければ（%s）いまのまま", (kind) => {
    const result = scriptLines(kind);
    for (const line of result) expect(line.indent ?? 0).toBe(0);
    expect(show(result[1]).startsWith("　太郎、")).toBe(true);
  });
});

/**
 * 漫画の原作にも、台本と同じ組み方を当てる（作者の裁定、2026-10-17）。絵の説明（ト書き）は
 * 3字下げのゴシック、台詞は人物名の欄と「「」の次の字の下へのぶら下げ。ページ（■）と
 * コマ（□）の行は字下げせず、台本の柱と同じゴシックにする
 */
describe("漫画の原作の字下げ", () => {
  const MANGA = [
    "■1ページ",
    "□コマ1「看板の文字」",
    "　放課後の教室。窓の外は夕焼けで、机の上に置いた鞄の影が長く伸びている。",
    "太郎「行こう、もう終電は出てしまったけれど、歩けば朝には着くはずだ」",
  ].join("\n");
  const options: GridOptions = { columns: 20, rows: 40, hanging: true, vertical: true };

  function mangaLines(): GridLine[] {
    return layoutGrid([{ heading: "", body: MANGA, notation: "curly" }], options, "manga")[0].lines;
  }

  test("ページ・コマの行は字下げせず、ゴシック。台詞の形をしたコマの行も台詞にしない", () => {
    const result = mangaLines();
    expect(show(result[0])).toBe("■1ページ");
    expect(result[0].indent ?? 0).toBe(0);
    expect(result[0].gothic).toBe(true);
    expect(show(result[1])).toBe("□コマ1「看板の文字」");
    expect(result[1].indent ?? 0).toBe(0);
    expect(result[1].gothic).toBe(true);
  });

  test("絵の説明は3字下げ（折り返しても）のゴシック", () => {
    const togaki = mangaLines().filter((line) => line.indent === 3);
    expect(togaki.length).toBeGreaterThanOrEqual(2);
    for (const line of togaki) expect(line.gothic).toBe(true);
    expect(allText(togaki)).toBe("放課後の教室。窓の外は夕焼けで、机の上に置いた鞄の影が長く伸びている。");
  });

  test(`台詞は人物名を${SCRIPT_ROLE_WIDTH}字の欄に入れ、続きは「「」の次の字の下（明朝）`, () => {
    const result = mangaLines();
    const serifu = result.slice(2 + result.filter((line) => line.indent === 3).length);
    expect(serifu.length).toBeGreaterThanOrEqual(2);
    expect(serifu[0].units[SCRIPT_ROLE_WIDTH].text).toBe("「");
    for (const line of serifu.slice(1)) expect(line.indent).toBe(SCRIPT_ROLE_WIDTH + SCRIPT_SPEECH_HANG);
    for (const line of serifu) expect(line.gothic).toBeUndefined();
    expect(allText(serifu)).toBe("太郎「行こう、もう終電は出てしまったけれど、歩けば朝には着くはずだ」");
  });
});
