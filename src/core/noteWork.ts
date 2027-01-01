import * as path from "./pathText";
import { MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE } from "./manuscriptViewTypes";
import { parseEpisodeFileName } from "./episodeParser";
import type { WorkFormatKey } from "./workFormat";
import type { WorkKindKey } from "./workKind";

/**
 * 「この作品は note の記事」の印から決まること（作者の頼み 2026-12-26。設計書6.69）。
 *
 * 印の在り処は作品の設定（`.aiwriter/config.json` の `noteArticles`）。はい・いいえ・まだ決めていない
 * （欄が無い）の3つ。ここは決め方だけを持ち、読み書きは `noteWorkStore.ts` がする。
 *
 * VS Code API に依存しない。
 */

/**
 * 新規投稿のときに、note の記事の作品かを訊くフォルダー名か。投稿ヘルパーの置き方（`note_〜`。設計書6.121）と、
 * 作者が自分で付ける「note記事」のような名前。続きが英字なら別の語（Notebook など）なので数えない
 */
export function isNoteFolderName(folderPath: string): boolean {
  return /^note(?![a-z])/i.test(path.basename(folderPath));
}

/** 原稿（note）が開けるファイルか（`.md` だけ） */
export function isNoteFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(".md");
}

/**
 * 新しく作る話の名前を、印のある作品では原稿（note）で開ける形にする。
 *
 * **名前の決め方（番号・日付・接頭辞）には触らない。** いちばん新しい話や隣の話の書き方を写す決まり
 * （`episodeRenumber.ts`）は拡張子も写すので、`.txt` の話が残っている作品では、設定の拡張子を替える
 * だけでは `.txt` が作られ続ける。決まった名前を最後にここへ通す。
 */
export function newEpisodeNameFor(fileName: string, noteWork: boolean | undefined): string {
  if (noteWork !== true || path.extname(fileName).toLowerCase() !== ".txt") return fileName;
  return fileName.slice(0, -".txt".length) + ".md";
}

/**
 * ふつうの原稿の画面の［表示］に「note の画面で書く」を出すか。
 *
 * 小説・台本の作品には出さない。［表示］に使わないボタンが増え、押すと `.txt` の話の名前が替わる。
 * 印は作品の設定から付けられるので、そこで「はい」にすれば種類によらず出る。
 */
export function offersNoteFace(input: {
  filePath: string;
  folderPath: string;
  noteWork: boolean | undefined;
  format: WorkFormatKey | undefined;
  kind: WorkKindKey | undefined;
}): boolean {
  if (input.noteWork === true) return true;
  if (input.kind === "script") return false;
  if (input.format === "sns" || input.kind === "essay" || isNoteFolderName(input.folderPath)) return true;
  // 形式を決めていない作品は、投稿日の名前を印にする（`noteStyle.ts` と同じ考え方）
  return input.format === undefined && parseEpisodeFileName(path.basename(input.filePath)).date !== null;
}

/* ── VS Code のファイル一覧から開いたときの割り当て ─────────────────── */

/** グロブで意味を持つ字を、その字そのものとして読ませる */
function globLiteral(text: string): string {
  return text.replace(/[[\]{}*?]/gu, (char) => `[${char}]`);
}

export interface NoteAssociationPlace {
  /** 開いているフォルダーの場所の種類（手元は `file`） */
  scheme: string;
  /** 作品を含む、開いているフォルダー */
  workspaceFolder: string;
  /** 1つの窓でほかのフォルダーも開いているか */
  sharedWindow: boolean;
  /** 本文のフォルダー */
  manuscriptFolder: string;
  workFolder: string;
}

/**
 * `workbench.editorAssociations` の鍵。決められなければ理由。
 *
 * - **開いているフォルダーからの相対で書く。** 機械ごとの絶対の場所を入れると、設定が同期される作品で
 *   2台が別々の行を足し合う
 * - 頭に場所の種類を付ける。付けないと `git:` にも当たり、変更の見比べまで原稿（note）が2枚並ぶ形になる
 *   （割り当ては見比べの両側に当たったときだけ効く。VS Code 1.141.0 の実装で確かめた）
 */
export function noteAssociationPattern(
  place: NoteAssociationPlace
): { pattern: string } | { reason: string } {
  if (path.isSamePath(place.manuscriptFolder, place.workFolder)) {
    // 作品フォルダーの直下が本文だと、プロットや設定資料の .md まで当たる
    return { reason: "本文のフォルダーが作品フォルダーと同じため、本文だけを指定できません" };
  }
  const relative = path
    .relative(place.workspaceFolder, place.manuscriptFolder)
    .split(/[\\/]/u)
    .filter((part) => part !== "");
  if (relative.length === 0) {
    return { reason: "本文のフォルダーだけを開いています" };
  }
  const parts = place.sharedWindow ? [path.basename(place.workspaceFolder), ...relative] : relative;
  return { pattern: `${place.scheme}:/**/${parts.map(globLiteral).join("/")}/**/*.md` };
}

export type NoteAssociationPlan =
  | { kind: "write"; value: Record<string, unknown> | undefined }
  | { kind: "none"; reason?: string };

/**
 * ワークスペースの設定に、割り当ての1行を足すか消すか。
 *
 * ほかの行には触らない。同じ鍵に別の画面が割り当ててあれば、作者が選んだものなので替えない。
 * もう望みの形なら書かない（2台で開くたびに書き直さない）。
 */
export function planNoteAssociation(
  current: unknown,
  pattern: string,
  wanted: boolean
): NoteAssociationPlan {
  if (current !== undefined && (typeof current !== "object" || current === null || Array.isArray(current))) {
    return { kind: "none", reason: "現在の割り当ての形式を読み取れません" };
  }
  const now = { ...(current as Record<string, unknown> | undefined) };
  const assigned = now[pattern];
  if (wanted) {
    if (assigned === MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE) return { kind: "none" };
    if (assigned !== undefined) return { kind: "none", reason: "同じ場所に、別の画面がもう割り当ててあります" };
    return { kind: "write", value: { ...now, [pattern]: MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE } };
  }
  if (assigned !== MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE) return { kind: "none" };
  delete now[pattern];
  return { kind: "write", value: Object.keys(now).length > 0 ? now : undefined };
}
