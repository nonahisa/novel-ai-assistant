/**
 * 台本の画面の組みが、「台本の書式への変換」（設計書6.70.4）のための直しで悪くならないこと。
 *
 * 読み分け（`core/scriptReading.ts`）は、画面（脚本の面。6.70.3）と変換が共有する。変換のために
 * 「決めない」を増やすと、それまで台詞として組めていた行の色・揃え・場面の札が画面から消える
 * （2026-12-10 のレビュー：人物の資料の無い作品の「通行人A：「…」」）。**画面に効かせない慎重さは
 * `hold` で渡し、迷いにするのは変換の側。**
 *
 * 下の表は、直す前の版（1.15.8）の読みをそのまま書き出したもの。
 */
import { describe, expect, test } from "vitest";
import { normalizeScriptRole, readScriptText } from "../../../src/core/scriptReading";
import { readScriptSurface } from "../../../src/core/scriptSurface";

/** [行, 人物「太郎」を渡したとき, 渡さないとき]。中身は「種類/確かさ/音の印/話し手」 */
const BEFORE: ReadonlyArray<readonly [line: string, withRole: string, without: string]> = [
  ["○駅前・夜", "hashira/sure//", "hashira/sure//"],
  ["〇駅前", "hashira/sure//", "hashira/sure//"],
  ["◯駅前", "hashira/candidate//", "hashira/candidate//"],
  ["●駅前", "hashira/candidate//", "hashira/candidate//"],
  ["◎駅前", "hashira/candidate//", "hashira/candidate//"],
  ["  ○駅前", "togaki/candidate//", "togaki/candidate//"],
  ["  ◯駅前", "togaki/candidate//", "togaki/candidate//"],
  ["\t●駅前", "togaki/candidate//", "togaki/candidate//"],
  ["  ●買い物", "togaki/candidate//", "togaki/candidate//"],
  ["駅前（夜）", "hashira/candidate//", "hashira/candidate//"],
  ["シーン1", "hashira/candidate//", "hashira/candidate//"],
  ["#3", "hashira/candidate//", "hashira/candidate//"],
  ["　太郎、走る。", "togaki/sure//", "togaki/sure//"],
  ["　　深い字下げ。", "togaki/sure//", "togaki/sure//"],
  ["　●駅前", "togaki/sure//", "togaki/sure//"],
  ["  走る。", "togaki/candidate//", "togaki/candidate//"],
  ["  　走る。", "togaki/candidate//", "togaki/candidate//"],
  ["  二人、黙る（夜）", "togaki/candidate//", "togaki/candidate//"],
  ["二人、歩く。", "togaki/candidate//", "togaki/candidate//"],
  ["\t走る", "togaki/candidate//", "togaki/candidate//"],
  ["太郎「行こう」", "serifu/sure//太郎", "serifu/sure//太郎"],
  ["通行人A「え」", "serifu/sure//通行人A", "serifu/sure//通行人A"],
  ["太郎（小声）「行こう」", "serifu/sure//太郎", "serifu/sure//太郎"],
  ["太郎の声「もしもし」", "serifu/sure//太郎", "serifu/sure//太郎"],
  ["{太郎|たろう}「行こう」", "serifu/sure//太郎", "serifu/sure//太郎"],
  ["みなと「行こう」", "unsure/unsure//", "unsure/unsure//"],
  ["  太郎「や」", "togaki/candidate//", "togaki/candidate//"],
  ["  みなと「や」", "togaki/candidate//", "togaki/candidate//"],
  ["太郎：行こう", "serifu/candidate//太郎", "unsure/unsure//"],
  ["太郎: 行こう", "serifu/candidate//太郎", "unsure/unsure//"],
  ["太郎の声：行こう", "serifu/candidate//太郎", "unsure/unsure//"],
  ["  太郎：歩いた", "togaki/candidate//", "togaki/candidate//"],
  ["花代：いいえ", "unsure/unsure//", "unsure/unsure//"],
  ["  注意：ここは直す", "togaki/candidate//", "togaki/candidate//"],
  ["  注意：「直す」", "togaki/candidate//", "togaki/candidate//"],
  ["  通行人B：「や」", "togaki/candidate//", "togaki/candidate//"],
  ["太郎：「行こう」", "serifu/sure//太郎：", "serifu/sure//太郎："],
  ["太郎:「や」", "serifu/sure//太郎:", "serifu/sure//太郎:"],
  ["太郎：　「行こう」", "serifu/candidate//太郎", "unsure/unsure//"],
  ["通行人A：「行こう」", "serifu/sure//通行人A：", "serifu/sure//通行人A："],
  ["ナレーション：「昔々」", "serifu/sure//ナレーション：", "serifu/sure//ナレーション："],
  ["太郎Ｎ：「昔」", "serifu/sure//太郎Ｎ：", "serifu/sure//太郎Ｎ："],
  ["太郎の声：「もしもし」", "serifu/sure//太郎の声：", "serifu/sure//太郎の声："],
  ["太郎(17)：「あ」", "serifu/sure//太郎(17)：", "serifu/sure//太郎(17)："],
  ["太郎は：「行こう」", "serifu/sure//太郎は：", "serifu/sure//太郎は："],
  ["題名：「夜」", "serifu/sure//題名：", "serifu/sure//題名："],
  ["title: 「夜」", "unsure/unsure//", "unsure/unsure//"],
  ["太郎：「行こう」と言った。", "unsure/unsure//", "unsure/unsure//"],
  ["通行人A：「行こう」と言った。", "unsure/unsure//", "unsure/unsure//"],
  ["太郎：彼は「行こう」って", "unsure/unsure//", "unsure/unsure//"],
  ["太郎　「行こう」", "unsure/unsure//", "unsure/unsure//"],
  ["店員　「いらっしゃい」", "unsure/unsure//", "unsure/unsure//"],
  ["ＳＥ　雷", "togaki/candidate/cue/", "togaki/candidate/cue/"],
  ["ＳＥ「雷」", "serifu/sure//ＳＥ", "serifu/sure//ＳＥ"],
  ["ＳＥ：「雷」", "serifu/sure//ＳＥ：", "serifu/sure//ＳＥ："],
  ["ＳＥ：雷", "unsure/unsure//", "unsure/unsure//"],
  ["SE:「雷」", "serifu/sure//SE:", "serifu/sure//SE:"],
  ["BGM：「月光」", "serifu/sure//BGM：", "serifu/sure//BGM："],
  ["Ｍ「私」", "serifu/sure//Ｍ", "serifu/sure//Ｍ"],
  ["M：「あ」", "serifu/sure//M：", "serifu/sure//M："],
  ["Ｍ：私", "unsure/unsure//", "unsure/unsure//"],
  ["字幕：「十年後」", "serifu/sure//字幕：", "serifu/sure//字幕："],
  ["テロップ「十年後」", "serifu/sure//テロップ", "serifu/sure//テロップ"],
  ["×　×　×", "togaki/candidate/cue/", "togaki/candidate/cue/"],
  ["　ＳＥ　雷", "togaki/sure/cue/", "togaki/sure/cue/"],
  ["  ＳＥ　雷", "togaki/candidate/cue/", "togaki/candidate/cue/"],
  ["（太郎、立つ）", "unsure/unsure//", "unsure/unsure//"],
  ["（笑い声）", "unsure/unsure//", "unsure/unsure//"],
  ["（1）", "unsure/unsure//", "unsure/unsure//"],
  ["「だれ」", "unsure/unsure//", "unsure/unsure//"],
  ["「あ", "unsure/unsure//", "unsure/unsure//"],
  ["太郎「あ", "serifu/sure//太郎", "serifu/sure//太郎"],
  ["太郎『行こう』", "unsure/unsure//", "unsure/unsure//"],
  ["太郎『長い。", "togaki/candidate//", "togaki/candidate//"],
  ["太郎、走り出す", "unsure/unsure//", "unsure/unsure//"],
  ["駅前・夜", "unsure/unsure//", "unsure/unsure//"],
  ["", "blank/sure//", "blank/sure//"],
  ["  ", "blank/sure//", "blank/sure//"],
  ["// メモ", "memo/sure//", "memo/sure//"],
];

