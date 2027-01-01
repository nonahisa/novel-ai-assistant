import { confirmAiOf } from "../core/confirmMemory";
import { readMemoMarkers } from "../core/memoMarkerStore";
import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import type { WorkAnnounceConfig, WorkEntry } from "../models/types";
import {
  CONFIG_SCHEMA_VERSION,
  DEFAULT_MANUSCRIPT_DIR,
  DEFAULT_SETTINGS_DIR,
} from "../models/types";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import { confirmProviderReachable } from "./aiConnectivity";
import { paidCostLines } from "../core/paidUsageNotice";

import {
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
} from "../ai/outputLimit";
import { scanWork } from "../core/scanner";
import { loadEpisodeBodies, type EpisodeBody } from "../core/episodeBodies";
import { readWorkFormat } from "../core/workFormatStore";
import type { WorkFormatKey } from "../core/workFormat";
import { SynopsisStore } from "../core/synopsisStore";
import { AnnouncementHistory } from "../core/announcementHistory";
import {
  announceEpisodeLabel,
  ANNOUNCEMENT_COPY_LABELS,
  buildAnnouncementMarkdown,
  composeXPost,
  describeConflictedEpisodes,
  findAnnounceTarget,
  orderAnnounceEpisodes,
  parseAnnounceResponse,
  remainingCopyChoices,
  URL_PLACEHOLDER,
  validateAnnouncement,
  xPostWithUrl,
  xWeightedLength,
  type AnnouncementCopyKind,
  type AnnounceTarget,
} from "../core/announcement";
import { workListUrl, X_SHARE_LABEL, xIntentUrl } from "../core/snsShare";
import { isOpenableWorkUrl } from "../core/postingSiteRecords";
import { authorOnlyPageNotice } from "../core/postingSiteUrls";
import { announceWorkUrlDraft } from "../core/announceConfig";
import { PostingStore } from "../core/postingStore";
import {
  POSTING_SITES,
  postingSiteInfo,
  siteProfile,
  type PostingSiteId,
} from "../models/posting";
import { readWorkConfig, updateWorkConfig } from "../core/workRegistry";
import {
  ANNOUNCE_SCHEMA,
  ANNOUNCE_SYSTEM_PROMPT,
  BODY_TRUNCATED_MARK,
  buildAnnouncePrompt,
} from "../prompts/announce";
import {
  describeChunkSettings,
  readChunkSettings,
  resolveModelInfoOrWarn,
} from "./chunkSettings";
import { readSynopsisDoc } from "./generateBlurb";
import { withCancellableProgress } from "../views/progress";
import { reportAIError } from "./reportAIError";
import { openGeneratedMarkdown } from "../views/openDocument";
import {
  logFailure,
  logStep,
  responseExcerptForLog,
  useLogFile,
} from "../core/logger";
import { askText, cancelItem, isCancelItem } from "../views/dialogs";
import { confirmRun, warnWithLog } from "../views/notify";
import {
  publicityReaderNotice,
  type PublicityReader,
} from "../core/publicityReader";
import { loadPublicityReader } from "./publicityReader";
import { localAiDestinationNotice } from "./localAiDestination";

/**
 * 更新告知文（P-30、設計書6.41）。
 *
 * 話を公開したときの告知を、X用・活動報告用・後書き用の3種つくる。
 *
 * **投稿サイトへは書き込まない。** 作るのは文章だけで、貼るのは作者である。
 * **設定資料にも書き込まない**——読者に見せる文章に正解は無いので、
 * 紹介文（P-06）と同じく見せてコピーさせるだけにしてある。
 */

