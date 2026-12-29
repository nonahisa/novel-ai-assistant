import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import * as path from "../core/paths";
import { isUnderFolderWithExtension } from "../core/folderWatchMatch";
import { isPreviousVersionsPath } from "../core/previousVersions";
import { workPaths } from "../core/workRegistry";
import { FolderWatchHub } from "./folderWatchHub";

// 本文の拡張子。以前の見張りの glob `**/*.{txt,md}` と同じ結果になる
const MANUSCRIPT_EXTENSIONS = ["txt", "md"] as const;

/**
 * 作品フォルダーの本文（.txt/.md）を見張り、外で変わったら作品一覧を
 * 数え直す（実機確認 2026-09-07、A-10 の観測）。
 *
 * 作品一覧の字数は、VS Code で保存したとき（`onDidSaveTextDocument`）にしか
 * 数え直していなかった。**外から書き換えたぶん**（ルビの適用・別のエディタ・
 * Git の復元・同期）は、開き直すまで古いままだった——原稿エディタは
 * 0.40.2 で追いつくようになったのに、一覧だけ取り残されていた。
 *
 * 監視は**作品フォルダーごとに1本**。登録簿が変わるたびに `sync` で
 * 増減させる。知らせは 500ms まとめてから数え直す（同期で何十話も一度に
 * 変わることがある）。`.aiwriter` と退避フォルダーの中は本文ではないので飛ばす。
 *
 * **見張りそのものは `FolderWatchHub` が持つ**（残課題 C2、0.84.4）。同期・
 * 設定資料の見張りと、同じ作品フォルダーの1本を分け合う。製品では
 * `extension.ts` が共有の1つを渡す。渡さないときの自前の1つは試験のため。
 */
export class WorkFolderWatchers implements vscode.Disposable {
  private readonly watchers = new Map<string, WatchEntry>();
  private readonly ownsHub: boolean;
  private readonly hub: FolderWatchHub;

  constructor(
    /**
     * 本文が変わった。`changedFiles` は 500ms のあいだに知らせが届いた道
     * （同じ道は1つにまとめる。届いた順）。提案パネルが変わったファイルだけを
     * 照らし直すのに使う（動作の高速化、2026-11-27）
     */
    private readonly onChanged: (work: WorkEntry, changedFiles: readonly string[]) => void,
    hub?: FolderWatchHub,
    /** 作品の設定（`.aiwriter/config.json`。種類が書いてある）が変わった。別の窓・外の道具・同期で起きる */
    private readonly onConfigChanged?: (work: WorkEntry) => void
  ) {
    this.ownsHub = !hub;
    this.hub = hub ?? new FolderWatchHub();
  }

  /** 登録されている作品に合わせて、監視を増減させる */
  sync(works: readonly WorkEntry[]): void {
    const wanted = new Map(
      works.map((work) => [path.normalizeForComparison(work.folderPath), work])
    );
    for (const [key, entry] of this.watchers) {
      if (!wanted.has(key)) {
        entry.subscription.dispose();
        if (entry.timer) clearTimeout(entry.timer);
        this.watchers.delete(key);
      }
    }
    for (const [key, work] of wanted) {
      if (this.watchers.has(key)) continue;
      const entry: WatchEntry = { subscription: { dispose: () => undefined }, changed: new Set() };
      const schedule = (filePath: string) => {
        if (!isManuscriptPath(filePath)) return;
        // 変換前の写し（設計書6.70.4）が増えても、話の一覧は変わらない。
        // **作品の中の道で見る**——作者が作品ごと「以前のバージョン」という名のフォルダーに置いていても見張る
        if (isPreviousVersionsPath(path.relative(work.folderPath, filePath))) return;
        entry.changed.add(filePath);
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          entry.timer = undefined;
          const changed = [...entry.changed];
          entry.changed.clear();
          this.onChanged(work, changed);
        }, 500);
      };
      const configPath = workPaths(work).configFile;
      const isConfig = (filePath: string): boolean => path.isSamePath(filePath, configPath);
      // 監視を張れない環境（古い VS Code・試験の代役）では、ハブが何も
      // 配らない。これまでどおり保存のときだけ数え直す
      entry.subscription = this.hub.subscribe({
        root: work.folderPath,
        accepts: (filePath) =>
          isConfig(filePath) ||
          isUnderFolderWithExtension(
            work.folderPath,
            filePath,
            MANUSCRIPT_EXTENSIONS
          ),
        onEvent: (_kind, _uri, filePath) => {
          if (isConfig(filePath)) this.onConfigChanged?.(work);
          else schedule(filePath);
        },
      });
      this.watchers.set(key, entry);
    }
  }

  dispose(): void {
    for (const entry of this.watchers.values()) {
      entry.subscription.dispose();
      if (entry.timer) clearTimeout(entry.timer);
    }
    this.watchers.clear();
    if (this.ownsHub) this.hub.dispose();
  }
}

interface WatchEntry {
  subscription: vscode.Disposable;
  timer?: ReturnType<typeof setTimeout>;
  /** まとめている 500ms のあいだに届いた道 */
  changed: Set<string>;
}

/** 本文の場所か（拡張機能の作業フォルダーと退避の中は数えない） */
export function isManuscriptPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return !/\/(\.aiwriter|\.novelai-recovery|\.git)\//.test(normalized);
}
