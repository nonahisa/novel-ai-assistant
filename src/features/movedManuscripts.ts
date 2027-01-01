import * as vscode from "vscode";
import * as paths from "../core/paths";
import type { WorkEntry } from "../models/types";
import { tellTwoFiles, timeOf } from "./oldNameWatch";

/**
 * 製品が名前を変えた原稿の、前の名前（受付 T0107。設計書6.67.2）。
 *
 * 開いている画面は、VS Code が新しい名前へ移す。それでも前の名前の画面が残っていたら、そこで保存した瞬間に
 * 前の名前のファイルがまたでき、同じ話が2つになる（VS Code は、無くなったファイルへも保存できる）。
 * - 画面の［保存］・Ctrl+S：**保存せずに、新しい名前を知らせる**（字は画面に残る）
 * - 自動保存など、こちらで止められない保存：2つになったことを知らせる。**どちらのファイルも消さない**
 *
 * 覚えるのはこの起動のあいだだけ。前の名前に別の話ができたら忘れる。
 */
const moved = new Map<string, string>();
/** 前の名前のファイルが無いまま始まった保存 */
const savingMissing = new Set<string>();

const keyOf = (filePath: string): string => paths.pathKeyForComparison(filePath);

/** 名前が変わった。**変え終わってから呼ぶ** */
export function noteManuscriptMoved(from: string, to: string): void {
  if (paths.isSamePath(from, to)) return;
  moved.set(keyOf(from), to);
  // 戻した・別の話が移ってきた。この名前は、もう前の名前ではない
  moved.delete(keyOf(to));
}

/** この名前で新しい話を作った */
export function forgetMovedManuscript(filePath: string): void {
  moved.delete(keyOf(filePath));
}

/** いまの名前。続けて変わっていれば、終わりまでたどる */
function movedTo(filePath: string): string | undefined {
  const seen = new Set<string>();
  let at = moved.get(keyOf(filePath));
  while (at !== undefined && !seen.has(keyOf(at))) {
    seen.add(keyOf(at));
    const next = moved.get(keyOf(at));
    if (next === undefined) return at;
    at = next;
  }
  return at;
}

/**
 * この名前へ保存すると、同じ話が2つになるか。なるなら、画面に出す訳。
 *
 * **前の名前のファイルが無く、新しい名前のファイルが在ると確かめられたときだけ**止める。どちらかを確かめられない・
 * 新しいほうも無いときは止めない（画面の字が、残っている唯一の原稿かもしれない）
 */
export async function movedSaveProblem(filePath: string): Promise<string | undefined> {
  const to = movedTo(filePath);
  if (to === undefined) return undefined;
  const [old, now] = await Promise.all([timeOf(filePath), timeOf(to)]);
  if (old !== undefined || typeof now !== "number") return undefined;
  const name = paths.basename(to);
  return `この話のファイル名は「${name}」に変わっていて、ここで保存すると同じ話のファイルが2つになります`;
}

/** 止められない保存で、前の名前のファイルができたときの知らせ。起動のときに1回だけ呼ぶ */
export function watchMovedManuscriptSaves(workOf: (filePath: string) => WorkEntry | undefined): vscode.Disposable {
  const watching = [
    vscode.workspace.onWillSaveTextDocument((event) => {
      const filePath = paths.fromUri(event.document.uri);
      const key = keyOf(filePath);
      savingMissing.delete(key);
      if (!moved.has(key)) return;
      // 書く前に在ったかを見ておく。無いときだけ「できた」と言える
      event.waitUntil(
        timeOf(filePath).then((time) => {
          if (time === undefined) savingMissing.add(key);
        })
      );
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      const filePath = paths.fromUri(document.uri);
      if (!savingMissing.delete(keyOf(filePath))) return;
      const to = movedTo(filePath);
      const work = workOf(filePath);
      if (to !== undefined && work) void tellTwoFiles(work, filePath, to);
      // 知らせるのは1回。このあとは、作者が残すと決めたファイルかもしれない
      forgetMovedManuscript(filePath);
    }),
  ];
  return { dispose: () => watching.forEach((one) => one.dispose()) };
}
