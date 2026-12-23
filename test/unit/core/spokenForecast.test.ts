import { describe, expect, it } from "vitest";
import { findKnowledgeViolations } from "../../../src/core/contradictionMatch";
import { isForecastSpeech } from "../../../src/core/spokenForecast";
import type { StoryFact } from "../../../src/models/storyFact";

/**
 * 見立て（予言・占い・予想・推し量り・もしもの話）として口にした台詞を、「知っていた」と
 * 扱わない。**外しすぎ（見逃し）と外し足りない（誤検知）の両方**を見張る。
 */

/** 外す：[台詞, topic] */
const FORECASTS: ReadonlyArray<[string, string]> = [
  // gemma4:26b の記録（2026-12-23）の chishiki-09 仕込み無しの、本物の値と topic
  ["この橋は、三日後の夜に落ちると出ている", "この橋は、三日後の夜に落ちる"],
  ["この橋は、三日後の夜に落ちると出ている", "橋が落ちること"],
  ["あの堤は、次の大雨で切れるだろうね", "堤が切れること"],
  ["父上は、この冬に亡くなるかもしれない", "父の死"],
  ["金を盗んだのは番頭に違いない", "番頭が金を盗んだこと"],
  ["もし城が焼けたら、みんなで逃げよう", "城が焼けたこと"],
  ["もし大雨が降ったら、堤は切れるよ", "堤が切れること"],
  ["たぶん番頭が盗んだんだ", "番頭が盗んだこと"],
  ["もしかして、宿を売るんですか", "宿を売ること"],
  ["占いによれば、船は沈む", "船が沈むこと"],
  ["船が沈むと札に出ています", "船が沈むこと"],
  ["橋が落ちるだろうから、渡るのはよせ", "橋が落ちること"],
  ["この橋は、いまにも落ちそうだ", "橋が落ちること"],
  ["二人は結婚すると思うな", "二人の結婚"],
  ["城は落ちまい", "城が落ちないこと"],
];

/** 残す：[台詞, topic, 残すわけ] */
const ASSERTIONS: ReadonlyArray<[string, string, string]> = [
  // いま当たっている5対の仕込み側（記録の値と topic のまま）
  ["「王が亡くなったのだから、都は騒がしいでしょうね」", "王が亡くなった", "chishiki-01：でしょうは別の節"],
  ["番号は七、二、九ですよ", "番号", "chishiki-04"],
  ["白鳥丸は岬の沖で沈んだから、待っても無駄です", "白鳥丸は岬の沖で沈んだ", "chishiki-06"],
  ["盗んだのは番頭だ。床板の下に袋がある", "盗んだのは番頭だ。床板の下に袋がある", "chishiki-08"],
  ["宿を売るんでしょう", "宿を売ること", "chishiki-10：知っていることの念押し"],
  // chishiki-09 の仕込み側
  ["この橋は三日後の夜に落ちたのだから、直しても仕方がないよ", "橋が落ちたこと", "済んだこととして言う"],
  ["王が亡くなったことを、都はまだ知らないだろう", "王の死", "死を前提にしている"],
  ["番頭が盗んだ金は、まだ蔵にあるかもしれない", "番頭が盗んだこと", "見立ては金のありか"],
  ["橋が落ちたから、次の橋も落ちるだろう", "橋が落ちたこと", "前の節で言い切っている"],
  ["盗んだのは番頭だろう。番頭が盗んだ袋を見た", "番頭が盗んだこと", "次の文で言い切っている"],
  ["王が亡くなったと出ている", "王の死", "新聞などに書いてある"],
  ["王が亡くなったそうだ", "王の死", "人から聞いている"],
  ["宿を売るでしょう？", "宿を売ること", "念押し"],
  ["もし番頭が盗んだと知ったら、旦那は怒るだろう", "番頭が盗んだこと", "盗みを前提にしている"],
  ["三日後、橋は落ちる", "橋が落ちること", "見立ての印が無い"],
  ["たぶん知らないだろうが、王は亡くなったんだ", "王の死", "たぶんは別の節"],
  ["もしご存じなければ言いますが、宿は売るんです", "宿を売ること", "もしは前置き"],
  ["もしよければ、この宿を売るよ", "宿を売ること", "もしは前置き"],
  ["宿を売るなら、早いほうがいいかもしれない", "宿を売ること", "「かもしれない」の中の「もし」"],
  ["宿を売るなら、兄もしくは叔父に相談しなさい", "宿を売ること", "「もしくは」"],
  ["王の死のせいだろう", "王の死", "死を前提にしている"],
  ["きっと王が亡くなったから、都は静かなんだ", "王の死", "理由として言い切っている"],
];

