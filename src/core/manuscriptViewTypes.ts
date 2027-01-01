/**
 * 原稿エディタの入口のID（設計書6.25.4）。
 *
 * **`features/manuscriptEditor.ts` から切り出してある。** 作品一覧
 * （`views/workTree.ts`）が「話を開くときの既定の画面」としてこのIDを使う
 * ようになったが、あちらから原稿エディタの実体を import すると
 * `views → features` の逆流になり、一覧を出すだけで原稿エディタの束
 * （WebViewの組み立て・ルビ・用語索引）まで引き込むことになる。
 *
 * **IDは文字列でしかない**ので、依存の向きに関わらず誰でも参照してよい
 * ものとして `core` へ置いた。`package.json` の `customEditors` と
 * 一致していることは `test/unit/features/manuscriptEditorEntries.test.ts` が見る。
 */

import type { ManuscriptFace } from "./manuscriptFace";
import { workKindDef, type WorkKindKey } from "./workKind";

export const MANUSCRIPT_EDITOR_VIEW_TYPE = "novelai.manuscriptEditor";

/**
 * 横書きで開く入口（作者の依頼、2026-08-27）。
 *
 * **本文ファイルを開くときの既定はこちら**（作者の指示、2026-08-29）。
 * 縦書きは、作者が「エディターを再度開く」や画面の切り替えで選ぶ。
 */
export const MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE =
  "novelai.manuscriptEditorHorizontal";

/**
 * 台本を書く入口「原稿（脚本）」（作者の決定 2026-11-18・2026-12-06。設計書6.70.3）。
 *
 * 中身は縦書き・横書きの入口と同じ画面で、**脚本の面の印を渡すだけ**（上の列の
 * ［柱］［ト書き］［台詞］［音・転換］、役名の揃えと色、場面の札）。別の画面を
 * 一から作らないので、打つ・保存・取り消しの道は原稿エディターと同じになる。
 * 向きは縦書きの入口と同じく設定に従う（既定は縦）。
 */
export const MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE = "novelai.manuscriptEditorScript";

/**
 * note の紙面に寄せて書く入口「原稿（note）」（作者の決定 2026-12-06。設計書6.69）。
 *
 * 中身は横書きの入口と同じ画面で、**note の面の印を渡すだけ**（note風の組み方・
 * 上の列の記法のボタン・［貼り付け後］の画像・目次・埋め込みカード）。どの作品の
 * `.md` でも開ける。横書きだけ（note は横書きの読み物）。`.txt` は受けない
 * （投稿サイトの形をそのまま保つ決まり。設計書6.12）。
 */
export const MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE = "novelai.manuscriptEditorNote";

/**
 * 原稿エディターの入口の全部。**「原稿エディターのタブか」はここで決める**——
 * 入口を足したときに、タブを数える所・前に出ている面を探す所の片方だけが
 * 古い2つのままになると、脚本の面だけ「開いていない」と扱われる。
 */
export const MANUSCRIPT_EDITOR_VIEW_TYPES: readonly string[] = [
  MANUSCRIPT_EDITOR_VIEW_TYPE,
  MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE,
  MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE,
  MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE,
];

/** その入口が原稿エディター（縦書・横書・脚本・note）のものか */
export function isManuscriptEditorViewType(viewType: string | undefined): boolean {
  return viewType !== undefined && MANUSCRIPT_EDITOR_VIEW_TYPES.includes(viewType);
}

/**
 * この入口で、そのファイルを開いてよいか。**note の入口は `.md` だけ**（設計書6.69）——
 * ［次の話 →］などは同じ入口で開くので、`.txt` の話へ移ると note の組みで出て、
 * 記法のボタンが投稿サイトの形の原稿へ `## ` を入れられてしまう。`.md` でなければ
 * 横書きの入口へ読み替える（note の入口と同じ向き）。ほかの入口はそのまま
 */
export function viewTypeForFile(viewType: string, filePath: string): string {
  if (viewType === MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE && !filePath.toLowerCase().endsWith(".md")) {
    return MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE;
  }
  return viewType;
}

/**
 * その種類の本文を開くときの、既定の入口（設計書6.70・6.109）。
 *
 * **台本だけ脚本の面（縦書きが既定）で開く**（作者の指定、2026-09-04 に縦書き、
 * 2026-12-06 に脚本の面）。台本は縦書きで組むのが普通で、横書きで開くと書き出しの
 * 一行目から向きを直すことになる。ほかの種類はこれまでどおり横書き（向きは
 * `core/workKind.ts` の `vertical` が持つ。縦の種類は今は台本だけ）。
 *
 * **形式ではなく種類で決める**（0.81.0〜）。形式が「脚本」の作品は、
 * 種類を読む側（`resolveWorkKind`）が台本へ読み替えるので、ここへは
 * 台本として届く。
 *
 * **これは、作者がまだ何も選んでいないときの既定だけ。** 作品の記録・種類の記録を見る入口は
 * `features/openingFace.ts` の `openingViewTypeOf`（開く所はそちらを通す）。
 */
