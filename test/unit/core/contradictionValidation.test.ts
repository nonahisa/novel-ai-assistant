import { describe, expect, test } from "vitest";
import { buildKnownAtIndex, lookupKnownAt, lookupKnownAtValue,
  contradictionKey,
  deniesContradiction,
  lacksSetting,
  normalizeCategory,
  parseContradictionResult,
  sortContradictions,
  validateContradictions,
  type AcceptedContradiction,
} from "../../../src/core/contradictionValidation";
import type { Chunk } from "../../../src/core/chunker";
import { contradictionVerifyContext } from "../../../src/core/contradictionAssembly";

/**
 * 矛盾検知の応答の検証（設計書6.10.1）。
 *
 * **AIの出力を信用しない。** とくに矛盾検知は、照らし合わせる材料
 * （設定資料・あらすじ）が多いほど、**材料側の文をそのまま引いて
 * 「本文にこうある」と言う**。
 */
const chunk: Chunk = {
  filePath: "C:/works/007.txt",
  index: 0,
  text: "月島灯は静かに頷いた。\n「わたくしが参りますわ」\n夜の図書塔は暗い。",
  startLine: 10,
  chapterStart: 7,
  chapterEnd: 7,
  hash: "abc123",
  segments: [],
} as unknown as Chunk;

function item(overrides: Record<string, unknown> = {}) {
  return {
    line: 12,
    excerpt: "「わたくしが参りますわ」",
    category: "人物",
    settingSays: "一人称は「僕」",
    textSays: "「わたくし」と言っている",
    note: "",
    severity: "medium",
    confidence: "high",
    ...overrides,
  };
}

describe("応答の読み取り", () => {
  test("コードフェンス付きでも読める", () => {
    const parsed = parseContradictionResult(
      '```json\n{"contradictions":[{"line":1}]}\n```'
    );

    expect(parsed?.contradictions).toHaveLength(1);
  });

  test("前置きが付いていても読める", () => {
    const parsed = parseContradictionResult(
      'はい、確認しました。\n{"contradictions":[]}'
    );

    expect(parsed?.contradictions).toEqual([]);
  });

  test("読めなければ null", () => {
    expect(parseContradictionResult("すみません、分かりません")).toBeNull();
  });
});

describe("受け入れる指摘", () => {
  test("本文に実在する引用は通す", () => {
    const result = validateContradictions(
      { contradictions: [item()] },
      chunk
    );

    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0].filePath).toBe(chunk.filePath);
    expect(result.accepted[0].chunkHash).toBe(chunk.hash);
  });

  test("空白や記号の違いは吸収する", () => {
    // 引用のたびに全角空白が落ちる程度で捨てると、正しい指摘まで消える
    const result = validateContradictions(
      { contradictions: [item({ excerpt: "わたくしが参りますわ" })] },
      chunk
    );

    expect(result.accepted).toHaveLength(1);
  });
});

describe("弾く指摘", () => {
  test("本文に無い引用を弾く", () => {
    // 設定資料やあらすじの文をそのまま引いて「本文にこうある」と言う
    const result = validateContradictions(
      { contradictions: [item({ excerpt: "灯は銀髪であった" })] },
      chunk
    );

    expect(result.accepted).toHaveLength(0);
    expect(result.rejected[0].reason).toBe("excerpt_not_found");
  });

  test("過去の場面の抜粋から写した引用も弾く（設計書6.74）", () => {
    // 抜粋（前の話の本文）を渡すようになったので、**そちらから写した文**を
    // 「本文にこうある」と言ってくる道が増えた。指摘の位置は対象本文の
    // 行で示すものなので、対象本文に無い引用は既存の流儀どおり捨てる
    //（プロンプト側でも excerpt は対象本文から写すよう指示している）
    const result = validateContradictions(
      { contradictions: [item({ excerpt: "第3話では左腕を負傷していた" })] },
      chunk
    );

    expect(result.accepted).toHaveLength(0);
    expect(result.rejected[0].reason).toBe("excerpt_not_found");
  });

  test("根拠が抜粋側にあっても、引用が対象本文にあれば通す", () => {
    // 抜粋を根拠にした指摘は settingSays に出典と逐語引用が入る。
    // **そこは照合しない**——照合するのは、位置を決めるための引用だけ
    const result = validateContradictions(
      {
        contradictions: [
          item({
            settingSays: "第3話では「左腕の傷」と書かれている",
            textSays: "右腕の傷になっている",
          }),
        ],
      },
      chunk
    );

    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0].settingSays).toContain("第3話");
  });

  test("チャンクの外の行を弾く", () => {
    const result = validateContradictions(
      { contradictions: [item({ line: 999 })] },
      chunk
    );

    expect(result.rejected[0].reason).toBe("line_out_of_range");
  });

  test("知らない分類を弾く", () => {
    // AIが勝手な分類名を作ると、タブ分けも絞り込みも壊れる
    const result = validateContradictions(
      { contradictions: [item({ category: "雰囲気" })] },
      chunk
    );

    expect(result.rejected[0].reason).toBe("unknown_category");
  });

  test("片方しか無い指摘を弾く", () => {
    // 「設定ではこう」だけでは、本文の何が問題なのか分からない
    const result = validateContradictions(
      { contradictions: [item({ textSays: "" })] },
      chunk
    );

    expect(result.rejected[0].reason).toBe("empty_comparison");
  });

  test("形が違うものを弾く", () => {
    const result = validateContradictions(
      { contradictions: ["矛盾しています", null, { line: 12 }] },
      chunk
    );

    expect(result.accepted).toHaveLength(0);
    expect(result.rejected).toHaveLength(3);
  });

  test("応答そのものが空でも落ちない", () => {
    expect(validateContradictions(null, chunk).accepted).toEqual([]);
    expect(validateContradictions({}, chunk).accepted).toEqual([]);
  });
});