/** わざと変えた読み（行 → いまの種類）。ここに無い行の種類が変わったら、退行 */
const INTENDED: Record<string, string> = {
  // 半角空白で字下げしただけの柱・台詞は、ト書きでなく柱・台詞に読む
  "  ○駅前": "hashira",
  "  ◯駅前": "hashira",
  "  太郎「や」": "serifu",
  "  太郎：歩いた": "serifu",
  // 音・転換の語に「：」が続く行は、台詞でなく音・転換（色の印が付く）
  "ＳＥ：「雷」": "togaki",
  "SE:「雷」": "togaki",
  "BGM：「月光」": "togaki",
  "M：「あ」": "togaki",
  "字幕：「十年後」": "togaki",
};

describe("前の版で組めていた行は、いまも同じ種類・同じ話し手で組める", () => {
  for (const [index, roles] of [
    [1, ["太郎"]],
    [2, []],
  ] as const) {
    test(`人物の資料${roles.length > 0 ? "あり" : "なし"}`, () => {
      const worse: string[] = [];
      for (const row of BEFORE) {
        const line = row[0];
        const [kind, confidence, cue, role] = row[index].split("/");
        if (confidence === "unsure") continue;
        const now = readScriptText(line, roles).lines[0];
        // 人物でないと分からない「  太郎：歩いた」は、前と同じト書きのままでよい
        const allowed = [kind, INTENDED[line]];
        // 前の版は「太郎：「…」」の話し手を「太郎：」と数えていた。「：」を外した名前で比べる
        const speaker = normalizeScriptRole(role.replace(/[：:]$/, ""));
        const bad =
          now.confidence === "unsure" ||
          !allowed.includes(now.kind) ||
          (cue === "cue" && !now.cue) ||
          (now.kind === "serifu" && speaker !== "" && now.role !== speaker);
        if (bad) worse.push(`${JSON.stringify(line)}：前 ${row[index]} → いま ${now.kind}/${now.confidence}/${now.role ?? ""}`);
      }
      expect(worse).toEqual([]);
    });
  }
});

test("画面の組み：人物の資料に無い「名前：「…」」にも、色・揃え・場面の札が付く", () => {
  const text = "○駅前（夜）\n太郎：「行こう」\n通行人A：「どこへ」\nナレーション：「海へ」\n";
  for (const roles of [["太郎"], []]) {
    const surface = readScriptSurface(text, roles);
    expect(surface.unsure).toBe(0);
    expect(surface.scenes[0].roles).toEqual(["太郎", "通行人A", "ナレーション"]);
    const lines = new Map(surface.lines);
    expect(lines.get("通行人A：「どこへ」")).toMatchObject({ k: "serifu", n: 4, d: "：" });
    expect(lines.get("通行人A：「どこへ」")?.col).toBeTypeOf("number");
  }
});
