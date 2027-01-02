import { onWorkRecordWritten } from "../core/workRecordSignal";
import { collectFindingLines, type FindingLine } from "../core/findingLines";
import { findingFileKey, findingFilePath } from "../core/findingSource";
import { sessionLineEdits } from "../core/lineEditJournal";
import * as paths from "../core/paths";
import type { FindingView } from "../models/finding";
import type { WorkEntry } from "../models/types";
import { FindingStore, findingsRetentionDays, visibleFindings } from "./findingStore";

/** 置き場の書き込みが続くとき（まとめて適用）、最後の1回だけ読む */
const RELOAD_WAIT_MS = 80;

/**
 * 開いている原稿1枚の、校正の波線の材料（設計書6.25.15）。
 *
 * **置き場は打つたびに読まない。** 開いた時・見えた時・置き場が書かれた時だけ読んで控え、
 * 本文の便を組む所では、控えから線の位置だけを決める（待ちを挟まない）。
 */
export class ManuscriptFindingLines {
  private stored: FindingView[] = [];
  private loads = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private readonly stop: () => void;

  constructor(
    private readonly source: {
      work(): WorkEntry | undefined;
      filePath(): string;
      /** 入り切り（［表示］の［校正の波線］） */
      shown(): boolean;
      /** 線が変わったので、画面へ送り直す */
      changed(): void;
    }
  ) {
    this.stop = onWorkRecordWritten((written) => {
      const work = this.source.work();
      if (work && new FindingStore(work).isStoredAt(written)) this.reloadSoon();
    });
  }

  /** いまの本文の線。切ってあれば空（位置の計算もしない） */
  linesFor(text: string): FindingLine[] {
    const work = this.source.work();
    if (!work || this.stored.length === 0 || !this.source.shown()) return [];
    return collectFindingLines(this.stored, text, sessionLineEdits, (file) => findingFilePath(work.folderPath, file));
  }

  /** 置き場を読み直す。この原稿の指摘が前も今も無ければ、画面へは何も送らない */
  async reload(): Promise<void> {
    const turn = ++this.loads;
    const work = this.source.work();
    const next = work ? await this.read(work) : [];
    // あとから頼んだ読みが先に済んでいれば、古いほうは捨てる
    if (this.disposed || turn !== this.loads) return;
    const nothing = this.stored.length === 0 && next.length === 0;
    this.stored = next;
    if (!nothing) this.source.changed();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.stop();
  }

  private reloadSoon(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.reload();
    }, RELOAD_WAIT_MS);
  }

  private async read(work: WorkEntry): Promise<FindingView[]> {
    const own = paths.pathKeyForComparison(this.source.filePath());
    const key = findingFileKey(work.folderPath, this.source.filePath());
    return visibleFindings(await new FindingStore(work).load(), findingsRetentionDays()).filter(
      (finding) =>
        finding.file === key ||
        paths.pathKeyForComparison(findingFilePath(work.folderPath, finding.file)) === own
    );
  }
}
