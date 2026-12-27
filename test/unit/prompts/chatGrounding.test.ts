import { describe, expect, test } from "vitest";
import {
  SETTINGS_ASSISTANT_SYSTEM_PROMPT,
  SETTINGS_CHAT_VERSION,
} from "../../../src/prompts/settingsChat";
import {
  WORK_CHAT_SYSTEM_PROMPT,
  WORK_CHAT_SCHEMA,
  WORK_CHAT_VERSION,
  buildAuthorReaderSignalPrompt,
  buildWorkChatSystemPrompt,
  parseWorkChatAnswer,
} from "../../../src/prompts/workChat";
import { applyAuthorReaderSignals } from "../../../src/core/authorReaderType";
import { READER_TYPES } from "../../../src/core/readerTarget";
import { detectChatTopic } from "../../../src/core/chatTopic";
import { buildGuideBundles } from "../../../src/core/featureGuide";
import { applyWriterStyleSignals } from "../../../src/core/writerStyle";
import type { WriterProfile } from "../../../src/core/writerProfileStore";
import { BASE_SYSTEM_PROMPT } from "../../../src/prompts/characterExtract";

/**
 * 「分からない」で突き放す指示が、考えるための問いにまで掛かっていた
 * 不具合の再現（作者の指摘、2026-08-16）。
 *
 * 実データ（いじめられっ子18話）で測ったところ：
 *
 * | 指示 | 幻覚 | 「テーマは？」への答え |
 * |---|---|---|
 * | 強い禁止 | 0/6 | **「分かりません」（6字）** |
 * | 区別させる | 0/6 | 792字（引用と解釈） |
 * | 制限なし | 2/6 | 1667字（世辞と冗長） |
 *
 * **禁止を強めても幻覚は減らず、答えだけが痩せる。**
 * 区別させるほうが、同じ安全さでずっと役に立つ。
 */

const CHAT_PROMPTS: Array<[string, string]> = [
  ["相談パネル（P-21）", WORK_CHAT_SYSTEM_PROMPT],
  ["設定資料パネル（P-18）", SETTINGS_ASSISTANT_SYSTEM_PROMPT],
];

describe("相談では、禁じるのではなく区別させる", () => {
  test.each(CHAT_PROMPTS)("%s は推測を「区別して書け」と言う", (_, prompt) => {
    expect(prompt).toContain("区別");
    expect(prompt).toMatch(/〜と読める|と読めます/);
  });

  test.each(CHAT_PROMPTS)("%s は考えるための問いで突き放さない", (_, prompt) => {
    // ここが無いと「この作品のテーマは？」に「分かりません」とだけ返る
    expect(prompt).toContain("突き放さない");
  });

  test.each(CHAT_PROMPTS)("%s は事実の問いに限って「見当たりません」と言う", (_, prompt) => {
    // 限定が外れると、解釈を求める問いまで拒む
    expect(prompt).toMatch(/出来事・数値・固有名詞/);
    expect(prompt).toContain("見当たりません");
  });

  test.each(CHAT_PROMPTS)("%s は無条件の「分かりませんと答えよ」を持たない", (_, prompt) => {
    // 「答えが無いときは分かりませんと答えること」という無条件の指示が
    // 残っていると、限定を書いても引っ張られる
    expect(prompt).not.toMatch(/答えが無いときは.{0,20}分かりません/);
  });
});

/**
 * **資料の矛盾を、作品の欠点として答えない**（作者の指摘、2026-09-07）。
 *
 * 実機では「文佳」の別名に「太志」が入った壊れた資料を渡され、AIは
 * 「文佳と太志が同一人物として扱われているため分かりにくい」と、
 * **資料の記録の問題を本文の話として**返した。資料は本文からAIが作った
 * ものなので、間違っていることがある。
 */
describe("資料の矛盾は、資料の話として断る", () => {
  test("作品の欠点として述べないよう釘を刺している", () => {
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("食い違っている");
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("作品の欠点");
    // 断ったあとの手を示す（読み直しの提案）
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("reloadRecord");
  });
});

