// ログの書き先：作品が定まらない
// （使用開始時に、作品を1つも登録していない状態でも通る画面である）
import * as vscode from "vscode";
import { showQuickPickKeepingFocus, whilePickerOpen } from "../views/pickerFocus";
import {
  buildWriterStyle,
  describeWriterStyle,
  diagnosisNarrative,
  tutorialAdvice,
  tutorialGoals,
  WRITER_PLAN_TYPES,
  WRITER_QUESTIONS,
  type TutorialGoalInfo,
  type WriterStyle,
} from "../core/writerStyle";
import {
  buildWriterGuide,
  WRITER_GUIDE_TITLE,
} from "../core/writerGuideDoc";
import type { WriterProfileStore } from "../core/writerProfileStore";
import { openGeneratedMarkdown } from "../views/openDocument";
import { cancelItem, isCancelItem } from "../views/dialogs";
import { logStep } from "../core/logger";
import {
  runTutorialFlow,
  TutorialNoticeGate,
  type TutorialStepChoice,
} from "../core/tutorialFlow";
import type { WorkEntry } from "../models/types";
import {
  buildTutorialStepItems,
  type TutorialListItem,
  type TutorialStepInput,
  type TutorialStepMark,
} from "../core/tutorialStepList";
import {
  ADVICE_QUESTIONS,
  ADVICE_TYPES,
  appendAdviceHistory,
  resolveAdviceType,
  scoreAnswers,
  type AdviceProfile,
} from "../core/advicePolicy";
import {
  AUTHOR_READER_QUESTIONS,
  authorReaderProfileFromAnswers,
  authorReaderTypeDisplay,
  authorReaderTypeLabel,
  type AuthorReaderProfile,
} from "../core/authorReaderType";
import {
  sharedForAdvice,
  sharedForReader,
  sharedFromJustAnsweredAdvice,
  type SharedAnswer,
} from "../core/sharedDiagnosisQuestion";
import { askAdviceQuestions } from "./advicePolicyDiagnosis";
import {
  askAuthorReaderQuestions,
  showAuthorReaderResult,
} from "./authorReaderTypeDiagnosis";

/**
 * はじめの案内の門。**窓（拡張機能ホスト）に1つ**——ヘルプから案内を
 * 始め直したとき、前の案内の待ちを解くため（`TutorialNoticeGate`）
 */
const tutorialNotices = new TutorialNoticeGate();

/**
 * 作家タイプ診断と、はじめの案内（設計書6.90）。
 *
 * ## 順番を守る
 *
 * **選択肢をいきなり出さない**（作者の指摘、2026-09-13）。
 *
 * 1. 5問聞く（`askStyle`）
 * 2. **いま何をしたいかを聞く**（`askGoal`。操作名ではなく目的を並べ、
 *    1つずつに「なぜ出ているか」を付ける）
 * 3. **紙を開いて助言を読ませる**（`buildWriterGuide`）
 * 4. **そのうえで操作を出す**（`askStep`。1つずつに理由を付ける）
 *
 * 3 を紙にしているのは、選択肢の一覧では理由を書く場所が1行しか無いためである。
 *
 * ## AIは呼ばない
 *
 * 診断も案内も、答えとコードだけで決まる。はじめて使う日に、AIの準備が
 * できていなくても最後まで通れるようにしてある。
 */
export interface WriterDiagnosisDeps {
  profiles: WriterProfileStore;
  /** 作品をもう登録しているか。押せない案内を並べないために要る */
  hasWork(): boolean;
  /**
   * はじめの案内で使う作品を決める（設計書6.90.7）。1つなら黙って返し、
   * 複数なら選んだ作品、選んでいなければ選ばせる。取りやめたら undefined。
   *
   * **案内1回につき一度だけ呼ぶ。** 段ごとに訊いていた頃は、作品を選ぶ→
   * 一覧に戻る、の繰り返しに見えた（2026-10-10 の永久ループ）
   */
  pickWork(): Promise<WorkEntry | undefined>;
  /**
   * 6.86 の助言方針を、**作者ごとの既定**として読み書きする。
   *
   * 使用開始時にはまだ作品が1つも無いので、作品ごとの置き場へは書けない。
   * **9問の答えを捨てない**ために、作者ごとの既定に置く（設計書6.90.2）。
   */
  adviceDefault: {
    get(): AdviceProfile | undefined;
    set(profile: AdviceProfile): Promise<void>;
  };
  /**
   * 相談でいま実際に使う助言方針（相談の対象の作品の `getEffective`）。
   *
   * **「いま：」はこちらで出す**（点検、2026-09-23）。既定を出していた頃は、
   * 相談の推定で作品の値が動いていると、画面と相談で違うタイプが出ていた。
   * 渡されなければ既定を出す（試験・作品が1つも無いとき）。
   */
  adviceInUse?(): AdviceProfile | undefined;
  /**
   * 6.101 の作者自身の読者タイプ（作者ごとに1つ）。
   *
   * **作家タイプ診断に入口をまとめた**（作者の裁定、2026-09-23）ので、
   * 「読者としての好み（9問）」をここからも答えられるようにする。
   */
  authorReader: {
    get(): AuthorReaderProfile | undefined;
    set(profile: AuthorReaderProfile): Promise<void>;
  };
}

