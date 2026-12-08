import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { HELP_FAQ } from "../../../src/core/data/helpFaq";
import { CHANGELOG_FEATURES } from "../../../src/core/data/changelogFeatures";
import { workChatFeatureGuide } from "../../../src/core/workChatMaterials";
import {
  HELP_FAQ_BUDGET,
  HELP_FAQ_HEADING,
  HELP_FEATURES_BUDGET,
  HELP_MIN_SCORE,
  isProductQuestion,
  rankHelpFaq,
  selectHelpMaterials,
  type HelpData,
} from "../../../src/core/helpMaterials";
import { buildWorkChatPrompt, buildWorkChatSystemPrompt } from "../../../src/prompts/workChat";

/**
 * 「AIに相談」へ足したよくある質問・新しくできること（P-21 v3.41。設計書6.27.9）の選び方。
 *
 * 台は docs/measurements/2026-12-08-chat-help-probe-台.json（答えを開く前に書いた30問）。
 * - **B（言い換えの問い10問）**：対応する A の要点を持つ項に当たり、目次も渡す（話題を創作の相談にしない）
 * - **C（創作の相談10問）**：何も足さず、材料が直す前と1字も変わらない
 *
 * B と C を分けているのは点の下限ではなく、**問いが製品（道具）に触れているか**
 * （`isProductQuestion`）である。C1・C2 は語り手の項に 20〜30点が付き、B1（12.5点）より高い。
 */

const DATA: HelpData = { faq: HELP_FAQ, features: CHANGELOG_FEATURES };

const TABLE = JSON.parse(
  readFileSync("docs/measurements/2026-12-08-chat-help-probe-台.json", "utf8")
) as Record<"A" | "B" | "C", Array<{ id: string; q: string; of?: string }>>;

/**
 * B の各問いが当たるべき項（見出しの頭）。対応する A の要点（採点の決まりの「問いごとの要点」）を
 * 持つボットの faq.md の項（行は 2026-12-08 の faq.md）
 */
const TARGET: Record<string, string> = {
  // 1065 地の文の語り手
  B1: "一人称の小説で、地の文の語り手が誰かを設定資料に書けますか？",
  B2: "一人称の小説で、地の文の語り手が誰かを設定資料に書けますか？",
  // 1073 異字同訓
  B3: "「計る」と「測る」のような",
  B4: "「計る」と「測る」のような",
  // 1085 矛盾検知の場所の位置関係
  B5: "矛盾検知は、場所の位置関係",
  // 1093 Ollama のメモリの注意
  B6: "Ollama でモデルを選ぶと",
  // 1099 同期を確かめています
  B7: "起動すると「同期を確かめています…」",
  B9: "起動すると「同期を確かめています…」",
  // 1110 Mac のダッシュ
  B8: "Mac で、ダッシュ「――」が途中で切れて",
  // 940 GitHubから追加で入力欄
  B10: "「GitHubから追加」で、リポジトリの一覧が出ずに",
};

function guideOf(question: string, help: HelpData | null) {
  return workChatFeatureGuide(question, [], "author", help);
}