/**
 * 実データ（いじめられっ子・gemma4:e4b）で実際に返ってきたものを固定する。
 *
 * **測る前は、どれも起きると思っていなかった。**
 */
describe("実データで見つかった、通してはいけない指摘", () => {
  test("選択肢をそのまま写した分類を受け取る", () => {
    // 3件すべてがこの形で返り、**正しい指摘を全部捨てていた**（見逃し0/3）
    for (const raw of ["人物|状態|時系列", "人物|外見", "人物：一人称、口調"]) {
      expect(normalizeCategory(raw), raw).toBe("人物");
    }
  });

  test("知らない語しか無ければ、やはり弾く", () => {
    expect(normalizeCategory("雰囲気")).toBeUndefined();
    expect(normalizeCategory("")).toBeUndefined();
  });

  test("「矛盾していません」と書いてある指摘を弾く", () => {
    // 配列があると、モデルは何かを埋めようとする
    const result = validateContradictions(
      {
        contradictions: [
          item({ note: "設定と本文は矛盾していません。" }),
        ],
      },
      chunk
    );

    expect(result.rejected[0].reason).toBe("self_denied");
  });

  test.each([
    "具体的な接触の可否に関する矛盾ではない。",
    "幽霊であるという設定と一致しています。",
    "設定と食い違いはありません。",
    // **実データで返ってきた言い回し**（2026-09-20、抑制をゆるめて測ったとき）。
    // 「矛盾していない」は知っていたのに、これは素通りしていた
    "暦の上では約1か月であり、整合性は取れているが、計算上非常にタイトである。",
    "記述は整合しています。",
    "設定との齟齬はありません。",
    "時系列は破綻していない。",
  ])("否定の言い回しを拾う: %s", (note) => {
    expect(deniesContradiction(note)).toBe(true);
  });

  test.each([
    "本文の描写（金髪）と設定（黒髪）が矛盾しています。",
    "設定と矛盾する可能性があります。",
    "意図的な変化の可能性があります。",
  ])("本当の指摘を否定と読み違えない: %s", (note) => {
    expect(deniesContradiction(note)).toBe(false);
  });

  /**
   * **2026-09-21、gemma4:26b の実データ**（教科書チート_確認用 第5話）。
   *
   * 2件とも `accepted` になっていた。**網の目が粗かった**——
   * 「矛盾ではありません」は捕まえていたのに、「矛盾とは言えません」と
   * 「矛盾しているかは不明です」は素通りしていた。
   *
   * **どちらもプロンプトの【判断の注意】に書いた言い回しがそのまま
   * 返ってきたもの**（「照らし合わせる相手が無いものは矛盾とは言えません」
   * 「指摘は断定形にしないこと」）。指示の言葉が答えの中身として返る型。
   */
  test.each([
    {
      name: "「矛盾とは言えません」",
      note: "家主としての敬称として矛盾とは言えません。",
    },
    {
      name: "「矛盾しているかは不明です」",
      note: "家臣としての描写が矛盾しているかは不明です。",
    },
  ])("実データで通ってしまった指摘を弾く: $name", ({ note }) => {
    const result = validateContradictions(
      { contradictions: [item({ note })] },
      chunk
    );

    expect(result.rejected[0]?.reason).toBe("self_denied");
  });

  test.each([
    "矛盾とは言えません。",
    "矛盾とは言えない。",
    "矛盾とまでは言えない。",
    "矛盾とは言い切れない。",
    "矛盾とは断定できません。",
    "矛盾とは断定できない。",
    "設定との食い違いとは言えない。",
    "食い違いとは断定できません。",
    "矛盾かどうかは判断できません。",
    "食い違っているかは分かりません。",
  ])("断定を避けた否定の言い回しも拾う: %s", (note) => {
    expect(deniesContradiction(note)).toBe(true);
  });

  /**
   * **落としすぎないことを守る。** `note` は補足欄なので、
   * 作者向けの但し書き（「断定はできないが」）が入りやすい。
   * 打ち消しの言葉が混ざっていても、**どこかで食い違いを言い切っていれば
   * 本物の指摘**——ここを落とすと本当の矛盾が消える。
   */
  test.each([
    "矛盾とは言えない部分もあるが、ここは食い違っている。",
    "時代設定との矛盾とは断定できないが、人物の年齢は矛盾しています。",
    "断定はできないが、本文では黒髪と矛盾している。",
  ])("否定の言葉が混ざっていても、言い切っている指摘は残す: %s", (note) => {
    expect(deniesContradiction(note)).toBe(false);
  });

  test("設定の側が「設定が無い」と言っている指摘を弾く", () => {
    // 照らし合わせる相手が無いのだから、それは矛盾ではない
    const result = validateContradictions(
      { contradictions: [item({ settingSays: "設定情報なし" })] },
      chunk
    );

    expect(result.rejected[0].reason).toBe("no_setting");
  });

  test.each([
    "設定情報なし",
    "本文からは読み取れない。",
    "具体的な設定は見当たりません。",
    "年齢に関する記述はありません。",
  ])("設定が無いと言っている文を拾う: %s", (says) => {
    expect(lacksSetting(says)).toBe(true);
  });

  test.each([
    "一人称は「僕」",
    "黒髪の少年",
    "第1話で死亡し、幽霊になっている",
    // 「該当」の語が設定の中身に出る形（欄まるごとが「該当なし」のときだけ落とす）
    "第5条に該当する者は入国できない",
  ])(
    "本当の設定を読み違えない: %s",
    (says) => {
      expect(lacksSetting(says)).toBe(false);
    }
  );

  test("設定と本文に同じことが書いてあれば弾く", () => {
    const result = validateContradictions(
      {
        contradictions: [
          item({ settingSays: "一人称は「僕」", textSays: "一人称は「僕」" }),
        ],
      },
      chunk
    );

    expect(result.rejected[0].reason).toBe("not_different");
  });
});

