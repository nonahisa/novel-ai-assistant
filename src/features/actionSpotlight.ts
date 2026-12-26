/**
 * 押すべき項目を、サイドバーのメニューで光らせる（設計書6.104・6.124.5）。
 *
 * 頼むのは相談・画面の案内・外部AI の3つで、どれも同じこの口を通る。光らせ方（分類を開く・
 * 所まで送る・瞬かせる・並びに無い操作を探した形で出す）は、メニューの側
 * （`mainMenuPanel.ts` の `show`）が持つ。
 *
 * ## 光らせられなかったことを隠さない
 *
 * このメニューから動かせない操作と、ビューを出せなかったときは `shown: false` を返す。
 * 画面の用意が間に合っていないだけのときは `preparing` を添える（用意ができれば光る）。
 * 光ったことにして案内を続けると、作者は画面のどこにも無いものを探すことになる。
 *
 * ## 焦点は奪わない
 *
 * 案内は相談パネルの中に出ており、作者はそこで読みながら押す。メニューへ焦点を移すと、
 * 入力欄から抜けてしまう。
 *
 * ## 光らせるだけで、作品は替えない（設計書6.104・6.124.5）
 *
 * 光った項目は、作者が選んでいる作品で動く。相談もメニューも同じ「選んだ作品」を
 * 読むので、ふだんは相談の作品と揃っている。答えを待つ間に作者が選び直したときも、
 * **あとから選んだほうが正しい**——光らせる側が前の作品へ戻すと、作者の気づかない所で
 * 別の作品が動く。食い違ったことは、相談が会話に1行出す（`workChatPanel.ts`）。
 */
import { keysForHost } from "../core/keyLabels";
import type { MenuShowResult } from "./mainMenuPanel";

export type SpotlightResult = {
  readonly shown: boolean;
  /** まだ光っていないが、メニューの用意ができれば光る */
  readonly preparing?: true;
};

export interface ActionSpotlight {
  show(command: string): Promise<SpotlightResult>;
  /** 光を消す。**案内が終わった／やめたときに呼ぶ** */
  clear(): void;
}

/** 光らせる先（`MainMenuPanel` がこの形を満たす） */
export interface SpotlightTarget {
  show(command: string): Promise<MenuShowResult>;
  clearSpot(): void;
}

export function createActionSpotlight(menu: SpotlightTarget): ActionSpotlight {
  return {
    show: async (command) => {
      const result = await menu.show(command);
      return { shown: result === "shown", ...(result === "preparing" ? { preparing: true as const } : {}) };
    },
    clear: () => menu.clearSpot(),
  };
}

/** 光らせた場所の言い方。**画面と記録で同じ言葉を使う** */
export function describeSpotlight(result: SpotlightResult): string {
  if (result.preparing) return "メニューの用意に時間がかかっています。用意ができたら光ります。";
  return result.shown
    ? "メニューで光らせました。"
    : keysForHost("この操作はメニューに見当たりませんでした。コマンドパレット（Ctrl+Shift+P）から探してください。");
}
