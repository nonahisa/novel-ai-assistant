import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import { episodeBodySources } from "../core/episodeChunks";
import {
  detectNotationVariants,
  dialogueOnlySurfaces,
  notationChoiceOf,
  type NotationSource,
  type NotationVariantForm,
  type NotationVariantGroup,
} from "../core/notationVariants";
import { describeKoyobunReference } from "../core/koyobunNotationTable";
import { CharacterStore } from "../core/characterStore";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
} from "../core/abilityStore";
import { loadSeriesTerms } from "../core/seriesSettings";
import { KeepWordStore } from "../core/keepWordStore";
import { isKeptWord, type KeepWord } from "../models/keepWord";
import { isDismissed, TypoDismissedHistory } from "../core/typoIssueHistory";
import {
  DIGIT_WIDTH_FULL,
  DIGIT_WIDTH_HALF,
  digitWidthReplacement,
  isDigitWidthTarget,
  isFullWidthDigit,
  isHalfWidthDigit,
} from "../core/digitWidth";
import { describeCheckRunCounts } from "../core/checkRunCounts";
import type { IncomingCount } from "../core/proposalBuckets";
import { type TypoCheckIssue } from "./checkTypos";
import {
  NOTATION_ADVICE_EXCERPTS_PER_FORM,
  NOTATION_ADVICE_EXCERPT_MAX_CHARS,
  type NotationAdviceGroup,
} from "../prompts/notationAdvice";
import { cancelItem } from "../views/dialogs";
import { pickWithMemory, suggestAction } from "../views/notify";
import { logLine, logStep, useLogFile } from "../core/logger";
import { NotationChoiceStore } from "../core/notationChoiceStore";
import type { NotationChoice } from "../models/notationChoice";
import { localDateKey } from "../core/localDate";
// 名前の付け替え（設計書6.37.3）も同じ文脈を使う。あちらは `core` にいて
// 機能層を読めないので、実体は `core` へ移した。ここは既存の呼び出し口を保つ
import { buildUniqueContext, uniqueTargetOf } from "../core/uniqueContext";

export { buildUniqueContext };

/**
 * 表記ゆれ検知（P-13）のオーケストレーション。
 *
 * **AIを呼ばない。** 判定はすべて `core/notationVariants.ts` のルールで行う。
 * そのため課金も待ち時間も無く、確認ダイアログで処理量を示す必要もない。
 *
 * 誤字脱字検知（P-09）と決定的に違うのは、**作者に「どちらへ揃えるか」を
 * 先に訊く**ことである。「良い」と「よい」はどちらも正しい日本語で、
 * 機械にはどちらが正しいか決められない。一度決めてもらえば、あとは
 * 作品全体へ機械的に反映できる。
 *
 * 生成した指摘は誤字脱字検知と同じ形（`TypoCheckIssue`）にして、
 * 実績のある提案パネルの適用経路をそのまま使う。本文を書き換える
 * 処理を新しく作らない（CLAUDE.mdの「4か所目の同じ失敗」を避ける）。
 */

/**
 * 表記ゆれの指摘。
 *
 * 誤字脱字と同じ形（`TypoCheckIssue`）に、**その指摘がどの組から出たか**を
 * 添えたもの（設計書6.73）。提案パネルの「AIに訊く」が、この材料を
 * そのままP-33へ渡す。**添えられていない指摘もありうる**ので任意にしてある
 * （材料が無ければ、パネルは口ごと出さない）。
 */
export type NotationCheckIssue = TypoCheckIssue & {
  notation?: NotationAdviceGroup;
};

export interface NotationCheckRunResult {
  issues: NotationCheckIssue[];
  /** 見つかった組の数 */
  groupCount: number;
  /** 作者が「揃える」を選んだ組の数 */
  unifiedCount: number;
  /** 「無視」の記録（`TypoDismissedHistory`）により除いた指摘の数 */
  dismissedCount: number;
  /**
   * 「今後直さない」（`設定/keep_words.json`）に登録済みで、
   * 組ごと外した数。
   *
   * **`dismissedCount` と混ぜない。** 置き場も、作者が取り消す場所も違う
   * （こちらは「指摘対象外を管理」、あちらは操作ログ）。
   */
  keptGroupCount: number;
  cancelled: boolean;
  /** 作者が選んだ組の数。0件だったときに理由を伝えるために持つ */
  selectedCount?: number;
  /** 組ごとの選択を途中で閉じたか */
  stoppedEarly?: boolean;
  /**
   * 揃える組を**1つも選ばずに確定した**（作者の実機報告、2026-09-05）。
   *
   * **`cancelled` と分ける。** 「今回は揃えない」と決めただけであって、
   * 校正のまとめ実行（設計書6.80）を止める意思ではない。ここを一緒に
   * していたため、まとめ実行が表記ゆれの次から**何も走らずに終わって**
   * いた（しかも1件目なので通知も出なかった）。
   */
  noGroupsChosen?: boolean;
}

