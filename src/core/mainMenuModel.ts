import {
  ACTION_TREE,
  findAction,
  allActions,
  commandsHiddenForMode,
  disabledHint,
  explainDisabled,
  isAiGrayHint,
  isItemVisibleInRuntime,
  REQUIRES_WORK_HINT,
  type ActionCounter,
  type ActionItem,
} from "./actionTree";
import type { AiGrayReason } from "./aiReachability";
import { aiGrayReasonOfCommand } from "./aiReachability";
import type { WorkMode } from "./editorMode";
import {
  isCommandVisibleForColumn,
  isCommandVisibleForKind,
  kindFeatureOfCommand,
  kindMismatchMessage,
  scriptOnlyMessage,
  type WorkTypeColumn,
} from "./workTypeVisibility";
import type { WorkKindKey } from "../models/types";

/**
 * メニュー（作品を軸にした1つのメニュー）の並びを決める（設計書6.124.5 の 2-2 ア）。
 *
 * 操作の元は `ACTION_TREE` の1か所。ここは「いま、どれを、どんな形で出すか」だけを決め、
 * 画面（WebView）は受け取った物を描くだけにする。画面の側でも決めると、片方だけ直したときに
 * 「見えているのに押せない」「押せるのに見えない」が起きる。
 *
 * - **作品を選んでいるとき**は、作品に使う操作を並べる。その作品の種類・形式に合わない操作も、同じ所に
 *   灰色で並べ、押すとわけを出す（作者の決定 2026-12-26、台帳 D0084）。全作品に関わる操作は並べない
 * - **作品を選んでいないとき**は、全作品に関わる操作・環境設定・ヘルプだけを並べる
 * - **並べない操作も、探せば見つかる**（`searchMenu`）。いま使えない物は、わけを添える
 *
 * VS Code API に依存しない。
 */

/**
 * 作品を選んでいないときだけ並べる操作（作品を増やす・全部の作品を見る・この端末のつなぎ先）。
 *
 * 選んだ作品とは関わりが無いので、作品を選んでいる間に並べると、その作品に効くと読めてしまう
 */
export const ONLY_WITHOUT_WORK: ReadonlySet<string> = new Set([
  "novelai.showAllWorksWritingStats",
  "novelai.createWorkWithPlot",
  "novelai.createWorkFromManuscript",
  "novelai.collectUnregisteredWorks",
  "novelai.addWork",
  "novelai.importWorkFromZip",
  "novelai.importNoteBackup",
  "novelai.convertDocxToMarkdown",
  "novelai.addWorkFromGithub",
  "novelai.importWorkFromDrive",
  "novelai.googleDriveSetup",
  "novelai.googleDriveLogout",
  "novelai.switchMode",
  "novelai.joinAsEditor",
  "novelai.mergeIntoLibrary",
]);

/** 作品を選んでいても、いなくても並べる操作（分類の「環境設定」「ヘルプ」の、作品の要らない操作は、書かなくてもこれに入る） */
export const WITH_OR_WITHOUT_WORK: ReadonlySet<string> = new Set([
  "novelai.saveAndSync",
  "novelai.openChat",
  "novelai.runWriterDiagnosis",
]);

/** 作品の要らない操作を、作品を選んでいなくても並べる分類 */
const ALWAYS_GROUPS: ReadonlySet<string> = new Set(["環境設定", "ヘルプ"]);

/**
 * `hiddenFromActionList` の印があっても、このメニューには並べる操作。
 *
 * 前は簡単ステップメニューの段にだけ出ていた。段を無くしたので、並べないと入口が消える
 */
export const SHOWN_THOUGH_HIDDEN: ReadonlySet<string> = new Set([
  "novelai.openSceneMemos",
  "novelai.openChatPanel",
  "novelai.addForeshadow",
  "novelai.setForeshadowStatus",
  "novelai.copyForPosting",
]);

/** 作品を選べば使えるようになる物の理由。登録は済んでいるので「登録すると」とは言わない */
export const SELECT_WORK_HINT = "作品を選ぶと使えます";
/** 選んだ作品の種類には使わない物の理由 */
export const WORK_TYPE_HINT = "この作品では使いません";
/** 選んだ作品の形式には合わないが、押せば動く物に添える字 */
export const WORK_FORMAT_HINT = "この作品の形式では、ふだん使いません";
/** 変える所の名前は、メニューの元（`ACTION_TREE`）から引く。写すと、名前を替えた日に無い所を案内する */
const HOW_TO_CHANGE_FORMAT = `形式は、メニューの「${findAction("novelai.setPlotBasics")?.label ?? "形式・ジャンル"}」で変えられます。`;
const WORK_FORMAT_NEXT_STEP = `押せば、この作品で動きます。${HOW_TO_CHANGE_FORMAT}`;
/** 並びの灰色は押してもわけが出るだけなので、動かせる所（探す欄）を言う */
const WORK_FORMAT_LISTED_NEXT_STEP = `動かすときは、メニューの「操作を探す」に名前を入れて押してください。${HOW_TO_CHANGE_FORMAT}`;