/**
 * 押したときに選ぶもの（作者の裁定、2026-09-23）。
 *
 * **入口を1つにした。** 以前は「作家タイプ診断」「相談の助言方針」
 * 「あなた自身の読者タイプ」が詳細メニューの別々の場所にあり、どれも
 * 作者自身について答える診断なのに、別物に見えていた。
 */
export type DiagnosisPart = "style" | "advice" | "reader" | "all";

type DiagnosisChoice = DiagnosisPart | "guide" | "clear";

export async function runWriterDiagnosis(
  deps: WriterDiagnosisDeps,
  options: { skipIntro?: boolean } = {}
): Promise<void> {
  const existing = deps.profiles.get();

  /*
    **はじめての声かけから来たときは、選ばせない**（設計書6.90.3）。
    はじめての人に4つの選択肢を出しても、どれが自分に要るのか決められない。
    これまでどおり書き方の5問から入り、そのあと9問を続けるか訊く。
  */
  if (options.skipIntro) {
    await runStylePart(deps, existing?.style, { offerAdvice: true });
    return;
  }

  const choice = await choosePart(deps);
  if (!choice) return;

  if (choice === "guide" && existing) {
    await runTutorial(deps, existing.style);
    return;
  }
  if (choice === "clear") {
    await deps.profiles.clear();
    logStep("作家タイプ診断：書き方の答えを消した");
    void vscode.window.showInformationMessage(
      "書き方の答えを消しました（作品や設定資料には影響しません）。" +
        "次にこの画面を開き直したとき、はじめての声かけがもう一度出ます。"
    );
    return;
  }
  if (choice === "style") {
    await runStylePart(deps, existing?.style, { offerAdvice: false });
    return;
  }
  if (choice === "advice") {
    const answers = await runAdviceAnswers(deps, undefined);
    if (answers) announceAdvice(deps);
    return;
  }
  if (choice === "reader") {
    await runReaderAnswers(deps, undefined, { showResult: true });
    return;
  }

  // 全部やる：書き方 → 助言の受け方 → 読者としての好み → はじめの案内。
  // **途中でやめたら、そこまでの答えは残して止まる**（それぞれ保存済み）
  const style = await askStyle(existing?.style);
  if (!style) return;
  await saveStyle(deps, style);

  const adviceAnswers = await runAdviceAnswers(deps, undefined);
  if (!adviceAnswers) return;

  // **似た1問は、いま答えたものを選んだ状態で出す**（作者の裁定、2026-09-23）
  const reader = await runReaderAnswers(
    deps,
    sharedFromJustAnsweredAdvice(adviceAnswers),
    { showResult: false }
  );
  if (!reader) return;
  void vscode.window.showInformationMessage(
    `読者としての好み：${authorReaderTypeLabel(reader)}としてお預かりしました。`
  );

  await runTutorial(deps, style);
}

/**
 * 助言の受け方の「いま：」。**相談で実際に使うタイプを出す。**
 *
 * 相談の推定で動いて、作者が答えたときのタイプと違っていれば、答えたときの
 * タイプも添える——黙って推定のほうだけ出すと、「そう答えた覚えは無い」に
 * なる。答え直せば相談にも届く（`effectiveAdviceProfile`）。
 */
