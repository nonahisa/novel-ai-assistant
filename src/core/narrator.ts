import type { Character } from "../models/character";
import { removeQuoted } from "./quotedSpans";
import { detectFirstPerson } from "./workStyleFacts";

/**
 * 地の文の「俺」が、設定のどの人物なのかを名指しする（設計書6.10.6）。
 *
 * **材料に載せるだけでは結びつかない。** 一人称小説では、地の文は「俺」、
 * 設定は「相沢 春人」と書かれている——引き継ぎ（`carryOverChapters`）で
 * 語り手の設定が材料に載るようになっても（80%→99%）、**答え付きの台での
 * 当たりは 2/4 のまま増えなかった。** その2つが同じ人物だと、AIが
 * 確信しきれないからである。
 *
 * **推測で決め打ちはしない。** 設計書6.10.6 で「一人称から人物を決める」
 * 案を出したとき、作者はこう指摘して退けている——**「『僕』はキャラごとに
 * 独自ということはないと思いますが……」。** 同じ一人称を使う人物は
 * いくらでもいるので、一人称だけで人物を決めれば必ず誤る。
 *
 * そこでここが言うのは、**候補がちょうど1人に絞れるとき**だけにした。
 * 同じ一人称の人物が2人以上なら、**名前の出方**で1人に決まるときだけ言う
 * （作者の答え 2026-12-29「両方直す」。D0162。`narratorByNameUse`）。決まらなければ
 * 黙る＝安全側に倒す。そのときは、これまでと1文字も変わらない材料が送られる。
 */

export interface NarratorHint {
  /** 地の文から数えた一人称（「俺」） */
  firstPerson: string;
  /** その一人称を持つ人物の正式名称 */
  name: string;
  /**
   * 作者の印（`Character.narrates`。2026-12-06）で決まった語り手。推測で決めた
   * ときは欄ごと無い——推測の語り手の頼み方・鍵を1文字も変えないため
   */
  byAuthor?: true;
  /**
   * 同じ一人称の人物が2人以上いて、名前の出方で決めた語り手。矛盾検知の頼み方が
   * 「この一人称の人物は○○だけです」と言えないので、文と鍵を分ける。ほかでは欄ごと無い
   */
  byNameUse?: true;
}

export function detectNarrator(options: {
  /** 一人称を数える本文（対象チャンク＋引き継いだ本文） */
  narrationText: string;
  /** **材料に載った人物だけ**を渡すこと（載っていない人物を語り手と呼ばない） */
  people: readonly Character[];
}): NarratorHint | null {
  // **数え方は書き写さない**（`workStyleFacts.ts` の `detectFirstPerson`）。
  // 台詞を落とす・10回未満なら決めない・6割未満なら決めない、という
  // 線引きを2か所に書くと、片方だけを直したときに黙って食い違う
  const firstPerson = detectFirstPerson(options.narrationText);
  if (!firstPerson) return null;

  const names = firstPersonOwners(options.people, firstPerson);
  if (names.length === 1) return { firstPerson, name: names[0] };
  // 0人（設定に一人称が登録されていない）と、名前の出方でも絞れないときは黙る
  const name = names.length > 1 ? narratorByNameUse(options.narrationText, options.people, names) : null;
  return name === null ? null : { firstPerson, name, byNameUse: true };
}

/** 語り手とみる人と、次の人とで、名前の出方がこれだけ（何倍）開いていること */
const NAME_USE_GAP = 4;
/** 語り手とみる人の名前が、地の文の何倍、台詞に出ていること */
const NAME_USE_MIN = 2;
/** 語り手とみる人の名前が、台詞に最低これだけ出ていること */
const NAME_USE_MIN_CALLED = 5;

