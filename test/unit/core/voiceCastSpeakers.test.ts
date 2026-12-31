import { describe, expect, test } from "vitest";
import { castDialogues, editCastEntry, mergeCastEntries, parseCastFile, type CastEntry } from "../../../src/core/voiceCast";
import { editSpeaker, mergeSpeakerAnswers, tallySpeakers, type SpeakerAnswer } from "../../../src/core/voiceCastSpeakers";

const row = (quote: string, over: Partial<CastEntry> = {}): CastEntry => ({
  quote,
  nth: 0,
  speakerId: null,
  speakerName: null,
  emotion: "平静",
  intensity: "中",
  source: "ai",
  ...over,
});
const akari = { speakerId: "a", speakerName: "灯" };
const ren = { speakerId: "r", speakerName: "蓮" };

describe("話者だけの答えを混ぜる", () => {
  const dialogues = castDialogues("「行こう」\n「どこへ」\n「港だ」");

  test("推定の無い台詞は、気持ちをまだ訊いていない印つきで足す", () => {
    expect(mergeSpeakerAnswers([], dialogues, new Map([[0, akari]]))).toEqual([row("「行こう」", { ...akari, emotionPending: true })]);
  });

  test("朗読で推定した気持ちは残し、話者だけを替える", () => {
    const held = row("「行こう」", { ...ren, emotion: "喜び", intensity: "強" });
    expect(mergeSpeakerAnswers([held], dialogues, new Map([[0, akari]]))).toEqual([{ ...held, ...akari }]);
  });

  test("作者の行は変えず、答えの無い台詞の前の行も残す。本文に無い台詞のAIの行は落とす", () => {
    const author = row("「行こう」", { ...ren, source: "author" });
    const kept = row("「どこへ」", akari);
    const gone = row("「消した台詞」", akari);
    expect(mergeSpeakerAnswers([author, kept, gone], dialogues, new Map([[0, akari]]))).toEqual([author, kept]);
  });

  test("同じ字の台詞が前から消えて番目がずれても、作者の直しにAIの行を並べない", () => {
    const author = row("「はい」", { nth: 1, ...ren, source: "author" });
    const one = castDialogues("「はい」");
    expect(mergeSpeakerAnswers([author], one, new Map([[0, akari]]))).toEqual([author]);
    // 2つあって番目も合わないときは、どちらのことか決めない
    const far = row("「はい」", { nth: 5, ...ren, source: "author" });
    expect(mergeSpeakerAnswers([far], castDialogues("「はい」\n「はい」"), new Map([[0, akari]]))).toHaveLength(2);
  });

  test("もう1度同じ答えを混ぜても変わらない", () => {
    const answers = new Map<number, SpeakerAnswer>([[0, akari], [1, { speakerId: null, speakerName: null }]]);
    const once = mergeSpeakerAnswers([], dialogues, answers);
    expect(mergeSpeakerAnswers(once, dialogues, answers)).toEqual(once);
  });
});

describe("気持ちをまだ訊いていない印", () => {
  test("ファイルに書いて読み戻せる。印の無い行には付けない", () => {
    const entries = [row("「行こう」", { emotionPending: true }), row("「港だ」")];
    expect(parseCastFile(JSON.stringify({ version: 1, episode: "1.txt", entries })).entries).toEqual(entries);
  });

  test("あとで朗読の推定をすると、作者が話者だけを直した行も気持ちが埋まり、話者は変わらない", () => {
    const author = row("「行こう」", { ...ren, source: "author", emotionPending: true });
    const fresh = row("「行こう」", { ...akari, emotion: "喜び", intensity: "強" });
    expect(mergeCastEntries([author], [fresh])).toEqual([row("「行こう」", { ...ren, source: "author", emotion: "喜び", intensity: "強" })]);
    // 気持ちまで直した行は、今までどおり何も変えない
    const both = row("「行こう」", { ...ren, source: "author" });
    expect(mergeCastEntries([both], [fresh])).toEqual([both]);
  });

  test("［台詞の一覧］で気持ちを決めたら、印は消える", () => {
    const [done] = editCastEntry([row("「行こう」", { emotionPending: true })], { quote: "「行こう」", nth: 0 }, { ...akari, emotion: "怒り", intensity: "弱" });
    expect(done.emotionPending).toBeUndefined();
  });
});

describe("作者が話者だけを直す", () => {
  const dialogues = castDialogues("「行こう」\n「はい」");

  test("気持ちの推定は引き継ぎ、無ければ印を付ける", () => {
    const felt = row("「行こう」", { ...akari, emotion: "喜び" });
    expect(editSpeaker([felt], dialogues, dialogues[0], ren)).toEqual([{ ...felt, ...ren, source: "author" }]);
    expect(editSpeaker([], dialogues, dialogues[0], ren)).toEqual([row("「行こう」", { ...ren, source: "author", emotionPending: true })]);
  });

  test("番目のずれた作者の行は、今の番目の1行に置き換える", () => {
    const old = row("「はい」", { nth: 2, ...akari, source: "author" });
    expect(editSpeaker([old], dialogues, dialogues[1], ren)).toEqual([row("「はい」", { ...ren, source: "author" })]);
  });
});

test("決まっていない台詞だけを、本文の順に数える（作者が「不明」と決めた分は入れない）", () => {
  const dialogues = castDialogues("「一」\n「二」\n「三」\n「四」\n「五」");
  const entries = [
    row("「一」", akari),
    row("「二」"),
    row("「三」", { source: "author" }),
    row("「四」", { ...ren, source: "author" }),
  ];
  expect(tallySpeakers(entries, dialogues)).toEqual({ dialogues: 5, known: 2, byAuthor: 1, unknownByAuthor: 1, open: [1, 4] });
});
