import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import type { AiGrayReason } from "../core/aiReachability";
import {
  beginQuietAiStep,
  isAiGrayReason,
  preferBlockSignal,
  type AiBlockSignal,
} from "../core/suiteAiSignals";
import { logFailure, useLogFile } from "../core/logger";
import {
  AI_BLOCK_CANCEL_BUTTON,
  AI_BLOCK_FIX_BUTTONS,
  AI_BLOCK_RUN_REST_BUTTON,
  AI_NOT_RUN_RETRY_BUTTONS,
  primaryAiBlockReason,
  type ProofreadingCheckId,
  type SuiteNotRun,
} from "../core/proofreadingSuite";
import { whenNoticePicked } from "../views/notify";

/**
 * まとめて走らせる操作が、AI の鍵が使えないときに使う部品（設計書6.120.7）。
 *
 * 校正のまとめ実行（`proofreadingSuite.ts`）と支援機能全工程実行
 * （`finishNewWork.ts`）の両方がここを通す。**写しを2つ持たない**——片方だけ
 * 直すと「まとめ実行では直ったのに全工程実行では走り切った扱いのまま」が
 * また起きる（1.12.1 で校正のまとめ実行だけを直し、全工程実行に残った）。
 *
 * ここが持つのは3つ。
 *
 * 1. 始める前の確認の窓（［鍵を直す］［使える分だけ走らせる］［やめる］）
 * 2. 段のあいだの静かな範囲（知らせを出さずに理由を受け取る）
 * 3. 終わりの知らせのボタンと、鍵を登録し直したときの走らせ直しの覚え
 *
 * 段の並び・確認の文面・結果の書き方は、それぞれの操作が持つ。
 *
 * **`proofreadingSuite.ts` の値を import しない**（`suiteAiReadiness.ts` が
 * あちらの値を引いており、ここを通すと輪になる）。
 */

/** まとめて走らせる1段（校正の機能・全工程実行の段）のうち、ここが見る所 */
export interface SuiteAiItem<Id extends string = ProofreadingCheckId> {
  readonly id: Id;
  readonly usesAI: boolean;
}

/** 始める前の確かめで、AI が使えないと分かった1件 */
export interface SuiteAiBlock<Id extends string = ProofreadingCheckId> {
  readonly id: Id;
  readonly reason: AiGrayReason;
  /** プロバイダの表示名（決め打ちしない） */
  readonly aiName?: string;
}

/**
 * まとめて走らせる操作が AI の登録簿に頼む所（設計書6.120.7）。**登録簿を直に
 * 引かない**——試験で差し替えるためと、`features/suiteAiReadiness.ts` に実物を
 * 寄せるため。
 */
export interface SuiteAiDeps<Id extends string = ProofreadingCheckId> {
  /**
   * 走らせる前に、段ごとの AI に届くか・鍵が通るかを確かめ直す。
   * **文章は送らない**（モデルの一覧を読むだけ。設計書6.120.2）
   */
  check(items: readonly SuiteAiItem<Id>[]): Promise<readonly SuiteAiBlock<Id>[]>;
  /** 理由に合う直し方（AI の設定の窓）を開く。届かないときは何もしない */
  fix(reason: AiGrayReason): Promise<void>;
  /**
   * 届かない段の AI を、この場から起こせるならそのボタンの文言（［Ollamaを起動］。
   * 作者の答え 2026-12-06）。起こせない（ブラウザ版・宛先が PC の外・Ollama で
   * ない）なら undefined。無ければ出さない
   */
  startLabel?(
    blocks: readonly Pick<SuiteAiBlock<Id>, "id" | "reason">[]
  ): Promise<string | undefined>;
  /** 起こす。起きたか（起きなかった理由は起こす側が知らせる） */
  start?(): Promise<boolean>;
  /** その段の機能の割り当てと、使うプロバイダ（段のあいだだけ知らせを受け取る範囲） */
  stepScope(item: SuiteAiItem<Id>): {
    readonly features: readonly string[];
    readonly providerIds: readonly string[];
    readonly aiName?: string;
  };
}

/**
 * 始める前の確かめで使えない段があったときの確認の窓（設計書6.120.7）。
 *
 * ［Ollamaを起動］［鍵を直す］は押されたらここで済ませ、`"again"` を返す
 * （呼ぶ側は確かめ直して窓を出し直す。直っていればふだんの確認になる）。
 *
 * @param message 窓の見出し（呼ぶ側の確認の見出しに「走りません」の行を足したもの）
 * @param canRunRest 走らせられる段が残るか。無ければ［使える分だけ走らせる］を出さない
 */
