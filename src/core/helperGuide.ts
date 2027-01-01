import type { PostingSiteId } from "../models/posting";

/**
 * ヘルパーへ渡す形でコピーしたあと、ブラウザで押す所を作者へ伝える（受付 T0105、作者の決定 D0328）。
 *
 * - カクヨム・アルファポリス：投稿画面に入れるヘルパーが、開いた画面で吹き出しを出す。
 *   こちらは開く URL に見分けの印を付けるだけ
 * - note・小説家になろう・ネオページ：ヘルパーは押されるまでその画面を見られない
 *   （入る範囲を足さない決まり）。画面を開く前に、こちらの窓で案内する
 *
 * VS Code API には依存しない。
 */

/**
 * 開く URL に付ける印（ヘルパーとの取り決め）。`#` から後ろはサイトへ送られないので、
 * 投稿サイトには何も伝わらない。題や作品名は載せない
 */
export const HELPER_GUIDE_MARK = "novelai-helper";

/** 覚えの id（`confirmMemory.ts`）。窓で「以降は訊かない」を選ぶと、次から出さない */
export const HELPER_GUIDE_CONFIRM_ID = "posting.helperGuide";

const BUBBLE_SITES: readonly PostingSiteId[] = ["kakuyomu", "alphapolis"];

/** ヘルパーの側が吹き出しで案内するサイトか */
export function helperShowsBubble(site: PostingSiteId): boolean {
  return BUBBLE_SITES.includes(site);
}

/** 印を付ける。登録された URL にもう `#` があれば、画面が使っている見込みなので触らない */
export function withHelperMark(url: string): string {
  return url.includes("#") ? url : `${url}#${HELPER_GUIDE_MARK}`;
}

/** 印を落とす。開いた画面のアドレスを、作者がそのまま投稿先へ登録することがある。ほかの `#` は触らない */
export function withoutHelperMark(url: string): string {
  const mark = `#${HELPER_GUIDE_MARK}`;
  return url.endsWith(mark) ? url.slice(0, -mark.length) : url;
}

/** 窓の文。`screen` は開く画面の名前、`contents` はコピーしたもの、`own` は作者が押すもの */
export function helperGuideText(input: {
  site: string;
  screen: string;
  contents: string;
  helperName: string;
  own: string;
  /** 開いた画面から、もう1つ先の画面へ進んでもらうとき */
  move?: string;
}): { message: string; detail: string } {
  return {
    message: `${input.site}の${input.screen}を開きます`,
    detail: [
      `${input.contents}をコピーしました。`,
      `${input.move ?? "画面が開いたら"}、ブラウザの右上にある「${input.helperName}」のアイコンを押してください。入力欄に自動で入ります。`,
      `${input.own}は、ご自身で押してください。`,
    ].join("\n"),
  };
}
