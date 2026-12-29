import { readMemoMarkers } from "../core/memoMarkerStore";
import * as vscode from "vscode";
import { listenForFocusWithoutPointer } from "../views/pickerFocus";
import { webviewCodiconsUri, webviewElementsRoot, webviewElementsScriptUri } from "../views/webviewElements";
import { wideViewColumn } from "./editorColumn";
import { openSiteLink } from "./openSiteLink";
// ブラウザ版でも同じ場所を指すため、`node:path` ではなくこちらを使う
import type { WorkEntry } from "../models/types";
import { toManuscriptPages } from "../core/charCount";
import { buildEpisodeCountTable } from "../core/episodeCharTable";
import { currentCountMode } from "../core/countSettings";
import { scanWork } from "../core/scanner";
import {
  aggregate,
  dailyPaceNeeded,
  deviceTotals,
  mergeDailyStats,
  monthKey,
  progressAgainstGoal,
  statsDayKey,
  sumRange,
  weekStartKey,
  yearKey,
  type StatsGranularity,
} from "../core/writingStats";
import { WritingStatsStore } from "../core/writingStatsStore";
import { buildWritingStatsPanelHtml } from "../views/writingStatsPanelHtml";
import {
  buildPostingSiteRecords,
  buildWorkPostingFacts,
  isOpenableWorkUrl,
  readerSiteTabs,
  type PostingSiteRecord,
  type ReaderSiteTab,
  type WorkPostingFacts,
} from "../core/postingSiteRecords";
import {
  rememberWritingStatsTab,
  rememberedWritingStatsTab,
} from "../core/writingStatsTabMemory";
// 保管庫へは守りつきで書く（素の update を呼ばない決まり。mementoWrites.test.ts）
import { verifiedState } from "../core/verifiedMemento";
import { PostingStore } from "../core/postingStore";
import { POSTING_SITES } from "../models/posting";
import {
  requestReaderAdvice,
  type ReaderAdviceDeps,
  type ReaderAdviceOutcome,
} from "./readerAdvice";
import { logFailure, useLogFile } from "../core/logger";
import { episodeUnit } from "../core/episodeLabel";
import { readWorkFormat } from "../core/workFormatStore";
import { manuscriptViewTypeFor } from "../core/manuscriptViewTypes";
import { isNoteArticleFile } from "../core/noteWorkStore";
import { openManuscriptFile } from "./manuscriptTab";
import { readWorkKind } from "../core/workKindStore";
import type { WorkKindKey } from "../core/workKind";
import { readTextFile } from "../core/textFile";
import type { EpisodeFile } from "../models/types";
import { readWorkGoalsOrEmpty } from "../core/workGoalsStore";
import {
  buildContestProgress,
  describeContestProgress,
} from "../core/contestProgress";
import { asOfLabel } from "../core/contestInbox";
import { COMMON_GOALS_MESSAGE, editCommonWritingGoals } from "./commonWritingGoals";
import {
  boundaryHour,
  dailyGoal,
  monthlyGoal,
  summarize,
  weekStart,
} from "./writingProgress";
import {
  acceptCelebrated,
  achievementRowsFor,
  offerCelebration,
  streakSummaryFor,
} from "./celebrations";
import { createNonce } from "../core/webviewNonce";
import type { PostingLedger } from "../models/posting";
import { isWebRuntime } from "../core/runtime";
import { NAROU_API_CONSENT_KEY } from "../core/narouApiGate";
import {
  fetchNarouApi,
  narouApiPanelState,
  openNarouGuideline,
  setNarouApiAgreement,
  type NarouApiMemento,
  type NarouApiOutcome,
} from "./narouApiFetch";
import {
  isRankCelebrationId,
  logRankCelebrationFailure,
  markRankCelebrationsShown,
  pendingRankCelebration,
} from "./rankCelebrations";

