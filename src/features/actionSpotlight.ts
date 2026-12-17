import { keysForHost } from "../core/keyLabels";
import * as vscode from "vscode";
import type { ActionListProvider, ActionNode } from "../views/actionList";
import type { StepMenuProvider, StepNode } from "../views/stepMenu";
import type { EditorMenuNode, EditorMenuProvider } from "../views/editorMenu";
import { SpotlightWorkBinding } from "../core/spotlightWork";

/**
 * 押すべき項目を、サイドバーで光らせる（設計書6.104）。
 *
 * ## できるのは「光らせて選ぶ」ところまで
 *
 * VS Code 本体のUIに丸を重ねて描く口は、拡張機能に無い。3つのツリーは
 * `createTreeView` で作ってあるので `TreeView.reveal()` が使える——
 * **選択状態にして、そこまでスクロールして見せる**ところまでである。
 * **ここを取り違えると、作れない約束を書くことになる。**
 *
 * ## 先に簡単ステップメニュー、無ければ詳細メニュー
 *
 * 作者が普段たどるのは簡単ステップメニュー（設計書6.29）なので、まずそちらを
 * 探す。置いていない操作（「新話を投稿」など）と、作品のタイプで消えている
 * 段があるので、見つからなければ詳細メニューへ回る。**どちらにも無ければ
 * 「光らせられなかった」と正直に返す**——光ったことにして案内を続けると、
 * 作者は画面のどこにも無いものを探すことになる。
 *
 * ## 焦点は奪わない
 *
 * `focus: false` にしてある。案内は相談パネルの中に出ており、作者は
 * そこで読みながら押す。ツリーへ焦点を移すと、入力欄から抜けてしまう。
 *
 * ## 選ぶだけでは目立たない（作者の報告、2026-09-22）
 *
 * 作者「相談で光らせるが目立ちません。もう一度光らせるとかいるかも」。
 * 選択の色はテーマによっては薄く、しかも一瞬では気づけない。そこで3つ足した。
 *
 * 1. **印を残す**（`ActionDecorationProvider`。消えずに残るので、目を離しても戻れる）
 * 2. **瞬かせる**（`reveal` を2回。間に選択をいったん外すので、色が動いて目に入る）
 * 3. **もう一度光らせる**（相談パネルの札から呼び直せる。`GuidedTourHost.showAgain`）
 *
 * ## 相談から光らせるときは、作品を揃える（作者の報告、2026-10-31）
 *
 * 相談の作品は「教科書チート」だったのに、光らせた簡単ステップメニューの
 * 項目を押すと別の作品で走った。簡単ステップメニューは自分で作品を覚えて
 * いて（`novelai.stepMenu.selectedWorkId`）、光らせても替わらなかった。
 * 相談は `show` に作品を添え、**簡単ステップメニューで光らせる操作なら、
 * メニューの作品をそちらへ合わせる**（`StepMenuProvider.alignWorkForSpotlight`）。
 * 合わせたことは `alignedWork` で返し、相談が会話に1行出す
 * （最上段の「選択作品：」の行も描き直しで替わる）。
 *
 * ## 詳細メニューで光らせたときも、相談の作品で走らせる（作者の判断、2026-11-01）
 *
 * 詳細メニューの項目は作品を持たず、押すと `pickHintedWork`（作品一覧の選択 →
 * 相談の作品 → 訊く）で決まる。作品一覧で別の作品を選んでいると、相談から
 * 光らせた項目がそちらで走っていた。**作品一覧の選択は動かさず**、光らせた
 * 項目に相談の作品を結んでおき（`SpotlightWorkBinding`）、押された1回だけ
 * `extension.ts` の包みが `takeWorkFor` で受け取って当てどころの先頭に置く。
 * 結ぶのは作品の要る項目（`requiresWork`）だけ。押せば別の作品で走るはずだった
 * ときは `detailWork` で返し、相談が会話に1行出す。
 */
export type SpotlightResult =
  | {
      readonly shown: true;
      readonly view: "steps" | "actions" | "editorMenu";
      /** 簡単ステップメニューの作品を、渡された作品へ合わせたときだけ入る */
      readonly alignedWork?: { readonly id: string; readonly title: string };
      /**
       * 詳細メニューの項目を相談の作品に結び、**しかも結ばなければ別の作品で
       * 走るはずだった**ときだけ入る（会話に1行出すため）
       */
      readonly detailWork?: { readonly id: string; readonly title: string };
    }
  | { readonly shown: false };

export interface SpotlightOptions {
  /**
   * 押したときに走ってほしい作品（相談の作品）。
   *
   * **外部AI（MCP）からの光らせには渡さない。** 相談の作品とは関係が無い。
   */
  readonly workId?: string;
}

export interface ActionSpotlight {
  show(command: string, options?: SpotlightOptions): Promise<SpotlightResult>;
  /** 印を外す。**案内が終わった／やめたときに呼ぶ** */
  clear(): void;
}

/**
 * 光らせる仕組みの本体が持つ口（`createActionSpotlight` の戻り値）。
 *
 * **`ActionSpotlight` には足さない。** 相談・案内・外部AIの見張りは光らせて
 * 外すだけで、押された操作を受け取るのはコマンドの包み（`extension.ts`）だけである。
 */
