import { describe, expect, test } from "vitest";
import { buildProposalPanelHtml } from "../../../src/views/proposalPanelHtml";

/**
 * 分類ごとに、出るボタンの組（実機確認リスト A-1・A-16・F-49 の代わり）。
 *
 * **「プロット逸脱には『伏線として登録』が出ない」「矛盾には出る」**の
 * ような約束は、これまで画面を撮って目で数えていた（作者の指示、
 * 2026-09-08「機械にできるものを統合テストへ」）。
 *
 * 描画は WebView の中で動くので、組み上がったHTMLから関数を取り出して
 * **実際に走らせて**確かめる（`proposalDiffMarking.test.ts` と同じ手口）。
 * 文字列を探すだけの検査では、出す条件を間違えても通ってしまう。
 *
 * ボタンの見た目（大きさ・間隔・枠に収まるか）は
 * `proposalPanelButtons.test.ts` が見ており、収まり具合だけは実機で見る。
 */

const html = buildProposalPanelHtml("test-nonce", "vscode-webview:");

/** WebView のスクリプトから、中括弧の対応を数えて1つ切り出す */
function extractFunction(source: string, name: string): string {
  const head = source.indexOf("function " + name + "(");
  expect(head, name + " が見つからない").toBeGreaterThanOrEqual(0);
  let depth = 0;
  let started = false;
  for (let i = head; i < source.length; i++) {
    if (source[i] === "{") {
      depth++;
      started = true;
    } else if (source[i] === "}") {
      depth--;
      if (started && depth === 0) return source.slice(head, i + 1);
    }
  }
  throw new Error(name + " の終わりが見つからない");
}

/** ラベルの表（const 宣言）をそのまま切り出す */
function extractConst(source: string, name: string): string {
  const head = source.indexOf("const " + name + " =");
  expect(head, name + " が見つからない").toBeGreaterThanOrEqual(0);
  const end = source.indexOf("};", head);
  const semicolon = source.indexOf(";", head);
  // 1行の表（`{ a: 1 }`）と複数行の表の両方に対応する
  return source.slice(head, (end >= 0 && end < semicolon ? end + 1 : semicolon) + 1);
}

type Render = (item: unknown) => string;

const { renderItem } = ((): { renderItem: Render } => {
  const body = [
    extractConst(html, "CONFIDENCE_LABEL"),
    extractConst(html, "STATUS_LABEL"),
    // 直した印の行（設計書6.96.5。2026-12-06）
    extractConst(html, "FIXED_LABEL"),
    extractFunction(html, "renderFixedActions"),
    extractFunction(html, "escapeHtml"),
    extractFunction(html, "diffSide"),
    extractFunction(html, "renderDiff"),
    // 更新案の葉を1つずつ落とす仕掛け（0.50.0）。`renderRecordUpdate` が
    // 「反映する」を押せるかの判定に使うので、一緒に取り出す
    extractConst(html, "droppedEntries"),
    extractFunction(html, "dropSetOf"),
    extractFunction(html, "renderEntries"),
    extractFunction(html, "canApplyRecordUpdate"),
    extractFunction(html, "renderRecordChanges"),
    extractFunction(html, "doneLabel"),
    extractFunction(html, "renderRecordUpdate"),
    // 外から置かれた指摘の札と添え書き（2026-10-01）。誤字脱字・矛盾の行が使う
    extractFunction(html, "renderOriginBadge"),
    extractFunction(html, "renderOriginNote"),
    extractFunction(html, "renderContradiction"),
    extractFunction(html, "canKeep"),
    extractFunction(html, "renderBlock"),
    extractFunction(html, "renderItem"),
    "return { renderItem: renderItem };",
  ].join("\n");
  return new Function(body)() as { renderItem: Render };
})();

