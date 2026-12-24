import { confirmAiOf } from "../core/confirmMemory";
import { reportStepStopped } from "../core/suiteAiSignals";
import { readMemoMarkers } from "../core/memoMarkerStore";
import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import {
  resolveOutputLimitForSend,
  resolveOutputTokensForPlanning,
  truncatedOutputAdvice,
} from "../ai/outputLimit";
import { confirmProviderReachable } from "./aiConnectivity";
import { paidCostLines } from "../core/paidUsageNotice";
import {
  WHITESPACE_RUNAWAY_ADVICE,
  endsInWhitespaceRunaway,
  truncationReasonForLog,
} from "../core/truncatedResponse";

import { scanWork } from "../core/scanner";
import { loadEpisodeBodies } from "../core/episodeBodies";
import { SynopsisStore } from "../core/synopsisStore";
import { CatchphraseHistory } from "../core/catchphraseHistory";
import {
  buildSynopsisMarkdown,
  parseSynopsisMarkdown,
  SYNOPSIS_FILE,
  SYNOPSIS_LABEL,
  type SynopsisDoc,
} from "../core/synopsisDoc";
import { rewriteMarkdownFile } from "../core/plotFile";
import { hasUnsavedOpenDocument } from "../core/openDocumentEdit";
import { buildSynopsisListMarkdown } from "../core/synopsisMarkdown";
import { loadSynopsisChapterMarks } from "../core/synopsisChapters";
import { buildEmotionCurveMarkdown } from "../core/emotionCurve";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import {
  BLURB_MAX_CHARS,
  BLURB_SCHEMA,
  BLURB_SYSTEM_PROMPT,
  BLURB_TEMPERATURE,
  CATCHPHRASE_MAX_CHARS,
  CATCHPHRASE_SCHEMA,
  CATCHPHRASE_TEMPERATURE,
  buildBlurbPrompt,
  buildCatchphrasePrompt,
} from "../prompts/blurb";
import { withCancellableProgress } from "../views/progress";
import { reportAIError } from "./reportAIError";
import {
  logFailure,
  logStep,
  responseExcerptForLog,
  useLogFile,
} from "../core/logger";
import {
  publicityReaderNotice,
  type PublicityReader,
} from "../core/publicityReader";
import {
  blurbReaderLeakNote,
  READER_LEAK_REASON_HEAD,
  screenCatchphrases,
} from "../core/blurbValidation";
import { loadPublicityReader } from "./publicityReader";
import { askText, cancelItem, isCancelItem } from "../views/dialogs";
import { confirmRun, warnWithLog } from "../views/notify";

/**
 * 作品紹介文（P-06）とキャッチコピー3案（P-08）。
 *
 * **どちらも自動では書き込まない。** 読者に見せる文章に正解は無く、
 * 決めるのは作者である。案を見せて、選ばれたものだけを
 * `設定/synopsis.md` へ書く。
 */

/**
 * 紹介文・キャッチコピーへ渡す冒頭本文の量。
 * 多く送っても紹介文は良くならず、料金だけ増える。
 *
 * **プロット逆算の `PLOT_OPENING_EXCERPT_CHARS`（3,000字）とは別物である。**
 * 以前はどちらも同じ名前を名乗り、値だけが違っていた
 * （設計書6.77の第2段で改名）。紹介文は文体まで読者に見せる文章なので、
 * 骨格だけで足りるプロットより長く採る。
 */
export const BLURB_OPENING_EXCERPT_CHARS = 6000;
/** 紹介文の材料にする、各話あらすじの件数 */
const SYNOPSES_FOR_BLURB = 30;

/**
 * 実行前の確認の文面（0.45.3）。
 *
 * **各話あらすじが1件も無ければ、その旨を添える。** 実機で測ったところ
 * （2026-09-11、F-21）、冒頭2話だけ・あらすじ0件で作った紹介文は
 * 「幽霊のまま復讐する話」になり、この作品の中心（文佳への転生）に
 * 一言も触れなかった。あらすじ18件を渡すと転生も動機も入った。
 * 材料が無くても作れるが、**核を外したものが出る**。止めはしない——
 * 短い作品では冒頭だけで足りることもある。先に作るかは作者が決める。
 */
