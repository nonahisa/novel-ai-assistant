import { confirmAiOf } from "../core/confirmMemory";
import { reportStepStopped } from "../core/suiteAiSignals";
import { readMemoMarkers } from "../core/memoMarkerStore";
import * as vscode from "vscode";
import * as path from "../core/paths";
import { WorkEntry } from "../models/types";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import {
  AIError,
  isConnectivityFailure,
  isFatalProviderFailure,
  isFetchCeilingTimeout,
  type GenerateResult,
  type ProviderId,
} from "../ai/types";
import { confirmProviderReachable } from "./aiConnectivity";
import { localAiDestinationNotice } from "./localAiDestination";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import { blankMemoLines } from "../core/sceneMemo";
import {
  withLineNumbers,
  mergeAdjacentChunks,
  splitMergedChunk,
  locateChunkLine,
  Chunk,
} from "../core/chunker";
import {
  chunksOfSources,
  episodeBodySources,
  type EpisodeBodySource,
} from "../core/episodeChunks";
import { ChunkCache } from "../core/chunkCache";
import { measureParts } from "../core/usageLog";
import {
  describeChunkSettings,
  readChunkSettings,
  resolveModelInfoOrWarn,
} from "./chunkSettings";
import { isContextOverflow, retryOnOverflow } from "./chunkRetry";
import {
  TYPO_DICTIONARY_LIMIT,
  TYPO_CHECK_SCHEMA,
  TYPO_CHECK_SYSTEM_PROMPT,
  TYPO_CHECK_SYSTEM_PROMPT_SMALL,
  TYPO_CHECK_TEMPERATURE,
  TYPO_CHECK_VERSION,
  buildTypoCheckPrompt,
  typoPromptVersion,
  type TypoCheckResult,
} from "../prompts/typoCheck";
import { useSmallModelTypoPrompt } from "../ai/capability";
import {
  parseTypoCheckResult,
  summarizeRejectReasons,
  validateTypoIssues,
  type AcceptedTypoIssue,
  type TypoValidationOptions,
} from "../core/typoCheckValidation";
import {
  appliedFixKey,
  isDismissed,
  loadAppliedFixKeys,
  TypoDismissedHistory,
} from "../core/typoIssueHistory";
import { checkWritingStyle } from "../core/writingStyleCheck";
import { checkKanaSwaps, isSameFix } from "../core/kanaSwapCheck";
import { CharacterStore } from "../core/characterStore";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
} from "../core/abilityStore";
import {
  startRunEta,
  type CheckProgress,
} from "../views/progress";
import { estimateRunTimeText } from "../ai/runTimeEstimate";
import type { SuiteAwareOptions } from "../core/proofreadingSuite";
import type { ScopeChoice } from "../core/typoCheckScope";
import { resolveCheckScope } from "./typoCheckScope";
import { withAiTurnProgress } from "./aiTurn";
import { concurrentChunksFor, runOrderedQueue } from "../core/parallelChunks";
import { logStep, useLogFile, workLog, type WorkLog } from "../core/logger";
import {
  resolveMaxOutputTokens,
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
} from "../ai/outputLimit";
import {
  callWithRateLimitWait,
  describeRateLimitGiveUp,
  newRateLimitRetryState,
  rateLimitWaitHooks,
} from "./rateLimitRetry";
import { KeepWordStore } from "../core/keepWordStore";
import {
  buildStyleNote,
  collectWorkStyle,
  readNarrativePerson,
} from "../core/workStyle";
import type { KeepWord } from "../models/keepWord";
import {
  confirmRunOrChoose,
  notifyDone,
  suggestAction,
  type ConfirmPresave,
} from "../views/notify";
import { findLargerModelOffer } from "./largerModelOffer";

/**
 * 誤字脱字検知（P-09）のオーケストレーション。
 *
 * `extractCharacters.ts` の骨格を踏襲する。以前は「チャンクのまとめ送信は
 * 持ち込まない」としていたが、1話ずつでは指示のほうが本文より大きく、
 * 19話で19回ぶん同じ指示を送り直していた（作者の指摘）。まとめて送り、
 * 返ってきた行番号は `locateChunkLine` で元のファイルへ戻す。
 */

export interface TypoCheckIssue extends AcceptedTypoIssue {
  filePath: string;
  chunkHash: string;
}

export interface TypoCheckRunResult {
  issues: TypoCheckIssue[];
  rejectedCount: number;
  /**
   * 前回適用済みの直しと同じだったため落とした件数（設計書6.8）。
   *
   * **「除外」に混ぜない。** 混ぜると、作者が自分で当てた直しまで
   * 「AIが本文と合わない指摘をした」と読めてしまう。通知でも別立てにする。
   */
  alreadyAppliedCount: number;
  failedChunks: number;
  /** 落ちた回の失敗（終わりの知らせの、次の一手を選ぶ）。読み取れなかった答えは入らない */
  aiFailures: AIError[];
  /**
   * 送るはずだったチャンクの総数。
   *
   * **失敗の件数だけでは「どれだけ検査できていないか」が分からない。**
   * 実データで「3件中2件が失敗」した回に、作者へは
   * 「完了しました。指摘 0件 / 失敗 2チャンク」としか出ていなかった
   * ——本文の3分の2が未検査なのに、誤字が無かったように読める（0.28.8）。
   */
  totalChunks: number;
  /**
   * そのうち、時間切れで落ちたチャンクの数。
   *
   * **失敗の総数とは別に数える。** 時間切れだけは作者が直せる
   * ——待ち時間を延ばせばよい——のに、ほかの失敗と混ざっていると
   * 「AIが不調」としか読めない。1件でもあれば、通知から
   * 「AIチューニング」へ誘って秒数を測らせる（設計書6.49）。
   */
  timedOutChunks: number;
  /**
   * `timedOutChunks` のうち、**待ち時間の設定より先に Node の上限（約300秒）で
   * 切れた**チャンクの数（`AIFetchCeilingTimeoutError`。作者の裁定「壁のときは
   * 勧めない」、2026-10-23）。
   *
   * この時間切れは待ち時間を延ばしても変わらないので、**チューニングへの誘いには
   * 数えない**。通知では代わりに「1チャンクの文字数を小さくする」を示す
   */
  ceilingTimedOutChunks: number;
  /**
   * この回に使ったAIが有料か。
   *
   * **時間切れの案内で「料金がかかります」と言い切るために要る。**
   * 「AIチューニングを実行しますか」と誘う以上、それが有料の呼び出しなのか
   * 無料なのかは、押す前に分かっていなければならない。
   */
  usedPaidProvider: boolean;
  dismissedCount: number;
  cancelled: boolean;
}

