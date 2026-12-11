import { afterEach, describe, expect, it } from "vitest";
import { VoiceEngineClient, VoiceEngineError } from "../../../src/core/voiceEngine";
import { buildReadingPlan, sentenceSpeechWith } from "../../../src/core/readAloud";
import { applyFindingToText } from "../../../src/core/findingApply";
import { locateAppliedSuggestion } from "../../../src/core/proposalUndo";
import {
  buildMisreadFindings,
  collectKnownReadings,
  compareKana,
  findMisreadCandidates,
  isSettingsReadingFinding,
  judgeMisreads,
  misreadDictionaryEntry,
  misreadMessage,
  MisreadAnswerError,
  misreadWindow,
  normalizeKana,
  type KnownReadingEpisode,
} from "../../../src/core/readingMisread";
import { startFakeVoiceEngine, type FakeEngine } from "../support/fakeVoiceEngine";

/**
 * 読み間違いの見込み（設計書6.42.5）。偽のエンジンは語ごとの読みを返す（表に無い漢字は読めない）。
 * 見逃し（読み違えているのに出ない）と誤検出（読めているのに出る）の両方を見る
 */

const STYLE = 888753760;
let engine: FakeEngine | undefined;

afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

async function queryWith(readings: Record<string, string>) {
  engine = await startFakeVoiceEngine({ readings });
  const client = new VoiceEngineClient(engine.url);
  return (speech: string) => client.audioQuery(speech, STYLE);
}

function episode(text: string, label = "第1話", dictionary: KnownReadingEpisode["dictionary"] = []): KnownReadingEpisode {
  return { label, text, notation: "curly", dictionary };
}

function audioQueryTexts(): string[] {
  return (engine?.requests ?? []).filter((r) => r.path === "/audio_query").map((r) => r.query.text);
}

describe("ルビを1回だけ振った語の2回目", () => {
  const text = "　{灯里|あかり}が笑った。\n　灯里は走った。";

  it("エンジンが別の読みで読むと、行が出る（エンジンの読みと正しい読みが分かる）", async () => {
    const known = collectKnownReadings([episode(text)], []);
    const { candidates } = findMisreadCandidates(text, "curly", [], known);
    expect(candidates.map((c) => [c.word, c.line])).toEqual([["灯里", 2]]);
    const found = await judgeMisreads(candidates, await queryWith({ 灯里: "ヒ", 走: "ハシ" }));
    expect(found).toHaveLength(1);
    expect(found[0].engineReading).toBe("ヒ");
    expect(found[0].expected.reading).toBe("あかり");
    expect(found[0].expected.source).toEqual({ kind: "ruby", episode: "第1話" });
  });

  it("エンジンが正しく読むと、出ない", async () => {
    const known = collectKnownReadings([episode(text)], []);
    const { candidates } = findMisreadCandidates(text, "curly", [], known);
    const found = await judgeMisreads(candidates, await queryWith({ 灯里: "アカリ", 走: "ハシ" }));
    expect(found).toEqual([]);
  });

  it("ルビそのもの（記法の内側）は問わない", () => {
    const only = "　{灯里|あかり}が笑った。";
    const known = collectKnownReadings([episode(only)], []);
    expect(findMisreadCandidates(only, "curly", [], known).candidates).toEqual([]);
  });
});

describe("置き換え済みの所", () => {
  it("読みの範囲（辞書・設定資料の読み）で置き換えた所は問わない", () => {
    const text = "　{灯里|あかり}が笑った。\n　灯里は走った。";
    const at = text.lastIndexOf("灯里");
    const known = collectKnownReadings([episode(text)], []);
    const spans = [{ start: at, end: at + 1, reading: "あかり" }];
    expect(findMisreadCandidates(text, "curly", spans, known).candidates).toEqual([]);
  });

  it("熟語の中（前後が漢字）は拾わない", () => {
    const text = "　{灯里|あかり}が来た。\n　灯里火が光る。";
    const known = collectKnownReadings([episode(text)], []);
    expect(findMisreadCandidates(text, "curly", [], known).candidates).toEqual([]);
  });
});

