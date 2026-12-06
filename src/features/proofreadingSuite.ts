import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { withAiTurn } from "./aiTurn";
import type { WorkEntry } from "../models/types";
import { withProgress } from "../views/progress";
import {
  confirmRun,
  presaveLine,
  whenNoticePicked,
  type ConfirmPresave,
} from "../views/notify";
import type { AiGrayReason } from "../core/aiReachability";
import { beginQuietAiStep, type AiBlockSignal } from "../core/suiteAiSignals";
import { logFailure, logStep, useLogFile } from "../core/logger";
import {
  describeRunCancelledStep,
  describeRunEnd,
  describeRunStart,
  describeRunStep,
} from "../core/runLog";
import * as path from "../core/paths";
import {
  DEFAULT_EPISODE_CHECK_IDS,
  DEFAULT_PROOFREADING_CHECK_IDS,
  EPISODE_PROOFREADING_CHECKS,
  PROOFREADING_CHECKS,
  PROOFREADING_EPISODE_SELECTION_KEY,
  SECONDS_PER_CHUNK,
  PROOFREADING_SUITE_SELECTION_KEY,
  AI_BLOCK_CANCEL_BUTTON,
  AI_BLOCK_FIX_BUTTONS,
  AI_BLOCK_RUN_REST_BUTTON,
  AI_NOT_RUN_RETRY_BUTTONS,
  buildSuiteConfirm,
  describeAiBlockedBeforeRun,
  describeStep,
  describeSuiteResult,
  describeSuiteRetryQuestion,
  primaryAiBlockReason,
  type SuiteNotRun,
  outcomeKindOf,
  outcomeNotesOf,
  outcomeReasonOf,
  parseStoredSelection,
  serializeSelection,
  sortToRunOrder,
  type CheckRunOptions,
  type ProofreadingCheck,
  type ProofreadingCheckId,
  type SuiteEstimate,
  type SuiteStepResult,
} from "../core/proofreadingSuite";
import { scanWork } from "../core/scanner";
import { readChunkSettings } from "./chunkSettings";
import type { AIRegistry, AssignableFeature } from "../ai/registry";
import { estimateCallsTimeFor } from "../ai/runTimeEstimate";
import { mergeCallTimeEstimates, type CallTimeEstimate } from "../core/etaEstimate";
import { localAiDestinationNotice } from "./localAiDestination";

/**
 * 校正をまとめて実行する（設計書6.80）。
 *
 * ## 処理を持たない
 *
 * ここがするのは「どれを・どの順で走らせるか」と「終わったあとに内訳を
 * 数えること」だけである。**各機能は既にあるコマンドをそのまま呼ぶ**——
 * 確認・見積もり・札・通知は各機能のものを通す。処理を写すと、片方だけ
 * 直したときに「メニューからは動くのにまとめ実行では違う」が起きる。
 *
 * ## 札を取らない
 *
 * AIの順番待ち（設計書6.76）の札は各機能が取る。まとめ側でも取ると、
 * **自分の機能が自分を待つ**（永遠に始まらない）。
 *
 * ## 1つずつ、順に走らせる
 *
 * 並べて走らせると、作者は「いま何を見ているのか」を見失う。中止したら
 * 残りは走らせない——止めたのに次が始まるのは、押した意味が無い。
 *
 * ## 中止ボタンは持たない（0.33.7のレビュー）
 *
 * ここで `withCancellableProgress` を使うと、**中止ボタンが2つ並ぶ**——
 * まとめ側と、いま走っている検知のものである。作者が選択画面（6.76）で
 * 「まとめ」を選んで止めても、その合図は走っている検知へ届かず、検知は
 * 最後まで走り切っていた。中止は**実行中の検知のもの1つ**に寄せる。
 * 検知が止まれば `cancelled` が返り、まとめもそこで残りを走らせない。
 *
 * ## 失敗しても、残りは走らせる
 *
 * AIの失敗や応答の読み取り失敗は、次の検知を止める理由にならない。
 * 例外を投げるコマンドがあっても内訳ごと失わないよう、1件ずつ包んで
 * 記録し、**通知は必ず出す**（`finally`）。
 */

/** 前回の選択の控え。`context.globalState` をそのまま渡せる形だけを要求する */
export interface SelectionMemento {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void>;
}