export function manuscriptViewTypeFor(kind?: WorkKindKey): string {
  if (kind === "script") return MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE;
  return kind && workKindDef(kind).vertical
    ? MANUSCRIPT_EDITOR_VIEW_TYPE
    : MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE;
}

/** その入口の画面 */
export function faceOfViewType(viewType: string | undefined): ManuscriptFace | undefined {
  switch (viewType) {
    case MANUSCRIPT_EDITOR_VIEW_TYPE:
      return "vertical";
    case MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE:
      return "horizontal";
    case MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE:
      return "script";
    case MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE:
      return "note";
    default:
      return undefined;
  }
}

/** 縦書き・横書きだけの入口（縦書か横書） */
export function viewTypeForDirection(vertical: boolean): string {
  return vertical ? MANUSCRIPT_EDITOR_VIEW_TYPE : MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE;
}

/**
 * 作者が選んだものから決まる入口（設計書6.25.5「開くときの決め方」）。何も選んでいなければ undefined。
 *
 * 作品が記録した画面 → 同じ種類で最後に選んだ向き（この PC）の順。
 * - note の入口は `.md` だけ。`.txt` は横書
 * - **台本の作品は、note を選んだときのほかは脚本の画面のまま**。種類をあとから台本へ変えた作品が、小説だった
 *   ころに選んだ縦書で開いて、柱・ト書きのボタンが無い画面になるのを防ぐ
 */
export function decidedViewTypeFor(input: {
  filePath: string;
  kind: WorkKindKey | undefined;
  remembered: ManuscriptFace | undefined;
  /** 同じ種類で最後に選んだ向き。まだ無ければ undefined */
  kindVertical: boolean | undefined;
}): string | undefined {
  const { kind, remembered, kindVertical } = input;
  const markdown = input.filePath.toLowerCase().endsWith(".md");
  if (remembered === "note" && markdown) return MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE;
  if (kind === "script" || remembered === "script") return MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE;
  const vertical = rememberedDirection(remembered, kind) ?? kindVertical;
  return vertical === undefined ? undefined : viewTypeForDirection(vertical);
}

/**
 * 作品が記録した画面から決まる、縦書・横書の画面の向き（true なら縦書き）。決まらなければ undefined
 * （まだ選んでいない・脚本の向きは種類の記録が持つ・台本の作品）
 */
export function rememberedDirection(
  remembered: ManuscriptFace | undefined,
  kind: WorkKindKey | undefined
): boolean | undefined {
  if (kind === "script" || remembered === undefined || remembered === "script") return undefined;
  return remembered === "vertical";
}

/**
 * 開いていない話へ飛ぶとき（提案パネル・校正・メモパネルの行など）の入口。
 *
 * **脚本の面かどうかは、行き先の作品の種類で決める**（設計書6.70.3）。いま書いている
 * 向き（`writing`。前に出ている原稿エディターの入口）は、縦・横のあいだでだけ使う——
 * 前の画面の入口をそのまま使うと、脚本の面から小説の話へ飛んだときに小説が脚本の組みで
 * 開き、横書きの小説から台本の話へ飛んだときに脚本の面が出ない。脚本の面は縦書きの
 * 入口と同じく設定で向きを決めるので、縦・横の話へ持って行くときは縦書きの入口に読む。
 * 作品の話でないファイル（`inWork` が偽）は、脚本の面にしない。
 *
 * **作者が選んだ画面（作品の記録・種類の記録）があれば、そちらが先**（`decidedOpeningViewType`）。ここは、まだ
 * 何も選んでいない作品の話のときだけ使う。
 *
 * @returns 決められなければ undefined（作品の話でなく、書いている向きも無い）
 */
export function revealViewTypeFor(
  kind: WorkKindKey | undefined,
  inWork: boolean,
  writing: string | undefined
): string | undefined {
  if (inWork && kind === "script") return MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE;
  /*
    note の面は横書きの入口と同じ向き。開いていない話（.txt のこともある）を note の面で
    開くと、小説の話が note の組みで出るうえ、.txt は note の入口が受けない
  */
  const orientation =
    writing === MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE
      ? MANUSCRIPT_EDITOR_VIEW_TYPE
      : writing === MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE
        ? MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE
        : writing;
  return orientation ?? (inWork ? manuscriptViewTypeFor(kind) : undefined);
}
