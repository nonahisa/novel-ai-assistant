import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import type { WorkEntry } from "../models/types";
import {
  knownPostingSites,
  latestReaderStats,
  parseReaderStatsEpisode,
  parseReaderStatsValue,
  postingSiteInfo,
  readerStatsMetricsFor,
  siteProfile,
  validateReaderStatsEpisode,
  validateReaderStatsValue,
  validateReaderStatsPeriodKey,
  withReaderStats,
  type PostingLedger,
  type PostingSiteId,
  type ReaderStatsMetrics,
  type ReaderStatsPeriod,
  type ReaderStatsScope,
} from "../models/posting";
import { PostingStore, PostingStoreError } from "../core/postingStore";
import {
  applyReaderStatsEnvelope,
  applyReaderStatsRankings,
  matchReaderStatsEnvelope,
  parseReaderStatsPaste,
  readerStatsSourceLabel,
  type ReaderStatsApplied,
  type ReaderStatsBundle,
  type ReaderStatsEnvelope,
  type ReaderStatsRanking,
} from "../core/readerStatsEnvelope";
import {
  readerStatsBundleItemLabel,
  readerStatsBundleNotice,
  readerStatsRankingLabel,
  routeReaderStatsBundleItem,
  routeReaderStatsRanking,
  type ReaderStatsBundleFailure,
  type ReaderStatsBundleWorkOutcome,
} from "../core/readerStatsHelperLink";
// 管理画面のURLを組むのは core（画面を出さずに確かめられるようにする）
import { readerStatsPageUrl } from "../core/postingSiteUrls";
import { HELPER_DOWNLOAD_URL } from "../core/postingEnvelope";
import { formatReaderStatsMetrics } from "../core/postingSiteRecords";
import { readerSiteTabLabel } from "../core/readerSiteTabNames";
import { askText, cancelItem, isCancelItem } from "../views/dialogs";
import { logFailure, logStep, useLogFile } from "../core/logger";
import { whenNoticePicked } from "../views/notify";
import { configurePostingSites } from "./postingKit";
import { openSiteLink } from "./openSiteLink";
import {
  groupPendingRegistrations,
  isDeclinedReaderStatsId,
  showNoticeWithRegister,
  type ReaderStatsRegisterOptions,
} from "./readerStatsRegister";
import { messageOf } from "../core/errorMessage";
import { ownWorkCandidates, ownWorkLabel } from "../core/unregisteredOwnWorks";

/**
 * 読者の反応を台帳へ入れる2つの入口（設計書6.79.7）。
 *
 * ## サイトへは触りにいかない
 *
 * 投稿キット（6.68.1）と同じ線の内側にある。ここが読むのは
 * **クリップボード**と**作者が打った数字**だけで、アクセス解析のページを
 * 機械で開くことも、HTTPを発することもしない。
 *
 * 貼り込み係（ブラウザ拡張）が読むのは、**作者が自分で開いた自分の管理画面**を
 * ボタン1回ぶんだけである（6.79.7 の「読む側の枠」）。母艦はその結果を封筒として受ける。
 *
 * ## 手入力の口を必ず残す
 *
 * なろう・pixiv・ハーメルン・noteは規約の判断から**読み取りに対応しない**
 * （なろうの数は、作者が開いた分析サイト Narou.fun の頁からなら封筒で受ける。
 * 断っているのは、なろう本体を機械で読むことである。残課題 B11）。
 * 手入力があれば、対応しないサイトでも記録は残せる——「対応していないから
 * 何もできない」を作らないための口である。
 *
 * ## 台帳は追記だけ
 *
 * 書き込むのは `設定/投稿状態.json` の `readerStats` だけで、原稿にも
 * 設定資料にも触らない。畳まない（同じ日に2回読めば2件）。
 */

export interface ReaderStatsResult {
  /** 台帳を書き換えたか。呼ぶ側が執筆量パネルを作り直すのに使う */
  changed: boolean;
  /**
   * 書き換えた作品（まとめて渡された分を取り込んだときだけ入る）。
   * 選んだ作品とは限らない——振り分けた先の執筆量パネルを作り直すのに使う
   */
  changedWorks?: readonly WorkEntry[];
}

const UNCHANGED: ReaderStatsResult = { changed: false };

/** 取り込みの呼び方の違い（設計書6.79.7。ヘルパーから呼ばれたとき） */
export interface ImportReaderStatsOptions {
  /**
   * **確かめ済みのクリップボードの中身。** 渡されたらクリップボードを
   * 読み直さない——ヘルパーからの呼び出し（`readerStatsHelperLink.ts`）は、
   * 作品を選んでもらう前に中身を確かめている。選んでいる間に作者が別の
   * ものをコピーしても、**訊いたときのデータ**を取り込む。
   */
  clipboardText?: string;
  /**
   * 知らせに作品名を添える。**作者が作品を選ばずに走ったとき**（ヘルパー
   * から呼ばれて作品が1つに決まったとき）は、どの作品へ入ったかが画面の
   * どこにも出ていない。
   */
  announceWork?: boolean;
  /**
   * 登録した作品ぜんぶ。**まとめて渡された読者の反応**（ヘルパー 0.9.0）を
   * 貼り付けたとき、作品ごとに振り分ける先になる。渡さなければ選んだ作品だけ。
   */
  works?: readonly WorkEntry[];
  /**
   * まとめて渡された分に、どの作品も登録していない作品IDがあったとき、
   * その場で作品に登録する道（［作品に登録する］）を出すための置き場と後始末
   * （作者の裁定 2026-10-11）。渡さなければ、これまでどおり断るだけ
   */
  register?: ReaderStatsRegisterOptions;
  /** 束のうち作品の決まらなかった画面を渡す（`ImportReaderStatsBundleOptions.noteOwnWorks`） */
  noteOwnWorks?: (envelopes: readonly ReaderStatsEnvelope[]) => Promise<void>;
  /** 束のうち作品の決まらなかった順位を渡す（`ImportReaderStatsBundleOptions.noteOwnRankings`） */
  noteOwnRankings?: NoteOwnRankings;
}

