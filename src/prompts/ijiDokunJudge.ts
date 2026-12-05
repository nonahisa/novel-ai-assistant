import type { IjiDokunGroup } from "../core/ijiDokunTable";

/**
 * P-55 異字同訓の使い分けの判断（設計書6.9.4）。
 *
 * 1段目（`core/ijiDokunScan.ts`）が拾った文と、その組の使い分けの要点だけを渡し、
 * 「この文脈で使い分け例が示す字はどれか」を訊く。**本文全体は送らない。**
 *
 * ## 答えは字1字だけ
 *
 * 理由の文は書かせない。指摘の文（要点・出典）は**コードが表から組み立てる**
 * ——AI に理由を書かせると、報告が言っていないことを出典つきで出すことになる
 * （利用の条件「国が勧めているように見せない」に触れる）。
 *
 * ## 「そのまま」を本当の選択肢として置く
 *
 * 字だけを選ばせると、迷ったときにどれかの字を選ぶしかなくなり、作者の
 * 書き分けを「直すもの」に変えてしまう（P-33 の「揃えない」と同じ考え）。
 * 「そのまま」は検算で指摘にしない（`core/ijiDokunValidation.ts`）。
 *
 * ## 出力例は本文に出ない番号と字
 *
 * 出力例がそのまま返ってくる前提で書く（CLAUDE.md の失敗3）。番号 0 は
 * 問いに使わず、字「字」はどの組にも無いので、そのまま返っても検算が捨てる。
 *
 * プロンプトを変更したら version を上げること。**表（`core/ijiDokunTable.ts`）の
 * 要点を直したときも上げる**——要点はこの文面に入る。
 */
/**
 * 変更履歴
 * - 1.0: 初版
 */
export const IJI_DOKUN_JUDGE_VERSION = "1.0";

/** 判断であって創作ではない。揺らす理由がない */
export const IJI_DOKUN_JUDGE_TEMPERATURE = 0.0;

/** 1回に送る問いの数。1問は100字ほどなので、小さいモデルでも収まる */
export const IJI_DOKUN_BATCH_SIZE = 20;

/** 「いまの字のままでよい・決められない」の答え */
export const IJI_DOKUN_KEEP = "そのまま";

/**
 * 出力例。**問いには使わない番号（0）と、どの組にも無い字**にしてある。
 * 検算のテストがこの文字列を JSON として読み、捨てられることを確かめる
 */
export const IJI_DOKUN_JUDGE_EXAMPLE =
  '{"answers":[{"id":0,"kanji":"字","quote":"文のとおりに書き写した語"}]}';

export const IJI_DOKUN_JUDGE_SYSTEM_PROMPT = `あなたは日本語の小説の表記を確かめる校正アシスタントです。
同じ訓で字の違う漢字（異字同訓）の使い分けだけを見ます。文の書き換えや言い換えはしません。

出力は指定されたJSON形式のみとし、前置き・後書き・説明文・
マークダウンのコードフェンスを一切含めないこと。`;

export interface IjiDokunQuestion {
  /** 1始まりの番号（答えの id と照らす） */
  id: number;
  sentence: string;
  target: string;
  kanji: string;
  group: IjiDokunGroup;
  /**
   * 文の中の語の位置。**同じ語が1文に2度あるとき、どちらを訊くかをこれで決める**
   * （省くと1つ目に印を付ける）
   */
  sentenceOffset?: number;
}

/** 文の中の語に印を付ける。位置が合わなければ1つ目に付ける */
function markTarget(sentence: string, target: string, offset?: number): string {
  const at =
    offset !== undefined && sentence.startsWith(target, offset)
      ? offset
      : sentence.indexOf(target);
  if (at < 0) return sentence;
  return `${sentence.slice(0, at)}【${target}】${sentence.slice(at + target.length)}`;
}

function questionText(question: IjiDokunQuestion): string {
  const current = question.group.members.find((m) => m.kanji === question.kanji);
  const choices = question.group.members
    .map((member) => `- ${member.kanji}（${member.label}）：${member.point}`)
    .join("\n");
  return [
    `【問い${question.id}】`,
    `文：${markTarget(question.sentence, question.target, question.sentenceOffset)}`,
    `いまの字：${question.kanji}（${current?.label ?? question.target}）`,
    `使い分けの目安（${question.group.reading}）：`,
    choices,
  ].join("\n");
}

export function buildIjiDokunJudgePrompt(input: {
  questions: readonly IjiDokunQuestion[];
}): string {
  return `次の文の【】の語は、同じ訓で字の違う漢字のどれかで書かれています。
問いごとに、文の意味から見て、使い分けの目安が示す字はどれかを答えてください。

- kanji には、その問いの目安に並んだ字を1字だけ書く
- いまの字のままでよいときは、kanji に「${IJI_DOKUN_KEEP}」と書く
- 目安だけでは決められないとき、比喩・言葉遊び・人物の口癖などで作者がわざと書き分けていそうなときも「${IJI_DOKUN_KEEP}」
- quote には、文の中の【】の語を前後の数文字ごと、文のとおりに書き写す（【】は付けない）
- 答えるのは、いまの字と違う字を選んだ問いだけでよい

${input.questions.map(questionText).join("\n\n")}

出力形式（id は問いの番号）：
${IJI_DOKUN_JUDGE_EXAMPLE}`;
}

/**
 * スキーマ。字は**送る問いに出る字と「そのまま」だけ**に縛る（組ごとの照合は検算）。
 */
export function buildIjiDokunJudgeSchema(
  questions: readonly IjiDokunQuestion[]
): object {
  const kanji = new Set<string>();
  for (const question of questions) {
    for (const member of question.group.members) kanji.add(member.kanji);
  }
  return {
    type: "object",
    properties: {
      answers: {
        type: "array",
        maxItems: questions.length,
        items: {
          type: "object",
          properties: {
            id: { type: "integer" },
            kanji: { type: "string", enum: [...kanji, IJI_DOKUN_KEEP] },
            quote: { type: "string" },
          },
          required: ["id", "kanji", "quote"],
        },
      },
    },
    required: ["answers"],
  };
}
