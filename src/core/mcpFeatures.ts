/**
 * 外から呼べる機能の名前（設計書6.87.15 の柱1）。
 *
 * **何も import しない。** MCPの道具（`mcp/tools/features.ts`）・許可
 * （`mcp/tools/permission.ts`）・作者の画面（`features/externalAccessPermission.ts`）
 * がここを見るので、ここが何かを指すと読み込みが循環する。
 *
 * **`core/` に置いてあるのは、拡張機能側も読むから。** 許可の画面は
 * 「外部AIが typo を使おうとしました」ではなく「誤字脱字の検知」と
 * 出さなければ、作者は何を許すのか分からない。`views`／`features` →
 * `core` の向きを守るために、表はこちらに置く。
 *
 * **`feature` は、作者が許可する単位でもある**（0.66.7）。0.66.6 までは
 * 道具ごと（`typo.run`）だったが、道具が `novel.run` の1本に束ねられた
 * いまは、**feature が道具の実体**である。
 */

/**
 * 外から呼べる機能。**この並びが一覧の並びになる**（AIが読む順）。
 *
 * 近いものを隣に置く——本文を直す系（誤字脱字・推敲・表記ゆれ）、
 * 筋を見る系（矛盾・伏線・逸脱）、書き起こす系（あらすじ・紹介文）。
 */
export const FEATURE_NAMES = [
  "typo",
  "proofread",
  // 異字同訓（P-55。設計書6.9.5）。推敲の仲間なので推敲の隣
  "ijiDokun",
  "notation",
  "contradiction",
  "factContradiction",
  "foreshadow",
  "deviation",
  "episodePlot",
  // 単話プロットと本文の照合（P-28。2026-10-10）。緩み（P-27）の隣——同じ単話プロットを本文と照らす
  "episodePlotContrast",
  "settings",
  // AIで再読込（2026-10-01、作者の裁定）。抽出の隣——同じ設定資料を、1記録ずつ読み直す
  "settingsEnrich",
  "synopsis",
  "plotReverse",
  "chapter",
  "blurb",
  "catchphrase",
  // 更新告知文（P-30。2026-10-16）。紹介文・キャッチコピーと同じ「読者に見せる文」の隣
  "announce",
  "opening",
  "name",
  "chat",
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];

/**
 * 作者と外部AIが読む呼び名。
 *
 * **断り文句にも、許可の画面にも出る。** `feature: typo` だけでは、
 * 作者は何を許そうとしているのか分からない。
 */
export const FEATURE_LABELS: Record<FeatureName, string> = {
  typo: "誤字脱字の検知",
  proofread: "推敲",
  ijiDokun: "異字同訓",
  notation: "表記ゆれ",
  contradiction: "矛盾検知",
  // **P-12 とは別の道である**（設計書6.88）。作者の裁定でしばらく並行させる
  // ので、呼び名も分ける——同じ「矛盾検知」だと、どちらを許すのか分からない
  factContradiction: "矛盾検知（事実の照合）",
  foreshadow: "伏線",
  deviation: "プロット逸脱",
  episodePlot: "単話プロットの緩み",
  episodePlotContrast: "単話プロットと本文の照合",
  settings: "設定資料の抽出",
  settingsEnrich: "AIで再読込（設定資料）",
  synopsis: "各話あらすじ",
  plotReverse: "プロット逆算",
  chapter: "章立て",
  blurb: "作品紹介文",
  catchphrase: "キャッチコピー",
  announce: "更新告知文",
  opening: "冒頭診断",
  name: "名前の候補",
  chat: "相談",
};

/**
 * 本文を1話ずつ見る機能。**`filePath` が要る。**
 *
 * 測定の台本（`scripts/measureScoring.mjs`）が同じ表を持っており、
 * ずれていないことを `test/unit/mcp/mcpBundledTools.test.ts` が見張る
 * ——ずれると、作品ぜんたいを1回見る機能を**話数ぶん回す**ことになる。
 */
export const FILE_TARGET_FEATURES: readonly FeatureName[] = [
  "typo",
  "proofread",
  "ijiDokun",
  "contradiction",
  "foreshadow",
  "settings",
  "synopsis",
  "deviation",
];

/** 本文をチャンクに切る機能。**`numCtx` が要る**（切る大きさを決めるため） */
export const CHUNKED_FEATURES: readonly FeatureName[] = [
  "typo",
  "proofread",
  "contradiction",
  // **`FILE_TARGET_FEATURES` には入れない。** 事実の照合は話をまたいで
  // 事実を追うところに値打ちがあり（第2話で折った足が、第4話でどちらか）、
  // 1話ずつ回すとその型は原理的に拾えない。切るのはチャンクだけ
  "factContradiction",
  "foreshadow",
  "settings",
];

/** AIを使わずに探す機能（`novel.detect`） */
export const DETECT_FEATURES = [
  "notation",
  "name",
  "proofread",
  // 場所の位置関係の食い違い（設計書6.93.4。設計書での名前は contradiction.detectLocations）
  "contradiction",
] as const;

/** AIへ渡す材料だけを組む機能（`novel.material`） */
export const MATERIAL_FEATURES = ["contradiction"] as const;

/**
 * 一覧で呼び名に添える、何を見るのかの一言（2026-10-01）。
 *
 * **呼び名だけでは、どれを呼べばよいか選べない。** ノートPCのセッションが
 * 作者の原稿相談で、いちばん合う機能（opening）に気づかなかった——
 * 「冒頭診断」だけでは、第1話の書き出しのつかみを見る機能だと分からない。
 *
 * **数語に留める。** 一覧は繋ぐたびに読まれる（`tools/list` は費用）。
 * 詳しい中身はプロンプト設計書にあり、ここは選ぶための手がかりだけ。
 */
export const FEATURE_HINTS: Record<FeatureName, string> = {
  typo: "誤変換・脱字",
  proofread: "文の直し案",
  ijiDokun: "計る・測る・量るなどの字の使い分け",
  notation: "同じ語の書き分け",
  contradiction: "設定資料と本文の食い違い",
  factContradiction: "話をまたぐ事実の食い違い",
  foreshadow: "配置と回収",
  deviation: "プロットと本文のずれ・間延び",
  episodePlot: "1話の展開の停滞・重複",
  episodePlotContrast: "本文の欠落・順序・改変",
  settings: "人物・場所・世界観の案",
  settingsEnrich: "1記録の項目案（口調・性格など）",
  synopsis: "サブタイトル案つき",
  plotReverse: "各話あらすじから筋を起こす",
  chapter: "章の区切りと章名の案",
  blurb: "作品の紹介文の案",
  catchphrase: "3案",
  announce: "X・活動報告・後書きの3種",
  opening: "第1話冒頭のつかみ・5W1H",
  name: "響きが重ならない人物名",
  chat: "作品についての質問・講評",
};

/** 一覧に出す1行（`feature` の説明）。**長くしない**——AIが毎回読む */
export function featureListText(names: readonly FeatureName[]): string {
  return names
    .map((name) => `${name}＝${FEATURE_LABELS[name]}：${FEATURE_HINTS[name]}`)
    .join("／");
}
