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
) as Record<"A" | "B" | "C" | "D", Array<{ id: string; q: string; of?: string }>>;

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

/** パネルと同じ組み方で、システム側と本文側の頼み方の文を組む */
function promptsOf(question: string, guide: ReturnType<typeof guideOf>) {
  return {
    system: buildWorkChatSystemPrompt({
      featureIndex: guide.featureIndex,
      paid: false,
      helpMaterials: guide.help.text.length > 0,
    }),
    user: buildWorkChatPrompt({
      workTitle: "作品",
      contextKind: "outside",
      contextLabel: "作品のファイル以外",
      excerpt: "",
      excerptTruncated: false,
      fromSelection: false,
      reference: [],
      history: [],
      question,
      featureGuide: guide.text,
      ...(guide.help.text ? { helpMaterials: guide.help.text } : {}),
    }),
  };
}

describe("創作の相談（台の C・D）には何も足さない", () => {
  test.each([...TABLE.C, ...TABLE.D].map((row) => [row.id, row.q] as const))("%s", (_id, question) => {
    // 写しを渡さない回（null。直す前と同じ材料）と、写しを渡した回を比べる
    const before = guideOf(question, null);
    const after = guideOf(question, DATA);
    expect(isProductQuestion([question])).toBe(false);
    expect(after.help.hit).toBe(false);
    expect(after.help.text).toBe("");
    // 話題・目次・説明・手順書きが1字も変わらない
    expect(after.topic).toBe(before.topic);
    expect(after.text).toBe(before.text);
    expect(after.featureIndex).toBe(before.featureIndex);
    // 頼み方の文（システム側・本文側）も変わらない
    expect(promptsOf(question, after)).toEqual(promptsOf(question, before));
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

  // 「AIに〜してもらえますか」は製品（AI の機能）に頼んでいる文なので、当たってよい
  test.each([
    ["C1", "主人公と親友がどちらも「僕」なので、読者が地の文の語り手を見失わないか心配です。AIに見てもらえますか"],
  ])("%s＋AIに頼む形：当たる", (_id, question) => {
    expect(guideOf(question, DATA).help.hit).toBe(true);
  });

  // AI が作中の物・題材のときは拾わない（台の D3 の形）
  test.each([
    "AIが主人公の小説を書いています。人間らしさをどこまで出すべきでしょう",
    "AIとの恋愛を描くとき、読者が共感できる距離感はどのくらいですか",
  ])("%s", (question) => {
    expect(isProductQuestion([question])).toBe(false);
  });
});

describe("直前の作者の発言（追い質問のときだけ足す）", () => {
  const turns = (text: string) => [{ role: "author" as const, text }];

  test("1回目が使い方の問いでも、2回目の創作の相談には付けない", () => {
    const c1 = TABLE.C.find((row) => row.id === "C1")?.q ?? "";
    const guide = workChatFeatureGuide(c1, turns("AIで誤字脱字を見てもらえますか"), "author", DATA);
    expect(guide.help.hit).toBe(false);
    expect(guide.help.text).toBe("");
  });

  test("1回目が使い方の問いで、2回目が追い質問（それはどこ）なら付ける", () => {
    const a4 = TABLE.A.find((row) => row.id === "A4")?.q ?? "";
    const guide = workChatFeatureGuide("それはどこにありますか", turns(a4), "author", DATA);
    expect(guide.help.hit).toBe(true);
    expect(guide.help.faq.some((title) => title.startsWith(TARGET.B4))).toBe(true);
  });

  // 「どこ」「どうやって」や「この」で始まる創作の問いは、追い質問ではない（2026-12-09）。
  // 直前が使い方の問いでも、直前の発言を足さない
  test.each([
    "主人公の動機はどうやって見せればいいですか",
    "この場面はどこで切ればいいですか",
  ])("1回目が使い方の問いでも、創作の問い（%s）には付けない", (question) => {
    const a4 = TABLE.A.find((row) => row.id === "A4")?.q ?? "";
    const guide = workChatFeatureGuide(question, turns(a4), "author", DATA);
    expect(guide.help.hit).toBe(false);
    expect(guide.help.text).toBe("");
  });
});

describe("当たりの無い問い・写しの無い回", () => {
  test("写しの中に書かれた版は、この拡張機能の版を超えない（ボットが先の版を書いた日に気づく）", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    const num = (v: string) => v.split(".").map(Number);
    const newer = (a: string, b: string) => {
      const [x, y] = [num(a), num(b)];
      for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
      return false;
    };
    // VS Code の版（「VS Code 1.90.0 以降」）は数えない
    const versions = HELP_FAQ.flatMap((item) => {
      const text = `${item.title}\n${item.body}`;
      return [...text.matchAll(/(?<![\d.])(\d+\.\d+\.\d+)(?![\d.])/g)]
        .filter((m) => !/VS ?Code\s*$/.test(text.slice(Math.max(0, (m.index ?? 0) - 12), m.index)))
        .map((m) => m[1]);
    });
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.filter((v) => newer(v, pkg.version))).toEqual([]);
  });

  test("写しは相談を送るときに読み込める（拡張機能は動的 import）", async () => {
    const { loadHelpData } = await import("../../../src/core/helpMaterials");
    const data = await loadHelpData();
    expect(data.faq.length).toBe(HELP_FAQ.length);
    expect(data.features.length).toBe(CHANGELOG_FEATURES.length);
  });

  test("前のメニューの名前は、いまの名前で渡す。1つにまとめたと書いた項だけは残す", () => {
    const old = /詳細メニュー|簡単ステップメニュー|編集者メニュー/;
    const textOf = (question: string) =>
      selectHelpMaterials({ question, data: DATA, mode: "author", runtimeAllowsProcesses: true }).text;
    const gray = textOf("メニューの項目が灰色になり、「AI未設定」「AIに届かない」「鍵が使えない」と出ます");
    expect(gray).toContain("■ メニューの項目が灰色になり");
    // まとめたと書いた項と、前の操作の行き先を書いた項だけは、前の名前のまま
    const others = (text: string) => text.split("\n").filter((line) => !/1つの「メニュー」にまとめました|）前のメニューにあった操作/.test(line)).join("\n");
    expect(others(gray)).not.toMatch(old);
    const neo = textOf("この拡張機能で、作品の全話をネオページの一括インポートで読める txt に書き出せますか？");
    expect(neo).toContain("メニューの「投稿脱稿」→「投稿・出力」→「ネオページ一括出力」");
    expect(others(neo)).not.toMatch(old);
    const menus = textOf("前のメニューにあった操作は、どこですか");
    expect(menus).toMatch(/1つの「メニュー」にまとめました/);
    expect(menus).toMatch(old);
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
    expect(withHelp).toContain("目次に名前が無いことだけを理由に");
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