function describeAdviceNow(
  inUse: AdviceProfile | undefined,
  answered: AdviceProfile | undefined
): string | undefined {
  if (!inUse) return undefined;
  const now = ADVICE_TYPES[resolveAdviceType(inUse.scores)].label;
  if (!answered) return `いま：${now}`;
  const then = ADVICE_TYPES[resolveAdviceType(answered.scores)].label;
  return now === then
    ? `いま：${now}`
    : `いま：${now}（相談の中で推定が動きました。答えたときは${then}）`;
}

/**
 * 何を答えるかを選ぶ。
 *
 * **数を先に言う**（「書き方（5問）」）。押す前に数を約束しないのは
 * はじめての声かけの話で（下の `offerWriterDiagnosis`）、ここは作者が
 * 自分で開いた画面なので、何問あるかを見て選べるほうがよい。
 */
async function choosePart(
  deps: WriterDiagnosisDeps
): Promise<DiagnosisChoice | undefined> {
  const style = deps.profiles.get()?.style;
  const advice = deps.adviceDefault.get();
  const reader = deps.authorReader.get();
  const total =
    WRITER_QUESTIONS.length + ADVICE_QUESTIONS.length + AUTHOR_READER_QUESTIONS.length;

  const picked = await showQuickPickKeepingFocus(
    [
      {
        label: `$(edit) 書き方（${WRITER_QUESTIONS.length}問）`,
        description: style
          ? `いま：${WRITER_PLAN_TYPES[style.plan].label}`
          : undefined,
        detail: "書き方に合わせて、次にすることを理由つきで案内します",
        choice: "style" as const,
      },
      {
        label: `$(comment-discussion) 助言の受け方（${ADVICE_QUESTIONS.length}問）`,
        description: describeAdviceNow(deps.adviceInUse?.() ?? advice, advice),
        detail:
          "同じ助言でも、書き手によって正反対の意味で届きます。相談でのAIの言い方の出発点を決めます",
        choice: "advice" as const,
      },
      {
        label: `$(book) 読者としての好み（${AUTHOR_READER_QUESTIONS.length}問）`,
        // 推し量ったものなら、そう分かる呼び名で出す（設計書6.101）
        description: reader ? `いま：${authorReaderTypeDisplay(reader)}` : undefined,
        detail:
          "作品の宛先ではなく、あなた自身が読むときに求めるもの。作品のターゲット読者との違いが見えます",
        choice: "reader" as const,
      },
      {
        label: `$(checklist) 全部やる（${total}問）`,
        detail:
          "書き方 → 助言の受け方 → 読者としての好みの順。似た1問は、前で答えたものを選んだ状態で出します",
        choice: "all" as const,
      },
      ...(style
        ? [
            {
              label: "$(compass) はじめの案内をもう一度見る",
              detail: "いまの書き方の答えのまま、次に何をするとよいかを案内します",
              choice: "guide" as const,
            },
            {
              label: "$(trash) 書き方の答えを消す",
              detail:
                "はじめて使うときの状態に戻します。開き直すと、また声をかけます" +
                "（作品や設定資料には影響しません）",
              choice: "clear" as const,
            },
          ]
        : []),
      cancelItem(),
    ],
    {
      title: "作家タイプ診断",
      placeHolder: "どれに答えますか（前回の答えには印が付きます）",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked)) return undefined;
  return "choice" in picked ? picked.choice : undefined;
}

/** 書き方の5問を保存する（はじめての声かけは、ここで済んだことにする） */
async function saveStyle(
  deps: WriterDiagnosisDeps,
  style: WriterStyle
): Promise<void> {
  await deps.profiles.set(style);
  await deps.profiles.setWelcomeState("done");
  logStep(`作家タイプ診断：${describeWriterStyle(style)}`);
}

/**
 * 書き方の5問 → （はじめての声かけからなら9問を続けるか訊く）→ 案内。
 */
async function runStylePart(
  deps: WriterDiagnosisDeps,
  previous: WriterStyle | undefined,
  options: { offerAdvice: boolean }
): Promise<void> {
  const style = await askStyle(previous);
  if (!style) return;
  await saveStyle(deps, style);

  // **6.86 の9問も、ここで聞く**（作者の指摘、2026-09-13
  // 「診断に11タイプは入ってないということですか？」）。
  // 断ってもここまでの5問は残る。作者が「書き方」だけを選んで開いたときは
  // 訊かない——選んだものだけを答えたい人である
  if (options.offerAdvice && !(await askAdvicePart(deps))) return;

  await runTutorial(deps, style);
}