/**
 * 拾える範囲を1行で断る（作者の実機報告、2026-09-06）。
 *
 * これまでの案内は「同じ語が2通り以上の書き方で本文に出ている場合だけを
 * 対象にしています」だった。**作者には「どんな2通りでも拾う」と読める。**
 * 実際に見ているのは、固有名詞の**ひらがな⇄カタカナの入れ替え**
 * （`switchKanaScript`）、決まった語の一覧（`KANA_KANJI_PAIRS`・
 * `OKURIGANA_GROUPS`）、そして**数字の全角半角**（`digitWidth.ts`）である。
 * 「おばあさん／お婆さん」は登録済みの人物名でも拾えない——仕様どおりだが、
 * 書いていなければ不具合に見える。
 *
 * **数字のことも書く**（0.51.2。0.49.4 の積み残し⑤）。0.49.4 で数字の組を
 * 足したのに、この断りには入っていなかった。案内に無いものが指摘に出ると、
 * 作者は「なぜこれが出たのか」を調べることになる。80字に収めるため、
 * 「同じ語の」「全般」のような詰め物を落とした。
 */
export const NOTATION_SCOPE_NOTE =
  // 公用文の書き分け（設計書6.8.9）も「決まった語」の一つだが、名前を出す。
  // 「事／こと」が並んだとき、どこから来た組かが分かるように
  "拾えるのは、ひらがな・カタカナの違い、決まった語と公用文の漢字／かな・送り仮名、" +
  "数字の全角半角です" +
  "（「おばあさん／お婆さん」など漢字の開き閉じは対象外）。";

/**
 * 走った量の控え。**終了ログを1か所で書くため**にある。
 *
 * 表記ゆれは途中で抜ける道が7つあり（本文が無い・競合で中止・組が0・
 * Escで閉じた…）、そのすべてに終了ログを置くと、必ずどれかが漏れる。
 */
interface NotationTally {
  /** 実際に見た本文の数 */
  scanned: number;
  /** 見るはずだった本文の数（競合で外したものも含む） */
  total: number;
  /** 競合マーカーがあって見られなかった話 */
  conflicted: number;
}

export async function checkNotation(
  work: WorkEntry
): Promise<NotationCheckRunResult | undefined> {
  useLogFile(work.folderPath);
  // **AIを呼ばないので、モデル名もチャンク数も出ない。**
  // それでも開始と終了を対で残す（ほかの検知と同じ読み方ができるように）
  logStep(`表記ゆれ検知を開始: ${work.title}`);

  const tally: NotationTally = { scanned: 0, total: 0, conflicted: 0 };
  const result = await runNotationCheck(work, tally);

  // **「失敗」は競合で見られなかった話**である（AIを呼ばないので通信の失敗は無い）。
  // 終わったのか途中で抜けたのかを、ログだけで見分けられるようにする
  logStep(
    `表記ゆれ検知を終了: ${tally.scanned}/${tally.total}（失敗 ${tally.conflicted}件` +
      ` / 指摘 ${result?.issues.length ?? 0}件` +
      ` / 見つけた組 ${result?.groupCount ?? 0}組` +
      ` / 揃える組 ${result?.unifiedCount ?? 0}組` +
      // **2つの置き場を混ぜない。** 「無視」は操作ログ、「今後直さない」は
      // `設定/keep_words.json`。ログで取り違えると、原因を追うときに
      // 見に行く先を間違える
      (result?.dismissedCount ? ` / 無視で除いた ${result.dismissedCount}件` : "") +
      (result?.keptGroupCount
        ? ` / 今後直さないで除いた ${result.keptGroupCount}組`
        : "") +
      (result === undefined ? " / 取りやめ" : "") +
      (result?.cancelled ? " / 中止された" : "") +
      (result?.stoppedEarly ? " / 途中で閉じた" : "") +
      "）"
  );

  return result;
}