/**
 * まだ切っていない本文の1まとまり（1ファイル、または合本の中の1話）。
 *
 * **切るのは、固定費（指示・辞書・作法）を測ったあと**（設計書6.27.10）。
 * 読むのと切るのを1つのループでやっていたので、字数を決めるのに必要な
 * 材料（辞書・作法）がまだ手元に無い時点で切っていた。
 *
 * 中身は `core/episodeChunks.ts` の `EpisodeBodySource` そのもの
 * （合本の分け方を写しで持たないため、型ごと共有する）。
 */
type SplitSource = EpisodeBodySource;


export interface CheckTyposOptions extends SuiteAwareOptions {
  /**
   * 対象を絞り込むファイルパス。指定すると、そのファイルだけを検知する
   * （作品一覧で1話を右クリックしたときなど）。省略すると作品全体が対象。
   */
  filePaths?: string[];
  /**
   * 進み具合の届け先（作者の報告、2026-08-29）。
   *
   * **ステータスバーの進捗と一緒に呼ぶ。** 結果が出るのは下段の提案パネルで、
   * 作者はそこを見て待っている。渡されなければ何もしない
   */
  onProgress?: CheckProgress;
  /**
   * 作品の中の未保存（作者の判断 2026-11-02。`features/presave.ts`）。
   * 確認の窓に「未保存の N 件を保存してから実行します」と書き、［実行］で保存する
   */
  presave?: ConfirmPresave;
  /**
   * 保存つきの確認で、作者がもう［実行］を選んだ（保存した本文で読み直す2回目）。
   * 確認も競合の問いも出さない。**外から渡さない**——このファイルの中の読み直しだけが立てる
   */
  presaved?: boolean;
}

/**
 * 対象範囲を決める。
 *
 * **中身は機能に依らないので、共通の口（`features/typoCheckScope.ts` の
 * `resolveCheckScope`）へ寄せた**（作者の指摘、2026-09-20）。ここに残す
 * のは、誤字脱字の呼び名を渡す1行だけである——写しを置くと、まとめ実行の
 * 扱いが機能ごとに食い違う。
 *
 * @returns 取りやめなら undefined（呼び出し側は検知へ進まない）
 */
export async function resolveTypoScope(
  work: WorkEntry,
  options: Pick<CheckTyposOptions, "suiteConfirmed"> & {
    /** 「校正一括実行（この話）」から来たときの話（`resolveCheckScope` へそのまま渡す） */
    suiteOnlyFile?: string;
  } = {}
): Promise<ScopeChoice | undefined> {
  return resolveCheckScope(work, "typo", options);
}

