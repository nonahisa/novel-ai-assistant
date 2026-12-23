/**
 * 意味を取り違えやすい言葉の表（設計書6.9.5）。
 *
 * 本来の意味とされるものと違う意味でも広く使われている28語。推敲のときに、
 * 本文に出てきたら「本来はこの意味とされる」と出典つきで知らせる。
 *
 * ## 出典
 *
 * - **意味の裏づけ**：文化庁「国語に関する世論調査」の結果の概要（語ごとの年度と URL は
 *   `survey`。2026年12月10日に文化庁のサイトで読んだ）
 * - **くわしい説明への案内**：文化庁「言葉のＱ&Ａ」（「文化庁月報」平成23年4月号〜平成25年
 *   10月号の連載）。回の題・号・URL は、文化庁の一覧のページ
 *   https://www.bunka.go.jp/seisaku/kokugo_nihongo/kokugo_shisaku/kotoba_qa/index.html
 *   に載っているものに合わせた（`qa`）
 *
 * **各回の本文は読んでいない。** 置き場（国立国会図書館の WARP）が自動での読み取りを
 * 断っているため。だから要点は世論調査の選択肢だけを根拠に書き、「言葉のＱ&Ａ」が
 * そう述べているとは書かない。
 *
 * ## 作り変えた旨
 *
 * 上の資料をもとに、統合小説執筆環境が作成した。国の見解ではない。`original` と
 * `shifted` は、調査の選択肢を写さずに短く言い直した。本文から拾うための形（`pattern`）は
 * こちらで足したもので、資料には無い。
 *
 * ## 誤りと言い切らない
 *
 * 調査は「辞書等で本来の意味とされてきたもの」と断っていて、違う使い方を誤りとは
 * していない。どちらの意味で使っているかは、コードでは見分けられない。だから
 * **本来の意味どおりに使っている所でも出る**。指摘の文は両方の意味を並べるだけにする。
 *
 * VS Code API に依存しない。
 */

export interface WordMeaningSource {
  /** 調査の年度（「平成20年度」）・回の題（「「敷居が高い」の使い方」） */
  readonly title: string;
  readonly url: string;
}

export interface WordMeaningEntry {
  /** 英字の印。ログと試験に使う */
  readonly id: string;
  /** 画面に出す言葉 */
  readonly label: string;
  /** 本来とされる意味（言い直したもの。「〜」の中に入れて読める形） */
  readonly original: string;
  /** 本来とは違うとされる、広く使われている意味 */
  readonly shifted: string;
  /**
   * 本文から拾う形（正規表現の元の文字列）。**ルビと傍点の記法を外した行**に当てる
   */
  readonly pattern: string;
  /** 同じ文にこの形があれば出さない（別の意味・本来の使い方と分かる形） */
  readonly unless?: string;
  /** 意味の裏づけ（世論調査の年度と URL） */
  readonly survey: WordMeaningSource;
  /** 「言葉のＱ&Ａ」の回の題・URL */
  readonly qa: WordMeaningSource & {
    /** 「平成23年4月号 No.511」 */
    readonly issue: string;
  };
}

const SURVEY_BASE =
  "https://www.bunka.go.jp/tokei_hakusho_shuppan/tokeichosa/kokugo_yoronchosa/";
const QA_BASE =
  "https://warp.ndl.go.jp/info:ndljp/pid/10255070/www.bunka.go.jp/pr/publish/bunkachou_geppou/";

const H12: WordMeaningSource = { title: "平成12年度", url: `${SURVEY_BASE}h12/` };
const H18: WordMeaningSource = { title: "平成18年度", url: `${SURVEY_BASE}h18/` };
const H19: WordMeaningSource = { title: "平成19年度", url: `${SURVEY_BASE}h19/` };
const H20: WordMeaningSource = { title: "平成20年度", url: `${SURVEY_BASE}h20/` };
const H22: WordMeaningSource = { title: "平成22年度", url: `${SURVEY_BASE}pdf/h22_chosa_kekka.pdf` };
const H23: WordMeaningSource = { title: "平成23年度", url: `${SURVEY_BASE}pdf/h23_chosa_kekka.pdf` };
const H24: WordMeaningSource = { title: "平成24年度", url: `${SURVEY_BASE}pdf/h24_chosa_kekka.pdf` };
const H25: WordMeaningSource = { title: "平成25年度", url: `${SURVEY_BASE}pdf/h25_chosa_kekka.pdf` };
const H26: WordMeaningSource = { title: "平成26年度", url: `${SURVEY_BASE}pdf/h26_chosa_kekka.pdf` };
const H27: WordMeaningSource = { title: "平成27年度", url: `${SURVEY_BASE}pdf/h27_chosa_kekka.pdf` };
const H28: WordMeaningSource = { title: "平成28年度", url: `${SURVEY_BASE}pdf/h28_chosa_kekka.pdf` };
const H29: WordMeaningSource = { title: "平成29年度", url: `${SURVEY_BASE}pdf/r1393038_01.pdf` };
const H30: WordMeaningSource = { title: "平成30年度", url: `${SURVEY_BASE}pdf/r1393038_02.pdf` };
const R2: WordMeaningSource = { title: "令和2年度", url: `${SURVEY_BASE}pdf/93398901_01.pdf` };
const R3: WordMeaningSource = { title: "令和3年度", url: `${SURVEY_BASE}pdf/93774501_01.pdf` };

