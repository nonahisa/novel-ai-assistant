import { toStoredTarget } from "../models/targetOffset";
import * as vscode from "vscode";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import { workPaths } from "../core/workRegistry";
import { notifyWorkRecordWritten } from "../core/workRecordSignal";
import {
  DEFAULT_FINDINGS_RETENTION_DAYS,
  visibleFindings,
} from "../core/findingPanelState";
import { runSerialized } from "../core/ledgerQueue";
import { readLedgerBytes, readLedgerText } from "../core/ledgerRead";
import { isSjisMarkFinding } from "../core/sjisMarkFinding";
import { editLineOf, neededEdits, resolveStoredFindings, type StoredLineEdit } from "../core/findingEdits";
import {
  FINDINGS_FILE_NAME,
  FINDING_FOUND_AGAIN_NOTE,
  OUTBOX_DECISION_NOTES,
  expiredFindingIds,
  isIntentionalDecision,
  latestFindingDecisions,
  parseFindingLines,
  type Finding,
  type FindingDecision,
  type FindingLine,
  type FindingView,
} from "../models/finding";

/**
 * AIの指摘の置き場（設計書6.96.4）。
 *
 * **`.aiwriter/findings.jsonl`。1行1件、追記のみ、同期する。**
 *
 * `proposals.jsonl`（編集部の提案、5.6.1.1）と同じ形にした理由は3つある。
 *
 * 1. **同期される。** デスクトップで検知して、ノートPCで直せる
 * 2. **片方で退けたものが、もう片方でも退く**（判断を追記する形なので、
 *    これは自然に成立する）
 * 3. **追記のみなので、同期の衝突が起きにくい**（同じ行を両方が
 *    書き換えることがない）
 *
 * **`.aiwriter/cache/` へは置かない**——あそこは `.gitignore` で外れて
 * いるので、同期されない。
 *
 * ## `core` ではなく `features` に置いている理由
 *
 * ファイルの読み書きに `vscode.workspace.fs` が要るためである。位置の
 * 探し直し（`core/findingLocation.ts`）と、1件の形と期限の判定
 * （`models/finding.ts`）は `vscode` に触らない側へ置いてあるので、
 * 検算だけを取り出して試せる。
 */

// 名前は models に1つだけ（MCP の `novel.propose` も同じ場所へ足す）
const FINDINGS_FILE = FINDINGS_FILE_NAME;

/**
 * 期限の設定を読む。**読んでよいのはこのファイルだけ**（設計書6.58）。
 *
 * 先例は `novelai.logs.retentionDays`（`features/pruneLogs.ts`）。
 * 写しが方々に増えると、同じ設定が機能によって効いたり効かなかったり
 * するので、決め方は1か所へ寄せる。見張りは
 * `test/unit/features/findingRetention.test.ts` が持つ。
 *
 * **既定は3日**（作者の指示）。`0` で無期限。
 */
export function findingsRetentionDays(): number {
  return vscode.workspace
    .getConfiguration("novelai")
    .get<number>("findings.retentionDays", DEFAULT_FINDINGS_RETENTION_DAYS);
}

export class FindingStore {
  constructor(private readonly work: WorkEntry) {}

  private get filePath(): string {
    return path.join(workPaths(this.work).aiwriter, FINDINGS_FILE);
  }

  /**
   * 指摘を足す。
   *
   * **同じ番号が既にあっても足す。** 読むときに1件へ畳む
   * （`resolveFindings`）ので、書く側は前の行を探さなくてよい
   * ——探して書き換える作りにすると、そこが同期の衝突点になる。
   */
  async record(findings: readonly Finding[]): Promise<void> {
    await this.appendLines(
      findings.map((finding) => ({ kind: "finding" as const, ...finding }))
    );
  }

  /** 採った・退けたを足す。**指摘そのものは書き換えない** */
  async decide(decisions: readonly FindingDecision[]): Promise<void> {
    await this.appendLines(
      decisions.map((decision) => ({ kind: "decision" as const, ...decision }))
    );
  }

