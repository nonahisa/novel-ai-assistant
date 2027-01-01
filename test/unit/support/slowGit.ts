import { afterEach, beforeEach, vi } from "vitest";

/**
 * 本物の git を何度も呼ぶ試験の、時間の上限と、時間切れのあとの守り。
 *
 * 時間切れになった試験は止まらず、続きが裏で動き続ける。作業の場所や窓の代役は試験の間で使い回すので、続きが
 * 次の試験の記録に書き込み、関係の無い試験まで落ちて見える（2027-01-02、配布の検査で全件を2本並べたとき）。
 * 記録の配列を分けても、続きは新しい代役を呼ぶので防げない。時間切れが出たら、そのファイルの残りは飛ばす
 * （ファイルは時間切れの1件で落ちるので、見逃しにはならない）
 */
export function slowGitTests(limitMs = 90_000): void {
  vi.setConfig({ testTimeout: limitMs, hookTimeout: limitMs });
  let timedOut: string | undefined;
  beforeEach((context) => {
    if (timedOut !== undefined) context.skip(`前の試験「${timedOut}」が時間切れで、続きがまだ動いているかもしれません`);
  });
  afterEach((context) => {
    if (context.task.result?.errors?.some((error) => /timed out in \d+ms/i.test(error.message))) timedOut = context.task.name;
  });
}
