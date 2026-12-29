import { relationFirstChapter, type Character, type CharacterRelation } from "../models/character";
import {
  describeMergeCandidate,
  findMergeCandidates,
  isDeclaredDistinct,
  normalizeName,
  sharedNameParts,
  splitNameParts,
  type MergeCandidate,
} from "./characterMerge";
import { isDwellingPair } from "./characterDwelling";

/**
 * 同じ人が別々に登録された人物を、**1まとまりずつ**並べる（作者の答え 2026-12-29。D0166。設計書6.5.4）。
 *
 * 1組ずつの候補（`findMergeCandidates`）に、続柄と名だけの一致を足し、確かな手がかりでつながる人を
 * 1つにまとめる。**まとめるのは作者が押したときだけ**——ここは並べるだけで、何も書かない。
 *
 * VS Code に依存しない。
 */
export interface DuplicateGroup {
  /** まとまりの人物の id（`characters` の並び順） */
  ids: string[];
  /** 残す人の勧め（「父上」のような呼び方でない名前の人のうち、登場話がいちばん多い人） */
  keepId: string;
  /** なぜ同じとみたか */
  clues: DuplicateClue[];
}

export interface DuplicateClue {
  ids: [string, string];
  text: string;
}

/** 続柄の種類。`plain` はただの「父」「母」、`unclear` は「義父」のようにどれか決まらない語 */
type KinKind = "plain" | "adoptive" | "step" | "spouse" | "unclear";
interface KinWord {
  side: "父" | "母";
  kind: KinKind;
}

const PARENT_WORDS: ReadonlyArray<[RegExp, KinWord]> = (["父", "母"] as const).flatMap(
  (side): Array<[RegExp, KinWord]> => [
    [new RegExp(`^(実の?|生みの)?${side}(親)?$`, "u"), { side, kind: "plain" }],
    [new RegExp(`^養${side}(親)?$|^育ての${side}(親)?$`, "u"), { side, kind: "adoptive" }],
    [new RegExp(`^継${side}(親)?$`, "u"), { side, kind: "step" }],
    [
      new RegExp(`^(妻|夫|配偶者|嫁|旦那)の${side}(親)?$|^${side === "父" ? "舅" : "姑"}$`, "u"),
      { side, kind: "spouse" },
    ],
    [new RegExp(`^義理?の?${side}(親)?$`, "u"), { side, kind: "unclear" }],
  ]
);
const CHILD_WORD = /^(実の?|義理の|義|継|養)?(子|子ども|子供|息子|娘|実子)$/u;
export const FAMILY_WORD =
  /^(実の?|義理の?|義|継|養)?(父|母|父親|母親|子|子ども|子供|息子|娘|実子|兄|姉|弟|妹|妻|夫|配偶者|祖父|祖母|孫|婚約者|伯父|叔父|伯母|叔母|従兄妹)$/u;
/** 家や屋敷の中で、別の人にも使う呼び方。これが同じだけでは、まとまりをつながない */
const SHARED_CALL =
  /(父|母|兄|姉|親父|おじ|おば|伯父|叔父|伯母|叔母|じい|ばあ|坊|嬢|館様|旦那|奥様|奥さん|当主|主人|先生|師匠|先輩)(上|様|さま|さん|ちゃん|君|くん|親|さ)*$/u;

function parentWordOf(relation: string): KinWord | null {
  const word = relation.trim();
  return PARENT_WORDS.find(([pattern]) => pattern.test(word))?.[1] ?? null;
}