/**
 * 執筆量パネル（設計書6.3）。
 *
 * 日次・週次・月次・年次の執筆量と、話ごとの文字数一覧を1枚で見せる。
 * 作品ごとに1枚だけ開く。同じ作品を何枚も開いても見比べる意味がない。
 */

const openPanels = new Map<string, vscode.WebviewPanel>();
/** 開いているパネルの作品と端末（保管庫の当て直しのあとに組み直すため。0.141.1） */
const openTargets = new Map<string, { work: WorkEntry; deviceId: string }>();

/**
 * 統計を組み直すとき、読み直した値より優先する答え。
 * 同意のチェックを押した直後は、`setNarouApiAgreement` が**書いて確かめた**同意を返す。
 * 組み直しの長い待ちの間に遅れて届いた古い塊で保管庫の同意が一時消えても（`core/verifiedMemento.ts`
 * の頭）、確かめ済みの答えで描く。読み直した値で描くと、チェックが外れて戻らなくなった（0.141.1）
 */
interface StatsOverride {
  narouAgreed?: boolean;
}

/**
 * 拡張機能の保管庫（守りつき）。なろうAPIの同意・回数と、順位のお祝いの印を置く
 * （2026-11-02）。統計を組み直す口（`refreshWritingStatsPanel`）は呼び元が多く、そこまで
 * 保管庫を引き回さないよう、パネルを開いたときに1度つなぐ
 */
let panelMemento: NarouApiMemento | undefined;

