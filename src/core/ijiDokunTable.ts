/**
 * 異字同訓（同じ訓で字が違うもの）の使い分けの表（設計書6.9.4）。
 *
 * 出典：文化審議会国語分科会「『異字同訓』の漢字の使い分け例（報告）」（文化庁、平成26年2月21日）
 * https://www.bunka.go.jp/seisaku/bunkashingikai/kokugo/hokoku/pdf/ijidokun_140221.pdf
 * （2026年12月6日に利用）
 *
 * **上の報告をもとに、統合小説執筆環境が作成した。** 組（項目）と字の範囲・
 * 項目番号・頁は報告に合わせ、使い分けの要点（`point`）は報告の文を写さずに
 * 短く言い直した。検査に使う送り仮名の形（`after`・`before`）はこちらで足した
 * もので、報告には無い。**国の見解ではない。**
 *
 * ## 守ること（利用の条件。文部科学省ウェブサイト利用規約）
 *
 * - 出典を書く（指摘の文に毎回添える。`IJI_DOKUN_SOURCE_LINE`）
 * - 作り変えた旨を書く（ここと設計書6.9.4）
 * - 国が勧めているように見せない。報告の前書き3は「一つの参考」と述べ、
 *   ほかの使い分けや仮名書きを否定しない。**誤りと言い切らず、提案にとどめる**
 *
 * ## 頁と番号
 *
 * `page` は報告に**刷られた頁番号**（本表は 4〜27 頁。PDF の枚数ではない。
 * PDF の8枚目が4頁）。`item` は報告の項目番号（001〜133）。
 *
 * ## 表を直したら
 *
 * **要点はプロンプトにそのまま入る**（`prompts/ijiDokunJudge.ts`）。字や要点を
 * 直したら `IJI_DOKUN_JUDGE_VERSION` を上げる（キャッシュの鍵に入っている）。
 *
 * VS Code API に依存しない。
 */

/** 指摘の文に毎回添える出典の名前（作者の答え 2026-12-06「出典と URL を添える」） */
export const IJI_DOKUN_SOURCE_TITLE =
  "文化審議会国語分科会「『異字同訓』の漢字の使い分け例（報告）」（文化庁、平成26年）";

export const IJI_DOKUN_SOURCE_URL =
  "https://www.bunka.go.jp/seisaku/bunkashingikai/kokugo/hokoku/pdf/ijidokun_140221.pdf";

/** 指摘の末尾に置く1行。読み手が元を読みに行けるように URL まで書く */
export const IJI_DOKUN_SOURCE_LINE = `出典：${IJI_DOKUN_SOURCE_TITLE}${IJI_DOKUN_SOURCE_URL}`;

export interface IjiDokunMember {
  /** 字（1字） */
  readonly kanji: string;
  /** 送り仮名つきの形（画面に出す代表の形。例：「量る」） */
  readonly label: string;
  /**
   * 使い分けの要点。**「使い分け例では、◯◯は「量る」。」の◯◯に入る**ので、
   * 「〜とき」「〜もの」の形で書く。報告の文を写さない
   */
  readonly point: string;
}

export interface IjiDokunGroup {
  /** 組の印（英字）。答えの検算とログに使う */
  readonly id: string;
  /** 報告の見出しの訓（例：「はかる」） */
  readonly reading: string;
  /** 報告の項目番号 */
  readonly item: number;
  /** 報告に刷られた頁（またがるときは「13〜14」） */
  readonly page: string;
  readonly members: readonly IjiDokunMember[];
  /**
   * 字のすぐ後に続いてよい仮名（正規表現の元の文字列。先読みとして使う）。
   *
   * **送り仮名で拾う。** 字だけで拾うと熟語（時計・計画）まで拾う。
   * 活用した形（計った・計らない）も拾えるよう、語幹の後ろの1字で見る
   */
  readonly after: string;
  /**
   * 字のすぐ前に要る文字（正規表現の元の文字列）。無ければ「前が漢字でない」
   * だけを見る（見計らう・心変わりのような、前の漢字と結んだ語を拾わない）。
   * `"(?:)"` は「前の字を問わない」
   */
  readonly before?: string;
  /**
   * よく出る側の字を、手がかりの語がある文に限って拾う。
   *
   * 「見る」はほぼどの文にも出る。全部を AI へ送ると、ほとんどが「そのまま」の
   * 問い合わせになり、処理量だけが膨らむ。もう一方（診る）の場面に出やすい語が
   * 文にあるときだけ拾う。**もう一方の字は、いつも拾う**
   */
  readonly quiet?: { readonly kanji: string; readonly cue: string };
}