export function blurbConfirmMessage(input: {
  model: string;
  costNotice: string;
  synopsisCount: number;
  /** 手元のAIがこの PC の外を指すときの「（宛先: 〜）」。無ければ空 */
  destination?: string;
}): string {
  const hint =
    input.synopsisCount === 0
      ? "\n各話あらすじがまだありません。無くても作れますが、本筋を外した紹介文になることがあります。" +
        "先に「各話あらすじ」を済ませてから作るのがおすすめです。"
      : "";
  return `作品紹介文を作ります（AIの呼び出しは1回）。\nモデル: ${input.model}${input.destination ?? ""}${input.costNotice}${hint}`;
}

export async function generateWorkBlurb(
  work: WorkEntry,
  registry: AIRegistry
): Promise<void> {
  useLogFile(work.folderPath);
  // **AIの設定より先に、書き込み先の未保存を確かめる**（設計書6.4.8の3）。
  // 書く段で断ると、処理量（有料なら料金）を使ってから何も残らない
  if (await stopIfSynopsisUnsaved(work)) return;
  const resolved = await ensureConfigured(registry, "generate");
  if (!resolved) return;

  const material = await collectMaterial(work, "作品紹介文");
  if (!material) return;

  // **繋がるかを、費用の確認より先に確かめる**（設計書6.51）。
  // 繋がらないと分かっているのに料金の話をしても意味がない。
  // 材料が集まらなかった回（上で return する）はAIを呼ばないので、ここに置く。
  // モデル名を渡すのは、LM Studioをこの場から起こしたときの読み込みに要るため
  if (
    !(await confirmProviderReachable(
      resolved.provider,
      "作品紹介文の作成",
      resolved.model
    ))
  ) {
    return;
  }

  const costNotice = resolved.provider.isPaid
    ? `\n${paidCostLines(resolved.provider.displayName, 1).join("\n")}`
    : "";
  const confirmed = await confirmRun(
    blurbConfirmMessage({
      model: resolved.model,
      costNotice,
      synopsisCount: material.chapterSynopses.length,
      destination: localAiDestinationNotice(resolved.provider.id),
    }),
    "実行",
    // どの作品かを確認画面に出す（ノートPCの実機、2026-09-23）
    { remember: { id: "ai.run.generateBlurb", ai: confirmAiOf(resolved.provider, resolved.model) }, work }
  );
  if (!confirmed) return;
  // 確認の画面を出している間に書き始めることがあるので、呼ぶ直前にもう一度見る
  if (await stopIfSynopsisUnsaved(work)) return;

  // **応答の見込みに実測を使う**（設計書6.65.16の2、6.77の第2段）。
  // 紹介文は400字ほどだが、渡さないとOllamaの `num_ctx` が
  // 既定の8,192で確保される
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    resolved.provider.id,
    resolved.model,
    "blurb"
  );
  // **場所の確保（上）と、実際に送る上限（下）は別物である**（設計書6.77の
  // 第2段）。上を上限として送ると、測っていないモデルでは上限が設定値の
  // 半分になり、長い応答が途中で切れる
  //
  // **上限は出どころごと受け取る**（キャッチコピー側と同じ、0.33.9）。
  // 切り詰められたときの直し方は、上限が設定から来たのか実測から来たのかで
  // 変わる（実測で頭打ちなのに「設定を大きくして」と言うのは嘘になる）
  const outputLimit = resolveOutputLimitForSend(
    resolved.provider.id,
    resolved.model,
    // **`blurb` には同梱の実測が無い**（`core/bundledTuning.ts`）。1件しか
    // 無い実測が「上限で切り詰められた回」の 16,384 で、要った量ではない
    // ため。測れるまでは、これまでどおり設定値がそのまま上限になる
    "blurb"
  );
  const sendOutputTokens = outputLimit.tokens;

  const response = await withCancellableProgress(
    "作品紹介文を作っています",
    async (_progress, token) => {
      // **中止ボタンをAIまで届かせる。** 受け取らないと、ボタンは出るのに
      // 押しても何も起きない（有料AIでは課金が続く）。0.28.3
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      try {
        return await resolved.provider.generate({
          systemPrompt: BLURB_SYSTEM_PROMPT,
          userPrompt: buildBlurbPrompt({
            workTitle: material.workTitle,
            plot: material.plot,
            openingExcerpt: material.openingExcerpt,
            chapterSynopses: material.chapterSynopses,
            reader: material.reader,
          }),
          model: resolved.model,
          // 紹介文は読ませる文章なので、抽出より少し揺らす
          temperature: BLURB_TEMPERATURE,
          maxOutputTokens: sendOutputTokens,
          plannedOutputTokens,
          jsonSchema: BLURB_SCHEMA as unknown as object,
          disableThinking: true,
          signal: controller.signal,
          meta: { feature: "blurb", workFolder: work.folderPath },
        });
      } catch (error) {
        // 全工程実行の段なら、止まった理由を渡す（設計書6.120.7）。1回きりの
        // 呼び出しなので、何も出る前に止まった（「走りませんでした」）
        reportStepStopped("generate", error, resolved?.provider.displayName, {
          partial: false,
        });
        reportAIError("作品紹介文の生成", error);
        return undefined;
      }
    }
  );
  if (!response) return;

  const parsed = parseBlurbResponse(response.text);
  if (!parsed) {
    // **切り詰めは、切り詰めとして伝える**（設計書6.77の第2段。あらすじ生成と
    // 同じ文言）。「読み取れませんでした」だけだと、作者からは上限が足りない
    // のかAIの気まぐれなのか区別が付かない
    const truncated = response.truncated === true;
    // **空白だけの行で埋まった回は、上限の不足と分ける**（残課題8。
    // 2026-09-19、さくらのAI `preview/Qwen3.6-35B-A3B` で実際に起きた）。
    // 上限を大きくしても空白が長くなるだけなので、上限の案内は嘘になる
    const runaway = endsInWhitespaceRunaway(response.text);
    logFailure("作品紹介文の生成", {
      理由: truncationReasonForLog(response) ?? "応答を読み取れません",
      応答: responseExcerptForLog(response.text.trimEnd()),
    });
    void warnWithLog(
      // **文言を自前で書かない**（0.33.9）。上限が実測から来ているときに
      // 「設定を大きくして」と言うのは嘘で、作者は直らない操作を繰り返す
      runaway
        ? WHITESPACE_RUNAWAY_ADVICE
        : truncated
          ? truncatedOutputAdvice(outputLimit, response)
          : "応答を読み取れませんでした。"
    );
    return;
  }

  // 字数はコード側で数え直す。長すぎるものは切らずに、そのまま見せて判断させる
  const overLength = parsed.blurb.length > BLURB_MAX_CHARS;
  // **層の呼び名が出ていないかも見る**（プロンプトへ書いて渡すので、そのまま
  // 返ってくる前提。CLAUDE.md の失敗3）。字数と同じく捨てずに知らせる
  const readerLeak = blurbReaderLeakNote(parsed.blurb);

  // **案を見せるのに無題のエディターを開かない。** 以前は開いて閉じていたが、
  // 無題の文書は常に「未保存」なので、閉じる際にVS Codeが保存先を尋ね、
  // 採用するかどうかを選んだだけの作者に保存ダイアログが出ていた
  // （実機で発覚、2026-08-14）。400字ほどなので確認ダイアログに収まる
  const answer = await vscode.window.showInformationMessage(
    `作品紹介文ができました（${parsed.blurb.length}字）`,
    {
      modal: true,
      detail: [
        parsed.blurb,
        parsed.spoilerCheck ? `\n伏せた要素: ${parsed.spoilerCheck}` : "",
        overLength ? `\n目安の${BLURB_MAX_CHARS}字を超えています。` : "",
        readerLeak ? `\n${readerLeak}` : "",
        // 何に向けて書いたか（狙いを変えたら作り直すかの判断に要る）
        `\n${publicityReaderNotice(material.reader)}`,
        "\n採用すると 設定/synopsis.md に書き込みます。",
      ]
        .filter(Boolean)
        .join("\n"),
    },
    "採用"
  );
  if (answer !== "採用") return;

  await writeAdoptedSynopsis(work, material.workTitle, parsed.blurb, (current) => ({
    ...current,
    blurb: parsed.blurb,
  }));
}