/**
 * 作品の決まらなかった順位を「未登録の自分の作品」の控えへ渡す口（2026-11-02）。
 * 順位には覚えた理由（`ownedVia`）が無いので、同じ束の画面と、枠の覚えを見て決める。
 * @returns 控えた順位（控えなかったものは呼ぶ側が記録に残して捨てる）
 */
export type NoteOwnRankings = (
  rankings: readonly ReaderStatsRanking[],
  envelopes: readonly ReaderStatsEnvelope[]
) => Promise<readonly ReaderStatsRanking[]>;

/** 束の取り込みの呼び方の違い */
export interface ImportReaderStatsBundleOptions {
  /** 登録の無い作品IDを、その場で登録する道を出す（`ImportReaderStatsOptions.register`） */
  register?: ReaderStatsRegisterOptions;
  /** 知らせの頭に置く1文（その場で登録したあとの取り込みで「登録しました」を添える） */
  lead?: string;
  /**
   * どの作品の台帳の作品IDにも当たらなかった画面を渡す（作者の指示 2026-11-01）。
   * 本人しか開けない画面で読んだ作品を「未登録の自分の作品」として覚える。
   * ヘルパーからの受け口は束を渡す前に自分で覚えるので、作者が貼り付けたときだけ渡す
   */
  noteOwnWorks?: (envelopes: readonly ReaderStatsEnvelope[]) => Promise<void>;
  /**
   * どの作品の台帳の作品IDにも当たらなかった順位を渡す（2026-11-02）。
   * 本人しか開けない画面で読んだ作品の順位なら控え、登録したら取り込む。
   * **画面の覚え（`noteOwnWorks`）のあとに呼ぶ**——同じ束で覚えた作品の順位も控えに入るように
   */
  noteOwnRankings?: NoteOwnRankings;
  /**
   * 知らせを出さない（同じ文は操作の記録に残す）。バックアップからの登録の途中で、
   * 控えておいた読者の反応を取り込むときだけ立てる——登録の知らせが取り込んだ画面の数を
   * 言うので、知らせを2つ重ねない（2026-11-01。設計書6.99.8）
   */
  silent?: boolean;
}

/**
 * クリップボードの封筒から取り込む（設計書6.79.7）。
 *
 * **読めなければ、何も書かずに理由を言う。** 押したのに何も起きない、を
 * 作らない——とくに「このサイトは読み取りに対応していない」は仕様であって
 * 故障ではないので、そう言わないと伝わらない。
 */