export async function checkTypos(
  work: WorkEntry,
  registry: AIRegistry,
  options: CheckTyposOptions = {}
): Promise<TypoCheckRunResult | undefined> {
  const resolved = await ensureConfigured(registry, "typo");
  if (!resolved) return undefined;

  // モデル情報はチャンクの字数を決めるのに使う。取れないまま既定値で進むと
  // 分割単位が変わり、キャッシュが全滅する。**手順は1か所にある**（6.27.10）
  const modelInfo = await resolveModelInfoOrWarn({
    registry,
    feature: "typo",
    provider: resolved.provider,
    model: resolved.model,
    actionLabel: "誤字脱字の検知",
  });
  if (!modelInfo) return undefined;

  const contextWindow = modelInfo.contextWindow;

  /*
    **小さいモデルには 1.1 の文をそのまま送る**（P-09 1.2、設計書6.8.20）。
    書き方を揃える指示は、e4b では誤検出を増やした。境目は矛盾検知の抑制と
    同じ（`ai/capability.ts`）。**鍵の版も送った文に合わせる**——小さいモデルは
    1.1 のままなので、作者が貯めた処理済みが飛ばない
  */
  const forSmallModel = useSmallModelTypoPrompt({
    tier: modelInfo.tier,
    providerId: resolved.provider.id,
    parameterSize: modelInfo.parameterSize,
  });
  const systemPrompt = forSmallModel
    ? TYPO_CHECK_SYSTEM_PROMPT_SMALL
    : TYPO_CHECK_SYSTEM_PROMPT;
  const promptVersion = typoPromptVersion(forSmallModel);
  // **応答の見込みに実測を使う**（設計書6.65.16の2）。台帳に書ける量の
  // 実測があればそれ、無ければ既定の見込み（8,192）を上限とする
  const outputTuning = { providerId: resolved.provider.id, model: resolved.model };
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    outputTuning.providerId,
    outputTuning.model,
    "typo_check"
  );
  // **場所の確保（上）と、実際に送る上限（下）は別物である**（設計書6.77の
  // 第2段）。上を上限として送ると、測っていないモデルでは上限が設定値の
  // 半分になり、長い応答が途中で切れる——抽出のJSONは切れると解析できず、
  // そのチャンクが丸ごと捨てられる
  const sendOutputTokens = resolveOutputTokensForSend(
    outputTuning.providerId,
    outputTuning.model,
    "typo_check"
  );

  // 実際に使うコンテキスト長。**本文以外の量を見込まない**（設計書6.27.10）。
  // 以前は「本文＋固定12,000字」で計算しており、固定費（指示・辞書・作法）が
  // 育つと足りなくなった。組み上がったプロンプトの実測から決める道
  // （`contextSizeForPrompt`）へ揃え、出力の見込みだけを渡す。

  const scan = await scanWork(work, { announce: !options.filePaths });
  const memoMarkers = await readMemoMarkers(work);
  if (scan.episodes.length === 0) {
    vscode.window.showWarningMessage("本文ファイルが見つかりません。");
    return undefined;
  }

  const targetEpisodes = options.filePaths
    ? scan.episodes.filter((ep) => options.filePaths?.includes(ep.filePath))
    : scan.episodes;
  if (targetEpisodes.length === 0) {
    vscode.window.showWarningMessage("対象のファイルが見つかりません。");
    return undefined;
  }

  const conflicted: string[] = [];
  // **切る前の本文をいったん溜める。** チャンクの字数は、指示と辞書と作法が
  // 何字あるかを測ってからでないと決められない（設計書6.27.10）。
  // 先に切ってしまうと、固定費が分かったときには切り直しになる
  const sources: SplitSource[] = [];

  for (const ep of targetEpisodes) {
    const file = await readTextFile(ep.filePath);
    if (file.hasConflictMarkers) {
      conflicted.push(ep.fileName);
      continue;
    }

    // 全話が1ファイルに入っている形（合本）は、話ごとに分けて送る。
    // まとめて1つの塊にすると、指摘の行番号がファイル全体の行番号と
    // ずれてしまう（後書き・リアクションが本文に混ざる問題も同じ理由）。
    // **分け方は `core/episodeChunks.ts` に1つだけ置いてある**
    sources.push(...episodeBodySources(ep.filePath, file.text, ep));
  }

  if (conflicted.length > 0 && options.presaved) {
    // 1回目（保存の前）に作者が「除外して続行」を選んである。同じことを2回訊かない
    workLog(work.folderPath).step(`誤字脱字検知：未解決の競合 ${conflicted.length} 件を除外（保存のあとの読み直し）`);
  } else if (conflicted.length > 0) {
    const proceed = await suggestAction({
      message:
        `どちらの文を残すか決まっていない話が ${conflicted.length} 件あります（${conflicted
          .slice(0, 3)
          .join(", ")}${conflicted.length > 3 ? " ほか" : ""}）。` +
        "これらのファイルは処理対象から除外されます。",
      runLabel: "除外して続行",
      laterLabel: "中止",
      kind: "warning",
      remember: { id: "conflict.skip.checkTypos" },
    });
    if (proceed !== "run") return undefined;
  }

  if (sources.length === 0) {
    vscode.window.showWarningMessage("処理できる本文がありません。");
    return undefined;
  }

  // 固有名詞辞書。誤字ではなく作品の用語として保護する材料。
  // 実行中に増えることはない（誤字脱字検知は新しい人物・場所等を作らない）ため、
  // 抽出処理と違い、チャンクごとに組み立て直す必要はない
  const [characters, abilities, locations, organizations] = await Promise.all([
    new CharacterStore(work).loadAll(),
    createAbilityStore(work).loadAll(),
    createLocationStore(work).loadAll(),
    createOrganizationStore(work).loadAll(),
  ]);
  const protectedNames = [
    ...characters.characters.flatMap((c) => [c.name, ...c.aliases]),
    ...abilities.records.flatMap((a) => [a.name, ...a.aliases]),
    ...locations.records.flatMap((l) => [l.name, ...l.aliases]),
    ...organizations.records.flatMap((o) => [o.name, ...o.aliases]),
  ]
    .map((name) => name.trim())
    .filter(Boolean);

  // **方言・口癖は固有名詞の辞書に入らない。** 作者が名指しで守った語を別に読む
  const keepWords = await new KeepWordStore(work).loadWords();

  // **この作品の書き方をAIへ先に伝える**（設計書6.8.14）。
  // 語り手の一人称・文語体かどうか・直さない語。これまでは渡しておらず、
  // モデルが知りようのないことをコード側で後から弾いていた。
  // **コードの検証は外さない。** ここは「生まれる数を減らす」ためである
  const workStyle = collectWorkStyle({
    // 全話を繋いで見る。1話だけでは一人称も文語かも決められない。
    // **シーンメモは落とす**（`splitIntoChunks` が本文から消すのと同じ）。
    // 作者の覚え書きを地の文と読むと、人称の判定を誤る
    bodyText: sources.map((source) => blankMemoLines(source.body, memoMarkers)).join("\n"),
    narrativePerson: await readNarrativePerson(work),
    keepWords: keepWords.map((entry) => entry.word),
  });
  const styleNote = buildStyleNote(workStyle);
  // **文語の一覧は、文語体の作品にだけ効かせる**（R17）。判定はAIへ伝える
  // 作法と同じもの（作品全体）を使う——チャンクごとに決めると、同じ作品の
  // 中で話によって効いたり効かなかったりする
  const validationOptions = { archaicWork: workStyle.archaic };

  // **本文を空にしてプロンプトを組み、その字数を固定費とする**（設計書6.27.10）。
  // 辞書は作品が育つほど伸び、作法も条件で長さが変わる。見込みの定数を
  // 置くと必ず追い越されるので、実際に送る形のまま測る
  const overheadChars =
    systemPrompt.length +
    buildTypoCheckPrompt({
      chunkTextWithLineNumbers: "",
      properNounDictionary: protectedNames.slice(0, TYPO_DICTIONARY_LIMIT),
      styleNote,
      forSmallModel,
    }).length;

  // 大きさの決め方は1か所へ集めてある（設計書6.23）。固定費を差し引いてから決める
  const chunkSettings = readChunkSettings(
    contextWindow,
    {
      overheadChars,
      outputTokens: plannedOutputTokens,
    },
    // 機能名を添えると、待ち時間の上限に収まる大きさにもする（2026-09-23）
    { ...outputTuning, feature: "typo_check" }
  );
  const chunkChars = chunkSettings.chunk.chars;

  // **1話ずつ送ると、指示のほうが本文より大きい。** 1話2,000字の作品で
  // 指示が約5,600字。19話なら19回ぶん同じ指示を送り直していた
  // （2026-08-21、作者の指摘）。隣どうしをまとめて呼び出し回数を減らす。
  //
  // **行番号は `locateChunkLine` で元のファイルへ戻す。** まとめた本文の
  // 通し番号のまま使うと、2話目以降の指摘が1話目の別の行を書き換える。
  const mergeChars = chunkSettings.mergeChars;
  // 合本の中の話は `chunksOfSources` が詰め直す。ファイルをまたぐまとめは
  // ここで行う（二重に詰めない）
  const perSource = chunksOfSources(sources, {
    memoMarkers,
    maxChars: chunkChars,
    mergeChars,
  });
  const chunks =
    mergeChars > 0
      ? mergeAdjacentChunks(perSource, { maxChars: mergeChars })
      : perSource;
  if (chunks.length === 0) {
    vscode.window.showWarningMessage("処理できる本文がありません。");
    return undefined;
  }

  const dismissedHistory = new TypoDismissedHistory(work);
  const dismissed = await dismissedHistory.load();
  const appliedFixKeys = await loadAppliedFixKeys(work);

  const issues: TypoCheckIssue[] = [];

  // 文章作法（三点リーダー・ダッシュの偶数使用、鉤括弧内文末の句点、
  // 感嘆符・疑問符後の空白）はAIを使わずコードだけで判定できるため、
  // AIの実行有無・キャッシュに関係なく毎回すべてのチャンクに対して行う
  //
  // 隣どうしの仮名の入れ替わり（「もろちん」→「もちろん」）も同じ扱いにする
  // （設計書6.8.21）。手元のAIが素通りした形で、語の一覧と照らせば決まる。
  // 固有名詞と「直さない語」に重なる所は出さない（わざと書いた台詞を守れるように）
  const kanaSwapGuards = {
    protectedNames,
    keepWords: keepWords.map((entry) => entry.word),
  };
  for (const chunk of chunks) {
    for (const issue of [
      ...checkWritingStyle(chunk),
      ...checkKanaSwaps(chunk, kanaSwapGuards),
    ]) {
      // **まとめたチャンクでは、行番号が元ファイルのものではない。**
      // 戻せないものは捨てる（どこを直すのか分からないため）
      const at = locateChunkLine(chunk, issue.line);
      if (!at) continue;
      const located = { ...issue, line: at.line };
      if (isDismissed(dismissed, at.filePath, located)) continue;
      issues.push({ ...located, filePath: at.filePath, chunkHash: chunk.hash });
    }
  }

  // 書き先はここで作品へ向けておく（まだ何も書かない）。「開始」は確認の
  // あとに書く——下の確認でキャンセルした回に、作品のログへ「開始」が
  // 残らないように（ノートPCの実機、2026-09-23。抽出で起きた）
  useLogFile(work.folderPath);
  // 以後の行はこの作品のログへ書き続ける（AIを待つあいだに別の作品の画面が
  // 開かれても紛れない。`workLog` の説明、2026-10-10 の実機）
  const log = workLog(work.folderPath);

  const cache = new ChunkCache(work);
  await cache.load();
  const cacheKeyBase = {
    feature: "typo_check",
    promptVersion,
    providerId: resolved.provider.id,
    model: resolved.model,
  };

  const pending = chunks.filter((c) => !cache.get(c.hash, cacheKeyBase));
  /** 確認に添えた「大きいモデルの案内」。「開始」と一緒に記録へ残す（A3④） */
  let pendingOfferLog = "";
  // **未保存があるときは、処理済みばかりでも確認を出す**（作者の判断 2026-11-02）。
  // ここで読んだのは保存前のファイルなので「処理済み」は当てにならない
  const presaveCount = options.presave?.count ?? 0;

  if (pending.length > 0 || presaveCount > 0) {
    if (
      !(await confirmProviderReachable(
        resolved.provider,
        "誤字脱字の検知",
        resolved.model
      ))
    ) {
      return undefined;
    }
    /*
      **当てずっぽうをやめた**（設計書6.8.19。作者の指摘、2026-09-20）。

      ここは「1チャンク15秒」と決め打ちしていた。どのモデルでも15秒という
      根拠はどこにも無く、手元の小さいモデルでは足りず、速いクラウドでは
      多すぎる。**測った値があるならそれを使い、無いなら無いと言う。**
    */
    const timeNotice = estimateRunTimeText({
      providerId: resolved.provider.id,
      model: resolved.model,
      feature: "typo_check",
      count: pending.length,
      // 送る本文の量。読み込みの時間を足す（設計書6.8.19）
      inputChars: pending.map((chunk) => chunk.text.length),
    });
    const costNotice = buildTypoCheckCostNotice(
      resolved.provider.id,
      resolved.provider.isPaid,
      pending
    );
    // **まとめ方を変えると、キャッシュが総入れ替えになる。** 何も変えて
    // いないのに全件が対象になると、作者は不具合だと思う。理由を添える
    const allPending =
      pending.length === chunks.length && chunks.length > 1
        ? "\n（前回から本文の分け方が変わっているため、今回はすべて送り直します）"
        : "";
    const notice =
      `${chunks.length} チャンク中 ${pending.length} 件を処理します` +
      `（処理済み ${chunks.length - pending.length} 件はスキップ）。\n` +
      `モデル: ${resolved.model}${localAiDestinationNotice(resolved.provider.id)}\n${timeNotice}\n` +
      costNotice +
      allPending;
    if (options.suiteConfirmed) {
      // まとめ実行が先に1回だけ確認している（設計書6.80）。
      // **飛ばした中身は捨てずにログへ残す**——あとから件数と見積もりを
      // 突き合わせられないと、料金の問い合わせに答えられない
      log.step(`誤字脱字検知：まとめ実行のため確認を省略\n${notice}`);
    } else if (options.presaved) {
      log.step("誤字脱字検知：保存つきの確認で実行が選ばれたので、保存した本文で読み直しました");
    } else {
      /*
        **この機械で上限内に終わる、もっと大きいモデルがあれば案内する**
        （A3④、2026-09-23）。誤字脱字は 26b で 8/12（同梱の測定）。
        見積もりは上の目安と同じ字数で出す（写しを作らない）。
      */
      const offer = await findLargerModelOffer({
        registry,
        feature: "typo",
        provider: resolved.provider,
        model: resolved.model,
        parameterSize: modelInfo.parameterSize,
        speedFeature: "typo_check",
        promptVersion: TYPO_CHECK_VERSION,
        inputChars: pending.map((chunk) => chunk.text.length),
        workFolder: work.folderPath,
      });
      const answer = await confirmRunOrChoose(
        offer ? `${notice}\n\n${offer.detail}` : notice,
        "実行",
        {
          remember: { id: "ai.run.checkTypos", ai: confirmAiOf(resolved.provider, resolved.model) },
          // どの作品かを確認画面に出す（ノートPCの実機、2026-09-23）。
          // 作品そのものを渡す——推し量った作品なら「訊かない」を覚えていても訊く
          work,
          choices: offer?.choices,
          presave: options.presave,
        }
      );
      if (!answer) return undefined;
      if (answer.kind === "choice") {
        // 割当を変えたら最初からやり直す（分け方も辞書の見込みも変わる）
        const next = await offer?.handle(answer.label);
        return next === "rerun" ? checkTypos(work, registry, options) : undefined;
      }
      if (offer) pendingOfferLog = offer.logText;
      // 保存した。**読んだ本文は保存前のもの**なので、初めから読み直す
      if (presaveCount > 0) {
        if (pendingOfferLog) log.step(pendingOfferLog);
        return checkTypos(work, registry, {
          ...options,
          presave: undefined,
          presaved: true,
        });
      }
    }
  } else if (chunks.length > 0) {
    vscode.window.showInformationMessage(
      "AIでの検知はすべてのチャンクが処理済みです。キャッシュから結果を再表示します。"
    );
  }

  // 「開始」は確認で「実行」が押されたあと（上の書き先の説明を参照）。
  // 確認の間に別の操作が書き先を向け直していても困らないよう、もう一度向ける
  useLogFile(work.folderPath);
  log.step(
    `誤字脱字検知を開始: ${work.title} / ${resolved.provider.displayName} / ` +
      `${resolved.model} / ${chunks.length}チャンク / ` +
      `${describeChunkSettings(chunkSettings)} / v${promptVersion}`
  );
  if (pendingOfferLog) log.step(pendingOfferLog);

  let rejectedCount = 0;
  /**
   * 前回適用済みの直しと同じだったため落とした数。
   *
   * **「除外」とは分けて数える**（設計書6.8）。これは作者が前に自分で
   * 当てた直しであって、AIが外したのではない
   */
  let alreadyAppliedCount = 0;
  let failedChunks = 0;
  const aiFailures: AIError[] = [];
  /** 時間切れで落ちた数。作者へ「待ち時間を測れます」と出すかの判断に使う */
  let timedOutChunks = 0;
  let ceilingTimedOutChunks = 0;
  let cancelled = false;
  let connectivityLost = false;
  let consecutiveConnectivityFailures = 0;
  const rateLimit = newRateLimitRetryState();

  // **ほかの一括処理と重ならないよう、実行の札を取る**（設計書6.76）。
  // 関所（送信を1件ずつ）だけだと、誤字脱字と矛盾検知が交互に流れて
  // モデルの読み込み直しが往復する
  await withAiTurnProgress(
    "誤字脱字を検知しています",
    {
      label: "誤字脱字の検知",
      onCancelled: () => (cancelled = true),
      // **まとめ実行から呼ばれたら、札は取らない**（設計書6.76・6.80）。
      // まとめ実行のほうが丸ごと持っているので、ここで取ると自分の札を
      // 自分で待つ形になり、永久に進まない
      alreadyHeld: options.suiteHoldsRun,
    },
    async (progress, token) => {
      // **輪に入る直前に時計を作る**（設計書6.8.19）。ここからの実時間を
      // 済んだ件数で割って、残りの見当を出す
      const runEta = startRunEta();
      const controller = new AbortController();
      token.onCancellationRequested(() => {
        cancelled = true;
        controller.abort();
      });

      let done = 0;
      // **切り詰められたら、まとめたぶんを話ごとに戻して試し直す。**
      // まとめると出力も増えるので、上限に当たる見込みが上がる。
      // 捨てるとその話は丸ごと検査されないまま終わる（抽出で実際に起きた）。
      // 分け直した分は、受け取り（`settle`）が親の直後へ差し込む
      /**
       * 進捗の分母。**実際にAIへ送る件数である**（作者の指摘、2026-09-06）。
       *
       * 全チャンク数にしていたころは、「7チャンク中1件を処理します
       * （処理済み6件はスキップ）」と断った直後に「1/7」と出て、
       * 実際に動くのは1件なので**3分間ずっと数字が変わらなかった**——
       * 作者からは止まったように見える。
       *
       * かつて `pending.length` にして「11/2」と分子が分母を超えたのは、
       * **キャッシュ命中のチャンクでも `done++` していた**からである
       * （0.28.13）。いまは送ったものだけを数えるので、この形で揃う。
       * 分け直しで増える分（`total += …`）は、送るチャンクにしか起きない。
       */
      let total = pending.length;
      /** 処理済みで飛ばした数。分母が小さくなっている断りとして画面へ添える */
      const skipped = chunks.length - pending.length;
      /** 送った順の番号。ログの「送信」と「受信」を突き合わせるのに使う */
      let sent = 0;
      /** 致命的な失敗（権限・残高など）。待っても直らないので新しく送らない */
      let fatalStop = false;

      type Outcome =
        | { kind: "cached"; value: TypoCheckResult }
        | { kind: "answered"; res: GenerateResult }
        | { kind: "failed"; error: unknown };

      /**
       * **同時に送る数**（設計書6.76.3）。クラウドは3つまで、手元のAIは1つずつ。
       * 進みは「終わった数」で出す（同時に送ると、送った番号は終わった順と揃わない）
       */
      await runOrderedQueue<Chunk, Outcome>(chunks, {
        concurrency: concurrentChunksFor(resolved.provider.id),
        canStart: () =>
          !cancelled &&
          !token.isCancellationRequested &&
          !fatalStop &&
          !connectivityLost,
        // レート上限で待っているあいだは、残りを新しく送らない
        holdBeforeStart: () => rateLimit.activeWait,
        send: async (chunk) => {
          const cached = cache.get(chunk.hash, cacheKeyBase);
          if (cached) {
            // **ここでは数えない。** 数えると分子が分母を超える（分母は
            // 送る件数だけ）うえ、進みが一気に飛んで待ち時間が読めなくなる
            return { kind: "cached", value: cached as TypoCheckResult };
          }

          const label = describeChunkFile(chunk.filePath, chunk);
          const seq = ++sent;
          // **見当は「済んだ数」で出す。** 実測が取れているのは終わったぶんだけである
          const eta = runEta.step(done, total);
          progress.report({ message: `${done}/${total}${eta.suffix}  ${label}` });
          // 提案パネルにも同じ進みを出す（作者は結果が出る場所で待っている）
          options.onProgress?.(done, total, skipped, eta.remaining);
          log.step(`AIへ送信: ${seq}/${total} ${label}`);
          const startedAt = Date.now();

          const bodyWithLines = withLineNumbers(chunk);
          // **「直さない語」は辞書へ混ぜない。** 固有名詞を先に並べて
          // 200語で切っていたため、固有名詞が多い作品では
          // **作者が名指しで守った語が1つも届かなかった**（2026-08-21）。
          // 作法の枠（styleNote）へ独立して出す
          const dictionary = protectedNames.slice(0, TYPO_DICTIONARY_LIMIT);
          const userPrompt = buildTypoCheckPrompt({
            chunkTextWithLineNumbers: bodyWithLines,
            properNounDictionary: dictionary,
            styleNote,
            forSmallModel,
          });

          const callAI = () =>
            resolved.provider.generate({
              systemPrompt,
              userPrompt,
              model: resolved.model,
              temperature: TYPO_CHECK_TEMPERATURE,

              maxOutputTokens: sendOutputTokens,
              plannedOutputTokens,
              jsonSchema: TYPO_CHECK_SCHEMA as unknown as object,
              disableThinking: true,
              signal: controller.signal,
              meta: {
                feature: "typo_check",
                workFolder: work.folderPath,
                parts: measureParts(userPrompt, {
                  本文: bodyWithLines.length,
                  辞書: dictionary.join("").length,
                  作法: styleNote?.length ?? 0,
                }),
              },
            });

          let countedAsDone = true;
          try {
            const res = await callWithRateLimitWait(
              callAI,
              rateLimit,
              rateLimitWaitHooks({
                sleep: (ms) => delay(ms, token),
                report: (message) => progress.report({ message }),
                log: log.step,
                position: () => `${seq}/${total}`,
              })
            );
            consecutiveConnectivityFailures = 0;
            // **分母は `total` を使う。** 送る側（上）と同じ値でなければ、
            // 同じ実行の中で分母が食い違う。`total` は入り切らなかったチャンクを
            // 分割して送り直すたびに増えるので、`pending.length` は途中で古くなる
            // （実際のログに「AIへ送信: 4/9」と「応答を受信: 4/7」が並んでいた。
            // 作者のログ、2026-08-30）。0.28.13
            log.step(
              `応答を受信: ${seq}/${total} ${label} ` +
                `（${Math.round((Date.now() - startedAt) / 1000)}秒）`
            );
            return { kind: "answered", res };
          } catch (e) {
            // **中止で捨てた分は数えない**（1つずつのころの `break` と同じ）
            if (
              e instanceof AIError &&
              e.kind === "aborted" &&
              (cancelled || token.isCancellationRequested)
            ) {
              countedAsDone = false;
            }
            // **止める判断は、終わった時点ですぐにする。** 受け取りは並びの順に
            // なるので、そこまで待つと、その間に次のチャンクを送ってしまう
            if (e instanceof AIError && isFatalProviderFailure(e.kind)) {
              fatalStop = true;
              // まとめ実行の段なら「途中で止まった」と渡す（設計書6.120.7）。
              // 待って通った 429 はここへ来ない（`callWithRateLimitWait` が返す）
              reportStepStopped("typo", e, resolved.provider.displayName);
            } else if (e instanceof AIError && isConnectivityFailure(e.kind)) {
              consecutiveConnectivityFailures++;
              if (consecutiveConnectivityFailures >= CONNECTIVITY_FAILURE_LIMIT) {
                connectivityLost = true;
              }
            }
            return { kind: "failed", error: e };
          } finally {
            if (countedAsDone) {
              done++;
              const after = runEta.step(done, total);
              progress.report({
                message: `${done}/${total}${after.suffix}  ${label}`,
                increment: 100 / Math.max(total, 1),
              });
              options.onProgress?.(done, total, skipped, after.remaining);
            }
          }
        },
        settle: async (chunk, outcome) => {
          if (outcome.kind === "cached") {
            // **キャッシュから戻した分も同じように数える。** 数えないと、
            // 2回目の実行だけ「除外 0件」に見えて、1回目と食い違う
            const tally = collectIssues(
              outcome.value,
              chunk,
              protectedNames,
              keepWords,
              dismissed,
              appliedFixKeys,
              issues,
              validationOptions,
              log
            );
            rejectedCount += tally.rejected;
            alreadyAppliedCount += tally.alreadyApplied;
            return;
          }

          const label = describeChunkFile(chunk.filePath, chunk);
          if (outcome.kind === "answered") {
            const res = outcome.res;
            if (res.truncated || !res.text.trim()) {
              // まとめたせいで入り切らなかったのなら、元の大きさなら通る見込みが
              // ある。**捨てるより試すほうがよい**（部分的なJSONは解析できない）
              const parts = splitMergedChunk(chunk);
              if (parts.length > 1) {
                total += parts.length;
                log.step(
                  `切り詰められたため ${parts.length} 話に分けて試し直します: ${label}`
                );
                return parts;
              }
              failedChunks++;
              return;
            }

            const parsed = parseTypoCheckResult(res.text);
            if (!parsed) {
              failedChunks++;
              return;
            }
            const tally = collectIssues(
              parsed,
              chunk,
              protectedNames,
              keepWords,
              dismissed,
              appliedFixKeys,
              issues,
              validationOptions,
              log
            );
            rejectedCount += tally.rejected;
            alreadyAppliedCount += tally.alreadyApplied;
            // 繰り返しで途中止めした答えも控え、印を残す（作者の裁定、
            // 2026-10-10。設計書6.77 の 15）。言い切った指摘は本物なので聞き直さない
            await cache.set(chunk.hash, cacheKeyBase, parsed, {
              stoppedEarly: res.stoppedEarly,
            });
            return;
          }

          const e = outcome.error;
          if (
            e instanceof AIError &&
            e.kind === "aborted" &&
            (cancelled || token.isCancellationRequested)
          ) {
            // **送信中に中止された分は捨てる**（設計書6.76.3）
            return;
          }
          // **入らなかったなら、小さくして試し直す**（設計書6.27.10）。
          // 切り詰められたときと同じ道だが、こちらは送る前に分かっている
          if (isContextOverflow(e)) {
            const retry = retryOnOverflow(chunk, e);
            if (retry.kind === "split") {
              total += retry.parts.length;
              log.step(`${label}: ${retry.note}`);
              return retry.parts;
            }
            // 下限まで割っても入らない。**黙って飛ばさず、理由を残す**
            failedChunks++;
            aiFailures.push(e);
            log.failure("誤字脱字検知", {
              チャンク: label,
              理由: retry.note,
            });
            return;
          }
          logTypoFailure(log, chunk, e, {
            provider: resolved.provider.displayName,
            model: resolved.model,
          });
          failedChunks++;
          if (e instanceof AIError) aiFailures.push(e);
          // **時間切れだけは別に数える。** 直し方が「待ち時間を延ばす」で
          // はっきりしており、ほかの失敗と束ねると案内が出せない
          if (e instanceof AIError && e.kind === "timeout") timedOutChunks++;
          // 壁で切れたものは別にも数える（延ばしても変わらないので、誘いから外す）
          if (isFetchCeilingTimeout(e)) ceilingTimedOutChunks++;
          return undefined;
        },
      });

      // 分母は送受信と同じ `total`（＝AIへ送る件数）。**`pending.length` は
      // 分割の前の数**なので、分割が起きた回は分母のほうが大きくなる。
      // 飛ばした件数も残す——ログだけを見て「1件しか見ていない」と
      // 読まれないようにするため
      log.step(
        `誤字脱字検知を終了: ${done}/${total}（失敗 ${failedChunks}件${
          skipped > 0 ? ` / 処理済み ${skipped}件はスキップ` : ""
        }${
          total > pending.length
            ? ` / 入り切らず ${total - pending.length}回に分けた`
            : ""
        }${cancelled ? " / 中止された" : ""}）`
      );

      try {
        await cache.save();
      } catch {
        // キャッシュは再生成できるので、検知結果はそのまま返す
      }
    }
  );

  if (cancelled) {
    notifyDone(
      "誤字脱字検知を中止しました。完了済みの処理は次回再利用されます。"
    );
    return {
      issues,
      rejectedCount,
      alreadyAppliedCount,
      failedChunks,
      aiFailures,
      totalChunks: chunks.length,
      timedOutChunks,
      ceilingTimedOutChunks,
      usedPaidProvider: resolved.provider.isPaid,
      dismissedCount: 0,
      cancelled: true,
    };
  }

  if (connectivityLost) {
    vscode.window.showWarningMessage(
      "AIへ接続できなくなったため、残りのチャンクを中断しました。" +
        "AIが起動しているか、ネットワーク接続を確認してください。" +
        "完了済みの処理は次回再利用されます。"
    );
  } else if (rateLimit.gaveUp) {
    vscode.window.showWarningMessage(describeRateLimitGiveUp(rateLimit));
  }

  return {
    issues,
    rejectedCount,
    alreadyAppliedCount,
    failedChunks,
    // 接続・回数の上限で打ち切ったときは、上の知らせが次の一手をもう言っている
    aiFailures: connectivityLost || rateLimit.gaveUp ? [] : aiFailures,
    totalChunks: chunks.length,
    timedOutChunks,
    ceilingTimedOutChunks,
    usedPaidProvider: resolved.provider.isPaid,
    dismissedCount: 0,
    cancelled: false,
  };
}