async function runNotationCheck(
  work: WorkEntry,
  tally: NotationTally
): Promise<NotationCheckRunResult | undefined> {
  const scan = await scanWork(work);
  tally.total = scan.episodes.length;
  if (scan.episodes.length === 0) {
    vscode.window.showWarningMessage("本文ファイルが見つかりません。");
    return undefined;
  }

  const conflicted: string[] = [];
  const sources: NotationSource[] = [];

  for (const episode of scan.episodes) {
    const file = await readTextFile(episode.filePath);
    if (file.hasConflictMarkers) {
      conflicted.push(episode.fileName);
      tally.conflicted++;
      continue;
    }
    tally.scanned++;

    // 合本は話ごとに分かれているが、表記ゆれは作品全体で数えるため
    // ここでは1つの本文として扱ってよい。ただし行番号の基準は
    // 元ファイルに合わせる必要がある（ヘッダーの行数だけずれる）。
    // **分け方は `core/episodeChunks.ts` に1つだけ置いてある**
    for (const source of episodeBodySources(
      episode.filePath,
      file.text,
      episode
    )) {
      sources.push({
        filePath: source.filePath,
        body: source.body,
        // 表示・照合に使う行番号は1始まり
        startLine: source.lineOffset + 1,
      });
    }
  }

  if (conflicted.length > 0) {
    const proceed = await suggestAction({
      message:
        `未解決の競合が ${conflicted.length} 件あります（${conflicted
          .slice(0, 3)
          .join(", ")}${conflicted.length > 3 ? " ほか" : ""}）。` +
        "これらのファイルは対象から外れます。",
      runLabel: "除外して続行",
      laterLabel: "中止",
      kind: "warning",
      remember: { id: "conflict.skip.checkNotation" },
    });
    if (proceed !== "run") return undefined;
  }

  if (sources.length === 0) {
    vscode.window.showWarningMessage("処理できる本文がありません。");
    return undefined;
  }

  const properNouns = await loadProperNouns(work);
  const detected = detectNotationVariants(sources, { properNouns });

  // **作者が「今後直さない」と決めた語は、組ごと出さない**（0.75.3）。
  // 誤字脱字（`checkTypos`）・推敲（`checkProofread`）は読んでいたのに
  // 表記ゆれだけが読んでおらず、ボタンを押しても同じ組が出続けていた
  const { groups, keptGroupCount } = dropKeptGroups(
    detected,
    await new KeepWordStore(work).loadWords()
  );

  if (groups.length === 0) {
    vscode.window.showInformationMessage(
      describeNoGroups(keptGroupCount) + NOTATION_SCOPE_NOTE
    );
    return {
      issues: [],
      groupCount: 0,
      unifiedCount: 0,
      dismissedCount: 0,
      keptGroupCount,
      cancelled: false,
    };
  }

  const selection = readGroupSelection(await pickGroups(groups));
  if (selection.kind === "cancelled") {
    return {
      issues: [],
      groupCount: groups.length,
      unifiedCount: 0,
      dismissedCount: 0,
      keptGroupCount,
      cancelled: true,
    };
  }
  if (selection.kind === "none") {
    // **0組のまま確定は「今回は揃えない」。** 止める意思ではないので、
    // まとめ実行（設計書6.80）は次の検知へ進んでよい
    return {
      issues: [],
      groupCount: groups.length,
      unifiedCount: 0,
      dismissedCount: 0,
      keptGroupCount,
      cancelled: false,
      selectedCount: 0,
      noGroupsChosen: true,
    };
  }
  const picked = selection.groups;

  // **14組あれば14回聞かれる。** 1回で決められる道を用意する（6.8.9）
  const mode =
    picked.length >= 2 ? await pickDecisionMode(picked.length) : "each";
  if (!mode) {
    return {
      issues: [],
      groupCount: groups.length,
      unifiedCount: 0,
      dismissedCount: 0,
      keptGroupCount,
      cancelled: true,
    };
  }

  const dismissed = await new TypoDismissedHistory(work).load();
  const issues: NotationCheckIssue[] = [];
  let unifiedCount = 0;
  let dismissedCount = 0;
  /** 途中で閉じたか。0件だったときに理由を伝えるために持つ */
  let stoppedEarly = false;
  /** 作者が選んだ揃える先（IME の作品辞書へ渡す。設計書6.8.9） */
  const choices: NotationChoice[] = [];

  for (const group of picked) {
    const keep =
      mode === "majority" ? majorityForm(group) : await pickTargetForm(group);
    if (keep === undefined) {
      // ここで中止すると、それまでに選んだ分まで捨てることになる。
      // 選び終えた分は活かし、残りは選ばなかったものとして扱う
      stoppedEarly = true;
      break;
    }
    if (keep === null) continue;

    unifiedCount++;
    const choice = notationChoiceOf(group, keep);
    if (choice) choices.push({ ...choice, decidedAt: localDateKey() });
    // **組ごとに1度だけ組み立てる。** 同じ材料を出現の数だけ作り直さない
    const material = notationMaterial(group);
    for (const form of group.forms) {
      const to = replacementFor(group, form.surface, keep);
      if (to === undefined) continue;
      for (const occurrence of form.occurrences) {
        const issue = buildNotationIssue(group, occurrence, form.surface, to, material);
        if (isDismissed(dismissed, issue.filePath, issue)) {
          dismissedCount++;
          continue;
        }
        issues.push(issue);
      }
    }
  }

  await recordNotationChoices(work, choices);

  return {
    issues,
    groupCount: groups.length,
    unifiedCount,
    dismissedCount,
    keptGroupCount,
    cancelled: false,
    selectedCount: picked.length,
    stoppedEarly,
  };
}