export async function importReaderStats(
  work: WorkEntry,
  options: ImportReaderStatsOptions = {}
): Promise<ReaderStatsResult> {
  const store = new PostingStore(work);
  let ledger = await load(store, work);
  if (!ledger) return UNCHANGED;
  const say = (message: string): string =>
    options.announceWork ? `「${work.title}」：${message}` : message;

  let parsed = parseReaderStatsPaste(
    options.clipboardText ?? (await vscode.env.clipboard.readText())
  );

  /*
    **封筒が入っていないときだけ、管理画面への道を出す**（作者の要望、
    2026-09-22。「該当ページのリンクを開かせるってできないんでしょうか？」）。

    ほかの断り方（版違い・読み取りに対応しないサイト）は、管理画面を開いても
    直らない——そこでボタンを出すと、押した先で手詰まりになる。

    **封筒が入っていれば2択は出さない。** もうコピーしてある作者に、
    ここで1手増やす理由が無い。
  */
  const page = parsed.ok ? undefined : adminPage(ledger);
  if (!parsed.ok && parsed.kind === "notEnvelope" && page) {
    const answer = await askAdminPage(work, page);
    if (answer === "cancel") return UNCHANGED;
    if (answer === "open") {
      await openAdminPage(page);
      return UNCHANGED;
    }
    if (answer === "helper") {
      await openHelperDownload();
      return UNCHANGED;
    }
    // **もう一度クリップボードを読む。** 2択を出している間に貼り込み係で
    // コピーしてきていることがある（そのときに読み直さないと、押しても
    // 何も起きないのと同じになる）
    parsed = parseReaderStatsPaste(await vscode.env.clipboard.readText());
    /*
      **台帳も読み直す**（0.81.4。実機、教科書チート_確認用 2026-09-22）。
      2択は焦点が外れても閉じないので、作者がブラウザでヘルパーを押している
      間に、ヘルパーの合図（URI）や VS Code へ戻ったときの取り込みが**先に
      同じ台帳へ書く**。2択の前に読んだ台帳のまま積むと、保存の照合で
      「外部で変更」と止まっていた（守りは正しいが、作者には理由が見えない）。
      読み直せば、先に取り込まれた分は「すでに取り込んだ数と同じ」になる
    */
    const reloaded = await load(store, work);
    if (!reloaded) return UNCHANGED;
    ledger = reloaded;
  }

  if (!parsed.ok) {
    // 封筒が無いままなら、断りの文言に管理画面とヘルパーの入手先への道を添える。
    // **入手先は管理画面を組めないときも出す**——ヘルパーが無ければ、
    // 案内の「読者の反応をコピー」を押す場所がそもそも無い。
    // 版違いなどほかの断りには出さない（入れても直らない）
    if (parsed.kind === "notEnvelope") {
      const buttons = page
        ? [openAdminLabel(page), HELPER_INSTALL_LABEL]
        : [HELPER_INSTALL_LABEL];
      /*
        **ボタンが押されるのを待たずに戻る**（残課題9。`views/notify.ts` の
        `whenNoticePicked`）。ボタン付きの知らせは、閉じられるまで返事が来ない
        ——通知センターへ沈んだだけでは来ない。待ったままだと「読者の反応を
        取り込む」が動いたままになり、押し直すと「いま動いています」の知らせが
        もう1つ出て、この断りを上へ押しやる（2026-09-23 ノートPCの (d)）
      */
      whenNoticePicked(
        vscode.window.showWarningMessage(parsed.reason, ...buttons),
        async (answer) => {
          if (answer === HELPER_INSTALL_LABEL) await openHelperDownload();
          else if (answer && page) await openAdminPage(page);
        },
        { label: "読者の反応の取り込み", workFolder: work.folderPath }
      );
    } else {
      void vscode.window.showWarningMessage(parsed.reason);
    }
    return UNCHANGED;
  }

  /*
    **まとめて渡された分（ヘルパー 0.9.0 の「まとめて渡す」）なら、作品ごとに振り分ける。**
    選んだ作品だけに入れると、ほかの作品の画面は取り込めないまま捨てられる
    ——作者は1回貼り付ければ済むと思っている。振り分けの先は登録した作品ぜんぶ
    （呼ぶ側が渡さなければ、選んだ作品だけ）。
  */
  if (parsed.kind === "bundle") {
    const works = options.works ?? [work];
    return importReaderStatsBundle(
      parsed.bundle,
      works.some((entry) => entry.id === work.id) ? works : [work, ...works],
      {
        register: options.register,
        ...(options.noteOwnWorks ? { noteOwnWorks: options.noteOwnWorks } : {}),
        ...(options.noteOwnRankings ? { noteOwnRankings: options.noteOwnRankings } : {}),
      }
    );
  }

  // **取り違えを止めるのが、書き込む前の最後の関所**（6.79.7の2）。
  // 別の作品の管理画面を開いたまま押すことは現実に起きる
  const mismatch = matchReaderStatsEnvelope(parsed.envelope, ledger);
  if (mismatch) {
    void vscode.window.showWarningMessage(say(mismatch));
    return UNCHANGED;
  }

  const info = postingSiteInfo(parsed.envelope.site);
  const sourceLabel = readerStatsSourceLabel(parsed.envelope.source);
  /*
    **同じ数の繰り返しは積まない**（残課題 B11 の続き、作者の裁定「同じ表を2度
    取り込んでも二重に積まない」）。Narou.fun の日ごとの表もカクヨムの日ごとの
    PV も直近30日なので、毎日取り込むと29日ぶんが前の回と重なる（見分けは
    サイトで分けず `repeatsReaderStats` の1か所）。どれを積まなかったかは件数で
    言う（黙って減らさない）。

    積み方は core の `applyReaderStatsEnvelope` の1か所——まとめて渡された分
    （`importReaderStatsBundle`）も同じところを通る。記録の組み方（メモの書き方を
    含む）も core が持つ。自動取り込みの「もう取り込んだか」の見分けと同じ記録を見るため。
  */
  let applied: ReaderStatsApplied;
  try {
    applied = applyReaderStatsEnvelope(ledger, parsed.envelope);
  } catch (error) {
    // 封筒の検証を通っていれば来ないが、黙って落とさない
    await report("読者の反応の取り込み", work, error);
    return UNCHANGED;
  }
  const { ledger: next, added, repeated, factsChanged } = applied;
  // タグ・連載の状態を書き換えたときは、そう言う（黙って書き換えない。2026-11-01）
  const factsNote = factsChanged ? "（タグ・連載の状態も記録しました）" : "";

  if (added === 0 && !factsChanged) {
    // 何も書かない（保存もしない）。押したのに何も起きない、にならないよう理由を言う
    announceResult(
      work,
      say(
        `${info.label} の読者の反応は、すでに取り込んだ数と同じでした（${repeated}件）。` +
          "投稿の記録は変えていません。"
      )
    );
    return UNCHANGED;
  }

  if (!(await save(store, work, next, "読者の反応の取り込み"))) return UNCHANGED;

  if (added === 0) {
    // 数は同じで、タグか連載の状態だけが変わった
    announceResult(
      work,
      say(
        `${info.label} の読者の反応は、すでに取り込んだ数と同じでした（${repeated}件）。` +
          "タグ・連載の状態の変化を記録しました。" +
          `執筆統計の「${readerSiteTabLabel(info.id)}」で確認できます。`
      )
    );
    return { changed: true };
  }

  announceResult(
    work,
    say(
      `${info.label} の読者の反応を ${added}件 取り込みました${factsNote}` +
        (sourceLabel ? `（${sourceLabel}から）` : "") +
        (repeated > 0
          ? `（${repeated}件は、取り込み済みの数と同じだったので積んでいません）`
          : "") +
        `。執筆統計の「${readerSiteTabLabel(info.id)}」で履歴を確認できます。`
    )
  );
  return { changed: true };
}

/**
 * まとめて渡された読者の反応（束）を、作品ごとに振り分けて取り込む
 * （作者の依頼 2026-09-23。ヘルパー 0.9.0 の「まとめて渡す」）。
 *
 * ## 1件のときと同じ道を通す
 *
 * 1件ずつ、1件の封筒と同じ関所（`matchReaderStatsEnvelope`。Narou.fun の
 * Nコードの照合を含む）で行き先を決め、同じ積み方（`applyReaderStatsEnvelope`。
 * 二重に積まない）で積む。足したのは**振り分け**と**知らせのまとめ方**だけである。
 *
 * ## 作品が決まらない画面は訊かずに外す
 *
 * 台帳の作品IDで1つに決まる画面だけを取り込む（`routeReaderStatsBundleItem`）。
 * 決まらない画面は「取り込めなかったもの」に理由を添えて残し、**残りは止めない**。
 * 画面ごとに作品を選ばせると、まとめて渡した意味が無くなる。
 *
 * ## 作品ごとに1回だけ書く
 *
 * 同じ作品の画面は**溜めた順に同じ台帳へ**積み、最後に1回保存する。作品管理と
 * アクセス数のように話ごと・日ごとの数が重なる2画面も、あとの画面の重なった行は
 * 前の画面の行を見て止まる（1件ずつ順に取り込んだのと同じ結果）。1つの作品の
 * 保存に失敗しても、ほかの作品の取り込みは止めない。
 */
