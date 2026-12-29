import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decideWorkTarget } from "../../../src/core/workTarget";

/**
 * 直前に使っていた作品を既定にする（作者の裁定 J13、2026-09-26）。
 *
 * 作者の希望は「直前の作品を既定にして、変えたいときだけ選び直す形が負担は軽い」。
 * はじめは一覧を毎回出し、直前の作品を先頭に置いていた。いまは「選んだ作品」が
 * それに当たり、名前がメニューに出ているので、**一覧を出さずにその作品で動く**
 * （設計書6.124.5）。直前の作品を先頭に並べる関数（`orderByLastWork`）は、一覧が
 * 出るのが作品を選んでいないときだけになったので無くした。
 */
const WORKS = ["w-1", "w-2", "w-3"];

const source = readFileSync(
  resolve(__dirname, "../../../src/extension.ts"),
  "utf8"
);

/** コマンドの登録から、次の登録までを切り出す */
function commandBody(id: string): string {
  // 呼び出し（executeCommand）ではなく、登録の所を探す
  const start = source.search(
    new RegExp(`registerCommand\\(\\s*"${id.replace(/\./g, "\\.")}",`)
  );
  expect(start, `${id} の登録が見つからない`).toBeGreaterThan(0);
  const next = source.indexOf("registerCommand(", start + 1);
  return source.slice(start, next === -1 ? undefined : next);
}

describe("選んだ作品を既定にする", () => {
  test("訊かずに、選んだ作品で動く", () => {
    expect(
      decideWorkTarget({ registeredIds: WORKS, selectedWorkId: "w-3" })
    ).toMatchObject({ kind: "use", workId: "w-3" });
  });

  test("検知と伏線の操作は、既定を使う側に入っている", () => {
    for (const id of [
      "novelai.checkTypos",
      "novelai.checkProofread",
      "novelai.checkContradictions",
      "novelai.checkFactContradictions",
      "novelai.openForeshadows",
      "novelai.setForeshadowStatus",
      "novelai.checkForeshadows",
      "novelai.checkForeshadowResolution",
    ]) {
      expect(commandBody(id), id).toMatch(/resolveWork\([^)]*preferLast: true/);
    }
  });

  test("作品に手を加える操作は、メニューの外からなら必ず訊く", () => {
    expect(
      decideWorkTarget({
        registeredIds: WORKS,
        selectedWorkId: "w-3",
        preferLast: false,
      })
    ).toEqual({ kind: "ask" });
    // 改行の統一・文字コードの変換・作品名の変更・投稿の2つ
    for (const id of [
      "novelai.renameWork",
      "novelai.unifyEol",
      "novelai.convertToUtf8",
      "novelai.postingAndReaders",
    ]) {
      expect(commandBody(id), id).toMatch(/preferLast: false/);
    }
  });
});

describe("覚えるのは、作者が選んだときだけ", () => {
  test("選ぶ一覧で選んだ作品は、選んだ作品になる（次の操作でもう一度訊かない）", () => {
    const start = source.indexOf("async function resolveWorkUnrouted(");
    const body = source.slice(start, source.indexOf("\n}\n", start));
    expect(body.match(/return rememberPickedWork\(/g)).toHaveLength(2);
  });

  test("右クリックや知らせから渡された作品では替えない", () => {
    const start = source.indexOf("async function resolveWork(");
    const body = source.slice(start, source.indexOf("\n}\n", start));
    expect(body).not.toContain("select(");
    expect(body).not.toContain("rememberPickedWork");
  });
});
