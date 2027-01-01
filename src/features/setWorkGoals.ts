import { keysForHost } from "../core/keyLabels";
import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import type { WorkEntry } from "../models/types";
import { isDateKey, type ContestGoal, type WorkGoals } from "../models/workGoals";
import {
  readWorkGoalsOrEmpty,
  writeWorkGoals,
  WorkGoalsStoreError,
} from "../core/workGoalsStore";
import { readWorkFormat } from "../core/workFormatStore";
import { episodeUnit } from "../core/episodeLabel";
import { asOfLabel } from "../core/contestInbox";
import { isOpenableWorkUrl } from "../core/postingSiteRecords";
import { askText, cancelItem, isCancelItem } from "../views/dialogs";
import { notifyDone } from "../views/notify";
import { useLogFile } from "../core/logger";
import { reportContest } from "./contestGoalReport";
import {
  chooseContestForWork,
  importContestsFromClipboard,
  loadContestInbox,
  type ContestImportDeps,
} from "./contestImport";
import { importContestsFromRss } from "./contestRss";
import { chooseContestByForecast } from "./contestForecast";
import {
  commonGoalsDescription,
  currentCommonGoals,
  editCommonWritingGoals,
} from "./commonWritingGoals";

/**
 * 作品ごとの目標を決める（設計書6.3.6）。
 *
 * VS Codeの設定（`novelai.stats.dailyGoal`）は**登録している全作品で共有**
 * している。短編を1本仕上げるのと大長編を書き続けるのとでは狙いが違うので、
 * 作品ごとの目標をここで持つ。
 *
 * **コンテストの一覧は同梱しない。** 募集は日々変わり、締切も規定も入れ替わる。
 * 古い一覧を抱えるより、**作者が募集要項を見て入れる**ほうが確かである。
 * 探す場所は案内に書く。一覧のページを読んで選ぶこともできる（設計書6.3.6.1。
 * ヘルパーか、ページの文を貼り付けて取り込む）が、読むのは作者が開いたページだけである。
 * ツクリテミライの RSS だけは、**作者が押したときにだけ**取りに行く（設計書6.3.6.2）。
 */

/** 募集を探す場所。同梱する一覧の代わりに、行き先だけを示す */
const CONTEST_DIRECTORIES = [
  { label: "文学賞・公募の一覧", url: "https://creative-story.net/bungakusyou/" },
  {
    label: "投稿サイトのコンテスト一覧",
    url: "https://creative-story.net/202111contest/",
  },
  { label: "小説の公募一覧（ツクリテミライ）", url: "https://tsukuritemirai.com/kobo/novel/" },
];

export interface SetWorkGoalsOptions {
  /** 公募の一覧から選ぶ・貼り付けて取り込む（設計書6.3.6.1）。無ければ出さない */
  readonly contests?: ContestImportDeps;
  /**
   * この端末の名前（執筆量の記録を読む）。渡されていれば「完成予定から公募を選ぶ」
   * （設計書6.3.6.3）を出す
   */
  readonly deviceId?: string;
}