export async function generateAnnouncement(
  work: WorkEntry,
  registry: AIRegistry,
  /** もう決まっている話（投稿の案内から来たとき）。無ければ選ばせる */
  target?: AnnounceTarget
): Promise<void> {
  useLogFile(work.folderPath);
  const resolved = await ensureConfigured(registry, "generate");
  if (!resolved) return;

  // **設定が無いまま作らせない。** ハッシュタグとURLは告知のたびに要るもので、
  // 後から気づいて貼り直すくらいなら、最初の一度だけ訊いたほうが早い。
  // 空のまま進んでもよい（URLは目印のまま残る）
  const announce = await ensureAnnounceConfig(work);
  if (!announce) return;

  const picked = await pickEpisode(work, target);
  if (!picked) return;

  const material = await collectMaterial(work, picked.episode, picked.format);

  // **繋がるかを、費用の確認より先に確かめる**（設計書6.51）。
  // 繋がらないと分かっているのに料金の話をしても意味がない。
  // 話を選ばずに抜けた回（上で return する）はAIを呼ばないので、ここに置く。
  // このあとの `resolveModelInfo` も、止まったままでは申告値を取れず
  // 既定の8192へ落ちてしまう——本文が黙って短く切られる。
  // モデル名を渡すのは、LM Studioをこの場から起こしたときの読み込みに要るため
  if (
    !(await confirmProviderReachable(
      resolved.provider,
      "更新告知文の作成",
      resolved.model
    ))
  ) {
    return;
  }

  const costNotice = resolved.provider.isPaid
    ? `\n${paidCostLines(resolved.provider.displayName, 1).join("\n")}`
    : "";
  const confirmed = await confirmRun(
    `更新告知文を作ります（AIの呼び出しは1回）。\nモデル: ${resolved.model}${localAiDestinationNotice(resolved.provider.id)}${costNotice}`,
    "実行",
    // どの作品かを確認画面に出す（ノートPCの実機、2026-09-23）
    { remember: { id: "ai.run.generateAnnouncement", ai: confirmAiOf(resolved.provider, resolved.model) }, work }
  );
  if (!confirmed) return;

  // **本文を空にしてプロンプトを組み、その字数を固定費とする**（設計書6.27.10）。
  // 紹介文・前の話のあらすじ・前に出した告知は作品が育つほど伸びる。
  // 固定の字数で本文を切ると、伸びた分だけ本文の後半が黙って捨てられる
  const overheadChars =
    ANNOUNCE_SYSTEM_PROMPT.length +
    buildAnnouncePrompt({ ...material.prompt, bodyExcerpt: "" }).length;
  // **黙って8,192へ落とさない**（設計書6.64）。取れないまま進むと本文の
  // 切り出しが実際より短くなる。手順は5機能と同じ共通の1か所に寄せる
  const info = await resolveModelInfoOrWarn({
    registry,
    feature: "generate",
    provider: resolved.provider,
    model: resolved.model,
    actionLabel: "更新告知文の生成",
  });
  if (!info) return;
  // **応答の見込みに実測を使う**（設計書6.65.16の2）
  const outputTuning = { providerId: resolved.provider.id, model: resolved.model };
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    outputTuning.providerId,
    outputTuning.model,
    "announce"
  );
  // **場所の確保（上）と、実際に送る上限（下）は別物である**（設計書6.77の
  // 第2段）。上を上限として送ると、測っていないモデルでは上限が設定値の
  // 半分になり、長い応答が途中で切れる
  const sendOutputTokens = resolveOutputTokensForSend(
    outputTuning.providerId,
    outputTuning.model,
    "announce"
  );
  const chunkSettings = readChunkSettings(
    info.contextWindow,
    {
      overheadChars,
      outputTokens: plannedOutputTokens,
    },
    outputTuning
  );
  const budgetChars = chunkSettings.chunk.chars;

  // **頭から詰める。** 告知が示すのは今回の話の「入口」なので、
  // 足りないときに削るのは末尾でよい。切ったことはAIへも伝える
  const truncated = material.body.length > budgetChars;
  const bodyExcerpt = truncated
    ? `${material.body.slice(0, budgetChars)}\n${BODY_TRUNCATED_MARK}`
    : material.body;

  // **何を根拠に何字で切ったかを残す**（誤字脱字・推敲・矛盾・伏線と同じ形）。
  // 残さないと、告知が話の前半しか見ていない理由を後から追えない
  logStep(
    `更新告知のチャンク: ${describeChunkSettings(chunkSettings)}` +
      `／本文 ${material.body.length}字（${
        truncated ? `${budgetChars}字で切った` : "全文を送る"
      }）`
  );

  const response = await withCancellableProgress(
    "更新告知文を作っています",
    async (_progress, token) => {
      // **中止ボタンをAIまで届かせる。** 受け取らないと、ボタンは出るのに
      // 押しても何も起きない（有料AIでは課金が続く）。0.28.3
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      try {
        return await resolved.provider.generate({
          systemPrompt: ANNOUNCE_SYSTEM_PROMPT,
          userPrompt: buildAnnouncePrompt({ ...material.prompt, bodyExcerpt }),
          model: resolved.model,
          // 読ませる文章なので、抽出より少し揺らす（紹介文と同じ）
          temperature: 0.5,
          maxOutputTokens: sendOutputTokens,
          plannedOutputTokens,
          jsonSchema: ANNOUNCE_SCHEMA as unknown as object,
          disableThinking: true,
          signal: controller.signal,
          meta: { feature: "announce", workFolder: work.folderPath },
        });
      } catch (error) {
        // **関所（`ai/meteredProvider.ts`）で止まった場合もここへ来る。**
        // 再試行の梯子は組まない——1回呼びの機能なので、次の操作を
        // 示して作者に決めてもらうほうが早い
        reportAIError("更新告知文の生成", error);
        return undefined;
      }
    }
  );
  if (!response) return;

  const parsed = parseAnnounceResponse(response.text);
  if (!parsed) {
    logFailure("更新告知文の生成", {
      理由: "応答を読み取れません",
      応答: responseExcerptForLog(response.text),
    });
    void warnWithLog("応答を読み取れませんでした。");
    return;
  }

  const composedX = composeXPost({
    body: parsed.xPost,
    episodeLabel: material.episodeLabel,
    hashtags: announce.hashtags,
    workUrl: announce.workUrl,
  });
  // **注意が出ても切り詰めない。** そのまま見せて作者に判断させる
  const warnings = validateAnnouncement(parsed, composedX, announce.workUrl);

  // **採用したかどうかに関わらず覚える。** 目的は「同じ言い回しを避ける」
  // ことなので、貼らなかった案も次は避ける対象になる
  await new AnnouncementHistory(work).add([parsed.xPost]);

  const markdown = buildAnnouncementMarkdown({
    workTitle: work.title,
    episodeLabel: material.episodeLabel,
    composedX,
    weightedLength: xWeightedLength(composedX),
    activityReport: parsed.activityReport,
    afterword: parsed.afterword,
    spoilerCheck: parsed.spoilerCheck,
    warnings,
    readerNote: publicityReaderNotice(material.prompt.reader),
  });
  await openGeneratedMarkdown("更新告知文", markdown, undefined, { work });

  await offerAnnouncementActions({
    work,
    texts: {
      x: composedX,
      activityReport: parsed.activityReport,
      afterword: parsed.afterword,
    },
    warningCount: warnings.length,
  });
}

