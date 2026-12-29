import * as vscode from "vscode";
import { listenForFocusWithoutPointer } from "../views/pickerFocus";
import { wideViewColumn } from "./editorColumn";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import { CharacterStore } from "../core/characterStore";
import { atomicWriteFile } from "../core/atomicWrite";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import { timestampedFileNameCandidates } from "../core/timestampedFileName";
import { revealFolder } from "../views/openDocument";
import { logStep, useLogFile, workLog } from "../core/logger";
import { buildRelationGraphPanelHtml } from "../views/relationGraphPanelHtml";
import {
  buildRelationGraph,
  countUnresolved,
  filterRelationGraph,
  isUnresolvedId,
  lastChapterOf,
  NO_AFFILIATION_KEY,
  type RelationGraph,
  type RelationGraphFilter,
  type RelationLabelKind,
  type RelationNode,
} from "../core/relationGraph";
import { starScene, wholeScene, type GraphScene } from "../core/relationGraphScene";
import { neighboursOf } from "../core/relationGraphStar";
import type { RelationKind } from "../core/relationLine";
import { createNonce } from "../core/webviewNonce";
import { normalizeChapterRange } from "../core/chapterRange";

/**
 * 人物相関図（設計書6.38）。
 *
 * 全体図と個人中心図の2種類を、同じ材料・同じ画面で見せ方だけ切り替える。
 * AIは使わない——材料は人物レコードの関係・呼称・所属である。
 *
 * この画面は何も書き換えない（設計書6.38.5）。押せるのは見せ方の切り替えと、
 * 「設定資料を開く」「SVGを書き出す」だけで、関係の編集は設定資料パネルで行う。
 *
 * 作品ごとに1枚だけ開く。既に開いていれば中心だけ切り替える。
 */

const openPanels = new Map<string, RelationGraphPanel>();

/** 画面から欄の大きさが届くまでの、仮の大きさ */
const DEFAULT_PANE = { width: 960, height: 720 };
/** 届いた大きさがこれより外なら、この幅に収める（背面のタブの0や、壊れた値で並べ直さない） */
const PANE_LIMITS = { min: 200, max: 6000 };

/** 書き出し先。PDF出力と同じ置き場（`.gitignore` で除外済み） */
const EXPORT_DIR = "exports";

/**
 * 人物のファイルの変化が落ち着くまで待つ時間。保存は「退避 → 新規作成」で
 * 知らせが2つ続き、承認をまとめて反映すると何人分も続けて来る
 */
const RELOAD_SETTLE_MS = 500;

export interface RelationGraphDeps {
  /**
   * 「設定資料を開く」。実体は `extension.ts` が繋ぐ。
   *
   * ここから設定資料パネルを直に読み込むと、設定資料パネル側の
   * 「相関図」ボタン（6.38.3）と互いに読み合う輪ができる。
   */
  openSettingsRecord: (work: WorkEntry, characterId: string) => Promise<void>;
  /**
   * 「印刷」。提供先と話の範囲を訊いてから、印刷用の紙をブラウザで開く（作者の答え 2026-12-29、D0175）。
   * 外へ渡す紙なので、いま見えている図ではなく、設定資料の書き出しと同じ絞りを通す
   */
  print: (work: WorkEntry) => Promise<void>;
}

export async function openRelationGraph(
  context: vscode.ExtensionContext,
  work: WorkEntry,
  deps: RelationGraphDeps,
  options: { characterId?: string } = {}
): Promise<void> {
  const existing = openPanels.get(work.id);
  if (existing) {
    await existing.revealWith(options.characterId);
    return;
  }
  const panel = new RelationGraphPanel(context, work, deps, options.characterId);
  openPanels.set(work.id, panel);
  await panel.initialize();
}

/**
 * 開いている相関図を、資料から読み直す。
 *
 * 名前の付け替えを資料へ反映すると（設計書6.37.3）、開きっぱなしの図は
 * 旧名のままになる。**開いていなければ何もしない**——見ていない画面のために
 * 資料を読み直す必要はない。
 */
export async function refreshRelationGraph(workId: string): Promise<void> {
  await openPanels.get(workId)?.refresh();
}