export function findDuplicateGroups(characters: readonly Character[]): DuplicateGroup[] {
  const people = [...characters];
  const byId = new Map(people.map((person) => [person.id, person]));
  const resolve = resolverOf(people);
  const pairs = findMergeCandidates(people);
  const conflict = (a: Character, b: Character) => contradicts(a, b, resolve, people);
  const groups = new Groups(people, (a, b) => conflict(a, b) || areOppositeSex(a, b));

  for (const pair of pairs) {
    if (isSure(pair)) groups.join(pair.ids[0], pair.ids[1], describeMergeCandidate(pair));
  }
  for (const [short, full, name] of givenNamePairs(people)) {
    groups.join(short, full, `「${name}」が名と同じ`);
  }
  // 確かな続柄を先に。はっきりしない語は、名前でつながったまとまりが出そろってから見る
  const kin = kinPairs(people, resolve);
  for (const { ids, text } of kin.filter((entry) => entry.sure)) groups.join(ids[0], ids[1], text);
  for (const { ids, text } of kin.filter((entry) => !entry.sure)) {
    if (groups.shareAppellation(ids[0], ids[1])) groups.join(ids[0], ids[1], text);
  }

  /*
    つながなかった候補は、今までどおり2人の組で出す。同じまとまりどうしの組は1つだけ
    （同じ人の姓名・名だけ・空白入りのそれぞれと、別の1人とで、3回訊かない）。
    別人とみる材料がある2人は出さない。弱い手がかりの組は、相手のまとまりの全員とも照らす
    （名だけの記録が、ある姓名とまとまったら、別の姓名と同じ人かは訊かない）。
    性別の違いだけは読み違いがあるので、同じ呼び名がある組は出す
  */
  const loose: DuplicateGroup[] = [];
  const asked: Array<[string, string]> = [];
  for (const pair of [
    ...pairs.map((pair) => ({ ids: pair.ids, text: describeMergeCandidate(pair), sure: isSure(pair) })),
    ...titledPairs(people),
  ]) {
    const [a, b] = pair.ids;
    if (groups.same(a, b)) continue;
    const [left, right] = [byId.get(a), byId.get(b)];
    if (!left || !right || conflict(left, right)) continue;
    if (groups.clash(a, b, pair.sure ? conflict : undefined)) continue;
    if (
      asked.some(
        ([x, y]) => (groups.same(a, x) && groups.same(b, y)) || (groups.same(a, y) && groups.same(b, x))
      )
    ) {
      continue;
    }
    asked.push([a, b]);
    loose.push({
      ids: [a, b],
      keepId: keepOf(pair.ids, byId),
      clues: [{ ids: pair.ids, text: pair.text }],
    });
  }
  return [
    ...groups.list().map(({ ids, clues }) => ({ ids, keepId: keepOf(ids, byId), clues })),
    ...gathered(loose, byId),
  ];
}

/**
 * どの2人も候補になっている3人以上は、1つにして訊く（「圭織」「母さん」「三門の母」で3回訊かない）。
 * 1つでも候補でない組があれば、つながない
 */
function gathered(
  loose: readonly DuplicateGroup[],
  byId: ReadonlyMap<string, Character>
): DuplicateGroup[] {
  const linked = (a: string, b: string) =>
    loose.some((pair) => pair.ids.includes(a) && pair.ids.includes(b));
  const result: DuplicateGroup[] = [];
  for (const pair of loose) {
    if (result.some((group) => pair.ids.every((id) => group.ids.includes(id)))) continue;
    const ids = [...pair.ids];
    for (const id of new Set(loose.flatMap((other) => other.ids))) {
      if (!ids.includes(id) && ids.every((member) => linked(member, id))) ids.push(id);
    }
    result.push({
      ids,
      keepId: keepOf(ids, byId),
      clues: loose
        .filter((other) => other.ids.every((id) => ids.includes(id)))
        .flatMap((other) => other.clues),
    });
  }
  return result;
}

/** 手がかりを画面の行にする。同じ文は1行に集め、だれのことかを頭に付ける（2人の組なら付けない） */
export function describeGroupClues(
  group: DuplicateGroup,
  labelOf: (id: string) => string
): string[] {
  const byText = new Map<string, Set<string>>();
  for (const { ids, text } of group.clues) {
    const who = byText.get(text) ?? new Set<string>();
    for (const id of ids) who.add(id);
    byText.set(text, who);
  }
  if (group.ids.length === 2) return [...byText.keys()];
  return [...byText].map(([text, who]) => {
    const people = group.ids.filter((id) => who.has(id)).map(labelOf).join("、");
    return `${people}：${who.size > 2 ? text.replace(/^どちらも/u, "どれも").replace("が両方に", "がどれにも") : text}`;
  });
}

