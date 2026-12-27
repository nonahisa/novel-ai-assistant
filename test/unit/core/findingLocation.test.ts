import { describe, expect, test } from "vitest";
import {
  locateFinding,
  locateFindings,
} from "../../../src/core/findingLocation";
import { resolveFindings, type Finding } from "../../../src/models/finding";

/**
 * 残した指摘の位置を、開くたびに探し直す（設計書6.96.3）。
 *
 * **行番号を鍵にしない。** 三日ぶんの編集に耐えるため、原文を本文から
 * 探し直す。結末は3つしかない——**見つかった**（そのまま出す）／
 * **動いた**（位置を更新して出す）／**消えた**（その指摘を捨てる）。
 */

/** 3行目に原文が在る本文 */
const text = [
  "　朝の廊下は静かだった。", // 1
  "", // 2
  "　彼女は振り返らなかった。", // 3
  "", // 4
  "　窓の外で鐘が鳴る。", // 5
].join("\n");

function finding(overrides: Partial<Finding> = {}): Finding {
  const base: Finding = {
    id: "f1",
    time: "2026-09-19T09:00:00.000Z",
    file: "本文/episode_0001.txt",
    hintLine: 3,
    original: "　彼女は振り返らなかった。",
    target: "振り返らなかった",
    suggestion: "振りかえらなかった",
    before: "　朝の廊下は静かだった。",
    after: "　窓の外で鐘が鳴る。",
    message: "送り仮名",
    category: "typo",
    label: "誤字脱字",
  };
  return { ...base, ...overrides };
}

describe("3つの結末", () => {
  test("見つかった——保存してあった行に、そのまま在る", () => {
    expect(locateFinding(finding(), text)).toEqual({
      status: "found",
      line: 3,
    });
  });

  test("動いた——前に2行足されていれば、新しい行を返す", () => {
    const grown = ["追加1", "追加2", ...text.split("\n")].join("\n");

    expect(locateFinding(finding(), grown)).toEqual({
      status: "moved",
      line: 5,
    });
  });

  test("動いた——前が削られていても、新しい行を返す", () => {
    const shrunk = ["　彼女は振り返らなかった。", "　窓の外で鐘が鳴る。"].join(
      "\n"
    );

    expect(locateFinding(finding(), shrunk)).toEqual({
      status: "moved",
      line: 1,
    });
  });

  /** **当て推量で置かない**（6.96.6）。存在しない場所を指す指摘は害しかない */
  test("消えた——作者が直してしまえば、原文はもう本文に無い", () => {
    const fixed = text.replace(
      "　彼女は振り返らなかった。",
      "　彼女は振りかえらなかった。"
    );

    expect(locateFinding(finding(), fixed)).toEqual({ status: "lost" });
  });

  test("消えた——その話ごと書き直されていても、捨てるだけ", () => {
    expect(locateFinding(finding(), "まるごと別の本文です。")).toEqual({
      status: "lost",
    });
  });

  /** 原文が空なら、どの行にも「在る」ことになってしまう */
  test("消えた——原文が空の指摘は、位置を決めない", () => {
    expect(locateFinding(finding({ original: "" }), text)).toEqual({
      status: "lost",
    });
  });
});

describe("前後の文脈で絞る", () => {
  /**
   * **同じ語が何度も出る作品**でどれかを特定するために持っている
   * （6.96.3）。数日たつと `hintLine` は当てにならないので、
   * **近さだけでは近くの別の一致を採ってしまう。**
   */
  const twice = [
    "　夜の教室は静かだった。", // 1
    "　彼女は振り返らなかった。", // 2  ← こちらが本命
    "　鍵の音が響く。", // 3
    "　朝の廊下は騒がしかった。", // 4
    "　彼女は振り返らなかった。", // 5
    "　誰も呼び止めなかった。", // 6
  ].join("\n");

  test("文脈が合うほうを採る（行番号が近いのは別のほうでも）", () => {
    const located = locateFinding(
      finding({
        hintLine: 5, // 近いのは5行目だが、前後の本文は2行目のもの
        before: "　夜の教室は静かだった。",
        after: "　鍵の音が響く。",
      }),
      twice
    );

    expect(located).toEqual({ status: "moved", line: 2 });
  });

  test("前だけしか持っていなくても絞れる", () => {
    expect(
      locateFinding(
        finding({ hintLine: 5, before: "　夜の教室は静かだった。", after: "" }),
        twice
      )
    ).toEqual({ status: "moved", line: 2 });
  });

  test("後ろだけしか持っていなくても絞れる", () => {
    expect(
      locateFinding(
        finding({ hintLine: 2, before: "", after: "　誰も呼び止めなかった。" }),
        twice
      )
    ).toEqual({ status: "moved", line: 5 });
  });

  /**
   * **文脈のほうが古びていることもある。** 合う候補が1つも無いからと
   * いって「消えた」ことにはしない——原文は在るのだから、近さで決める。
   */
  test("文脈がどれにも合わなければ、近さで決める（捨てない）", () => {
    expect(
      locateFinding(
        finding({
          hintLine: 5,
          before: "いまはもう無い一行",
          after: "これも無い",
        }),
        twice
      )
      // 近いのは5行目。文脈で絞れなくても「消えた」にはしない
    ).toEqual({ status: "found", line: 5 });
  });

  /** 原稿は段落の間に空行を挟む。隣をそのまま見ると空文字どうしで当たる */
  test("段落の間の空行は飛ばして、中身のある隣の行と比べる", () => {
    const spaced = [
      "　朝の廊下は静かだった。", // 1
      "",
      "　彼女は振り返らなかった。", // 3
      "",
      "　窓の外で鐘が鳴る。", // 5
      "",
      "　朝の廊下は静かだった。", // 7
      "",
      "　彼女は振り返らなかった。", // 9
      "",
      "　別の一行。", // 11
    ].join("\n");

    expect(
      locateFinding(
        finding({ hintLine: 9, after: "　窓の外で鐘が鳴る。" }),
        spaced
      )
    ).toEqual({ status: "moved", line: 3 });
  });
});

