import { describe, expect, test } from "vitest";
import { srcSources } from "../support/srcSources";

/**
 * 走査（`scanWork`）の呼び手の表（設計書5.4.1「読めないフォルダーを、無いとみなさない」。2026-12-24）。
 *
 * 走査は、読めないフォルダーがあっても残りの話を返す。**新しい呼び手を足したら、下のどれかに決めて載せる。**
 *
 * - 止める：抜けたまま形になる（書き出し・投稿）か、「無い」をもとに番号を振る・足す・片づける
 * - そのつど：作者が押した操作で、残りの話で進めて害が無い（検知・抽出・AI への頼み）
 * - 1度だけ：画面や裏の走査。知らせは同じ場所で1度だけ
 *
 * 1つのファイルに違う扱いが混ざるときは、重いほうに載せる。
 */
const STOPS = [
  "src/extension.ts",
  "src/features/backupDrop.ts",
  "src/features/chaptersFromHeadings.ts",
  "src/features/exportEpub.ts",
  "src/features/exportNeopageImport.ts",
  "src/features/exportPdf.ts",
  "src/features/importChaptersFromBackup.ts",
  "src/features/importNoteBackup.ts",
  "src/features/importOutboxInbox.ts",
  "src/features/manuscriptEditor.ts",
  "src/features/photoTranscribe.ts",
  "src/features/postedReview.ts",
  "src/features/postingKit.ts",
  "src/features/proposeChapters.ts",
  "src/features/wordDrop.ts",
];
/** 止めないが、読めないフォルダーを自分で見て、控えめな側へ倒す */
const LOOKS = [
  // 扉絵を動かさず写す側へ
  "src/features/episodeCopy.ts",
  // 名前が変わった話の確かめをしない
  "src/features/episodeRenameWatch.ts",
  // 数えていないことを確かめの窓・シートに書く
  "src/features/setMemoMarkers.ts",
  "src/features/targetSheetWritten.ts",
  // 話数の照合をしない
  "src/features/settingsPanel.ts",
  "src/features/postingCopyRegistered.ts",
];
const ANNOUNCES = [
  "src/features/applySettingsRuby.ts",
  "src/features/checkDeviations.ts",
  "src/features/checkEpisodePlot.ts",
  "src/features/checkForeshadows.ts",
  "src/features/checkIjiDokun.ts",
  "src/features/checkLocationConsistency.ts",
  "src/features/checkNotation.ts",
  "src/features/checkOpening.ts",
  "src/features/checkProofread.ts",
  "src/features/checkTypos.ts",
  "src/features/convertToUtf8.ts",
  "src/features/eolUnify.ts",
  "src/features/extractCharacters.ts",
  "src/features/generateAnnouncement.ts",
  "src/features/generateBlurb.ts",
  "src/features/generatePlot.ts",
  "src/features/parenRubyPanel.ts",
  "src/features/speakerListPanel.ts",
  "src/features/generateSynopses.ts",
  "src/features/manuscriptChunks.ts",
  "src/features/nameCheck.ts",
  "src/features/nameRename.ts",
  "src/features/readerTargetDiagnosis.ts",
  "src/features/resolveConflicts.ts",
  "src/features/reviewProposals.ts",
  "src/features/runRequestRunners.ts",
  "src/features/runRequestSettings.ts",
  "src/features/titleFit.ts",
  "src/features/voiceCastSpeakers.ts",
];
const QUIET = [
  "src/core/manuscriptSources.ts",
  "src/core/synopsisChapters.ts",
  "src/features/allWorksWritingStatsPanel.ts",
  "src/features/chronicleEdit.ts",
  "src/features/chroniclePanel.ts",
  "src/features/contestForecast.ts",
  "src/features/contestGoalReport.ts",
  "src/features/contestImport.ts",
  "src/features/diagnoseWeb.ts",
  "src/features/epubEditorPanel.ts",
  "src/features/extractThisEpisode.ts",
  "src/features/extractionFreshness.ts",
  "src/features/imeCurrentWork.ts",
  "src/features/importPosted.ts",
  "src/features/plotModePanel.ts",
  "src/features/proofreadingSuite.ts",
  "src/features/resumeWriting.ts",
  "src/features/sceneMemoPanel.ts",
  "src/features/scheduleData.ts",
  "src/features/schedulePanel.ts",
  "src/features/setPlotBasics.ts",
  "src/features/typoCheckScope.ts",
  "src/features/workChatPanel.ts",
  "src/features/writingStatsPanel.ts",
  "src/views/workTree.ts",
];

function bodyOf(file: string): string {
  const found = srcSources().find((source) => `src/${source.file}` === file);
  if (!found) throw new Error(`${file} が無い`);
  return found.body;
}

describe("走査の呼び手は、読めないフォルダーの扱いを決めてある", () => {
  test("呼び手は、表のどれか1つに載っている", () => {
    const callers = srcSources()
      .filter(({ file }) => !file.startsWith("test/") && file !== "core/scanner.ts")
      .filter(({ body }) => /\bscanWork\(/.test(body))
      .map(({ file }) => `src/${file}`)
      .sort();
    expect([...STOPS, ...LOOKS, ...ANNOUNCES, ...QUIET].sort()).toEqual(callers);
  });

  test("「止める」は、止める文を組んでいる", () => {
    for (const file of STOPS) expect(bodyOf(file), file).toContain("unreadableFolderStop(");
  });

  test("「控えめな側へ倒す」は、読めなかったフォルダーを見ている", () => {
    for (const file of LOOKS) expect(bodyOf(file), file).toContain("unreadableFolders");
  });

  test("「そのつど」は、知らせる印を付けて走査している", () => {
    for (const file of ANNOUNCES) expect(bodyOf(file), file).toMatch(/scanWork\([^)]*announce:/);
  });
});
