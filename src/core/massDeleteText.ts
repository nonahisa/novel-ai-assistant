import type { MassDeletion } from "./massDelete";
import { findAction } from "./actionTree";
import { keysForHost } from "./keyLabels";
import { finishReviewLabel, saveAndSyncLabel } from "./syncEntryNames";

/**
 * 「消えた物が多すぎる」「読めない」で止めるときに、作者に見せる文（設計書5.5.22）。
 *
 * **文は仮。作者が決める。** 決まったら直す所はこのファイルだけになるよう、窓・知らせ・ボタンの字を
 * 全部ここへ集めてある。
 */

/** 窓と知らせに並べる題の上限。残りは「ほか N話」 */
const SHOWN = 8;
/** 知らせの1文に入れる道の上限 */
const SHOWN_IN_LINE = 3;

/** 記録するだけか、続けて GitHub へ送るか。窓の文とボタンの字が変わる */
export type MassDeletionStep = "send" | "record";

/** 数の言い方（「12話」「12話と、ほかのファイル 3件」「ファイル 3件」） */
export function massDeletionCount({ stories, others }: MassDeletion): string {
  return [
    ...(stories.length > 0 ? [`${stories.length}話`] : []),
    ...(others.length > 0 ? [`${stories.length > 0 ? "ほかの" : ""}ファイル ${others.length}件`] : []),
  ].join("と、");
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** 話の題（拡張子を除く）を先に、ほかのファイルの名前をあとに並べる */
function listed(found: MassDeletion): string {
  const names = [...found.stories.map((path) => nameOf(path).replace(/\.(txt|md)$/i, "")), ...found.others.map(nameOf)];
  const rest = names.length - SHOWN;
  return [
    ...names.slice(0, SHOWN).map((name) => `・${name}`),
    ...(rest > 0 ? [`ほか ${rest}${found.others.length > 0 ? "件" : "話"}`] : []),
  ].join("\n");
}

/** 確かめの窓。**送らない側のボタンが先**（Enter で決めても消えない） */
export function massDeletionQuestion(
  found: MassDeletion,
  step: MassDeletionStep
): { message: string; detail: string; keep: string; proceed: string } {
  const count = massDeletionCount(found);
  return {
    message:
      step === "send"
        ? `${count}を、消したものとして送ります。GitHub の側でも消えます。心当たりがありますか？`
        : `${count}を、消したものとして記録します。このあと送ると、GitHub の側でも消えます。心当たりがありますか？`,
    detail: listed(found),
    keep: step === "send" ? "送らない" : "記録しない",
    proceed: step === "send" ? "消して送る" : "消して記録",
  };
}

/** どの操作の送信か：ふつうの同期・編集者へ受け渡し・校閲終了・返却 */
export type SendPlace = "sync" | "share" | "finishReview";

/** その送信をやり直すときに押す所の名前 */
function sendLabelOf(place: SendPlace): string {
  if (place === "share") return findAction("novelai.shareWithEditor")?.label ?? "編集者へ受け渡し";
  return place === "finishReview" ? finishReviewLabel() : saveAndSyncLabel();
}

/**
 * 記録済みの分を送る前に、［送らない］を選んだあとの報告。**もう記録に入っているので、「変更を破棄」では戻らない。**
 * 戻し方は押した場所で違う。写しは作品から作り直すので作品の側を戻し、編集者の手元には戻す道が無いので作者へ知らせる
 */
export function massDeletionNotSent(found: MassDeletion, place: SendPlace): string {
  const next = {
    sync: `「${findAction("novelai.gitRestore")?.label ?? "復元"}」で、無くなる前の版へ戻せます。`,
    share: `作品の話を戻してから、もう一度「${sendLabelOf("share")}」を押してください。`,
    finishReview: "送らないまま、作者へ知らせてください。",
  }[place];
  return (
    `${massDeletionCount(found)}が無くなった形で記録に入っているので、送っていません。` +
    `消した覚えが無いときは、${next}`
  );
}

/** 記録の前に、作者が［送らない］［記録しない］を選んだあとの報告 */
export function massDeletionDeclined(found: MassDeletion, step: MassDeletionStep): string {
  return (
    `${massDeletionCount(found)}が無くなっているので、${step === "send" ? "送っていません" : "記録していません"}。` +
    keysForHost("消した覚えが無いときは、左の端の「ソース管理」で、その話を右クリックして「変更を破棄」を選ぶと、前に記録した中身で戻ります。")
  );
}

/** 作者に訊けない道（開いたときの点検・自動の送り直し）で止めた知らせ */
export function massDeletionStopped(found: MassDeletion, place: SendPlace = "sync"): string {
  return (
    `消えた物が多いので、GitHub へ送っていません（${massDeletionCount(found)}）。` +
    `「${sendLabelOf(place)}」を押すと、確かめてから送れます。\n${listed(found)}`
  );
}

/** 作者に訊けない道で、記録の前に止めた */
export function massDeletionUnasked(found: MassDeletion): string {
  return `消えた物が多いので、記録していません（${massDeletionCount(found)}）。\n${listed(found)}`;
}

/** 消えたものかを確かめられなかった（git が答えない）ので、記録・送信の前に止めた */
export const MASS_DELETION_UNKNOWN =
  "消えた話が無いかを確かめられなかったので、止めました。少し待ってから、もう一度お試しください。";

/** 在るのに読めない物があるので、記録の前に止めた */
export function unreadableStopped(paths: readonly string[]): string {
  const rest = paths.length - SHOWN_IN_LINE;
  const names = paths.slice(0, SHOWN_IN_LINE).join("、") + (rest > 0 ? ` ほか${rest}件` : "");
  return (
    `読めないファイルかフォルダーがあるので、記録していません（${names}）。` +
    "消えたものとして記録しないためです。" +
    "外付けドライブやクラウドの接続と、フォルダーを開けるかを確かめてから、もう一度お試しください。"
  );
}
