import { findAction, isItemVisibleInRuntime, menuEntries, type ActionItem } from "./actionTree";
import { entranceOf } from "./actionEntrance";
import { activeModeForGuide, isCommandAllowed, type WorkMode } from "./editorMode";
import { buildMenuCategories, type MainMenuCategory } from "./mainMenuModel";
import { processCommandsUsableHere } from "./processAvailability";
import {
  EDITOR_END_WORK_COMMAND,
  EDITOR_JOIN_COMMAND,
  EDITOR_MENU_BACK_COMMAND,
  EDITOR_MENU_HELP,
  EDITOR_MENU_LABELS,
  EDITOR_STEP_DEFS,
  EDITOR_WORK_COMMAND,
  type EditorMenuEntry,
} from "./stepDefs";
import type { MenuEntry } from "./menuMentions";

/**
 * 使い方の答えに添える「メニューの場所の図」（設計書6.118。作者の依頼、2026-11-05）。
 *
 * 作者の言葉：「光るのとメニューを開くだけではわかりにくいので、メニュー構造の模式図を
 * 出す等できればいいなと思いました」。
 *
 * ## 図はコードが作る。AIには書かせない
 *
 * 道順をAIに書かせると、無い分類や古い名前を混ぜる（実装ルール3）。ここでは
 * 画面の並びを決める関数（`buildMenuCategories`）と、編集者の手順の定義（`EDITOR_STEP_DEFS`）
 * そのものを歩いて組む。画面と同じ物を読むので、メニューを組み替えた日に図だけ古くなることがない。
 *
 * ## 最初の一押しから毎回全部
 *
 * 作者はスマホで読むことがあり、上の答えへ戻れない（2026-11-05 の作者の指摘）。
 * 図は毎回、左の端のアイコンから書く。前の図を指して省かない。
 *
 * ## 関数は1か所
 *
 * 相談パネルと MCP の両方がここを呼ぶ。`menuMentions.ts` と同じ理由で、写しを作ると
 * 「相談では図が出るのに外からは古い図が出る」という食い違いが起きる。
 *
 * VS Code に依らない（MCP の束からも読む）。
 */

/** 最初の一押し。左の端（アクティビティバー）にある、この拡張機能のアイコン */
export const MENU_PATH_START =
  "左の端の統合小説執筆環境のアイコン（キーボードと、芽の出た万年筆）";

/** 区画（横の枠に並ぶビュー）の名前。`package.json` の `views` の `name` と同じ字 */
const MENU_VIEW_NAME = "メニュー";

/**
 * メニューの中の、編集者の手順（編集者モードだけ）と分類。ビューは1つなので名前も同じになるが、
 * 手順の行は操作と違う名前で並ぶので、どちらを通る道かは分けて持つ
 */
export const MENU_SECTION_NAMES = {
  editorMenu: MENU_VIEW_NAME,
  actions: MENU_VIEW_NAME,
} as const;

/** 道がどこを通るか。`entrance` はメニューの外の入口（原稿エディターの中など） */
export type MenuPathPlace = keyof typeof MENU_SECTION_NAMES | "entrance";

export interface MenuPath {
  readonly place: MenuPathPlace;
  /**
   * 区画から目標までの名前（区画の名前を含む）。最初の一押し（`MENU_PATH_START`）は含めない。
   * 入口（`entrance`）のときは空
   */
  readonly trail: readonly string[];
  /** 目標と同じ階層に並ぶ名前（画面の順。目標を含む）。入口のときは空 */
  readonly siblings: readonly string[];
  /** メニューの外の入口の案内（`entrance` のときだけ） */
  readonly entrance?: string;
  /** 作品を閉じているときだけ並ぶ操作か（選んでいる間は、探す欄で見つかる） */
  readonly onlyWithoutWork?: true;
}

/**
 * 編集者の手順の1項目を、分類の操作と同じ形にする。
 *
 * 文字列（コマンドID）なら `ACTION_TREE` から引き、そこに無い操作（置いた提案の一覧など）は
 * 定義が持つ名前と説明で作る。画面（`mainMenuView.ts`）・図・相談の手順書きが同じものを使う。
 */
export function resolveEditorEntry(entry: EditorMenuEntry): ActionItem | undefined {
  if (typeof entry === "string") return findAction(entry);
  return {
    kind: "action",
    command: entry.command,
    label: entry.label,
    icon: entry.icon,
    requiresWork: entry.requiresWork,
    detail: entry.detail,
  };
}

