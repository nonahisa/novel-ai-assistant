import type { StoryFact } from "../models/storyFact";
import { canonicalPredicate } from "./predicateArity";
import {
  isQuotedParagraph,
  isSceneBreakLine,
  parseSmallNumber,
  readHeadMarker,
  type SceneClockEpisode,
} from "./sceneClock";

/**
 * 年齢と、あいだに経った年数を引き算する（設計書6.88.6。**AIを使わない**）。
 *
 * ## なぜ要るのか
 *
 * 「あれから二年がたった」のあとで十歳が十五歳になっていても、確かめの段（P-12b）は
 * 「時間がたったので年齢の変化は自然」と取り下げた（2026-12-23 の測定、jikei-04・jikei-10）。
 * AI は時がたったことだけを見て、数を比べていない。両方の数が本文にあるなら、合うかは
 * 引き算で決まる。
 *
 * ## 決めるのは、本文から決まる組だけ
 *
 * **決められない組は返さない**（呼ぶ側は今までの道へ回す）。ここの答えは AI の取り下げを
 * 覆すので、間違えると誤検知がそのまま作者に届く。次のものは決めない：
 *
 * - 地の文の断定でない年齢（台詞・伝聞・回想・嘘の疑い）、幅のある年齢（「十五、六歳」「二十歳くらい」）
 * - その行で、数が主語の人物のものだと確かめられない年齢（抽出が2人の年齢を取り違えうる）
 * - 幅のある経過（「数年」「十数年」）、別の出来事から数えた経過（「母が死んで三年がたった」）
 * - 回想の印や、年を取らない・若返るなどの理由が書かれた話
 *
 * ## 上限と下限で、要る確かさが違う
 *
 * 書かれていない時間は**足す向きにしか働かない**。だから「四十年たったのに1つしか
 * 増えていない」は、ほかに時間の飛びがあっても言える。「二年で5つ増えた」は、
 * あいだに印の無い飛びが1つでもあれば言えない。
 *
 * VS Code にも `node:` にも依存しない（拡張機能と MCP が同じ判定を通る。6.88.10）。
 */

/** 年齢の組1つの答え。`fits` でも `conflict` でもない組は返さない */
export interface AgeVerdict {
  leftId: string;
  rightId: string;
  verdict: "fits" | "conflict";
  /** 作者が読む引き算の1文 */
  reason: string;
}

export interface AgeJudgeInput {
  facts: readonly StoryFact[];
  /** 事実の id → 本文の場所。資料から組んだ事実には無い（＝決めない） */
  places: ReadonlyMap<string, { filePath: string; line: number }>;
  /** 本文。`filePath` は `places` と同じ書き方で渡す */
  episodes: readonly SceneClockEpisode[];
  /** 人物の名前と別名、設定資料の文。数の持ち主と、年を取らない人物かを確かめる */
  characters: readonly AgeCharacter[];
}

/** 引き算に要る人物の欄（`Character` をそのまま渡せる） */
export interface AgeCharacter {
  id: string;
  name: string;
  aliases: readonly string[];
  summary?: string | null;
  role?: string | null;
  appearance?: string | null;
  personality?: string | null;
}

/** 誕生日の前後で動く幅（年） */
const BIRTHDAY_MARGIN = 1;

/** これ以上の年齢は、人と同じように年を取るとは限らないので決めない */
const HUMAN_AGE_LIMIT = 100;

const NUM = "[0-9０-９一二三四五六七八九十]+";

/** 値が「N歳」だけか。「二十歳のころのまま」「十五、六歳」「二十歳くらい」は読まない */
const PLAIN_AGE = new RegExp(`^(?:満)?(${NUM})(?:歳|才)(?:になった|になる|になり|だった)?$`, "u");

/** 数の前にあれば、数がそのままの年齢ではない（「十五、六歳」「数十歳」「約二十歳」） */
const NOT_EXACT_BEFORE = /(?:[0-9０-９一二三四五六七八九十百数何、,，・〜～]|約|およそ|ほぼ)$/u;