export async function importReaderStatsBundle(
  bundle: ReaderStatsBundle,
  works: readonly WorkEntry[],
  options: ImportReaderStatsBundleOptions = {}
): Promise<ReaderStatsResult> {
  const register = options.register;
  // 各作品の投稿状態を読む。**読めない作品は振り分けの先から外す**（直さずに止める）
  const loaded: { work: WorkEntry; store: PostingStore; ledger: PostingLedger }[] = [];
  const unreadable: WorkEntry[] = [];
  for (const work of works) {
    const store = new PostingStore(work);
    try {
      loaded.push({ work, store, ledger: await store.load() });
    } catch (error) {
      unreadable.push(work);
      logBundleFailure(`${work.title} の投稿状態を読めませんでした`, error, work);
    }
  }
  const candidates = loaded.map((entry) => ({ id: entry.work.id, ledger: entry.ledger }));

  const failures: ReaderStatsBundleFailure[] = [];
  /*
    どの作品も登録していない作品IDの画面（作者の裁定 2026-10-11）。登録の道を
    出せるときは、知らせに［作品に登録する］を付けて、押されたらその場で取り込む。
    「登録しない」と決めたIDの画面は取り込めなかったものに数えず、ボタンも出さない
    （作者が自分で貼り付けたときだけは出す。覚えを取り消す道）
  */
  const unregistered: ReaderStatsEnvelope[] = [];
  const declined: string[] = [];
  /*
    「登録しない」と決めた作品IDのうち、本人しか開けない画面で読んだもの（2026-11-01）。
    こちらは「未登録の自分の作品」の枠に載る（覚えは「登録しない」を見ない）ので、
    知らせは断りでなく次の一手を言う
  */
  const framed: string[] = [];
  let declinedElsewhere = 0;
  /** 読めない作品のものかもしれず、行き先を決めなかった画面があるか */
  let undecided = false;
  // どの作品の作品IDにも当たらなかった画面（未登録の自分の作品を覚えるため。2026-11-01）
  const unrouted: ReaderStatsEnvelope[] = [];
  // 作品ごとの画面。**束に最初に出てきた順**（Map は入れた順を保つ）で、中は溜めた順
  const groups = new Map<string, ReaderStatsEnvelope[]>();
  for (const item of bundle.items) {
    if (!item.result.ok) {
      failures.push({
        label: `${item.position}件目`,
        reason: item.result.reason,
        fixByWorkId: false,
      });
      continue;
    }
    const envelope = item.result.envelope;
    const route = routeReaderStatsBundleItem(envelope, candidates);
    if (route.kind === "none") {
      /*
        **読めない作品があれば「見つからない」とも「登録する」とも言わない**（2026-12-24）。その作品のもの
        かもしれず、登録の道を出すと、同じ作品IDを別の作品に付けさせる。未登録の枠にも載せない
      */
      if (route.registrable && unreadable.length > 0) {
        undecided = true;
        failures.push({
          label: readerStatsBundleItemLabel(envelope),
          reason: "どの作品のものか決められませんでした（投稿状態を読み込めない作品があります）。",
          fixByWorkId: false,
        });
        continue;
      }
      if (route.registrable) unrouted.push(envelope);
      if (register && route.registrable && envelope.workId) {
        if (
          !register.manual &&
          isDeclinedReaderStatsId(register.memory, envelope.site, envelope.workId)
        ) {
          declined.push(readerStatsBundleItemLabel(envelope));
          if (ownWorkCandidates([envelope]).length > 0) {
            const label = ownWorkLabel({ title: envelope.title, workId: envelope.workId });
            if (!framed.includes(label)) framed.push(label);
          } else {
            declinedElsewhere++;
          }
          continue;
        }
        unregistered.push(envelope);
      }
      failures.push({
        label: readerStatsBundleItemLabel(envelope),
        reason: route.reason,
        fixByWorkId: true,
      });
      continue;
    }
    groups.set(route.id, [...(groups.get(route.id) ?? []), envelope]);
  }
  /*
    順位（2026-11-02。ヘルパー 0.19.0）。**画面と同じ関所で作品を決める**
    （`routeReaderStatsRanking`。台帳の作品IDで1つに決まるものだけ）。読めなかった1件・
    決まらなかった1件は記録に残して捨てる（決まらない順位は、未登録の自分の作品なら控える）
  */
  const rankingGroups = new Map<string, ReaderStatsRanking[]>();
  const unroutedRankings: ReaderStatsRanking[] = [];
  const droppedRankings: string[] = [];
  for (const item of bundle.rankings ?? []) {
    if (!item.result.ok) {
      droppedRankings.push(`順位の${item.position}件目：${item.result.reason}`);
      continue;
    }
    const ranking = item.result.ranking;
    const route = routeReaderStatsRanking(ranking, candidates);
    if (route.kind === "none") {
      if (route.registrable && unreadable.length === 0) {
        unroutedRankings.push(ranking);
      } else {
        droppedRankings.push(`${readerStatsRankingLabel(ranking)}：${route.reason}`);
      }
      continue;
    }
    rankingGroups.set(route.id, [...(rankingGroups.get(route.id) ?? []), ranking]);
    // 順位だけの作品も、保存の回に入れる（画面の無い作品は groups に居ない）
    if (!groups.has(route.id)) groups.set(route.id, []);
  }

  /*
    投稿状態を読めなかった作品は、振り分けの先に入っていない。その作品の画面は
    「作品が見つかりません」で落ちているかもしれないので、**そちらの失敗があるとき
    だけ**読めなかった作品の名前も並べる（関係の無いときは知らせを長くしない）。
  */
  if (unreadable.length > 0 && (undecided || failures.some((failure) => failure.fixByWorkId))) {
    for (const work of unreadable) {
      failures.push({
        label: `「${work.title}」`,
        reason: "投稿状態を読み込めなかったため、取り込み先に入れられませんでした（出力パネルに記録しました）。",
        fixByWorkId: false,
      });
    }
  }

  const outcomes: ReaderStatsBundleWorkOutcome[] = [];
  const changedWorks: WorkEntry[] = [];
  for (const [id, envelopes] of groups) {
    const entry = loaded.find((candidate) => candidate.work.id === id);
    if (!entry) continue; // 振り分けの先は読めた作品からしか選ばないので来ない
    let ledger = entry.ledger;
    let added = 0;
    let repeated = 0;
    let screens = 0;
    // タグ・連載の状態だけが変わった画面も保存する（数が同じでも。2026-11-01）
    let factsChanged = false;
    for (const envelope of envelopes) {
      try {
        const applied = applyReaderStatsEnvelope(ledger, envelope);
        ledger = applied.ledger;
        added += applied.added;
        repeated += applied.repeated;
        factsChanged = factsChanged || applied.factsChanged;
        screens++;
      } catch (error) {
        // 封筒の検証を通っていれば来ないが、1画面の失敗で残りを止めない
        logBundleFailure(`${entry.work.title} への取り込み`, error, entry.work);
        failures.push({
          label: readerStatsBundleItemLabel(envelope),
          reason: `記録にできませんでした（${messageOf(error)}）。`,
          fixByWorkId: false,
        });
      }
    }
    // 順位は画面のあとに積む（同じ作品の台帳へ。同じ鍵は積まない）
    const rankingsHere = rankingGroups.get(id) ?? [];
    const rankApplied = applyReaderStatsRankings(ledger, rankingsHere);
    ledger = rankApplied.ledger;
    const ranks = rankApplied.added;
    const ranksRepeated = rankApplied.repeated;
    if (screens === 0 && rankingsHere.length === 0) continue;
    if (added > 0 || factsChanged || ranks > 0) {
      try {
        await entry.store.save(ledger);
      } catch (error) {
        logBundleFailure(`${entry.work.title} の投稿状態の保存`, error, entry.work);
        failures.push({
          label:
            screens > 0
              ? `「${entry.work.title}」の${screens}画面${ranks > 0 ? `と順位${ranks}件` : ""}`
              : `「${entry.work.title}」の順位${ranks}件`,
          reason: `保存できませんでした（${messageOf(error)}）。`,
          fixByWorkId: false,
        });
        continue;
      }
      changedWorks.push(entry.work);
    }
    outcomes.push({
      title: entry.work.title,
      screens,
      added,
      repeated,
      ...(factsChanged ? { factsChanged } : {}),
      ...(rankingsHere.length > 0 ? { ranks, ranksRepeated } : {}),
    });
  }

  // 取り込めなかったものは**全部を記録に残す**（知らせには先頭の数件しか並べない）
  if (failures.length > 0) {
    useLogFile(undefined);
    logFailure("まとめて渡された読者の反応のうち、取り込めなかったもの", {
      件数: failures.length,
      内訳: failures.map((failure) => `${failure.label}：${failure.reason}`).join("\n"),
    });
  }
  if (declined.length > 0) {
    useLogFile(undefined);
    logStep(`登録しないことにした作品IDの分は取り込みませんでした：${declined.join(" ／ ")}`);
  }

  if (unrouted.length > 0 && options.noteOwnWorks) {
    // 覚えるのに失敗しても、取り込みの知らせは止めない（覚える側が記録に残す）
    await options.noteOwnWorks(unrouted);
  }

  // 作品の決まらなかった順位：未登録の自分の作品のものは控え、残りは記録に残して捨てる
  let ranksHeld = 0;
  if (unroutedRankings.length > 0) {
    const okEnvelopes = bundle.items.flatMap((item) => (item.result.ok ? [item.result.envelope] : []));
    let held: readonly ReaderStatsRanking[] = [];
    if (options.noteOwnRankings) {
      try {
        held = await options.noteOwnRankings(unroutedRankings, okEnvelopes);
      } catch (error) {
        // 控えられなくても、取り込みの知らせは止めない
        useLogFile(undefined);
        logFailure("未登録の自分の作品の順位を控える", { 詳細: messageOf(error) });
      }
    }
    ranksHeld = held.length;
    for (const ranking of unroutedRankings) {
      if (held.includes(ranking)) continue;
      droppedRankings.push(
        `${readerStatsRankingLabel(ranking)}：この作品IDを登録した作品が見つかりませんでした。`
      );
    }
  }
  if (droppedRankings.length > 0) {
    useLogFile(undefined);
    logFailure("まとめて渡された順位のうち、取り込めなかったもの", {
      件数: droppedRankings.length,
      内訳: droppedRankings.join("\n"),
    });
  }

  const pending = groupPendingRegistrations(unregistered);
  const notice = readerStatsBundleNotice({
    works: outcomes,
    failures,
    declined,
    // 枠に載らない画面が1つでも混じれば、これまでどおりの断りの文にする
    framed: declinedElsewhere === 0 ? framed : [],
    registerOffered: pending.length > 0,
    lead: options.lead,
    ...(bundle.items.length === 0 ? { rankingsOnly: true } : {}),
    ...(droppedRankings.length > 0 ? { ranksUnrouted: droppedRankings.length } : {}),
    ...(ranksHeld > 0 ? { ranksHeld } : {}),
  });
  // 知らせが画面から外れても読み返せるよう、同じ文を操作ログにも残す
  // （`announceResult` と同じ理由。束は作品をまたぐので、書き先は保管庫）
  useLogFile(undefined);
  logStep(notice.message);
  if (options.silent) {
    // 呼んだ側が自分の知らせで結果を言う（記録には上で残した）
  } else if (register && pending.length > 0) {
    // ボタンの答えは待たない（押されたら後から登録して取り込む）
    showNoticeWithRegister(
      notice.level,
      notice.message,
      pending,
      works,
      register,
      importReaderStatsBundle
    );
  } else if (notice.level === "warning") {
    void vscode.window.showWarningMessage(notice.message);
  } else {
    void vscode.window.showInformationMessage(notice.message);
  }
  return { changed: changedWorks.length > 0, changedWorks };
}