  /**
   * 製品が本文の1行を書き換えたことを控える（`core/findingEdits.ts`）。指摘の行は書き換えず、
   * 書き換え1回につき1行を足す。その行を指す指摘が無ければ何も書かない
   *
   * @returns 控えを足したか
   */
  async noteLineEdit(change: StoredLineEdit): Promise<boolean> {
    return runSerialized(this.filePath, async () => {
      const edit = editLineOf(await this.loadLinesOrThrow(), change);
      if (edit) await this.appendLinesNow([{ kind: "edit", ...edit }]);
      return edit !== undefined;
    });
  }

  /**
   * いまの状態を全部読む。**期限切れも含む**（消していないので在る）。
   *
   * 並べる前に `visibleFindings` を通すこと。
   */
  async load(): Promise<FindingView[]> {
    // 無い・読めないなら「まだ何も残っていない」。検知そのものは動く
    return resolveStoredFindings(await this.loadLines());
  }

  /**
   * 最後の判断が「退けた」（`dismissed`）の番号（設計書6.88.8）。
   *
   * **指摘の行が無い判断も入れる**（`latestFindingDecisions`）。最後に
   * 「採った」「戻した」が来たものは入れない——作者の最後の判断に従う。
   *
   * **日付では絞らない。** 校正・メモパネルは、検知し直して指摘の行が
   * 新しくなっても判断の行が残る限り隠し続ける。判断が効かなくなるのは、
   * 作者が「期限切れ指摘消去」を押して判断の行ごと消えたときだけで、それに揃える。
   *
   * **［これは意図的］の判断は入れない**（`isIntentionalDecision`）。あちらは容認リストの
   * 指紋で抑えており、番号でも抑えると、同じ行の別の食い違いまで隠れる。
   */
  async dismissedIds(): Promise<Set<string>> {
    const dismissed = new Set<string>();
    for (const [id, decision] of latestFindingDecisions(await this.loadLines())) {
      if (decision.status === "dismissed" && !isIntentionalDecision(decision)) {
        dismissed.add(id);
      }
    }
    return dismissed;
  }

  /** その番号の、最後の判断。無ければ `undefined`（指摘の行の有無は問わない） */
  async latestDecision(id: string): Promise<FindingDecision | undefined> {
    return latestFindingDecisions(await this.loadLines()).get(id);
  }

  /**
   * ［これは意図的］で退けたままの番号のうち、また挙がったものを未処理へ戻す
   * （設計書6.88.8）。
   *
   * また挙がるのは、作者が一覧から外したか、同じ行（＝同じ番号）の別の食い違いが
   * 出たときである。判断を残すと、新しく記録した指摘が出た瞬間に「退けた」として
   * 校正・メモパネルから隠れる。
   */
  async reopenIntentional(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const latest = latestFindingDecisions(await this.loadLines());
    const time = new Date().toISOString();
    await this.decide(
      [...new Set(ids)]
        .filter((id) => isIntentionalDecision(latest.get(id)))
        .map((findingId) => ({
          findingId,
          time,
          status: "pending" as const,
          note: "意図的と登録していない食い違いとして、また挙がった",
        }))
    );
  }

  /**
   * 当てた（採った）指摘と同じ番号で、**行の変わったあとの**別の語の指摘が挙がったら、未処理へ戻す
   * （設計書6.8.9。`FINDING_FOUND_AGAIN_NOTE`）。［直した］・［済み］は作者の判断なので戻さない。
   *
   * @param before 今回の検知を書く前の置き場
   */
  async reopenApplied(before: readonly FindingView[], found: readonly Finding[]): Promise<void> {
    const known = new Map(before.map((finding) => [finding.id, finding]));
    const time = new Date().toISOString();
    await this.decide(
      [...new Map(found.map((finding) => [finding.id, finding])).values()]
        .filter((finding) => {
          const old = known.get(finding.id);
          return (
            old?.status === "accepted" &&
            (old.decision?.note === "" || old.decision?.note === OUTBOX_DECISION_NOTES.fix) &&
            old.lineAtDetection !== finding.lineAtDetection
          );
        })
        .map((finding) => ({
          findingId: finding.id,
          time,
          status: "pending" as const,
          note: FINDING_FOUND_AGAIN_NOTE,
        }))
    );
  }