/** 「N歳」の後ろにあれば、その時点の年齢の断定ではない */
const NOT_EXACT_AFTER =
  /^(?:くらい|ぐらい|ほど|前後|近く|過ぎ|すぎ|そこそこ|以上|以下|未満|頃|ごろ|ころ|の頃|のころ|の時|のとき|のまま|違い|差|年上|年下|離れ|まで|から|に見え|にしか|では|じゃ|でな|にな(?:らな|れな|ったら|れば|るまで|ると)|には|にも|だったころ|だった頃|だったとき|だった時)/u;

/** その行にあれば、いまの年齢の断定ではない（先のこと・人から聞いたこと・嘘・故人の年） */
const NOT_ASSERTED_LINE =
  /来年|再来年|あと[^、。]{0,4}年|もし|仮に|だろう|らしい|かもしれ|はずだ|という話|と言い張|と名乗|嘘|うそ|偽|サバを|ごまか|ふりを|享年|没年|遺影|肖像|写真|見た目|に見え|夢/u;

/** 数と名前のあいだにあれば、年齢は別の人のもの（「モモカの母は四十歳」） */
const KIN = /母|父|兄|弟|姉|妹|娘|息子|祖|孫|夫|妻|伯|叔|甥|姪|友|子ども|子供/u;

/** 場面にあれば、時がまっすぐ進んでいない */
const FLASHBACK =
  /年前|当時|あの頃|あのころ|かつて|回想|思い出|思い返|昔の|昔、|幼い頃|幼いころ|子どものころ|子供の頃|過去/u;

/**
 * 人と同じように年を取らない理由の語。
 *
 * **読んだ本文と設定資料のどこかに1つでもあれば決めない。** 理由は年齢の行の近くに
 * 書かれるとは限らず（第1話で「森の番人は年を取らない」と説明する）、近くだけを見ると
 * 決まりのある作品で毎回誤検知を出す
 */
const AGELESS =
  /[年歳齢]を?(?:取|と)ら(?:な|ず|ぬ)|年を食わ|老い(?:な|ず|ぬ|を知ら)|老け(?:な|ず|ぬ)|不老|不死|若返|若がえ|年齢(?:が|は)?(?:止|変わら)|成長(?:が|は|を)?(?:止|早|速|遅)|時(?:間)?(?:が|を)(?:止ま|止め)(?![^。]{0,3}(?:よう|かの|みたい))|時(?:間)?を(?:巻き戻|遡)|転生|生まれ変わ|憑依|(?:体|身体|心|魂)が入れ替わ|乗り移|冷凍睡眠|コールドスリープ|タイムスリップ|タイムリープ|吸血鬼|エルフ|妖精|妖怪|精霊|仙人|長命|数百年|何百年/u;

/** 残された側の説明が、年を取らない理由を言っているか（取り下げを覆さない） */
export function mentionsAgeless(text: string): boolean {
  return AGELESS.test(text);
}

/**
 * 場面の頭の文で、**前の場面から**何年たったかを言い切る形。
 *
 * 「母が死んで三年がたった」は前の場面から数えた年数ではないので、文の頭に年数が
 * 来る形（前に付くのは「あれから」などだけ）に絞る
 */
const YEARS_PASSED = new RegExp(
  `^(?:(?:あれから|それから|その後|さらに)、?)?(?:ちょうど|丸|まる)?(${NUM})年` +
    "(?:(?:の(?:歳月|月日|時))?が(?:たった|経った|過ぎた|流れた|経過した|たち、|経ち、|過ぎ、|流れ、|経過し、)|後(?:。|、|$|の(?:春|夏|秋|冬|ある|今|今日)))",
  "u"
);

