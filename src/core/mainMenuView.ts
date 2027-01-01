import { findAction, isItemVisibleInRuntime, REQUIRES_WORK_HINT, type ActionItem } from "./actionTree";
import type { EditorProgress, EditorStatusLine, EditorStepMark } from "./editorProgress";
import {
  buildMenuCategories,
  collectItems,
  describeMenuItem,
  findMenuPlace,
  fitsWork,
  MENU_SEARCH_LIMIT,
  type MainMenuInput,
  type MainMenuItem,
  type MainMenuItemState,
} from "./mainMenuModel";
import { resolveEditorEntry } from "./menuPath";
import {
  EDITOR_END_WORK_COMMAND,
  EDITOR_JOIN_COMMAND,
  EDITOR_MENU_BACK_COMMAND,
  EDITOR_MENU_HELP,
  EDITOR_MENU_LABELS,
  EDITOR_STEP_DEFS,
  EDITOR_WORK_COMMAND,
  type EditorStepDef,
} from "./stepDefs";
import { menuVersionLabel } from "./versionLabel";
import { DETAIL_MENU_ARGS, FRONT_MANUSCRIPT_COMMANDS } from "./workTarget";

/**
 * メニューの画面（WebView）との受け渡しと、押された操作を動かしてよいかの判定
 * （設計書6.124.5 の「2-2 の決まり」）。
 *
 * 画面へ渡すのは「描く物」だけで、画面は並びも灰色も決めない。画面から届いた物は
 * 信用しない——形を確かめて読み（`parseMenuMessage`）、**いま画面に出している物か、
 * 画面が見せていた作品と今の作品が同じか**を見てから動かす（`judgeMenuPress`）。
 * 「出している物」は `ACTION_TREE` から作り直さず、最後に渡した「描く物」から集める。
 * 作り直すと、編集者の手順や探した答えのように、分類の外に出した物が漏れる。
 *
 * VS Code API に依存しない。
 */

/* ───────── 描く物（拡張機能 → 画面） ───────── */

/** 押せる物1つ */
export interface MenuButton {
  /** 画面の中での見分け。同じ操作が2か所に出ることがあるので、コマンド名とは別に持つ */
  readonly key: string;
  readonly command: string;
  readonly label: string;
  /** 探した答えに同じ名前が並ぶときだけ、見分けるために名前の後ろへ出す補足（矛盾検知が2つある） */
  readonly suffix?: string;
  readonly icon: string;
  readonly count: number;
  readonly usesAI: boolean;
  readonly state: MainMenuItemState;
  /** 灰色のわけ（短い）。形式だけが合わない操作では、押せるまま添える */
  readonly hint?: string;
  /** 次にすること */
  readonly nextStep?: string;
  /**
   * 選んだ作品に合わなくて灰色の物。わけは名前の後ろに出さず、押したときに出す——同じわけの行が
   * 何十も並びうるため（作者の決定 2026-12-26、台帳 D0084「クリックで理由が出る」）
   */
  readonly unfit?: true;
  /** 探した答えに添える、説明の1行目 */
  readonly summary: string;
  /** 重ねたときに出す説明の全部 */
  readonly tip: string;
  /** 読み上げの名前（AI・件数・灰色のわけを含む） */
  readonly name: string;
}

export interface MenuWorkRow {
  readonly id: string;
  readonly title: string;
  /** 題の右に添える短い字（同じ題の作品を見分けるフォルダー名）。無ければ出さない */
  readonly note?: string;
}

/** 作品の選び手 */
export interface MenuWorkPicker {
  readonly key: string;
  readonly selectedId: string | null;
  /** 選んだ作品の題。選んでいなければ「作品選択」 */
  readonly title: string;
  /** 同じ題の作品がほかにもあるときに、選んだ作品を見分ける字 */
  readonly note?: string;
  readonly rows: readonly MenuWorkRow[];
  /** 作品が1つも無いときに、並びの代わりに出す文 */
  readonly empty?: string;
  /** 作品の並びの下に置く操作（作品が無いときの登録の入口・編集者モードの追加と登録解除） */
  readonly actions: readonly MenuButton[];
  /** 作者が開けなくても、開いて見せるか（選ぶ作品が無く、中の入口が次の一手のとき） */
  readonly open: boolean;
}

export interface MenuSectionView {
  readonly label?: string;
  readonly items: readonly MenuButton[];
}

