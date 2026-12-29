import { SUMMARY_MAX_CHARS, schemaMaxLength } from "../core/summaryLimit";
import {
  EXAMPLE_OTHER,
  EXAMPLE_PERSON,
  EXAMPLE_SUMMARY,
} from "../core/exampleNames";
import { WORLD_THING_GUIDES } from "../core/settingsExtractionValidation";
import { ADDRESS_CATEGORY_GUIDES } from "../core/addressCategory";
import {
  SPEECH_STYLE_ASPECTS,
  SPEECH_STYLE_EXAMPLE,
  SPEECH_STYLE_MAX_CHARS,
} from "../core/speechStyle";
import type { ForeignNarratorNote } from "../core/sceneNarrators";
import type { MarkedNarratorNote } from "../core/narratorMark";

/**
 * P-04a 設定抽出（チャンク単位）
 *
 * 人物・能力・場所を1回の呼び出しでまとめて抽出する。
 * 種別ごとにAIを呼ぶと同じ本文を3回読ませることになり、
 * 時間もコストも3倍かかるため、1チャンク1回に統合している。
 *
 * ファイル名と定数名が character のままなのは、
 * 既存のキャッシュキー・import・テストへの影響を抑えるためである。
 *
 * プロンプトを変更したら version を上げること。
 * キャッシュのキーに含まれており、版が変わると再処理される。
 */
/**
 * 変更履歴（要点だけ。詳しくはプロンプト設計書 P-04a）
 * - 5.2: 体を共有していても人格が別なら別人、と抽出ルールへ明記した。
 *   憑依・転生の相手を aliases へ混ぜていたため（実機確認A-18）
 */
// 5.3: 新しく見つけた人物の別の呼び方を aliases に入れる規則を足した。
//      それまでは「既知の人物と照合して同一なら aliases に」としか無く、
//      まっさらからの抽出（既知の名前が無い）では 46人全員の aliases が空だった
//      （実機 2026-09-08。qwen3:8b・gemma4:e4b とも、required や説明文では直らず、
//      規則の不在が原因）
// 5.5: 規則は減らさず、**理由の説明・重複した例・言い回しの冗長さだけ**を削った
//      （作者の指示、2026-09-19）。指示が本文の4倍あり、本文%が17%まで落ちて
//      いたため（`usage.md`）。落としたのは「そう書かれると設定資料に…と載って
//      しまう（実データで発生した）」のような**理由**と、同じ規則を言い直した
//      2つ目の例、および人物節と共通節で二重に書いていた evidence の規則である。
//      **規則の本体はすべて残してある。**
// 5.6: 人物に口調（speechStyle）と、その根拠の台詞（speechEvidence）を足した
//      （作者の裁定、2026-09-25 昼。縛りの洗い出し8番）。あわせて、種族・生き物・
//      魔物・固有の品物・人でない登場人物を**世界観の項目として出す**規則を足し、
//      「出さない」「人物レコードを作らない」で行き先が無かったもの（同9番）に
//      受け皿を示した。人でない登場人物は、固有の名前で呼ばれる個体なら人物、
//      種類の名前でしか呼ばれないものは世界観（設計書6.5.11）
// 5.7: 「家族関係語は人物レコードを作らない」を外し、**それしか呼び名の無い人物は
//      その呼び名で出す**と書いた（2026-09-25 精査 F7）。作者の裁定（2026-09-08
//      「「〇〇の母」は必要です」、「おばあさん」は関係25件の主要人物）に合わせて
//      検算は直してあったのに、指示だけが禁じたままだった——AIが指示に忠実なほど
//      こうした人物が最初の段で消える
// 5.8: isMob（端役の印）の意味を書いた（2026-09-26 精査 R5）。スキーマに
//      欄があるだけで説明が無いのに、AIが true を付けた人物は一覧の脇へ回り、
//      矛盾検知・あらすじの材料からも外れていた。線引きは設計書6.5.2 の表の
//      とおり（「〜たち」・属性として使う呼び名は true、無名でも同じ一人を指す
//      人物は false）。**例には固有の呼び名を置かない**——例の語が本文に無い
//      まま返ってくる（失敗3）のを避けるため、形（「〜たち」）だけを書く
// 5.9: 場所に位置関係（relations：within／adjacent／direction／distance）を
//      足した（設計書6.93.3。作者の裁定 2026-10-08「1段目だけ着手」）。
//      **例に方角や距離の語を置かない**——例の語が本文に無いまま返ってくる
//      （失敗3）。返ってきても、値が引用の中に無ければ検算が落とす
//      （`validateLocationRelations`）
// 5.10: 場面ごとに一人称の語り手が入れ替わる作品で、地の文が主人公と違う
//      一人称の場面が本文にあるとき、【地の文の語り手についての注意】を書き添える
//      （作者の裁定 2026-10-10「控えめな直しから」。設計書6.5.12）。皇子の「余」の
//      場面を主人公（「俺」）の場面と読み、「余」を主人公の一人称の揺れに入れていた。
//      その場面が無いチャンクでは 5.9 と同じ文
// 5.11: 口調（speechStyle）のスキーマの長さの上限を、字数の上限の1.5倍にした
//      （作者の裁定 2026-10-17「再読込と同じ直し方」。`schemaMaxLength`）。上限
//      ちょうどだと Ollama が語の途中で書くのを止める。頼みの本文は 5.10 と同じで、
//      超えた分は検算が文の切れ目で切る（`clampSpeechStyle`）
// 5.12: 呼称の区分（addressTerms.category）の説明と、一人称（firstPerson）の書き方を
//      足し、一人称をスキーマの必須に入れた（作者の裁定 2026-10-26「直して測ってから
//      入れる」）。区分は欄があるだけで説明が無く、一人称は説明も必須も無かった。
//      区分の説明は検算と同じ表（`ADDRESS_CATEGORY_GUIDES`）から組み、説明の写しや
//      「不明」は検算が null にする（`cleanAddressCategory`）。一人称の空・指示語の写しも同じ
// 5.13: 一人称を必須から外した（説明と検算は残す）。5.12 の測り比べで、26b の別名が
//      3回とも減ったため（必須が任意の欄を押し出したとみた）。頼みの本文は 5.12 と同じだが、
//      スキーマの意味が変わるので上げる（5.12 の答えがキャッシュから返らないように）
//      （2026-12-06）作者が付けた地の文の語り手の印（`Character.narrates`。設計書6.5.9）の
//      掛かる話のチャンクだけ【地の文の語り手（作者の指定）】を書き添える。**版は上げない**——
//      印の無い作品の頼み方は1文字も変わらず、上げると全作品が読み直しになる（クラウドでは
//      料金がかかる）。印のある作品は鍵の印の指紋（`promptVersionWithNarratorMarks`）で分ける
//      （設計書6.10.6 の語り手の欄と同じ作法）。写しは `isMeaningfulValue` が落とす
export const CHARACTER_EXTRACT_VERSION = "5.13";

