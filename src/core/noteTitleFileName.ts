// `./paths` ではなく `./pathText`（vscode を持ち込まない。noteTitle.ts と同じ理由）
import * as path from "./pathText";
import { collectedEpisodeStarts } from "./collectedFile";
import { formatChapterLabel, stripChapterLabel } from "./episodeLabel";
import { parseEpisodeFileName } from "./episodeParser";
import { checkSubtitleRetitle, retitledFileName } from "./episodeRenameName";
import type { MemoMarkers } from "./memoMarkers";
import { episodeBodyFirstLine } from "./metadataParser";
import { toNoteMarkdown } from "./noteMarkdown";

/**
 * 原稿（note）の記事の題（頭の `# 題`）を、ファイル名へ反映する決まりと順番
 * （作者の頼みと答え 2026-12-20「保存のとき訊いて変える」。設計書6.69「記事の題をファイル名へ」）。
 *
 * 名前の組み立ては作品一覧の［ファイル名にサブタイトル付与］と同じ `checkSubtitleRetitle` を通す
 * （写しを作らない）。画面・保存・改名そのものは features/noteTitleRename.ts が持ち、ここは
 * VS Code に依存しない（割り込みの間合いを単体で総当たりするため）。
 */

export type NoteTitleMode = "ask" | "auto" | "off";

/** 設定の値を読む（知らない値は既定の「訊く」。黙って変える側へは倒さない） */
export function noteTitleModeOf(raw: unknown): NoteTitleMode {
  return raw === "auto" || raw === "off" ? raw : "ask";
}

/**
 * ファイル名へ反映する題。反映しない原稿なら undefined。
 *
 * - 頭書き（【タイトル】など）のある原稿：題の在り処が別にある
 * - 合本：どの話の題でファイル名を決めるかが無い
 * - 頭が `# 題` でない・題が空
 *
 * 題の読み方は、note へ貼るときの題と同じ `toNoteMarkdown`（記法は落ちる）。
 */
export function noteHeadTitle(text: string, memoMarkers?: MemoMarkers): string | undefined {
  const body = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (collectedEpisodeStarts(body).length > 0) return undefined;
  if (episodeBodyFirstLine(body) > 0) return undefined;
  return toNoteMarkdown(body, { memoMarkers }).title?.trim() || undefined;
}

/** 題から組み立てた、新しいファイル名（変えなくてよければ none） */
export type NoteTitlePlan =
  | { kind: "none" }
  | { kind: "rename"; title: string; fileName: string }
  | { kind: "refused"; title: string; reason: string };

/** Windows の道の長さの上限（終わりの印を除いた字数）。越える名前は、保存や同期で開けなくなる */
const WINDOWS_PATH_MAX = 259;
/** 1つの名前の上限。Windows は字数、ほかの OS は UTF-8 のバイト数で数える */
const NAME_MAX = 255;

function isWindowsPath(filePath: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(filePath) || filePath.startsWith("\\\\");
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** ファイル名に収まる長さか。**題は切らない**（切った題を作者の題として残さない） */
export function fitsFileNameLength(filePath: string, fileName: string): boolean {
  if (!isWindowsPath(filePath)) return utf8Length(fileName) <= NAME_MAX;
  const folder = filePath.slice(0, filePath.length - path.basename(filePath).length);
  return fileName.length <= NAME_MAX && folder.length + fileName.length <= WINDOWS_PATH_MAX;
}

/**
 * Windows が装置の名前として予約している名前か（`CON.md` も使えない。最初の「.」までで決まる）。
 * ほかの OS では作れるが、作品は機械のあいだで同期するので、どこでも断る
 */
export function isReservedFileName(fileName: string): boolean {
  const head = fileName.split(".")[0].trim();
  return /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9\u00b9\u00b2\u00b3])$/i.test(head);
}

export function planNoteTitleRename(input: {
  filePath: string;
  text: string;
  memoMarkers?: MemoMarkers;
}): NoteTitlePlan {
  const head = noteHeadTitle(input.text, input.memoMarkers);
  if (!head) return { kind: "none" };
  const fileName = path.basename(input.filePath);
  const title = titleForName(head, fileName);
  if (!title) return { kind: "none" };
  if (!retitledFileName(fileName, title)) return { kind: "none" };
  // 記号だけの題は、ファイル名から題として読み戻せず、保存のたびに後ろへ積み重なる
  if (!/[\p{L}\p{N}]/u.test(title)) {
    return { kind: "refused", title: head, reason: "題が記号だけなので、ファイル名にできません。" };
  }
  const check = checkSubtitleRetitle(fileName, title);
  if (!check.ok) return { kind: "refused", title: head, reason: check.reason };
  if (isReservedFileName(check.fileName)) {
    return {
      kind: "refused",
      title: head,
      reason: `「${check.fileName}」は、Windows が別の用途に使う名前です。`,
    };
  }
  if (!fitsFileNameLength(input.filePath, check.fileName)) {
    return {
      kind: "refused",
      title: head,
      reason: "題が長く、ファイル名の長さの上限を超えます。題を短くすると変えられます。",
    };
  }
  // 変えたあとの名前からも、同じ題と読めること。読めないと、保存のたびに名前が変わり続ける
  const again = titleForName(head, check.fileName);
  if (again && retitledFileName(check.fileName, again)) {
    return {
      kind: "refused",
      title: head,
      reason: "この題は、ファイル名にすると題として読み取れなくなります。",
    };
  }
  return { kind: "rename", title: head, fileName: check.fileName };
}