/** 年の単位で時が進んだと読めるが、いくつかは決まらない語（`YEARS_PASSED` で読んだ分は除いてから探す） */
const YEARS_UNKNOWN = new RegExp(
  "[数何幾]年|数十年|十数年|翌年|明くる年|あくる年|年が明け|年が改ま|年越し|新年|元日|歳月|年月|長い時が|誕生日|成人の" +
    `|[0-9０-９一二三四五六七八九十百]+年(?:半|余|あまり|近く|ほど|くらい|ぐらい|以上|目|生|ぶり|後|間|が?(?:たっ|経っ|過ぎ|流れ|経過))`,
  "u"
);

interface AgeReading {
  fact: StoryFact;
  age: number;
  /** 話の並びでの位置と、行（0始まり）、その行の中で年齢の書かれた所 */
  episode: number;
  line: number;
  start: number;
  end: number;
}

/** 本文1話ぶん。台詞の中は経過にも回想にも数えないので、伏せた行も持つ */
interface EpisodeLines {
  chapter: number;
  raw: readonly string[];
  narration: readonly string[];
}

/** 年齢の事実を総当たりで比べ、決まった組だけを返す */
export function judgeAges(input: AgeJudgeInput): AgeVerdict[] {
  // 同じ話数が2つある・話数の無い本文は、前後の話のつながりが決まらないので使わない
  const chapters = input.episodes
    .filter((episode) => episode.chapter !== null)
    .map((episode) => ({ ...episode, chapter: episode.chapter as number }))
    .sort((a, b) => a.chapter - b.chapter);
  const indexOf = new Map(chapters.map((episode, index) => [episode.filePath, index]));
  const episodes: EpisodeLines[] = chapters.map((episode) => {
    const raw = episode.text.split("\n").map((line) => line.replace(/\r$/u, ""));
    return { chapter: episode.chapter, raw, narration: raw.map(hideSpeech) };
  });
  const hasAgelessWord = episodes.some((episode) => episode.raw.some(mentionsAgeless));
  if (hasAgelessWord) return [];

  const people = new Map(input.characters.map((character) => [character.id, character]));
  const readings = new Map<string, AgeReading[]>();
  for (const fact of input.facts) {
    const place = input.places.get(fact.id);
    const person = people.get(fact.subject);
    if (!place || !person || isAgelessPerson(person)) continue;
    const episode = indexOf.get(place.filePath);
    if (episode === undefined) continue;
    const reading = readAge(fact, episode, place.line - 1, episodes[episode], person, input.characters);
    if (!reading) continue;
    const list = readings.get(fact.subject);
    if (list) list.push(reading);
    else readings.set(fact.subject, [reading]);
  }

  const verdicts: AgeVerdict[] = [];
  for (const list of readings.values()) {
    list.sort((a, b) => a.episode - b.episode || a.line - b.line || a.start - b.start);
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const verdict = judgePair(list[i], list[j], episodes);
        if (verdict) verdicts.push(verdict);
      }
    }
  }
  return verdicts;
}

function isAgelessPerson(person: AgeCharacter): boolean {
  return [person.summary, person.role, person.appearance, person.personality].some(
    (text) => typeof text === "string" && mentionsAgeless(text)
  );
}

/** 台詞の中を同じ長さの空白に置き換える（位置をずらさない） */
function hideSpeech(line: string): string {
  // 閉じかっこの無い台詞（段落をまたぐ長い台詞）は行ごと伏せる
  if (isQuotedParagraph(line.replace(/^[\s　]+/u, "")) && !/[」』]/u.test(line)) {
    return "　".repeat(line.length);
  }
  return line.replace(/「[^」]*」|『[^』]*』/gu, (speech) => "　".repeat(speech.length));
}