/**
 * 取り込みの結果を知らせる。**同じ文を操作ログにも残す**（残課題9）。
 *
 * 右下の知らせ（トースト）は、ボタンが付いていても時間がたつと通知
 * センターへ沈み、あとから来た知らせに押されて画面を外れる。拡張機能の
 * 側から「消えない知らせ」は作れない（モーダルにすると、毎日の取り込みの
 * たびに手が止まる）。**何件取り込んだかは、あとで確かめたくなる数字**
 * なので、画面から外れても操作ログで読み返せるようにしておく。
 *
 * 知らせそのものは1つだけ出す——取り込みの道で続けて知らせを重ねない。
 */
function announceResult(work: WorkEntry, message: string): void {
  // **記録の直前に書き先を向ける**（0.43.3 と同じ）
  useLogFile(work.folderPath);
  logStep(message);
  void vscode.window.showInformationMessage(message);
}

/** 束の取り込みの失敗を記録する（知らせは最後に1つにまとめるので、ここでは出さない） */
function logBundleFailure(what: string, error: unknown, work: WorkEntry): void {
  // **記録の直前に書き先を向ける**（0.43.3 と同じ）
  useLogFile(work.folderPath);
  logFailure(what, {
    作品: work.title,
    種類: error instanceof PostingStoreError ? error.kind : "unknown",
    内容: messageOf(error),
  });
}