/** 題に「第3話」や日付から書いてあるときは落とす（足すと話数が二重になる。renameWithSubtitle と同じ） */
function titleForName(head: string, fileName: string): string | null {
  return stripChapterLabel(head, formatChapterLabel(parseEpisodeFileName(fileName)));
}

/* ── ［今の名前のまま］の控え ─────────────────────── */

/** 断った題の控え（ファイルの場所の鍵 → 断ったときの題）。古いものから落とす */
export type NoteTitleKept = Array<{ file: string; title: string }>;

export const NOTE_TITLE_KEPT_KEY = "novelai.noteTitleKept";
const KEPT_MAX = 200;

export function parseNoteTitleKept(raw: unknown): NoteTitleKept {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (one): one is { file: string; title: string } =>
      typeof one === "object" &&
      one !== null &&
      typeof (one as { file?: unknown }).file === "string" &&
      typeof (one as { title?: unknown }).title === "string"
  );
}

export function keepNoteTitle(kept: NoteTitleKept, file: string, title: string): NoteTitleKept {
  return [...kept.filter((one) => one.file !== file), { file, title }].slice(-KEPT_MAX);
}

/** 同じファイル・同じ題で断っているか（題を変えたら、また訊く） */
export function isNoteTitleKept(kept: NoteTitleKept, file: string, title: string): boolean {
  return kept.some((one) => one.file === file && one.title === title);
}

/* ── 名前を変える順番 ─────────────────────────── */

/** 名前を変える手順で、呼び出し側（画面と VS Code の文書）に頼むこと */
export interface NoteTitleSwapSteps {
  /** 画面に、打つのを止めて手元の字を全部送ってもらう。変換中などで止められなければ false */
  hold(): Promise<boolean>;
  /** 画面から届いた字を、文書へ当て終わるまで待つ（`settleManuscriptsOf`） */
  settle(): Promise<boolean>;
  /** 未保存の字があるか */
  hasUnsaved(): boolean;
  /** 保存を頼んで待つ。**未保存かどうかに関係なく頼む**（走っている本体の保存に合流するため） */
  save(): Promise<NoteTitleSaveOutcome>;
  /**
   * 保存が走っておらず、最後の保存から十分に間が空いているか。画面を止めすぎていないかもここで見る。
   * **待ちを挟まずに答えること**（改名を始める直前にも見る）
   */
  quiet(): boolean;
  /**
   * これから届く字を、古い名前の文書へ当てずに待たせる。もう届いている字が残っていたら false
   */
  block(): Promise<boolean>;
  /** いまの文書の本文 */
  text(): Promise<string>;
  plan(text: string): NoteTitlePlan;
  /** 変えてよい条件（設定・作品の登録）が、待つ間に変わっていないか。**待ちを挟まずに答えること** */
  allowed(): boolean;
  /** 変える元のファイルが、まだディスクにあるか（画面を止めている間に呼ぶので、一覧の走査は待たない） */
  present(): Promise<FilePresence>;
  /** その名前のファイルがもうあるか */
  exists(fileName: string): Promise<boolean>;
  /** 名前を変える（`applyEpisodeRename`）。**呼ばれたその場で、待ちを挟まずに改名を始めること** */
  rename(fileName: string): Promise<boolean>;
  /** 終わり。変えられなかったときは、画面と待たせた字を元へ戻す */
  finish(renamed: boolean): void;
}

/**
 * 保存を頼んだ結果。refused は保存できなかった、timeout は待つ上限を過ぎた、gone はファイルが
 * もう無いので頼まなかった（頼むと、VS Code が古い名前のファイルを作り直し、同じ話が2つに割れる）、
 * unseen はあるかを見られなかったので頼まなかった
 */
export type NoteTitleSaveOutcome = "saved" | "refused" | "timeout" | "gone" | "unseen";

/** ファイルがあるか。unseen は「無い」ではなく「見られない」（つかまれている・つながらない など） */
export type FilePresence = "there" | "gone" | "unseen";

export type NoteTitleSwapResult =
  | { kind: "renamed"; fileName: string }
  | { kind: "none" }
  | { kind: "refused"; title: string; reason: string }
  /** 手が動いている（変換中・待つ間に字が入った）。少し待てば変えられる */
  | { kind: "busy" }
  /** 変えられなかった。`reason` が無ければ、理由は頼んだ先がもう出している */
  | { kind: "failed"; reason?: string };

export const SAVE_REFUSED_REASON = "保存できなかったため";
export const SAVE_STUCK_REASON = "保存が終わらないため";
export const FILE_MOVED_REASON = "ファイルの場所が変わったため";
export const FILE_UNSEEN_REASON = "ファイルを確かめられないため";

