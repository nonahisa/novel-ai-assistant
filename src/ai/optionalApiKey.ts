/**
 * 鍵が無くても使えるAI（Strata）で、**鍵で断られたときだけ**鍵を訊いて試し直す
 * （作者の頼み 2026-12-18「StrataのAPIキーの欄を足してください」。設計書6.123）。
 *
 * Strata はアプリで APIキーを作ったときだけ鍵を求める。AIの設定で選ぶたびに鍵を訊くと、
 * キーを作っていない作者には要らない窓になる。そこで、一覧の読み取りや生成の試しが
 * 401・403 で断られたときに初めて訊く。
 *
 * 窓・保存・試しは引数で受ける（単体テストで窓を作り物にするため）。
 * **試し直しは1回だけ**——また断られたら、その失敗をそのまま返して呼ぶ側の知らせに任せる
 * （訊き続けると、取りやめる以外に窓から出られなくなる）。
 */
export interface KeyRetryDeps<T> {
  /** 鍵で断られた結果か（種別で決める。文から当てない） */
  rejectedByKey(outcome: T): boolean;
  /** いま鍵が入っているか（窓の説明を「入力」と「入れ直し」で分ける） */
  hasKey(): Promise<boolean>;
  /** 鍵を訊く。取りやめたら undefined */
  askKey(hadKey: boolean): Promise<string | undefined>;
  saveKey(key: string): Promise<void>;
  /** もう一度試す（進み具合の帯の `Thenable` もそのまま受ける） */
  attempt(): PromiseLike<T>;
}

/** 鍵で断られていれば訊いて試し直した結果、そうでなければ（取りやめたときも）`first` を返す */
export async function retryAfterKeyRejection<T>(first: T, deps: KeyRetryDeps<T>): Promise<T> {
  if (!deps.rejectedByKey(first)) return first;
  const key = await deps.askKey(await deps.hasKey());
  if (!key) return first;
  await deps.saveKey(key);
  return deps.attempt();
}

/** 鍵の問題の種別か（`AIError.kind`。401 は authentication_failed、403 は permission_denied） */
export function isKeyRejectionKind(kind: string | undefined): boolean {
  return kind === "authentication_failed" || kind === "permission_denied";
}
