/**
 * 異字同訓（同じ訓で字が違うもの）の使い分けの表（設計書6.9.5）。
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
 * - 作り変えた旨を書く（ここと設計書6.9.5）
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

/** 作り変えた旨（利用の条件）。設計書・CHANGELOG と同じ言い方にする */
export const IJI_DOKUN_ADAPTATION_NOTE =
  "上の報告をもとに統合小説執筆環境が作成（使い分けの要点は短く言い直したもの。国の見解ではありません）";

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
 * 組の一覧（25組）。報告の133項目のうち、小説でよく出る組から選んだ。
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
      { kanji: "会", label: "会う", point: "人と人が顔を合わせるとき" },
      { kanji: "合", label: "合う", point: "一致する・調和する・互いにするとき" },
      { kanji: "遭", label: "遭う", point: "思わぬ出来事や好ましくないことに出くわすとき" },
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
      { kanji: "明", label: "明ける", point: "見えるようになる・期間が終わる・遮るものがなくなるとき" },
      { kanji: "空", label: "空ける", point: "中がからになるとき" },
      { kanji: "開", label: "開ける", point: "閉じていたものをひらくとき" },
    ],
  },
  {
    id: "atatakai",
    reading: "あたたかい",
    item: 7,
    page: "5",
    after: "[かまめ]",
    members: [
      { kanji: "温", label: "温かい", point: "冷たくないもの・人の心の温もりを言うとき" },
      { kanji: "暖", label: "暖かい", point: "寒くないとき（主に気候や気温）" },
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
      { kanji: "熱", label: "熱い", point: "物の温度が高いとき・気持ちが高ぶるとき" },
      { kanji: "暑", label: "暑い", point: "気温が高くて不快なとき" },
    ],
  },
  {
    id: "utsu",
    reading: "うつ",
    item: 24,
    page: "8",
    after: "[たちつてとっ]",
    members: [
      { kanji: "打", label: "打つ", point: "強く当てる・たたく・何かを行うとき" },
      { kanji: "討", label: "討つ", point: "相手を攻めて滅ぼすとき" },
      { kanji: "撃", label: "撃つ", point: "銃などで射撃するとき" },
    ],
  },
  {
    id: "utsusu",
    reading: "うつす・うつる",
    item: 25,
    page: "8",
    after: "[さしすせそらりるれろっ]",
    members: [
      { kanji: "写", label: "写す", point: "書き写す・写真や画像として残すとき" },
      { kanji: "映", label: "映す", point: "鏡や画面に映し出す・投影する・反映するとき" },
    ],
  },
  {
    id: "okuru",
    reading: "おくる",
    item: 29,
    page: "9",
    after: "[らりるれろっ]",
    members: [
      { kanji: "送", label: "送る", point: "届ける・見送る・時を過ごすとき" },
      { kanji: "贈", label: "贈る", point: "金品などを人に与えるとき" },
    ],
  },
  {
    id: "osameru",
    reading: "おさまる・おさめる",
    item: 33,
    page: "9",
    after: "[まめ]",
    members: [
      { kanji: "収", label: "収める", point: "中に入れる・手に入れる・争いが落ち着くとき" },
      { kanji: "納", label: "納める", point: "あるべき所に落ち着かせる・引き渡す・終えるとき" },
      { kanji: "治", label: "治める", point: "国や領地を統治する・痛みなどが静まるとき" },
      { kanji: "修", label: "修める", point: "学問や行いを身に付けるとき" },
    ],
  },
  {
    id: "osu",
    reading: "おす",
    item: 34,
    page: "10",
    after: "[さしすせそっ]",
    members: [
      { kanji: "押", label: "押す", point: "力を加えて動かすとき" },
      { kanji: "推", label: "推す", point: "推薦する・推し量る・推し進めるとき" },
    ],
  },
  {
    id: "kaesu",
    reading: "かえす・かえる",
    item: 39,
    page: "10〜11",
    after: "[さしすせそらりるれろっ]",
    members: [
      { kanji: "返", label: "返る", point: "元の持ち主や元の状態に戻る・向きを逆にするとき" },
      { kanji: "帰", label: "帰る", point: "自分の家や元の場所に戻るとき" },
    ],
  },
  {
    id: "kaeru",
    reading: "かえる・かわる",
    item: 41,
    page: "11",
    after: "[えわ]",
    members: [
      { kanji: "変", label: "変える", point: "前と違う状態になるとき" },
      { kanji: "換", label: "換える", point: "物と物を取りかえるとき" },
      { kanji: "替", label: "替える", point: "新しく別のものにするとき" },
      { kanji: "代", label: "代える", point: "ある役目を別のものにさせるとき" },
    ],
  },
  {
    id: "katai",
    reading: "かたい",
    item: 47,
    page: "12",
    after: "[いかくけさ]",
    members: [
      { kanji: "堅", label: "堅い", point: "中身が詰まって強い・確かなとき" },
      { kanji: "固", label: "固い", point: "結び付きが強い・揺るがないとき" },
      { kanji: "硬", label: "硬い", point: "外からの力に強い・こわばっているとき" },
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
      { kanji: "聞", label: "聞く", point: "音が耳に入る・受け入れる・尋ねるとき" },
      { kanji: "聴", label: "聴く", point: "身を入れて耳を傾けるとき" },
    ],
  },
  {
    id: "kiku2",
    reading: "きく（利く・効く）",
    item: 52,
    page: "13",
    after: "[かきくけい]",
    members: [
      { kanji: "利", label: "利く", point: "十分に働く・できるとき" },
      { kanji: "効", label: "効く", point: "効果や効き目が表れるとき" },
    ],
  },
  {
    id: "koeru",
    reading: "こえる・こす",
    item: 56,
    page: "13〜14",
    after: "[えしすせさそ]",
    members: [
      { kanji: "越", label: "越える", point: "場所・地点・時を過ぎて先へ進むとき" },
      { kanji: "超", label: "超える", point: "基準・範囲・程度を上回るとき" },
    ],
  },
  {
    id: "sagasu",
    reading: "さがす",
    item: 59,
    page: "14",
    after: "[さしすせそ]",
    members: [
      { kanji: "探", label: "探す", point: "欲しいものを求めてさがすとき" },
      { kanji: "捜", label: "捜す", point: "見えなくなった物や人の行方をさがすとき" },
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
      { kanji: "取", label: "取る", point: "手に持つ・手に入れる・取り除くとき" },
      { kanji: "採", label: "採る", point: "採取する・採用する・決を採るとき" },
      { kanji: "執", label: "執る", point: "筆などを手に持って使う・役目として事に当たるとき" },
      { kanji: "捕", label: "捕る", point: "生き物や球をつかまえるとき" },
      { kanji: "撮", label: "撮る", point: "写真や映像を撮影するとき" },
    ],
  },
  {
    id: "noru",
    reading: "のせる・のる",
    item: 99,
    page: "21",
    after: "[らりるれろっせ]",
    members: [
      { kanji: "乗", label: "乗る", point: "乗り物に乗る・運ばれる・勢いに乗る・応じるとき" },
      { kanji: "載", label: "載せる", point: "物を積む・上に置く・紙面に掲げるとき" },
    ],
  },
  {
    id: "noboru",
    reading: "のぼる",
    item: 102,
    page: "22",
    after: "[らりるれろっ]",
    members: [
      { kanji: "上", label: "上る", point: "上の方へ向かう・ある数に達する・話題になるとき" },
      { kanji: "登", label: "登る", point: "自分の力で高い所へ移るとき（山・木など）" },
      { kanji: "昇", label: "昇る", point: "一気に高く上がるとき（日・高い位など）" },
    ],
  },
  {
    id: "hakaru",
    reading: "はかる",
    item: 104,
    page: "22",
    after: "[らりるれろっ]",
    members: [
      { kanji: "図", label: "図る", point: "実現するように企てるとき" },
      { kanji: "計", label: "計る", point: "時間や数を数える・頃合いを見るとき" },
      { kanji: "測", label: "測る", point: "長さ・高さ・深さ・広さ・程度を調べるとき（身長と体重を一緒にはかるときも）" },
      { kanji: "量", label: "量る", point: "重さ・容積を調べる・推し量るとき" },
      { kanji: "謀", label: "謀る", point: "良くないことをたくらむとき" },
      { kanji: "諮", label: "諮る", point: "ある問題について意見を求めるとき" },
    ],
  },
  {
    id: "hanasu",
    reading: "はなす・はなれる",
    item: 107,
    page: "23",
    after: "[さしすせそれ]",
    members: [
      { kanji: "離", label: "離す", point: "間をあける・離脱するとき" },
      { kanji: "放", label: "放す", point: "つないでいたものを解き放つ・手放すとき" },
    ],
  },
  {
    id: "hayai",
    reading: "はやい・はやまる・はやめる",
    item: 108,
    page: "23",
    after: "[いかくけさまめ]",
    members: [
      { kanji: "早", label: "早い", point: "時期や時刻が前である・時間が短いとき" },
      { kanji: "速", label: "速い", point: "スピードがあるとき" },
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
      { kanji: "交", label: "交じる", point: "元のものが見分けられる形で一緒になるとき" },
      { kanji: "混", label: "混じる", point: "元のものが見分けられない形で一緒になるとき" },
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
      { kanji: "見", label: "見る", point: "眺める・調べる・世話をするとき" },
      { kanji: "診", label: "診る", point: "医者が診察するとき" },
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
      { kanji: "元", label: "元", point: "物事の始まり・以前・近くの場所を言うとき" },
      { kanji: "基", label: "基", point: "基礎・土台・根拠を言うとき（資料を基にする・経験に基づく）" },
    ],
  },
  {
    id: "yawarakai",
    reading: "やわらかい",
    item: 126,
    page: "26",
    after: "らか",
    members: [
      { kanji: "柔", label: "柔らかい", point: "ふんわりした・しなやかな・穏やかなとき" },
      { kanji: "軟", label: "軟らかい", point: "手応えや歯応えがない・硬さがないとき" },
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
