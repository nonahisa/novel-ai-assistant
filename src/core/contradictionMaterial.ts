import type { Ability } from "../models/ability";
import type { Character } from "../models/character";
import type { Location } from "../models/location";
import type { Organization } from "../models/organization";
import type { WorldItem } from "../models/world";
import { sha1Text } from "./hash";
import { detectNarrator, type NarratorHint } from "./narrator";
import { markedNarratorAt } from "./narratorMark";
import {
  appearsIn,
  hasAppearedBy,
  hasChangesAfter,
  isEmptyAfterRollback,
  recordAsOf,
} from "./settingsAsOf";
import {
  describeAbility,
  describeCharacter,
  describeLocation,
  describeOrganization,
  describeWorldItem,
} from "./settingsSummary";
import { TermIndex, expandNameVariants, type TermEntry } from "./termIndex";
import { selectWorldview } from "./worldviewSelect";

/**
 * 矛盾検知（設計書6.10）へ渡す材料を組み立てる。
 *
 * **もとは `features/checkContradictions.ts` の中に閉じていた**（`collectSettings`
 * が返すオブジェクトのメソッド）。中身はVS Code APIに触っていない純粋な処理
 * なのに、features の閉じた中にあるせいで**外から一度も測れなかった**——
 * 「その話の時点で分かっていることだけを渡す」（6.10.3）が効いているかを
 * 確かめる手段が、実機でAIを回して出力を眺めることしか無かった。
 *
 * ここへ出すと単体テスト・統合テストから直接呼べる。依存の向き
 * （`features` → `core`）にも合う。
 *
 * **同じ入力からは必ず同じ文字列を返す。** キャッシュの鍵は「設定の指紋＋
 * チャンクのハッシュ」なので、組み立てが揺れると同じ鍵に違う材料の答えが入る。
 */

/**
 * 話数で巻き戻す項目（設計書6.10.3）。
 *
 * **名前と読みは巻き戻さない。** 作中で変わるものではないし、
 * 消すと誰の話か分からなくなる。
 *
 * **「あとで判明する事実」（6.10.4）も同じ並びを見る。** 向きが逆なだけで
 * 対象は同じ項目なので、2か所に書くと片方だけ足したときに食い違う。
 */
export const CHARACTER_AS_OF_FIELDS = [
  "summary",
  "role",
  "personality",
  // 口調（2026-09-25）。矛盾検知が「口調が設定と食い違わないか」を見る材料
  "speechStyle",
  "appearance",
  "gender",
  "affiliation",
];

export const LOCATION_AS_OF_FIELDS = ["summary", "region", "description"];

/**
 * 組織・能力で話数を巻き戻す項目（2026-11-15）。
 *
 * いまの資料の形には変化の記録（`changes`）が無いので、`recordAsOf` は
 * そのまま通す。**それでも人物・場所と同じ道を通しておく**——変化の記録を
 * 足した日に、ここを書き足すだけで巻き戻しが効くようにするため。
 */
export const ORGANIZATION_AS_OF_FIELDS = [
  "summary",
  "category",
  "parent",
  "description",
];

export const ABILITY_AS_OF_FIELDS = [
  "summary",
  "category",
  "description",
  "cost",
  "limitation",
];