export interface MenuCategoryView {
  readonly label: string;
  readonly icon: string;
  /** 中の件数の合計。閉じていても、溜まっていることが分かるようにする */
  readonly count: number;
  readonly sections: readonly MenuSectionView[];
}

export interface MenuEditorStep {
  readonly key: string;
  readonly label: string;
  readonly tip: string;
  readonly mark: EditorStepMark;
  readonly markIcon: string;
  /** 印の言葉と、その一言（「次はここ・未取得 2」） */
  readonly markText: string;
  /** 中の操作が1つだけの手順。行そのものを押す */
  readonly button?: MenuButton;
  readonly items: readonly MenuButton[];
  /** 作者が開け閉めしていないときに、開いておくか */
  readonly open: boolean;
}

/** 編集者モードのときだけ出す中身 */
export interface MenuEditorView {
  readonly status: readonly EditorStatusLine[];
  readonly steps: readonly MenuEditorStep[];
  readonly help: { readonly key: string; readonly label: string; readonly items: readonly MenuButton[] };
  readonly back: MenuButton;
}

export interface MainMenuView {
  /** ビューの見出しの脇に出すバージョン。画面の中には描かない */
  readonly version?: string;
  readonly works: MenuWorkPicker;
  readonly quick: readonly MenuButton[];
  readonly editor?: MenuEditorView;
  readonly categories: readonly MenuCategoryView[];
}

/** 探した答え */
export interface MenuFound {
  /** 画面が送ってきた字そのまま。画面は、いまの欄の字と違う答えを捨てる */
  readonly query: string;
  readonly items: readonly MenuButton[];
  /** 答えの下に添える文（見つからない・多くて全部は出していない） */
  readonly note?: string;
}

/** 光らせる物の場所。画面は、書いてある所を開いてから `key` の物を光らせる */
export interface MenuSpot {
  readonly key: string;
  readonly command: string;
  readonly openWorks?: true;
  readonly openStep?: string;
  readonly openCategory?: string;
  /** いまの並びに無い操作。探す欄に名前を入れた形で、この1件だけを出す */
  readonly found?: MenuFound;
}

/** 動かさなかったわけ */
export interface MenuRefusal {
  readonly reason: "unknown" | "blocked" | "work" | "failed";
  readonly title: string;
  readonly nextStep: string;
}

export type MenuToScreen =
  | { readonly type: "view"; readonly view: MainMenuView }
  | { readonly type: "found"; readonly found: MenuFound }
  | { readonly type: "spotlight"; readonly spot: MenuSpot }
  /** 光を消す。`drop` があれば、光らせるために探す欄へ入れた字も消す（作者が打ち替えていなければ） */
  | { readonly type: "spotlightOff"; readonly drop?: string }
  | { readonly type: "refused"; readonly refusal: MenuRefusal }
  /** 隠れていた画面がまた見えた。生きていれば `ready` を返してもらう */
  | { readonly type: "hello" };

/* ───────── 描く物を組む ───────── */

/**
 * 作品の並び。**題が同じ作品にだけ**、見分けの付くフォルダー名を添える（同じなら上の階層も）。
 * どれを選んでも同じ題では、別の作品で操作を動かしても気づけない
 */
export function menuWorkRows(
  works: readonly { readonly id: string; readonly title: string; readonly folderPath: string }[]
): MenuWorkRow[] {
  const folders = works.map((work) => work.folderPath.split(/[\\/]+/).filter((part) => part !== ""));
  const tail = (index: number, depth: number): string => folders[index].slice(-depth).join("/");
  return works.map(({ id, title }, index) => {
    const same = works.flatMap((other, at) => (at !== index && other.title.trim() === title.trim() ? [at] : []));
    if (same.length === 0) return { id, title };
    let depth = 1;
    while (depth < folders[index].length && same.some((at) => tail(at, depth) === tail(index, depth))) depth += 1;
    return { id, title, note: tail(index, depth) };
  });
}

/** いまの状態。読み集めるのは拡張機能の側（ここは並べるだけ） */
export interface MainMenuState
  extends Pick<MainMenuInput, "mode" | "runtimeAllowsProcesses" | "column" | "kind" | "counts" | "aiGray" | "onItemFailure"> {
  /** 選べる作品。編集者モードでは参加した作品だけ */
  readonly works: readonly MenuWorkRow[];
  readonly selectedId?: string;
  readonly version?: string;
  /** 編集者モードの進み具合。読めていなければ、どの手順も「まだ」 */
  readonly editor?: {
    readonly progress?: EditorProgress;
    readonly lines: readonly EditorStatusLine[];
  };
}