/**
 * 中心を切り替えた履歴（設計書6.38.3）。
 *
 * **ブラウザの戻る・進むと同じ持ち方にする。** どちらも末尾がいちばん
 * 近い行き先で、`back` を1つ取れば `forward` へ1つ積まれる。
 */
export interface CenterHistory {
  /** 「戻る」で辿れる中心（末尾が直前） */
  back: string[];
  /** 「進む」で辿れる中心（末尾が直後）。戻ったぶんだけ積まれる */
  forward: string[];
}

export const EMPTY_CENTER_HISTORY: CenterHistory = { back: [], forward: [] };

/**
 * 中心を新しく選んだときの履歴。
 *
 * **進む先は捨てる。** 戻ってから別の人物を押したら、それは新しい枝で
 * あって、元いた先へ「進む」道は残らない（ブラウザと同じ）。
 * 同じ人物を押し直したときは何も動かさない——履歴に同じ名前が並ぶと、
 * 「戻る」を押しても図が変わらない回ができる。
 */
export function pushCenterHistory(
  history: CenterHistory,
  current: string | null,
  next: string
): CenterHistory {
  if (current === null || current === next) return history;
  return { back: [...history.back, current], forward: [] };
}

/**
 * 「戻る」「進む」を1つ辿る。行き先が無ければ null（何もしない）。
 *
 * 中心が決まっていない（全体図を出したまま）ときは、いまの中心を
 * 反対側へ積まない——積むと、無い場所へ進めることになる。
 */
export function stepCenterHistory(
  history: CenterHistory,
  current: string | null,
  direction: "back" | "forward"
): { history: CenterHistory; center: string } | null {
  const from = direction === "back" ? history.back : history.forward;
  if (from.length === 0) return null;

  const center = from[from.length - 1];
  const rest = from.slice(0, -1);
  const other = direction === "back" ? history.forward : history.back;
  const to = current === null ? other : [...other, current];

  return {
    center,
    history:
      direction === "back"
        ? { back: rest, forward: to }
        : { back: to, forward: rest },
  };
}

/** 画面へ送る絞り込み。画面から返ってくる形でもある */
interface FilterView {
  /** 第N話まで。画面へ送るときは「最終話まで」も最終話の番号にして送る */
  upToChapter: number;
  /** 第M話から。画面へ送るときは「第1話から」も 1 にして送る */
  fromChapter: number;
  kinds: RelationLabelKind[];
  affiliations: string[];
  showIsolated: boolean;
}

class RelationGraphPanel {
  private readonly panel: vscode.WebviewPanel;
  private readonly store: CharacterStore;

  /** 絞り込む前の図。絞り込みのたびに読み直さないよう控える */
  private base: RelationGraph = { nodes: [], edges: [], unresolved: [] };
  /** 資料の読み込みで落ちたファイル。黙って0件の図を出さないために持つ */
  private loadErrors: Array<{ file: string; message: string }> = [];

  private mode: "all" | "ego" = "all";
  private centerId: string | null = null;
  /** 中心を切り替えた履歴（「戻る」「進む」で辿る） */
  private history: CenterHistory = EMPTY_CENTER_HISTORY;
  /** 図を描く欄の大きさ。並びは、この大きさに合わせて決める */
  private pane = DEFAULT_PANE;

  /**
   * 第N話まで。null は「最終話まで」（既定。作者の要望、2026-10-02）。
   * 最終話を選んだら null に戻す——資料が増えても図が追いつく
   */
  private upToChapter: number | null = null;
  /**
   * 第M話から。null は「第1話から」（既定。作者の答え 2026-11-10 の④
   * 「開いたときは第1話〜最終話」）
   */
  private fromChapter: number | null = null;
  private kinds: RelationLabelKind[] = ["relation", "address"];
  /** 選んでいる所属。null は「全部」（まだ触っていない） */
  private affiliations: string[] | null = null;
  /** 既に画面へ出したことのある所属。あとから増えた分を黙って隠さないため */
  private knownAffiliations = new Set<string>();
  private showIsolated = false;