/** そのチャンクへ載せる材料（プロンプトの各欄へそのまま入る） */
export interface RelevantSettings {
  characters: string;
  locations: string;
  /**
   * 本文に名前（別名）が出た組織（2026-11-15 作者の決定「組織と能力を入れる」）。
   *
   * 1.0.7 までは人物・場所・世界観しか載らず、組織の決まりと食い違う本文は
   * **構造上拾えなかった**（作者の219話の測りで、組織・能力の問い7件は
   * 1件も材料に載らなかった）。載せ方は場所と同じ——本文に名前が出たもの、
   * その話までに出たものだけ
   */
  organizations: string;
  /** 本文に名前（別名）が出た能力。載せ方は組織と同じ */
  abilities: string;
  /** そのチャンクへ載せる世界観。上限内なら全項目（設計書6.27.6） */
  worldview: string;
  /**
   * 照らし合わせる相手があるか。
   *
   * **無いチャンクはAIへ送らない。** 材料なしで問うと、本文だけを見て
   * 矛盾を作り出す。
   */
  hasAnything: boolean;
  /**
   * **その話に居るはずなのに、この材料へ載らなかった人物**
   * （設計書6.10.6「落としたことを言う」）。正式名称で返す。
   *
   * **穴は塞がない。塞がずに、落としたことを言うためだけの欄**である
   * ——`characters` にも `hasAnything` にも影響しない（プロンプトが1文字
   * でも変わるとキャッシュが飛び、測り直しになる）。
   *
   * **材料に載らなかった人物を全部挙げはしない。** 登場人物が40人いれば、
   * 1話に出るのは数人なので、毎回37人が並んで騒がしくなる。「居るはず」と
   * 言える手がかりは2つで、**どちらかに当たった人だけ**を挙げる。
   *
   * 1. **登場話数にこの話がある**（`appearsIn`）。設定資料の抽出が本文を
   *    読んで記録したもので、**名前の索引とは別の目**である——索引が
   *    落とした語り手を、こちらは拾えている
   * 2. **直前の1話の本文に名前が出ている**（`previousBodyText`）。登場話数を
   *    持たない古い資料でも効く、物語の流れからの手がかり
   *
   * **2 だけでは足りない**（0.73.3）。引き継ぎ（`carryOverChapters`）が
   * 既定になると、直前の話に名前が出ている人は**必ず材料へ載る**ので、
   * 2 だけを見ていると**二度と何も言わなくなる**。引き継ぎで塞ぎきれずに
   * 残った回を言うのがこの欄の役目なので、1 を足した。
   *
   * **話数で外れた人は入れない**（6.10.3）。その話の時点でまだ分かって
   * いないから外したのであって、名前が出ないせいで落ちたのではない。
   */
  missedCharacters: string[];
  /**
   * **この話の語り手**（設計書6.10.6）。決められなければ null。
   *
   * 地の文から数えた一人称と、**この材料に載った人物**の一人称が
   * ちょうど1人だけ一致するときに限って入る（`core/narrator.ts`）。
   *
   * **`characters` にも `hasAnything` にも影響しない。** 材料の選び方は
   * ここまでで終わっており、これは「載っている人物のうち誰が語り手か」を
   * 言うだけの欄である。
   */
  narrator: NarratorHint | null;
  /**
   * **載せた人物の変化の履歴から、先の話のぶんを削ったか**（2026-09-25 精査 F1）。
   *
   * 0.89.0 までは削っておらず、先の話の変化が材料に漏れていた。キャッシュの
   * 鍵は「設定全体の指紋＋チャンク」でチャンクごとの材料を含まないので、
   * **削った回だけ鍵に印を付けて作り直させる**（`promptVersionWithAsOfChanges`）。
   * 削らなかった回の材料は以前と1文字も変わらないので、処理済みはそのまま使える。
   */
  trimmedFutureChanges: boolean;
  /**
   * **先の話で初めて出る世界観の項目を、材料から外したか**（2026-09-26 の比べ）。
   *
   * 人物と場所は話数で絞っていたのに、世界観だけ作品全体から選んでいた
   * （6.10.3 の「その話の時点で分かっていることだけ」が世界観に届いていなかった）。
   * 鍵は設定全体の指紋でできているので、外した回だけ印を付けて作り直させる
   * （`promptVersionWithAsOfWorld`。`trimmedFutureChanges` と同じ作法）。
   */
  trimmedFutureWorld: boolean;
}

/**
 * 材料を組むときの、その回かぎりの指定。
 *
 * **状態は持たない。** MCP は1ファイルずつ呼ばれるので、話をまたいで
 * 覚えておくことはできない——引き継ぐ本文は**呼ぶ側が用意して渡す**。
 */
export interface RelevantOptions {
  /**
   * 索引に**一緒にかける**文字列（設計書6.10.6の「前の話に出た人物を
   * 引き継ぐ」）。ふつうは直前の数話の本文。
   *
   * **この文字列そのものはプロンプトへ入らない。** 人物を索引で見つける
   * ためだけに見るので、増えるのは【登場人物設定】の欄だけである。
   */
  carryOverText?: string;
  /**
   * **直前の1話の本文**（設計書6.10.6の「落としたことを言う」）。
   *
   * **材料には1文字も入らないし、人物も増やさない。** ここを見るのは
   * `missedCharacters` を数えるためだけである——プロンプトが変わると
   * キャッシュの鍵に対して別の材料で得た答えが入る。
   *
   * **1話ぶんでよい。** 「物語の流れでは居るはずなのに落ちた人」を言う
   * のが目的なので、遡るほど**もう居ない人**が並んで騒がしくなる。
   */
  previousBodyText?: string;
}

export interface ContradictionMaterial {
  /**
   * 参照資料に見込む字数（世界観）。チャンクの大きさを決めるのに使う。
   *
   * **上限そのものではなく、上限と全文の小さいほう**を返す。世界観が
   * 3項目しかない作品で30,000字を確保すると、本文が要らないほど痩せる。
   */
  referenceBudgetChars: number;
  /**
   * @param chapter その本文が何話か。**その時点で分かっていることだけ**を返す
   * @param options 引き継ぐ本文（`RelevantOptions`）。省略すると従来どおり
   */
  relevantFor(
    text: string,
    chapter: number | null,
    options?: RelevantOptions
  ): RelevantSettings;
  /**
   * その本文に出てくる、索引にある語（設計書6.74）。
   *
   * **種別で絞らない。** 能力名・組織名も過去の場面を引く語としては
   * 同じように役に立つと考えていた（本体の裁定、0.32.6）。ただし
   * 2026-11-15 に組織・能力をこの索引へ足して測ると、要る場面の拾いが
   * 減ったので、**組織・能力は別の索引に置き、ここへは混ぜていない**
   * （`buildOrganizationAbilityIndex`）。ここでは `TermKind` を見ずに全部返す。
   *
   * **本文に現れた表記そのもの**を返す（正式名称ではない）。過去の場面は
   * 語句一致で引くので、本文が「灯くん」としか書いていないのに正式名称の
   * 「月島 灯」で引くと当たらない。
   */
  namesIn(text: string): string[];
}

