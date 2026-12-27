import * as vscode from "vscode";
import * as path from "./paths";
import { sha1Text } from "./hash";
import type { WorkEntry } from "../models/types";
import { workPaths } from "./workRegistry";
import { atomicWriteFile } from "./atomicWrite";
import { formatLogTime, workLog } from "./logger";
import { readLedgerJson, readLedgerText } from "./ledgerRead";
import { appendToLedger } from "./ledgerWrite";
import type { AcceptedTypoIssue } from "./typoCheckValidation";
import { isRecord } from "./isRecord";
import { notifyWorkRecordWritten } from "./workRecordSignal";

/**
 * 提案（誤字脱字など）の「無視」履歴と、承認・却下の操作ログ。
 *
 * 設計書6.11「承認済み・却下済みの履歴は `.aiwriter/logs/ai_actions.log` に
 * 保存し、あとから見返せるようにする」に対応する。
 *
 * 無視した指摘は、次回の検知結果からも除く。除かないと、無視を押しても
 * 毎回また出てきて承認作業が終わらない。
 */

const DISMISSED_FILE = "typo_dismissed.json";
/**
 * 話の名前を変えたときに鍵を作り直した指摘の、名前・原文・修正案。鍵（ハッシュ）からは戻せず、
 * 操作の記録（`ai_actions.log`）には見送ったときの名前しか無いので、次の改名のために残す
 */
const DISMISSED_MOVED_FILE = "typo_dismissed_moved.json";
/** 覚えておく件数。増やしすぎても意味が薄く、ファイルが際限なく育つのを防ぐ */
const MAX_DISMISSED = 500;

/**
 * 無視した指摘を識別するキー。
 *
 * **行番号を鍵にしない**（設計書6.96.3、0.68.x で外した）。以前は
 * `ファイル名｜行｜原文｜修正案` だったので、**本文を1行足しただけで
 * 鍵が変わり、見送ったはずの指摘がまた出てきた**。同じ語・同じ直しなら
 * 何行目に在っても同じ指摘である、と読むほうが作者の感覚に合う。
 *
 * 副作用として、同じファイルの中に同じ誤りが2か所あるとき、片方を
 * 見送るともう片方も消える。**それでよい**——同じ語を同じように直さない
 * と判断したのだから、2か所目だけ出し続けても押し直させるだけである。
 */
export function dismissKey(
  /**
   * どのファイルの指摘か。
   *
   * **以前はチャンクのハッシュだった。** チャンクは分け方で変わるので、
   * まとめ方を変えたり本文をどこか1文字直したりするだけで鍵が変わり、
   * **無視したはずの指摘がまた出てくる**（設計書6.8.10）。
   * ファイルを基準にすれば、まとめ方に左右されない。
   */
  filePath: string,
  issue: Pick<AcceptedTypoIssue, "target" | "suggestion">
): string {
  return sha1Text(
    `${fileNameOf(filePath)}|${issue.target}|${issue.suggestion}`
  ).slice(0, 24);
}

/**
 * 0.68.x より前に書かれた鍵（`ファイル名｜行｜原文｜修正案`）。
 *
 * **作者の `typo_dismissed.json` を書き換えて移行しない**（実装ルール2）。
 * 既に置かれている印はそのままにして、**読むときに古い形でも照らす**。
 * `core/externalAccessPermission.ts` の `LEGACY_TOOL_KEYS` と同じ作法で
 * ある——印のファイルは書き換えず、読み替えるほうを足す。
 *
 * **古い鍵は行を含むので、当時と同じ行に在るときしか当たらない。**
 * それは元の不具合そのものであって、ここで直せるものではない。
 * 当たらなかった指摘は一度だけまた出てくるが、そこで見送れば
 * **新しい形の鍵で覚え直される**ので、次からは行が動いても効く。
 */
export function legacyDismissKey(
  filePath: string,
  issue: Pick<AcceptedTypoIssue, "line" | "target" | "suggestion">
): string {
  return sha1Text(
    `${fileNameOf(filePath)}|${issue.line}|${issue.target}|${issue.suggestion}`
  ).slice(0, 24);
}

