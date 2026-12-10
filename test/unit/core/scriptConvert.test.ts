/**
 * 台本の書式への変換（core/scriptConvert.ts。設計書6.70.4）。
 *
 * 前半は「原稿を壊さない」決まり（候補の行だけを替える・改行と末尾を保つ・2度かけて変わらない）。
 * 後半は測り：見本の38行と、よくある書き方の作り物で、正しく直った数・見逃し・誤って直した数を数える。
 * **正解の行は手で書いた。** 読み分けの答え（rewritten）から作ると、誤りがあっても一致してしまう。
 */
import { describe, expect, it } from "vitest";
import { convertScriptText } from "../../../src/core/scriptConvert";
import { memoMarkersOf } from "../../../src/core/memoMarkers";
import { readScriptText } from "../../../src/core/scriptReading";
import { SCRIPT_SAMPLE } from "../support/scriptSample";

const ZS = "　";

describe("原稿を壊さない", () => {
  it("候補の行だけを書き直し、確かな行と迷いの行は1字も変えない", () => {
    const text = SCRIPT_SAMPLE.map(([line]) => line).join("\n");
    const result = convertScriptText(text);
    const before = text.split("\n");
    const after = result.text.split("\n");
    expect(after).toHaveLength(before.length);
    const reading = readScriptText(text);
    before.forEach((line, i) => {
      const read = reading.lines[i];
      expect(after[i], `${i + 1}行目`).toBe(
        read.confidence === "candidate" ? read.rewritten : line
      );
    });
  });

  it("直した行は行番号・前・後を、迷った行は行番号・理由を返す", () => {
    const result = convertScriptText(
      ["太郎「やあ」", "太郎：行こう", "「だれ」", "◯駅前"].join("\n")
    );
    expect(result.changed).toEqual([
      { line: 2, before: "太郎：行こう", after: "太郎「行こう」" },
      { line: 4, before: "◯駅前", after: "○駅前" },
    ]);
    expect(result.unsure).toEqual([
      { line: 3, text: "「だれ」", reason: "役名の無い「」。誰の台詞か決められない" },
    ]);
  });

  it("行ごとの改行の種類を保つ（LF・CRLF・混在・CR）", () => {
    for (const [name, eols] of Object.entries({
      LF: ["\n", "\n", "\n"],
      CRLF: ["\r\n", "\r\n", "\r\n"],
      混在: ["\r\n", "\n", "\r\n"],
      CR: ["\r", "\r", "\r"],
    })) {
      const input = `◯駅前${eols[0]}二人、歩く。${eols[1]}「ねえ」${eols[2]}`;
      expect(convertScriptText(input).text, name).toBe(
        `○駅前${eols[0]}${ZS}二人、歩く。${eols[1]}「ねえ」${eols[2]}`
      );
    }
  });

  it("末尾の改行のあり・なし・空行の続きを保つ", () => {
    expect(convertScriptText("◯駅前").text).toBe("○駅前");
    expect(convertScriptText("◯駅前\n").text).toBe("○駅前\n");
    expect(convertScriptText("◯駅前\n\n\n").text).toBe("○駅前\n\n\n");
    expect(convertScriptText("\r\n\r\n◯駅前").text).toBe("\r\n\r\n○駅前");
  });

  it("空の原稿・改行だけの原稿は何も変えない", () => {
    for (const text of ["", "\n", "\r\n\r\n"]) {
      expect(convertScriptText(text)).toEqual({ text, changed: [], unsure: [] });
    }
  });

  it("付箋の行に触らない（字下げした付箋も。迷いにも数えない）", () => {
    const text = [
      "// ここはあとで直す。",
      "／／ここも。",
      "  // 字下げした付箋。",
      "// 太郎「仮の台詞」",
    ].join("\n");
    expect(convertScriptText(text)).toEqual({ text, changed: [], unsure: [] });
  });

  it("作品が選んだ付箋の印（%%・<!-- -->）の行にも触らない", () => {
    const text = ["%% あとで直す。", "<!-- 下書き。", "二人、歩く。", "-->", "二人、歩く。"].join("\n");
    const result = convertScriptText(text, {
      memoMarkers: memoMarkersOf(["percent", "comment"]),
    });
    expect(result.changed).toEqual([
      { line: 5, before: "二人、歩く。", after: `${ZS}二人、歩く。` },
    ]);
    expect(result.unsure).toEqual([]);
  });

  it("付箋の中の台詞を、役名の候補にしない", () => {
    const text = "// 太郎「仮」\n太郎：行こう";
    expect(convertScriptText(text).changed).toEqual([]);
  });

  it("設定資料の人物の名前を渡すと「名前：」が直る", () => {
    expect(convertScriptText("太郎：行こう").changed).toEqual([]);
    expect(convertScriptText("太郎：行こう", { roles: ["太郎"] }).text).toBe("太郎「行こう」");
  });

  it("2度かけて変わらない（見本と、行の部品をでたらめに組んだ500本）", () => {
    const check = (text: string, roles: string[]): void => {
      const once = convertScriptText(text, { roles });
      const twice = convertScriptText(once.text, { roles });
      expect(twice.text, JSON.stringify(text)).toBe(once.text);
      expect(twice.changed, JSON.stringify(text)).toEqual([]);
      // 行の数と改行の並びは変わらない
      expect(once.text.match(/\r\n|\n|\r/g)).toEqual(text.match(/\r\n|\n|\r/g));
    };
    check(SCRIPT_SAMPLE.map(([line]) => line).join("\n"), []);

    // 種を決めた乱数（毎回同じ500本で確かめる）
    let seed = 20261210;
    const next = (max: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * max);
    };
    const heads = ["", " ", "  ", "\t", ZS, "○", "〇", "◯", "●", "//", "SE ", "ＳＥ" + ZS, "Ｍ", "シーン1", "#2 ", "×　×　×"];
    const names = ["太郎", "太郎の声", "太郎（小声）", "みなと", "{千尋|ちひろ}", "注意", "とても長い名前の登場人物さん", ""];
    const joints = ["：", ":", ": ", "「", "、", "は「", "（", ""];
    const bodies = ["行こう", "行こう」", "「行こう」", "駅前（夜）", "歩く。", "", "ね。　うん", "夜）"];
    const pick = (list: readonly string[]): string => list[next(list.length)];
    for (let i = 0; i < 500; i++) {
      const eols = ["\n", "\r\n", "\r"];
      let text = "";
      const count = 1 + next(8);
      for (let n = 0; n < count; n++) {
        text += pick(heads) + pick(names) + pick(joints) + pick(bodies);
        if (n < count - 1 || next(2) === 0) text += pick(eols);
      }
      check(text, ["太郎", "みなと"]);
    }
  });
});

