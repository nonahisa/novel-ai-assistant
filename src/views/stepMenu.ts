import { allActions, type ActionItem } from "../core/actionTree";
import { STEP_DEFS, type StepDef, type StepPlaceholder } from "../core/stepDefs";
export * from "../core/stepDefs";

/**
 * 作品づくりの流れ（1. 作品登録 → … → 7. 電子出版等）の段を、操作の実体に解く。
 *
 * 前は簡単ステップメニューの画面が並べていた。画面はメニュー1つにまとめたので
 * （設計書6.124.5）、いま並べるのは使い方のマニュアル（`features/openManual.ts`）だけ。
 *
 * **操作の実体は持たない。** ラベル・説明・AIの印は `ACTION_TREE` から引く。ここで同じものを
 * 書くと、片方だけ直したときに古い名前が残る。参照が切れた（コマンドを改名した）ときは
 * `STEP_MENU_MISSING_COMMANDS` に残り、`test/unit/views/stepMenu.test.ts` が落ちる。
 */

/** 参照を解いたあとの小分類 */
export interface StepSection {
  kind: "section";
  label: string;
  icon: string;
  items: ActionItem[];
}

/** 参照を解いたあとの段階 */
export interface Step {
  kind: "step";
  label: string;
  icon: string;
  detail: string;
  entries: Array<ActionItem | StepSection | StepPlaceholder>;
}

/** コマンドIDから操作の実体を引く索引 */
export function actionIndex(): Map<string, ActionItem> {
  return new Map(allActions().map((item) => [item.command, item]));
}

/**
 * 参照（コマンドID）を実体へ解く。
 *
 * 見つからない参照は**落として先へ進む**。1行欠けるだけで済むのに、
 * ここで投げるとメニュー全体が出なくなり、しかも原因が画面に出ない。
 * 代わりに `missing` へ残して、テストで開発時に気づけるようにする。
 */
export function resolveSteps(
  defs: readonly StepDef[],
  index: ReadonlyMap<string, ActionItem>
): { steps: Step[]; missing: string[] } {
  const missing: string[] = [];
  const lookup = (command: string): ActionItem | undefined => {
    const found = index.get(command);
    if (!found) missing.push(command);
    return found;
  };

  const steps = defs.map((def) => {
    const entries: Array<ActionItem | StepSection | StepPlaceholder> = [];
    for (const entry of def.entries) {
      if (typeof entry === "string") {
        const item = lookup(entry);
        if (item) entries.push(item);
        continue;
      }
      if (entry.kind === "placeholder") {
        entries.push(entry);
        continue;
      }
      entries.push({
        kind: "section",
        label: entry.label,
        icon: entry.icon,
        items: entry.commands
          .map((command) => lookup(command))
          .filter((item): item is ActionItem => item !== undefined),
      });
    }
    return {
      kind: "step" as const,
      label: def.label,
      icon: def.icon,
      detail: def.detail,
      entries,
    };
  });

  return { steps, missing };
}

const resolved = resolveSteps(STEP_DEFS, actionIndex());

/** 作品づくりの流れの段 */
export const STEP_MENU: readonly Step[] = resolved.steps;

/**
 * 実体が見つからなかった参照。
 *
 * **空でなければならない。** コマンドを改名して参照が切れると、
 * 画面からは操作が1つ消えるだけで気づけないので、テストで止める。
 */
export const STEP_MENU_MISSING_COMMANDS: readonly string[] = resolved.missing;