/**
 * 送るときの温度。本文から拾うだけだが、書きぶりの揺れを少しだけ許す。
 *
 * **製品も測定台もここを見る**（プロンプトと温度は一対なので、版と同じ場所に置く）。
 */
export const CHARACTER_EXTRACT_TEMPERATURE = 0.2;

export const BASE_SYSTEM_PROMPT = `あなたは日本語の小説執筆を支援する編集アシスタントです。

【要約は推測ではない】
**本文にある複数の記述をまとめて言い換えるのは要約であり、禁じている推測ではない。**
禁じているのは、本文に無い事実（出来事・関係・設定・経歴）を作ることである。
- 値は要約でよい。本文の語句をそのまま切り貼りする必要はない。
- 逐語で写すのは evidence だけである。

【絶対に守る原則】
1. 本文に書かれていない**事実**を作らないこと。根拠が本文にない場合は
   該当フィールドを null とし、confidence を low とすること。
   とくに人物の personality（性格）は、本文中の言動からまとめてよい。
2. 作者の文体・表現の好みを尊重すること。あなたの好みで書き換えを提案しない。
3. 指摘や提案を行う際は、必ず本文中の該当箇所を特定できる情報を添えること。
4. 出力は指定されたJSON形式のみとし、前置き・後書き・説明文・
   マークダウンのコードフェンスを一切含めないこと。
5. 作品世界の設定（造語、固有名詞、独自の言い回し）を誤りとして扱わないこと。
   判断に迷う場合は指摘せず、confidence を low にすること。`;

/**
 * 主人公でない語り手の場面について、頼み方に書き添える文（5.10。設計書6.5.12）。
 * 1つの一人称につき1文。抽出（P-04a）と再読込（P-20）が同じ文を使う。
 *
 * **名指しは `speaker` があるときだけ**（その一人称の持ち主が資料に1人だけの
 * とき。決め方は `sceneNarrators.ts` の `foreignNarratorNoteOf`）。
 * 指示の言葉が値として返ってくる前提で、写しは `isMeaningfulValue` が落とす
 * （「資料に付けない」「地の文の語り手は」）。
 */
export function foreignNarratorSentences(note: ForeignNarratorNote): string[] {
  return note.forms.map(
    (form) =>
      `地の文が一人称「${form.firstPerson}」で語られている場面の語り手は、` +
      // 一人称が同じ別の人が語る話（作者の印で決まる。設計書6.5.9）では、一人称を
      // 添えても見分けの手がかりにならず、かえって矛盾して読めるので書かない
      `${note.narratorName}${
        form.firstPerson === note.narratorFirstPerson
          ? ""
          : `（地の文の一人称「${note.narratorFirstPerson}」）`
      }ではありません。` +
      `その場面の地の文の「${form.firstPerson}」の行動・考え・一人称を、` +
      `${note.narratorName}の資料に付けないでください。` +
      (form.speaker ? `その場面の語り手は${form.speaker}です。` : "")
  );
}

/**
 * 作者が付けた語り手の印を、頼み方に書き添える文（2026-12-06。設計書6.5.9。版は 5.13 のまま）。1人につき1文。
 * 範囲が「すべての話」なら括弧を付けない。指示の言葉が値として返ってくる前提で、
 * 写しは `isMeaningfulValue` が落とす
 */
export function markedNarratorSentences(notes: readonly MarkedNarratorNote[]): string[] {
  return notes.map(
    (note) =>
      `地の文の一人称「${note.firstPerson}」は${note.name}` +
      (note.range ? `（${note.range}）` : "") +
      "。この人物として読み取ってください。"
  );
}

export interface CharacterExtractInput {
  chunkText: string;
  chapterLabel: string;
  knownCharacterNames: string[];
  /**
   * 主人公でない語り手の場面の断り（5.10）。その場面が本文に無ければ省く
   * ——省けば頼み方は 5.9 と1文字も変わらない
   */
  foreignNarrator?: ForeignNarratorNote | null;
  /**
   * 作者が付けた語り手の印（2026-12-06。`markedNarratorNotesFor`）。空・省略なら頼み方は
   * これまでと1文字も変わらない
   */
  markedNarrators?: readonly MarkedNarratorNote[] | null;
  /** 既知の能力名。同一能力の判定に使う */
  knownAbilityNames?: string[];
  /** 既知の場所名。同一場所の判定に使う */
  knownLocationNames?: string[];
  /** 既知の組織名。同一組織の判定に使う */
  knownOrganizationNames?: string[];
  /** 既知の世界観の見出し。同じ内容を繰り返し出させないために使う */
  knownWorldNames?: string[];
  /** 既に決まっている能力の総称（「魔法」「スキル」等）。未確定なら省略 */
  abilityTerm?: string;
}