export interface ProofreadingSuiteDeps {
  readonly memento: SelectionMemento;
  /** その分類で、提案パネルにまだ手を付けていない件数（設計書6.37.3） */
  remainingIn(category: string): number;
  /**
   * 確認に出す見積もり（本文の量・チャンク数・使うAI）。
   *
   * **取れなくても確認は出す。** モデルの詳細が引けない（サーバーが
   * 止まっている）ときに黙って走り始めるほうが困る。
   */
  estimate?(
    checks: readonly ProofreadingCheck[]
  ): Promise<SuiteEstimate | undefined>;
  /**
   * 作品の中の未保存（作者の判断 2026-11-02。`features/presave.ts`）。
   *
   * まとめ実行の確認の窓に「未保存の N 件を保存してから実行します」と書き、
   * ［実行］で保存してから中の検知を走らせる。中の検知は確認を飛ばすので、
   * 保存はここでしか訊けない
   */
  presave?: ConfirmPresave;
  /**
   * 原稿エディターの「この話を校正」・Ctrl+Alt+A から来たときの、その話の場所
   * （作者の答え 2026-11-27。設計書6.25）。
   *
   * あれば、選べるのは話1つに絞れる校正だけになり、各校正へこの話だけを見るよう
   * 伝える。前回の選択の控えも作品全体の道と分ける。無ければ今までどおり作品全体
   */
  readonly episodeFile?: string;
  /**
   * AI が使えるかの確かめと、使えなかったときの受け口（設計書6.120.7）。
   * 無ければ確かめない（試験・今までの呼び方）
   */
  readonly ai?: SuiteAiDeps;
  /**
   * 走らなかった分だけを走らせ直すときの機能（作者の頼み 2026-12-06）。
   * あれば選ぶ画面を出さず、前回の選択の控えも書き換えない
   */
  readonly retryIds?: readonly ProofreadingCheckId[];
  /**
   * 終わりのまとめの［鍵を直して、走らなかった分だけ走らせる］で呼ぶ。
   * 無ければそのボタンを出さない
   */
  readonly rerun?: (ids: readonly ProofreadingCheckId[]) => Promise<void>;
}

/** 始める前の確かめで、AI が使えないと分かった1件 */
export interface SuiteAiBlock {
  readonly id: ProofreadingCheckId;
  readonly reason: AiGrayReason;
  /** プロバイダの表示名（決め打ちしない） */
  readonly aiName?: string;
}

/**
 * まとめ実行が AI の登録簿に頼む所（設計書6.120.7）。**登録簿を直に引かない**——
 * 試験で差し替えるためと、`features/suiteAiReadiness.ts` に実物を寄せるため。
 */
export interface SuiteAiDeps {
  /**
   * 走らせる前に、機能ごとの AI に届くか・鍵が通るかを確かめ直す。
   * **文章は送らない**（モデルの一覧を読むだけ。設計書6.120.2）
   */
  check(checks: readonly ProofreadingCheck[]): Promise<readonly SuiteAiBlock[]>;
  /** 理由に合う直し方（AI の設定の窓）を開く。届かないときは何もしない */
  fix(reason: AiGrayReason): Promise<void>;
  /**
   * 届かない段の AI を、この場から起こせるならそのボタンの文言（［Ollamaを起動］。
   * 作者の答え 2026-12-06）。起こせない（ブラウザ版・宛先が PC の外・Ollama で
   * ない）なら undefined。無ければ出さない
   */
  startLabel?(blocks: readonly Pick<SuiteAiBlock, "id" | "reason">[]): Promise<string | undefined>;
  /** 起こす。起きたか（起きなかった理由は起こす側が知らせる） */
  start?(): Promise<boolean>;
  /** その段の機能の割り当てと、使うプロバイダ（段のあいだだけ知らせを受け取る範囲） */
  stepScope(check: ProofreadingCheck): {
    readonly features: readonly string[];
    readonly providerIds: readonly string[];
    readonly aiName?: string;
  };
}

/**
 * 直前のまとめ実行で、鍵の失敗（か AI の未設定）で走らなかった機能（作者の頼み
 * 2026-12-06 の4）。**覚えるのは「どの作品のどの機能か」だけ**で、`globalState`
 * には書かない（VS Code を閉じれば消える）。訊いたら消す（一度だけ訊く）。
 * 次のまとめ実行を始めたときも消す（「直前の」まとめ実行だけを見る）
 */
interface SkippedSuiteRun {
  readonly work: WorkEntry;
  readonly ids: readonly ProofreadingCheckId[];
  readonly episodeFile?: string;
}
let lastSkipped: SkippedSuiteRun | undefined;
/** まとめ実行の最中か（最中は走らせ直しを訊かない。窓が重なる） */
let activeRuns = 0;
/** 走らせ直しを訊いている最中か（鍵の知らせが続けて鳴っても1回にする） */
let offering = false;

/**
 * 鍵を登録し直したあと、直前のまとめ実行で走らなかった機能があれば、一度だけ
 * 走らせ直しを訊く（作者の頼み 2026-12-06 の4。`extension.ts` が鍵の変化で呼ぶ）。
 *
 * - **確かめ直して、灰色が1つでも消えたときだけ訊く**（鍵の知らせはどの鍵でも
 *   鳴る。別の AI の鍵を直しただけなら訊かない。覚えも残す）
 * - 訊く窓は走らせ直しの確認そのもの（処理量と料金の目安つき。`retryIds`）
 */