/**
 * 編集者の手順にしか無い操作（定義が名前と説明を持つもの）を引く。`ACTION_TREE` にある操作は
 * undefined（そちらは `findAction` で引く）
 */
export function findEditorMenuOnlyAction(command: string): ActionItem | undefined {
  for (const entry of [...EDITOR_STEP_DEFS.flatMap((def) => def.entries), ...EDITOR_MENU_HELP]) {
    if (typeof entry !== "string" && entry.command === command) return resolveEditorEntry(entry);
  }
  return undefined;
}

/**
 * その操作に行ける道を、画面に出ているものだけ全部返す。
 *
 * 編集者モードでは、上に並ぶ手順の道を先に、分類の道をあとに返す。メニューに並ばない操作だけ、
 * メニューの外の入口（`actionEntrance.ts` の `entranceOf`）を返す。
 *
 * **画面に出ないものは除く**（ブラウザ版で隠す操作・モードで出さない操作・メニューに並べない
 * 操作）。判定は画面と同じ関数を通す。作品の種類・形式での絞りと、作品をいま選んでいるかは
 * 図に反映しない——同じ問いに、開いている作品しだいで違う道を答えないため。
 */
export function menuPathsOf(
  command: string,
  mode: WorkMode = activeModeForGuide(),
  runtimeAllowsProcesses: boolean = processCommandsUsableHere()
): MenuPath[] {
  const paths: MenuPath[] = [
    ...(mode === "editor" ? editorMenuPaths(command) : []),
    ...categoryPaths(command, mode, runtimeAllowsProcesses),
  ];
  if (paths.length > 0) return paths;

  const action = findAction(command);
  if (!action || !isItemVisibleInRuntime(action, runtimeAllowsProcesses)) return [];
  const entrance = entranceOf(action, mode);
  return entrance
    ? [{ place: "entrance", trail: [], siblings: [], entrance: entrance.text }]
    : [];
}

/** 道を1行で書く（最初の一押しから目標まで） */
export function menuPathLine(path: MenuPath): string {
  if (path.place === "entrance") return `入口：${path.entrance ?? ""}`;
  return [MENU_PATH_START, ...path.trail].join(" → ");
}

/** 目標の行の印。図の中で「どれを押すか」を目で拾えるようにする */
export const MENU_PATH_TARGET_MARK = "▶";

/**
 * 道を小さな木にする。祖先は1段ずつ字下げし、目標の階層では兄弟を全部並べて目標に印を付ける。
 *
 * 字下げは全角の空白にする。相談パネルは等幅で出すが、MCP の呼び手（チャットの画面）は
 * 等幅とは限らないので、半角の空白だと段がずれて読めない。
 */
export function menuPathTree(path: MenuPath): string {
  if (path.place === "entrance") return menuPathLine(path);
  const lines = [MENU_PATH_START];
  const ancestors = path.trail.slice(0, -1);
  const target = path.trail[path.trail.length - 1] ?? "";
  ancestors.forEach((name, depth) => {
    lines.push(`${"　".repeat(depth)}└ ${name}`);
  });
  const indent = "　".repeat(ancestors.length);
  for (const sibling of path.siblings) {
    lines.push(
      sibling === target
        ? `${indent}${MENU_PATH_TARGET_MARK} ${sibling}（ここ）`
        : `${indent}・ ${sibling}`
    );
  }
  return lines.join("\n");
}

/**
 * 操作1つぶんの図の文字列（小さな木）。行ける道が無ければ空文字。
 *
 * 1本目の道は木だけにする（作者の裁定 2026-11-07「木だけ」）。木にも最初の一押しから目標まで
 * 全部入るので、1行の道も並べると、相談や Discord の答えで同じ道が二重（本文の手順と合わせて
 * 三重）に出ていた。
 *
 * 道が2本以上あるときは、1本目だけを木にし、残りは「ほかの道」として1行ずつ添える
 * （木を何本も並べると長くなり、どれを見ればよいか分からなくなる）。
 *
 * 編集者モードで、編集者には押せない操作（分類に灰色で並ぶもの）は、その旨を添える。
 */
export function renderMenuPathText(
  command: string,
  mode: WorkMode = activeModeForGuide(),
  runtimeAllowsProcesses: boolean = processCommandsUsableHere()
): string {
  const paths = menuPathsOf(command, mode, runtimeAllowsProcesses);
  const [first, ...rest] = paths;
  if (!first) return "";
  // 入口（メニューの外）は木にしようが無いので、案内の1行だけ（menuPathTree が1行の案内を返す）
  const lines = [menuPathTree(first)];
  for (const other of rest) lines.push(`ほかの道：${menuPathLine(other)}`);
  if (first.onlyWithoutWork) {
    lines.push("（作品を閉じているときに並びます。作品を選んでいるときは、メニューの「操作を探す」に名前を入れると出ます）");
  }
  if (!isCommandAllowed(command, mode)) {
    lines.push("（編集者モードでは押せません。作者の環境で使う操作です）");
  }
  return lines.join("\n");
}