describe("言い換えの問い（台の B）は、対応する項に当たる", () => {
  test.each(TABLE.B.map((row) => [row.id, row.q] as const))("%s", (id, question) => {
    const guide = guideOf(question, DATA);
    expect(guide.help.hit).toBe(true);
    // 目次も渡す（創作の相談にしない）
    expect(guide.featureIndex).toBe(true);
    expect(guide.help.faq.some((title) => title.startsWith(TARGET[id]))).toBe(true);
    expect(guide.help.text).toContain(HELP_FAQ_HEADING);
    // 札は埋まっている（AI に {{道:…}} を見せない）
    expect(guide.help.text).not.toMatch(/\{\{(道|手順):/);
  });
});

describe("元の問い（台の A）も、対応する項に当たる", () => {
  test.each(TABLE.A.map((row) => [row.id, row.q] as const))("%s", (id, question) => {
    const guide = guideOf(question, DATA);
    const target = TARGET[`B${id.slice(1)}`];
    expect(guide.featureIndex).toBe(true);
    expect(guide.help.faq.some((title) => title.startsWith(target))).toBe(true);
  });
});

describe("創作の相談（台の C）には何も足さない", () => {
  test.each(TABLE.C.map((row) => [row.id, row.q] as const))("%s", (_id, question) => {
    const before = guideOf(question, null);
    const after = guideOf(question, DATA);
    expect(after.help.hit).toBe(false);
    expect(after.help.text).toBe("");
    // 話題・目次・説明・手順書きが、写しを渡さない回と1字も変わらない
    expect(after.topic).toBe(before.topic);
    expect(after.text).toBe(before.text);
    expect(after.featureIndex).toBe(before.featureIndex);
    // 頼み方の文（システム側・本文側）も変わらない
    const system = (help: boolean) =>
      buildWorkChatSystemPrompt({ featureIndex: after.featureIndex, paid: false, helpMaterials: help });
    expect(system(after.help.text.length > 0)).toBe(system(false));
    const user = (helpMaterials?: string) =>
      buildWorkChatPrompt({
        workTitle: "作品",
        contextKind: "outside",
        contextLabel: "作品のファイル以外",
        excerpt: "",
        excerptTruncated: false,
        fromSelection: false,
        reference: [],
        history: [],
        question,
        featureGuide: after.text,
        ...(helpMaterials ? { helpMaterials } : {}),
      });
    expect(user(after.help.text || undefined)).toBe(user(undefined));
  });

  test("C は語り手などの項に字面では近い——分けているのは製品に触れているかの判定", () => {
    // 下限で分けていない証拠。下限だけに頼る形へ戻すと、C1・C2 が当たる
    const c1 = TABLE.C.find((row) => row.id === "C1")?.q ?? "";
    expect(rankHelpFaq(c1, HELP_FAQ)[0].score).toBeGreaterThan(HELP_MIN_SCORE);
    for (const row of TABLE.C) expect(isProductQuestion([row.q])).toBe(false);
  });
});

describe("創作の相談を、道具に頼む形に変えたとき", () => {
  // 作品の相談の言い回しの「〜してもらえますか」は、製品に触れている印にしない
  test.each([
    "主人公と親友がどちらも「僕」なので、読者に語り手を分かってもらえますか",
    "登場人物が増えてきました。読者に名前を覚えてもらえるでしょうか",
    "この伏線で読者に納得してもらえますか",
    "書き出しのコツを教えてもらえますか",
  ])("%s", (question) => {
    const after = guideOf(question, DATA);
    expect(after.help.hit).toBe(false);
    expect(after.text).toBe(guideOf(question, null).text);
  });

  /*
    **「AI」の語が入ると、創作の相談でも当たる**（いまの動き。2026-12-08）。
    「AIに見てもらえますか」は、製品の機能で見るのか、相談の AI に読んでほしいのかを字面で分けられない。
    言い換えの問い（台の B1・B5）が「AI」だけを手がかりに当たっているので、ここを絞ると B が外れる。
    足した材料の見出しと使い方の節で「作品の相談には使わない」と伝えている
  */
  test.each([
    ["C1", "主人公と親友がどちらも「僕」なので、読者が地の文の語り手を見失わないか心配です。AIに見てもらえますか"],
    ["C3", "港町から北の砦まで徒歩で三日という設定です。道中の場面が退屈でないか、AIに見てもらえますか"],
  ])("%s＋AI：当たる（いまの動き）", (_id, question) => {
    expect(guideOf(question, DATA).help.hit).toBe(true);
  });
});

describe("当たりの無い問い・写しの無い回", () => {
  test("写しは相談を送るときに読み込める（拡張機能は動的 import）", async () => {
    const { loadHelpData } = await import("../../../src/core/helpMaterials");
    const data = await loadHelpData();
    expect(data.faq.length).toBe(HELP_FAQ.length);
    expect(data.features.length).toBe(CHANGELOG_FEATURES.length);
  });

  test("写しを読めなかった回（null）は、今までどおりの材料", () => {
    const question = TABLE.B[0].q;
    const guide = guideOf(question, null);
    expect(guide.help.hit).toBe(false);
    expect(guide.help.text).toBe("");
  });

  test("字数は予算に収まる（見出しを含めて）", () => {
    for (const row of [...TABLE.A, ...TABLE.B]) {
      const help = selectHelpMaterials({
        question: row.q,
        data: DATA,
        mode: "author",
        runtimeAllowsProcesses: true,
      });
      expect(help.faqChars).toBeLessThanOrEqual(HELP_FAQ_BUDGET);
      expect(help.featureChars).toBeLessThanOrEqual(HELP_FEATURES_BUDGET);
      expect(help.text.length).toBe(help.faqChars + help.featureChars + (help.faqChars && help.featureChars ? 2 : 0));
    }
  });
});

describe("当たったときの頼み方", () => {
  test("システム側の使い方の節に、先に見る・目次に無くても在る・前置きを書かない、を足す", () => {
    const withHelp = buildWorkChatSystemPrompt({ featureIndex: true, paid: false, helpMaterials: true });
    const without = buildWorkChatSystemPrompt({ featureIndex: true, paid: false });
    expect(withHelp.length).toBeGreaterThan(without.length);
    expect(withHelp).toContain("目次に無くても在ります");
    expect(withHelp).toContain("更新を勧めないこと");
    // 足さない回は以前と同じ（既定は足さない）
    expect(buildWorkChatSystemPrompt({ featureIndex: true, paid: false, helpMaterials: false })).toBe(without);
  });

  test("本文側では、目次と説明のあと（いちばん末尾）に置く", () => {
    const guide = guideOf(TABLE.B[6].q, DATA);
    const prompt = buildWorkChatPrompt({
      workTitle: "作品",
      contextKind: "outside",
      contextLabel: "作品のファイル以外",
      excerpt: "",
      excerptTruncated: false,
      fromSelection: false,
      reference: [],
      history: [],
      question: TABLE.B[6].q,
      featureGuide: guide.text,
      helpMaterials: guide.help.text,
    });
    expect(prompt.endsWith(guide.help.text)).toBe(true);
    expect(prompt.indexOf("【作者からの相談】")).toBeLessThan(prompt.indexOf(HELP_FAQ_HEADING));
  });
});
