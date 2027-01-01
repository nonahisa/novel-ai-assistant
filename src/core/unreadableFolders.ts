import * as path from "./pathText";

/**
 * 本文の下に読めないフォルダーがあったとき（設計書5.4.1「読めないフォルダーを、無いとみなさない」）。
 *
 * 走査（`scanner.ts`）は、読めないフォルダーがあっても残りの話を返す。1つ読めないだけで作品一覧ごと
 * 空にしないためである。そのかわり、読めなかった場所を必ず結果に持たせ（`unreadableFolders`）、使う側が選ぶ。
 *
 * - **止める**：抜けたまま形になるもの（書き出し・新話投稿）と、「無い」をもとに番号を振る・足す・片づけるもの
 * - **知らせる**：残りで進めて害の無いもの（検知・抽出・画面）。知らせは走査の側から1か所で出す
 *
 * 文の組み立てだけを持つ（`vscode` を使わない）。
 */

/** 走査の結果のうち、ここで見る分。**作り物の走査（試験・古い控え）では欄が無いことがある** */
export interface ScanReach {
  readonly unreadableFolders?: readonly string[];
}

interface WorkPlace {
  readonly title: string;
  readonly folderPath: string;
}

/** 次に作者がすること。原因は決めつけない（分かるのは「読めなかった」ことだけ） */
export const UNREADABLE_FOLDER_NEXT =
  "同期やウイルス対策のソフトが一時的に使っていることがあります。少し待ってから、もう一度お試しください。";

/**
 * ずっと読めないときの抜け方。**止める知らせにだけ足す**——待っても読めないフォルダーが1つあると、
 * 書き出し・投稿・話の挿入と削除が止まり続け、次にできることが無かった。
 *
 * 話の入ったフォルダーは移させない（作品から話が消える）
 */
const UNREADABLE_FOLDER_STUCK =
  "続くときは、そのフォルダーの権限を直すか、話の入っていないフォルダーなら作品の外へ移してください。";

/** 「本文/第2章」のフォルダー。2つ以上なら残りを数で言う。作品フォルダーからの道で書く */
export function describeUnreadableFolders(work: WorkPlace, folders: readonly string[]): string {
  const names = folders.map((folder) => {
    const relative = path.relative(work.folderPath, folder).replace(/\\/g, "/");
    return relative === "" ? "作品のフォルダー" : `「${relative}」のフォルダー`;
  });
  return names.length > 1 ? `${names[0]}ほか${names.length - 1}つ` : (names[0] ?? "");
}

/**
 * 始める前に止める知らせ。読めないフォルダーが無ければ undefined（そのまま進む）。
 *
 * @param notDone 済んでいないこと（「書き出していません」）。**文の頭に置く**——作者は最初の1文で成否を読む
 */
export function unreadableFolderStop(
  notDone: string,
  work: WorkPlace,
  scan: ScanReach
): string | undefined {
  const folders = scan.unreadableFolders ?? [];
  if (folders.length === 0) return undefined;
  return (
    `${notDone}。「${work.title}」の${describeUnreadableFolders(work, folders)}を読み込めず、` +
    `中にどの話があるか分からないためです。${UNREADABLE_FOLDER_NEXT}${UNREADABLE_FOLDER_STUCK}`
  );
}

/**
 * 話のファイルを読めないので、始める前に止める知らせ。
 *
 * @param why 読めないと何が決められないか（「手元に無い話かどうかを決められない」）
 */
export function unreadableFileStop(
  notDone: string,
  work: Pick<WorkPlace, "title">,
  fileNames: readonly string[],
  why: string
): string | undefined {
  if (fileNames.length === 0) return undefined;
  const names = `「${fileNames[0]}」${fileNames.length > 1 ? `ほか${fileNames.length - 1}つ` : ""}`;
  return `${notDone}。「${work.title}」の${names}を読み込めず、${why}ためです。${UNREADABLE_FOLDER_NEXT}`;
}

/**
 * 読む本文が1つも無かったときの知らせ。**「無い」と「読めない」を分ける**——読めないだけなら、
 * 原稿はそのまま残っている。
 *
 * @param notDone 済んでいないこと（「推敲していません」）
 * @param empty 本当に本文が無かったときの文
 */
export function noBodyNotice(notDone: string, unreadableEpisodes: number, empty: string): string {
  if (unreadableEpisodes === 0) return empty;
  return `${notDone}。本文を読み込めなかった話が${unreadableEpisodes}話あります（消えたわけではありません）。${UNREADABLE_FOLDER_NEXT}`;
}

/**
 * 投稿の記録を読めない作品があって、**どの作品のものか決められない**ときのわけ（文の後ろ半分）。
 *
 * 「登録した作品が見つからない」と言うと、作者は別の作品に登録し直す。読めない作品が無ければ undefined。
 */
export function unreadableLedgerReason(works: readonly Pick<WorkPlace, "title">[]): string | undefined {
  if (works.length === 0) return undefined;
  const names = works.slice(0, 3).map((work) => `「${work.title}」`).join("") + (works.length > 3 ? `ほか${works.length - 3}作品` : "");
  return (
    `${names}の投稿の記録を読み込めず、その作品のものかどうか分からないためです。${UNREADABLE_FOLDER_NEXT}` +
    // 中身が壊れていれば、待っても読めない
    "続くときは、その作品の「設定」フォルダーの「投稿状態.json」が破損していないかを確認してください。"
  );
}

/**
 * 止めずに進めるときの知らせ。
 *
 * @param running 作者が押した操作の途中か。画面の裏の走査なら false（操作が欠けたとは言わない）
 */
export function unreadableFolderNotice(
  work: WorkPlace,
  folders: readonly string[],
  running: boolean
): string {
  const where = `「${work.title}」の${describeUnreadableFolders(work, folders)}を読み込めません。`;
  return running
    ? `${where}中の話を除いて進めています。${UNREADABLE_FOLDER_NEXT}`
    : `${where}中の話は、作品一覧にも字数にも入っていません（消したわけではありません）。${UNREADABLE_FOLDER_NEXT}`;
}