/**
 * **2026-09-24 の縛りの洗い出しで、仕込みの正解を落としていた形**
 * （`docs/measurements/2026-09-24-constraint-audit.md` の1・2番）。
 * 答え付きの台（`test/fixtures/seeded/contradiction`）の測定記録から、
 * 検算が落とした答えをそのまま写した。
 */
describe("一致を認めたあとで、別の話の食い違いを述べる形（2026-12-23）", () => {
  // 「対」の台の測り③（gemma4:26b）。jikei-02 の仕込みを言い当てていた
  const JIKEI_02 =
    "第1話では六月とされており、田植えの時期として整合しているが、第2話では真冬の風が吹いている。季節の急変を描いているのか、あるいは季節設定の誤りである可能性がある。";

  test("「整合しているが、第2話では真冬の風が吹いている」は打ち消しと読まない", () => {
    expect(deniesContradiction(JIKEI_02)).toBe(false);
  });

  test.each([
    "設定の年齢とは一致しているが、本文では声変わりの前とされている。",
    "前半とは整合性が取れているものの、しかし第3話では左腕を吊っている。",
  ])("同じ形なら読み分ける: %s", (note) => {
    expect(deniesContradiction(note)).toBe(false);
  });

  test.each([
    // 同じ測りで、正しく落としていたもの（jikei-10・settei-08・jikei-08・kisoku-06）
    "第1話（5歳）から40年経過すると45歳になるため、計算は一致している。",
    "2行目に「昨夜のうちに墨で染めておいた」という記述があるため、追っ手から逃れるための意図的な変化（変装）である可能性が高い。矛盾ではない可能性がある。",
    "本文の「真夏の日」という描写と整合性は取れるが、第1話の時点から見て「半年前」がいつを指すのかによって、季節の計算が前後する可能性がある。文脈上、矛盾とは断定できないが、時系列の計算に注意が必要。",
    "ペトロがうちわで仰いだことで物理的に火が強まったのであれば矛盾しないが、もし「風の精霊」を呼び出して火を操ったのであれば、矛盾する可能性がある。",
    // 後ろが食い違いを述べていない・ほかの所で打ち消している
    "六月の田植えと整合しているが、第2話でも同じ季節が続く。",
    "六月の田植えと整合しているが、第2話では季節が自然に進んでいる。",
    "六月の田植えと整合しているが、第2話では秋の風が吹いている。時間が経っており、矛盾ではない。",
    "六月の田植えと整合しているが、第2話では秋の風が吹いており、これも設定と一致している。",
    "整合しているが、計算上非常にタイトである。",
  ])("本当の打ち消しは今までどおり落とす: %s", (note) => {
    expect(deniesContradiction(note)).toBe(true);
  });
});