function readAge(
  fact: StoryFact,
  episode: number,
  line: number,
  lines: EpisodeLines,
  person: AgeCharacter,
  characters: readonly AgeCharacter[]
): AgeReading | null {
  if (canonicalPredicate(fact.predicate) !== "年齢") return null;
  if (fact.modality !== "narration" || fact.kind === "knowledge") return null;
  const matched = PLAIN_AGE.exec(fact.value.trim());
  if (!matched) return null;
  const age = parseSmallNumber(matched[1]);
  if (age === null || age >= HUMAN_AGE_LIMIT) return null;

  const text = lines.narration[line];
  if (text === undefined || NOT_ASSERTED_LINE.test(text)) return null;
  // 台詞を伏せた行で探すので、「」の中の年齢は、地の文として返ってきてもここで落ちる
  const spot = findOwnAge(text, matched[1], person, characters);
  if (!spot) return null;
  if (inFlashback(lines, line)) return null;
  return { fact, age, episode, line, ...spot };
}

/**
 * その行で、この人物の年齢として書かれている所。確かめられなければ null。
 *
 * 1行に2人の年齢があると（「ソウタは十七歳になり、モモカは十五歳になった」）、抽出が
 * 値を逆に付けることがある。引き算は AI の取り下げを覆すので、**数のすぐ後ろの名前
 * （「五歳のコタロウ」）か、直前の名前が主語の人物のもの**のときだけ読む
 */
function findOwnAge(
  text: string,
  digits: string,
  person: AgeCharacter,
  characters: readonly AgeCharacter[]
): { start: number; end: number } | null {
  const own = namesOf(person);
  const names = characters.flatMap((character) =>
    namesOf(character).map((name) => ({ name, own: own.includes(name) }))
  );
  const pattern = new RegExp(`${digits}(?:歳|才)`, "gu");
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    const before = text.slice(0, start);
    const after = text.slice(end);
    if (NOT_EXACT_BEFORE.test(before) || NOT_EXACT_AFTER.test(after)) continue;

    const follower = longestName(names, (name) => after.startsWith(`の${name}`));
    if (follower) {
      if (follower.own) return { start, end };
      continue;
    }
    // 文をまたいで前の名前を借りない（「ソウタが笑った。十歳だった」は誰の年か決まらない）
    const clause = before.slice(before.lastIndexOf("。") + 1);
    const nearest = nearestName(names, clause);
    if (!nearest?.own) continue;
    const between = clause.slice(nearest.end);
    if (/^の(?!年|歳)/u.test(between) || KIN.test(between)) continue;
    // 別の年齢をまたいで名前を借りない
    if (/[歳才]/u.test(between)) continue;
    return { start, end };
  }
  return null;
}

interface NameEntry {
  name: string;
  own: boolean;
}

function namesOf(character: AgeCharacter): string[] {
  return [character.name, ...character.aliases].map((name) => name.trim()).filter(Boolean);
}

function longestName(
  names: readonly NameEntry[],
  matches: (name: string) => boolean
): NameEntry | undefined {
  return names
    .filter((entry) => matches(entry.name))
    .sort((a, b) => b.name.length - a.name.length)[0];
}

function nearestName(
  names: readonly NameEntry[],
  text: string
): (NameEntry & { end: number }) | undefined {
  return names
    .map((entry) => ({ ...entry, end: text.lastIndexOf(entry.name) + entry.name.length, at: text.lastIndexOf(entry.name) }))
    .filter((entry) => entry.at >= 0)
    .sort((a, b) => b.end - a.end || b.name.length - a.name.length)[0];
}

/** その行までの同じ場面に、回想の印があるか */
function inFlashback(lines: EpisodeLines, line: number): boolean {
  for (let at = line; at >= 0; at -= 1) {
    if (at !== line && isSceneBreakLine(lines.raw[at])) return false;
    if (FLASHBACK.test(lines.narration[at])) return true;
  }
  return false;
}

/** 2つの年齢のあいだを読んだもの */
interface Span {
  /** 場面の頭で言い切られた年数（書かれた順） */
  passed: Array<{ years: number; words: string }>;
  /** 年の単位で進んだが、いくつか決まらない語があった */
  unknown: boolean;
  /** 最初の経過より前に、何日・何年飛んだか分からない場面の切れ目があった */
  gapBefore: boolean;
  /** 最後の経過より後に、同じ切れ目があった */
  gapAfter: boolean;
}