export async function askAboutAiBlocks<Id extends string>(input: {
  readonly ai: SuiteAiDeps<Id> | undefined;
  readonly blocks: readonly SuiteAiBlock<Id>[];
  readonly message: string;
  readonly detail: string;
  readonly canRunRest: boolean;
}): Promise<"again" | "rest" | "cancel"> {
  const reason =
    primaryAiBlockReason(input.blocks.map((block) => block.reason)) ?? "unreachable";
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
  const startTitle = await input.ai?.startLabel?.(input.blocks);
  const startItem: vscode.MessageItem | undefined = startTitle
    ? { title: startTitle }
    : undefined;
  const answer = await vscode.window.showInformationMessage(
    input.message,
    { modal: true, detail: input.detail },
    ...(startItem ? [startItem] : []),
    fixItem,
    // 走らせられるものが無ければ出さない（押しても何も走らない）
    ...(input.canRunRest ? [restItem] : []),
    cancelItem
  );
  if (startItem && answer === startItem) {
    // 起きても起きなくても確かめ直して窓を出し直す（［再試行］と同じ流れ。
    // 起きなかった理由は起こす側が知らせている）
    await input.ai?.start?.();
    return "again";
  }
  if (answer === fixItem) {
    await input.ai?.fix(reason);
    return "again";
  }
  return answer === restItem ? "rest" : "cancel";
}

/** 段を1つ走らせた結果（静かな範囲の中で） */
export interface QuietStepResult {
  readonly outcome?: unknown;
  readonly threw: boolean;
  readonly thrown?: unknown;
  /** AI が使えずに止まったなら、その理由（戻り値より先に見る） */
  readonly blocked?: AiBlockSignal;
  /** 範囲の AI の名前（理由に名前が無いときに使う） */
  readonly aiName?: string;
}

/**
 * 段のあいだだけ、AI が使えない知らせを出さずに受け取る（設計書6.120.7）。
 *
 * 命令の包みの関所・実行前の確認・実際の送信のどれで分かっても、右下の
 * 知らせで待たずにここへ理由が来る。1.10.0 では関所の知らせを作者が閉じる
 * まで待ち、閉じれば「走り切った」扱いになっていた。
 *
 * **呼ぶ側は `blocked` を戻り値より先に見る。** 関所で止まった段は何も返さず
 * （＝走り切った扱い）、実行前の確認で止まった段は「取りやめ」を返すことがあり、
 * 送ってから鍵を断られた段は件数つきで返る。どれも走っていない。
 */
export async function runInQuietAiStep<Id extends string>(
  ai: SuiteAiDeps<Id> | undefined,
  item: SuiteAiItem<Id>,
  run: () => Thenable<unknown>
): Promise<QuietStepResult> {
  let blocked: AiBlockSignal | undefined;
  const scope = item.usesAI ? ai?.stepScope(item) : undefined;
  const leaveQuiet = scope
    ? beginQuietAiStep({
        features: new Set(scope.features),
        providerIds: new Set(scope.providerIds),
        // 鍵の失敗は、先に届いた残高切れ・回数の上限より優先する（鍵を直さないと
        // 何をしても走らない。設計書6.120.7）
        onBlocked: (signal) => {
          blocked = preferBlockSignal(blocked, signal);
        },
      })
    : undefined;
  try {
    const outcome = await run();
    return { outcome, threw: false, blocked, aiName: scope?.aiName };
  } catch (error) {
    return { threw: true, thrown: error, blocked, aiName: scope?.aiName };
  } finally {
    leaveQuiet?.();
  }
}

/**
 * 直前のまとめて走らせる操作で、鍵の失敗（か AI の未設定）で走らなかった段
 * （作者の頼み 2026-12-06 の4）。**覚えるのは「どの操作の・どの作品の・どの段か」
 * だけ**で、`globalState` には書かない（VS Code を閉じれば消える）。訊いたら消す
 * （一度だけ訊く）。次の実行を始めたときも消す（「直前の」実行だけを見る）。
 *
 * **校正のまとめ実行と全工程実行で1つの置き場を使う。** 別々に持つと、鍵を
 * 直したときに窓が2つ続けて出る。
 */
interface SkippedAiRun {
  /** どちらの操作か（`"suite"`：校正のまとめ実行、`"finish"`：全工程実行） */
  readonly kind: string;
  readonly work: WorkEntry;
  readonly ids: readonly string[];
  readonly episodeFile?: string;
}
let lastSkipped: SkippedAiRun | undefined;
/** まとめて走らせる操作の最中か（最中は走らせ直しを訊かない。窓が重なる） */
let activeRuns = 0;
/** 走らせ直しを訊いている最中か（鍵の知らせが続けて鳴っても1回にする） */
let offering = false;

/** 最中の印を立てて走らせる（`offerSkippedAiRerun` は最中に訊かない） */
export async function trackSuiteRun<T>(run: () => Promise<T>): Promise<T> {
  activeRuns++;
  try {
    return await run();
  } finally {
    activeRuns--;
  }
}

/** 新しい実行を始めたので、前の「走らなかった分」の覚えは捨てる */
export function forgetSkippedAiRun(): void {
  lastSkipped = undefined;
}

/**
 * 鍵を登録し直したあと、直前の実行で走らなかった段があれば、一度だけ走らせ直しを
 * 訊く（作者の頼み 2026-12-06 の4。`extension.ts` が鍵の変化で呼ぶ）。
 *
 * - **確かめ直して、灰色が1つでも消えたときだけ訊く**（鍵の知らせはどの鍵でも
 *   鳴る。別の AI の鍵を直しただけなら訊かない。覚えも残す）
 * - 訊く窓は走らせ直しの確認そのもの（処理量と料金の目安つき）
 *
 * @param kind 覚えがこの操作のものでなければ何もしない
 * @param itemsOf 覚えた段の id から、確かめる段を引く
 */