export async function openWritingStatsPanel(
  context: vscode.ExtensionContext,
  work: WorkEntry,
  deviceId: string,
  /**
   * 「AIに助言をもらう」（設計書6.79.7.3）に要るもの。**省略できる**——
   * 渡されていなければ、押されたときに「使えません」と返す（試験や、
   * AIを使わない呼び出し元のため）。
   */
  readerAdviceDeps?: ReaderAdviceDeps
): Promise<void> {
  panelMemento = verifiedState(context.globalState);
  const existing = openPanels.get(work.id);
  if (existing) {
    existing.reveal();
    existing.webview.postMessage({
      type: "stats",
      data: await buildStatsPanelData(work, deviceId),
    });
    await offerCelebration(existing, work);
    await offerRankCelebration(existing, work);
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    "novelai.writingStats",
    `執筆統計: ${work.title}`,
    wideViewColumn(),
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      /*
        画面から読めるのは部品の束の置き場（dist）だけにする。指定しないと、作業場のフォルダーと
        拡張機能の置き場の全部が読める既定になる。この画面はほかのファイルを読まない
      */
      localResourceRoots: [webviewElementsRoot(context.extensionUri)],
    }
  );
  openPanels.set(work.id, panel);
  openTargets.set(work.id, { work, deviceId });
  context.subscriptions.push(panel);
  panel.onDidDispose(() => {
    openPanels.delete(work.id);
    openTargets.delete(work.id);
  });
  // 裏に回っていたタブが見えるようになったら、その間に届いた祝いを上げる（設計書6.3.8）
  panel.onDidChangeViewState((event) => {
    if (event.webviewPanel.visible) {
      void offerCelebration(panel, work);
      void offerRankCelebration(panel, work);
    }
  });

  // 見出しの語（「話」か「投稿」か）と、本文を開く画面の向きの両方に使う
  const format = await readWorkFormat(work);

  /*
    サイトのタブは**組み立てるときから出しておく**（2026-11-01「二段のタブとせず」）。前に見ていた
    サイトのタブで開くとき、概要が一瞬見えてから切り替わらないように。統計が届けば画面が揃え直す。
    台帳は統計を組むときにもう一度読む（読むのは1つの小さなファイルなので、渡し回さない）
  */
  const initialSites = (await readSiteRecords(work)).sites;
  const nonce = createNonce();
  panel.webview.html = buildWritingStatsPanelHtml(
    nonce,
    panel.webview.cspSource,
    {
      // SNS記事では「投稿ごとの文字数」。話数ではなく投稿の並びである
      unitNoun: episodeUnit(format).noun,
      /*
        **その作品で前に見ていたタブで開く**（作者の判断 2026-11-01）。サイトのタブ（「カクヨムの反応」
        など）も同じ1段のタブ。覚えるのは拡張機能の保管庫（作品のファイルではない）。
        そのサイトのタブがもう無ければ、画面が概要で組む
      */
      initialTab: rememberedWritingStatsTab(verifiedState(context.globalState), work.id),
      readerSites: initialSites,
      // ボタンと折りたたみの部品（作者の決定 2026-11-15）
      elementsScriptUri: webviewElementsScriptUri(panel.webview, context.extensionUri),
      // ボタンのアイコン（作者の決定 2026-11-15「アイコン有り」）
      codiconsCssUri: webviewCodiconsUri(panel.webview, context.extensionUri),
    }
  );

  // 窓が出ている間に押さずに焦点を受けたら、窓へ戻す（views/pickerFocus.ts）
  listenForFocusWithoutPointer(panel.webview, "執筆量の画面");
  panel.webview.onDidReceiveMessage(async (message: unknown) => {
    const parsed = message as {
      type?: string;
      filePath?: string;
      url?: string;
      site?: string;
      force?: boolean;
      tab?: string;
      checked?: boolean;
      ids?: unknown;
    };
    /*
      風船を見せ終えた（設計書6.3.8）。印を付けて、二度は上げない。順位のお祝いの鍵
      （2026-11-02）は順位の係が覚え、執筆の目標の印の帳面には入れない
    */
    if (parsed.type === "celebrated" && Array.isArray(parsed.ids)) {
      const ids = parsed.ids.filter((id): id is string => typeof id === "string");
      const rankIds = ids.filter(isRankCelebrationId);
      if (rankIds.length > 0) {
        try {
          await markRankCelebrationsShown(verifiedState(context.globalState), rankIds);
        } catch (error) {
          logRankCelebrationFailure(work, error);
        }
      }
      await acceptCelebrated({
        type: "celebrated",
        ids: ids.filter((id) => !isRankCelebrationId(id)),
      });
      return;
    }
    if (await acceptCelebrated(message)) return;
    /*
      なろうAPIによる作品情報取得（作者の指示 2026-11-02）。ガイドラインを開く・同意の
      チェック・取得の3つ。**どれも押したときだけ**動き、終わったら統計を組み直す
    */
    if (parsed.type === "narouOpenGuideline") {
      const memento = verifiedState(context.globalState);
      const opened = await openNarouGuideline(memento, (url) =>
        vscode.env.openExternal(vscode.Uri.parse(url))
      ).catch((error: unknown) => {
        useLogFile(work.folderPath);
        logFailure("なろうデベロッパー利用ガイドラインを開く", {
          内容: error instanceof Error ? error.message : String(error),
        });
        return false;
      });
      if (!opened) {
        void vscode.window.showWarningMessage(
          "ガイドラインを開けませんでした。もう一度リンクを押してください。"
        );
      }
      await postStats(panel, work, deviceId);
      return;
    }
    if (parsed.type === "narouAgree") {
      let agreed: boolean | undefined;
      try {
        agreed = await setNarouApiAgreement(verifiedState(context.globalState), parsed.checked === true);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        useLogFile(work.folderPath);
        logFailure("なろうAPIの同意を覚える", { 内容: detail });
        void vscode.window.showErrorMessage(detail);
      }
      // 確かめ済みの答えで描く（覚えられなかったときは、保管庫を読み直した値で描く）
      await postStats(panel, work, deviceId, agreed === undefined ? {} : { narouAgreed: agreed });
      return;
    }
    if (parsed.type === "narouFetch") {
      let outcome: NarouApiOutcome;
      try {
        outcome = await fetchNarouApi(work, {
          memento: verifiedState(context.globalState),
          store: new PostingStore(work),
          fetch: (url) => fetch(url),
          isWeb: isWebRuntime(),
        });
      } catch (error) {
        // **必ず返事をする**（画面のボタンが「取得しています…」のまま戻らなくならないように）
        const detail = error instanceof Error ? error.message : String(error);
        useLogFile(work.folderPath);
        logFailure("なろうAPIによる作品情報取得", { 作品: work.title, 内容: detail });
        outcome = { kind: "failed", message: detail };
      }
      panel.webview.postMessage({ type: "narouApi", outcome });
      await postStats(panel, work, deviceId);
      return;
    }
    // 作者が押したタブを覚える（2026-11-01）。知らない鍵は覚えない（覚える側が確かめる）
    if (parsed.type === "tabSelected") {
      await rememberWritingStatsTab(verifiedState(context.globalState), work.id, parsed.tab);
      return;
    }
    if (parsed.type === "askReaderAdvice" && parsed.site) {
      /*
        **押したときだけAIを呼ぶ**（設計書6.79.7.3）。画面から届いたサイト名は
        そのまま使わず、知っているサイトかを確かめる（台帳の外の名前で
        台帳を引かない）。
      */
      const site = POSTING_SITES.find((info) => info.id === parsed.site)?.id;
      if (!site) return;
      let outcome: ReaderAdviceOutcome;
      try {
        outcome = readerAdviceDeps
          ? await requestReaderAdvice(work, site, readerAdviceDeps, {
              force: parsed.force === true,
            })
          : { kind: "failed", message: "この画面からはAIを呼べません。" };
      } catch (error) {
        // **必ず返事をする。** 返さないと、画面のボタンが「聞いています…」の
        // まま戻らない（押しても何も起きない画面になる）
        const detail = error instanceof Error ? error.message : String(error);
        useLogFile(work.folderPath);
        logFailure("読者の反応の助言", { 作品: work.title, 内容: detail });
        outcome = { kind: "failed", message: detail };
      }
      panel.webview.postMessage({ type: "readerAdvice", site, outcome });
      return;
    }
    if (parsed.type === "setWorkCompletion") {
      /*
        連載中／完結の切り替え（作者の指示 2026-11-01）。**画面の中で台帳を書かない**——
        右クリックの「連載状態切替」と同じコマンドへ頼む。作品一覧の印と、この画面の
        出し直しはコマンドの側が行う（道を1本にしておく）
      */
      await vscode.commands.executeCommand("novelai.setWorkCompletion", {
        type: "work",
        work,
      });
      return;
    }
    if (parsed.type === "openExternal" && parsed.url) {
      /*
        作品ページを**開くだけ**（設計書6.68.5）。中身は読みにいかない。
        台帳は作者が手で直せるファイルなので、開く直前にも http/https で
        あることを確かめる（`javascript:` を踏ませない）。
      */
      if (!isOpenableWorkUrl(parsed.url)) return;
      // 投稿サイト・Narou.fun なら、Chrome でないとき初回だけ案内してから開く。
      // 公募の要項など、ヘルパーと関わりの無いリンクは案内を出さずに開く（`openSiteLink`）
      await openSiteLink(parsed.url);
      return;
    }
    if (parsed.type === COMMON_GOALS_MESSAGE) {
      // 1日・1か月の目標（全作品共通）を決める（作者の指摘、2026-09-23）。
      // 決めたら、この画面の「あと何字」を出し直す
      if (await editCommonWritingGoals()) {
        panel.webview.postMessage({
          type: "stats",
          data: await buildStatsPanelData(work, deviceId),
        });
        await offerCelebration(panel, work);
      }
      return;
    }
    if (parsed.type === "ready") {
      // HTMLを流し込んだ直後は受け手がまだ居ない。
      // WebView側から準備完了を知らせてもらってから送る
      panel.webview.postMessage({
        type: "stats",
        data: await buildStatsPanelData(work, deviceId),
      });
      // 閉じている間に届いた目標は、開いたこのときに一度だけ祝う
      await offerCelebration(panel, work);
      await offerRankCelebration(panel, work);
      return;
    }
    if (parsed.type === "open" && parsed.filePath) {
      /*
        **本文は原稿エディタで開く**（作者の実機報告、2026-09-05）。

        ここは「話ごとの文字数」の行なので、届く `filePath` は必ず本文である。
        `openInDefaultEditor` は `.txt` の関連付け（テキストエディター）に
        従うため、同じファイルなのに作品一覧から開いたときだけ原稿エディタ、
        統計から開くと素のエディタ、と入口で画面が変わっていた。

        `views/workTree.ts` の話の行と**同じコマンド・同じ入口ID**を使う。
        向きの既定（脚本だけ縦書き）も `manuscriptViewTypeFor` が持っている
        ので、ここで決め直さない。

        **その話が既に開いていれば、そのタブを前に出す**（6.25.11）。入口と
        「パネルの隣」は、タブが無いときの既定である。
      */
      await openManuscriptFile(
        parsed.filePath,
        // 向きは種類で決まる（設計書6.109。台本だけ縦書き）
        manuscriptViewTypeFor(await readWorkKind(work), await isNoteArticleFile(work, parsed.filePath)),
        // 統計を見ながら本文を開くので、パネルの隣に出す（従来どおり）
        { viewColumn: vscode.ViewColumn.Beside }
      );
    }
  });
}