/**
 * 1つのチャンクの応答から、何件を落としたか。
 *
 * **「除外」と「前回適用済み」を分けて数える**（設計書6.8）。
 * 前者はAIの言い分が本文と合わなかったもので、作者に見せる意味が無い。
 * 後者は**作者が前に自分で当てた直し**であり、意味が違う。
 * 一緒くたに「除外」と言うと、通知だけを見て「AIがまた外した」と読める。
 */
export interface TypoCollectTally {
  /** 検証で不採用になった、または行を元のファイルへ戻せなかったもの */
  rejected: number;
  /** 前回適用済みの直しと同じだったため落としたもの */
  alreadyApplied: number;
}

/**
 * 検証を通った指摘のうち、無視済みでないもの・往復ループでないものだけを集める。
 *
 * `appliedFixKeys` は、直前に適用済みの「target→suggestion」の組。
 * 今回の指摘がその逆向き（suggestion→target）なら、AIが表記ゆれなどを
 * 誤字として往復で指摘し続けている可能性が高いため除外する。
 *
 * **落とした理由は、必ず操作ログへ残す**（設計書6.8）。落ちる道が3つ——
 * 検証の不採用・行を戻せない・前回適用済み——あるのに、実機で
 * 「指摘 1件」と出て一覧が空だったとき、**どれで落ちたのかを追えなかった**
 * （2026-09-06、作者の報告）。通知には内訳を出さず、ここへ残す。
 */
