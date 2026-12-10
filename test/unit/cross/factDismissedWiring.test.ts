import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 矛盾検知（事実の照合）で作者が退けた指摘を、次の実行で提案パネルへ並べ直さない
 * （設計書6.88.8）——その配線。
 *
 * 落とす処理そのものは `checkFactContradictionsFlow.test.ts` が見るが、立てるかどうかは
 * 呼ぶ側の1行（`skipDismissed: true`）で決まる。消えても単体テストは通り、画面では
 * 「また並んだ」としか見えない。落とした件数を完了の知らせに出すのも同じ所なので、
 * 黙って減らす形へ戻っていないかも見る。コマンドを動かすのは重いので、ソースの字で見る。
 */

const SRC = resolve(__dirname, "../../../src");
const read = (file: string): string => readFileSync(resolve(SRC, file), "utf8");

/** `novelai.checkFactContradictions` を登録している塊（次の登録の手前まで） */
function commandBlock(): string {
  const source = read("extension.ts");
  const start = source.indexOf('registerCommand(\n      "novelai.checkFactContradictions"');
  expect(start, "コマンドの登録が見つからない").toBeGreaterThan(-1);
  const next = source.indexOf("registerCommand(", start + 1);
  return source.slice(start, next === -1 ? undefined : next);
}

describe("作者が退けた指摘を落とす配線", () => {
  test("提案パネルへ並べるコマンドは、退けた指摘を落とす指定を渡す", () => {
    expect(commandBlock()).toContain("skipDismissed: true");
  });

  test("落とした件数を、完了の知らせに出す（黙って減らさない）", () => {
    const block = commandBlock();
    expect(block).toContain("result.dismissedSkipped");
    expect(block).toContain("result.allowedSkipped");
    expect(block).toContain("describeCandidateCounts(");
  });

  test("外から頼む実行は、作者の判断で減らさない", () => {
    expect(read("features/runRequestRunners.ts")).not.toContain("skipDismissed");
  });
});