/** 同じ文が2か所にあり、指した側だけを作者が手で消した（作者の知らせ 2026-12-28。1.35.2） */
describe("指した所から消えた文を、離れた所の同じ文へ付け替えない", () => {
  const lines = [
    "「顔を上げてください。課長が頭を下げなくても、対象の世帯です」", // 1 ← 残す側
    "",
    "　前の世界では、法律がすべてだった。", // 3
    "",
    "　課長が頭を下げなくても、結果は同じだろう。", // 5 ← 指摘
    "",
    "「では、私も助けていただけるのですか」", // 7
  ];
  const pointed = finding({
    hintLine: 5,
    original: "課長が頭を下げなくても、",
    target: "課長が頭を下げなくても、",
    suggestion: "",
    before: lines[2],
    after: lines[6],
  });
  const withLine = (line: string): string => lines.map((one, index) => (index === 4 ? line : one)).join("\n");

  test("まだ在れば、指した行", () => {
    expect(locateFinding(pointed, lines.join("\n"))).toEqual({ status: "found", line: 5 });
  });

  test("その文だけを消した・行ごと消した：消えた", () => {
    expect(locateFinding(pointed, withLine("　結果は同じだろう。"))).toEqual({ status: "lost" });
    expect(locateFinding(pointed, lines.filter((_, index) => index !== 4).join("\n"))).toEqual({ status: "lost" });
  });

  test("上の行が増えて、残した側が記録した行番号へ来ても、消えた", () => {
    expect(locateFinding(pointed, ["一", "二", "三", "四", withLine("　結果は同じだろう。")].join("\n"))).toEqual({ status: "lost" });
  });

  test("消したうえに、後ろの行も書き直した：消えた（前の行が残っていて、残した側はその隣に無い）", () => {
    const text = withLine("　結果は同じだろう。").replace(lines[6], "「助かります」");
    expect(locateFinding(pointed, text)).toEqual({ status: "lost" });
  });

  test("同じ検知が残した側も指していたなら、そちらを指す（番号が同じなので1件に畳まれている）", () => {
    const kept = { ...pointed, hintLine: 1, before: "", after: lines[2] };
    const viewOf = (time: string) =>
      resolveFindings([{ kind: "finding", ...kept, time }, { kind: "finding", ...pointed }])[0];
    expect(locateFinding(viewOf(pointed.time), withLine("　結果は同じだろう。"))).toEqual({ status: "moved", line: 1 });
    // 前の検知の記録は、行がずれただけかもしれないので数えない
    expect(locateFinding(viewOf("2026-09-18T09:00:00.000Z"), withLine("　結果は同じだろう。"))).toEqual({ status: "lost" });
  });

  test("前後の行を書き直しただけ・間に行を足しただけなら、指した文を捨てない", () => {
    expect(locateFinding(pointed, lines.join("\n").replace(lines[2], "　書き直した前の行。").replace(lines[6], "「助かります」"))).toEqual({
      status: "found",
      line: 5,
    });
    const text = [...lines.slice(0, 4), "　足した行。", "", lines[4], "", "　これも足した行。", "", lines[6]].join("\n");
    expect(locateFinding(pointed, text)).toEqual({ status: "moved", line: 7 });
  });
});

describe("まとめて位置を決める", () => {
  const texts = new Map([["本文/episode_0001.txt", text]]);

  test("消えたものは返らない", () => {
    const located = locateFindings(
      [
        finding({ id: "在る" }),
        finding({ id: "消えた", original: "本文のどこにも無い一文" }),
      ],
      texts
    );

    expect(located.map((entry) => entry.id)).toEqual(["在る"]);
  });

  /**
   * **本文が渡されていないファイルは、まだ見ていないだけである。**
   * 「消えた」と同じ扱いにすると、開いていない話の指摘が
   * 画面から永久に落ちる。
   */
  test("本文を渡していないファイルの指摘は、返らない（が捨ててもいない）", () => {
    const all = [finding({ file: "本文/episode_0009.txt" })];

    expect(locateFindings(all, texts)).toEqual([]);
    expect(all).toHaveLength(1);
  });

  /** **話数 → 行の順**（6.96.5）。種類では分けない */
  test("話数、そのなかは行の順に並ぶ", () => {
    const second = ["別の話の1行目", "　彼女は振り返らなかった。"].join("\n");
    const located = locateFindings(
      [
        finding({ id: "二話目", file: "本文/episode_0002.txt", hintLine: 2 }),
        finding({ id: "一話目の後ろ", original: "　窓の外で鐘が鳴る。", before: "　彼女は振り返らなかった。", after: "" }),
        finding({ id: "一話目の前", original: "　朝の廊下は静かだった。", before: "", after: "　彼女は振り返らなかった。" }),
      ],
      new Map([
        ["本文/episode_0001.txt", text],
        ["本文/episode_0002.txt", second],
      ])
    );

    expect(located.map((entry) => entry.id)).toEqual([
      "一話目の前",
      "一話目の後ろ",
      "二話目",
    ]);
  });
});
