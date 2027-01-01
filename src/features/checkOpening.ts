import { readMemoMarkers } from "../core/memoMarkerStore";
import { reportStepStopped } from "../core/suiteAiSignals";
import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import { AIError, type AIProvider } from "../ai/types";
import {
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
} from "../ai/outputLimit";
import { scanWork } from "../core/scanner";
import { loadEpisodeBodies } from "../core/episodeBodies";
import { readPlotText } from "../core/plotFile";
import { isBlankPlotSection, parsePlotMarkdown } from "../core/plotDoc";
import {
  buildOpeningCheckPrompt,
  OPENING_CHECK_SCHEMA,
  OPENING_CHECK_SYSTEM_PROMPT,
  OPENING_ELEMENTS,
  OPENING_EXCERPT_MAX_CHARS,
  openingCheckPromptVersion,
  openingReaderLabel,
  parseOpeningCheck,
  type OpeningCheckResult,
  type OpeningElementJudgement,
} from "../prompts/openingCheck";
import {
  publicityReaderMark,
  type PublicityReader,
} from "../core/publicityReader";
import { TARGET_READER_ENTRY_TITLE } from "../prompts/readerTarget";
import { loadPublicityReader } from "./publicityReader";
import { openGeneratedMarkdown } from "../views/openDocument";
import { withCancellableProgress } from "../views/progress";
/*
  まとめ実行（設計書6.80）へ、終わり方を伝えるための印。

  **「止めた」と「失敗した」を分ける。** 作者の中止・確認での取りやめ・
  前提不足は `CHECK_CANCELLED`（残りも走らせない）、AIの失敗と応答の
  読み取り失敗は `CHECK_FAILED`（次の検知へ進む）。冒頭診断だけは結果が
  文書として開くため、ほかの検知と違って「件数」で終わりを判断できない。
*/
import {
  CHECK_CANCELLED,
  CHECK_COMPLETED,
  CHECK_FAILED,
  type CheckCommandOutcome,
  type SuiteAwareOptions,
} from "../core/proofreadingSuite";
import { reportAIError } from "./reportAIError";
import { confirmPaidUsage, confirmProviderReachable } from "./aiConnectivity";
import {
  logFailure,
  logStep,
  responseExcerptForLog,
  responseShapeForLog,
  useLogFile,
} from "../core/logger";
import { warnWithLog } from "../views/notify";
import { markdownTableCell } from "../core/markdownTableCell";

/**
 * 冒頭診断（P-24、設計書6.30）。
 *
 * **第1話の冒頭3,000字だけを、1回のAI呼び出しで見る。**
 * WEB小説は冒頭で読み続けるかが決まる（作者の創作論）ので、
 * そこだけを切り出して 5W1H と期待感を確かめる。
 *
 * **本文は書き換えない。** 出るのは読み物の診断レポートであって、
 * 適用する提案ではない。だから提案パネルへは流さず、
 * その場で組み立てたMarkdownとして開く。
 */

/** 表に出す判定の印 */
const MARK_CONVEYED = "◯";
/** 意図的な保留。**欠点ではないので、伝わらないものと同じ印にしない** */
const MARK_INTENTIONAL = "△";
const MARK_NOT_CONVEYED = "—";

/**
 * 「意図的な保留」と読める note の目印。
 *
 * プロンプトで「note の先頭に『意図的な保留』と書くこと」と指示しているので、
 * その語が入っているかで見る。**指示した言葉がそのまま返ってくる**のは
 * この作品で繰り返し起きたことなので、ここではそれを前提に使っている。
 */
const INTENTIONAL_MARKER = "意図的";