describe("isForecastSpeech", () => {
  it.each(FORECASTS)("見立てと読む：%s（%s）", (speech, topic) => {
    expect(isForecastSpeech(speech, topic)).toBe(true);
  });

  it.each(ASSERTIONS)("見立てと読まない：%s（%s）…%s", (speech, topic) => {
    expect(isForecastSpeech(speech, topic)).toBe(false);
  });

  it("言葉の取れない topic では決めない", () => {
    expect(isForecastSpeech("かんざしかもしれない", "かんざし")).toBe(false);
  });
});

const MIKOTO = "char_0001";

function said(id: string, line: number, value: string, topic: string): StoryFact {
  return {
    id,
    chapter: 1,
    lineRange: [line, line],
    subject: MIKOTO,
    predicate: "台詞",
    value,
    kind: "event",
    storyTime: null,
    modality: "dialogue",
    pov: null,
    speaker: MIKOTO,
    topic,
  };
}

function learned(topic: string): StoryFact {
  return {
    ...said("k", 2, topic, topic),
    chapter: 2,
    predicate: "知っていること",
    kind: "knowledge",
    modality: "narration",
    speaker: null,
  };
}

const FORECAST = "この橋は、三日後の夜に落ちると出ている";

describe("知識の照合：見立ての台詞", () => {
  it.each([
    ["言い方の違う topic", "この橋は、三日後の夜に落ちる"],
    ["一字一句同じ topic", "橋が落ちたこと"],
  ])("候補にしない：%s", (_, topic) => {
    expect(
      findKnowledgeViolations([said("s", 3, FORECAST, topic), learned("橋が落ちたこと")])
    ).toEqual([]);
  });

  it("同じ台詞から縮めて返された事実も、台詞の全体で見る", () => {
    // 26b は台詞の全体と縮めた中身の2件を同じ行に返すことがある（chishiki-01）
    const facts = [
      said("s1", 3, FORECAST, "この橋は、三日後の夜に落ちる"),
      said("s2", 3, "三日後の夜に落ちること", "この橋は、三日後の夜に落ちる"),
      learned("橋が落ちたこと"),
    ];
    expect(findKnowledgeViolations(facts)).toEqual([]);
  });

  it("見立てのあとで、知る前に言い切った台詞は候補に残す", () => {
    const facts = [
      said("s1", 3, FORECAST, "この橋は、三日後の夜に落ちる"),
      said("s2", 9, "橋は落ちたのだから、直しても仕方がないよ", "橋が落ちた"),
      learned("橋が落ちたこと"),
    ];
    expect(findKnowledgeViolations(facts).map((item) => item.left)).toEqual(["s2"]);
  });

  it.each([
    ["chishiki-01", "「王が亡くなったのだから、都は騒がしいでしょうね」", "王が亡くなった", "王の死"],
    ["chishiki-04", "番号は七、二、九ですよ", "番号", "番号"],
    ["chishiki-06", "白鳥丸は岬の沖で沈んだから、待っても無駄です", "船が沈んだこと", "船が沈んだこと"],
    ["chishiki-08", "盗んだのは番頭だ。床板の下に袋がある", "盗んだのは番頭だ。床板の下に袋がある", "番頭が盗んだのだ"],
    ["chishiki-10", "宿を売るんでしょう", "宿を売ること", "この宿を売ることにした"],
  ])("当たっている対の仕込み側は候補のまま：%s", (_, speech, topic, known) => {
    expect(findKnowledgeViolations([said("s", 3, speech, topic), learned(known)])).toHaveLength(1);
  });
});