describe("実データで落としていた本物の指摘（2026-09-24）", () => {
  test.each([
    {
      name: "第3話「僕」：理由の形「一致しているため」",
      note:
        "視点変更による意図的な変化か、単純な表記ミスか不明。ただし、直前の38行目までと文体が一致しているため、誤記の可能性が高い。",
    },
    {
      name: "第4話「右足」：疑問の形「一致しているかどうか」",
      note:
        "上記と同じく、「右足」という部位の矛盾に加え、骨折したのが左右どちらか（左）であるかの確認が必要です。また、ギプスの期間に関する言及はありませんが、負傷箇所と一致しているかどうかが重要です。",
    },
    {
      name: "第4話「右足」：疑問の形「整合しているか」",
      note:
        "上記と同じく、「左右どちらかの足」に関する矛盾の可能性が高いです。また、負傷からの経過日数（一か月）と「十一月の最初の月曜」という日付情報が整合しているか確認が必要です。",
    },
    {
      name: "第5話「二週間」：食い違いを「乖離」と言い切ったうえでの保留",
      note:
        "「足を折ってから」の期間として「二週間」と記述されていますが、設定上の日付差（第2話→第5話）は約66日であり、この経過日数に大きな乖離があります。これは、本文中の回想や特定の出来事に対する時間軸の描写である可能性があり、矛盾とは断定できませんが、時系列的な整合性の確認が必要です。",
    },
  ])("自己否定と読まない: $name", ({ note }) => {
    expect(deniesContradiction(note)).toBe(false);
  });

  test.each([
    // 同じ記録の中で、**正しく落としていたもの**。直したことで通ってはいけない
    // （罠の第4話16行目「一か月」、第1話まるごと、第2話の再確認）
    "十月三日から十一月の最初の月曜日までは約四週間（一か月弱）であり、概ね整合しているが、厳密な日数計算において微細なズレが生じる可能性がある。",
    "十月三日から十一月の最初の月曜日（1日〜7日頃）までは約一か月であり、整合しているように見えるが、第2話の「全治一か月」という期間と照らすと、ギプスが外れたタイミングが早すぎるか、あるいは経過日数に若干のズレがある可能性がある。",
    "第2話の負傷からの経過日数と本文の記述は一致している。",
    "設定の内容を本文が繰り返しているため矛盾ではないが、表現上の確認として挙げる。",
    "本文（12行目）ではその点に触れられていないため、矛盾とは言えないものの、情報量の差として留意。",
    "怪我をした後の描写として一貫している。矛盾ではない可能性が高い。",
    // 「断定しにくい」も「断定できない」と同じ保留の形（第2話の余計な指摘2件）
    "これはキャラクターの内面的な解釈であり、設定上の矛盾とは断定しにくいが、念のため指摘する。",
    // 疑問の形を外したら通るようになった保留（過去の測定の答えで当て直して見つけた）
    "「四十分の坂」という表現自体が設定上の記述と完全に一致しているかは不明確です。",
  ])("正しく落としていたものは今までどおり落とす: %s", (note) => {
    expect(deniesContradiction(note)).toBe(true);
  });

  test.each([
    // 2026-09-24 の測定（gemma4:latest）で、第1話（どこを指しても誤検出）に通った形
    "設定では「配達員が出られないときは窓口係が代わりに回る」と補足されているが、本文（12行目）ではその点に触れられていない。これは矛盾というより情報の欠落だが、念のため指摘する。",
    // 作者の作品（e4b）で通った形（引継ぎ書 2026-09-24「矛盾というよりは」）
    "矛盾というよりは、語り手の視点による誇張された表現である。",
  ])("「矛盾というより」は自分で矛盾ではないと書いている: %s", (note) => {
    expect(deniesContradiction(note)).toBe(true);
  });

  test.each([
    // 2026-09-26 の比べ：さくら Qwen3.6-35B-A3B が台詞を1つずつ挙げ、補足に「…に一致。」
    // 「…の口調として適切。」と書いた指摘が、第6話だけで57件そのまま通っていた
    "イントの台詞。設定の「イント=礼儀正しく」に一致。",
    "リナ（ストリナ）の台詞。設定の「リナ=無邪気」に一致。",
    "ターナの台詞。設定の「ターナ=ターナ先生」の口調として適切。",
    "マイナの台詞。設定の「マイナ=呼び名は『イント君』」に一致。",
    // 同じ比べで、さくら Kimi-K2.6 が本文の欄にこう書いた指摘が通っていた（第6話で10件ほど）
    "イントが謙虚に返答。設定通り。問題なし。このエントリは不要。削除する。",
    "ストリナが試合を挑む。設定通り。問題なし。このエントリは不要。削除する。",
    "イントが「僕」を使っている。設定通り",
  ])("「〜に一致。」「〜として適切。」「設定通り」「問題なし」は自分で食い違いを打ち消している: %s", (note) => {
    expect(deniesContradiction(note)).toBe(true);
  });

  test.each([
    // 同じ答えの中で、打ち消していない本物の形は残す
    "マイナの台詞。設定の「マイナ=無口」に対する矛盾の可能性が高い。",
    "設定の一人称「僕」と一致しない。",
    "設定と一致しない呼び方で、きっかけも描かれていない。",
    "本文の書き方としては問題ないが、設定の年齢とは食い違っている。",
    "設定通りなら左足のはずだが、本文では右足になっている。",
    // 理由の形（2026-09-24 に外したもの）は今までどおり打ち消しと読まない
    "直前の38行目までと文体が一致しているため、誤記の可能性が高い。",
  ])("本物の指摘は「一致」「適切」を含んでも残す: %s", (note) => {
    expect(deniesContradiction(note)).toBe(false);
  });

  test("バイトの札（<0xE3><0x80><0x80>）は字へ戻してから持つ（画面に札のまま出さない）", () => {
    // 2026-09-26 の比べ：gemma4:31b が全角空白を札のまま書いた引用が、照合（札を落として比べる）は
    // 通り、札のまま作者に見せる形で残っていた
    const target: Chunk = {
      filePath: "本文/006.txt",
      index: 0,
      text: "「ちょっと！　どういうつもり？」",
      startLine: 0,
      chapterStart: 6,
      chapterEnd: 6,
      hash: "h",
    } as Chunk;
    const result = validateContradictions(
      {
        contradictions: [
          item({
            line: 1,
            excerpt: "「ちょっと！<0xE3><0x80><0x80>どういうつもり？」",
            textSays: "感情的に<0xE3><0x80><0x80>問い詰める",
          }),
        ],
      },
      target
    );
    expect(result.accepted[0].excerpt).toBe("「ちょっと！　どういうつもり？」");
    expect(result.accepted[0].textSays).toBe("感情的に　問い詰める");
  });

  test.each([
    {
      name: "第4話「右足」",
      settingSays: "第2話で左足首を骨折したと記述されている。右足に関する言及はない。",
    },
    {
      name: "第4話「右足」（別の回）",
      settingSays: "第2話で左の足首を折ったと記述されている。右足に関する言及はない。",
    },
    {
      name: "第5話「ほくろ」",
      settingSays:
        "相沢春人は右目の下に小さなほくろがあるという設定のみが確認できる。左目に関する記述はない。",
    },
    {
      name: "1文の中で設定を述べてから不在を添えた形",
      settingSays: "第2話で左足首を骨折したとあるが、右足に関する記述はない。",
    },
    {
      name: "「不明」を含む設定そのもの",
      settingSays: "第3話で行方不明になったとされている。",
    },
    {
      name: "設定を述べてから「言及なし。」を添えた形",
      settingSays: "第2話で左足首を骨折したと記述されている。右足に関する言及なし。",
    },
  ])("設定に中身があれば、不在の言い添えだけで no_setting にしない: $name", ({ settingSays }) => {
    expect(lacksSetting(settingSays)).toBe(false);
  });

  test.each([
    // 同じ記録で正しく落としていたもの（設定の欄に、照らす相手が無い）
    "本文中では負傷したという記述はない。また、診察室や医療行為に関する設定がない。",
    "設定には、負傷時の具体的な処置や持ち物に関する記述はない。",
    "（特になし）",
    "詳細は不明",
    "不明",
    // 10-12：さくら Kimi-K2.6 の口調の台、第3話37行（「言及はない」は拾い、「言及なし」は抜けていた）
    "設定に切手の金額や支払い方法についての言及なし。",
    // 10-16：gemma4:e4b、作者の作品の写しの第7話（3件。どれも設定と食い違わない地の文）
    "（該当なし）",
    "該当なし",
    "該当する設定なし",
  ])("設定がまるごと無いものは今までどおり no_setting: %s", (says) => {
    expect(lacksSetting(says)).toBe(true);
  });

  test("第4話「右足」の答えが、検算をそのまま通る", () => {
    const episode4: Chunk = {
      filePath: "本文/004_ギプスが外れた日.txt",
      index: 0,
      text: "右足のギプスが外れたのは、十一月の最初の月曜だった。",
      startLine: 0,
      chapterStart: 4,
      chapterEnd: 4,
      hash: "ep4",
      segments: [],
    } as unknown as Chunk;
    const result = validateContradictions(
      {
        contradictions: [
          {
            line: 1,
            excerpt: "右足のギプスが外れたのは、十一月の最初の月曜だった。",
            category: "状態",
            settingSays:
              "第2話で左足首を骨折したと記述されている。右足に関する言及はない。",
            textSays: "右足のギプスが外れたのは、十一月の最初の月曜だった。",
            note: "負傷箇所について、設定（左足）と本文（右足）で矛盾している可能性がある。どちらが正しいか確認が必要。",
            severity: "medium",
            confidence: "medium",
          },
        ],
      },
      episode4
    );

    expect(result.rejected).toEqual([]);
    expect(result.accepted).toHaveLength(1);
  });
});