/** まとまりをつなぐのに使ってよい候補か */
function isSure(pair: MergeCandidate): boolean {
  return (
    pair.reason === "same_name" &&
    pair.confidence === "strong" &&
    !SHARED_CALL.test(pair.matchedName ?? "")
  );
}

function keepOf(ids: readonly string[], byId: ReadonlyMap<string, Character>): string {
  const score = (id: string): [number, number, number] => {
    const name = byId.get(id)?.name ?? "";
    return [
      SHARED_CALL.test(name) ? 0 : 1,
      byId.get(id)?.appearedChapters.length ?? 0,
      splitNameParts(name).length,
    ];
  };
  return [...ids].sort((left, right) => {
    const [a, b] = [score(left), score(right)];
    return b[0] - a[0] || b[1] - a[1] || b[2] - a[2];
  })[0];
}

/** 名前のうしろに付く肩書き。`normalizeName` が落とす敬称のほか */
const TITLE_SUFFIX = /(院長|副院長|園長|校長|教頭|村長|町長|市長|社長|会長|課長|部長|局長|店長|隊長|団長|親方)$/u;

/**
 * 同じ名に、違う肩書きが付いた2人（「オバラ先生」と「オバラ院長」）。同じ姓の別人もいるので、
 * まとまりはつながず、2人の組で訊くだけにする。その名の人が3人以上いれば、決まらないので出さない
 */
function titledPairs(
  people: readonly Character[]
): Array<{ ids: [string, string]; text: string; sure: boolean }> {
  const byBase = new Map<string, Character[]>();
  for (const person of people) {
    const base = normalizeName(person.name.replace(TITLE_SUFFIX, ""));
    if (base.length >= 2) byBase.set(base, [...(byBase.get(base) ?? []), person]);
  }
  return [...byBase]
    .filter(([, found]) => found.length === 2 && found.some((person) => TITLE_SUFFIX.test(person.name)))
    .map(([base, [a, b]]) => ({ ids: [a.id, b.id], text: `どちらも「${base}」に肩書きや敬称の付いた名前`, sure: false }));
}

type Resolve = (name: string) => Character[];

/** 関係の相手の名前から人物を引く。同じ名前の人が2人いれば両方。別名は1人に決まるときだけ */
function resolverOf(people: readonly Character[]): Resolve {
  const names = new Map<string, Character[]>();
  const aliases = new Map<string, Character[]>();
  const push = (map: Map<string, Character[]>, key: string, person: Character) => {
    const list = map.get(key) ?? [];
    if (!list.includes(person)) list.push(person);
    map.set(key, list);
  };
  for (const person of people) {
    push(names, normalizeName(person.name), person);
    for (const alias of person.aliases) push(aliases, normalizeName(alias), person);
  }
  return (name) => {
    const key = normalizeName(name);
    const own = names.get(key);
    if (own) return own;
    const other = aliases.get(key) ?? [];
    return other.length === 1 ? other : [];
  };
}

/** 名だけの記録と、姓名のそろった記録。姓（ほかの人も使う部分）は見ない */
function givenNamePairs(people: readonly Character[]): Array<[string, string, string]> {
  const shared = sharedNameParts(people);
  const result: Array<[string, string, string]> = [];
  for (const short of people) {
    if (splitNameParts(short.name).length > 0) continue;
    const key = normalizeName(short.name);
    if (key.length < 2 || shared.has(key)) continue;
    const owners = people.filter(
      (full) => full.id !== short.id && givenNameOf(full.name) === key
    );
    // 同じ名の人が2人いれば、どちらか決まらない
    if (owners.length === 1) result.push([short.id, owners[0].id, short.name]);
  }
  return result;
}

/** 区切りのある姓名の、名のほう。「・」で区切る名前は前、空白で区切る名前はうしろ */
function givenNameOf(name: string): string | null {
  const parts = splitNameParts(name);
  if (parts.length < 2) return null;
  return /[・･]/u.test(name) ? parts[0] : parts[parts.length - 1];
}

interface KinPair {
  ids: [string, string];
  text: string;
  sure: boolean;
}