export async function offerSkippedSuiteRerun(
  ai: Pick<SuiteAiDeps, "check">,
  rerun: (
    work: WorkEntry,
    ids: readonly ProofreadingCheckId[],
    episodeFile?: string
  ) => Promise<void>
): Promise<void> {
  const entry = lastSkipped;
  if (!entry || activeRuns > 0 || offering) return;
  offering = true;
  try {
    const pool = entry.episodeFile ? EPISODE_PROOFREADING_CHECKS : PROOFREADING_CHECKS;
    const checks = sortToRunOrder(entry.ids, pool);
    const blocks = await ai.check(checks);
    if (lastSkipped !== entry) return;
    if (checks.every((check) => blocks.some((block) => block.id === check.id))) return;
    lastSkipped = undefined;
    await rerun(entry.work, entry.ids, entry.episodeFile);
  } finally {
    offering = false;
  }
}

interface CheckPick extends vscode.QuickPickItem {
  readonly id: ProofreadingCheckId;
}

/**
 * 実行中の題（`withProgress` の見出し）と、記録の行の先頭に置く名前。
 *
 * **画面に出す題と記録の名前は同じ文字にする。** 別の言い回しにすると、
 * 作者が見た画面とログの行が結びつかない。原稿エディターの「この話を校正」から
 * 来たときは、押した名前のまま「この話を校正」にする（作者の答え 2026-11-27「分ける」）
 */
const SUITE_LOG_LABEL = "校正一括実行";
const EPISODE_SUITE_LABEL = "この話を校正";

/**
 * コマンドへ「この作品で」と伝える最小の形（`extension.ts` の `WorkRef`）。
 *
 * **型をimportしない。** `features` から `extension.ts` を参照すると
 * 依存が逆流する。形は `resolveWork` が見る2つだけなので、ここで持つ
 * （簡単ステップメニューと同じ考え方）。
 */
interface SuiteWorkRef {
  readonly type: "work";
  readonly work: WorkEntry;
}

export async function runProofreadingSuite(
  work: WorkEntry,
  deps: ProofreadingSuiteDeps
): Promise<void> {
  // 最中は走らせ直しを訊かない（`offerSkippedSuiteRerun`）。窓が重なるため
  activeRuns++;
  try {
    await runSuite(work, deps);
  } finally {
    activeRuns--;
  }
}

