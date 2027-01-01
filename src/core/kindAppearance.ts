import { MANUSCRIPT_SIZE_MAX, MANUSCRIPT_SIZE_MIN } from "./manuscriptAppearance";
import { isRecord } from "./isRecord";
import { WORK_KINDS, type WorkKindKey } from "./workKind";

/**
 * 原稿の画面の見た目を、作品の種類（小説・台本など）ごとに覚える（作者の決定 2026-12-25、台帳 D0028。設計書6.25.5）。
 *
 * 覚えるのは、縦書き・横書き／文字の大きさ／書体の3つ。**この PC だけの覚え**（globalState。同期の対象に入れない）
 * ——画面の大きさも、入っている書体も、PC ごとに違うため。
 *
 * VS Code API に依存しない。
 */
export interface KindAppearance {
  vertical?: boolean;
  /** 本文の字の大きさ（px） */
  size?: number;
  /** 書体。空文字は「既定（ゴシック）」を選んだこと。欄が無ければ、まだ選んでいない（設定の書体に従う） */
  fontFamily?: string;
}

export const KIND_APPEARANCE_KEY = "novelai.manuscriptEditor.appearanceByKind";

type Kept = Partial<Record<WorkKindKey, KindAppearance>>;

/** 置き場（`VerifiedState`） */
export interface KindAppearanceState {
  get<T>(key: string, defaultValue: T): T;
  patch<T>(key: string, defaultValue: T, change: (current: T) => T): Promise<T>;
}

/** 覚えを読む。**形の合わない欄は、無かったことにする**（ほかの欄まで捨てない） */
export function parseKindAppearances(raw: unknown): Kept {
  const kept: Kept = {};
  if (!isRecord(raw)) return kept;
  for (const { key } of WORK_KINDS) {
    const one = raw[key];
    if (!isRecord(one)) continue;
    const { vertical, size, fontFamily } = one;
    kept[key] = {
      ...(typeof vertical === "boolean" ? { vertical } : {}),
      ...(typeof size === "number" && size >= MANUSCRIPT_SIZE_MIN && size <= MANUSCRIPT_SIZE_MAX ? { size } : {}),
      ...(typeof fontFamily === "string" ? { fontFamily } : {}),
    };
  }
  return kept;
}

/** @param change 今回変えた欄だけ。受けた側は、ここに無い欄を当て直さない */
type KindAppearanceListener = (kind: WorkKindKey, source: unknown, change: KindAppearance) => void;

export class KindAppearanceStore {
  private readonly listeners = new Set<KindAppearanceListener>();

  constructor(private readonly state: KindAppearanceState) {}

  of(kind: WorkKindKey): KindAppearance {
    return parseKindAppearances(this.state.get<unknown>(KIND_APPEARANCE_KEY, {}))[kind] ?? {};
  }

  /**
   * 作者が変えた欄だけを覚える（ほかの種類・ほかの欄は、いまの値のまま）。
   *
   * `undefined` を渡した欄は、記録から外す（［元に戻す］で、まだ変えたことの無い形へ戻すとき）。
   *
   * @param source 変えた画面。知らせを受けた側が、自分で変えた分を当て直さないために使う
   */
  async save(kind: WorkKindKey, change: KindAppearance, source?: unknown): Promise<void> {
    await this.state.patch<unknown>(KIND_APPEARANCE_KEY, {}, (current) => {
      const kept = parseKindAppearances(current);
      const next = { ...kept[kind], ...change };
      // 値の無い欄は書かない（読み直したときに形が変わり、書けたかの確かめが合わなくなる）
      return { ...kept, [kind]: Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)) };
    });
    for (const listener of [...this.listeners]) listener(kind, source, change);
  }

  /** 覚えが変わった（開いている同じ種類の原稿を、そろえるため） */
  onDidChange(listener: KindAppearanceListener): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => void this.listeners.delete(listener) };
  }
}
