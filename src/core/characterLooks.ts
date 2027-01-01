import type { Character, CharacterPhysical } from "../models/character";
import { hashText } from "./hash";
import { collectMentionExcerpts, trimToBudget, type ExcerptSource, type MentionExcerpt } from "./mentionExcerpts";
import { wordsNotIn } from "./characterIntroduction";
import { stripRuby } from "./ruby";

/**
 * 人物の外見の細目（`physical`。髪・目・服装など8つ）を、本文の抜粋から取り出す（P-17。設計書6.126）。
 *
 * 抽出が入れるのは1つの文（`appearance`）だけで、細目はどこからも入らなかった。コミカライズ向けの
 * 書き出しと、挿絵の頼みには、項目ごとの値が要る。
 *
 * **空いている項目だけを埋める案を作る。** 入っている値は作者が書いたか、前に選んだものなので替えない
 */

export type LookKey = keyof CharacterPhysical;

export const LOOK_FIELDS: ReadonlyArray<{ key: LookKey; label: string; hint: string }> = [
  { key: "age", label: "年齢", hint: "本文にある年齢か、「老人」「十代に見える」のような年ごろ" },
  { key: "height", label: "身長", hint: "背の高さ" },
  { key: "build", label: "体格", hint: "体つき、姿勢" },
  { key: "hair", label: "髪", hint: "色、長さ、髪型" },
  { key: "eyes", label: "目", hint: "瞳の色、目つき" },
  { key: "skin", label: "肌", hint: "色、質感" },
  { key: "distinctive", label: "特徴", hint: "傷、ひげ、耳や角の形など、いつも見えるもの" },
  { key: "clothing", label: "服装", hint: "主な服装、いつも身につけている物" },
];

/** 値1つの長さ。書き出しでは1行に並ぶ */
export const LOOK_VALUE_MAX_CHARS = 60;
/** これより短い引用は、本文のどこにでも在るので根拠にならない */
const EVIDENCE_MIN_CHARS = 4;

export const emptyPhysical = (): CharacterPhysical => ({
  age: null, height: null, build: null, hair: null, eyes: null, skin: null, distinctive: null, clothing: null,
});

/** まだ空いている項目 */
export function openLookKeys(character: Pick<Character, "physical">): LookKey[] {
  return LOOK_FIELDS.map((one) => one.key).filter((key) => !character.physical?.[key]?.trim());
}

/** 入力欄の形。空いている項目も名前だけ並べ、どこへ書けばよいかが分かるようにする */
export function formatLooksForEdit(physical: CharacterPhysical | null): string {
  return LOOK_FIELDS.map(({ key, label }) => `${label}：${(physical?.[key] ?? "").replace(/\s*\n\s*/g, " ")}`).join("\n");
}

/** 読む画面の1行（「髪：黒髪、目：青」） */
export function looksAsText(physical: CharacterPhysical | null | undefined): string {
  return LOOK_FIELDS.flatMap(({ key, label }) => (physical?.[key]?.trim() ? [`${label}：${physical[key].trim()}`] : [])).join("、");
}

/** 2人を1人にまとめるとき。残す側の空いている項目だけを、もう片方で埋める */
export function unifyPhysical(keep: CharacterPhysical | null, absorb: CharacterPhysical | null): CharacterPhysical | null {
  if (!keep || !absorb) return keep ?? absorb;
  const out = { ...keep };
  for (const { key } of LOOK_FIELDS) if (!out[key]?.trim()) out[key] = absorb[key];
  return out;
}

export class LooksEditError extends Error {}

/** 読めない行は捨てずに止める（黙って捨てると、書いた字が消える） */
export function parseLooksEdit(text: string): CharacterPhysical | null {
  const out = emptyPhysical();
  const seen = new Set<LookKey>();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^([^：:=＝]+)[：:=＝](.*)$/u.exec(line);
    const found = match && LOOK_FIELDS.find((one) => one.label === match[1].trim());
    if (!match || !found) {
      throw new LooksEditError(
        `容姿の細目の${index + 1}行目「${line.slice(0, 20)}」を読み取れません。保存していません。` +
          `「髪：黒髪」の形で、${LOOK_FIELDS.map((one) => one.label).join("・")}のどれかで始めてください。`
      );
    }
    if (seen.has(found.key)) throw new LooksEditError(`容姿の細目に「${found.label}」が2行あります。保存していません。1行にまとめてください。`);
    seen.add(found.key);
    out[found.key] = match[2].trim() || null;
  }
  return Object.values(out).some((value) => value !== null) ? out : null;
}

export interface LookProposal {
  key: LookKey;
  value: string;
  /** 本文からの引用（抜粋の中に、そのまま在る） */
  evidence: string;
  /** 引用のある話の名前 */
  label: string;
}

export interface LookCheck {
  proposals: LookProposal[];
  dropped: Array<{ key: string; reason: string }>;
}

/** 外見の話をしている見込みのある行の語。広めに拾い、違うものは AI と検算が落とす */
const LOOK_WORDS =
  /髪|金髪|白髪|坊主頭|瞳|眼|目(?:つき|元|の色|をし|が[青赤黒茶緑金細大鋭切])|まつ|眉|肌|顔立ち|背[がは丸の筋]|身長|長身|小柄|大柄|体格|体つき|身体つき|体躯|痩|太っ|華奢|筋肉|傷|痣|隻眼|片腕|義手|眼鏡|メガネ|髭|ひげ|ヒゲ|耳|角|尻尾|翼|羽|服|装束|着[てた物替]|着こ|身に[着つ]|羽織|袴|スーツ|ローブ|鎧|ドレス|マント|エプロン|前掛け|スカート|シャツ|コート|帽子|冠|指輪|歳|才[のでく、。]|年齢|[十二三四五六七八九]代|小学生|中学生|高校生|大学生|年寄り|若者|老人|老婆|老爺|少年|少女|青年|中年|幼|美人|美少|美形/u;

