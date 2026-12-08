/**
 * 編集者の送り先と相手（`.aiwriter/editing.json`。設計書5.6）の中身を読む、純粋な部分。
 *
 * **`vscode` に触らない。** 読み書きの口（`features/editingSite.ts`）は `vscode.workspace.fs` を
 * 使うので、MCP サーバー（Node の `fs` で読む）からは import できない。MCP の原稿箱の取り込みが
 * 校閲中の理由に編集者の名前を出せず「編集者」とだけ出ていた（実装の残り 118行）。文字列から
 * 項目を取り出す所だけをここへ置き、両方が同じものを通す（写しを作らない）。
 */
export interface EditingSite {
  /** 編集用リポジトリの取り寄せ用URL（`https://github.com/owner/repo.git`） */
  remoteUrl?: string;
  /** 招待が通った編集者の GitHub 名 */
  editorLogin?: string;
  /**
   * 前の編集者の GitHub 名（0.138.0。作者の答え 2026-11-07）。解除で `editorLogin` を
   * 消すときに写す。次に「編集者へ受け渡し」で名前を訊くとき、初めの値に入れる（招待は送り直す）
   */
  formerEditorLogin?: string;
}

/** `EditingSite` の項目。書くときはこれだけを入れ替え、ほかの項目は残す */
export const EDITING_SITE_KEYS = ["remoteUrl", "editorLogin", "formerEditorLogin"] as const;

/**
 * ファイルの中身から項目を取り出す。空・壊れた JSON・形の違うものは `{}`。
 * **直さない**（読むだけ。壊れたファイルを書き直すのは作者の仕事。実装ルール2）
 */
export function parseEditingSite(text: string): EditingSite {
  if (text.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const record = parsed as Record<string, unknown>;
  const site: EditingSite = {};
  for (const key of EDITING_SITE_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) site[key] = value;
  }
  return site;
}

/*
  書く決まり（1.14.6 に `features/editingSite.ts` の `writeSite` から移した）。
  書く口は `vscode.workspace.fs` を使うので、モバイル版が同じ決まりで書けるよう、
  「読む → 3項目だけ入れ替える → 書き出す文字列」をそれぞれ純粋な関数にしてここへ置く。
  ファイルの読み書きと、読めないときに書かずに止める判断は書く口の側に残す
*/

/**
 * 書き直すために、ファイルの中身を JSON の値として読む。
 * 空なら `{}`。**壊れた JSON・配列・オブジェクトでないものは `undefined`**（直さない。呼ぶ側が書かずに止める。実装ルール2）。
 * 返すのは写し（入れ替えても元の値は変わらない）
 */
export function parseEditingSiteRecord(text: string): Record<string, unknown> | undefined {
  if (text.trim().length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    return { ...(parsed as Record<string, unknown>) };
  } catch {
    return undefined;
  }
}

/**
 * **`EditingSite` の3項目だけを入れ替え、ほかの項目は残す**（0.138.0）。
 *
 * 以前は渡した中身だけで書き直していたため、`parseEditingSite` が読まない項目（ほかの版が足した項目）が
 * 書くたびに落ちていた（実装ルール2）。`site` に無い（空の）項目は消す（解除で名前を忘れる道）。
 * 今ある項目はその位置のまま、新しい項目は末尾へ足す。入力の値は書き換えず、新しい値を返す。
 */
export function withEditingSite(
  record: Readonly<Record<string, unknown>>,
  site: EditingSite
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...record };
  for (const key of EDITING_SITE_KEYS) {
    const value = site[key];
    if (value) next[key] = value;
    else delete next[key];
  }
  return next;
}

/** ファイルへ書く中身（2字下げの JSON と、末尾の改行） */
export function editingSiteFileText(record: Readonly<Record<string, unknown>>): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

/**
 * 校閲中の知らせに出す編集者の名前。いまの編集者、解除したあとは前の編集者。
 * どちらも無ければ `undefined`（知らせは「編集者」とだけ出る）。**鍵の holder（git の名前）は使わない**
 */
export function reviewLockLoginOf(site: EditingSite): string | undefined {
  return site.editorLogin ?? site.formerEditorLogin;
}
