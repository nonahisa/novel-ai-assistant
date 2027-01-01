import { describe, expect, test } from "vitest";
import * as fs from "node:fs";

/**
 * プロンプト設計書の形を守る。
 *
 * 作者の指摘（2026-08-27）：「プロンプトに経過がのっているように見えますが、
 * なぜでしょうか？」——**当たっていた。** P-04a では、改訂の経過が
 * コード柵（プロンプト本文を示す枠）の**中**に書かれており、
 * 送っていない文章が送っているように読めた。
 *
 * 実際にAIへ送る文には入っていなかったので害は無かったが、
 * **文書を読んだ人は「これが送られている」と読む。** 目で見つけるのは難しい
 * （柵は128行あり、経過はその真ん中にあった）ので、機械で止める。
 *
 * あわせて、**版が実装とずれていないか**も見る。P-18は実装が3.0なのに
 * 文書は2.0、P-21は実装が3.0なのに文書は1.0のまま止まっていた。
 */

const DOC = "docs/プロンプト設計書.md";
const IDEOGRAPHIC_SPACE = String.fromCharCode(0x3000);
const QUOTE = String.fromCharCode(34);

const lines = fs.readFileSync(DOC, "utf8").split(/\r?\n/);

/** コード柵（```）で囲まれた範囲を取り出す */
function fencedBlocks(): Array<{ start: number; body: string[] }> {
  const blocks: Array<{ start: number; body: string[] }> = [];
  let open: number | undefined;
  lines.forEach((line, index) => {
    if (!/^```/.test(line)) return;
    if (open === undefined) {
      open = index;
      return;
    }
    blocks.push({ start: open + 1, body: lines.slice(open + 1, index) });
    open = undefined;
  });
  expect(open, `${DOC}: 閉じていないコード柵がある`).toBeUndefined();
  return blocks;
}

describe("プロンプト設計書の形", () => {
  test("柵の中に見出しを入れない", () => {
    // 見出しがあるということは、そこは「送っている文」ではない
    const bad = fencedBlocks()
      .filter((block) => block.body.some((line) => /^#{2,6} /.test(line)))
      .map((block) => `${block.start}行目からの柵`);

    expect(
      bad,
      `${DOC}: プロンプト本文の枠に見出しが入っている。` +
        "改訂の経過なら「#### P-XX の経過」へ移してください"
    ).toEqual([]);
  });

  test("柵の中に日付を入れない", () => {
    // 「（2026-08-15で追加）」のような注記も、送っている文ではない
    const bad = fencedBlocks()
      .filter((block) =>
        block.body.some((line) => /20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]/.test(line))
      )
      .map((block) => `${block.start}行目からの柵`);

    expect(
      bad,
      `${DOC}: プロンプト本文の枠に日付が入っている。経過は末尾へ移してください`
    ).toEqual([]);
  });

  /**
   * 文書に書いた version と、実装の定数を突き合わせる。
   *
   * **文書だけを直して定数を上げ忘れる**と、古い指示で作られた応答が
   * キャッシュから返り続ける（鍵は promptVersion|providerId|model|chunkHash）。
   */
  const IMPLEMENTED: Array<[string, string, string]> = [
    ["P-01", "src/prompts/plotAdvice.ts", "PLOT_ADVICE_VERSION"],
    ["P-01b", "src/prompts/plotAdviceDraft.ts", "PLOT_ADVICE_DRAFT_VERSION"],
    ["P-02", "src/prompts/plotReverse.ts", "PLOT_REVERSE_VERSION"],
    ["P-04a", "src/prompts/characterExtract.ts", "CHARACTER_EXTRACT_VERSION"],
    ["P-06", "src/prompts/blurb.ts", "BLURB_VERSION"],
    ["P-07", "src/prompts/synopsis.ts", "SYNOPSIS_VERSION"],
    ["P-09", "src/prompts/typoCheck.ts", "TYPO_CHECK_VERSION"],
    ["P-10", "src/prompts/proofread.ts", "PROOFREAD_VERSION"],
    ["P-11", "src/prompts/deviationCheck.ts", "DEVIATION_CHECK_VERSION"],
    ["P-12", "src/prompts/contradictionCheck.ts", "CONTRADICTION_CHECK_VERSION"],
    ["P-18", "src/prompts/settingsChat.ts", "SETTINGS_CHAT_VERSION"],
    ["P-20", "src/prompts/settingsEnrich.ts", "SETTINGS_ENRICH_VERSION"],
    ["P-21", "src/prompts/workChat.ts", "WORK_CHAT_VERSION"],
    ["P-22", "src/prompts/searchTerms.ts", "SEARCH_TERMS_VERSION"],
    ["P-23", "src/prompts/recheck.ts", "RECHECK_VERSION"],
    ["P-24", "src/prompts/openingCheck.ts", "OPENING_CHECK_VERSION"],
    ["P-25", "src/prompts/foreshadowDetect.ts", "FORESHADOW_DETECT_VERSION"],
    ["P-26", "src/prompts/foreshadowResolve.ts", "FORESHADOW_RESOLVE_VERSION"],
    ["P-27", "src/prompts/episodePlotCheck.ts", "EPISODE_PLOT_CHECK_VERSION"],
    ["P-28", "src/prompts/episodePlotContrast.ts", "EPISODE_PLOT_CONTRAST_VERSION"],
    ["P-29", "src/prompts/nameSuggest.ts", "NAME_SUGGEST_VERSION"],
    ["P-30", "src/prompts/announce.ts", "ANNOUNCE_VERSION"],
    ["P-31", "src/prompts/chapterPropose.ts", "CHAPTER_PROPOSE_VERSION"],
    ["P-32", "src/prompts/chatSettingsSync.ts", "CHAT_SETTINGS_SYNC_VERSION"],
    ["P-33", "src/prompts/notationAdvice.ts", "NOTATION_ADVICE_VERSION"],
    ["P-34", "src/prompts/chatterComment.ts", "CHATTER_COMMENT_VERSION"],
    ["P-35", "src/prompts/dictationClean.ts", "DICTATION_CLEAN_VERSION"],
    ["P-36", "src/prompts/advicePolicy.ts", "ADVICE_POLICY_VERSION"],
    ["P-37", "src/prompts/storyFactExtract.ts", "STORY_FACT_EXTRACT_VERSION"],
    // P-38 は 6.91 を足したとき、ここへの登録だけ漏れていた（作者の裁定、
    // 2026-09-14 に登録）。**相談へ繋がった今は、版が動いたら気づける形で
    // ないと困る**——プロンプトを直したのに版が据え置かれると、
    // チャンクキャッシュが古い結果を返す（CLAUDE.md 規則4）
    ["P-38", "src/prompts/readerTarget.ts", "READER_TARGET_VERSION"],
    ["P-39", "src/prompts/writerStyle.ts", "WRITER_STYLE_PROMPT_VERSION"],
    ["P-40", "src/prompts/readerAdvice.ts", "READER_ADVICE_VERSION"],
    ["P-41", "src/prompts/titleFit.ts", "TITLE_FIT_VERSION"],
    ["P-43", "src/prompts/plotDialogue.ts", "PLOT_DIALOGUE_VERSION"],
    ["P-44", "src/prompts/plotSummary.ts", "PLOT_SUMMARY_VERSION"],
    ["P-45", "src/prompts/plotNameSuggest.ts", "PLOT_NAME_SUGGEST_VERSION"],
    ["P-46", "src/prompts/targetSheetAdvice.ts", "TARGET_SHEET_ADVICE_VERSION"],
    ["P-47", "src/prompts/findingAdvice.ts", "FINDING_ADVICE_VERSION"],
    ["P-48", "src/prompts/photoTranscribe.ts", "PHOTO_TRANSCRIBE_VERSION"],
    ["P-49", "src/prompts/photoOrient.ts", "PHOTO_ORIENT_VERSION"],
    ["P-50", "src/prompts/readingDictionary.ts", "READING_DICTIONARY_VERSION"],
    ["P-51", "src/prompts/travelDistanceExtract.ts", "TRAVEL_DISTANCE_EXTRACT_VERSION"],
    ["P-52", "src/prompts/sceneTimeCue.ts", "SCENE_TIME_CUE_VERSION"],
    ["P-53", "src/prompts/sceneMindExtract.ts", "SCENE_MIND_EXTRACT_VERSION"],
    ["P-54", "src/prompts/voiceCast.ts", "VOICE_CAST_VERSION"],
    ["P-55", "src/prompts/ijiDokunJudge.ts", "IJI_DOKUN_JUDGE_VERSION"],
    ["P-57", "src/prompts/characterIntroduction.ts", "CHARACTER_INTRODUCTION_VERSION"],
    ["P-59", "src/prompts/personalitySummary.ts", "PERSONALITY_SUMMARY_VERSION"],
    ["P-58", "src/prompts/worldGrouping.ts", "WORLD_GROUPING_VERSION"],
    ["P-56", "src/prompts/noteCover.ts", "NOTE_COVER_VERSION"],
  ];

  test.each(IMPLEMENTED)(
    "%s の version が実装と揃っている",
    (id, file, constant) => {
      // 正規表現を使わない。バックスラッシュは道具の層で潰れることがあり、
      // 潰れても「見つからない」としか出ないので原因にたどり着けない
      const source = fs.readFileSync(file, "utf8");
      const marker = `${constant} = ${QUOTE}`;
      const head = source.indexOf(marker);
      const implemented =
        head < 0
          ? undefined
          : source.slice(
              head + marker.length,
              source.indexOf(QUOTE, head + marker.length)
            );
      expect(implemented, `${file} に ${constant} が無い`).toBeTruthy();

      const at = lines.findIndex((line) =>
        line.startsWith(`### ${id}${IDEOGRAPHIC_SPACE}`)
      );
      expect(at, `${DOC} に ${id} の節が無い`).toBeGreaterThanOrEqual(0);

      const next = lines.findIndex(
        (line, index) => index > at && line.startsWith("### ")
      );
      const section = lines.slice(at, next < 0 ? undefined : next);
      const versionLine = section.find((line) =>
        line.startsWith("**version**：")
      );
      expect(
        versionLine,
        `${DOC} の ${id} に「**version**：」の行が無い`
      ).toBeTruthy();
      expect(
        versionLine,
        `${DOC} の ${id} の version が実装（${constant} = ${implemented}）と違う`
      ).toContain(implemented as string);
    }
  );

  test("表紙の版が package.json と揃っている", () => {
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8")) as {
      version: string;
    };
    const cover = lines.slice(0, 8).find((line) => line.startsWith("version "));
    expect(cover, `${DOC} の冒頭に version 行が無い`).toBeTruthy();
    expect(cover).toContain(pkg.version);
  });

  test("経過の節は「P-XX の経過」で揃える", () => {
    // 見出しの付け方がばらばらだと、読み飛ばしてよい部分が見分けられない
    const bad = lines
      .filter((line) => line.startsWith("#### "))
      .filter((line) => /経過|なぜ|version|v[0-9]/.test(line))
      .filter((line) => !line.endsWith("の経過"));

    expect(
      bad,
      `${DOC}: 経過らしい見出しが「#### P-XX の経過」の形になっていない`
    ).toEqual([]);
  });
});