/** 何を見て並びを決めるか */
export interface MainMenuInput {
  /** 選んだ作品があるか */
  readonly hasSelectedWork: boolean;
  /** 登録した作品が1つでもあるか */
  readonly hasAnyWork: boolean;
  readonly mode: WorkMode;
  /** 外部プロセス（git・Ollama）を起動できる環境か */
  readonly runtimeAllowsProcesses: boolean;
  /** 選んだ作品の形式の列。**読み終えていない・決めていないなら undefined（絞らない）** */
  readonly column?: WorkTypeColumn;
  /** 選んだ作品の種類。同じく undefined なら絞らない */
  readonly kind?: WorkKindKey;
  /** 選んだ作品の件数 */
  readonly counts?: (counter: ActionCounter) => number;
  /** AI に届かない理由（試験で差し替える） */
  readonly aiGray?: (command: string) => AiGrayReason | undefined;
  /** 1つの項目を組み立てられなかった。その項目だけを落としたことを、記録に残すための口 */
  readonly onItemFailure?: (command: string, error: unknown) => void;
}

/**
 * 1つずつ組み立てて集める。**1つの失敗で、ほかの項目まで欠けさせない**（実機確認 A-21 と同じ考え）。
 * 落とした物は `onItemFailure` へ知らせる
 */
export function collectItems<T, R>(
  entries: readonly T[],
  commandOf: (entry: T) => string,
  make: (entry: T) => R | undefined,
  onItemFailure: MainMenuInput["onItemFailure"]
): R[] {
  const made: R[] = [];
  for (const entry of entries) {
    try {
      const one = make(entry);
      if (one !== undefined) made.push(one);
    } catch (error) {
      onItemFailure?.(commandOf(entry), error);
    }
  }
  return made;
}

/**
 * 項目の押せ方。
 * - `ready`：押せる
 * - `aiGray`：AI に届かないので灰色。**押せる**（押すと確かめ直す。設計書6.120）
 * - `blocked`：押せない。わけと、次にすることを言う
 */
export type MainMenuItemState = "ready" | "aiGray" | "blocked";

export interface MainMenuItem {
  readonly command: string;
  readonly label: string;
  readonly icon: string;
  readonly detail: string;
  readonly note?: string;
  readonly description?: string;
  readonly usesAI: boolean;
  /** 未反映などの件数。無ければ 0 */
  readonly count: number;
  readonly state: MainMenuItemState;
  /** 灰色のわけ（短い）。形式だけが合わない操作では、押せるまま添える */
  readonly hint?: string;
  /** 次にすること */
  readonly nextStep?: string;
  /** 選んだ作品の種類・形式に合わないので、並びに灰色で置いた物。わけは押したときに出す */
  readonly unfit?: true;
}

export interface MainMenuSection {
  /** 小分類の名前。分類の直下の操作のまとまりには無い */
  readonly label?: string;
  readonly items: readonly MainMenuItem[];
}

export interface MainMenuCategory {
  readonly label: string;
  readonly icon: string;
  readonly sections: readonly MainMenuSection[];
}

/** その操作が、このメニューにそもそも載る物か（作品の選び方に関わらない） */
function isListed(item: ActionItem, input: MainMenuInput, hiddenByMode: ReadonlySet<string>): boolean {
  if (item.hiddenFromActionList && !SHOWN_THOUGH_HIDDEN.has(item.command)) return false;
  if (hiddenByMode.has(item.command)) return false;
  return isItemVisibleInRuntime(item, input.runtimeAllowsProcesses);
}

/** 選んだ作品の種類に合うか。合わない操作は、押しても命令の包みの関門が断る */
function fitsKind(command: string, input: MainMenuInput): boolean {
  return !input.hasSelectedWork || isCommandVisibleForKind(command, input.kind);
}

/** 選んだ作品の形式に合うか */
function fitsColumn(command: string, input: MainMenuInput): boolean {
  return !input.hasSelectedWork || !input.column || isCommandVisibleForColumn(command, input.column);
}