/**
 * 助言の受け方の9問を聞いて、作者ごとの既定へ置く。
 *
 * @param shared 似た1問に写す答え。渡さなければ、読者タイプの記録から
 *   （そちらのほうが新しいときだけ）写す
 * @returns 答え。やめたら undefined（何も保存しない）
 */
async function runAdviceAnswers(
  deps: WriterDiagnosisDeps,
  shared: SharedAnswer | undefined
): Promise<number[] | undefined> {
  const existing = deps.adviceDefault.get();
  const answers = await askAdviceQuestions(
    existing?.answers,
    shared ?? sharedForAdvice(deps.authorReader.get(), existing)
  );
  if (!answers) return undefined;

  const scores = scoreAnswers(answers);
  const fresh: AdviceProfile = {
    scores,
    baseScores: scores,
    answers,
    updatedAt: new Date().toISOString(),
    // 調子は聞かない（6.86.2）。相談での推定が届いたときに埋まる
    state: existing?.state,
    history: existing?.history,
  };
  await deps.adviceDefault.set(appendAdviceHistory(existing, fresh, "diagnosis"));
  logStep(
    `作家タイプ診断：相談の助言方針は` +
      `${ADVICE_TYPES[resolveAdviceType(scores)].label}`
  );
  return answers;
}

/** 助言の受け方だけを答えたときの知らせ（何が変わるのかまで言う） */
function announceAdvice(deps: WriterDiagnosisDeps): void {
  const profile = deps.adviceDefault.get();
  if (!profile) return;
  const type = ADVICE_TYPES[resolveAdviceType(profile.scores)];
  void vscode.window.showInformationMessage(
    `助言の受け方：${type.label}。${type.summary}` +
      // **答え直しは、どの作品の相談にも届く**（2026-09-23）。以前は
      // 「作品ごとに決めた方針があれば、そちらが先」で、相談の推定で
      // 作品に写しができていると答え直しが届かなかった
      "（相談のたびに、このタイプ向けの方針だけをAIに渡します。これまで作品ごとに持っていた方針や相談での推定より、いま答えたものが先になります）"
  );
}

/**
 * 読者としての好みの9問を聞いて保存する。
 *
 * @returns 保存した記録。やめたら undefined（何も保存しない）
 */
async function runReaderAnswers(
  deps: WriterDiagnosisDeps,
  shared: SharedAnswer | undefined,
  options: { showResult: boolean }
): Promise<AuthorReaderProfile | undefined> {
  const existing = deps.authorReader.get();
  const answers = await askAuthorReaderQuestions(
    existing?.answers,
    shared ?? sharedForReader(deps.adviceDefault.get(), existing)
  );
  if (!answers) return undefined;

  const profile = authorReaderProfileFromAnswers(answers, new Date(), existing);
  await deps.authorReader.set(profile);
  logStep(`作家タイプ診断：自分の読者タイプは${authorReaderTypeLabel(profile)}`);
  if (options.showResult) {
    await showAuthorReaderResult(
      profile,
      "あなた自身の読者タイプ",
      undefined,
      existing
    );
  }
  return profile;
}

/**
 * 相談の助言方針（6.86）の9問。**断れるようにする。**
 *
 * 5問の時点で一区切りついているので、ここから先は「もっと合わせたい人」
 * 向けである。**何のための9問かを先に言ってから聞く**（作者の指摘、
 * 2026-09-13「アドバイスしてから選択肢を表示してください」）。
 *
 * **答えは作者ごとの既定へ置く。** 使用開始時にはまだ作品が無いので、
 * 作品ごとの置き場には書けない。作品ができたら、相談がここから始まる
 * （`AdvicePolicyStore.getEffective`）。
 */
