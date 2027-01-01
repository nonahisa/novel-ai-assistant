import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { withProgress } from "../views/progress";
import { openGeneratedMarkdown } from "../views/openDocument";
import { logFailure, logStep, useLogFile } from "../core/logger";
import { isAiGrayReason } from "../core/suiteAiSignals";
import {
  describeRunCancelledStep,
  describeRunEnd,
  describeRunStart,
  describeRunStep,
} from "../core/runLog";
import {
  FINISH_PREREQUISITES,
  FINISH_RUN_LABEL,
  FINISH_STEPS,
  buildFinishConfirm,
  describeFinishHalted,
  describeFinishNotRunNotice,
  describeFinishStep,
  planFinish,
  stepsToRun,
  type FinishNotRun,
  type FinishStep,
  type FinishStepId,
  type FinishStepResult,
} from "../core/finishNewWork";
import {
  announceAiNotRun,
  askAboutAiBlocks,
  forgetSkippedAiRun,
  offerSkippedAiRerun,
  runInQuietAiStep,
  trackSuiteRun,
  type SuiteAiDeps,
} from "./suiteAiRun";
// 結果の紙（Markdown）だけは別のファイルにある。**確認のダイアログと
// 同じ置き場にすると、記号の混入を見張る検査からファイルごと外れる**
import {
  FINISH_REPORT_KIND,
  describeFinishReport,
} from "../core/finishReportDoc";
import {
  describeAiBlockedBeforeRun,
  describeAiBlockedLog,
  describeAiNotRunLog,
  describeSuiteRetryQuestion,
  outcomeKindOf,
  outcomeNotesOf,
  outcomeReasonOf,
  type CheckRunOptions,
  type SuiteEstimate,
} from "../core/proofreadingSuite";
import { collectPresentPrerequisites } from "./prerequisiteGate";
import type { AIRegistry, AssignableFeature } from "../ai/registry";
import {
  ASSIGNED_FEATURE as PROOFREADING_ASSIGNED_FEATURE,
  collectEstimateForFeatures,
} from "./proofreadingSuite";

/**
 * 新作をひと通り仕上げる（作者の指示、2026-09-19）。
 *
 * 取り込んだばかりの作品に対して、**AIでできることを順に全部走らせ、
 * 最後に「何ができたか」を1枚にまとめて見せる**操作である。
 *
 * ## 校正のまとめ実行（設計書6.80）と同じ決まりで作る
 *
 * 決まりの理由はあちらの冒頭に書いてある。ここでも同じように守る。
 *
 * - **処理を持たない。** 各段は既にあるコマンドをそのまま呼ぶ
 * - **札を取らない**（AIの順番待ちの札は各機能が取る）
 * - **1つずつ、順に走らせる。** 中止したら残りは走らせない
 * - **中止ボタンを持たない**（中止は実行中の機能のもの1つに寄せる）
 * - **失敗しても残りは走らせる**（1段ずつ包んで記録し、紙は `finally` で出す）
 *
 * ## 既にあるものは作り直さない
 *
 * 設定資料・各話あらすじ・プロットが既にあるなら、その段は飛ばす。
 * 作り直すと作者のデータを上書きしかねない（実装ルール2）。**飛ばしたことは
 * 結果の1枚に書く**——黙って飛ばすと、作られなかったことに気づけない。
 *
 * ## 原稿を1文字も書き換えない
 *
 * 指摘はすべて提案として溜める。各コマンドがその約束を守っているので、
 * **まとめ側で迂回しない**（本文を触る近道を持たない）。
 */

/**
 * コマンドへ「この作品で」と伝える最小の形（`extension.ts` の `WorkRef`）。
 *
 * **型をimportしない。** `features` から `extension.ts` を参照すると依存が
 * 逆流する。形は `resolveWork` が見る2つだけなので、ここで持つ
 * （校正のまとめ実行と同じ考え方）。
 */
interface FinishWorkRef {
  readonly type: "work";
  readonly work: WorkEntry;
}

/**
 * 記録の行の先頭に置く名前。
 *
 * **画面に出す題（`withProgress` の見出し）と同じ文字にする。** 別の
 * 言い回しにすると、作者が見た画面とログの行が結びつかない。
 */
const FINISH_LOG_LABEL = FINISH_RUN_LABEL;

