import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { HELP_FAQ } from "../../../src/core/data/helpFaq";
import { CHANGELOG_FEATURES } from "../../../src/core/data/changelogFeatures";
import { workChatFeatureGuide } from "../../../src/core/workChatMaterials";
import { buildGuideBundles, NO_INDEX_NOTICE } from "../../../src/core/featureGuide";
import type { HelpData } from "../../../src/core/helpMaterials";
import { asksAboutProduct, operationNamesForTopic } from "../../../src/core/chatTopic";
import { selectGuideBundles } from "../../../src/core/guideSelect";
import { guideMenuEntries } from "../../../src/core/menuPath";

const BUNDLES = buildGuideBundles();
const NAMES = operationNamesForTopic(guideMenuEntries("author").map((entry) => entry.label));

/**
 * 創作の相談を、使い方の問いと取り違えない（設計書6.27.9。作者の答え 2026-12-09
 * 「別の直しとして進める。前後を同じ35問で測る」）。
 *
 * 話題の判定は、説明の束（`selectGuideBundles`）に1つでも当たると使い方の問い（howto）にしていた。
 * 束は機能の説明の語で当たるので、「世界」「時間」「登場」「人物」「出来事」「設定」「場面」を含む
 * 創作の相談も当たり、目次と操作の説明が付いた（台の C5・C9・C10・D4 が howto、C3・D2・D5 が unknown）。
 * C9 は 3回とも答えに人物抽出のボタンが付いた（docs/measurements/2026-12-09-chat-help-materials.md）。
 *
 * **両側を測る。** 創作の相談から目次が消えたことだけを見ると、何も渡さない実装が満点になる。
 * 台の使い方の20問（A・B）で目次と補足が渡り続けることも、同じ試験で見る。
 */

const DATA: HelpData = { faq: HELP_FAQ, features: CHANGELOG_FEATURES };

const TABLE = JSON.parse(
  readFileSync("docs/measurements/2026-12-08-chat-help-probe-台.json", "utf8")
) as Record<"A" | "B" | "C" | "D", Array<{ id: string; q: string }>>;

function guideOf(question: string, recent: string[] = []) {
  return workChatFeatureGuide(
    question,
    recent.map((text) => ({ role: "author" as const, text })),
    "author",
    DATA
  );
}

describe("使い方の問い（台の A・B）は、今までどおり目次と補足が渡る", () => {
  test.each([...TABLE.A, ...TABLE.B].map((row) => [row.id, row.q] as const))("%s", (_id, question) => {
    const guide = guideOf(question);
    expect(guide.topic).not.toBe("craft");
    expect(guide.featureIndex).toBe(true);
    expect(guide.text).not.toBe(NO_INDEX_NOTICE);
    expect(guide.help.hit).toBe(true);
  });
});

describe("台の A・B の判定は、直す前と同じ", () => {
  // 直す前（1.15.1）の判定。A2・A3・A7・B3・B5 は束に当たらず、言い回しで unknown になる
  const UNKNOWN = new Set(["A2", "A3", "A7", "B3", "B5"]);
  test.each([...TABLE.A, ...TABLE.B].map((row) => [row.id, row.q] as const))("%s", (id, question) => {
    expect(guideOf(question).topic).toBe(UNKNOWN.has(id) ? "unknown" : "howto");
  });
});

/*
  台の20問はどれもよくある質問の門（isProductQuestion）を通るので、話題の判定の門の見張りには
  足りない。利用者の言い方の使い方の問い（よくある質問の見出し）と、目次の操作の名前を
  「〈名前〉をしたい」に入れた問いでも、目次を落とさないことを見る（2026-12-09 の測り）
*/
describe("道具の名前を持たない使い方の問いでも、目次を落とさない", () => {
  test("目次の操作の名前を「〈名前〉をしたい」「〈名前〉をお願いします」で訊く", () => {
    const names = [...new Set(guideMenuEntries("author").map((entry) => entry.label))];
    const dropped: string[] = [];
    for (const name of names) {
      for (const question of [`${name}をしたい`, `${name}をお願いします`]) {
        // 束に当たる問いだけを見る（直す前も束に当たらない名前は、直す前から言い回し任せ）
        if (selectGuideBundles({ question, bundles: BUNDLES }).selected.length === 0) continue;
        if (!guideOf(question).featureIndex) dropped.push(question);
      }
    }
    expect(dropped).toEqual([]);
  });

  test("よくある質問の見出しのうち、束に当たるもの", () => {
    // 残っている漏れ（測りの報告に書いた）。「すべて同期」は画面の名前だが、名前の一覧にも形にも無い
    const KNOWN = new Set(["本文を変えずに保存しただけなのに、「すべて同期」で執筆量の記録が送られます"]);
    const dropped = HELP_FAQ.map((item) => item.title).filter(
      (question) =>
        !KNOWN.has(question) &&
        selectGuideBundles({ question, bundles: BUNDLES }).selected.length > 0 &&
        !guideOf(question).featureIndex
    );
    expect(dropped).toEqual([]);
  });
});