export async function checkOpening(
  work: WorkEntry,
  registry: AIRegistry,
  /*
    まとめ実行から呼ばれているか（設計書6.80）。

    **札（`suiteHoldsRun`）は受けない。** この機能は1回きりの呼び出しで
    終わるので、そもそも札を取っていない（`suiteHoldsRun.test.ts` が
    「取っていないこと」を見張っている）。受け取る形だけ作ると、
    取っているように見えて紛らわしい。
  */
  options: Pick<SuiteAwareOptions, "suiteConfirmed"> = {}
): Promise<CheckCommandOutcome> {
  useLogFile(work.folderPath);

  // 冒頭診断は「生成系」の割当に従う（あらすじ・紹介文と同じ扱い）
  const resolved = await ensureConfigured(registry, "generate");
  if (!resolved) return CHECK_CANCELLED;

  const collected = await collectOpening(work);
  if (!collected.ok) {
    vscode.window.showWarningMessage(collected.reason);
    return CHECK_CANCELLED;
  }
  const material = collected.material;

  // **繋がるかを、費用の確認より先に確かめる**（設計書6.51）。
  // 繋がらないと分かっているのに料金の話をしても意味がない。
  // 材料が集まらなかった回（上で return する）はAIを1度も呼ばないので、
  // ここより手前には置かない。モデル名を渡すのは、LM Studioを
  // この場から起こしたときの読み込みに要るため（`aiConnectivity.ts`）
  if (
    !(await confirmProviderReachable(
      resolved.provider,
      "冒頭の診断",
      resolved.model
    ))
  ) {
    return CHECK_CANCELLED;
  }

  const detail =
    `送るのは第1話の冒頭 ${material.openingText.length}字だけです。\n` +
    "本文は書き換えません。";

  /*
    **まとめ実行では、自分の確認を出さない**（設計書6.80）。

    2026-09-19の実機確認で、「ひと通り仕上げる」の8/12でここが止まり、
    10分以上そのままだった。確認には「校正の段では確認は出しません」と
    書いてあるので、作者は画面を離れている——止まっていることに気づけない。

    **飛ばした中身はログへ残す。** 送る字数と課金の断りは、この確認の
    中にしか書かれていない（ほかの校正の段と同じ扱い）。
  */
  if (options.suiteConfirmed) {
    logStep(`冒頭診断：まとめ実行のため確認を省略\n${detail}`);
  } else {
    const ok = await confirmPaidUsage(resolved.provider, {
      actionLabel: "冒頭診断",
      remember: { id: "ai.paid.checkOpening" },
      // どの作品かを確認画面に出す（ノートPCの実機、2026-09-23）
      work,
      model: resolved.model,
      calls: 1,
      sends: `第1話の冒頭 ${material.openingText.length}字`,
      more: ["本文は書き換えません。"],
    });
    if (!ok) return CHECK_CANCELLED;
  }

  // **「開始」の記録は確認のあとに書く**（取りやめた回にログへ「開始」を残さない）
  logStep(
    `冒頭診断を開始: ${work.title} / ${resolved.provider.displayName} / ` +
      `${resolved.model} / v${openingCheckPromptVersion(publicityReaderMark(material.reader))}`
  );
  const generated = await generateOpeningCheck(work, resolved, material, "冒頭を診断しています");
  if (generated.kind === "cancelled") return CHECK_CANCELLED;
  if (generated.kind === "failed") {
    // まとめ実行・全工程実行の段なら、止まった理由を渡す（設計書6.120.7。
    // 1回きりの呼び出しなので、何も出る前に止まった）
    reportStepStopped("generate", generated.error, resolved.provider.displayName, {
      partial: false,
    });
    reportAIError("冒頭診断", generated.error);
    // **AIの失敗は「止めた」ではない**（設計書6.80）。まとめ実行は次の検知へ
    // 進んでよい——レート上限も接続の失敗も、次の機能では起きないことがある
    return CHECK_FAILED;
  }
  if (generated.kind === "unreadable") {
    await warnWithLog("冒頭診断の応答を読み取れませんでした。");
    // 応答を読めなかったのも失敗である（次の検知は走らせる）
    return CHECK_FAILED;
  }

  // **ファイル名には作品名を入れない。** 置き場が作品ごとに分かれており
  // （設計書6.17.7）、作品名を混ぜると古いものを片付ける前置きが
  // 一致しなくなる。作品名は文書の見出しに入っている
  await openGeneratedMarkdown(
    OPENING_CHECK_KIND,
    renderOpeningCheck(generated.report),
    undefined,
    { work }
  );
  return CHECK_COMPLETED;
}

/** 冒頭診断の生成の終わり方（画面へ出すのは呼ぶ側） */
export type OpeningGenerateOutcome =
  | { kind: "done"; report: OpeningCheckReport; promptVersion: string }
  /** 作者が止めた */
  | { kind: "cancelled" }
  /** AIの失敗（`AIError` のことが多い）。切り詰めもここ */
  | { kind: "failed"; error: unknown }
  /** 応答を読み取れなかった（中身はログへ残してある） */
  | { kind: "unreadable" };

/**
 * 診断を1回だけ生成して読み取る。**画面には何も開かない・知らせも出さない**
 * （進捗と中止だけ右下に出す）。
 *
 * コマンド（`checkOpening`）と、外部AIから頼まれた実行（`run.request`
 * feature: opening。2026-10-16）の両方がここを通る——プロンプト・温度・
 * 出力の上限・検算（`parseOpeningCheck`）を写しにしないため。違うのは、
 * コマンドが結果を文書として開くことだけ。
 */
