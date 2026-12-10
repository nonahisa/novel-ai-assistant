import * as vscode from "vscode";
import { logFailure } from "../core/logger";
import { cancelItem, isCancelItem } from "./dialogs";
import { whilePickerOpen } from "./pickerFocus";

/**
 * 時間のかかる確かめの間も、先に開いておく選ぶ窓（作者の要望 2026-12-05
 * 「確認中はその旨を記載した上で表示し、並行して操作可能に」）。
 *
 * `showQuickPick` は行が揃うまで窓を出せないので、GitHub の一覧（最大10秒）や
 * 同期のメニュー（fetch を最大30秒）では、押しても何も起きないように見えていた。
 * ここでは窓をすぐ開き、`busy` の印と薄い字（placeholder）で「確かめています」と出し、
 * 確かめが済んだら行を差し替える。待たずに選べる行（［URL を貼り付ける］など）は先に置ける。
 *
 * - **末尾の「取りやめる」はここで足す**（設計書6.17.3。行を差し替えても消えない）
 * - 出している間は `whilePickerOpen` で包む（WebView に取られた焦点を窓へ戻す。設計書6.81）
 * - 閉じた・選んだあとに届いた差し替えは捨てる。確かめそのものは止めない
 *   （呼び手が結果を札の更新などに使えるように）
 */

export interface LoadingPickerOptions<T extends vscode.QuickPickItem> {
  title: string;
  placeholder: string;
  /** 確かめが済む前から出しておく行（状態に依らないものだけ） */
  items: readonly T[];
  busy?: boolean;
  ignoreFocusOut?: boolean;
  matchOnDescription?: boolean;
  /** 開いたときに選ばれている行の名前（既定の値が先頭に無い並びで使う）。省けば先頭 */
  initialLabel?: string;
}

export interface LoadingPickerHandle<T extends vscode.QuickPickItem> {
  /** 窓がまだ開いているか */
  readonly open: boolean;
  /** 行・印・薄い字を差し替える（閉じていたら何もしない） */
  update(change: { items?: readonly T[]; busy?: boolean; placeholder?: string }): void;
  /** 窓を閉じて、この行を選んだことにして終える（`undefined` は取りやめと同じ） */
  finish(item: T | undefined): void;
}

/**
 * 窓を開き、`load` に差し替えの口を渡す。選ばれた行を返す（閉じた・取りやめは `undefined`）。
 *
 * `load` は待たずに走らせる（窓を先に出すため）。`load` の失敗は窓を壊さず、
 * 印を下ろしてログへ残す——呼び手は自分で失敗を受けて `finish` などを呼ぶのが本筋
 */
export function showLoadingPicker<T extends vscode.QuickPickItem>(
  options: LoadingPickerOptions<T>,
  load: (handle: LoadingPickerHandle<T>) => Promise<void> | void
): Promise<T | undefined> {
  type Row = T | ReturnType<typeof cancelItem>;
  return whilePickerOpen(
    () =>
      new Promise<T | undefined>((resolve) => {
        const picker = vscode.window.createQuickPick<Row>();
        let settled = false;
        // 結果を1回だけ確定する。dispose は onDidHide も呼ぶので、自分で閉じて
        // 値を返す道（finish）で、取りやめが先に確定しないよう印を見る
        const settle = (item: T | undefined): void => {
          if (settled) return;
          settled = true;
          resolve(item);
          picker.dispose();
        };
        /*
          **行を替えても、選ばれている行（矢印の印）を動かさない**（2026-12-05 の見直し）。
          VS Code は items を代入すると先頭の行を選び直す。確かめが済んで行が替わった瞬間に
          Enter を押すと、作者が見ていなかった先頭の行（保存・同期や準備の一手）が走る。
          選ばれていた行と同じ名前の行があれば、そこへ選び直す。動くのは作者が矢印で動かしたときだけ
        */
        let activeLabel: string | undefined = options.initialLabel;
        const setRows = (items: readonly T[]): void => {
          const keep = activeLabel;
          const rows: Row[] = [...items, cancelItem()];
          picker.items = rows;
          const selectable = rows.filter((row) => row.kind !== vscode.QuickPickItemKind.Separator);
          const same = keep === undefined ? undefined : selectable.find((row) => row.label === keep);
          const target = same ?? selectable[0];
          if (target) {
            picker.activeItems = [target];
            activeLabel = target.label;
          }
        };
        picker.onDidChangeActive((rows) => {
          if (rows[0]) activeLabel = rows[0].label;
        });

        picker.title = options.title;
        picker.placeholder = options.placeholder;
        picker.ignoreFocusOut = options.ignoreFocusOut ?? false;
        picker.matchOnDescription = options.matchOnDescription ?? false;
        picker.busy = options.busy ?? false;
        setRows(options.items);

        picker.onDidAccept(() => {
          const chosen = picker.selectedItems[0];
          // 絞り込みで行が無いまま Enter を押したときは何もしない（窓は出したまま）
          if (!chosen) return;
          settle(isCancelItem(chosen) ? undefined : (chosen as T));
        });
        // Esc や画面の外のクリックで閉じられたとき
        picker.onDidHide(() => settle(undefined));

        const handle: LoadingPickerHandle<T> = {
          get open() {
            return !settled;
          },
          update(change) {
            if (settled) return;
            if (change.items) setRows(change.items);
            if (change.placeholder !== undefined) picker.placeholder = change.placeholder;
            if (change.busy !== undefined) picker.busy = change.busy;
          },
          finish(item) {
            settle(item);
          },
        };

        picker.show();
        void Promise.resolve()
          .then(() => load(handle))
          .catch((error: unknown) => {
            logFailure(`選ぶ窓の読み込み（${options.title}）`, {
              詳細: error instanceof Error ? error.message : String(error),
            });
            handle.update({ busy: false });
          });
      })
  );
}
