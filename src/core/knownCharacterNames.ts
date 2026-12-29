import {
  characterExtractVersionFor,
  type ExtractedCharacter,
} from "../prompts/characterExtract";
import type { CacheKeyBase } from "./chunkCacheStore";
import { sha1Text } from "./hash";
import { narratorMarkFingerprintSource } from "./narratorMark";
import type { Character } from "../models/character";

/**
 * 抽出のプロンプトへ渡す「既にいる人物の名前」を組み立てる。
 *
 * **`features/extractCharacters.ts` から移した**（0.64.3）。MCP から
 * 同じプロンプトを組むのに要るが、`features` は `vscode` に依存していて
 * 届かない。**写しを置けば、片方だけが直る日が必ず来る**——
 * `TYPO_DICTIONARY_LIMIT` を `prompts/` へ移したのと同じ考えである。
 *
 * VS Code APIに依存しない。
 */

/** プロンプトへ渡す人数の上限。**名前の件数ではなく、人で数える** */
const KNOWN_CHARACTER_PEOPLE_LIMIT = 100;
/**
 * プロンプトへ渡す名前の総数の上限。
 *
 * 人数で切っても、別名の多い作品では名前の数が2倍以上に伸びる
 * （21人の作品で46件＝2.2倍）。入力が際限なく膨らまないよう、
 * 総数にも歯止めを置く。**溢れたら別名から落とす**（下記）。
 */
const KNOWN_CHARACTER_NAME_LIMIT = 200;

/** 既知の人物を、人ごとにまとめる（同じ名前は1人に畳む） */
function collectKnownPeople(
  existing: Array<{ name: string; aliases: string[] }>,
  extracted: Array<{ data: ExtractedCharacter }>
): Array<{ name: string; aliases: string[] }> {
  const people = new Map<string, { name: string; aliases: string[] }>();

  const add = (rawName: string, rawAliases: readonly string[]): void => {
    const name = rawName.trim();
    if (!name) return;
    let person = people.get(name);
    if (!person) {
      person = { name, aliases: [] };
      people.set(name, person);
    }
    for (const raw of rawAliases) {
      const alias = raw.trim();
      if (!alias || alias === name) continue;
      if (!person.aliases.includes(alias)) person.aliases.push(alias);
    }
  };

  for (const character of existing) add(character.name, character.aliases);
  for (const item of extracted) {
    add(
      item.data.name,
      Array.isArray(item.data.aliases) ? item.data.aliases : []
    );
  }

  return [...people.values()];
}

/**
 * プロンプトへ渡す既知名を、**人数で**上限まで採る。
 *
 * ## なぜ人数で数えるか（2026-09-11）
 *
 * 以前は「名前＋別名」を1件ずつ数えて100件で切っていた。別名を持つ人が
 * 多いと**人数の2倍以上**になり（21人の作品で46件）、50人を超える作品では
 * **後ろの人物が丸ごと落ちて**同一人物の判定が効かなくなる。落ちるのは
 * 一覧の後ろ＝新しく出てきた人物なので、**いちばん取り違えやすい人**から
 * 消えていた。
 *
 * ## 溢れたら別名から落とす
 *
 * 総数の歯止め（`KNOWN_CHARACTER_NAME_LIMIT`）に当たったときは、**本名を
 * 最後まで残し、別名を後ろの人から落とす。** 本名が無ければその人物の存在
 * ごと伝わらないが、別名が1つ欠けても「同じ人かもしれない」の手掛かりが
 * 1つ減るだけで済む。
 */
export function buildKnownCharacterNamesForPrompt(
  existing: Array<{ name: string; aliases: string[] }>,
  extracted: Array<{ data: ExtractedCharacter }>
): string[] {
  const people = collectKnownPeople(existing, extracted).slice(
    0,
    KNOWN_CHARACTER_PEOPLE_LIMIT
  );

  // 本名は先に全部押さえる。別名が席を埋めて本名が落ちることが無いように
  const emitted = new Set(people.map((person) => person.name));
  let budget = Math.max(0, KNOWN_CHARACTER_NAME_LIMIT - emitted.size);

  const kept = new Map<string, string[]>();
  for (const person of people) {
    const aliases: string[] = [];
    for (const alias of person.aliases) {
      if (budget <= 0) break;
      // 他の人の本名や、既に出した別名は重ねない
      if (emitted.has(alias)) continue;
      emitted.add(alias);
      aliases.push(alias);
      budget--;
    }
    kept.set(person.name, aliases);
  }

  // 本名と別名は隣り合わせで渡す（AIが「同じ人の呼び方」と読めるように）
  return people.flatMap((person) => [
    person.name,
    ...(kept.get(person.name) ?? []),
  ]);
}

