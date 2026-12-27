import { logStep } from "../core/logger";
import { isPickerOpen } from "./pickerFocus";

/**
 * 出来上がったばかりのメニュー（WebView）が、作者がよそを押したあとの焦点を取ったら、押した所へ返す（2026-12-28）。
 *
 * VS Code は左の列を開くと、いちばん上の区画へ焦点を移す。区画が WebView で、まだ出来上がっていなければ、
 * 「焦点」の便を溜めておき、出来上がったときに渡す。**渡すとき、作者がもう別の所を押しているかは見ない**ので、
 * 左の列を開いてすぐ原稿を押して打つと字がメニューへ行って入らず、作品一覧の行を押すと矢印キーが効かない。
 *
 * 返すのは、メニューを作り始めたあとに原稿か作品一覧が焦点を受けていて、そのあとメニューが**押さずに**焦点を受けた
 * ときだけ。便は1度しか溜まらないので、返すのも1回。作り始めてから時間が過ぎた分は、作者がキーで
 * メニューへ移ったものとして触らない
 */

/** メニューを作り始めてから、焦点の便が遅れて届きうる長さ */
export const STEAL_WINDOW_MS = 5_000;

let createdAt: number | undefined;
/** 焦点を返す道（作り始めたあとに、原稿か作品一覧が焦点を受けていれば在る） */
let giveBack: (() => void) | undefined;

/** メニューの画面を作り始めた */
export function noteMenuCreated(): void {
  createdAt = Date.now();
  giveBack = undefined;
}

/**
 * 原稿の画面が焦点を受けた・作者が作品一覧の行を押した。`back` は、そこへ焦点を返す道。
 * 原稿では、打つ場所まで返す——ほかの画面が自分から焦点を取ると、
 * 原稿の中の打つ場所も外れるので、枠へ返すだけでは字が入らない
 */
export function noteAuthorFocus(back: () => void): void {
  if (createdAt !== undefined) giveBack = back;
}

/** メニューが、押さずに焦点を受けた */
export function returnStolenFocus(): void {
  if (createdAt === undefined || giveBack === undefined || isPickerOpen()) return;
  const inTime = Date.now() - createdAt < STEAL_WINDOW_MS;
  const back = giveBack;
  resetStolenFocus();
  if (!inTime) return;
  logStep("出来上がったメニューが焦点を取ったので、その前に押した所へ戻しました");
  back();
}

/** 見張りを終える（1回返した・試験の始め） */
export function resetStolenFocus(): void {
  createdAt = undefined;
  giveBack = undefined;
}
