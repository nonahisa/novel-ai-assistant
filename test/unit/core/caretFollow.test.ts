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
    ["本文が空になった", "灯は｜橋", "", "｜"],
  ])("%s", (_name, before, after, expected) => expect(moved(before, after)).toBe(expected));

  test("選んでいた字がそのまま残っていれば選んだまま、書き換わっていれば選択を外す", () => {
    expect(caretRangeAcross("一\n灯は橋へ", "零\n一\n灯は橋へ", 2, 4)).toEqual({ start: 4, end: 6 });
    const changed = caretRangeAcross("一\n灯は橋へ行った", "一\n灯が川へ行った", 3, 5);
    expect(changed.start).toBe(changed.end);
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
