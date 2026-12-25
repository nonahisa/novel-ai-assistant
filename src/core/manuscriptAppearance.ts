/**
 * 原稿エディタの見た目を、どう決めるか（設計書6.25.5）。
 *
 * 決め手が4つある——**前の話から持って来た見た目**・**入口で決まった向き**
 * （「原稿（横書）」で開いた）・**画面が覚えていた値**・**設定の既定**。
 * どれが勝つかを画面側とこちらの2か所に書くと、片方だけが直る日が来るので、
 * ここ1か所に置いて**画面へは決まった結果だけを渡す**。
 */

/** 画面の見た目。向きと大きさは作品の種類ごと（`kindAppearance.ts`）、組んで書くは原稿ごとに覚える */
export interface ManuscriptAppearance {
  /** 縦書きか */
  vertical: boolean;
  /** 文字の大きさ（px。画面の「＋」「ー」） */
  size: number;
  /** 組んで書く面にいるか（設計書6.34） */
  compose: boolean;
}

/**
 * 画面が覚えていた値（`vscode.getState()`）。
 *
 * **どれも任意にしてある。** はじめて開く原稿では空で、古い state には
 * 当時まだ無かった項目が欠けている。
 */
export interface SavedAppearance {
  vertical?: boolean;
  size?: number;
  compose?: boolean;
}

/** 文字の大きさの既定（画面の初期値と揃える） */
export const MANUSCRIPT_SIZE_DEFAULT = 16;

/** 画面の「＋」「ー」が動ける範囲。ここから外れた値は畳む */
export const MANUSCRIPT_SIZE_MIN = 9;
export const MANUSCRIPT_SIZE_MAX = 40;

/**
 * この原稿を、どの見た目で開くかを決める。
 *
 * 向きの優先順位は **「縦書きで開く」 ＞ 引き継ぎ ＞ 作品の種類の覚え ＞ 入口 ＞ この原稿の覚え ＞ 設定の既定**。
 * 大きさは **引き継ぎ ＞ 種類の覚え ＞ この原稿の覚え ＞ 既定**、組んで書くは **引き継ぎ ＞ この原稿の覚え ＞ 既定**。
 *
 * **種類の覚えは、原稿の覚えと入口より強い**（作者の決定 2026-12-25、台帳 D0028「先に原稿ごとに覚えた設定が
 * あっても、種類の設定にそろえる」）。本文をふつうに開くときの入口は横書きなので、入口のほうを強くすると、
 * 縦書きにした種類が毎回横書きへ戻る。
 *
 * **0.63.1 まで、入口が引き継ぎより強かった**（2026-09-15に直した）。
 * 入口を強くしたのは「メニューで『縦書きで開く』『横書きで開く』と選んだのに
 * 別の向きで開いたら、選んだ意味が無い」ためで、狙いとしては正しい。
 * だが**「次の話 →」「最新話を書く」で開くときの入口は、作者が選び直した
 * ものではない**——前のタブの viewType がそのまま引き継がれるだけである。
 *
 * そして**本文を開くときの既定は横書きの入口**（`manuscriptViewTypeFor`）で、
 * 横書きの入口だけが `forceVertical: false` を立てる。結果として、
 * **横書きの入口で開いた原稿を「縦書きにする」で縦にしてから次の話へ進むと、
 * 受け継いだ入口が引き継ぎを黙って上書きして横書きに戻っていた**
 * （実機、2026-09-15。A-13の項目20）。
 *
 * **`carry` が入っているのは、作者が入口を選び直していないときだけである。**
 * メニューの「縦書きで開く」（`novelai.openVertical`）は引き継ぎを置かない
 * ——0.96.10 からは `openManuscriptVertical` が受け持ち、その原稿のタブが
 * 既にあれば前に出して画面の中で縦へ切り替え、無ければ縦の入口で開く。
 * どちらの道も `pendingAppearance` には触れない。だから「引き継ぎがあるなら、
 * それが作者のいま見ている向きだ」と読んでよい。
 *
 * @param chosenVertical 作者が「縦書きで開く」を選んで開いた（この1回だけ）
 * @param kind この作品の種類が覚えている見た目。まだ変えたことの無い欄は無い
 * @param carry 前の話から持って来た見た目（設計書6.25.5）。
 *   前後の話・最新話・MD化で開き直したときだけ入る
 * @param forceVertical 入口で向きが決まっているなら、その向き
 */
