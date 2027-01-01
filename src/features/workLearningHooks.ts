// ログの書き先：呼ぶ側が向ける——原稿の同期の途中と終わりに呼ばれ、同期が関わる作品のログへ向けてある
import { logFailure } from "../core/logger";

/**
 * 原稿の送信・同期のあとに、学習した文字変換の同期（`imeWorkLearning.ts`。設計書5.5.23）を差し込む口。
 *
 * 送信の道は5つ（［保存・同期］・単独の送信・自動の送り直し・開いたときの点検の2か所）あり、どれも git の部品しか知らない。
 * ここに登録されたものだけを呼ぶので、**登録していない環境（試験・ブラウザ版・IME の無いパソコン）では何も起きない**。
 * 失敗はログだけにして、**原稿の同期の結果を変えない**
 */
export interface WorkLearningHooks {
  /** 原稿を送り終えた直後（置き場の根） */
  afterPush(root: string): Promise<void>;
  /** 作者が押した同期が終わったとき（そろえようとした置き場の根） */
  afterSync(roots: readonly string[]): Promise<void>;
}

let hooks: WorkLearningHooks | undefined;

export function setWorkLearningHooks(next: WorkLearningHooks | undefined): void {
  hooks = next;
}

const quietly = async (run: (() => Promise<void>) | undefined): Promise<void> => {
  try {
    await run?.();
  } catch (error) {
    logFailure("学習した文字変換の同期", { 詳細: error instanceof Error ? error.message : String(error) });
  }
};

export const workLearningAfterPush = (root: string): Promise<void> => quietly(hooks && (() => hooks!.afterPush(root)));

export const workLearningAfterSync = (roots: readonly string[]): Promise<void> =>
  quietly(hooks && (() => hooks!.afterSync(roots)));