/** 描いたHTMLから、押せるボタンの名前を出てくる順に拾う */
function buttonsOf(item: unknown): string[] {
  const rendered = renderItem(item);
  return [...rendered.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(
    (found) => found[1]
  );
}

/** 誤字脱字・推敲の指摘（1件） */
function typoIssue(extra: Record<string, unknown> = {}) {
  return {
    id: "1",
    fileName: "01.md",
    line: 3,
    confidence: "high",
    status: "pending",
    target: "返されるかもしれあい",
    suggestion: "返されるかもしれない",
    original: "そう返されるかもしれあい。",
    reason: "誤字",
    ...extra,
  };
}

/** 矛盾・プロット逸脱の指摘（`excerpt` があるとこの形で描かれる） */
function contradictionIssue(extra: Record<string, unknown> = {}) {
  return {
    id: "2",
    fileName: "05.md",
    line: 12,
    confidence: "medium",
    status: "pending",
    category: "人物",
    excerpt: "彼は左手で剣を抜いた。",
    settingSays: "右利き",
    textSays: "左手で抜いている",
    ...extra,
  };
}

/** 設定資料の更新（`changes` があるとこの形で描かれる） */
function recordUpdate(extra: Record<string, unknown> = {}) {
  return {
    id: "3",
    name: "薬師寺",
    status: "pending",
    changes: ["紹介: （未設定） → 剣の使い手"],
    ...extra,
  };
}

describe("誤字脱字の、本文で直された行（灰色。2026-12-06）", () => {
  test("［元に戻す］と［再チェック］だけで、［適用］は出ない。札は「直した」", () => {
    const item = typoIssue({ status: "resolved", fixedMark: "text", canRecheck: true });
    expect(buttonsOf(item)).toEqual(["元に戻す", "再チェック"]);
    const rendered = renderItem(item);
    expect(rendered).toContain('class="issue fixed"');
    expect(rendered).toContain('<span class="reason">直した</span>');
  });
});

describe("誤字脱字・推敲に出るボタン", () => {
  test("修正案があるときは、適用／見送る／今後直さない／再チェック", () => {
    expect(buttonsOf(typoIssue({ canRecheck: true }))).toEqual([
      "適用",
      "見送る",
      "今後直さない",
      "再チェック",
    ]);
  });

  test("修正案が無ければ「適用」を出さず、「本文を見る」にする", () => {
    // 推敲は「どう直すか」を書かせないことがある。押しても何も起きない
    // ボタンを出さない
    const buttons = buttonsOf(
      typoIssue({ suggestion: "", canRecheck: true, target: "長い一文" })
    );

    expect(buttons).toContain("本文を見る");
    expect(buttons).not.toContain("適用");
  });

  test("編集者の意見だけの提案には［読んだ］が出て、読んだあとは［戻す］を出さない（作者の指示 2026-11-01）", () => {
    // 直した案が空の提案。［適用］は出さず、本文に触れずに片づける［読んだ］を出す
    const opinion = typoIssue({
      proposalId: "p1",
      suggestion: "",
      target: "そう返されるかもしれあい。",
      reason: "編集部のメモ：ここは言い切らないほうがよい",
    });
    const buttons = buttonsOf(opinion);
    expect(buttons[0]).toBe("読んだ");
    expect(buttons).toContain("本文を見る");
    expect(buttons).toContain("見送る");
    expect(buttons).not.toContain("適用");
    expect(renderItem(opinion)).toContain("編集者の意見です");

    const read = buttonsOf({ ...opinion, status: "applied" });
    expect(read).not.toContain("戻す");
    expect(renderItem({ ...opinion, status: "applied" })).toContain("読みました");
  });

  test("提案でない修正案なしの指摘には［読んだ］を出さない", () => {
    expect(buttonsOf(typoIssue({ suggestion: "", target: "長い一文" }))).not.toContain("読んだ");
  });

  test("語として登録できない長さなら、「今後直さない」を出さない", () => {
    // 推敲は一文まるごとを指すので、語としては登録できない
    const long = "あ".repeat(30);

    expect(buttonsOf(typoIssue({ target: long }))).not.toContain("今後直さない");
  });

  /**
   * 異字同訓の［この字で通す］（設計書6.9.4。作者の答え 2026-12-06 の B）。
   * **材料（組と字）を持つ指摘にだけ出し、そのときは「今後直さない」を出さない**——
   * 「今後直さない」は語の部分一致で誤字脱字・推敲・表記ゆれにも効く
   */
  test("異字同訓の指摘には［この字で通す］が出て、「今後直さない」は出ない", () => {
    const buttons = buttonsOf(
      typoIssue({ target: "計って", suggestion: "量って", ijiDokun: { groupId: "hakaru", kanji: "計" } })
    );
    expect(buttons).toContain("この字で通す");
    expect(buttons).not.toContain("今後直さない");
    expect(buttonsOf(typoIssue())).not.toContain("この字で通す");
  });

  test("表記ゆれの指摘にだけ「AIに訊く」が出る", () => {
    const withNotation = buttonsOf(
      typoIssue({ notation: { label: "良い／よい", forms: [] } })
    );

    expect(withNotation).toContain("AIに訊く");
    expect(buttonsOf(typoIssue())).not.toContain("AIに訊く");
  });

  /**
   * **「AIに訊く」を足しても、「今後直さない」はこれまでどおり並ぶ**
   * （設計書6.73。実機確認リスト F-78 の代わり）。上の試験は「AIに訊く」が
   * 出ることしか見ていないので、足したときに隣の「今後直さない」を
   * 押し出していないかを別に見る。押したあとの登録は `keepWord.test.ts`。
   */
  test("表記ゆれの指摘でも、「今後直さない」は「AIに訊く」と並んで残る", () => {
    const buttons = buttonsOf(
      typoIssue({ notation: { label: "良い／よい", forms: [] }, canRecheck: true })
    );

    expect(buttons).toContain("AIに訊く");
    expect(buttons).toContain("今後直さない");
    expect(buttons).toContain("適用");
  });

  test("適用したあとは「戻す」だけになる", () => {
    expect(buttonsOf(typoIssue({ status: "applied" }))).toEqual(["戻す"]);
  });

  test("無視したあとは、押せるボタンが無い", () => {
    expect(buttonsOf(typoIssue({ status: "dismissed" }))).toEqual([]);
  });
});

describe("バックアップとの違い（複数行の置き換え。設計書6.99.7）に出るボタン", () => {
  function block(extra: Record<string, unknown> = {}) {
    return {
      id: "b1",
      fileName: "0002.txt",
      line: 8,
      confidence: "medium",
      status: "pending",
      target: "　手元の段落。",
      suggestion: "",
      original: "　手元の段落。",
      reason: "2話　検査",
      detail: "手元にだけある1行を消します",
      lineBlock: {
        startLine: 8,
        local: ["　手元の段落。"],
        replacement: [],
        expectedHash: "h",
      },
      ...extra,
    };
  }

  test("バックアップを採る／見送る（再チェックも「今後直さない」も出さない）", () => {
    // 修正案（suggestion）が空でも「本文を見る」にしない——行を消すのも1つの案である
    expect(buttonsOf(block({ canRecheck: false }))).toEqual([
      "バックアップを採る",
      "見送る",
    ]);
  });

  test("採ったあとは「戻す」だけ", () => {
    expect(buttonsOf(block({ status: "applied" }))).toEqual(["手元の文に戻す"]);
  });

  test("手元とバックアップの行を、行ごと並べる（行の無い側は「行なし」）", () => {
    const rendered = renderItem(
      block({
        lineBlock: {
          startLine: 8,
          local: [],
          replacement: ["　足す1行目。", "　足す2行目。"],
          expectedHash: "h",
        },
      })
    );

    expect(rendered).toContain("（行なし）");
    expect(rendered).toContain("　足す1行目。\n　足す2行目。");
    // 確信度は出さない（機械の見立てではない）
    expect(rendered).not.toContain("確信度");
  });
});

describe("矛盾に出るボタン", () => {
  test("本文を見る／設定資料を見る／見送る／伏線として登録／再チェック", () => {
    expect(
      buttonsOf(
        contradictionIssue({ canRegisterForeshadow: true, canRecheck: true })
      )
    ).toEqual([
      "本文を見る",
      "設定資料を見る",
      "見送る",
      "伏線として登録",
      "再チェック",
      // 引いた文の外や設定資料を直したら、作者が押して灰色にする（2026-12-06）
      "直した",
    ]);
  });

  /** 事実の照合の［これは意図的］（設計書6.88.8）。中身（`fact`）を持つ行にだけ出す */
  test("事実の照合の行にだけ［これは意図的］が、［見送る］の隣に出る", () => {
    const fact = { fingerprint: "aaa" };
    expect(buttonsOf(contradictionIssue({ fact, openTarget: "none" }))).toEqual([
      "本文を見る",
      "見送る",
      "これは意図的",
      "直した",
    ]);
    expect(buttonsOf(contradictionIssue({ canRegisterForeshadow: true }))).not.toContain(
      "これは意図的"
    );
    expect(buttonsOf(typoIssue())).not.toContain("これは意図的");
  });

  test("［これは意図的］を押した行は、灰色の「意図的」で残り［元に戻す］だけが押せる", () => {
    const item = contradictionIssue({
      fact: { fingerprint: "aaa" },
      status: "dismissed",
      fixedMark: "intentional",
      canRecheck: false,
    });
    expect(buttonsOf(item)).toEqual(["元に戻す"]);
    const rendered = renderItem(item);
    expect(rendered).toContain('class="issue contradiction fixed"');
    expect(rendered).toContain('<span class="reason">意図的</span>');
    expect(rendered).not.toContain("見送りました");
  });

  test("プロット逸脱には「伏線として登録」が出ない", () => {
    // 逸脱は「意図して置いた伏線だった」という道を持たない（設計書6.35.4）
    const buttons = buttonsOf(
      contradictionIssue({
        canRegisterForeshadow: false,
        canRecheck: true,
        openTarget: "plot",
      })
    );

    expect(buttons).not.toContain("伏線として登録");
    // 飛び先はプロット。「設定資料を見る」とは言わない
    expect(buttons).toContain("プロットを見る");
  });

  test("照らす相手が無ければ、そのボタンごと出さない", () => {
    // 単話プロットの検査（P-27）は本文を見ていない
    const buttons = buttonsOf(
      contradictionIssue({
        openTarget: "none",
        jumpLabel: "単話プロットを見る",
      })
    );

    expect(buttons).toEqual(["単話プロットを見る", "見送る", "直した"]);
  });

  test("直した印の行（灰色）は、［元に戻す］と［再チェック］だけ。札は「直した」", () => {
    for (const mark of ["text", "author"]) {
      const rendered = renderItem(
        contradictionIssue({ status: "resolved", fixedMark: mark, canRecheck: true })
      );
      expect(buttonsOf(
        contradictionIssue({ status: "resolved", fixedMark: mark, canRecheck: true })
      )).toEqual(["元に戻す", "再チェック"]);
      // 一覧から外す印（resolved）ではなく、灰色の印で描く
      expect(rendered).toContain('class="issue contradiction fixed"');
      expect(rendered).toContain('<span class="reason">直した</span>');
    }
  });

  test("再チェックを出さない行の灰色は［元に戻す］だけ", () => {
    expect(
      buttonsOf(contradictionIssue({ status: "resolved", fixedMark: "text", canRecheck: false }))
    ).toEqual(["元に戻す"]);
  });

  test("再チェックで解消した行（印なし）は、今までどおり一覧から外す", () => {
    const rendered = renderItem(contradictionIssue({ status: "resolved" }));
    expect(rendered).toContain('class="issue contradiction resolved"');
  });

  test("再チェック中は、この行の操作を全部止める", () => {
    const rendered = renderItem(
      contradictionIssue({ canRecheck: true, busy: true })
    );

    expect(rendered).toContain("再チェック中…");
    // ボタンの数だけ disabled が付く
    const buttons = rendered.match(/<button/g) ?? [];
    const disabled = rendered.match(/ disabled>/g) ?? [];
    expect(disabled.length).toBe(buttons.length);
  });
});

describe("設定資料の更新に出るボタン", () => {
  test("反映する／見送る", () => {
    expect(buttonsOf(recordUpdate())).toEqual(["反映する", "見送る"]);
  });

  test("押した結果に合わせて、呼び名を変えられる", () => {
    // 伏線の候補は「登録」、回収の候補は「回収済みにする」（設計書6.35.2）
    expect(buttonsOf(recordUpdate({ applyLabel: "登録" }))).toEqual([
      "登録",
      "見送る",
    ]);
  });

  test("反映したあとは、押せるボタンが無い", () => {
    expect(buttonsOf(recordUpdate({ status: "applied" }))).toEqual([]);
  });
});

/*
  **外から置かれた指摘を、行で見分けられる**（作者の裁定、2026-10-01）。
  札が出ないと、外部AIの指摘と中のAIの指摘が同じ見た目で並び、どちらの
  出来かを作者が比べられない。**押せるボタンは変えない**（当てる道は同じ）。
*/
describe("外から置かれた指摘の札", () => {
  const label = "外部AI（claude-code・claude-sonnet-4-5）";

  test("誤字脱字の行に出どころの札と添え書きが出て、ボタンは変わらない", () => {
    const rendered = renderItem(
      typoIssue({ originLabel: label, originNote: "置いたあとで原稿が変わっています" })
    );
    expect(rendered).toContain(label);
    expect(rendered).toContain("置いたあとで原稿が変わっています");
    expect(buttonsOf(typoIssue({ originLabel: label }))).toEqual(
      buttonsOf(typoIssue())
    );
  });

  test("矛盾の行にも出る。中のAIの指摘には出ない", () => {
    expect(renderItem(contradictionIssue({ originLabel: label }))).toContain(label);
    expect(renderItem(contradictionIssue())).not.toContain("外部AI");
    expect(renderItem(typoIssue())).not.toContain("badge origin");
  });
});