export async function generateOpeningCheck(
  work: WorkEntry,
  resolved: { provider: AIProvider; model: string },
  material: OpeningMaterial,
  progressTitle: string
): Promise<OpeningGenerateOutcome> {
  let responseText: string | undefined;
  let failure: unknown;

  await withCancellableProgress(progressTitle, async (_progress, token) => {
    const controller = new AbortController();
    token.onCancellationRequested(() => controller.abort());
    try {
      // 「開始」の記録は呼ぶ側が確認のあとに書く（`confirmShowsWorkTitle.test.ts`）
      const response = await resolved.provider.generate({
        systemPrompt: OPENING_CHECK_SYSTEM_PROMPT,
        userPrompt: buildOpeningCheckPrompt({
          workTitle: work.title,
          genre: material.genre,
          logline: material.logline,
          openingText: material.openingText,
          reader: material.reader,
        }),
        model: resolved.model,
        // 判定と根拠を出すだけなので、揺らす理由が無い。
        // 0にしないのは、同じ言い回しが6要素に並ぶのを避けるため
        temperature: 0.2,
        // **応答の見込みと実上限を分けて渡す**（設計書6.77の第2段）。
        // 渡さないと、関所もOllamaの `num_ctx` も設定値（既定16,384）で
        // 動く——6要素の判定と根拠なので、実際にはその何分の一も使わない
        maxOutputTokens: resolveOutputTokensForSend(
          resolved.provider.id,
          resolved.model,
          "opening_check"
        ),
        plannedOutputTokens: resolveOutputTokensForPlanning(
          resolved.provider.id,
          resolved.model,
          "opening_check"
        ),
        jsonSchema: OPENING_CHECK_SCHEMA as unknown as object,
        disableThinking: true,
        // **numCtx は渡さない。** 送るのは冒頭3,000字だけなので、
        // 受け皿（プロバイダ側）が送る文字数から見積もるほうが正確になる
        meta: { feature: "opening_check", workFolder: work.folderPath },
        signal: controller.signal,
      });
      if (response.truncated) {
        failure = new Error("応答が出力上限で切れました。");
        return;
      }
      responseText = response.text;
    } catch (error) {
      failure = error;
    }
  });

  if (failure) {
    // 中止は失敗ではない。作者が自分で止めたことを警告で知らせ直さない
    if (failure instanceof AIError && failure.kind === "aborted") {
      return { kind: "cancelled" };
    }
    return { kind: "failed", error: failure };
  }
  if (responseText === undefined) return { kind: "cancelled" };

  // 送った冒頭を渡す。**ほめる欄の引用は、この本文と照合して残す**（1.9）
  // **読者を渡した回だけ、直す方向を読む**（1.2。宛先の無い方向は出さない）
  const result = parseOpeningCheck(responseText, material.openingText, {
    directionsRequested: material.reader !== undefined,
  });
  if (!result) {
    // **応答の中身は捨てない。** 通知には出さなくても、ログには残す
    logFailure("冒頭診断", {
      理由: "応答を読み取れません",
      // 形のずれか切れかを、抜粋を読み解かずに見分けられるようにする
      形: responseShapeForLog(responseText),
      応答: responseExcerptForLog(responseText),
    });
    return { kind: "unreadable" };
  }

  return {
    kind: "done",
    promptVersion: openingCheckPromptVersion(publicityReaderMark(material.reader)),
    report: {
      workTitle: work.title,
      excerptChars: material.openingText.length,
      readerLabel: openingReaderLabel(material.reader),
      result,
    },
  };
}

export interface OpeningMaterial {
  /** 第1話の冒頭。上限まで切ってある */
  openingText: string;
  genre: string;
  logline: string;
  /**
   * 直す方向を向ける読者（1.2）。紹介文と同じ材料・同じ優先順位
   * （`loadPublicityReader`）。**無ければ方向を頼まない**
   */
  reader: PublicityReader | undefined;
}

/**
 * 診断の材料を集める。
 *
 * **冒頭本文の取り方は紹介文（`generateBlurb.ts`）と同じ道を通る**
 * （`scanWork` → `loadEpisodeBodies`）。合本（全話が1ファイル）の作品でも
 * 第1話を切り出せるのは、`loadEpisodeBodies` がその違いを吸収するからである。
 * 別の読み方を新しく作ると、片方の形の作品でだけ壊れる。
 *
 * 紹介文と違うのは、**先頭の1話しか使わない**ところである。あちらは作品の
 * 雰囲気が要るので数話ぶんを詰めるが、こちらは「冒頭で決まるか」を見るので、
 * 2話目以降を混ぜると前提が崩れる。
 *
 * **集まらなかった理由は返すだけ**（知らせは呼ぶ側が出す）。外部AIから頼まれた
 * 実行（`run.request`）は、理由を作者の画面ではなく頼んだ側へ返すため。
 */
