import type { MentionExcerpt } from "../core/mentionExcerpts";
import type { SettingsKind } from "../core/settingsSummary";
import type { SettingsTarget } from "./settingsChat";
import type { CustomFieldDefinition } from "../models/customField";
import { SUMMARY_MAX_CHARS, schemaMaxLength } from "../core/summaryLimit";
import {
  SPEECH_STYLE_ASPECTS,
  SPEECH_STYLE_MAX_CHARS,
} from "../core/speechStyle";
import type { EnrichForeignNarrator, ForeignNarratorNote } from "../core/sceneNarrators";
import { foreignNarratorSentences } from "./characterExtract";

/**
 * P-20 設定項目の充実
 *
 * 相談（P-18 `settingsChat.ts`）が「文章のメモを書く」のに対し、こちらは
 * **設定資料の各項目に入れる値そのもの**を提案させる。
 * パネルのAI機能はこの2つだけで、両方とも同じ本文の抜粋を材料にする。
 *
 * 提案は自動では反映しない。項目ごとに現在の値と並べて見せ、
 * 作者が選んだものだけを書き込む。
 *
 * ただし**反映しても作者が確定させた記述としては扱わない**
 * （`EditOptions.authorConfirmed`）。中身はAIが書いたものなので、
 * 以後の抽出で更新されてよい。
 *
 * プロンプトを変更したら version を上げること。
 *
 * ## 変更履歴
 *
 * - 2.4 送るスキーマの長さの上限を、字数の上限の1.5倍にした（作者の裁定
 *   2026-10-17。`enrichSchemaMaxLength`）。上限ちょうどだと Ollama が語の途中で
 *   書くのを止め、口調の案が「…語尾が幼」で切れていた。頼みの本文は 2.3 と同じ
 * - 2.3留意点があるときは、【現在の設定】へ人物の**変化の記録を渡さない**
 *   （作者の裁定 2026-10-15 の6。`enrichOmitsChanges`）。あわせて、その回は
 *   紹介の説明から関与度の一文を外し、【書き方】の変化の段落も送らない——
 *   渡していない変化について書けと頼むことになり、26b は「（高）」だけを
 *   紹介の末尾に写して返した。留意点が無い回の送る本文は 2.2 と同じ
 * - 2.2 対象が作品の語り手（主人公）のとき、主人公でない語り手の場面が入る
 *   抜粋の頭に断り（抽出 5.10 と同じ文）を置く（作者の裁定 2026-10-10。
 *   設計書6.5.12）。そういう抜粋が無ければ 2.1 と同じ文
 * - 2.1 人物の提案する項目に口調（speechStyle）を足した（設計書6.5.11）
 * - 2.0 「AIで再読込」へ（設計書6.31）。作者の**留意点**を受け取り、
 *   混入と判断した記述を `misattributed` として分けて返させる。
 *   留意点が空なら、従来（1.1）と同じ「項目の充実」として動く
 * - 1.1 変化の関与度を紹介へどこまで書くかを指示
 */
export const SETTINGS_ENRICH_VERSION = "2.4";

/**
 * 製品がこのプロンプトを送るときの温度。項目の提案は設定として書くので、
 * 相談（0.5）より控えめにする。
 *
 * **ここに1つだけ置く**（2026-10-01）。画面（`settingsPanel.ts`）と MCP の
 * `settingsEnrich` が同じ値を引く——それまでは画面の中に 0.3 と直に書かれて
 * いて、外から測ると別の温度で回る写しができるところだった（設計書6.87.16）。
 * 値は変えていないので、プロンプトの版は上げない。
 */
export const SETTINGS_ENRICH_TEMPERATURE = 0.3;

/**
 * はじいた記述の置き場所。
 *
 * スキーマの項目名と、応答を読むときの鍵を1か所に持つ。
 * 文字列を2か所に書くと、片方を直したときにもう片方が黙って外れる。
 */
export const MISATTRIBUTED_KEY = "misattributed";

