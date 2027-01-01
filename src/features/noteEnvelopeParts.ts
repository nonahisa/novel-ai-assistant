import * as vscode from "vscode";
import * as paths from "../core/paths";
import type { MemoMarkers } from "../core/memoMarkers";
import {
  buildNoteHtml,
  inlineImageSkips,
  noteEnvelopeNotice,
  noteImageCandidates,
  selectNoteImages,
  type NoteImageFileAccess,
} from "../core/noteEnvelope";
import { POSTING_ENVELOPE_IMAGE_LIMITS, type PostingEnvelopeImage } from "../core/postingEnvelope";
import { resolveNoteImagePath } from "../core/noteSurface";

/**
 * note 宛ての封筒に足す `html`・`images` を組む（設計書6.79.3。1.18.0）。
 *
 * 組み立ての決まりは `core/noteEnvelope.ts` が持ち、ここは画像のファイルを読む道だけを渡す。
 * **読むのは `vscode.workspace.fs` と `paths.toUri` だけ**——ブラウザ版（作品が
 * `vscode-vfs://` にある）でも同じ道で読める（設計書5.8）。
 *
 * **作品フォルダーの中の画像だけを読む**（`resolveNoteImagePath`。原稿（note）の［貼り付け後］が
 * 見せる画像と同じ決まり）。原稿に書いた道ひとつで、手元のどのファイルでもクリップボードへ
 * 載せられる、を作らない。
 */
export interface NoteEnvelopeParts {
  /** 載せないときは undefined（本文が長すぎてヘルパーが断る大きさになったとき） */
  html?: string;
  images: PostingEnvelopeImage[];
  /** 作者への知らせ（載せなかった画像・ヘルパー経由でだけ起きる注意）。無ければ undefined */
  notice?: string;
  /** 載せなかった画像の枚数（案内の書き出しに使う） */
  skippedImages: number;
}

export async function noteEnvelopeParts(input: {
  /** 話の本文（変換前。字のコピーと同じものを渡す） */
  body: string;
  memoMarkers: MemoMarkers;
  /** 話のファイルの場所（画像の相対の道を解く起点）。分からなければ画像は載せない */
  episodePath?: string;
  /** 作品フォルダー。分からなければ画像は載せない */
  workFolder?: string;
  /**
   * 画像を読めなかったときの記録先（知らせには理由の種類だけを出し、細かい失敗はログへ。握りつぶさない）。
   * 作品のログファイルへ向けるのは呼ぶ側（投稿キットは入口で `useLogFile` を通している）
   */
  onReadError?: (location: string, error: unknown) => void;
}): Promise<NoteEnvelopeParts> {
  const candidates = noteImageCandidates(input.body, input.memoMarkers);
  const episodePath = input.episodePath;
  const access: NoteImageFileAccess = {
    resolve: (src) =>
      episodePath ? resolveNoteImagePath(episodePath, src, input.workFolder) : undefined,
    size: async (location) => {
      try {
        const stat = await vscode.workspace.fs.stat(paths.toUri(location));
        // フォルダーは画像ではない（`![…](挿絵)` のように拡張子付きのフォルダー名もありうる）
        return stat.type & vscode.FileType.Directory ? undefined : stat.size;
      } catch {
        return undefined;
      }
    },
    read: async (location) => {
      try {
        return await vscode.workspace.fs.readFile(paths.toUri(location));
      } catch (error) {
        input.onReadError?.(location, error);
        return undefined;
      }
    },
  };
  const selection = await selectNoteImages(candidates, access);
  const built = buildNoteHtml(input.body, {
    memoMarkers: input.memoMarkers,
    refs: selection.refs,
  });
  const skipped = [...selection.skipped, ...inlineImageSkips(built.inlineImages)];

  /*
    **ヘルパーが断る長さなら、書式と画像を付けずに渡す**（字だけの `body` で貼られる）。
    note の記事がここまで長くなることはまず無いが、付けたまま渡すと封筒ごと断られ、何も入らない
  */
  if (built.html.length > POSTING_ENVELOPE_IMAGE_LIMITS.htmlLength) {
    return {
      images: [],
      skippedImages: candidates.length,
      notice:
        "本文が長すぎるため、見出しや太字などの書式と画像を付けずに、文字だけで渡す形にしました。",
    };
  }
  const notice = noteEnvelopeNotice({ skipped, notices: built.notices });
  return {
    html: built.html,
    images: selection.images,
    skippedImages: skipped.length,
    ...(notice ? { notice } : {}),
  };
}
