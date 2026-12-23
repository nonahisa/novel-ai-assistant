/**
 * 知識の topic（同じ事柄に付ける語）が、言い方の違いだけで同じ事柄かを決める（設計書6.88.6）。
 *
 * 抽出（P-37）は同じ事柄に同じ語を付けるよう頼まれているが、付けきれない。gemma4:26b は
 * 「王が亡くなった」と「王の死」、「盗んだのは番頭だ。床板の下に袋がある」と
 * 「番頭が盗んだのだ」を別の語で返した（2026-12-23 の記録①）。
 *
 * ## 決まり
 *
 * 言葉（漢字の並び・カタカナ・英数字）に分け、**短いほうの言葉が全部、長いほうにあり、
 * しかも2つ以上重なる**ときだけ同じ事柄とみなす。
 *
 * - 1つの言葉の重なりではつながない。「番号」と「金庫の番号」、「船の番号」と「金庫の番号」が
 *   つながると、別の事柄の台詞が全部候補になる
 * - 重なりが一般の語（番号・名前・場所など）だけのときもつながない
 * - 打ち消しの有無が違えばつながない（「宿を売ること」と「宿を売らないこと」）
 *
 * 見逃しは残る（「金庫の番号」を「番号」とだけ呼んだ chishiki-04、「白鳥丸」を「船」と
 * 呼んだ chishiki-06）。ここを通った組も、確かめの段（P-12b）を通らなければ作者に出さない。
 *
 * VS Code APIに依存しない（LLMも使わない）。
 */

/** 重なっても、同じ事柄の証拠にならない語 */
const GENERIC_WORDS: ReadonlySet<string> = new Set([
  "番号",
  "名前",
  "名",
  "場所",
  "居場所",
  "正体",
  "秘密",
  "理由",
  "原因",
  "真相",
  "事実",
  "事情",
  "話",
  "事",
  "物",
  "者",
  "人",
  "男",
  "女",
  "子",
  "時",
  "日",
  "所",
  "件",
  "中",
  "前",
  "後",
  "上",
  "下",
  "何",
  "誰",
  "私",
  "彼",
  "彼女",
]);

/**
 * 同じ意味の言い方。**測定で実際に出てきたものだけを入れる**（`predicateArity.ts` の
 * 言い換えの表と同じ方針）。足すほど、意味の違うものがつながる
 */
const SAME_MEANING: ReadonlyArray<{ pattern: RegExp; word: string }> = [
  // 「王が亡くなった」と「王の死」（2026-12-23 の記録①、chishiki-01）
  { pattern: /(?:お|御)?亡くな[らりるれっ]/gu, word: "死" },
];

/**
 * 1つの言葉。漢字の並びは、送り仮名1字をはさんだ続き（「抜け穴」「立ち聞き」）を1語とする。
 * 別々に数えると、「抜け穴」1語が重なっただけで2つの重なりになる
 */
const WORD =
  /[一-龯々〆ヶ]+(?:[きぎしじちびみりけげせてねべめれえ][一-龯々〆ヶ]+)*|[ァ-ヴー]{2,}|[A-Za-zＡ-Ｚａ-ｚ]+|[0-9０-９]+/gu;

const NEGATIVE = /ない|なかった|ません|ず(?:に|、|。|$)/u;

/** 同じ意味の言い方を1つの語に寄せた文。`topicWords` の言葉を文の中で探すときに使う */
export function normalizeTopicText(text: string): string {
  return SAME_MEANING.reduce((done, rule) => done.replace(rule.pattern, rule.word), text);
}

/** topic に入っている言葉（重複なし） */
export function topicWords(topic: string): string[] {
  return [...new Set(normalizeTopicText(topic).match(WORD) ?? [])];
}

/** 言い方が違うだけの同じ事柄か。一字一句同じなら、言葉の数を問わず同じ */
export function isSameTopic(a: string, b: string): boolean {
  if (a.trim() === "" || b.trim() === "") return false;
  if (a.trim() === b.trim()) return true;
  if (NEGATIVE.test(a) !== NEGATIVE.test(b)) return false;
  const left = topicWords(a);
  const right = topicWords(b);
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  if (short.length < 2 || !short.every((word) => long.includes(word))) return false;
  return short.some((word) => !GENERIC_WORDS.has(word));
}