export interface EnrichableField {
  key: string;
  label: string;
  /** AIへ何を書くべきか伝える説明 */
  hint: string;
  /** 文字数の上限。コード側でも切り詰める */
  maxChars?: number;
  /** 長文になる項目か。画面の入力欄の高さに使う */
  multiline?: boolean;
  /** 作者が足した項目か。値の置き場所が `customFields` になる */
  custom?: boolean;
}

/**
 * 留意点があるか（2.3。作者の裁定 2026-10-15 の6）。あれば、人物の変化の記録を
 * 【現在の設定】へ渡さず（`describeEnrichTarget`）、変化について書く指示も送らない。
 *
 * **判定はここ1か所**——材料を組む側（core）と頼みを組む側（ここ）で別々に
 * 判定すると、変化を渡していないのに「変化を書き添えて」と頼む回ができる。
 */
export function enrichOmitsChanges(notes: string | undefined): boolean {
  return Boolean(notes?.trim());
}

/** 人物の紹介の説明（前半）。留意点のある回はこれだけを送る */
const CHARACTER_SUMMARY_HINT_BASE =
  "その人物が何者かが一目で分かる紹介。まず役割と立場を書く。";
/** 人物の紹介の説明（後半）。変化の記録を渡す回だけ */
const CHARACTER_SUMMARY_HINT_CHANGES =
  "現在の設定に［関与度 ◯（高）］と付いた変化があれば、" +
  "「第7話から課長」のように、その変化も書き添える。" +
  "（中）は字数が余ったときだけ、（低）は書かない";

/** 種別ごとに、AIへ提案させる項目 */
export const ENRICHABLE_FIELDS: Record<SettingsKind, EnrichableField[]> = {
  character: [
    {
      key: "gender",
      label: "性別",
      hint:
        "本文から確認できる場合のみ。男性なら「男性」、女性なら「女性」と書く" +
        "（本文が「男」「少年」でもこの2語に揃える）。" +
        "どちらでもない場合だけ本文の記載に合わせる。" +
        "名前の響きや一人称から推測してはならない。根拠が無ければ null",
    },
    {
      key: "summary",
      label: "紹介",
      hint: CHARACTER_SUMMARY_HINT_BASE + CHARACTER_SUMMARY_HINT_CHANGES,
      maxChars: SUMMARY_MAX_CHARS,
    },
    {
      key: "affiliation",
      label: "所属",
      hint: "所属する組織・部署。本文の表記のまま。組織に属さないなら null",
    },
    {
      key: "role",
      label: "役割",
      hint: "肩書き・職業・立場",
    },
    {
      key: "personality",
      label: "性格",
      hint:
        "**この項目だけは本文の言動からの推論を認める**（小説では性格は明記されず、" +
        "行動と台詞で示されるため）。ただし必ず「どう振る舞ったか」を添えること" +
        "（良い例：命令口調で指示を出し、部下の反論を最後まで聞かない／" +
        "悪い例：傲慢）。名前・性別・ジャンルから推論してはならない。" +
        "複数の面があれば併記する",
      multiline: true,
    },
    /*
      **口調**（2.1、2026-09-26。設計書6.5.11 の「人物に「口調」の欄を足した」）。
      抽出（P-04a 5.6）と同じ言葉の並び（`SPEECH_STYLE_ASPECTS`）から説明を組み、
      上限も同じにする。**例の文は載せない**——例の口癖が別の人物の口調に
      混ざって返ってきた（抽出の実測）。並びがそのまま返ってきたものは、
      受け取る側（`isSpeechStyleEcho`）で落とす
    */
    {
      key: "speechStyle",
      label: "口調",
      hint:
        `その人物の台詞に表れる話し方。${SPEECH_STYLE_ASPECTS.join("、")}など、` +
        "**台詞から実際に読み取れる特徴**を短く書く。" +
        "地の文の描写（「ぶっきらぼうに言った」）からは書かない。" +
        "台詞が無い・特徴が読み取れないなら null",
      maxChars: SPEECH_STYLE_MAX_CHARS,
    },
    {
      key: "appearance",
      label: "外見",
      hint: "髪・目・背丈・服装・持ち物など、外見に関する記述をまとめる",
      multiline: true,
    },
  ],
  ability: [
    { key: "summary", label: "紹介", hint: "どんな能力かが一目で分かる説明", maxChars: SUMMARY_MAX_CHARS },
    { key: "category", label: "分類", hint: "作品側の分類語をそのまま使う" },
    {
      key: "description",
      label: "説明",
      hint: "何ができるのか。効果と使い方",
      multiline: true,
    },
    { key: "cost", label: "代償", hint: "発動に必要な代償", multiline: true },
    { key: "limitation", label: "制約", hint: "使えない条件", multiline: true },
  ],
  organization: [
    {
      key: "summary",
      label: "紹介",
      hint: "どんな組織かが一目で分かる説明",
      maxChars: SUMMARY_MAX_CHARS,
    },
    {
      key: "category",
      label: "種別",
      hint: "ギルド・国家・部署・商会など。作品側の言い方をそのまま使う",
    },
    {
      key: "parent",
      label: "上位組織",
      hint:
        "この組織が属する上位の組織（「生活保護課」に対する「冒険者ギルド」）。" +
        "読み取れないなら null",
    },
    {
      key: "description",
      label: "説明",
      hint: "何をする組織か。役割・規模・立場",
      multiline: true,
    },
  ],
  location: [
    { key: "summary", label: "紹介", hint: "どんな場所かが一目で分かる説明", maxChars: SUMMARY_MAX_CHARS },
    { key: "region", label: "地域", hint: "上位の地域・都市。読み取れないなら null" },
    {
      key: "description",
      label: "説明",
      hint: "どんな場所か。役割・雰囲気・特徴",
      multiline: true,
    },
  ],
  // 世界観は見出しと中身しかない。分類は7種のどれかで、
  // AIに文字列で選ばせると訳語がぶれる（作者が選択肢から選べば済む）
  world: [
    {
      key: "description",
      label: "内容",
      hint:
        "この見出しについて本文から読み取れること。" +
        "**その世界がどうなっているか**を書く。物語の出来事は書かない" +
        "（「城が燃えた」は出来事、「城は木造で燃えやすい」が世界観）",
      multiline: true,
    },
  ],
};

