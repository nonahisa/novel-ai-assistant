import { publicHttpsRefusal } from "./publicUrl";
import { bytesToBase64 } from "./voiceEngine";

/**
 * 原稿（note）の埋め込みカードに出す題名と絵（作者の決定 2026-12-06。設計書6.69）。
 *
 * ## 最初から問い合わせる。切れば1回も問い合わせない
 *
 * 設定 `novelai.noteEditor.fetchCardInfo` は最初から入（作者の答え 2026-12-20。それまでは切）。
 * 原稿（note）を開いているあいだ、書いた URL のサイトへ問い合わせる。だから増える問い合わせを抑える：
 *
 * - **1つの URL は、画面を開いているあいだに1回だけ**（失敗しても問い合わせ直さない）
 * - **同時に走らせるのは3本まで**。残りは順番を待つ
 * - 始める直前に、設定・画面が見えているか・その URL がまだ本文に在るかを見る
 *
 * 打っている途中の URL を避ける間合いは `noteCardPace.ts` が持つ。ここへ渡ってくるのは待ち終えた URL だけ。
 * 取れないあいだと設定が切のときは、URL の形だけで描く（`noteSurface.ts` の `noteCardFace`）。
 *
 * ## 問い合わせるのは拡張機能の側
 *
 * 画面（webview）からは外へ出ない。絵もこちらで取り、`data:` にして渡す。
 * ブラウザ版では取りに行かない（設計書5.8。`web()`）。
 *
 * ## https の、家の外のサイトだけ（作者の答え 2026-12-08）
 *
 * カードの URL も、ページが指す絵の置き場も、`publicUrl.ts` の決まりで確かめてから
 * 取りに行く（http と家の中の番地・名前は断り、URL の形のままにする）。
 * 転送先の確かめは、通信を持つ呼ぶ側（`features/noteCardFetch.ts`）が1回ずつ行う。
 *
 * ## 失敗は黙って URL の形のまま
 *
 * 時間の上限・HTTP の失敗・読めないページは、カードを URL の形のままにして、
 * 理由をログに残すだけにする（作者の手を止めるほどのことではない）。
 * 失敗の文から原因を決めつけない（実装ルール5）。同じ URL はこの間もう問い合わせない。
 *
 * 取った題名・絵は表示だけに使い、原稿には書かない。
 *
 * 通信そのもの（`fetchPage`・`fetchImage`）は呼ぶ側が渡す（ここは vscode に触らない）。
 */

export interface NoteCardInfo {
  title?: string;
  /** `data:image/…;base64,…` の形の絵（画面から外へ出ないように、こちらで取ってある） */
  image?: string;
}

export interface NoteCardInfoDeps {
  /** 設定が入っているか（問い合わせるたびに読む。途中で切ればそこから問い合わせない） */
  enabled(): boolean;
  /** ブラウザ版か（取りに行かない） */
  web(): boolean;
  /** 画面が見えているか（裏のタブでは新しく始めない）。省けば見えている扱い */
  visible?(): boolean;
  /** ページの HTML を取る。上限を超える大きさは呼ぶ側が切る */
  fetchPage(url: string, signal: AbortSignal): Promise<string>;
  /** 絵を取る */
  fetchImage(url: string, signal: AbortSignal): Promise<{ type: string; bytes: Uint8Array }>;
  /** ログに残す（作者への知らせには出さない） */
  log(text: string): void;
  /** 1件の時間の上限（ミリ秒）。既定は8秒 */
  timeoutMs?: number;
  /** 絵の大きさの上限（バイト）。既定は1MB */
  maxImageBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_IMAGE_BYTES = 1024 * 1024;
/** 同時に走らせる数の上限（1本はページとその絵） */
const MAX_RUNNING = 3;
/** 題名の長さの上限（カードに収まる長さ。長すぎるものは切る） */
const TITLE_MAX = 200;

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** ページの HTML から、題名と絵の URL を読む（og → twitter → title の順） */
export function parseCardInfo(html: string, pageUrl: string): { title?: string; imageUrl?: string } {
  const title =
    metaContent(html, "og:title") ?? metaContent(html, "twitter:title") ?? titleTag(html);
  const imageRaw = metaContent(html, "og:image") ?? metaContent(html, "twitter:image");
  let imageUrl: string | undefined;
  if (imageRaw) {
    try {
      const resolved = new URL(imageRaw, pageUrl).toString();
      if (isHttpUrl(resolved)) imageUrl = resolved;
    } catch {
      // 読めない絵の URL は使わない
    }
  }
  const cleaned = title ? tidyTitle(title) : "";
  return {
    ...(cleaned ? { title: cleaned } : {}),
    ...(imageUrl ? { imageUrl } : {}),
  };
}

/** `<meta property="…" content="…">`（並びの順は問わない） */
function metaContent(html: string, name: string): string | undefined {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    const key = attribute(tag, "property") ?? attribute(tag, "name");
    if (key?.toLowerCase() !== name) continue;
    const content = attribute(tag, "content");
    if (content && content.trim()) return decodeEntities(content.trim());
  }
  return undefined;
}

function attribute(tag: string, name: string): string | undefined {
  const found = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  if (!found) return undefined;
  return found[1] ?? found[2] ?? found[3];
}

