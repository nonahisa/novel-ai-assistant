/**
 * JSON のテキストの中の文字列（値と鍵）を、置き場所つきで並べる。
 *
 * **なぜ `JSON.parse` → `JSON.stringify` で書き直さないのか。** 書き直すと、替えたい1か所の
 * ほかに字下げ・改行・数の書き方（`1.0`）・エスケープの書き方まで変わる。番号の付け替え
 * （`duplicateIds.ts`）は「番号と、作者が選んだ参照だけを変える」約束なので、元のテキストの
 * その文字列だけを差し替えられるように、始まりと終わりの位置を返す。
 *
 * **先に `JSON.parse` を通したテキストにだけ使う。** ここは形の正しい JSON を前提に進み、
 * 壊れた形の細かい見分けはしない（壊れていれば例外）。
 */
export interface JsonStringToken {
  /** `key`＝オブジェクトの鍵、`value`＝文字列の値 */
  readonly role: "key" | "value";
  /** 根からの道。鍵の場合は、その鍵自身を最後に含む */
  readonly path: ReadonlyArray<string | number>;
  /** エスケープを解いた中身 */
  readonly value: string;
  /** 引用符を含む始まり（`text` の中の位置） */
  readonly start: number;
  /** 引用符を含む終わり（この位置の字は含まない） */
  readonly end: number;
}

export function jsonStringTokens(text: string): JsonStringToken[] {
  const tokens: JsonStringToken[] = [];
  // 先頭の BOM は JSON の外なので飛ばす（位置は元のテキストのまま数える）
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const fail = (): never => {
    throw new Error(`JSONの形が正しくありません（${at}文字目）。`);
  };
  const skipSpace = (): void => {
    while (at < text.length && " \t\r\n".includes(text[at])) at++;
  };
  const readString = (): { value: string; start: number; end: number } => {
    const start = at;
    if (text[at] !== '"') fail();
    at++;
    while (at < text.length && text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
    if (at >= text.length) fail();
    at++;
    return { value: JSON.parse(text.slice(start, at)) as string, start, end: at };
  };
  const readValue = (path: ReadonlyArray<string | number>): void => {
    skipSpace();
    const head = text[at];
    if (head === '"') {
      tokens.push({ role: "value", path, ...readString() });
    } else if (head === "{") {
      at++;
      skipSpace();
      if (text[at] === "}") {
        at++;
        return;
      }
      for (;;) {
        skipSpace();
        const key = readString();
        const child = [...path, key.value];
        tokens.push({ role: "key", path: child, ...key });
        skipSpace();
        if (text[at] !== ":") fail();
        at++;
        readValue(child);
        skipSpace();
        if (text[at] === ",") {
          at++;
          continue;
        }
        if (text[at] !== "}") fail();
        at++;
        return;
      }
    } else if (head === "[") {
      at++;
      skipSpace();
      if (text[at] === "]") {
        at++;
        return;
      }
      for (let index = 0; ; index++) {
        readValue([...path, index]);
        skipSpace();
        if (text[at] === ",") {
          at++;
          continue;
        }
        if (text[at] !== "]") fail();
        at++;
        return;
      }
    } else {
      // 数・true・false・null。中身は使わないので、区切りまで読み飛ばす
      const start = at;
      while (at < text.length && !" \t\r\n,]}".includes(text[at])) at++;
      if (at === start) fail();
    }
  };

  readValue([]);
  return tokens;
}
