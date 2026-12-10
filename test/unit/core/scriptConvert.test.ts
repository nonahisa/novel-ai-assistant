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
      ["◯駅前", "太郎「やあ」", "太郎：行こう", "「だれ」"].join("\n")
    );
    expect(result.changed).toEqual([
      { line: 1, before: "◯駅前", after: "○駅前" },
      { line: 3, before: "太郎：行こう", after: "太郎「行こう」" },
    ]);
    expect(result.unsure).toEqual([
      { line: 4, text: "「だれ」", reason: "役名の無い「」。誰の台詞か決められない" },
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

  describe("頭の欄のある原稿（投稿サイトの形式）", () => {
    const withHeader = (title: string, body: string): string =>
      `【タイトル】\n${title}\n\n【公開状態】\n公開済\n\n【文字数】\n120文字\n\n【本文】\n${body}\n\n【後書き】\n読んでくれてありがとう。\n`;

    it("本文だけを直し、題・欄・後書きは1字も変えない（迷いにも数えない）", () => {
      for (const title of ["シーン1", "駅前・夜", "帰ろう。", "（終）", "太郎：帰る"]) {
        const result = convertScriptText(withHeader(title, "◯駅前\n「だれ」\n二人、歩く。"), { roles: ["太郎"] });
        expect(result.text, title).toBe(withHeader(title, `○駅前\n「だれ」\n${ZS}二人、歩く。`));
        expect(result.unsure.map((entry) => entry.text), title).toEqual(["「だれ」"]);
      }
    });

    it("行番号はファイルの行のまま。改行が CRLF でも同じ", () => {
      const text = withHeader("シーン1", "◯駅前").replace(/\n/g, "\r\n");
      const line = text.split("\r\n").indexOf("◯駅前") + 1;
      expect(convertScriptText(text).changed).toEqual([{ line, before: "◯駅前", after: "○駅前" }]);
    });

    it("本文が空でも、後ろの欄に触らない", () => {
      const text = "【タイトル】\nシーン1\n\n【本文】\n【後書き】\n読んでくれてありがとう。\n";
      expect(convertScriptText(text)).toEqual({ text, changed: [], unsure: [] });
    });
  });

  it("「名前：「…」」は、作品の人物か本文の確かな役名のときだけ直す（題名・注意などの見出しに触らない）", () => {
    const text = ["○駅前", "題名：「ふくろう堂の夜」", "注意：「ここは直す」", "title: 「夜」", "  題名：「夜」", "太郎：「行こう」", "花子「うん」", "花子：「待って」"].join("\n");
    const result = convertScriptText(text, { roles: ["太郎"] });
    expect(result.changed.map((entry) => entry.after)).toEqual(["太郎「行こう」", "花子「待って」"]);
    expect(result.unsure.map((entry) => entry.line)).toEqual([2, 3, 4, 5]);
  });

  describe("複数行の台詞", () => {
    const REASON = "前の「」が閉じていない。台詞の続きかもしれない";

    it("閉じるまでの行は直さず、理由を付けて迷いにする。閉じたあとはいつもどおり", () => {
      const text = ["○駅前", "太郎「長い台詞だ。", "まだ続く。", "花子：って言ってた", "夜）", "これで終わり」", "二人、歩く。"].join("\n");
      const result = convertScriptText(text, { roles: ["太郎", "花子"] });
      expect(result.changed).toEqual([{ line: 7, before: "二人、歩く。", after: `${ZS}二人、歩く。` }]);
      expect(result.unsure.map((entry) => [entry.line, entry.reason])).toEqual([3, 4, 5, 6].map((line) => [line, REASON]));
    });

    it("「太郎：「一行目」の頭の行は直し、続きは直さない", () => {
      const result = convertScriptText("○駅前\n太郎：「一行目\n二行目。\n終わり。」\n二人、歩く。", { roles: ["太郎"] });
      expect(result.text).toBe(`○駅前\n太郎「一行目\n二行目。\n終わり。」\n${ZS}二人、歩く。`);
    });

    it("閉じ忘れても、空行・確かな柱・役名つきの台詞で切る（後ろが全部迷いにならない）", () => {
      for (const cut of ["", "○公園", "◯公園", "花子「うん」", "花子：「うん」", "  花子「うん」"]) {
        const result = convertScriptText(["○駅前", "太郎「閉じ忘れ", cut, "二人、歩く。"].join("\n"), { roles: ["太郎", "花子"] });
        expect(result.text.split("\n")[3], cut).toBe(`${ZS}二人、歩く。`);
        expect(result.unsure, cut).toEqual([]);
      }
    });

    it("続きの中の字下げした行は、確かなト書きのまま（迷いに数えない）", () => {
      const text = `○駅前\n太郎「閉じ忘れ\n${ZS}太郎、立つ。\n花子「うん」`;
      expect(convertScriptText(text)).toEqual({ text, changed: [], unsure: [] });
    });
  });

  it("最初の柱より前の「名前：」は人物の表かもしれないので直さない。柱の無い原稿では今までどおり", () => {
    const table = ["登場人物", "太郎：高校生。17歳", "花子（17）：太郎の幼なじみ", "", "◯駅前", "太郎：行こう"];
    const result = convertScriptText(table.join("\n"), { roles: ["太郎", "花子"] });
    expect(result.changed.map((entry) => entry.line)).toEqual([5, 6]);
    expect(result.unsure.map((entry) => entry.line)).toEqual([1, 2, 3]);
    expect(convertScriptText("太郎：行こう\n花子：待って", { roles: ["太郎", "花子"] }).changed).toHaveLength(2);
  });

  describe("人物の表の見出し", () => {
    const HEADINGS = ["○登場人物", "●登場人物", "◎登場人物", "〇登場人物表", "◯キャスト", "○配役", "●人物", "○登場人物（第1話）"];

    it("「○登場人物」などは最初の柱に数えず、表の行も見出しも書き換えない", () => {
      for (const heading of HEADINGS) {
        const text = [heading, "太郎：高校生。17歳", "花子（17）：太郎の幼なじみ", "", "◯駅前（夜）", "太郎：行こう"].join("\n");
        const result = convertScriptText(text, { roles: ["太郎", "花子"] });
        expect(result.changed.map((entry) => entry.line), heading).toEqual([5, 6]);
      }
      // 人物の名前で始まるだけの柱は、見出しではない
      expect(convertScriptText("◯人物画の部屋\n太郎：行こう", { roles: ["太郎"] }).changed).toHaveLength(2);
    });

    it("後ろに柱が無いときは、見出しから次の空行までを表とみなす", () => {
      const result = convertScriptText("●登場人物\n太郎：高校生\n\n太郎：行こう", { roles: ["太郎"] });
      expect(result.changed.map((entry) => entry.line)).toEqual([4]);
    });
  });

  it("音の語と同じ名前の人物がいれば、人物を先に見る。いなければ音・転換", () => {
    const text = "○駅前\nM「やあ」\nM：「行こう」\nM：行こう\nM　雨が遠ざかる";
    expect(convertScriptText(text, { roles: ["M"] }).text).toBe(
      `○駅前\nM「やあ」\nM「行こう」\nM「行こう」\n${ZS}M　雨が遠ざかる`
    );
    // 本文の「ＳＥ「雷」」は、人物の ＳＥ さんがいる証拠にしない
    expect(convertScriptText("○駅前\nＳＥ「雷」\nＳＥ：「雨」").text).toBe(`○駅前\nＳＥ「雷」\n${ZS}ＳＥ：「雨」`);
  });

  it("二重かぎの台詞が閉じていないときも、閉じるまで直さない", () => {
    const result = convertScriptText("○駅前\n太郎『長い台詞。\n途中の文。\n終わり。』\n二人、歩く。", { roles: ["太郎"] });
    expect(result.changed.map((entry) => entry.line)).toEqual([5]);
    expect(result.unsure.map((entry) => entry.line)).toEqual([2, 3, 4]);
    // 「：」で始めた台詞の次の行は、手がかりが無いので今のまま
    expect(convertScriptText("○駅前\n太郎：長い台詞。\n途中の文。", { roles: ["太郎"] }).changed).toHaveLength(2);
  });

  it("本文の途中に【第2章】などがあって、そこから後ろが対象外になるときは、その行を返す", () => {
    const text = "【タイトル】\nあ\n\n【本文】\n◯駅前\n【第2章】\n◯学校\n";
    expect(convertScriptText(text)).toMatchObject({ stoppedAt: { line: 6, text: "【第2章】" } });
    // 後書き・リアクションは、もともと本文ではない
    for (const label of ["【後書き】", "【リアクション】"]) {
      expect(convertScriptText(text.replace("【第2章】", label)).stoppedAt, label).toBeUndefined();
    }
    expect(convertScriptText("◯駅前\n【第2章】\n◯学校").stoppedAt).toBeUndefined();
  });

  it("音・転換の語に「：「」が続く行は、台詞でなく音・転換に読む", () => {
    expect(convertScriptText("ＳＥ：「ゴロゴロ」\n字幕：「十年後」\nSE：雷「ゴロゴロ」").text).toBe(
      `${ZS}ＳＥ：「ゴロゴロ」\n${ZS}字幕：「十年後」\n${ZS}SE：雷「ゴロゴロ」`
    );
  });

  it("かっこだけの短い行（番号・了・つづく）と、字下げした●に触らない", () => {
    const text = ["（1）", "（了）", "（つづく）", "（終）", "(memo)", "（太郎のメモ：ここは削る）", "  ●買い物", "\t●メモ"].join("\n");
    const result = convertScriptText(text);
    expect(result.changed).toEqual([]);
    expect(result.unsure).toHaveLength(8);
    // 動きの文（読点・句点のあるもの）は、今までどおりト書き
    expect(convertScriptText("（太郎、立つ）\n（太郎が立つ。）").changed).toHaveLength(2);
  });

  it("半角と全角の空白が重なった字下げは、全角1つにそろえる（空白を重ねない）", () => {
    expect(convertScriptText(`  ${ZS}二重の字下げ。`).text).toBe(`${ZS}二重の字下げ。`);
    expect(convertScriptText(` ${ZS} 太郎「行こう」`, { roles: ["太郎"] }).text).toBe(`${ZS}太郎「行こう」`);
  });

  it("設定資料の人物の名前を渡すと「名前：」が直る", () => {
    expect(convertScriptText("太郎：行こう").changed).toEqual([]);
    expect(convertScriptText("太郎：行こう", { roles: ["太郎"] }).text).toBe("太郎「行こう」");
  });

  it("2度かけて変わらない（見本と、行の部品をでたらめに組んだ3000本）", () => {
    const check = (text: string, roles: string[]): void => {
      const once = convertScriptText(text, { roles });
      const twice = convertScriptText(once.text, { roles });
      expect(twice.text, JSON.stringify(text)).toBe(once.text);
      expect(twice.changed, JSON.stringify(text)).toEqual([]);
      // 行の数と改行の並びは変わらない
      expect(once.text.match(/\r\n|\n|\r/g)).toEqual(text.match(/\r\n|\n|\r/g));
    };
    check(SCRIPT_SAMPLE.map(([line]) => line).join("\n"), []);

    // 種を決めた乱数（毎回同じ3000本で確かめる）
    let seed = 20261210;
    const next = (max: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * max);
    };
    const heads = ["", " ", "  ", "\t", ZS, "○", "〇", "◯", "●", "//", "SE ", "ＳＥ" + ZS, "Ｍ", "シーン1", "#2 ", "×　×　×"];
    // 「花代」は人物の一覧に無い名前。「花代：「…」」と「花代：…」と「  花代「…」」が同じ原稿に並ぶ
    const names = ["太郎", "太郎の声", "太郎（小声）", "みなと", "花代", "花代", "{千尋|ちひろ}", "注意", "とても長い名前の登場人物さん", ""];
    const joints = ["：", ":", ": ", "：　", "：「", "「", "、", "は「", "（", ""];
    const bodies = ["行こう", "行こう」", "「行こう」", "駅前（夜）", "歩く。", "", "ね。　うん", "夜）"];
    const pick = (list: readonly string[]): string => list[next(list.length)];
    for (let i = 0; i < 3000; i++) {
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