export async function generateCatchphrases(
  work: WorkEntry,
  registry: AIRegistry
): Promise<void> {
  useLogFile(work.folderPath);
  // 紹介文と同じく、AIの設定より先に書き込み先の未保存を確かめる
  if (await stopIfSynopsisUnsaved(work)) return;
  const resolved = await ensureConfigured(registry, "generate");
  if (!resolved) return;

  const material = await collectMaterial(work, "キャッチコピー");
  if (!material) return;

  // **繋がるかを、費用の確認より先に確かめる**（設計書6.51）。
  // 紹介文と同じ扱い。「別の案を出す」で何度も回る作りなので、
  // 入口で1回だけ確かめる（ループの中には置かない）
  if (
    !(await confirmProviderReachable(
      resolved.provider,
      "キャッチコピーの作成",
      resolved.model
    ))
  ) {
    return;
  }

  // **紹介文と同じ2欄を渡す**（設計書6.77の第2段）。案が3つ返るだけなので
  // 応答は短いが、渡さないと関所とOllamaの `num_ctx` が設定値（既定16,384）で
  // 動き、ループを回すたびにその席を確保することになる
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    resolved.provider.id,
    resolved.model,
    "catchphrase"
  );
  // **上限は出どころごと受け取る**（設計書6.77の第2段、0.33.9のレビュー）。
  // 切り詰められたときの直し方は、上限が設定から来たのか実測から来たのかで
  // 変わる（実測で頭打ちなのに「設定を大きくして」と言うのは嘘になる）
  const outputLimit = resolveOutputLimitForSend(
    resolved.provider.id,
    resolved.model,
    "catchphrase"
  );
  const sendOutputTokens = outputLimit.tokens;

  const history = new CatchphraseHistory(work);
  const costNotice = resolved.provider.isPaid
    ? `\n${paidCostLines(resolved.provider.displayName, 1).join("\n")}`
    : "";
  const confirmed = await confirmRun(
    `キャッチコピーを3案作ります（AIの呼び出しは1回）。\nモデル: ${resolved.model}${localAiDestinationNotice(resolved.provider.id)}${costNotice}`,
    "実行",
    { remember: { id: "ai.run.generateCatchphrase", ai: confirmAiOf(resolved.provider, resolved.model) }, work }
  );
  if (!confirmed) return;

  // 「別の案を出す」を選ぶたび、却下した案を渡して繰り返す
  for (;;) {
    // 「別の案を出す」で回るたびにAIを呼ぶので、毎回その直前に見る
    // （案を選んでいる間に synopsis.md を書き始めることがある）
    if (await stopIfSynopsisUnsaved(work)) return;
    const rejected = await history.load();
    const response = await withCancellableProgress(
      "キャッチコピーを考えています",
      async (_progress, token) => {
        // 中止ボタンをAIまで届かせる（0.28.3）
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        try {
          return await resolved.provider.generate({
            systemPrompt: BLURB_SYSTEM_PROMPT,
            userPrompt: buildCatchphrasePrompt({
              workTitle: material.workTitle,
              plot: material.plot,
              blurb: material.currentDoc.blurb,
              openingExcerpt: material.openingExcerpt,
              rejected,
              reader: material.reader,
            }),
            model: resolved.model,
            // 案を出させるので、いちばん揺らす
            temperature: CATCHPHRASE_TEMPERATURE,
            maxOutputTokens: sendOutputTokens,
            plannedOutputTokens,
            meta: { feature: "catchphrase", workFolder: work.folderPath },
            jsonSchema: CATCHPHRASE_SCHEMA as unknown as object,
            disableThinking: true,
            signal: controller.signal,
          });
        } catch (error) {
          // 全工程実行の段なら、止まった理由を渡す（設計書6.120.7。1回きりの呼び出し）
          reportStepStopped("generate", error, resolved?.provider.displayName, {
            partial: false,
          });
          reportAIError("キャッチコピーの生成", error);
          return undefined;
        }
      }
    );
    if (!response) return;

    const candidates = parseCatchphraseResponse(response.text);
    // **振り分けは MCP と同じ関数**（字数・空・層の呼び名。写しを作らない）。
    // 層の呼び名（「すきま層」）が入った案は貼れないので落とす
    const screened = screenCatchphrases(candidates);
    const valid = screened.kept;
    const leaked = screened.dropped.filter((entry) =>
      entry.reason.startsWith(READER_LEAK_REASON_HEAD)
    );
    if (leaked.length > 0) {
      logStep(
        `キャッチコピー: 読者層の呼び名が入った案を${leaked.length}件落としました（${leaked
          .map((entry) => entry.candidate.text)
          .join("／")}）`
      );
    }
    if (valid.length === 0) {
      /*
        **切り詰めは、切り詰めとして伝える**（紹介文と同じ扱い、0.33.9）。
        「案が返りませんでした」だけだと、作者からは上限が足りないのか
        AIの気まぐれなのか区別が付かず、同じ操作を繰り返すことになる。
      */
      const truncated = response.truncated === true;
      // 空白で埋まった回は上限の不足と分ける（紹介文と同じ扱い。残課題8）
      const runaway = endsInWhitespaceRunaway(response.text);
      logFailure("キャッチコピーの生成", {
        理由: truncationReasonForLog(response) ?? "使える案がありません",
        応答: responseExcerptForLog(response.text.trimEnd()),
      });
      const retry = await vscode.window.showWarningMessage(
        runaway
          ? WHITESPACE_RUNAWAY_ADVICE
          : truncated
            ? truncatedOutputAdvice(outputLimit, response)
            : leaked.length > 0
              ? "使える案が返りませんでした（読者層の呼び名がそのまま入った案は落としました）。"
              : `${CATCHPHRASE_MAX_CHARS}字以内の案が返りませんでした。`,
        "もう一度",
        "やめる"
      );
      if (retry !== "もう一度") return;
      continue;
    }

    const picked = await showQuickPickKeepingFocus(
      [
        ...valid.map((candidate) => ({
          label: candidate.text,
          description: `${candidate.text.length}字 / ${candidate.kind}`,
          detail: candidate.intent ?? undefined,
          action: "adopt" as const,
          candidate,
        })),
        {
          label: "$(edit) 手直しして採用",
          description: "案をもとに自分で書く",
          action: "edit" as const,
          candidate: valid[0],
        },
        {
          label: "$(refresh) 別の案を出す",
          description: "今の3案は却下として覚え、もう一度作る",
          action: "again" as const,
          candidate: undefined,
        },
        // 作法を1つに揃える（他の選択画面と同じ見た目にする）
        cancelItem(),
      ],
      {
        title: `${material.workTitle} のキャッチコピー`,
        // 何に向けて書いたかを添える（狙いを変えたら出し直すかの判断に要る）
        placeHolder: `採用する案を選んでください。${publicityReaderNotice(material.reader)}`,
        ignoreFocusOut: true,
      }
    );

    if (!picked || isCancelItem(picked) || !("action" in picked)) return;

    if (picked.action === "again") {
      await history.add(valid.map((candidate) => candidate.text));
      continue;
    }

    let text = picked.candidate.text;
    if (picked.action === "edit") {
      const edited = await askText({
        title: "キャッチコピーを手直し",
        value: text,
        prompt: `${CATCHPHRASE_MAX_CHARS}字以内`,
        ignoreFocusOut: true,
        validateInput: (value) =>
          value.trim().length === 0
            ? "空にはできません。"
            : value.trim().length > CATCHPHRASE_MAX_CHARS
              ? `${CATCHPHRASE_MAX_CHARS}字以内にしてください（今 ${value.trim().length}字）。`
              : undefined,
      });
      if (!edited) return;
      text = edited.trim();
    }

    // 採用しなかった案は、次に同じものが出ないよう覚えておく
    await history.add(
      valid.map((candidate) => candidate.text).filter((item) => item !== text)
    );
    await writeAdoptedSynopsis(work, material.workTitle, text, (current) => ({
      ...current,
      catchphrase: text,
    }));
    return;
  }
}

