// ログの書き先：作品が定まらない——並びの読み直しは裏で走るので、走っている処理のログを横取りしない
// （`mainMenuPanel.ts` と同じ理由）
import { describeEditorStatus, judgeEditorProgress, type EditorProgressFacts } from "../core/editorProgress";
import type { ActionCounter } from "../core/actionTree";
import type { WorkMode } from "../core/editorMode";
import { logFailure } from "../core/logger";
import { menuWorkRows, type MainMenuState } from "../core/mainMenuView";
import { readWorkFormat } from "../core/workFormatStore";
import { readWorkKind } from "../core/workKindStore";
import { workTypeColumn } from "../core/workTypeVisibility";
import type { WorkEntry, WorkKindKey } from "../models/types";
import type { WorkFormatKey } from "../core/workFormat";
import type { EditorMenuFacts } from "./editorMenuFacts";

/**
 * メニューの並びを決めるのに要る「いまの状態」を読み集める（設計書6.124.5）。
 *
 * **読めない物は1つずつ「分からない」にする。** 形式・種類が読めなければ絞らず、編集者の台帳が
 * 読めなければどの手順も「まだ」にする。ここで投げると、読めなかった1つのために、
 * 関係の無い操作までメニューから消える。
 */
export interface MainMenuStateDeps {
  /** 選べる作品を読み直す（編集者モードで、参加した作品の印を読む）。作者モードでは呼ばない */
  readJoinedWorks(): Promise<void>;
  /** いま選べる作品。編集者モードでは参加した作品だけ */
  selectableWorks(): readonly WorkEntry[];
  selectedWork(): WorkEntry | undefined;
  mode(): WorkMode;
  runtimeAllowsProcesses(): boolean;
  countOfWork(workId: string, counter: ActionCounter): number;
  readonly version?: string;
  /** 編集者の台帳と同期の状態。編集者モードのときだけ読む */
  readFacts(work: WorkEntry): Promise<EditorMenuFacts>;
  readFormat?(work: WorkEntry): Promise<WorkFormatKey | undefined>;
  readKind?(work: WorkEntry): Promise<WorkKindKey | undefined>;
}

const NOTHING_KNOWN: EditorProgressFacts = { myLocks: [], myProposals: [], seenDecisions: new Set() };

export function createMainMenuStateReader(deps: MainMenuStateDeps): () => Promise<MainMenuState> {
  /** もう記録した失敗。並びは何度も読み直すので、同じ1行でログを埋めない */
  const reported = new Set<string>();
  const reportOnce = (what: string, target: string, error: unknown): void => {
    const reason = error instanceof Error ? (error.stack ?? error.message) : String(error);
    const key = JSON.stringify([what, target, error instanceof Error ? error.message : reason]);
    if (reported.has(key)) return;
    reported.add(key);
    logFailure(what, { 対象: target, 理由: reason });
  };
  const orUnknown = async <T>(what: string, work: WorkEntry, read: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await read();
    } catch (error) {
      reportOnce(what, work.title, error);
      return undefined;
    }
  };

  return async () => {
    const mode = deps.mode();
    if (mode === "editor") await deps.readJoinedWorks().catch(() => undefined);
    // **作品は、待つ前に1度だけ決める。** 読み終えてから取り直すと、前の作品の形式や台帳を
    // 新しい作品の名前の下へ出してしまう（替わっていれば、パネルが読み直す）
    const work = deps.selectedWork();
    const works = menuWorkRows(deps.selectableWorks());
    const [format, kind, facts] = work
      ? await Promise.all([
          orUnknown("メニュー：作品の形式の読み取り", work, () => (deps.readFormat ?? readWorkFormat)(work)),
          orUnknown("メニュー：作品の種類の読み取り", work, () => (deps.readKind ?? readWorkKind)(work)),
          mode === "editor"
            ? orUnknown("メニュー：校閲の進み具合の読み取り", work, () => deps.readFacts(work))
            : undefined,
        ])
      : [undefined, undefined, undefined];
    const column = workTypeColumn(format);
    const editorFacts = facts?.facts ?? NOTHING_KNOWN;
    const progress = judgeEditorProgress(editorFacts);
    return {
      mode,
      runtimeAllowsProcesses: deps.runtimeAllowsProcesses(),
      works,
      ...(work ? { selectedId: work.id } : {}),
      ...(deps.version ? { version: deps.version } : {}),
      ...(column ? { column } : {}),
      ...(kind ? { kind } : {}),
      ...(work ? { counts: (counter: ActionCounter) => deps.countOfWork(work.id, counter) } : {}),
      ...(mode === "editor" && work
        ? { editor: { progress, lines: describeEditorStatus(editorFacts, progress, facts?.rangeText) } }
        : {}),
      onItemFailure: (command, error) => reportOnce("メニューの項目", command, error),
    };
  };
}
