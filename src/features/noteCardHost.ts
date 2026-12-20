import { NoteCardPace } from "../core/noteCardPace";
import { noteCardFace, type NoteCardFace } from "../core/noteSurface";
import { parseNoteBlocks } from "../core/noteMarkdown";
import type { MemoMarkers } from "../core/memoMarkers";
import type { NoteCardInfo, NoteCardInfoSource } from "../core/noteCardInfo";
import { createNoteCardInfoSource } from "./noteCardFetch";

/**
 * 原稿（note）の画面1枚ぶんの、カードの受け持ち（設計書6.69「書く面のカード」「問い合わせる間合い」）。
 *
 * - いまの本文のどの URL がカードかを見て（`parseNoteBlocks` の embed。［貼り付け後］と同じ見分け）、
 *   書く面へ送る字を決める（`core/noteSurface.ts` の `noteCardFace`。［貼り付け後］と同じ字）
 * - いつ問い合わせるかは `core/noteCardPace.ts`、決まりと回数は `core/noteCardInfo.ts`、通信は
 *   `noteCardFetch.ts`。**［貼り付け後］も書く面も、ここの控え1つを読む**
 *
 * **絵は、まだ送っていないものだけを送る。** 1枚で1MBを超えることがあり、打つたびの便に載せると重い。
 */

/** 書く面へ送るカード。`update` の便に添えるほか、題名や絵が取れたときは単独で送る */
export interface NoteCardsMessage {
  /** URL → カードに出す字（いまの本文のぶんを毎回まるごと） */
  noteCards: Record<string, NoteCardFace>;
  /** URL → 絵（`data:`）。新しく取れたものだけ。無ければ付けない */
  noteCardImages?: Record<string, string>;
}

/** 本文の、カードになる URL（重なりを除く。並びは本文の順） */
export function noteCardUrls(text: string, markers?: MemoMarkers): string[] {
  const urls = parseNoteBlocks(text, markers).flatMap((block) => (block.kind === "embed" ? [block.url] : []));
  return [...new Set(urls)];
}

export interface NoteCardHostDeps {
  /** いまの本文（LF 区切り） */
  text(): string;
  markers(): MemoMarkers | undefined;
  /** 画面が見えているか */
  visible(): boolean;
  log(text: string): void;
  /** 題名か絵が取れた（呼ぶ側が書く面と［貼り付け後］へ送り直す） */
  onInfo(): void;
  /** 問い合わせる口（試験で差し替える） */
  source?: NoteCardInfoSource;
}

export class NoteCardHost {
  private readonly source: NoteCardInfoSource;
  private readonly pace: NoteCardPace<ReturnType<typeof setTimeout>>;
  /** 画面へ送った絵 */
  private readonly sent = new Set<string>();
  private closed = false;

  constructor(private readonly deps: NoteCardHostDeps) {
    // 閉じた画面は「見えているか」を訊くと止まるので、先に閉じたかを見る
    const visible = (): boolean => !this.closed && deps.visible();
    this.source = deps.source ?? createNoteCardInfoSource(deps.log, { visible });
    this.pace = new NoteCardPace({
      urls: () => noteCardUrls(deps.text(), deps.markers()),
      visible,
      ask: (urls) =>
        this.source.want(urls, () => {
          if (!this.closed) deps.onInfo();
        }),
      now: () => Date.now(),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (handle) => clearTimeout(handle),
    });
  }

  /** 取れている題名と絵（［貼り付け後］が読む） */
  known(url: string): NoteCardInfo | undefined {
    return this.source.known(url);
  }

  /** 本文が変わった・画面が見えた・設定が変わったあとに呼ぶ（待ち終えた URL があれば問い合わせる） */
  look(): void {
    this.pace.look();
  }

  /** 書く面へ送る字と、まだ送っていない絵（呼んだ側は必ず送る） */
  message(text: string): NoteCardsMessage {
    const noteCards: Record<string, NoteCardFace> = {};
    const images: Record<string, string> = {};
    for (const url of noteCardUrls(text, this.deps.markers())) {
      const info = this.source.known(url);
      noteCards[url] = noteCardFace(url, info);
      if (info?.image && !this.sent.has(url)) {
        images[url] = info.image;
        this.sent.add(url);
      }
    }
    return Object.keys(images).length > 0 ? { noteCards, noteCardImages: images } : { noteCards };
  }

  /** 画面が読み込み直した（ready がもう一度来た）。送った絵は画面に残っていない */
  forgetSent(): void {
    this.sent.clear();
  }

  dispose(): void {
    this.closed = true;
    this.pace.dispose();
    // 順番を待っているものも始めない
    this.source.want([], () => undefined);
  }
}