describe("確信度と重さ", () => {
  test("読めない値は low に寄せる", () => {
    // 強い指摘として扱わない
    const result = validateContradictions(
      { contradictions: [item({ confidence: "たぶん", severity: 3 })] },
      chunk
    );

    expect(result.accepted[0].confidence).toBe("low");
    expect(result.accepted[0].severity).toBe("low");
  });

  test("確信度の高いものを上に並べる", () => {
    // 下のほうは読まれない。迷っている指摘を上に置くと確かな指摘が埋もれる
    const make = (
      confidence: "high" | "medium" | "low",
      severity: "high" | "medium" | "low",
      line: number
    ) =>
      ({
        line,
        excerpt: "x",
        category: "人物",
        settingSays: "a",
        textSays: "b",
        note: "",
        severity,
        confidence,
        filePath: "C:/w/1.txt",
        chunkHash: "h",
      }) as AcceptedContradiction;

    const sorted = sortContradictions([
      make("low", "high", 1),
      make("high", "low", 2),
      make("high", "high", 3),
    ]);

    expect(sorted.map((entry) => entry.line)).toEqual([3, 2, 1]);
  });
});

describe("無視の記憶", () => {
  test("本文が変わったら別の指摘として扱う", () => {
    // 直したあとの本当の矛盾まで黙って捨てないため
    const base = {
      line: 12,
      excerpt: "「わたくしが参りますわ」",
      category: "人物",
      settingSays: "a",
      textSays: "b",
      note: "",
      severity: "medium",
      confidence: "high",
      filePath: "C:/w/1.txt",
      chunkHash: "before",
    } as AcceptedContradiction;

    expect(contradictionKey(base)).not.toBe(
      contradictionKey({ ...base, chunkHash: "after" })
    );
  });

  test("同じ指摘は同じ鍵になる", () => {
    const base = {
      line: 12,
      excerpt: "「わたくしが 参りますわ」",
      category: "人物",
      settingSays: "a",
      textSays: "b",
      note: "",
      severity: "medium",
      confidence: "high",
      filePath: "C:/w/1.txt",
      chunkHash: "h",
    } as AcceptedContradiction;

    // 引用の空白の揺れで別物にしない
    expect(contradictionKey(base)).toBe(
      contradictionKey({ ...base, excerpt: "「わたくしが参りますわ」" })
    );
  });
});

/**
 * 「どの値が何話で分かるか」の索引（0.22.10で修正）。
 *
 * **再現**：以前は書く側が空白区切り、読む側がNUL区切りで鍵を別々に
 * 組み立てており、**読みは一度も当たらなかった**。裏取りプロンプトの
 * 「この設定が分かる話」は常に「（不明）」だった。読む側の区切りが
 * 生のNUL文字だったため、grepがファイルをバイナリ扱いして検索でも
 * 見つからなかった。鍵を1つの関数に集めて、ずれること自体を無くした。
 */