interface BlurbMaterial {
  workTitle: string;
  plot: string;
  openingExcerpt: string;
  chapterSynopses: string[];
  currentDoc: SynopsisDoc;
  /** 狙いの読者（設計書6.6.5）。無ければ undefined（添えない） */
  reader: PublicityReader | undefined;
}

/**
 * 紹介文・キャッチコピーの材料を集める。
 *
 * @param action ログに書く機能の名前
 */
async function collectMaterial(
  work: WorkEntry,
  action: string
): Promise<BlurbMaterial | undefined> {
  const scan = await scanWork(work, { announce: true });
  if (scan.episodes.length === 0) {
    vscode.window.showWarningMessage("本文ファイルが見つかりません。");
    return undefined;
  }

  const bodies = (await loadEpisodeBodies(scan.episodes, await readMemoMarkers(work))).bodies;
  if (bodies.length === 0) {
    vscode.window.showWarningMessage("読める本文がありません。");
    return undefined;
  }

  // 冒頭から順に、上限まで詰める。紹介文は冒頭の雰囲気が要る
  let openingExcerpt = "";
  for (const episode of bodies) {
    if (openingExcerpt.length >= BLURB_OPENING_EXCERPT_CHARS) break;
    openingExcerpt += `${episode.body}\n\n`;
  }
  openingExcerpt = openingExcerpt.slice(0, BLURB_OPENING_EXCERPT_CHARS);

  let chapterSynopses: string[] = [];
  try {
    const set = await new SynopsisStore(work).load();
    chapterSynopses = set.episodes
      .slice(0, SYNOPSES_FOR_BLURB)
      .map((item) =>
        item.chapter !== null
          ? `第${item.chapter}話: ${item.synopsis}`
          : item.synopsis
      );
  } catch {
    // あらすじが読めなくても紹介文は作れる。材料が減るだけ
  }

  return {
    workTitle: work.title,
    plot: await readPlot(work),
    openingExcerpt,
    chapterSynopses,
    currentDoc: await readSynopsisDoc(work),
    // **確認より先に読む**（サブタイトルと同じ）。読めなくても止めない
    reader: await loadPublicityReader(work, action),
  };
}