  constructor(
    context: vscode.ExtensionContext,
    private readonly work: WorkEntry,
    private readonly deps: RelationGraphDeps,
    centerId?: string
  ) {
    this.store = new CharacterStore(work);
    if (centerId) {
      this.mode = "ego";
      this.centerId = centerId;
    }

    this.panel = vscode.window.createWebviewPanel(
      "novelai.relationGraph",
      `人物相関図: ${work.title}`,
      wideViewColumn(),
      { enableScripts: true, retainContextWhenHidden: true }
    );
    context.subscriptions.push(this.panel);
    this.panel.onDidDispose(() => {
      openPanels.delete(work.id);
      this.stopWatching();
    });

    this.panel.webview.html = buildRelationGraphPanelHtml(
      createNonce(),
      this.panel.webview.cspSource
    );
    // 窓が出ている間に押さずに焦点を受けたら、窓へ戻す（views/pickerFocus.ts）
    listenForFocusWithoutPointer(this.panel.webview, "人物相関図");
    this.panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.handleMessage(message as PanelMessage);
    });
  }

  async initialize(): Promise<void> {
    await this.load();
    await this.watchCharacters();
  }

  /** 人物の置き場の見張り。開いている間だけ張る */
  private watcher: vscode.FileSystemWatcher | undefined;
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  /**
   * 人物のファイルが変わったら読み直す（作者の依頼「B3」、2026-09-22 未明）。
   *
   * **関係を直す道が3つある**——設定資料パネルの保存、承認待ちの反映
   * （外部AIの `novel.propose` を含む）、外での書き換え（同期・別のAI）。
   * パネルの保存は `extension.ts` が `refreshRelationGraph` で知らせるが、
   * 残りの2つは知らせる口が無く、開きっぱなしの図が直す前の言葉を
   * 描き続けていた。**置き場そのものを見張れば、道の数に依らない。**
   *
   * - 見張るのは `設定/characters/*.json` だけ（**再帰しない**。再帰の見張りを
   *   開いているフォルダーの外へ張ると VS Code 本体が警告を出す。6.87.17）
   * - 人物の保存は「退避 → 新規作成」で消えて現れるので、知らせが続けて来る。
   *   **落ち着いてから1回だけ**読み直す
   * - 場所は `paths.toUri()` で渡す（`RelativePattern` に文字列を渡すと中で
   *   `Uri.file()` を呼び、ブラウザ版で無い場所を見張る。`watchSettings.ts` と同じ）
   * - 見張れなくても図は出す（読み直しが効かないだけ。理由はログへ）
   */
  private async watchCharacters(): Promise<void> {
    try {
      const config = await readWorkConfig(this.work);
      const directory = path.join(workPaths(this.work, config).settings, "characters");
      if (this.disposed) return;
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(path.toUri(directory), "*.json")
      );
      const schedule = (): void => {
        if (this.reloadTimer) clearTimeout(this.reloadTimer);
        this.reloadTimer = setTimeout(() => {
          this.reloadTimer = undefined;
          if (!this.disposed) void this.load();
        }, RELOAD_SETTLE_MS);
      };
      watcher.onDidChange(schedule);
      watcher.onDidCreate(schedule);
      watcher.onDidDelete(schedule);
      this.watcher = watcher;
    } catch (error) {
      workLog(this.work.folderPath).step(
        "人物相関図：人物の置き場を見張れませんでした（資料を直しても図は開き直すまで古いままです）：" +
          (error instanceof Error ? error.message : String(error))
      );
    }
  }

  private stopWatching(): void {
    this.disposed = true;
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = undefined;
    this.watcher?.dispose();
    this.watcher = undefined;
  }

  /** 資料が外で変わったときに読み直す。表示の状態（中心・絞り込み）は保つ */
  async refresh(): Promise<void> {
    await this.load();
  }

  /** 既に開いているパネルを、指定の人物を中心にして出し直す */
  async revealWith(characterId?: string): Promise<void> {
    this.panel.reveal();
    if (characterId) this.setCenter(characterId);
    // 開きっぱなしのパネルは、そのあと増えた資料を知らない。
    // 読み直しの最後に画面へ送るので、ここで送り直さなくてよい
    await this.load();
  }

  private async load(): Promise<void> {
    const loaded = await this.store.loadAll();
    this.loadErrors = loaded.errors;
    this.base = buildRelationGraph(loaded.characters);

    // あとから増えた所属は、選んだことにして出す。黙って隠すと、
    // 抽出したばかりの人物が図に現れない理由が誰にも分からない
    const keys = this.affiliationOptions().map((entry) => entry.key);
    if (this.affiliations !== null) {
      const added = keys.filter((key) => !this.knownAffiliations.has(key));
      if (added.length > 0) this.affiliations = [...this.affiliations, ...added];
    }
    this.knownAffiliations = new Set(keys);

    // 資料が減って最終話を超えた値は、最終話へ寄せる
    this.setRange(this.fromChapter, this.upToChapter);
    this.post();
  }

  private async handleMessage(message: PanelMessage): Promise<void> {
    try {
      switch (message.type) {
        case "ready":
          this.post();
          return;
        case "size": {
          const next = { width: paneLength(message.width), height: paneLength(message.height) };
          if (next.width === null || next.height === null) return;
          if (next.width === this.pane.width && next.height === this.pane.height) return;
          this.pane = { width: next.width, height: next.height };
          this.post();
          return;
        }
        case "filter":
          this.setRange(message.filter.fromChapter, message.filter.upToChapter);
          this.kinds = message.filter.kinds;
          this.affiliations = message.filter.affiliations;
          this.showIsolated = message.filter.showIsolated;
          this.post();
          return;
        case "center":
          this.setCenter(message.id);
          this.post();
          return;
        case "back":
        case "forward": {
          const step = stepCenterHistory(
            this.history,
            this.centerId,
            message.type
          );
          if (!step) return;
          this.history = step.history;
          this.centerId = step.center;
          this.mode = "ego";
          this.post();
          return;
        }
        case "all":
          this.mode = "all";
          this.post();
          return;
        case "openRecord":
          await this.openRecord();
          return;
        case "print":
          await this.deps.print(this.work);
          return;
        case "export":
          await this.exportSvg(message.svg);
          return;
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      workLog(this.work.folderPath).failure("人物相関図", { 作品: this.work.title, 内容: detail });
      void vscode.window.showErrorMessage(`人物相関図でエラーが起きました。${detail}`);
    }
  }

  /**
   * つまみの値を範囲として持つ。M＞N の入れ替えと端の `null` 寄せは
   * `normalizeChapterRange` の1か所で決める（4つの画面で同じ判断にする）
   */
  private setRange(
    from: number | null | undefined,
    to: number | null | undefined
  ): void {
    const range = normalizeChapterRange(from, to, this.lastChapter());
    this.fromChapter = range.from;
    this.upToChapter = range.to;
  }

  private setCenter(id: string): void {
    this.history = pushCenterHistory(this.history, this.centerId, id);
    this.centerId = id;
    this.mode = "ego";
  }

  private async openRecord(): Promise<void> {
    if (!this.centerId || isUnresolvedId(this.centerId)) return;
    await this.deps.openSettingsRecord(this.work, this.centerId);
  }

  /**
   * いま見えている図を書き出す（設計書6.38.4）。
   *
   * 既存ファイルへは書かない（`atomicWrite.ts` の設計では、そもそも置換は
   * 必ず失敗する）。名前がぶつかったら秒・連番で別名にする。
   */
  private async exportSvg(svg: string): Promise<void> {
    const config = await readWorkConfig(this.work);
    const directory = path.join(workPaths(this.work, config).aiwriter, EXPORT_DIR);
    await vscode.workspace.fs.createDirectory(path.toUri(directory));

    const target = await freshExportPath(directory, new Date());
    await atomicWriteFile(target, new TextEncoder().encode(svg), {
      mode: "create",
    });
    // 記録の書き先を作品の actions.log へ向けてから残す（0.45.0。
    // `logStep` は出力チャンネルにしか出ず、閉じると消えていた）
    useLogFile(this.work.folderPath);
    logStep(`人物相関図：${target} へ書き出しました`);

    const action = await vscode.window.showInformationMessage(
      `相関図を書き出しました（${path.basename(target)}）。`,
      "フォルダーを開く"
    );
    if (action === "フォルダーを開く") await revealFolder(target);
  }

  /** 所属の選択肢。絞り込む前の図から作る（外した所属も選び直せるように） */
  private affiliationOptions(): Array<{
    key: string;
    label: string;
    count: number;
  }> {
    const counts = new Map<string, number>();
    for (const node of this.base.nodes) {
      if (node.provisional) continue;
      const key = node.affiliation ?? NO_AFFILIATION_KEY;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((left, right) => {
        // 所属なしは最後。図の弧の並びと揃える
        if (left[0] === NO_AFFILIATION_KEY) return 1;
        if (right[0] === NO_AFFILIATION_KEY) return -1;
        return left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0;
      })
      .map(([key, count]) => ({
        key,
        label: key === NO_AFFILIATION_KEY ? "所属なし" : key,
        count,
      }));
  }

  /** 図の最終話（つまみの上限）。登場話数の件数ではなく話番号で見る */
  private lastChapter(): number {
    return lastChapterOf(this.base);
  }

  private post(): void {
    void this.panel.webview.postMessage({ type: "graph", data: this.build() });
  }

  private build(): GraphView {
    const options = this.affiliationOptions();
    const lastChapter = this.lastChapter();
    const filter: RelationGraphFilter = {
      upToChapter: this.upToChapter,
      fromChapter: this.fromChapter,
      kinds: this.kinds,
      affiliations: this.affiliations ?? undefined,
      showIsolated: this.showIsolated,
    };
    const filtered = filterRelationGraph(this.base, filter);

    let graph: RelationGraph = filtered.graph;
    let scene: GraphScene;
    let centerName: string | null = null;
    let canOpenRecord = false;

    if (this.mode === "ego" && this.centerId) {
      const center = graph.nodes.find((node) => node.id === this.centerId);
      // 中心の人が絞り込みで消えたら、図は出さずに案内を出す
      if (!center) graph = { nodes: [], edges: [], unresolved: [] };
      scene = starScene(graph, this.centerId, this.pane);
      centerName = center ? center.name : null;
      canOpenRecord = Boolean(center && !center.provisional);
    } else {
      scene = wholeScene(graph, this.pane);
    }

    return {
      mode: this.mode,
      title: this.title(centerName),
      graph,
      scene,
      wheel: this.wheel(graph),
      centerId: this.mode === "ego" ? this.centerId : null,
      centerName,
      canGoBack: this.history.back.length > 0,
      canGoForward: this.history.forward.length > 0,
      canOpenRecord,
      filter: {
        upToChapter: this.upToChapter ?? lastChapter,
        fromChapter: this.fromChapter ?? 1,
        kinds: this.kinds,
        affiliations: this.affiliations ?? options.map((entry) => entry.key),
        showIsolated: this.showIsolated,
      },
      affiliations: options,
      lastChapter,
      hiddenIsolated: {
        count: filtered.hiddenIsolated.length,
        names: filtered.hiddenIsolated.map((node: RelationNode) => node.name),
      },
      // 全体と内訳は必ず同じ集合から数える（`countUnresolved`）。
      // ここで別々に数えると、全体図と個人中心図で絞り込みの効き方が違い、
      // 内訳が全体を超えた注記が出る
      ...countUnresolved(graph),
      emptyMessage: this.emptyMessage(),
      warning: this.warning(),
    };
  }

  /**
   * 狭い欄で出す、縦に回す一覧（作者の答え 2026-12-29、D0171）。
   *
   * 中心を選んでいないときは、主人公の印のある人、無ければつながりのいちばん多い人を中心にする。
   * 狭い欄には全体の図を出さないので、開いてすぐ誰かの関係が見えるようにする
   */
  private wheel(graph: RelationGraph): WheelView | null {
    const links = new Map<string, number>();
    for (const edge of graph.edges) {
      links.set(edge.a, (links.get(edge.a) ?? 0) + 1);
      links.set(edge.b, (links.get(edge.b) ?? 0) + 1);
    }
    const order = graph.nodes
      .filter((node) => links.has(node.id))
      .sort(
        (a, b) =>
          Number(b.isProtagonist ?? false) - Number(a.isProtagonist ?? false) ||
          (links.get(b.id) ?? 0) - (links.get(a.id) ?? 0) ||
          b.chapterCount - a.chapterCount ||
          (a.id < b.id ? -1 : 1)
      );
    const chosen = this.mode === "ego" ? graph.nodes.find((node) => node.id === this.centerId) : undefined;
    const center = chosen ?? (this.mode === "ego" ? undefined : order[0]);
    if (!center) return null;
    return {
      centerId: center.id,
      order: order.map((node) => node.id),
      items: neighboursOf(graph, center.id).map((entry) => ({
        id: entry.node.id,
        word: entry.text,
        kind: entry.kind,
      })),
    };
  }

  private title(centerName: string | null): string {
    if (this.mode === "ego" && centerName) {
      return `${centerName} の相関図（${this.work.title}）`;
    }
    if (this.mode === "ego" && this.centerId) {
      return `この図に居ない人物です（${this.work.title}）`;
    }
    return `${this.work.title} の人物相関図`;
  }

  /**
   * 何も出ないときの案内。
   *
   * 材料が無いのか、絞り込みで消えたのかで、次にすることが違う。
   * 同じ文言にすると、条件を戻せばよいだけの人に抽出をやり直させる。
   */
  private emptyMessage(): string {
    if (this.base.nodes.length === 0) {
      return (
        "まだ関係が抽出されていません。" +
        "資料管理 → 資料抽出 → まとめて抽出 を実行してください。"
      );
    }
    if (this.base.edges.length === 0) {
      return (
        "人物は見つかりましたが、関係も呼称も資料にありません。" +
        "資料管理 → 資料抽出 → まとめて抽出 を実行するか、" +
        "設定資料パネルで関係を書き足してください。"
      );
    }
    if (this.mode === "ego" && this.centerId) {
      return (
        "この人物は、いまの絞り込みでは図に居ません。" +
        "話数の範囲を広げるか、所属の選び直しをしてください。"
      );
    }
    return "絞り込みに合う人物が居ません。条件をゆるめてください。";
  }

  /** 資料の読み込みで落ちたファイルがあれば、そのことを画面の隅に出す */
  private warning(): string {
    if (this.loadErrors.length === 0) return "";
    return (
      `読み込めなかった資料が${this.loadErrors.length}件あります` +
      `（${this.loadErrors.map((entry) => entry.file).join("、")}）。` +
      "その人物は図に出ていません。"
    );
  }
}

interface WheelView {
  centerId: string;
  /** ［前の人］［次の人］でたどる順 */
  order: string[];
  items: Array<{ id: string; word: string; kind: RelationKind }>;
}

/** 欄の長さとして使える値か。1画素の揺れで並べ直さないよう、4画素ごとに丸める */
function paneLength(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < PANE_LIMITS.min) return null;
  return Math.min(PANE_LIMITS.max, Math.floor(value / 4) * 4);
}

