import * as vscode from "vscode";
import * as paths from "../core/paths";
import type { WorkEntry } from "../models/types";
import { tellTwoFiles, timeOf } from "./oldNameWatch";

/**
 * 製品が名前を変えた原稿の、前の名前（受付 T0107。設計書6.67.2）。
 *
 * 開いている画面は、VS Code が新しい名前へ移す。それでも前の名前の画面が残っていたら、そこで保存した瞬間に
 * 前の名前のファイルがまたでき、同じ話が2つになる（VS Code は、無くなったファイルへも保存できる）。
 *
 * **保存は止めない。** Ctrl+S は製品と VS Code の両方の保存に届き、メニューの保存・自動保存は製品を通らない。画面の
 * ［保存］だけを止めると、「保存できていません」と出たままファイルができていた（2027-01-02、画面の自動テスト）。
 * 文字はファイルに入れ、2つになったことと、どちらに入ったかを知らせる。**どちらのファイルも消さない**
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

/** 置き場の返事を待つ上限。同期中のドライブなどで返事が来ないときは、確かめずに開きに行く */
const PRESENCE_WAIT_MS = 1_000;

/** 無いと**確かめられた**か。読めない・返事が遅い・置き場のフォルダーごと見えないときは false */
async function surelyMissing(filePath: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), PRESENCE_WAIT_MS);
  });
  const looked = (async () =>
    (await timeOf(filePath)) === undefined && typeof (await timeOf(paths.dirname(filePath))) === "number")();
  try {
    return await Promise.race([looked, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * これから開く話の、いまの場所。一覧が古いまま押した行などで、もう無い名前が来ることがある。
 * そのまま開くと「ファイルが見つからない」のタブだけが残る。
 *
 * - 在る・確かめられない：渡された場所のまま
 * - 製品が名前を変えていて、新しい名前に在る：新しい名前
 * - 無い：知らせて undefined。**呼んだ側は何も開かない**
 */
export async function whereToOpen(filePath: string): Promise<string | undefined> {
  if (!(await surelyMissing(filePath))) return filePath;
  // 一覧が古い。読み直しの終わりは待たない
  void Promise.resolve(vscode.commands.executeCommand("novelai.refresh")).catch(() => undefined);
  const to = movedTo(filePath);
  if (to !== undefined && typeof (await timeOf(to)) === "number") return to;
  void vscode.window.showWarningMessage(
    `「${paths.basename(filePath)}」が見つかりません。名前が変わったか、削除された可能性があります。作品一覧を更新しました。`
  );
  return undefined;
}

/** 前の名前の画面から保存して、そのファイルがまたできたときの知らせ。起動のときに1回だけ呼ぶ */
export function watchMovedManuscriptSaves(workOf: (filePath: string) => WorkEntry | undefined): vscode.Disposable {
  const watching = [
    vscode.workspace.onWillSaveTextDocument((event) => {
      const filePath = paths.fromUri(event.document.uri);
      const key = keyOf(filePath);
      if (!moved.has(key)) return;
      // 書く前に在ったかを見ておく。無いときだけ「できた」と言える。Ctrl+S では保存が2回続くので、2回目に
      // 「在る」と見えても、1回目の「無かった」を消さない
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
      if (to !== undefined && work) void tellTwoFiles(work, filePath, to, true);
      // 知らせるのは1回。このあとは、作者が残すと決めたファイルかもしれない
      forgetMovedManuscript(filePath);
    }),
  ];
  return { dispose: () => watching.forEach((one) => one.dispose()) };
}
