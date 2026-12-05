import { describe, expect, test } from "vitest";
import { findIjiDokunCandidates } from "../../../src/core/ijiDokunScan";
import { CHECK_FEATURES } from "../../../src/core/proofreadingSuite";
import {
  IJI_DOKUN_CATEGORY,
  describeIjiDokunFinding,
  ijiDokunFindingOf,
  parseIjiDokunAnswers,
  validateIjiDokunAnswers,
} from "../../../src/core/ijiDokunValidation";
import {
  IJI_DOKUN_SOURCE_LINE,
  IJI_DOKUN_SOURCE_URL,
} from "../../../src/core/ijiDokunTable";
import {
  IJI_DOKUN_JUDGE_EXAMPLE,
  IJI_DOKUN_KEEP,
} from "../../../src/prompts/ijiDokunJudge";

/**
 * 異字同訓の2段目の答えの検算（設計書6.9.4、実装ルール3）。
 *
 * **答えの字が組に入っている・引用が本文にある・いまの字と違う**の3つが
 * 揃わなければ捨てる。指示の言葉（「そのまま」「答えない」）や出力例が
 * そのまま返ってくる前提で書く（CLAUDE.md の失敗3）。
 */

const TEXT = "朝、体重を計るのが日課だ。\n夜空に日が上る。";
const candidates = findIjiDokunCandidates(TEXT);

describe("読む", () => {
  test("answers の配列を読む。前後の飾りがあっても読む", () => {
    expect(parseIjiDokunAnswers('{"answers":[]}')).toEqual([]);
    expect(
      parseIjiDokunAnswers('```json\n{"answers":[{"id":1,"kanji":"量","quote":"体重を計る"}]}\n```')
    ).toHaveLength(1);
  });

  test("読めない答えは undefined", () => {
    expect(parseIjiDokunAnswers("わかりません")).toBeUndefined();
    expect(parseIjiDokunAnswers('{"answers":"なし"}')).toBeUndefined();
  });
});

describe("検算", () => {
  test("前提：2件拾えている", () => {
    expect(candidates.map((c) => c.target)).toEqual(["計る", "上る"]);
  });

  test("組の字で、いまと違い、引用が文にあるものだけ通す", () => {
    const result = validateIjiDokunAnswers(
      [
        { id: 1, kanji: "量", quote: "体重を計る" },
        { id: 2, kanji: "昇", quote: "日が上る" },
      ],
      candidates
    );
    expect(result.accepted.map((a) => a.member.label)).toEqual(["量る", "昇る"]);
    expect(result.rejected).toEqual([]);
  });

  test("組に無い字は捨てる", () => {
    const result = validateIjiDokunAnswers(
      [{ id: 1, kanji: "登", quote: "体重を計る" }],
      candidates
    );
    expect(result.accepted).toEqual([]);
    expect(result.rejected[0].reason).toBe("not_in_group");
  });

  test("いまの字と同じなら捨てる", () => {
    const result = validateIjiDokunAnswers(
      [{ id: 1, kanji: "計", quote: "体重を計る" }],
      candidates
    );
    expect(result.accepted).toEqual([]);
    expect(result.rejected[0].reason).toBe("same_as_current");
  });

  test("「そのまま」は指摘にしない（落とした数には入れない）", () => {
    const result = validateIjiDokunAnswers(
      [{ id: 1, kanji: IJI_DOKUN_KEEP, quote: "体重を計る" }],
      candidates
    );
    expect(result.accepted).toEqual([]);
    expect(result.rejected).toEqual([]);
    expect(result.keptCount).toBe(1);
  });

  test("指示の言葉が字の欄に返ってきたら捨てる", () => {
    for (const echoed of ["答えない", "なし", "不明", "量る", "", "空文字"]) {
      const result = validateIjiDokunAnswers(
        [{ id: 1, kanji: echoed, quote: "体重を計る" }],
        candidates
      );
      expect(result.accepted, echoed).toEqual([]);
    }
  });

  test("出力例がそのまま返ってきたら捨てる", () => {
    const result = validateIjiDokunAnswers(
      JSON.parse(IJI_DOKUN_JUDGE_EXAMPLE).answers,
      candidates
    );
    expect(result.accepted).toEqual([]);
  });

  test("引用が文に無い・引用がいまの語を含まないなら捨てる", () => {
    const missing = validateIjiDokunAnswers(
      [{ id: 1, kanji: "量", quote: "体重を量る" }],
      candidates
    );
    expect(missing.rejected[0].reason).toBe("ungrounded_quote");
    const elsewhere = validateIjiDokunAnswers(
      [{ id: 1, kanji: "量", quote: "日課だ" }],
      candidates
    );
    expect(elsewhere.rejected[0].reason).toBe("ungrounded_quote");
  });

  test("知らない番号・形の崩れ・同じ番号の二度目は捨てる", () => {
    const result = validateIjiDokunAnswers(
      [
        { id: 9, kanji: "量", quote: "体重を計る" },
        { id: "1", kanji: "量" },
        { id: 1, kanji: "量", quote: "体重を計る" },
        { id: 1, kanji: "測", quote: "体重を計る" },
      ],
      candidates
    );
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected.map((r) => r.reason)).toEqual([
      "unknown_id",
      "invalid_shape",
      "duplicate",
    ]);
  });
});

describe("分類名", () => {
  test("提案パネルの分類名が、まとめ実行の表と同じ", () => {
    // 拡張機能の登録側は分類名を文字のまま書く（まとめ実行の試験がその文字を読む）
    const check = CHECK_FEATURES.find((c) => c.id === "ijiDokun");
    expect(check?.category).toBe(IJI_DOKUN_CATEGORY);
    expect(IJI_DOKUN_CATEGORY).toBe("異字同訓");
  });
});

describe("指摘の形", () => {
  test("字だけを替えた修正案と、出典つきの説明を作る", () => {
    const [accepted] = validateIjiDokunAnswers(
      [{ id: 1, kanji: "量", quote: "体重を計る" }],
      candidates
    ).accepted;
    const finding = ijiDokunFindingOf(accepted);
    expect(finding).toMatchObject({
      line: 1,
      target: "計る",
      suggestion: "量る",
      reason: "異字同訓",
      confidence: "medium",
    });
    expect(finding.original).toContain("計る");
    expect(finding.explanation).toContain("使い分け例では");
    expect(finding.explanation).toContain("「量る」");
    expect(finding.explanation).toContain("意図した書き分けなら無視してください");
    expect(finding.explanation).toContain(IJI_DOKUN_SOURCE_URL);
    // 誤りと言い切らない
    expect(finding.explanation).not.toMatch(/誤り|間違い|正しくは/);
  });

  test("見本どおりの3行の文", () => {
    const [accepted] = validateIjiDokunAnswers(
      [{ id: 1, kanji: "量", quote: "体重を計る" }],
      candidates
    ).accepted;
    const lines = describeIjiDokunFinding(accepted).split("\n");
    expect(lines[0]).toMatch(/^「.*体重を計る」→「量る」？$/);
    expect(lines[1]).toBe(
      "使い分け例では、重さやかさ（体積）を確かめるとき・人の心のうちを察するときは「量る」。意図した書き分けなら無視してください。"
    );
    expect(lines[2]).toBe(IJI_DOKUN_SOURCE_LINE);
  });
});