async function runSuite(
  work: WorkEntry,
  deps: ProofreadingSuiteDeps
): Promise<void> {
  // 「この話を校正」なら、並べるもの・既定・控えの鍵を話の道のものに替える。
  // 走らせ方（確認・札・内訳）は作品全体と同じものを通す（写しを作らない）
  const episodeFile = deps.episodeFile;
  const episodeName = episodeFile ? path.basename(episodeFile) : undefined;
  const suiteLabel = episodeFile ? EPISODE_SUITE_LABEL : SUITE_LOG_LABEL;
  const pool = episodeFile ? EPISODE_PROOFREADING_CHECKS : PROOFREADING_CHECKS;
  const retry = deps.retryIds !== undefined;

  let checks: readonly ProofreadingCheck[];
  if (deps.retryIds) {
    // 走らなかった分の走らせ直し。**選ぶ画面は出さない**（何を走らせるかは
    // もう決まっている）。控えも書き換えない（作者が選んだ組み合わせではない）
    checks = sortToRunOrder(deps.retryIds, pool);
  } else {
    const selectionKey = episodeFile
      ? PROOFREADING_EPISODE_SELECTION_KEY
      : PROOFREADING_SUITE_SELECTION_KEY;
    const previous = parseStoredSelection(
      deps.memento.get<unknown>(selectionKey, undefined),
      pool,
      episodeFile ? DEFAULT_EPISODE_CHECK_IDS : DEFAULT_PROOFREADING_CHECK_IDS
    );

    const items: CheckPick[] = pool.map((check) => ({
      id: check.id,
      label: check.label,
      // 説明の行は置かない（設計書6.82.1）。AIを使う（クラウドなら課金）ものだけ印を付ける
      description: check.usesAI ? "AI" : undefined,
      picked: previous.includes(check.id),
    }));

    // 複数選択なので「取りやめる」は足さない。VS Code が自分でボタンを出す
    const picked = await showQuickPickKeepingFocus(items, {
      canPickMany: true,
      title: episodeName
        ? `この話を校正：${episodeName}`
        : `校正をまとめて実行：${work.title}`,
      placeHolder: "走らせるものを選んでください（上から順に実行します）",
    });
    // Esc（取りやめ）。**控えも書き換えない**——選び直しの途中で閉じただけ
    if (!picked) return;

    checks = sortToRunOrder(
      picked.map((item) => item.id),
      pool
    );
    if (checks.length === 0) {
      // 黙って終わると、押したのに何も起きなかったように見える
      void vscode.window.showInformationMessage(
        "走らせるものが1つも選ばれていないので、何もしませんでした。"
      );
      return;
    }

    // 鍵ごとに書く口を1か所にする（`mementoWrites.test.ts`）ので、2つの道を分けて書く
    const selection = serializeSelection(checks, pool);
    if (episodeFile) {
      await deps.memento.update(PROOFREADING_EPISODE_SELECTION_KEY, selection);
    } else {
      await deps.memento.update(PROOFREADING_SUITE_SELECTION_KEY, selection);
    }
  }
  if (checks.length === 0) return;

  // 新しいまとめ実行を始めたので、前の「走らなかった分」の覚えは捨てる
  // （訊くのは直前のまとめ実行の分だけ。終わったときに改めて覚える）
  lastSkipped = undefined;

  const presaveCount = deps.presave?.count ?? 0;
  /** 始める前の確かめで AI が使えず、［使える分だけ走らせる］で外したもの */
  let preBlocked: SuiteNotRun[] = [];

  /*
    **量と料金の確認は、ここで1回だけ**（設計書6.80）。各機能の確認は
    このあと飛ばすので、飛ばすぶんの情報をここへ集めて1枚で見せる。

    **その前に、機能ごとの AI に届くか・鍵が通るかを確かめ直す**（設計書6.120.7。
    作者の頼み 2026-12-06）。1.10.0 では鍵の失敗が段の途中の右下の知らせで出て、
    誤字脱字は走らないまま作者は動いたと思っていた。使えないものがあれば、この
    同じ窓に「走りません」と書き、［鍵を直す］［使える分だけ走らせる］［やめる］
    から選ばせる。確かめはモデルの一覧を読むだけで、文章は送らない（料金は出ない）
  */
  for (;;) {
    const aiChecks = checks.filter((check) => check.usesAI);
    const blocks =
      deps.ai && aiChecks.length > 0 ? await deps.ai.check(aiChecks) : [];
    const blockedIds = new Set(blocks.map((block) => block.id));
    const runnable = checks.filter((check) => !blockedIds.has(check.id));
    const runnableAi = runnable.filter((check) => check.usesAI);
    const confirm = buildSuiteConfirm({
      workTitle: work.title,
      // **名前もAIの数も、この1つの配列から数えさせる。** 別々に渡していた
      // ころは、並べた名前（5つ）と「選んだ4機能」が食い違って見えていた
      checks: runnable,
      estimate:
        runnableAi.length > 0 ? await deps.estimate?.(runnableAi) : undefined,
      episodeName,
    });
    const defaultTitle = episodeName
      ? `${work.title} の「${episodeName}」を校正します。`
      : `${work.title} の校正をまとめて実行します。`;
    const title = retry
      ? describeSuiteRetryQuestion(
          checks.map((check) => check.label),
          episodeName
        )
      : (confirm?.message ?? defaultTitle);
    // 保存の断りは本文のすぐ下に置く（［実行］で何が起きるかを、押す前に読ませる）
    const withPresave = (message: string): string =>
      presaveCount > 0 ? `${message}\n${presaveLine(presaveCount)}` : message;

    if (blocks.length === 0) {
      if (confirm) {
        const answer = await vscode.window.showInformationMessage(
          withPresave(title),
          { modal: true, detail: confirm.detail },
          "実行"
        );
        // **控えは残したまま戻る。** 選び直したこと自体は作者の意思なので、
        // 次に開いたときも同じ組み合わせが選ばれている
        if (answer !== "実行") return;
      } else if (presaveCount > 0) {
        // 量の確認が要らない組み合わせでも、黙って保存しない
        const run = await confirmRun(title, "実行", { work });
        if (!run) return;
      }
      break;
    }

    const blockedNotes: SuiteNotRun[] = blocks.flatMap((block) => {
      const check = checks.find((candidate) => candidate.id === block.id);
      return check
        ? [{ id: check.id, label: check.label, reason: block.reason, aiName: block.aiName }]
        : [];
    });
    const reason =
      primaryAiBlockReason(blocks.map((block) => block.reason)) ?? "unreachable";
    const fixItem: vscode.MessageItem = { title: AI_BLOCK_FIX_BUTTONS[reason] };
    const restItem: vscode.MessageItem = { title: AI_BLOCK_RUN_REST_BUTTON };
    const cancelItem: vscode.MessageItem = {
      title: AI_BLOCK_CANCEL_BUTTON,
      isCloseAffordance: true,
    };
    /*
      **届かない Ollama は、この窓から起こせる**（作者の答え 2026-12-06）。
      まとめ実行の外で届かないときに出ていた［Ollamaを起動］と同じ働き。
      ブラウザ版・宛先が PC の外なら文言が来ないので出さない（押しても必ず失敗する）
    */
    const startTitle = await deps.ai?.startLabel?.(blocks);
    const startItem: vscode.MessageItem | undefined = startTitle
      ? { title: startTitle }
      : undefined;
    const answer = await vscode.window.showInformationMessage(
      withPresave(`${title}\n${describeAiBlockedBeforeRun(blockedNotes)}`),
      {
        modal: true,
        detail:
          confirm?.detail ??
          (runnable.length > 0
            ? `走らせるもの（この順）：${runnable.map((check) => check.label).join("・")}`
            : ""),
      },
      ...(startItem ? [startItem] : []),
      fixItem,
      // 走らせられるものが無ければ出さない（押しても何も走らない）
      ...(runnable.length > 0 ? [restItem] : []),
      cancelItem
    );
    if (startItem && answer === startItem) {
      // 起きても起きなくても確かめ直して窓を出し直す（［再試行］と同じ流れ。
      // 起きなかった理由は起こす側が知らせている）
      await deps.ai?.start?.();
      continue;
    }
    if (answer === fixItem) {
      // 直したら確かめ直して、同じ窓を出し直す（直っていればふだんの確認になる）
      await deps.ai?.fix(reason);
      continue;
    }
    if (answer !== restItem) return;
    preBlocked = blockedNotes;
    checks = runnable;
    break;
  }
  // 保存できなければ走らせない（理由は保存の口が出す）
  if (presaveCount > 0 && deps.presave && !(await deps.presave.save())) return;

  const ref: SuiteWorkRef = { type: "work", work };
  /**
   * 各機能へ渡す印。**「確認は済んでいる」だけを伝える。**
   * 何を確認したかは伝えない——機能ごとに文面が違うので、写すと必ずずれる
   */
  const runOptions: CheckRunOptions = {
    // 「この話を校正」なら、範囲もこの話だけと伝える（各機能が範囲を訊かずに絞る）
    suite: episodeFile
      ? { confirmed: true, holdsRun: true, onlyFile: episodeFile }
      : { confirmed: true, holdsRun: true },
  };
  const done: SuiteStepResult[] = [];
  /** 段の途中で AI が使えず、走らなかった・止まったもの */
  const notRun: SuiteNotRun[] = [...preBlocked];
  /** 中止で走らせなかったものの、先頭の位置。走り切ったら -1 */
  let stoppedAt = -1;

  /*
    **段ごとに1行を記録へ残す**（作者の裁定、2026-09-19）。

    知らせ（通知）は終わったときの1つだけで、しかも消える。**途中の機能が
    何をして何をしなかったかは、どこにも残らなかった。** 飛ばした理由が
    残らないと、あとから「なぜ指摘が出ていないのか」を追えない。

    **記録の直前に書き先を向ける。** 各機能も自分の作品へ向け直すので、
    ここで一度だけ向けても、次の段までに別の場所を指していることがある
  */
  const noteStep = (
    index: number,
    step: SuiteStepResult,
    /**
     * 記録にだけ足す一言（例外の本文など）。
     *
     * **`step.notes` へ混ぜない。** あちらは終わったときの知らせにも出る
     * ので、例外の本文を入れると作者の画面に生のエラーが並ぶ
     */
    logOnly?: string
  ): void => {
    done.push(step);
    useLogFile(work.folderPath);
    logStep(
      describeRunStep({
        runLabel: suiteLabel,
        done: index + 1,
        total: checks.length,
        step: logOnly
          ? { ...step, notes: [...(step.notes ?? []), logOnly] }
          : step,
      })
    );
  };

  useLogFile(work.folderPath);
  logStep(
    describeRunStart({
      runLabel: suiteLabel,
      workTitle: work.title,
      total: checks.length,
    })
  );
  for (const item of preBlocked) {
    logStep(
      `${suiteLabel} ${item.label} → 始める前の確かめで AI が使えないため走らせませんでした` +
        `（種別：${item.reason}${item.aiName ? `、${item.aiName}` : ""}）`
    );
  }

  try {
    /*
      **実行の札（設計書6.76）を、まとめ実行が丸ごと持つ**（作者の報告、
      2026-09-13「校正をまとめて実行と、資料生成のまとめて抽出を時間差で
      実行したところ、途中で差し込まれたように見えます」）。

      それまでは札を取らず、**各機能に順に取らせていた**。機能と機能の
      あいだで札がいったん空くので、あとから押した「まとめて抽出」が
      そこへ入り、7工程のまとめ実行が3工程目で止まって待った。
      **作者は時間差で押したのだから、あとのものは後ろに並ぶはずである。**

      札を取れずに中止されたときは、走らせずに戻る（`withAiTurn` が
      `undefined` を返す）。相談や単発の生成はもともと札を取らないので、
      まとめ実行の最中でも今までどおり割り込める。
    */
    await withAiTurn(
      { label: suiteLabel, onCancelled: () => (stoppedAt = 0) },
      async () =>
        await withProgress(suiteLabel, async (progress) => {
      for (const [index, check] of checks.entries()) {
        progress.report({
          message: describeStep(index + 1, checks.length, check.label),
        });

        /*
          **段のあいだだけ、AI が使えない知らせを出さずに受け取る**（設計書6.120.7）。
          命令の包みの関所・実行前の確認・実際の送信のどれで分かっても、右下の
          知らせで待たずにここへ理由が来る。1.10.0 では関所の知らせを作者が閉じる
          まで札を持ったまま止まり、閉じれば「走り切った」扱いになっていた
        */
        let blocked: AiBlockSignal | undefined;
        const scope = check.usesAI ? deps.ai?.stepScope(check) : undefined;
        const leaveQuiet = scope
          ? beginQuietAiStep({
              features: new Set(scope.features),
              providerIds: new Set(scope.providerIds),
              onBlocked: (signal) => {
                blocked ??= signal;
              },
            })
          : undefined;

        let outcome: unknown;
        let thrown: unknown;
        let threw = false;
        try {
          outcome = await vscode.commands.executeCommand(
            check.command,
            ref,
            runOptions
          );
        } catch (error) {
          threw = true;
          thrown = error;
        } finally {
          leaveQuiet?.();
        }

        // **AI が使えなかったなら、戻り値より先にそれを見る。** 関所で止まった段は
        // 何も返さず（＝走り切った扱い）、送ってから鍵を断られた段も件数つきで返る。
        // どちらも走っていないので、件数を並べない。中止とも扱わず、残りは走らせる
        if (blocked) {
          const block: AiBlockSignal = blocked;
          notRun.push({
            id: check.id,
            label: check.label,
            reason: block.reason,
            aiName: block.aiName ?? scope?.aiName,
            during: block.during,
          });
          useLogFile(work.folderPath);
          logStep(
            `${suiteLabel} ${index + 1}/${checks.length} ${check.label} → ` +
              `AI が使えないため${block.during ? "途中で止まりました" : "走りませんでした"}` +
              `（種別：${block.reason}${block.aiName ?? scope?.aiName ? `、${block.aiName ?? scope?.aiName}` : ""}）`
          );
          continue;
        }

        if (threw) {
          // **例外で内訳ごと失わない。** ここで抜けると、それまでに走った
          // 機能の結果も作者へ伝わらないまま終わる
          // **記録の直前に書き先を向ける**（0.43.3 と同じ）
          const detail = thrown instanceof Error ? thrown.message : String(thrown);
          useLogFile(work.folderPath);
          logFailure("校正のまとめ実行", {
            機能: check.label,
            詳細: detail,
          });
          // **理由を落とさない。** 「失敗しました」だけの行では、
          // 今回の困りごと（なぜそうなったかが残らない）が解けない
          noteStep(index, { label: check.label, failed: true }, detail);
          continue;
        }

        const kind = outcomeKindOf(outcome);
        // 各機能の中止（進捗の中止・確認での取りやめ・前提不足）で止める
        if (kind === "cancelled") {
          stoppedAt = index;
          useLogFile(work.folderPath);
          logStep(
            describeRunCancelledStep({
              runLabel: suiteLabel,
              done: index + 1,
              total: checks.length,
              label: check.label,
            })
          );
          return;
        }
        // **前提が足りなくて走らせなかったものは、失敗と呼ばない**
        // （作者の指摘、2026-09-06）。プロットの無い作品で
        // 「プロット逸脱は失敗しました」と出て、作者は不具合を疑った
        if (kind === "skipped") {
          noteStep(index, {
            label: check.label,
            skipped: true,
            reason: outcomeReasonOf(outcome),
            notes: outcomeNotesOf(outcome),
          });
          continue;
        }
        // **失敗は次へ進む。** レート上限も解析の失敗も、次の機能では
        // 起きないことのほうが多い
        if (kind === "failed") {
          noteStep(index, {
            label: check.label,
            failed: true,
            notes: outcomeNotesOf(outcome),
          });
          continue;
        }

        noteStep(index, countOf(check, deps));
      }
        })
    );
  } finally {
    // **知らせは必ず出す。** ここまでに何が走ったかは、途中で何が起きても
    // 作者へ伝える値がある
    const remaining =
      stoppedAt < 0 ? [] : checks.slice(stoppedAt).map((check) => check.label);
    const message = describeSuiteResult(
      { done, remaining, notRun },
      episodeFile ? "episode" : "work"
    );
    await announceSuiteResult(work, deps, message, notRun, suiteLabel);
    // **終わったことを、知らせ以外にも残す。** 知らせは消えるので、
    // 「終わったのに気づかない」を繰り返さないための1行である
    useLogFile(work.folderPath);
    logStep(describeRunEnd({ runLabel: suiteLabel, done, remaining }));
  }
}