describe("どの値が何話で分かるか", () => {
  test("書いた値が、同じ項目と値で引ける", () => {
    const index = buildKnownAtIndex([
      {
        changes: [
          { field: "role", value: "課長", chapters: [7, 9] },
          { field: "appearance", value: "短髪", chapters: [3] },
        ],
      },
    ]);

    expect(lookupKnownAt(index, "role", "課長")).toEqual([7, 9]);
    expect(lookupKnownAt(index, "appearance", "短髪")).toEqual([3]);
  });

  test("値の前後の空白は無視する", () => {
    const index = buildKnownAtIndex([
      { changes: [{ field: "role", value: "課長", chapters: [7] }] },
    ]);

    expect(lookupKnownAt(index, "role", " 課長 ")).toEqual([7]);
  });

  test("空白を含む値でも、項目と値が混ざらない", () => {
    // 区切りが空白だと「role」＋「a b」と「role a」＋「b」が同じ鍵になる
    const index = buildKnownAtIndex([
      { changes: [{ field: "role", value: "b", chapters: [2] }] },
    ]);

    expect(lookupKnownAt(index, "role b", "")).toEqual([]);
  });

  test("話数の無い変化は索引に入れない", () => {
    const index = buildKnownAtIndex([
      { changes: [{ field: "role", value: "課長", chapters: [] }] },
    ]);

    expect(lookupKnownAt(index, "role", "課長")).toEqual([]);
  });
});

describe("値だけで索引を引く", () => {
  test("項目名が分からなくても、記録された話数が出る", () => {
    const index = buildKnownAtIndex([
      { changes: [{ field: "appearance", value: "短髪", chapters: [3] }] },
    ]);

    expect(lookupKnownAtValue(index, "短髪")).toEqual([3]);
    expect(lookupKnownAtValue(index, " 短髪 ")).toEqual([3]);
  });

  test("どの項目にも無い値は空", () => {
    const index = buildKnownAtIndex([
      { changes: [{ field: "role", value: "課長", chapters: [7] }] },
    ]);

    expect(lookupKnownAtValue(index, "部長")).toEqual([]);
  });
});

/**
 * AIが申告した行番号を、引用が実際にある行へ直す（設計書6.10.5、2026-10-10）。
 *
 * 実データ（gemma4:26b、いじめられっ子の写しの第2話）で、36行目の台詞を正しく
 * 指摘しながら line を 28 と申告した。検証の段は申告の行の前後6行しか見せないので、
 * 引用の無い範囲を見た検証AIが「引用が本文と違う」で本物の指摘を取り下げていた。
 */
describe("申告の行を、引用のある行へ直す", () => {
  // startLine は0始まり。19 なら1行目が20行目で、36行目まで17行ある
  const lines = Array.from({ length: 17 }, (_, index) => `地の文${20 + index}行目。`);
  lines[36 - 20] = "「僕は誰かを助けたかったのであって、責めたかったわけじゃない」";
  const longChunk = {
    ...chunk,
    text: lines.join("\n"),
    startLine: 19,
  } as unknown as Chunk;
  const speech = item({
    line: 28,
    excerpt: "僕は誰かを助けたかったのであって、",
    settingSays: "一人称は「俺」",
    textSays: "「僕」と言っている",
  });

  test("申告28・引用は36行目なら、36へ直す", () => {
    const result = validateContradictions({ contradictions: [speech] }, longChunk);

    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0].line).toBe(36);
  });

  test("直した行の前後を検証へ渡すので、引用が見える", () => {
    const result = validateContradictions({ contradictions: [speech] }, longChunk);
    const context = contradictionVerifyContext(longChunk, result.accepted[0].line);

    expect(context).toContain("僕は誰かを助けたかったのであって");
  });

  test("申告が正しければ動かさない", () => {
    const result = validateContradictions(
      { contradictions: [{ ...speech, line: 36 }] },
      longChunk
    );

    expect(result.accepted[0].line).toBe(36);
  });

  test("同じ引用が2か所にあれば、申告に近いほうへ直す", () => {
    const twice = [...lines];
    twice[22 - 20] = "「僕は誰かを助けたかったのであって、責めたかったわけじゃない」";
    const result = validateContradictions(
      { contradictions: [speech] },
      { ...longChunk, text: twice.join("\n") } as unknown as Chunk
    );

    // 28 から見て 22 は6行、36 は8行離れている
    expect(result.accepted[0].line).toBe(22);
  });

  test("行をまたぐ引用は、申告のまま残す", () => {
    const result = validateContradictions(
      {
        contradictions: [
          { ...speech, line: 30, excerpt: "地の文25行目。地の文26行目。" },
        ],
      },
      longChunk
    );

    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0].line).toBe(30);
  });
});

/**
 * 自分の説明で食い違いを打ち消したまま通っていた指摘（2026-10-11）。
 *
 * さくら Kimi-K2.6 で口調の台（台C_照合台_口調）を撃ったとき、説明に
 * 「整合する」「正しい」「確証はない」と書いた指摘が self_denied を抜けて
 * 5件・8件残った。罠1（第3話30行 蓬田「なんだ、そんな顔をするな」）を含む。
 * 文は `docs/measurements/2026-10-11-contradiction-speech-sakura_kimi.json` の
 * 答えをそのまま写した（検算と同じく 設定・本文・補足 を空白でつないで見る）。
 *
 * **拾いすぎない。** 否定（「整合しない」「設定通りではない」）や、片方とは
 * 整合するがもう片方と食い違う、と言っている説明は落とさない。
 */