/**
 * その種別で提案させる項目。作者が足した項目は末尾に付ける。
 *
 * 追加項目は人物にだけ付く。能力・場所にも同じ仕組みを広げる前に、
 * 人物で使ってみて要否を確かめる。
 */
export function enrichableFields(
  kind: SettingsKind,
  customFields: CustomFieldDefinition[] = []
): EnrichableField[] {
  if (kind !== "character" || customFields.length === 0) {
    return ENRICHABLE_FIELDS[kind];
  }
  return [
    ...ENRICHABLE_FIELDS[kind],
    ...customFields.map((field) => ({
      key: field.key,
      label: field.label,
      // 説明が無い項目は、見出しから察してもらうしかない。
      // ここで「〜だろう」と補うと、AIが推測で埋める口実になる
      hint: field.hint || `${field.label}として本文から読み取れること`,
      multiline: field.multiline,
      custom: true,
    })),
  ];
}

/**
 * スキーマに書く長さの上限（2.4。作者の裁定 2026-10-17）。**字数の上限そのもの
 * より広くする。**
 *
 * Ollama はスキーマの maxLength に届いたところで書くのを止める。上限ちょうどに
 * すると、口調の案が「…語尾が幼」のように語の途中で切れ（e4b・26b で7人中2件）、
 * 句読点まで戻すコードの切り詰め（`clampEnrichField`）が働く余地が無かった。
 * 頼みの「◯字以内」はそのまま残し、超えた分はコードが文の切れ目まで戻す
 * （CLAUDE.md 規則3：字数はコード側で検証する）
 *
 * 本体は `core/summaryLimit.ts` の `schemaMaxLength`。抽出（P-04a 5.11）も同じ
 * 広げ方を使うので、両方のプロンプトが core から取る（こちらから抽出の
 * プロンプトを import しているため、逆向きに取ると循環する）
 */
export function enrichSchemaMaxLength(maxChars: number): number {
  return schemaMaxLength(maxChars);
}