/**
 * **書き込む中身に、助言を混ぜない**（作者の指摘、2026-09-07）。
 *
 * 「テーマの明確化」を押したら、`設定/plot.md` の「## テーマ」へ
 * 「〜を追加することで、わかりやすくなります」という助言の文まで入った。
 * content はそのまま作者のファイルへ書き込まれる。
 */
describe("書き込みの content は項目の中身だけ", () => {
  test("助言を入れないよう指示している", () => {
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("助言は reply に書いて");
    expect(WORK_CHAT_SYSTEM_PROMPT).toMatch(/content はその項目の中身だけ/);
  });
});

/**
 * **見立てを求められたら、見立てだけを返す**（作者の指摘、2026-09-08
 * 「１，２，３の選択肢も「わかりにくいですか？」の回答として
 * 論理が飛躍しています」）。
 *
 * 実機では「太志が文佳に憑依しているのはわかりにくいですか？」に対し、
 * AI自身が「明確に描かれています」と答えたうえで、
 * 「憑依の描写を強調する場面を3ヶ所提案してほしい」など**直す作業**の
 * 選択肢が3つ並んだ。**作者が聞いたのは見立てであって手順ではない。**
 */
describe("判断を求められたら、作業を勧めない", () => {
  test("options を空にし、作業の提案を付けないよう指示している", () => {
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("見立てだけを返す");
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("options は空配列");
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("頼まれていない作業を勧めない");
  });

  test("run／edit を付けてよいのは作業を頼まれたときだと書いてある", () => {
    // ここが無いと「作業は勧めるな」だけが残り、頼まれてもボタンが出なくなる
    expect(WORK_CHAT_SYSTEM_PROMPT).toMatch(
      /run や edit を付けてよいのは、\*\*作業を頼まれたとき\*\*/
    );
  });
});

/**
 * **留意点を、答えの結論と食い違わせない**（実機の観測、2026-09-08）。
 *
 * reply は「太志の憑依は本文と設定資料で**明確に描かれています**」なのに、
 * 青枠の留意点は「太志の憑依が**不十分に描写されている**」だった。
 * 同じ返答の中で正反対のことを言っている。
 */
describe("読み直しの留意点は、答えの結論と揃える", () => {
  test("資料の誤りを訴えられたときだけ付けるよう限定している", () => {
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain(
      "**作者が資料の誤りを訴えたときだけ**付けること"
    );
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("本文の描写の\n  不足を感じただけ");
  });

  test("notes と reply の食い違いを禁じている", () => {
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain(
      "notes は reply の結論と食い違わせないこと"
    );
  });
});

describe("抽出は厳しいままにする", () => {
  test("本文に無いことを書かせない指示は残す", () => {
    // 抽出結果は設定資料として**保存され**、後の判断の土台になる。
    // 読んで終わりの相談とは扱いを変える
    expect(BASE_SYSTEM_PROMPT).toMatch(
      /本文に(書かれていない|明示されていない)|推測/
    );
  });
});

/**
 * **AIは拡張機能の操作を実行できない**（作者の実機報告、2026-09-21 23:10）。
 *
 * 未診断の作品に渡している1行を見た作者が「実行して」と頼み、AIは
 * 「実行します。完了したら…」と答えた。作者が「結果を見せて」と言うと、
 * 今度は「現在の拡張機能には『ターゲット読者診断』という機能は
 * 用意されていません」と答えた——**操作は実在する。**
 *
 * **答えの中身は検査できない**（指示語がそのまま返ってくる前提なので、
 * 「実行したふり」の語が混ざらないことは測れない）。ここで見張るのは、
 * **禁じる文が prompt に入っていること**だけである。
 */
