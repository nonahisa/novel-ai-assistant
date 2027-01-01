import { castEntryKey, castLookup, type CastDialogue, type CastEntry } from "./voiceCast";
import { fromSiteNotation, stripRuby } from "./ruby";

/**
 * 台詞の話者を、朗読と別に全部の話へ付ける——混ぜ方と数え方（設計書6.42.6）。
 *
 * 置き場は朗読の配役と同じファイル（`.aiwriter/voiceCast/<話>.json`）。話者を2か所に持つと、片方で直しても
 * もう片方が古いまま残るため。ここは純粋な計算だけを持つ。
 */

/** 1つの台詞の話者。「不明」は両方 null */
export interface SpeakerAnswer {
  speakerId: string | null;
  speakerName: string | null;
}

/**
 * 作者が話者を直した台詞（`CastDialogue.index` → その行）。
 *
 * 同じ字の台詞が前で増減すると番目がずれる。**その字の台詞も作者の行も1つずつなら、番目が違っても作者の行とみなす**
 * （みなさないと、AIの行が並んで足され、作者の直しが隠れる）。2つ以上あるときは、どれのことか決められないので当てない。
 */
export function authorHeldDialogues(
  entries: readonly CastEntry[],
  dialogues: readonly CastDialogue[]
): Map<number, CastEntry> {
  const author = entries.filter((entry) => entry.source === "author");
  const byKey = new Map(author.map((entry) => [castEntryKey(entry), entry]));
  const held = new Map<number, CastEntry>();
  for (const dialogue of dialogues) {
    const exact = byKey.get(castEntryKey(dialogue));
    if (exact) {
      held.set(dialogue.index, exact);
      continue;
    }
    const rows = author.filter((entry) => entry.quote === dialogue.quote);
    if (rows.length === 1 && dialogues.filter((one) => one.quote === dialogue.quote).length === 1) {
      held.set(dialogue.index, rows[0]);
    }
  }
  return held;
}

/**
 * 話者だけを訊いた答えを混ぜる。
 *
 * - 作者の行は1つも変えない
 * - AIの行は話者だけを替え、**気持ちは前の推定を残す**。前の推定が無ければ「平静・中」に、まだ訊いていない印を付ける
 * - 答えの無い台詞（検算で捨てた）は、前の行があればそのまま残す
 * - 本文に無くなった台詞のAIの行は落とす（朗読の推定し直しと同じ）
 */
export function mergeSpeakerAnswers(
  existing: readonly CastEntry[],
  dialogues: readonly CastDialogue[],
  /** `CastDialogue.index` → 話者 */
  answers: ReadonlyMap<number, SpeakerAnswer>
): CastEntry[] {
  const held = authorHeldDialogues(existing, dialogues);
  const before = castLookup(existing.filter((entry) => entry.source === "ai"), dialogues);
  const out = existing.filter((entry) => entry.source === "author");
  for (const dialogue of dialogues) {
    if (held.has(dialogue.index)) continue;
    const prior = before.get(dialogue.index);
    const answer = answers.get(dialogue.index);
    if (!prior && !answer) continue;
    const pending = prior ? prior.emotionPending === true : true;
    out.push({
      quote: dialogue.quote,
      nth: dialogue.nth,
      speakerId: answer ? answer.speakerId : prior!.speakerId,
      speakerName: answer ? answer.speakerName : prior!.speakerName,
      emotion: prior?.emotion ?? "平静",
      intensity: prior?.intensity ?? "中",
      source: "ai",
      ...(pending ? { emotionPending: true as const } : {}),
    });
  }
  return out;
}

/** 作者が話者だけを直す。気持ちは今の推定を引き継ぐ（無ければ、まだ訊いていない印を付ける） */
export function editSpeaker(
  entries: readonly CastEntry[],
  dialogues: readonly CastDialogue[],
  target: CastDialogue,
  answer: SpeakerAnswer
): CastEntry[] {
  const held = authorHeldDialogues(entries, dialogues).get(target.index);
  const now = held ?? castLookup(entries.filter((entry) => entry.source === "ai"), dialogues).get(target.index);
  const next: CastEntry = {
    quote: target.quote,
    nth: target.nth,
    speakerId: answer.speakerId,
    speakerName: answer.speakerName,
    emotion: now?.emotion ?? "平静",
    intensity: now?.intensity ?? "中",
    source: "author",
    ...(now && now.emotionPending !== true ? {} : { emotionPending: true as const }),
  };
  const key = castEntryKey(next);
  // 番目がずれていた作者の行も、今の番目の1行に置き換える（古い行を残すと、次に同じ字が増えたとき別の台詞へ当たる）
  return [...entries.filter((entry) => entry !== held && castEntryKey(entry) !== key), next];
}

/**
 * その話に名前も別名も出てこない人物か（答えを使わない）。
 *
 * AIは、場面にいない人物の名前を一覧から選ぶことがある（似た名前の故人に当てた。2027-01-01 の測りで取り違え9のうち3）。
 * 地の文を語る人物は名前が出ないことが多いので、語り手の印がある人物は除く
 */
export function absentFromEpisode(
  text: string,
  person: { name: string; aliases: readonly string[]; narrates?: unknown }
): boolean {
  if (person.narrates) return false;
  // 「山田 太郎」とだけ登録した人物が、本文では「山田太郎」「山田」、ルビ付きの `{山田|やまだ}` で出る。
  // 居る人物を消すより、居ない人物の答えが残るほうがよいので、広めに「出ている」とみる
  const plain = fromSiteNotation(text);
  const body = stripRuby(plain).replace(NAME_GAP, "");
  return ![person.name, ...person.aliases].some((name) =>
    [name.replace(NAME_GAP, ""), ...name.split(NAME_GAP).filter((part) => Array.from(part).length >= 2)].some(
      (one) => one !== "" && body.includes(one)
    )
  );
}

/** 姓と名の間の空白・中黒 */
const NAME_GAP = /[\s・･＝=]+/gu;

export interface SpeakerTally {
  dialogues: number;
  /** 話者が人物に決まっている */
  known: number;
  /** そのうち、作者が決めた */
  byAuthor: number;
  /** 作者が「不明」と決めた（もう確かめなくてよい） */
  unknownByAuthor: number;
  /** 決まっていない（AIの「不明」・まだ訊いていない・検算で捨てた）。確かめる対象 */
  open: number[];
}

/** 話者の決まり具合を数える。`open` は確かめる台詞の番号（本文の順） */
export function tallySpeakers(entries: readonly CastEntry[], dialogues: readonly CastDialogue[]): SpeakerTally {
  const held = authorHeldDialogues(entries, dialogues);
  const ai = castLookup(entries.filter((entry) => entry.source === "ai"), dialogues);
  const tally: SpeakerTally = { dialogues: dialogues.length, known: 0, byAuthor: 0, unknownByAuthor: 0, open: [] };
  for (const dialogue of dialogues) {
    const author = held.get(dialogue.index);
    if (author) {
      if (author.speakerId === null) tally.unknownByAuthor++;
      else {
        tally.known++;
        tally.byAuthor++;
      }
      continue;
    }
    if ((ai.get(dialogue.index)?.speakerId ?? null) === null) tally.open.push(dialogue.index);
    else tally.known++;
  }
  return tally;
}
