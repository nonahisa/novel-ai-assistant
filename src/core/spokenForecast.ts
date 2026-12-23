import { normalizeTopicText, topicWords } from "./topicSimilarity";

/**
 * 台詞が、その事柄を「知っていること」としてでなく、見立て（予言・占い・予想・推し量り・
 * もしもの話）として口にしているかを、言い方の字だけで決める（設計書6.88.6）。
 *
 * 見立ては、あとで本当に起きて「知った」と書かれても食い違いではない。占い師の
 * 「この橋は、三日後の夜に落ちると出ている」が候補になり、確かめ（P-12b knowledge 1.0。
 * 占い・予感は取り下げてよいと書いてある）も gemma4:26b が残した（2026-12-23 の記録）。
 *
 * ## 線の引き方
 *
 * **外した候補は、確かめの段にも作者にも届かない。迷う形は外さない**（残せば確かめがもう一度見る）。
 *
 * 1. 台詞を文と節に切り、topic の言葉が出てくる節を全部見る。**1つでも言い切っていれば
 *    見立てとしない**。「王が亡くなったのだから、都は騒がしいでしょうね」の「でしょう」は、
 *    王の死に掛かっていない
 * 2. 見立ての語は、topic の言葉のすぐあと（送り仮名だけをはさんだ所）にあるときだけ数える。
 *    「王が亡くなったことを、都はまだ知らないだろう」は、死を知っている人の台詞である
 *
 * ## わざと外さなかった形
 *
 * - 「〜んでしょう」「〜のだろう」と、「〜でしょう？」。知っていることの念押しに使う
 *   （chishiki-10 の「宿を売るんでしょう」は仕込んだ食い違い）
 * - 済んだことの「〜ただろう」「〜たでしょう」。「あの夜、王が亡くなったでしょう」と念押しにも
 *   なる。「たぶん」「きっと」などが同じ節にあれば外す
 * - 済んだことの「〜たと出ている」。新聞や帳面に書いてあるのかもしれない
 * - 「〜らしい」「〜そうだ（聞いた話）」「〜ようだ」「〜はずだ」。人から聞いて、または前から
 *   知っている言い方でもある
 * - 印の無い先の話（「三日後、橋は落ちる」「明日、宿を売る」）。決まった予定を知っている台詞と
 *   字では分けられない。**先の時の語も決め手にしない**——chishiki-09 の仕込みは
 *   「三日後の夜に落ちたのだから」と、済んだこととして言う
 * - 「もし」の無い「〜たら」「〜なら」。「宿を売るなら」は、聞いて知った人も言う
 * - 台詞の外の地の文にだけ断りがあるもの（「当てずっぽうだった」）。確かめの段が読む
 *
 * VS Code APIに依存しない（LLMも使わない）。
 */