/**
 * 人物抽出の使い回しの鍵へ、**既に分かっている人物の顔ぶれ**を混ぜる
 * （作者の裁定、2026-09-24 夜「人物が増えたら読み直す」）。
 *
 * ## なぜ混ぜるか
 *
 * 人物抽出のプロンプトには、既知の人物の名前を渡している（同一人物の判定を
 * 助けるため）。ところが使い回しの鍵は「内容・AIサービス・モデル・
 * プロンプト版」だけで、**渡した顔ぶれが入っていなかった。** 人物が増えても
 * 名前を直しても、前の顔ぶれで読んだ古い答えがそのまま使われていた。
 *
 * ## 何を混ぜるか
 *
 * **プロンプトへ渡す人（人数の上限まで）の本名だけ**を、並べ替えてから混ぜる。
 *
 * - 本名：作者が手で足した人物・名前を直した人物で、読み直しが起きる
 * - 別名は混ぜない：別名は抽出のたびにマージが足していくので、混ぜると
 *   **抽出するたびに全部読み直す**ことになり、使い回しの意味が無くなる
 * - 並べ替える：保存の順が変わっただけで読み直さないため
 * - **実行の途中で増えた名前は混ぜない**：鍵は実行前に決める。途中で
 *   変わる鍵では、確認画面の「処理するチャンク数」と実際が食い違う
 *
 * **顔ぶれが空なら混ぜない。** 混ぜると、これまで処理済みだった
 * 「人物がまだいない作品」の答えまで無駄に飛ぶ（矛盾検知の
 * `promptVersionWithPastScenes` と同じ考え方）。
 *
 * **読み直すと処理量が増える。** 有料のAIでは料金がかかるので、
 * 確認画面の「処理する件数」と送る量はこの鍵で数える（同じ鍵を使う）。
 */
export function promptVersionWithKnownCast(
  promptVersion: string,
  existing: Array<{ name: string; aliases: string[] }>
): string {
  const names = [
    ...new Set(
      collectKnownPeople(existing, [])
        .slice(0, KNOWN_CHARACTER_PEOPLE_LIMIT)
        .map((person) => person.name)
    ),
  ].sort();
  if (names.length === 0) return promptVersion;
  // 区切りは名前に現れない文字（改行）にする。「相沢 春人」の空白を
  // 区切りと取り違えない
  return `${promptVersion}:cast${sha1Text(names.join("\n")).slice(0, 16)}`;
}

/**
 * 鍵の版の部分へ、作者が付けた語り手の印の指紋を混ぜる（P-04a。2026-12-06。版は上げずにこの指紋で分ける）。
 *
 * 印は頼み方に「地の文の一人称「僕」は○○」と書き添えるので、付け外し・範囲の直しで
 * 頼み方が変わる。顔ぶれ（`promptVersionWithKnownCast`）には名前しか入らないので、
 * 混ぜないと古い頼み方の答えが使い回される。**印の無い作品では混ぜない**（鍵は今のまま）。
 * 作品全体の指紋なので、印を直すとその作品の抽出は全部読み直す（直すのはまれなため）
 */
export function promptVersionWithNarratorMarks(
  promptVersion: string,
  characters: ReadonlyArray<
    { name: string } & Partial<Pick<Character, "narrates" | "firstPerson">>
  >
): string {
  const source = narratorMarkFingerprintSource(characters);
  if (!source) return promptVersion;
  return `${promptVersion}:narrates${sha1Text(source).slice(0, 16)}`;
}

/**
 * 次のチャンクへ渡す既知名。直前までに得た別名も含める。
 *
 * **ここでは切らない。** この一覧は裏付け（切れた別名を弾く照合）にも
 * 使っており、そちらは作品の全員が要る。プロンプトへ渡すぶんの上限は
 * `buildKnownCharacterNamesForPrompt` が受け持つ。
 *
 * **`features/extractCharacters.ts` から移した**（2026-10-02）。外部AIの
 * 抽出を資料へ保存する道（`core/externalExtractMerge.ts`）が、製品と同じ
 * 検算の裏付けを組むのに要る。写しを置くと、trim や重複の扱いが2か所でずれる。
 */
export function buildKnownCharacterNames(
  existing: Array<{ name: string; aliases: string[] }>,
  extracted: Array<{ data: ExtractedCharacter }>
): string[] {
  const names = [
    ...existing.flatMap((character) => [character.name, ...character.aliases]),
    ...extracted.flatMap((item) => [
      item.data.name,
      ...(Array.isArray(item.data.aliases) ? item.data.aliases : []),
    ]),
  ]
    .map((name) => name.trim())
    .filter(Boolean);
  return [...new Set(names)];
}

/**
 * 人物抽出の使い回しの鍵（設計書6.27.6。顔ぶれは 2026-09-24 夜から）。
 *
 * 内容ハッシュ・AIサービス・モデル・プロンプト版に、**既に分かっている
 * 人物の顔ぶれ**を足す（`promptVersionWithKnownCast`）。未処理の件数を
 * 数える所と、答えを引く所・書く所が**同じ鍵**を使うよう、ここ1か所で作る
 * ——別々に組むと、確認画面の見積もりと実際に送る件数が食い違う。
 *
 * `features/extractCharacters.ts` から移した（2026-10-02。あちらは再輸出）。
 */
export function characterExtractCacheKey(
  providerId: string,
  model: string,
  characters: Array<
    { name: string; aliases: string[] } & Partial<Pick<Character, "narrates" | "firstPerson">>
  >
): CacheKeyBase {
  return {
    feature: "character_extract",
    promptVersion: promptVersionWithNarratorMarks(
      promptVersionWithKnownCast(characterExtractVersionFor(providerId), characters),
      characters
    ),
    providerId,
    model,
  };
}
