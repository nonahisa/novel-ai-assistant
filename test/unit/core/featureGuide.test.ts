import { describe, expect, test } from "vitest";
import {
  buildFeatureGuideForQuestion,
  buildFeatureIndex,
  buildGuideBundles,
  EXTRA_GUIDE,
} from "../../../src/core/featureGuide";
import { setWorkLearningAvailable } from "../../../src/core/actionTree";
import { ACTION_TREE } from "../../../src/views/actionList";
import { INDEX_CHAR_LIMIT } from "../support/featureIndexLimit";

/**
 * 相談へ渡す「使い方の説明」（目次＋束）。
 *
 * ## 物差しを、全文から ACTION_TREE へ移した（0.25.2）
 *
 * 以前は `buildFeatureGuide()`（全文）を組み立て、束の中身が全文と
 * 一致するかを見ていた。だが全文は製品コードから呼ばれなくなっており、
 * **試験のためだけに残っている写し**だった。写しどうしを比べても、
 * 両方が同時にずれれば気づけない。
 *
 * いまは**元になる定義（`ACTION_TREE`）を直接歩いて**、そこにある操作が
 * 目次と束の両方に出ているかを見る。守っているものは変わらない——
 * **操作が漏れると、AIは「その機能はありません」と嘘を答える。**
 */

const bundles = buildGuideBundles();
/** 束をすべてつないだもの。「どれかの束に入っているか」を見るのに使う */
const bundleText = bundles.map((bundle) => bundle.text).join("\n");
const index = buildFeatureIndex();

function allActions() {
  return ACTION_TREE.flatMap((group) =>
    group.entries.flatMap((entry) =>
      entry.kind === "section" ? entry.items : [entry]
    )
  );
}

/** 手元（Nodeあり）の画面に出る操作 */
function visibleActions() {
  // **画面に出ない操作は、案内にも入れない**（`browserOnly`）。
  // 試験は手元で走るので、ブラウザ版だけの操作は外れる。
  // 旧入口（`supersededBy`）も案内しない（下の「旧入口」の試験）。
  // 対応する IME がある PC だけの操作は、試験では IME が無いものとして外れる（すぐ下の試験で、ある時を見る）
  return allActions().filter(
    (action) => !action.browserOnly && !action.supersededBy && !action.needsWorkLearning
  );
}

/** `EXTRA_GUIDE` から【…】の節を1つ取り出す（製品側と同じ切り方） */
function extraSection(title: string): string {
  const lines = EXTRA_GUIDE.split("\n");
  const start = lines.indexOf(`【${title}】`);
  expect(start, `節が無い: ${title}`).toBeGreaterThanOrEqual(0);

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("【"));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
}

