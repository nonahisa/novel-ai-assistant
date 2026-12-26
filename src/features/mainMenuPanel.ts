// ログの書き先：作品が定まらない——並びの読み直しは、作品・設定・AI の変化のたびに裏で走る。ここで
// 作品へ向けると、走っている長い処理の記録まで横取りする（`extension.ts` の命令の包みの注記と同じ理由）。
// 押された操作の記録は、その命令が自分で作品のログへ向ける
import * as vscode from "vscode";
import { logFailure } from "../core/logger";
import type { MainMenuInput, MainMenuItem } from "../core/mainMenuModel";
import {
  buildMainMenuView,
  buildMenuFound,
  buildMenuFoundOne,
  judgeMenuPress,
  locateMenuCommand,
  menuInputOf,
  parseMenuMessage,
  REFUSED_BY_FAILURE,
  REFUSED_BY_LIST,
  REFUSED_BY_WORK,
  shownMenuButtons,
  type MainMenuState,
  type MainMenuView,
  type MenuFound,
  type MenuFromScreen,
  type MenuRefusal,
  type MenuSpot,
  type MenuToScreen,
} from "../core/mainMenuView";
import { createNonce } from "../core/webviewNonce";
import { buildMainMenuHtml } from "../views/mainMenuHtml";
import { listenForFocusWithoutPointer } from "../views/pickerFocus";
import { webviewCodiconsUri, webviewElementsRoot } from "../views/webviewElements";

/**
 * メニュー（作品を軸にした1つのメニュー）のビューの持ち主（設計書6.124.5 の 2-2 イ）。
 *
 * 並び・灰色・押してよいかの決まりは `core/mainMenuModel.ts` と `core/mainMenuView.ts` が持つ。
 * ここは、いまの状態を読んで描く物を渡し、届いた知らせを捌くだけにする。
 *
 * ## 画面はいつでも作り直される
 *
 * 隠れて出直すと、中身が消えて最初から読み込まれることがある（残るかは登録のしかたによる）。
 * どちらでも同じに動くよう、**画面が「用意ができた」と言うまでは送らずに溜め**、言うたびに
 * いまの物を全部渡す。見えなくなったら「用意ができた」を下ろし、また見えたら訊き直す。
 */

/** ビューの ID（`package.json` の `views` に足すのは、つなぐ段） */
export const MAIN_MENU_VIEW_ID = "novelai.menu";

/** 光らせる頼みで、画面の用意を待つ長さ。初めて開くビューの読み込みに足りる長さにする */
export const MAIN_MENU_READY_TIMEOUT_MS = 5_000;

export interface MainMenuPanelDeps {
  readonly extensionUri: vscode.Uri;
  /** いまの状態を読む。作品の種類や編集者の進み具合を読むので、時間がかかってもよい */
  readState(): MainMenuState | Promise<MainMenuState>;
  /** **いまの**作品。読み集めを待たずに答える（押した時点の作品と比べるため） */
  currentWorkId(): string | undefined;
  runCommand(command: string, args: readonly unknown[]): Thenable<unknown>;
  /** 作品を選ぶ。切り替えを断ったときは、選んだ作品を替えなければ、画面も前のまま */
  selectWork(id: string): void | Thenable<unknown>;
  closeWork(): void | Thenable<unknown>;
  search(query: string, input: MainMenuInput): readonly MainMenuItem[] | Promise<readonly MainMenuItem[]>;
  /** ビューを画面に出す（まだ一度も開いていないとき）。焦点は動かさないのが望ましい */
  openView(): Thenable<unknown>;
}