/**
 * 同じ人の「父」（母）が2件以上あれば、その2件は同じ人かもしれない。
 *
 * 実の父・養父・継父・配偶者の父は別人なので、種類の違うものは組にしない。ただの「父」どうしでも、
 * その人にほかの種類の父がいれば、どちらを指すか決まらない（`sure: false`）。
 * 「義父」「義母」は1語でどれか決まらないので、いつも `sure: false`。
 */
function kinPairs(people: readonly Character[], resolve: Resolve): KinPair[] {
  const result: KinPair[] = [];
  for (const child of people) {
    const parents = new Map<
      Character,
      { side: KinWord["side"]; kinds: Set<KinKind>; votes: number; word?: string; chapter?: number }
    >();
    const vote = (parent: Character, by: number, word?: KinWord, from?: CharacterRelation) => {
      if (parent.id === child.id) return;
      const entry = parents.get(parent) ?? {
        side: word?.side ?? (parent.gender === "女性" ? "母" : "父"),
        kinds: new Set<KinKind>(),
        votes: 0,
      };
      entry.votes += by;
      if (word) {
        entry.side = word.side;
        entry.kinds.add(word.kind);
        entry.word ??= from?.relation.trim();
        entry.chapter ??= relationFirstChapter(from ?? {}) ?? undefined;
      }
      parents.set(parent, entry);
    };
    for (const relation of child.relations) {
      const word = parentWordOf(relation.relation);
      const isChild = CHILD_WORD.test(relation.relation.trim());
      if (!word && !isChild) continue;
      for (const other of resolve(relation.name)) {
        // 女性に「父」、男性に「母」と書いてあれば、書いた人のほうが親（向きが逆の書き方）
        if (word && isOtherSex(other, word)) vote(other, -1);
        else vote(other, word ? 1 : -1, word ?? undefined, relation);
      }
    }
    // 相手の側に書かれた向き。親が「子」と書いていれば確かめになり、「父」と書いていれば逆向きを疑う
    for (const other of people) {
      for (const relation of other.relations) {
        const isChild = CHILD_WORD.test(relation.relation.trim());
        const word = parentWordOf(relation.relation);
        if (!isChild && !word) continue;
        if (!resolve(relation.name).includes(child)) continue;
        if (word && isOtherSex(child, word)) vote(other, 1, word, relation);
        else if (!isChild || parents.has(other) || other.gender) vote(other, isChild ? 1 : -1);
      }
    }
    for (const side of ["父", "母"] as const) {
      const found = [...parents].filter(([, entry]) => entry.side === side && entry.votes > 0);
      const kinds = new Set(found.flatMap(([, entry]) => [...entry.kinds]));
      for (let i = 0; i < found.length; i++) {
        for (let j = i + 1; j < found.length; j++) {
          const [a, left] = found[i];
          const [b, right] = found[j];
          const leftKind = soleKind(left.kinds);
          const rightKind = soleKind(right.kinds);
          const known = (kind: KinKind | null) => kind !== null && kind !== "unclear";
          if (known(leftKind) && known(rightKind) && leftKind !== rightKind) continue;
          result.push({
            ids: [a.id, b.id],
            text: describeKin(child.name, side, left, right),
            sure: leftKind === "plain" && rightKind === "plain" && kinds.size === 1,
          });
        }
      }
    }
  }
  return result;
}

/** 「どちらもイントの義母（第3話・第7話）」。書いてある続柄をそのまま出す（「義母」を「母」と言わない） */
function describeKin(
  child: string,
  side: string,
  left: { word?: string; chapter?: number },
  right: { word?: string; chapter?: number }
): string {
  const [a, b] = [left.word ?? side, right.word ?? side];
  const chapters = [...new Set([left.chapter, right.chapter])]
    .filter((chapter): chapter is number => chapter !== undefined)
    .map((chapter) => `第${chapter}話`);
  const at = chapters.length > 0 ? `（${chapters.join("・")}）` : "";
  return (a === b ? `どちらも${child}の${a}` : `${child}の${a}と、${child}の${b}`) + at;
}

function isOtherSex(person: Character, word: KinWord): boolean {
  return person.gender === (word.side === "父" ? "女性" : "男性");
}

function soleKind(kinds: ReadonlySet<KinKind>): KinKind | null {
  return kinds.size === 1 ? [...kinds][0] : null;
}