/**
 * 組の一覧（26組。きくは2項目）。報告の133項目のうち、小説でよく出る組から選んだ。
 * 並びは報告の五十音順（項目番号の順）。
 */
export const IJI_DOKUN_GROUPS: readonly IjiDokunGroup[] = [
  {
    id: "au",
    reading: "あう",
    item: 1,
    page: "4",
    after: "[わいうえおっ]",
    members: [
      { kanji: "会", label: "会う", point: "人どうしが対面するとき" },
      { kanji: "合", label: "合う", point: "ぴったり一致する・つり合う・互いに〜し合うとき" },
      { kanji: "遭", label: "遭う", point: "事故や災難など、望まない出来事に行き当たるとき" },
    ],
  },
  {
    id: "aku",
    reading: "あく・あける",
    item: 4,
    page: "4〜5",
    // 「明かり」「明かす（明かさ・明かし・明かせ）」は別の語なので拾わない
    after: "(?:か(?![りるすさしせそ])|き|く|け|こ|い)",
    members: [
      { kanji: "明", label: "明ける", point: "夜や年・喪などの区切りが終わる・目が見え始めるとき" },
      { kanji: "空", label: "空ける", point: "席・家・時間などが使われずにからになるとき" },
      { kanji: "開", label: "開ける", point: "閉じていた戸や窓・目などをひらくとき" },
    ],
  },
  {
    id: "atatakai",
    reading: "あたたかい",
    item: 7,
    page: "5",
    after: "[かまめ]",
    members: [
      { kanji: "温", label: "温かい", point: "料理・飲み物・体・人の心などのぬくもりを言うとき" },
      { kanji: "暖", label: "暖かい", point: "天気・気温・部屋の空気などが寒くないことを言うとき" },
    ],
  },
  {
    id: "atsui",
    reading: "あつい",
    item: 8,
    page: "5",
    // 「熱が出た」の「熱が」は名詞なので、「が」は入れない
    after: "[いかくけさ]",
    members: [
      { kanji: "熱", label: "熱い", point: "触れた物や飲み物がひどく高温のとき・気持ちが燃え上がるとき" },
      { kanji: "暑", label: "暑い", point: "天気や室温が高く、過ごしにくいとき" },
    ],
  },
  {
    id: "utsu",
    reading: "うつ",
    item: 24,
    page: "8",
    after: "[たちつてとっ]",
    members: [
      { kanji: "打", label: "打つ", point: "手や道具でたたく・ぶつける、また手段を講じるとき" },
      { kanji: "討", label: "討つ", point: "敵を攻めて倒す・かたきを取るとき" },
      { kanji: "撃", label: "撃つ", point: "銃や砲で弾を放って当てるとき" },
    ],
  },
  {
    id: "utsusu",
    reading: "うつす・うつる",
    item: 25,
    page: "8",
    after: "[さしすせそらりるれろっ]",
    members: [
      { kanji: "写", label: "写す", point: "文字を書き写す・写真に撮って残すとき" },
      { kanji: "映", label: "映す", point: "鏡や水面・画面に像を出す・世の中の様子を反映するとき" },
    ],
  },
  {
    id: "okuru",
    reading: "おくる",
    item: 29,
    page: "9",
    after: "[らりるれろっ]",
    members: [
      { kanji: "送", label: "送る", point: "物を相手のもとへ届ける・人を見送る・月日を過ごすとき" },
      { kanji: "贈", label: "贈る", point: "お祝いや感謝の気持ちを込めて品物などを差し上げるとき" },
    ],
  },
  {
    id: "osameru",
    reading: "おさまる・おさめる",
    item: 33,
    page: "9",
    after: "[まめ]",
    members: [
      { kanji: "収", label: "収める", point: "入れ物や記録に入れる・もめ事を落ち着かせる・成果を得るとき" },
      { kanji: "納", label: "納める", point: "税や注文の品を先方へ渡す・ふさわしい地位に落ち着く・最後の機会とするとき" },
      { kanji: "治", label: "治める", point: "国や領地を統べる・痛みや騒ぎがしずまるとき" },
      { kanji: "修", label: "修める", point: "学問や技芸を身に付ける・行いを正すとき" },
    ],
  },
  {
    id: "osu",
    reading: "おす",
    item: 34,
    page: "10",
    after: "[さしすせそっ]",
    members: [
      { kanji: "押", label: "押す", point: "手や体で力をかけて動かす・判を突くとき" },
      { kanji: "推", label: "推す", point: "人や案をすすめる・物事を進める・見当をつけるとき" },
    ],
  },
  {
    id: "kaesu",
    reading: "かえす・かえる",
    item: 39,
    page: "10〜11",
    after: "[さしすせそらりるれろっ]",
    members: [
      { kanji: "返", label: "返る", point: "持ち主や前の状態に戻す・裏表を逆にする・繰り返すとき" },
      { kanji: "帰", label: "帰る", point: "人が家やもといた所へ戻るとき" },
    ],
  },
  {
    id: "kaeru",
    reading: "かえる・かわる",
    item: 41,
    page: "11",
    after: "[えわ]",
    members: [
      { kanji: "変", label: "変える", point: "様子や性質が以前と違ってくるとき" },
      { kanji: "換", label: "換える", point: "ある物を差し出して別の物を得るとき" },
      { kanji: "替", label: "替える", point: "古いものをやめて新しいものに入れかえるとき" },
      { kanji: "代", label: "代える", point: "ある役目を他の人や物に受け持たせるとき" },
    ],
  },
  {
    id: "katai",
    reading: "かたい",
    item: 47,
    page: "12",
    after: "[いかくけさ]",
    members: [
      { kanji: "堅", label: "堅い", point: "材がしっかり詰まって強い・手堅くて確実なとき" },
      { kanji: "固", label: "固い", point: "団結や決心がしっかりして揺るがないとき" },
      { kanji: "硬", label: "硬い", point: "外からの力で形が変わりにくい・表情や態度がこわばっているとき" },
    ],
  },
  {
    id: "kiku",
    reading: "きく（聞く・聴く）",
    item: 51,
    page: "13",
    // 「聞こえる」は「聴」と使い分ける語ではないので拾わない
    after: "(?:か|き|く|け|い|こ(?!え))",
    members: [
      { kanji: "聞", label: "聞く", point: "音や話が自然に耳に入る・頼みを受け入れる・尋ねるとき" },
      { kanji: "聴", label: "聴く", point: "音楽や講義などに注意を向けてじっくり耳を傾けるとき" },
    ],
  },
  {
    id: "kiku2",
    reading: "きく（利く・効く）",
    item: 52,
    page: "13",
    after: "[かきくけい]",
    members: [
      { kanji: "利", label: "利く", point: "機能や感覚がよく働く・無理などがとおるとき" },
      { kanji: "効", label: "効く", point: "薬や手立ての効き目が出るとき" },
    ],
  },
  {
    id: "koeru",
    reading: "こえる・こす",
    item: 56,
    page: "13〜14",
    after: "[えしすせさそ]",
    members: [
      { kanji: "越", label: "越える", point: "山や境・時期などを通り過ぎて向こうへ行くとき" },
      { kanji: "超", label: "超える", point: "数量や限度・水準より上になるとき" },
    ],
  },
  {
    id: "sagasu",
    reading: "さがす",
    item: 59,
    page: "14",
    after: "[さしすせそ]",
    members: [
      { kanji: "探", label: "探す", point: "手に入れたいものを見つけようとするとき" },
      { kanji: "捜", label: "捜す", point: "なくした物や行方の分からない人の居場所を突き止めようとするとき" },
    ],
  },
  {
    id: "toru",
    reading: "とる",
    item: 92,
    page: "20",
    // 「捕らえる」は別の項目（とらえる）なので拾わない
    after: "(?:ら(?!え)|り|る|れ|ろ|っ)",
    members: [
      { kanji: "取", label: "取る", point: "手に持つ・自分のものにする・記録する・取り除くとき" },
      { kanji: "採", label: "採る", point: "植物などを集める・人や案を選んで用いるとき" },
      { kanji: "執", label: "執る", point: "筆などを持って使う・職務として仕事に当たるとき" },
      { kanji: "捕", label: "捕る", point: "動物や飛んできた球をつかまえるとき" },
      { kanji: "撮", label: "撮る", point: "カメラで写真や映像におさめるとき" },
    ],
  },
  {
    id: "noru",
    reading: "のせる・のる",
    item: 99,
    page: "21",
    after: "[らりるれろっせ]",
    members: [
      { kanji: "乗", label: "乗る", point: "乗り物に身を置く・流れや勢いに運ばれる・誘いや相談に応じるとき" },
      { kanji: "載", label: "載せる", point: "車や棚に物を置く・記事や名前を紙面に出すとき" },
    ],
  },
  {
    id: "noboru",
    reading: "のぼる",
    item: 102,
    page: "22",
    after: "[らりるれろっ]",
    members: [
      { kanji: "上", label: "上る", point: "下から上の方へ進む・ある数量に達する・話題として出るとき" },
      { kanji: "登", label: "登る", point: "山や木などに自分の足で一歩ずつあがるとき" },
      { kanji: "昇", label: "昇る", point: "日が出る・高い地位に就くなど、すっと高く上がるとき" },
    ],
  },
  {
    id: "hakaru",
    reading: "はかる",
    item: 104,
    page: "22",
    after: "[らりるれろっ]",
    members: [
      { kanji: "図", label: "図る", point: "物事がうまく運ぶよう手立てを講じるとき" },
      { kanji: "計", label: "計る", point: "時刻や回数を数える・ころあいを見定めるとき" },
      { kanji: "測", label: "測る", point: "長さ・面積・温度・能力の度合いなどを器具などで確かめるとき（身長と体重を一緒にはかるときも）" },
      { kanji: "量", label: "量る", point: "重さやかさ（体積）を確かめるとき・人の心のうちを察するとき" },
      { kanji: "謀", label: "謀る", point: "人をおとしいれる悪だくみをするとき" },
      { kanji: "諮", label: "諮る", point: "会議などに問題を出して意見を求めるとき" },
    ],
  },
  {
    id: "hanasu",
    reading: "はなす・はなれる",
    item: 107,
    page: "23",
    after: "[さしすせそれ]",
    members: [
      { kanji: "離", label: "離す", point: "間をあける・そこから去るとき" },
      { kanji: "放", label: "放す", point: "つないでいたものを自由にする・手から手放すとき" },
    ],
  },
  {
    id: "hayai",
    reading: "はやい・はやまる・はやめる",
    item: 108,
    page: "23",
    after: "[いかくけさまめ]",
    members: [
      { kanji: "早", label: "早い", point: "時刻や時期が前である・かかる時間が短いとき" },
      { kanji: "速", label: "速い", point: "動きや進み方の速度が大きいとき" },
    ],
  },
  {
    id: "majiru",
    reading: "まざる・まじる・まぜる",
    item: 117,
    page: "25",
    // 「白髪交じり」「小雨交じり」のように前に漢字が付く形が多いので、前の字を問わない
    // （「混ざ・混じ・混ぜ」の送り仮名で熟語は除ける）
    before: "(?:)",
    after: "[ざじぜ]",
    members: [
      { kanji: "交", label: "交じる", point: "一緒になっても、それぞれが見分けられるとき" },
      { kanji: "混", label: "混じる", point: "溶け合って、もとのものが見分けられなくなるとき" },
    ],
  },
  {
    id: "miru",
    reading: "みる",
    item: 121,
    page: "25",
    after: "[るれろよたてなませ]",
    // 「見る」は数が多すぎる。診察の場面に出る語がある文に限る
    quiet: {
      kanji: "見",
      cue: "医者|医師|患者|診察|診療|脈|病院|医院|容体|容態|症状|患部|怪我|けが|傷口|熱を",
    },
    members: [
      { kanji: "見", label: "見る", point: "目で見る・様子を確かめる・面倒を見るとき" },
      { kanji: "診", label: "診る", point: "医者が病気やけがの具合を調べるとき" },
    ],
  },
  {
    id: "moto",
    reading: "もと",
    item: 122,
    page: "25〜26",
    /*
      送り仮名の無い語なので、字だけで拾うと「元の」「下に」まで全部拾う。
      取り違えの多い「〜を元に／〜を基に」「〜に基づく」の形だけを見る。
      報告の「下」「本」はこの形では取り違えないので、組から外した
    */
    before: "[をに]",
    after: "[にづ]",
    members: [
      { kanji: "元", label: "元", point: "物事の起こり・以前の状態・手もとを言うとき" },
      { kanji: "基", label: "基", point: "考えや判断のよりどころ・土台を言うとき（資料を基にする・経験に基づく）" },
    ],
  },
  {
    id: "yawarakai",
    reading: "やわらかい",
    item: 126,
    page: "26",
    after: "らか",
    members: [
      { kanji: "柔", label: "柔らかい", point: "ふっくらしている・しなやか・物腰がおだやかなとき" },
      { kanji: "軟", label: "軟らかい", point: "肉や土などが固くない・表現がくだけているとき" },
    ],
  },
];

/** 字から組を引く（1字は1組にだけ属する。`ijiDokunTable.test.ts` が見張る） */
export function ijiDokunGroupOfKanji(kanji: string): IjiDokunGroup | undefined {
  return IJI_DOKUN_GROUPS.find((group) =>
    group.members.some((member) => member.kanji === kanji)
  );
}

export function ijiDokunGroupById(id: string): IjiDokunGroup | undefined {
  return IJI_DOKUN_GROUPS.find((group) => group.id === id);
}