/**
 * 本文に出てくるものを探すための索引。用語ハイライトと同じ作り。
 *
 * **索引の組み方も、材料の組み立ての一部としてここに置く。** 呼ぶ側と
 * 試す側が別々に索引を組むと、別名の広げ方（`expandNameVariants`）が
 * 食い違い、**テストでは当たるのに実機では当たらない**という差が出る。
 */
export function buildContradictionTermIndex(options: {
  people: readonly Character[];
  places: readonly Location[];
}): TermIndex {
  const entries: TermEntry[] = [];
  for (const character of options.people) {
    for (const text of expandNameVariants([
      character.name,
      ...character.aliases,
    ])) {
      entries.push({
        text,
        kind: "character",
        id: character.id,
        canonicalName: character.name,
      });
    }
  }
  for (const place of options.places) {
    // **場所の別名は広げない。** 地名は区切りで切ると別の場所と重なる
    // （もとの `collectSettings` と同じ扱いを保つ）
    for (const text of [place.name, ...place.aliases]) {
      entries.push({
        text,
        kind: "location",
        id: place.id,
        canonicalName: place.name,
      });
    }
  }
  return new TermIndex(entries);
}

/**
 * 組織・能力を本文から探す索引（2026-11-15）。
 *
 * **人物・場所の索引（`buildContradictionTermIndex`）とは別に組む。** 同じ
 * 索引に混ぜると、2つのことが変わってしまうと測って分かった（作者の19話・
 * 219話の写し、`--ai off`）。
 *
 * 1. **過去の場面を引く語（`namesIn`）が増え、要る場面の拾いが減った**
 *    （19話で確実の場面 18→17、219話でたぶんの場面 5→4）。**推定だが**、
 *    組織・能力の名前は多くの話に出るので、人物の名前で引けていた場面が
 *    枠（8件・6,000字）から押し出されたと見ている
 * 2. 索引は重なった語のうち長いほう（最左最長）を採るので、人物・場所の
 *    名前を含む組織名があると、その人物・場所が本文から見つからなくなる
 *    （219話で、1チャンクに載る人物が平均 13.5→13.4人に減った）
 *
 * **別名は広げない**（場所と同じ）。「冒険者ギルド」を区切りで切ると
 * 「ギルド」が残り、ほかの組織の名前とも重なる。作者や抽出が別名として
 * 登録した表記だけで引く。
 */
function buildOrganizationAbilityIndex(
  organizations: readonly Organization[],
  abilities: readonly Ability[]
): TermIndex {
  const entries: TermEntry[] = [];
  for (const organization of organizations) {
    for (const text of [organization.name, ...organization.aliases]) {
      entries.push({
        text,
        kind: "organization",
        id: organization.id,
        canonicalName: organization.name,
      });
    }
  }
  for (const ability of abilities) {
    for (const text of [ability.name, ...ability.aliases]) {
      entries.push({
        text,
        kind: "ability",
        id: ability.id,
        canonicalName: ability.name,
      });
    }
  }
  return new TermIndex(entries);
}

/**
 * 突き合わせる材料の組み立て役を作る。
 *
 * **索引と対応表は1回だけ作る。** `relevantFor` はチャンクごとに呼ばれるので、
 * ここで作り直すと作品の大きさぶんだけ効く。
 */