export interface ActionSpotlightHost extends ActionSpotlight {
  /**
   * 押された操作が、相談から詳細メニューで光らせた項目なら、結んだ相談の作品を
   * 返す（**1回で消える**）。コマンドの包み（`extension.ts`）が押されるたびに呼ぶ
   */
  takeWorkFor(command: string): string | undefined;
}

/**
 * 印を付ける先（`ActionDecorationProvider` がこの形を満たす）。
 *
 * **細い口にする。** ここが要るのは「いまどれを指しているか」を渡すことだけで、
 * 件数の仕組みまで知る必要はない（単体で確かめられるようにするためでもある）。
 */
export interface SpotlightMarker {
  setSpotlight(command: string | undefined): void;
}

/** ツリーの実体。**拡張機能の起動時に1度だけ渡す** */
export interface SpotlightTargets {
  readonly stepView: vscode.TreeView<StepNode>;
  readonly stepProvider: StepMenuProvider;
  readonly actionView: vscode.TreeView<ActionNode>;
  readonly actionProvider: ActionListProvider;
  /** 印を付ける先。渡さなければ光らせるだけ（印は出ない） */
  readonly marker?: SpotlightMarker;
  /**
   * 簡単ステップメニューの作品を合わせたあとの後始末（未反映の件数の数え直し）。
   * 最上段で選び直したとき（`novelai.chooseStepWork`）と同じことをする
   */
  readonly onStepWorkAligned?: (workId: string) => void;
  /**
   * 詳細メニューの項目を相談の作品に結べるか（作者の判断、2026-11-01）。
   *
   * 登録にある作品なら題名と、**結ばずに押したら別の作品で走るか**（`differs`。
   * 作品一覧の選択が別の作品のとき・作品を訊くとき）を返す。登録に無ければ
   * undefined（結ばない）。渡さなければ詳細メニューの項目には結ばない
   */
  readonly detailWork?: (
    workId: string
  ) => { readonly title: string; readonly differs: boolean } | undefined;
  /**
   * 編集者メニュー（設計書5.6.6・6.118）。**編集者モードのときだけ**先に探す（`active`）。
   *
   * 編集者モードでは簡単ステップメニューが出ず、編集者が見ているのは一番上のこのメニューである。
   * 渡さなければ探さない（作者モードの振る舞いは変わらない）
   */
  readonly editorMenu?: {
    readonly view: vscode.TreeView<EditorMenuNode>;
    readonly provider: EditorMenuProvider;
    readonly active: () => boolean;
  };
}

/** 瞬きの間合い。**目が動くだけの長さ**が要る（短すぎると1回に見える） */
export const SPOTLIGHT_BLINK_MS = 350;