export async function collectOpening(
  work: WorkEntry
): Promise<{ ok: true; material: OpeningMaterial } | { ok: false; reason: string }> {
  const scan = await scanWork(work, { announce: true });
  if (scan.episodes.length === 0) {
    return { ok: false, reason: "本文ファイルが見つかりません。" };
  }

  const loaded = await loadEpisodeBodies(scan.episodes, await readMemoMarkers(work));
  const first = loaded.bodies[0];
  if (!first) {
    return {
      ok: false,
      reason:
        loaded.conflicted.length > 0
          ? "どちらの文を残すか決まっていない箇所があるため、冒頭を読み込めませんでした。残す文を選んでから実行してください。"
          : "読める本文がありません。",
    };
  }

  const sections = parsePlotMarkdown(await readPlotText(work)).sections;
  return {
    ok: true,
    material: {
      openingText: first.body.slice(0, OPENING_EXCERPT_MAX_CHARS),
      // プロットが無くても診断はできる。材料が1つ減るだけなので止めない
      genre: plotValue(sections.genre),
      logline: plotValue(sections.logline),
      // 読めなくても止めない（`loadPublicityReader` の約束。読めなかったことはログへ）
      reader: await loadPublicityReader(work, "冒頭診断"),
    },
  };
}

/** 書かれていない項目（テンプレートの案内だけ）は空として渡す */
function plotValue(body: string): string {
  return isBlankPlotSection(body) ? "" : body.trim();
}

export interface OpeningCheckReport {
  workTitle: string;
  /** 実際に見た冒頭の字数。**末尾の断りに出す** */
  excerptChars: number;
  /**
   * 直す方向を向けた読者の言い方（`openingReaderLabel`）。
   * 読者が決まっていなければ undefined（方向の節は案内だけになる）
   */
  readerLabel?: string;
  result: OpeningCheckResult;
}

/**
 * 生成文書の種類（ファイル名の前置き。設計書6.17.7）。
 *
 * 見出しには作品名まで入れるが、ファイル名には入れない
 * （置き場が作品ごとに分かれているので要らない）。
 */
export const OPENING_CHECK_KIND = "冒頭診断";

/**
 * 診断結果をMarkdownへ整形する。
 *
 * VS Code APIに依存しない純関数にしてある（単体テストの対象）。
 * **答えの見た目は、答えの中身と同じくらい壊れやすい**——印の出し分けを
 * 間違えると、意図的な保留が欠点として並ぶ。
 */
export function renderOpeningCheck(report: OpeningCheckReport): string {
  const byElement = new Map(
    report.result.elements.map((entry) => [entry.element, entry])
  );

  const lines: string[] = [
    `# ${OPENING_CHECK_KIND}：${report.workTitle}`,
    "",
    /*
      **ほめる欄をいちばん先に出す**（プロンプト設計書1.9の4、作者の方針
      2026-09-24「ほめることができる場所は、省略せずきちんとほめて」）。
      表や総評の後ろへ回すと、読み終える前に閉じられて届かない。
      折りたたまず、件数で切らない
    */
    ...strengthLines(report.result),
    "## 読者に伝わるか（5W1H）",
    "",
    `| 要素 | 伝わるか | 根拠・理由 |`,
    `| --- | :---: | --- |`,
  ];

  for (const element of OPENING_ELEMENTS) {
    const judgement = byElement.get(element);
    lines.push(
      `| ${element} | ${elementMark(judgement)} | ${markdownTableCell(reason(judgement))} |`
    );
  }

  lines.push(
    "",
    `${MARK_CONVEYED} 伝わる／${MARK_INTENTIONAL} 意図的な保留（欠点ではありません）／` +
      `${MARK_NOT_CONVEYED} 伝わらない`,
    "",
    "## 続きを読みたくなる引き",
    ""
  );

  const hook = report.result.hook;
  if (!hook) {
    // 読めなかったことを「引きが無い」に落とさない（`parseOpeningCheck` の注釈）
    lines.push("判定が返りませんでした。");
  } else if (hook.present) {
    lines.push(hook.note || "引きがあると判定されました（説明はありません）。");
  } else {
    lines.push(
      hook.note
        ? `引きは見当たりませんでした。${hook.note}`
        : "引きは見当たりませんでした。"
    );
  }

  lines.push("", "## 総評", "");
  lines.push(adviceLine(report.result));

  lines.push("", ...directionLines(report));

  lines.push(
    "",
    "---",
    "",
    `この診断は冒頭 ${report.excerptChars} 字だけを見ています。判断するのは作者です。`,
    ""
  );

  return lines.join("\n");
}