/**
 * その指摘を見送ってあるか。**照らすときは必ずこれを通す**
 * （新しい鍵と古い鍵の両方で見る）。
 */
export function isDismissed(
  dismissed: ReadonlySet<string>,
  filePath: string,
  issue: Pick<AcceptedTypoIssue, "line" | "target" | "suggestion">
): boolean {
  return (
    dismissed.has(dismissKey(filePath, issue)) ||
    dismissed.has(legacyDismissKey(filePath, issue))
  );
}

/**
 * 絶対パスと相対パスが混ざるので、ファイル名だけで揃える。
 * 同じ作品の中で名前が重なることはない
 */
function fileNameOf(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

/** 見送った指摘の、鍵を作り直せる形 */
interface DismissedItem {
  file: string;
  line: number;
  target: string;
  suggestion: string;
}

function dismissedItemOf(value: unknown): DismissedItem | undefined {
  if (!isRecord(value)) return undefined;
  const { file, line, target, suggestion } = value;
  if (typeof file !== "string" || typeof target !== "string" || typeof suggestion !== "string") return undefined;
  return { file, line: typeof line === "number" ? line : 0, target, suggestion };
}

function stringsOf(value: unknown): Set<string> {
  return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
}

export class TypoDismissedHistory {
  constructor(private readonly work: WorkEntry) {}

  private filePath(): string {
    return path.join(workPaths(this.work).aiwriter, "cache", DISMISSED_FILE);
  }

  /** 読めなければ空として扱う。履歴が無くても機能は成り立つ */
  async load(): Promise<Set<string>> {
    try {
      const bytes = await vscode.workspace.fs.readFile(
        path.toUri(this.filePath())
      );
      return stringsOf(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      return new Set();
    }
  }

  /**
   * 話の名前を変えたとき、見送った印を新しい名前へ移す（設計書6.8.10）。
   *
   * 何を見送ったかは、見送ったときの操作の記録（`ai_actions.log`）と、前の改名で残した控えから引く。
   * **元の名前の印は、その名前に別の話が来たときだけ外す**（来ないなら残す。名前が戻っても効く）。
   * 残したままにすると、番号をずらした隣の話の指摘まで隠れる。
   * 移せなくても機能を止めない（見送った指摘がもう一度出るだけ）
   */
  async followRenames(renames: readonly { fromPath: string; toPath: string }[]): Promise<void> {
    const names = new Map<string, string>();
    for (const rename of renames) {
      const from = fileNameOf(rename.fromPath);
      const to = fileNameOf(rename.toPath);
      if (from !== to) names.set(from, to);
    }
    if (names.size === 0) return;
    const target = this.filePath();
    const movedFile = path.join(path.dirname(target), DISMISSED_MOVED_FILE);
    try {
      const before = [...stringsOf(await readLedgerJson(target))];
      if (before.length === 0) return;
      const keys = new Set(before);
      const saved = await readLedgerJson(movedFile);
      const items = new Map<string, DismissedItem>();
      for (const item of [...(Array.isArray(saved) ? saved.map(dismissedItemOf) : []), ...(await this.loggedItems())]) {
        if (item && isDismissed(keys, item.file, item)) items.set(dismissKey(item.file, item), item);
      }
      const taken = new Set(names.values());
      const kept = new Map<string, DismissedItem>();
      const moved = new Map<string, DismissedItem>();
      for (const [key, item] of items) {
        const to = names.get(item.file);
        if (to !== undefined) {
          const next = { ...item, file: to };
          moved.set(dismissKey(to, next), next);
        }
        if (taken.has(item.file)) {
          keys.delete(key);
          keys.delete(legacyDismissKey(item.file, item));
        } else {
          kept.set(key, item);
        }
      }
      for (const key of moved.keys()) {
        // 入れ直して、いちばん新しい側へ置く（件数の上限で先に落とさない）
        keys.delete(key);
        keys.add(key);
      }
      const after = [...keys].slice(-MAX_DISMISSED);
      if (after.length === before.length && after.every((key, index) => key === before[index])) return;
      const write = (file: string, value: unknown): Promise<unknown> =>
        atomicWriteFile(file, new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`));
      // 控えを先に書く（印だけが移ると、次の改名で引けない）
      if (moved.size > 0) await write(movedFile, [...new Map([...kept, ...moved]).values()].slice(-MAX_DISMISSED));
      await write(target, after);
    } catch (error) {
      workLog(this.work.folderPath).failure("見送った指摘を、変えた名前へ移せなかった", {
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** 操作の記録に残る、見送った誤字・表記の指摘。記録が無ければ空、読めなければ投げる */
  private async loggedItems(): Promise<DismissedItem[]> {
    const text = await readLedgerText(path.join(workPaths(this.work).aiwriter, "logs", "ai_actions.log"));
    const items: DismissedItem[] = [];
    for (const line of text.split("\n")) {
      if (!line.includes('"dismissed"')) continue;
      try {
        const entry: unknown = JSON.parse(line);
        if (!isRecord(entry) || entry.category !== "typo" || entry.action !== "dismissed") continue;
        const item = dismissedItemOf(entry);
        if (item) items.push(item);
      } catch {
        // 壊れた行は飛ばす
      }
    }
    return items;
  }

  /** 無視した指摘のキーを足す。保存に失敗しても機能を止めない */
  async add(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const target = this.filePath();
    try {
      // 読めないのを「まだ無い」とみなして書くと、これまでの「無視」が全部消える
      const existing = stringsOf(await readLedgerJson(target));
      const merged = [...new Set([...existing, ...keys])].slice(-MAX_DISMISSED);
      await vscode.workspace.fs.createDirectory(
        path.toUri(path.dirname(target))
      );
      await atomicWriteFile(
        target,
        new TextEncoder().encode(`${JSON.stringify(merged, null, 2)}\n`)
      );
    } catch (error) {
      // 履歴が残らないだけで、次回の検知は動く（無視した指摘が再度出るだけ）
      workLog(this.work.folderPath).failure("「無視」を覚えられなかった", {
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/** 適用済みの「target→suggestion」の組を識別するキー */
export function appliedFixKey(
  file: string,
  target: string,
  suggestion: string
): string {
  return `${file}|${target}|${suggestion}`;
}

/**
 * `.aiwriter/logs/ai_actions.log` から、これまでに適用された
 * 「target→suggestion」の組を読み込む。
 *
 * 用途：AIが一度「AをBに直す」を適用させた直後、次の検知で
 * 「BをAに戻す」を指摘してくる往復ループを防ぐ。実際に
 * 「良い」→「よい」を適用した直後、次の検知で「よい」→「良い」が
 * 指摘される事故が起きた（表記ゆれは優劣が無く、プロンプトで
 * 除外を指示していても小さいモデルは無視することがあるため、
 * ここでもコード側で二重に弾く）。
 *
 * ログが読めない・壊れている場合は空として扱う（検知そのものは動かす）。
 */
export async function loadAppliedFixKeys(
  work: WorkEntry
): Promise<Set<string>> {
  const target = path.join(workPaths(work).aiwriter, "logs", "ai_actions.log");
  const keys = new Set<string>();
  try {
    const bytes = await vscode.workspace.fs.readFile(path.toUri(target));
    const text = new TextDecoder().decode(bytes);
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry: unknown = JSON.parse(line);
        if (
          isRecord(entry) &&
          entry.category === "typo" &&
          typeof entry.file === "string" &&
          typeof entry.target === "string" &&
          typeof entry.suggestion === "string"
        ) {
          const key = appliedFixKey(entry.file, entry.target, entry.suggestion);
          // **戻したものは「適用済み」ではない。** 外さないと、
          // 戻したのに次の検知で二度と挙がってこない（設計書6.8.12）
          if (entry.action === "applied") keys.add(key);
          else if (entry.action === "reverted") keys.delete(key);
        }
      } catch {
        // 壊れた行は無視して次の行へ
      }
    }
  } catch {
    // ログが無い（初回実行など）場合も空集合のまま返す
  }
  return keys;
}

export interface AiActionLogEntry {
  /** 指摘の種類。推敲・逸脱検知を足すときも、ここへ名前を増やす */
  category: "typo" | "contradiction";
  /**
   * 何をしたか。
   *
   * `"reverted"` は、適用したものを元へ戻したこと（設計書6.8.12）。
   * **記録は追記だけ**なので、消すのではなく「戻した」を足す。
   *
   * `"resolved"` は、**作者が本文を手で書き直して片付いた**ことを
   * 再チェックで確かめた場合（P-23）。拡張機能は本文に一切
   * 書いていないので、`"applied"` とは分けて記録する。
   *
   * `"foreshadowed"` は、矛盾が実は伏線だったので台帳へ移した場合
   * （設計書6.35.4）。画面上は `"dismissed"` と同じく「片付いた」だが、
   * **理由がまるごと違う**——「矛盾ではない」ではなく「意図した違和感で
   * あり、別の場所で追いかけている」である。
   *
   * `"asked"` は、**その指摘についてAIに訊いただけ**の場合
   * （表記ゆれのAI問い合わせ。P-33、設計書6.73）。本文にも設定資料にも
   * 一切書いていないので、`"applied"` とは厳に分ける——混ぜると、
   * 訊いただけの語が「適用済み」として次の検知から外れる（設計書6.8.12）。
   */
  action:
    | "applied"
    | "dismissed"
    | "reverted"
    | "resolved"
    | "foreshadowed"
    | "asked";
  /**
   * ファイルの**名前だけ**。`loadAppliedFixKeys` の鍵（`名前|target|suggestion`）が
   * 検知の側の鍵と組になっているので、**中身を相対の場所に変えない**
   */
  file: string;
  /**
   * その話の場所（絶対）。記録には作品フォルダーからの相対 `path` として残す
   * （作者の裁定 2026-11-06「ファイルで照合する」）。名前だけでは、別のフォルダーの
   * 同じ名前の話（`第1部/第1話.txt` と `第2部/第1話.txt`）をタイムラインが取り違える。
   * 渡さなければ `path` は書かない（古い行と同じ形）
   */
  filePath?: string;
  line: number;
  target: string;
  suggestion: string;
}

/**
 * `ai_actions.log` に残す相対の場所。区切りは `/` に揃える（Windows と Mac で
 * 同じ行が同じ場所を指すように）。作品の外（別のドライブなど）で相対に
 * できなければ、絶対の場所のまま残す——読む側（`recordPointsToEpisode`）は両方を読む。
 */
export function aiActionLogPath(workFolder: string, filePath: string): string {
  const relative = path.relative(workFolder, filePath);
  if (!relative || path.isAbsolute(relative) || path.isUriString(relative)) return filePath;
  return relative.split(/[\\/]+/).filter(Boolean).join("/");
}

/**
 * 承認・却下の履歴を `.aiwriter/logs/ai_actions.log` にJSONL形式で追記する。
 *
 * 診断ログ（`core/logger.ts` の `actions.log`）とは別のファイル。
 * こちらは「作者が何を承認・却下したか」という作業記録であり、
 * AI呼び出しの成否を追う診断目的のログとは性質が違うため分けている。
 */
export async function appendAiActionLog(
  work: WorkEntry,
  entry: AiActionLogEntry
): Promise<void> {
  const target = path.join(
    workPaths(work).aiwriter,
    "logs",
    "ai_actions.log"
  );
  const { filePath, ...rest } = entry;
  const line = JSON.stringify({
    timestamp: formatLogTime(),
    ...rest,
    ...(filePath ? { path: aiActionLogPath(work.folderPath, filePath) } : {}),
  });

  try {
    await appendToLedger(target, `${line}\n`);
    // タイムラインの欄に、増えた1行をすぐ出させる（保存の知らせは来ない）
    notifyWorkRecordWritten(target);
  } catch {
    // 記録できなくても、適用・無視そのものは既に完了しているので通知は不要
  }
}