/**
 * 終わりのまとめを出し、走らなかった分を覚える（設計書6.120.7）。
 *
 * - 走らなかった機能があれば**警告の知らせ**にし、理由ごとに1つのボタン
 *   （［鍵を直して、走らなかった分だけ走らせる］など）を添える。押すのを
 *   待たない（`whenNoticePicked`。札や処理中の印を持ったまま待たない）
 * - 鍵の失敗・未設定で走らなかった機能は、鍵を登録し直したときに一度だけ
 *   訊くために覚える（届かないは鍵では直らないので覚えない）
 */
async function announceSuiteResult(
  work: WorkEntry,
  deps: ProofreadingSuiteDeps,
  message: string,
  notRun: readonly SuiteNotRun[],
  suiteLabel: string
): Promise<void> {
  const keyIds = notRun
    .filter((item) => item.reason !== "unreachable")
    .map((item) => item.id);
  const entry: SkippedSuiteRun | undefined =
    keyIds.length > 0
      ? { work, ids: keyIds, episodeFile: deps.episodeFile }
      : undefined;
  lastSkipped = entry;

  if (!message) return;
  if (notRun.length === 0) {
    void vscode.window.showInformationMessage(message);
    return;
  }
  const reason =
    primaryAiBlockReason(notRun.map((item) => item.reason)) ?? "unreachable";
  const rerun = deps.rerun;
  if (!rerun) {
    void vscode.window.showWarningMessage(message);
    return;
  }
  const button = AI_NOT_RUN_RETRY_BUTTONS[reason];
  /*
    Ollama に届かずに走らなかった段があれば［Ollamaを起動］も添える（作者の答え
    2026-12-06。始める前の窓と同じ）。文言を引けなくても、まとめは必ず出す
  */
  let startTitle: string | undefined;
  try {
    startTitle = await deps.ai?.startLabel?.(notRun);
  } catch (error) {
    logFailure("校正のまとめ実行：起こせるかの確かめ", {
      詳細: error instanceof Error ? error.message : String(error),
    });
  }
  const buttons = startTitle ? [startTitle, button] : [button];
  whenNoticePicked(
    vscode.window.showWarningMessage(message, ...buttons),
    async (picked) => {
      if (picked === undefined || !buttons.includes(picked)) return;
      // ここで走らせ直すので、鍵の知らせで同じことを訊き直さない
      if (lastSkipped === entry) lastSkipped = undefined;
      if (picked === startTitle) {
        // 起きなかったら走らせ直さない（理由は起こす側が知らせている）
        if (!(await deps.ai?.start?.())) return;
      } else if (reason !== "unreachable") {
        await deps.ai?.fix(reason);
      }
      await rerun(notRun.map((item) => item.id));
    },
    { label: suiteLabel, workFolder: work.folderPath }
  );
}