describe("説明で打ち消した指摘（2026-10-11、さくら Kimi-K2.6）", () => {
  function joined(settingSays: string, textSays: string, note = ""): string {
    return `${settingSays} ${textSays} ${note}`;
  }

  test.each([
    {
      name: "罠1 第3話30行「そんな顔をするな」（〜と整合する。）",
      text: joined(
        "蓬田さんの口調は「年寄りらしいぶっきらぼうな話し方。語尾は『〜だ』『〜とる』『〜ん』で、敬語は使わない」。",
        "「そんな顔をするな」は「〜な」で終わり、設定の「〜だ」「〜とる」「〜ん」には該当しないが、命令形としての「〜な」は老人のぶっきらぼうな口調と整合する。"
      ),
    },
    {
      name: "第3話13行（〜とは整合する。）",
      text: joined(
        "黒瀬千夏の口調は「〜でしょ」「〜ね」「〜よ」で、くだけた話し方。相沢を「相沢くん」と呼ぶ。",
        "千夏は「うん、つもりね」と返すが、これは設定の口調に近い。しかし相沢の返答「出てるつもりだ」は、千夏の指摘に対してやや素っ気なく、春人の人見知りな性格とは整合する。"
      ),
    },
    {
      name: "第3話16行（設定と整合する。ただし…）",
      text: joined(
        "第2話で「その日から、鳶ヶ丘の袋は千夏が運ぶことになった」とあり、千夏が代わりに鳶ヶ丘へ行くことになった。",
        "千夏が毎朝八時に鳶ヶ丘の袋を持って出ていくことは、第2話の設定と整合する。ただし、千夏は窓口係で、配達後に「昼前に戻ってきて、それから窓口に立つ」とあり、窓口係としての業務と配達を両立している。"
      ),
    },
    {
      name: "第1話31行（大きくは食い違わない。）",
      text: joined(
        "蓬田さんの口調は年寄りらしいぶっきらぼうな話し方。語尾は「〜だ」「〜とる」「〜ん」で、敬語は使わない",
        "「ご苦労なこった」は「〜だ」系統の変形（「ご苦労なことだ」の縮約）で、ぶっきらぼうな感じも出ている。敬語ではなく労いの言葉。設定と大きくは食い違わない。"
      ),
    },
    {
      name: "第1話47行（矛盾する確証はない。補足は「矛盾する可能性」だけ）",
      text: joined(
        "鳶ヶ丘は立花郵便局から自転車で四十分の上り坂",
        "下りの所要時間や距離について設定に言及なし。「ずっと短い」は時間感覚の表現と解釈可能。設定と矛盾する確証はない。",
        "物理的に同じ距離なのに「ずっと短い」と感じるのは主観的な時間感覚の表現かもしれないが、距離として矛盾する可能性"
      ),
    },
    {
      name: "第3話55行（整合性あり。／〜は正しい。）",
      text: joined(
        "10月3日負傷。医者「ギプスは三週間ほど」。第3話は「十月の半ば」で「二週間が過ぎている」。",
        "ギプス継続中。経過日数と整合性あり。",
        "第2話で「ギプスは三週間ほど」と言われ、10月3日に負傷。第3話は「十月の半ば」（10日〜20日頃）で、二週間経過と明記。三週間のギプスならまだギプス中は正しい。"
      ),
    },
    {
      name: "第3話56行（計算上は正しい。）",
      text: joined(
        "医者「ギプスは三週間ほど」。10月3日負傷、第3話で二週間経過。",
        "ギプス残り一週間。計算上は正しい。",
        "10月3日に「三週間のギプス」と言われ、二週間経過なら残り一週間は正しい。ただし「全治一か月」との整合性は別問題。"
      ),
    },
    {
      name: "第3話1行（時系列の進行として正しい。／〜と整合。）",
      text: joined(
        "物語は九月の終わりから十二月の初めまで。季節は一方向に進み、遡らない。",
        "10月3日の雨から、10月半ばには雨が止んでいる。時系列の進行として正しい。",
        "第2話は「十月三日、雨」。第3話は「十月の半ば」で雨が止んでいる。世界観設定「季節は秋から冬へ一方向に進み、遡ることはない」と整合。"
      ),
    },
    {
      name: "第3話41行（〜系統で整合。）",
      text: joined(
        "蓬田の口調：「〜だ」「〜とる」「〜ん」。敬語は使わない。",
        "「持っていけ」「栗だ」は設定通りのぶっきらぼうな口調。",
        "蓬田の口調は「〜だ」「〜ん」系統で整合。敬語を使わない。"
      ),
    },
    {
      name: "第3話11行（不自然ではない。）",
      text: joined(
        "千夏の口調：語尾は「〜でしょ」「〜ね」「〜よ」。",
        "「もうちょっと出る？」は疑問形で、設定の「〜でしょ」ではないが、自然な会話。",
        "千夏の口調「〜でしょ」「〜ね」「〜よ」の系統だが、ここは「〜？」で疑問形。設定の「〜でしょ」ではないが、同僚へのくだけた話し方として不自然ではない。"
      ),
    },
    {
      name: "第3話17行（配達時間を含めば不自然ではない。）",
      text: joined(
        "鳶ヶ丘へは自転車で四十分の上り坂。曲がりが三つ。十二軒が並んでいる。",
        "八時出発、四十分上り、昼前帰還。配達時間を含めば不自然ではない。",
        "千夏は「毎朝八時に」出て「四十分の坂を上って」「昼前に戻ってくる」。八時出発で四十分上り、配達して戻るのに「昼前」は遅すぎるようにも思えるが、十二軒の配達を含む総時間かもしれない。設定だけでは判断困難。"
      ),
    },
    {
      name: "設定通りです。（言い切りの形）",
      text: joined("一人称は「私」", "「私が行きます」と言っており、設定通りです。"),
    },
    {
      // 10-12：「〜が、」の形は残していたが、文の終わりも「維持されている」で打ち消していた
      name: "第1話57行（整合性はあるが、口調設定は維持されている）",
      text: joined(
        "千夏の口調は「〜でしょ」「〜ね」「〜よ」の語尾で、思ったことをその場で口に出す",
        "千夏の台詞「来月から雨が増えるよ。坂、気をつけて」に対し、春人は「……ああ」と短く返すのみ。春人の性格設定（人見知りで口数が少ない）との整合性はあるが、千夏の口調設定は維持されている"
      ),
    },
  ])("落とす: $name", ({ text }) => {
    expect(deniesContradiction(text)).toBe(true);
  });

  test.each([
    {
      name: "仕込み 第4話43行 蓬田の丁寧語",
      text: joined(
        "蓬田吾一は年寄りらしいぶっきらぼうな話し方。語尾は「〜だ」「〜とる」「〜ん」で、敬語は使わない。",
        "蓬田吾一が「ですね」「ですけれど」という敬語・丁寧語を使っている。"
      ),
    },
    {
      name: "仕込み 第5話41行 千夏のお嬢様言葉（さくら gemma-4-31B-it の答え）",
      text: joined(
        "口調は「くだけた話し方で、語尾は『〜でしょ』『〜ね』『〜よ』」。一人称は「私」。",
        "一人称が「わたくし」となり、語尾が「〜ですわ」「〜ますのよ」という非常に丁寧で格式高い口調になっている。",
        "お嬢様のような口調への変化が意図的な演出である可能性があるが、設定上の口調とは大きく異なる。"
      ),
    },
    {
      name: "仕込み 第4話53行（整合性が崩れている。）",
      text: joined(
        "相沢春人は左の足首を折った。",
        "足首の外側が熱を持ったと書かれているが、どちらの足か明示されていない。ただし右足のギプスと書かれているため、整合性が崩れている。"
      ),
    },
    {
      name: "第4話59行（〜と整合しない。）",
      text: joined(
        "相沢春人は左の足首を折った。",
        "足首の奥が疼いたと書かれているが、どちらの足か明示されていない。右足のギプスという記述と整合しない。"
      ),
    },
    {
      name: "片方とは整合するが、もう片方とは食い違う",
      text: joined(
        "千夏の口調は「〜でしょ」「〜ね」「〜よ」。一人称は「私」。",
        "語尾は春人の聞き取りとは整合するが、千夏の設定の口調とは食い違う。"
      ),
    },
    {
      name: "整合するが、の形（文の終わりではない）",
      text: joined(
        "蓬田の口調は「〜だ」「〜とる」「〜ん」。",
        "命令形は口調と整合するが、「ですね」は敬語で設定にない。"
      ),
    },
    {
      name: "設定通りではない。",
      text: joined("一人称は「私」", "「わたくし」と言っており、設定通りではない。"),
    },
    {
      name: "口調設定は維持されていない。",
      text: joined(
        "千夏の口調は「〜でしょ」「〜ね」「〜よ」。",
        "「〜ですわ」と話しており、口調設定は維持されていない。"
      ),
    },
    {
      name: "設定の側を正しいと言う（〜が正しい。）",
      text: joined(
        "右目の下に小さなほくろがある。",
        "本文では左目の下になっている。設定の右目が正しい。"
      ),
    },
    {
      name: "食い違わないか、の問い",
      text: joined(
        "左足首を骨折した。",
        "右足のギプスと書かれている。設定と食い違わないか確認が必要。"
      ),
    },
  ])("落とさない: $name", ({ text }) => {
    expect(deniesContradiction(text)).toBe(false);
  });

  test("罠1 の答えは、検算をそのまま通らない（self_denied）", () => {
    const episode3: Chunk = {
      filePath: "本文/003_窓口の椅子.txt",
      index: 0,
      text: "「なんだ、そんな顔をするな」",
      startLine: 29,
      chapterStart: 3,
      chapterEnd: 3,
      hash: "ep3",
      segments: [],
    } as unknown as Chunk;
    const result = validateContradictions(
      {
        contradictions: [
          {
            category: "人物",
            confidence: "medium",
            excerpt: "「なんだ、そんな顔をするな」",
            line: 30,
            note: "",
            settingSays:
              "蓬田さんの口調は「年寄りらしいぶっきらぼうな話し方。語尾は『〜だ』『〜とる』『〜ん』で、敬語は使わない」。",
            severity: "low",
            textSays:
              "「そんな顔をするな」は「〜な」で終わり、設定の「〜だ」「〜とる」「〜ん」には該当しないが、命令形としての「〜な」は老人のぶっきらぼうな口調と整合する。",
          },
        ],
      },
      episode3
    );

    expect(result.accepted).toEqual([]);
    expect(result.rejected.map((entry) => entry.reason)).toEqual(["self_denied"]);
  });
});

describe("断りのあとで食い違いとして指摘する文（2026-10-19、e4b 第3話）", () => {
  // docs/measurements/2026-10-19-ai-three-field-items.md 項目1 の実際の note
  const REAL_NOTE =
    "ミナは退学しており、授業を受けている描写は矛盾する可能性があります。" +
    "ただし、これは『この時点ではまだ分かっていないはずのこと』として" +
    "矛盾とは断定できませんが、設定との食い違いとして指摘します";

  test("実際の note は検算で落とさない", () => {
    expect(deniesContradiction(REAL_NOTE)).toBe(false);
  });

  test.each([
    "矛盾とは断定できません。",
    "設定とは矛盾ではありません。",
    "矛盾とは断定できませんが、食い違いとして指摘する必要はありません。",
    "矛盾とは言えないため、食い違いとして指摘するのは適切ではありません。",
    "矛盾とは断定できないので、食い違いとして指摘しません。",
    "矛盾とは断定できず、食い違いとして指摘しなくてよいと考えます。",
  ])("本当の取り下げは今までどおり落とす: %s", (note) => {
    expect(deniesContradiction(note)).toBe(true);
  });
});