export async function setWorkGoals(
  work: WorkEntry,
  options: SetWorkGoalsOptions = {}
): Promise<void> {
  const goals = await readWorkGoalsOrEmpty(work);
  const contests = options.contests;
  const inboxCount = contests ? loadContestInbox(contests.memory).length : 0;
  const contestUrl =
    goals.contest?.url && isOpenableWorkUrl(goals.contest.url) ? goals.contest.url : null;
  const common = currentCommonGoals();

  const picked = await showQuickPickKeepingFocus(
    [
      {
        label: "$(edit) 1記事あたりの目標文字数",
        description: goals.perEpisodeChars
          ? `いま ${goals.perEpisodeChars.toLocaleString("ja-JP")}字`
          : "未設定",
        detail:
          "1話（1投稿）をどれくらいの長さで書くかの狙いです。" +
          "決めると、文字数一覧の「長い・短い」を平均ではなく目標と比べます。",
        action: "perEpisode" as const,
      },
      {
        label: "$(calendar) 応募先の締切と目標",
        description: goals.contest
          ? `${goals.contest.name}（${goals.contest.deadline}）`
          : "未設定",
        detail: goals.contest?.imported
          ? `${asOfLabel(goals.contest.imported.importedAt)}です。募集は変わることがあるため、` +
            "応募の前に募集要項で確認してください。ここで締切・文字量・日間目標を直せます。"
          : "締切日・作品の文字量・日間目標を入れると、" +
            "執筆統計に「あと何日・あと何字・1日あたり何字」が出ます。",
        action: "contest" as const,
      },
      ...(contestUrl
        ? [
            {
              label: "$(link-external) 応募先の募集要項を開く",
              description: goals.contest?.imported
                ? asOfLabel(goals.contest.imported.importedAt)
                : "",
              detail: contestUrl,
              action: "openContest" as const,
            },
          ]
        : []),
      ...(contests
        ? [
            {
              label: "$(list-unordered) 公募の一覧から応募先を選ぶ",
              description: inboxCount > 0 ? `取り込んだ公募 ${inboxCount}件` : "まだ取り込んでいません",
              detail:
                "統合小説執筆環境ヘルパーか貼り付けで取り込んだ公募から選びます。" +
                "いまの字数に合うもの・締切の近いものが上に並びます。",
              action: "pickContest" as const,
            },
            ...(options.deviceId
              ? [
                  {
                    label: "$(calendar) 完成予定から公募を選ぶ",
                    description: inboxCount > 0 ? "締切に間に合うものを選び出します" : "先に公募を取り込んでください",
                    detail:
                      "直近30日の1日あたりの字数と予定の字数から完成予定日を出し、" +
                      "締切に間に合って締切が近い公募を並べます。",
                    action: "forecastContests" as const,
                  },
                ]
              : []),
            {
              label: "$(rss) 公募を RSS から取り込む",
              description: "ツクリテミライ",
              detail:
                "ツクリテミライの小説の公募一覧（RSS）を、押したときだけ取りに行きます。" +
                "押すと、接続先を確認する画面が表示されます。",
              action: "rssContests" as const,
            },
            {
              label: "$(clippy) 公募の一覧を貼り付けて取り込む",
              description: "ヘルパーを使わないとき",
              detail:
                "ノベルポータル・ツクリテミライの公募の一覧のページで、文章を全部選んでコピー" +
                keysForHost("（Ctrl+A → Ctrl+C）してから押してください。"),
              action: "pasteContests" as const,
            },
          ]
        : []),
      {
        // 応募先の締切は、そのまま公募のスケジュールのマイルストーンになる（設計書6.111.6）
        label: "$(calendar) スケジュールを開く",
        description: goals.contest ? `${goals.contest.name}の締切から逆算` : "",
        detail:
          "締切・発売日・連載開始から段取り（執筆・推敲・見直しなど）を逆算して並べます。" +
          "応募先を入れていれば、公募のスケジュールが出ます。",
        action: "schedule" as const,
      },
      {
        label: "$(target) 1日・1か月の目標（全作品共通）",
        description: commonGoalsDescription(common.daily, common.monthly),
        detail:
          "この作品だけでなく、全作品の合計で数える目標です。" +
          "ステータスバーの「今日 ○/○字」と、目標に届いたときのお祝いに使います。",
        action: "commonGoals" as const,
      },
      ...(goals.contest
        ? [
            {
              label: "$(trash) 応募先の情報を消す",
              description: goals.contest.name,
              detail: "締切の表示をやめます。書いたものは消えません。",
              action: "clearContest" as const,
            },
          ]
        : []),
      // **一覧の中に出口を置く。** Escを知らない作者にも見える
      { ...cancelItem(), action: "cancel" as const },
    ],
    {
      title: `「${work.title}」の目標`,
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked)) return;

  if (picked.action === "perEpisode") {
    const updated = await editPerEpisode(work, goals);
    if (updated) await save(work, updated);
    return;
  }
  if (picked.action === "clearContest") {
    await save(work, { ...goals, contest: null });
    // 済んだ記録も、この作品のログへ（直前に触った作品へ流さない。0.81.4）
    useLogFile(work.folderPath);
    notifyDone("応募先の情報を消しました。");
    return;
  }
  if (picked.action === "openContest") {
    if (contestUrl) await vscode.env.openExternal(vscode.Uri.parse(contestUrl));
    return;
  }
  if (picked.action === "pickContest" && contests) {
    await chooseContestForWork(work, contests);
    return;
  }
  if (picked.action === "pasteContests" && contests) {
    await importContestsFromClipboard(contests, "paste", work);
    return;
  }
  if (picked.action === "rssContests" && contests) {
    await importContestsFromRss(contests, work);
    return;
  }
  if (picked.action === "forecastContests" && contests && options.deviceId) {
    await chooseContestByForecast(work, { ...contests, deviceId: options.deviceId });
    return;
  }
  if (picked.action === "schedule") {
    await vscode.commands.executeCommand("novelai.openSchedule");
    return;
  }
  if (picked.action === "commonGoals") {
    await editCommonWritingGoals();
    return;
  }

  const contest = await editContest(goals.contest);
  if (!contest) return;
  await save(work, { ...goals, contest });
  await reportContest(work, contest);
}

async function editPerEpisode(
  work: WorkEntry,
  goals: WorkGoals
): Promise<WorkGoals | undefined> {
  const noun = episodeUnit(await readWorkFormat(work)).noun;
  const input = await askText({
    title: `1${noun}あたりの目標文字数`,
    prompt: "空にすると未設定に戻ります",
    value: goals.perEpisodeChars ? String(goals.perEpisodeChars) : "",
    placeHolder: "3000",
    ignoreFocusOut: true,
    validateInput: (value) => validateOptionalCount(value),
  });
  if (input === undefined) return undefined;

  const trimmed = input.trim();
  return { ...goals, perEpisodeChars: trimmed ? Number(trimmed) : null };
}

