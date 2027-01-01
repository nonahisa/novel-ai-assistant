import * as vscode from "vscode";
import type { LearningState } from "../core/imeWorkLearning";

/**
 * **学習した文字変換の同期の窓**（設計書5.5.23）。文と並びは、作者が選んだ見本（D0333）と、モバイル版の
 * `src/app/learningDialog.ts` と同じ。違うのは「この端末」を「このパソコン」と言う所と、サインインの案内だけ
 */
const DETAILS = [
  ["GitHub に記録されるもの", "読みと、選択した表記（「かざみ」→「風見」など）。削除した語も、削除の記録として残ります", "操作の種類（選択・取り消し・登録・登録の解除）", "日付。送信した時刻も、原稿と同じく GitHub に残ります", "端末・作品・記録の番号と、行数。番号から、ほかの作品を含めた学習の件数が推測できます"],
  ["GitHub に記録されないもの", "句読点・カギかっこ・！？・改行を含むもの、読みが17字以上のもの", "ほかの作品やアプリで学習した内容", "Rittoku IME の設定の［辞書］に登録した語", "端末の名前"],
  ["注意事項", "作品を公開したり、ほかの人を招待したりすると、その人も閲覧できます。次回の同期で確認し、記録を停止してお知らせします", "削除しても、GitHub の変更履歴と、同期済みの端末には残ります"],
] as const;

const ONLY_HERE = "学習した文字変換は、このパソコンだけで使用します。";

/** `local`：GitHub と同期していない作品。`sign_in`：VS Code が GitHub にサインインしていない */
export type LearningStatus = LearningState | "local" | "sign_in";

/** 同期していない訳 */
const REASONS: Record<Exclude<LearningStatus, "private">, string> = {
  shared: `この作品の GitHub は、ほかの人も閲覧できます。${ONLY_HERE}`,
  public: `この作品の GitHub は公開されています。${ONLY_HERE}`,
  editor_copy: `編集部へ渡した作品です。${ONLY_HERE}`,
  local: `この作品は GitHub と同期していません。${ONLY_HERE}`,
  no_uid: "Rittoku IME との連動を有効にし、この作品を開いてから、もう一度お試しください。",
  unknown: "GitHub の公開範囲を確認できませんでした。通信できる状態で、もう一度お試しください。",
  sign_in: `VS Code で GitHub にサインインしていないため、公開範囲を確認できません。${ONLY_HERE}`,
};

const DETAIL_BUTTON = "記録される内容と注意事項";

/** 窓を出し、押したボタンの字を返す。閉じたら（Esc も）`close` */
async function ask(message: string, detail: string, buttons: readonly string[], close: string, warn = false): Promise<string> {
  const items: vscode.MessageItem[] = [...buttons.map((title) => ({ title })), { title: close, isCloseAffordance: true }];
  const picked = warn
    ? await vscode.window.showWarningMessage(message, { modal: true, detail }, ...items)
    : await vscode.window.showInformationMessage(message, { modal: true, detail }, ...items);
  return picked?.title ?? close;
}

async function showDetails(): Promise<void> {
  const text = DETAILS.map(([title, ...lines]) => `${title}\n${lines.map((line) => `・${line}`).join("\n")}`).join("\n\n");
  await ask(DETAIL_BUTTON, text, [], "戻る");
}

/** 同期するか。［あとで］・Esc は false */
export async function askLearningSync(): Promise<boolean> {
  for (;;) {
    const answer = await ask(
      "学習した文字変換を、パソコンとスマホで同期しますか",
      "執筆中に学習した文字変換を、原稿と一緒に、その作品の GitHub に記録します。未公開の人物名や、短い台詞が含まれることがあります。\n\n" +
        "対象は、あなただけが閲覧できる非公開の作品に限ります。",
      ["同期する", DETAIL_BUTTON],
      "あとで"
    );
    if (answer !== DETAIL_BUTTON) return answer === "同期する";
    await showDetails();
  }
}

/** GitHub の記録を消すかの問い。どこから来たか */
export type RemovalReason = "asked" | "stopped" | "shared" | "public";
const REMOVAL: Record<RemovalReason, readonly [string, string]> = {
  asked: ["GitHub の記録を削除しますか", "この作品の GitHub から、学習した文字変換の記録を削除します。このパソコンでの同期も、すべての作品で停止します。"],
  stopped: ["GitHub の記録も削除しますか", "同期を停止しました。この作品の GitHub には、これまでの記録が残っています。"],
  shared: ["ほかの人も、学習した文字変換の記録を閲覧できます", "この作品の GitHub を、ほかの人も閲覧できるようになりました。新しい記録は停止しています。これまでの記録を削除しますか。"],
  public: ["学習した文字変換の記録が公開されています", "この作品の GitHub が公開されました。新しい記録は停止しています。これまでの記録を削除しますか。"],
};
const REMOVAL_NOTE = "削除しても、GitHub の変更履歴と、同期済みの端末には残ります。ほかの端末で同期を続けていると、もう一度記録されることがあります。";

/** Esc は、消さない側 */
export async function askLearningRemoval(titles: readonly string[], reason: RemovalReason): Promise<boolean> {
  const [heading, text] = REMOVAL[reason];
  const detail = [titles.map((title) => `「${title}」`).join(""), text, REMOVAL_NOTE].join("\n\n");
  return (await ask(heading, detail, ["削除する"], reason === "asked" ? "やめる" : "残す", true)) === "削除する";
}

/** 入のときの窓。`recorded` は、この作品の GitHub に記録が在るか（在るときだけ削除のボタンを出す） */
export async function showLearningStatus(
  title: string,
  status: LearningStatus,
  recorded: boolean
): Promise<"stop" | "remove" | "sign_in" | undefined> {
  const answers = { 同期の停止: "stop", "GitHub の記録の削除": "remove", "GitHub にサインイン": "sign_in" } as const;
  const state = status === "private" ? `「${title}」：同期しています` : `「${title}」：同期していません\n${REASONS[status]}`;
  for (;;) {
    const answer = await ask(
      "学習した文字変換の同期：入",
      state,
      [...(status === "sign_in" ? ["GitHub にサインイン"] : []), DETAIL_BUTTON, "同期の停止", ...(recorded ? ["GitHub の記録の削除"] : [])],
      "閉じる"
    );
    if (answer !== DETAIL_BUTTON) return answer in answers ? answers[answer as keyof typeof answers] : undefined;
    await showDetails();
  }
}

/** 削除の結果 */
export function tellLearningRemoved(done: boolean): void {
  if (done) void vscode.window.showInformationMessage("GitHub の記録を削除しました。");
  else void vscode.window.showWarningMessage("GitHub の記録を削除できませんでした（詳しくはログにあります）。もう一度お試しください。");
}