/** 開いているパネルがあれば内容を作り直す */
export async function refreshWritingStatsPanel(
  work: WorkEntry,
  deviceId: string
): Promise<void> {
  const panel = openPanels.get(work.id);
  if (!panel) return;
  panel.webview.postMessage({
    type: "stats",
    data: await buildStatsPanelData(work, deviceId),
  });
  // 保存で目標に届いた瞬間、開いていればその場で祝う（設計書6.3.8）
  await offerCelebration(panel, work);
  await offerRankCelebration(panel, work);
}

/** 統計を組み直して送る（なろうAPIの欄を押したあと） */
async function postStats(
  panel: vscode.WebviewPanel,
  work: WorkEntry,
  deviceId: string,
  override: StatsOverride = {}
): Promise<void> {
  panel.webview.postMessage({ type: "stats", data: await buildStatsPanelData(work, deviceId, override) });
}

/**
 * 保管庫の書き込みが遅れて消え、当て直したとき（`setVerifiedStateReporter` の `onRepaired`。
 * extension.ts がつなぐ）。**なろうAPIの同意の鍵なら**、開いている執筆統計をすべて組み直す
 * （0.141.1）。消えていた間に「同意なし」で描いていても、当て直した同意で描き戻す。
 * ほかの鍵では組み直さない（統計に関わらない当て直しのたびに全部を組み直さない）
 */