// ── 測り ─────────────────────────────────────────────

/**
 * [元の行, 正しい行, 迷ってよいか]。
 * 正しい行は、作者が手で直すならこうなる行。`ask` は、機械が決めずに迷いで返すのが正しい行
 * （元の行のまま残る）
 */
type Case = readonly [line: string, want: string, ask?: "ask"];

interface Measured {
  needed: number;
  fixed: number;
  missed: string[];
  wrong: string[];
  asked: number;
  askExpected: number;
}

function measure(cases: readonly Case[], roles: string[] = []): Measured {
  const result = convertScriptText(cases.map(([line]) => line).join("\n"), { roles });
  const after = result.text.split("\n");
  const unsure = new Set(result.unsure.map((entry) => entry.line));
  const out: Measured = { needed: 0, fixed: 0, missed: [], wrong: [], asked: 0, askExpected: 0 };
  cases.forEach(([line, want, ask], i) => {
    if (ask) {
      out.askExpected++;
      if (unsure.has(i + 1)) out.asked++;
    }
    const needs = line !== want;
    if (needs) out.needed++;
    if (after[i] === want) {
      if (needs) out.fixed++;
    } else if (after[i] === line) {
      out.missed.push(line);
    } else {
      out.wrong.push(`${line} → ${after[i]}`);
    }
  });
  return out;
}

/** 見本の38行の、手で書いた正しい行（直す必要のある行だけ） */
const SAMPLE_WANT: Record<string, string> = {
  "千尋：この本、探してたんです": "千尋「この本、探してたんです」",
  "店主: どれどれ": "店主「どれどれ」",
  "  店主、眼鏡を額へ押し上げる。": `${ZS}店主、眼鏡を額へ押し上げる。`,
  [`SE${ZS}遠くで雷`]: `${ZS}SE${ZS}遠くで雷`,
  [`×${ZS}${ZS}×${ZS}${ZS}×`]: `${ZS}×${ZS}${ZS}×${ZS}${ZS}×`,
  "◯同・店の外（夜）": "○同・店の外（夜）",
  "商店街・アーケード（夜）": "○商店街・アーケード（夜）",
  "二人、並んで歩く。": `${ZS}二人、並んで歩く。`,
  "遠野、答えない。": `${ZS}遠野、答えない。`,
  "回想・十年前の店内（昼）": "○回想・十年前の店内（昼）",
  [`Ｍ${ZS}雨の音が遠ざかる`]: `${ZS}Ｍ${ZS}雨の音が遠ざかる`,
};