/** その種別のJSONスキーマ。全項目を必須にして、面倒な項目を落とさせない */
export function buildEnrichSchema(
  kind: SettingsKind,
  customFields: CustomFieldDefinition[] = []
): object {
  const fields = enrichableFields(kind, customFields);
  const properties: Record<string, unknown> = {};
  for (const field of fields) {
    properties[field.key] = field.maxChars
      ? { type: ["string", "null"], maxLength: enrichSchemaMaxLength(field.maxChars) }
      : { type: ["string", "null"] };
  }
  // **留意点が無いときも置く。** 空配列が返るだけで害は無い。
  // 逆に、指示のあるときだけ項目を出し入れすると、
  // モデルによっては「知らない項目」として黙って落とす
  properties[MISATTRIBUTED_KEY] = {
    type: "array",
    items: {
      type: "object",
      properties: {
        belongsTo: { type: "string" },
        field: { type: "string" },
        value: { type: "string" },
        evidence: { type: "string" },
      },
      // 4つとも欠かせない。誰のものか・どの項目か・何を・どこに書いてあるか、
      // どれか1つでも欠けると作者は行き先を決められない
      required: ["belongsTo", "field", "value", "evidence"],
    },
  };
  return {
    type: "object",
    properties,
    required: [...fields.map((field) => field.key), MISATTRIBUTED_KEY],
  };
}

export interface EnrichInput {
  workTitle: string;
  kind: SettingsKind;
  target: SettingsTarget;
  excerpts: MentionExcerpt[];
  /** 作者が足した項目。人物のときだけ効く */
  customFields?: CustomFieldDefinition[];
  /**
   * 作者の留意点（設計書6.31.1）。自由記載で、原文のまま渡す。
   *
   * 空なら従来の「項目の充実」と同じ動きになる。
   * 言い換えると内容が変わるので、**要約も整形もしない。**
   */
  notes?: string;
  /**
   * 主人公でない語り手の場面の断り（2.2。設計書6.5.12）。再読込の対象が
   * 作品の語り手（主人公）で、抜粋のどれかにそういう場面が入るときだけ渡す。
   * `excerptForms` は `excerpts` と同じ順で、その抜粋に入っている主人公でない
   * 場面の一人称（無ければ空）。作者の「地の文の語り手」の印で決まった場面が
   * あるときは、抜粋ごとの断り（`excerptNotes`）を使う（設計書6.5.9）。
   * 印の無い作品では無く、文は1文字も変わらない
   */
  foreignNarrator?: EnrichForeignNarrator | null;
}

export function buildEnrichPrompt(input: EnrichInput): string {
  const notes = input.notes?.trim();
  const omitChanges = enrichOmitsChanges(notes);
  const fields = enrichableFields(input.kind, input.customFields).map((field) =>
    omitChanges && input.kind === "character" && field.key === "summary"
      ? { ...field, hint: CHARACTER_SUMMARY_HINT_BASE }
      : field
  );

  return `小説「${input.workTitle}」の${input.target.kindLabel}「${
    input.target.name
  }」について、設定資料の各項目に入れる内容を提案してください。
${notes ? formatNotes(notes, input.target.kindLabel) : ""}

【現在の設定】
${input.target.currentSettings}

【本文の抜粋】（この${input.target.kindLabel}が登場する場面）
${formatExcerpts(input.excerpts, input.foreignNarrator ?? null)}

【提案する項目】
${fields
  .map(
    (field) =>
      `- ${field.key}（${field.label}）: ${field.hint}` +
      (field.maxChars ? `。**${field.maxChars}字以内**` : "")
  )
  .join("\n")}

【書き方】
- **本文の抜粋から読み取れることだけ**を書いてください。
  読み取れない項目は null にしてください。推測で埋めないでください。
  （personality だけは例外です。上の説明に従ってください）
- **「記述なし」「不明」のような文言を値として書かないでください。**
  読み取れないときは null にしてください。そう書かれると、
  設定資料にその文言がそのまま載ってしまいます。
${omitChanges ? "" : CHANGES_GUIDANCE}- 現在の設定に値がある項目も、本文からより詳しく書ける場合は提案してください。
  作者が現在の値と見比べて選ぶので、遠慮せず具体的に書いてください。
- 「〜だろう」「〜と思われる」と書きたくなる内容は null にしてください。
  それは事実ではなく解釈です。
- 各項目は設定資料に載る文章です。「〜が読み取れる」のような
  分析口調ではなく、「冷静沈着で現実主義」のように設定として書いてください。
- ${MISATTRIBUTED_KEY} には、**この${
    input.target.kindLabel
  }のものではないと判断した記述**を並べてください。
  1件ごとに、belongsTo（本文で使われている呼び名）・field（上の項目名のどれか）・
  value（その項目に入る値）・evidence（本文の抜粋からの逐語引用）を入れてください。
  evidence は抜粋から**一字一句そのまま**写してください（言い換えると照合できません）。
  はじいた記述が無ければ、空の配列 [] にしてください。
- 前置き・後書きは不要です。指定されたJSON形式のみを出力してください。`;
}