describe("読みが2つある語（一日：ついたち／いちにち）", () => {
  const first = "　{一日|ついたち}に会う。";
  const second = "　長い一日だった。";
  const episodes = [
    episode(first, "第1話"),
    episode(second, "第2話", [{ word: "一日", quote: "長い一日", reading: "いちにち", source: "author" }]),
  ];

  it("どちらかの読みで送る文と同じになれば、読めている", async () => {
    const known = collectKnownReadings(episodes, []);
    expect(known.get("一日")?.map((k) => k.reading)).toEqual(["ついたち", "いちにち"]);
    const { candidates } = findMisreadCandidates(second, "curly", [], known);
    expect(candidates).toHaveLength(1);
    expect(await judgeMisreads(candidates, await queryWith({ 一日: "イチニチ", 長: "ナガ" }))).toEqual([]);
  });

  it("どの読みとも違えば出る（正しい読みは最初の出どころ）", async () => {
    const known = collectKnownReadings(episodes, []);
    const { candidates } = findMisreadCandidates(second, "curly", [], known);
    const found = await judgeMisreads(candidates, await queryWith({ 一日: "ヒトヒ", 長: "ナガ" }));
    expect(found).toHaveLength(1);
    expect(found[0].engineReading).toBe("ヒトヒ");
    expect(found[0].expected.reading).toBe("ついたち");
  });
});

describe("かなのならし", () => {
  it("ヲ・ヂ・ヅ、長音と前の母音の重ね、オ段のウ・エ段のイ、休止と句読点を同じに扱う", () => {
    expect(compareKana("トーキョー、ヲ", "トウキョウオ").same).toBe(true);
    expect(compareKana("セーカツ", "セイカツ").same).toBe(true);
    expect(compareKana("カーサン", "カアサン").same).toBe(true);
    expect(compareKana("ハナヂ。ツヅク", "はなじつずく").same).toBe(true);
    expect(compareKana("アカリ", "アカル").same).toBe(false);
  });

  it("違いはならす前の字で返し、小書きの字の手前で切らない", () => {
    expect(compareKana("キョウハヒガ", "キョウハアカリガ").engineReading).toBe("ヒ");
    expect(compareKana("キャク", "キョク").engineReading).toBe("キャ");
    expect(normalizeKana("ア、イ").raw).toEqual(["ア", "イ"]);
  });

  /*
    2026-11-15 の実データの測定で、画面に出すエンジンの読みが語の途中で切れていた
    （近衛騎士 → 「ノ」、鳶ヶ丘 → 「ンビ」）。前後の共通部分を、語の外まで含めて外していたため。
    正しい読みを差し込んだ位置を手がかりに、外すのは語の手前と後ろまでにする
  */
  it("正しい読みを渡すと、エンジンの読みを語の範囲まで広げて返す（語の頭や尾が正しい読みと同じでも削らない）", () => {
    // 近衛騎士：エンジン コノエキシ／正しい読み（設定資料）コンエイキシ
    expect(compareKana("コノエキシガキタ", "コンエイキシガキタ", "コンエイキシ").engineReading).toBe("コノエキシ");
    // 鳶ヶ丘：エンジン トンビガオカ／正しい読み トビガオカ
    expect(compareKana("トンビガオカニイク", "トビガオカニイク", "トビガオカ").engineReading).toBe("トンビガオカ");
    // 前の語と後ろの語は含めない
    expect(compareKana("アサトンビガオカヘ", "アサトビガオカヘ", "トビガオカ").engineReading).toBe("トンビガオカ");
  });
});

describe("エンジンへの頼み", () => {
  it("同じ文は2回問わない（1文に語が2つあっても、送る文は1回）", async () => {
    const text = "　{灯里|あかり}と{恵美|めぐみ}。\n　灯里は恵美と話した。";
    const known = collectKnownReadings([episode(text)], []);
    const { candidates } = findMisreadCandidates(text, "curly", [], known);
    expect(candidates.map((c) => c.word)).toEqual(["灯里", "恵美"]);
    await judgeMisreads(candidates, await queryWith({ 灯里: "ヒ", 恵美: "ケイ", 話: "ハナ" }));
    const sent = audioQueryTexts();
    expect(sent.filter((t) => t === "灯里は恵美と話した。")).toHaveLength(1);
    expect(new Set(sent).size).toBe(sent.length);
  });

  it("エンジンが起きていなければ、調べずに投げる（呼ぶ側が理由を出す）", async () => {
    const text = "　{灯里|あかり}が来た。\n　灯里が来た。";
    const known = collectKnownReadings([episode(text)], []);
    const { candidates } = findMisreadCandidates(text, "curly", [], known);
    const client = new VoiceEngineClient("http://127.0.0.1:9");
    const failed = await judgeMisreads(candidates, (s) => client.audioQuery(s, STYLE)).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(VoiceEngineError);
    expect((failed as VoiceEngineError).kind).toBe("unreachable");
  });

  it("答えにモーラの並びが無ければ、形が読めないとして投げる", async () => {
    const text = "　{灯里|あかり}が来た。\n　灯里が来た。";
    const known = collectKnownReadings([episode(text)], []);
    const { candidates } = findMisreadCandidates(text, "curly", [], known);
    engine = await startFakeVoiceEngine({ brokenAudioQuery: true });
    const client = new VoiceEngineClient(engine.url);
    await expect(judgeMisreads(candidates, (s) => client.audioQuery(s, STYLE))).rejects.toBeInstanceOf(
      MisreadAnswerError
    );
  });
});

