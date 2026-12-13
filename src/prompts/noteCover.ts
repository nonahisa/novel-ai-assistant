import {
  NOTE_COVER_PATTERNS,
  NOTE_COVER_PLACEMENTS,
  type NoteCoverPattern,
  type NoteCoverPlacement,
} from "../core/noteCover";

/**
 * P-56 note の扉絵の配色（設計書6.122。作者の答え 2026-12-12〜13「案3」の案1）
 *
 * ## 何を頼み、何を頼まないか
 *
 * - **頼む**：背景・差し色・題字の色（#RRGGBB）と、製品が描ける図案の鍵・題字の置き場の鍵を1つずつ
 * - **頼まない**：絵・写真・文字の中身。絵は製品が canvas で描き、題字は記事の題をそのまま重ねる
 * - **送るのは記事の題と、作者が窓に打った雰囲気の語だけ。** 本文は送らない
 *
 * ## 鍵は一覧から選ばせ、意味を添える
 *
 * 鍵だけを並べると、AI は一覧に無い鍵（"floral" など）を作る。鍵ごとに見た目を一言添え、
 * スキーマの enum でも縛る。それでも外れた答えはコード（`core/noteCover.ts` の
 * `checkNoteCoverDesign`）が既定へ落とす。
 *
 * ## 例の値は使わない色にする
 *
 * 例を書くと、そのまま返ってくる（CLAUDE.md「繰り返し起きた失敗」3）。例は形だけを示し、
 * 色は「#RRGGBB の形」と言葉で言う。
 *
 * プロンプトを変更したら version を上げること。
 */
/**
 * 変更履歴（要点だけ。詳しくはプロンプト設計書 P-56）
 * - 1.0: 初版（1.20.0）。実データでは未確認
 */
export const NOTE_COVER_VERSION = "1.0";

/** 図案の鍵ごとの見た目（プロンプトにだけ使う。鍵の一覧は core が持つ） */
const PATTERN_HINTS: Record<NoteCoverPattern, string> = {
  plain: "無地。背景の色だけ",
  gradient: "背景の色から差し色へ、斜めに移るグラデーション",
  stripes: "差し色の細い斜線を薄く敷く",
  dots: "差し色の小さな点を薄く並べる",
  waves: "差し色の波線を薄く重ねる",
};

/** 置き場の鍵ごとの位置 */
const PLACEMENT_HINTS: Record<NoteCoverPlacement, string> = {
  center: "中央",
  bottomLeft: "左下",
  topLeft: "左上",
  bottomRight: "右下",
};

export const NOTE_COVER_SYSTEM_PROMPT = `あなたは、ブログ記事の見出し画像の配色を決める装置です。絵は描きません。

【絶対に守る原則】
1. **色は3つとも # に続く16進6桁（#RRGGBB の形）で答えること。** 色の名前や rgb() の形にしないこと。
2. **図案と置き場は、指定された鍵の一覧から1つずつ選ぶこと。** 一覧に無い鍵を作らないこと。
3. **題字の色は、背景の色の上ではっきり読める色にすること。** 背景と近い明るさの色にしないこと。
4. 出力は指定されたJSON形式のみとし、前置き・後書き・説明文・マークダウンのコードフェンスを一切含めないこと。`;

export interface NoteCoverPromptInput {
  /** 記事の題（`core/noteCover.ts` の `noteCoverTitle` で整えたもの） */
  readonly title: string;
  /** 作者が窓に打った雰囲気の語（`noteCoverMood` で整えたもの。空なら題だけで決めさせる） */
  readonly mood: string;
}

export function buildNoteCoverPrompt(input: NoteCoverPromptInput): string {
  const patterns = NOTE_COVER_PATTERNS.map((key) => `- ${key}：${PATTERN_HINTS[key]}`).join("\n");
  const placements = NOTE_COVER_PLACEMENTS.map((key) => `- ${key}：${PLACEMENT_HINTS[key]}`).join("\n");
  const mood = input.mood
    ? `【雰囲気】${input.mood}`
    : "【雰囲気】指定なし（記事の題から考えてください）";
  return `次の記事の見出し画像（横長、1280×670）の配色と図案と題字の置き場を決めてください。
見出し画像には、記事の題を題字として大きく重ねます。

【記事の題】${input.title}
${mood}

【答え方】
- background：背景の色
- accent：差し色（図案の線・点・波と、グラデーションの行き先に使う）
- text：題字の色
- pattern：図案の鍵（下の一覧から1つ）
- placement：題字の置き場の鍵（下の一覧から1つ）

【図案の鍵】
${patterns}

【置き場の鍵】
${placements}`;
}

/**
 * 受け取る形。図案と置き場は enum で縛る（外れた答えはコードが既定へ落とす）。
 * 欄の名前は英語にする（日本語の欄名は、中身としてその語が返ってくる）
 */
export const NOTE_COVER_SCHEMA = {
  type: "object",
  properties: {
    background: { type: "string" },
    accent: { type: "string" },
    text: { type: "string" },
    pattern: { type: "string", enum: [...NOTE_COVER_PATTERNS] },
    placement: { type: "string", enum: [...NOTE_COVER_PLACEMENTS] },
  },
  required: ["background", "accent", "text", "pattern", "placement"],
} as const;