/**
 * 選んだ揃える先を `設定/notation_choices.json` へ残す（設計書6.8.9）。
 *
 * 書いたファイルは書き込み口の見張り（`setWriteObserver`）を通るので、IME の作品辞書は
 * ここから何もしなくても数秒後に作り直される（`features/imeCurrentWork.ts`）。
 * **書けなくても指摘は出す。** 揃える指摘は作者が頼んだもので、決めごとの控えは添え物。
 * 壊れた JSON は直さず、作者が直せるように場所を出す（実装ルール2）。
 */
async function recordNotationChoices(
  work: WorkEntry,
  choices: readonly NotationChoice[]
): Promise<void> {
  if (choices.length === 0) return;
  try {
    await new NotationChoiceStore(work).record(choices);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logLine(`表記の決めごとを残せませんでした：${detail}`);
    void vscode.window.showWarningMessage(
      `選んだ表記を「設定/notation_choices.json」に残せませんでした（IME へは届きません）。揃える指摘は作りました。${detail}`
    );
  }
}

/**
 * 「今後直さない」に登録済みの語を含む組を落とす（0.75.3）。
 *
 * **除くのは組ごとである。** 「良い ↔ よい」で「よい」を守ると決めた作者に、
 * 「良い」側の書き換えだけを出しても意味がない——揃える先が無くなるだけで、
 * 同じ組がまた並ぶ。どちらかの表記が登録されていれば、その組を出さない。
 *
 * 判定は誤字脱字・推敲と同じ `isKeptWord`（部分一致）を使う。方言は活用する
 * ので完全一致では取りこぼす、という理由もそのまま当てはまる。
 *
 * **ボタン側（`proposalPanelHtml.canKeep`）は触らない。** あちらが分類を見ず
 * 語の長さだけで「今後直さない」を出すのは、方言や口癖がどの検知からでも
 * 登録できるようにするためである。効かせる側をここで揃える。
 */
export function dropKeptGroups(
  groups: readonly NotationVariantGroup[],
  keepWords: KeepWord[]
): { groups: NotationVariantGroup[]; keptGroupCount: number } {
  if (keepWords.length === 0) {
    return { groups: [...groups], keptGroupCount: 0 };
  }
  const remaining = groups.filter(
    (group) => !group.forms.some((form) => isKeptWord(form.surface, keepWords))
  );
  return {
    groups: remaining,
    keptGroupCount: groups.length - remaining.length,
  };
}

/**
 * 1組も出せなかったときの書き出し（0.75.3）。
 *
 * **「見つかりませんでした」で済ませない。** 見つけたうえで「今後直さない」
 * により外した場合、作者には見つからなかったのと区別が付かない。
 */
