import { describe, expect, test } from "vitest";
import { chaptersForCandidate, evidenceSegments, isGroundedInChunk } from "../../../src/core/groundedEvidence";
import { mergeAdjacentChunks, splitIntoChunks } from "../../../src/core/chunker";

/**
 * 本文にある引用を「本文に無い」と落とさないこと（2026-12-24 の測り。能力の見逃しの多くがこれだった）。
 * **捏造は今までどおり落とす**——緩めすぎて、本文に無い引用が通らないかも一緒に見る。
 */
const TEXT = "婆は指を立てた。\n「縛！」\n　声が糸になって影に絡みつく。\n「薙ぎ！」\n　影は二つに裂かれて散った。\n「はい」と湊は答えた。\n";

describe("台詞と地の文を1つの引用にまとめた答え（中の「」が『』に替わる）", () => {
  test.each([
    ["叫びのあとの地の文", "縛", "「『縛！』　声が糸になって影に絡みつく。」"],
    ["記号で終わらない台詞のあとの地の文", "湊", "「『はい』と湊は答えた。」"],
    ["半角のかっこ", "湊", "｢はい｣と湊は答えた。"],
  ])("%s でも、本文にあれば通す", (_name, who, evidence) => {
    expect(isGroundedInChunk([who], evidence, TEXT)).toBe(true);
  });

  test("短い地の文も落とさない（閉じかっこを数に入れる）", () => {
    expect(isGroundedInChunk(["湊"], "「返事！」と叱る。", "湊は振り向いた。\n「返事！」と叱る。\n")).toBe(true);
  });

  test("作り話の引用が、本文の別の「〜と言った」と合わない", () => {
    expect(isGroundedInChunk(["湊"], "「全員撤退！」と言った。", "湊は黙った。\n嫌だと言った。\n")).toBe(false);
  });

  test("ほかの機能が使う切り方は変えない（作者の発言との照らし合わせを緩めない）", () => {
    expect(evidenceSegments("「雷鳴！」にしよう")).toEqual(["」にしよう"]);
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

  test("その叫びのある話にだけ、登場話数が付く（「原因」の字がある話には付かない）", () => {
    const texts = ["事故の原因を調べた。", "因縁の相手だった。", "婆が叫んだ。\n「因！」\n影が絡め取られた。", "原因は分からない。"];
    const [chunk] = mergeAdjacentChunks(
      texts.flatMap((text, index) => splitIntoChunks(`${index + 1}.txt`, text, index + 1, index + 1, { maxChars: 6000, memoMarkers: undefined })),
      { maxChars: 6000 }
    );
    expect(isGroundedInChunk(["因"], "「因！」", chunk.text)).toBe(true);
    expect(chaptersForCandidate(chunk, ["因"], "「因！」")).toEqual([3]);
  });

  test("名前そのものが本文に無ければ、引用が合っても落とす", () => {
    expect(isGroundedInChunk(["雷鳴"], "「縛！」", TEXT)).toBe(false);
  });
});