/**
 * AIへ渡す場所に書かない小分類。「ターゲット読者」と「読者診断」を並べて渡すと、手元のAI（e4b）が
 * 2つをつないで、もう無い名前「ターゲット読者診断」を案内した（2026-09-25 の測定）。
 * 作者に見せる図（`renderMenuPathText`）はコードが作るので、こちらには省かずに出す
 */
const SECTIONS_NOT_FOR_AI: ReadonlySet<string> = new Set(["読者診断"]);

/**
 * 手順書きの段に添える、短い場所（区画から目標まで）。最初の一押しは手順書きの見出しに1回だけ書く。
 *
 * 相談へ毎回送る材料なので、段ごとにアイコンから書くと字数が膨らむ（手順書きは1本600字の目安）。
 * 作者に見せる答えでは、プロンプトの指示で毎回最初の一押しから書かせる（設計書6.118）。
 */
export function shortMenuPath(
  command: string,
  mode: WorkMode = activeModeForGuide(),
  runtimeAllowsProcesses: boolean = processCommandsUsableHere()
): string | undefined {
  const first = menuPathsOf(command, mode, runtimeAllowsProcesses)[0];
  if (!first) return undefined;
  if (first.place === "entrance") return first.entrance;
  // 目標の名前は段の頭に出ているので、場所は親まででよい
  return first.trail
    .slice(0, -1)
    .filter((name) => !SECTIONS_NOT_FOR_AI.has(name))
    .join(" → ");
}

/**
 * 相談の答えから名指しを拾うときの照合先（`menuMentions.ts`）。
 *
 * `ACTION_TREE` の全項目に加えて、**編集者モードでは編集者の手順にしか無い項目**
 * （置いた提案の一覧・提案パネルを開く など）と、押すとそのまま走る手順の行の名前
 * （「6. 校閲終了・作者へ返却」）も入れる。入れないと、編集者に案内した項目が光らない。
 */
export function guideMenuEntries(mode: WorkMode = activeModeForGuide()): MenuEntry[] {
  const entries: MenuEntry[] = menuEntries();
  if (mode !== "editor") return entries;
  const known = new Set(entries.map((entry) => `${entry.label}\u0000${entry.command}`));
  const push = (label: string, command: string): void => {
    const key = `${label}\u0000${command}`;
    if (known.has(key)) return;
    known.add(key);
    entries.push({ label, command });
  };
  for (const def of EDITOR_STEP_DEFS) {
    const resolved = def.entries
      .map((entry) => resolveEditorEntry(entry))
      .filter((item): item is ActionItem => item !== undefined);
    if (resolved.length === 1) push(def.label, resolved[0].command);
    for (const item of resolved) push(item.label, item.command);
  }
  for (const entry of EDITOR_MENU_HELP) {
    const item = resolveEditorEntry(entry);
    if (item) push(item.label, item.command);
  }
  push(EDITOR_MENU_LABELS.back, EDITOR_MENU_BACK_COMMAND);
  push(EDITOR_MENU_LABELS.addWork, EDITOR_JOIN_COMMAND);
  push(EDITOR_MENU_LABELS.endWorkRow, EDITOR_END_WORK_COMMAND);
  // 同期の知らせのボタンは、いまもこの名前
  push(EDITOR_MENU_LABELS.endWork, EDITOR_END_WORK_COMMAND);
  return entries;
}

/** 光らせる札1枚ぶん。名指しされた項目と、その場所の図（`renderMenuPathText`） */
export interface MenuPathCard extends MenuEntry {
  /** 場所の図。行ける道が無ければ省く */
  readonly path?: string;
}

/**
 * 名指しされた項目に、場所の図を添える（相談パネルの札と MCP の返事が同じものを使う）。
 */
export function withMenuPaths(
  entries: readonly MenuEntry[],
  mode: WorkMode = activeModeForGuide(),
  runtimeAllowsProcesses: boolean = processCommandsUsableHere()
): MenuPathCard[] {
  return entries.map((entry) => {
    const path = renderMenuPathText(entry.command, mode, runtimeAllowsProcesses);
    return path ? { ...entry, path } : { ...entry };
  });
}

