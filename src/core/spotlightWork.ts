/**
 * 相談から光らせた**詳細メニューの項目**に、相談の作品を一時的に結びつける
 * （作者の判断 2026-11-01「合わせる」。設計書6.104）。
 *
 * ## なぜ要るか
 *
 * 相談が「この作品の、この操作」と示したので、**次に動かした1回**は、どの作品の
 * 話だったかを覚えておく。相談もメニューも同じ「選んだ作品」を読むので（設計書
 * 6.124.5）、動く作品はふだん変わらない。効くのは、光らせた操作をコマンドパレット
 * から動かしたとき——確かめの窓に「相談パネルの作品」と出る（`decideWorkTarget`）。
 * 光らせたあとで作品を選び直したら使わない（`extension.ts` の `spotlightWorkFor`）。
 *
 * ## 1回使ったら消える
 *
 * 押して確認の窓でやめたあと、作品を選び直してから押し直すこともある。
 * 結びつきを残し続けると、作者が選び直した作品より古い光らせが勝つ。
 * 迷ったら、ふだんの決め方（選んだ作品）へ戻す。
 *
 * VS Code API に依存しない。
 */
export class SpotlightWorkBinding {
  private bound: { readonly command: string; readonly workId: string } | undefined;

  /** 光らせた項目と相談の作品を結ぶ。**前の結びつきは捨てる**（光るのは1つだけ） */
  bind(command: string, workId: string): void {
    this.bound = { command, workId };
  }

  /** 結びつきを捨てる（光らせ直したとき・案内が終わったとき） */
  clear(): void {
    this.bound = undefined;
  }

  /**
   * 押された操作が光らせた項目なら、結んだ作品を返して**結びつきを消す**。
   * 別の操作なら何も返さず、結びつきも残す（光っている項目はまだ押されていない）。
   */
  take(command: string): string | undefined {
    if (!this.bound || this.bound.command !== command) return undefined;
    const { workId } = this.bound;
    this.bound = undefined;
    return workId;
  }
}