export function createContradictionMaterial(options: {
  people: readonly Character[];
  places: readonly Location[];
  worldItems: readonly WorldItem[];
  /**
   * 組織と能力（2026-11-15）。本文から探す索引はここで別に組む
   * （`buildOrganizationAbilityIndex`）。省くと載せない
   */
  organizations?: readonly Organization[];
  abilities?: readonly Ability[];
  /** `buildContradictionTermIndex` で組んだもの。呼ぶ側が別の用途にも使う */
  index: TermIndex;
  /** そのモデルで世界観に使ってよい字数（`worldviewMaxChars`） */
  worldviewMax: number;
}): ContradictionMaterial {
  const { people, places, worldItems, index, worldviewMax } = options;
  const organizations = options.organizations ?? [];
  const abilities = options.abilities ?? [];

  const characterById = new Map(people.map((item) => [item.id, item]));
  const locationById = new Map(places.map((item) => [item.id, item]));
  const organizationById = new Map(
    organizations.map((item) => [item.id, item])
  );
  const abilityById = new Map(abilities.map((item) => [item.id, item]));
  const organizationAbilityIndex = buildOrganizationAbilityIndex(
    organizations,
    abilities
  );

  // 世界観の全文（上限に掛ける前）の長さ。チャンクの大きさを決めるときに、
  // 「上限いっぱい確保する」のではなく実際に必要な分だけ引くために測る
  const worldviewWholeChars = worldItems
    .map((item) => describeWorldItem(item).length)
    .reduce((sum, length) => sum + length + 2, 0);

  return {
    referenceBudgetChars: Math.min(worldviewMax, worldviewWholeChars),
    relevantFor(text, chapter, relevantOptions) {
      const seenCharacters = new Set<string>();
      const seenLocations = new Set<string>();
      const seenOrganizations = new Set<string>();
      const seenAbilities = new Set<string>();
      /*
        **能力の「使い手」から、その話までに出ていない人物を外す**（6.10.3）。
        使い手の並びは作品全体から作られているので、そのまま書くと**先の話で
        覚える人**が材料に漏れる。人物の資料に無い名前は、出た話が分からない
        ので残す（分からないものを消すと、作者が手で書いた名前が黙って消える）
      */
      const notYetAppearedNames = new Set(
        people
          .filter((item) => !hasAppearedBy(item.appearedChapters, chapter))
          .map((item) => item.name)
      );
      for (const match of index.find(text)) {
        if (match.entry.kind === "character") seenCharacters.add(match.entry.id);
        if (match.entry.kind === "location") seenLocations.add(match.entry.id);
      }
      for (const match of organizationAbilityIndex.find(text)) {
        if (match.entry.kind === "organization") {
          seenOrganizations.add(match.entry.id);
        }
        if (match.entry.kind === "ability") seenAbilities.add(match.entry.id);
      }

      /*
        **前の話に出た人物を引き継ぐ**（設計書6.10.6）。

        一人称で語る主人公は自分の名前を言わないので、その話では
        主人公の設定が1つも載らない（作者の219話で44話＝20%）。名前にも
        一人称にも頼らずに拾うには、**直前の話の本文も一緒に索引へかける**
        のがいちばん素直である（落ちた44話のうち33話は直前の話に載っていた）。

        **人物だけを引き継ぐ。** 場所は「その場面がどこか」を言う材料で、
        前の話の場所を足すと**もう居ない場所の設定**と本文を突き合わせる
        ことになり、誤検出を増やしかねない。落ちる穴が実測で見つかって
        いるのは人物（語り手）だけなので、測る対象もそこに絞る。
      */
      const carryOverText = relevantOptions?.carryOverText ?? "";
      if (carryOverText) {
        for (const match of index.find(carryOverText)) {
          if (match.entry.kind !== "character") continue;
          seenCharacters.add(match.entry.id);
        }
      }

      // **その話の時点で分かっていることだけを渡す**（設計書6.10.3）。
      // 資料は作品全体から作られているので、そのまま渡すと
      // **あとの話で明かされる事実**と食い違って見える
      //
      // **ここで残った人物が、実際に材料へ載る人物である。** 語り手を
      // 名指しするとき（下）に、この並びだけを見る——載っていない人物を
      // 「地の文の『俺』はこの人です」と言うわけにはいかない
      /*
        **作者が付けた語り手の印を、推測より先に見る**（作者の答え 2026-12-06。
        設計書6.5.9）。印の人物は**材料に載っていなくても足す**——作者が確定させた
        語り手なので、名前が本文に出ない・登場話の記録が無いことで外さない。
        印の無い作品では `markedNarratorAt` は null で、ここから下は今と1文字も変わらない
      */
      const narrationText = carryOverText ? `${text}\n\n${carryOverText}` : text;
      // 話数の読めないチャンクは印を引けない（今のまま推測だけ）
      const markedNarrator =
        chapter === null ? null : markedNarratorAt(people, chapter, narrationText);
      const markedIds = new Set(
        markedNarrator
          ? people
              .filter((item) => item.name.trim() === markedNarrator.name)
              .map((item) => item.id)
          : []
      );
      for (const id of markedIds) seenCharacters.add(id);
      const pickedSources = [...seenCharacters]
        .map((id) => characterById.get(id))
        .filter((item) => item !== undefined)
        .filter(
          (item) => markedIds.has(item.id) || hasAppearedBy(item.appearedChapters, chapter)
        )
        .map((item) => ({
          source: item,
          asOf: recordAsOf(item, CHARACTER_AS_OF_FIELDS, chapter),
        }))
        .filter(
          (item) =>
            markedIds.has(item.source.id) ||
            !isEmptyAfterRollback(item.asOf, CHARACTER_AS_OF_FIELDS)
        );
      const pickedCharacters = pickedSources.map((item) => item.asOf);
      // 載せた人物のうち、変化の履歴に先の話のぶんがあったか（鍵の印に使う）
      const trimmedFutureChanges = pickedSources.some((item) =>
        hasChangesAfter(item.source.changes, chapter)
      );
      const characterText = pickedCharacters
        .map((item) => describeCharacter(item, []))
        .join("\n\n");

      /*
        **地の文の「俺」が誰かを名指しする**（設計書6.10.6）。

        材料に載せるところまでは引き継ぎ（`carryOverText`）で済んでいるが、
        地の文は「俺」、設定は「相沢 春人」と書かれているので、**その2つが
        同じ人物だとAIが確信しきれない。** 一人称と人物が1対1に結び付く
        ときだけ、その対応を材料へ書く（絞れなければ黙る＝`null`）。

        **一人称を数える本文には、引き継いだ本文も混ぜる。** 対象チャンク
        だけでは地の文が短く（台詞を除いて500字未満）、一人称を決められない
        回がある——引き継ぎは既定で2話ぶん入るので、それを一緒に数える。

        **`characters`・`hasAnything` は変えない。** ここは数えるだけである。
      */
      const narrator =
        markedNarrator ??
        detectNarrator({
          narrationText,
          people: pickedCharacters,
        });

      /*
        **落としたことを言う**（設計書6.10.6）。

        材料の選び方はここまでで終わっており、以下は**数えるだけ**である
        ——`characterText` も `hasAnything` も、もう変わらない。

        挙げるのは「**その話に居るはず**なのに、材料に載らなかった人物」
        だけ。**引き継ぎ（`carryOverText`）が効いている回では
        `seenCharacters` に入っているので、当然ここは空になる。**

        「居るはず」の手がかりは2つある（どちらかに当たればよい）。

        1. **登場話数にこの話がある**——設定資料の抽出が本文を読んで
           記録したもので、材料の絞り込み（名前の索引）とは**別の目**である
        2. **直前の1話に名前が出ている**——登場話数を持たない古い資料でも
           効く、物語の流れからの手がかり

        **2 だけでは足りない**（0.73.3）。引き継ぎが既定になると、直前の話に
        名前が出ている人は必ず 1 つ上の `seenCharacters` に入るので、
        2 だけを見ていると**二度と何も言わなくなる**。
      */
      const previousBodyText = relevantOptions?.previousBodyText ?? "";
      /** 直前の1話の本文に名前が出た人物（手がかり2） */
      const inPreviousBody = new Set<string>();
      if (previousBodyText) {
        for (const match of index.find(previousBodyText)) {
          if (match.entry.kind !== "character") continue;
          inPreviousBody.add(match.entry.id);
        }
      }
      const missedCharacters: string[] = [];
      // **並びは資料の順のまま。** 索引に当たった順に並べると、本文の
      // 書き換えで断りの並びが揺れる（同じ入力から同じ文字列を返す原則）
      for (const record of people) {
        // 材料に載っているなら落ちていない（引き継ぎで載った人もここで抜ける）
        if (seenCharacters.has(record.id)) continue;
        if (
          !appearsIn(record.appearedChapters, chapter) &&
          !inPreviousBody.has(record.id)
        ) {
          continue;
        }
        // **話数で外した人は「落とした」と言わない**（6.10.3）。その話の
        // 時点でまだ分かっていないから外したのであって、名前のせいではない
        if (!hasAppearedBy(record.appearedChapters, chapter)) continue;
        const asOf = recordAsOf(record, CHARACTER_AS_OF_FIELDS, chapter);
        if (isEmptyAfterRollback(asOf, CHARACTER_AS_OF_FIELDS)) continue;
        // 同じ名前の資料が2件あっても、断りには1回だけ出す
        if (missedCharacters.includes(record.name)) continue;
        missedCharacters.push(record.name);
      }
      const locationText = [...seenLocations]
        .map((id) => locationById.get(id))
        .filter((item) => item !== undefined)
        .filter((item) => hasAppearedBy(item.appearedChapters, chapter))
        .map((item) => recordAsOf(item, LOCATION_AS_OF_FIELDS, chapter))
        .filter((item) => !isEmptyAfterRollback(item, LOCATION_AS_OF_FIELDS))
        .map((item) => describeLocation(item))
        .join("\n\n");

      /*
        **組織・能力も、本文に名前が出たものだけ・その話までに出たものだけ**
        （2026-11-15 作者の決定。載せる基準は人物・場所と同じ）。

        **前の話から引き継がない。** 引き継ぎは「名前を言わない語り手」を
        拾うための仕組みで（6.10.6）、組織や能力で落ちる穴は測れていない。
        場所と同じく、引き継ぐと**いまの場面に関わらない決まり**が積み上がる。

        **所属する人物は書かない**（`describeOrganization` の第2引数を渡さない）。
        所属は人物の側（`affiliation`）にあり、その人が載れば材料に入る。
        組織の側で並べると、先の話で加わる人まで書くことになる。
      */
      const organizationText = [...seenOrganizations]
        .map((id) => organizationById.get(id))
        .filter((item) => item !== undefined)
        .filter((item) => hasAppearedBy(item.appearedChapters, chapter))
        .map((item) => recordAsOf(item, ORGANIZATION_AS_OF_FIELDS, chapter))
        .filter(
          (item) => !isEmptyAfterRollback(item, ORGANIZATION_AS_OF_FIELDS)
        )
        .map((item) => describeOrganization(item))
        .join("\n\n");
      const abilityText = [...seenAbilities]
        .map((id) => abilityById.get(id))
        .filter((item) => item !== undefined)
        .filter((item) => hasAppearedBy(item.appearedChapters, chapter))
        .map((item) => recordAsOf(item, ABILITY_AS_OF_FIELDS, chapter))
        .filter((item) => !isEmptyAfterRollback(item, ABILITY_AS_OF_FIELDS))
        .map((item) =>
          describeAbility({
            ...item,
            userNames: item.userNames.filter(
              (name) => !notYetAppearedNames.has(name)
            ),
          })
        )
        .join("\n\n");

      /*
        **世界観も、その話までに出た項目だけにする**（6.10.3。2026-09-26 の比べ）。

        世界観は人物・場所と違って話数で絞っておらず、上限の範囲で作品全体から
        選んでいた。作者の作品の写し（教科書チート、第1〜10話）では、どの話でも
        載った世界観の7〜9割が**先の話で初めて出る項目**で（第1話は70項目中67）、
        それを根拠にした誤検出が出た（第2話に第11話の「黒い聖霊は教会から悪魔と
        呼ばれる」、第1話に第3話の「異世界では教科書が存在しない」）。
        **話数の記録が無い項目は残す**（人物・場所と同じく、分からないものを
        消すと作者が手で書いた項目が黙って消える）。
      */
      const knownWorldItems = worldItems.filter((item) =>
        hasAppearedBy(item.appearedChapters, chapter)
      );

      return {
        characters: characterText,
        locations: locationText,
        organizations: organizationText,
        abilities: abilityText,
        // **世界観にも上限を置く**（設計書6.27.6の穴2）。上限内なら
        // 全項目が元の並び順で入るので、いまの作品では従来と同じ文字列になる
        worldview:
          knownWorldItems.length === 0
            ? ""
            : selectWorldview({
                items: knownWorldItems,
                chunkText: text,
                chapter,
                // **上限はモデルによって変わる**（設計書6.27.10）。固定30,000字だと
                // 小さいモデルでは資料だけで上限を使い切る
                maxChars: worldviewMax,
              }),
        // 世界観は誰が出ていても効くので、それだけでも材料になる。
        // 上限で絞っても1件は必ず残るので、項目があるかどうかで見てよい
        // （**その話までに出た項目で**数える。先の話の項目しか無ければ材料にしない）
        hasAnything: Boolean(
          characterText ||
            locationText ||
            organizationText ||
            abilityText ||
            knownWorldItems.length > 0
        ),
        missedCharacters,
        narrator,
        trimmedFutureChanges,
        trimmedFutureWorld: knownWorldItems.length !== worldItems.length,
      };
    },
    namesIn(text) {
      const names: string[] = [];
      for (const match of index.find(text)) {
        const term = match.entry.text.trim();
        if (!term || names.includes(term)) continue;
        names.push(term);
      }
      // **件数は切らない。** どれを検索語に使うかは選抜側の判断で、
      // ここは「本文に出た名前」をそのまま渡す役目（`pastSceneSelect`）
      return names;
    },
  };
}