export function collectIssues(
  result: TypoCheckResult,
  chunk: Chunk,
  protectedNames: string[],
  keepWords: KeepWord[],
  dismissed: Set<string>,
  appliedFixKeys: ReadonlySet<string>,
  out: TypoCheckIssue[],
  /** 作品について分かっていること（文語体か。R17）。渡さなければ現代文として扱う */
  validationOptions: TypoValidationOptions = {},
  /**
   * 書き先を作品へ束ねた記録係（`workLog`）。AIを待ったあとに呼ばれるので、
   * 共有の書き先だと別の作品のログへ紛れることがある。渡さなければ共有の書き先
   */
  log: Pick<WorkLog, "step"> = { step: logStep }
): TypoCollectTally {
  const validated = validateTypoIssues(
    result,
    chunk,
    protectedNames,
    keepWords,
    validationOptions
  );
  const label = describeChunkFile(chunk.filePath, chunk);
  let rejectedCount = validated.rejected.length;
  let alreadyApplied = 0;
  let sameFix = 0;

  if (validated.rejected.length > 0) {
    log.step(
      `${label}: 本文と合わないため除外 ${validated.rejected.length}件` +
        `（${summarizeRejectReasons(validated.rejected)}）`
    );
  }

  for (const issue of validated.accepted) {
    // **どのファイルの何行目かを、ここで確定させる。** まとめたチャンクでは
    // AIが返す行番号がまとめた本文の通し番号になっており、そのまま使うと
    // 別の話のファイルの、まったく違う行を書き換える
    const at = locateChunkLine(chunk, issue.line);
    if (!at) {
      // 戻せない行は捨てる。どこを直すのか決められない。
      // **どの行だったかを残す。** まとめ方を疑うときの唯一の手掛かりになる
      log.step(`${label}: 行番号 ${issue.line} を元のファイルへ戻せず除外`);
      rejectedCount++;
      continue;
    }
    const located = { ...issue, line: at.line };
    const fileName = path.basename(at.filePath);

    if (isDismissed(dismissed, at.filePath, located)) continue;

    if (
      appliedFixKeys.has(
        appliedFixKey(fileName, located.suggestion, located.target)
      )
    ) {
      alreadyApplied++;
      continue;
    }

    // **同じ所を同じ形に直す指摘が、もう一覧にあれば足さない。** コードで拾った
    // 仮名の入れ替わり（設計書6.8.21）をAIも指摘すると、パネルに2件並び、
    // 片方を当てるともう片方は当てられなくなる
    if (
      out.some(
        (existing) =>
          existing.filePath === at.filePath && isSameFix(existing, located)
      )
    ) {
      sameFix++;
      continue;
    }

    out.push({ ...located, filePath: at.filePath, chunkHash: chunk.hash });
  }

  // 落とした道は、どれもログへ残す（この関数の説明。一覧が空のときに追えるように）
  if (sameFix > 0) {
    log.step(`${label}: 同じ直しが一覧にあるため除外 ${sameFix}件`);
  }

  if (alreadyApplied > 0) {
    log.step(`${label}: 前回適用済みの直しと同じため除外 ${alreadyApplied}件`);
  }

  return { rejected: rejectedCount, alreadyApplied };
}