async function askAdvicePart(deps: WriterDiagnosisDeps): Promise<boolean> {
  const GO = `続けて答える（${ADVICE_QUESTIONS.length}問）`;
  const SKIP = "ここで終える";
  const picked = await showQuickPickKeepingFocus(
    [
      {
        label: `$(comment-discussion) ${GO}`,
        detail:
          "同じ助言でも、書き手によって正反対の意味で届きます。「もっと読者を意識して」は、読者を見ていない人には気づきになりますが、題材そのものが目的の人には「別人になれ」と聞こえます。その言い分けをするための9問です",
        go: true,
      },
      {
        label: `$(check) ${SKIP}`,
        detail:
          "ここまでの5問で、次にすることの案内はできます。あとから「作家タイプ診断」の「助言の受け方」でいつでも答えられます",
        go: false,
      },
      cancelItem(),
    ],
    {
      title: "作家タイプ診断（ここまで5問）",
      placeHolder: "AIの言い方も、あなたに合わせますか",
      ignoreFocusOut: true,
    }
  );
  // **3つの道を分けておく。** 「ここで終える」は案内まで進む、
  // 「取りやめる」と Esc は閉じる。5問の答えはどちらでも残る
  if (!picked || isCancelItem(picked)) return false;
  if (!("go" in picked) || !picked.go) return true;

  // 9問の途中でやめても、5問の案内までは出す（答えは保存しない）
  await runAdviceAnswers(deps, undefined);
  return true;
}

/**
 * 5問を順に聞く。
 *
 * **Esc で取りやめたら、何も保存しない**（6.86 の診断と同じ）。
 * 途中まで答えた分を残すと、次に開いたときに半端な値が「前回の答え」として出る。
 */
async function askStyle(
  previous: WriterStyle | undefined
): Promise<WriterStyle | undefined> {
  const answers: Record<string, string> = {};

  for (const [index, question] of WRITER_QUESTIONS.entries()) {
    const before = previous?.[question.key];
    const picked = await showQuickPickKeepingFocus(
      [
        ...question.choices.map((choice) => ({
          label: choice.label,
          description: choice.value === before ? "$(check) 前回の答え" : undefined,
          detail: choice.detail,
          value: choice.value,
        })),
        cancelItem(),
      ],
      {
        title: `作家タイプ診断（${index + 1}/${WRITER_QUESTIONS.length}）`,
        placeHolder: question.text,
        ignoreFocusOut: true,
      }
    );
    if (!picked || isCancelItem(picked)) return undefined;
    if (!("value" in picked)) return undefined;
    answers[question.key] = picked.value;
  }

  return buildWriterStyle(answers);
}

/**
 * 聞き取り → 紙で助言 → 操作。
 *
 * **目的を選び直せるようにする。** 紙を読んで「思っていたのと違う」と
 * 気づくことがあるので、操作の一覧から戻れる道を残す。
 *
 * 段を押したあとは一覧を出し直さず、右下の知らせで戻るかを訊く
 * （`core/tutorialFlow.ts`。2026-10-10 の永久ループの直し）。
 */