/**
 * 結果画面。3種を、作者が閉じるまで何度でもコピーさせる。
 *
 * **1回で終わらせない。** 作者はたいていX用と活動報告用の両方を貼るので、
 * 1つ選んだ時点で通知が消えると、残りは開いた文書から手で拾うことになる。
 *
 * **modal にしない。** 開いた文書を見ながら押せるようにするため。
 * **ここで文章を作り直さない。** AIも呼ばない——コピーとXの投稿画面への
 * 入口を出すだけである（設計書6.79.8）。
 *
 * **export してあるのは、AIを呼ばずに配線を確かめるため**
 * （`test/unit/cross/announcementShare.test.ts`）。
 */
export async function offerAnnouncementActions(input: {
  work: WorkEntry;
  texts: Record<AnnouncementCopyKind, string>;
  warningCount: number;
}): Promise<void> {
  const copied = new Set<AnnouncementCopyKind>();
  let shared = false;

  for (;;) {
    const choices = remainingCopyChoices(copied);
    // **貼り付けは最後に置く。** 並びを変えると、いつもの位置で押している
    // 作者の手が空振りする（通知のボタンは左から順に並ぶ）
    const buttons = [
      ...choices.map((choice) => choice.label),
      ...(shared ? [] : [X_SHARE_LABEL]),
    ];
    if (buttons.length === 0) return; // 全部押した

    const answer = await vscode.window.showInformationMessage(
      copyPromptMessage(copied, input.warningCount),
      ...buttons
    );
    // 閉じられた（Esc・×）。押し続けさせない
    if (answer === undefined) return;

    if (answer === X_SHARE_LABEL) {
      // **取りやめたら選択肢を残す。** URLの入力をEscで抜けただけなので、
      // もう一度押せないと、告知を作り直すところからやり直しになる
      shared = await shareToX(input.work, input.texts.x);
      continue;
    }

    const chosen = choices.find((choice) => choice.label === answer);
    if (!chosen) return;
    await vscode.env.clipboard.writeText(input.texts[chosen.kind]);
    copied.add(chosen.kind);
  }
}