function describeChunkFile(filePath: string, chunk: Chunk): string {
  const name = path.basename(filePath);
  if (chunk.chapterStart === null) return name;
  const ch =
    chunk.chapterEnd !== null && chunk.chapterEnd !== chunk.chapterStart
      ? `第${chunk.chapterStart}〜${chunk.chapterEnd}話`
      : `第${chunk.chapterStart}話`;
  return chunk.index > 0 ? `${ch}(${chunk.index + 1})` : ch;
}

function logTypoFailure(
  /** 処理の始めに作品へ束ねた記録係（途中で別の作品へ紛れないように） */
  log: WorkLog,
  chunk: Chunk,
  error: unknown,
  used: { provider: string; model: string }
): void {
  log.failure("誤字脱字検知の失敗", {
    ファイル: describeChunkFile(chunk.filePath, chunk),
    使用中のAI: `${used.provider} / ${used.model}`,
    // **送った量を残す。** タイムアウトの記録が「180秒で切れた」だけだと、
    // あとから見ても「大きすぎたのか、AIが遅かったのか」を切り分けられない
    // （実測：この作品の応答は中央34秒・90%点124秒で、上限180秒に余裕が
    // 無かった。作者のログ、2026-08-29）。0.28.9
    送った本文: `${chunk.text.length}字`,
    種別: error instanceof AIError ? error.kind : "不明",
    詳細:
      error instanceof AIError
        ? error.detail
        : error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error),
  });
}