async function runTutorial(
  deps: WriterDiagnosisDeps,
  style: WriterStyle
): Promise<void> {
  type Goal = TutorialGoalInfo & {
    steps: TutorialStepInput[];
    advice: ReturnType<typeof tutorialAdvice>;
    later: string[];
    withheld: string[];
  };
  const askGoal = async (): Promise<Goal | undefined> => {
    const goal = await askGoalPick(style, deps.hasWork());
    if (!goal) return undefined;

    const advice = tutorialAdvice(style, goal.goal);
    // **出さないと決めたものも、決めたと分かるように出す**（0.52.0）。
    // ただし「まだできないこと」とは混ぜない——混ぜると、開ける執筆統計に
    // 「いまはまだできません」が添えられる（一覧の組み立ては core が分ける）
    return {
      ...goal,
      steps: advice.steps,
      advice,
      later: advice.later,
      withheld: advice.withheld ?? [],
    };
  };

  /*
    **案内は1つだけ動かす**（2026-10-11）。前の案内の知らせがベルに残って
    待ったままでも、ここで待ちを解いて終わらせる。古い知らせを押しても
    古い一覧へは戻らない（`TutorialNoticeGate`）
  */
  const session = tutorialNotices.begin();

  // 流れ（作品を一度だけ決める・段のあとは知らせ）は core が持つ（設計書6.90.7）
  await runTutorialFlow<Goal, WorkEntry>({
    askGoal,
    openGuide: async (goal) => {
      await openGeneratedMarkdown(
        WRITER_GUIDE_TITLE,
        buildWriterGuide({
          style,
          goal,
          advice: goal.advice,
          advicePolicy: describeAdviceDefault(deps),
          adviceInUse: deps.adviceInUse?.(),
        }),
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }
      );
    },
    hasWork: () => deps.hasWork(),
    pickWork: () => deps.pickWork(),
    askStep: (goal, marks) =>
      askStep(goal, goal.steps, goal.later, goal.withheld, marks),
    // 作品は WorkNode の形で渡す（受けるコマンドは `resolveWork` がそのまま使う）
    runStep: async (step, work) =>
      work
        ? await vscode.commands.executeCommand(step.command, {
            type: "work",
            work,
          })
        : await vscode.commands.executeCommand(step.command),
    notifyOpened: async (step) => {
      const BACK = "はじめの案内に戻る";
      const FINISH = "終える";
      // 知らせは焦点を奪わない。段が開いた紙や画面に焦点を残したまま、
      // 戻りたくなったときだけ押してもらう
      const picked = await session.wait(
        vscode.window.showInformationMessage(
          `「${step.label}」を開きました。`,
          BACK,
          FINISH
        )
      );
      if (picked === BACK) return "back";
      return picked === FINISH ? "finish" : undefined;
    },
    notifyNeedsWork: async (step) => {
      /*
        作品が1つも無いのに、作品を受ける段が押された（2026-10-11）。
        段を動かすと「作品が登録されていません。」とだけ出て行き詰まるので、
        **登録の操作をその場で押せるようにする**。作品一覧が0件のときに出す
        案内（`viewsWelcome`）と同じ2つを、よく使う順に並べる
      */
      const ADD = "フォルダー登録";
      const CREATE = "新規作品を作成";
      const BACK = "はじめの案内に戻る";
      const picked = await session.wait(
        vscode.window.showInformationMessage(
          `「${step.label}」は、作品を登録してから使えます。` +
            "原稿のフォルダーがあれば［フォルダー登録］、これから書くなら［新規作品を作成］を押してください" +
            "（左の作品一覧からも、バックアップ取込・GitHubからの追加ができます）。",
          ADD,
          CREATE,
          BACK
        )
      );
      if (picked === ADD || picked === CREATE) {
        await vscode.commands.executeCommand(
          picked === ADD ? "novelai.addWork" : "novelai.createWork"
        );
        /*
          登録のあとは同じ一覧へ戻す。次に段を押したとき作品を一度だけ決める。
          登録を取りやめたときも戻す（黙って案内ごと終えると、作者には
          何が起きたか分からない）
        */
        return "back";
      }
      return picked === BACK ? "back" : undefined;
    },
    log: logStep,
  });
}

async function askGoalPick(
  style: WriterStyle,
  hasWork: boolean
): Promise<TutorialGoalInfo | undefined> {
  const goals = tutorialGoals(style, hasWork);

  // 1つしか無いときは選ばせない（選択肢が1つの画面は、ただの確認になる）
  if (goals.length === 1) return goals[0];

  const picked = await showQuickPickKeepingFocus(
    [
      ...goals.map((goal) => ({
        label: goal.label,
        // **なぜこれが出ているかを、選ぶ前に読ませる**
        detail: goal.why,
        goal,
      })),
      cancelItem(),
    ],
    {
      title: "はじめの案内",
      placeHolder: "いま、いちばんやりたいことはどれですか",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked)) return undefined;
  return "goal" in picked ? picked.goal : undefined;
}

type StepPick = TutorialStepChoice;

/**
 * 操作の一覧を出し、選ばれたものを返す。
 *
 * `showQuickPick` では行にボタンを付けられないので `createQuickPick` で組む。
 * 行を選ぶと開く、行のチェックを押すと「飛ばした」（操作は起こさない）。
 * 説明だけの行を選んだときは何も起きず、一覧は出たまま。
 */