export interface FinishNewWorkDeps {
  /** その分類で、提案パネルにまだ手を付けていない件数（設計書6.37.3） */
  remainingIn(category: string): number;
  /**
   * 確認に出す見積もり（本文の量・チャンク数・使うAI）。
   *
   * **取れなくても確認は出す。** モデルの詳細が引けない（サーバーが
   * 止まっている）ときに黙って走り始めるほうが困る。
   */
  estimate?(steps: readonly FinishStep[]): Promise<SuiteEstimate | undefined>;
  /**
   * AI が使えるかの確かめと、使えなかったときの受け口（設計書6.120.7。校正の
   * まとめ実行と同じ部品）。無ければ確かめない（試験・今までの呼び方）
   */
  readonly ai?: SuiteAiDeps<FinishStepId>;
  /**
   * 走らなかった段だけを走らせ直すときの段（作者の頼み 2026-12-06 を全工程実行にも）。
   * あれば、ほかの段は走らせず、確認の見出しを「さっき走らなかった…を走らせますか。」にする
   */
  readonly retryIds?: readonly FinishStepId[];
  /**
   * 終わりの知らせの［鍵を直して、走らなかった分だけ走らせる］で呼ぶ。
   * 無ければそのボタンを出さない
   */
  readonly rerun?: (ids: readonly FinishStepId[]) => Promise<void>;
}

/** 走らなかった分の覚えの、この操作の印（`suiteAiRun.ts`） */
const SKIPPED_KIND = "finish";

/**
 * 鍵を登録し直したあと、直前の全工程実行で走らなかった段があれば、一度だけ
 * 走らせ直しを訊く（設計書6.120.7。校正のまとめ実行と同じ部品・同じ覚え）。
 * 覚えが校正のまとめ実行のものなら何もしない（窓を2つ続けて出さない）
 */
export async function offerSkippedFinishRerun(
  ai: Pick<SuiteAiDeps<FinishStepId>, "check">,
  rerun: (work: WorkEntry, ids: readonly FinishStepId[]) => Promise<void>
): Promise<void> {
  await offerSkippedAiRerun(
    SKIPPED_KIND,
    ai,
    (ids) => FINISH_STEPS.filter((step) => ids.includes(step.id)),
    (work, ids) => rerun(work, ids)
  );
}

export async function runFinishNewWork(
  work: WorkEntry,
  deps: FinishNewWorkDeps
): Promise<void> {
  // 最中は走らせ直しを訊かない（`offerSkippedFinishRerun`）。窓が重なるため
  await trackSuiteRun(() => runFinish(work, deps));
}