/** 開ける管理画面。**どのサイトのものかを一緒に持つ**（文言に出すため） */
interface AdminPage {
  label: string;
  url: string;
}

/**
 * 台帳から、開ける管理画面を1つ選ぶ（設計書6.79.7）。
 *
 * 見るのは**登録した投稿先だけではない**（`knownPostingSites`）。ZIPから
 * 取り込んだ作品は `siteProfiles` にしか印が無い。
 *
 * **組めるサイトが無ければ undefined。** そのときはボタンを出さない——
 * 押した先が存在しないページになるくらいなら、ボタンが無いほうがよい。
 */
function adminPage(ledger: PostingLedger): AdminPage | undefined {
  for (const site of knownPostingSites(ledger)) {
    const url = readerStatsPageUrl(
      site,
      siteProfile(ledger, site),
      ledger.sites.find((entry) => entry.site === site)?.newEpisodeUrl
    );
    if (url) return { label: postingSiteInfo(site).label, url };
  }
  return undefined;
}

/**
 * 管理画面を開くボタンの文言。
 *
 * **「Chrome」と書かない。** 開くのは `openExternal`＝**作者の既定の
 * ブラウザ**であって、こちらがブラウザを選ぶわけではない（決め打ちで
 * サービス名を書かない、という線は実装ルール5と同じ）。
 * 例外は、開くブラウザが Chrome でないと分かったときの初回の案内だけ
 * （`openSiteLink`。作者の依頼 2026-10-12）——ヘルパーが Chrome の拡張機能なので、
 * そこでは名前を出さないと何をすればよいか伝わらない。
 */
function openAdminLabel(page: AdminPage): string {
  return `${page.label}の管理画面をブラウザで開く`;
}

/**
 * 「管理画面を開く」か「クリップボードから取り込む」かを訊く。
 * ヘルパーをまだ入れていない作者のために、入手先を開く道も並べる（0.76.7）。
 *
 * **封筒が入っていなかったときだけ出る。** 入っていれば黙って取り込む
 * （もうコピーしてある作者に、1手増やす理由が無い）。
 */
async function askAdminPage(
  work: WorkEntry,
  page: AdminPage
): Promise<"open" | "clipboard" | "helper" | "cancel"> {
  const picked = await showQuickPickKeepingFocus(
    [
      {
        label: `$(link-external) ${openAdminLabel(page)}`,
        detail:
          "統合小説執筆環境ヘルパーの「読者の反応をコピー」を押してから、もう一度ここへ戻ってください",
        open: true,
      },
      {
        label: "$(clippy) クリップボードから取り込む",
        detail: "もうコピーしてある場合はこちら",
        open: false,
      },
      {
        label: `$(cloud-download) ${HELPER_INSTALL_LABEL}`,
        detail: "まだ入れていない場合はこちら。入手先（GitHub）をブラウザで開きます",
        helper: true,
      },
      // 出口を目に見える形で置く（`views/dialogs.ts`。Esc を知らない作者にも）
      cancelItem("取り込まずに終わる"),
    ],
    {
      // **一覧から選ぶ画面だと、題にも書く**（placeHolder は打つと消える）
      title: `${work.title} の読者の反応（一覧から選びます）`,
      placeHolder:
        "クリップボードに、ヘルパーでコピーした読者の反応が入っていません。どうしますか",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked)) return "cancel";
  if ("helper" in picked) return "helper";
  if (!("open" in picked)) return "cancel";
  return picked.open ? "open" : "clipboard";
}

/**
 * 管理画面を開く。**開くだけで、読みにはいかない**（6.68.1の線の内側）。
 *
 * 数字を拾うのは貼り込み係（ブラウザ拡張）であり、母艦はその結果を封筒で
 * 受けるだけである。ここからHTTPは発しない。
 */
async function openAdminPage(page: AdminPage): Promise<void> {
  // `Uri.parse` を使う——`paths.toUri()` は手元のファイル用で、
  // ここで開くのは http(s) のURLである（実装ルール7の対象外）
  // Chrome でなければ初回だけ案内してから開く（`openSiteLink`）
  await openSiteLink(page.url);
}