/** 作品を選ぶ操作（名前だけの行）。前の2つのメニューの行のコマンドで、案内が名指しすることがある */
const CHOOSE_WORK_COMMANDS: ReadonlySet<string> = new Set(["novelai.chooseStepWork", EDITOR_WORK_COMMAND]);

/**
 * よく使う4つ。名前は短くし、並びは作者が決めた試作のまま（作者の決定、2026-12-25）。
 * 作品フォルダーを開く操作は `ACTION_TREE` に無い（作品一覧の右クリックにだけある）ので、ここで持つ
 */
const OPEN_FOLDER_ITEM: ActionItem = {
  kind: "action",
  command: "novelai.openWorkFolder",
  label: "フォルダー",
  icon: "folder-opened",
  requiresWork: true,
  detail: "作品のフォルダーを開く",
};
const QUICK: ReadonlyArray<{ readonly command: string; readonly label: string; readonly icon: string }> = [
  { command: "novelai.saveAndSync", label: "保存・同期", icon: "sync" },
  { command: "novelai.openChat", label: "AIに相談", icon: "comment" },
  { command: "novelai.openSceneMemos", label: "校正・メモ", icon: "checklist" },
  { command: OPEN_FOLDER_ITEM.command, label: OPEN_FOLDER_ITEM.label, icon: OPEN_FOLDER_ITEM.icon },
];

/**
 * 作品が1つも無いときの登録の入口。作品一覧の案内（`package.json` の `viewsWelcome`）と同じ4つを
 * 同じ順で出す（2つの場所で言うことが違うと、どちらを押せばよいか迷う）
 */
export const REGISTER_WORK_COMMANDS: readonly string[] = [
  "novelai.importWorkFromZip",
  "novelai.addWork",
  "novelai.createWork",
  "novelai.addWorkFromGithub",
];
/** 始め方を訊かずに作る入口。`ACTION_TREE` にあるのは、始め方を選んだ2つだけ */
const CREATE_WORK_ITEM: ActionItem = {
  kind: "action",
  command: "novelai.createWork",
  label: "新規作品を作成",
  icon: "new-folder",
  requiresWork: false,
  detail: "名前と種類を決めて、新しい作品を作る",
};

const EDITOR_JOIN_ITEM: ActionItem = {
  kind: "action",
  command: EDITOR_JOIN_COMMAND,
  label: EDITOR_MENU_LABELS.addWork,
  icon: "add",
  requiresWork: false,
  detail:
    "作者から届いたリンクを貼って、作品を受け取る\n\n・招待の受諾・ダウンロード・登録まで1回で済む",
};
const EDITOR_END_ITEM: ActionItem = {
  kind: "action",
  command: EDITOR_END_WORK_COMMAND,
  label: EDITOR_MENU_LABELS.endWorkRow,
  icon: "close",
  requiresWork: true,
  detail:
    "選んでいる作品の登録を解除する\n\n・ダウンロードしたフォルダーはそのまま残る\n\n" +
    "・提案を返していなければ、先に「6. 校閲終了・作者へ返却」",
};

/** 作品がまだ無い編集者に出す灰色のわけ。編集者は登録でなく、参加で作品を受け取る */
export const EDITOR_JOIN_FIRST_HINT = "作品を受け取ると使えます";

const NO_WORK_LABEL = "作品選択";

function selectedRow(state: MainMenuState): MenuWorkRow | undefined {
  return state.works.find((work) => work.id === state.selectedId);
}

/** 並びを決める部品（`mainMenuModel.ts`）へ渡す形にする */
export function menuInputOf(state: MainMenuState): MainMenuInput {
  return {
    hasSelectedWork: selectedRow(state) !== undefined,
    hasAnyWork: state.works.length > 0,
    mode: state.mode,
    runtimeAllowsProcesses: state.runtimeAllowsProcesses,
    ...(state.column ? { column: state.column } : {}),
    ...(state.kind ? { kind: state.kind } : {}),
    ...(state.counts ? { counts: state.counts } : {}),
    ...(state.aiGray ? { aiGray: state.aiGray } : {}),
    ...(state.onItemFailure ? { onItemFailure: state.onItemFailure } : {}),
  };
}