/** 選んだ作品の形式と種類に合うか（合わなければ、並びでは灰色にする）。作品を選んでいなければ絞らない */
export function fitsWork(command: string, input: MainMenuInput): boolean {
  return fitsKind(command, input) && fitsColumn(command, input);
}

/** 作品を選んでいるか・いないかで、いま並べる物か */
function fitsSelection(item: ActionItem, groupLabel: string, input: MainMenuInput): boolean {
  if (ONLY_WITHOUT_WORK.has(item.command)) return !input.hasSelectedWork;
  if (input.hasSelectedWork) return true;
  // ヘルプの中にも、作品が要る操作（相談ログ）がある
  return (ALWAYS_GROUPS.has(groupLabel) && !item.requiresWork) || WITH_OR_WITHOUT_WORK.has(item.command);
}

/** 選んだ作品の種類に合わないわけと、戻し方 */
function describeKindMismatch(item: ActionItem, kind: WorkKindKey | undefined): string {
  return !kind || kindFeatureOfCommand(item.command) === "scriptOnly"
    ? scriptOnlyMessage(item.label)
    : kindMismatchMessage(item.label, kind);
}

/** 1つの操作を、画面に出す形にする */
export function describeMenuItem(item: ActionItem, input: MainMenuInput): MainMenuItem {
  // 全作品に関わる操作の「作品が要る」は、登録が1つでもあれば足りる
  const hasWork = ONLY_WITHOUT_WORK.has(item.command) ? input.hasAnyWork : input.hasSelectedWork;
  const base = disabledHint(
    item,
    hasWork,
    input.mode,
    input.runtimeAllowsProcesses,
    input.aiGray ?? aiGrayReasonOfCommand
  );
  let hint = base;
  let nextStep = base ? explainDisabled(item, base) : undefined;
  if (base === REQUIRES_WORK_HINT && input.hasAnyWork) {
    hint = SELECT_WORK_HINT;
    nextStep = "メニューのいちばん上で、作品を選んでください。";
  } else if ((base === undefined || isAiGrayHint(base)) && !fitsKind(item.command, input)) {
    hint = WORK_TYPE_HINT;
    nextStep = describeKindMismatch(item, input.kind);
  }
  const state: MainMenuItemState = hint === undefined ? "ready" : isAiGrayHint(hint) ? "aiGray" : "blocked";
  // 形式だけの食い違いは、わけを添えるだけで塞がない（「メモ集から物語が生まれた」ような道を残す）
  if (state !== "blocked" && !fitsWork(item.command, input)) {
    hint ??= WORK_FORMAT_HINT;
    nextStep = nextStep ? `${nextStep}\n${WORK_FORMAT_HINT}。${WORK_FORMAT_NEXT_STEP}` : WORK_FORMAT_NEXT_STEP;
  }
  return {
    command: item.command,
    label: item.label,
    icon: item.icon,
    detail: item.detail,
    ...(item.note ? { note: item.note } : {}),
    ...(item.description ? { description: item.description } : {}),
    usesAI: item.usesAI === true,
    count: input.hasSelectedWork && item.counter && input.counts ? input.counts(item.counter) : 0,
    state,
    ...(hint ? { hint } : {}),
    ...(nextStep ? { nextStep } : {}),
  };
}

/**
 * 並びに置く形にする。選んだ作品に合わない操作は灰色にして、押したときにわけを出す（作者の決定
 * 2026-12-26、台帳 D0084「並べてグレーアウト。クリックで理由が出る」）。
 *
 * **形式だけが合わない操作も、並びの中では灰色にそろえる。** 押せるまま混ぜると、どれがこの作品に
 * 使う物かが並びから読めない。使いたい人の道は探す欄に残す（わけの中でそう言う）
 */
function listedMenuItem(item: ActionItem, input: MainMenuInput): MainMenuItem {
  const described = describeMenuItem(item, input);
  if (fitsWork(item.command, input)) return described;
  // 種類のほかのわけで押せない物（編集者モードで使わない等）は、そのわけのまま
  if (described.state === "blocked" && described.hint !== WORK_TYPE_HINT) return described;
  return {
    ...described,
    state: "blocked",
    unfit: true,
    ...(fitsKind(item.command, input)
      ? { hint: WORK_FORMAT_HINT, nextStep: WORK_FORMAT_LISTED_NEXT_STEP }
      : fitsColumn(item.command, input)
        ? {}
        : // 種類だけ変えても灰色のままなので、形式の変え方も言う
          { nextStep: `${described.nextStep ?? ""}\nこの作品の形式でも、ふだん使いません。${HOW_TO_CHANGE_FORMAT}`.trim() }),
    // 押せない物に件数を付けると、分類の合計だけが増えて片づけられない
    count: 0,
  };
}