/** 突き合わせなかった1話ぶん（設計書6.10.6「落としたことを言う」） */
export interface MissedCharacters {
  /** 話の名前（`describeChunkScope`）。まとめたチャンクは「第4〜5話」 */
  label: string;
  /** 直前の話には名前が出ているのに、材料へ載らなかった人物 */
  names: string[];
}

/** 突き合わせなかった1チャンクぶん（`mergeMissedCharactersByEpisode` の入力） */
export interface MissedCharactersInChunk extends MissedCharacters {
  /**
   * そのチャンクが名乗る話数（`Chunk.chapterStart`）。
   *
   * **読めなければ null。** どの話の一部なのかを決められないので、
   * ほかのチャンクとまとめない（1つで1話ぶんとして扱う）。
   */
  chapter: number | null;
}

/**
 * チャンクごとの「落とした人物」を、話ごとにまとめる（設計書6.10.6）。
 *
 * **判定はチャンク単位、断りは話単位である。** 1話がチャンクの上限を
 * 超えて2つに割れ、人物Xが後半にだけ登場していると、前半のチャンクでは
 * Xが落ちる——そのまま並べると、**その話では実際に突き合わせているのに
 * 「突き合わせていません」と言う**（0.70.12で直した）。
 *
 * **その話のすべてのチャンクで落ちている人物だけ**を返す。1つのチャンクに
 * でも載っていれば、その話では突き合わせている。
 *
 * **まとめる単位は話数であって、札（`describeChunkScope`）ではない。**
 * 合本（1ファイルに全話）は札がファイル単位で決まるので、札でまとめると
 * 作品まるごとの積になり、今度は**言うべき断りが消える**。
 *
 * **落ちた人物が1人も残らない話は返さない**（断りに出さない）。
 */
