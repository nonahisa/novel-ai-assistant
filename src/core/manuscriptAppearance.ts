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
  /** 左右に並べた同じ話の、面ごとの向きだったか（`DirectionFace`） */
  ownDirection?: boolean;
}

/** 文字の大きさの既定（画面の初期値と揃える） */
export const MANUSCRIPT_SIZE_DEFAULT = 16;

/** 画面の「＋」「ー」が動ける範囲。ここから外れた値は畳む */
export const MANUSCRIPT_SIZE_MIN = 9;
export const MANUSCRIPT_SIZE_MAX = 40;

/**
 * この原稿を、どの見た目で開くかを決める。
 *
 * 向きの優先順位は **その場で選んだ向き（「縦書きで開く」・「エディターを再度開く」） ＞ 引き継ぎ ＞ 並べた面ごとの向き
 * ＞ 作品の記録 ＞ 作品の種類の覚え ＞ 入口 ＞ この原稿の覚え ＞ 設定の既定**。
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
 * @param facesOpen 同じ話を開いているタブの数（まだつながっていないタブも数える）。2つ以上あり、控えに
 *   面ごとの印があるときだけ、控えの向きが種類の覚えより強い（`restoresOwnDirection`）
 * @param chosenVertical 作者が「縦書きで開く」を選んで開いた（この1回だけ）
 * @param chosen 作者が「エディターを再度開く」で選んだ向き。作品の記録に書き終わるのを待たずに、この向きで出す
 * @param work この作品で作者が選んだ画面の向き（`rememberedDirection`。台帳 D0286）
 * @param kind この作品の種類が覚えている見た目。まだ変えたことの無い欄は無い
 * @param carry 前の話から持って来た見た目（設計書6.25.5）。
 *   前後の話・最新話・MD化で開き直したときだけ入る
 * @param forceVertical 入口で向きが決まっているなら、その向き
 */
export function resolveInitialAppearance(input: {
  saved?: SavedAppearance;
  carry?: ManuscriptAppearance;
  kind?: { vertical?: boolean; size?: number };
  work?: boolean;
  chosenVertical?: boolean;
  chosen?: boolean;
  forceVertical?: boolean;
  verticalDefault: boolean;
  sizeDefault?: number;
  facesOpen?: number;
}): ManuscriptAppearance {
  const { saved, carry, kind, chosenVertical, forceVertical, verticalDefault } = input;
  const sizeDefault = clampSize(input.sizeDefault, MANUSCRIPT_SIZE_DEFAULT);
  const own = restoresOwnDirection(saved, input.facesOpen) ? saved?.vertical : undefined;
  return {
    vertical: chosenVertical
      ? true
      : (input.chosen ?? carry?.vertical ?? own ?? input.work ?? kind?.vertical ?? forceVertical ?? saved?.vertical ?? verticalDefault),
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
 * 開き直した面を、控えにある面ごとの向きへ戻すか（ウィンドウの再読み込み・再起動。設計書6.25.5）。
 *
 * **面の数は、つながった面でなくタブで数えて渡す。** 面は1つずつ戻って来るので、1面目の時点で
 * つながった面を数えると、いつも1つになる。1面だけに減っていれば、種類の覚えに従う
 */
export function restoresOwnDirection(saved: SavedAppearance | undefined, facesOpen: number | undefined): boolean {
  return saved?.ownDirection === true && typeof saved.vertical === "boolean" && (facesOpen ?? 1) > 1;
}

/** 同じ話を開いている面の1つ（左右に並べた同じ話の向き。設計書6.25.5） */
export interface DirectionFace {
  /** いま見えているか（裏のタブは「並べている」に数えない） */
  isShown(): boolean;
  /** 種類の向きに従わず、この面の向きのままでいるか */
  ownDirection: boolean;
}

/**
 * 作者が面の向きを替えた。`"face"`＝この面だけ／`"kind"`＝作品の種類の覚えにする。
 *
 * **同じ話を2枚並べて見ている間だけ、押した面だけを替える**（作者の決定 2026-12-26、台帳 D0075。
 * D0028「同じ種類の開いている原稿もそろえる」の例外）。並べた面は、押していないほうも種類の向きに
 * 従わなくする——従わせると、別の話で向きを替えたときに、縦と横に並べた形が崩れる
 *
 * @param faces 同じ話の面の全部（押した面を含む）
 */
export function pickFaceDirection(faces: readonly DirectionFace[], pressed: DirectionFace): "face" | "kind" {
  const shown = faces.filter((face) => face === pressed || face.isShown());
  if (shown.length > 1) {
    for (const face of shown) face.ownDirection = true;
    return "face";
  }
  pressed.ownDirection = false;
  return "kind";
}

/**
 * 種類の向きに従わせずにおく面か（ほかの話で向きが替わったとき・「縦書き表示」で向きを当てるとき）。
 *
 * **印だけでなく、いま並んで見えているかも見る。** 画面のボタンのほかの道（「縦書き表示」、右の面が裏に
 * ある間に左を替えた）で縦と横に並んだ形には、印が付いていない。並んでいれば、ここで印を付ける
 *
 * @param faces 同じ話の面の全部
 */
export function holdFaceDirection(faces: readonly DirectionFace[], face: DirectionFace): boolean {
  if (face.ownDirection) return true;
  const shown = faces.filter((one) => one.isShown());
  if (shown.length < 2 || !shown.includes(face)) return false;
  for (const one of shown) one.ownDirection = true;
  return true;
}

/** 面が閉じた。1つだけになったら、また種類の向きに従う（いま見えている向きは、その場では動かさない） */
export function settleFaceDirections(left: readonly DirectionFace[]): void {
  if (left.length === 1) left[0].ownDirection = false;
}

/**
 * 種類の覚えが変わったときに、開いている面へ当てる見た目。変わらなければ undefined。
 *
 * **変わった欄だけに従う。** 覚えの全部を当て直すと、別の面で字を大きくしただけで、この面の向きが
 * 種類の向きへ戻る（並べた面・「縦書きで開く」で開いた面）
 */
export function followKindAppearance(
  now: ManuscriptAppearance,
  change: { vertical?: boolean; size?: number; fontFamily?: string },
  ownDirection: boolean
): ManuscriptAppearance | undefined {
  const next = {
    ...now,
    vertical: ownDirection ? now.vertical : (change.vertical ?? now.vertical),
    size: change.size ?? now.size,
  };
  return next.vertical === now.vertical && next.size === now.size ? undefined : next;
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
