import { describe, expect, test } from "vitest";
import { caretFollowRules } from "../../../src/core/caretFollow";

/** 外から本文が届いて入れ直すとき、カーソルが打っていた行に残る（設計書6.25.8） */
const { caretAcross, caretRangeAcross } = caretFollowRules();

/** 「｜」の所にカーソルを置いた本文を、位置と本文に分ける */
const split = (marked: string): [string, number] => [marked.replace("｜", ""), marked.indexOf("｜")];
const moved = (before: string, after: string): string => {
  const [text, at] = split(before);
  const to = caretAcross(text, after, at);
  return `${after.slice(0, to)}｜${after.slice(to)}`;
};

describe("届いた本文での、カーソルの行き先", () => {
  test.each([
    ["上に行が増えた", "一行目\n灯は橋｜を渡った。\n三行目", "一行目\n足した行\n灯は橋を渡った。\n三行目", "一行目\n足した行\n灯は橋｜を渡った。\n三行目"],
    ["すぐ上に増えた。カーソルは行の頭", "一行目\n｜灯は橋を渡った。", "一行目\n足した行\n灯は橋を渡った。", "一行目\n足した行\n｜灯は橋を渡った。"],
    ["いちばん上に増えた。カーソルは本文の頭", "｜灯は橋を渡った。\n二行目", "足した行\n灯は橋を渡った。\n二行目", "足した行\n｜灯は橋を渡った。\n二行目"],
    ["上と下の両方が増えた", "一行目\n灯は橋を渡っ｜た。\n三行目", "零行目\n一行目\n灯は橋を渡った。\n長い行を下に足した\n三行目\n終わり", "零行目\n一行目\n灯は橋を渡っ｜た。\n長い行を下に足した\n三行目\n終わり"],
    ["上が減り、下が増えた", "消える行\n一行目\n灯は｜橋を渡った。\n三行目", "一行目\n灯は橋を渡った。\n三行目\n下に足した行", "一行目\n灯は｜橋を渡った。\n三行目\n下に足した行"],
    ["下だけが増えた", "灯は橋を渡った。｜\n二行目", "灯は橋を渡った。\n足した\n二行目", "灯は橋を渡った。｜\n足した\n二行目"],
    ["カーソルの行の前のほうが直り、上にも増えた", "一行目\n灯は橋を渡った｜。\n三行目", "一行目\n足した行\nあかりは橋を渡った。\n三行目", "一行目\n足した行\nあかりは橋を渡った｜。\n三行目"],
    ["行の頭に字下げが入った", "一行目\n灯は橋を渡った。｜", "　一行目\n　灯は橋を渡った。", "　一行目\n　灯は橋を渡った。｜"],
    ["空の行で打とうとしていた。上に行が増えた", "一行目\n二行目\n｜\n三行目", "足した行\n一行目\n二行目\n\n三行目\n終わり", "足した行\n一行目\n二行目\n｜\n三行目\n終わり"],
    ["カーソルの行ごと消えた", "一行目\n灯は｜橋を渡った。\n三行目", "一行目\n三行目", "一行目｜\n三行目"],
    ["カーソルの行が途中で分かれた。後ろの文で打っていた", "一行目\n灯は橋を渡った。夜が来た。｜", "一行目\n灯は橋を渡った。\n夜が来た。", "一行目\n灯は橋を渡った。\n夜が来た。｜"],
    ["カーソルの行が途中で分かれた。前の文で打っていた", "灯は橋を｜渡った。夜が来た。", "灯は橋を渡った。\n夜が来た。", "灯は橋を｜渡った。\n夜が来た。"],
    ["行の途中へ、改行を含む文が入った", "灯は橋を渡った。夜が来た。｜\n終わり", "灯は橋を渡った。風が吹く。\n雨が降る。夜が来た。\n終わり", "灯は橋を渡った。風が吹く。\n雨が降る。夜が来た。｜\n終わり"],
    ["次の行とつながった", "灯は橋を渡った。\n夜が｜来た。", "灯は橋を渡った。夜が来た。", "灯は橋を渡った。夜が｜来た。"],
    ["傍点の記法が付いた", "「山田太郎｜」", "「{{山田太郎}}」", "「{{山田太郎}}｜」"],
    ["ルビの記法が付いた（.md）", "漢字｜を", "{漢字|かんじ}を", "{漢字|かんじ}｜を"],
    ["ルビの記法が付いた（投稿サイト）", "彼の漢字｜を見た", "彼の漢字《かんじ》を見た", "彼の漢字《かんじ》｜を見た"],
    ["記法の前にいた", "彼の｜漢字を見た", "彼の{{漢字}}を見た", "彼の｜{{漢字}}を見た"],
    ["行の終わりにいて、別の文に書き直された", "前\nはい｜\n後", "前\n了解しました\n後", "前\n了解しました｜\n後"],
    ["行をまたいで削られた", "これは一文である\n夜が来て、朝になり、彼は｜眠った。", "これは一文で眠った。", "これは一文で｜眠った。"],
    ["全部の行に字下げが入り、同じ文が並ぶ", "「はい」\n灯は歩いた。\n「はい」\n夜が来た。\n「はい｜」", "　「はい」\n　灯は歩いた。\n　「はい」\n　夜が来た。\n　「はい」", "　「はい」\n　灯は歩いた。\n　「はい」\n　夜が来た。\n　「はい｜」"],
    ["打っていた所のすぐ後ろに文が足された", "　灯は橋を渡った｜。夜が来ていた。", "　灯は橋を渡った。風が止まった。夜が来ていた。", "　灯は橋を渡った｜。風が止まった。夜が来ていた。"],
    ["すぐ後ろに、改行と文が足された", "　灯は橋を渡った｜。夜が来ていた。", "　灯は橋を渡った。\n　風が止まった。夜が来ていた。", "　灯は橋を渡った｜。\n　風が止まった。夜が来ていた。"],
    ["終わりの空の行で待つ間に、その行へ文が入った", "灯は歩いた。\n｜", "灯は歩いた。\n夜が来た。", "灯は歩いた。\n夜が来た。｜"],
    ["話を開いた（空の画面へ本文が届く）。本文の頭のまま", "｜", "夜が来た。\n灯は歩いた。", "｜夜が来た。\n灯は歩いた。"],
    ["空の行ではさむ原稿で、一括の直しと、上への段落の追加が一緒に届いた", "　朝になった。\n\n　灯は橋を渡った｜。\n\n　夜が来た。", "　朝になって。\n\n　雨が降り始めて。\n\n　灯は橋を渡って。\n\n　夜が来て。", "　朝になって。\n\n　雨が降り始めて。\n\n　灯は橋を渡って｜。\n\n　夜が来て。"],
    ["一括の直しで行の終わりの字が変わった。同じ書き出しの短い行がある", "　風が止まった。\n　夜が来た。\n　風が止まった。灯は橋を渡った。灯は振り返った。灯は歩いた｜", "　風が止まって。\n　夜が来て。\n　風が止まって。灯は橋を渡って。灯は振り返って。灯は歩いて", "　風が止まって。\n　夜が来て。\n　風が止まって。灯は橋を渡って。灯は振り返って。灯は歩いて｜"],
    ["ルビが付き、同じ書き出しの次の行も変わった", "　灯は｜歩いた。\n　灯は歩けないと言った。", "　灯《あかり》は歩いた。\n　灯は歩けない、と言った。", "　灯《あかり》は｜歩いた。\n　灯は歩けない、と言った。"],
    ["同じ書き出しの前の行も変わり、ルビが付いた", "　灯は歩けないと言った。\n　灯は｜歩いた。", "　灯は歩けない、と言った。\n　灯《あかり》は歩いた。", "　灯は歩けない、と言った。\n　灯《あかり》は｜歩いた。"],
    ["似た行が前にあり、全部の行に字下げが入って、行が分かれた", "灯は橋の行く。夜が来ていた。\n灯は行く｜。夜が来ていた。", "　灯は橋の行く。夜が来ていた。\n　灯は行く。\n　夜が来ていた。", "　灯は橋の行く。夜が来ていた。\n　灯は行く｜。\n　夜が来ていた。"],
    ["すぐ後ろに、改行と、似た文の行が続けて足された", "　灯は行く｜。風が止まった。", "　灯は行く。\n　灯は見た。灯は橋を渡った。\n　灯は行くと言った。\n「灯は渡った。風が止まった。\n　風が止まった。", "　灯は行く｜。\n　灯は見た。灯は橋を渡った。\n　灯は行くと言った。\n「灯は渡った。風が止まった。\n　風が止まった。"],
    ["字下げのすぐ後ろにいて、行が分かれ、ルビが付いた", "　｜灯は橋を渡った。夜が来ていた。", "　灯《あかり》は橋を渡った。\n　夜が来ていた。", "　｜灯《あかり》は橋を渡った。\n　夜が来ていた。"],
    ["空の行が消え、上下の行も変わった", "　歩いた。\n｜\n　眠った。", "　歩いて。\n　眠って。", "　歩いて。｜\n　眠って。"],
    ["絵文字に替わった", "あ｜い", "😀うえお", "😀｜うえお"],
    ["本文が空になった", "灯は｜橋", "", "｜"],
  ])("%s", (_name, before, after, expected) => expect(moved(before, after)).toBe(expected));

  test("全部の行に字下げが入り、打っていた行にルビが付いても、同じ書き出しの遠い行へ飛ばない", () => {
    const lines = Array.from({ length: 300 }, (_, index) => `${index}番目の文。`);
    lines[20] = "灯は橋を渡った。";
    lines[250] = "灯は橋を渡って宿に着いた。";
    const before = lines.join("\n");
    const after = lines.map((line, index) => "　" + (index === 20 ? "灯《あかり》は橋を渡った。" : line)).join("\n");
    const to = caretAcross(before, after, before.indexOf("灯は橋を") + 4);
    expect(after.slice(0, to).split("\n").at(-1)).toBe("　灯《あかり》は橋を");
  });

  test("選んでいた字がそのまま残っていれば選んだまま、書き換わっていれば選択を外す", () => {
    expect(caretRangeAcross("一\n灯は橋へ", "零\n一\n灯は橋へ", 2, 4)).toEqual({ start: 4, end: 6 });
    // 終わりが次の行の頭にあって、間に行が足された
    expect(caretRangeAcross("一\n二\n三", "一\n二\n足した\n三", 2, 4)).toEqual({ start: 2, end: 4 });
    const changed = caretRangeAcross("一\n灯は橋へ行った", "一\n灯が川へ行った", 3, 5);
    expect(changed.start).toBe(changed.end);
  });

  test("3万字の本文の全部の行に字下げが入り、上に行も足されても、行を外さず、すぐ終わる", () => {
    const lines = Array.from({ length: 1500 }, (_, index) => `${["灯", "橋", "夜"][index % 3]}は${index % 7}つ目の角で${index % 11}度だけ振り返った。`);
    const before = lines.join("\n");
    const after = ["足した行。", ...lines.map((line) => "　" + line)].join("\n");
    for (const row of [0, 3, 750, 1499]) {
      const at = lines.slice(0, row).reduce((sum, line) => sum + line.length + 1, 0) + 6;
      const started = performance.now();
      const to = caretAcross(before, after, at);
      expect(performance.now() - started).toBeLessThan(2000);
      const head = after.slice(0, to).split("\n");
      expect([head.length - 1, head.at(-1)]).toEqual([row + 1, "　" + lines[row].slice(0, 6)]);
    }
  });

  test("行の多い本文で、離れた2か所が変わっても、行を外さず、すぐ終わる", () => {
    const lines = Array.from({ length: 6000 }, (_, index) => (index % 3 === 2 ? "" : `${index}番目の文。`));
    const before = lines.join("\n");
    const after = ["足した行", ...lines.slice(0, -1), "末尾を直した"].join("\n");
    const at = before.indexOf("3000番目") + 4;
    const started = performance.now();
    expect(after.slice(caretAcross(before, after, at) - 4)).toMatch(/^3000番目の文/);
    // 空の行には目印が無いので、前後の行で決まる
    const blank = before.indexOf("3001番目の文。") + "3001番目の文。\n".length;
    expect(after.slice(0, caretAcross(before, after, blank))).toMatch(/3001番目の文。\n$/);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

test("同じ文と空の行ばかりの長い原稿でも、遠くの同じ文へ飛ばない", () => {
  const lines = Array.from({ length: 1500 }, (_, index) => (index % 2 === 0 ? "「……」" : ""));
  const before = lines.join("\n");
  const at = lines.slice(0, 600).join("\n").length + 2;
  const got = caretAcross(before, ["足した", ...lines, "足した"].join("\n"), at);
  const row = `足した\n${before}`.slice(0, got).split("\n").length - 1;
  expect(Math.abs(row - 601)).toBeLessThan(5);
});

test("改行の無い漢字だけの長い原稿でも、すぐ終わる", () => {
  const before = "漢".repeat(100_000);
  const started = performance.now();
  caretAcross(before, `${before.slice(0, 50_000)}字${before.slice(50_000)}`, 60_000);
  expect(performance.now() - started).toBeLessThan(1000);
});

/** 総当たり。カーソルの行に手を付けない2か所までの直しを全部作り、行と列が変わらないことを見る */
test("ほかの行の足し・消し・直しを2つまで重ねても、カーソルは同じ行の同じ所にある", () => {
  const lines = ["一章", "", "灯は歩いた。", "「……」", "灯は止まった。", "", "「……」", "夜が来た。"];
  type Edit = (rows: Array<{ text: string; id: number }>) => Array<{ text: string; id: number }>;
  const edits: Edit[] = [(rows) => rows];
  for (let id = 0; id <= lines.length; id++) {
    for (const text of ["足した行", "", "「……」"]) {
      edits.push((rows) => {
        const at = id === lines.length ? rows.length : rows.findIndex((row) => row.id === id);
        return at < 0 ? rows : [...rows.slice(0, at), { text, id: -1 }, ...rows.slice(at)];
      });
    }
    edits.push((rows) => rows.filter((row) => row.id !== id));
    edits.push((rows) => rows.map((row) => (row.id === id ? { ...row, text: "書き直した文" } : row)));
  }
  let tried = 0;
  const wrong: string[] = [];
  const start = lines.map((text, id) => ({ text, id }));
  const before = lines.join("\n");
  for (const one of edits) {
    for (const two of edits) {
      const rows = two(one(start));
      const after = rows.map((row) => row.text).join("\n");
      lines.forEach((line, id) => {
        const row = rows.findIndex((item) => item.id === id);
        // 消した・書き直した行は、残る所が決まらない
        if (row < 0 || rows[row].text !== line) return;
        const [from, to] = [lines, rows.map((item) => item.text)].map((all, index) =>
          all.slice(0, index === 0 ? id : row).reduce((sum, text) => sum + text.length + 1, 0)
        );
        for (const col of new Set([0, 1, line.length])) {
          if (col > line.length) continue;
          tried++;
          const got = caretAcross(before, after, from + col);
          const gotRow = after.slice(0, got).split("\n").length - 1;
          const gotCol = got - after.split("\n").slice(0, gotRow).join("\n").length - (gotRow > 0 ? 1 : 0);
          // 1つしか無い文は必ず同じ行。同じ字の行が並ぶときは、同じ字の行ならよい
          const unique = lines.filter((text) => text === line).length === 1;
          if (gotCol !== col || (unique ? gotRow !== row : after.split("\n")[gotRow] !== line)) {
            wrong.push(`${id}行目の${col}：${JSON.stringify(after)} の ${to + col} が ${got}`);
          }
        }
      });
    }
  }
  expect(tried).toBeGreaterThan(20_000);
  expect(wrong.slice(0, 10)).toEqual([]);
}, 180_000);

test("行き先は、いつも本文の中にある（短い本文の総当たり）", () => {
  const texts = [""];
  for (let from = 0, size = 0; size < 4; size++) {
    const to = texts.length;
    for (; from < to; from++) for (const letter of ["灯", "。", "\n"]) texts.push(texts[from] + letter);
  }
  const outside: string[] = [];
  for (const before of texts) {
    for (const after of texts) {
      for (let at = 0; at <= before.length; at++) {
        const got = caretAcross(before, after, at);
        if (!(got >= 0 && got <= after.length)) outside.push(JSON.stringify([before, after, at, got]));
      }
    }
  }
  expect(texts.length).toBe(121);
  expect(outside.slice(0, 5)).toEqual([]);
}, 180_000);

test.each([1200, 4500])("%i行の全部の行が変わっても、空の行のカーソルは近くの空の行に残る", (count) => {
  const lines = Array.from({ length: count }, (_, i) => (i % 4 === 3 ? "" : `　${i}番目の灯は歩いた。`));
  const before = lines.join("\n");
  const after = lines.map((line) => line.replace("た。", "て。")).join("\n");
  for (const row of [3, 403, count - 1]) {
    const at = lines.slice(0, row).join("\n").length + 1;
    const got = after.slice(0, caretAcross(before, after, at)).split("\n").length - 1;
    expect(got).toBe(row);
  }
});