function judgePair(
  left: AgeReading,
  right: AgeReading,
  episodes: readonly EpisodeLines[]
): AgeVerdict | null {
  // あいだの話が渡っていない（話を絞った実行）なら、抜けた話の年数を落とす
  for (let at = left.episode; at < right.episode; at += 1) {
    if (episodes[at + 1].chapter !== episodes[at].chapter + 1) return null;
  }
  const difference = right.age - left.age;
  // 減っているのは、印の無い回想かもしれない。今までの道に任せる
  if (difference < 0) return null;

  const span = readSpan(left, right, episodes);
  // 最後の経過のあとで場面が飛んでいれば、別の時の筋へ戻ったのかもしれない
  if (span.passed.length === 0 || span.unknown || span.gapAfter) return null;

  const longest = Math.max(...span.passed.map((item) => item.years));
  const words = span.passed.map((item) => `「${item.words}」`).join("");
  const reason =
    `あいだの本文に${words}とある。年齢は${left.age}歳から${right.age}歳で` +
    (difference === 0 ? "変わっておらず" : `${difference}つ増えていて`);
  const base = { leftId: left.fact.id, rightId: right.fact.id };

  // 書かれていない時間は足す向きにしか働かないので、少なすぎるほうは飛びがあっても言える
  if (difference < longest - BIRTHDAY_MARGIN) {
    return { ...base, verdict: "conflict", reason: `${reason}、経った年数より少ない` };
  }
  // 経過が2つ以上あると、同じ時から数えたのか足すのかが決まらない
  if (span.passed.length > 1) return null;
  if (difference <= longest + BIRTHDAY_MARGIN) {
    return { ...base, verdict: "fits", reason: `${reason}、経った年数と合う` };
  }
  if (span.gapBefore) return null;
  return { ...base, verdict: "conflict", reason: `${reason}、経った年数より多い` };
}

function readSpan(
  left: AgeReading,
  right: AgeReading,
  episodes: readonly EpisodeLines[]
): Span {
  const span: Span = { passed: [], unknown: false, gapBefore: false, gapAfter: false };
  const gap = (): void => {
    if (span.passed.length === 0) span.gapBefore = true;
    span.gapAfter = true;
  };

  for (let at = left.episode; at <= right.episode; at += 1) {
    const { raw, narration } = episodes[at];
    const first = at === left.episode ? left.line : 0;
    const last = at === right.episode ? right.line : raw.length - 1;
    // 話の頭は場面の切れ目として扱う
    let head = at !== left.episode;
    for (let line = first; line <= last; line += 1) {
      if (raw[line].trim() === "") continue;
      if (isSceneBreakLine(raw[line])) {
        head = true;
        continue;
      }
      const from = at === left.episode && line === left.line ? left.end : 0;
      const to = at === right.episode && line === right.line ? right.start : narration[line].length;
      let rest = narration[line].slice(from, to);
      if (head) {
        head = false;
        const trimmed = rest.replace(/^[\s　]+/u, "");
        const passed = YEARS_PASSED.exec(trimmed);
        const years = passed ? parseSmallNumber(passed[1]) : null;
        if (passed && years !== null) {
          span.passed.push({ years, words: passed[0].replace(/[、。]$/u, "") });
          span.gapAfter = false;
          rest = trimmed.slice(passed[0].length);
        } else {
          // 「翌朝」「三日後」は1年に満たないので、誕生日の幅に入る
          const marker = readHeadMarker(trimmed);
          if (!marker || marker.kind === "cut") gap();
        }
      }
      // 経過のあとに回想が挟まれば、その年数は回想の中のものかもしれない
      if (YEARS_UNKNOWN.test(rest) || (span.passed.length > 0 && FLASHBACK.test(rest))) {
        span.unknown = true;
      }
    }
  }
  return span;
}