/**
 * Xの投稿画面を開く（設計書6.79.8）。
 *
 * **開くだけで、投稿はしない。** 使うのはXが公式に用意している貼り付け口
 * （Web Intent）で、こちらからHTTPは1本も発しない——投稿画面をブラウザで
 * 開き、**投稿ボタンを押すのは作者**である（6.79.2の一線）。
 *
 * @returns 開いたら true。取りやめたら false（ボタンを残す）
 */
async function shareToX(work: WorkEntry, composedX: string): Promise<boolean> {
  /*
    **URLが既に入っている告知では、訊かない。** 告知の設定（`announce.workUrl`）
    でURLを入れてある作品は、`composeXPost` の時点で末尾がURLになっている。
    そこでサイトを選ばせても、選んだ答えは使いようがない（重ねて足さない）。
  */
  const url = composedX.includes(URL_PLACEHOLDER)
    ? await resolveWorkListUrl(work)
    : "";
  // Esc＝取りやめ。空文字は「URL無しで文だけ貼る」という答えなので分ける
  if (url === undefined) return false;

  /*
    **字数はここで数え直さない**（設計書6.79.8）。Xは長さに関わらずURLを
    23字で数えるが、その検査は `validateAnnouncement`（6.41）が済ませて
    いる。貼り付けの経路にもう1つ数え方を作ると、同じ投稿に2つの基準が
    できて、どちらの警告が正しいのか作者に分からなくなる。
  */
  /*
    **`vscode.Uri.parse` を通さない**（設計書6.79.8）。通すと問い合わせ
    （`?text=…`）が復号され、`xIntentUrl` が `%23` に包んだ「#」も
    `%26` に包んだ「&」も生の記号へ戻る——「#」から先は断片として
    切り離され、「&」から先は別の引数として読まれる。**告知は
    ハッシュタグの行とURLの行が要**なので、投稿欄がそこで切れると
    使いものにならない。

    `openExternal` は**文字列を渡せばそのまま外部へ渡す**（VS Codeで
    知られている作法）。型の上では Uri しか受け取らないので、ここだけ
    型を破る。**この1か所に限る**——ほかの `openExternal` は問い合わせを
    持たないURLなので、`Uri.parse` のままでよい。
  */
  const intentUrl = xIntentUrl(xPostWithUrl(composedX, url));
  await vscode.env.openExternal(intentUrl as unknown as vscode.Uri);

  // **投稿ボタンは作者が押す。** ここを言わないと、拡張機能が勝手に
  // 投稿したと読まれかねない
  void vscode.window.showInformationMessage(
    "Xの投稿画面が開きます。内容を確認して、投稿ボタンはご自身で押してください。"
  );
  return true;
}

/**
 * 告知に載せる、作品の**各話一覧**のURLを決める（設計書6.79.8）。
 *
 * 台帳（投稿状態.json）に登録したサイトのうち、URLを決められるものを
 * 候補にする。**複数あれば選ばせる**——どのサイトへ誘導したいかは、
 * その回の作者の都合であって、こちらには決められない。
 *
 * @returns URL。空文字は「URL無しで文だけ貼る」、`undefined` は取りやめ
 */
