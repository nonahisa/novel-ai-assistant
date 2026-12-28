import { describe, expect, test } from "vitest";
import { CHANGELOG_FEATURES } from "../../../src/core/data/changelogFeatures";
import { HELP_FAQ } from "../../../src/core/data/helpFaq";
import { findAction } from "../../../src/core/actionTree";
import { selectHelpMaterials, type HelpData } from "../../../src/core/helpMaterials";
import { PC_MEMORY_HELP, asksAboutHeavyPc, pcMemoryRest } from "../../../src/core/pcMemoryHelp";
import { workChatFeatureGuide } from "../../../src/core/workChatMaterials";

/** 「パソコンが重い」への説明（作者の決定 D0120。設計書6.27.9） */
const DATA: HelpData = { faq: HELP_FAQ, features: CHANGELOG_FEATURES };
const guideOf = (question: string, data: HelpData | null) => workChatFeatureGuide(question, [], "author", data);

describe("機械が重い問いに当たる", () => {
  test.each([
    "PC が重い",
    "PCが重いです",
    "パソコンが重くなりました。どうすればいいですか？",
    "メモリーが足りない",
    "メモリ不足と出ます",
    "メモリーを空けるにはどうすればいいですか",
    "メモリの使用量が多い",
    "AI を使っていないのに重い",
    "AIを使っていないのに、パソコンが重いです",
    "使っていないのに重いのはなぜ？",
    "動作が遅い",
    "最近動作が重いです",
    "VS Code がもたつきます",
    "この話を開くと VS Code が重い",
    "登場人物を抽出するとパソコンが重い",
  ])("%s", (question) => {
    const guide = guideOf(question, DATA);
    expect(guide.help.hit).toBe(true);
    // いちばん近い説明として渡る。目次も落とさない
    expect(guide.help.faq[0]).toBe(PC_MEMORY_HELP.title);
    expect(guide.featureIndex).toBe(true);
    // 操作の道が埋まっている
    const label = findAction("novelai.unloadLocalModels")?.label ?? "";
    expect(guide.help.text).toContain(`メニュー → 環境設定 → AI → ${label}`);
  });

  test("答えの順は、モデル → ほかのソフト → 自動起動 → 再起動。原因は決めつけない", () => {
    const at = ["モデルが載ったまま", "手元のAIを呼ぶソフト", "スタートアップ", "［再起動］"].map((word) =>
      PC_MEMORY_HELP.body.indexOf(word)
    );
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(PC_MEMORY_HELP.body).toContain("原因は1つとは限りません");
  });
});

describe("AI が途中の段で答えを終えたら、残りの段を添える", () => {
  const titles = [PC_MEMORY_HELP.title];
  test("1段目だけの答えには、2〜4段目を順に添える", () => {
    const rest = pcMemoryRest(titles, "手元のAIのモデルを解放してみてください。") ?? "";
    expect(rest.split("\n").slice(1).map((line) => line.slice(0, 2))).toEqual(["2.", "3.", "4."]);
    expect(rest).not.toContain("{{");
  });
  test("最後の段まで答えていれば添えない", () => {
    expect(pcMemoryRest(titles, "モデル、ほかのソフト、スタートアップ、再起動の順に")).toBeUndefined();
  });
  test("この説明を渡していない問いでは添えない", () => {
    expect(pcMemoryRest(["ほかの質問"], "モデルを下ろす")).toBeUndefined();
  });
});

describe("関係の無い問いには当たらず、渡す材料が1字も変わらない", () => {
  test.each([
    "文章が重い",
    "重い話になってしまいました",
    "この話、展開が遅いですか？",
    "主人公の動作が遅いのは不自然ですか",
    "動作が遅い敵をどう描けばいいですか",
    "アンドロイドのメモリーが足りない場面を書きたい",
    "思い出のメモリーカードを渡す場面",
    "難しい言葉は使っていないのに重い",
    "主人公のパソコンが重い、という出だしはどうですか",
    "NPC が重い鎧を着ている",
    "雰囲気が重すぎますか？",
    "足取りが重い理由を書いたほうがいいですか",
  ])("%s", (question) => {
    expect(asksAboutHeavyPc(question)).toBe(false);
    const before = guideOf(question, null);
    const after = guideOf(question, DATA);
    expect(after.help.hit).toBe(false);
    expect(after.help.text).toBe("");
    expect(after.text).toBe(before.text);
  });

  test("下ろす操作の無い編集者モードとブラウザ版では渡さず、札も漏らさない", () => {
    for (const [mode, runtimeAllowsProcesses] of [["editor", true], ["author", false]] as const) {
      const help = selectHelpMaterials({ question: "PC が重い", data: DATA, mode, runtimeAllowsProcesses });
      expect(help.faq).not.toContain(PC_MEMORY_HELP.title);
      expect(help.text).not.toContain("{{");
    }
  });

  test("ほかの使い方の問いには並べない", () => {
    const guide = guideOf("矛盾検知のボタンはどこですか", DATA);
    expect(guide.help.faq).not.toContain(PC_MEMORY_HELP.title);
  });
});