describe("創作の相談（台の C・D）には、目次も説明も補足も渡さない", () => {
  test.each([...TABLE.C, ...TABLE.D].map((row) => [row.id, row.q] as const))("%s", (_id, question) => {
    const guide = guideOf(question);
    expect(guide.topic).not.toBe("howto");
    expect(guide.featureIndex).toBe(false);
    // 束に当たっても、操作の説明を本文に足さない（目次を落とした回の断りだけ）
    expect(guide.text).toBe(NO_INDEX_NOTICE);
    expect(guide.selected).toEqual([]);
    expect(guide.procedure).toBeUndefined();
    expect(guide.help.hit).toBe(false);
    expect(guide.help.text).toBe("");
  });
});

describe("束の語で当たり、製品のことを訊いている問いは、今までどおり howto", () => {
  test.each([
    "人物の一覧はどこで見られますか",
    "年表の画面の出来事を並べ替えたい",
    "設定資料の人物を一覧で見るには",
  ])("%s", (question) => {
    const guide = guideOf(question);
    expect(guide.topic).toBe("howto");
    expect(guide.featureIndex).toBe(true);
  });
});

describe("話題の判定だけが足した、製品のことを訊いている形（asksAboutProduct）", () => {
  // よくある質問の門（isProductQuestion）は広げていない。足した形が創作の相談に当たらないこと
  test.each([
    ...[...TABLE.C, ...TABLE.D].map((row) => row.q),
    "主人公と親友がどちらも「僕」なので、読者に語り手を分かってもらえますか",
    "登場人物が増えてきました。読者に名前を覚えてもらえるでしょうか",
    "この伏線で読者に納得してもらえますか",
    "書き出しのコツを教えてもらえますか",
    "この場面はどこで切ればいいですか",
    "主人公の体が動かない場面を、もっと切実にしたいです",
    "出版社の編集部を舞台にした話で、新人の扱いをどう書けばいいですか",
  ])("%s：製品の話ではない", (question) => {
    // 製品と同じく、目次の操作の名前も門に渡す（名前が創作の相談に当たらないことも見る）
    expect(asksAboutProduct([question], NAMES)).toBe(false);
  });

  test.each([
    "人物の一覧はどこで見られますか",
    "年表の画面の出来事を並べ替えたい",
    "EPUBに表紙を入れるには",
    "ルビを振りたい",
    "原稿エディターでルビが表示されません",
    "なろうのZIPはどうやって読み込むの？",
    "編集部に参加するには？",
    "新話を投稿するにはどうしますか",
    "ターゲット読者診断を実行して",
    "読者層を決めたいんですが、どうすればいいですか？",
  ])("%s：製品の話", (question) => {
    expect(asksAboutProduct([question], NAMES)).toBe(true);
  });

  /*
    動かないという訴えは、道具の名前が無ければ言い回しだけでは製品の話と決めない。
    道具の名前か「表示されない」が付けば目次を渡し、作品の中の「動かない」は創作の相談のまま
  */
  test("動かないという訴え：道具の語があれば目次を渡し、作品の中の語なら渡さない", () => {
    expect(guideOf("抽出のボタンを押しても動かない").featureIndex).toBe(true);
    expect(guideOf("登場人物の一覧が表示されません").featureIndex).toBe(true);
    expect(guideOf("主人公の体が動かない場面を、もっと切実にしたいです").featureIndex).toBe(false);
  });
});

describe("直前の発言", () => {
  test("直前が使い方の問いなら、操作を訊く言い回しの続きの問いは目次を落とさない", () => {
    const guide = guideOf("それを一話ずつやるにはどうすればいいですか", ["誤字脱字の検知はどこから"]);
    expect(guide.topic).not.toBe("craft");
    expect(guide.featureIndex).toBe(true);
  });

  test("直前が使い方の問いでも、話題を自分で言っている創作の相談は howto にしない", () => {
    const c9 = TABLE.C.find((row) => row.id === "C9")?.q ?? "";
    const guide = guideOf(c9, ["人物の一覧はどこで見られますか"]);
    expect(guide.topic).not.toBe("howto");
    expect(guide.featureIndex).toBe(false);
  });

  test("追い質問は、直前の使い方の問いから話題を引き継ぐ", () => {
    const guide = guideOf("それはどこ？", ["人物の一覧はどこで見られますか"]);
    expect(guide.topic).toBe("howto");
    expect(guide.featureIndex).toBe(true);
  });
});

describe("2026-12-26 に足した形は、作品の話の同じ語を拾わない", () => {
  test.each([
    "主人公が台本の台詞を忘れる場面で、どうすれば緊張が出ますか？",
    "史学者が人物の資料を集める場面は、どこから書き始めればいいですか？",
    "2人が画面越しに会話する場面で、気まずさを出す方法はありますか？",
    "彼女が大学ノートに書いた日記を、どうやって見せればいいですか？",
  ])("%s", (question) => {
    expect(guideOf(question).topic).toBe("craft");
  });
});