/**
 * その機能のあと、提案パネルに残っている件数。
 *
 * 分類を持たない機能（冒頭診断）は数えない——数えると、パネルへ出ない
 * 結果を「0件」と報告することになる。
 */
function countOf(
  check: ProofreadingCheck,
  deps: ProofreadingSuiteDeps
): SuiteStepResult {
  if (!check.category) return { label: check.label };
  return { label: check.label, count: deps.remainingIn(check.category) };
}

/**
 * 機能ごとのAI割当（設計書6.28.9）。**確認に出すAIの名前をここで引く。**
 *
 * 割当は機能ごとに変えられるので、選んだ組み合わせによっては
 * 2つ以上のAIが並ぶ。1つに丸めると、有料のAIが混ざっていることを
 * 隠すことになる。
 */
export const ASSIGNED_FEATURE: Record<string, AssignableFeature> = {
  typos: "typo",
  proofread: "proofread",
  // 異字同訓は推敲の割当を借りる（`checkIjiDokun.ts`）。有料のAIを名前に出すため
  ijiDokun: "proofread",
  opening: "generate",
  deviations: "deviation",
  contradictions: "contradiction",
  foreshadows: "foreshadow",
};

/**
 * 確認に出す見積もりを集める。
 *
 * **新しい換算を作らない。** チャンクの字数は `readChunkSettings()`
 * （設計書6.23）が決めた値をそのまま使い、本文の量は作品の走査
 * （`scanWork`）が数えたものを使う。ここで独自に計算すると、実際に
 * 走らせたときの件数と食い違う。
 *
 * @returns 見積もり。モデルの詳細が引けないときは `undefined`
 *   （呼び出し側は量の話を省いて確認だけ出す）
 */