async function runFinish(work: WorkEntry, deps: FinishNewWorkDeps): Promise<void> {
  /*
    **何を飛ばすかは、走り始める前に決める。** 確認の紙に「飛ばす段」を
    並べるためでもあるし、途中で数え直すと、直前の段が作ったものを見て
    「既にあるから飛ばす」と判断してしまう。
  */
  const present = await collectPresentPrerequisites(work, FINISH_PREREQUISITES);
  const retryIds = deps.retryIds;
  // 走らせ直しなら、走らなかった段だけを並べる（ほかの段の「飛ばす」も言わない）
  let plan = planFinish(present).filter(
    (entry) => !retryIds || retryIds.includes(entry.step.id)
  );

  if (stepsToRun(plan).length === 0) {
    // 走らせる段が1つも無い（すべて既にある）。黙って終わらない
    void vscode.window.showInformationMessage(
      `${work.title} は、実行する段がありませんでした（必要なものはすべて用意できています）。`
    );
    return;
  }

  /** 始める前の確かめで AI が使えず、［使える分だけ走らせる］で外した段 */
  let preBlocked: FinishNotRun[] = [];
  /*
    **確認の前に、段ごとの AI に届くか・鍵が通るかを確かめ直す**（設計書6.120.7。
    校正のまとめ実行と同じ）。使えない段があれば、同じ確認の窓に「走りません」と
    書き、［鍵を直す］［使える分だけ走らせる］［やめる］から選ばせる。確かめは
    モデルの一覧を読むだけで、文章は送らない（料金は出ない）
  */
  for (;;) {
    const running = stepsToRun(plan);
    const aiSteps = running.filter((step) => step.usesAI);
    const blocks = deps.ai && aiSteps.length > 0 ? await deps.ai.check(aiSteps) : [];
    const blockedIds = new Set<string>(blocks.map((block) => block.id));
    const runnablePlan = plan.filter((entry) => !blockedIds.has(entry.step.id));
    const runnable = stepsToRun(runnablePlan);
    const confirm = buildFinishConfirm({
      workTitle: work.title,
      plan: runnablePlan,
      estimate: runnable.length > 0 ? await deps.estimate?.(runnable) : undefined,
    });
    const title = retryIds
      ? describeSuiteRetryQuestion(running.map((step) => step.label))
      : (confirm?.message ?? `${work.title} を、ひと通り仕上げます。`);

    if (blocks.length === 0) {
      const answer = await vscode.window.showInformationMessage(
        title,
        { modal: true, detail: confirm?.detail ?? "" },
        "実行"
      );
      if (answer !== "実行") return;
      break;
    }

    const blockedNotes: FinishNotRun[] = blocks.flatMap((block) => {
      const step = running.find((candidate) => candidate.id === block.id);
      return step
        ? [{ id: step.id, label: step.label, reason: block.reason, aiName: block.aiName }]
        : [];
    });
    const choice = await askAboutAiBlocks({
      ai: deps.ai,
      blocks,
      message: `${title}\n${describeAiBlockedBeforeRun(blockedNotes)}`,
      detail: confirm?.detail ?? "",
      canRunRest: runnable.length > 0,
    });
    // 直した・起こしたら確かめ直して、同じ窓を出し直す（直っていればふだんの確認になる）
    if (choice === "again") continue;
    if (choice === "cancel") return;
    preBlocked = blockedNotes;
    plan = runnablePlan;
    break;
  }
  const steps = stepsToRun(plan);
  // 新しい全工程実行を始めたので、前の「走らなかった分」の覚えは捨てる
  forgetSkippedAiRun();

  const ref: FinishWorkRef = { type: "work", work };
  /*
    各段へ渡す印。**「確認は済んでいる」だけを伝える。**

    **札は持っていない**ので `holdsRun` は渡さない（渡すと、どの段も札を
    取らないまま走り、他の操作と混ざる）。この印を読むのは校正の段だけで、
    資料やあらすじを作る段は受け取らず、これまでどおり自分の確認を出す。
  */
  const runOptions: CheckRunOptions = { suite: { confirmed: true } };

  const done: FinishStepResult[] = [];

  /*
    **段ごとに1行を記録へ残す**（作者の裁定、2026-09-19）。

    12段が終われば結果の紙は出るが、**途中の段が何をして何をしなかったか**
    は紙が閉じられると追えない。とくに「飛ばした」は理由まで書く——黙って
    飛ばしたのと同じに見えると、作られなかったことに気づけない。

    **記録の直前に書き先を向ける。** 各段のコマンドが自分の作品へ向け
    直すので、最初に一度だけ向けても、次の段までに動いていることがある
  */
  useLogFile(work.folderPath);
  logStep(
    describeRunStart({
      runLabel: FINISH_LOG_LABEL,
      workTitle: work.title,
      total: steps.length,
    })
  );

  const noteStep = (
    index: number,
    step: FinishStepResult,
    /** 記録にだけ足す一言。`step.notes` は結果の紙にも出るので混ぜない */
    logOnly?: string
  ): void => {
    done.push(step);
    useLogFile(work.folderPath);
    logStep(
      describeRunStep({
        runLabel: FINISH_LOG_LABEL,
        done: index + 1,
        total: steps.length,
        step: logOnly
          ? { ...step, notes: [...(step.notes ?? []), logOnly] }
          : step,
      })
    );
  };

  // 飛ばす段も、走らせた段と同じ並びで紙に載せる
  for (const entry of plan) {
    if (entry.skipReason === undefined) continue;
    const skipped: FinishStepResult = {
      label: entry.step.label,
      skipped: true,
      reason: entry.skipReason,
    };
    done.push(skipped);
    // **走らせる前に決めた「飛ばす」も記録する。** ここを黙ると、紙を
    // 閉じたあとに「なぜ作られなかったのか」を追う手がかりが消える。
    // 番号は付けない——走らせる段の並び（1/12…）とは別の話である
    logStep(
      `${FINISH_LOG_LABEL} 走らせません ${entry.step.label} → ` +
        `飛ばしました（${entry.skipReason}）`
    );
  }
  /** AI が使えずに走らなかった段（終わりの知らせと、鍵を直したあとの走らせ直し） */
  const notRun: FinishNotRun[] = [...preBlocked];
  // 始める前の確かめで外した段も、紙の同じ表に理由つきで載せる
  for (const item of preBlocked) {
    done.push({ label: item.label, notRun: item });
    logStep(describeAiBlockedLog(FINISH_LOG_LABEL, item));
  }
  /** 中止で走らせなかった段の、先頭の位置。走り切ったら -1 */
  let stoppedAt = -1;

  try {
    await withProgress("支援機能全工程実行", async (progress) => {
      for (const [index, step] of steps.entries()) {
        progress.report({
          message: describeFinishStep(index + 1, steps.length, step.label),
        });

        /*
          **段のあいだだけ、AI が使えない知らせを出さずに受け取る**（設計書6.120.7。
          校正のまとめ実行と同じ部品）。1.14.0 までは関所・実行前の確認の知らせを
          作者が閉じると、命令の包みが何も返さず「走り切った」扱いになり、紙に
          提案パネルの残りが件数として並んだ
        */
        const { outcome, threw, thrown, blocked, aiName } = await runInQuietAiStep(
          deps.ai,
          step,
          () => vscode.commands.executeCommand(step.command, ref, runOptions)
        );

        // **AI が使えなかったなら、戻り値より先にそれを見る。** 資料やあらすじの
        // 段は実行前の確認で止まると「取りやめ」を返すが、作者が止めたのでは
        // ないので全工程を止めない。件数も並べない。残りの段は走らせる
        if (blocked) {
          /*
            **残高切れ・回数の上限・読み込めないで止まった段は、件数を残す**
            （設計書6.120.7。校正のまとめ実行と同じ）。止まるまでの指摘は機能が
            提案パネルへ出しており、本物である。鍵の段は件数を持たない
          */
          // 1回きりの呼び出しで止まった（`during` が偽）なら、パネルの残りは前の
          // 実行のものなので数えない（章立ては分類を持つ）
          const count =
            isAiGrayReason(blocked.reason) || !blocked.during
              ? undefined
              : countOf(step, deps).count;
          const item: FinishNotRun = {
            id: step.id,
            label: step.label,
            reason: blocked.reason,
            aiName: blocked.aiName ?? aiName,
            during: blocked.during,
            ...(count !== undefined ? { count } : {}),
            ...(blocked.next ? { next: blocked.next } : {}),
          };
          notRun.push(item);
          done.push({ label: step.label, notRun: item });
          useLogFile(work.folderPath);
          logStep(
            describeAiNotRunLog(FINISH_LOG_LABEL, index + 1, steps.length, step.label, item)
          );
          /*
            **止まった理由は送り始めてから届くので、そのあと作者が中止することがある**
            （校正のまとめ実行と同じ）。中止なら残りの段は走らせない。ただし鍵の段は
            実行前の確認で止まると「取りやめ」を返すので、全工程は止めない（上の説明）
          */
          if (!isAiGrayReason(blocked.reason) && outcomeKindOf(outcome) === "cancelled") {
            stoppedAt = index + 1;
            logStep(
              describeRunCancelledStep({
                runLabel: FINISH_LOG_LABEL,
                done: index + 1,
                total: steps.length,
                label: step.label,
              })
            );
            return;
          }
          continue;
        }

        if (threw) {
          // **例外で内訳ごと失わない。** ここで抜けると、それまでに走った
          // 段の結果も作者へ伝わらないまま終わる。
          // **記録の直前に書き先を向ける**（この作品の決まり）
          const detail = thrown instanceof Error ? thrown.message : String(thrown);
          useLogFile(work.folderPath);
          logFailure("ひと通り仕上げる", {
            段: step.label,
            詳細: detail,
          });
          noteStep(index, { label: step.label, failed: true }, detail);
          continue;
        }

        const kind = outcomeKindOf(outcome);
        // 各機能の中止（進捗の中止・確認での取りやめ・前提不足）で止める
        if (kind === "cancelled") {
          stoppedAt = index;
          useLogFile(work.folderPath);
          logStep(
            describeRunCancelledStep({
              runLabel: FINISH_LOG_LABEL,
              done: index + 1,
              total: steps.length,
              label: step.label,
            })
          );
          return;
        }
        // **前提が足りなくて走らせなかったものは、失敗と呼ばない**
        // （設計書6.80と同じ。「失敗しました」を見た作者は不具合を疑う）
        if (kind === "skipped") {
          noteStep(index, {
            label: step.label,
            skipped: true,
            reason: outcomeReasonOf(outcome),
            notes: outcomeNotesOf(outcome),
          });
          continue;
        }
        // **失敗は次へ進む。** レート上限も解析の失敗も、次の段では
        // 起きないことのほうが多い
        if (kind === "failed") {
          noteStep(index, {
            label: step.label,
            failed: true,
            notes: outcomeNotesOf(outcome),
          });
          continue;
        }

        noteStep(index, countOf(step, deps));
      }
    });
  } finally {
    /*
      **結果は必ず出す。** ここまでに何が走ったかは、途中で何が起きても
      作者へ伝える値がある。

      1段も走っていないとき（1段目で中止した・飛ばす段しか無かった）は、
      表が空の紙を開いても読むものが無いので、1行の知らせに替える。
    */
    const remaining =
      stoppedAt < 0 ? [] : steps.slice(stoppedAt).map((step) => step.label);
    const summary = { workTitle: work.title, done, remaining };
    // **終わったことを、紙以外にも残す。** 紙は閉じれば無くなるので、
    // 「いつ終わって、何段できたのか」を1行で残す
    useLogFile(work.folderPath);
    // 走らなかった段は「できました」に数えない（段ごとの行に理由を残してある）
    logStep(
      describeRunEnd({
        runLabel: FINISH_LOG_LABEL,
        done: done.filter((step) => !step.notRun),
        remaining,
      })
    );
    /*
      **AI が使えずに走らなかった段があれば、警告の知らせに理由と
      ［鍵を直して、走らなかった分だけ走らせる］を出す**（設計書6.120.7。校正の
      まとめ実行と同じ部品）。紙はボタンを持てないので、知らせを別に出す。
      押すのは待たない。鍵の失敗・未設定の段は、鍵を登録し直したときに一度だけ
      訊くために覚える（走らなかった段が無ければ覚えを消すだけ）
    */
    await announceAiNotRun({
      kind: SKIPPED_KIND,
      work,
      message: describeFinishNotRunNotice(notRun),
      notRun,
      ai: deps.ai,
      rerun: deps.rerun,
      label: FINISH_LOG_LABEL,
    });
    // 走らなかった段だけでも紙は出す（「1段も実行せずに」と言うと理由が消える）
    if (done.length === 0) {
      void vscode.window.showInformationMessage(describeFinishHalted(summary));
    } else {
      // **ファイル名には作品名を入れない**（生成文書の置き場は作品ごとに
      // 分かれている。作品名は紙の見出しに入っている）
      await openGeneratedMarkdown(
        FINISH_REPORT_KIND,
        describeFinishReport(summary),
        undefined,
        { work }
      );
    }
  }
}