function askStep(
  goal: TutorialGoalInfo,
  steps: TutorialStepInput[],
  later: string[],
  withheld: string[],
  marks: ReadonlyMap<string, TutorialStepMark>
): Promise<StepPick> {
  const list = buildTutorialStepItems({ steps, later, withheld, marks });
  type Item = vscode.QuickPickItem & { source: TutorialListItem };
  const skipButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon("check"),
    tooltip: "この段は済んでいる／飛ばす",
  };

  // 出ている間に WebView（横に開いた紙など）が焦点を取り返したら、一覧へ戻す（設計書6.81）。
  // 行にボタンを付けるため createQuickPick で組んでおり、showQuickPickKeepingFocus を通らない
  return whilePickerOpen(() => new Promise<StepPick>((resolve) => {
    const quickPick = vscode.window.createQuickPick<Item>();
    let settled = false;
    // 結果を1回だけ確定して一覧を閉じる。dispose は onDidHide も呼ぶので、
    // 確定済みの印で二重に解決しないようにする
    const finish = (result: StepPick): void => {
      if (settled) return;
      settled = true;
      resolve(result);
      quickPick.dispose();
    };

    quickPick.title = `はじめの案内：${goal.label}`;
    quickPick.placeholder = list.allMarked
      ? "全部の段に印が付きました。終えるときは「案内を終える」を選んでください"
      : "横に開いた紙に、それぞれの理由が書いてあります";
    quickPick.ignoreFocusOut = true;
    quickPick.items = list.items.map((source) => ({
      label: source.label,
      description: source.description,
      detail: source.detail,
      buttons: source.kind === "step" ? [skipButton] : undefined,
      source,
    }));

    quickPick.onDidAccept(() => {
      const source = quickPick.selectedItems[0]?.source;
      if (!source) return;
      if (source.kind === "step" && source.step) {
        finish({ step: source.step, action: "open" });
      } else if (source.kind === "back") {
        finish("back");
      } else if (source.kind === "finish") {
        finish(undefined);
      }
      // 説明だけの行は、何もせず一覧を出したままにする
    });
    quickPick.onDidTriggerItemButton((event) => {
      const step = event.item.source.step;
      if (step) finish({ step, action: "skip" });
    });
    // Esc や画面の外のクリックで閉じられたとき
    quickPick.onDidHide(() => finish(undefined));
    quickPick.show();
  }));
}

/**
 * はじめての立ち上げで、1回だけ声をかける（設計書6.90.3）。
 *
 * **モーダルにしない。** 作者が原稿を開いた瞬間に前をふさぐと、
 * 「何か始まった」という印象だけが残る。通知で、断る道を並べて出す。
 *
 * **押す前に数を約束しない**（0.52.3。作者の指摘、2026-09-13）。
 * 以前は「5問」と言って押させていたが、そのあと9問を出す。止められるとは
 * いえ、**押した時点の約束と違う**。数を言うのは、答え終わって区切りに
 * 来たとき（「ここまで5問」）でよい——そこは事実の報告である。
 *
 * **「あとで」は1回だけ許す。** 2回目に「あとで」を選んだら、もう出さない
 * ——3回目以降は、ただ邪魔になる。
 */
export async function offerWriterDiagnosis(
  deps: WriterDiagnosisDeps
): Promise<void> {
  if (deps.profiles.get()) return;
  const state = deps.profiles.welcomeState();
  if (state === "done") return;

  const START = "診断する";
  const LATER = "あとで";
  const NEVER = "出さない";
  const picked = await vscode.window.showInformationMessage(
    "はじめまして。いくつかお答えいただくと、あなたの書き方に合わせて" +
      "次にすることを案内します（AIは使いません。途中でやめられます）。",
    START,
    LATER,
    NEVER
  );

  if (picked === START) {
    await runWriterDiagnosis(deps, { skipIntro: true });
    return;
  }
  if (picked === NEVER) {
    await deps.profiles.setWelcomeState("done");
    return;
  }
  // 「あとで」または通知を閉じた。2回目までは出す
  await deps.profiles.setWelcomeState(state === "later" ? "done" : "later");
}

/** 結果を1行で言う（操作ログとステータスの説明で使う） */
export function describeWriterDiagnosis(style: WriterStyle): string {
  return diagnosisNarrative(style)[0];
}

/**
 * 作者ごとの既定を、そのまま紙へ渡す。
 *
 * **決めていなければ何も返さない。** 決めていない人に「あなたは◯◯型です」
 * と出すと、答えていないものを見せることになる。
 *
 * **点数ごと渡す**（0.52.1）。名前と説明だけに削ると、紙の側で3軸の
 * 目盛りを出せない——タイプ診断の紙で、いちばん見たいのはそこである。
 */
function describeAdviceDefault(
  deps: WriterDiagnosisDeps
): AdviceProfile | undefined {
  return deps.adviceDefault.get();
}