/** 外見の語の行の、前後に添える行の数 */
const LOOK_CONTEXT_LINES = 2;
export const LOOK_EXCERPT_MAX_CHARS = 6000;

/**
 * 名前が出てくる所のうち、外見の語がある行の前後だけを集める。無ければ空（その人物は AI に訊かない）。
 * ルビは外す（AI は親文字だけを引用するので、残すと根拠の照らしが外れる）
 */
export function lookExcerpts(sources: readonly ExcerptSource[], terms: string[], otherNames: string[]): MentionExcerpt[] {
  const plain = sources.map((source) => ({ ...source, text: stripRuby(source.text) }));
  const near = collectMentionExcerpts(plain, terms, {
    otherNames,
    windowChars: 300,
    maxExcerpts: Number.MAX_SAFE_INTEGER,
    maxTotalChars: Number.MAX_SAFE_INTEGER,
  });
  const found = near.flatMap(({ label, text }) => {
    const lines = text.split(/\r?\n/).filter((line) => line.trim());
    const keep = new Set<number>();
    lines.forEach((line, at) => {
      if (!LOOK_WORDS.test(line)) return;
      for (let one = at - LOOK_CONTEXT_LINES; one <= at + LOOK_CONTEXT_LINES; one++) if (one in lines) keep.add(one);
    });
    const kept = [...keep].sort((a, b) => a - b).map((at) => lines[at].trim());
    return kept.length > 0 ? [{ label, text: kept.join("\n") }] : [];
  });
  return trimToBudget(found, LOOK_EXCERPT_MAX_CHARS);
}

const packed = (text: string): string => text.replace(/[\s　]/gu, "");

/**
 * AIの答えを確かめる（CLAUDE.md 規則3）。値の漢字・カタカナ・数字は、引用した一節の中に在る物だけを通す
 */
export function checkLooks(answer: unknown, excerpts: readonly MentionExcerpt[], open: readonly LookKey[]): LookCheck {
  const result: LookCheck = { proposals: [], dropped: [] };
  if (typeof answer !== "object" || answer === null) return result;
  for (const { key } of LOOK_FIELDS) {
    const item: unknown = (answer as Record<string, unknown>)[key];
    if (item === null || item === undefined) continue;
    const { value, evidence } = item as { value?: unknown; evidence?: unknown };
    if (typeof value !== "string" || !value.trim()) continue;
    const drop = (reason: string): void => void result.dropped.push({ key, reason });
    if (!open.includes(key)) { drop("もう値がある"); continue; }
    const text = value.trim().replace(/[。\s]+$/u, "");
    if ([...text].length > LOOK_VALUE_MAX_CHARS) { drop("長すぎる"); continue; }
    if (typeof evidence !== "string" || [...packed(evidence)].length < EVIDENCE_MIN_CHARS) { drop("根拠が無い"); continue; }
    const quote = packed(evidence);
    const source = excerpts.find((one) => packed(one.text).includes(quote));
    if (!source) { drop("根拠が本文に無い"); continue; }
    const outside = wordsNotIn(text, evidence);
    // 離れた2か所の言葉を並べた値は、引用に在る分だけを残す（丸ごと捨てると、正しい半分まで消える）
    const kept = outside.length === 0 ? text : text.split(/[、。・]/u).map((one) => one.trim()).filter((one) => one !== "" && wordsNotIn(one, evidence).length === 0).join("、");
    if (kept === "") { drop(`根拠に無い語：${outside.join("・")}`); continue; }
    result.proposals.push({ key, value: kept, evidence: evidence.trim(), label: source.label });
  }
  return result;
}

/**
 * 2人以上の同じ項目の案が、本文の同じ所を根拠にしているか。どちらかは別の人の外見なので、初めは選ばない。
 * 引用の切り方は答えごとに違うので、片方がもう片方を含むか、終わりと始まりが重なれば同じ所とみる
 */
export function sharesEvidence(one: { characterId: string; key: string; evidence: string }, all: readonly { characterId: string; key: string; evidence: string }[]): boolean {
  const own = packed(one.evidence);
  return all.some((other) => {
    if (other.characterId === one.characterId || other.key !== one.key) return false;
    const quote = packed(other.evidence);
    return quote.includes(own) || own.includes(quote) || meets(own, quote) || meets(quote, own);
  });
}

/** `left` の終わりと `right` の始まりが重なるか */
function meets(left: string, right: string): boolean {
  for (let size = Math.min(left.length, right.length); size >= EVIDENCE_MIN_CHARS; size--) {
    if (left.endsWith(right.slice(0, size))) return true;
  }
  return false;
}

/** 選んだ案を入れる。待つ間に入った値は替えない */
export function withLooks(character: Character, chosen: readonly Pick<LookProposal, "key" | "value">[]): Character {
  const physical = { ...emptyPhysical(), ...(character.physical ?? {}) };
  let changed = false;
  for (const { key, value } of chosen) {
    if (physical[key]?.trim()) continue;
    physical[key] = value;
    changed = true;
  }
  return changed ? { ...character, physical } : character;
}

/** 同じ材料なら訊き直さないための指紋 */
export function looksMaterialKey(name: string, excerpts: readonly MentionExcerpt[]): string {
  return hashText(JSON.stringify([name, excerpts]));
}