export async function refreshWritingStatsAfterRepair(key: string): Promise<void> {
  if (key !== NAROU_API_CONSENT_KEY) return;
  for (const [id, panel] of openPanels) {
    const target = openTargets.get(id);
    if (!target) continue;
    try {
      await postStats(panel, target.work, target.deviceId);
    } catch (error) {
      // 組み直せなくても、ほかのパネルは続ける（閉じかけのパネルへ送って投げることがある）
      useLogFile(target.work.folderPath);
      logFailure("保管庫の当て直しのあと執筆統計を組み直す", {
        作品: target.work.title,
        内容: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/**
 * まだ見せていない順位のお祝いを送る（作者の指示 2026-11-02）。**見えているときだけ**
 * （執筆の目標の祝いと同じ）。見せ終えたかは画面から `celebrated` で返してもらう
 */
async function offerRankCelebration(panel: vscode.WebviewPanel, work: WorkEntry): Promise<void> {
  if (!panel.visible || !panelMemento) return;
  try {
    const ledger = await new PostingStore(work).load();
    const payload = pendingRankCelebration(panelMemento, work, ledger);
    if (payload) await panel.webview.postMessage({ type: "celebrate", payload });
  } catch (error) {
    // 台帳が読めなければ祝わないだけ（読めないことは統計の画面が言う）
    logRankCelebrationFailure(work, error);
  }
}

/**
 * 台帳を保存し終えたとき（`onPostingSaved`）、その作品の統計が開いていれば順位のお祝いを
 * その場で上げる。閉じていれば、次に開いたとき1回だけ上がる
 */
export async function offerRankCelebrationIfOpen(work: WorkEntry): Promise<void> {
  const panel = openPanels.get(work.id);
  if (panel) await offerRankCelebration(panel, work);
}

/**
 * 開いている執筆統計をすべて作り直す。
 *
 * **数え方（純／総）を変えたときに呼ぶ**（J1）。作品一覧と下の帯は
 * その場で描き直るので、統計だけ古い数え方のまま残ると、変えた直後に
 * 画面どうしの数字が食い違う。
 */
export async function refreshOpenWritingStatsPanels(
  works: readonly WorkEntry[],
  deviceId: string
): Promise<void> {
  for (const work of works) {
    if (openPanels.has(work.id)) await refreshWritingStatsPanel(work, deviceId);
  }
}

async function buildStatsPanelData(work: WorkEntry, deviceId: string, override: StatsOverride = {}) {
  const scanned = await scanWork(work);
  const sets = await new WritingStatsStore(work, deviceId).loadAll();
  const days = mergeDailyStats(sets);

  const today = statsDayKey(new Date(), boundaryHour());
  const start = weekStart();
  const month = monthKey(today);
  const summary = summarize(days, today);
  const monthTotal = sumRange(days, `${month}-01`, `${month}-31`);
  const monthProgress = progressAgainstGoal(monthTotal.net, monthlyGoal());

  const granularities: StatsGranularity[] = [
    "daily",
    "weekly",
    "monthly",
    "yearly",
  ];
  const buckets = Object.fromEntries(
    granularities.map((granularity) => [
      granularity,
      aggregate(days, granularity, { today, weekStart: start }),
    ])
  );

  const goals = await readWorkGoalsOrEmpty(work);
  // 種類の目安（設計書6.109.7）。原稿エディタ・作品一覧と同じ部品で出す
  const kind = await kindOrUndefined(work);
  const table = buildEpisodeCountTable(scanned.episodes, {
    format: await readWorkFormat(work),
    perEpisodeGoal: goals.perEpisodeChars,
    kind,
    texts: await episodeTextsFor(kind, scanned.episodes),
    memoMarkers: await readMemoMarkers(work),
    // **作品一覧・下の帯と同じ数え方**（J1、作者の裁定 2026-09-26）。
    // 純で固定していたため、総文字数を選んでいる作者には画面ごとに
    // 違う数字が出ていた。日次・週次の執筆量は純で固定のまま（countSettings.ts）
    countMode: currentCountMode(),
  });
  const contest = buildContestProgress(goals, scanned.stats.totals.net, today);
  const siteRecords = await readSiteRecords(work);

  return {
    title: `${work.title} の執筆統計`,
    buckets,
    // 「今」に当たる棒を色分けするために、粒度ごとの現在のキーを渡す
    currentBucketKey: {
      daily: today,
      weekly: weekStartKey(today, start),
      monthly: month,
      yearly: yearKey(today),
    },
    goal: { daily: dailyGoal(), monthly: monthlyGoal() },
    today: { key: today, progress: summary.todayProgress },
    month: {
      key: month,
      progress: monthProgress,
      paceNeeded: dailyPaceNeeded(monthProgress.remaining, today),
      activeDays: monthTotal.activeDays,
    },
    streak: summary.streak,
    devices: deviceTotals(sets).map((device) => ({
      label: device.deviceId,
      net: device.net,
      activeDays: device.activeDays,
    })),
    devicesTitle: "環境ごとの内訳",
    devicesColumn: "環境",
    totals: {
      net: scanned.stats.totals.net,
      // **総文字数と段落数も渡す**（設計書6.56.4）。「作品の文字数を表示」を
      // 畳んだので、あちらでしか見られなかった2つをここで見せる
      gross: scanned.stats.totals.gross,
      paragraphs: scanned.stats.totals.paragraphs,
      pages: toManuscriptPages(scanned.stats.totals.manuscriptLines),
      files: scanned.stats.fileCount,
      // 種類の目安の短い形（小説では null。画面は何も足さない）
      measure: table.summary.totalMeasureShort,
    },
    episodes: table,
    // サイトごとの作品情報と順位の履歴（設計書6.68.5）。
    // **1件も無ければ空の配列**で渡し、画面は節ごと出さない。
    // 読めなかったときは理由を添える（黙って消さない。0.33.9）
    siteRecords: siteRecords.records,
    siteRecordsError: siteRecords.error,
    // サイトのタブ（「カクヨムの反応」など。配信されているサイトだけ。なろうは最後尾。2026-11-01）
    readerSites: siteRecords.sites,
    /*
      なろうAPIによる作品情報取得の欄（作者の指示 2026-11-02）。なろうに載っている作品だけ。
      保管庫がつながっていない（パネルを開く前の組み直し）ときは出さない
    */
    narouApi: panelMemento
      ? withNarouOverride(narouApiPanelState(panelMemento, siteRecords.ledger, isWebRuntime()), override)
      : null,
    // 連載中／完結の印と食い違いの知らせ（「概要」に控えめに出す。2026-11-01）
    workFacts: siteRecords.workFacts,
    // 達成の印（設計書6.3.8）。どの目標をいつ達成したかを残す
    achievements: await achievementRowsFor(work),
    // 1日・1か月の目標の最長の連続（2以上のときだけ。作者の裁定 2026-09-23）
    achievementStreaks: streakSummaryFor(),
    // 締切のある作品では、いちばん上に「あと何日・あと何字」を出す。
    // 数字だけでは間に合うか判断できないので、文にして添える
    contest: contest
      ? {
          headline: describeContestProgress(contest),
          name: contest.contest.name,
          // 押すと拡張機能側で開く（openExternal）。http・https でなければ出さない
          url:
            contest.contest.url && isOpenableWorkUrl(contest.contest.url)
              ? contest.contest.url
              : null,
          // 公募の一覧から入れた応募先は、いつの情報かを添える（募集は書き換わる。6.3.6.1）
          asOf: contest.contest.imported ? asOfLabel(contest.contest.imported.importedAt) : null,
          deadline: contest.contest.deadline,
          daysLeft: contest.daysLeft,
          overdue: contest.overdue,
          overMax: contest.overMax,
          written: contest.written,
          targetChars: contest.targetChars,
          remainingChars: contest.remainingChars,
          neededPerDay: contest.neededPerDay,
        }
      : null,
    notice:
      days.length === 0
        ? "まだ記録がありません。本文を保存すると、前回からの差がその日の執筆量になります" +
          "（最初の保存は基準を作るだけで数えません）。"
        : "記録は本文を保存したときに増えます。ファイルの追加・削除や競合の解消は、" +
          "書いた量ではないので数えません。",
  };
}

/** 作品の種類。**読めなければ目安を出さないだけ**で、パネルは開く */
async function kindOrUndefined(work: WorkEntry): Promise<WorkKindKey | undefined> {
  try {
    return await readWorkKind(work);
  } catch {
    return undefined;
  }
}

/**
 * 話の本文（設計書6.109.7）。**漫画の原作と歌詞のときだけ読む。**
 *
 * ページ・コマ・連は中身を見ないと数えられない（走査は字数しか持って
 * いない）。それ以外の種類は字数から出せるので、読みを増やさない——
 * 小説の作品でパネルを開くたびに全話を読み直すことになる。
 *
 * 読めなかった話は入れない（その話の目安は出ず、合計も出さない。
 * 読めた分だけの合計は、実際より少なく見える）。競合のある話も読まない。
 */
async function episodeTextsFor(
  kind: WorkKindKey | undefined,
  episodes: readonly EpisodeFile[]
): Promise<Map<string, string> | undefined> {
  if (kind !== "manga" && kind !== "lyrics") return undefined;
  const texts = new Map<string, string>();
  await Promise.all(
    episodes
      .filter((episode) => !episode.hasConflictMarkers)
      .map(async (episode) => {
        try {
          texts.set(episode.filePath, (await readTextFile(episode.filePath)).text);
        } catch {
          // 読めない話は目安を出さないだけ（字数の一覧はそのまま出す）
        }
      })
  );
  return texts;
}

/** 「読者の反応」（旧「サイトの記録」）の読み込み結果。読めなかったときは理由を持つ */
export interface SiteRecordsResult {
  records: PostingSiteRecord[];
  /**
   * 作品としての連載の状態・食い違い・サイト間のタグの差（作者の指示 2026-11-01）。
   * 台帳を読めなかったときは null（画面は「概要」の行を出さない）
   */
  workFacts: WorkPostingFacts | null;
  /** 執筆統計に出すサイトのタブ（`readerSiteTabs`）。読めなかったときは空 */
  sites: ReaderSiteTab[];
  /** 読めなかった理由。読めていれば null（画面はこの行を出さない） */
  error: string | null;
  /** 読めた台帳（なろうAPIの欄が Nコードを見る）。読めなかったときは null */
  ledger: PostingLedger | null;
}

/**
 * 投稿状態の台帳から「サイトの記録」を読む（設計書6.68.5）。
 *
 * **読めなくても執筆量パネルは開く。** ここは添え物なので、台帳が壊れて
 * いるからといって文字数のグラフまで見られなくなるのは筋が悪い。
 *
 * **ただし黙って消さない**（0.33.9のレビュー）。以前はログへ残すだけだった
 * ので、作者からは「サイトの記録」が理由も分からず消えたようにしか見え
 * なかった。理由は画面へ1行だけ出す（通知は出さない——パネルを開くたびに
 * 同じ知らせが出ると、直すまで邪魔になる）。**エクスポートしてあるのは
 * 試験から呼ぶため**で、呼ぶのはこのファイルの中だけである。
 */
export async function readSiteRecords(
  work: WorkEntry
): Promise<SiteRecordsResult> {
  try {
    const ledger = await new PostingStore(work).load();
    const records = buildPostingSiteRecords(ledger);
    return {
      records,
      workFacts: buildWorkPostingFacts(ledger),
      sites: readerSiteTabs(ledger, records),
      error: null,
      ledger,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    // **記録の直前に書き先を向ける**（0.43.3 と同じ）
    useLogFile(work.folderPath);
    logFailure("執筆統計のサイトの記録の読み込み", {
      作品: work.title,
      内容: detail,
    });
    return { records: [], workFacts: null, sites: [], error: detail, ledger: null };
  }
}

/** 確かめ済みの同意を、読み直した欄の状態へ当てる（`StatsOverride`） */
function withNarouOverride(
  state: ReturnType<typeof narouApiPanelState>,
  override: StatsOverride
): ReturnType<typeof narouApiPanelState> {
  if (!state || override.narouAgreed === undefined) return state;
  const agreed = override.narouAgreed;
  return {
    ...state,
    // 同意できたなら開いてある（開く前は同意できない決まり）
    opened: state.opened || agreed,
    agreed,
    agreedAt: agreed ? state.agreedAt : null,
  };
}
