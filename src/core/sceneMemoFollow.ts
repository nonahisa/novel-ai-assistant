/**
 * 校正・メモパネルが、どの話を出すかを決める（設計書6.40.4「開いている話に連動する」）。
 *
 * 作者の頼み（2026-12-06）：「校正メモパネルですが、開いたエディターに連動しないですね」。
 * 選んだ形は「自動で追う＋固定のピン」。
 *
 * **決めるのはここ1か所だけ。** 話を知る道は3つある（原稿の画面が前に出た・文字の画面が
 * 前に出た・原稿のカーソルが動いた）が、どの道から来ても同じ関数で決める。道ごとに
 * 決め方を書くと、ピンを1つの道だけが守る日が来る。
 *
 * `vscode` には触れない（パネルを動かすのは `features/sceneMemoPanel.ts`）。
 */

/** いま開いているパネル1枚の様子 */
export interface SceneMemoFollowPanel {
  /** パネルが出している作品 */
  workId: string;
  /** パネルが出している話（比べるための表記）。まだ無ければ null */
  currentKey: string | null;
  /** ［この話に固定］が入っているか */
  pinned: boolean;
  /**
   * 届いた本文が、このパネルの作品の**話**か（走査で得た話の一覧に入っているか）。
   * 作品フォルダーの中でも、設定資料の JSON や書き出しの写しは話ではない
   */
  coversFile: boolean;
}

/** 前に出た本文 */
export interface SceneMemoFollowEvent {
  /** その本文が属する作品。分からなければ undefined（登録の外の文書・出力など） */
  workId: string | undefined;
  /** 本文の道（比べるための表記） */
  fileKey: string;
}

/**
 * パネル1枚にすること。
 *
 * - `caret`：同じ話のまま。光る行だけ付け替える（ピンが入っていても行う）
 * - `episode`：同じ作品の別の話へ替える（本文は読み直さない）
 * - `work`：作品ごと替える（その作品のパネルがまだ無いときだけ）
 */
export type SceneMemoFollowStep =
  | { kind: "caret"; panelWorkId: string }
  | { kind: "episode"; panelWorkId: string }
  | { kind: "work"; panelWorkId: string; toWorkId: string };

/**
 * 前に出た本文に合わせて、どのパネルを何に替えるか。替えないなら null。
 *
 * 決まり：
 * 1. **作品が分からない本文では何もしない**（出力・設定の画面・登録の外の文書）
 * 2. **その作品のパネルが開いていれば、そのパネルだけが動く。** ほかのパネルを同じ作品へ
 *    移すと、作品ごとに1枚の約束が崩れる
 *    - 話でない（設定資料の JSON など）→ 何もしない
 *    - 同じ話 → 光る行だけ
 *    - ピンが入っている → 何もしない（固定した話を出し続ける）
 *    - それ以外 → その話へ替える
 * 3. **その作品のパネルが無ければ、ピンの入っていない最初の1枚だけ**を作品ごと替える。
 *    2枚とも同じ作品へ移ると、同じ作品のパネルが2枚になる。ピンの入ったパネルは動かさない
 */
export function planSceneMemoFollow(
  panels: readonly SceneMemoFollowPanel[],
  event: SceneMemoFollowEvent
): SceneMemoFollowStep | null {
  if (event.workId === undefined) return null;

  const own = panels.find((panel) => panel.workId === event.workId);
  if (own) {
    if (!own.coversFile) return null;
    if (own.currentKey === event.fileKey) return { kind: "caret", panelWorkId: own.workId };
    if (own.pinned) return null;
    return { kind: "episode", panelWorkId: own.workId };
  }

  const free = panels.find((panel) => !panel.pinned);
  if (!free) return null;
  return { kind: "work", panelWorkId: free.workId, toWorkId: event.workId };
}
