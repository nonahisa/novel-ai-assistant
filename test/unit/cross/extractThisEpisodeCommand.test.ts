import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { allActions } from "../../../src/core/actionTree";
import { runnableFeatures } from "../../../src/core/chatEdit";
import { COMMAND_COVERAGE } from "../../../src/core/commandCoverage";
import { buildFeatureIndex } from "../../../src/core/featureGuide";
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

  test("原稿エディターの［設定一括抽出］は、押した原稿と行を渡して、この命令を呼ぶ", () => {
    const at = extension.indexOf("extractThisEpisode: async (filePath, line) => {");
    expect(at, "原稿エディターからの繋ぎが無い").toBeGreaterThan(-1);
    const wiring = extension.slice(at, extension.indexOf("onManuscriptShown:", at));
    expect(wiring).toContain(`"${COMMAND}"`);
    expect(wiring).toContain("manuscriptNodeFor(command, filePath)");
    expect(wiring).toContain("executeCommand(command, node, { line })");
    // 話として見つからなければ、作品全体へ落とさずに止める
    expect(wiring).toContain("STOP_MANUSCRIPT_COMMAND");
    const node = extension.slice(extension.indexOf("const manuscriptNodeFor = async ("));
    expect(node.slice(0, node.indexOf("new EpisodeNode("))).toContain(`command === "${COMMAND}"`);
  });

  test("相談から来た作品の印を落とさない（落とすと「以降は訊かない」が確認を飛ばす）", () => {
    expect(registration()).toContain("picked?.work?.id === found.id ? picked.work : found");
  });

  test("詳細メニューと相談の目次に、作品全体の「一括抽出」の隣で載る", () => {
    const commands = allActions().map((item) => item.command);
    expect(commands.indexOf(COMMAND)).toBe(commands.indexOf("novelai.extractSettings") + 1);
    const runs = runnableFeatures().map((run) => run.kind);
    expect(runs.indexOf("extractThisEpisode")).toBe(runs.indexOf("extractSettings") + 1);
    // 並ぶ「一括抽出」と見分けるため、メニューの名前は「単話プロット」と同じ言い方（作者の答え 2026-12-24）。
    // 相談がボタンの名前で訊かれても引けるよう、目次には原稿エディターのボタンの名前も添える
    expect(allActions().find((item) => item.command === COMMAND)?.label).toBe("単話設定抽出");
    expect(buildFeatureIndex("author")).toContain("単話設定抽出（原稿エディターでは［設定一括抽出］）");
  });

  test("説明の束に、ほかの入口の名前（ボタンとコマンドパレット）が載っている", () => {
    const detail = allActions().find((item) => item.command === COMMAND)?.detail ?? "";
    expect(detail).toContain("原稿エディターの［補助］→［設定一括抽出］");
    expect(detail).toContain("コマンドパレットの「設定一括抽出（この話）」");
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