describe("読みを集める", () => {
  it("傍点の代用（《・・》）とメモの行のルビは読みにしない。設定資料の1字の名前は入れる", () => {
    const text = "　｜強調《・・》した。\n// {港|みなと}\n　港へ行く。";
    const known = collectKnownReadings(
      [{ label: "第1話", text, notation: "site", dictionary: [] }],
      [{ surface: "恵", reading: "めぐみ" }]
    );
    expect([...known.keys()]).toEqual(["恵"]);
  });

  it("1字の語のルビ（{風|かぜ}）は集めない。設定資料の1字の名前・読みの辞書の1字の語は集める", () => {
    const known = collectKnownReadings(
      [episode("　{風|かぜ}が吹く。{港|みなと}。\n　風が止んだ。", "第1話", [
        { word: "空", quote: "空が", reading: "そら", source: "author" },
      ])],
      [{ surface: "恵", reading: "めぐみ" }]
    );
    expect(known.has("風")).toBe(false);
    expect(known.has("港")).toBe(false);
    expect(known.get("空")?.[0].source.kind).toBe("dictionary");
    expect(known.get("恵")?.[0].source).toEqual({ kind: "settings" });
    const text = "　{風|かぜ}が吹く。\n　風が止んだ。";
    const only = collectKnownReadings([episode(text)], []);
    expect(findMisreadCandidates(text, "curly", [], only).candidates).toEqual([]);
  });

  it("行の出どころが設定資料の読みか、文で見分ける", () => {
    const settings = collectKnownReadings([], [{ surface: "近衛騎士", reading: "こんえいきし" }]).get("近衛騎士")![0];
    const ruby = collectKnownReadings([episode("　{灯里|あかり}。")], []).get("灯里")![0];
    const label = "読み間違いの見込み";
    expect(isSettingsReadingFinding({ label, message: misreadMessage("近衛騎士", "コノエキシ", settings) })).toBe(true);
    expect(isSettingsReadingFinding({ label, message: misreadMessage("灯里", "ヒ", ruby) })).toBe(false);
    expect(isSettingsReadingFinding({ label: "誤字", message: misreadMessage("近衛騎士", "コノエキシ", settings) })).toBe(false);
  });

  it("消した辞書の項目（墓標）は使わない", () => {
    const known = collectKnownReadings(
      [episode("　港。", "第1話", [{ word: "港", quote: "港。", reading: "みなと", source: "author", removed: true }])],
      []
    );
    expect(known.size).toBe(0);
  });
});

describe("送る文の写しを作り直す", () => {
  it("読みを足さなければ、計画の文と同じ写しになる", () => {
    const text = "　{灯里|あかり}が「行こう」と言った。——灯里は頷く。\n// メモ\n　｜恵《めぐみ》";
    const spans = [{ start: text.indexOf("頷"), end: text.indexOf("頷") + 1, reading: "うなず" }];
    const plan = buildReadingPlan(text, "curly", spans, { splitDialogue: true });
    for (const sentence of plan) {
      expect(sentenceSpeechWith(text, sentence, "curly", spans)).toBe(sentence.speech);
    }
  });
});

