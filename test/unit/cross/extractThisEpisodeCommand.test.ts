import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { COMMAND_COVERAGE } from "../../../src/core/commandCoverage";
import { describeBlocked, isCommandAllowed } from "../../../src/core/editorMode";
import { exclusiveLabelOf } from "../../../src/core/exclusiveCommands";
import {
  isCommandVisibleForKind,
  kindFeatureOfCommand,
} from "../../../src/core/workTypeVisibility";

/**
 * 「設定一括抽出（この話）」のコマンドの配線（作者の頼み 2026-12-23。設計書6.17.2）。
 *
 * `activate` は単体では動かせないので、登録の中身は**書いてある形**で見る
 * （`extractCancelOutcome.test.ts` と同じ）。
 */

const COMMAND = "novelai.extractSettingsEpisode";
const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
  contributes: {
    commands: Array<{ command: string; title: string }>;
    menus: Record<string, Array<{ command?: string; when?: string }>>;
  };
};
const extension = readFileSync("src/extension.ts", "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/.*$/gm, "");

function registration(): string {
  const at = extension.indexOf(`"${COMMAND}",`);
  expect(at).toBeGreaterThan(-1);
  return extension.slice(at, extension.indexOf("registerCommand(", at));
}

describe("設定一括抽出（この話）のコマンド", () => {
  test("名前は、パレット・2度押しの断り・区分の表で同じ", () => {
    const title = manifest.contributes.commands.find((entry) => entry.command === COMMAND)?.title;
    expect(title).toBe("設定一括抽出（この話）");
    expect(exclusiveLabelOf(COMMAND)).toBe(title);
    expect(COMMAND_COVERAGE[COMMAND].label).toBe(title);
  });

  test("編集者モードでは、パレットに出さず、呼ばれても動かさない", () => {
    expect(isCommandAllowed(COMMAND, "editor")).toBe(false);
    expect(
      manifest.contributes.menus.commandPalette
        .filter((entry) => entry.command === COMMAND)
        .map((entry) => entry.when)
    ).toEqual(["!novelai.editorMode"]);
    expect(describeBlocked(COMMAND)).toContain("設定資料を変更できません");

    const body = registration();
    expect(body.indexOf("isEditorMode()")).toBeGreaterThan(-1);
    expect(body.indexOf("isEditorMode()")).toBeLessThan(body.indexOf("extractCharacters("));
  });

  test("エッセイ・歌詞の作品では使わない（作品全体の一括抽出と同じ）", () => {
    expect(kindFeatureOfCommand(COMMAND)).toBe(kindFeatureOfCommand("novelai.extractSettings"));
    expect(isCommandVisibleForKind(COMMAND, "lyrics")).toBe(false);
    expect(isCommandVisibleForKind(COMMAND, "novel")).toBe(true);
  });

  test("打った字を文書へ当て終えてから未保存を数え、この話を渡し、別の作品を訊かない", () => {
    const body = registration();
    expect(body.indexOf("settleManuscriptsOf(")).toBeGreaterThan(-1);
    expect(body.indexOf("settleManuscriptsOf(")).toBeLessThan(body.indexOf("preparePresave("));
    expect(body).toMatch(/episode: request/);
    expect(body).not.toContain("resolveWork(");
  });

  test("後始末は作品全体の一括抽出と同じ（資料の作り直し・一覧・印・用語の色）", () => {
    const body = registration();
    for (const step of [
      "treeProvider.refresh(work.id)",
      "refreshActionBadges(work.id)",
      "highlighter.invalidate()",
      "generateSettingsDocs(work, { silent: true })",
    ]) {
      expect(body, step).toContain(step);
    }
  });
});