async function readPlot(work: WorkEntry): Promise<string> {
  const config = await readWorkConfig(work);
  const target = path.join(workPaths(work, config).settings, "plot.md");
  try {
    const bytes = await vscode.workspace.fs.readFile(path.toUri(target));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

async function synopsisPath(work: WorkEntry): Promise<string> {
  const config = await readWorkConfig(work);
  return path.join(workPaths(work, config).settings, SYNOPSIS_FILE);
}

/**
 * 各話あらすじの本文を組み立てる。無ければ空文字。
 *
 * あらすじの真実は `chapter_synopses.json` にあるので、
 * 文書へ載せるときは毎回ここから作り直す。
 */
async function buildEpisodeSection(
  work: WorkEntry,
  workTitle: string
): Promise<{ episodes: string; emotion: string }> {
  let set;
  try {
    set = await new SynopsisStore(work).load();
  } catch {
    // あらすじが読めなくても紹介文は書ける。載せないだけにする
    return { episodes: "", emotion: "" };
  }
  if (set.episodes.length === 0) return { episodes: "", emotion: "" };

  return {
    episodes: buildSynopsisListMarkdown(set, {
      workTitle,
      headingLevel: 2,
      includeTitle: false,
      // 章立ての台帳がある作品は、章ごとに見出しを挟む（設計書6.66.4の3）。
      // 台帳が無ければ印は空で、いままでどおりの一覧になる
      chapters: await loadSynopsisChapterMarks(work, set),
    }),
    emotion: buildEmotionCurveMarkdown(set.episodes),
  };
}

/**
 * 紹介文は変えず、各話あらすじの部分だけを今の内容へ更新する。
 *
 * 「設定資料集を出力」から呼ぶ。あらすじを作り直したあと、
 * 読み物の側も追随させるため。
 *
 * **書けなければ投げる**（未保存の変更がある・読み込み後に外で変わった等。文は作者に見せられる形）。
 * 0.107.12 までは書き手の中でエラーを出して戻っていたので、呼び手は「各話あらすじを作りました」と
 * 言い続けていた。
 */
export async function refreshSynopsisDoc(
  work: WorkEntry,
  workTitle: string
): Promise<void> {
  await writeSynopsisDoc(work, workTitle, (current) => current);
}

/**
 * `設定/synopsis.md` を読む。無ければ空の内容を返す。
 *
 * **更新告知（P-30）も同じものを読む**ので公開してある。写しを作ると、
 * 見出しの形を変えたときに片方だけが読めなくなる。
 */
export async function readSynopsisDoc(work: WorkEntry): Promise<SynopsisDoc> {
  try {
    const bytes = await vscode.workspace.fs.readFile(
      path.toUri(await synopsisPath(work))
    );
    return parseSynopsisMarkdown(new TextDecoder().decode(bytes));
  } catch {
    return { catchphrase: null, blurb: "" };
  }
}

/**
 * `synopsis.md` を書き換える。
 *
 * **今ある内容を読んでから、変える部分だけを差し替える。**
 * 紹介文を作り直しても採用済みのキャッチコピーは残す（その逆も同じ）。
 *
 * **書く口は plot.md と同じ**（`rewriteMarkdownFile`、設計書6.4.8）——読み込み時のハッシュを照合し、
 * エディターで開いていれば変わった所だけを文書へ当てて保存し、**未保存の変更があれば書かずに投げる**。
 * 0.107.12 までは自前の「退避 → 新規作成」で、照合も未保存の確かめもしていなかったため、
 * 開いたまま書きかけていると巻き込むか、Ctrl+S が「ファイルのほうが新しい」で断られた。
 *
 * 書けなければ投げる（文は作者に見せられる形）。知らせ方は呼び手が決める
 * （採用の場面はその場で断り、資料集の書き出しは失敗の知らせへ回す）。
 */
async function writeSynopsisDoc(
  work: WorkEntry,
  workTitle: string,
  update: (current: SynopsisDoc) => SynopsisDoc
): Promise<void> {
  const target = await synopsisPath(work);
  // 各話あらすじと感情曲線も同じ文書に載せる（作者の要望、2026-08-14／15）。
  // 真実は chapter_synopses.json 側にあるので、書くたびに組み立て直す
  const sections = await buildEpisodeSection(work, workTitle);

  await rewriteMarkdownFile(
    target,
    (current) =>
      buildSynopsisMarkdown(
        workTitle,
        update(current ? parseSynopsisMarkdown(current) : { catchphrase: null, blurb: "" }),
        sections.episodes,
        sections.emotion
      ),
    SYNOPSIS_LABEL
  );

  // **書いたら開いて見せる。** 「どこに入ったのか分からない」と
  // 言われていた（作者の指摘、2026-08-16）。
  // どのエディターで開くかは決め打ちしない。`vscode.open` なら
  // 作者が既定にしたもの（Markdown Editor など）で開く
  await vscode.commands.executeCommand("vscode.open", path.toUri(target));
}

/**
 * 採用した紹介文・キャッチコピーを書く。書けなければ、その理由を出す。
 *
 * AIの答えはもう出ているので、ここで断るのは「呼んでいる間に作者が打ち始めた」ときだけ
 * （呼ぶ前の確かめは `stopIfSynopsisUnsaved`）。**採用した文はログに残す**——やり直すと
 * もう一度AIを呼ぶ（有料なら料金がかかる）ので、書けなかった文を捨てない（実装ルール5）
 *
 * @param adopted 作者が採用した紹介文／キャッチコピー（書けなかったときにログへ残す）
 */
async function writeAdoptedSynopsis(
  work: WorkEntry,
  workTitle: string,
  adopted: string,
  update: (current: SynopsisDoc) => SynopsisDoc
): Promise<void> {
  try {
    await writeSynopsisDoc(work, workTitle, update);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logFailure("紹介文・キャッチコピーの書き込み", { 詳細: detail, 採用した文: adopted });
    void vscode.window.showErrorMessage(`${detail}（採用した文はログに残しました）`);
  }
}

/**
 * synopsis.md に未保存の変更があれば、保存を頼んで true を返す（断りの文は書く口と同じ呼び名）。
 *
 * **AIを呼ぶ前に確かめる**（`generatePlot` の `stopIfPlotUnsaved` と同じ考え方）。書く段で断ると、
 * 処理量（有料なら料金）を使ってから何も残らない。書く口の確かめも残す（呼んでいる間に打ち始めることがある）
 */
async function stopIfSynopsisUnsaved(work: WorkEntry): Promise<boolean> {
  if (!hasUnsavedOpenDocument(await synopsisPath(work))) return false;
  void vscode.window.showWarningMessage(
    `${SYNOPSIS_LABEL}に保存していない変更があります。保存してから、もう一度やり直してください。`
  );
  return true;
}

import {
  parseBlurbResponse,
  parseCatchphraseResponse,
} from "../core/blurbValidation";
import { localAiDestinationNotice } from "./localAiDestination";

// **解析は core へ移した**（0.66.0。MCP の束から使うため。設計書6.87.3）。
// 使う側の書き方は今までどおりでよい
export {
  parseBlurbResponse,
  parseCatchphraseResponse,
} from "../core/blurbValidation";