export function mergeMissedCharactersByEpisode(
  chunks: readonly MissedCharactersInChunk[]
): MissedCharacters[] {
  /** 同じ話数を名乗るチャンクの束。**並びは渡された順のまま** */
  const groups: Array<{ label: string; lists: string[][] }> = [];
  const groupOfChapter = new Map<number, number>();

  for (const chunk of chunks) {
    const at =
      chunk.chapter === null ? undefined : groupOfChapter.get(chunk.chapter);
    if (at === undefined) {
      if (chunk.chapter !== null) groupOfChapter.set(chunk.chapter, groups.length);
      // 札は、その話で最初に出てきたチャンクのものを使う
      groups.push({ label: chunk.label, lists: [[...chunk.names]] });
      continue;
    }
    groups[at].lists.push([...chunk.names]);
  }

  const merged: MissedCharacters[] = [];
  for (const group of groups) {
    const [first, ...rest] = group.lists;
    const names = first.filter((name) =>
      rest.every((list) => list.includes(name))
    );
    if (names.length === 0) continue;
    merged.push({ label: group.label, names });
  }
  return merged;
}

/**
 * 落としたことを、完了の知らせへ1行で書く（設計書6.10.6）。
 *
 * **落ちた話が0なら何も言わない。** 毎回出る断り書きは読まれなくなる。
 *
 * **原稿を直せとは言わない。** 名前を本文に出すかどうかは文章の都合で、
 * こちらが決めることではない——**仕組みを説明して、作者に選ばせる。**
 * 誰を落としたのかは操作ログにあるので、そこへ案内する。
 *
 * 文言を `features` ではなくここへ置くのは、**VS Code を通さずに測る**
 * ためである（`core` は `vscode` に依存しない）。
 */