describe("相談は、操作を実行したふりをしない", () => {
  /*
    **3.35 で書き換えた**（作者の判断、2026-10-31「明確な意思表示があるなら、
    AIが機能を実行しても良いのでは？」）。「あなたは操作を実行できません。
    押すのは作者です」は、はっきり頼まれた回には当てはまらなくなった。
    代わりに、今すぐ動かす印（runNow）を立ててよい条件と、立てない回
    （相談・質問）を書いてあることを見る。
  */
  test("今すぐ動かしてよいのは、はっきり頼まれた回だけだと書いてある", () => {
    expect(WORK_CHAT_SYSTEM_PROMPT).not.toContain(
      "あなたは、この拡張機能の操作を実行できません"
    );
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain(
      "runNow を true にしてよいのは、作者の最後の発言が"
    );
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("では runNow を false にしてください");
    // 動かすのは一覧にあるものを1回に1つだけ（コードの側でも締めている）
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("1回に1つだけ");
  });

  /*
    3.36（作者の判断 2026-11-01「『〜てくれる？』は動かす」）。訊く形を借りた頼みは
    立てる側、能力や方法を訊く文は立てない側として、**対で**並べてあることを見る。
    コード側（`isExplicitRunRequest`）と同じ線を引いておかないと、片方だけ動く
  */
  test("「〜てくれる？」は立てる側、「〜ってできる？」「どうやるの？」は立てない側として並べてある", () => {
    const start = WORK_CHAT_SYSTEM_PROMPT.indexOf("【作業を頼まれたとき】");
    const section = WORK_CHAT_SYSTEM_PROMPT.slice(start);
    const yes = section.indexOf("「抽出してくれる？」「表記ゆれを検知してもらえますか？」");
    const no = section.indexOf("「抽出ってできる？」「表記ゆれってどうやるの？」");
    expect(yes, "立てる側の例が無い").toBeGreaterThan(-1);
    expect(no, "立てない側の例が無い").toBeGreaterThan(-1);
    expect(section.slice(yes, no)).toContain("runNow を true にしてください");
    expect(section.slice(no)).toMatch(/^[^\n]*\n?[^\n]*では runNow を false/);
  });

  test("実行したふりを禁じている", () => {
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain("実行したふりをしない");
  });

  test("目次にある操作を「ありません」と答えないよう書いてある", () => {
    // 2つ目の失敗のほう。実在する操作を「用意されていません」と答えた
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain(
      "目次にある操作を「ありません」と答えない"
    );
  });

  test("代わりに何をするかまで書いてある（名前と、画面のどこか）", () => {
    // 禁じるだけでは、作者は次に何をすればよいか分からないまま
    // 3.38 から、最初の一押し（左の端のアイコン）から書かせる（設計書6.118）
    expect(WORK_CHAT_SYSTEM_PROMPT).toContain(
      "左の端の統合小説執筆環境のアイコン → メニュー → 分類 → 小分類 → 操作名"
    );
  });
});

/**
 * 相談パネルへバックアップを落とす入口は**隠し機能**（作者の指示、2026-09-24
 * 「訊かれたら案内しても良い」）。画面の案内とボタンをしまったので、この入口を
 * 知っているのは相談だけになる。**材料があること**と**自分から勧めないこと**の
 * 両方を見る——片方だけだと、黙る相談か、毎回勧める相談のどちらかが通ってしまう。
 */
describe("バックアップを落とす入口は、訊かれたときだけ案内できる", () => {
  const withIndex = buildWorkChatSystemPrompt({ featureIndex: true });

  test("目次を渡す回には、落とす入口の材料が入っている", () => {
    expect(withIndex).toContain("相談パネルへファイルを落とす");
    expect(withIndex).toContain("ZIP・展開した .txt");
    expect(withIndex).toContain("Word 原稿（.docx）");
    expect(withIndex).toContain("どの作品のものかを確かめてから");
    expect(withIndex).toContain("Shift を押しながら");
  });

  test("自分から勧めないと書いてある", () => {
    expect(withIndex).toContain("聞かれないのに自分から勧めないこと");
  });

  test("取り込み方を訊く質問では、使い方の節（＝この材料）が外れない", () => {
    // 創作の相談と見なされると節ごと外れ、訊かれても答えられなくなる
    const bundles = buildGuideBundles();
    for (const question of [
      "カクヨムのバックアップを取り込みたい",
      "なろうのZIPはどうやって読み込むの？",
    ]) {
      expect(detectChatTopic({ question, bundles }), question).not.toBe("craft");
    }
  });
});

