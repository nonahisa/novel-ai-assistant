import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { exclusiveLabelOf } from "../../../src/core/exclusiveCommands";
import { PROOFREADING_SUITE_COMMAND } from "../../../src/core/proofreadingSuite";

/**
 * 走らなかった段の走らせ直しも、命令の包みを通す（設計書6.120.7）。
 *
 * 校正のまとめ実行と支援機能全工程実行には、AI が使えずに走らなかった段だけを
 * 走らせ直す道が3つある（終わりのまとめの［鍵を直して、走らなかった分だけ
 * 走らせる］×2、鍵を登録し直したあとの一度だけの問い）。**ここで関数
 * （`runProofreadingSuite` / `runFinishNewWork`）を直に呼ぶと、命令の包み
 * （`extension.ts` の `registerCommand`）を通らない。** 種類の関門・AI の関所・
 * 前提の関門・実行中の札・記録の書き先・終わりの知らせがどれも効かず、
 * まとめ実行がもう一度走っている最中でも走らせ直しが重なって始まった。
 *
 * `activate` は単体で動かせないので、ソースの字で繋がりを見る。
 */

const SRC = resolve(__dirname, "../../../src");
const extension = readFileSync(resolve(SRC, "extension.ts"), "utf8");

/** `name(` の呼び出しの位置（import の行の `name,` は数えない） */
function callSites(source: string, name: string): number[] {
  const sites: number[] = [];
  const pattern = new RegExp(`\\b${name}\\(`, "g");
  for (const match of source.matchAll(pattern)) sites.push(match.index ?? 0);
  return sites;
}

/** その位置を囲む、いちばん近い `registerCommand(` の第1引数の頭 */
function enclosingCommandHead(source: string, at: number): string {
  const start = source.lastIndexOf("registerCommand(", at);
  if (start < 0) return "";
  return source.slice(start + "registerCommand(".length, at).trimStart();
}

describe("走らせ直しは、命令の包みを通す", () => {
  test("校正のまとめ実行の関数を呼ぶのは、その命令の受け手の1か所だけ", () => {
    const sites = callSites(extension, "runProofreadingSuite");
    expect(sites).toHaveLength(1);
    expect(enclosingCommandHead(extension, sites[0])).toMatch(
      /^PROOFREADING_SUITE_COMMAND,/
    );
  });

  test("支援機能全工程実行の関数を呼ぶのは、その命令の受け手の1か所だけ", () => {
    const sites = callSites(extension, "runFinishNewWork");
    expect(sites).toHaveLength(1);
    expect(enclosingCommandHead(extension, sites[0])).toMatch(
      /^FINISH_NEW_WORK_COMMAND,/
    );
  });

  test("走らせ直しは、それぞれの命令を executeCommand で呼ぶ", () => {
    expect(extension).toMatch(
      /executeCommand\(\s*PROOFREADING_SUITE_COMMAND,/
    );
    expect(extension).toMatch(/executeCommand\(\s*FINISH_NEW_WORK_COMMAND,/);
  });

  test("命令の受け手は、走らせ直しの印を core の見分け関数で読む", () => {
    for (const head of [
      "PROOFREADING_SUITE_COMMAND,\n      async (node",
      "registerCommand(FINISH_NEW_WORK_COMMAND, async (node",
    ]) {
      const start = extension.indexOf(head);
      expect(start, head).toBeGreaterThan(-1);
      const next = extension.indexOf("registerCommand(", start + head.length);
      const body = extension.slice(start, next < 0 ? undefined : next);
      expect(body, head).toMatch(/skippedRerunOf[<(]/);
    }
  });

  test("校正のまとめ実行は、実行中の札の対象（走らせ直しも重ならない）", () => {
    expect(exclusiveLabelOf(PROOFREADING_SUITE_COMMAND)).toBeDefined();
  });
});