export function describeMissedCharacters(
  entries: readonly MissedCharacters[]
): string {
  if (entries.length === 0) return "";
  // **入るのは話ごとにまとめたもの**（`mergeMissedCharactersByEpisode`）。
  // 合本では隣り合う話が同じ札を名乗ることがあるので、なお札の数で数える
  const labels = new Set(entries.map((entry) => entry.label));
  return (
    `${labels.size}話で、その話に登場するはずの人物を突き合わせていません` +
    "（本文に名前が出ないため）。" +
    "本文に名前が1度でも出れば、その回でも突き合わせます。" +
    "詳しくは出力をご覧ください。"
  );
}

/**
 * 前の話を引き継げる上限（話数）。
 *
 * **材料を際限なく膨らませない。** 引き継ぐのは人物を索引で見つけるため
 * だけだが、遡るほど「いまの場面に居ない人物」の設定が積み上がる。実測
 * （作者の219話、2026-09-19）では**落ちた44話のうち33話は直前の話に載って
 * おり、連続して落ちるのは最長3話**だったので、5話あれば足りる。
 */
export const CARRY_OVER_MAX_CHAPTERS = 5;

/**
 * 前の話を引き継ぐ既定の話数（設計書6.10.6）。
 *
 * **0.70.5 では0（引き継がない）だった。測ってから、0.73.3 で2にした**
 * ——作者の裁定である（6.102「測ってから言う」）。
 *
 * | | |
 * |---|---|
 * | 効果 | 主人公が材料に載るチャンクが **80%→99%**（落ちる話が44話→2話） |
 * | 代償 | 1チャンクあたりの人物 12.4人→18.5人、プロンプト**＋16%** |
 * | 副作用 | **無し**（罠4件の台で誤検出は3回とも0） |
 *
 * **なぜ1ではなく2か。** 実測で効果も代償も副作用も揃って測ってあるのは
 * 2話ぶんだけで、1話ぶんは「44話→11話」という見込みしか無い。**測って
 * いない値を既定にしない。** しかも1話では20話に1話が無検査のまま残り、
 * 穴を半分しか塞げない——字数の節約はせいぜい1割で、割に合わない。
 * 実測の「連続して落ちるのは最長3話、ほとんどは1〜2話」も2話を支持する。
 *
 * **これは既定であって上限ではない。** 呼ぶ側（画面・MCP の `carryOver`）は
 * 0〜`CARRY_OVER_MAX_CHAPTERS` を指せる。
 */
export const CARRY_OVER_DEFAULT_CHAPTERS = 2;

/** 引き継ぎのもとになる本文（話数の順に並べて渡す） */
export interface CarryOverBody {
  /** その本文の話数。読めなければ null（**引き継ぎには使わない**） */
  chapter: number | null;
  text: string;
}

export interface CarryOverResult {
  /** 実際に引き継いだ話数（小さい順）。**黙って引き継がない** */
  chapters: number[];
  /** 索引に一緒にかける文字列。引き継ぐものが無ければ空文字 */
  text: string;
}

/**
 * いま見ている話より前の N 話ぶんの本文を、1つの文字列にまとめる
 * （設計書6.10.6）。
 *
 * **VS Code にも `fs` にも触らない。** 本文を読むのは呼ぶ側の仕事で、
 * ここは「どれを何話ぶん採るか」だけを決める——拡張機能（`loadExcerptSources`）と
 * MCP（`orderedEpisodeBodies`）で読み方が違っても、**採り方は1か所**にする。
 *
 * **数えるのは話数であって、ファイルでも塊でもない。** 合本（1ファイルに
 * 何話も入っている）は呼ぶ側が話ごとに分けて渡すので、同じ話数のものが
 * 複数あればまとめて採る。
 *
 * **話数の読めないチャンクには引き継がない。** 前後を決められないものに
 * 「前の話」は無い（`pastSceneSelect` が話数の読めない出典を落とすのと同じ）。
 *
 * 知らない値・大きすぎる値はここで丸める（負・小数・上限超え）。**丸める
 * のは最後の守りで、打ち間違いに気づかせるのは呼ぶ側の役目**である
 * （MCP は `carryOverOf` が断る）。
 */
export function carryOverBodyText(options: {
  bodies: readonly CarryOverBody[];
  /** いま見ている話。読めない（null）なら引き継がない */
  chapter: number | null;
  /** 何話ぶん遡るか。0以下なら引き継がない */
  chapters: number;
}): CarryOverResult {
  const empty: CarryOverResult = { chapters: [], text: "" };
  const requested = Math.floor(options.chapters);
  if (!Number.isFinite(requested) || requested <= 0) return empty;
  const count = Math.min(requested, CARRY_OVER_MAX_CHAPTERS);
  const chapter = options.chapter;
  if (chapter === null) return empty;

  const before = new Set<number>();
  for (const body of options.bodies) {
    if (body.chapter === null || body.chapter >= chapter) continue;
    before.add(body.chapter);
  }
  const picked = new Set(
    [...before].sort((left, right) => right - left).slice(0, count)
  );
  if (picked.size === 0) return empty;

  // **並びは渡された順のまま。** 呼ぶ側は話数の順に渡すので、
  // 引き継ぐ本文も話の順に並ぶ（同じ入力から同じ文字列が出る）
  const text = options.bodies
    .filter((body) => body.chapter !== null && picked.has(body.chapter))
    .map((body) => body.text)
    .join("\n\n");
  return {
    chapters: [...picked].sort((left, right) => left - right),
    text,
  };
}