describe("版", () => {
  test("プロンプトを変えたら版も上がっている", () => {
    // 版を止めたままだと、古い応答がキャッシュから返る
    // 3.11（2026-09-21）：頼まれた書き込みを確認なしで行う裁定に伴い、
    // 【書き込みを頼まれたとき】の説明を実態へ合わせた（P-21の経過）
    // 3.12（2026-09-21）：読者の区分の一覧を渡すようにした（設計書6.91.9.2。
    // 作者の実機「読者型はわかりませんか？」に年齢・性別の一般論で答えた）
    // 3.13（2026-09-21）：**AIは操作を実行できない**を明記（作者の実機。
    // 「実行します。完了したら…」と答えたあと「そんな機能はありません」）
    // 3.14（2026-09-22）：起動できる機能の札をメニューの名前へ合わせた
    // （「本文からプロットを起こす」→「本文からプロットを逆算する」）
    // 3.15（2026-09-23）：道順の例に出すメニュー名を組み直しに合わせた
    // 3.16（2026-09-23）：起動できる機能の札へ「応募先のAI提案」を足した
    // （設計書6.3.6.5。詳細メニューに無い隠し機能で、相談が入口の1つ）
    // 3.17（2026-09-23）：出力形式の例に "writerStyleSignals": null を足した
    // 3.18（2026-09-24）：講評の構え（プロンプト設計書1.9）を【答え方】へ足した
    // 3.19（2026-09-24）：求めたファイルが見つからなかったとき、聞き直しの材料に
    // 【見つからなかったファイル】と候補を足した（システム指示は変えていない）
    // 3.20（2026-09-24）：相談パネルへバックアップを落とす入口（隠し機能）を、
    // 聞かれたときだけ案内できるよう使い方の節へ足した
    // 3.21（2026-09-24）：道順の例に出すメニュー名を、「執筆支援」を工程の束に
    // 割った組み直しに合わせた（指示の中身は変えていない）
    // 3.22（2026-10-01）：読者の話の回に、読者の要点を問いの直前にも置いた
    // （残課題 M7。読者の話でない回の送る本文は変わらない）
    // 3.23（2026-10-01）：「この作品で」で目次が付かないように／長い各話あらすじを
    // 問いに合わせて選ぶ（指示の中身は変えていない）
    // 3.24（2026-10-01）：読者の区分の一段で、決めていない作品でも「向いている読者」を
    // 「本文からの見立て」と断って挙げてよいことにした
    // 3.25（2026-10-04）：校正・メモパネルの［AIに相談］から送る依頼文
    // （buildFindingAdviceQuestion）を足した（システム指示は変えていない）
    // 3.26（2026-10-04）：ターゲットシートの狙いと理由を【作者が狙う読者】として足した
    // 3.27（2026-10-04）：［AIに相談］の依頼文に前後の段落と話の題を添えた
    // 3.28（2026-10-09）：説明の束に「相談に使うモデルの目安」を足した（訊かれたときだけ当たる）
    // 3.29（2026-10-10）：説明の束に「検知の機能に使うモデルの目安」を足した（名前の語でだけ当たる）
    // 3.30（2026-10-10）：その誤字脱字の行に、割当の画面から外した案内の数（e4b 3件）を足した
    // 3.31（2026-10-15）：目次を渡さない回に、主な機能の短い一覧を置いた（作者の裁定の8）
    // 3.32（2026-10-24）：料金の一文を、相談のAIが有料のときだけ送る（無料なら替える）
    // 3.33（2026-10-25）：作者自身の読者タイプの推定の欄 authorReaderSignals を足した
    // （頼む文は9問に答えていない作者にだけ送る。設計書6.101）
    // 3.34（2026-10-25 昼）：その頼む文を、9問に答えた作者にも送る（答えを土台に微調整）
    // 3.35（2026-10-31）：はっきり頼まれたら押すのを待たずに動かす印 runNow を足した（作者の判断）
    // 3.36（2026-11-01）：「〜てくれる？」で結ぶ問いの形も頼みとして runNow を立てさせる（作者の判断）
    // 3.37（2026-11-02）：主な機能の短い一覧の「縦書き表示」を、命令の新しい題「原稿エディターで開く」へ
    // 3.38（2026-11-06）：操作の答え方——場所は毎回左の端のアイコンから・名前は「」・前の答えを指さない（設計書6.118）
    // 3.39（2026-11-14）：アイコンの言い方を1.0.0 の新しいアイコンに（「キーボードと、芽の出た万年筆」）
    // 3.40（2026-11-30）：機能の札の名前「応募先をAIに提案してもらう」→「応募先のAI提案」
    // 3.41（2026-12-08）：使い方の問いに、よくある質問と新しくできることの当たった項を足す（設計書6.27.9）
    // 3.42（2026-12-09）：見えない資料を指さず、行き先は Discord（設計書6.27.9）
    // 3.43（2026-12-24）：機能の札に「この話の設定資料をまとめて抽出する」（設計書6.17.2）
    // 3.44（2026-12-26）：字の大きさを覚える単位を「作品の種類ごと」へ（設計書6.25.5）
    // 3.45（2026-12-26）：キーの説明を、原稿エディターの上の1行に合わせた（設計書6.124.4）
    // 3.46（2026-12-28）：画面の名前を、1つになった「メニュー」に合わせた（設計書6.124.5 の 2-2 ウ）
    expect(WORK_CHAT_VERSION).toBe("3.46");
    expect(SETTINGS_CHAT_VERSION).toBe("3.0");
  });
});

