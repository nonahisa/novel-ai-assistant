/**
 * 読んだ JSON の、この版の知らない欄を持ち越す（設計書5.5.18）。
 *
 * 作者の一覧（指摘対象外の語など）は、1件の出し入れでファイル全体を書き直す。読むときに知っている欄
 * だけを拾うと、新しい版の製品やモバイル版が足した欄・作者が手で書き添えた欄が、次の保存で黙って
 * 消える（実装ルール2）。**使わなくても、持っていて書き戻す。**
 *
 * `vscode` に触らない（MCP の口も同じ読み方を通す）。
 */
export interface WithUnknownFields {
  /** この版の知らない欄。無ければ欄ごと持たない */
  unknownFields?: Record<string, unknown>;
}

/** 知らない欄を取り出す。返す形は、そのまま広げて混ぜられるようにしてある */
export function unknownFieldsOf(raw: unknown, known: readonly string[]): WithUnknownFields {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const rest = Object.entries(raw).filter(([key]) => !known.includes(key));
  return rest.length > 0 ? { unknownFields: Object.fromEntries(rest) } : {};
}

/**
 * この版が知っている欄の名前。**型の欄が1つでも抜けていると、型検査で落ちる**——抜けた欄は「知らない欄」
 * にも入り、書き戻すときに読んだときの値が勝って、作者の直しが元へ戻るため。
 *
 * `Held` は、ファイルには無い、読んだ値を持つためだけの欄
 */
export function fieldNames<T, Held extends keyof T = never>(
  names: Record<Exclude<keyof T, "unknownFields" | Held>, true>
): readonly string[] {
  return Object.keys(names);
}

/** 前の件を組み直すときに、知らない欄だけを持ち越す。`unknownFieldsOf` と同じく、そのまま広げて混ぜる */
export function carriedUnknownFields(entry: WithUnknownFields | undefined): WithUnknownFields {
  return entry?.unknownFields ? { unknownFields: entry.unknownFields } : {};
}

/** ファイルへ書く形。知らない欄を元の高さへ戻す */
export function withUnknownFieldsRestored(entry: WithUnknownFields): Record<string, unknown> {
  const { unknownFields, ...rest } = entry;
  return { ...rest, ...unknownFields };
}