/**
 * 応募先を入れてもらう。
 *
 * **1画面ずつ順に訊く。** まとめて入れる画面（WebView）にすると、
 * 締切だけ直したいときにも全部を入れ直すことになる。
 * 既に入っている値を初期値に置くので、直したいところだけ書き換えられる。
 */
async function editContest(
  current: ContestGoal | null
): Promise<ContestGoal | undefined> {
  if (!current) {
    // 初めて入れるときだけ、どこで探すかを案内する
    const guide = await showQuickPickKeepingFocus(
      [
        { label: "$(edit) 入力する", action: "input" as const },
        ...CONTEST_DIRECTORIES.map((site) => ({
          label: `$(link-external) ${site.label}を開く`,
          detail: site.url,
          action: "open" as const,
          url: site.url,
        })),
        { ...cancelItem(), action: "cancel" as const, url: undefined },
      ],
      {
        title: "応募先の情報を入れます",
        placeHolder: "募集要項の締切日と文字数を手元に用意してください",
        ignoreFocusOut: true,
      }
    );
    if (!guide || isCancelItem(guide)) return undefined;
    if (guide.action === "open") {
      await vscode.env.openExternal(vscode.Uri.parse(guide.url!));
      // 開いたあとも入力へ進む。読んでから戻ってくる手間を省く
    }
  }

  const name = await askText({
    title: "応募先の名前",
    prompt: "賞やコンテストの名前を入れてください",
    value: current?.name ?? "",
    placeHolder: "第40回ファンタジア大賞（前期）",
    ignoreFocusOut: true,
    validateInput: (value) =>
      value.trim() ? null : "名前を入れてください",
  });
  if (name === undefined) return undefined;

  const deadline = await askText({
    title: "締切日",
    prompt: "YYYY-MM-DD の形で入れてください",
    value: current?.deadline ?? "",
    placeHolder: "2026-08-31",
    ignoreFocusOut: true,
    validateInput: (value) =>
      isDateKey(value.trim())
        ? null
        : "YYYY-MM-DD の形で入れてください（例: 2026-08-31）",
  });
  if (deadline === undefined) return undefined;

  const minChars = await askText({
    title: "作品の文字量（下限）",
    prompt: "「10万字以上」なら 100000。無ければ空のまま",
    value: current?.minChars ? String(current.minChars) : "",
    ignoreFocusOut: true,
    validateInput: (value) => validateOptionalCount(value),
  });
  if (minChars === undefined) return undefined;

  const maxChars = await askText({
    title: "作品の文字量（上限）",
    prompt: "「8,000字以内」なら 8000。無ければ空のまま",
    value: current?.maxChars ? String(current.maxChars) : "",
    ignoreFocusOut: true,
    validateInput: (value) => {
      const basic = validateOptionalCount(value);
      if (basic) return basic;
      const max = Number(value.trim());
      const min = Number(minChars.trim());
      // 逆に入っていると、達成率も残り字数も意味を成さない
      if (value.trim() && minChars.trim() && max < min) {
        return "下限より小さい値は入れられません";
      }
      return null;
    },
  });
  if (maxChars === undefined) return undefined;

  const dailyGoal = await askText({
    title: "日間目標（任意）",
    prompt:
      "空にすると、残り字数と締切までの日数から自動で割り出します。" +
      "「平日は書けない」など事情があるときだけ入れてください",
    value: current?.dailyGoal ? String(current.dailyGoal) : "",
    ignoreFocusOut: true,
    validateInput: (value) => validateOptionalCount(value),
  });
  if (dailyGoal === undefined) return undefined;

  const edited: ContestGoal = {
    name: name.trim(),
    // URLは入力させない。募集要項を開く導線は上で示している
    url: current?.url ?? null,
    deadline: deadline.trim(),
    minChars: toCountOrNull(minChars),
    maxChars: toCountOrNull(maxChars),
    dailyGoal: toCountOrNull(dailyGoal),
  };
  // 公募の一覧から入れた応募先の記録（いつの情報か・主催）は、名前を変えない限り残す。
  // 名前を変えたら別の応募先なので、前の公募の記録を持ち越さない（URLも同じ理由で外す）
  if (current?.imported) {
    if (current.name === edited.name) edited.imported = current.imported;
    else edited.url = null;
  }
  return edited;
}

async function save(work: WorkEntry, goals: WorkGoals): Promise<void> {
  try {
    await writeWorkGoals(work, goals);
  } catch (error) {
    // 照合で止めた知らせは「保存していません」から始まる一文に組んである。前置きを重ねない
    vscode.window.showErrorMessage(
      error instanceof WorkGoalsStoreError
        ? error.message
        : `目標を保存できませんでした: ${
            error instanceof Error ? error.message : String(error)
          }`
    );
  }
}

/** 空欄は「決めていない」。入れるなら正の整数 */
function validateOptionalCount(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return "半角の数字で入れてください";
  if (Number(trimmed) <= 0) return "1以上で入れてください";
  return null;
}

function toCountOrNull(value: string): number | null {
  const trimmed = value.trim();
  return trimmed ? Number(trimmed) : null;
}