export function describeNoGroups(keptGroupCount: number): string {
  if (keptGroupCount > 0) {
    return (
      `表記ゆれは見つかりましたが、${keptGroupCount}組はすべて` +
      "「今後直さない」に登録済みの語を含んでいたため出していません" +
      "（「指摘対象外管理」から外せます）。"
    );
  }
  return "表記ゆれは見つかりませんでした。";
}

/**
 * 揃える組の選択の答えを読む（作者の実機報告、2026-09-05）。
 *
 * **「0組のまま確定」と「閉じた」は別物である。** どちらも
 * `undefined` に潰していたため、まとめ実行（設計書6.80）が
 * 「作者が止めた」と読んで残りの校正を走らせなかった。
 *
 * - 何も選ばずに確定（空配列）→ **今回は揃えない。** 校正は続けてよい
 * - Escで閉じた（undefined）→ **止める意思。** 残りも走らせない
 */
export type GroupSelection<T> =
  | { readonly kind: "picked"; readonly groups: readonly T[] }
  | { readonly kind: "none" }
  | { readonly kind: "cancelled" };

export function readGroupSelection<T>(
  picked: readonly T[] | undefined
): GroupSelection<T> {
  if (picked === undefined) return { kind: "cancelled" };
  if (picked.length === 0) return { kind: "none" };
  return { kind: "picked", groups: picked };
}

/** 揃えたい組を選ばせる。既定では何も選ばない（勝手に直さない） */
async function pickGroups(
  groups: NotationVariantGroup[]
): Promise<NotationVariantGroup[] | undefined> {
  const items = groups.map((group) => ({
    label: group.label,
    description: describeNotationForms(group),
    detail: exampleOf(group),
    group,
  }));

  const picked = await showQuickPickKeepingFocus(items, {
    // **拾える範囲を、選ぶ前に見せる**（作者の実機報告、2026-09-06）。
    // 「これで全部だ」と思われると、拾えていない揺れを見落とす
    title: `表記ゆれが ${groups.length} 組見つかりました — ${NOTATION_SCOPE_NOTE}`,
    placeHolder: "揃えたい組を選んでください（複数選べます）",
    canPickMany: true,
    ignoreFocusOut: true,
  });
  if (!picked) return undefined;
  if (picked.length === 0) {
    // **黙って終わらない。** 押したのに何も起きないと、
    // 作者は壊れていると受け取る（2026-08-21、作者の報告）。
    // **空配列のまま返す**——「今回は揃えない」であって中止ではないので、
    // ここで undefined に潰さない（`readGroupSelection`）
    void vscode.window.showInformationMessage(
      "揃える組が1つも選ばれていません。左端の四角を押して選んでください。"
    );
    return [];
  }
  return picked.map((item) => item.group);
}

/**
 * 一覧に出す、その組の内訳。
 *
 * 数字の組（0〜9をまとめた1組）だけは**幅でまとめて**出す。表記ごとに
 * 並べると「3 4回 / 5 2回 / ３ 1回…」と最大20個になって読めない。
 * 作者が知りたいのは「直す箇所がどれだけあるか」である。
 */
export function describeNotationForms(group: NotationVariantGroup): string {
  if (group.kind === "digit_width") {
    const { half, full } = digitWidthCounts(group);
    return `半角 ${half}件／全角 ${full}件`;
  }
  // 台詞の中にしか出ない書き方には、わざとかもしれないと添える（J11）。
  // 並べ方と件数は変えない——揃えるかどうかは作者が決める
  const dialogueOnly = new Set(dialogueOnlySurfaces(group));
  return group.forms
    .map(
      (form) =>
        `${formLabel(form)} ${form.occurrences.length}回` +
        (dialogueOnly.has(form.surface) ? DIALOGUE_ONLY_NOTE : "")
    )
    .join(" / ");
}

/**
 * 画面に出す形。公用文の書き分けの補助的な用法は、置き換える表記（「て行」）と
 * 見せる形（「て行く」）が違う（設計書6.8.9）
 */
function formLabel(form: Pick<NotationVariantForm, "surface" | "display">): string {
  return form.display ?? form.surface;
}

/** 揃える先の表記の、画面に出す形 */
function surfaceLabel(group: NotationVariantGroup, surface: string): string {
  const form = group.forms.find((candidate) => candidate.surface === surface);
  return form ? formLabel(form) : surface;
}

