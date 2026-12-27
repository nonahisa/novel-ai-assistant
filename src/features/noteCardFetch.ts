import * as vscode from "vscode";
import { NoteCardInfoSource } from "../core/noteCardInfo";
import { isWebRuntime } from "../core/runtime";
import { fetchOk, nodeResolveHost, readCapped, type ResolveHost } from "./publicFetch";

/**
 * 原稿（note）の埋め込みカードの題名と絵を取りに行く口（設計書6.69）。
 *
 * 決まり（設定が切なら問い合わせない・ブラウザ版では取りに行かない・失敗は黙って
 * ログだけ）は `core/noteCardInfo.ts` が持つ。ここは設定の読み方と、通信の中身だけ。
 *
 * 行き先の確かめと転送の追い方は `publicFetch.ts`。
 */

/** 設定の名前（package.json の `novelai.noteEditor.fetchCardInfo`。既定は入。作者の答え 2026-12-20） */
export const NOTE_CARD_FETCH_SETTING = "noteEditor.fetchCardInfo";

/** ページの HTML の読む量の上限。題名と絵の印は頭の方にある */
const PAGE_MAX_BYTES = 1024 * 1024;
/** 絵の読む量の上限（これを超えたら使わない。core 側の上限と同じ） */
const IMAGE_MAX_BYTES = 1024 * 1024;

/**
 * 画面1枚ぶんの問い合わせの覚えを作る（その画面を閉じれば一緒に消える）。
 *
 * @param log 記録の書き先（その原稿の作品のログ）
 * @param options.visible 画面が見えているか（裏のタブでは始めない）
 */
export function createNoteCardInfoSource(
  log: (text: string) => void,
  options: { resolveHost?: ResolveHost; visible?: () => boolean } = {}
): NoteCardInfoSource {
  const resolveHost = options.resolveHost ?? nodeResolveHost;
  return new NoteCardInfoSource({
    enabled: () =>
      vscode.workspace.getConfiguration("novelai").get<boolean>(NOTE_CARD_FETCH_SETTING, true) === true,
    web: isWebRuntime,
    ...(options.visible ? { visible: options.visible } : {}),
    fetchPage: async (url, signal) => {
      const response = await fetchOk(url, signal, resolveHost);
      const bytes = await readCapped(response, PAGE_MAX_BYTES);
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    },
    fetchImage: async (url, signal) => {
      const response = await fetchOk(url, signal, resolveHost);
      return {
        type: response.headers.get("content-type") ?? "",
        bytes: await readCapped(response, IMAGE_MAX_BYTES),
      };
    },
    log,
    maxImageBytes: IMAGE_MAX_BYTES,
  });
}
