import { describe, expect, it } from "vitest";
import { parseVerifyOutcome } from "../../../src/core/contradictionVerifyValidation";
import {
  factVerifyPromptVersion,
  factVerifySourceOf,
  knowledgeVerifyMaterialOf,
} from "../../../src/core/factContradictionFlow";
import {
  buildContradictionVerifyPrompt,
  CONTRADICTION_VERIFY_VERSION,
  VERIFY_KNOWLEDGE_KEEP_SENTENCES,
  VERIFY_KNOWLEDGE_SOURCE_NOTE,
  VERIFY_REJECT_REASONS,
  VERIFY_SPEECH_NOTE,
  verifyRejectReasonsFor,
} from "../../../src/prompts/contradictionVerify";

/**
 * P-12b knowledge 1.0：知識の照合（事実の照合の `findKnowledgeViolations`）から来た指摘にだけ、
 * 確かめの文面を分ける（2026-12-23 の「対」の台の測り、chishiki-04）。
 * ほかの照合の文面が変わらないことは `contradictionVerifyUnchanged.test.ts` が見張る。
 */
const READING =
  "第1話 3行目でサカキが『番号』に触れているが、知ったのは第2話 3行目である";
const SPOKEN = "2: エンジが、つまみを回しては首をひねる。\n3: 「番号は七、二、九ですよ」とサカキは言った。";

const INPUT = {
  chapterLabel: "第2話",
  contextWithLineNumbers: "3: サカキはそこで初めて、金庫の番号を知った。",
  excerpt: "サカキはそこで初めて、金庫の番号を知った。",
  settingSays: "第1話 3行目・台詞：台詞＝番号は七、二、九ですよ",
  textSays: "第2話 3行目・地の文：knowledge＝金庫の番号",
  category: "知識",
  settingKnownAt: "第1話",
  source: "knowledge" as const,
  knowledge: { speaker: "サカキ", reading: READING, spokenContext: SPOKEN },
};

describe("知識の照合の文面（knowledge 1.0）", () => {
  const prompt = buildContradictionVerifyPrompt(INPUT);

  it("問い・口にした人物・コードの読み・口にした箇所の前後を渡す", () => {
    expect(prompt).toContain(VERIFY_KNOWLEDGE_SOURCE_NOTE);
    expect(prompt).toContain("この人物が、口にした時点でその事柄を知り得たか");
    expect(prompt).toContain("【口にした人物】\nサカキ");
    expect(prompt).toContain(`【コードの読み】\n${READING}`);
    expect(prompt).toContain(`【口にした箇所の前後】\n${SPOKEN}`);
  });

  it("取り下げてよい理由を、本文に書いてある場合に限る", () => {
    for (const word of ["かまをかけた", "推し量った", "立ち聞きした"]) expect(prompt).toContain(word);
    expect(prompt).toContain("口にした事柄と、あとで知った事柄が別のもの");
    expect(prompt).toContain("前からの考えが確信に変わったこと");
    // 本命の説明（知らない・思い違いの「可能性」）は、知る前の台詞の全部に当てはまる
    expect(prompt).not.toContain("思い違いをしている・偽っている可能性がある場合");
    expect(prompt).not.toContain("人物の身の上が先へ進むのは矛盾ではありません");
    expect(prompt).not.toContain(VERIFY_SPEECH_NOTE);
  });

  it("書かれていない手だての想像を禁じ、「迷ったら却下」は残す", () => {
    expect(prompt).toContain("本文に書かれていない手だて");
    expect(prompt).toContain("想像して補わないでください");
    expect(prompt).toContain("迷ったら却下してください。");
  });

  it("却下の理由から「まだ明かされていない」と「設定が古い」を外す（大小とも）", () => {
    for (const smallModel of [false, true]) {
      expect(
        verifyRejectReasonsFor({ settingKnownAt: "第1話", smallModel, source: "knowledge" })
      ).toEqual(["発言者の誤り", "作中の変化", "引用が本文と違う", "そもそも食い違っていない"]);
    }
  });

  it("材料が読めなければ、その欄を出さない", () => {
    const bare = buildContradictionVerifyPrompt({
      ...INPUT,
      knowledge: { speaker: "", reading: READING, spokenContext: "" },
    });
    expect(bare).not.toContain("【口にした人物】");
    expect(bare).not.toContain("【口にした箇所の前後】");
  });

  it("出どころと「残せ」の文に、却下の理由の語を含めない（指示の言葉は答えに返ってくる）", () => {
    for (const text of [VERIFY_KNOWLEDGE_SOURCE_NOTE, ...VERIFY_KNOWLEDGE_KEEP_SENTENCES]) {
      for (const reason of VERIFY_REJECT_REASONS) expect(text).not.toContain(reason);
    }
  });

  it("「残せ」の文を写したまま却下してきたら、判断できなかったものとする", () => {
    for (const explanation of VERIFY_KNOWLEDGE_KEEP_SENTENCES) {
      const outcome = parseVerifyOutcome(
        JSON.stringify({ verdict: "却下", reason: "発言者の誤り", explanation, confidence: "high" })
      );
      expect(outcome.undecided).toBe(true);
    }
  });

  it("origin が knowledge の候補だけ knowledge の文面と版", () => {
    expect(factVerifySourceOf({ origin: "knowledge" })).toBe("knowledge");
    expect(factVerifySourceOf({})).toBe("settled");
    expect(factVerifyPromptVersion("knowledge")).toBe(`${CONTRADICTION_VERIFY_VERSION}:knowledge1.0`);
  });

  it("材料は、名前と、口にした行の前後5行", () => {
    const text = Array.from({ length: 20 }, (_, index) => `行${index + 1}`).join("\n");
    const candidate = { origin: "knowledge" as const, reason: READING, subject: "char_0001" };
    const material = knowledgeVerifyMaterialOf({
      candidate,
      leftPlace: { filePath: "a.txt", line: 10 },
      leftSourceText: text,
      names: new Map([["char_0001", "サカキ"]]),
    });
    expect(material?.speaker).toBe("サカキ");
    expect(material?.spokenContext.split("\n")).toHaveLength(11);
    expect(material?.spokenContext).toContain("5: 行5");
    expect(knowledgeVerifyMaterialOf({ candidate: { reason: "", subject: "x" } })).toBeUndefined();
  });
});