/**
 * **出力形式の例が、そのまま答えとして返ってきても何も動かない**
 * （2026-09-23・v3.16）。
 *
 * CLAUDE.md「繰り返し起きた失敗」3番——指示の言葉は答えの中身として
 * 返ってくる。例に `"writerStyleSignals": null` を足したので、小さいモデルが
 * 例の行を丸ごと写して返すことを前提に、**作者の書き方（直す時期）も
 * 助言方針も1つも動かない**ことを確かめる。
 */
describe("出力形式の例が写されて返っても、書き方も方針も動かない", () => {
  const example = WORK_CHAT_SYSTEM_PROMPT.split("\n").find((line) =>
    line.startsWith('{"reply"')
  );

  test("例には writerStyleSignals と profileSignals の欄があり、どちらも null", () => {
    expect(example).toBeDefined();
    const raw = JSON.parse(example ?? "{}") as Record<string, unknown>;
    expect(raw).toHaveProperty("writerStyleSignals", null);
    expect(raw).toHaveProperty("profileSignals", null);
  });

  test("例の行を読み解くと、どちらの読み取りも「無し」になる", () => {
    const answer = parseWorkChatAnswer(example ?? "");
    expect(answer.writerStyleSignals).toBeUndefined();
    expect(answer.profileSignals).toBeUndefined();

    // 反映の関数にそのまま渡しても、同じ記録が返る（書き戻しが起きない）
    const profile: WriterProfile = {
      style: {
        situation: "have_files",
        plan: "hybrid",
        revise: "per_episode",
        material: "memo",
        outlet: "serial",
      },
      updatedAt: "2026-09-13T00:00:00.000Z",
    };
    expect(applyWriterStyleSignals(profile, answer.writerStyleSignals)).toBe(
      profile
    );
  });

  test("作者自身の読者タイプの欄（3.33）も例では null で、写されても推定は動かない", () => {
    const raw = JSON.parse(example ?? "{}") as Record<string, unknown>;
    expect(raw).toHaveProperty("authorReaderSignals", null);
    expect(WORK_CHAT_SCHEMA.required).toContain("authorReaderSignals");

    const answer = parseWorkChatAnswer(example ?? "");
    expect(answer.authorReaderSignals).toBeUndefined();
    // 何も無い作者に、推測で読者タイプを作らない
    expect(
      applyAuthorReaderSignals(undefined, answer.authorReaderSignals, new Date())
    ).toBeUndefined();
  });

  test("頼む文は、層の名前を入れさせず、作品の読者の話から判断させない", () => {
    const note = buildAuthorReaderSignalPrompt();
    expect(note).toContain("authorReaderSignals");
    expect(note).toContain("層の名前は入れないこと");
    expect(note).toContain("その作品の読者の話からは判断しないこと");
    // 11タイプの名前を1つも書かない（書くと、そのまま返ってくる）
    for (const info of Object.values(READER_TYPES)) {
      expect(note).not.toContain(info.label);
    }
  });
});
