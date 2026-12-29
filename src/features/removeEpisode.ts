import * as vscode from "vscode";
import * as path from "../core/paths";
import type { EpisodeFile, WorkEntry } from "../models/types";
import {
  applyRenumberPlan,
  episodeNumberMoves,
  planRemoval,
  type RenumberPlan,
} from "../core/episodeRenumber";
import { followEpisodeLedgers, type RemovedEpisode } from "./episodeLedgers";
import { renumberBlockedByLedgers } from "./renumberPrecheck";
import { renumberSyncCheck } from "./renumberSync";
import {
  describeEpisodePlotShiftPreview,
  followEpisodePlots,
  offerRetiredEpisodePlot,
  previewEpisodePlotShift,
  type EpisodePlotShiftPreview,
} from "./episodePlotFiles";
import {
  describeRenumberTargets,
  findConflictedEpisodes,
  findUnsavedEpisodes,
  offerIndependentRenameCommit,
  reportRenumberOutcome,
} from "./episodeRenumberShared";

/**
 * この話を削除し、後ろの話数を詰める（設計書6.67.4）。
 *
 * **ブラウザ版でも動く**（`insertEpisode.ts` と同じ。gitは名前だけのコミットの中でだけ読む）。
 */

export interface RemoveEpisodeResult {
  /** 作品一覧を更新する必要があるか */
  changed: boolean;
}