/** 試験から間合いを詰めるための口。**製品はどこからも渡さない** */
export interface SpotlightTiming {
  readonly blinkMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export function createActionSpotlight(
  targets: SpotlightTargets,
  timing: SpotlightTiming = {}
): ActionSpotlightHost {
  const blinkMs = timing.blinkMs ?? SPOTLIGHT_BLINK_MS;
  const sleep =
    timing.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const binding = new SpotlightWorkBinding();

  return {
    async show(
      command: string,
      options: SpotlightOptions = {}
    ): Promise<SpotlightResult> {
      // **光らせ直したら前の結びつきは捨てる。** 光っているのは1つだけで、
      // 前に光らせた項目を押しても、もう相談が指した項目ではない
      binding.clear();
      // **先に印を付ける。** 瞬いている間も「どれか」が見えている
      targets.marker?.setSpotlight(command);

      // **探す前に作品を合わせる。** 合わせると作品のタイプで並びが替わるので、
      // 先に探した節点は描き直した木に無いことがある
      const aligned = options.workId
        ? await targets.stepProvider.alignWorkForSpotlight(
            options.workId,
            command
          )
        : undefined;
      const alignedWork = aligned
        ? { alignedWork: { id: aligned.id, title: aligned.title } }
        : {};

      const result = await revealIn(command, alignedWork, options.workId);
      // **後始末は瞬かせたあと。** 件数の数え直しは木をもう一度描き直すので、
      // 瞬きの途中に重なると選択が外れて光が見えにくくなる
      if (aligned) targets.onStepWorkAligned?.(aligned.id);
      return result;
    },
    clear(): void {
      binding.clear();
      targets.marker?.setSpotlight(undefined);
    },
    takeWorkFor(command: string): string | undefined {
      return binding.take(command);
    },
  };

  /**
   * 詳細メニューで光らせた項目に、相談の作品を結ぶ。
   *
   * **作品の要る項目だけ。** 作品を使わない操作（新しい作品を作る等）に結んでも
   * 意味が無く、「相談の作品で走ります」と言えば嘘になる。
   */
  function bindDetailWork(
    node: ActionNode,
    workId: string | undefined
  ): { detailWork?: { id: string; title: string } } {
    if (!workId || node.type !== "action" || !node.item.requiresWork) return {};
    const found = targets.detailWork?.(workId);
    if (!found) return {};
    binding.bind(node.item.command, workId);
    return found.differs ? { detailWork: { id: workId, title: found.title } } : {};
  }

  /**
   * 先に簡単ステップメニュー、無ければ詳細メニューで光らせる。
   * 編集者モードでは、簡単ステップメニューの代わりに編集者メニューを先に探す（設計書6.118）
   */
  async function revealIn(
    command: string,
    alignedWork: { alignedWork?: { id: string; title: string } },
    workId: string | undefined
  ): Promise<SpotlightResult> {
    const editor = targets.editorMenu;
    if (editor?.active()) {
      const editorNode = editor.provider.findActionNode(command);
      if (
        editorNode &&
        (await blink(editor.view, editorNode, editor.provider.getParent(editorNode), sleep, blinkMs))
      ) {
        return { shown: true, view: "editorMenu" };
      }
    }
    const stepNode = targets.stepProvider.findActionNode(command);
    if (
      stepNode &&
      (await blink(
        targets.stepView,
        stepNode,
        targets.stepProvider.getParent(stepNode),
        sleep,
        blinkMs
      ))
    ) {
      return { shown: true, view: "steps", ...alignedWork };
    }
    const actionNode = targets.actionProvider.findActionNode(command);
    if (
      actionNode &&
      (await blink(
        targets.actionView,
        actionNode,
        targets.actionProvider.getParent(actionNode),
        sleep,
        blinkMs
      ))
    ) {
      // 合わせたのに詳細メニューへ回った（合わせた作品のタイプで消える段）
      // ときも、合わせたことは伝える。メニューの作品は替わっている
      return {
        shown: true,
        view: "actions",
        ...alignedWork,
        ...bindDetailWork(actionNode, workId),
      };
    }
    // **どちらにも無ければ印も外す。** 押す場所が無いのに印だけ
    // 残ると、前の段を指したままになる
    targets.marker?.setSpotlight(undefined);
    return { shown: false };
  }
}

/**
 * 1つのツリーで2回光らせる（瞬き。作者の報告、2026-09-22）。
 *
 * **間に選択をいったん外す。** 選び直すだけでは、すでに選ばれている行に
 * 同じ色が乗るだけで何も動かない。ツリーの選択を解く口は拡張機能に無いので、
 * **親をいったん選ぶ**ことで外す——選択の色が親へ移って戻るので、目が動く。
 *
 * **成否は1回目だけで決める。** 1回目が通ればその画面に押す場所がある
 * ということなので、2回目や親の選び直しが失敗しても、もう片方のツリーを
 * 探しにいく必要はない。
 */
async function blink<T>(
  view: vscode.TreeView<T>,
  node: T,
  parent: T | undefined,
  sleep: (ms: number) => Promise<void>,
  blinkMs: number
): Promise<boolean> {
  if (!(await reveal(view, node))) return false;
  if (parent !== undefined) await reveal(view, parent);
  await sleep(blinkMs);
  await reveal(view, node);
  return true;
}

/**
 * 1つのツリーで光らせてみる。
 *
 * **失敗しても投げない。** `reveal` は親をたどれないときに例外を出すが、
 * 案内そのものは続けられる（押す場所は文でも伝えてある）。
 */
async function reveal<T>(
  view: vscode.TreeView<T>,
  node: T
): Promise<boolean> {
  try {
    await view.reveal(node, { select: true, focus: false, expand: true });
    return true;
  } catch {
    return false;
  }
}

/** 光らせた場所の言い方。**画面と記録で同じ言葉を使う** */
export function describeSpotlight(result: SpotlightResult): string {
  if (!result.shown) {
    return keysForHost("この操作はメニューに見当たりませんでした。コマンドパレット（Ctrl+Shift+P）から探してください。");
  }
  const where =
    result.view === "steps"
      ? "簡単ステップメニューで光らせました。"
      : result.view === "editorMenu"
        ? "編集者メニューで光らせました。"
        : "詳細メニューで光らせました。";
  const aligned = describeAlignedWork(result);
  return aligned ? `${aligned}${where}` : where;
}

/**
 * 簡単ステップメニューの作品を合わせたことの言い方（作者の報告、2026-10-31）。
 *
 * **黙って替えない。** 作者が最上段で選んでいた作品が替わるので、
 * どの作品になったかを会話に残す。合わせていなければ undefined。
 */
export function describeAlignedWork(result: SpotlightResult): string | undefined {
  if (!result.shown) return undefined;
  const lines = [
    result.alignedWork
      ? `簡単ステップメニューの作品を、相談の作品「${result.alignedWork.title}」に合わせました。`
      : undefined,
    // 詳細メニューは作品一覧の選択を動かしていないので「合わせました」とは言わない。
    // 押した先がどの作品になるかを伝える（作者の判断、2026-11-01）
    result.detailWork
      ? `詳細メニューの項目は、相談の作品「${result.detailWork.title}」で実行します。`
      : undefined,
  ].filter((line): line is string => line !== undefined);
  return lines.length > 0 ? lines.join("") : undefined;
}