/** 台詞の中だけに出る書き方へ添える言葉（J11） */
const DIALOGUE_ONLY_NOTE = "（台詞の中だけ。わざとかもしれません）";

/**
 * 組ごとに聞くか、多い方でまとめて決めるか（設計書6.8.9）。
 *
 * **14組あれば14回聞かれる。** 途中で閉じると、それまでに選んだ分しか
 * 残らない。作者は「選んだのに何も出ない」と受け取る
 * （2026-08-21、作者が実機で報告）。
 *
 * **既定で決め打ちはしない**という方針は変えない。ただ、**1回で
 * 決められる道を用意する。** 多い方に揃えるのは、たいていの場合に
 * 作者が選ぶものである。少ないほうを採りたい組だけ、あとから
 * 「今後直さない」で外せばよい。
 */
type DecisionMode = "majority" | "each";

async function pickDecisionMode(
  count: number
): Promise<DecisionMode | undefined> {
  // **「以降はこの選択で進む」は右上のピンで入れる**（`pickWithMemory`）。
  // 選択肢を2倍にすると、どれを押せばよいかが読めなくなる
  return pickWithMemory<DecisionMode>({
    items: [
      {
        // 説明の行は置かない（設計書6.82.1）。名前で言い切る
        label: "$(check-all) 多いほうへまとめて揃える",
        value: "majority",
      },
      {
        label: "$(list-ordered) 1組ずつ決める",
        value: "each",
      },
      cancelItem(),
    ],
    title: `${count}組を選びました — どう決めますか`,
    placeHolder: "自動では書き換えません。指摘を作るだけです",
    remember: { id: "decision.notationVariants" },
  });
}

/** 出現の多い表記。`forms` は多い順に並んでいる */
function majorityForm(group: NotationVariantGroup): string | null {
  // 数字の組（0〜9をまとめた1組）は「多い方」で決められない——数字ごとに
  // 置換先が違うからである。この組は全角へ促すためにあるので、全角を採る
  if (group.kind === "digit_width") return DIGIT_WIDTH_FULL;
  return group.forms[0]?.surface ?? null;
}

/**
 * その表記を、選んだ揃え先へ直した形。**直すものが無ければ `undefined`。**
 *
 * ふつうの組は「選んだ表記そのもの」へ揃えるので、選んだ表記自身だけを
 * 飛ばせばよい。数字の組だけは `keep` が幅の印なので、**出現ごとに
 * 置換先を計算する**（3→３、5→５）。元からその幅の表記は候補に出さない。
 */
function replacementFor(
  group: NotationVariantGroup,
  surface: string,
  keep: string
): string | undefined {
  if (group.kind === "digit_width" && isDigitWidthTarget(keep)) {
    return digitWidthReplacement(surface, keep);
  }
  return surface === keep ? undefined : keep;
}

/** 半角・全角それぞれの出現数（数字の組の見せ方に使う） */
function digitWidthCounts(group: NotationVariantGroup): {
  half: number;
  full: number;
} {
  let half = 0;
  let full = 0;
  for (const form of group.forms) {
    if (isHalfWidthDigit(form.surface)) half += form.occurrences.length;
    if (isFullWidthDigit(form.surface)) full += form.occurrences.length;
  }
  return { half, full };
}

/**
 * どの表記に揃えるかを選ばせる。
 *
 * 戻り値は「選んだ表記」「この組はやめる（null）」「中止（undefined）」。
 * 出現の多い表記を先に出すが、**既定で決め打ちはしない。**
 * 少ないほうが作者の新しい方針ということもある。
 */
async function pickTargetForm(
  group: NotationVariantGroup
): Promise<string | null | undefined> {
  const total = group.forms.reduce(
    (sum, form) => sum + form.occurrences.length,
    0
  );

  const items: Array<{ label: string; description?: string; keep: string | null }> =
    group.kind === "digit_width"
      ? digitWidthItems(group)
      : group.forms.map((form) => ({
          label: `「${formLabel(form)}」に揃える`,
          // 数だけ置く。「書き換える候補として出します」は全行同じなので言わない。
          // 公用文の書き方には印だけ添える（参考。既定は変えない。設計書6.8.9）
          description:
            `${form.occurrences.length}回（他に${total - form.occurrences.length}箇所）` +
            (group.reference?.officialSurface === form.surface ? "・公用文の書き方" : ""),
          keep: form.surface,
        }));
  items.push({
    label: "$(close) どちらも直さない",
    keep: null,
  });

  const picked = await showQuickPickKeepingFocus([...items, cancelItem()], {
    title: `${group.label} — どちらに揃えますか`,
    placeHolder: "選んだ表記に合わせる指摘を作ります（自動では書き換えません）",
    ignoreFocusOut: true,
  });
  // 取りやめ（undefined）は「残りも見ない」。「どちらも直さない」（null）とは別
  if (!picked || !("keep" in picked)) return undefined;
  return picked.keep;
}