function areOppositeSex(a: Character, b: Character): boolean {
  return (
    (a.gender === "男性" && b.gender === "女性") || (a.gender === "女性" && b.gender === "男性")
  );
}

/** 名前と別名のうち、姓名のそろったものの名。「母さん」も、別名の姓名で別人と分かる */
function givenNamesOf(person: Character): string[] {
  return [person.name, ...person.aliases]
    .map(givenNameOf)
    .filter((name): name is string => name !== null);
}

/** 別人とみる材料があるか。あれば、同じ人かと訊かない */
function contradicts(
  a: Character,
  b: Character,
  resolve: Resolve,
  people: readonly Character[]
): boolean {
  if (isDeclaredDistinct(a, b) || isDwellingPair(a, b, [...people])) return true;
  const [left, right] = [givenNamesOf(a), givenNamesOf(b)];
  if (left.length > 0 && right.length > 0 && !left.some((name) => right.includes(name))) return true;
  return [
    [a, b],
    [b, a],
  ].some(([from, to]) =>
    from.relations.some(
      (relation) => FAMILY_WORD.test(relation.relation.trim()) && resolve(relation.name).includes(to)
    )
  );
}

/** つながりのまとまり。別人とみる2人が同じまとまりに入るつなぎ方はしない */
class Groups {
  private readonly groupOf = new Map<string, { ids: string[]; clues: DuplicateClue[] }>();
  private readonly order: ReadonlyMap<string, number>;
  private readonly byId: ReadonlyMap<string, Character>;

  constructor(
    people: readonly Character[],
    private readonly conflict: (a: Character, b: Character) => boolean
  ) {
    this.order = new Map(people.map((person, index) => [person.id, index]));
    this.byId = new Map(people.map((person) => [person.id, person]));
  }

  private of(id: string): { ids: string[]; clues: DuplicateClue[] } {
    let group = this.groupOf.get(id);
    if (!group) {
      group = { ids: [id], clues: [] };
      this.groupOf.set(id, group);
    }
    return group;
  }

  same(a: string, b: string): boolean {
    return this.of(a) === this.of(b);
  }

  addClue(clue: DuplicateClue): void {
    const clues = this.of(clue.ids[0]).clues;
    if (!clues.some((known) => known.text === clue.text && this.samePair(known, clue))) {
      clues.push(clue);
    }
  }

  private samePair(a: DuplicateClue, b: DuplicateClue): boolean {
    return a.ids.includes(b.ids[0]) && a.ids.includes(b.ids[1]);
  }

  /** 2人のまとまりの間に、別人とみる組が1つでもあるか */
  clash(a: string, b: string, conflict = this.conflict): boolean {
    return this.of(a).ids.some((from) =>
      this.of(b).ids.some((to) => conflict(this.person(from), this.person(to)))
    );
  }

  join(a: string, b: string, text: string): void {
    const left = this.of(a);
    const right = this.of(b);
    if (left !== right) {
      if (this.clash(a, b)) return;
      left.ids.push(...right.ids);
      left.clues.push(...right.clues);
      for (const id of right.ids) this.groupOf.set(id, left);
    }
    this.addClue({ ids: [a, b], text });
  }

  /** 2人のまとまりどうしが、同じ呼び名を1つでも持っているか */
  shareAppellation(a: string, b: string): boolean {
    const callsOf = (id: string) =>
      this.of(id).ids.flatMap((member) => {
        const person = this.person(member);
        return [person.name, ...person.aliases].map(normalizeName);
      });
    const calls = new Set(callsOf(a));
    return callsOf(b).some((call) => calls.has(call));
  }

  list(): Array<{ ids: string[]; clues: DuplicateClue[] }> {
    const place = (id: string) => this.order.get(id) ?? 0;
    return [...new Set(this.groupOf.values())]
      .filter((group) => group.ids.length > 1)
      .map((group) => ({ ...group, ids: [...group.ids].sort((x, y) => place(x) - place(y)) }))
      .sort((x, y) => place(x.ids[0]) - place(y.ids[0]));
  }

  private person(id: string): Character {
    const person = this.byId.get(id);
    if (!person) throw new Error(`人物が見つかりません: ${id}`);
    return person;
  }
}
