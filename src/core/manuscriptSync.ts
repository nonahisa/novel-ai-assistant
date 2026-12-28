import type { GitSyncStatus } from "./git";

/**
 * 原稿エディターの［保存・同期］（作者の決定 2026-12-28、D0143。設計書6.124.4）の判断。
 *
 * 同期先のある作品だけ、上の1行の［保存］が［保存・同期］になり、保存のあと**開いている作品の
 * 置き場だけ**を同期する。ここは VS Code に依存しない判断だけを持つ（`core/git.ts` は型だけを読む。
 * 値を読むと、ブラウザ版で `node:child_process` に届く）。
 */

/** 「同期先があるか」を決める材料。どれも、すでに持っている値を読むだけ（git を新しく呼ばない） */
export interface SyncTargetFacts {
  /** git や手元の待ち受けを使えるか（ブラウザ版では使えない） */
  canRunProcesses: boolean;
  /** 登録した作品の中の原稿か */
  hasWork: boolean;
  /** 送り先が Google ドライブの作品か */
  isDriveWork: boolean;
  /** 同期の見張りが持っている状態の種類。まだ読めていなければ undefined */
  gitKind: GitSyncStatus["kind"] | undefined;
}

/**
 * 同期先があるか。**分からないときは「無い」**（［保存］のまま）——「同期」と書いて押させ、
 * 何も送らないより、保存だけと見えているほうが間違えない。
 *
 * `no_upstream`（リモートはあるが、まだ1度も送っていない）は「ある」に入れる。押すと、止まった
 * 理由と次に押すボタン（［GitHub初期設定］）が出る。`detached` は送る先のブランチが決まらないので
 * 「無い」
 */
export function hasSyncTarget(facts: SyncTargetFacts): boolean {
  if (!facts.canRunProcesses || !facts.hasWork) return false;
  if (facts.isDriveWork) return true;
  return facts.gitKind === "tracked" || facts.gitKind === "no_upstream";
}

/**
 * 保存のあとに同期する約束。**同じ画面で1つだけ持つ。**
 *
 * 続けて2回押しても、同期を始めるのは1回だけにする（あとの押し直しの保存が済んでから）。
 * 保存できなかった・画面が待ちきれなかったときは約束を捨てる——残すと、次の Ctrl+S が同期を
 * 始めてしまう。
 */
export interface SyncAfterSave {
  /** ［保存・同期］が押された。`seq` は保存の頼みの番号 */
  ask(seq: number): void;
  /** 画面が保存の返事を待ちきれなかった */
  cancel(): void;
  /** その番号の保存が終わった。いま同期を始めてよければ true（約束はここで使い切る） */
  settle(seq: number, saved: boolean): boolean;
}

export function createSyncAfterSave(): SyncAfterSave {
  let asked: number | undefined;
  return {
    ask: (seq) => {
      asked = seq;
    },
    cancel: () => {
      asked = undefined;
    },
    settle: (seq, saved) => {
      // もっと新しい押し直しがある。始めるのはそちらの保存が済んでから
      if (asked === undefined || seq < asked) return false;
      asked = undefined;
      return saved;
    },
  };
}

/** `novelai.saveAndSync` へ渡す、対象を1作品に絞る引数の鍵 */
const ONLY_WORK_KEY = "syncOnlyWorkId";

/**
 * `novelai.saveAndSync` を1作品に絞る引数。
 *
 * **作品の節点（`{ type: "work", work }`）の形にしない。** メニューや右クリックが選んだ作品を
 * 命令へ渡すときの形で（`extension.ts` の `selectedWorkRefFor`）、同じ形で絞ると、メニューの
 * ［保存・同期］まで1作品だけになりうる
 */
export function syncOnlyWorkArgs(workId: string): Record<string, string> {
  return { [ONLY_WORK_KEY]: workId };
}

/** 絞る作品の ID。原稿エディターから来た引数でなければ undefined（今までどおり全部） */
export function syncOnlyWorkId(arg: unknown): string | undefined {
  if (typeof arg !== "object" || arg === null) return undefined;
  const id = (arg as Record<string, unknown>)[ONLY_WORK_KEY];
  return typeof id === "string" && id !== "" ? id : undefined;
}