/**
 * ヘルパーを入れる道の文言（0.76.7。作者の依頼、2026-09-23）。
 * 2択の画面と断りの知らせで同じ言葉を使う（押した答えをこの文字列で見分ける）
 */
const HELPER_INSTALL_LABEL = "ヘルパーを入れる";

/**
 * ヘルパーの入手先を開く。**開くだけ**で、入れるのは作者がブラウザで行う。
 * URL は `core/postingEnvelope.ts` の1か所が持つ。
 */
async function openHelperDownload(): Promise<void> {
  // http(s) のURLなので `Uri.parse`（`openAdminPage` と同じ。実装ルール7の対象外）
  await vscode.env.openExternal(vscode.Uri.parse(HELPER_DOWNLOAD_URL));
}

/**
 * 手で入力して記録する（設計書6.79.7）。
 *
 * 訊く順は「サイト → 範囲 → 粒度 → 数値」。**空欄は飛ばせる**——サイトに
 * よって読める数字が違い、全部を埋めさせると使えない画面になる。
 * 読み取った日時は打ち込んだ時刻を入れる（サイトが集計した時刻ではない）。
 */
export async function recordReaderStats(
  work: WorkEntry
): Promise<ReaderStatsResult> {
  const store = new PostingStore(work);
  const ledger = await load(store, work);
  if (!ledger) return UNCHANGED;

  /*
    **どのサイトに載っているかが1つも分からなければ、そこへ誘導する**
    （「ランキングを記録」と同じ入口の作り）。どのサイトの数字かを
    訊いても答えようがないので、選択画面すら出さない。

    見るのは投稿先の登録だけではない（0.69.9。`knownPostingSites`）。
    ZIPから取り込んだ作品は `siteProfiles` にしか印が無く、ここで
    断っていると**取り込んだ直後は手入力すらできなかった。**
  */
  const sites = knownPostingSites(ledger);
  if (sites.length === 0) {
    const answer = await vscode.window.showWarningMessage(
      `${work.title} には投稿サイトが登録されていません。` +
        "「投稿サイト設定」でサイトを登録すると、そのサイトの反応を記録できます。",
      "投稿サイト設定"
    );
    if (answer === "投稿サイト設定") {
      const result = await configurePostingSites(work);
      return { changed: result.changed };
    }
    return UNCHANGED;
  }

  const site = await askSite(work, ledger, sites);
  if (!site) return UNCHANGED;
  const info = postingSiteInfo(site);

  const scope = await askScope(info.label);
  if (!scope) return UNCHANGED;

  let episode: number | undefined;
  if (scope === "episode") {
    const text = await askText({
      title: `${info.label} の何話の数字ですか`,
      prompt: "話番号を数字で入れてください（第3話なら 3）",
      placeHolder: "3",
      ignoreFocusOut: true,
      // **話番号は数値とは別の読み方をする**（0.33.9）。数値は「1,234」と
      // 打たれるので区切りを落とすが、話番号でそれをすると「1,2」が12話になる
      validateInput: (value) => validateReaderStatsEpisode(value) ?? undefined,
    });
    if (text === undefined) return UNCHANGED;
    const parsed = parseReaderStatsEpisode(text);
    // 入力欄で断っているので、ここへ来るのは画面の作りが変わったときだけ
    if (parsed === null) return UNCHANGED;
    episode = parsed;
  }

  const period = await askPeriod(info.label);
  if (period === undefined) return UNCHANGED;

  let periodKey: string | undefined;
  if (period !== null) {
    const text = await askText({
      title: `${info.label} の${PERIOD_LABELS[period]}の期間`,
      prompt: `どの${PERIOD_LABELS[period]}の数字ですか`,
      // 今日の値を入れておく。ふつうは「いま見ている期間」を打つ
      value: todayPeriodKey(period),
      ignoreFocusOut: true,
      validateInput: (value) =>
        validateReaderStatsPeriodKey(period, value) ?? undefined,
    });
    if (text === undefined) return UNCHANGED;
    periodKey = text.trim();
  }

  // **数値の段のEscは「入力おわり」**（0.33.11）。取りやめの出口は、
  // ここより前の3つの選択画面にある（`askSite`・`askScope`・`askPeriod`）
  const metrics = await askMetrics(site);

  if (Object.keys(metrics).length === 0) {
    void vscode.window.showInformationMessage(
      "数値が1つも入らなかったため、記録しませんでした。" +
        "分かる数字だけで構いません。いずれかにご記入ください。"
    );
    return UNCHANGED;
  }

  const next = withReaderStats(ledger, {
    site,
    readAt: new Date().toISOString(),
    scope,
    ...(episode === undefined ? {} : { episode }),
    ...(period === null ? {} : { period, periodKey }),
    metrics,
    source: "manual",
  });
  if (!(await save(store, work, next, "読者の反応の手入力"))) return UNCHANGED;

  void vscode.window.showInformationMessage(
    `${info.label} の読者の反応を記録しました（${formatReaderStatsMetrics(metrics)}）。` +
      `執筆統計の「${readerSiteTabLabel(info.id)}」で履歴を確認できます。`
  );
  return { changed: true };
}

/** どのサイトの数字か。**載っていると分かっているサイトの中から選ぶ** */
async function askSite(
  work: WorkEntry,
  ledger: PostingLedger,
  sites: readonly PostingSiteId[]
): Promise<PostingSiteId | undefined> {
  const picked = await showQuickPickKeepingFocus(
    [
      ...sites.map((site) => {
        const info = postingSiteInfo(site);
        const latest = latestReaderStats(ledger, site);
        return {
          label: info.label,
          // 前回の値を添える。「前より増えたか」がこの操作の関心である
          description: latest
            ? `前回 ${formatReaderStatsMetrics(latest.metrics)}`
            : "記録はまだありません",
          site,
        };
      }),
      cancelItem(),
    ],
    {
      title: `${work.title} の読者の反応を記録`,
      placeHolder: "どのサイトの数字ですか",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked) || !("site" in picked)) return undefined;
  return picked.site;
}