/**
 * 数字の組の選択肢は、**表記ではなく幅で出す**（作者の指示、2026-09-12）。
 *
 * 0〜9を1組にまとめたので「『3』に揃える」を数字ごとに並べると、
 * 選択肢が最大20個になる。どちらの幅へ寄せるかは1回で決まる話である。
 */
function digitWidthItems(
  group: NotationVariantGroup
): Array<{ label: string; description?: string; keep: string | null }> {
  const { half, full } = digitWidthCounts(group);
  return [
    {
      label: "$(arrow-right) 全角に揃える（１２３…）",
      description: `半角 ${half}箇所`,
      keep: DIGIT_WIDTH_FULL,
    },
    {
      label: "$(arrow-left) 半角に揃える（123…）",
      description: `全角 ${full}箇所`,
      keep: DIGIT_WIDTH_HALF,
    },
  ];
}

function exampleOf(group: NotationVariantGroup): string {
  const first = group.forms[0]?.occurrences[0];
  if (!first) return "";
  const name = path.basename(first.filePath);
  return `${name} ${first.line}行目: ${first.lineText.trim().slice(0, 60)}`;
}

/**
 * 「AIに訊く」へ渡す材料を組み立てる（設計書6.73）。
 *
 * **数と出現例の両方を渡す。** 数だけでは「多いほうに揃える」しか言えず、
 * それはAIに訊くまでもない。出現例があれば、会話文だけ別の書き方をして
 * いる（＝わざと揺らしている）ことも読み取れる。
 *
 * 本文そのものは送らない。**渡すのはこの組に関わる行だけ**である。
 */
function notationMaterial(group: NotationVariantGroup): NotationAdviceGroup {
  return {
    label: group.label,
    forms: group.forms.map((form) => ({
      surface: form.surface,
      count: form.occurrences.length,
      excerpts: form.occurrences
        .slice(0, NOTATION_ADVICE_EXCERPTS_PER_FORM)
        .map((occurrence) =>
          occurrence.lineText.trim().slice(0, NOTATION_ADVICE_EXCERPT_MAX_CHARS)
        )
        .filter(Boolean),
    })),
  };
}

/** 1か所ぶんの指摘を組む（試験が、パネルへ渡る形をそのまま通せるよう外へ出してある） */
export function buildNotationIssue(
  group: NotationVariantGroup,
  occurrence: { filePath: string; line: number; lineText: string; column: number },
  from: string,
  to: string,
  material: NotationAdviceGroup
): NotationCheckIssue {
  return {
    filePath: occurrence.filePath,
    // 無視の記録が本文の編集で消えないよう、内容ハッシュではなく
    // 「どのファイルのどの組か」で固定する
    chunkHash: `notation:${path.basename(occurrence.filePath)}:${group.key}`,
    line: occurrence.line,
    ...uniqueTargetOf(occurrence.lineText, occurrence.column, from.length, undefined, to),
    target: from,
    suggestion: to,
    reason:
      `表記ゆれ（「${surfaceLabel(group, to)}」に揃える）。` +
      "意図して使い分けている場合は無視してください。" +
      // 公用文の書き方は出典つきの参考として添える（作者の答え 2026-12-06。設計書6.8.9）
      (group.reference ? describeKoyobunReference(group.reference) : ""),
    // 揃える方針は作者が選んでいるが、語の切れ目の判定は機械なので
    // 断定はしない。既定で隠れる low にはせず medium にする
    confidence: "medium",
    // **どの組から出た指摘かを添える**（設計書6.73）。作者が「AIに訊く」を
    // 押したとき、これが無ければ何を訊けばよいか分からない
    notation: material,
  };
}