/** よくある書き方の作り物。設定資料の人物は「太郎」「花子」だけ */
const COMMON: readonly Case[] = [
  // 柱
  ["シーン1", "○シーン1"],
  ["○駅前", "○駅前"],
  ["●公園", "○公園"],
  ["S2 教室（朝）", "○S2 教室（朝）"],
  ["学校・屋上（夕方）", "○学校・屋上（夕方）"],
  ["学校・屋上（夕暮れ）", "○学校・屋上（夕暮れ）"],
  ["駅前・夜", "○駅前・夜"],
  ["  ○駅前（夜）", "○駅前（夜）"],
  // 台詞
  ["太郎「行こう」", "太郎「行こう」"],
  ["太郎：行こう", "太郎「行こう」"],
  ["花子: 待って", "花子「待って」"],
  ["太郎：「行こう」", "太郎「行こう」"],
  ["太郎：　「行こう」", "太郎「行こう」"],
  ["太郎（小声）：行こう", "太郎（小声）「行こう」"],
  ["太郎『行こう』", "太郎「行こう」"],
  ["太郎　「行こう」", "太郎「行こう」"],
  ["  太郎「行こう」", "太郎「行こう」"],
  ["店員：いらっしゃいませ", "店員：いらっしゃいませ", "ask"],
  ["「いらっしゃいませ」", "「いらっしゃいませ」", "ask"],
  // ト書き
  [`${ZS}雨が降っている。`, `${ZS}雨が降っている。`],
  ["太郎、ドアを開ける。", `${ZS}太郎、ドアを開ける。`],
  ["（太郎、立つ）", `${ZS}（太郎、立つ）`],
  ["太郎、走り出す", `${ZS}太郎、走り出す`],
  // 音・転換
  [`ＳＥ${ZS}雷`, `${ZS}ＳＥ${ZS}雷`],
  ["BGM 静かな曲", `${ZS}BGM 静かな曲`],
  ["ＳＥ：雷", `${ZS}ＳＥ：雷`],
  ["×　×　×", `${ZS}×　×　×`],
  // 小説の文がまじった形
  ["太郎は「行こう」と言った。", "太郎は「行こう」と言った。", "ask"],
  ["「行こう」と太郎が言った。", "「行こう」と太郎が言った。", "ask"],
  ["そのとき、ドアが開いた。", `${ZS}そのとき、ドアが開いた。`],
  // 台本の本文でない行
  ["", ""],
  ["// 太郎の年齢を決める。", "// 太郎の年齢を決める。"],
  ["注意：この場面はあとで差し替える", "注意：この場面はあとで差し替える", "ask"],
];

describe("測り", () => {
  it("見本の38行：直す11行がすべて正しく直り、見逃し0・誤って直した行0・迷うべき5行が迷い", () => {
    const measured = measure(
      SCRIPT_SAMPLE.map(([line, , status]): Case =>
        status === "ask" ? [line, line, "ask"] : [line, SAMPLE_WANT[line] ?? line]
      )
    );
    expect(measured).toEqual({ needed: 11, fixed: 11, missed: [], wrong: [], asked: 5, askExpected: 5 });
  });

  it("助詞の字で終わる役名：作品の人物なら、直したあとも台詞と読み、迷いにしない", () => {
    const names = ["みなと", "まこと", "はると", "あかね", "ゆうは"];
    const once = convertScriptText(names.map((name) => `${name}：行こう`).join("\n"), { roles: names });
    expect(once.changed).toHaveLength(names.length);
    const twice = convertScriptText(once.text, { roles: names });
    expect(twice.changed).toEqual([]);
    expect(twice.unsure).toEqual([]);
    // 作品の人物でなければ、今までどおり迷い（「太郎は「行こう」」のような地の文と見分けられない）
    expect(convertScriptText("みなと「行こう」").unsure).toHaveLength(1);
  });

  it("字下げや「：」のある行：読み替えすぎない", () => {
    const same = (line: string): void => {
      expect(convertScriptText(line, { roles: ["太郎"] }).changed, line).toEqual([]);
    };
    // 「」のあとに地の文が続く・知らない名前と空白
    same("太郎：「行こう」と言った。");
    same("店員　「いらっしゃい」");
    // 「」の中の「」は残す
    expect(convertScriptText("太郎：彼は「行こう」って", { roles: ["太郎"] }).text).toBe("太郎「彼は「行こう」って」");
    // 字下げした地の文はト書きのまま（かっこの時間の語では柱にしない）
    expect(convertScriptText("  二人、黙っている（夜）").text).toBe(`${ZS}二人、黙っている（夜）`);
    // 柱の形は、時間の語で終わるものだけ
    same("太郎・花子");
    same("（夜）に続く");
  });

  /*
    見逃しと誤りは名指しで固定する。**読み分けの決まり（scriptReading.ts）を直したら、ここも直す**
    ——数だけを見張ると、1つ直って1つ壊れたときに気づけない
  */
  it("よくある書き方の作り物33行：見逃しと誤りを名指しで固定する", () => {
    expect(COMMON).toHaveLength(33);
    const measured = measure(COMMON, ["太郎", "花子"]);
    expect(measured.missed).toEqual([
      // かぎかっこの種類は作者が選んで使い分けることがあるので、決めない
      "太郎『行こう』",
      // 句点の無い地の文は、台本の外の覚え書きと見分けられない
      "太郎、走り出す",
    ]);
    expect(measured.wrong).toEqual([]);
    expect({
      needed: measured.needed,
      fixed: measured.fixed,
      asked: measured.asked,
      askExpected: measured.askExpected,
    }).toEqual({ needed: 23, fixed: 21, asked: 5, askExpected: 5 });
  });
});