/** 作品全体の数字か、1話ぶんか */
async function askScope(
  siteLabel: string
): Promise<ReaderStatsScope | undefined> {
  const picked = await showQuickPickKeepingFocus(
    [
      {
        label: "作品全体",
        detail: "作品のページや解析画面に出ている、作品ぜんぶの数字",
        scope: "work" as const,
      },
      {
        label: "話を指定する",
        detail: "1話分の数字（話ごとの解析画面）",
        scope: "episode" as const,
      },
      cancelItem(),
    ],
    {
      title: `${siteLabel} のどの範囲の数字ですか`,
      placeHolder: "作品全体か、1話分か",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked) || !("scope" in picked)) return undefined;
  return picked.scope;
}

/** 粒度の呼び名（画面と入力欄で同じ言葉を使う） */
const PERIOD_LABELS: Record<Exclude<ReaderStatsPeriod, "total">, string> = {
  day: "日",
  month: "月",
  year: "年",
};

/**
 * 解析の粒度を訊く。
 *
 * `null` は「その時点の値」（粒度を持たない）。**`undefined` は取りやめ**で、
 * 2つを同じ値で表すと、取りやめが「時点の値」として記録されてしまう。
 */
async function askPeriod(
  siteLabel: string
): Promise<Exclude<ReaderStatsPeriod, "total"> | null | undefined> {
  const picked = await showQuickPickKeepingFocus(
    [
      {
        label: "その時点の値",
        detail: "画面に出ている数字をそのまま（累計のPVやブックマークなど）",
        period: null,
      },
      { label: "日別", detail: "その日の分の数字", period: "day" as const },
      { label: "月別", detail: "その月の分の数字", period: "month" as const },
      { label: "年別", detail: "その年の分の数字", period: "year" as const },
      cancelItem(),
    ],
    {
      title: `${siteLabel} の数字の粒度`,
      placeHolder: "いつの数字ですか",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked) || !("period" in picked)) return undefined;
  return picked.period;
}

/**
 * 数値を順に訊く。**空欄は飛ばせる。**
 *
 * **訊く順と項目は `readerStatsMetricsFor(site)` が決める**（0.69.9）。
 * 共通の7つのあとに、そのサイト固有の指標が続く——なろうなら評価者数・
 * 評価ポイント・評価平均である。**サイトごとの表はここに写さない**
 * （写しを作ると、片方だけ増えて欄が消える）。
 *
 * **Escは「入力おわり」として扱う**（0.33.11のレビュー）。何問もあって読めるのは
 * 2つか3つ、というのが普通なので、残りをEscで抜けるのは自然な操作である。
 * ここで捨てると、**打った値が黙って消える**——取りやめの出口は、この前の
 * 3つの選択画面（サイト・範囲・粒度）の「取りやめる」にある。順位のメモの
 * Escを「メモ無し」として扱うのと同じ判断である。
 *
 * @returns 入れてもらった数値。1つも入らなければ空（呼ぶ側が知らせる）
 */
async function askMetrics(site: PostingSiteId): Promise<ReaderStatsMetrics> {
  const siteLabel = postingSiteInfo(site).label;
  const metrics: ReaderStatsMetrics = {};
  for (const info of readerStatsMetricsFor(site)) {
    const text = await askText({
      title: `${siteLabel} の${info.label}`,
      prompt:
        `${info.label}の数を入れてください` +
        "（そのサイトに無い項目や、読み取れなかった項目は空のままで構いません。" +
        "Escを押すと、ここまでの値で記録します）",
      placeHolder: info.example,
      ignoreFocusOut: true,
      validateInput: (value) =>
        validateReaderStatsValue(value, info) ?? undefined,
    });
    if (text === undefined) break;
    const value = parseReaderStatsValue(text, info);
    // 空欄は「読めなかった」。0で埋めると、次に読んだとき減ったように見える
    if (value !== null) metrics[info.key] = value;
  }
  return metrics;
}

/** 今日の期間（入力欄の初期値）。**手元の時計の日付で作る** */
function todayPeriodKey(
  period: Exclude<ReaderStatsPeriod, "total">
): string {
  const now = new Date();
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  if (period === "year") return year;
  if (period === "month") return `${year}-${month}`;
  return `${year}-${month}-${day}`;
}

async function load(
  store: PostingStore,
  work: WorkEntry
): Promise<PostingLedger | undefined> {
  try {
    return await store.load();
  } catch (error) {
    await report("投稿状態の読み込み", work, error);
    return undefined;
  }
}

async function save(
  store: PostingStore,
  work: WorkEntry,
  ledger: PostingLedger,
  /** 何の保存か。**ログに残す**（`postingKit.ts` の `save` と同じ。0.81.4） */
  purpose: string
): Promise<boolean> {
  try {
    await store.save(ledger);
    return true;
  } catch (error) {
    await report("投稿状態の保存", work, error, purpose);
    return false;
  }
}

/** 失敗はログに残してから知らせる（原因にたどり着けるようにする） */
async function report(
  what: string,
  work: WorkEntry,
  error: unknown,
  purpose?: string
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  // **記録の直前に書き先を向ける**（0.43.3 と同じ）
  useLogFile(work.folderPath);
  logFailure(what, {
    作品: work.title,
    保存しようとしたもの: purpose,
    種類: error instanceof PostingStoreError ? error.kind : "unknown",
    読み込んだ時刻:
      error instanceof PostingStoreError ? error.loadedAt : undefined,
    内容: message,
  });
  await vscode.window.showErrorMessage(message);
}