export function isForecastSpeech(speech: string, topic: string): boolean {
  const words = topicWords(topic);
  if (words.length === 0) return false;

  let touched = false;
  const text = normalizeTopicText(speech.replace(/[「」『』“”"]/gu, ""));
  for (const sentence of text.match(SENTENCE) ?? []) {
    const clauses = sentence.replace(CLAUSE_END, "$&\n").split("\n").filter(Boolean);
    for (const [index, clause] of clauses.entries()) {
      if (!words.some((word) => clause.includes(word))) continue;
      touched = true;
      const isLast = index === clauses.length - 1;
      if (!isForecastClause(clause, sentence, isLast, words)) return false;
    }
  }
  return touched;
}

const SENTENCE = /[^。．！？!?\n]+[。．！？!?]*/gu;

/** 節の切れ目。「もしかしたら」「ひょっとして」は1つの語なので切らない */
const CLAUSE_END = new RegExp(
  [
    // 理由・逆接。「三日後から」のような名詞のあとは切らない
    "(?<=[ただるいうすくつぬぶむぐん])(?:から|ので|のに|けれども|けれど|けど)、?",
    "(?<=[ただるいうすくつぬぶむぐん])(?:が|し)、",
    "(?<!もしかし|ひょっとし)[てで]、",
    // もしもの話
    "(?<!もしかし|ひょっとし)たら(?![なしず])、?",
    "(?<=ん)だら、?",
    "なら(?![なずんぶべ])、?",
    "[えけげせてねへべめれ]ば、?",
    "(?<!と)ても、?",
    "とすると、?",
  ].join("|"),
  "gu"
);

/** 節の終わりに付くもの（理由の「から」、終助詞、句読点）。見立てかどうかを変えない */
const TAIL =
  "(?:(?:の|ん)?(?:だ|です))?(?:から|ので|のに|けれども|けれど|けど|が|し)?[ねよなさわぞぜか]*[、。．…‥—―ー～〜！!？?\\s]*$";

const GUESS_ADVERB =
  /たぶん|多分|おそらく|恐らく|きっと|もしかし(?:たら|て)|もしかすると|ひょっと(?:したら|して|すると)/gu;

/** 済んだことに付いても、知らずに言っていると字で分かる語 */
const GUESS = new RegExp(
  "(?:" +
    [
      "かも(?:(?:し|知)れ(?:ない|ません|ぬ|ん))?",
      "に(?:違い|ちがい)(?:ない|ありません|あるまい|なかろう)",
      "と(?:思う|思います|思って(?:い)?(?:る|ます)|踏んで(?:い)?(?:る|ます))",
      "(?:ような)?(?:気|予感)が(?:する|します|して(?:い)?(?:る|ます))",
      // 様態の「落ちそうだ」。聞いた話の「落ちるそうだ」「いないそうだ」は前の字で分かれる
      "(?<=[きしちにひみりぎじびけせてねべめれげえ])そう(?=だ|です|[ねよな、。．！!？?]|$)",
      "(?<=[るうくすつぬぶむぐきぎちびみりえけげせてねべめれ])まい",
    ].join("|") +
    ")" +
    TAIL,
  "u"
);

const ORACLE = "(?:占い|予言|お?告げ|神託|卦|札|星|水晶|カード)";

/** 先のこと（済んだ形でない述語）に付いたときだけ見立てと読む語 */
const GUESS_OF_FUTURE = new RegExp(
  "(?:" +
    [
      // 直後の「？」は念押し（「宿を売るでしょう？」）なので、下で別に除く
      "(?:だろう|でしょう|であろう)",
      `と(?:${ORACLE}(?:に|には|が|は|も|では))?出(?:て(?:い|お)?(?:る|ます|ります)|た|ました|る)`,
      `と${ORACLE}(?:が|は|も)(?:告げ|示し|言っ)て(?:い)?(?:る|ます)`,
    ].join("|") +
    ")" +
    TAIL,
  "u"
);
const ORACLE_SOURCE = new RegExp(`${ORACLE}(?:では|によ(?:れば|ると|りますと))`, "u");

/** 「かもしれない」「もしくは」「もしもし」の中の「もし」は数えない */
const IF = /(?<![ぁ-ん])もし(?!か(?:し|する)|くは|もし)|仮に|万が一|万一/u;
const IF_END =
  /(?:と?したら|とすれば|としても|とすると|たら|だら|なら|[えけげせてねへべめれ]ば|ても)、?$/u;
/** 「もしご存じなければ」「もしよければ」は前置きで、結びは言い切りである */
const PREFACE = /(?<![ぁ-ん])もし[^、]*(?:知ら|存じ|よけれ|よかった|良けれ|良かった|差し支え)/u;
/** 「もし〜たら」の結びに置いた、言い切りの先のこと（「橋は落ちる」） */
const PLAIN_FUTURE = /[るうくすつぬぶむぐ][ねよなさわぞ]*[、。．…！!\s]*$/u;

/** 済んだ形で終わっているか（「番頭だ」の「だ」は済んだ形ではない） */
const PAST_END = /(?:た|[んい]だ)$/u;

function isForecastClause(
  clause: string,
  sentence: string,
  isLast: boolean,
  words: readonly string[]
): boolean {
  const conditional = IF.test(sentence);
  if (conditional && IF_END.test(clause)) {
    return hangsOnTopic(clause.replace(IF_END, ""), words);
  }

  const guess = GUESS.exec(clause);
  if (guess) return hangsOnTopic(clause.slice(0, guess.index), words);

  const future = GUESS_OF_FUTURE.exec(clause);
  if (future) {
    const head = clause.slice(0, future.index).replace(/、$/u, "");
    const confirming = /[のん]$/u.test(head) || /^(?:だろう|でしょう|であろう).*[？?]/u.test(future[0]);
    if (!confirming && !PAST_END.test(head)) return hangsOnTopic(head, words);
  }

  // ここから下は節の外の語を頼りにするので、文を結ぶ節だけに当てる
  if (!isLast) return false;
  if (clause.search(GUESS_ADVERB) >= 0) {
    const head = clause
      .replace(GUESS_ADVERB, "")
      .replace(new RegExp(`(?:(?:の|ん)?(?:だろう|でしょう))?${TAIL}`, "u"), "");
    return hangsOnTopic(head, words);
  }
  const hypothetical =
    ORACLE_SOURCE.test(sentence) ||
    (conditional && /(?:たら|だら|ば)/u.test(sentence) && !PREFACE.test(sentence));
  if (hypothetical && PLAIN_FUTURE.test(clause)) {
    return hangsOnTopic(clause.replace(TAIL_ONLY, ""), words);
  }
  return false;
}

const TAIL_ONLY = /[ねよなさわぞ]*[、。．…！!\s]*$/u;

/**
 * 見立ての語が、topic の言葉そのものに掛かっているか。
 *
 * 最後の topic の言葉から見立ての語までが送り仮名と助動詞だけなら掛かっている。
 * ほかの漢字やカタカナ（別の述語・別の名詞）、「〜こと」「〜のを」「〜せい」のように
 * topic を前提として抱える語がはさまれば、掛かっていないと読む
 */
function hangsOnTopic(head: string, words: readonly string[]): boolean {
  const end = Math.max(
    ...words.map((word) => {
      const at = head.lastIndexOf(word);
      return at < 0 ? -1 : at + word.length;
    })
  );
  if (end < 0) return false;
  const gap = head.slice(end).replace(/[、\s]/gu, "");
  return /^[ぁ-ん]{0,8}$/u.test(gap) && !PRESUPPOSES.test(gap);
}

const PRESUPPOSES =
  /こと|もの|わけ|せい|ため|ばれ|わか|から|[をへ]|の(?!$)|[てで](?![いしまくおゆるたはもき])|^[がはもにでと][ぁ-ん]*(?<![なた])い$/u;