const CONNECTIVITY_FAILURE_LIMIT = 3;

function delay(ms: number, token: vscode.CancellationToken): Promise<boolean> {
  return new Promise((resolve) => {
    if (token.isCancellationRequested) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      subscription.dispose();
      resolve(true);
    }, ms);
    const subscription = token.onCancellationRequested(() => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

const CLOUD_SERVICE_NAMES: Partial<Record<ProviderId, string>> = {
  claude: "Claude API",
  openai: "OpenAI API",
  gemini: "Gemini API",
};

/**
 * 実行前に、プロバイダごとの料金上の影響を明示する（簡易版）。
 *
 * **「無料か」はプロバイダIDではなく `isPaid` で決める。** 以前は
 * `providerId === "ollama"` と書いていたため、**同じく課金されない
 * LM Studio に「課金対象トークン量の目安」が出ていた**（設計書6.28）。
 */
export function buildTypoCheckCostNotice(
  providerId: ProviderId,
  paid: boolean,
  pendingChunks: Chunk[]
): string {
  if (!paid) {
    return "料金: 無料・手元で実行（API課金なし）";
  }

  const estimatedInputTokens = pendingChunks.reduce((total, chunk) => {
    const userPrompt = buildTypoCheckPrompt({
      chunkTextWithLineNumbers: withLineNumbers(chunk),
      properNounDictionary: [],
    });
    return (
      total +
      new TextEncoder().encode(TYPO_CHECK_SYSTEM_PROMPT).length +
      new TextEncoder().encode(userPrompt).length
    );
  }, 0);
  const perCall = resolveMaxOutputTokens();
  const totalOutputTokens = perCall * pendingChunks.length;
  const serviceName = CLOUD_SERVICE_NAMES[providerId] ?? "利用中のAIサービス";

  return [
    "【課金対象トークン量の目安（上限寄り）】",
    `入力: 約 ${estimatedInputTokens.toLocaleString("ja-JP")} トークン`,
    `出力: 最大 ${totalOutputTokens.toLocaleString("ja-JP")} トークン` +
      `（設定上限 ${perCall.toLocaleString("ja-JP")} × ${pendingChunks.length} 回）`,
    `${serviceName}は実行すると利用量が加算されます。実際の金額はモデル、実使用量、` +
      "各社の現行料金によって変わります。",
  ].join("\n");
}