/** 説明は Markdown で書かれている。画面は素の字で出すので、印だけを落とす */
function plain(text: string): string {
  return text.replace(/\*\*|`/g, "").replace(/\n{2,}/g, "\n").trim();
}

function toButton(item: MainMenuItem, key: string, state: MainMenuState, over: { label?: string; icon?: string } = {}): MenuButton {
  const label = over.label ?? item.label;
  let { hint, nextStep } = item;
  if (hint === REQUIRES_WORK_HINT && state.mode === "editor") {
    hint = EDITOR_JOIN_FIRST_HINT;
    nextStep = `メニューのいちばん上の「${EDITOR_MENU_LABELS.join}」から受け取ってください。`;
  }
  const detail = plain(item.detail);
  return {
    key,
    command: item.command,
    label,
    icon: over.icon ?? item.icon,
    count: item.count,
    usesAI: item.usesAI,
    state: item.state,
    ...(hint ? { hint } : {}),
    ...(nextStep ? { nextStep } : {}),
    ...(item.unfit ? { unfit: true as const } : {}),
    summary: detail.split("\n")[0],
    tip: [
      item.note ? `${label}（${item.note}）` : label,
      hint ? `${hint}。${nextStep ?? ""}` : "",
      // お金がかかることは、名前や並びでは伝わらないので落とさない（設計書6.82.1）
      item.usesAI ? "AIを使う（クラウドのAIは実行のたびに課金）" : "",
      detail,
      item.count > 0 ? `未反映: ${item.count} 件` : "",
    ]
      .filter((line) => line !== "")
      .join("\n"),
    name: [
      item.note ? `${label}（${item.note}）` : label,
      item.usesAI ? "AIを使う" : "",
      item.count > 0 ? `${item.count}件` : "",
      hint ?? "",
    ]
      .filter((part) => part !== "")
      .join("、"),
  };
}

/** 操作を順に押せる物にする。組み立てられなかった物だけを落とす */
function toButtons(
  items: readonly ActionItem[],
  keyOf: (item: ActionItem) => string,
  input: MainMenuInput,
  state: MainMenuState
): MenuButton[] {
  return collectItems(
    items,
    (item) => item.command,
    (item) => toButton(describeMenuItem(item, input), keyOf(item), state),
    input.onItemFailure
  );
}

function workActions(state: MainMenuState): ActionItem[] {
  if (state.mode === "editor") return [EDITOR_JOIN_ITEM, ...(selectedRow(state) ? [EDITOR_END_ITEM] : [])];
  if (state.works.length > 0) return [];
  return REGISTER_WORK_COMMANDS.flatMap(
    (command) => (command === CREATE_WORK_ITEM.command ? CREATE_WORK_ITEM : findAction(command)) ?? []
  ).filter((item) => isItemVisibleInRuntime(item, state.runtimeAllowsProcesses));
}

function buildWorks(state: MainMenuState, input: MainMenuInput): MenuWorkPicker {
  const selected = selectedRow(state);
  return {
    key: "work",
    selectedId: selected?.id ?? null,
    title: selected?.title ?? NO_WORK_LABEL,
    ...(selected?.note ? { note: selected.note } : {}),
    // 登録簿の行がそのまま渡ってきても、画面へ出すのは要る欄だけにする（フォルダーの場所などを渡さない）
    rows: state.works.map(({ id, title, note }) => ({ id, title, ...(note ? { note } : {}) })),
    ...(state.works.length === 0
      ? { empty: state.mode === "editor" ? "参加している作品はありません" : "登録した作品はありません" }
      : {}),
    actions: toButtons(workActions(state), (item) => `work:${item.command}`, input, state),
    // 編集者の最初の一手は、欄の外（`quick`）にも出ているので開かない
    open: state.mode !== "editor" && state.works.length === 0,
  };
}

function buildQuick(state: MainMenuState, input: MainMenuInput): MenuButton[] {
  if (state.mode === "editor") {
    // 参加した作品がまだ無い人の最初の一手。一覧を開かなくても見える所に出す（設計書5.6.6）
    return state.works.length > 0
      ? []
      : toButtons([EDITOR_JOIN_ITEM], () => `quick:${EDITOR_JOIN_COMMAND}`, input, state);
  }
  return collectItems(
    QUICK,
    (quick) => quick.command,
    (quick) => {
      const item = quick.command === OPEN_FOLDER_ITEM.command ? OPEN_FOLDER_ITEM : findAction(quick.command);
      if (!item) return undefined;
      if (!fitsWork(item.command, input)) return undefined;
      const button = toButton(describeMenuItem(item, input), `quick:${quick.command}`, state, quick);
      // 作品の要る操作は、作品を選んでいない間は出さない。合わない形式・種類の作品でも出さない
      // （ここは近道で、同じ操作は分類の中に灰色で並ぶ）
      return button.state === "blocked" ? undefined : button;
    },
    input.onItemFailure
  );
}

const MARKS: Readonly<Record<EditorStepMark, { readonly icon: string; readonly word: string }>> = {
  done: { icon: "pass-filled", word: "済み" },
  next: { icon: "arrow-circle-right", word: "次はここ" },
  todo: { icon: "circle-large-outline", word: "まだ" },
};

function buildEditor(state: MainMenuState, input: MainMenuInput): MenuEditorView {
  // 手順は作品の種類・形式で減らさない（前の編集者メニューと同じ。頼まれた校閲の順なので）
  const { column: _column, kind: _kind, ...stepInput } = input;
  const button = (item: ActionItem, key: string): MenuButton => toButton(describeMenuItem(item, stepInput), key, state);
  const selected = selectedRow(state) !== undefined;
  const progress = selected ? state.editor?.progress : undefined;
  const step = (def: EditorStepDef): MenuEditorStep => {
    const mark = progress?.marks[def.key] ?? "todo";
    const note = progress?.notes[def.key] ?? "";
    const items = def.entries.flatMap((entry) => resolveEditorEntry(entry) ?? []);
    const single = def.entries.length === 1 ? items[0] : undefined;
    return {
      key: `step:${def.key}`,
      label: def.label,
      tip: plain(def.detail),
      mark,
      markIcon: MARKS[mark].icon,
      markText: note ? `${MARKS[mark].word}・${note}` : MARKS[mark].word,
      ...(single ? { button: button({ ...single, label: def.label }, `step:${def.key}`) } : {}),
      items: single ? [] : toButtons(items, (item) => `step:${def.key}:${item.command}`, stepInput, state),
      open: mark === "next",
    };
  };
  const back: ActionItem = {
    kind: "action",
    command: EDITOR_MENU_BACK_COMMAND,
    label: EDITOR_MENU_LABELS.back,
    icon: "arrow-swap",
    requiresWork: false,
    detail: "この環境を、自分の作品を書く使い方へ戻す\n\n・いつでも編集者モードへ切り替え直せる",
  };
  return {
    status: selected ? (state.editor?.lines ?? []) : [],
    steps: collectItems(EDITOR_STEP_DEFS, (def) => `step:${def.key}`, step, input.onItemFailure),
    help: {
      key: "step:help",
      label: EDITOR_MENU_LABELS.help,
      items: toButtons(
        EDITOR_MENU_HELP.flatMap((entry) => resolveEditorEntry(entry) ?? []),
        (item) => `step:help:${item.command}`,
        stepInput,
        state
      ),
    },
    back: button(back, "step:back"),
  };
}

/** 描く物の全部を組む */
export function buildMainMenuView(state: MainMenuState): MainMenuView {
  const input = menuInputOf(state);
  const version = menuVersionLabel(state.version);
  return {
    ...(version ? { version } : {}),
    works: buildWorks(state, input),
    quick: buildQuick(state, input),
    ...(state.mode === "editor" ? { editor: buildEditor(state, input) } : {}),
    categories: buildMenuCategories(input).map((category) => {
      const all = category.sections.flatMap((section) => section.items);
      return {
        label: category.label,
        icon: category.icon,
        count: all.reduce((sum, item) => sum + item.count, 0),
        sections: category.sections.map((section) => ({
          ...(section.label ? { label: section.label } : {}),
          items: collectItems(
            section.items,
            (item) => item.command,
            (item) => toButton(item, `item:${item.command}`, state),
            input.onItemFailure
          ),
        })),
      };
    }),
  };
}

/** 探した操作を、画面に出す答えにする。探し方そのものは呼ぶ側が渡す */
export function buildMenuFound(query: string, items: readonly MainMenuItem[], state: MainMenuState): MenuFound {
  const sameName = (label: string): boolean => items.filter((item) => item.label === label).length > 1;
  return {
    query,
    items: collectItems(
      items,
      (item) => item.command,
      (item) => ({
        ...toButton(item, `found:${item.command}`, state),
        ...(item.note && sameName(item.label) ? { suffix: item.note } : {}),
      }),
      state.onItemFailure
    ),
    ...(items.length === 0
      ? { note: "見つかりません。別の言葉でも探せます" }
      : items.length >= MENU_SEARCH_LIMIT
        ? { note: `${items.length}件まで出しています。言葉を足すと絞れます` }
        : {}),
  };
}

/* ───────── 光らせる ───────── */

/**
 * 1件だけ出す答えを作り直す。光らせたあとに作品が替わっても、わけを今の状態に合わせるため。
 * メニューから動かせない操作なら undefined
 */
export function buildMenuFoundOne(command: string, state: MainMenuState): MenuFound | undefined {
  const item = findAction(command);
  const input = menuInputOf(state);
  if (!item) return undefined;
  const described = collectItems(
    [item],
    () => command,
    (one) => (findMenuPlace(command, input) ? describeMenuItem(one, input) : undefined),
    input.onItemFailure
  );
  const { query, items } = buildMenuFound(item.label, described, state);
  return items.length > 0 ? { query, items } : undefined;
}

/**
 * 操作の場所を、いま出している「描く物」から答える。
 *
 * 編集者モードでは、いちばん上の手順を先に見る（編集者が見ているのはそこ）。どこにも
 * 並んでいなければ、探した形の1件にする。このメニューから動かせない操作だけ undefined
 */
export function locateMenuCommand(command: string, view: MainMenuView, state: MainMenuState): MenuSpot | undefined {
  if (CHOOSE_WORK_COMMANDS.has(command)) return { key: view.works.key, command };
  const inQuick = view.quick.find((button) => button.command === command);
  if (view.editor) {
    if (inQuick) return { key: inQuick.key, command };
    const inWorks = view.works.actions.find((button) => button.command === command);
    if (inWorks) return { key: inWorks.key, command, openWorks: true };
    for (const step of view.editor.steps) {
      if (step.button?.command === command) return { key: step.key, command };
      const item = step.items.find((button) => button.command === command);
      if (item) return { key: item.key, command, openStep: step.key };
    }
    const help = view.editor.help.items.find((button) => button.command === command);
    if (help) return { key: help.key, command, openStep: view.editor.help.key };
    if (view.editor.back.command === command) return { key: view.editor.back.key, command };
  }
  for (const category of view.categories) {
    // 作品に合わなくて灰色の物は、わけの見える探した形で光らせる（`findMenuPlace` と同じ決まり）
    const item = category.sections
      .flatMap((section) => section.items)
      .find((button) => button.command === command && !button.unfit);
    if (item) return { key: item.key, command, openCategory: category.label };
  }
  if (inQuick) return { key: inQuick.key, command };
  const found = buildMenuFoundOne(command, state);
  return found ? { key: found.items[0].key, command, found } : undefined;
}

/* ───────── 画面からの知らせ ───────── */

export type MenuFromScreen =
  /**
   * 描く用意ができた。`fresh` は、作り直された（前に送った物を持っていない）画面か。
   * 隠れていただけの画面は、欄に打ってあった字を添えて返す
   */
  | { readonly type: "ready"; readonly fresh: boolean; readonly query: string }
  /** `workId` は、画面が見せていた作品。選んでいなければ null */
  | { readonly type: "run"; readonly command: string; readonly workId: string | null }
  | { readonly type: "selectWork"; readonly id: string }
  | { readonly type: "closeWork"; readonly workId: string | null }
  | { readonly type: "search"; readonly query: string };

/** 探す字の長さの上限。貼り付けた長い文を、そのまま全部の操作と比べない */
export const MENU_QUERY_MAX = 200;

/** 画面から届いた物を読む。形の合わない物は undefined（捨てる） */
export function parseMenuMessage(raw: unknown): MenuFromScreen | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const message = raw as { type?: unknown; command?: unknown; workId?: unknown; id?: unknown; query?: unknown; fresh?: unknown };
  const workId = message.workId;
  const workIdOk = workId === null || (typeof workId === "string" && workId !== "");
  switch (message.type) {
    case "ready":
      return {
        type: "ready",
        fresh: message.fresh !== false,
        query: typeof message.query === "string" ? message.query.slice(0, MENU_QUERY_MAX) : "",
      };
    case "run":
      return typeof message.command === "string" && message.command !== "" && workIdOk
        ? { type: "run", command: message.command, workId: workId as string | null }
        : undefined;
    case "selectWork":
      return typeof message.id === "string" && message.id !== "" ? { type: "selectWork", id: message.id } : undefined;
    case "closeWork":
      return workIdOk ? { type: "closeWork", workId: workId as string | null } : undefined;
    case "search":
      return typeof message.query === "string" ? { type: "search", query: message.query.slice(0, MENU_QUERY_MAX) } : undefined;
    default:
      return undefined;
  }
}

/** いま画面に出している物 */
export interface MenuShown {
  readonly view?: MainMenuView;
  readonly found?: MenuFound;
  /** 光らせて出した1件（探した答えが入れ替わっても、画面には残っていることがある） */
  readonly spot?: MenuSpot;
}

/** 出している押せる物を全部集める */
export function shownMenuButtons(shown: MenuShown): MenuButton[] {
  const { view, found, spot } = shown;
  return [
    ...(view
      ? [
          ...view.works.actions,
          ...view.quick,
          ...(view.editor
            ? [
                ...view.editor.steps.flatMap((step) => [...(step.button ? [step.button] : []), ...step.items]),
                ...view.editor.help.items,
                view.editor.back,
              ]
            : []),
          ...view.categories.flatMap((category) => category.sections.flatMap((section) => section.items)),
        ]
      : []),
    ...(found?.items ?? []),
    ...(spot?.found?.items ?? []),
  ];
}

/** 作品が替わっていたので動かさなかった */
export const REFUSED_BY_WORK: MenuRefusal = {
  reason: "work",
  title: "作品が切り替わったため、実行していません",
  nextStep: "上の作品を確認してから、もう一度お試しください。",
};

/** 並びから外れた物を押した */
export const REFUSED_BY_LIST: MenuRefusal = {
  reason: "unknown",
  title: "メニューの内容が変わったため、実行していません",
  nextStep: "現在のメニューから、もう一度お試しください。",
};

/** 並びを読み集められなかった（理由はログに残る） */
export const REFUSED_BY_FAILURE: MenuRefusal = {
  reason: "failed",
  title: "メニューを読み込めませんでした",
  nextStep: "ヘルプの「ログ表示」に理由があります。VS Code のウィンドウを再読み込みしてください。",
};

export type MenuPressVerdict =
  | { readonly kind: "run"; readonly command: string; readonly args: readonly unknown[] }
  | { readonly kind: "refused"; readonly refusal: MenuRefusal };

/**
 * 押された操作を動かしてよいか。
 *
 * @param currentWorkId **押した時点**の作品。画面が見せていた作品と違えば動かさない。
 *   作品を選んでいないことも1つの状態として比べる
 */
export function judgeMenuPress(
  press: { readonly command: string; readonly workId: string | null },
  shown: MenuShown,
  currentWorkId: string | null
): MenuPressVerdict {
  const same = shownMenuButtons(shown).filter((button) => button.command === press.command);
  if (same.length === 0) return { kind: "refused", refusal: REFUSED_BY_LIST };
  if (press.workId !== currentWorkId) return { kind: "refused", refusal: REFUSED_BY_WORK };
  if (!same.some((button) => button.state !== "blocked")) {
    const { label, hint, nextStep } = same[0];
    return {
      kind: "refused",
      refusal: { reason: "blocked", title: `${label}：${hint ?? "いまは使えません"}`, nextStep: nextStep ?? "" },
    };
  }
  return { kind: "run", command: press.command, args: menuCommandArgs(press.command) };
}

/**
 * その操作へ渡す引数。作品が要る操作と、前に出ている原稿を書き換える操作には「作品名の見えているメニューから押した」印を付け、
 * コマンド登録の包みが、押した時点の選んだ作品に替える（`core/workTarget.ts`）。
 *
 * VS Code 本体の命令には付けない（知らない引数として届く）
 */
export function menuCommandArgs(command: string): readonly unknown[] {
  const item =
    findAction(command) ??
    [OPEN_FOLDER_ITEM, EDITOR_END_ITEM].find((one) => one.command === command) ??
    EDITOR_STEP_DEFS.flatMap((def) => def.entries)
      .flatMap((entry) => (typeof entry === "string" ? [] : (resolveEditorEntry(entry) ?? [])))
      .find((one) => one.command === command);
  const wantsWork = item?.requiresWork === true || FRONT_MANUSCRIPT_COMMANDS.has(command);
  return wantsWork && command.startsWith("novelai.") ? [DETAIL_MENU_ARGS] : [];
}
