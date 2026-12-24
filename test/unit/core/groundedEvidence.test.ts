import { describe, expect, test } from "vitest";
import { evidenceSegments, isGroundedInChunk } from "../../../src/core/groundedEvidence";

/**
 * 本文にある引用を「本文に無い」と落とさないこと（2026-12-24 の測り。能力の見逃しの多くがこれだった）。
 * **捏造は今までどおり落とす**——緩めすぎて、本文に無い引用が通らないかも一緒に見る。
 */
const TEXT = "婆は指を立てた。\n「縛！」\n　声が糸になって影に絡みつく。\n「薙ぎ！」\n　影は二つに裂かれて散った。\n「はい」と湊は答えた。\n";

describe("引用の頭に残った閉じかっこ", () => {
  test("AI が台詞と地の文を1つの引用にまとめても、地の文の断片が本文と合う", () => {
    const evidence = "「『縛！』　声が糸になって影に絡みつく。」";
    expect(evidenceSegments(evidence)).toEqual(["声が糸になって影に絡みつく"]);
    expect(isGroundedInChunk(["縛"], evidence, TEXT)).toBe(true);
  });

  test("本文に無い地の文なら、今までどおり落とす", () => {
    expect(isGroundedInChunk(["縛"], "「『縛！』　声が鎖になって影を締めあげる。」", TEXT)).toBe(false);
  });
});

describe("短い引用（技の名前を叫ぶだけの台詞）", () => {
  test("名前を含む4文字以上の引用が、かっこも記号もそのまま本文にあれば通す", () => {
    expect(isGroundedInChunk(["縛"], "「縛！」", TEXT)).toBe(true);
    expect(isGroundedInChunk(["薙ぎ"], "「薙ぎ！」", TEXT)).toBe(true);
  });

  test("名前を含まない短い返事は、根拠にしない", () => {
    expect(isGroundedInChunk(["湊"], "「はい」", TEXT)).toBe(false);
  });

  test("本文に無い叫び・短すぎる引用・空の引用は落とす", () => {
    expect(isGroundedInChunk(["薙ぎ"], "「薙ぎ払え！」", TEXT)).toBe(false);
    expect(isGroundedInChunk(["縛"], "縛！", TEXT)).toBe(false);
    expect(isGroundedInChunk(["縛"], "", TEXT)).toBe(false);
    expect(isGroundedInChunk(["縛"], null, TEXT)).toBe(false);
  });

  test("名前そのものが本文に無ければ、引用が合っても落とす", () => {
    expect(isGroundedInChunk(["雷鳴"], "「縛！」", TEXT)).toBe(false);
  });
});