/**
 * その段のあと、提案パネルに残っている件数。
 *
 * 分類を持たない段（あらすじ・紹介文・冒頭診断）は数えない——数えると、
 * パネルへ出ない結果を「0件」と報告することになる。
 */
function countOf(step: FinishStep, deps: FinishNewWorkDeps): FinishStepResult {
  if (!step.category) return { label: step.label };
  return { label: step.label, count: deps.remainingIn(step.category) };
}

/**
 * 段ごとのAI割当（設計書6.28.9）。**確認に出すAIの名前をここで引く。**
 *
 * 割当は機能ごとに変えられるので、段によっては2つ以上のAIが並ぶ。1つに
 * 丸めると、有料のAIが混ざっていることを隠すことになる。
 *
 * **校正の段の割当は `proofreadingSuite.ts` が持っている**ので、ここには
 * 校正以外だけを書く（同じ表を2つ持つと、片方だけ古くなる）。
 */
export const FINISH_ASSIGNED_FEATURE: Record<string, AssignableFeature> = {
  // **校正の段ぶんは、校正のまとめ実行が持つ表をそのまま広げる。**
  // 同じ表を2つ持つと、割当を足したときに片方だけ古くなる
  ...PROOFREADING_ASSIGNED_FEATURE,
  settings: "extract",
  // あらすじ・紹介文・キャッチコピー・プロット逆算・章立ては、
  // すべて「生成」の割当を使う（`ai/registry.ts` の注釈のとおり）
  synopsis: "generate",
  plot: "generate",
  blurb: "generate",
  catchphrase: "generate",
  chapters: "generate",
};

/**
 * 確認に出す見積もりを集める。
 *
 * **新しい換算を作らない。** 量の数え方は校正のまとめ実行と同じ関数
 * （`collectEstimateForFeatures`）を通す——ここだけ別の数え方にすると、
 * 同じ作品なのに確認に出る字数とチャンク数が食い違う。
 */
export async function collectFinishEstimate(
  work: WorkEntry,
  registry: AIRegistry,
  steps: readonly FinishStep[]
): Promise<SuiteEstimate | undefined> {
  return await collectEstimateForFeatures(
    work,
    registry,
    steps
      .map((step) => FINISH_ASSIGNED_FEATURE[step.id])
      .filter((feature): feature is AssignableFeature => Boolean(feature))
  );
}