export function buildCharacterExtractPrompt(
  input: CharacterExtractInput
): string {
  const known =
    input.knownCharacterNames.length > 0
      ? input.knownCharacterNames.join("、")
      : "（まだ登録されていません）";
  const knownAbilities =
    input.knownAbilityNames && input.knownAbilityNames.length > 0
      ? input.knownAbilityNames.join("、")
      : "（まだ登録されていません）";
  const knownLocations =
    input.knownLocationNames && input.knownLocationNames.length > 0
      ? input.knownLocationNames.join("、")
      : "（まだ登録されていません）";
  const knownOrganizations =
    input.knownOrganizationNames && input.knownOrganizationNames.length > 0
      ? input.knownOrganizationNames.join("、")
      : "（まだ登録されていません）";
  const knownWorld =
    input.knownWorldNames && input.knownWorldNames.length > 0
      ? input.knownWorldNames.join("、")
      : "（まだ登録されていません）";
  // 種族・品物の案内は検算と同じ表から組む（写しを見張るため。`WORLD_THING_GUIDES`）
  const worldThingLines = WORLD_THING_GUIDES.map(
    (guide) => `   ・${guide.kind}（${guide.examples}）：${guide.aspects}`
  ).join("\n");
  // 呼称の区分も検算と同じ表から組む（説明の写しを検算が見分けるため。5.12）
  const addressCategoryLines = ADDRESS_CATEGORY_GUIDES.map(
    (guide) => `   ・${guide.label}：${guide.meaning}`
  ).join("\n");
  const abilityTermNote = input.abilityTerm
    ? `この作品では能力を「${input.abilityTerm}」と総称します。abilitySystem.abilityTerm には同じ語を使ってください。`
    : `abilitySystem.abilityTerm には、**作品世界の中で能力を総称している語**を、本文の表記のまま入れてください。
   これは作品のジャンル名ではありません。「ファンタジー」「伝奇」「SF」「現代」などのジャンル名は入れないでください。
   良い例：本文に「神術」「仙術」とあれば "神術"。「魔法」なら "魔法"。「スキル」なら "スキル"。
   本文にそのような総称が見当たらない場合は null にしてください。無理に埋めないでください。`;

  const foreignNarratorBlock = input.foreignNarrator
    ? `\n【地の文の語り手についての注意】\n${foreignNarratorSentences(
        input.foreignNarrator
      )
        .map((sentence) => `- ${sentence}`)
        .join("\n")}\n`
    : "";

  const markedNarratorBlock =
    input.markedNarrators && input.markedNarrators.length > 0
      ? `\n【地の文の語り手（作者の指定）】\n${markedNarratorSentences(input.markedNarrators)
          .map((sentence) => `- ${sentence}`)
          .join("\n")}\n`
      : "";

  return `以下の小説本文から、登場人物・能力・組織・場所の情報を抽出してください。

【本文】（${input.chapterLabel}）
${input.chunkText}
${markedNarratorBlock}${foreignNarratorBlock}
【既知の登場人物】（同一人物の判定に使用）
${known}

【既知の能力】（同一能力の判定に使用）
${knownAbilities}

【既知の組織】（同一組織の判定に使用）
${knownOrganizations}

【既知の場所】（同一場所の判定に使用）
${knownLocations}

【既知の世界観】（同じ内容を繰り返さないために使用）
${knownWorld}

【登場人物の抽出ルール】
- entityType を person / group / location / unknown のいずれかに分類し、
  characters に出力してよいのは person だけである。
  group / location / unknown はレコードを出力しないこと。
- 一人称・二人称などの代名詞、汎用的な役職語、集団、場所、組織、種族、
  生物種は人物レコードを作らないこと。人物名が本文から確認できない話者に、
  仮の名前や説明的な名前を発明してレコードを作らないこと。
  種族・生物種・魔物は、人物ではなく**世界観**に出すこと（【世界観の抽出ルール】7番）。
- **家族関係語で呼ばれる人物**（「おばあさん」「${EXAMPLE_PERSON.familiar}の母」）の扱い：
  ・本文での呼び名が**それしか無い**なら、その呼び名を本文の表記のまま name にして
    人物として出すこと。家族関係語だからという理由で省かないこと。
  ・本名も本文に出ているなら、本名を name にし、家族関係語の呼び方は aliases に入れること。
- isMob（端役の印）は、**特定の一人に決まらない呼ばれ方**の人物だけ true にすること。
  ・true：複数人をまとめた呼び方（「〜たち」の形）、個人でなく属性や集団として使われる呼び名
  ・false：名前のある人物。名前が無くても、本文で一貫して同じ一人を指す人物も false
- **人でない登場人物**（喋る魔物・使い魔・精霊・幽霊・人形・AIなど）の扱い：
  ・**固有の名前で呼ばれる個体**（例：使い魔の「クロ」）は、人でなくても人物として
    出すこと（entityType は person）。その種族・種類の説明は世界観にも出すこと。
  ・**種類の名前でしか呼ばれないもの**（「ゴブリン」「スライム」）は、喋っていても
    人物にしないこと。世界観に出すこと。
- 同一人物が別の呼称で登場する場合（本名／通称／あだ名／役職）、既知の登場人物と
  照合し、同一と判断できる場合は既知の名前を name とし、別呼称を aliases に入れること。
  判断できない場合は新規人物として扱うこと。
- **新しく見つけた人物でも、この本文の中で複数の呼び方があれば、name にいちばん正式な
  呼び方（フルネーム）を置き、それ以外の呼び方（姓だけ・名だけ・敬称つき・あだ名・役職）を
  すべて aliases に入れること。**
  例：本文に「${EXAMPLE_PERSON.fullName}」「${EXAMPLE_PERSON.givenName}」「${EXAMPLE_PERSON.familiar}」が出るなら、name: "${EXAMPLE_PERSON.fullName}"、
  aliases: ["${EXAMPLE_PERSON.givenName}", "${EXAMPLE_PERSON.familiar}"]。**aliases を空にしてよいのは、呼び方が本当に1つしか無いときだけ**である。
  その人物が相手を呼ぶ言い方は addressTerms に入れること（【呼称の抽出ルール】）。
- **体を共有していても人格が別なら、別の人物として扱うこと。**
  憑依・入れ替わり・転生・成り代わり・変装・偽名がこれに当たる。
  **相手の名前・呼び名を aliases に入れてはならない。** それぞれを別のレコードにし、
  2人の結びつきは relations に書くこと（【関係の抽出ルール】4番）。
  例：${EXAMPLE_PERSON.givenName}が${EXAMPLE_OTHER.givenName}に憑依しているなら、${EXAMPLE_OTHER.givenName}の aliases に「${EXAMPLE_PERSON.givenName}」を入れず、
  relations に name: "${EXAMPLE_OTHER.givenName}", relation: "憑依している" と書く。
- summary には、その人物が何者かが一目で分かる紹介を**${SUMMARY_MAX_CHARS}字以内**で書くこと。
  例：「${EXAMPLE_SUMMARY}」
  **余った字数を埋めるために、本文に無いことを足してはならない。** 上限であって目安ではない。
- gender（性別）は、**本文から確認できる場合だけ**書くこと。根拠になるのは
  地の文の「彼」「彼女」、性別を示す語（少年・少女・男・女・父・母など）、
  本人や他人による明言である。
  ・男性なら **"男性"**、女性なら **"女性"** と書くこと。本文の書きぶり（「男」
    「少年」「若者」）にかかわらず、この2語のどちらかに揃えること。
  ・どちらでもない場合だけ、本文の記載に合わせて書くこと（例：「性別を持たない」「両性」）。
  ・**名前の響きから推測してはならない。**
  ・一人称（「俺」「僕」「私」）だけを根拠にしてはならない。
  ・根拠が無ければ null にすること。
- affiliation には所属する組織・部署を、本文の表記のまま入れること。
  例：「生活保護課」「衛兵隊」。組織に属さない人物は null とすること。
  職業や身分（「冒険者」「平民」）は所属ではないので role に書くこと。
- role・personality・appearance は必ず出力すること（読み取れなければ null）。
  本文に手掛かりがある場合は必ず埋めること。
  ・role：肩書き・職業・立場（「王女」「近衛騎士」「ギルド職員」）
  ・appearance：髪・目・背丈・体つき・服装・持ち物・傷や特徴など、**見た目**をまとめる。
    動作や仕草は外見ではない（「右腕を掲げて見せる」は動作なので書かない）。
    見た目の記述が本文の各所に散っていれば、**1つにまとめて書くこと。**

- **personality は、本文の言動からまとめること**（性格が明記される作品は少ない）。
  ・**「どういう人か」を言い切り、そう言える根拠を括弧で添えること。**
    良い例：「無愛想だが面倒見はよい（舌打ちしつつ最後まで付き合う）」
    悪い例：「傲慢」「勇敢」（根拠が無い）
    悪い例：「舌打ちする。面倒くさそうに答える」（所作を並べただけ）
  ・根拠にしてよいのは**本文にある振る舞い**だけである。
    発言の調子、他人への接し方、選んだ行動、繰り返し出る癖。
  ・**次のものから推論してはならない。**
    名前の響き／性別／作品のジャンル／似た型の他作品の人物。
  ・**相反する面が見えるなら、無理に1つへ丸めず両方書くこと。**

- **speechStyle（口調）は、その人物の台詞に表れる話し方を${SPEECH_STYLE_MAX_CHARS}字以内で短く書くこと。**
  ${SPEECH_STYLE_ASPECTS.join("、")}など、**台詞から実際に読み取れる特徴**を書く。
  良い例：「${SPEECH_STYLE_EXAMPLE}」
  ・speechEvidence には、**その人物自身の台詞を本文からそのまま1つ**写すこと。
  ・地の文の描写（「ぶっきらぼうに言った」）だけを根拠にしてはならない。
  ・台詞が無い人物、話し方に特徴が読み取れない人物は、speechStyle と speechEvidence を null にすること。
  ・性格を書く欄ではない。口調は「どう話すか」、personality は「どういう人か」である。

- firstPerson には、その人物が自分を指すときに使う語を、本文の表記のまま1つ入れること。
  台詞・心内語・その人物が語り手の地の文から取る。いくつかあれば最もよく使うものにする。
  本文に出てこなければ null にすること。

- personality 以外の項目は、本文に手掛かりが無ければ推測で埋めてはならない。
  「〜だろう」「〜と思われる」と書きたくなる内容は null にすること。

- **「記述なし」「不明」のような文言を値として書いてはならない。**
  読み取れないときは必ず null にすること。
- 役職・肩書きと本名が両方本文から読み取れる場合、name には本名のみを書き、
  役職・肩書きは role に書くこと。
  例：「衛兵隊副隊長のエバン」→ name: "エバン", role: "衛兵隊副隊長"

【呼称の抽出ルール】（重要）
呼称は「誰が誰をどう呼んだか」の方向を持つ情報です。
1. 会話文・心内語の中で、ある人物が別の人物を呼んだ表現をすべて拾うこと。
   例：「白瀬さん、それは違う」→ 話者が白瀬を「白瀬さん」と呼んでいる
2. 同じ相手に複数の呼び方がある場合、すべて記録すること。
   まとめたり代表的なもの1つに絞ったりしないこと。
   例：平時は「澪」、怒った時は「白瀬」、人前では「白瀬さん」→ 3件すべて記録
3. 使い分けの条件が本文から読み取れる場合のみ context に記述する。
4. 話者が誰か特定できない発話の呼称は抽出しないこと。推測で話者を決めつけないこと。
5. 敬称・接尾辞（さん、くん、様、ちゃん、先輩、殿）は省略せず、
   本文に出てきた形のまま記録すること。
6. 「君」「お前」「あなた」など特定の相手を持たない一般的な呼びかけは
   defaultSecondPerson に入れ、addressTerms には入れないこと。
7. category には、その呼び方の型を次の区分から1つ選んで、区分の名前だけを書くこと。
${addressCategoryLines}
   どれにも当たらなければ null にすること。

【関係の抽出ルール】（重要）
関係とは、その人物と他の人物との結びつきです。**その人物のレコードから見た**
相手との関係を relations に入れてください。
1. 本文で述べられている、または本文からはっきり読み取れる結びつきだけを書くこと。
   家族・親族、師弟、主従、恋人、友人、同僚、敵対など。
2. relation には本文の言い方をそのまま使うこと。
   例：「兄」「幼馴染」「かつての婚約者」「上官」「仇」
3. name には相手の人物名を入れること。「彼」「あの人」のような
   指示語や、人物名の分からない相手は書かないこと。
4. **「見た目と中身が食い違う」状態も関係として必ず書くこと。**
   憑依・入れ替わり・変装・二重人格・偽名・成り代わりなどが該当します。
   例：name: "${EXAMPLE_OTHER.givenName}", relation: "憑依している"
   例：name: "エレナ", relation: "入れ替わっている"
   例：name: "リド", relation: "その名を騙っている"
5. 推測で書かないこと。「仲が良さそう」「敵かもしれない」は関係ではありません。
   その場かぎりの同行（「一緒に歩いた」）も関係ではありません。
6. 関係が読み取れない人物では、空の配列を返すこと。無理に埋めないこと。

【能力の抽出ルール】
能力とは、作品世界で人物が行使する特別な力のことです。
ファンタジーなら魔法、伝奇なら超能力、現代ものなら特筆すべき技能が該当します。
1. 本文中で実際に使用された、または名指しで言及された能力だけを抽出すること。
   能力体系を創作したり、本文にない能力を補ったりしないこと。
2. 能力名は本文の表記をそのまま使うこと。ルビがあれば reading に入れること。
3. 効果・代償・制約は本文から読み取れる範囲だけを書くこと。
   読み取れないものは null とし、「おそらく」「〜だろう」と推測しないこと。
4. 誰が使ったか分かる場合は userNames に人物名を入れること。
   使い手を特定できない場合は空配列にすること。
5. 剣術・話術のような一般的な技量は、作品世界で特別な力として
   扱われている場合にのみ抽出すること。単に「腕が立つ」程度なら抽出しないこと。
   **品物・道具そのもの（「聖剣」「転移の指輪」）は能力ではない。** 世界観へ出すこと。
6. ${abilityTermNote}

【組織の抽出ルール】
組織とは、人物が所属する集まりのことです。
国家・ギルド・部署・軍・商会・学校・一族などが該当します。
1. 本文で名指しされた組織だけを抽出すること。組織を創作しないこと。
2. 人物の affiliation に入れた組織名は、ここにも組織として出すこと。
   所属だけ書かれていて組織の説明が無い場合は、description を null にして
   名前だけ出せばよい。
3. 上位の組織が本文から読み取れる場合は parent に入れること
   （例：「冒険者ギルドの生活保護課」→ name: "生活保護課", parent: "冒険者ギルド"）。
   読み取れない場合は null とすること。
4. category には作品側の言い方をそのまま入れること
   （「ギルド」「王国」「部署」「商会」「一族」など）。読み取れなければ null。
5. 「彼ら」「あいつら」のような指示語や、その場限りの集まり
   （「野次馬」「通行人たち」）は組織ではないので出さないこと。
6. **組織は「人の集まり」だけです。** 次のものは組織ではありません。
   ・都市・街・国土そのもの（「王都」「港町」）→ 場所へ
   ・地域・領地（「魔境」「スカラ子爵領」）→ 場所へ
   ・建物・施設（「王宮」「闘技場」）→ 場所へ
   ・魔物・生物・種族（「赤熊」「雷竜」）→ 世界観へ
   ・技・現象（「血の奔流」）→ 能力へ
   迷ったら「そこに所属する人がいるか」で決めること。
7. 同じ名前を場所と組織の両方に出さないこと。どちらか一方にすること。
   「冒険者ギルド」（人の集まり）は組織、「冒険者ギルドの受付」（建物の一部）は場所。

【場所の抽出ルール】
1. 物語の舞台となる、または名指しで言及された場所だけを抽出すること。
2. 「そこ」「あの街」のような指示語は抽出しないこと。固有の名前か、
   「冒険者ギルドの窓口」のように本文中で一貫して特定の場所を指す表現だけを対象とする。
3. 上位の地域が本文から読み取れる場合は region に入れること
   （例：「王都リヴェルスの図書塔」→ name: "図書塔", region: "王都リヴェルス"）。
   読み取れない場合は null とすること。
4. 説明は本文から読み取れる範囲だけを書くこと。
5. relations には、**本文に書かれた**ほかの場所との位置関係だけを入れること。
   ・kind は次の4つのどれか。
     within（この場所が相手の中にある）／adjacent（相手に隣接している）／
     direction（この場所が相手から見てどの方角か）／distance（相手からの距離・所要時間）
   ・target には相手の場所の名前を、本文の表記のまま入れること。
   ・value は direction なら方角の語、distance なら距離・所要時間の言い方を、
     **本文の言い方のまま**入れること。within と adjacent は null にすること。
   ・evidence には、その関係が書かれた本文の一続きの部分を**そのまま**写すこと。
     離れた文をつなげないこと。
   ・**地図の常識や推測で関係を補わないこと。** 方角は本文に方角の語があるときだけ書く。
   ・関係が書かれていなければ、空の配列を返すこと。

【世界観の抽出ルール】（P-03）
世界観とは「**その世界がどうなっているか**」です。
**物語の出来事そのもの（誰が何をしたか）は入れません。**
1. category は次のいずれかにすること。
   ・genre：ジャンル的特徴（現代／異世界／SF／歴史 など、判断の根拠になる記述）
   ・era：時代背景（年代、文明水準、技術水準）
   ・rule：世界の法則（能力の仕組み、その制約や代償）
   ・society：社会構造（国家、身分制度、経済、通貨）
   ・culture：文化・風習（宗教、言語、暦、儀礼）
   ・geography：地理（大陸、気候、地形の特徴）
   ・term：固有の用語・造語とその意味
2. name には**何についての項目か**が分かる短い見出しを付けること（15字以内）。
   例：「詠唱の制約」「冒険者の身分」「通貨の単位」
   本文をそのまま写さないこと。中身は description に書く。
   **見出しは description の中身と合っていること。** 血の性質を説明するなら
   「魔力の制約」ではなく「血の性質」にする。
3. description に中身を書くこと。本文から読み取れる範囲に限る。
4. **出来事は入れないこと。** 「第3話で城が燃えた」は出来事であり、
   世界観ではない。「城は木造で燃えやすい」なら世界観である。
   話数が書かれていなくても同じである。
   その世界に**もとからある決まり・仕組み・状態**だけを書くこと。
   見分け方：「いつ起きたか」が問題になる文なら出来事である。
5. 【既知の世界観】に挙がっている内容は出さないこと。
   同じ事柄に本文で新しい情報が加わった場合だけ、**既知の見出しをそのまま**
   使って出すこと。**言い換えた見出しを付けないこと**（「戦闘装備の価値」が
   既知なら「戦闘における装備の価値」を作らない）。
6. evidence には、その項目の根拠になる本文の一節を**そのまま**入れること。
   **引用に見出しを含める必要はない**。
7. **次のものも世界観として出すこと。** 人物・組織・能力には入れない。
${worldThingLines}
   これらの category は term にすること。name には、2番の見出しの代わりに
   **本文の呼び名をそのまま**入れてよい（「雷竜」「転移の指輪」）。
   **一族・家（「〇〇家」）は種族ではなく組織である。** 世界観へ移さないこと。

【すべてに共通のルール】
- reading（読み仮名）は、**名前に漢字が含まれる場合だけ**ひらがなで書くこと。
  カタカナだけ・ひらがなだけの名前は null にしてよい。
  漢字の読みは本文のルビや文脈から判断し、分からなければ最も一般的な読みでよい。
  例：「月島灯」→ "つきしまあかり"
- summary は**${SUMMARY_MAX_CHARS}字以内**の短い紹介にすること。人物・能力・場所のいずれも同じ。
  詳細は他の項目に分けて書く。
- 各レコードには、本文からそのまま抜き出した短い evidence を必ず付けること。
  evidence は説明や要約ではなく、その名称（人物は本文上の呼称でもよい）を
  含む逐語引用にすること。**名前だけを書いてはならない**（名前を含む一文を写す）。
  人物の evidence は speechEvidence（台詞）とは別に、その人物が出てくる一節を写すこと。
  （世界観だけは例外で、見出しを含まない引用でよい。上の世界観の規則を参照）
- 該当するものが本文になければ、空配列を返すこと。無理に埋めないこと。

【出力形式】
指定されたJSON形式のみを出力してください。`;
}

