import { describe, expect, test } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { workChatTimeoutAdvice } from "../../../src/features/workChatPanel";
import { maxTimeoutSeconds } from "../../../src/core/modelTuning";

/**
 * 相談の時間切れの案内（ノートPCの実機、2026-09-23）。
 *
 * **上限の秒数は、そのAIの上限から出す**（作者の裁定、2026-09-23。残課題 A8）。
 * 手元のAIは1800秒まで延ばせるのに、決め打ちの600秒で「もう延ばせません」と
 * 言うと、作者は効く一手（延ばす）を知らないまま別のAIを探しに行く。
 */
describe("相談の時間切れの案内は、そのAIの上限で言う", () => {
  test("手元のAIが600秒で切れたなら、まだ延ばせると言う", () => {
    const text = workChatTimeoutAdvice({
      currentSeconds: 600,
      maxSeconds: maxTimeoutSeconds("ollama"),
      canRaise: true,
    });
    expect(text).toContain("延ば");
    expect(text).not.toContain("上限");
  });

  test("手元のAIが1800秒で切れたら、上限は1800秒と言う", () => {
    const text = workChatTimeoutAdvice({
      currentSeconds: 1800,
      maxSeconds: maxTimeoutSeconds("ollama"),
      canRaise: false,
      sentChars: 30000,
      historyChars: 0,
    });
    expect(text).toContain("上限（1800秒）");
    expect(text).not.toContain("600秒");
  });

  test("クラウドのAIは600秒で上限と言う（これまでどおり）", () => {
    const text = workChatTimeoutAdvice({
      currentSeconds: 600,
      maxSeconds: maxTimeoutSeconds("gemini"),
      canRaise: false,
    });
    expect(text).toContain("上限（600秒）");
  });

  /**
   * **上限に当たっても、設定で延ばせるなら「延ばせません」と言わない**
   * （作者の裁定「上げられるようにする」、2026-10-03）。実際に効く操作——
   * 設定の名前と、どこまで延ばせるか——を言う（実装ルール5）
   */
  test("クラウドのAIが上限に当たり、設定で延ばせるなら、その設定を示す", () => {
    const text = workChatTimeoutAdvice({
      currentSeconds: 600,
      maxSeconds: 600,
      canRaise: false,
      sentChars: 30000,
      historyChars: 0,
      ceilingSetting: { setting: "novelai.cloudMaxTimeoutSeconds", maxSeconds: 1800 },
    });
    expect(text).toContain("novelai.cloudMaxTimeoutSeconds");
    expect(text).toContain("1800秒");
    expect(text).not.toContain("これ以上は延ばせません");
  });

  test("設定でも延ばしきったなら、これまでどおり別の手を示す", () => {
    const text = workChatTimeoutAdvice({
      currentSeconds: 1800,
      maxSeconds: 1800,
      canRaise: false,
      sentChars: 30000,
      historyChars: 0,
    });
    expect(text).toContain("これ以上は延ばせません");
    expect(text).toContain("より速いAI");
  });

  /**
   * **案内は、実際に待った秒数で言う**（作者の裁定、2026-10-03。引継ぎ書 A10）。
   *
   * プロバイダごとの設定（`novelai.gemini.timeoutSeconds` など）は上限で
   * 挟まれないので、900と書けば900秒待つ。それなのに「いまの上限（600秒）に
   * 達しました」と出ていた。**設定はそのまま効かせ、文だけを実際に合わせる。**
   */
  test("設定で上限より長く待ったなら、待った秒数で言い、上限に「達した」とは言わない", () => {
    const text = workChatTimeoutAdvice({
      currentSeconds: 900,
      maxSeconds: 600,
      canRaise: false,
      sentChars: 30000,
      historyChars: 0,
      ceilingSetting: { setting: "novelai.cloudMaxTimeoutSeconds", maxSeconds: 1800 },
    });
    expect(text).toContain("900秒");
    expect(text).not.toContain("上限（600秒）に達しました");
    // まだ延ばせる限り（1800秒）の手前なので、上限を延ばす設定は示してよい
    expect(text).toContain("novelai.cloudMaxTimeoutSeconds");
  });

  test("実際に待った秒数が延ばせる限り以上なら、上限を延ばす設定は示さない", () => {
    const text = workChatTimeoutAdvice({
      currentSeconds: 2400,
      maxSeconds: 600,
      canRaise: false,
      sentChars: 30000,
      historyChars: 0,
      ceilingSetting: { setting: "novelai.cloudMaxTimeoutSeconds", maxSeconds: 1800 },
    });
    expect(text).toContain("2400秒");
    expect(text).not.toContain("novelai.cloudMaxTimeoutSeconds");
    expect(text).toContain("より速いAI");
  });

  // 0.96.17：括弧が2つ続いていた（「…長い設定です）（この相談で送った量は…）。」）
  test("上限より長い設定のときも、括弧は1つにまとめる", () => {
    const text = workChatTimeoutAdvice({
      currentSeconds: 900,
      maxSeconds: 600,
      canRaise: false,
      sentChars: 30000,
      historyChars: 0,
    });
    expect(text).not.toContain("）（");
    expect(text).toContain(
      "設定どおり900秒待ちましたが、返りませんでした" +
        "（ふだんの上限600秒より長い設定で、この相談で送信した量は30,000字）。"
    );
    // 送った量が分からなければ、上限の括弧だけで閉じる
    const unknown = workChatTimeoutAdvice({
      currentSeconds: 900,
      maxSeconds: 600,
      canRaise: false,
    });
    expect(unknown).toContain("（ふだんの上限600秒より長い設定です）。");
  });

  /**
   * **呼び出し側が決め打ちの上限を渡していないこと。** 札（`timeoutAction`）と
   * 案内の両方が `maxTimeoutSeconds` を通らないと、札は1800秒を勧めるのに
   * 案内は600秒で「延ばせない」と言う食い違いになる。
   */
  /**
   * **Node の上限（300秒の壁）で切れたときは、延ばす案内を出さない**（作者の裁定
   * 「案内を直す」、2026-10-23）。偽の Gemini が黙ったとき、設定900秒の相談が302秒で
   * 切れ、「設定どおり900秒待ちましたが」「上限を最大1800秒まで延ばせます」と出ていた。
   * どちらも事実と違い、延ばしても変わらない。
   */
  test("Node の上限で切れたら、待ち時間や上限を延ばす案内を言わず、送る量を減らす手を言う", () => {
    const base = {
      currentSeconds: 900,
      maxSeconds: 600,
      canRaise: false,
      ceilingSetting: { setting: "novelai.cloudMaxTimeoutSeconds", maxSeconds: 1800 },
      fetchCeiling: { waitedSeconds: 302 },
    };
    const light = workChatTimeoutAdvice({ ...base, sentChars: 30000, historyChars: 0 });
    expect(light).toBe(
      "この相談で送信した量は30,000字です。質問を短く分けて、もう一度送信してください。"
    );
    const heavy = workChatTimeoutAdvice({ ...base, sentChars: 30000, historyChars: 12000 });
    expect(heavy).toBe(
      "この相談で送信した量は30,000字で、そのうち12,000字はこれまでの会話です。" +
        "「最初から」を押して会話を空にすると、その分の送信を省けます。"
    );
    const unknown = workChatTimeoutAdvice(base);
    expect(unknown).toBe("質問を短く分けて、もう一度送信してください。");
    for (const text of [light, heavy, unknown]) {
      expect(text).not.toContain("延ば");
      expect(text).not.toContain("900秒");
      expect(text).not.toContain("novelai.cloudMaxTimeoutSeconds");
      expect(text).not.toContain("上限");
    }
  });

  test("相談パネルは、クラウドの上限の定数を直に読まない", () => {
    const source = fs.readFileSync(
      path.join(__dirname, "..", "..", "..", "src", "features", "workChatPanel.ts"),
      "utf8"
    );
    expect(source).not.toMatch(/\bMAX_TIMEOUT_SECONDS\b/);
    expect(source).toMatch(/maxTimeoutSeconds\(/);
    // 延ばせる設定も同じ1か所（`core/modelTuning.ts`）から引く
    expect(source).toMatch(/raisableTimeoutCeiling\(/);
  });
});