/**
 * 効いている所の節。
 *
 * **引用は照合済みのものだけが届く**（`parseOpeningCheck`）。落とした数は
 * 黙らずに書く——「AIはもっと挙げたが、本文に無い文だった」ことが
 * 作者に見えないと、ほめる所が少ない冒頭だと読まれてしまう。
 */
function strengthLines(result: OpeningCheckResult): string[] {
  const lines = ["## 効いている所", ""];
  if (result.strengths.length === 0) {
    lines.push("本文から引いて示せる、効いている所は返りませんでした。");
  } else {
    for (const item of result.strengths) {
      lines.push(`- 「${item.quote}」——${item.why}`);
    }
  }
  if (result.strengthsDropped > 0) {
    lines.push(
      "",
      `本文に見つからない引用のもの ${result.strengthsDropped}件は外しました。`
    );
  }
  lines.push("");
  return lines;
}

/**
 * 総評の1行。
 *
 * **直す所が無いことを、返らなかったことと取り違えない**（1.9の1）。
 * 欄が在って空なら、それは「直す所は無い」というAIの答えである。
 */
function adviceLine(result: OpeningCheckResult): string {
  if (result.advice) return result.advice;
  if (!result.adviceAnswered) return "総評が返りませんでした。";
  // 直す所は無いが、読者に向けて強められる方向はある——という答えもある（1.2）。
  // 「見当たりません」だけだと、下の方向の節と食い違って読める
  return result.directions.length > 0
    ? "直すべき所は見当たりません。読者に向けてさらに強められる方向を、下に挙げます。"
    : "直すべき所は見当たりません。";
}

/**
 * 読者に向けて直す方向の節（1.2）。
 *
 * **0件は「挙げる所は無い」という答え**として書く（1.9。作者の言葉
 * 「無理してひねり出さなくても良いですよ」）。欄ごと返らなかったときとは分ける。
 * 読者が決まっていなければ、決めれば出せることだけを案内する。
 */
function directionLines(report: OpeningCheckReport): string[] {
  const result = report.result;
  if (!result.directionsRequested || !report.readerLabel) {
    return [
      "## 読者に向けて直す方向",
      "",
      `「${TARGET_READER_ENTRY_TITLE}」で狙いの読者を決めると、その読者に向けて直す方向も挙げます。`,
    ];
  }
  const lines = [`## ${report.readerLabel}に向けて直す方向`, ""];
  if (result.directions.length > 0) {
    for (const item of result.directions) {
      lines.push(`- ${item.direction}（根拠：「${item.quote}」）——${item.why}`);
    }
    lines.push("", "示しているのは方向だけです。どう書くかは作者が決めてください。");
  } else if (result.directionsAnswered) {
    lines.push("この読者に向けて、いま直す方向として挙げる所はありませんでした。");
  } else {
    lines.push("直す方向が返りませんでした。");
  }

  // 落とした数は黙らずに書く（ほめる欄と同じ。AIが挙げたのに見えない理由を残す）
  const dropped = result.directionsDropped;
  const notes: string[] = [];
  if (dropped.notFound > 0) {
    notes.push(`根拠の引用が本文に見つからないもの ${dropped.notFound}件`);
  }
  if (dropped.exampleLike > 0) {
    notes.push(`例文や書き換えた文を含んでいたもの ${dropped.exampleLike}件`);
  }
  if (dropped.overLimit > 0) {
    notes.push(`上限を超えたもの ${dropped.overLimit}件`);
  }
  if (notes.length > 0) lines.push("", `${notes.join("、")}は外しました。`);
  return lines;
}

function elementMark(judgement: OpeningElementJudgement | undefined): string {
  if (!judgement) return MARK_NOT_CONVEYED;
  if (judgement.conveyed) return MARK_CONVEYED;
  return judgement.note.includes(INTENTIONAL_MARKER)
    ? MARK_INTENTIONAL
    : MARK_NOT_CONVEYED;
}

function reason(judgement: OpeningElementJudgement | undefined): string {
  if (!judgement) return "判定が返りませんでした。";
  return judgement.note || "説明が返りませんでした。";
}