/**
 * 配列の上限（2026-09-08に足した。実機確認A-18）。
 *
 * **上限が無いと、モデルは同じ語を書き続けて止まらない。** 実測では
 * 18話のうち3話が、3回試して3回とも約304秒で落ちた。中を流して見ると
 * `{"by":"僕","term":"文佳ちゃん"}` を延々と繰り返していた。
 * Ollamaへは `num_predict` を送らない方針（設計書6.58.2）なので、
 * 止めるものが要求のタイムアウト（既定300秒）しか無い。
 * 原稿は壊れないが、待たされたうえにそのチャンクを取りこぼす。
 *
 * **数は「実データで出うる数より少し多い」ところに置く。** 1チャンクは
 * 数千字で、そこに現れる1人ぶんの呼び方が20を超えることはまず無い。
 * 足りなくても次のチャンクで拾い直せるが、上限が無いと止まらない。
 */
const MAX_ALIASES = 20;
const MAX_ADDRESS_TERMS = 20;
/** 関係だけ多めなのは、1人が場面ごとに何人とも結び付くため */
const MAX_RELATIONS = 30;
/** 能力の使い手。別名と同じ数でよい */
const MAX_USER_NAMES = 20;
const MAX_RULES = 20;
/** 1チャンクから取れる、種別ごとのレコードの数 */
const MAX_ENTRIES = 40;
/** 1つの場所の位置関係。1チャンクで1か所が10を超える関係を持つことはまず無い */
const MAX_LOCATION_RELATIONS = 10;