/**
 * 【書き方】の変化の段落。変化の記録を渡す回（留意点が無い回）だけ送る（2.3）。
 * 末尾の改行まで含めて丸ごと出し入れする——留意点の無い回の送る本文を、
 * 2.2 と1文字も変えないため
 */
const CHANGES_GUIDANCE = `- 現在の設定に**変化**が並んでいることがあります（「黒髪（第1〜3話）→ 銀髪（第7話）
  ［関与度 30（低）］」の形）。これは作中でその人物が変わった記録で、
  **数字が大きいほど物語の筋に関わります。**
  紹介（summary）には**（高）だけ**を書き添えてください。（中）は字数が余ったときだけ、
  （低）は書かないでください。**［関与度 …］という表記そのものは、値に書かないでください。**
  それは材料に付けた印であって、設定資料に載る文章ではありません。
`;

/**
 * 作者の留意点を指示へ差し込む（設計書6.31.1）。
 *
 * 発端は実データでの混同——アジャーノの紹介に皇子の場面が入っていた。
 * **原文のまま渡す。** 「他の登場人物〇〇の情報が混入しています」という
 * 一文の〇〇こそが手掛かりで、こちらで言い換えると失われる。
 */
function formatNotes(notes: string, kindLabel: string): string {
  return `
【作者からの留意点】
${notes}

この記録には**別の登場人物の情報が混入している可能性**があります。
上の留意点に従い、**この${kindLabel}のものと確信できる記述だけ**で各項目を書いてください。
**混入と判断した内容は、項目には入れず ${MISATTRIBUTED_KEY} に分けて**返してください。
捨てずに分けることが目的です。誰のものか（本文で使われている呼び名）・
どの項目の値か・根拠（本文からの逐語引用）を必ず添えてください。
`;
}

function formatExcerpts(
  excerpts: MentionExcerpt[],
  foreign: EnrichInput["foreignNarrator"]
): string {
  if (excerpts.length === 0) {
    return "（本文中に該当する場面が見つかりませんでした）";
  }
  return excerpts
    .map((excerpt, index) => {
      const notice = foreignExcerptNotice(foreign ?? null, index);
      return `--- ${excerpt.label} ---\n${notice}${excerpt.text}`;
    })
    .join("\n\n");
}

/**
 * 主人公でない語り手の場面が入る抜粋の頭に置く断り（2.2）。
 * **本文の中には印を挿さない**——はじいた記述の根拠（evidence）は抜粋と
 * 逐語で照合するので、本文に混ぜると照合が狂う。見出しの直後に1行で置き、
 * 文は抽出と同じもの（`foreignNarratorSentences`）を使う
 */
function foreignExcerptNotice(
  foreign: NonNullable<EnrichInput["foreignNarrator"]> | null,
  index: number
): string {
  if (!foreign) return "";
  const forms = foreign.excerptForms[index] ?? [];
  if (forms.length === 0) return "";
  const note: ForeignNarratorNote = foreign.excerptNotes?.[index] ?? {
    ...foreign.note,
    forms: foreign.note.forms.filter((form) => forms.includes(form.firstPerson)),
  };
  if (note.forms.length === 0) return "";
  return `［注意：この抜粋には、地の文の語り手が${note.narratorName}でない場面があります。${foreignNarratorSentences(
    note
  ).join("")}］\n`;
}