/**
 * キャッシュの鍵（プロンプトの版）へ、引き継いだ本文の中身を混ぜる。
 *
 * **前の話を書き直すと、引き継ぐ人物が変わりうる。** 混ぜないと、
 * 書き直す前の顔ぶれで出した指摘が出続ける（`promptVersionWithPastScenes`
 * と同じ理屈）。
 *
 * **引き継がないときは混ぜない。** 既定（0話）の鍵はこれまでと同じままで、
 * 処理済みのキャッシュが無駄に飛ばない。
 */
export function promptVersionWithCarryOver(
  promptVersion: string,
  carryOverText: string
): string {
  if (!carryOverText) return promptVersion;
  return `${promptVersion}:carry${sha1Text(carryOverText).slice(0, 16)}`;
}

/**
 * キャッシュの鍵（プロンプトの版）へ、名指しした語り手を混ぜる（6.10.6）。
 *
 * **語り手の欄が出る回だけ、鍵に印が付く。** プロンプトの版
 * （`CONTRADICTION_CHECK_VERSION`）を上げると、**語り手が決まらない作品の
 * 処理済みまで道連れで飛ぶ**——欄が出るかどうかはチャンクごとに変わるので、
 * 版ではなく鍵の印で区別する（`promptVersionWithCarryOver` と同じ作法）。
 *
 * **中身も混ぜる。** 台帳の一人称が直れば、名指しする相手も変わりうる。
 */
export function promptVersionWithNarrator(
  promptVersion: string,
  narrator: NarratorHint | null
): string {
  if (!narrator) return promptVersion;
  // 鍵は `promptVersion|providerId|model|chunkHash` の形で区切られるので、
  // 名前や一人称をそのまま入れずにハッシュへ畳む（区切り文字が混ざらない）
  // 作者の印で決まった語り手（2026-12-06）は頼み方の2文目が違うので、鍵も分ける。
  // 推測の語り手では材料を足さない（今の鍵のまま）
  const fingerprint = sha1Text(
    JSON.stringify(
      narrator.byAuthor
        ? [narrator.firstPerson, narrator.name, "byAuthor"]
        : narrator.byNameUse
          ? [narrator.firstPerson, narrator.name, "byNameUse"]
          : [narrator.firstPerson, narrator.name]
    )
  ).slice(0, 16);
  return `${promptVersion}:narrator${fingerprint}`;
}

/**
 * キャッシュの鍵（プロンプトの版）へ、「先の話の変化を材料から削った」印を
 * 付ける（2026-09-25 精査 F1）。
 *
 * 0.89.0 までの答えは、先の話の変化が漏れた材料で出したものである。鍵は
 * 設定全体の指紋でできていてチャンクごとの材料を含まないので、印を付けないと
 * **漏れた材料で出した答えが使い回され続ける。** 版を上げると漏れの無かった
 * チャンクまで道連れで飛ぶので、`promptVersionWithNarrator` と同じ作法で、
 * 削った回だけ印を付ける。
 */
export function promptVersionWithAsOfChanges(
  promptVersion: string,
  trimmedFutureChanges: boolean
): string {
  if (!trimmedFutureChanges) return promptVersion;
  return `${promptVersion}:asof1`;
}

/**
 * キャッシュの鍵（プロンプトの版）へ、「先の話で初めて出る世界観を材料から外した」
 * 印を付ける（2026-09-26 の比べ。`promptVersionWithAsOfChanges` と同じ作法）。
 *
 * 0.89.18 までの答えは、先の話の世界観が混ざった材料で出したものである。版を
 * 上げると、世界観に話数の記録が無い作品や外すものが無かったチャンクまで道連れで
 * 飛ぶので、外した回だけ印を付ける。`asof1` とは別の印にする——変化の履歴を
 * 削った回はすでに `asof1` で作り直されており、同じ印では今回の変更が効かない。
 */
export function promptVersionWithAsOfWorld(
  promptVersion: string,
  trimmedFutureWorld: boolean
): string {
  if (!trimmedFutureWorld) return promptVersion;
  return `${promptVersion}:asofw1`;
}

/**
 * キャッシュの鍵（プロンプトの版）へ、作中の日付の欄を混ぜる（6.10.9）。
 *
 * **日付の欄が出た回だけ、鍵に印が付く**（`promptVersionWithNarrator` と
 * 同じ作法）。プロンプトの版を上げると、**日付を読み取れない作品の
 * 処理済みまで道連れで飛ぶ**——欄が出るかどうかは作品にもチャンクにも
 * よるので、版ではなく鍵の印で区別する。
 *
 * **中身も混ぜる。** あらすじを書き直せば読み取れる日付も変わるし、
 * 話が進めば並ぶ行が増える。
 */
export function promptVersionWithStoryDates(
  promptVersion: string,
  storyDates: string
): string {
  if (!storyDates) return promptVersion;
  return `${promptVersion}:dates${sha1Text(storyDates).slice(0, 16)}`;
}