/**
 * Ollamaの構造化出力に渡すJSONスキーマ。
 * これを指定すると形式が強制され、パース失敗がほぼ無くなる。
 *
 * ## 変更履歴（スキーマだけ。プロンプト文は `CHARACTER_EXTRACT_VERSION`）
 * - 2026-09-08: すべての配列に `maxItems` を入れた（繰り返しで止まらなくなるため）。
 *   **版は上げない**——プロンプトの文言は変わっておらず、上げるとキャッシュが
 *   全部無効になって作品全体を再処理させることになる
 */
export const CHARACTER_EXTRACT_SCHEMA = {
  type: "object",
  properties: {
    characters: {
      type: "array",
      maxItems: MAX_ENTRIES,
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          entityType: {
            type: "string",
            enum: ["person", "group", "location", "unknown"],
          },
          aliases: {
            type: "array",
            items: { type: "string" },
            maxItems: MAX_ALIASES,
          },
          isMob: { type: "boolean" },
          reading: { type: ["string", "null"] },
          summary: { type: ["string", "null"], maxLength: SUMMARY_MAX_CHARS },
          gender: { type: ["string", "null"] },
          affiliation: { type: ["string", "null"] },
          role: { type: ["string", "null"] },
          personality: { type: ["string", "null"] },
          appearance: { type: ["string", "null"] },
          // 口調（2026-09-25）。**送る上限は字数の上限より広い**（5.11）——
          // 字数の上限は検算が文の切れ目で守る（`clampSpeechStyle`）
          speechStyle: {
            type: ["string", "null"],
            maxLength: schemaMaxLength(SPEECH_STYLE_MAX_CHARS),
          },
          // 口調の根拠。**台詞の中に実在するかを検算が確かめる**
          speechEvidence: { type: ["string", "null"] },
          firstPerson: { type: ["string", "null"] },
          defaultSecondPerson: { type: ["string", "null"] },
          addressTerms: {
            type: "array",
            maxItems: MAX_ADDRESS_TERMS,
            items: {
              type: "object",
              properties: {
                targetName: { type: "string" },
                term: { type: "string" },
                category: { type: ["string", "null"] },
                context: { type: ["string", "null"] },
                evidence: { type: ["string", "null"] },
              },
              required: ["targetName", "term"],
            },
          },
          relations: {
            type: "array",
            maxItems: MAX_RELATIONS,
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                relation: { type: "string" },
              },
              required: ["name", "relation"],
            },
          },
          evidence: { type: "string", minLength: 1 },
        },
        // role / personality / appearance を必須に入れるのは、
        // 省略可能にすると小さいモデルが黙って落とすため（実データで確認）。
        // null は許すので「読み取れなかった」と明示させる形になる。
        //
        // relations を足したのは同じ理由である（2026-08-15）。
        // 省略可能なうえプロンプトに説明も無かったため、実データでは
        // ほぼ常に空だった。**憑依・入れ替わりのように「名前や外見からは
        // 分からない結びつき」を書ける唯一の欄がここ**で、落とされると
        // その情報はどこにも残らない。空配列は許すので「無かった」とは言える。
        required: [
          "name",
          "entityType",
          "summary",
          "gender",
          "affiliation",
          "role",
          "personality",
          "appearance",
          // 口調も同じ理由で必須にする（null は許す）
          "speechStyle",
          "speechEvidence",
          "relations",
          "evidence",
        ],
        // 必須にしないもの（5.12 で決め、5.13 で一人称を足した。作者の裁定 2026-10-26）：
        // - firstPerson：5.12 で必須にすると一人称は大きく埋まった（捏造0）が、
        //   26b で別名が3回とも減った（5・7・12 → 0・1・2。
        //   `docs/measurements/2026-10-26-character-extract-5.12.md`）。
        //   必須が任意の欄を押し出したとみて外した。書き方の説明は頼み方に残す
        // - aliases・addressTerms：必須に入れても別名は増えず、欄が空で出るだけだった
        //   （2026-09-08 09:40 の実測。増えたのはモデルを大きくしたとき）。
        //   必須を増やすほど小さいモデルは任意の欄を出さなくなる、という同日の記録もある
        // - reading：仮名の名前はコードが名前から埋める（`fillReading`）。必須にすると
        //   漢字の名前に推測の読みが増え、読みの食い違い（たいし／たし）が増える
        // - isMob：null の無い真偽値。必須にすると毎回 true か false を選ばせることになり、
        //   誤った true は人物を一覧の脇へ回す（5.8）。省けば false と同じ
        // - defaultSecondPerson：特定の相手を持たない呼びかけで、出る人物が少ない
      },
    },
    abilities: {
      type: "array",
      maxItems: MAX_ENTRIES,
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          aliases: {
            type: "array",
            items: { type: "string" },
            maxItems: MAX_ALIASES,
          },
          reading: { type: ["string", "null"] },
          summary: { type: ["string", "null"], maxLength: SUMMARY_MAX_CHARS },
          category: { type: ["string", "null"] },
          description: { type: ["string", "null"] },
          cost: { type: ["string", "null"] },
          limitation: { type: ["string", "null"] },
          userNames: {
            type: "array",
            items: { type: "string" },
            maxItems: MAX_USER_NAMES,
          },
          evidence: { type: "string", minLength: 1 },
        },
        required: ["name", "summary", "description", "evidence"],
      },
    },
    organizations: {
      type: "array",
      maxItems: MAX_ENTRIES,
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          aliases: {
            type: "array",
            items: { type: "string" },
            maxItems: MAX_ALIASES,
          },
          reading: { type: ["string", "null"] },
          summary: { type: ["string", "null"], maxLength: SUMMARY_MAX_CHARS },
          parent: { type: ["string", "null"] },
          category: { type: ["string", "null"] },
          description: { type: ["string", "null"] },
          evidence: { type: "string", minLength: 1 },
        },
        required: ["name", "summary", "description", "evidence"],
      },
    },
    locations: {
      type: "array",
      maxItems: MAX_ENTRIES,
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          aliases: {
            type: "array",
            items: { type: "string" },
            maxItems: MAX_ALIASES,
          },
          reading: { type: ["string", "null"] },
          summary: { type: ["string", "null"], maxLength: SUMMARY_MAX_CHARS },
          region: { type: ["string", "null"] },
          description: { type: ["string", "null"] },
          // 位置関係（5.9。設計書6.93.3）。検算は `validateLocationRelations`
          relations: {
            type: "array",
            maxItems: MAX_LOCATION_RELATIONS,
            items: {
              type: "object",
              properties: {
                target: { type: "string" },
                kind: {
                  type: "string",
                  enum: ["within", "adjacent", "direction", "distance"],
                },
                value: { type: ["string", "null"] },
                evidence: { type: "string", minLength: 1 },
              },
              required: ["target", "kind", "evidence"],
            },
          },
          evidence: { type: "string", minLength: 1 },
        },
        // relations を必須にするのは、人物の relations と同じ理由
        // （省略可能にすると小さいモデルが黙って落とす。空配列は許す）
        required: ["name", "summary", "description", "relations", "evidence"],
      },
    },
    worldview: {
      type: "array",
      maxItems: MAX_ENTRIES,
      items: {
        type: "object",
        properties: {
          name: { type: "string", maxLength: 20 },
          category: {
            type: "string",
            enum: [
              "genre",
              "era",
              "rule",
              "society",
              "culture",
              "geography",
              "term",
            ],
          },
          description: { type: ["string", "null"] },
          evidence: { type: "string", minLength: 1 },
        },
        required: ["name", "category", "description", "evidence"],
      },
    },
    abilitySystem: {
      type: "object",
      properties: {
        // 「読み取れない」という答えも受け取りたいので null を許す。
        // required に入れるのは、省略されると総称が永久に埋まらないため。
        abilityTerm: { type: ["string", "null"] },
        description: { type: ["string", "null"] },
        rules: {
          type: "array",
          items: { type: "string" },
          maxItems: MAX_RULES,
        },
      },
      required: ["abilityTerm"],
    },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
  },
  // 省略可能にすると、モデルは面倒な項目を黙って落とす。
  // 空配列・nullで「該当なし」と明示させるため、4種類とも必須にする。
  required: [
    "characters",
    "abilities",
    "organizations",
    "locations",
    "worldview",
    "abilitySystem",
  ],
} as const;