export async function collectSuiteEstimate(
  work: WorkEntry,
  registry: AIRegistry,
  checks: readonly ProofreadingCheck[],
  /** 「この話を校正」の話の場所。あれば、その話の字数で数える */
  onlyFile?: string
): Promise<SuiteEstimate | undefined> {
  return await collectEstimateForFeatures(
    work,
    registry,
    checks
      .map((check) => ASSIGNED_FEATURE[check.id])
      .filter((feature): feature is AssignableFeature => Boolean(feature)),
    onlyFile
  );
}

/**
 * 割り当てられたAIと本文の量から、確認に出す見積もりを組む。
 *
 * **「新作をひと通り仕上げる」と共用する。** あちらは校正以外の段
 * （資料抽出・あらすじ・紹介文）も走らせるので、校正の機能の並びでは
 * 表せない。**写しを作らない**ために、機能の種類だけを受け取る形へ
 * 開いてある。
 *
 * @param assigned 使う機能の割当（重複していてもよい）
 * @param onlyFile 「この話を校正」の話の場所。あれば作品全体でなくその話の字数で
 *   数える（作品全体のまま出すと、確認に全話ぶんの量と料金が出る）。見つからなければ
 *   見積もりを出さない（量の話を省いて確認だけ出す）
 */
export async function collectEstimateForFeatures(
  work: WorkEntry,
  registry: AIRegistry,
  assigned: readonly AssignableFeature[],
  onlyFile?: string
): Promise<SuiteEstimate | undefined> {
  const features = [...new Set(assigned)];
  if (features.length === 0) return undefined;

  const providerNames: string[] = [];
  let isPaid = false;
  for (const feature of features) {
    const resolved = registry.resolve(feature);
    if (!resolved) continue;
    // 手元のAIがこの PC の外を指すときは、送り先を名前に添える（設計書6.78の18）
    const name = resolved.provider.displayName + localAiDestinationNotice(resolved.provider.id);
    if (!providerNames.includes(name)) providerNames.push(name);
    if (resolved.provider.isPaid) isPaid = true;
  }

  const scan = await scanWork(work);
  const totalChars = onlyFile
    ? (scan.episodes.find((episode) => path.isSamePath(episode.filePath, onlyFile))
        ?.counts.gross ?? 0)
    : scan.stats.totals.gross;
  if (totalChars === 0) return undefined;

  // チャンクの大きさは、先頭の機能の割当モデルで測る。**機能ごとに
  // 違うこともあるが、確認に出すのは桁の感覚であって正確な数ではない**
  // （処理済みのぶんは飛ばすので、実際に送る数はこれより少ない）
  const first = registry.resolve(features[0]);
  if (!first) return undefined;
  const info = await registry.resolveModelInfo(features[0]).catch(() => undefined);
  if (!info) return undefined;

  const settings = readChunkSettings(info.contextWindow, undefined, {
    providerId: first.provider.id,
    model: first.model,
    // **本番と同じく、待ち時間の上限に収まる大きさで数える**（2026-09-23）。
    // 渡さないと、確認に出すチャンク数が本番より少なく出る。指示の量は
    // 知らないので0として数える（本番より少し大きめの段に落ちうる。桁の感覚）
    feature: OUTPUT_FEATURE_OF[features[0]],
  });
  const perChunk = settings.mergeChars > 0 ? settings.mergeChars : settings.chunk.chars;
  if (perChunk <= 0) return undefined;

  return {
    totalChars,
    chunkCount: Math.max(1, Math.ceil(totalChars / perChunk)),
    providerNames,
    isPaid,
    chunkTime: averageChunkTime(registry, features, perChunk),
  };
}