interface GraphView {
  mode: "all" | "ego";
  title: string;
  graph: RelationGraph;
  scene: GraphScene;
  wheel: WheelView | null;
  centerId: string | null;
  centerName: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  canOpenRecord: boolean;
  filter: FilterView;
  affiliations: Array<{ key: string; label: string; count: number }>;
  /** 図の最終話。話数の記録が1つも無ければ0（つまみを押せなくする） */
  lastChapter: number;
  hiddenIsolated: { count: number; names: string[] };
  unresolvedCount: number;
  ambiguousCount: number;
  emptyMessage: string;
  warning: string;
}

type PanelMessage =
  | { type: "ready" }
  | { type: "size"; width: number; height: number }
  | { type: "filter"; filter: FilterView }
  | { type: "center"; id: string }
  | { type: "back" }
  | { type: "forward" }
  | { type: "all" }
  | { type: "openRecord" }
  | { type: "print" }
  | { type: "export"; svg: string };

/**
 * まだ使われていない書き出し先を決める。
 *
 * 名前の作り方は `timestampedFileName.ts`（相談メモ・印刷用と同じ規則）。
 * 区切りは `_`——書き出したファイルを種類ごとに拾えるようにするため。
 */
async function freshExportPath(directory: string, at: Date): Promise<string> {
  for (const name of timestampedFileNameCandidates(
    "相関図",
    at,
    ".svg",
    undefined,
    "_"
  )) {
    const target = path.join(directory, name);
    try {
      await vscode.workspace.fs.stat(path.toUri(target));
    } catch {
      // 読めない＝まだ無い。ここへ書く
      return target;
    }
  }
  throw new Error("書き出し先の名前を決められませんでした。");
}