async function loadProperNouns(work: WorkEntry): Promise<string[]> {
  const [characters, abilities, locations, organizations] = await Promise.all([
    new CharacterStore(work).loadAll(),
    createAbilityStore(work).loadAll(),
    createLocationStore(work).loadAll(),
    createOrganizationStore(work).loadAll(),
  ]);

  // シリーズでつないだ作品の名前も固有名詞として扱う（設計書6.95.3）。
  // **名前だけを借りる。** 表記が作品をまたいで揃うようにするためで、
  // 相手の中身は読んでいない
  const seriesTerms = await loadSeriesTerms(work);

  return [
    ...characters.characters.flatMap((record) => [record.name, ...record.aliases]),
    ...abilities.records.flatMap((record) => [record.name, ...record.aliases]),
    ...locations.records.flatMap((record) => [record.name, ...record.aliases]),
    ...organizations.records.flatMap((record) => [record.name, ...record.aliases]),
    ...seriesTerms.map((term) => term.text),
  ]
    .map((name) => name.trim())
    .filter(Boolean);
}

/**
 * 終わったときに何が起きたかを伝える（設計書6.8.9）。
 *
 * **0件のときこそ、理由が要る。** パネルが空のままだと、作者は
 * 壊れていると受け取る。実際に「表記ゆれが提案パネルに出ません」と
 * 報告があった（2026-08-21）。
 *
 * @param shown 提案パネルに実際に残った件数（設計書6.8）。
 *   **検知が作った件数（`result.issues.length`）を言わない**——前に
 *   適用済み・解消済みだったものまで数えると、パネルの見出しと食い違う。
 *   引数で受けるのは、それを数えられるのがパネル側だけだからである
 *   （既定値を置くと、渡し忘れが古い数え方として黙って残る）
 */
export function describeNotationResult(
  result: NotationCheckRunResult,
  shown: IncomingCount
): string {
  if (result.groupCount === 0) {
    return describeNoGroups(result.keptGroupCount);
  }

  if (result.issues.length > 0) {
    const counted = describeCheckRunCounts({
      shown: shown.remaining,
      alreadyHandled: shown.handled,
      // **無視の記録で落とした分は、ここへ入れない。** `rejected` は
      // 「理由は操作ログ」と案内する枠だが、この分の次の手は
      // 「指摘対象外を管理」から外すことなので、下で名指しする
      rejected: 0,
    });
    const parts = [
      `${result.groupCount}組のうち${result.unifiedCount}組を揃え、` +
        "提案パネルに出しました。",
      `${counted.join(" / ")}。`,
    ];
    if (result.dismissedCount > 0) {
      parts.push(`（見送った分 ${result.dismissedCount}件は除いています）`);
    }
    // **2つの置き場を混ぜない。** 外し方が違うので、別の文にして名指しする
    if (result.keptGroupCount > 0) {
      parts.push(
        `（「今後直さない」に登録済みの組 ${result.keptGroupCount}組は除いています）`
      );
    }
    if (result.stoppedEarly) {
      parts.push("途中で閉じたので、そこから先の組は見ていません。");
    }
    return parts.join("");
  }

  // ここから下は、指摘が0件だったときの理由
  if (result.stoppedEarly) {
    return (
      "指摘は作られませんでした。揃える表記を選ぶ前に閉じたためです。" +
      "もう一度実行してください。"
    );
  }
  if (result.unifiedCount === 0) {
    return (
      `選んだ${result.selectedCount ?? 0}組は、すべて「どちらも直さない」になりました。` +
      "指摘は作られていません。"
    );
  }
  if (result.dismissedCount > 0) {
    // **`dismissedCount` は［見送る］（もとの「無視」）ボタンの記録**（`TypoDismissedHistory`）で
    // あって、「今後直さない」（`設定/keep_words.json`）ではない。外す場所も
    // 違うので、「指摘対象外を管理」へ案内すると作者はそこで何も見つけられない
    const parts = [
      `${result.unifiedCount}組を揃えることにしましたが、` +
        `${result.dismissedCount}件はすべて以前「見送る」にしたものでした。`,
    ];
    if (result.keptGroupCount > 0) {
      parts.push(
        `（「今後直さない」に登録済みの組 ${result.keptGroupCount}組も除いています。` +
          "「指摘対象外管理」から外せます）"
      );
    }
    return parts.join("");
  }
  return "指摘は作られませんでした。選んだ組では書き換える箇所がありませんでした。";
}