  /**
   * 期限切れの指摘を、置き場から**本当に消す**（設計書6.96.4）。
   *
   * **`findings.jsonl` を書き直すのは、ここだけである。** ほかはすべて
   * 追記しかしない——追記だけなら同じ行を両方の機械が書き換えることが
   * 無く、同期の衝突が起きにくいからである。その前提を崩さないために、
   * 丸ごと書き直すのは**作者が「期限切れ指摘消去」を押したときだけ**に
   * 限る（機械は勝手に消さない。時計のずれや、ノートPCを久しぶりに
   * 開いたときに、**作者が見る前に消える**のを防ぐため）。
   *
   * 消すのは**期限を過ぎた指摘**と、それに付いている判断の行である。
   *
   * **判断だけを残さない。** 指摘を消して判断を残すと、同じものを検知し
   * 直したときに**出た瞬間に「判断済み」として隠れる**——期限切れとして
   * 片付けたはずのものが、二度と見られなくなる。
   *
   * **指す先の見当たらない判断は残す。** 同期の衝突で指摘の行だけが
   * 落ちたときに、退けた記録まで一緒に消すと、次の検知で退けたはずの
   * ものが戻ってくる。増えても1行ずつなので、残すほうが害が小さい。
   *
   * @returns 消した指摘の件数（判断の行は数えない。作者が見るのは指摘の数）
   */
  async prune(retentionDays: number, now: Date = new Date()): Promise<number> {
    return runSerialized(this.filePath, () => this.pruneNow(retentionDays, now));
  }

  private async pruneNow(retentionDays: number, now: Date): Promise<number> {
    const lines = await this.loadLinesOrThrow();
    const doomed = expiredIdsOf(lines, retentionDays, now);
    const rest = lines.filter((line) => {
      if (line.kind === "edit") return true;
      return !doomed.has(line.kind === "finding" ? line.id : line.findingId);
    });
    // 消した指摘のためだけの控えは、一緒に消す
    const needed = neededEdits(rest);
    const kept = rest.filter((line) => line.kind !== "edit" || needed.has(line));
    if (kept.length === lines.length) return 0;
    await this.rewrite(kept);
    return doomed.size;
  }

  /**
   * 片づけると何件消えるかを、**押す前に**数える。
   *
   * 消してから件数を告げても、作者は取り消せない。
   */
  async countExpired(
    retentionDays: number,
    now: Date = new Date()
  ): Promise<number> {
    return expiredIdsOf(await this.loadLines(), retentionDays, now).size;
  }

  /** 書く前の読み。無ければ空、読めなければ投げる（`core/ledgerRead.ts`） */
  private async loadLinesOrThrow(): Promise<FindingLine[]> {
    return parseAppended(this.filePath, await readLedgerText(this.filePath));
  }

  /** 生の行をそのまま読む（畳む前）。並べるだけの所のため、読めなければ空 */
  private async loadLines(): Promise<FindingLine[]> {
    try {
      const bytes = await vscode.workspace.fs.readFile(
        path.toUri(this.filePath)
      );
      return parseAppended(this.filePath, new TextDecoder().decode(bytes));
    } catch {
      return [];
    }
  }

  /**
   * 置き場を丸ごと書き直す。**`prune` からしか呼ばない。**
   *
   * 壊れた行・競合マーカーの行は `parseFindingLines` が落とすので、
   * ここを通ると一緒に消える。**それでよい**——どちらも読めない行であり、
   * 作者が「片づける」と決めたときにだけ通る道である。
   */
  private async rewrite(lines: readonly FindingLine[]): Promise<void> {
    const uri = path.toUri(this.filePath);
    await vscode.workspace.fs.createDirectory(
      path.toUri(path.dirname(this.filePath))
    );
    const text =
      lines.length === 0
        ? ""
        : lines.map(storedLineOf).join("\n") + "\n";
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
    notifyWorkRecordWritten(this.filePath);
  }