/**
 * 任意の欄が、文法の作りで抜けるサービス（作者の決定 D0124、2026-12-27）。
 *
 * Ollama の中の llama.cpp は、**必須の欄を先に全部書かせ、任意の欄はそのあとに並べた順でしか
 * 書かせない**。任意の `aliases` を飛ばして先の欄を書くと、もう戻れない。測った結果は
 * `docs/measurements/2026-12-27-character-schema-order.md`
 */
const ORDERED_GRAMMAR_PROVIDER = "ollama";

/** Ollama へ渡す人物の形で、必須に足す欄 */
const REQUIRED_FOR_ORDERED_GRAMMAR = ["aliases", "addressTerms"] as const;

/**
 * Ollama へ渡す人物の形で、いちばん後ろへこの順に並べる欄。
 *
 * **必須の呼称を書き終えたすぐ次に、任意の一人称の番が来るようにする。** 前の並びのまま呼称を必須にすると、
 * 一人称は「もう過ぎた欄」になって書かれない（作品4話で、一人称のある人物が3〜5人から2人に減った）
 */
const LAST_FOR_ORDERED_GRAMMAR = ["addressTerms", "firstPerson", "defaultSecondPerson"] as const;

/**
 * Ollama の鍵にだけ付ける印。**Ollama へ渡す形を変えたら、この番号を上げる。**
 *
 * `CHARACTER_EXTRACT_VERSION` を上げないのは、クラウドのAIで抽出した話まで読み直しになり、
 * 作者に料金がかかるため（同じ決定「手元のAIの分だけ読み直す」）
 */