export class MainMenuPanel implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private readyWaiters: Array<() => void> = [];

  /** 最後に渡した物。押された操作が「出している物」かは、これで見る */
  private shownView: MainMenuView | undefined;
  private found: MenuFound | undefined;
  private spot: MenuSpot | undefined;
  /** 渡した描く物の写し。同じ中身を送り直さないため */
  private sentView = "";
  private sentFound = "";
  /** 光らせる物を、いまの画面へ渡し終えたか */
  private spotSent = false;
  private state: MainMenuState | undefined;
  private query = "";
  private searchSeq = 0;

  private reading: Promise<void> | undefined;
  private readAgain = false;

  constructor(private readonly deps: MainMenuPanelDeps) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    this.ready = false;
    const { webview } = webviewView;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [webviewElementsRoot(this.deps.extensionUri)],
    };
    listenForFocusWithoutPointer(webview, "メニュー");
    webview.onDidReceiveMessage((raw: unknown) => {
      // 作り直す前の画面から遅れて届いた物は、いまの並びと合わないので捨てる
      if (this.view !== webviewView) return;
      const message = parseMenuMessage(raw);
      if (message) void this.handle(message);
    });
    webviewView.onDidChangeVisibility(() => {
      if (this.view !== webviewView) return;
      this.ready = false;
      if (webviewView.visible) void webview.postMessage({ type: "hello" } satisfies MenuToScreen);
    });
    webviewView.onDidDispose(() => {
      if (this.view !== webviewView) return;
      this.view = undefined;
      this.ready = false;
    });
    webview.html = buildMainMenuHtml(createNonce(), webview.cspSource, {
      codiconsCssUri: webviewCodiconsUri(webview, this.deps.extensionUri),
    });
  }

  /**
   * 状態が替わったので読み直す。**中身が前と同じなら、画面へは何も送らない。**
   *
   * 続けて呼ばれたら、いま読んでいる回のあとに1回だけ読み直す。画面が見えていないときは
   * 読まない（見えたときに、用意ができた知らせで読む）
   */
  refresh(): Promise<void> {
    return this.ready ? this.read() : Promise.resolve();
  }

  /**
   * 操作を光らせる（相談・案内・外部AI。設計書6.104）。
   *
   * @returns 光らせたか。このメニューから動かせない操作と、ビューを出せなかったときは false
   */
  async show(command: string): Promise<boolean> {
    await this.read();
    if (!this.state || !this.shownView) return false;
    const spot = locateMenuCommand(command, this.shownView, this.state);
    if (!spot) {
      // 前に光らせた物が残ると、違う操作を指したままになる
      this.clearSpot();
      return false;
    }
    this.spot = spot;
    this.spotSent = false;
    if (spot.found) this.takeFound(spot.found);
    if (this.ready) {
      this.view?.show(true);
      this.sendSpot();
      return true;
    }
    const waiting = this.waitForReady();
    try {
      if (this.view) this.view.show(true);
      else await this.deps.openView();
    } catch (error) {
      logFailure("メニューを前へ出せなかった", { 操作: command, 理由: describe(error) });
      return false;
    }
    // 光らせる物は控えてある。用意が間に合わなくても、あとから画面ができれば光る
    return waiting;
  }

  /** 光を消す（案内が終わった・やめた） */
  clearSpot(): void {
    this.spot = undefined;
    this.spotSent = false;
    this.post({ type: "spotlightOff" });
  }

  private waitForReady(): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.readyWaiters = this.readyWaiters.filter((one) => one !== wake);
        resolve(false);
      }, MAIN_MENU_READY_TIMEOUT_MS);
      const wake = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      this.readyWaiters.push(wake);
    });
  }

  private post(message: MenuToScreen): void {
    if (this.ready) void this.view?.webview.postMessage(message);
  }

  private read(): Promise<void> {
    if (this.reading) {
      this.readAgain = true;
      return this.reading;
    }
    const run = this.readLoop().finally(() => {
      this.reading = undefined;
    });
    this.reading = run;
    return run;
  }

  private async readLoop(): Promise<void> {
    let retried = false;
    do {
      this.readAgain = false;
      try {
        const state = await this.deps.readState();
        // 読んでいる間に作品が替わっていたら、前の作品の並びを新しい作品の名前の下へ出さない
        // （読み直すのは1度だけ。食い違ったままでも、押したときの照合が別の作品で動かすのを止める）
        if (!retried && state.selectedId !== this.deps.currentWorkId()) {
          retried = true;
          this.readAgain = true;
          continue;
        }
        await this.take(state);
      } catch (error) {
        logFailure("メニューの並びを読めなかった", { 理由: describe(error) });
        // 前の並びが出ていれば、それを残す。何も出ていないときだけ、空のまま黙らない
        if (!this.shownView) this.refuse(REFUSED_BY_FAILURE);
      }
    } while (this.readAgain);
  }

  private async take(state: MainMenuState): Promise<void> {
    this.state = state;
    this.shownView = buildMainMenuView(state);
    if (this.view) this.view.description = this.shownView.version;
    this.sendView();
    if (this.spot?.found) {
      // 光らせて出した1件は、作品や設定が替わればわけも替わる。探し直さずに1件のまま直す
      const one = buildMenuFoundOne(this.spot.command, state);
      if (one) {
        this.spot = { ...this.spot, found: one };
        if (this.query === one.query) this.takeFound(one);
      }
    }
    if (this.query !== "" && this.query !== this.spot?.found?.query) await this.runSearch();
  }

  private sendView(): void {
    if (!this.ready || !this.shownView) return;
    const text = JSON.stringify(this.shownView);
    if (text === this.sentView) return;
    this.sentView = text;
    this.post({ type: "view", view: this.shownView });
  }

  private takeFound(found: MenuFound): void {
    this.query = found.query;
    this.found = found;
    // まだ光らせる物を渡していなければ、答えはそちらに添えて渡る
    if (this.spot?.found === found && !this.spotSent) return;
    this.sendFound();
  }

  private sendFound(): void {
    if (!this.ready || !this.found) return;
    const text = JSON.stringify(this.found);
    if (text === this.sentFound) return;
    this.sentFound = text;
    this.post({ type: "found", found: this.found });
  }

  private sendSpot(): void {
    if (!this.ready || !this.spot) return;
    this.spotSent = true;
    if (this.spot.found) this.sentFound = JSON.stringify(this.spot.found);
    this.post({ type: "spotlight", spot: this.spot });
  }

  private refuse(refusal: MenuRefusal): void {
    this.post({ type: "refused", refusal });
  }

  private async runSearch(): Promise<void> {
    if (!this.state) return;
    const seq = ++this.searchSeq;
    const { state, query } = this;
    try {
      const items = query === "" ? [] : await this.deps.search(query, menuInputOf(state));
      // 探している間に次の字が届いた・並びを読み直した。新しいほうに任せる
      if (seq !== this.searchSeq) return;
      if (query === "") {
        this.found = undefined;
        this.sentFound = "";
        return;
      }
      this.found = buildMenuFound(query, items, state);
      this.sendFound();
    } catch (error) {
      logFailure("メニューの探す欄で探せなかった", { 理由: describe(error) });
    }
  }

  private async handle(message: MenuFromScreen): Promise<void> {
    switch (message.type) {
      case "ready":
        return this.onReady(message.fresh, message.query);
      case "run":
        return this.onRun(message.command, message.workId);
      case "search":
        this.query = message.query;
        return this.runSearch();
      case "selectWork": {
        if (!this.shownView?.works.rows.some((work) => work.id === message.id)) return this.refuseAndRedraw(REFUSED_BY_LIST);
        if (message.id === this.deps.currentWorkId()) return;
        return this.changeWork(() => this.deps.selectWork(message.id));
      }
      case "closeWork": {
        const current = this.deps.currentWorkId() ?? null;
        if (current === null || message.workId !== current) return this.refuseAndRedraw(REFUSED_BY_WORK);
        return this.changeWork(() => this.deps.closeWork());
      }
    }
  }

  private async changeWork(change: () => void | Thenable<unknown>): Promise<void> {
    try {
      await change();
    } catch (error) {
      logFailure("メニューから作品を切り替えられなかった", { 理由: describe(error) });
    }
    await this.refresh();
  }

  private async onReady(fresh: boolean, query: string): Promise<void> {
    this.ready = true;
    this.query = query;
    this.sentView = "";
    this.sentFound = "";
    if (fresh) this.spotSent = false;
    // 隠れている間に案内が終わると、消す頼みは届いていない。生きていた画面には光が残っている
    else if (!this.spot) this.post({ type: "spotlightOff" });
    if (this.shownView) this.sendView();
    // 控えの並びをすぐ出してから、隠れている間に替わった分を読み直す
    await this.read();
    // 光らせるのは、開く分類が画面に並んだあと
    if (this.spot && !this.spotSent) {
      this.relocateSpot();
      this.sendSpot();
    }
    const waiting = this.readyWaiters;
    this.readyWaiters = [];
    for (const wake of waiting) wake();
  }

  /** 待っている間に作品やモードが替わっていれば、場所も替わる */
  private relocateSpot(): void {
    if (!this.spot || !this.state || !this.shownView) return;
    this.spot = locateMenuCommand(this.spot.command, this.shownView, this.state);
    if (this.spot?.found) this.takeFound(this.spot.found);
  }

  private async onRun(command: string, workId: string | null): Promise<void> {
    const verdict = judgeMenuPress(
      { command, workId },
      { view: this.shownView, found: this.found, spot: this.spot },
      this.deps.currentWorkId() ?? null
    );
    if (verdict.kind === "refused") {
      return verdict.refusal.reason === "blocked" ? this.refuse(verdict.refusal) : this.refuseAndRedraw(verdict.refusal);
    }
    try {
      await this.deps.runCommand(verdict.command, verdict.args);
    } catch (error) {
      logFailure("メニューから押した操作が失敗した", { 操作: command, 理由: describe(error) });
      // 木の行から押したときは VS Code が失敗を知らせていた。ここから動かすと出ないので、こちらで出す
      const label = shownMenuButtons({ view: this.shownView, found: this.found }).find((one) => one.command === command)?.label;
      void vscode.window.showErrorMessage(
        `「${label ?? command}」の途中で失敗しました：${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /** 画面が古かったので断った。同じ中身でも送り直して、いまの並びにそろえる */
  private async refuseAndRedraw(refusal: MenuRefusal): Promise<void> {
    this.sentView = "";
    this.sentFound = "";
    await this.read();
    this.sendFound();
    this.refuse(refusal);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}