export async function offerSkippedAiRerun<Id extends string>(
  kind: string,
  ai: Pick<SuiteAiDeps<Id>, "check">,
  itemsOf: (ids: readonly string[], episodeFile?: string) => readonly SuiteAiItem<Id>[],
  rerun: (work: WorkEntry, ids: readonly Id[], episodeFile?: string) => Promise<void>
): Promise<void> {
  const entry = lastSkipped;
  if (!entry || entry.kind !== kind || activeRuns > 0 || offering) return;
  offering = true;
  try {
    const items = itemsOf(entry.ids, entry.episodeFile);
    const blocks = await ai.check(items);
    if (lastSkipped !== entry) return;
    if (items.every((item) => blocks.some((block) => block.id === item.id))) return;
    lastSkipped = undefined;
    await rerun(
      entry.work,
      items.map((item) => item.id),
      entry.episodeFile
    );
  } finally {
    offering = false;
  }
}

/**
 * 終わりの知らせ（走らなかった段があるとき）を出し、走らなかった分を覚える
 * （設計書6.120.7）。
 *
 * - 走らなかった段があれば**警告の知らせ**にし、理由ごとに1つのボタン
 *   （［鍵を直して、走らなかった分だけ走らせる］など）を添える。押すのを
 *   待たない（`whenNoticePicked`。処理中の印を持ったまま待たない）
 * - 鍵の失敗・未設定で走らなかった段は、鍵を登録し直したときに一度だけ
 *   訊くために覚える（届かないは鍵では直らないので覚えない）
 *
 * 走らなかった段が無ければ、覚えを消すだけで何も出さない（ふだんの知らせは
 * 呼ぶ側が出す）。
 *
 * @param message 警告の本文（呼ぶ側が組む。走らなかった段を先に書く）
 */
export async function announceAiNotRun<Id extends string>(input: {
  readonly kind: string;
  readonly work: WorkEntry;
  readonly episodeFile?: string;
  readonly message: string;
  readonly notRun: readonly SuiteNotRun<Id>[];
  readonly ai?: SuiteAiDeps<Id>;
  /** 無ければボタンを出さない */
  readonly rerun?: (ids: readonly Id[]) => Promise<void>;
  /** 記録とボタンの待ち（`whenNoticePicked`）に出す操作の名前 */
  readonly label: string;
}): Promise<void> {
  const { work, notRun, ai, rerun } = input;
  /*
    **ボタンと覚えは、灰色の理由（鍵・未設定・届かない）の段だけ。** 残高切れ・
    回数の上限・モデルを読み込めないで止まった段は、鍵を直しても走らない。
    ［鍵を直して…］を出したり、鍵を登録し直したときに訊いたりすると、押しても
    また同じ所で止まる（設計書6.120.7）
  */
  const grayNotRun = notRun.flatMap((item) =>
    isAiGrayReason(item.reason) ? [{ ...item, reason: item.reason }] : []
  );
  const keyIds = grayNotRun
    .filter((item) => item.reason !== "unreachable")
    .map((item) => item.id);
  const entry: SkippedAiRun | undefined =
    keyIds.length > 0
      ? { kind: input.kind, work, ids: keyIds, episodeFile: input.episodeFile }
      : undefined;
  lastSkipped = entry;

  if (notRun.length === 0) return;
  if (!rerun || grayNotRun.length === 0) {
    void vscode.window.showWarningMessage(input.message);
    return;
  }
  const reason =
    primaryAiBlockReason(grayNotRun.map((item) => item.reason)) ?? "unreachable";
  const button = AI_NOT_RUN_RETRY_BUTTONS[reason];
  /*
    Ollama に届かずに走らなかった段があれば［Ollamaを起動］も添える（作者の答え
    2026-12-06。始める前の窓と同じ）。文言を引けなくても、まとめは必ず出す
  */
  let startTitle: string | undefined;
  try {
    startTitle = await ai?.startLabel?.(grayNotRun);
  } catch (error) {
    // 記録の直前に書き先を向ける（この作品の決まり）
    useLogFile(work.folderPath);
    logFailure(`${input.label}：起こせるかの確かめ`, {
      詳細: error instanceof Error ? error.message : String(error),
    });
  }
  const buttons = startTitle ? [startTitle, button] : [button];
  whenNoticePicked(
    vscode.window.showWarningMessage(input.message, ...buttons),
    async (picked) => {
      if (picked === undefined || !buttons.includes(picked)) return;
      // ここで走らせ直すので、鍵の知らせで同じことを訊き直さない
      if (lastSkipped === entry) lastSkipped = undefined;
      if (picked === startTitle) {
        // 起きなかったら走らせ直さない（理由は起こす側が知らせている）
        if (!(await ai?.start?.())) return;
      } else if (reason !== "unreachable") {
        await ai?.fix(reason);
      }
      await rerun(grayNotRun.map((item) => item.id));
    },
    { label: input.label, workFolder: work.folderPath }
  );
}