/** 分類の並び。中身が全部隠れた小分類・分類は、見出しごと出さない（灰色の物だけなら、そのまま出す） */
export function buildMenuCategories(input: MainMenuInput): MainMenuCategory[] {
  const hiddenByMode = commandsHiddenForMode(input.mode);
  const categories: MainMenuCategory[] = [];
  for (const group of ACTION_TREE) {
    const pick = (items: readonly ActionItem[]): MainMenuItem[] =>
      collectItems(
        items,
        (item) => item.command,
        (item) =>
          isListed(item, input, hiddenByMode) && fitsSelection(item, group.label, input)
            ? listedMenuItem(item, input)
            : undefined,
        input.onItemFailure
      );
    const sections: MainMenuSection[] = [];
    let loose: ActionItem[] = [];
    const flush = (): void => {
      const items = pick(loose);
      if (items.length > 0) sections.push({ items });
      loose = [];
    };
    for (const entry of group.entries) {
      if (entry.kind === "action") {
        loose.push(entry);
        continue;
      }
      flush();
      const items = pick(entry.items);
      if (items.length > 0) sections.push({ label: entry.label, items });
    }
    flush();
    if (sections.length > 0) categories.push({ label: group.label, icon: group.icon, sections });
  }
  return categories;
}

/** ひらがな・カタカナ、全角・半角、大文字・小文字、間の空白を同じに見る */
function foldText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60))
    .replace(/\s+/g, "");
}

/** 探して出す数。これより多いときは、言葉を足して絞ってもらう */
export const MENU_SEARCH_LIMIT = 12;

/**
 * 探す欄の答え。名前に入っている物を先に、説明に入っている物をあとに並べる。
 *
 * **並べていない操作も対象にする**（作品を選んでいない・全作品に関わる）。
 * この環境で動かない物・別のモードの物・ほかの入口にまとめた旧い物は出さない
 */
export function searchMenu(query: string, input: MainMenuInput): MainMenuItem[] {
  const needle = foldText(query);
  if (needle === "") return [];
  const hiddenByMode = commandsHiddenForMode(input.mode);
  const byName: ActionItem[] = [];
  const byText: ActionItem[] = [];
  for (const item of allActions()) {
    if (item.supersededBy || hiddenByMode.has(item.command)) continue;
    if (!isItemVisibleInRuntime(item, input.runtimeAllowsProcesses)) continue;
    if (foldText(`${item.label}${item.note ?? ""}`).includes(needle)) byName.push(item);
    else if (foldText(`${item.description ?? ""}${item.detail}`).includes(needle)) byText.push(item);
  }
  return collectItems(
    [...byName, ...byText].slice(0, MENU_SEARCH_LIMIT),
    (item) => item.command,
    (item) => describeMenuItem(item, input),
    input.onItemFailure
  );
}

/** その操作を、いまのメニューのどこで見せるか */
export type MenuPlace =
  /** 分類を開けば並んでいる */
  | { readonly kind: "category"; readonly category: string; readonly section?: string }
  /** いまは並べていないか、灰色で並べている。探した形で1件だけ出す（わけは項目の `hint` に入る） */
  | { readonly kind: "search"; readonly item: MainMenuItem };

/**
 * 操作の場所を答える（相談や案内が、操作を光らせるときに使う）。
 *
 * **並べていない操作も「見当たりません」にしない。** 作品を選んでいるかで並びが替わるので、
 * 案内の指した操作がいまの並びに無いことは、ふつうに起きる。このメニューから動かせない物
 * （この環境で動かない・別のモードの操作・知らない操作）だけ undefined を返す。
 *
 * **作品に合わなくて灰色の物は、並びの中では光らせない**——並びではわけが押すまで見えず、形式だけが
 * 合わない物は押しても動かない。探した形なら、わけが見え、動かせる物は動く
 */
export function findMenuPlace(command: string, input: MainMenuInput): MenuPlace | undefined {
  for (const category of buildMenuCategories(input)) {
    for (const section of category.sections) {
      if (section.items.some((item) => item.command === command && !item.unfit)) {
        return {
          kind: "category",
          category: category.label,
          ...(section.label ? { section: section.label } : {}),
        };
      }
    }
  }
  const item = allActions().find((one) => one.command === command);
  if (!item || commandsHiddenForMode(input.mode).has(command)) return undefined;
  if (!isItemVisibleInRuntime(item, input.runtimeAllowsProcesses)) return undefined;
  return { kind: "search", item: describeMenuItem(item, input) };
}