describe("使い方の説明（目次と束）", () => {
  test("操作メニューの全操作が、目次にも束にも漏れなく入る", () => {
    // 漏れると、AIは「その機能はありません」と嘘を答える。
    // 説明書を手で書かずメニューの定義から作るのは、これを防ぐため
    for (const action of visibleActions()) {
      expect(index, `目次: ${action.label}`).toContain(action.label);
      expect(bundleText, `束: ${action.label}`).toContain(action.label);
    }
  });

  test("説明の行として（名前だけでなく）束に入る", () => {
    /*
      **束から漏れた操作は、説明を誰も渡せない。** 分類の直下にある操作は
      小分類が無いので落としやすい（束は小分類ごとに切っている）。

      名前が本文のどこかに出ているだけでは足りないので、`describeAction()`
      が作る「  - 名前…」の行として出ていることを見る。
    */
    const lines = bundleText.split("\n").map((line) => line.trimEnd());

    for (const action of visibleActions()) {
      const found = lines.some((line) =>
        line.startsWith(`  - ${action.label}`)
      );
      expect(found, action.label).toBe(true);
    }
  });

  test("対応する IME があるときだけの操作は、ある時だけ目次にも束にも入る", () => {
    const only = allActions().filter((action) => action.needsWorkLearning);
    expect(only.length).toBeGreaterThan(0);
    for (const action of only) expect(index + bundleText, action.label).not.toContain(action.label);
    setWorkLearningAvailable(true);
    try {
      const withIme = buildFeatureIndex();
      const lines = buildGuideBundles().flatMap((bundle) => bundle.text.split("\n"));
      for (const action of only) {
        expect(withIme, `目次: ${action.label}`).toContain(action.label);
        expect(lines.some((line) => line.startsWith(`  - ${action.label}`)), `束: ${action.label}`).toBe(true);
      }
      expect(withIme.length).toBeLessThanOrEqual(INDEX_CHAR_LIMIT);
    } finally {
      setWorkLearningAvailable(false);
    }
  });

  test("旧入口（supersededBy）は案内に入れず、いまの入口は入れる", () => {
    /*
      旧名が目次にあると、AIはいまの入口ではなくそちらを案内した（2026-09-25
      深夜の実接続の測定。「ターゲット読者診断」）。**いまの入口が実在して
      詳細メニューに並んでいること**も見る——指す先が無い旧入口を外すと、
      その仕事の名前が目次から消える。
    */
    const superseded = allActions().filter((action) => action.supersededBy);

    expect(superseded.length).toBeGreaterThan(0);
    for (const action of superseded) {
      expect(index, `目次: ${action.label}`).not.toContain(action.label);
      expect(bundleText, `束: ${action.label}`).not.toContain(action.label);

      const current = allActions().find(
        (entry) => entry.command === action.supersededBy
      );
      expect(current, action.command).toBeDefined();
      expect(current?.hiddenFromActionList, action.command).toBeFalsy();
      expect(current?.supersededBy, action.command).toBeUndefined();
      expect(index, action.command).toContain(current?.label ?? "");
    }
  });

  test("ブラウザ版だけの操作は、手元の案内に入れない", () => {
    // 画面に無い操作をAIが案内すると、探しても見つからない
    const browserOnly = allActions().filter((action) => action.browserOnly);

    expect(browserOnly.length).toBeGreaterThan(0);
    for (const action of browserOnly) {
      expect(index, `目次: ${action.label}`).not.toContain(action.label);
      expect(bundleText, `束: ${action.label}`).not.toContain(action.label);
    }
  });

  test("分類の見出しが、画面と同じ並びで束に並ぶ", () => {
    // 並びが画面と違うと「どこにあるか」を答えられない。
    // 束は分類ごとに（分類直下 → 小分類の順で）積んであるので、
    // 各分類が最初に現れる位置が、画面の並びと同じ順になる
    const groups = ACTION_TREE;
    const positions = groups.map((group) =>
      bundles.findIndex(
        (bundle) =>
          bundle.label === group.label ||
          bundle.label.startsWith(`${group.label} → `)
      )
    );

    expect(positions.every((at) => at >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  test("AIを使う操作には印を付ける", () => {
    // 料金がかかることを答えられないと、案内として役に立たない
    const line = bundleText
      .split("\n")
      .find((entry) => entry.includes("誤字脱字検知"));

    expect(line).toContain("（AIを使う）");
  });

  test("AIを使わない操作には印を付けない", () => {
    const line = bundleText
      .split("\n")
      .find((entry) => entry.includes("表記ゆれ検知"));

    expect(line).toBeDefined();
    expect(line).not.toContain("（AIを使う）");
  });

  test("画面の説明を含む（操作メニューに出ないもの）", () => {
    for (const name of ["提案", "設定資料", "作品一覧", "右クリック"]) {
      expect(bundleText, name).toContain(name);
    }
  });

  test("メニューに出ないボタンと振る舞いが、名前で目次に載る", () => {
    /*
      パネルの中のボタン（相談・提案・EPUBエディター・執筆統計）と、
      作者が押さないのに働くもの（独り言・順番待ち）は `ACTION_TREE` に
      無い。**目次に名前が無ければ、AIは「そんな機能はありません」と
      答える**——操作の漏れとまったく同じ害である。

      名前は `EXTRA_GUIDE` の節から機械的に切り出しているので、
      節へ足したものは自動で目次に載る。ここではその切り出しが
      効いていることを見る。
    */
    const section = extraSection("メニューに出ないボタンと振る舞い");
    const names = section
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2).split(": ")[0]);

    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(index, `目次: ${name}`).toContain(`・${name}`);
      expect(bundleText, `束: ${name}`).toContain(name);
    }
  });

  test("0.30〜0.33で足したものが、案内から消えていない", () => {
    // 上の検査は「節にあるものが目次へ回る」ことしか見ない。
    // **節から丸ごと消えたときに気づけない**ので、名前を名指しで置く
    for (const name of [
      "相談を資料へ反映",
      "AIに訊く",
      "EPUBエディターの右の並び",
      "ヘルパーへ渡す形でコピー",
      "Xへ貼り付ける",
      "サイトごとの反応のタブ（執筆統計パネル）",
      "AIの独り言の感想",
      "AI機能の順番待ち",
    ]) {
      expect(index, `目次: ${name}`).toContain(name);
      expect(bundleText, `束: ${name}`).toContain(name);
    }
  });

  test("メニューに出ないボタンにも、しないことの断りを残す", () => {
    // 「本文は書き換えません」「送信は作者が押します」が落ちると、
    // AIが逆を答えかねない（説明の短縮と同じ理由）
    for (const note of [
      "承認するまで資料は変わりません",
      "本文は書き換えません",
      "本には入りません",
      "送信は必ず作者が押します",
      "投稿ボタンは作者が押します",
      "自動でアクセスすることはありません",
    ]) {
      expect(bundleText, note).toContain(note);
    }
  });

  test("ファイルの置き場所を含む", () => {
    expect(bundleText).toContain("設定/plot.md");
    expect(bundleText).toContain("設定/synopsis.md");
  });

  test("画面用の強調記号を落とす", () => {
    // ** はメニューのホバー表示用。AIへの指示と混ざると読みにくい
    expect(bundleText).not.toContain("*".repeat(2));
    expect(index).not.toContain("*".repeat(2));
  });

  test("何ができるかの要約は、そのまま入る", () => {
    // 言い換えると意味が変わる。**機械的に切るだけ**にする（2026-08-27）。
    // 説明文が二段組みになったので（0.75.7）、切るのは「1文目」ではなく
    // **1行目**である——箇条書きには句点が無く、句点で切ると全部つながる
    const action = allActions().find(
      (entry) => entry.command === "novelai.checkNotation"
    );
    const first = action!.detail.split("\n")[0].split("*".repeat(2)).join("");

    expect(bundleText).toContain(`${first}。`);
  });

  test("しないことの断りは落とさない", () => {
    /*
      **毎回送る量を減らすために、説明を短くした**（8,111字→5,097字）。
      だが「AIは呼ばない」「原稿は書き換えない」を落とすと、
      **AIが逆を答えかねない。** しないことの断りは、作者がいちばん
      知りたいことである。

      文体は 0.75.7 で「〜ません」から言い切りへ変えた。`shorten` は
      語尾ではなく**形**（箇条書きかどうか）で断りを見分けるので、
      文体を変えても落ちない。
    */
    expect(bundleText).toContain("AIは呼ばない。");
    expect(bundleText).toContain("原稿は書き換えない。");
  });

  /*
    **見分けが壊れたら、ここで落ちる**（0.75.7）。

    `shorten` は一度「〜ません」で終わる文だけを断りとして残していた。
    文体を言い切りへ変えたとき、その見分けは**何も言わずに全部の断りを
    落とす**——例外も警告も出ないので、AIが「書き換えます」と答えるように
    なるまで誰も気づけない。

    数で見張る。1件ずつ名指しすると、その1件だけ通る抜け道が残る。
  */
  test("断りの行を持つ説明は、どれも断りごと渡っている", () => {
    /** 説明の最後にある、箇条書きでない行（＝しないことの断り） */
    const closingLineOf = (detail: string): string | undefined => {
      const lines = detail
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (lines.length < 2) return undefined;
      const last = lines[lines.length - 1];
      return last.startsWith("・") ? undefined : last;
    };

    const withClosing = visibleActions()
      .map((action) => ({
        command: action.command,
        closing: closingLineOf(action.detail),
      }))
      .filter(
        (entry): entry is { command: string; closing: string } =>
          entry.closing !== undefined
      );

    // 断りを持つ操作が数十件ある前提の試験である。0件なら形が変わった合図
    expect(withClosing.length).toBeGreaterThan(20);

    const dropped = withClosing
      .filter((entry) => !bundleText.includes(entry.closing))
      .map((entry) => `${entry.command}：${entry.closing}`);

    expect(dropped, "shorten が断りを落としている").toEqual([]);
  });

  test("但し書きまでは入れない（説明は短い版だけ）", () => {
    // 2文目以降の言い換え・使いどころは落とす。名前と1文目があれば、
    // 「どこにあるか」「何ができるか」には答えられる
    const action = allActions().find(
      (entry) => entry.command === "novelai.checkNotation"
    );
    const fullDetail = action!.detail.split("*".repeat(2)).join("");

    expect(bundleText).not.toContain(fullDetail);
  });
});

describe("相談へ渡す目次", () => {
  // 名前に数字を書かない（上げるたびに名前だけ古くなる。1,800 のまま 2,700 まで上がっていた）
  test("目次は上限（INDEX_CHAR_LIMIT）の字数未満", () => {
    /*
      毎回送るのはこれと【この拡張機能の考え方】だけなので、ここが伸びると
      節約の意味が薄れる。**超えたら、まず説明が混ざっていないかを疑うこと。**
      名前が増えただけなら上限を上げてよいが、伸び方は操作1つで15字ほどである。

      1,600→1,700：名前の点検（設計書6.37）で操作が3つ増えた。
      増えたのは名前だけで、説明は混ざっていない（`buildFeatureIndex` は
      `nameOnly` しか並べない）。

      1,700→1,750：更新告知（P-30）で操作が2つ増えた（約39字）。
      こちらも名前だけである。

      1,750→1,800：ストリーミング実験の入切（設計書6.63.1）で1つ増えた
      （名前だけで約30字）。**この1件は 0.45.0 で撤去した**——配布版の設定
      `novelai.ollama.streaming` に置き換わったため、目次から約30字消えた。

      1,800→1,850：EPUBエディター（設計書6.65.6）で1つ増えた（名前だけで
      約15字）。説明は混ざっていない。

      1,850→1,900：プロットモードの画面（設計書6.4.8）で1つ増えた
      （名前だけで約12字）。説明は混ざっていない。

      1,900→1,950：提供先別の設定資料の書き出し（設計書6.75）で1つ増えた
      （名前だけで約20字）。説明は混ざっていない。

      1,950→2,100：メニューに出ないボタンと振る舞い（0.30〜0.33で入った8件）
      の**名前だけ**を目次へ足した（約160字）。パネルの中のボタンは
      `ACTION_TREE` に項目が無く、目次に名前が無いとAIが「そんな機能は
      ありません」と答える——操作の漏れと同じ害なので、操作と同じ扱いにした。
      説明は束（`hidden`）の側にあり、目次には混ざっていない。

      **0.33.8で「その他支援」を「原稿づくり」「投稿・書き出し」へ割った。**
      小分類の見出しが1行増えるので、目次は約9字だけ伸びて2,096字になった
      （操作は1つも増えていない）。上限は上げていないが、**残りは4字**である
      ——次に操作を1つ足せばここが落ちる。**目次は全操作の名前を持つのが
      役目なので、束のように割って減らすことができない。** 落ちたときは
      「説明が混ざっていないか」だけ確かめて、名前が増えただけなら上限を
      上げてよい（この一覧の書き方で理由を残すこと）。

      2,100→2,200：読者の反応の取り込み（設計書6.79.7）で操作が2つ増えた
      （「読者の反応を貼り付けて取り込む」「読者の反応を手入力する」の
      **名前だけ**で約34字）。説明は混ざっていない。

      2,200→2,600：**作者の裁定で上げた（2026-09-05）。** 前回2,200へ
      上げた時点で残りが100字を切っており、操作を数個足すたびに上限を
      触ることになっていた。**目次は全操作の名前を持つのが役目なので、
      束のように割って減らすことができない**——名前が1つ欠ければ、AIは
      「その機能はありません」と嘘を答える。落ちたときに確かめるのは
      これまでどおり「説明が混ざっていないか」だけである。

      2,600→2,700：写真から原稿を起こす（設計書6.117）で操作が1つ増え、
      2,600 を数字ぶん越えた（**名前だけ**。説明は混ざっていない）。

      2,700→2,900：編集者モードの目次に、編集者メニューの7つの手順と中の操作の
      **名前だけ**を足した（設計書6.118。約190字で 2,879字）。作者モードの目次は
      変わっていない。上限を1つにしておく決まり（`INDEX_CHAR_LIMIT` の説明）に従い、
      モードで分けずに上げた。

      2,900→3,000：原稿を UTF-8 に変換（設計書5.4.2、0.149.0）で操作が1つ増え、
      編集者モードの目次が 2,913字になった（**名前だけ**。説明は混ざっていない）。

      3,000→3,100：Google ドライブへの同期（設計書5.10.9、1.0.27）で操作が増え、
      編集者モードの目次が Windows で 2,999字・Mac で 3,019字になった（**名前だけ**）。
      Mac は「右クリック」に「（Mac は control＋クリック）」が添わるぶん長い。
      Mac の形は `featureGuideMac.test.ts` が、どの機械でも見る。

      3,100→3,200：設定一括抽出（この話）（設計書6.17.2、1.33.0）で操作が1つ増え、
      編集者モードの目次が Mac で 3,114字になった（**名前だけ**。説明は混ざっていない）。

      3,200→3,300：人物紹介まとめ（設計書6.18、1.37.0）で操作が1つ増え、
      編集者モードの目次が Mac で 3,212字になった（**名前だけ**。説明は混ざっていない）。
    */
    expect(index.length).toBeLessThan(INDEX_CHAR_LIMIT);
  });

  test("編集者モードの目次（編集者メニューの7つの手順を足したもの）も同じ上限に収まる", () => {
    /*
      編集者モードでは、先頭に編集者メニューの手順の名前を足す（設計書6.118）。
      **名前だけ**で、説明は混ざっていない。上限は作者モードと同じものを使う——
      モードで上限を分けると、片方だけ上げて見張りが緩む
    */
    const editorIndex = buildFeatureIndex("editor");
    expect(editorIndex.length, `編集者モードの目次 ${editorIndex.length}字`).toBeLessThan(
      INDEX_CHAR_LIMIT
    );
  });

  test("原稿を勝手に書き換えない、という断りは必ず入る", () => {
    // **どんな相談でも、AIがこの逆を答えてはいけない。**
    // 質問に関係するかどうかで出し分けない
    expect(index).toContain("本文（原稿）は勝手に書き換えない");
  });
});

describe("説明の束", () => {
  test("1つの束は1,500字未満", () => {
    // 超えたら小分類を割る（渡す単位が大きすぎると、関係の薄い説明が
    // まとめて付いてくる）
    const tooLong = bundles.filter((bundle) => bundle.text.length >= 1500);

    expect(
      tooLong.map((bundle) => `${bundle.label}: ${bundle.text.length}字`)
    ).toEqual([]);
  });

  /*
    **上限に張りつく束を作らない**（0.33.8）。

    「執筆AI支援 → その他支援」は20項目まで育ち、**1,499字で上限1,500の
    1字下**になっていた。次に操作を1つ足せば落ちる状態で、そこで上限を
    上げれば「送る量が機能数に比例する」行き止まり（6.27）へ戻る。
    **上限を上げるのではなく、小分類そのものを割った。**

    割った線は「原稿を書き、整える」操作と「書き上がったものを外へ出す」
    操作のあいだである。どちらも作者が別の場面で使う——書いている最中と、
    投稿・出版の段——ので、詳細メニューの見た目としても筋が通る。
  */
  test("「その他支援」は、原稿整備と投稿・出力に割ってある", () => {
    // 名前は 2026-09-23 に「執筆AI支援 → 原稿づくり／投稿・書き出し」から改名
    const labels = bundles.map((bundle) => bundle.label);

    expect(labels).toContain("作品執筆 → 原稿整備");
    expect(labels).toContain("投稿脱稿 → 投稿・出力");
    expect(labels.some((label) => label.includes("その他支援"))).toBe(false);
  });

  /*
    **1,000→1,100（0.33.9）。** 読者の反応の取り込み（設計書6.79.7）で
    「投稿・書き出し」に操作が2つ増え、束が1,071字になった。増えたのは
    操作2つぶんの名前と説明で、**説明を削って収めることはしなかった**
    ——「サイトへ通信しない」の断りは、この機能でいちばん落としてはいけない
    1文である（束に残るのは1文目と「〜ません」の文だけ）。

    ここで上げてよいと判断したのは、**硬い上限（1,500）まで余裕がある**
    ためで、次に操作を足すときは上げずに**小分類を割ること**（0.33.8で
    「その他支援」を割ったのと同じ手順）。上げ続ければ、送る量が機能数に
    比例する行き止まり（6.27）へ戻る。
  */
  /*
    **「校正・校閲」を「校正」と「伏線・矛盾」へ割った**（0.33.10、
    作者の裁定 2026-09-05）。1,285字あり、上限1,500まで200字ほどしか
    残っていなかった。**メニューの並びは変えていない**——割ったのは
    相談へ渡す束だけで、詳細メニューの見た目は今までどおりである
    （並びは別のところで決まっており、勝手に動かすと作者の手順が変わる）。

    割った線は「文の直し」と「話の整合」のあいだである。作者が見るものが
    違う——前者は1文ずつの言い回し、後者は話をまたいだ辻褄——ので、
    質問もどちらかに寄る。
  */
  test("「校正・校閲」は、校正と伏線・矛盾に割ってある", () => {
    const labels = bundles.map((bundle) => bundle.label);

    expect(labels).toContain("自己校正 → 校正");
    expect(labels).toContain("自己校正 → 伏線・矛盾");
    expect(labels.some((label) => label.includes("校正・校閲"))).toBe(false);
  });

  test("割った先が、それぞれの持ち場の操作を持つ", () => {
    const find = (label: string) =>
      bundles.find((bundle) => bundle.label === label)?.text ?? "";

    const proofread = find("自己校正 → 校正");
    const consistency = find("自己校正 → 伏線・矛盾");

    // 文の直し
    expect(proofread).toContain("誤字脱字検知");
    expect(proofread).toContain("表記ゆれ検知");
    expect(proofread).toContain("推敲");
    // 表に載せていない操作は、割る前と同じ側（校正）に残る
    expect(proofread).toContain("期限切れ指摘消去");

    // 話の整合
    expect(consistency).toContain("矛盾検知");
    expect(consistency).toContain("プロット逸脱検知");
    expect(consistency).toContain("伏線検知");
    expect(consistency).toContain("伏線回収確認");
    expect(consistency).toContain("単話プロット検査");
  });

  test("割った2つの束は、どちらも1,100字未満（足す余地を残す）", () => {
    // **上限ぎりぎりに割り直しても意味が無い。** 割った直後から
    // 1字下に戻るなら、次の1操作でまた同じ作業になる
    const split = bundles.filter(
      (bundle) =>
        bundle.label === "執筆AI支援 → 原稿づくり" ||
        bundle.label === "執筆AI支援 → 投稿・書き出し"
    );

    expect(
      split
        .filter((bundle) => bundle.text.length >= 1100)
        .map((bundle) => `${bundle.label}: ${bundle.text.length}字`)
    ).toEqual([]);
  });

  /*
    **全体の字数の上限は置かない**（2026-08-29）。

    以前は全文に6,300字の上限があった。毎回AIへ送っていたので、伸びるのを
    止める目印が要ったからである。だが機能を足すたびに上限を引き上げる
    ことになり（6,000→6,300）、**送る量が機能数に比例する形そのものが
    行き止まり**だった。いまは相談へ送るのが「目次＋関係する束」だけなので、
    上限は目次と束の一つひとつに置いてある。
  */
});

describe("相談1回ぶんの組み立て", () => {
  /*
    **作品の相談10問。** 1問だけでは、当たり判定が緩んでも気づけなかった
    ——実測（2026-09-11）では、この10問のうち**8問**に2,057〜3,047字の
    機能説明が付いていた。ひどいものは「主人公の動機が弱い気がします。
    どう思いますか」の**「す。」1組み**だけで9束が選ばれていた。

    ここは作者が作品の中身を相談する言い回しを並べてある。**どれも
    機能の使い方を訊いていない**ので、説明は1つも付いてはいけない。
  */
  const WORK_QUESTIONS = [
    "この段落は冗長ですか",
    "文佳の性格はぶれていませんか",
    "読者はここで飽きると思いますか",
    "太志と文佳の関係は分かりやすく書けていますか",
    "タイトルはこれでいいと思う？",
    "この場面の描写、もっと良くできますか",
    "この話のテーマは読者に伝わっていますか？",
    "次の話をどう書き出すか迷っています",
    "第5話の展開が急すぎませんか",
    "主人公の動機が弱い気がします。どう思いますか",
  ];

  test("本文の相談では、目次だけを渡す（10問）", () => {
    // 作品の相談に使い方の説明は要らない。ここが節約の本体である
    const withGuide = WORK_QUESTIONS.map((question) => ({
      question,
      built: buildFeatureGuideForQuestion({ question }),
    })).filter((entry) => entry.built.selected.length > 0);

    expect(
      withGuide.map(
        (entry) => `${entry.question} → ${entry.built.selected.join("、")}`
      )
    ).toEqual([]);

    for (const question of WORK_QUESTIONS) {
      const built = buildFeatureGuideForQuestion({ question });
      expect(built.reason, question).toBe("none");
      // 上限は目次と同じ（渡しているものが目次そのものなので、揃えておく）
      expect(built.text.length, question).toBeLessThan(INDEX_CHAR_LIMIT);
    }
  });

  /*
    **緩さを締めたぶん、使い方の質問が落ちていないこと。** 片側だけを
    測ると、「何も選ばない」実装が満点になる。機能の名前は漢字か英字で
    できているので、2組み以上が当たる（「誤字」「字脱」「脱字」）。
  */
  test("使い方の質問では、説明が付く（5問）", () => {
    const usageQuestions = [
      "誤字脱字はどこから？",
      "表記ゆれの検知ってどうやる",
      "EPUBに書き出すには",
      "設定資料を抽出したい",
      "GitHubと同期する方法",
    ];

    const missed = usageQuestions.filter(
      (question) =>
        buildFeatureGuideForQuestion({ question }).selected.length === 0
    );

    expect(missed).toEqual([]);
  });

  test("機能名で聞かれたら、その小分類の説明を足す", () => {
    const built = buildFeatureGuideForQuestion({
      question: "誤字脱字はどこ？",
    });

    // 束は「校正」と「伏線・矛盾」に割ってある（0.33.10）。誤字脱字は前者
    expect(built.selected).toContain("自己校正 → 校正");
    // 目次は落とさない。説明のある操作だけが全部だと読まれては困る
    expect(built.text).toContain("表記ゆれ検知");
  });

  /*
    **割った2つの束が、互いに紛れないこと**（0.33.8）。

    束選び（`core/guideSelect.ts`）は文字2つ組みの一致で選ぶので、
    見出しの名前そのものも当たりの材料になる。**割った結果、どちらの
    質問でも両方が返るようでは割った意味が無い**（送る量が減らない）。
  */
  test("原稿づくりの質問では、原稿づくりが先に来る", () => {
    /*
      **以前は「ルビを振りたい」で見ていた**（0.33.8）。当たりの材料を
      漢字と英字だけに絞った（2026-09-11）ので、カタカナの名前だけでできた
      質問はどの束にも当たらなくなった——ルビの名前は目次に載っており、
      AIが「そんな機能はない」と答える心配は残らないが、**説明は付かない**。
      ここで見たいのは「割った束が互いに紛れないこと」なので、漢字の
      名前を持つ操作（縦書きで開く）で同じことを確かめる。

      （2026-09-25 に、機能を名指すカタカナの語を別の一覧で拾うようにした
      （`core/guideSelect.ts` の `FEATURE_NAME_TERMS`）。「ルビを振りたい」には
      いま説明が付く——それは `featureGuideKatakana.test.ts` が見ている）
    */
    const built = buildFeatureGuideForQuestion({
      question: "縦書きで原稿を開きたい",
    });

    expect(built.selected[0]).toBe("作品執筆 → 原稿整備");
  });

  test("投稿の質問では、投稿・書き出しだけが選ばれる", () => {
    const built = buildFeatureGuideForQuestion({
      question: "新話を投稿するにはどうしますか",
    });

    expect(built.selected).toContain("投稿脱稿 → 投稿・出力");
    expect(built.selected).not.toContain("作品執筆 → 原稿整備");
  });
});

/**
 * 名前を短くした操作の補足（作者の裁定、2026-09-06）。
 *
 * **相談は `ACTION_TREE` の名前を読む。** 括弧の補足を名前から落として
 * ツールチップへ移したので、そのままだと**束からも消える**——作者が
 * 「AIチューニングって何」と訊いたときに答える材料が無くなる。
 */
describe("短くした名前の補足も、相談へ送る束に入る", () => {
  test("補足を持つ操作は、名前と補足の両方が束にある", () => {
    const withNote = visibleActions().filter((action) => action.note);

    expect(withNote.length, "補足を持つ操作が1件も無い").toBeGreaterThan(0);
    for (const action of withNote) {
      expect(bundleText, action.command).toContain(action.label);
      expect(bundleText, action.command).toContain(action.note);
    }
  });
});