/**
 * 割当の機能が、出力量の実測を記録している名前（`meta.feature`）。
 *
 * **1チャンクぶんの目安に、その機能が1回に書く量の実測を使うため**
 * （設計書6.8.19）。割当の粒度（`AssignableFeature`）は `meta.feature` より
 * 粗いので、本文を丸ごと読む本体の呼び出しの名前を選ぶ。**載っていない
 * 機能は、書く量を決め打ちで埋める**（あらすじ等の「生成」は1回ずつの
 * 短い呼び出しで、チャンク数を掛ける対象でもない）。
 */
const OUTPUT_FEATURE_OF: Partial<Record<AssignableFeature, string>> = {
  extract: "character_extract",
  typo: "typo_check",
  proofread: "proofread",
  deviation: "deviation_check",
  contradiction: "contradiction_check",
  foreshadow: "foreshadow_detect",
  factExtract: "story_fact_extract",
};

/**
 * 1チャンクぶんの所要時間の見積もりを、**割当の機能ぶん平均する**
 * （設計書6.8.19。ノートPCの実機、2026-09-23）。
 *
 * 機能ごとに別のAIを割り当てられるので、速さも機能ごとに引く。確認に出す
 * のは「◯×◯＝◯チャンク」の目安であって、機能ごとの内訳ではない——
 * **平均で足りる**（チャンク数そのものも先頭の機能のモデルで測った桁の感覚）。
 *
 * **速さを測っていない機能は、これまでの決め打ち（`SECONDS_PER_CHUNK`）で
 * 数える。** 出どころは、全部が実測なら実測、全部が決め打ちなら決め打ち、
 * 混ざれば「一部が決め打ち」と名乗る。
 */
function averageChunkTime(
  registry: AIRegistry,
  features: readonly AssignableFeature[],
  perChunkChars: number
): CallTimeEstimate | undefined {
  const estimates: CallTimeEstimate[] = [];
  for (const feature of features) {
    const resolved = registry.resolve(feature);
    if (!resolved) continue;
    const estimate = estimateCallsTimeFor({
      providerId: resolved.provider.id,
      model: resolved.model,
      feature: OUTPUT_FEATURE_OF[feature],
      // 送る字数は本文の1チャンクぶん。指示や資料のぶんは機能ごとに
      // 違うので入れていない（目安は短めに出る側へ寄る）
      inputChars: [perChunkChars],
      fallbackSecondsPerCall: SECONDS_PER_CHUNK,
    });
    if (estimate) estimates.push(estimate);
  }
  // 平均の取り方と、何を測っていないかの持ち越しは1か所（`core/etaEstimate.ts`）
  return mergeCallTimeEstimates(estimates);
}