/**
 * 同じ一人称の人物の中から、**名前の出方**で語り手を選ぶ。決められなければ null。
 *
 * 一人称の作品の語り手は、台詞では名前を呼ばれるのに、地の文では「僕」と書かれるので
 * 名前がほとんど出ない。脇役は地の文にも名前で出る。見るのは台詞の回数÷地の文の回数で、
 * **人どうしの比で比べる**——地の文に自分の名前がよく出る語り手もいる（教科書チートは107回）。
 *
 * **同じ人が別々に登録されていることが多い**（「三門」と「太志」、「イント」と「坊ちゃん」）。
 * いちばん大きく開いた所で上と下に分け、上の全員が別名でつながる同じ人のときだけ、いちばん
 * 多く名前の出る記録を返す。上に別の人が混ざれば決めない。
 *
 * 測り（2026-12-29。作者の5作品で、語り手1人とほかの人1〜2人を同じ一人称とみなした
 * 8,989組）：当たり8,102・黙る887・取り違え0。語り手が台帳にいない組では、脇役を
 * 選ぶことがある（8,684組で561）——持ち主がちょうど1人のときと同じ弱さである。
 */
export function narratorByNameUse(
  text: string,
  people: readonly Character[],
  names: readonly string[]
): string | null {
  if (names.length === 0) return null;
  const narration = removeQuoted(text, { unclosedToEnd: false });
  const used = names.map((name) => {
    const records = people.filter((person) => person.name === name);
    const forms = new Set<string>();
    const distinct = new Set<string>();
    for (const person of records) {
      for (const form of [person.name, ...person.aliases]) forms.add(squeeze(form));
      for (const other of person.distinctFrom) distinct.add(squeeze(other.name));
    }
    // 1字の名前は、別の語の一部として数えてしまう
    const written = [...new Set(records.flatMap((person) => [person.name, ...person.aliases]))].filter(
      (form) => form.trim().length >= 2
    );
    const narrated = countForms(narration, written);
    const called = countForms(text, written) - narrated;
    return { name, forms, distinct, called, total: called + narrated, use: (called + 1) / (narrated + 1) };
  });
  used.sort((left, right) => right.use - left.use);

  // 大きく開く所が無ければ、全員が「上」（同じ人の記録だけなら、それで決まる）
  let upper = used.length;
  let widest = NAME_USE_GAP;
  for (let i = 1; i < used.length; i++) {
    const gap = used[i - 1].use / used[i].use;
    if (gap < widest) continue;
    widest = gap;
    upper = i;
  }
  const top = used.slice(0, upper);
  if (top[top.length - 1].use < NAME_USE_MIN) return null;
  const samePerson = top.every((left) =>
    top.every(
      (right) =>
        left === right ||
        (!left.distinct.has(squeeze(right.name)) && [...left.forms].some((form) => right.forms.has(form)))
    )
  );
  if (!samePerson) return null;
  const chosen = top.reduce((best, entry) => (entry.total > best.total ? entry : best));
  return chosen.called >= NAME_USE_MIN_CALLED ? chosen.name : null;
}

function squeeze(name: string): string {
  return name.replace(/[\s　]/gu, "");
}

/** 名前と別名が出る回数。長い形から当てる（「イント様」を「イント」と二重に数えない） */
function countForms(text: string, forms: readonly string[]): number {
  if (forms.length === 0) return 0;
  const sorted = [...forms].sort((left, right) => right.length - left.length);
  const pattern = sorted.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.match(new RegExp(pattern, "gu"))?.length ?? 0;
}

/**
 * その一人称を使う人物の名前（既定と言い分けのどちらかに持つ人）。
 *
 * 場面ごとの語り手の断り書き（`sceneNarrators.ts`）も**同じ数え方**で名指しを
 * 決めるので切り出した（2026-10-10）。2か所に書くと片方だけ直して食い違う。
 */
export function firstPersonOwners(
  people: readonly Character[],
  firstPerson: string
): string[] {
  // **名前で畳む。** 同じ人物の資料が2件ある作品があり（`missedCharacters`
  // と同じ事情）、そこで黙ると、重複があるというだけの理由で語り手を
  // 言えなくなる。**別人が2人いれば、名前が違うのでここで2件になる**
  const names: string[] = [];
  for (const person of people) {
    const forms = [
      person.firstPerson.default,
      ...person.firstPerson.variants.map((variant) => variant.form),
    ];
    // **完全一致だけを見る。** 「俺」と「俺様」は別の語なので、
    // 部分一致で拾うと別人まで候補に入って絞れなくなる
    if (!forms.some((form) => (form ?? "").trim() === firstPerson)) continue;
    if (names.includes(person.name)) continue;
    names.push(person.name);
  }
  return names;
}