function titleTag(html: string): string | undefined {
  const found = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return found ? decodeEntities(found[1]) : undefined;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => safeChar(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => safeChar(parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function safeChar(code: number): string {
  // 制御文字・範囲の外は空白にする（表示が崩れないように）
  if (!Number.isInteger(code) || code < 0x20 || code > 0x10ffff) return " ";
  return String.fromCodePoint(code);
}

function tidyTitle(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim();
  return flat.length > TITLE_MAX ? flat.slice(0, TITLE_MAX) + "…" : flat;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * URL ごとの題名と絵の覚え（拡張機能が動いている間だけ。ファイルには書かない）。
 */
export class NoteCardInfoSource {
  private readonly found = new Map<string, NoteCardInfo>();
  /** 失敗した・何も取れなかった URL（この間はもう問い合わせない） */
  private readonly done = new Set<string>();
  private readonly pending = new Map<string, Promise<void>>();
  /** 順番を待っている URL（前から順に。頼まれるたびに置き換える） */
  private waiting: string[] = [];
  private onChange: () => void = () => undefined;

  constructor(private readonly deps: NoteCardInfoDeps) {}

  /** 取れていれば、その題名と絵 */
  known(url: string): NoteCardInfo | undefined {
    return this.found.get(url);
  }

  /**
   * 見えているカードの URL を渡す。設定が入っていて、まだ問い合わせていないものだけ
   * 取りに行き、何か取れたら `onChange` を呼ぶ（画面を組み直すきっかけ）。
   *
   * 順番を待っているものは、**渡された並びで置き換える**（待つ間に本文から消えた URL は問い合わせない）。
   */
  want(urls: readonly string[], onChange: () => void): void {
    this.waiting = [];
    this.onChange = onChange;
    if (!this.deps.enabled() || this.deps.web()) return;
    for (const url of new Set(urls)) {
      if (this.found.has(url) || this.done.has(url) || this.pending.has(url)) continue;
      const refusal = publicHttpsRefusal(url);
      if (refusal) {
        // 断ったものはもう問い合わせない。URL の形のまま描く（設定が切のときと同じ）
        this.deps.log(`原稿（note）：カードの題名を問い合わせませんでした（${url}）：${refusal}`);
        this.done.add(url);
        continue;
      }
      this.waiting.push(url);
    }
    this.start();
  }

  /** 空いている分だけ始める。始める直前の設定と画面の見え方で決める */
  private start(): void {
    while (this.pending.size < MAX_RUNNING && this.waiting.length > 0) {
      if (!this.deps.enabled() || this.deps.visible?.() === false) return;
      const url = this.waiting.shift() as string;
      const job = this.lookUp(url)
        .then((info) => {
          if (info) {
            this.found.set(url, info);
            this.onChange();
          } else {
            this.done.add(url);
          }
        })
        .finally(() => {
          this.pending.delete(url);
          this.start();
        });
      this.pending.set(url, job);
    }
  }

  /** 問い合わせ中のものが全部片づくまで待つ（試験と後片づけのため） */
  async settled(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending.values()]);
    }
  }

  private async lookUp(url: string): Promise<NoteCardInfo | undefined> {
    let parsed: { title?: string; imageUrl?: string };
    try {
      parsed = parseCardInfo(await this.withTimeout((signal) => this.deps.fetchPage(url, signal)), url);
    } catch (error) {
      this.deps.log(`原稿（note）：カードの題名を取れませんでした（${url}）：${reasonOf(error)}`);
      return undefined;
    }
    const info: NoteCardInfo = parsed.title ? { title: parsed.title } : {};
    const imageRefusal = parsed.imageUrl ? publicHttpsRefusal(parsed.imageUrl) : undefined;
    if (parsed.imageUrl && imageRefusal) {
      // ページが指す絵の置き場にも同じ決まりを当てる。題名だけは出す
      this.deps.log(`原稿（note）：カードの絵を問い合わせませんでした（${parsed.imageUrl}）：${imageRefusal}`);
    } else if (parsed.imageUrl && this.deps.enabled()) {
      const image = parsed.imageUrl;
      try {
        const got = await this.withTimeout((signal) => this.deps.fetchImage(image, signal));
        const max = this.deps.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES;
        const type = got.type.split(";")[0].trim().toLowerCase();
        if (!type.startsWith("image/")) {
          this.deps.log(`原稿（note）：カードの絵が画像ではないので使いませんでした（${image}・${type || "種類なし"}）`);
        } else if (got.bytes.length > max) {
          this.deps.log(`原稿（note）：カードの絵が大きすぎるので使いませんでした（${image}・${got.bytes.length}バイト）`);
        } else {
          info.image = `data:${type};base64,${bytesToBase64(got.bytes)}`;
        }
      } catch (error) {
        this.deps.log(`原稿（note）：カードの絵を取れませんでした（${image}）：${reasonOf(error)}`);
      }
    }
    return info.title || info.image ? info : undefined;
  }

  private async withTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const limit = this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`時間の上限（${Math.round(limit / 1000)}秒）を過ぎました`));
      }, limit);
    });
    try {
      return await Promise.race([run(controller.signal), timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