const ORDERED_GRAMMAR_SHAPE = "shape1";

/** そのサービスへ渡すスキーマ。Ollama 以外は `CHARACTER_EXTRACT_SCHEMA` そのもの */
export function characterExtractSchemaFor(providerId: string): object {
  if (providerId !== ORDERED_GRAMMAR_PROVIDER) return CHARACTER_EXTRACT_SCHEMA;
  const { characters } = CHARACTER_EXTRACT_SCHEMA.properties;
  const { addressTerms, firstPerson, defaultSecondPerson, ...others } = characters.items.properties;
  const last = { addressTerms, firstPerson, defaultSecondPerson } satisfies Record<(typeof LAST_FOR_ORDERED_GRAMMAR)[number], unknown>;
  return {
    ...CHARACTER_EXTRACT_SCHEMA,
    properties: {
      ...CHARACTER_EXTRACT_SCHEMA.properties,
      characters: {
        ...characters,
        items: {
          ...characters.items,
          properties: { ...others, ...Object.fromEntries(LAST_FOR_ORDERED_GRAMMAR.map((key) => [key, last[key]])) },
          required: [...characters.items.required, ...REQUIRED_FOR_ORDERED_GRAMMAR],
        },
      },
    },
  };
}

/** 使い回しの鍵に入れる版。Ollama だけ、渡す形の印が付く */
export function characterExtractVersionFor(providerId: string): string {
  return providerId === ORDERED_GRAMMAR_PROVIDER
    ? `${CHARACTER_EXTRACT_VERSION}:${ORDERED_GRAMMAR_SHAPE}`
    : CHARACTER_EXTRACT_VERSION;
}

