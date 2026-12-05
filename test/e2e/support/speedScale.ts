/**
 * 速さを見るテストの上限に掛ける倍率（環境変数 `NOVELAI_E2E_SPEED_SCALE`。既定は 1）。
 *
 * ノートPCでは、同期の確認の窓が 0.128.0 でも 1.10.0 でも約3.1〜3.4秒で、上限の3秒を毎回越えた
 * （2026-12-06。版の差は揺れの幅の内で、機械の遅さ）。上限そのものを緩めると、速い機械で遅くなったときに
 * 気づけない。そこで上限は速い機械に合わせたまま、遅い機械で流すときだけ倍率を付ける（ノートPCは 1.5 など）。
 *
 * 1 より小さい値・数でない値は 1 とみなす（上限を厳しくする道は持たない。書き間違いで落ちないように）。
 */
export const SPEED_SCALE_ENV = "NOVELAI_E2E_SPEED_SCALE";

export function speedScale(): number {
  const raw = process.env[SPEED_SCALE_ENV];
  const value = raw === undefined ? Number.NaN : Number(raw);
  return Number.isFinite(value) && value > 1 ? value : 1;
}

/** 上限（ms）に倍率を掛ける */
export function scaledLimit(baseMs: number): number {
  return Math.round(baseMs * speedScale());
}

/** 失敗の文に添える一言（倍率を付けて流したかが、離れた機械の落ち方から読めるように） */
export function describeSpeedScale(): string {
  const scale = speedScale();
  return scale === 1 ? "倍率なし" : `${SPEED_SCALE_ENV}=${scale}`;
}
