import * as vscode from "vscode";
import { putBackInterrupted } from "../core/caseTwins";
import type { GitCommandRunner } from "../core/git";
import { commitAll, withIndexLeft, type CommitAllOptions, type GitSetupResult } from "../core/gitSetup";
import { massDeletionPaths, type MassDeletion } from "../core/massDelete";
import {
  MASS_DELETION_UNKNOWN,
  massDeletionDeclined,
  massDeletionNotSent,
  massDeletionQuestion,
  massDeletionStopped,
  type MassDeletionStep,
  type SendPlace,
} from "../core/massDeleteText";
import { normalizeForComparison } from "../core/paths";
import { findMassDeletion } from "../core/recordGuard";
import { readRepoTop } from "../core/repoTop";
import { POSTINGS_NOT_SETTLED, settlePostingsBeforeRecord } from "./postingPlace";
import { parkStrandedDraft } from "./strandedDraftNotice";

/**
 * 消えた物が多すぎるときに作者へ確かめる窓と、その答えの持ち回り（設計書5.5.22）。
 *
 * 判定は `core/massDelete.ts`、文は `core/massDeleteText.ts`。ここは訊くことと、答えたあとの続け方だけを持つ。
 */

/**
 * 作者が［自分で消した］と答えた道（置き場の根ごと）。
 *
 * 記録で答えた直後の送信でもう一度訊かない・回線が無くて送れなかった分を自動の送り直しが止めないために要る。
 * **送れたら忘れる**（`forgetSentDeletions`。作者が押した送信も、自動の送り直しも）。戻した話が、あとからほかの道で消えて記録されたとき、
 * 前の答えで黙って送らないため。
 * **起動し直しても忘れる**——そのときは自動では送らずに知らせ、［保存・同期］でもう一度訊く（安全な側）
 */
const accepted = new Map<string, Set<string>>();

/** 確かめの窓。押さずに閉じたら「消していない」と同じ */
async function askMassDeletion(found: MassDeletion, step: MassDeletionStep, place: SendPlace = "sync"): Promise<boolean> {
  const text = massDeletionQuestion(found, step, place);
  // 先に並べたボタンが Enter の押し先になる。**消す側を先に置かない**
  const picked = await vscode.window.showWarningMessage(
    text.message,
    { modal: true, detail: text.detail },
    text.keep,
    text.proceed
  );
  return picked === text.proceed;
}

/**
 * 記録する。まとめて消えた形なら作者に訊き、**［自分で消した］のあとは最初から集め直す**
 * ——窓を出している間に話が戻る・別の話が消えることがあるため。見せていない物が消えていれば、もう一度訊く
 */
export async function commitAllAsking(
  cwd: string,
  message: string,
  run: GitCommandRunner,
  step: MassDeletionStep,
  options: Pick<CommitAllOptions, "acceptMarkers"> & {
    /** どの操作の記録か。窓のボタンと、断ったあとの戻し方が変わる */
    place?: SendPlace;
  } = {}
): Promise<GitSetupResult> {
  const { place, ...commitOptions } = options;
  await parkStrandedDraft(cwd, run);
  const root = await readRepoTop(cwd, run);
  // 取り込みが途中で切れて外したままの名前を、「消した」と記録しない（受付 T0113）
  if (root) await putBackInterrupted(root, run);
  if (root && !(await settlePostingsBeforeRecord(root, run))) return { ok: false, stopped: true, detail: POSTINGS_NOT_SETTLED };
  let agreed: string[] = [];
  for (;;) {
    const result = await commitAll(cwd, message, run, { ...commitOptions, acceptDeleted: agreed });
    if (!result.massDeletion) {
      if (result.ok && agreed.length > 0) await remember(cwd, run, agreed);
      return result;
    }
    if (!(await askMassDeletion(result.massDeletion, step, place))) {
      const declined = massDeletionDeclined(result.massDeletion, step, place);
      return { ...result, detail: result.indexLeft ? withIndexLeft(declined) : declined };
    }
    agreed = massDeletionPaths(result.massDeletion);
  }
}

/** 送る前に止めたわけ */
export interface SendStop {
  /** 作者に見せる文 */
  reason: string;
  /**
   * 同じ記録では何度試しても止まるか。真なら自動の道は覚えて、作者が押すまで試さない（`PushRejectionMemory`）。
   * 偽は git が答えなかっただけなので、次の機会に試す
   */
  lasting: boolean;
}

/**
 * 送る前に、記録済みで送っていない分にまとめて消えた形が無いかを見る。**止めるときだけ、そのわけ**を返す。
 *
 * 記録の前にも見ているが、ほかの道（VS Code のソース管理・前のバージョン・復元）で記録された分はここでしか止まらない。
 * `ask` は、作者が押した道だけ真にする。自動の道では訊かずに送らない
 */
export async function checkDeletionBeforeSend(
  cwd: string,
  run: GitCommandRunner,
  ask: boolean,
  /** どの操作の送信か。知らせの「次に押す所」が変わる */
  place: SendPlace = "sync"
): Promise<SendStop | undefined> {
  const first = await findMassDeletion(cwd, run, "unsent");
  if (!first.ok) return { reason: MASS_DELETION_UNKNOWN, lasting: false };
  if (!first.value) return undefined;
  const key = normalizeForComparison(await readRepoTop(cwd, run));
  const rest = await findMassDeletion(cwd, run, "unsent", accepted.get(key));
  if (!rest.ok) return { reason: MASS_DELETION_UNKNOWN, lasting: false };
  if (!rest.value) return undefined;
  if (!ask) return { reason: massDeletionStopped(rest.value, place), lasting: true };
  if (!(await askMassDeletion(rest.value, "send", place))) {
    return { reason: massDeletionNotSent(rest.value, place), lasting: true };
  }
  add(key, massDeletionPaths(rest.value));
  return undefined;
}

/**
 * 送信が済んだので、その置き場の［自分で消した］の答えを忘れる。**送れたと分かったあとだけ呼ぶ**
 * ——送れなかった回で忘れると、押し直すたびに同じことを訊き、自動の送り直しも止まる
 */
export async function forgetSentDeletions(cwd: string, run: GitCommandRunner): Promise<void> {
  if (accepted.size > 0) accepted.delete(normalizeForComparison(await readRepoTop(cwd, run)));
}

async function remember(cwd: string, run: GitCommandRunner, paths: readonly string[]): Promise<void> {
  add(normalizeForComparison(await readRepoTop(cwd, run)), paths);
}

function add(key: string, paths: readonly string[]): void {
  accepted.set(key, new Set([...(accepted.get(key) ?? []), ...paths]));
}