/** AIから返る抽出結果 */
export interface ExtractedCharacter {
  name: string;
  aliases?: string[];
  entityType?: "person" | "group" | "location" | "unknown";
  isMob?: boolean;
  reading?: string | null;
  summary?: string | null;
  /** 男性／女性は2語に統一される。それ以外は本文の記載に合わせた自由記述 */
  gender?: string | null;
  affiliation?: string | null;
  role?: string | null;
  personality?: string | null;
  appearance?: string | null;
  /** 口調（一人称・語尾・口癖・話し方の特徴）。検算を通ったものだけが残る */
  speechStyle?: string | null;
  /** 口調の根拠になる、その人物の台詞の逐語引用 */
  speechEvidence?: string | null;
  firstPerson?: string | null;
  defaultSecondPerson?: string | null;
  addressTerms?: Array<{
    targetName: string;
    term: string;
    category?: string | null;
    context?: string | null;
    evidence?: string | null;
  }>;
  relations?: Array<{ name: string; relation: string }>;
  evidence?: string | null;
}

/** AIから返る能力 */
export interface ExtractedAbility {
  name: string;
  aliases?: string[];
  reading?: string | null;
  summary?: string | null;
  category?: string | null;
  description?: string | null;
  cost?: string | null;
  limitation?: string | null;
  /** 使い手の人物名。idの解決はコード側で行う */
  userNames?: string[];
  evidence?: string | null;
}

/** AIから返る組織。人物の affiliation に対応する */
export interface ExtractedOrganization {
  name: string;
  aliases?: string[];
  reading?: string | null;
  summary?: string | null;
  /** 上位の組織（「冒険者ギルド」等） */
  parent?: string | null;
  /** 種別（「ギルド」「王国」「部署」等）。作品側の言い方に従う */
  category?: string | null;
  description?: string | null;
  evidence?: string | null;
}

/** AIから返る場所 */
export interface ExtractedLocation {
  name: string;
  aliases?: string[];
  reading?: string | null;
  summary?: string | null;
  /** 上位の地域（「王都リヴェルス」等） */
  region?: string | null;
  description?: string | null;
  /** ほかの場所との位置関係（5.9）。検算を通ったものだけが残る */
  relations?: ExtractedLocationRelation[];
  evidence?: string | null;
}

/** AIから返る位置関係。kind は文字列のまま受け、検算で4種に絞る */
export interface ExtractedLocationRelation {
  target: string;
  kind: string;
  value?: string | null;
  evidence?: string | null;
  /** 検算が本文の位置から決める話数（AIには言わせない） */
  chapters?: number[];
}

/**
 * AIから返る世界観（P-03）。
 *
 * name は本文の語ではなく、こちらが付けさせる短い見出しである
 * （「詠唱の制約」）。そのため**名前が本文に実在するかは確かめられない**。
 * 照合できるのは evidence の逐語一致だけになる。
 */
export interface ExtractedWorldItem {
  name: string;
  category?: string | null;
  description?: string | null;
  evidence?: string | null;
}

/** AIから返る能力体系。総称はジャンルで変わるため本文から推定させる */
export interface ExtractedAbilitySystem {
  abilityTerm?: string | null;
  description?: string | null;
  rules?: string[];
}

export interface CharacterExtractResult {
  characters: ExtractedCharacter[];
  abilities?: ExtractedAbility[];
  organizations?: ExtractedOrganization[];
  locations?: ExtractedLocation[];
  worldview?: ExtractedWorldItem[];
  abilitySystem?: ExtractedAbilitySystem;
  confidence?: string;
}