async function resolveWorkListUrl(
  work: WorkEntry
): Promise<string | undefined> {
  const candidates = await workListUrlCandidates(work);

  // 1つだけなら訊かない（貼る前に投稿画面で目に入る）
  if (candidates.length === 1) return candidates[0].url;

  if (candidates.length > 1) {
    const picked = await showQuickPickKeepingFocus(
      [
        ...candidates.map((candidate) => ({
          label: postingSiteInfo(candidate.site).label,
          description: candidate.url,
          url: candidate.url,
        })),
        {
          label: "$(edit) 別のURLを入力する",
          detail: "ここにないサイトの作品ページや、まとめページを貼るとき",
          url: null,
        },
        cancelItem(),
      ],
      {
        title: `${work.title} の告知に載せるURL`,
        placeHolder: "どのサイトの作品ページへ誘導しますか",
        ignoreFocusOut: true,
      }
    );
    if (!picked || isCancelItem(picked) || !("url" in picked)) return undefined;
    if (typeof picked.url === "string") return picked.url;
  }

  return askShareUrl();
}

/** 手入力で受ける（自動で決められないサイト・登録が無い作品） */
async function askShareUrl(): Promise<string | undefined> {
  const value = await askText({
    title: "告知に載せる作品ページのURL",
    prompt:
      "作品の各話一覧（作品ページ）のURLを貼ってください。" +
      "空のまま確定すると、URLを付けずに告知文だけを貼ります",
    placeHolder: "https://ncode.syosetu.com/n1234ab/",
    ignoreFocusOut: true,
    // **空は通す**（URL無しで貼るという答え）。形と、作者だけが開ける
    // 投稿・管理の画面でないことを確かめる（2026-10-25、投稿ページが告知に載った）
    validateInput: (input) => {
      if (!input.trim()) return undefined;
      if (!isOpenableWorkUrl(input)) {
        return "http:// か https:// から始まるURLを貼ってください。";
      }
      return authorOnlyPageNotice(input);
    },
  });
  if (value === undefined) return undefined;
  return value.trim();
}

interface WorkListUrlCandidate {
  site: PostingSiteId;
  url: string;
}

/**
 * 台帳から、URLを決められるサイトを並べる。
 *
 * **読めなくても告知を止めない。** 台帳が壊れていても、手入力へ落ちれば
 * 貼り付けはできる（ここで止めると、告知文まで無駄になる）。
 */