export async function removeEpisodeAndRenumber(
  work: WorkEntry,
  episode: EpisodeFile,
  episodes: readonly EpisodeFile[]
): Promise<RemoveEpisodeResult> {
  let plan;
  try {
    plan = planRemoval(episodes, episode.filePath);
  } catch (error) {
    void vscode.window.showWarningMessage(
      error instanceof Error ? error.message : String(error)
    );
    return { changed: false };
  }

  // 削除する話自身の競合も、付け替え範囲の話の競合も、両方とも断る対象
  // （消す本人はまだ解決していない食い違いを抱えたまま消えることになる）
  const conflicted = [
    ...(episode.hasConflictMarkers ? [episode] : []),
    ...findConflictedEpisodes(episodes, plan.renames),
  ];
  if (conflicted.length > 0) {
    void vscode.window.showErrorMessage(
      `競合マーカーの残る話（${conflicted
        .map((e) => e.fileName)
        .join("、")}）が付け替えの範囲に含まれるため、削除を取りやめました。` +
        "先に、どちらの文を残すか選んで直してください。"
    );
    return { changed: false };
  }
  if (plan.collisions.length > 0) {
    void vscode.window.showErrorMessage(
      "付け替え先の名前がぶつかるため、削除を取りやめました：" +
        plan.collisions.map((c) => c.toFileName).join("、")
    );
    return { changed: false };
  }

  /*
    **未保存のまま開かれている話があれば、始めない**（設計書6.67.2）。
    消す話も対象に含める——未保存の編集を抱えたままごみ箱へ送ると、
    そのあとエディタが保存して**消したはずの話が戻る**ことがある。
  */
  const unsaved = findUnsavedEpisodes([
    episode.filePath,
    ...plan.renames.map((rename) => rename.fromPath),
  ]);
  if (unsaved.length > 0) {
    void vscode.window.showErrorMessage(
      `未保存の変更がある話（${unsaved.join("、")}）が削除・付け替えの対象です。` +
        "保存してからやり直してください。"
    );
    return { changed: false };
  }

  /*
    単話プロットも一緒に詰め、消した話の単話プロットは消さずに
    「削除した話」として残す（作者の裁定、2026-09-23）。**未保存で開いて
    いれば始めない**（本文と同じ理由。名前を変えたあとに保存されると、
    元の話数の名前で作り直される）。
  */
  // 話数で話を指す資料を読めないまま始めると、そこだけ古い話数で残る（設計書6.67.3）
  const blocked = await renumberBlockedByLedgers(work, "話を削除していません");
  if (blocked) {
    void vscode.window.showErrorMessage(blocked);
    return { changed: false };
  }
  // 末尾の話なら、ずれる話数が無い
  const sync = plan.renames.length === 0 ? {} : await renumberSyncCheck(work, "話を削除していません");
  if (sync.stop) {
    void vscode.window.showErrorMessage(sync.stop);
    return { changed: false };
  }
  const plotPreview = await previewPlotShift(work, episodes, plan);
  const unsavedPlots = plotPreview
    ? findUnsavedEpisodes(plotPreview.touchedPaths)
    : [];
  if (unsavedPlots.length > 0) {
    void vscode.window.showErrorMessage(
      `未保存の変更がある単話プロット（${unsavedPlots.join("、")}）の話数も付け替えることになります。` +
        "保存してからやり直してください。"
    );
    return { changed: false };
  }

  const plotDetail = plotPreview ? describeEpisodePlotShiftPreview(plotPreview) : "";
  /*
    詰めたあとは、次の話が消した話と同じ名前になる（題の無い名前のとき）。そのままごみ箱から戻すと、
    OS が置き換えるかを訊き、置き換えると繰り上がった話のほうが消える
  */
  const takesName = plan.renames.some((rename) => rename.toFileName === episode.fileName);
  const detail =
    "ごみ箱に移動します。元に戻すことができます。\n" +
    (takesName
      ? `話数を詰めると、次の話が「${episode.fileName}」になります。ごみ箱から戻すときは、先に、その話の名前を変えてください（置き換えると、次の話が消えます）。\n`
      : "") +
    describeRenumberTargets(work, plan) +
    (plotDetail ? `\n${plotDetail}` : "") +
    (sync.note ? `\n${sync.note}` : "");

  const answer = await vscode.window.showWarningMessage(
    `「${episode.fileName}」を削除し、第${plan.pivot}話以降の${plan.renames.length}件の話数を詰めます。`,
    { modal: true, detail },
    "削除する"
  );
  if (answer !== "削除する") return { changed: false };

  // **消してから詰める。** 消す前に付け替えを始めると、繰り上がってきた
  // ファイルが「これから消す話」の名前と衝突する（`006.txt`→`005.txt` の
  // 移動先に、まだ消していない旧 `005.txt` が居座っている）
  try {
    await vscode.workspace.fs.delete(path.toUri(episode.filePath), {
      useTrash: true,
    });
  } catch (error) {
    void vscode.window.showErrorMessage(
      `削除できませんでした: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return { changed: false };
  }

  const outcome = await applyRenumberPlan(plan, async (from, to) => {
    await vscode.workspace.fs.rename(path.toUri(from), path.toUri(to), {
      overwrite: false,
    });
  });

  const summary = await followEpisodeLedgers(work, outcome.done, {
    filePath: episode.filePath,
    number: plan.pivot,
    next: nextEpisodeAfter(episodes, plan, outcome),
  });
  const plots = await followEpisodePlots(work, {
    episodes,
    moved: episodeNumberMoves(outcome.done),
    delta: -1,
    pivot: plan.pivot,
    completed: !outcome.stoppedAt,
  });
  summary.episodePlots = plots.shifted;
  summary.failures.push(...plots.failures);

  reportRenumberOutcome({
    action: "削除",
    pivot: plan.pivot,
    outcome,
    summary,
    emptyDetail:
      plan.skipped.length > 0
        ? "動かせる話が無かったため付け替えなし"
        : "後ろに話が無いため付け替えなし",
  });
  if (plots.retired) offerRetiredEpisodePlot(plots.retired);

  // **削除そのものはコミットに含めない。** 名前だけの独立コミットは
  // 「話数の調整」だけを表すもの（設計書6.67.1）。削除は内容の変更なので、
  // 作者がいつもの「記録」で別に取り込む
  await offerIndependentRenameCommit(
    work,
    outcome.done,
    `第${plan.pivot}話を削除したため、第${plan.pivot}話以降の話数を調整`
  );

  return { changed: true };
}

/**
 * 単話プロットの見込み。**読めなくても本文の削除は止めない**
 * （`insertEpisode.ts` の同名の関数と同じ判断。読めなかったことは、
 * 付け替えのあとの追従が失敗として知らせる）。
 */
async function previewPlotShift(
  work: WorkEntry,
  episodes: readonly EpisodeFile[],
  plan: RenumberPlan
): Promise<EpisodePlotShiftPreview | undefined> {
  try {
    return await previewEpisodePlotShift(work, {
      episodes,
      moved: new Map(plan.renames.map((r) => [r.oldNumber, r.newNumber])),
      delta: -1,
      pivot: plan.pivot,
    });
  } catch {
    return undefined;
  }
}

/**
 * 消した話の**次の話**（付け替えが済んだあとの姿）。後ろに話が無ければ undefined。
 *
 * 開始の話を消された章の移し先に使う（設計書6.67.3）。**付け替え後の姿で
 * 返す**——章の台帳はパスで話を指すので、動く前の場所を渡すと存在しない
 * ファイルを指す。付け替えが止まって動かなかった話は、元の場所のままである。
 */
function nextEpisodeAfter(
  episodes: readonly EpisodeFile[],
  plan: { pivot: number; folder: string },
  outcome: { done: readonly { fromPath: string; toPath: string; newNumber: number }[] }
): RemovedEpisode["next"] {
  const folder = path.normalizeForComparison(plan.folder);
  const candidates = episodes
    .filter(
      (candidate) =>
        candidate.chapterStart !== null &&
        candidate.chapterStart > plan.pivot &&
        path.normalizeForComparison(path.dirname(candidate.filePath)) === folder
    )
    .sort((left, right) => (left.chapterStart ?? 0) - (right.chapterStart ?? 0));
  const next = candidates[0];
  if (!next) return undefined;

  const moved = outcome.done.find(
    (rename) =>
      path.normalizeForComparison(rename.fromPath) ===
      path.normalizeForComparison(next.filePath)
  );
  return moved
    ? { filePath: moved.toPath, number: moved.newNumber }
    : { filePath: next.filePath, number: next.chapterStart };
}