describe("［ここにルビを振る］で本文に当てる（提案パネルの［適用］と同じ当て方）", () => {
  const time = "2026-11-14T00:00:00.000Z";
  const folder = "C:/works/akari";

  async function rowsFor(text: string, file: string, readings: Record<string, string>) {
    const notation = file.endsWith(".md") ? "curly" : "site";
    const known = collectKnownReadings([{ label: "第1話", text, notation, dictionary: [] }], []);
    const { candidates } = findMisreadCandidates(text, notation, [], known);
    const found = await judgeMisreads(candidates, await queryWith(readings));
    return buildMisreadFindings(folder, `${folder}/${file}`, text, notation, found, time);
  }

  it(".md は {灯里|あかり}、ルビの親文字には当たらない", async () => {
    const text = "　{灯里|あかり}と灯里が来た。";
    const rows = await rowsFor(text, "01.md", { 灯里: "ヒ" });
    expect(rows).toHaveLength(1);
    const applied = applyFindingToText(text, { ...rows[0], line: rows[0].hintLine });
    expect(applied.kind === "applied" && applied.text).toBe("　{灯里|あかり}と{灯里|あかり}が来た。");
  });

  it(".txt は ｜灯里《あかり》、当て読みのカタカナはそのまま振る", async () => {
    const text = "　｜本気《マジ》で行く。\n　本気だった。";
    const rows = await rowsFor(text, "01.txt", { 本気: "ホンキ" });
    expect(rows).toHaveLength(1);
    expect(rows[0].suggestion).toBe("｜本気《マジ》");
    const applied = applyFindingToText(text, { ...rows[0], line: rows[0].hintLine });
    expect(applied.kind === "applied" && applied.text).toBe("　｜本気《マジ》で行く。\n　｜本気《マジ》だった。");
  });

  it.each([
    ["01.md", "灯里、灯里、灯里", (word: string) => `{${word}|あかり}`],
    ["01.txt", "灯里、灯里、灯里", (word: string) => `｜${word}《あかり》`],
    ["01.md", "灯里が灯里と灯里を灯里に。", (word: string) => `{${word}|あかり}`],
    ["01.md", "灯里が行く。遠い遠い道をずっと行く。灯里が行く。遠い遠い道をずっと行く。", (word: string) => `{${word}|あかり}`],
  ])("%s「%s」：同じ語が1行に並んでも、それぞれ自分の所へルビが振られ、戻すとそこだけが戻る", async (file, line, ruby) => {
    const head = file.endsWith(".md") ? "　{灯里|あかり}だ。" : "　｜灯里《あかり》だ。";
    const text = `${head}\n${line}`;
    const rows = await rowsFor(text, file, { 灯里: "ヒ" });
    const places = [...line.matchAll(/灯里/gu)].map((match) => match.index);
    const results = rows.map((row) => {
      const applied = applyFindingToText(text, { ...row, line: row.hintLine });
      if (applied.kind !== "applied") return applied.kind;
      const after = applied.text.split("\n")[1];
      expect(locateAppliedSuggestion(after, { ...row, appliedAt: applied.at })).toEqual({ kind: "found", at: applied.at });
      return after;
    });
    expect(results).toEqual(places.map((at) => line.slice(0, at) + ruby("灯里") + line.slice(at + 2)));
    // 読みの辞書の句は、原文が行ぜんたいの行でも、記法を含まない短い窓のまま
    for (const [index, row] of rows.entries()) {
      const at = places[index];
      const quote = misreadWindow(line, at, at + 2, file.endsWith(".md") ? "curly" : "site");
      expect(misreadDictionaryEntry(row, file.endsWith(".md") ? "curly" : "site", text)).toEqual({
        word: "灯里", quote, reading: "あかり",
      });
    }
  });

  it("同じ窓が前の行にもあるとき、行の手がかりで指した行に当たる", async () => {
    const text = "　{灯里|あかり}だ。\n「灯里！」\n「灯里！」";
    const rows = await rowsFor(text, "01.md", { 灯里: "ヒ" });
    // 同じ窓は1つの番号に畳まれる（1つ目に当て、調べ直すと2つ目がまた並ぶ。features の試験）
    expect(rows).toHaveLength(1);
    const applied = applyFindingToText(text, { ...rows[0], line: rows[0].hintLine });
    expect(applied.kind === "applied" && applied.text).toBe("　{灯里|あかり}だ。\n「{灯里|あかり}！」\n「灯里！」");
  });
});

describe("行の原文（窓）", () => {
  it("記法を含まず、語がちょうど1回", () => {
    const text = "　{灯里|あかり}と灯里が灯里す。";
    const at = text.indexOf("と灯里") + 1;
    const window = misreadWindow(text, at, at + 1, "curly");
    expect(window).not.toMatch(/[{}|]/);
    expect(window.split("灯里").length - 1).toBe(1);
    expect(window.startsWith("と灯里")).toBe(true);
  });
});