/** 編集者モードのメニューの一番上の階層に並ぶ名前（参加している作品がある状態。状態の行は除く） */
function editorMenuTopLabels(): string[] {
  return [
    EDITOR_MENU_LABELS.work,
    ...EDITOR_STEP_DEFS.map((def) => def.label),
    EDITOR_MENU_LABELS.help,
    EDITOR_MENU_LABELS.back,
  ];
}

/** 編集者モードの手順と、作品の欄の中の道（`mainMenuView.ts` の `buildEditor`・`buildWorks` と同じ並び） */
function editorMenuPaths(command: string): MenuPath[] {
  const section = MENU_SECTION_NAMES.editorMenu;
  const top = editorMenuTopLabels();
  const paths: MenuPath[] = [];
  const atTop = (label: string): void => {
    paths.push({ place: "editorMenu", trail: [section, label], siblings: top });
  };

  if (command === EDITOR_WORK_COMMAND) atTop(EDITOR_MENU_LABELS.work);
  // 参加している作品がまだ無いときは「招待から作品を追加」が欄の外にも出るが、図は
  // 作品がある状態で描く（作品が無いときに押せる行は、その1つしか無いので迷わない）
  const inWorks: Readonly<Record<string, string>> = {
    [EDITOR_JOIN_COMMAND]: EDITOR_MENU_LABELS.addWork,
    [EDITOR_END_WORK_COMMAND]: EDITOR_MENU_LABELS.endWorkRow,
  };
  if (inWorks[command]) {
    paths.push({
      place: "editorMenu",
      trail: [section, EDITOR_MENU_LABELS.work, inWorks[command]],
      siblings: Object.values(inWorks),
    });
  }

  for (const def of EDITOR_STEP_DEFS) {
    const items = def.entries
      .map((entry) => resolveEditorEntry(entry))
      .filter((item): item is ActionItem => item !== undefined);
    if (items.length === 1) {
      // 1つだけの手順は、行そのものを押して走らせる
      if (items[0].command === command) atTop(def.label);
      continue;
    }
    if (items.some((item) => item.command === command)) {
      const target = items.find((item) => item.command === command);
      paths.push({
        place: "editorMenu",
        trail: [section, def.label, target?.label ?? ""],
        siblings: items.map((item) => item.label),
      });
    }
  }

  const help = EDITOR_MENU_HELP.map((entry) => resolveEditorEntry(entry)).filter(
    (item): item is ActionItem => item !== undefined
  );
  const helpTarget = help.find((item) => item.command === command);
  if (helpTarget) {
    paths.push({
      place: "editorMenu",
      trail: [section, EDITOR_MENU_LABELS.help, helpTarget.label],
      siblings: help.map((item) => item.label),
    });
  }
  if (command === EDITOR_MENU_BACK_COMMAND) atTop(EDITOR_MENU_LABELS.back);
  return paths;
}

/** 分類の並びの控え。並びは定義だけで決まるので、操作ごとに組み直さない */
const categoryCache = new Map<string, readonly MainMenuCategory[]>();

function categoriesFor(mode: WorkMode, runtimeAllowsProcesses: boolean, hasSelectedWork: boolean): readonly MainMenuCategory[] {
  const key = JSON.stringify([mode, runtimeAllowsProcesses, hasSelectedWork]);
  let categories = categoryCache.get(key);
  if (!categories) {
    categories = buildMenuCategories({
      mode,
      runtimeAllowsProcesses,
      hasSelectedWork,
      hasAnyWork: true,
      aiGray: () => undefined,
    });
    categoryCache.set(key, categories);
  }
  return categories;
}

/** 分類の中の道。作品を選んでいるときの並びを先に見て、無ければ閉じているときの並びを見る */
function categoryPaths(command: string, mode: WorkMode, runtimeAllowsProcesses: boolean): MenuPath[] {
  for (const hasSelectedWork of [true, false]) {
    for (const category of categoriesFor(mode, runtimeAllowsProcesses, hasSelectedWork)) {
      for (const section of category.sections) {
        const target = section.items.find((item) => item.command === command);
        if (!target) continue;
        return [
          {
            place: "actions",
            trail: [
              MENU_SECTION_NAMES.actions,
              category.label,
              ...(section.label ? [section.label] : []),
              target.label,
            ],
            siblings: section.items.map((item) => item.label),
            ...(hasSelectedWork ? {} : { onlyWithoutWork: true as const }),
          },
        ];
      }
    }
  }
  return [];
}