async function workListUrlCandidates(
  work: WorkEntry
): Promise<WorkListUrlCandidate[]> {
  let candidates: WorkListUrlCandidate[] = [];
  try {
    const ledger = await new PostingStore(work).load();
    candidates = ledger.sites.flatMap((entry) => {
      const url = workListUrl(entry.site, siteProfile(ledger, entry.site));
      return url ? [{ site: entry.site, url }] : [];
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logFailure("告知に載せるURLの読み取り", { 作品: work.title, 内容: detail });
    return [];
  }

  // 並びは `POSTING_SITES` に揃える（画面ごとに順番が変わらないように）
  return candidates.sort(
    (left, right) =>
      POSTING_SITES.findIndex((info) => info.id === left.site) -
      POSTING_SITES.findIndex((info) => info.id === right.site)
  );
}

/**
 * 通知の文言。**押した種類は文の中で伝える。**
 *
 * ボタンとして残すと押せてしまい、「押したのに効いていない」ように見える
 * （通知は押した記録を持たない）。
 */
function copyPromptMessage(
  copied: ReadonlySet<AnnouncementCopyKind>,
  warningCount: number
): string {
  if (copied.size > 0) {
    const done = [...copied]
      .map((kind) => ANNOUNCEMENT_COPY_LABELS[kind].replace("をコピー", ""))
      .join("・");
    return `${done} をコピーしました。続けてコピーできます`;
  }
  return warningCount > 0
    ? `更新告知文ができました（気になる点が ${warningCount} 件あります）`
    : "更新告知文ができました";
}

/**
 * 告知の設定（ハッシュタグ・URL）を訊いて保存する。
 *
 * メニューからも呼べるし、告知文を作るときに未設定なら先にここへ来る。
 * 取りやめられたら undefined を返す。
 */
export async function configureAnnouncement(
  work: WorkEntry
): Promise<WorkAnnounceConfig | undefined> {
  const config = await readWorkConfig(work);
  const current = config?.announce;

  const hashtagsInput = await askText({
    title: `${work.title} の告知に付けるハッシュタグ`,
    value: current?.hashtags.join(" ") ?? "",
    prompt: "空白で区切って並べます。「#」は省略しても付きます。空のままでも構いません",
    ignoreFocusOut: true,
  });
  // **Esc（undefined）と空文字を分ける。** 空文字は「タグを付けない」
  // という作者の指定で、Esc は「やめる」である
  if (hashtagsInput === undefined) return undefined;

  // 空なら、台帳の作品の番号から組み立てた読者向けの作品ページを下書きに出す
  // （保存してある値は差し替えない。決め方は `announceWorkUrlDraft`）
  const draftUrl = current?.workUrl
    ? current.workUrl
    : announceWorkUrlDraft(
        "",
        (await workListUrlCandidates(work)).map((candidate) => candidate.url)
      );
  const workUrlInput = await askText({
    title: `${work.title} の作品ページのURL`,
    value: draftUrl,
    prompt: "告知の末尾に付けます。空のままなら告知文に目印（{URL}）を残します",
    ignoreFocusOut: true,
    // **作者だけが開ける投稿・管理の画面は通さない**（2026-10-25、投稿ページが
    // 告知に載った）。直す先が分かれば、検査の文に読者向けのURLを出す
    validateInput: (input) => authorOnlyPageNotice(input),
  });
  if (workUrlInput === undefined) return undefined;

  const next: WorkAnnounceConfig = {
    // 形を揃えるのは `parseWorkConfig`。ここで先に整えると規則が2か所になる
    hashtags: hashtagsInput.split(/\s+/u).filter(Boolean),
    workUrl: workUrlInput.trim(),
  };

  try {
    // **他の欄を落とさない・戻さない。** 書く直前に読み直した設定へ `announce` だけを重ねる
    // （2つの窓を待っている間に、同期や別の窓でほかの欄が変わることがある）。
    // 設定ファイルがまだ無い作品もあるので、そのときは既定で作る
    await updateWorkConfig(
      work,
      { announce: next },
      {
        createIfMissing: () => ({
          schemaVersion: CONFIG_SCHEMA_VERSION,
          workTitle: work.title,
          manuscriptDir: DEFAULT_MANUSCRIPT_DIR,
          settingsDir: DEFAULT_SETTINGS_DIR,
          createdAt: work.registeredAt,
        }),
      }
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logFailure("告知の設定の保存", { 詳細: detail });
    vscode.window.showWarningMessage(`告知の設定を保存できませんでした: ${detail}`);
    return undefined;
  }

  // 保存した形（`#` を補ったもの）を返す。画面と保存内容を食い違わせない
  const saved = (await readWorkConfig(work))?.announce;
  return saved ?? next;
}

/** 設定済みならそれを、未設定なら訊いてから返す */
async function ensureAnnounceConfig(
  work: WorkEntry
): Promise<WorkAnnounceConfig | undefined> {
  const existing = (await readWorkConfig(work))?.announce;
  if (existing) return existing;
  return configureAnnouncement(work);
}

interface PickedEpisode {
  episode: EpisodeBody;
  format: WorkFormatKey | undefined;
}

/** どの話の告知を作るか。渡された話が見つかればそれに決め、無ければ選ばせる */
async function pickEpisode(
  work: WorkEntry,
  target?: AnnounceTarget
): Promise<PickedEpisode | undefined> {
  const scan = await scanWork(work, { announce: true });
  if (scan.episodes.length === 0) {
    vscode.window.showWarningMessage("本文ファイルが見つかりません。");
    return undefined;
  }

  // 合本（1ファイルに複数話）も話ごとに分かれて返る経路を通す。
  // シーンメモ（設計書6.40）はここで既に落ちている
  const loaded = await loadEpisodeBodies(scan.episodes, await readMemoMarkers(work));
  if (loaded.bodies.length === 0) {
    vscode.window.showWarningMessage(
      loaded.conflicted.length > 0
        ? "どちらの文を残すか決まっていない箇所があるため、本文を読み込めませんでした。残す文を選んでから実行してください。"
        : "読み込める本文がありません。"
    );
    return undefined;
  }

  const format = await readWorkFormat(work);
  // 投稿したばかりの話は訊き直さない。一覧を出さないので、一覧に出ない話の断りも要らない
  const known = target ? findAnnounceTarget(loaded.bodies, target) : undefined;
  if (known) return { episode: known, format };

  // **黙って消さない**（文言と並びは `core/announcement.ts`）
  const conflictNote = describeConflictedEpisodes(loaded.conflicted);
  if (conflictNote) vscode.window.showWarningMessage(conflictNote);

  const ordered = orderAnnounceEpisodes(loaded.bodies);

  const answer = await showQuickPickKeepingFocus(
    [
      ...ordered.map((episode) => ({
        label: announceEpisodeLabel(episode, format),
        description: `${episode.body.length}字`,
        detail: episode.file.fileName,
        episode,
      })),
      cancelItem(),
    ],
    {
      title: `${work.title} の更新告知`,
      placeHolder: "告知を作る話を選んでください",
      ignoreFocusOut: true,
    }
  );
  if (!answer || isCancelItem(answer) || !("episode" in answer)) {
    return undefined;
  }
  return { episode: answer.episode, format };
}

interface AnnounceMaterial {
  episodeLabel: string;
  /** 切る前の本文。予算は呼び出し側で決める */
  body: string;
  /** 本文以外の材料。固定費の測定と本番で同じものを使う */
  prompt: {
    workTitle: string;
    episodeLabel: string;
    blurb: string;
    previousSynopsis: string;
    pastAnnouncements: string[];
    /** 狙いの読者。無ければ undefined（添えない） */
    reader: PublicityReader | undefined;
  };
}

async function collectMaterial(
  work: WorkEntry,
  episode: EpisodeBody,
  format: WorkFormatKey | undefined
): Promise<AnnounceMaterial> {
  const episodeLabel = announceEpisodeLabel(episode, format);
  const doc = await readSynopsisDoc(work);

  return {
    episodeLabel,
    body: episode.body,
    prompt: {
      workTitle: work.title,
      episodeLabel,
      // 作品全体の雰囲気を合わせるための材料。無ければプロンプト側が印を置く
      blurb: doc.blurb,
      previousSynopsis: await readPreviousSynopsis(work, episode.chapter),
      pastAnnouncements: await new AnnouncementHistory(work).load(),
      // 狙いの読者（設計書6.41.2）。読めなくても止めない（添えないだけ）。
      // 本文の予算は、これを含めたプロンプトの字数から決まる
      reader: await loadPublicityReader(work, "更新告知文"),
    },
  };
}

/**
 * 1つ前の話のあらすじ。無ければ空。
 *
 * 「今回がどこからの続きか」を掴ませるために渡す。**話数が読めない話
 * （日付ファイル等）には前後が無い**ので、想像で近いものを当てない。
 */
async function readPreviousSynopsis(
  work: WorkEntry,
  chapter: number | null
): Promise<string> {
  if (chapter === null) return "";
  try {
    const set = await new SynopsisStore(work).load();
    const previous = set.episodes.find((item) => item.chapter === chapter - 1);
    return previous?.synopsis.trim() ?? "";
  } catch {
    // あらすじが読めなくても告知は作れる。材料が減るだけ
    return "";
  }
}

/**
 * 応答の解析は `core/announcement.ts` へ移した（2026-10-16。MCP の告知文も同じ解析を通す）。
 * 以前からの呼び口（テスト）のために、ここからも出す。
 */
export { parseAnnounceResponse } from "../core/announcement";

