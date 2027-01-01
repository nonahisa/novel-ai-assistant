import type { MassDeletion } from "./massDelete";
import { findAction } from "./actionTree";
import { keysForHost } from "./keyLabels";
import { finishReviewLabel, saveAndSyncLabel } from "./syncEntryNames";

/**
 * 「消えた物が多すぎる」「読めない」で止めるときに、作者に見せる文（設計書5.5.22）。
 *
 * **送る前の窓の文は、作者が選んだもの**（2026-12-24。モバイル版も同じ文）。前の案の「12話を、消したものとして
 * 送ります」は、何が起きているかが分からないと言われた。どの文も、**何が起きているか → 押すとどうなるか**の順に
 * 言い、「消したものとして」とは言わない。ボタンは答え（自分で消したか）と、そのとき起きることを並べる。
 */

/** 窓と知らせに並べる題の上限。残りは「ほか N話」 */
const SHOWN = 8;
/** 知らせの1文に入れる道の上限 */
const SHOWN_IN_LINE = 3;

/** 記録するだけか、続けて GitHub へ送るか。窓の文とボタンの字が変わる */
export type MassDeletionStep = "send" | "record";

/** 何がいくつ無いか（「原稿が12話」「原稿が12話と、ほかのファイルが3件」「設定資料などのファイルが3件」） */
export function massDeletionCount({ stories, others }: MassDeletion): string {
  return [
    ...(stories.length > 0 ? [`原稿が${stories.length}話`] : []),
    ...(others.length > 0 ? [`${stories.length > 0 ? "ほかの" : "設定資料などの"}ファイルが${others.length}件`] : []),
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

/** 押すとどうなるかと、その操作の言い方。**ほかの端末で手を入れてある話は、消える前に訊かれる**（どちらの製品も） */
function consequence(step: MassDeletionStep, place: SendPlace): { what: string; stop: string; go: string } {
  if (step === "record") {
    return {
      what: "このまま記録すると、次の同期で GitHub からも削除されます。ほかの端末でも、そのあとの同期で削除されます。",
      stop: "記録をやめる",
      go: "記録する",
    };
  }
  switch (place) {
    case "share":
      return { what: "このまま渡すと、編集者のパソコンからも、次の受け取りで削除されます。", stop: "渡すのをやめる", go: "渡す" };
    case "finishReview":
      return {
        what: "このまま返すと、GitHub からも削除されます。作者の端末でも、次の同期で削除されます。",
        stop: "返すのをやめる",
        go: "返す",
      };
    case "sync":
      return {
        what: "このまま同期すると、GitHub からも削除されます。ほかの端末でも、次の同期で削除されます。",
        stop: "同期をやめる",
        go: "同期する",
      };
  }
}

/** 確かめの窓。**消さない側のボタンが先**（Enter で決めても消えない） */
export function massDeletionQuestion(
  found: MassDeletion,
  step: MassDeletionStep,
  place: SendPlace = "sync"
): { message: string; detail: string; keep: string; proceed: string } {
  const { what, stop, go } = consequence(step, place);
  return {
    message: `${massDeletionCount(found)}、この端末で見つからなくなっています。`,
    detail: `${what}\nご自身で削除しましたか？\n${listed(found)}`,
    keep: `消していない（${stop}）`,
    proceed: `自分で消した（${go}）`,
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
 * 記録済みの分を送る前に、［消していない］を選んだあとの報告。**もう記録に入っているので、「変更を破棄」では戻らない。**
 * 戻し方は押した場所で違う。写しは作品から作り直すので作品の側を戻し、編集者の手元には戻す道が無いので作者へ知らせる
 */
export function massDeletionNotSent(found: MassDeletion, place: SendPlace): string {
  return `${massDeletionCount(found)}、削除された形で記録に入っているため、${notSentAt(place)}`;
}

/** 渡さず・返さず・送らずに止めたことと、戻し方 */
function notSentAt(place: SendPlace): string {
  switch (place) {
    case "sync":
      return (
        "同期を中止しました。GitHub からは削除されていません。" +
        `戻すときは、「${findAction("novelai.gitRestore")?.label ?? "復元"}」で、削除される前の日時を選んでください。`
      );
    case "share":
      return `編集者へは渡していません。作品の話を戻してから、もう一度「${sendLabelOf("share")}」を押してください。`;
    case "finishReview":
      return "作者へは返していません。このまま送信せずに、作者へ知らせてください。";
  }
}

/** 記録の前に、作者が［消していない］を選んだあとの報告 */
export function massDeletionDeclined(found: MassDeletion, step: MassDeletionStep, place: SendPlace = "sync"): string {
  const gone = `${massDeletionCount(found)}、この端末で見つからなくなっているため、`;
  // 写しは作品から作り直すので、写しの側の「変更を破棄」では戻らない
  if (place !== "sync") return `${gone}${notSentAt(place)}`;
  return (
    `${gone}${step === "send" ? "同期" : "記録"}を中止しました。` +
    keysForHost("前の記録には残っています。戻すときは、左の端の「ソース管理」で、その話を右クリックして「変更を破棄」を選んでください。")
  );
}

/** 作者に訊けない道（開いたときの点検・自動の送り直し）で止めた知らせ */
export function massDeletionStopped(found: MassDeletion, place: SendPlace = "sync"): string {
  return (
    `${massDeletionCount(found)}、削除された形で記録に入っているため、GitHub への自動の送信を中止しました。GitHub からは削除されていません。` +
    `「${sendLabelOf(place)}」を押すと、確認してから進めます。\n${listed(found)}`
  );
}

/** 作者に訊けない道で、記録の前に止めた */
export function massDeletionUnasked(found: MassDeletion): string {
  return `${massDeletionCount(found)}、この端末で見つからなくなっているため、記録を中止しました。前の記録には残っています。\n${listed(found)}`;
}

/** 消えたものかを確かめられなかった（git が答えない）ので、記録・送信の前に止めた */
export const MASS_DELETION_UNKNOWN =
  "削除された話がないかを確認できなかったため、中止しました。少し待ってから、もう一度お試しください。";

/** 編集者の返却で、提案や編集の記録（`.aiwriter`）に読めない物があるので、記録の前に止めた */
export function unreadableRecordsStopped(paths: readonly string[]): string {
  const rest = paths.length - SHOWN_IN_LINE;
  const names = paths.slice(0, SHOWN_IN_LINE).join("、") + (rest > 0 ? ` ほか${rest}件` : "");
  return (
    `提案や編集の記録に、読み込めないファイルかフォルダーがあるため、送信を中止しました（${names}）。` +
    "このまま送信すると、その記録が削除されたことになります。" +
    "外付けドライブやクラウドの接続を確認してから、もう一度お試しください。"
  );
}

/** Windows の git は、道の全体が260字以上のファイルを開けない（259字までは開ける。2026-12-26 に git 2.51 で確かめた） */
const WINDOWS_PATH_LIMIT = 260;

/**
 * 道が長すぎて git が読めない物か。長さは、ドライブの字から数えた全体で見る。フォルダー（末尾が「/」）は、
 * 中の物がどれも1字以上長い
 */
function isTooLongPath(root: string, path: string): boolean {
  const onWindows = /^(?:[A-Za-z]:|[\\/]{2})/.test(root);
  return onWindows && root.length + 1 + path.length + (path.endsWith("/") ? 1 : 0) >= WINDOWS_PATH_LIMIT;
}

/** 在るのに読めない物があるので、記録の前に止めた */
export function unreadableStopped(paths: readonly string[], root: string): string {
  const long = paths.filter((one) => isTooLongPath(root, one));
  if (long.length > 0) {
    // 道をそのまま並べると、知らせが何百字にもなる
    const shown = long.slice(0, SHOWN_IN_LINE).map((one) => nameOf(one.replace(/\/$/, "")));
    const others = long.length - SHOWN_IN_LINE;
    return (
      `フォルダーと名前を合わせた長さが Windows の上限（260字）を超えて、読み込めないものがあるため、記録を中止しました（${shown.join("、")}${others > 0 ? ` ほか${others}件` : ""}）。` +
      "このまま記録すると、中の話が削除されたことになり、次の同期で GitHub からも削除されます。" +
      "話やフォルダーの名前を短くしてから、もう一度お試しください。"
    );
  }
  const rest = paths.length - SHOWN_IN_LINE;
  const names = paths.slice(0, SHOWN_IN_LINE).join("、") + (rest > 0 ? ` ほか${rest}件` : "");
  return (
    `読み込めないファイルかフォルダーがあるため、記録を中止しました（${names}）。` +
    "このまま記録すると、中の話が削除されたことになり、次の同期で GitHub からも削除されます。" +
    "外付けドライブやクラウドの接続と、フォルダーを開けるかを確認してから、もう一度お試しください。"
  );
}