/** 同じ名前のファイルがあるときの理由 */
export function sameNameReason(fileName: string): string {
  return `同じ名前のファイル「${fileName}」があります。`;
}

/**
 * 題を読み直して、名前を変える。
 *
 * **同じ話を2つのファイルに割らない**のが、この順番の理由（設計書5.5.19）。打った字が古い名前の
 * 文書に未保存で残ると、あとで保存したときに古い名前のファイルが戻ってくる。そこで、画面を止める →
 * 届いた字を当て終える → 保存する → これから届く字を待たせる → 題を読む → 変える、の順にし、
 * 最後の確かめから改名までは待ちを挟まない。
 *
 * **走っている保存が改名のあとに書き終わっても、古い名前のファイルが戻る。** 保存は2回頼む（1回目が
 * 参加者の処理中で合流できなくても、2回目が書き込みに合流できることがある）。それでも合流できない
 * 間合いが残るので、最後は `quiet` で決める。保存が動いていたら、画面を戻して出直す（止めたまま待たない）。
 *
 * @param onlyTitle この題のままのときだけ変える（作者に見せた題・作者が保存した題）
 */
export async function runNoteTitleSwap(
  steps: NoteTitleSwapSteps,
  onlyTitle: string
): Promise<NoteTitleSwapResult> {
  let renamed = false;
  try {
    if (!(await steps.hold())) return { kind: "busy" };
    if (!(await steps.settle())) return { kind: "failed" };
    for (let round = 0; round < 2; round++) {
      const before = await steps.text();
      const saved = await steps.save();
      if (saved === "timeout" || saved === "unseen") return { kind: "busy" };
      if (saved === "gone") return { kind: "failed", reason: FILE_MOVED_REASON };
      if (saved === "refused") {
        // 保存を待つ間に続きが入ると、書けていても「できなかった」が返る。本文が同じなら本当に断られた
        if ((await steps.text()) !== before) return { kind: "busy" };
        return { kind: "failed", reason: SAVE_REFUSED_REASON };
      }
      if (!steps.quiet()) return { kind: "busy" };
    }
    if (!(await steps.block())) return { kind: "busy" };
    const text = await steps.text();
    if (steps.hasUnsaved()) return { kind: "busy" };
    const plan = steps.plan(text);
    if (plan.kind !== "rename") return plan;
    if (plan.title !== onlyTitle) return { kind: "none" };
    if (await steps.exists(plan.fileName)) {
      return { kind: "refused", title: plan.title, reason: sameNameReason(plan.fileName) };
    }
    const presence = await steps.present();
    if (presence === "gone") return { kind: "failed", reason: FILE_MOVED_REASON };
    if (presence === "unseen") return { kind: "busy" };
    // 上の待ちの間に、ほかの道（ほかの拡張機能など）で本文が変わっていないか
    if ((await steps.text()) !== text) return { kind: "busy" };
    if (steps.hasUnsaved() || !steps.quiet()) return { kind: "busy" };
    if (!steps.allowed()) return { kind: "failed" };
    renamed = await steps.rename(plan.fileName);
    return renamed ? { kind: "renamed", fileName: plan.fileName } : { kind: "failed" };
  } finally {
    steps.finish(renamed);
  }
}

/* ── 後ろの備え：古い名前が残った・戻ったときの知らせ ─────────── */

/** 古い名前の画面にだけ、保存していない字が残っているとき */
export function oldNameNotice(input: { oldName: string; newName: string }): string {
  return (
    `古い名前「${input.oldName}」の画面に、保存していない字が残っています。保存せずに、その字を「${input.newName}」へ写してください。` +
    "古い名前のファイルができていたら、中を見比べて、残すほうを決めてください。"
  );
}

/** 2つのファイルを並べて見るボタンの名前 */
export const COMPARE_TWO_FILES = "2つの比較";

/**
 * 古い名前と新しい名前のファイルが、両方あるとき。**片づけ方は言わない**——どちらを残すかを決められるのは
 * 作者だけで、知らせを読むまでに名前がまた変わっていることもある。決める手がかりに更新の時刻を添える
 */
export function twoFilesNotice(input: {
  oldName: string;
  newName: string;
  oldTime: string;
  newTime: string;
  /** 古い名前の画面に、保存していない字も残っている */
  unsaved: boolean;
  /** いま古い名前の画面から保存した。入力した文字がどちらに入ったかを言う */
  savedToOld?: boolean;
}): string {
  return (
    // 知らせは畳まれて先頭しか見えないことがある。2つあることを先に、更新の時刻は最後に言う
    "同じ話が2つのファイルにあります。" +
    (input.savedToOld ? `いま保存した内容は、前の名前の「${input.oldName}」に入りました。` : "") +
    (input.unsaved ? `「${input.oldName}」の画面には、保存していない字も残っています。` : "") +
    `［${COMPARE_TWO_FILES}］で中を見比べて、残すほうを決めてください。` +
    `「${input.newName}」は更新 ${input.newTime}、「${input.oldName}」は更新 ${input.oldTime}です。`
  );
}