/** 「言葉のＱ&Ａ」の1回。`folder` は「2011_04/series_08」 */
function qa(title: string, issue: string, folder: string): WordMeaningEntry["qa"] {
  const page = folder.slice(folder.indexOf("/") + 1);
  return { title, issue, url: `${QA_BASE}${folder}/${page}.html` };
}

/** 並びは「言葉のＱ&Ａ」の掲載順（28回の全部） */
export const WORD_MEANING_ENTRIES: readonly WordMeaningEntry[] = [
  {
    id: "shikii",
    label: "敷居が高い",
    original: "不義理などがあって、その人の所へ行きにくい",
    shifted: "高級すぎたり上品すぎたりして入りにくい",
    pattern: "(?:敷居|しきい)[がもはのを]?(?:とても|少し|やや|かなり|ずいぶん|随分|ちょっと|まだ)?(?:高|たか(?:い|く|か))",
    survey: H20,
    qa: qa("「敷居が高い」の使い方", "平成23年4月号 No.511", "2011_04/series_08"),
  },
  {
    id: "nagareni",
    label: "流れに棹さす",
    original: "流れに乗って勢いを増す",
    shifted: "流れに逆らって勢いをそぐ",
    pattern: "流れに(?:棹|竿|掉|さお)を?(?:差|刺|さ)[さしすせそ]",
    survey: H24,
    qa: qa("「流れに棹(さお)さす」の意味", "平成23年5月号 No.512", "2011_05/series_07"),
  },
  {
    id: "hatenko",
    label: "破天荒",
    original: "だれもできなかったことを成し遂げる",
    shifted: "豪快で大胆",
    pattern: "破天荒",
    survey: H20,
    qa: qa("「破天荒」は，「豪快で大胆」？", "平成23年6月号 No.513", "2011_06/series_07"),
  },
  {
    id: "sawari",
    label: "さわり",
    original: "話などの要点",
    shifted: "話などの最初の部分",
    // 手触り・肌触り・差し障り・「お触り」を拾わない。「さわりだけ」「さわりを話す」の形だけ見る
    pattern:
      "(?<![手肌耳目舌口指歯足先差しおざ])(?:さわり|触り)(?:だけ|の?部分|を(?:話|聞|語|読|歌|弾|披露|紹介|教|説明))",
    survey: H28,
    qa: qa("「さわりだけ聞かせる」の「さわり」とは？", "平成23年7月号 No.514", "2011_07/series_08"),
  },
  {
    id: "buzen",
    label: "憮然",
    original: "失望してぼんやりしている",
    shifted: "腹を立てている",
    pattern: "憮然|ぶぜんと",
    survey: H30,
    qa: qa("「憮然（ぶぜん）として立ち去った」人は腹を立てている？", "平成23年8月号 No.515", "2011_08/series_08"),
  },
  {
    id: "geki",
    label: "檄を飛ばす",
    original: "考えを広く知らせて同意を求める",
    shifted: "励まして元気づける",
    pattern: "(?:檄|激|げき)を(?:飛ば|とば)",
    survey: H19,
    qa: qa("「檄(げき)を飛ばす」の意味", "平成23年9月号 No.516", "2011_09/series_08"),
  },
  {
    id: "tazan",
    label: "他山の石",
    original: "他人のよくない言行も、自分の役に立つ",
    shifted: "他人のよい言行を手本にする",
    pattern: "他山の石",
    survey: H25,
    qa: qa("「他山の石」の意味", "平成23年10月号 No.517", "2011_10/series_08"),
  },
  {
    id: "kareki",
    label: "枯れ木も山のにぎわい",
    original: "つまらないものでも、無いよりはよい",
    shifted: "人が集まればにぎやかになる",
    pattern: "枯れ?木も山の(?:にぎわ|賑わ)",
    survey: H26,
    qa: qa("「枯れ木も山のにぎわい」の意味", "平成23年11月号 No.518", "2011_11/series_08"),
  },
  {
    id: "kigaokenai",
    label: "気が置けない",
    original: "気をつかわなくてよい",
    shifted: "気をつかわなければならない",
    pattern: "気[がの](?:置|お)け(?:な[いくか]|ません|ぬ|ん)",
    survey: H18,
    qa: qa("「気が置けない人」は，油断ならない人？", "平成23年12月号 No.519", "2011_12/series_09"),
  },
  {
    id: "nitsumaru",
    label: "煮詰まる",
    original: "話し合いが十分に進んで、結論の出る状態になる",
    shifted: "行き詰まって、結論の出せない状態になる",
    pattern: "煮(?:詰|つ)ま[らりるれろっ]",
    // 鍋の中身が煮詰まるのは別の使い方
    unless: "鍋|汁|スープ|ソース|タレ|だし汁|出汁|煮込|火加減|弱火|中火|強火|味が|味付|味見|醤油|砂糖|ジャム|水分|湯|カレー|シチュー|コーヒー|珈琲|薬草|焦げ",
    survey: H25,
    qa: qa("議論が「煮詰まる」のは良いことか？", "平成24年1月号 No.520", "2012_01/series_08"),
  },
  {
    id: "yakubusoku",
    label: "役不足",
    original: "その人の力に対して、役目が軽すぎる",
    shifted: "その人の力に対して、役目が重すぎる",
    pattern: "役不足",
    survey: H24,
    qa: qa("「役不足」とは，何が足らないのか？", "平成24年2月号 No.521", "2012_02/series_07"),
  },
  {
    id: "nasake",
    label: "情けは人のためならず",
    original: "人に親切にすれば、いずれ自分に返ってくる",
    shifted: "親切にするのは、その人のためにならない",
    pattern: "情けは(?:人|ひと)の(?:為|ため)なら(?:ず|ぬ|ない)",
    survey: H22,
    qa: qa("「情けは人のためならず」の意味", "平成24年3月号 No.522", "2012_03/series_08"),
  },
  {
    id: "gokyu",
    label: "号泣する",
    original: "大声を上げて泣く",
    shifted: "激しく泣く（声を上げるとは限らない）",
    pattern: "号泣",
    survey: H22,
    qa: qa("「号泣する」の意味", "平成24年4月号 No.523", "2012_04/series_10"),
  },
  {
    id: "kakushinhan",
    label: "確信犯",
    original: "信念から、正しいと信じてする行い（をする人）",
    shifted: "悪いと分かっていてする行い（をする人）",
    pattern: "確信犯",
    survey: H27,
    qa: qa("「確信犯」の意味", "平成24年5月号 No.524", "2012_05/series_10"),
  },
  {
    id: "kosoku",
    label: "姑息",
    original: "その場しのぎ",
    shifted: "ひきょう",
    pattern: "姑息|こそくな(?:手|真似|まね|やり方|やつ|奴)",
    survey: R3,
    qa: qa("「姑息(こそく)」の意味", "平成24年6月号 No.525", "2012_06/series_10"),
  },
  {
    id: "subekaraku",
    label: "すべからく",
    original: "当然、ぜひとも（〜するべきだ）",
    shifted: "すべて、みな",
    pattern: "すべからく|須らく|須く",
    // 「すべからく〜べし」と受けていれば、本来の使い方の形
    unless: "(?:すべからく|須らく|須く).*べ(?:き|し|く|から)",
    survey: R2,
    qa: qa("「すべからく」の使い方", "平成24年7月号 No.526", "2012_07/series_10"),
  },
  {
    id: "sekenzure",
    label: "世間ずれ",
    original: "世の中でもまれて、ずる賢くなっている",
    shifted: "世の中の考えから外れている",
    pattern: "世間(?:ずれ|擦れ|ズレ)",
    survey: H25,
    qa: qa("「世間ずれ」の意味", "平成24年8月号 No.527", "2012_08/series_10"),
  },
  {
    id: "kinsen",
    label: "琴線に触れる",
    original: "心の奥から感動や共感を誘う",
    shifted: "怒らせてしまう",
    pattern: "琴線に(?:触|ふ)れ",
    survey: H27,
    qa: qa("「琴線に触れる」の意味", "平成24年9月号 No.528", "2012_09/series_10"),
  },
  {
    id: "komaneku",
    label: "手をこまねく",
    original: "何もせずに見ている",
    shifted: "準備して待ち構える",
    pattern: "手を(?:こまね|こまぬ|拱)",
    survey: H20,
    qa: qa("「手をこまねく」の意味", "平成24年10月号 No.529", "2012_10/series_10"),
  },
  {
    id: "onnoji",
    label: "御の字",
    original: "とてもありがたい",
    shifted: "ひとまず納得できる",
    pattern: "御の字|おんの字",
    survey: H30,
    qa: qa("「御の字」の意味", "平成24年11月号 No.530", "2012_11/series_10"),
  },
  {
    id: "amemoyo",
    label: "雨模様",
    original: "雨の降りそうな様子",
    shifted: "小雨が降ったりやんだりしている様子",
    pattern: "雨模様|雨もよう",
    survey: H22,
    qa: qa("「雨模様」の空から，雨は降っているか？", "平成24年12月号 No.531", "2012_12/series_10"),
  },
  {
    id: "yaora",
    label: "やおら",
    original: "ゆっくりと",
    shifted: "急に、いきなり",
    // 方言の「いやおらは」「やおらたち」（俺）を拾わない
    pattern: "(?<![いじ])やおら(?![がのはもをだ]|たち[^あ上])",
    survey: H29,
    qa: qa("「やおら」の意味", "平成25年1月号 No.532", "2013_01/series_10"),
  },
  {
    id: "zottoshinai",
    label: "ぞっとしない",
    original: "おもしろくない、感心しない",
    shifted: "怖くない",
    pattern: "(?:ぞっと|ゾッと|ゾっと|ぞッと)しな[いくか]",
    survey: H28,
    qa: qa("「ぞっとしない」の意味", "平成25年2月号 No.533", "2013_02/series_10"),
  },
  {
    id: "shissho",
    label: "失笑する",
    original: "こらえきれずに吹き出して笑う",
    shifted: "笑いも出ないほどあきれる",
    pattern: "失笑",
    survey: H23,
    qa: qa("「失笑する」人は笑っているか", "平成25年3月号 No.534", "2013_03/series_10"),
  },
  {
    id: "katsuai",
    label: "割愛する",
    original: "惜しいと思いながら手放す・省く",
    shifted: "要らないものを切り捨てる",
    pattern: "割愛",
    survey: H23,
    qa: qa("「割愛する」ときの気持ち", "平成25年4月号 No.535", "2013_04/series_10"),
  },
  {
    id: "kitoku",
    label: "奇特",
    original: "感心するほど、ほかと違ってすぐれている",
    shifted: "変わっていて珍しい",
    pattern: "奇特",
    survey: H27,
    qa: qa("「奇特な方ですね。」は，褒め言葉か", "平成25年6月号 No.537", "2013_06/series_09"),
  },
  {
    id: "nieyu",
    label: "煮え湯を飲まされる",
    original: "信じていた相手に裏切られる",
    shifted: "敵にひどい目にあわされる",
    pattern: "(?:煮え湯|にえ湯)を(?:飲|呑|のま)",
    survey: H23,
    qa: qa("「煮え湯を飲まされる」のは，どのような相手からか", "平成25年8月号 No.539", "2013_08/series_09"),
  },
  {
    id: "ichihime",
    label: "一姫二太郎",
    original: "子は、一人目が女、二人目が男がよい",
    shifted: "子は、女が一人、男が二人がよい",
    pattern: "一姫[、・]?二太郎",
    survey: H12,
    qa: qa("「一姫二太郎」の意味", "平成25年10月号 No.541", "2013_10/series_09"),
  },
];

/** 指摘の札。**AI へ送る札の一覧（`PROOFREAD_REASONS`）には入れない**——コードだけが付ける */
export const WORD_MEANING_REASON = "言葉の意味" as const;

/** 指摘の文。どちらの意味で使っているかは見分けられないので、並べるだけにする */
export function describeWordMeaning(entry: WordMeaningEntry): string {
  return (
    `「${entry.label}」は、本来は「${entry.original}」という意味とされます。` +
    `「${entry.shifted}」の意味で使う人もいます。意図した使い方なら無視してください。` +
    ` 出典：文化庁「国語に関する世論調査」（${entry.survey.title}）${entry.survey.url}` +
    ` くわしい説明：文化庁「言葉のＱ&Ａ」${entry.qa.title}（「文化庁月報」${entry.qa.issue}）${entry.qa.url}`
  );
}