export function resolveInitialAppearance(input: {
  saved?: SavedAppearance;
  carry?: ManuscriptAppearance;
  kind?: { vertical?: boolean; size?: number };
  chosenVertical?: boolean;
  forceVertical?: boolean;
  verticalDefault: boolean;
  sizeDefault?: number;
}): ManuscriptAppearance {
  const { saved, carry, kind, chosenVertical, forceVertical, verticalDefault } = input;
  const sizeDefault = clampSize(input.sizeDefault, MANUSCRIPT_SIZE_DEFAULT);
  return {
    vertical: chosenVertical
      ? true
      : (carry?.vertical ?? kind?.vertical ?? forceVertical ?? saved?.vertical ?? verticalDefault),
    size: clampSize(carry?.size ?? kind?.size ?? saved?.size, sizeDefault),
    /*
      **組んで書くが標準**（作者の指定、2026-08-29）。覚えていないなら
      組んで書くから始め、覚えた値が false の原稿だけ打つ面で開く
      （抜けるボタンはもう無いので、いま false になるのは安全弁が
      「書く」へ落としたときと、ボタンがあった頃に抜けた原稿だけ）。
    */
    compose: carry ? carry.compose : saved?.compose !== false,
  };
}

/**
 * 次に開く原稿のために置かれた見た目を、**1回だけ**取り出す。
 *
 * 取り出したら消すのは、引き継ぐのが「前後の話を行き来した、その1回」に
 * 限るためである。残しておくと、あとで同じ原稿をふつうに開いたときに
 * 古い見た目が蘇り、その原稿が覚えている値を黙って押し流す。
 */
export function takeCarriedAppearance(
  pending: Map<string, ManuscriptAppearance>,
  key: string
): ManuscriptAppearance | undefined {
  const carried = pending.get(key);
  if (!carried) return undefined;
  pending.delete(key);
  return carried;
}

/**
 * 前に出すだけで済んだあと、その原稿へ置いた見た目を**必ず**片づける
 * （設計書6.25.11）。
 *
 * 台帳に無いがタブはある原稿（拡張機能ホストが起き直したあとの背景のタブ等）へ
 * 「次の話 →」で移ると、見た目は `pendingAppearance` に置かれ、開く共通の口は
 * そのタブを前に出すだけで終わる。前に出したことで画面が立ち上がれば、その画面が
 * `ready` で取り出す。**立ち上がらなければ誰も取りに来ず**、後日その原稿を
 * 新しく開いたときに古い見た目（縦横・大きさ）が当たる。
 *
 * - 既に誰かが取っていった → 何もしない（`"none"`。二重に当てない）
 * - 残っていて、立ち上がった画面がある → その画面へ直に当てる（`"applied"`。
 *   `ready` の前なら画面側が当てるのを待つ）
 * - 残っていて、画面が無い → 捨てる（`"discarded"`）
 *
 * **期限で失効させる形は採らない。** 期限の内に同じ原稿を別の道で開き直すと
 * 古い見た目が当たる窓が残り、「取り残しが確実に起きない」を満たさない。
 */
export function settleCarriedAppearance(
  pending: Map<string, ManuscriptAppearance>,
  key: string,
  live: { applyAppearance(next: ManuscriptAppearance): void } | undefined
): "none" | "applied" | "discarded" {
  const leftover = takeCarriedAppearance(pending, key);
  if (!leftover) return "none";
  if (live) {
    live.applyAppearance(leftover);
    return "applied";
  }
  return "discarded";
}

/**
 * 大きさを画面が扱える範囲へ畳む。
 *
 * **画面から届く値も、覚えていた値も信用しない**（`getState` は作者が
 * 書き換えられる場所ではないが、古い版の値が残ることはある）。
 */
function clampSize(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(MANUSCRIPT_SIZE_MAX, Math.max(MANUSCRIPT_SIZE_MIN, Math.round(value)));
}
