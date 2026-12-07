import * as vscode from "vscode";
import { NoteCardInfoSource } from "../core/noteCardInfo";
import { isWebRuntime } from "../core/runtime";

/**
 * 原稿（note）の埋め込みカードの題名と絵を取りに行く口（設計書6.69）。
 *
 * 決まり（設定が切なら問い合わせない・ブラウザ版では取りに行かない・失敗は黙って
 * ログだけ）は `core/noteCardInfo.ts` が持つ。ここは設定の読み方と、通信の中身だけ。
 */

/** 設定の名前（package.json の `novelai.noteEditor.fetchCardInfo`。既定は切） */
export const NOTE_CARD_FETCH_SETTING = "noteEditor.fetchCardInfo";

/** ページの HTML の読む量の上限。題名と絵の印は頭の方にある */
const PAGE_MAX_BYTES = 1024 * 1024;
/** 絵の読む量の上限（これを超えたら使わない。core 側の上限と同じ） */
const IMAGE_MAX_BYTES = 1024 * 1024;

/** 大きさの上限まで読む。上限を超えたら、そこで読むのをやめる */
async function readCapped(response: Response, max: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer()).subarray(0, max + 1);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total <= max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.length;
  }
  await reader.cancel().catch(() => undefined);
  const out = new Uint8Array(Math.min(total, max + 1));
  let at = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, out.length - at);
    out.set(part, at);
    at += part.length;
    if (at >= out.length) break;
  }
  return out;
}

async function fetchOk(url: string, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { signal, redirect: "follow" });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
  }
  return response;
}

/**
 * 画面1枚ぶんの問い合わせの覚えを作る（その画面を閉じれば一緒に消える）。
 *
 * @param log 記録の書き先（その原稿の作品のログ）
 */
export function createNoteCardInfoSource(log: (text: string) => void): NoteCardInfoSource {
  return new NoteCardInfoSource({
    enabled: () =>
      vscode.workspace.getConfiguration("novelai").get<boolean>(NOTE_CARD_FETCH_SETTING, false) ===
      true,
    web: isWebRuntime,
    fetchPage: async (url, signal) => {
      const response = await fetchOk(url, signal);
      const bytes = await readCapped(response, PAGE_MAX_BYTES);
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    },
    fetchImage: async (url, signal) => {
      const response = await fetchOk(url, signal);
      return {
        type: response.headers.get("content-type") ?? "",
        bytes: await readCapped(response, IMAGE_MAX_BYTES),
      };
    },
    log,
    maxImageBytes: IMAGE_MAX_BYTES,
  });
}