  /** 足す。**順番待ちの鎖に通す**——続けて押した判断が重なると、後から書いたほうが先の行を消す */
  private async appendLines(lines: readonly FindingLine[]): Promise<void> {
    if (lines.length === 0) return;
    await runSerialized(this.filePath, () => this.appendLinesNow(lines));
  }

  private async appendLinesNow(lines: readonly FindingLine[]): Promise<void> {
    const target = this.filePath;
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
    const uri = path.toUri(target);
    const existing = await readLedgerBytes(target);
    // 最後の行が途中で切れていたら、改行を先に足す。つなげて書くと、足した1行目まで読めなくなる
    const torn = existing.byteLength > 0 && existing[existing.byteLength - 1] !== 0x0a;
    const added = new TextEncoder().encode((torn ? "\n" : "") + lines.map(storedLineOf).join("\n") + "\n");
    const merged = new Uint8Array(existing.byteLength + added.byteLength);
    merged.set(existing, 0);
    merged.set(added, existing.byteLength);
    await vscode.workspace.fs.writeFile(uri, merged);
    // 採否の行が増えたら、タイムラインの欄をすぐ読み直させる（保存の知らせは来ない）
    notifyWorkRecordWritten(target);
  }
}

/** 最後に読んだ置き場。まとめて当てるあいだ、足された行だけを読めば済むように */
let lastRead: { filePath: string; text: string; lines: readonly FindingLine[] } | undefined;

/**
 * 置き場を読む。**前に読んだ中身がそのまま頭に在れば、足された分だけを読む**——1件当てるたびに
 * 置き場の全文を読み直すので、指摘と控えが何千行もあると、まとめて当てるのが遅くなる。
 * 途中で書き替わっていれば（片づけ・同期）、頭から読み直す。返す配列は呼ぶたびに新しい
 */
function parseAppended(filePath: string, text: string): FindingLine[] {
  const known = lastRead?.filePath === filePath && text.startsWith(lastRead.text) ? lastRead : undefined;
  const lines = known
    ? [...known.lines, ...parseFindingLines(text.slice(known.text.length))]
    : parseFindingLines(text);
  // 最後の行が途中で切れているかもしれない中身は覚えない（続きが足されると、別の行になる）
  if (text.endsWith("\n")) lastRead = { filePath, text, lines: [...lines] };
  return lines;
}

/** 置き場に書く1行。位置の欄のある指摘は、古い版が別の語へ当てない形にする（`toStoredTarget`） */
function storedLineOf(line: FindingLine): string {
  return JSON.stringify(line.kind === "finding" ? toStoredTarget(line) : line);
}

/**
 * 片づけで消す番号。**「Shift_JIS に無い字」の行は日付では消さない**（設計書5.4.2）。
 * あの行は〓が本文に残る限り校正・メモパネルに出る（`placeSjisMarkFindings`）ので、日付で数えると、
 * 出ている行が「期限切れ」として数えられ、押すと消える。〓を直せば行は出なくなる（置き場の行は残る）
 */
function expiredIdsOf(lines: readonly FindingLine[], retentionDays: number, now: Date): Set<string> {
  const doomed = expiredFindingIds(lines, retentionDays, now);
  for (const line of lines) {
    if (line.kind === "finding" && isSjisMarkFinding(line)) doomed.delete(line.id);
  }
  return doomed;
}

/*
  **並べてよい指摘を決める関数は `core/findingPanelState.ts` に在る**
  （2026-10-01）。外から提案パネルの中身を読む道（MCP `pending.list` の
  `kind: "finding"`）が同じ関数を通すため、`vscode` に触らない側へ移した。
  ここで使う側（`primeFindings`・`sceneMemoPanel`）の書き方は変えない。

  **期限切れは隠すだけで、ファイルからは消さない。** 消えるのは
  「期限切れ指摘消去」を作者が押したときだけである——機械が勝手に
  消すと、時計がずれていたときや、ノートPCを久しぶりに開いたときに
  **作者が見る前に消える**。
*/
export { visibleFindings };
